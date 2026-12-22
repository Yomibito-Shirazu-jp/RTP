import {
  decodeAbiParameters,
  decodeFunctionData,
  encodeFunctionData,
  formatEther,
  formatUnits,
  getAddress,
  isAddress,
  keccak256,
  pad,
  parseAbi,
  toHex,
  type Address,
  type Hex,
} from 'viem';
import type {
  AccountCodeClassification,
  AccountCodeKind,
  ActualFinalizeSample,
  BridgedTokenPair,
  ChainEndpointMeta,
  DepositTxAnalysisReport,
  DepositTxRecord,
  Eip7702Verdict,
  GateCheckItem,
  InspectionResult,
  PairGateIssueCode,
  PairGateStatus,
  ProtocolGateReport,
  ProxyMode,
  RpcConfig,
  ScanProgressState,
  TokenDepositSummary,
} from '../types/bridge';
import {
  OP_STACK_PRESETS,
  buildPresetL2Rpc,
  describeGameType,
  getChainMeta,
} from './chains';
import {
  SmartRpcClient,
  decodeAddress,
  decodeBool,
  decodeStringOrBytes32,
  decodeUint256,
  decodeUint8,
  type JsonRpcResponse,
} from './rpcClient';

export const L2_STANDARD_BRIDGE_PREDEPLOY: Address = '0x4200000000000000000000000000000000000010';
export const L2_CROSS_DOMAIN_MESSENGER_PREDEPLOY: Address = '0x4200000000000000000000000000000000000007';
export const L2_TO_L1_MESSAGE_PASSER_PREDEPLOY: Address = '0x4200000000000000000000000000000000000016';
export const DEFAULT_ACCT_ADDRESS: Address = '0x12241AA491DFaD9e2F0bF5E7F718235F0313A0E7';

// Event topic0 signatures on L1StandardBridge
const TOPIC_ERC20_DEPOSIT_INITIATED = keccak256(
  toHex('ERC20DepositInitiated(address,address,address,address,uint256,bytes)')
);
const TOPIC_ERC20_BRIDGE_INITIATED = keccak256(
  toHex('ERC20BridgeInitiated(address,address,address,address,uint256,bytes)')
);
const TOPIC_ERC20_WITHDRAWAL_FINALIZED = keccak256(
  toHex('ERC20WithdrawalFinalized(address,address,address,address,uint256,bytes)')
);
const TOPIC_ERC20_BRIDGE_FINALIZED = keccak256(
  toHex('ERC20BridgeFinalized(address,address,address,address,uint256,bytes)')
);

const bridgeDiscoveryAbi = parseAbi([
  'function OTHER_BRIDGE() view returns (address)',
  'function otherBridge() view returns (address)',
  'function MESSENGER() view returns (address)',
  'function messenger() view returns (address)',
  'function OTHER_MESSENGER() view returns (address)',
  'function otherMessenger() view returns (address)',
  'function PORTAL() view returns (address)',
  'function portal() view returns (address)',
  'function paused() view returns (bool)',
  'function superchainConfig() view returns (address)',
  'function guardian() view returns (address)',
  'function disputeGameFactory() view returns (address)',
  'function respectedGameType() view returns (uint32)',
  'function proofMaturityDelaySeconds() view returns (uint256)',
  'function disputeGameFinalityDelaySeconds() view returns (uint256)',
  'function ethLockbox() view returns (address)',
  'function deposits(address l1Token, address l2Token) view returns (uint256)',
]);

const erc20ProbeAbi = parseAbi([
  'function symbol() view returns (string)',
  'function name() view returns (string)',
  'function decimals() view returns (uint8)',
  'function balanceOf(address account) view returns (uint256)',
  'function totalSupply() view returns (uint256)',
  'function paused() view returns (bool)',
  'function remoteToken() view returns (address)',
  'function l1Token() view returns (address)',
  'function BRIDGE() view returns (address)',
  'function l2Bridge() view returns (address)',
  'function bridge() view returns (address)',
]);

const portalFinalizeAbi = parseAbi([
  'struct WithdrawalTransaction { uint256 nonce; address sender; address target; uint256 value; uint256 gasLimit; bytes data; }',
  'function finalizeWithdrawalTransaction(WithdrawalTransaction _tx)',
  'function finalizeWithdrawalTransactionExternalProof(WithdrawalTransaction _tx, address _proofSubmitter)',
]);

const cdmRelayAbi = parseAbi([
  'function relayMessage(uint256 _nonce, address _sender, address _target, uint256 _value, uint256 _minGasLimit, bytes _message)',
  'function relayMessage(address _target, address _sender, bytes _message, uint256 _messageNonce)',
]);

// Selector constants (without 0x) for nested batch/relayer wrapper detection
const SEL_PORTAL_FINALIZE = '8c3152e9';
const SEL_PORTAL_FINALIZE_EXT = '48c0e1c6';
const SEL_CDM_RELAY_V1 = 'd764ad0b';

const CALL_SYMBOL = encodeFunctionData({ abi: erc20ProbeAbi, functionName: 'symbol' });
const CALL_NAME = encodeFunctionData({ abi: erc20ProbeAbi, functionName: 'name' });
const CALL_DECIMALS = encodeFunctionData({ abi: erc20ProbeAbi, functionName: 'decimals' });
const CALL_TOTAL_SUPPLY = encodeFunctionData({ abi: erc20ProbeAbi, functionName: 'totalSupply' });
const CALL_PAUSED = encodeFunctionData({ abi: erc20ProbeAbi, functionName: 'paused' });
const CALL_REMOTE_TOKEN = encodeFunctionData({ abi: erc20ProbeAbi, functionName: 'remoteToken' });
const CALL_L1_TOKEN = encodeFunctionData({ abi: erc20ProbeAbi, functionName: 'l1Token' });
const CALL_BRIDGE_UPPER = encodeFunctionData({ abi: erc20ProbeAbi, functionName: 'BRIDGE' });
const CALL_L2_BRIDGE = encodeFunctionData({ abi: erc20ProbeAbi, functionName: 'l2Bridge' });
const CALL_BRIDGE_LOWER = encodeFunctionData({ abi: erc20ProbeAbi, functionName: 'bridge' });

interface RawLogEntry {
  address: string;
  topics: string[];
  data: Hex;
  blockNumber: string;
  transactionHash: string;
  logIndex: string;
}

interface RawFinalizeLogCapture {
  txHash: string;
  blockNumber: number;
  eventName: 'ERC20BridgeFinalized' | 'ERC20WithdrawalFinalized';
  l1Token: Address;
  l2Token: Address;
  bridgeFrom: Address;
  bridgeTo: Address | null;
  amountRaw: bigint | null;
}

interface DiscoveredPairAccum {
  l1Token: Address;
  l2Token: Address;
  depositTxSet: Set<string>;
  finalizeTxSet: Set<string>;
  latestFinalizeLog: RawFinalizeLogCapture | null;
  firstBlock: number;
  lastBlock: number;
}

interface RawDepositLogCapture {
  txHash: string;
  blockNumber: number;
  logIndex: number;
  eventName: 'ERC20BridgeInitiated' | 'ERC20DepositInitiated';
  l1Token: Address;
  l2Token: Address;
  eventFrom: Address;
  eventTo: Address | null;
  amountRaw: bigint | null;
}

interface TokenDepositAccum {
  l1Token: Address;
  l2Tokens: Set<string>;
  depositTxSet: Set<string>;
  logCount: number;
  depositorSet: Set<string>;
  cumulativeAmountRaw: bigint;
  firstBlock: number;
  lastBlock: number;
  recentLogs: RawDepositLogCapture[];
}

interface RawEthTransaction {
  hash: string;
  from: string;
  to: string | null;
  input: Hex;
  type?: string;
  authorizationList?: Array<{
    chainId?: string;
    address?: string;
    nonce?: string;
  }>;
}

const DEPOSIT_METHOD_SELECTORS: Record<string, string> = {
  '0x58a997f6': 'depositERC20',
  '0x838b2520': 'depositERC20To',
  '0x22773943': 'bridgeERC20',
  '0xe11013dd': 'bridgeERC20To',
  '0x9a2ac6d5': 'depositETH',
  '0xb1a1a882': 'depositETHTo',
  '0x26d5a3b0': 'bridgeETH',
  '0xe9ae5c53': 'execute (Smart Account)',
  '0x51945447': 'execute (ERC-7821)',
  '0x765e827f': 'executeBatch',
  '0xac9650d8': 'multicall',
  '0x3593564c': 'execute (UniversalRouter)',
};

export function classifyAccountBytecode(
  address: string,
  rawCode: Hex | string | undefined
): AccountCodeClassification {
  const checksummed = safeChecksum(address) ?? address;
  const code = (rawCode || '0x').toLowerCase();

  // EIP-7702 delegation designator: 0xef0100 || 20-byte address (total 23 bytes = 48 hex chars with 0x)
  if (code.startsWith('0xef0100') && code.length === 48) {
    const rawDelegate = `0x${code.slice(8)}`;
    return {
      address: checksummed,
      kind: 'EIP7702_DELEGATED_EOA',
      delegateAddress: safeChecksum(rawDelegate) ?? rawDelegate,
      codeSizeBytes: 23,
    };
  }

  if (code !== '0x' && code.length > 2) {
    return {
      address: checksummed,
      kind: 'CONTRACT',
      delegateAddress: null,
      codeSizeBytes: Math.floor((code.length - 2) / 2),
    };
  }

  return {
    address: checksummed,
    kind: 'EOA',
    delegateAddress: null,
    codeSizeBytes: 0,
  };
}

function decodeDepositMethodSelector(input: Hex | string | undefined): {
  selector: string | null;
  label: string | null;
} {
  if (!input || input === '0x' || input.length < 10) {
    return { selector: null, label: null };
  }
  const sel = input.slice(0, 10).toLowerCase();
  return {
    selector: sel,
    label: DEPOSIT_METHOD_SELECTORS[sel] ?? sel,
  };
}

function topicToAddress(topic: string | undefined): Address | null {
  if (!topic || topic.length < 66) return null;
  try {
    return getAddress(`0x${topic.slice(-40)}`);
  } catch {
    return null;
  }
}

function safeChecksum(addr: string | null | undefined): string | null {
  if (!addr) return null;
  try {
    return getAddress(addr);
  } catch {
    return addr;
  }
}

function addrEq(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return a.toLowerCase() === b.toLowerCase();
}

function decodeFinalizeLogData(data: Hex): { to: Address | null; amount: bigint | null } {
  if (!data || data === '0x' || data.length < 130) {
    return { to: null, amount: null };
  }
  try {
    const [toAddr, amount] = decodeAbiParameters(
      [{ type: 'address' }, { type: 'uint256' }, { type: 'bytes' }],
      data
    );
    return { to: getAddress(toAddr), amount };
  } catch {
    try {
      const [toAddr, amount] = decodeAbiParameters(
        [{ type: 'address' }, { type: 'uint256' }],
        `0x${data.slice(2, 130)}` as Hex
      );
      return { to: getAddress(toAddr), amount };
    } catch {
      return { to: null, amount: null };
    }
  }
}

function decodeCdmInnerCalldata(data: Hex): {
  xDomainSender: string | null;
  xDomainTarget: string | null;
  fnName: string | null;
} {
  try {
    const cdmDec = decodeFunctionData({ abi: cdmRelayAbi, data });
    if (cdmDec.functionName === 'relayMessage') {
      if (cdmDec.args.length === 6) {
        const [, sender, target] = cdmDec.args as readonly [
          bigint,
          Address,
          Address,
          bigint,
          bigint,
          Hex,
        ];
        return {
          xDomainSender: getAddress(sender),
          xDomainTarget: getAddress(target),
          fnName: 'relayMessage(uint256,address,address,...)',
        };
      }
      if (cdmDec.args.length === 4) {
        const [target, sender] = cdmDec.args as readonly [Address, Address, Hex, bigint];
        return {
          xDomainSender: getAddress(sender),
          xDomainTarget: getAddress(target),
          fnName: 'relayMessage(address,address,bytes,uint256)',
        };
      }
    }
  } catch {
    // Ignore decode mismatch
  }
  return { xDomainSender: null, xDomainTarget: null, fnName: null };
}

export function decodeFinalizeTxSenders(
  rawLog: RawFinalizeLogCapture,
  decimals: number,
  tx: RawEthTransaction | null,
  fallbackL1Cdm: string | null
): ActualFinalizeSample {
  const base: ActualFinalizeSample = {
    txHash: rawLog.txHash,
    blockNumber: rawLog.blockNumber,
    eventName: rawLog.eventName,
    l1TokenAddress: rawLog.l1Token,
    l2TokenAddress: rawLog.l2Token,
    bridgeFrom: rawLog.bridgeFrom,
    bridgeTo: rawLog.bridgeTo,
    amountRaw: rawLog.amountRaw !== null ? rawLog.amountRaw.toString() : null,
    amountFormatted:
      rawLog.amountRaw !== null ? formatUnits(rawLog.amountRaw, decimals) : null,
    txFetched: Boolean(tx),
    l1TxFrom: tx ? safeChecksum(tx.from) : null,
    l1TxTo: tx ? safeChecksum(tx.to) : null,
    entryFunction: null,
    portalTxSender: null,
    portalTxTarget: null,
    xDomainSender: null,
    xDomainTarget: null,
    l1SbCaller: fallbackL1Cdm,
    decodeMethod: 'log_only',
  };

  if (!tx || !tx.input || tx.input === '0x') {
    return base;
  }

  // 1. Direct OptimismPortal.finalizeWithdrawalTransaction / ExternalProof
  try {
    const portalDec = decodeFunctionData({ abi: portalFinalizeAbi, data: tx.input });
    const withdrawalTx = portalDec.args[0];
    const portalSender = getAddress(withdrawalTx.sender);
    const portalTarget = getAddress(withdrawalTx.target);
    const innerCdm = decodeCdmInnerCalldata(withdrawalTx.data);

    return {
      ...base,
      entryFunction: portalDec.functionName,
      portalTxSender: portalSender,
      portalTxTarget: portalTarget,
      xDomainSender: innerCdm.xDomainSender,
      xDomainTarget: innerCdm.xDomainTarget,
      l1SbCaller: portalTarget,
      decodeMethod: 'portal_calldata',
    };
  } catch {
    // Try next format
  }

  // 2. Direct L1CrossDomainMessenger.relayMessage (Legacy OVM / Replay)
  const directCdm = decodeCdmInnerCalldata(tx.input);
  if (directCdm.xDomainSender) {
    return {
      ...base,
      entryFunction: directCdm.fnName ?? 'relayMessage',
      xDomainSender: directCdm.xDomainSender,
      xDomainTarget: directCdm.xDomainTarget,
      l1SbCaller: safeChecksum(tx.to) ?? fallbackL1Cdm,
      decodeMethod: 'cdm_calldata',
    };
  }

  // 3. Batch / Multicall / Relayer wrapper containing finalizeWithdrawalTransaction or relayMessage
  const rawHexLower = tx.input.slice(2).toLowerCase();
  for (const sel of [SEL_PORTAL_FINALIZE, SEL_PORTAL_FINALIZE_EXT]) {
    const idx = rawHexLower.indexOf(sel);
    if (idx >= 0 && idx % 2 === 0) {
      try {
        const sliced = `0x${tx.input.slice(2 + idx)}` as Hex;
        const portalDec = decodeFunctionData({ abi: portalFinalizeAbi, data: sliced });
        const withdrawalTx = portalDec.args[0];
        const portalSender = getAddress(withdrawalTx.sender);
        const portalTarget = getAddress(withdrawalTx.target);
        const innerCdm = decodeCdmInnerCalldata(withdrawalTx.data);
        return {
          ...base,
          entryFunction: `wrapped:${portalDec.functionName}`,
          portalTxSender: portalSender,
          portalTxTarget: portalTarget,
          xDomainSender: innerCdm.xDomainSender,
          xDomainTarget: innerCdm.xDomainTarget,
          l1SbCaller: portalTarget,
          decodeMethod: 'nested_calldata',
        };
      } catch {
        // Continue searching
      }
    }
  }

  const cdmIdx = rawHexLower.indexOf(SEL_CDM_RELAY_V1);
  if (cdmIdx >= 0 && cdmIdx % 2 === 0) {
    const sliced = `0x${tx.input.slice(2 + cdmIdx)}` as Hex;
    const nestedCdm = decodeCdmInnerCalldata(sliced);
    if (nestedCdm.xDomainSender) {
      return {
        ...base,
        entryFunction: 'wrapped:relayMessage',
        xDomainSender: nestedCdm.xDomainSender,
        xDomainTarget: nestedCdm.xDomainTarget,
        decodeMethod: 'nested_calldata',
      };
    }
  }

  base.entryFunction = tx.input.slice(0, 10);
  return base;
}

export async function fetchSinglePairFinalizeDetail(
  l1RpcUrl: string,
  proxyMode: ProxyMode,
  sample: ActualFinalizeSample,
  decimals: number,
  l1CdmAddress: string | null
): Promise<ActualFinalizeSample> {
  if (sample.txFetched) return sample;
  const client = new SmartRpcClient({ rpcUrl: l1RpcUrl, proxyMode });
  const tx = await client
    .call<RawEthTransaction | null>('eth_getTransactionByHash', [sample.txHash])
    .catch(() => null);

  return decodeFinalizeTxSenders(
    {
      txHash: sample.txHash,
      blockNumber: sample.blockNumber,
      eventName: sample.eventName,
      l1Token: sample.l1TokenAddress as Address,
      l2Token: sample.l2TokenAddress as Address,
      bridgeFrom: sample.bridgeFrom as Address,
      bridgeTo: (sample.bridgeTo as Address | null) ?? null,
      amountRaw: sample.amountRaw !== null ? BigInt(sample.amountRaw) : null,
    },
    decimals,
    tx,
    l1CdmAddress
  );
}

async function fetchMainnetTokenUsdPrices(l1Tokens: Address[]): Promise<Map<string, number>> {
  const priceMap = new Map<string, number>();
  if (l1Tokens.length === 0) return priceMap;

  const CHUNK = 90;
  for (let i = 0; i < l1Tokens.length; i += CHUNK) {
    const slice = l1Tokens.slice(i, i + CHUNK);
    const coinsParam = slice.map((a) => `ethereum:${a}`).join(',');
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4500);
      const res = await fetch(`https://coins.llama.fi/prices/current/${coinsParam}`, {
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (!res.ok) continue;
      const data = (await res.json()) as {
        coins?: Record<string, { price?: number; confidence?: number }>;
      };
      if (data?.coins) {
        for (const [key, val] of Object.entries(data.coins)) {
          const addr = key.replace(/^ethereum:/i, '').toLowerCase();
          if (
            typeof val.price === 'number' &&
            Number.isFinite(val.price) &&
            val.price >= 0 &&
            (val.confidence === undefined || val.confidence >= 0.85)
          ) {
            priceMap.set(addr, val.price);
          }
        }
      }
    } catch {
      // Price enrichment is optional; ignore network failures seamlessly
    }
  }
  return priceMap;
}

async function batchGetTransactionsByHash(
  l1Client: SmartRpcClient,
  txHashes: string[]
): Promise<Map<string, RawEthTransaction>> {
  const map = new Map<string, RawEthTransaction>();
  if (txHashes.length === 0) return map;

  const unique = Array.from(new Set(txHashes.map((h) => h.toLowerCase())));
  const results = await l1Client.batchCall<RawEthTransaction>(
    unique.map((hash) => ({
      method: 'eth_getTransactionByHash',
      params: [hash],
    })),
    60
  );

  unique.forEach((hash, idx) => {
    const tx = results[idx];
    if (tx) {
      map.set(hash, tx);
    }
  });

  return map;
}

function buildDepositTxRecords(
  logs: RawDepositLogCapture[],
  txMap: Map<string, RawEthTransaction>,
  l1CodeMap: Map<string, Hex>,
  l2CodeMap: Map<string, Hex>,
  l1MetaLookup: Map<string, { symbol: string; decimals: number; priceUsd: number | null }>,
  l2SymbolLookup: Map<string, string>
): DepositTxRecord[] {
  return logs.map((log) => {
    const tx = txMap.get(log.txHash.toLowerCase()) ?? null;
    const l1Meta = l1MetaLookup.get(log.l1Token.toLowerCase());
    const decimals = l1Meta?.decimals ?? 18;
    const l1Symbol = l1Meta?.symbol ?? 'UNKNOWN';
    const l2Symbol = l2SymbolLookup.get(log.l2Token.toLowerCase()) ?? 'UNKNOWN';

    const amountRawBig = log.amountRaw ?? 0n;
    const amountFormatted = formatUnits(amountRawBig, decimals);
    const amountNum = Number(amountFormatted);
    const amountUsd =
      l1Meta?.priceUsd !== null &&
      l1Meta?.priceUsd !== undefined &&
      Number.isFinite(amountNum)
        ? amountNum * l1Meta.priceUsd
        : null;

    const l1TxFrom = tx ? safeChecksum(tx.from) : null;
    const l1TxTo = tx ? safeChecksum(tx.to) : null;
    const txType = tx?.type ? String(tx.type) : null;
    const { selector: txMethodSelector, label: txMethodLabel } = decodeDepositMethodSelector(
      tx?.input
    );

    const authTargets = Array.isArray(tx?.authorizationList)
      ? Array.from(
          new Set(
            tx.authorizationList
              .map((a) => safeChecksum(a?.address))
              .filter((a): a is string => Boolean(a))
          )
        )
      : [];
    const authorizationCount = Array.isArray(tx?.authorizationList)
      ? tx.authorizationList.length
      : 0;

    const isType4Tx =
      txType?.toLowerCase() === '0x4' ||
      txType?.toLowerCase() === '0x04' ||
      authorizationCount > 0;

    const l1TxFromAccount = l1TxFrom
      ? classifyAccountBytecode(l1TxFrom, l1CodeMap.get(l1TxFrom.toLowerCase()))
      : null;

    const eventFromCode = l1CodeMap.get(log.eventFrom.toLowerCase());
    const eventFromAccount =
      eventFromCode !== undefined ? classifyAccountBytecode(log.eventFrom, eventFromCode) : null;

    const l2ToCode = log.eventTo ? l2CodeMap.get(log.eventTo.toLowerCase()) : undefined;
    const l2ToAccount =
      log.eventTo && l2ToCode !== undefined
        ? classifyAccountBytecode(log.eventTo, l2ToCode)
        : null;

    const hasDelegatedAccount =
      l1TxFromAccount?.kind === 'EIP7702_DELEGATED_EOA' ||
      eventFromAccount?.kind === 'EIP7702_DELEGATED_EOA' ||
      l2ToAccount?.kind === 'EIP7702_DELEGATED_EOA';

    let eip7702Verdict: Eip7702Verdict = 'UNINSPECTED';
    if (isType4Tx && hasDelegatedAccount) {
      eip7702Verdict = 'TYPE4_AND_DELEGATED';
    } else if (isType4Tx) {
      eip7702Verdict = 'TYPE4_SETCODE_TX';
    } else if (hasDelegatedAccount) {
      eip7702Verdict = 'DELEGATED_EOA';
    } else if (l1TxFromAccount?.kind === 'CONTRACT' || eventFromAccount?.kind === 'CONTRACT') {
      eip7702Verdict = 'SMART_CONTRACT';
    } else if (l1TxFromAccount?.kind === 'EOA' || eventFromAccount?.kind === 'EOA') {
      eip7702Verdict = 'STANDARD_EOA';
    }

    const delegateSet = new Set<string>(authTargets);
    if (l1TxFromAccount?.delegateAddress) delegateSet.add(l1TxFromAccount.delegateAddress);
    if (eventFromAccount?.delegateAddress) delegateSet.add(eventFromAccount.delegateAddress);
    if (l2ToAccount?.delegateAddress) delegateSet.add(l2ToAccount.delegateAddress);

    return {
      txHash: log.txHash,
      blockNumber: log.blockNumber,
      logIndex: log.logIndex,
      eventName: log.eventName,
      l1TokenAddress: log.l1Token,
      l1Symbol,
      l2TokenAddress: log.l2Token,
      l2Symbol,
      decimals,
      amountRaw: amountRawBig.toString(),
      amountFormatted,
      amountUsd,
      eventFrom: log.eventFrom,
      eventTo: log.eventTo,
      l1TxFrom,
      l1TxTo,
      txType,
      txMethodSelector,
      txMethodLabel,
      authorizationCount,
      authorizationTargets: authTargets,
      l1TxFromAccount,
      eventFromAccount,
      l2ToAccount,
      eip7702Verdict,
      isEip7702: isType4Tx || hasDelegatedAccount,
      eip7702DelegateAddresses: Array.from(delegateSet),
    };
  });
}

async function readFirstValidAddress(
  client: SmartRpcClient,
  target: Address,
  fnNames: Array<
    | 'OTHER_BRIDGE'
    | 'otherBridge'
    | 'MESSENGER'
    | 'messenger'
    | 'OTHER_MESSENGER'
    | 'otherMessenger'
    | 'PORTAL'
    | 'portal'
    | 'superchainConfig'
    | 'guardian'
    | 'disputeGameFactory'
  >
): Promise<Address | null> {
  const results = await client.aggregateCalls(
    fnNames.map((fn) => ({
      target,
      callData: encodeFunctionData({ abi: bridgeDiscoveryAbi, functionName: fn }),
    }))
  );
  for (const r of results) {
    if (r.success) {
      const addr = decodeAddress(r.returnData);
      if (addr) return addr;
    }
  }
  return null;
}

async function findContractDeployBlock(
  l1Client: SmartRpcClient,
  contractAddress: Address,
  latestBlock: bigint
): Promise<bigint> {
  const codeAtLatest = await l1Client.call<Hex>('eth_getCode', [contractAddress, 'latest']);
  if (!codeAtLatest || codeAtLatest === '0x') {
    throw new Error(
      `L1コントラクト (${contractAddress}) にバイトコードが存在しません。L1 RPC と L2 RPC のネットワーク整合性（Mainnet / Sepolia 等）を確認してください。`
    );
  }

  let lo = 0n;
  let hi = latestBlock;
  while (lo < hi) {
    const mid = (lo + hi) >> 1n;
    const code = await l1Client
      .call<Hex>('eth_getCode', [contractAddress, `0x${mid.toString(16)}`])
      .catch(() => '0x' as Hex);
    if (code && code !== '0x' && code.length > 2) {
      hi = mid;
    } else {
      lo = mid + 1n;
    }
  }
  return lo;
}

export async function runL1SbInspection(
  config: RpcConfig,
  onProgress: (state: ScanProgressState) => void,
  signal?: AbortSignal
): Promise<InspectionResult> {
  const startedAt = Date.now();
  let rpcRequestsCount = 0;
  const recentLogs: string[] = [];

  const pushLog = (line: string) => {
    recentLogs.push(line);
    if (recentLogs.length > 8) recentLogs.shift();
  };

  const emitProgress = (partial: Partial<ScanProgressState>) => {
    onProgress({
      phase: partial.phase ?? 'discovering',
      percent: partial.percent ?? 0,
      message: partial.message ?? '',
      scannedBlocks: partial.scannedBlocks ?? 0,
      totalBlocksToScan: partial.totalBlocksToScan ?? 0,
      logsFound: partial.logsFound ?? 0,
      finalizeLogsFound: partial.finalizeLogsFound ?? 0,
      uniquePairsFound: partial.uniquePairsFound ?? 0,
      rpcRequestsCount,
      elapsedMs: Date.now() - startedAt,
      recentLogs: [...recentLogs],
      error: partial.error,
    });
  };

  const onRequest = () => {
    rpcRequestsCount++;
  };

  const l1Client = new SmartRpcClient({
    rpcUrl: config.l1RpcUrl,
    proxyMode: config.proxyMode,
    signal,
    onRequest,
  });

  const l2Client = new SmartRpcClient({
    rpcUrl: config.l2RpcUrl,
    proxyMode: config.proxyMode,
    signal,
    onRequest,
  });

  pushLog('L1 / L2 RPC 接続と Chain ID・最新ブロックを検証中...');
  emitProgress({
    phase: 'discovering',
    percent: 4,
    message: 'L1 / L2 チェーン情報と OP Stack プリデプロイからブリッジ構成を自動検出しています...',
  });

  const [l1ChainIdHex, l1BlockHex, l2ChainIdHex, l2BlockHex] = await Promise.all([
    l1Client.call<Hex>('eth_chainId'),
    l1Client.call<Hex>('eth_blockNumber'),
    l2Client.call<Hex>('eth_chainId'),
    l2Client.call<Hex>('eth_blockNumber'),
  ]);

  const l1ChainId = Number(BigInt(l1ChainIdHex));
  const l1LatestBlock = BigInt(l1BlockHex);
  const l2ChainId = Number(BigInt(l2ChainIdHex));
  const l2LatestBlock = BigInt(l2BlockHex);

  const l1ChainInfo = getChainMeta(l1ChainId);
  const l2ChainInfo = getChainMeta(l2ChainId);

  const l1Chain: ChainEndpointMeta = {
    chainId: l1ChainId,
    name: l1ChainInfo.name,
    latestBlock: Number(l1LatestBlock),
    explorerUrl: l1ChainInfo.explorerUrl,
  };

  const l2Chain: ChainEndpointMeta = {
    chainId: l2ChainId,
    name: l2ChainInfo.name,
    latestBlock: Number(l2LatestBlock),
    explorerUrl: l2ChainInfo.explorerUrl,
  };

  pushLog(
    `接続確認: ${l1Chain.name} (#${l1Chain.latestBlock}) ↔ ${l2Chain.name} (#${l2Chain.latestBlock})`
  );

  // Discover L1SB and L1CDM from L2 predeploys
  const [reportedOtherBridge, reportedOtherMessenger] = await Promise.all([
    readFirstValidAddress(l2Client, L2_STANDARD_BRIDGE_PREDEPLOY, ['OTHER_BRIDGE', 'otherBridge']),
    readFirstValidAddress(l2Client, L2_CROSS_DOMAIN_MESSENGER_PREDEPLOY, [
      'OTHER_MESSENGER',
      'otherMessenger',
    ]),
  ]);

  let l1SbAddress: Address | null = null;
  const trimmedOverride = config.l1SbOverride?.trim() ?? '';
  if (trimmedOverride) {
    if (!isAddress(trimmedOverride)) {
      throw new Error(`指定された L1SB アドレス (${config.l1SbOverride}) の形式が不正です。`);
    }
    l1SbAddress = getAddress(trimmedOverride);
  } else {
    l1SbAddress = reportedOtherBridge;
  }

  if (!l1SbAddress) {
    throw new Error(
      'L2StandardBridge (0x4200...0010) から L1StandardBridge アドレスを自動取得できませんでした。OP Stack 準拠の L2 RPC であるか確認するか、L1SB アドレスを手動指定してください。'
    );
  }

  // Read L1SB wiring & state
  const [l1SbMessenger, l1SbOtherBridge, l1SbPausedRes, l1SbEthHex] = await Promise.all([
    readFirstValidAddress(l1Client, l1SbAddress, ['MESSENGER', 'messenger']),
    readFirstValidAddress(l1Client, l1SbAddress, ['OTHER_BRIDGE', 'otherBridge']),
    l1Client.ethCall(l1SbAddress, CALL_PAUSED),
    l1Client.call<Hex>('eth_getBalance', [l1SbAddress, 'latest']),
  ]);

  const l1SbPaused = l1SbPausedRes.success ? decodeBool(l1SbPausedRes.returnData) : null;
  const l1SbEthWei = BigInt(l1SbEthHex);

  const l1CdmAddress = reportedOtherMessenger ?? l1SbMessenger;
  if (!l1CdmAddress) {
    throw new Error('L1CrossDomainMessenger (L1CDM) アドレスを特定できませんでした。');
  }

  // Read L1CDM state & OptimismPortal
  const [portalAddress, l1CdmOtherMessenger, l1CdmSuperchainConfig, l1CdmPausedRes] =
    await Promise.all([
      readFirstValidAddress(l1Client, l1CdmAddress, ['PORTAL', 'portal']),
      readFirstValidAddress(l1Client, l1CdmAddress, ['OTHER_MESSENGER', 'otherMessenger']),
      readFirstValidAddress(l1Client, l1CdmAddress, ['superchainConfig']),
      l1Client.ethCall(l1CdmAddress, CALL_PAUSED),
    ]);

  const l1CdmPaused = l1CdmPausedRes.success ? decodeBool(l1CdmPausedRes.returnData) : null;

  // Read OptimismPortal state if present
  let portalPaused: boolean | null = null;
  let portalGuardian: Address | null = null;
  let portalSuperchainConfig: Address | null = null;
  let disputeGameFactory: Address | null = null;
  let respectedGameType: number | null = null;
  let proofMaturityDelaySeconds: number | null = null;
  let disputeGameFinalityDelaySeconds: number | null = null;
  let portalEthWei: bigint | null = null;
  let ethLockboxAddress: Address | null = null;
  let ethLockboxBalanceWei: bigint | null = null;

  if (portalAddress) {
    const [portalCalls, pEthHex] = await Promise.all([
      l1Client.aggregateCalls([
        { target: portalAddress, callData: CALL_PAUSED },
        {
          target: portalAddress,
          callData: encodeFunctionData({ abi: bridgeDiscoveryAbi, functionName: 'guardian' }),
        },
        {
          target: portalAddress,
          callData: encodeFunctionData({
            abi: bridgeDiscoveryAbi,
            functionName: 'superchainConfig',
          }),
        },
        {
          target: portalAddress,
          callData: encodeFunctionData({
            abi: bridgeDiscoveryAbi,
            functionName: 'disputeGameFactory',
          }),
        },
        {
          target: portalAddress,
          callData: encodeFunctionData({
            abi: bridgeDiscoveryAbi,
            functionName: 'respectedGameType',
          }),
        },
        {
          target: portalAddress,
          callData: encodeFunctionData({
            abi: bridgeDiscoveryAbi,
            functionName: 'proofMaturityDelaySeconds',
          }),
        },
        {
          target: portalAddress,
          callData: encodeFunctionData({
            abi: bridgeDiscoveryAbi,
            functionName: 'disputeGameFinalityDelaySeconds',
          }),
        },
        {
          target: portalAddress,
          callData: encodeFunctionData({
            abi: bridgeDiscoveryAbi,
            functionName: 'ethLockbox',
          }),
        },
      ]),
      l1Client.call<Hex>('eth_getBalance', [portalAddress, 'latest']),
    ]);

    portalPaused = portalCalls[0].success ? decodeBool(portalCalls[0].returnData) : null;
    portalGuardian = portalCalls[1].success ? decodeAddress(portalCalls[1].returnData) : null;
    portalSuperchainConfig = portalCalls[2].success
      ? decodeAddress(portalCalls[2].returnData)
      : null;
    disputeGameFactory = portalCalls[3].success ? decodeAddress(portalCalls[3].returnData) : null;
    const rgtBig = portalCalls[4].success ? decodeUint256(portalCalls[4].returnData) : null;
    respectedGameType = rgtBig !== null ? Number(rgtBig) : null;
    const pmdBig = portalCalls[5].success ? decodeUint256(portalCalls[5].returnData) : null;
    proofMaturityDelaySeconds = pmdBig !== null ? Number(pmdBig) : null;
    const dgfdBig = portalCalls[6].success ? decodeUint256(portalCalls[6].returnData) : null;
    disputeGameFinalityDelaySeconds = dgfdBig !== null ? Number(dgfdBig) : null;
    ethLockboxAddress = portalCalls[7]?.success ? decodeAddress(portalCalls[7].returnData) : null;
    portalEthWei = BigInt(pEthHex);

    if (ethLockboxAddress) {
      const lbHex = await l1Client
        .call<Hex>('eth_getBalance', [ethLockboxAddress, 'latest'])
        .catch(() => null);
      if (lbHex) {
        ethLockboxBalanceWei = BigInt(lbHex);
      }
    }
  }

  pushLog(
    `特定完了: L1SB ${l1SbAddress.slice(0, 10)}… / L1CDM ${l1CdmAddress.slice(0, 10)}… / Portal ${portalAddress ? portalAddress.slice(0, 10) + '…' : 'N/A'}`
  );

  // Binary search L1SB deploy block
  emitProgress({
    phase: 'finding_deploy_block',
    percent: 10,
    message: `L1SB (${l1SbAddress}) のデプロイブロックを二分探索で特定しています...`,
  });

  const deployBlock = await findContractDeployBlock(l1Client, l1SbAddress, l1LatestBlock);
  const totalBlocksBig = l1LatestBlock >= deployBlock ? l1LatestBlock - deployBlock + 1n : 1n;
  const totalBlocksNum = Number(totalBlocksBig);

  pushLog(
    `L1SB デプロイブロック特定: #${deployBlock.toString()} (対象範囲 ${totalBlocksNum.toLocaleString()} blocks)`
  );

  // Phase 2: Parallel Adaptive Log Enumeration (Deposits + Withdrawal Finalizations simultaneously!)
  const segmentCount = Math.max(1, Math.min(12, Math.ceil(totalBlocksNum / 750_000)));
  const segments: Array<{ start: bigint; end: bigint; scanned: number }> = [];
  const stepSize = totalBlocksBig / BigInt(segmentCount);

  for (let i = 0; i < segmentCount; i++) {
    const s = deployBlock + BigInt(i) * stepSize;
    const e = i === segmentCount - 1 ? l1LatestBlock : deployBlock + BigInt(i + 1) * stepSize - 1n;
    if (s <= e) {
      segments.push({ start: s, end: e, scanned: 0 });
    }
  }

  const pairMap = new Map<string, DiscoveredPairAccum>();
  const tokenDepositMap = new Map<string, TokenDepositAccum>();
  const tokenFinalizeMap = new Map<
    string,
    { txSet: Set<string>; cumulativeAmountRaw: bigint }
  >();
  const globalRecentDepositLogs: RawDepositLogCapture[] = [];
  let totalDepositTransactions = 0;
  let totalFinalizeTransactions = 0;
  let globalLatestFinalizeLog: RawFinalizeLogCapture | null = null;

  const pushBoundedRecentDeposit = (
    arr: RawDepositLogCapture[],
    item: RawDepositLogCapture,
    maxLen: number
  ) => {
    arr.push(item);
    if (arr.length > maxLen * 2) {
      arr.sort((a, b) => b.blockNumber - a.blockNumber || b.logIndex - a.logIndex);
      arr.length = maxLen;
    }
  };

  const ALL_BRIDGE_TOPICS = [
    TOPIC_ERC20_DEPOSIT_INITIATED,
    TOPIC_ERC20_BRIDGE_INITIATED,
    TOPIC_ERC20_WITHDRAWAL_FINALIZED,
    TOPIC_ERC20_BRIDGE_FINALIZED,
  ];

  const updateScanProgress = () => {
    const scannedBlocks = segments.reduce((acc, seg) => acc + seg.scanned, 0);
    const ratio = Math.min(1, scannedBlocks / Math.max(1, totalBlocksNum));
    const percent = Math.round(12 + ratio * 55); // 12% -> 67%
    emitProgress({
      phase: 'scanning_logs',
      percent,
      message: `L1SB デポジット & ファイナライズログ走査中 (${Math.round(ratio * 100)}%) — ペア ${pairMap.size} 組 / Deposit ${totalDepositTransactions.toLocaleString()} 件`,
      scannedBlocks,
      totalBlocksToScan: totalBlocksNum,
      logsFound: totalDepositTransactions,
      finalizeLogsFound: totalFinalizeTransactions,
      uniquePairsFound: pairMap.size,
    });
  };

  updateScanProgress();

  let sharedMaxRangeHint: bigint | null = null;
  let nextSegIdx = 0;
  const workerCount = Math.min(Math.max(1, config.concurrency || 5), segments.length);

  const ingestLogs = (logs: RawLogEntry[]) => {
    for (const log of logs) {
      const topic0 = (log.topics?.[0] || '').toLowerCase();
      const l1Tok = topicToAddress(log.topics?.[1]);
      const l2Tok = topicToAddress(log.topics?.[2]);
      if (!l1Tok || !l2Tok) continue;

      const key = `${l1Tok.toLowerCase()}:${l2Tok.toLowerCase()}`;
      const blk = Number(BigInt(log.blockNumber));
      const logIdx = log.logIndex ? Number(BigInt(log.logIndex)) : 0;
      const txKey = log.transactionHash.toLowerCase();

      let entry = pairMap.get(key);
      if (!entry) {
        entry = {
          l1Token: l1Tok,
          l2Token: l2Tok,
          depositTxSet: new Set<string>(),
          finalizeTxSet: new Set<string>(),
          latestFinalizeLog: null,
          firstBlock: blk,
          lastBlock: blk,
        };
        pairMap.set(key, entry);
      }

      if (blk < entry.firstBlock) entry.firstBlock = blk;
      if (blk > entry.lastBlock) entry.lastBlock = blk;

      const isFinalize =
        topic0 === TOPIC_ERC20_WITHDRAWAL_FINALIZED.toLowerCase() ||
        topic0 === TOPIC_ERC20_BRIDGE_FINALIZED.toLowerCase();

      if (isFinalize) {
        if (!entry.finalizeTxSet.has(txKey)) {
          entry.finalizeTxSet.add(txKey);
          totalFinalizeTransactions++;
        }
        const fromAddr =
          topicToAddress(log.topics?.[3]) ??
          ('0x0000000000000000000000000000000000000000' as Address);
        const { to: toAddr, amount } = decodeFinalizeLogData(log.data);
        const eventName =
          topic0 === TOPIC_ERC20_BRIDGE_FINALIZED.toLowerCase()
            ? 'ERC20BridgeFinalized'
            : 'ERC20WithdrawalFinalized';

        const tokFinKey = l1Tok.toLowerCase();
        let finEntry = tokenFinalizeMap.get(tokFinKey);
        if (!finEntry) {
          finEntry = { txSet: new Set<string>(), cumulativeAmountRaw: 0n };
          tokenFinalizeMap.set(tokFinKey, finEntry);
        }
        finEntry.txSet.add(txKey);
        if (amount !== null) {
          finEntry.cumulativeAmountRaw += amount;
        }

        if (!entry.latestFinalizeLog || blk >= entry.latestFinalizeLog.blockNumber) {
          entry.latestFinalizeLog = {
            txHash: log.transactionHash,
            blockNumber: blk,
            eventName,
            l1Token: l1Tok,
            l2Token: l2Tok,
            bridgeFrom: fromAddr,
            bridgeTo: toAddr,
            amountRaw: amount,
          };
        }

        if (!globalLatestFinalizeLog || blk >= globalLatestFinalizeLog.blockNumber) {
          globalLatestFinalizeLog = entry.latestFinalizeLog;
        }
      } else {
        if (!entry.depositTxSet.has(txKey)) {
          entry.depositTxSet.add(txKey);
          totalDepositTransactions++;
        }

        const eventFrom =
          topicToAddress(log.topics?.[3]) ??
          ('0x0000000000000000000000000000000000000000' as Address);
        const { to: eventTo, amount } = decodeFinalizeLogData(log.data);
        const eventName =
          topic0 === TOPIC_ERC20_BRIDGE_INITIATED.toLowerCase()
            ? 'ERC20BridgeInitiated'
            : 'ERC20DepositInitiated';

        const tokKey = l1Tok.toLowerCase();
        let tokAccum = tokenDepositMap.get(tokKey);
        if (!tokAccum) {
          tokAccum = {
            l1Token: l1Tok,
            l2Tokens: new Set<string>(),
            depositTxSet: new Set<string>(),
            logCount: 0,
            depositorSet: new Set<string>(),
            cumulativeAmountRaw: 0n,
            firstBlock: blk,
            lastBlock: blk,
            recentLogs: [],
          };
          tokenDepositMap.set(tokKey, tokAccum);
        }

        tokAccum.l2Tokens.add(l2Tok);
        tokAccum.depositTxSet.add(txKey);
        tokAccum.logCount++;
        tokAccum.depositorSet.add(eventFrom.toLowerCase());
        if (amount !== null) tokAccum.cumulativeAmountRaw += amount;
        if (blk < tokAccum.firstBlock) tokAccum.firstBlock = blk;
        if (blk > tokAccum.lastBlock) tokAccum.lastBlock = blk;

        const depCapture: RawDepositLogCapture = {
          txHash: log.transactionHash,
          blockNumber: blk,
          logIndex: logIdx,
          eventName,
          l1Token: l1Tok,
          l2Token: l2Tok,
          eventFrom,
          eventTo,
          amountRaw: amount,
        };
        pushBoundedRecentDeposit(tokAccum.recentLogs, depCapture, 10);
        pushBoundedRecentDeposit(globalRecentDepositLogs, depCapture, 220);
      }
    }
  };

  const scanSegment = async (seg: { start: bigint; end: bigint; scanned: number }) => {
    let cur = seg.start;
    let currentWindow: bigint = sharedMaxRangeHint ?? seg.end - seg.start + 1n;

    while (cur <= seg.end) {
      if (signal?.aborted) {
        throw new DOMException('Scan cancelled by user', 'AbortError');
      }

      const targetEnd = cur + currentWindow - 1n > seg.end ? seg.end : cur + currentWindow - 1n;

      const res = await l1Client.callRaw<RawLogEntry[]>('eth_getLogs', [
        {
          address: l1SbAddress,
          fromBlock: `0x${cur.toString(16)}`,
          toBlock: `0x${targetEnd.toString(16)}`,
          topics: [ALL_BRIDGE_TOPICS],
        },
      ]);

      if (!res.error && Array.isArray(res.result)) {
        ingestLogs(res.result);
        cur = targetEnd + 1n;
        seg.scanned = Number(cur - seg.start);
        updateScanProgress();
        if (!sharedMaxRangeHint && currentWindow < 500_000n) {
          currentWindow = currentWindow * 2n;
        }
        continue;
      }

      const errMsg = res.error?.message ?? 'eth_getLogs error';
      const alchemyHint = errMsg.match(/\[(0x[0-9a-fA-F]+),\s*(0x[0-9a-fA-F]+)\]/);
      if (alchemyHint) {
        const hintedEnd = BigInt(alchemyHint[2]);
        if (hintedEnd >= cur && hintedEnd <= targetEnd) {
          const subRes = await l1Client.callRaw<RawLogEntry[]>('eth_getLogs', [
            {
              address: l1SbAddress,
              fromBlock: `0x${cur.toString(16)}`,
              toBlock: `0x${hintedEnd.toString(16)}`,
              topics: [ALL_BRIDGE_TOPICS],
            },
          ]);
          if (!subRes.error && Array.isArray(subRes.result)) {
            ingestLogs(subRes.result);
            cur = hintedEnd + 1n;
            seg.scanned = Number(cur - seg.start);
            updateScanProgress();
            continue;
          }
        }
      }

      const explicitBlockCap = errMsg.match(/(\d[\d,]*)\s*block\s*range/i);
      if (explicitBlockCap && !errMsg.includes('cap of 10K logs')) {
        const parsedCap = BigInt(explicitBlockCap[1].replace(/,/g, ''));
        if (parsedCap > 0n && parsedCap < currentWindow) {
          currentWindow = parsedCap;
          sharedMaxRangeHint = parsedCap;
          continue;
        }
      }

      if (targetEnd === cur) {
        throw new Error(`ブロック #${cur.toString()} のログ取得に失敗しました: ${errMsg}`);
      }
      currentWindow = (targetEnd - cur + 1n) >> 1n;
      if (currentWindow < 1n) currentWindow = 1n;
    }
  };

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextSegIdx < segments.length) {
        const idx = nextSegIdx++;
        await scanSegment(segments[idx]);
      }
    })
  );

  const pairEntries = Array.from(pairMap.values());
  pushLog(
    `ログ走査完了: デポジット ${totalDepositTransactions.toLocaleString()} 件 / ファイナライズ ${totalFinalizeTransactions.toLocaleString()} 件 / 固有ペア ${pairEntries.length} 組`
  );

  // Phase 3: Multicall Enrichment on L1 and L2 + Optional USD Pricing
  emitProgress({
    phase: 'enriching_tokens',
    percent: 72,
    message: `${pairEntries.length} 組のペアに対し L1SB.deposits / L1実残高 / L2供給量・市場価格を一括照会中...`,
    scannedBlocks: totalBlocksNum,
    totalBlocksToScan: totalBlocksNum,
    logsFound: totalDepositTransactions,
    finalizeLogsFound: totalFinalizeTransactions,
    uniquePairsFound: pairEntries.length,
  });

  const uniqueL1Tokens = Array.from(
    new Map(pairEntries.map((p) => [p.l1Token.toLowerCase(), p.l1Token])).values()
  );
  const uniqueL2Tokens = Array.from(
    new Map(pairEntries.map((p) => [p.l2Token.toLowerCase(), p.l2Token])).values()
  );

  const depositCalls = pairEntries.map((p) => ({
    target: l1SbAddress,
    callData: encodeFunctionData({
      abi: bridgeDiscoveryAbi,
      functionName: 'deposits',
      args: [p.l1Token, p.l2Token],
    }),
  }));

  const l1TokenCalls = uniqueL1Tokens.flatMap((tok) => [
    { target: tok, callData: CALL_SYMBOL },
    { target: tok, callData: CALL_NAME },
    { target: tok, callData: CALL_DECIMALS },
    {
      target: tok,
      callData: encodeFunctionData({
        abi: erc20ProbeAbi,
        functionName: 'balanceOf',
        args: [l1SbAddress],
      }),
    },
    { target: tok, callData: CALL_PAUSED },
  ]);

  const l2TokenCalls = uniqueL2Tokens.flatMap((tok) => [
    { target: tok, callData: CALL_SYMBOL },
    { target: tok, callData: CALL_NAME },
    { target: tok, callData: CALL_DECIMALS },
    { target: tok, callData: CALL_TOTAL_SUPPLY },
    { target: tok, callData: CALL_REMOTE_TOKEN },
    { target: tok, callData: CALL_L1_TOKEN },
    { target: tok, callData: CALL_BRIDGE_UPPER },
    { target: tok, callData: CALL_L2_BRIDGE },
    { target: tok, callData: CALL_BRIDGE_LOWER },
  ]);

  const [depositResults, l1MetaResults, l2MetaResults, l1CodeMap, l2CodeMap, usdPriceMap] =
    await Promise.all([
      l1Client.aggregateCalls(depositCalls),
      l1Client.aggregateCalls(l1TokenCalls),
      l2Client.aggregateCalls(l2TokenCalls),
      l1Client.batchHasCode(uniqueL1Tokens),
      l2Client.batchHasCode(uniqueL2Tokens),
      l1ChainId === 1 ? fetchMainnetTokenUsdPrices(uniqueL1Tokens) : Promise.resolve(new Map<string, number>()),
    ]);

  // Parse L1 Token Map
  interface ParsedL1Token {
    address: Address;
    symbol: string;
    name: string;
    decimals: number;
    hasCode: boolean;
    bridgeBalance: bigint;
    paused: boolean | null;
    priceUsd: number | null;
  }

  const l1TokenMap = new Map<string, ParsedL1Token>();
  uniqueL1Tokens.forEach((tok, i) => {
    const base = i * 5;
    const symRes = l1MetaResults[base];
    const nameRes = l1MetaResults[base + 1];
    const decRes = l1MetaResults[base + 2];
    const balRes = l1MetaResults[base + 3];
    const pauseRes = l1MetaResults[base + 4];

    const hasCode = l1CodeMap.get(tok.toLowerCase()) ?? true;
    const symbol = symRes?.success
      ? decodeStringOrBytes32(symRes.returnData, 'UNKNOWN')
      : hasCode
        ? 'UNKNOWN'
        : 'EOA/NONE';
    const name = nameRes?.success
      ? decodeStringOrBytes32(nameRes.returnData, 'Unknown Token')
      : 'Unknown Token';
    const decimals = decRes?.success ? decodeUint8(decRes.returnData, 18) : 18;
    const bridgeBalance = (balRes?.success ? decodeUint256(balRes.returnData) : null) ?? 0n;
    const paused = pauseRes?.success ? decodeBool(pauseRes.returnData) : null;
    const priceUsd = usdPriceMap.get(tok.toLowerCase()) ?? null;

    l1TokenMap.set(tok.toLowerCase(), {
      address: tok,
      symbol,
      name,
      decimals,
      hasCode,
      bridgeBalance,
      paused,
      priceUsd,
    });
  });

  // Parse L2 Token Map
  interface ParsedL2Token {
    address: Address;
    symbol: string;
    name: string;
    decimals: number;
    hasCode: boolean;
    totalSupply: bigint;
    remoteToken: Address | null;
    bridge: Address | null;
  }

  const l2TokenMap = new Map<string, ParsedL2Token>();
  uniqueL2Tokens.forEach((tok, i) => {
    const base = i * 9;
    const symRes = l2MetaResults[base];
    const nameRes = l2MetaResults[base + 1];
    const decRes = l2MetaResults[base + 2];
    const supRes = l2MetaResults[base + 3];
    const rem1 = l2MetaResults[base + 4];
    const rem2 = l2MetaResults[base + 5];
    const br1 = l2MetaResults[base + 6];
    const br2 = l2MetaResults[base + 7];
    const br3 = l2MetaResults[base + 8];

    const hasCode = l2CodeMap.get(tok.toLowerCase()) ?? false;
    const symbol =
      hasCode && symRes?.success
        ? decodeStringOrBytes32(symRes.returnData, 'UNKNOWN')
        : hasCode
          ? 'UNKNOWN'
          : 'UNDEPLOYED';
    const name =
      hasCode && nameRes?.success
        ? decodeStringOrBytes32(nameRes.returnData, 'Unknown L2 Token')
        : hasCode
          ? 'Unknown L2 Token'
          : 'No Contract on L2';
    const decimals = hasCode && decRes?.success ? decodeUint8(decRes.returnData, 18) : 18;
    const totalSupply =
      (hasCode && supRes?.success ? decodeUint256(supRes.returnData) : null) ?? 0n;

    const remoteToken =
      (hasCode && rem1?.success ? decodeAddress(rem1.returnData) : null) ??
      (hasCode && rem2?.success ? decodeAddress(rem2.returnData) : null);

    const bridge =
      (hasCode && br1?.success ? decodeAddress(br1.returnData) : null) ??
      (hasCode && br2?.success ? decodeAddress(br2.returnData) : null) ??
      (hasCode && br3?.success ? decodeAddress(br3.returnData) : null);

    l2TokenMap.set(tok.toLowerCase(), {
      address: tok,
      symbol,
      name,
      decimals,
      hasCode,
      totalSupply,
      remoteToken,
      bridge,
    });
  });

  const pairDepositsRaw: bigint[] = pairEntries.map((_, idx) => {
    const r = depositResults[idx];
    return (r?.success ? decodeUint256(r.returnData) : null) ?? 0n;
  });

  const totalScheduledByL1 = new Map<string, bigint>();
  pairEntries.forEach((p, idx) => {
    const key = p.l1Token.toLowerCase();
    totalScheduledByL1.set(key, (totalScheduledByL1.get(key) ?? 0n) + pairDepositsRaw[idx]);
  });

  const anyProtocolPaused =
    l1SbPaused === true || l1CdmPaused === true || portalPaused === true;

  // Assemble preliminary pair list
  const assembled: BridgedTokenPair[] = pairEntries.map((p, idx) => {
    const depositBig = pairDepositsRaw[idx];
    const l1Info = l1TokenMap.get(p.l1Token.toLowerCase())!;
    const l2Info = l2TokenMap.get(p.l2Token.toLowerCase())!;
    const totalScheduledBig = totalScheduledByL1.get(p.l1Token.toLowerCase()) ?? depositBig;

    const depositFormatted = formatUnits(depositBig, l1Info.decimals);
    const bridgeBalanceFormatted = formatUnits(l1Info.bridgeBalance, l1Info.decimals);
    const totalScheduledFormatted = formatUnits(totalScheduledBig, l1Info.decimals);
    const l2SupplyFormatted = formatUnits(l2Info.totalSupply, l2Info.decimals);

    const surplusBig = l1Info.bridgeBalance - totalScheduledBig;
    const vaultSurplusFormatted = formatUnits(surplusBig, l1Info.decimals);

    const depositNum = Number(depositFormatted);
    const bridgeBalNum = Number(bridgeBalanceFormatted);
    const surplusNum = Number(vaultSurplusFormatted);

    const depositUsd =
      l1Info.priceUsd !== null && Number.isFinite(depositNum)
        ? depositNum * l1Info.priceUsd
        : null;
    const bridgeBalanceUsd =
      l1Info.priceUsd !== null && Number.isFinite(bridgeBalNum)
        ? bridgeBalNum * l1Info.priceUsd
        : null;
    const vaultSurplusUsd =
      l1Info.priceUsd !== null && Number.isFinite(surplusNum)
        ? surplusNum * l1Info.priceUsd
        : null;

    const hasDeposit = depositBig > 0n;
    const protocolNotPaused = !anyProtocolPaused;
    const l1VaultSolvent = l1Info.bridgeBalance >= depositBig;
    const sharedVaultSolvent = l1Info.bridgeBalance >= totalScheduledBig;
    const l1TokenNotPaused = l1Info.paused !== true;
    const l2HasContract = l2Info.hasCode;
    const l2RemoteTokenMatches = addrEq(l2Info.remoteToken, l1Info.address);
    const l2BridgeMatches = addrEq(l2Info.bridge, L2_STANDARD_BRIDGE_PREDEPLOY);

    const issues: PairGateIssueCode[] = [];
    if (hasDeposit) {
      if (!protocolNotPaused) issues.push('PROTOCOL_PAUSED');
      if (!l1TokenNotPaused) issues.push('L1_TOKEN_PAUSED');
      if (!l1VaultSolvent) issues.push('UNDERCOLLATERALIZED');
      else if (!sharedVaultSolvent) issues.push('SHARED_VAULT_DEFICIT');
      if (!l2HasContract) issues.push('NO_L2_CONTRACT');
      else {
        if (!l2RemoteTokenMatches) issues.push('REMOTE_TOKEN_MISMATCH');
        if (!l2BridgeMatches) issues.push('L2_BRIDGE_MISMATCH');
      }
      if (
        l1Info.decimals === l2Info.decimals &&
        l2Info.totalSupply > depositBig &&
        l2RemoteTokenMatches &&
        l2BridgeMatches
      ) {
        issues.push('SUPPLY_EXCEEDS_DEPOSIT');
      }
    }

    let status: PairGateStatus = 'EMPTY';
    let withdrawable = false;
    let summary = 'デポジット残高 0 (全額償還済または専用ブリッジ移行済)';

    if (hasDeposit) {
      const coreGatesPass =
        protocolNotPaused &&
        l1VaultSolvent &&
        l1TokenNotPaused &&
        l2HasContract &&
        l2RemoteTokenMatches &&
        l2BridgeMatches;

      if (coreGatesPass && issues.length === 0) {
        status = 'OPEN';
        withdrawable = true;
        summary = 'OPEN · 標準ブリッジ引出ゲート全項目通過';
      } else if (coreGatesPass) {
        status = 'RESTRICTED';
        withdrawable = true;
        summary = `要確認 · 引出可能だが担保/供給差分あり (${issues.join(', ')})`;
      } else {
        status = 'RESTRICTED';
        withdrawable = false;
        summary = `ゲート制限 · 標準引出不可または不整合 (${issues.join(', ')})`;
      }
    }

    let collateralCoveragePct: number | null = null;
    if (l2Info.totalSupply > 0n && l1Info.decimals === l2Info.decimals) {
      const scaled = (depositBig * 10000n) / l2Info.totalSupply;
      collateralCoveragePct = Number(scaled) / 100;
    }

    const l2SupplyNum = Number(l2SupplyFormatted);
    const l2TotalSupplyUsd =
      l1Info.priceUsd !== null && Number.isFinite(l2SupplyNum)
        ? l2SupplyNum * l1Info.priceUsd
        : null;
    const balanceToDemandRatio =
      Number.isFinite(l2SupplyNum) && l2SupplyNum > 0 && Number.isFinite(depositNum)
        ? depositNum / l2SupplyNum
        : null;

    const preliminaryFinalize = p.latestFinalizeLog
      ? decodeFinalizeTxSenders(p.latestFinalizeLog, l1Info.decimals, null, l1CdmAddress)
      : null;

    return {
      pairId: `${l1Info.address}:${l2Info.address}`,
      index: idx + 1,
      l1Token: {
        address: l1Info.address,
        symbol: l1Info.symbol,
        name: l1Info.name,
        decimals: l1Info.decimals,
        hasCode: l1Info.hasCode,
        paused: l1Info.paused,
        priceUsd: l1Info.priceUsd,
        bridgeBalanceRaw: l1Info.bridgeBalance.toString(),
        bridgeBalanceFormatted,
        bridgeBalanceUsd,
        totalScheduledDepositsRaw: totalScheduledBig.toString(),
        totalScheduledDepositsFormatted: totalScheduledFormatted,
      },
      l2Token: {
        address: l2Info.address,
        symbol: l2Info.symbol,
        name: l2Info.name,
        decimals: l2Info.decimals,
        hasCode: l2Info.hasCode,
        totalSupplyRaw: l2Info.totalSupply.toString(),
        totalSupplyFormatted: l2SupplyFormatted,
        totalSupplyUsd: l2TotalSupplyUsd,
        remoteToken: l2Info.remoteToken,
        bridge: l2Info.bridge,
      },
      depositRaw: depositBig.toString(),
      depositFormatted,
      depositUsd,
      vaultSurplusRaw: surplusBig.toString(),
      vaultSurplusFormatted,
      vaultSurplusUsd,
      collateralCoveragePct,
      balanceToDemandRatio,
      depositEventCount: p.depositTxSet.size,
      finalizeEventCount: p.finalizeTxSet.size,
      latestFinalize: preliminaryFinalize,
      firstSeenBlock: p.firstBlock,
      lastSeenBlock: p.lastBlock,
      gate: {
        status,
        withdrawable,
        issues,
        summary,
        checks: {
          hasDeposit,
          protocolNotPaused,
          l1VaultSolvent,
          l1TokenNotPaused,
          l2HasContract,
          l2RemoteTokenMatches,
          l2BridgeMatches,
        },
      },
    };
  });

  // Sort default order: Active deposits first, by USD value desc (if available), then depositEventCount desc
  assembled.sort((a, b) => {
    const aActive = BigInt(a.depositRaw) > 0n ? 1 : 0;
    const bActive = BigInt(b.depositRaw) > 0n ? 1 : 0;
    if (aActive !== bActive) return bActive - aActive;

    const aUsd = a.depositUsd ?? -1;
    const bUsd = b.depositUsd ?? -1;
    if (aUsd !== bUsd && (aUsd > 0 || bUsd > 0)) {
      return bUsd - aUsd;
    }

    if (b.depositEventCount !== a.depositEventCount) {
      return b.depositEventCount - a.depositEventCount;
    }
    const diff = BigInt(b.depositRaw) - BigInt(a.depositRaw);
    return diff > 0n ? 1 : diff < 0n ? -1 : 0;
  });

  assembled.forEach((item, idx) => {
    item.index = idx + 1;
  });

  // Phase 4: Decode Actual Finalize Transaction Calldata Senders for Top Pairs + Global Latest Finalize
  emitProgress({
    phase: 'decoding_finalize',
    percent: 91,
    message: '上位トークンペアおよび直近のファイナライズTXの実 calldata から sender 経路をデコード中...',
    scannedBlocks: totalBlocksNum,
    totalBlocksToScan: totalBlocksNum,
    logsFound: totalDepositTransactions,
    finalizeLogsFound: totalFinalizeTransactions,
    uniquePairsFound: assembled.length,
  });

  // Collect candidate TX hashes across Top 15 of every ranking dimension so Top 10 copy-paste is always pre-decoded
  const txHashesToDecode = new Set<string>();
  const finalizedLogRef = globalLatestFinalizeLog as RawFinalizeLogCapture | null;
  if (finalizedLogRef) {
    txHashesToDecode.add(finalizedLogRef.txHash.toLowerCase());
  }

  const addTopTxHashes = (sortedSlice: BridgedTokenPair[]) => {
    for (const p of sortedSlice.slice(0, 15)) {
      if (p.latestFinalize?.txHash) {
        txHashesToDecode.add(p.latestFinalize.txHash.toLowerCase());
      }
    }
  };

  addTopTxHashes(assembled); // Default (USD / active)
  addTopTxHashes([...assembled].sort((a, b) => b.depositEventCount - a.depositEventCount));
  addTopTxHashes([...assembled].sort((a, b) => b.finalizeEventCount - a.finalizeEventCount));
  addTopTxHashes(
    [...assembled].sort((a, b) => Number(b.depositFormatted) - Number(a.depositFormatted))
  );

  const txMap = await batchGetTransactionsByHash(l1Client, Array.from(txHashesToDecode));

  // Enrich pair latestFinalize with decoded TX calldata senders
  const rawLogByPairId = new Map<string, RawFinalizeLogCapture>();
  for (const p of pairEntries) {
    if (p.latestFinalizeLog) {
      rawLogByPairId.set(
        `${p.l1Token.toLowerCase()}:${p.l2Token.toLowerCase()}`,
        p.latestFinalizeLog
      );
    }
  }

  for (const pair of assembled) {
    const rawLog = rawLogByPairId.get(pair.pairId.toLowerCase());
    if (rawLog) {
      const tx = txMap.get(rawLog.txHash.toLowerCase()) ?? null;
      if (tx) {
        pair.latestFinalize = decodeFinalizeTxSenders(
          rawLog,
          pair.l1Token.decimals,
          tx,
          l1CdmAddress
        );
      }
    }
  }

  let protocolLatestFinalizeSample: ActualFinalizeSample | null = null;
  if (finalizedLogRef) {
    const tx = txMap.get(finalizedLogRef.txHash.toLowerCase()) ?? null;
    const dec = l1TokenMap.get(finalizedLogRef.l1Token.toLowerCase())?.decimals ?? 18;
    protocolLatestFinalizeSample = decodeFinalizeTxSenders(
      finalizedLogRef,
      dec,
      tx,
      l1CdmAddress
    );
  }

  // Build Protocol Gate Checks (including real Finalize Sender Proof check!)
  const messengerMatchesL1Cdm = l1SbMessenger ? addrEq(l1SbMessenger, l1CdmAddress) : null;
  const otherBridgeMatchesL2Sb = l1SbOtherBridge
    ? addrEq(l1SbOtherBridge, L2_STANDARD_BRIDGE_PREDEPLOY)
    : null;
  const portalMatches = portalAddress ? true : false;
  const otherMessengerMatchesL2Cdm = l1CdmOtherMessenger
    ? addrEq(l1CdmOtherMessenger, L2_CROSS_DOMAIN_MESSENGER_PREDEPLOY)
    : null;

  const protocolChecks: GateCheckItem[] = [
    {
      id: 'l1sb-paused',
      label: 'L1StandardBridge 稼働状態 (paused == false)',
      target: 'L1SB',
      passed: l1SbPaused === null ? null : !l1SbPaused,
      detail:
        l1SbPaused === null
          ? 'paused() 未実装 (レガシー互換)'
          : l1SbPaused
            ? 'PAUSED (緊急停止中)'
            : '稼働中 (paused = false)',
    },
    {
      id: 'l1cdm-paused',
      label: 'L1CrossDomainMessenger 稼働状態 (paused == false)',
      target: 'L1CDM',
      passed: l1CdmPaused === null ? null : !l1CdmPaused,
      detail:
        l1CdmPaused === null
          ? 'paused() 未実装'
          : l1CdmPaused
            ? 'PAUSED (緊急停止中)'
            : '稼働中 (paused = false)',
    },
    {
      id: 'portal-paused',
      label: 'OptimismPortal 稼働状態 (paused == false)',
      target: 'Portal',
      passed: portalAddress ? (portalPaused === null ? null : !portalPaused) : false,
      detail: !portalAddress
        ? 'Portal アドレス未検出'
        : portalPaused === null
          ? 'paused() 未実装'
          : portalPaused
            ? 'PAUSED (出金ファイナライズ停止中)'
            : '稼働中 (paused = false)',
    },
    {
      id: 'wiring-bridge',
      label: 'L1SB ↔ L2SB 双方向リンク整合性',
      target: 'Wiring',
      passed:
        addrEq(reportedOtherBridge, l1SbAddress) &&
        (otherBridgeMatchesL2Sb === true || otherBridgeMatchesL2Sb === null),
      detail: `L2SB.otherBridge=${reportedOtherBridge ?? 'N/A'} / L1SB.otherBridge=${l1SbOtherBridge ?? 'N/A'}`,
    },
    {
      id: 'actual-finalize-sender',
      label: '実ファイナライズTX sender 照合 (Portal.sender / xDomainSender)',
      target: 'Wiring',
      passed: protocolLatestFinalizeSample
        ? (protocolLatestFinalizeSample.portalTxSender
            ? addrEq(
                protocolLatestFinalizeSample.portalTxSender,
                L2_CROSS_DOMAIN_MESSENGER_PREDEPLOY
              )
            : true) &&
          (protocolLatestFinalizeSample.xDomainSender
            ? addrEq(protocolLatestFinalizeSample.xDomainSender, L2_STANDARD_BRIDGE_PREDEPLOY)
            : null)
        : null,
      detail: protocolLatestFinalizeSample
        ? `Portal._tx.sender=${protocolLatestFinalizeSample.portalTxSender ?? 'N/A'} / xDomainSender=${protocolLatestFinalizeSample.xDomainSender ?? 'N/A'}`
        : 'L1SB 上の ERC20 ファイナライズ履歴なし',
    },
  ];

  const allWiringValid =
    addrEq(reportedOtherBridge, l1SbAddress) &&
    messengerMatchesL1Cdm !== false &&
    Boolean(portalAddress);

  const protocolVerdict: 'OPEN' | 'PAUSED' | 'PARTIAL' = anyProtocolPaused
    ? 'PAUSED'
    : allWiringValid
      ? 'OPEN'
      : 'PARTIAL';

  const protocolGates: ProtocolGateReport = {
    verdict: protocolVerdict,
    l1StandardBridge: {
      address: l1SbAddress,
      paused: l1SbPaused,
      messenger: l1SbMessenger,
      otherBridge: l1SbOtherBridge,
      messengerMatchesL1Cdm,
      otherBridgeMatchesL2Sb,
      ethBalanceWei: l1SbEthWei.toString(),
      ethBalanceFormatted: formatEther(l1SbEthWei),
      deployBlock: Number(deployBlock),
    },
    l1CrossDomainMessenger: {
      address: l1CdmAddress,
      paused: l1CdmPaused,
      portal: portalAddress,
      otherMessenger: l1CdmOtherMessenger,
      portalMatches,
      otherMessengerMatchesL2Cdm,
      superchainConfig: l1CdmSuperchainConfig,
    },
    optimismPortal: {
      address: portalAddress,
      paused: portalPaused,
      guardian: portalGuardian,
      superchainConfig: portalSuperchainConfig ?? l1CdmSuperchainConfig,
      disputeGameFactory,
      respectedGameType,
      respectedGameTypeLabel: describeGameType(respectedGameType),
      proofMaturityDelaySeconds,
      disputeGameFinalityDelaySeconds,
      ethBalanceWei: portalEthWei !== null ? portalEthWei.toString() : null,
      ethBalanceFormatted: portalEthWei !== null ? formatEther(portalEthWei) : null,
      ethLockboxAddress,
      ethLockboxBalanceWei: ethLockboxBalanceWei !== null ? ethLockboxBalanceWei.toString() : null,
      ethLockboxBalanceFormatted:
        ethLockboxBalanceWei !== null ? formatEther(ethLockboxBalanceWei) : null,
    },
    l2Predeploys: {
      l2StandardBridge: L2_STANDARD_BRIDGE_PREDEPLOY,
      l2CrossDomainMessenger: L2_CROSS_DOMAIN_MESSENGER_PREDEPLOY,
      l2ToL1MessagePasser: L2_TO_L1_MESSAGE_PASSER_PREDEPLOY,
      reportedOtherBridge,
      reportedOtherMessenger,
    },
    latestFinalizeSample: protocolLatestFinalizeSample,
    checks: protocolChecks,
  };

  const activeDepositPairs = assembled.filter((p) => p.gate.checks.hasDeposit).length;
  const openGatePairs = assembled.filter((p) => p.gate.status === 'OPEN').length;
  const restrictedGatePairs = assembled.filter((p) => p.gate.status === 'RESTRICTED').length;
  const emptyDepositPairs = assembled.filter((p) => p.gate.status === 'EMPTY').length;
  const pairsWithFinalizeHistory = assembled.filter((p) => p.finalizeEventCount > 0).length;

  // Aggregate L1SB Vault Total USD (deduplicated across unique L1 tokens) vs Deposits Total USD
  let pricedUniqueTokenCount = 0;
  let actualVaultUsdSum = 0;
  for (const tok of l1TokenMap.values()) {
    if (tok.priceUsd !== null) {
      pricedUniqueTokenCount++;
      const balNum = Number(formatUnits(tok.bridgeBalance, tok.decimals));
      if (Number.isFinite(balNum) && balNum > 0) {
        actualVaultUsdSum += balNum * tok.priceUsd;
      }
    }
  }

  let depositsUsdSum = 0;
  let openGateDepositsUsdSum = 0;
  let restrictedGateDepositsUsdSum = 0;
  let unpricedActivePairCount = 0;

  for (const p of assembled) {
    if (!p.gate.checks.hasDeposit) continue;
    if (p.depositUsd !== null) {
      depositsUsdSum += p.depositUsd;
      if (p.gate.status === 'OPEN') {
        openGateDepositsUsdSum += p.depositUsd;
      } else if (p.gate.status === 'RESTRICTED') {
        restrictedGateDepositsUsdSum += p.depositUsd;
      }
    } else {
      unpricedActivePairCount++;
    }
  }

  const hasUsdValuation = pricedUniqueTokenCount > 0;
  const l1SbActualVaultTotalUsd = hasUsdValuation ? actualVaultUsdSum : null;
  const l1SbDepositsTotalUsd = hasUsdValuation ? depositsUsdSum : null;
  const openGateDepositsUsd = hasUsdValuation ? openGateDepositsUsdSum : null;
  const restrictedGateDepositsUsd = hasUsdValuation ? restrictedGateDepositsUsdSum : null;
  const vaultMinusDepositsUsd = hasUsdValuation ? actualVaultUsdSum - depositsUsdSum : null;

  // Phase 5: Deposit-TX EIP-7702 Analysis (Per-Token + Recent Deposit TXs)
  emitProgress({
    phase: 'inspecting_deposits',
    percent: 95,
    message: 'トークン別デポジットTXの EIP-7702 (Type 0x4 / 0xef0100 Delegation) 判定を実行中...',
    scannedBlocks: totalBlocksNum,
    totalBlocksToScan: totalBlocksNum,
    logsFound: totalDepositTransactions,
    finalizeLogsFound: totalFinalizeTransactions,
    uniquePairsFound: assembled.length,
  });

  // Sort global and per-token recent deposit logs descending by block & logIndex
  globalRecentDepositLogs.sort((a, b) => b.blockNumber - a.blockNumber || b.logIndex - a.logIndex);
  if (globalRecentDepositLogs.length > 220) globalRecentDepositLogs.length = 220;

  for (const accum of tokenDepositMap.values()) {
    accum.recentLogs.sort((a, b) => b.blockNumber - a.blockNumber || b.logIndex - a.logIndex);
    if (accum.recentLogs.length > 10) accum.recentLogs.length = 10;
  }

  // Select up to ~400 unique deposit TX hashes across global recent deposits + top tokens + tail tokens
  const prioritizedTokenAccums = Array.from(tokenDepositMap.values()).sort((a, b) => {
    const aSched = totalScheduledByL1.get(a.l1Token.toLowerCase()) ?? 0n;
    const bSched = totalScheduledByL1.get(b.l1Token.toLowerCase()) ?? 0n;
    const aInfo = l1TokenMap.get(a.l1Token.toLowerCase());
    const bInfo = l1TokenMap.get(b.l1Token.toLowerCase());
    const aUsd =
      aInfo?.priceUsd !== null && aInfo?.priceUsd !== undefined
        ? Number(formatUnits(aSched, aInfo.decimals)) * aInfo.priceUsd
        : -1;
    const bUsd =
      bInfo?.priceUsd !== null && bInfo?.priceUsd !== undefined
        ? Number(formatUnits(bSched, bInfo.decimals)) * bInfo.priceUsd
        : -1;
    if (aUsd !== bUsd && (aUsd > 0 || bUsd > 0)) return bUsd - aUsd;
    return b.depositTxSet.size - a.depositTxSet.size;
  });

  const depositLogsToInspectMap = new Map<string, RawDepositLogCapture>();
  const addDepositLogCandidate = (log: RawDepositLogCapture) => {
    const k = `${log.txHash.toLowerCase()}:${log.logIndex}`;
    if (!depositLogsToInspectMap.has(k)) {
      depositLogsToInspectMap.set(k, log);
    }
  };

  // Global latest 180 deposit logs
  for (const log of globalRecentDepositLogs.slice(0, 180)) {
    addDepositLogCandidate(log);
  }

  // Per-token recent samples (up to 5 for top 25 tokens, up to 2 for rest) capped around 420 unique TX hashes
  const uniqueDepositTxHashSet = new Set<string>(
    Array.from(depositLogsToInspectMap.values()).map((l) => l.txHash.toLowerCase())
  );

  prioritizedTokenAccums.forEach((accum, idx) => {
    const quota = idx < 25 ? 5 : 2;
    for (const log of accum.recentLogs.slice(0, quota)) {
      if (uniqueDepositTxHashSet.size >= 420 && !uniqueDepositTxHashSet.has(log.txHash.toLowerCase())) {
        continue;
      }
      uniqueDepositTxHashSet.add(log.txHash.toLowerCase());
      addDepositLogCandidate(log);
    }
  });

  const depositTxMap = await batchGetTransactionsByHash(
    l1Client,
    Array.from(uniqueDepositTxHashSet)
  );

  const l1CodeCheckSet = new Set<Address>();
  const l2CodeCheckSet = new Set<Address>();
  for (const log of depositLogsToInspectMap.values()) {
    l1CodeCheckSet.add(log.eventFrom);
    if (log.eventTo) l2CodeCheckSet.add(log.eventTo);
    const tx = depositTxMap.get(log.txHash.toLowerCase());
    if (tx?.from && isAddress(tx.from)) {
      l1CodeCheckSet.add(getAddress(tx.from));
    }
  }

  const [depositorL1CodeMap, recipientL2CodeMap] = await Promise.all([
    l1Client.batchGetCode(Array.from(l1CodeCheckSet), 'latest'),
    l2Client.batchGetCode(Array.from(l2CodeCheckSet), 'latest'),
  ]);

  const l1MetaLookup = new Map<
    string,
    { symbol: string; decimals: number; priceUsd: number | null }
  >();
  for (const [k, v] of l1TokenMap.entries()) {
    l1MetaLookup.set(k, { symbol: v.symbol, decimals: v.decimals, priceUsd: v.priceUsd });
  }
  const l2SymbolLookup = new Map<string, string>();
  for (const [k, v] of l2TokenMap.entries()) {
    l2SymbolLookup.set(k, v.symbol);
  }

  const allInspectedDepositRecords = buildDepositTxRecords(
    Array.from(depositLogsToInspectMap.values()),
    depositTxMap,
    depositorL1CodeMap,
    recipientL2CodeMap,
    l1MetaLookup,
    l2SymbolLookup
  ).sort((a, b) => b.blockNumber - a.blockNumber || b.logIndex - a.logIndex);

  const inspectedRecordsByL1Token = new Map<string, DepositTxRecord[]>();
  for (const rec of allInspectedDepositRecords) {
    const k = rec.l1TokenAddress.toLowerCase();
    const list = inspectedRecordsByL1Token.get(k);
    if (list) list.push(rec);
    else inspectedRecordsByL1Token.set(k, [rec]);
  }

  const tokenSummaries: TokenDepositSummary[] = prioritizedTokenAccums.map((accum) => {
    const key = accum.l1Token.toLowerCase();
    const l1Info = l1TokenMap.get(key)!;
    const currentDepositBig = totalScheduledByL1.get(key) ?? 0n;

    const cumulativeDepositedFormatted = formatUnits(accum.cumulativeAmountRaw, l1Info.decimals);
    const currentDepositBalanceFormatted = formatUnits(currentDepositBig, l1Info.decimals);
    const currentActualVaultFormatted = formatUnits(l1Info.bridgeBalance, l1Info.decimals);

    const cumNum = Number(cumulativeDepositedFormatted);
    const curDepNum = Number(currentDepositBalanceFormatted);
    const curVaultNum = Number(currentActualVaultFormatted);

    const cumulativeDepositedUsd =
      l1Info.priceUsd !== null && Number.isFinite(cumNum) ? cumNum * l1Info.priceUsd : null;
    const currentDepositBalanceUsd =
      l1Info.priceUsd !== null && Number.isFinite(curDepNum) ? curDepNum * l1Info.priceUsd : null;
    const currentActualVaultUsd =
      l1Info.priceUsd !== null && Number.isFinite(curVaultNum)
        ? curVaultNum * l1Info.priceUsd
        : null;

    const records = inspectedRecordsByL1Token.get(key) ?? [];
    let eip7702TxCount = 0;
    let type4SetCodeTxCount = 0;
    let delegatedEoaTxCount = 0;
    let standardEoaTxCount = 0;
    let smartContractTxCount = 0;
    const delegateSet = new Set<string>();

    for (const r of records) {
      if (r.isEip7702) eip7702TxCount++;
      if (r.eip7702Verdict === 'TYPE4_AND_DELEGATED' || r.eip7702Verdict === 'TYPE4_SETCODE_TX') {
        type4SetCodeTxCount++;
      }
      if (r.eip7702Verdict === 'TYPE4_AND_DELEGATED' || r.eip7702Verdict === 'DELEGATED_EOA') {
        delegatedEoaTxCount++;
      }
      if (r.eip7702Verdict === 'STANDARD_EOA') standardEoaTxCount++;
      if (r.eip7702Verdict === 'SMART_CONTRACT') smartContractTxCount++;
      for (const d of r.eip7702DelegateAddresses) delegateSet.add(d);
    }

    const l2TokenAddresses = Array.from(accum.l2Tokens);
    const l2Symbols = l2TokenAddresses.map(
      (addr) => l2TokenMap.get(addr.toLowerCase())?.symbol ?? 'UNKNOWN'
    );

    const finAccum = tokenFinalizeMap.get(key);
    const totalFinalizeTxCount = finAccum?.txSet.size ?? 0;
    const cumulativeFinalizedBig = finAccum?.cumulativeAmountRaw ?? 0n;
    const cumulativeFinalizedFormatted = formatUnits(cumulativeFinalizedBig, l1Info.decimals);
    const cumFinNum = Number(cumulativeFinalizedFormatted);
    const cumulativeFinalizedUsd =
      l1Info.priceUsd !== null && Number.isFinite(cumFinNum) ? cumFinNum * l1Info.priceUsd : null;

    let l2SupplyHumanSum = 0;
    for (const addr of l2TokenAddresses) {
      const l2Info = l2TokenMap.get(addr.toLowerCase());
      if (l2Info && l2Info.hasCode && l2Info.totalSupply > 0n) {
        const val = Number(formatUnits(l2Info.totalSupply, l2Info.decimals));
        if (Number.isFinite(val)) l2SupplyHumanSum += val;
      }
    }
    const l2TotalSupplyFormatted = l2SupplyHumanSum.toString();
    const l2TotalSupplyUsd =
      l1Info.priceUsd !== null && Number.isFinite(l2SupplyHumanSum)
        ? l2SupplyHumanSum * l1Info.priceUsd
        : null;

    const activeDays = Math.max(
      1,
      Math.round((((Number(l1LatestBlock) - accum.firstBlock) * 12) / 86400) * 10) / 10
    );
    const dailyDepositDemandNum = Number.isFinite(cumNum) ? cumNum / activeDays : 0;
    const dailyDepositDemandFormatted = dailyDepositDemandNum.toFixed(Math.min(6, l1Info.decimals));
    const dailyDepositDemandUsd =
      cumulativeDepositedUsd !== null ? cumulativeDepositedUsd / activeDays : null;

    const balanceToL2SupplyRatio =
      l2SupplyHumanSum > 0 && Number.isFinite(curDepNum) ? curDepNum / l2SupplyHumanSum : null;
    const balanceToFinalizedRatio =
      Number.isFinite(cumFinNum) && cumFinNum > 0 && Number.isFinite(curDepNum)
        ? curDepNum / cumFinNum
        : null;
    const balanceDaysOfDemand =
      dailyDepositDemandNum > 0 && Number.isFinite(curDepNum)
        ? curDepNum / dailyDepositDemandNum
        : null;

    return {
      l1TokenAddress: l1Info.address,
      l1Symbol: l1Info.symbol,
      l1Name: l1Info.name,
      decimals: l1Info.decimals,
      priceUsd: l1Info.priceUsd,
      l2TokenAddresses,
      l2Symbols,
      totalDepositTxCount: accum.depositTxSet.size,
      totalDepositLogCount: accum.logCount,
      uniqueDepositorCount: accum.depositorSet.size,
      cumulativeDepositedRaw: accum.cumulativeAmountRaw.toString(),
      cumulativeDepositedFormatted,
      cumulativeDepositedUsd,
      currentDepositBalanceRaw: currentDepositBig.toString(),
      currentDepositBalanceFormatted,
      currentDepositBalanceUsd,
      currentActualVaultRaw: l1Info.bridgeBalance.toString(),
      currentActualVaultFormatted,
      currentActualVaultUsd,
      totalFinalizeTxCount,
      cumulativeFinalizedRaw: cumulativeFinalizedBig.toString(),
      cumulativeFinalizedFormatted,
      cumulativeFinalizedUsd,
      l2TotalSupplyFormatted,
      l2TotalSupplyUsd,
      dailyDepositDemandFormatted,
      dailyDepositDemandUsd,
      activeDays,
      balanceToL2SupplyRatio,
      balanceToFinalizedRatio,
      balanceDaysOfDemand,
      firstDepositBlock: accum.firstBlock,
      lastDepositBlock: accum.lastBlock,
      inspectedTxCount: records.length,
      eip7702TxCount,
      type4SetCodeTxCount,
      delegatedEoaTxCount,
      standardEoaTxCount,
      smartContractTxCount,
      eip7702RatioPct:
        records.length > 0 ? Math.round((eip7702TxCount / records.length) * 1000) / 10 : null,
      observedDelegates: Array.from(delegateSet),
      recentDepositTxs: records,
    };
  });

  tokenSummaries.sort((a, b) => {
    const aCum = a.cumulativeDepositedUsd ?? -1;
    const bCum = b.cumulativeDepositedUsd ?? -1;
    if (bCum !== aCum) return bCum - aCum;
    const aCur = a.currentDepositBalanceUsd ?? -1;
    const bCur = b.currentDepositBalanceUsd ?? -1;
    if (bCur !== aCur) return bCur - aCur;
    const numDiff = Number(b.cumulativeDepositedFormatted) - Number(a.cumulativeDepositedFormatted);
    if (Number.isFinite(numDiff) && numDiff !== 0) return numDiff;
    return b.totalDepositTxCount - a.totalDepositTxCount;
  });

  // Compute global deposit TX EIP-7702 summary
  let globalEip7702TxCount = 0;
  let globalType4SetCodeTxCount = 0;
  let globalDelegatedEoaTxCount = 0;
  let globalStandardEoaTxCount = 0;
  let globalSmartContractTxCount = 0;
  const globalDelegateSet = new Set<string>();
  const globalAddressSet = new Set<string>();

  for (const r of allInspectedDepositRecords) {
    if (r.l1TxFrom) globalAddressSet.add(r.l1TxFrom.toLowerCase());
    globalAddressSet.add(r.eventFrom.toLowerCase());
    if (r.isEip7702) globalEip7702TxCount++;
    if (r.eip7702Verdict === 'TYPE4_AND_DELEGATED' || r.eip7702Verdict === 'TYPE4_SETCODE_TX') {
      globalType4SetCodeTxCount++;
    }
    if (r.eip7702Verdict === 'TYPE4_AND_DELEGATED' || r.eip7702Verdict === 'DELEGATED_EOA') {
      globalDelegatedEoaTxCount++;
    }
    if (r.eip7702Verdict === 'STANDARD_EOA') globalStandardEoaTxCount++;
    if (r.eip7702Verdict === 'SMART_CONTRACT') globalSmartContractTxCount++;
    for (const d of r.eip7702DelegateAddresses) globalDelegateSet.add(d);
  }

  const tokensWithEip7702Count = tokenSummaries.filter((t) => t.eip7702TxCount > 0).length;

  const depositTxReport: DepositTxAnalysisReport = {
    inspectedTxCount: allInspectedDepositRecords.length,
    inspectedUniqueAddresses: globalAddressSet.size,
    eip7702TxCount: globalEip7702TxCount,
    type4SetCodeTxCount: globalType4SetCodeTxCount,
    delegatedEoaTxCount: globalDelegatedEoaTxCount,
    standardEoaTxCount: globalStandardEoaTxCount,
    smartContractTxCount: globalSmartContractTxCount,
    tokensWithEip7702Count,
    uniqueObservedDelegates: Array.from(globalDelegateSet),
    tokenSummaries,
    recentInspectedTxs: allInspectedDepositRecords,
  };

  const durationMs = Date.now() - startedAt;
  pushLog(
    `完了 (${(durationMs / 1000).toFixed(1)}s): 全 ${assembled.length} ペア · デポジットTX実測 ${allInspectedDepositRecords.length} 件 (EIP-7702: ${globalEip7702TxCount} 件 / ${tokensWithEip7702Count} トークン)`
  );

  emitProgress({
    phase: 'completed',
    percent: 100,
    message: `全ペア・トークン別デポジットTX (EIP-7702判定)・sender 解析が完了しました (${(durationMs / 1000).toFixed(1)}秒)`,
    scannedBlocks: totalBlocksNum,
    totalBlocksToScan: totalBlocksNum,
    logsFound: totalDepositTransactions,
    finalizeLogsFound: totalFinalizeTransactions,
    uniquePairsFound: assembled.length,
  });

  return {
    generatedAt: new Date().toISOString(),
    scanDurationMs: durationMs,
    l1Chain,
    l2Chain,
    protocolGates,
    summary: {
      totalEnumeratedPairs: assembled.length,
      activeDepositPairs,
      openGatePairs,
      restrictedGatePairs,
      emptyDepositPairs,
      pairsWithFinalizeHistory,
      totalDepositEventsScanned: totalDepositTransactions,
      totalFinalizeEventsScanned: totalFinalizeTransactions,
      hasUsdValuation,
      pricedUniqueTokenCount,
      unpricedActivePairCount,
      l1SbActualVaultTotalUsd,
      l1SbDepositsTotalUsd,
      openGateDepositsUsd,
      restrictedGateDepositsUsd,
      vaultMinusDepositsUsd,
      l1SbEthBalanceFormatted: formatEther(l1SbEthWei),
      portalEthBalanceFormatted: portalEthWei !== null ? formatEther(portalEthWei) : null,
      ethLockboxBalanceFormatted:
        ethLockboxBalanceWei !== null ? formatEther(ethLockboxBalanceWei) : null,
    },
    pairs: assembled,
    depositTxReport,
  };
}

export async function inspectTokenDepositHistory(params: {
  l1RpcUrl: string;
  l2RpcUrl: string;
  proxyMode: ProxyMode;
  l1SbAddress: string;
  l1TokenAddress: string;
  l1Symbol: string;
  decimals: number;
  priceUsd: number | null;
  deployBlock: number;
  latestBlock: number;
  l2SymbolsByAddress?: Record<string, string>;
  limit?: number;
}): Promise<{
  records: DepositTxRecord[];
  inspectedTxCount: number;
  eip7702TxCount: number;
  type4SetCodeTxCount: number;
  delegatedEoaTxCount: number;
  standardEoaTxCount: number;
  smartContractTxCount: number;
  observedDelegates: string[];
}> {
  const l1Client = new SmartRpcClient({
    rpcUrl: params.l1RpcUrl,
    proxyMode: params.proxyMode,
  });
  const l2Client = new SmartRpcClient({
    rpcUrl: params.l2RpcUrl,
    proxyMode: params.proxyMode,
  });

  const targetCount = params.limit ?? 50;
  const l1Sb = getAddress(params.l1SbAddress);
  const l1Tok = getAddress(params.l1TokenAddress);
  const l1TokTopic = pad(l1Tok, { size: 32 });
  const depositTopics = [TOPIC_ERC20_DEPOSIT_INITIATED, TOPIC_ERC20_BRIDGE_INITIATED];

  const captured: RawDepositLogCapture[] = [];
  let cursorEnd = BigInt(params.latestBlock);
  const minBlock = BigInt(Math.max(0, params.deployBlock));
  let windowSize = 500_000n;
  let iterations = 0;

  while (cursorEnd >= minBlock && captured.length < targetCount && iterations < 80) {
    iterations++;
    const cursorStart =
      cursorEnd >= windowSize - 1n
        ? cursorEnd - windowSize + 1n < minBlock
          ? minBlock
          : cursorEnd - windowSize + 1n
        : minBlock;

    const res = await l1Client.callRaw<RawLogEntry[]>('eth_getLogs', [
      {
        address: l1Sb,
        fromBlock: `0x${cursorStart.toString(16)}`,
        toBlock: `0x${cursorEnd.toString(16)}`,
        topics: [depositTopics, l1TokTopic],
      },
    ]);

    if (!res.error && Array.isArray(res.result)) {
      for (const log of res.result) {
        const topic0 = (log.topics?.[0] || '').toLowerCase();
        const l2Tok = topicToAddress(log.topics?.[2]);
        if (!l2Tok) continue;
        const eventFrom =
          topicToAddress(log.topics?.[3]) ??
          ('0x0000000000000000000000000000000000000000' as Address);
        const { to: eventTo, amount } = decodeFinalizeLogData(log.data);
        const blk = Number(BigInt(log.blockNumber));
        const logIdx = log.logIndex ? Number(BigInt(log.logIndex)) : 0;
        captured.push({
          txHash: log.transactionHash,
          blockNumber: blk,
          logIndex: logIdx,
          eventName:
            topic0 === TOPIC_ERC20_BRIDGE_INITIATED.toLowerCase()
              ? 'ERC20BridgeInitiated'
              : 'ERC20DepositInitiated',
          l1Token: l1Tok,
          l2Token: l2Tok,
          eventFrom,
          eventTo,
          amountRaw: amount,
        });
      }

      if (res.result.length === 0 && windowSize < 2_000_000n) {
        windowSize = windowSize * 2n;
      }
      if (cursorStart === minBlock) break;
      cursorEnd = cursorStart - 1n;
      continue;
    }

    const errMsg = res.error?.message ?? '';
    const alchemyHint = errMsg.match(/\[(0x[0-9a-fA-F]+),\s*(0x[0-9a-fA-F]+)\]/);
    if (alchemyHint) {
      const hintedStart = BigInt(alchemyHint[1]);
      if (hintedStart >= cursorStart && hintedStart <= cursorEnd) {
        const subRes = await l1Client.callRaw<RawLogEntry[]>('eth_getLogs', [
          {
            address: l1Sb,
            fromBlock: `0x${hintedStart.toString(16)}`,
            toBlock: `0x${cursorEnd.toString(16)}`,
            topics: [depositTopics, l1TokTopic],
          },
        ]);
        if (!subRes.error && Array.isArray(subRes.result)) {
          for (const log of subRes.result) {
            const topic0 = (log.topics?.[0] || '').toLowerCase();
            const l2Tok = topicToAddress(log.topics?.[2]);
            if (!l2Tok) continue;
            const eventFrom =
              topicToAddress(log.topics?.[3]) ??
              ('0x0000000000000000000000000000000000000000' as Address);
            const { to: eventTo, amount } = decodeFinalizeLogData(log.data);
            captured.push({
              txHash: log.transactionHash,
              blockNumber: Number(BigInt(log.blockNumber)),
              logIndex: log.logIndex ? Number(BigInt(log.logIndex)) : 0,
              eventName:
                topic0 === TOPIC_ERC20_BRIDGE_INITIATED.toLowerCase()
                  ? 'ERC20BridgeInitiated'
                  : 'ERC20DepositInitiated',
              l1Token: l1Tok,
              l2Token: l2Tok,
              eventFrom,
              eventTo,
              amountRaw: amount,
            });
          }
          if (hintedStart === minBlock) break;
          cursorEnd = hintedStart - 1n;
          continue;
        }
      }
    }

    if (windowSize <= 10_000n) break;
    windowSize = windowSize >> 1n;
  }

  captured.sort((a, b) => b.blockNumber - a.blockNumber || b.logIndex - a.logIndex);
  const sliced = captured.slice(0, targetCount);

  const txMap = await batchGetTransactionsByHash(
    l1Client,
    sliced.map((c) => c.txHash)
  );

  const l1Addrs = new Set<Address>();
  const l2Addrs = new Set<Address>();
  for (const log of sliced) {
    l1Addrs.add(log.eventFrom);
    if (log.eventTo) l2Addrs.add(log.eventTo);
    const tx = txMap.get(log.txHash.toLowerCase());
    if (tx?.from && isAddress(tx.from)) l1Addrs.add(getAddress(tx.from));
  }

  const [l1CodeMap, l2CodeMap] = await Promise.all([
    l1Client.batchGetCode(Array.from(l1Addrs), 'latest'),
    l2Client.batchGetCode(Array.from(l2Addrs), 'latest'),
  ]);

  const l1MetaLookup = new Map([
    [
      l1Tok.toLowerCase(),
      { symbol: params.l1Symbol, decimals: params.decimals, priceUsd: params.priceUsd },
    ],
  ]);
  const l2SymbolLookup = new Map<string, string>(
    Object.entries(params.l2SymbolsByAddress ?? {}).map(([k, v]) => [k.toLowerCase(), v])
  );

  const records = buildDepositTxRecords(
    sliced,
    txMap,
    l1CodeMap,
    l2CodeMap,
    l1MetaLookup,
    l2SymbolLookup
  );

  let eip7702TxCount = 0;
  let type4SetCodeTxCount = 0;
  let delegatedEoaTxCount = 0;
  let standardEoaTxCount = 0;
  let smartContractTxCount = 0;
  const delegateSet = new Set<string>();

  for (const r of records) {
    if (r.isEip7702) eip7702TxCount++;
    if (r.eip7702Verdict === 'TYPE4_AND_DELEGATED' || r.eip7702Verdict === 'TYPE4_SETCODE_TX') {
      type4SetCodeTxCount++;
    }
    if (r.eip7702Verdict === 'TYPE4_AND_DELEGATED' || r.eip7702Verdict === 'DELEGATED_EOA') {
      delegatedEoaTxCount++;
    }
    if (r.eip7702Verdict === 'STANDARD_EOA') standardEoaTxCount++;
    if (r.eip7702Verdict === 'SMART_CONTRACT') smartContractTxCount++;
    for (const d of r.eip7702DelegateAddresses) delegateSet.add(d);
  }

  return {
    records,
    inspectedTxCount: records.length,
    eip7702TxCount,
    type4SetCodeTxCount,
    delegatedEoaTxCount,
    standardEoaTxCount,
    smartContractTxCount,
    observedDelegates: Array.from(delegateSet),
  };
}

export type ExportFormat = 'json' | 'csv';
export type ExportDataset = 'unified' | 'pairs' | 'token_deposits' | 'deposit_txs';
export type UnifiedAmountMode = 'finalize_or_cap' | 'cap' | 'vault';
export type UnifiedDestMode = 'finalize_or_acct' | 'acct' | 'l1sb';

export interface UnifiedExportOptions {
  acctAddress?: string;
  amountMode?: UnifiedAmountMode;
  destMode?: UnifiedDestMode;
  includeAddressesHeader?: boolean;
  sequentialOrd?: boolean;
}

export interface JsonExportOptions {
  scope: 'active_only' | 'all' | 'restricted_only' | 'open_only';
  compactSchema: boolean;
  format?: ExportFormat;
  dataset?: ExportDataset;
  unified?: UnifiedExportOptions;
}

function escapeCsvCell(val: string | number | boolean | null | undefined): string {
  if (val === null || val === undefined) return '';
  const str = String(val);
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildTokenDepositsCsv(summaries: TokenDepositSummary[], compactSchema: boolean): string {
  const headers = compactSchema
    ? [
        'l1Symbol',
        'l1TokenAddress',
        'totalDepositTxCount',
        'uniqueDepositorCount',
        'cumulativeDepositedFormatted',
        'cumulativeDepositedUsd',
        'currentDepositBalanceFormatted',
        'currentDepositBalanceUsd',
        'demandL2TotalSupplyFormatted',
        'demandL2TotalSupplyUsd',
        'balanceDivDemandL2SupplyRatio',
        'demandCumulativeFinalizedUsd',
        'balanceDivDemandFinalizedRatio',
        'dailyDepositDemandUsd',
        'balanceDaysOfDemand',
        'inspectedTxCount',
        'eip7702TxCount',
        'type4SetCodeTxCount',
        'delegatedEoaTxCount',
        'standardEoaTxCount',
        'smartContractTxCount',
        'eip7702RatioPct',
        'observedDelegates',
      ]
    : [
        'l1Symbol',
        'l1Name',
        'l1TokenAddress',
        'decimals',
        'l2Symbols',
        'l2TokenAddresses',
        'totalDepositTxCount',
        'totalDepositLogCount',
        'uniqueDepositorCount',
        'cumulativeDepositedRaw',
        'cumulativeDepositedFormatted',
        'cumulativeDepositedUsd',
        'currentDepositBalanceRaw',
        'currentDepositBalanceFormatted',
        'currentDepositBalanceUsd',
        'currentActualVaultFormatted',
        'currentActualVaultUsd',
        'totalFinalizeTxCount',
        'cumulativeFinalizedFormatted',
        'cumulativeFinalizedUsd',
        'l2TotalSupplyFormatted',
        'l2TotalSupplyUsd',
        'dailyDepositDemandFormatted',
        'dailyDepositDemandUsd',
        'activeDays',
        'balanceToL2SupplyRatio',
        'balanceToFinalizedRatio',
        'balanceDaysOfDemand',
        'firstDepositBlock',
        'lastDepositBlock',
        'inspectedTxCount',
        'eip7702TxCount',
        'type4SetCodeTxCount',
        'delegatedEoaTxCount',
        'standardEoaTxCount',
        'smartContractTxCount',
        'eip7702RatioPct',
        'observedDelegates',
      ];

  const rows = summaries.map((t) =>
    (compactSchema
      ? [
          t.l1Symbol,
          t.l1TokenAddress,
          t.totalDepositTxCount,
          t.uniqueDepositorCount,
          t.cumulativeDepositedFormatted,
          t.cumulativeDepositedUsd !== null ? t.cumulativeDepositedUsd.toFixed(2) : '',
          t.currentDepositBalanceFormatted,
          t.currentDepositBalanceUsd !== null ? t.currentDepositBalanceUsd.toFixed(2) : '',
          t.l2TotalSupplyFormatted,
          t.l2TotalSupplyUsd !== null ? t.l2TotalSupplyUsd.toFixed(2) : '',
          t.balanceToL2SupplyRatio !== null ? t.balanceToL2SupplyRatio.toFixed(4) : '',
          t.cumulativeFinalizedUsd !== null ? t.cumulativeFinalizedUsd.toFixed(2) : '',
          t.balanceToFinalizedRatio !== null ? t.balanceToFinalizedRatio.toFixed(4) : '',
          t.dailyDepositDemandUsd !== null ? t.dailyDepositDemandUsd.toFixed(2) : '',
          t.balanceDaysOfDemand !== null ? t.balanceDaysOfDemand.toFixed(2) : '',
          t.inspectedTxCount,
          t.eip7702TxCount,
          t.type4SetCodeTxCount,
          t.delegatedEoaTxCount,
          t.standardEoaTxCount,
          t.smartContractTxCount,
          t.eip7702RatioPct !== null ? t.eip7702RatioPct : '',
          t.observedDelegates.join('|'),
        ]
      : [
          t.l1Symbol,
          t.l1Name,
          t.l1TokenAddress,
          t.decimals,
          t.l2Symbols.join('|'),
          t.l2TokenAddresses.join('|'),
          t.totalDepositTxCount,
          t.totalDepositLogCount,
          t.uniqueDepositorCount,
          t.cumulativeDepositedRaw,
          t.cumulativeDepositedFormatted,
          t.cumulativeDepositedUsd !== null ? t.cumulativeDepositedUsd.toFixed(2) : '',
          t.currentDepositBalanceRaw,
          t.currentDepositBalanceFormatted,
          t.currentDepositBalanceUsd !== null ? t.currentDepositBalanceUsd.toFixed(2) : '',
          t.currentActualVaultFormatted,
          t.currentActualVaultUsd !== null ? t.currentActualVaultUsd.toFixed(2) : '',
          t.totalFinalizeTxCount,
          t.cumulativeFinalizedFormatted,
          t.cumulativeFinalizedUsd !== null ? t.cumulativeFinalizedUsd.toFixed(2) : '',
          t.l2TotalSupplyFormatted,
          t.l2TotalSupplyUsd !== null ? t.l2TotalSupplyUsd.toFixed(2) : '',
          t.dailyDepositDemandFormatted,
          t.dailyDepositDemandUsd !== null ? t.dailyDepositDemandUsd.toFixed(2) : '',
          t.activeDays,
          t.balanceToL2SupplyRatio !== null ? t.balanceToL2SupplyRatio.toFixed(4) : '',
          t.balanceToFinalizedRatio !== null ? t.balanceToFinalizedRatio.toFixed(4) : '',
          t.balanceDaysOfDemand !== null ? t.balanceDaysOfDemand.toFixed(2) : '',
          t.firstDepositBlock,
          t.lastDepositBlock,
          t.inspectedTxCount,
          t.eip7702TxCount,
          t.type4SetCodeTxCount,
          t.delegatedEoaTxCount,
          t.standardEoaTxCount,
          t.smartContractTxCount,
          t.eip7702RatioPct !== null ? t.eip7702RatioPct : '',
          t.observedDelegates.join('|'),
        ]
    )
      .map(escapeCsvCell)
      .join(',')
  );

  return [headers.join(','), ...rows].join('\n');
}

function buildDepositTxsCsv(records: DepositTxRecord[]): string {
  const headers = [
    'blockNumber',
    'logIndex',
    'txHash',
    'eventName',
    'l1Symbol',
    'l1TokenAddress',
    'l2Symbol',
    'l2TokenAddress',
    'amountFormatted',
    'amountUsd',
    'isEip7702',
    'eip7702Verdict',
    'txType',
    'txMethodLabel',
    'l1TxFrom',
    'l1TxFromKind',
    'l1TxFromDelegate',
    'eventFrom',
    'eventFromKind',
    'eventFromDelegate',
    'eventTo',
    'l2ToKind',
    'l2ToDelegate',
    'authorizationCount',
    'authorizationTargets',
    'eip7702DelegateAddresses',
  ];

  const rows = records.map((r) =>
    [
      r.blockNumber,
      r.logIndex,
      r.txHash,
      r.eventName,
      r.l1Symbol,
      r.l1TokenAddress,
      r.l2Symbol,
      r.l2TokenAddress,
      r.amountFormatted,
      r.amountUsd !== null ? r.amountUsd.toFixed(2) : '',
      r.isEip7702,
      r.eip7702Verdict,
      r.txType ?? '',
      r.txMethodLabel ?? '',
      r.l1TxFrom ?? '',
      r.l1TxFromAccount?.kind ?? '',
      r.l1TxFromAccount?.delegateAddress ?? '',
      r.eventFrom,
      r.eventFromAccount?.kind ?? '',
      r.eventFromAccount?.delegateAddress ?? '',
      r.eventTo ?? '',
      r.l2ToAccount?.kind ?? '',
      r.l2ToAccount?.delegateAddress ?? '',
      r.authorizationCount,
      r.authorizationTargets.join('|'),
      r.eip7702DelegateAddresses.join('|'),
    ]
      .map(escapeCsvCell)
      .join(',')
  );

  return [headers.join(','), ...rows].join('\n');
}

function buildPairsCsv(
  result: InspectionResult,
  filteredPairs: BridgedTokenPair[],
  compactSchema: boolean
): string {
  if (compactSchema) {
    const headers = [
      'index',
      'l1Symbol',
      'l1TokenAddress',
      'l2Symbol',
      'l2TokenAddress',
      'decimals',
      'l1ActualVaultBalanceFormatted',
      'l1ActualVaultBalanceUsd',
      'depositFormatted',
      'depositUsd',
      'vaultMinusDepositsFormatted',
      'finalizeEventCount',
      'latestFinalizeTxHash',
      'portalTxSender',
      'xDomainSender',
      'l1SbCaller',
      'bridgeFrom',
      'l1TxFrom',
      'gateStatus',
      'withdrawable',
      'gateIssues',
    ];

    const rows = filteredPairs.map((p) =>
      [
        p.index,
        p.l1Token.symbol,
        p.l1Token.address,
        p.l2Token.symbol,
        p.l2Token.address,
        p.l1Token.decimals,
        p.l1Token.bridgeBalanceFormatted,
        p.l1Token.bridgeBalanceUsd !== null ? p.l1Token.bridgeBalanceUsd.toFixed(2) : '',
        p.depositFormatted,
        p.depositUsd !== null ? p.depositUsd.toFixed(2) : '',
        p.vaultSurplusFormatted,
        p.finalizeEventCount,
        p.latestFinalize?.txHash ?? '',
        p.latestFinalize?.portalTxSender ?? '',
        p.latestFinalize?.xDomainSender ?? '',
        p.latestFinalize?.l1SbCaller ?? '',
        p.latestFinalize?.bridgeFrom ?? '',
        p.latestFinalize?.l1TxFrom ?? '',
        p.gate.status,
        p.gate.withdrawable,
        p.gate.issues.join('|'),
      ]
        .map(escapeCsvCell)
        .join(',')
    );

    return [headers.join(','), ...rows].join('\n');
  }

  const headers = [
    'index',
    'pairId',
    'l1ChainId',
    'l2ChainId',
    'l2ChainName',
    'l1StandardBridge',
    'l1TokenAddress',
    'l1Symbol',
    'l1Name',
    'l1Decimals',
    'l1PriceUsd',
    'l1ActualVaultBalanceRaw',
    'l1ActualVaultBalanceFormatted',
    'l1ActualVaultBalanceUsd',
    'l1TotalScheduledDepositsRaw',
    'l1TotalScheduledDepositsFormatted',
    'l2TokenAddress',
    'l2Symbol',
    'l2Name',
    'l2Decimals',
    'l2HasCode',
    'l2TotalSupplyRaw',
    'l2TotalSupplyFormatted',
    'l2RemoteToken',
    'l2Bridge',
    'depositRaw',
    'depositFormatted',
    'depositUsd',
    'vaultMinusDepositsRaw',
    'vaultMinusDepositsFormatted',
    'vaultMinusDepositsUsd',
    'collateralCoveragePct',
    'depositEventCount',
    'finalizeEventCount',
    'firstSeenBlock',
    'lastSeenBlock',
    'latestFinalizeTxHash',
    'latestFinalizeBlockNumber',
    'l1TxFromRelayer',
    'portalTxSender',
    'xDomainSender',
    'l1SbMsgSender',
    'bridgeFromL2User',
    'bridgeToL1Recipient',
    'gateStatus',
    'withdrawable',
    'gateIssues',
    'gateSummary',
  ];

  const rows = filteredPairs.map((p) =>
    [
      p.index,
      p.pairId,
      result.l1Chain.chainId,
      result.l2Chain.chainId,
      result.l2Chain.name,
      result.protocolGates.l1StandardBridge.address,
      p.l1Token.address,
      p.l1Token.symbol,
      p.l1Token.name,
      p.l1Token.decimals,
      p.l1Token.priceUsd !== null ? p.l1Token.priceUsd : '',
      p.l1Token.bridgeBalanceRaw,
      p.l1Token.bridgeBalanceFormatted,
      p.l1Token.bridgeBalanceUsd !== null ? p.l1Token.bridgeBalanceUsd.toFixed(2) : '',
      p.l1Token.totalScheduledDepositsRaw,
      p.l1Token.totalScheduledDepositsFormatted,
      p.l2Token.address,
      p.l2Token.symbol,
      p.l2Token.name,
      p.l2Token.decimals,
      p.l2Token.hasCode,
      p.l2Token.totalSupplyRaw,
      p.l2Token.totalSupplyFormatted,
      p.l2Token.remoteToken ?? '',
      p.l2Token.bridge ?? '',
      p.depositRaw,
      p.depositFormatted,
      p.depositUsd !== null ? p.depositUsd.toFixed(2) : '',
      p.vaultSurplusRaw,
      p.vaultSurplusFormatted,
      p.vaultSurplusUsd !== null ? p.vaultSurplusUsd.toFixed(2) : '',
      p.collateralCoveragePct !== null ? p.collateralCoveragePct.toFixed(2) : '',
      p.depositEventCount,
      p.finalizeEventCount,
      p.firstSeenBlock,
      p.lastSeenBlock,
      p.latestFinalize?.txHash ?? '',
      p.latestFinalize?.blockNumber ?? '',
      p.latestFinalize?.l1TxFrom ?? '',
      p.latestFinalize?.portalTxSender ?? '',
      p.latestFinalize?.xDomainSender ?? '',
      p.latestFinalize?.l1SbCaller ?? '',
      p.latestFinalize?.bridgeFrom ?? '',
      p.latestFinalize?.bridgeTo ?? '',
      p.gate.status,
      p.gate.withdrawable,
      p.gate.issues.join('|'),
      p.gate.summary,
    ]
      .map(escapeCsvCell)
      .join(',')
  );

  return [headers.join(','), ...rows].join('\n');
}

function resolveAcctAddress(acctAddress?: string): string {
  const trimmed = acctAddress?.trim() ?? '';
  if (trimmed && isAddress(trimmed)) {
    return getAddress(trimmed);
  }
  return DEFAULT_ACCT_ADDRESS;
}

export function buildUnifiedAddresses(result: InspectionResult, acctAddress?: string) {
  return {
    L2_CDM: result.protocolGates.l2Predeploys.l2CrossDomainMessenger,
    L2_SB: result.protocolGates.l2Predeploys.l2StandardBridge,
    L2MP: result.protocolGates.l2Predeploys.l2ToL1MessagePasser,
    L1_SB: result.protocolGates.l1StandardBridge.address,
    L1_CDM: result.protocolGates.l1CrossDomainMessenger.address,
    PORTAL: result.protocolGates.optimismPortal.address,
    ETH_LOCKBOX: result.protocolGates.optimismPortal.ethLockboxAddress,
    ACCT: resolveAcctAddress(acctAddress),
  };
}

export function buildPythonAddressConstants(
  result: InspectionResult,
  acctAddress?: string
): string {
  const addrs = buildUnifiedAddresses(result, acctAddress);
  const lines = [
    `L2_CDM = C('${addrs.L2_CDM}')`,
    `L2_SB  = C('${addrs.L2_SB}')`,
    `L2MP   = C('${addrs.L2MP}')`,
    `L1_SB  = C('${addrs.L1_SB}')`,
    `L1_CDM = C('${addrs.L1_CDM}')`,
    ...(addrs.PORTAL ? [`PORTAL = C('${addrs.PORTAL}')`] : []),
    ...(addrs.ETH_LOCKBOX ? [`ETH_LOCKBOX = C('${addrs.ETH_LOCKBOX}')`] : []),
    `ACCT   = C('${addrs.ACCT}')`,
  ];
  return lines.join('\n');
}

function buildUnifiedTokenRows(
  result: InspectionResult,
  filteredPairs: BridgedTokenPair[],
  opts?: UnifiedExportOptions
) {
  const acct = resolveAcctAddress(opts?.acctAddress);
  const amountMode: UnifiedAmountMode = opts?.amountMode ?? 'finalize_or_cap';
  const destMode: UnifiedDestMode = opts?.destMode ?? 'finalize_or_acct';
  const l1Sb = result.protocolGates.l1StandardBridge.address;
  const sequentialOrd = opts?.sequentialOrd ?? false;

  const orderedPairs = [...filteredPairs].sort((a, b) => {
    const aUsd = a.depositUsd ?? -1;
    const bUsd = b.depositUsd ?? -1;
    if (bUsd !== aUsd) return bUsd - aUsd;
    if (b.depositEventCount !== a.depositEventCount) {
      return b.depositEventCount - a.depositEventCount;
    }
    const diff = BigInt(b.depositRaw) - BigInt(a.depositRaw);
    return diff > 0n ? 1 : diff < 0n ? -1 : 0;
  });

  return orderedPairs.map((p, idx) => {
    const capDigits = /^\d+$/.test(p.depositRaw) ? p.depositRaw : '0';

    let amountDigits = capDigits;
    if (amountMode === 'vault') {
      amountDigits = /^\d+$/.test(p.l1Token.bridgeBalanceRaw)
        ? p.l1Token.bridgeBalanceRaw
        : capDigits;
    } else if (amountMode === 'finalize_or_cap') {
      const finAmt = p.latestFinalize?.amountRaw;
      if (finAmt && /^\d+$/.test(finAmt) && BigInt(finAmt) > 0n) {
        amountDigits = finAmt;
      }
    }

    let dest = acct;
    if (destMode === 'l1sb') {
      dest = l1Sb;
    } else if (destMode === 'finalize_or_acct') {
      dest = p.latestFinalize?.bridgeTo ?? p.latestFinalize?.bridgeFrom ?? acct;
    }

    return {
      key: `${p.l1Token.address.slice(0, 10)}#${idx + 1}`,
      l1: p.l1Token.address,
      l2: p.l2Token.address,
      dec: p.l1Token.decimals,
      cap: capDigits,
      amount: amountDigits,
      sym: p.l1Token.symbol,
      dest,
      val: p.depositUsd !== null && Number.isFinite(p.depositUsd) ? p.depositUsd : 0,
      ord: sequentialOrd ? idx : 0,
      grp: 0,
    };
  });
}

export function buildUnifiedJsonString(
  result: InspectionResult,
  opts: {
    scope?: JsonExportOptions['scope'];
    unified?: UnifiedExportOptions;
  } = {}
): string {
  const scope = opts.scope ?? 'active_only';
  const filteredPairs = result.pairs.filter((p) => {
    if (scope === 'active_only') return p.gate.checks.hasDeposit;
    if (scope === 'restricted_only') return p.gate.status === 'RESTRICTED';
    if (scope === 'open_only') return p.gate.status === 'OPEN';
    return true;
  });

  const rows = buildUnifiedTokenRows(result, filteredPairs, opts.unified).map((row) => ({
    key: row.key,
    l1: row.l1,
    l2: row.l2,
    dec: row.dec,
    cap: `__RAW_UINT_${row.cap}__`,
    amount: `__RAW_UINT_${row.amount}__`,
    sym: row.sym,
    dest: row.dest,
    val: row.val,
    ord: row.ord,
    grp: row.grp,
  }));

  const includeAddressesHeader = opts.unified?.includeAddressesHeader ?? true;
  const payload = includeAddressesHeader
    ? {
        chainId: result.l2Chain.chainId,
        chainName: result.l2Chain.name,
        l1ChainId: result.l1Chain.chainId,
        l1Block: result.l1Chain.latestBlock,
        addresses: buildUnifiedAddresses(result, opts.unified?.acctAddress),
        tokens: rows,
      }
    : rows;

  return JSON.stringify(payload, null, 2).replace(/"__RAW_UINT_(\d+)__"/g, '$1');
}

function buildUnifiedCsv(
  result: InspectionResult,
  filteredPairs: BridgedTokenPair[],
  opts?: UnifiedExportOptions
): string {
  const rows = buildUnifiedTokenRows(result, filteredPairs, opts);
  const headers = ['key', 'l1', 'l2', 'dec', 'cap', 'amount', 'sym', 'dest', 'val', 'ord', 'grp'];
  const csvRows = rows.map((r) =>
    [r.key, r.l1, r.l2, r.dec, r.cap, r.amount, r.sym, r.dest, r.val, r.ord, r.grp]
      .map(escapeCsvCell)
      .join(',')
  );
  return [headers.join(','), ...csvRows].join('\n');
}

export function buildExportPayload(
  result: InspectionResult,
  opts: JsonExportOptions & { format: 'csv' }
): string;
export function buildExportPayload(
  result: InspectionResult,
  opts: JsonExportOptions & { format?: 'json' }
): Record<string, unknown> | unknown[];
export function buildExportPayload(
  result: InspectionResult,
  opts: JsonExportOptions
): string | Record<string, unknown> | unknown[];
export function buildExportPayload(
  result: InspectionResult,
  opts: JsonExportOptions
): string | Record<string, unknown> | unknown[] {
  const dataset = opts.dataset ?? 'pairs';

  if (dataset === 'unified') {
    const filteredPairs = result.pairs.filter((p) => {
      if (opts.scope === 'active_only') return p.gate.checks.hasDeposit;
      if (opts.scope === 'restricted_only') return p.gate.status === 'RESTRICTED';
      if (opts.scope === 'open_only') return p.gate.status === 'OPEN';
      return true;
    });

    if (opts.format === 'csv') {
      return buildUnifiedCsv(result, filteredPairs, opts.unified);
    }

    const rows = buildUnifiedTokenRows(result, filteredPairs, opts.unified);
    const includeAddressesHeader = opts.unified?.includeAddressesHeader ?? true;
    if (!includeAddressesHeader) {
      return rows;
    }
    return {
      chainId: result.l2Chain.chainId,
      chainName: result.l2Chain.name,
      l1ChainId: result.l1Chain.chainId,
      l1Block: result.l1Chain.latestBlock,
      addresses: buildUnifiedAddresses(result, opts.unified?.acctAddress),
      tokens: rows,
    };
  }

  if (dataset === 'token_deposits') {
    const tokens = result.depositTxReport.tokenSummaries;
    if (opts.format === 'csv') {
      return buildTokenDepositsCsv(tokens, opts.compactSchema);
    }
    return {
      generatedAt: result.generatedAt,
      l1ChainId: result.l1Chain.chainId,
      l2ChainId: result.l2Chain.chainId,
      l2ChainName: result.l2Chain.name,
      l1StandardBridge: result.protocolGates.l1StandardBridge.address,
      summary: {
        inspectedTxCount: result.depositTxReport.inspectedTxCount,
        eip7702TxCount: result.depositTxReport.eip7702TxCount,
        type4SetCodeTxCount: result.depositTxReport.type4SetCodeTxCount,
        delegatedEoaTxCount: result.depositTxReport.delegatedEoaTxCount,
        standardEoaTxCount: result.depositTxReport.standardEoaTxCount,
        smartContractTxCount: result.depositTxReport.smartContractTxCount,
        tokensWithEip7702Count: result.depositTxReport.tokensWithEip7702Count,
        uniqueObservedDelegates: result.depositTxReport.uniqueObservedDelegates,
      },
      tokenCount: tokens.length,
      tokenSummaries: opts.compactSchema
        ? tokens.map((t) => ({
            l1Symbol: t.l1Symbol,
            l1TokenAddress: t.l1TokenAddress,
            totalDepositTxCount: t.totalDepositTxCount,
            uniqueDepositorCount: t.uniqueDepositorCount,
            cumulativeDepositedFormatted: t.cumulativeDepositedFormatted,
            cumulativeDepositedUsd: t.cumulativeDepositedUsd,
            currentDepositBalanceFormatted: t.currentDepositBalanceFormatted,
            currentDepositBalanceUsd: t.currentDepositBalanceUsd,
            inspectedTxCount: t.inspectedTxCount,
            eip7702TxCount: t.eip7702TxCount,
            type4SetCodeTxCount: t.type4SetCodeTxCount,
            delegatedEoaTxCount: t.delegatedEoaTxCount,
            eip7702RatioPct: t.eip7702RatioPct,
            observedDelegates: t.observedDelegates,
          }))
        : tokens,
    };
  }

  if (dataset === 'deposit_txs') {
    const txs = result.depositTxReport.recentInspectedTxs;
    if (opts.format === 'csv') {
      return buildDepositTxsCsv(txs);
    }
    return {
      generatedAt: result.generatedAt,
      l1ChainId: result.l1Chain.chainId,
      l2ChainId: result.l2Chain.chainId,
      l2ChainName: result.l2Chain.name,
      l1StandardBridge: result.protocolGates.l1StandardBridge.address,
      inspectedTxCount: txs.length,
      eip7702TxCount: txs.filter((r) => r.isEip7702).length,
      uniqueObservedDelegates: result.depositTxReport.uniqueObservedDelegates,
      depositTransactions: txs,
    };
  }

  const filteredPairs = result.pairs.filter((p) => {
    if (opts.scope === 'active_only') return p.gate.checks.hasDeposit;
    if (opts.scope === 'restricted_only') return p.gate.status === 'RESTRICTED';
    if (opts.scope === 'open_only') return p.gate.status === 'OPEN';
    return true;
  });

  if (opts.format === 'csv') {
    return buildPairsCsv(result, filteredPairs, opts.compactSchema);
  }

  const totalsSummary = {
    l1SbActualVaultTotalUsd: result.summary.l1SbActualVaultTotalUsd,
    l1SbDepositsTotalUsd: result.summary.l1SbDepositsTotalUsd,
    openGateDepositsUsd: result.summary.openGateDepositsUsd,
    restrictedGateDepositsUsd: result.summary.restrictedGateDepositsUsd,
    vaultMinusDepositsUsd: result.summary.vaultMinusDepositsUsd,
    pricedUniqueTokenCount: result.summary.pricedUniqueTokenCount,
    unpricedActivePairCount: result.summary.unpricedActivePairCount,
    nativeEth: {
      l1SbEth: result.summary.l1SbEthBalanceFormatted,
      portalEth: result.summary.portalEthBalanceFormatted,
      ethLockboxAddress: result.protocolGates.optimismPortal.ethLockboxAddress,
      ethLockboxEth: result.summary.ethLockboxBalanceFormatted,
    },
  };

  if (opts.compactSchema) {
    return {
      generatedAt: result.generatedAt,
      l1ChainId: result.l1Chain.chainId,
      l1BlockNumber: result.l1Chain.latestBlock,
      l2ChainId: result.l2Chain.chainId,
      l2ChainName: result.l2Chain.name,
      l2BlockNumber: result.l2Chain.latestBlock,
      contracts: {
        l1StandardBridge: result.protocolGates.l1StandardBridge.address,
        l1CrossDomainMessenger: result.protocolGates.l1CrossDomainMessenger.address,
        optimismPortal: result.protocolGates.optimismPortal.address,
        ethLockbox: result.protocolGates.optimismPortal.ethLockboxAddress,
      },
      totals: totalsSummary,
      latestFinalizeSenderProof: result.protocolGates.latestFinalizeSample
        ? {
            txHash: result.protocolGates.latestFinalizeSample.txHash,
            blockNumber: result.protocolGates.latestFinalizeSample.blockNumber,
            l1TxFrom: result.protocolGates.latestFinalizeSample.l1TxFrom,
            portalTxSender: result.protocolGates.latestFinalizeSample.portalTxSender,
            xDomainSender: result.protocolGates.latestFinalizeSample.xDomainSender,
            l1SbCaller: result.protocolGates.latestFinalizeSample.l1SbCaller,
            bridgeFrom: result.protocolGates.latestFinalizeSample.bridgeFrom,
          }
        : null,
      protocolGateVerdict: result.protocolGates.verdict,
      pairCount: filteredPairs.length,
      pairs: filteredPairs.map((p) => ({
        l1Token: p.l1Token.address,
        l1Symbol: p.l1Token.symbol,
        l2Token: p.l2Token.address,
        l2Symbol: p.l2Token.symbol,
        decimals: p.l1Token.decimals,
        l1ActualVaultBalanceFormatted: p.l1Token.bridgeBalanceFormatted,
        l1ActualVaultBalanceRaw: p.l1Token.bridgeBalanceRaw,
        l1ActualVaultBalanceUsd: p.l1Token.bridgeBalanceUsd,
        depositFormatted: p.depositFormatted,
        depositRaw: p.depositRaw,
        depositUsd: p.depositUsd,
        vaultMinusDepositsFormatted: p.vaultSurplusFormatted,
        l2TotalSupplyRaw: p.l2Token.totalSupplyRaw,
        finalizeEventCount: p.finalizeEventCount,
        latestFinalizeSender: p.latestFinalize
          ? {
              txHash: p.latestFinalize.txHash,
              l1TxFrom: p.latestFinalize.l1TxFrom,
              portalTxSender: p.latestFinalize.portalTxSender,
              xDomainSender: p.latestFinalize.xDomainSender,
              l1SbCaller: p.latestFinalize.l1SbCaller,
              bridgeFrom: p.latestFinalize.bridgeFrom,
            }
          : null,
        gateStatus: p.gate.status,
        withdrawable: p.gate.withdrawable,
        gateIssues: p.gate.issues,
      })),
    };
  }

  return {
    totals: totalsSummary,
    ...result,
    exportFilter: opts.scope,
    exportedPairCount: filteredPairs.length,
    pairs: filteredPairs,
  };
}

export interface ArbitraryTokenPairSpec {
  l1Token?: string;
  l2Token?: string;
}

export interface ArbitraryTokenCheckedItem {
  key: string;
  l1: string;
  l2: string;
  dec: number;
  capRaw: string;
  amountRaw: string;
  capFormatted: string;
  amountFormatted: string;
  sym: string;
  l2Sym: string;
  dest: string;
  val: number;
  ord: number;
  grp: number;
  priceUsd: number | null;
  bridgeBalanceRaw: string;
  bridgeBalanceFormatted: string;
  bridgeBalanceUsd: number | null;
  l2TotalSupplyFormatted: string;
  gateStatus: PairGateStatus;
  gateIssues: PairGateIssueCode[];
  latestFinalizeTxHash: string | null;
}

export interface ArbitraryTokenCheckResult {
  chainId: number;
  chainName: string;
  l1ChainId: number;
  l1Block: number;
  l2Block: number;
  addresses: {
    L2_CDM: string;
    L2_SB: string;
    L2MP: string;
    L1_SB: string;
    L1_CDM: string;
    PORTAL: string | null;
    ETH_LOCKBOX: string | null;
    ACCT: string;
  };
  tokens: ArbitraryTokenCheckedItem[];
  unifiedJson: string;
  durationMs: number;
}

export async function inspectArbitraryTokensUnified(params: {
  l1RpcUrl: string;
  l2RpcUrl: string;
  l1SbOverride?: string;
  proxyMode: ProxyMode;
  acctAddress?: string;
  pairsInput: ArbitraryTokenPairSpec[];
  amountMode?: UnifiedAmountMode;
  destMode?: UnifiedDestMode;
  includeAddressesHeader?: boolean;
  sequentialOrd?: boolean;
  signal?: AbortSignal;
}): Promise<ArbitraryTokenCheckResult> {
  const startedAt = Date.now();
  const l1Client = new SmartRpcClient({
    rpcUrl: params.l1RpcUrl,
    proxyMode: params.proxyMode,
    signal: params.signal,
  });
  const l2Client = new SmartRpcClient({
    rpcUrl: params.l2RpcUrl,
    proxyMode: params.proxyMode,
    signal: params.signal,
  });

  const [l1ChainIdHex, l1BlockHex, l2ChainIdHex, l2BlockHex] = await Promise.all([
    l1Client.call<Hex>('eth_chainId'),
    l1Client.call<Hex>('eth_blockNumber'),
    l2Client.call<Hex>('eth_chainId'),
    l2Client.call<Hex>('eth_blockNumber'),
  ]);

  const l1ChainId = Number(BigInt(l1ChainIdHex));
  const l1LatestBlock = BigInt(l1BlockHex);
  const l2ChainId = Number(BigInt(l2ChainIdHex));
  const l2LatestBlock = BigInt(l2BlockHex);
  const l2ChainInfo = getChainMeta(l2ChainId);

  const [reportedOtherBridge, reportedOtherMessenger] = await Promise.all([
    readFirstValidAddress(l2Client, L2_STANDARD_BRIDGE_PREDEPLOY, ['OTHER_BRIDGE', 'otherBridge']),
    readFirstValidAddress(l2Client, L2_CROSS_DOMAIN_MESSENGER_PREDEPLOY, [
      'OTHER_MESSENGER',
      'otherMessenger',
    ]),
  ]);

  let l1SbAddress: Address | null = null;
  if (params.l1SbOverride?.trim()) {
    if (!isAddress(params.l1SbOverride.trim())) {
      throw new Error(`指定された L1SB アドレス (${params.l1SbOverride}) が不正です。`);
    }
    l1SbAddress = getAddress(params.l1SbOverride.trim());
  } else {
    l1SbAddress = reportedOtherBridge;
  }
  if (!l1SbAddress) {
    throw new Error('L2StandardBridge から L1StandardBridge アドレスを自動取得できませんでした。');
  }

  const [l1SbMessenger, l1SbPausedRes] = await Promise.all([
    readFirstValidAddress(l1Client, l1SbAddress, ['MESSENGER', 'messenger']),
    l1Client.ethCall(l1SbAddress, CALL_PAUSED),
  ]);
  const l1SbPaused = l1SbPausedRes.success ? decodeBool(l1SbPausedRes.returnData) : null;
  const l1CdmAddress = reportedOtherMessenger ?? l1SbMessenger;
  if (!l1CdmAddress) {
    throw new Error('L1CrossDomainMessenger (L1CDM) アドレスを特定できませんでした。');
  }

  const [portalAddress, l1CdmPausedRes] = await Promise.all([
    readFirstValidAddress(l1Client, l1CdmAddress, ['PORTAL', 'portal']),
    l1Client.ethCall(l1CdmAddress, CALL_PAUSED),
  ]);
  const l1CdmPaused = l1CdmPausedRes.success ? decodeBool(l1CdmPausedRes.returnData) : null;

  let portalPaused: boolean | null = null;
  let ethLockboxAddress: Address | null = null;
  if (portalAddress) {
    const portalCalls = await l1Client.aggregateCalls([
      { target: portalAddress, callData: CALL_PAUSED },
      {
        target: portalAddress,
        callData: encodeFunctionData({ abi: bridgeDiscoveryAbi, functionName: 'ethLockbox' }),
      },
    ]);
    portalPaused = portalCalls[0]?.success ? decodeBool(portalCalls[0].returnData) : null;
    ethLockboxAddress = portalCalls[1]?.success ? decodeAddress(portalCalls[1].returnData) : null;
  }

  // Resolve pairs (including L2-only inputs via L2.remoteToken() / L2.l1Token())
  const needRemoteResolve: Array<{ idx: number; l2: Address }> = [];
  const normalizedPairs: Array<{ l1?: Address; l2?: Address }> = [];

  for (const spec of params.pairsInput) {
    const rawL1 = spec.l1Token?.trim() ?? '';
    const rawL2 = spec.l2Token?.trim() ?? '';
    if (!rawL1 && !rawL2) continue;

    if (rawL1 && !isAddress(rawL1)) {
      throw new Error(`L1トークンアドレスが不正です: ${rawL1}`);
    }
    if (rawL2 && !isAddress(rawL2)) {
      throw new Error(`L2トークンアドレスが不正です: ${rawL2}`);
    }

    const l1Addr = rawL1 ? getAddress(rawL1) : undefined;
    const l2Addr = rawL2 ? getAddress(rawL2) : undefined;
    const idx = normalizedPairs.length;
    normalizedPairs.push({ l1: l1Addr, l2: l2Addr });

    if (!l1Addr && l2Addr) {
      needRemoteResolve.push({ idx, l2: l2Addr });
    }
  }

  if (needRemoteResolve.length > 0) {
    const resolveCalls = needRemoteResolve.flatMap((r) => [
      { target: r.l2, callData: CALL_REMOTE_TOKEN },
      { target: r.l2, callData: CALL_L1_TOKEN },
    ]);
    const res = await l2Client.aggregateCalls(resolveCalls);
    needRemoteResolve.forEach((item, i) => {
      const rem = res[i * 2];
      const l1t = res[i * 2 + 1];
      const resolved =
        (rem?.success ? decodeAddress(rem.returnData) : null) ??
        (l1t?.success ? decodeAddress(l1t.returnData) : null);
      if (resolved) {
        normalizedPairs[item.idx].l1 = resolved;
      }
    });
  }

  const dedupedPairs: Array<{ l1: Address; l2: Address }> = [];
  const seenPair = new Set<string>();
  for (const pair of normalizedPairs) {
    if (!pair.l1 || !pair.l2) {
      throw new Error(
        pair.l2
          ? `L2トークン (${pair.l2}) から対応する L1 トークンを自動解決できませんでした。L1アドレスも併記してください。`
          : 'L1とL2のアドレスペアを指定してください。'
      );
    }
    const k = `${pair.l1.toLowerCase()}:${pair.l2.toLowerCase()}`;
    if (!seenPair.has(k)) {
      seenPair.add(k);
      dedupedPairs.push({ l1: pair.l1, l2: pair.l2 });
    }
  }

  if (dedupedPairs.length === 0) {
    throw new Error('チェック対象の有効なトークンペアが 0 件です。');
  }

  const uniqueL1 = Array.from(new Set(dedupedPairs.map((p) => p.l1)));
  const uniqueL2 = Array.from(new Set(dedupedPairs.map((p) => p.l2)));

  const depositCalls = dedupedPairs.map((p) => ({
    target: l1SbAddress!,
    callData: encodeFunctionData({
      abi: bridgeDiscoveryAbi,
      functionName: 'deposits',
      args: [p.l1, p.l2],
    }),
  }));

  const l1Calls = uniqueL1.flatMap((tok) => [
    { target: tok, callData: CALL_SYMBOL },
    { target: tok, callData: CALL_DECIMALS },
    {
      target: tok,
      callData: encodeFunctionData({
        abi: erc20ProbeAbi,
        functionName: 'balanceOf',
        args: [l1SbAddress!],
      }),
    },
    { target: tok, callData: CALL_PAUSED },
  ]);

  const l2Calls = uniqueL2.flatMap((tok) => [
    { target: tok, callData: CALL_SYMBOL },
    { target: tok, callData: CALL_DECIMALS },
    { target: tok, callData: CALL_TOTAL_SUPPLY },
    { target: tok, callData: CALL_REMOTE_TOKEN },
    { target: tok, callData: CALL_L1_TOKEN },
    { target: tok, callData: CALL_BRIDGE_UPPER },
    { target: tok, callData: CALL_L2_BRIDGE },
    { target: tok, callData: CALL_BRIDGE_LOWER },
  ]);

  const [depositResults, l1Results, l2Results, l2CodeMap, usdPriceMap] = await Promise.all([
    l1Client.aggregateCalls(depositCalls),
    l1Client.aggregateCalls(l1Calls),
    l2Client.aggregateCalls(l2Calls),
    l2Client.batchHasCode(uniqueL2),
    l1ChainId === 1
      ? fetchMainnetTokenUsdPrices(uniqueL1)
      : Promise.resolve(new Map<string, number>()),
  ]);

  // Quick recent finalize log lookup per pair (best-effort, capped to 25 pairs)
  const amountMode: UnifiedAmountMode = params.amountMode ?? 'finalize_or_cap';
  const destMode: UnifiedDestMode = params.destMode ?? 'finalize_or_acct';
  const recentFinalizeByPair = new Map<
    string,
    { txHash: string; amountRaw: bigint | null; to: string | null; from: string | null }
  >();

  if (
    (amountMode === 'finalize_or_cap' || destMode === 'finalize_or_acct') &&
    dedupedPairs.length <= 25
  ) {
    const lookbackFrom = l1LatestBlock > 400_000n ? l1LatestBlock - 400_000n : 0n;
    await Promise.all(
      dedupedPairs.map(async (pair) => {
        try {
          const logs = await l1Client.call<RawLogEntry[]>('eth_getLogs', [
            {
              address: l1SbAddress,
              fromBlock: `0x${lookbackFrom.toString(16)}`,
              toBlock: 'latest',
              topics: [
                [TOPIC_ERC20_BRIDGE_FINALIZED, TOPIC_ERC20_WITHDRAWAL_FINALIZED],
                pad(pair.l1, { size: 32 }).toLowerCase(),
                pad(pair.l2, { size: 32 }).toLowerCase(),
              ],
            },
          ]);
          if (Array.isArray(logs) && logs.length > 0) {
            const latest = logs[logs.length - 1];
            const fromAddr = topicToAddress(latest.topics?.[3]);
            const { to: toAddr, amount } = decodeFinalizeLogData(latest.data);
            recentFinalizeByPair.set(`${pair.l1.toLowerCase()}:${pair.l2.toLowerCase()}`, {
              txHash: latest.transactionHash,
              amountRaw: amount,
              to: toAddr,
              from: fromAddr,
            });
          }
        } catch {
          // Ignore wide-range getLogs rejections cleanly
        }
      })
    );
  }

  const l1MetaMap = new Map<
    string,
    { sym: string; dec: number; bal: bigint; paused: boolean | null; priceUsd: number | null }
  >();
  uniqueL1.forEach((tok, i) => {
    const base = i * 4;
    const sym = l1Results[base]?.success
      ? decodeStringOrBytes32(l1Results[base].returnData, 'UNKNOWN')
      : 'UNKNOWN';
    const dec = l1Results[base + 1]?.success ? decodeUint8(l1Results[base + 1].returnData, 18) : 18;
    const bal =
      (l1Results[base + 2]?.success ? decodeUint256(l1Results[base + 2].returnData) : null) ?? 0n;
    const paused = l1Results[base + 3]?.success ? decodeBool(l1Results[base + 3].returnData) : null;
    const priceUsd = usdPriceMap.get(tok.toLowerCase()) ?? null;
    l1MetaMap.set(tok.toLowerCase(), { sym, dec, bal, paused, priceUsd });
  });

  const l2MetaMap = new Map<
    string,
    {
      sym: string;
      dec: number;
      supply: bigint;
      hasCode: boolean;
      remoteToken: Address | null;
      bridge: Address | null;
    }
  >();
  uniqueL2.forEach((tok, i) => {
    const base = i * 8;
    const hasCode = l2CodeMap.get(tok.toLowerCase()) ?? false;
    const sym =
      hasCode && l2Results[base]?.success
        ? decodeStringOrBytes32(l2Results[base].returnData, 'UNKNOWN')
        : hasCode
          ? 'UNKNOWN'
          : 'UNDEPLOYED';
    const dec =
      hasCode && l2Results[base + 1]?.success
        ? decodeUint8(l2Results[base + 1].returnData, 18)
        : 18;
    const supply =
      (hasCode && l2Results[base + 2]?.success
        ? decodeUint256(l2Results[base + 2].returnData)
        : null) ?? 0n;
    const remoteToken =
      (hasCode && l2Results[base + 3]?.success
        ? decodeAddress(l2Results[base + 3].returnData)
        : null) ??
      (hasCode && l2Results[base + 4]?.success
        ? decodeAddress(l2Results[base + 4].returnData)
        : null);
    const bridge =
      (hasCode && l2Results[base + 5]?.success
        ? decodeAddress(l2Results[base + 5].returnData)
        : null) ??
      (hasCode && l2Results[base + 6]?.success
        ? decodeAddress(l2Results[base + 6].returnData)
        : null) ??
      (hasCode && l2Results[base + 7]?.success
        ? decodeAddress(l2Results[base + 7].returnData)
        : null);
    l2MetaMap.set(tok.toLowerCase(), { sym, dec, supply, hasCode, remoteToken, bridge });
  });

  const acct = resolveAcctAddress(params.acctAddress);
  const anyProtocolPaused = l1SbPaused === true || l1CdmPaused === true || portalPaused === true;

  const checkedItems: ArbitraryTokenCheckedItem[] = dedupedPairs.map((pair, idx) => {
    const depRes = depositResults[idx];
    const capBig = (depRes?.success ? decodeUint256(depRes.returnData) : null) ?? 0n;
    const l1Info = l1MetaMap.get(pair.l1.toLowerCase())!;
    const l2Info = l2MetaMap.get(pair.l2.toLowerCase())!;
    const fin = recentFinalizeByPair.get(`${pair.l1.toLowerCase()}:${pair.l2.toLowerCase()}`);

    const capFormatted = formatUnits(capBig, l1Info.dec);
    const balFormatted = formatUnits(l1Info.bal, l1Info.dec);
    const l2SupplyFormatted = formatUnits(l2Info.supply, l2Info.dec);

    const capNum = Number(capFormatted);
    const balNum = Number(balFormatted);
    const val =
      l1Info.priceUsd !== null && Number.isFinite(capNum) ? capNum * l1Info.priceUsd : 0;
    const bridgeBalanceUsd =
      l1Info.priceUsd !== null && Number.isFinite(balNum) ? balNum * l1Info.priceUsd : null;

    let amountBig = capBig;
    if (amountMode === 'vault') {
      amountBig = l1Info.bal;
    } else if (amountMode === 'finalize_or_cap' && fin?.amountRaw && fin.amountRaw > 0n) {
      amountBig = fin.amountRaw;
    }
    const amountFormatted = formatUnits(amountBig, l1Info.dec);

    let dest = acct;
    if (destMode === 'l1sb') {
      dest = l1SbAddress!;
    } else if (destMode === 'finalize_or_acct') {
      dest = fin?.to ?? fin?.from ?? acct;
    }

    const issues: PairGateIssueCode[] = [];
    const hasDeposit = capBig > 0n;
    if (hasDeposit) {
      if (anyProtocolPaused) issues.push('PROTOCOL_PAUSED');
      if (l1Info.paused === true) issues.push('L1_TOKEN_PAUSED');
      if (l1Info.bal < capBig) issues.push('UNDERCOLLATERALIZED');
      if (!l2Info.hasCode) issues.push('NO_L2_CONTRACT');
      else {
        if (!addrEq(l2Info.remoteToken, pair.l1)) issues.push('REMOTE_TOKEN_MISMATCH');
        if (!addrEq(l2Info.bridge, L2_STANDARD_BRIDGE_PREDEPLOY)) issues.push('L2_BRIDGE_MISMATCH');
      }
    }
    const gateStatus: PairGateStatus = !hasDeposit
      ? 'EMPTY'
      : issues.length === 0
        ? 'OPEN'
        : 'RESTRICTED';

    return {
      key: `${pair.l1.slice(0, 10)}#${idx + 1}`,
      l1: pair.l1,
      l2: pair.l2,
      dec: l1Info.dec,
      capRaw: capBig.toString(),
      amountRaw: amountBig.toString(),
      capFormatted,
      amountFormatted,
      sym: l1Info.sym,
      l2Sym: l2Info.sym,
      dest,
      val,
      ord: 0,
      grp: 0,
      priceUsd: l1Info.priceUsd,
      bridgeBalanceRaw: l1Info.bal.toString(),
      bridgeBalanceFormatted: balFormatted,
      bridgeBalanceUsd,
      l2TotalSupplyFormatted: l2SupplyFormatted,
      gateStatus,
      gateIssues: issues,
      latestFinalizeTxHash: fin?.txHash ?? null,
    };
  });

  // Always sort strictly by USD valuation descending
  checkedItems.sort((a, b) => {
    if (b.val !== a.val) return b.val - a.val;
    const diff = BigInt(b.capRaw) - BigInt(a.capRaw);
    return diff > 0n ? 1 : diff < 0n ? -1 : 0;
  });

  const sequentialOrd = params.sequentialOrd ?? false;
  checkedItems.forEach((item, idx) => {
    item.key = `${item.l1.slice(0, 10)}#${idx + 1}`;
    item.ord = sequentialOrd ? idx : 0;
  });

  const addresses = {
    L2_CDM: L2_CROSS_DOMAIN_MESSENGER_PREDEPLOY,
    L2_SB: L2_STANDARD_BRIDGE_PREDEPLOY,
    L2MP: L2_TO_L1_MESSAGE_PASSER_PREDEPLOY,
    L1_SB: l1SbAddress,
    L1_CDM: l1CdmAddress,
    PORTAL: portalAddress,
    ETH_LOCKBOX: ethLockboxAddress,
    ACCT: acct,
  };

  const rowsForJson = checkedItems.map((row) => ({
    key: row.key,
    l1: row.l1,
    l2: row.l2,
    dec: row.dec,
    cap: `__RAW_UINT_${row.capRaw}__`,
    amount: `__RAW_UINT_${row.amountRaw}__`,
    sym: row.sym,
    dest: row.dest,
    val: row.val,
    ord: row.ord,
    grp: row.grp,
  }));

  const includeAddressesHeader = params.includeAddressesHeader ?? true;
  const payload = includeAddressesHeader
    ? {
        chainId: l2ChainId,
        chainName: l2ChainInfo.name,
        l1ChainId,
        l1Block: Number(l1LatestBlock),
        addresses,
        tokens: rowsForJson,
      }
    : rowsForJson;

  const unifiedJson = JSON.stringify(payload, null, 2).replace(/"__RAW_UINT_(\d+)__"/g, '$1');

  return {
    chainId: l2ChainId,
    chainName: l2ChainInfo.name,
    l1ChainId,
    l1Block: Number(l1LatestBlock),
    l2Block: Number(l2LatestBlock),
    addresses,
    tokens: checkedItems,
    unifiedJson,
    durationMs: Date.now() - startedAt,
  };
}

export type L2TokenDirectoryCapSource = 'l1sb_or_l2_supply' | 'l2_supply' | 'l1sb_only';

export interface L2TokenDirectoryItem {
  key: string;
  l1: string;
  l2: string;
  dec: number;
  capRaw: string;
  amountRaw: string;
  capFormatted: string;
  amountFormatted: string;
  sym: string;
  l2Name: string;
  l1Symbol: string | null;
  dest: string;
  val: number;
  ord: number;
  grp: number;
  hasL1Pair: boolean;
  priceUsd: number | null;
  l2TotalSupplyRaw: string;
  l2TotalSupplyFormatted: string;
  l2TotalSupplyUsd: number | null;
  l1SbDepositsRaw: string;
  l1SbDepositsFormatted: string;
  l1SbDepositsUsd: number | null;
  l1VaultBalanceFormatted: string | null;
  l2BridgeAddress: string | null;
  sources: string[];
  logoUri?: string;
}

export interface L2TokenDirectoryResult {
  chainId: number;
  chainName: string;
  l1ChainId: number;
  l1Block: number;
  l2Block: number;
  addresses: {
    L2_CDM: string;
    L2_SB: string;
    L2MP: string;
    L1_SB: string;
    L1_CDM: string;
    PORTAL: string | null;
    ETH_LOCKBOX: string | null;
    ACCT: string;
  };
  tokens: L2TokenDirectoryItem[];
  unifiedJson: string;
  durationMs: number;
  stats: {
    totalCount: number;
    pairCount: number;
    l2OnlyCount: number;
    pricedCount: number;
    totalUsd: number;
  };
}

const ZERO_ADDRESS_STR: Address = '0x0000000000000000000000000000000000000000';
const MAINNET_WETH_ADDRESS: Address = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2';

const CHAIN_TO_DEFILLAMA_SLUG: Record<number, string> = {
  10: 'optimism',
  8453: 'base',
  81457: 'blast',
  34443: 'mode',
  7777777: 'zora',
  252: 'fraxtal',
  480: 'worldchain',
  130: 'unichain',
  1868: 'soneium',
  57073: 'ink',
  1135: 'lisk',
  7560: 'cyber',
  60808: 'bob',
  690: 'redstone',
};

const CHAIN_TO_COINGECKO_PLATFORM: Record<number, string> = {
  10: 'optimistic-ethereum',
  8453: 'base',
  81457: 'blast',
  34443: 'mode',
  7777777: 'zora-network',
  252: 'fraxtal',
  480: 'world-chain',
  1868: 'soneium',
  57073: 'ink',
  1135: 'lisk',
  60808: 'bob-network',
};

interface RawTokenListEntry {
  chainId?: number;
  address?: string;
  symbol?: string;
  name?: string;
  decimals?: number;
  logoURI?: string;
  extensions?: {
    bridgeInfo?: Record<string, { tokenAddress?: string }>;
  };
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs = 5500, signal?: AbortSignal): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onParentAbort = () => controller.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

async function fetchDeFiLlamaPricesByPrefix(
  prefix: string,
  addresses: Address[],
  signal?: AbortSignal
): Promise<Map<string, number>> {
  const priceMap = new Map<string, number>();
  if (!prefix || addresses.length === 0) return priceMap;
  const unique = Array.from(new Set(addresses.map((a) => a.toLowerCase())));
  const CHUNK = 85;
  for (let i = 0; i < unique.length; i += CHUNK) {
    if (signal?.aborted) break;
    const slice = unique.slice(i, i + CHUNK);
    const coinsParam = slice.map((a) => `${prefix}:${a}`).join(',');
    const data = await fetchJsonWithTimeout<{
      coins?: Record<string, { price?: number; confidence?: number }>;
    }>(`https://coins.llama.fi/prices/current/${coinsParam}`, 5000, signal);
    if (!data?.coins) continue;
    const re = new RegExp(`^${prefix}:`, 'i');
    for (const [k, v] of Object.entries(data.coins)) {
      if (
        typeof v?.price === 'number' &&
        Number.isFinite(v.price) &&
        v.price >= 0 &&
        (v.confidence === undefined || v.confidence >= 0.8)
      ) {
        priceMap.set(k.replace(re, '').toLowerCase(), v.price);
      }
    }
  }
  return priceMap;
}

export function serializeUnifiedDirectoryJson(
  meta: Pick<L2TokenDirectoryResult, 'chainId' | 'chainName' | 'l1ChainId' | 'l1Block' | 'addresses'>,
  items: L2TokenDirectoryItem[],
  opts?: {
    includeAddressesHeader?: boolean;
    sequentialOrd?: boolean;
    capSource?: L2TokenDirectoryCapSource;
  }
): string {
  const includeAddressesHeader = opts?.includeAddressesHeader ?? true;
  const sequentialOrd = opts?.sequentialOrd ?? false;
  const capSource = opts?.capSource ?? 'l1sb_or_l2_supply';

  const recomputed = items.map((item) => {
    const l1DepBig = BigInt(item.l1SbDepositsRaw || '0');
    const l2SupBig = BigInt(item.l2TotalSupplyRaw || '0');
    let capBig = l2SupBig;
    if (capSource === 'l1sb_only') {
      capBig = l1DepBig;
    } else if (capSource === 'l1sb_or_l2_supply') {
      capBig = l1DepBig > 0n ? l1DepBig : l2SupBig;
    }
    const capFmt = formatUnits(capBig, item.dec);
    const capNum = Number(capFmt);
    const val =
      item.priceUsd !== null && Number.isFinite(capNum) ? capNum * item.priceUsd : 0;
    return {
      item,
      capRaw: capBig.toString(),
      amountRaw: capBig.toString(),
      val,
    };
  });

  recomputed.sort((a, b) => {
    if (b.val !== a.val) return b.val - a.val;
    const diff = BigInt(b.capRaw) - BigInt(a.capRaw);
    return diff > 0n ? 1 : diff < 0n ? -1 : 0;
  });

  const rowsForJson = recomputed.map((r, idx) => {
    const prefix = r.item.hasL1Pair ? r.item.l1.slice(0, 10) : r.item.l2.slice(0, 10);
    return {
      key: `${prefix}#${idx + 1}`,
      l1: r.item.l1,
      l2: r.item.l2,
      dec: r.item.dec,
      cap: `__RAW_UINT_${r.capRaw}__`,
      amount: `__RAW_UINT_${r.amountRaw}__`,
      sym: r.item.sym,
      dest: r.item.dest,
      val: r.val,
      ord: sequentialOrd ? idx : 0,
      grp: r.item.grp,
    };
  });

  const payload = includeAddressesHeader
    ? {
        chainId: meta.chainId,
        chainName: meta.chainName,
        l1ChainId: meta.l1ChainId,
        l1Block: meta.l1Block,
        addresses: meta.addresses,
        tokens: rowsForJson,
      }
    : rowsForJson;

  return JSON.stringify(payload, null, 2).replace(/"__RAW_UINT_(\d+)__"/g, '$1');
}

export async function inspectL2TokenDirectoryUnified(params: {
  l1RpcUrl: string;
  l2RpcUrl: string;
  l1SbOverride?: string;
  proxyMode: ProxyMode;
  acctAddress?: string;
  existingResult?: InspectionResult | null;
  capSource?: L2TokenDirectoryCapSource;
  includeAddressesHeader?: boolean;
  sequentialOrd?: boolean;
  signal?: AbortSignal;
}): Promise<L2TokenDirectoryResult> {
  const startedAt = Date.now();
  const l1Client = new SmartRpcClient({
    rpcUrl: params.l1RpcUrl,
    proxyMode: params.proxyMode,
    signal: params.signal,
  });
  const l2Client = new SmartRpcClient({
    rpcUrl: params.l2RpcUrl,
    proxyMode: params.proxyMode,
    signal: params.signal,
  });

  const [l1ChainIdHex, l1BlockHex, l2ChainIdHex, l2BlockHex] = await Promise.all([
    l1Client.call<Hex>('eth_chainId'),
    l1Client.call<Hex>('eth_blockNumber'),
    l2Client.call<Hex>('eth_chainId'),
    l2Client.call<Hex>('eth_blockNumber'),
  ]);

  const l1ChainId = Number(BigInt(l1ChainIdHex));
  const l1LatestBlock = BigInt(l1BlockHex);
  const l2ChainId = Number(BigInt(l2ChainIdHex));
  const l2LatestBlock = BigInt(l2BlockHex);
  const l2ChainInfo = getChainMeta(l2ChainId);

  const [reportedOtherBridge, reportedOtherMessenger] = await Promise.all([
    readFirstValidAddress(l2Client, L2_STANDARD_BRIDGE_PREDEPLOY, ['OTHER_BRIDGE', 'otherBridge']),
    readFirstValidAddress(l2Client, L2_CROSS_DOMAIN_MESSENGER_PREDEPLOY, [
      'OTHER_MESSENGER',
      'otherMessenger',
    ]),
  ]);

  let l1SbAddress: Address | null = null;
  if (params.l1SbOverride?.trim()) {
    if (!isAddress(params.l1SbOverride.trim())) {
      throw new Error(`指定された L1SB アドレス (${params.l1SbOverride}) が不正です。`);
    }
    l1SbAddress = getAddress(params.l1SbOverride.trim());
  } else {
    l1SbAddress = reportedOtherBridge;
  }
  if (!l1SbAddress) {
    throw new Error('L2StandardBridge から L1StandardBridge アドレスを自動取得できませんでした。');
  }

  const l1SbMessenger = await readFirstValidAddress(l1Client, l1SbAddress, ['MESSENGER', 'messenger']);
  const l1CdmAddress = reportedOtherMessenger ?? l1SbMessenger;
  if (!l1CdmAddress) {
    throw new Error('L1CrossDomainMessenger (L1CDM) アドレスを特定できませんでした。');
  }

  const portalAddress = await readFirstValidAddress(l1Client, l1CdmAddress, ['PORTAL', 'portal']);
  let ethLockboxAddress: Address | null = null;
  if (portalAddress) {
    const lbRes = await l1Client
      .ethCall(
        portalAddress,
        encodeFunctionData({ abi: bridgeDiscoveryAbi, functionName: 'ethLockbox' })
      )
      .catch(() => ({ success: false, returnData: '0x' as Hex }));
    ethLockboxAddress = lbRes.success ? decodeAddress(lbRes.returnData) : null;
  }

  const acct =
    params.acctAddress && isAddress(params.acctAddress.trim())
      ? getAddress(params.acctAddress.trim())
      : DEFAULT_ACCT_ADDRESS;

  // Fetch public L2 token lists in parallel
  const cgPlatform = CHAIN_TO_COINGECKO_PLATFORM[l2ChainId];
  const [smolData, cgData, opData] = await Promise.all([
    fetchJsonWithTimeout<{ tokens?: RawTokenListEntry[] }>(
      `https://raw.githubusercontent.com/SmolDapp/tokenLists/main/lists/${l2ChainId}.json`,
      6000,
      params.signal
    ),
    cgPlatform
      ? fetchJsonWithTimeout<{ tokens?: RawTokenListEntry[] }>(
          `https://tokens.coingecko.com/${cgPlatform}/all.json`,
          6000,
          params.signal
        )
      : Promise.resolve(null),
    fetchJsonWithTimeout<{ tokens?: RawTokenListEntry[] }>(
      'https://static.optimism.io/optimism.tokenlist.json',
      6000,
      params.signal
    ),
  ]);

  interface CandidateL2Seed {
    l2: Address;
    listSymbol?: string;
    listName?: string;
    listDecimals?: number;
    listL1?: Address | null;
    logoUri?: string;
    sources: Set<string>;
  }

  const l2SeedMap = new Map<string, CandidateL2Seed>();
  const ensureSeed = (
    rawL2: string,
    sourceTag: string,
    patch?: Partial<Omit<CandidateL2Seed, 'l2' | 'sources'>>
  ) => {
    if (!isAddress(rawL2)) return;
    const checksummed = getAddress(rawL2);
    const key = checksummed.toLowerCase();
    let entry = l2SeedMap.get(key);
    if (!entry) {
      entry = {
        l2: checksummed,
        sources: new Set<string>(),
      };
      l2SeedMap.set(key, entry);
    }
    entry.sources.add(sourceTag);
    if (patch?.listSymbol && !entry.listSymbol) entry.listSymbol = patch.listSymbol;
    if (patch?.listName && !entry.listName) entry.listName = patch.listName;
    if (patch?.listDecimals !== undefined && entry.listDecimals === undefined) {
      entry.listDecimals = patch.listDecimals;
    }
    if (patch?.listL1 && !entry.listL1) entry.listL1 = patch.listL1;
    if (patch?.logoUri && !entry.logoUri) entry.logoUri = patch.logoUri;
  };

  // Canonical predeploys by chain
  if (l2ChainId === 81457) {
    ensureSeed('0x4300000000000000000000000000000000000003', 'Predeploy', {
      listSymbol: 'USDB',
      listName: 'USDB',
      listDecimals: 18,
    });
    ensureSeed('0x4300000000000000000000000000000000000004', 'Predeploy', {
      listSymbol: 'WETH',
      listName: 'Wrapped Ether',
      listDecimals: 18,
    });
  } else {
    ensureSeed('0x4200000000000000000000000000000000000006', 'Predeploy', {
      listSymbol: 'WETH',
      listName: 'Wrapped Ether',
      listDecimals: 18,
    });
  }

  const ingestList = (tokens: RawTokenListEntry[] | undefined, sourceTag: string) => {
    if (!Array.isArray(tokens)) return;
    for (const t of tokens) {
      if (t.chainId !== l2ChainId || !t.address || !isAddress(t.address)) continue;
      if (t.address.toLowerCase() === ZERO_ADDRESS_STR.toLowerCase()) continue;
      const extL1 = t.extensions?.bridgeInfo?.['1']?.tokenAddress;
      const validExtL1 = extL1 && isAddress(extL1) ? getAddress(extL1) : null;
      ensureSeed(t.address, sourceTag, {
        listSymbol: t.symbol,
        listName: t.name,
        listDecimals: typeof t.decimals === 'number' ? t.decimals : undefined,
        listL1: validExtL1,
        logoUri: t.logoURI,
      });
    }
  };

  ingestList(smolData?.tokens, 'SmolDapp');
  ingestList(cgData?.tokens, 'CoinGecko');
  ingestList(opData?.tokens, 'OptimismList');

  // Incorporate any pairs from an already-completed L1SB scan
  const scannedPairsByPairKey = new Map<string, BridgedTokenPair>();
  const scannedPairsByL2 = new Map<string, BridgedTokenPair[]>();
  if (params.existingResult && params.existingResult.l2Chain.chainId === l2ChainId) {
    for (const p of params.existingResult.pairs) {
      if (isAddress(p.l2Token.address) && isAddress(p.l1Token.address)) {
        const l1Checksum = getAddress(p.l1Token.address);
        const l2Checksum = getAddress(p.l2Token.address);
        scannedPairsByPairKey.set(
          `${l1Checksum.toLowerCase()}:${l2Checksum.toLowerCase()}`,
          p
        );
        const arr = scannedPairsByL2.get(l2Checksum.toLowerCase()) ?? [];
        arr.push(p);
        scannedPairsByL2.set(l2Checksum.toLowerCase(), arr);
        ensureSeed(l2Checksum, 'L1SB Scan', {
          listSymbol: p.l2Token.symbol !== 'UNKNOWN' ? p.l2Token.symbol : p.l1Token.symbol,
          listName: p.l2Token.name,
          listDecimals: p.l2Token.decimals,
        });
      }
    }
  }

  const candidateL2List = Array.from(l2SeedMap.values()).map((s) => s.l2);
  const l2Calls = candidateL2List.flatMap((tok) => [
    { target: tok, callData: CALL_SYMBOL },
    { target: tok, callData: CALL_NAME },
    { target: tok, callData: CALL_DECIMALS },
    { target: tok, callData: CALL_TOTAL_SUPPLY },
    { target: tok, callData: CALL_REMOTE_TOKEN },
    { target: tok, callData: CALL_L1_TOKEN },
    { target: tok, callData: CALL_BRIDGE_UPPER },
    { target: tok, callData: CALL_L2_BRIDGE },
    { target: tok, callData: CALL_BRIDGE_LOWER },
  ]);

  const l2CallRes = await l2Client.aggregateCalls(l2Calls);
  const needCodeCheck: Address[] = [];
  candidateL2List.forEach((tok, i) => {
    const base = i * 9;
    const anyData = [0, 1, 2, 3].some(
      (offset) =>
        l2CallRes[base + offset]?.success &&
        l2CallRes[base + offset].returnData !== '0x' &&
        l2CallRes[base + offset].returnData.length >= 66
    );
    if (!anyData) {
      needCodeCheck.push(tok);
    }
  });
  const l2CodeMap = needCodeCheck.length > 0 ? await l2Client.batchHasCode(needCodeCheck) : new Map<string, boolean>();

  interface OnChainL2Info {
    l2: Address;
    hasCode: boolean;
    sym: string;
    name: string;
    dec: number;
    totalSupply: bigint;
    onChainL1: Address | null;
    bridge: Address | null;
  }

  const l2InfoMap = new Map<string, OnChainL2Info>();
  candidateL2List.forEach((tok, i) => {
    const seed = l2SeedMap.get(tok.toLowerCase())!;
    const base = i * 9;
    const hasCode = l2CodeMap.get(tok.toLowerCase()) ?? true;
    const sym = hasCode && l2CallRes[base]?.success
      ? decodeStringOrBytes32(l2CallRes[base].returnData, seed.listSymbol || 'UNKNOWN')
      : (seed.listSymbol || 'UNDEPLOYED');
    const name = hasCode && l2CallRes[base + 1]?.success
      ? decodeStringOrBytes32(l2CallRes[base + 1].returnData, seed.listName || sym)
      : (seed.listName || sym);
    const dec = hasCode && l2CallRes[base + 2]?.success
      ? decodeUint8(l2CallRes[base + 2].returnData, seed.listDecimals ?? 18)
      : (seed.listDecimals ?? 18);
    const totalSupply = hasCode && l2CallRes[base + 3]?.success
      ? (decodeUint256(l2CallRes[base + 3].returnData) ?? 0n)
      : 0n;
    const rem1 = hasCode && l2CallRes[base + 4]?.success ? decodeAddress(l2CallRes[base + 4].returnData) : null;
    const rem2 = hasCode && l2CallRes[base + 5]?.success ? decodeAddress(l2CallRes[base + 5].returnData) : null;
    const br1 = hasCode && l2CallRes[base + 6]?.success ? decodeAddress(l2CallRes[base + 6].returnData) : null;
    const br2 = hasCode && l2CallRes[base + 7]?.success ? decodeAddress(l2CallRes[base + 7].returnData) : null;
    const br3 = hasCode && l2CallRes[base + 8]?.success ? decodeAddress(l2CallRes[base + 8].returnData) : null;

    l2InfoMap.set(tok.toLowerCase(), {
      l2: tok,
      hasCode,
      sym,
      name,
      dec,
      totalSupply,
      onChainL1: rem1 ?? rem2 ?? seed.listL1 ?? null,
      bridge: br1 ?? br2 ?? br3 ?? null,
    });
  });

  // Expand into (l1, l2) records + L2-native records
  interface DirectoryPairDraft {
    l1: Address | null;
    l2: Address;
    l2Info: OnChainL2Info;
    seed: CandidateL2Seed;
    scannedPair: BridgedTokenPair | null;
  }

  const drafts: DirectoryPairDraft[] = [];
  const seenPairKey = new Set<string>();

  for (const tok of candidateL2List) {
    const l2Info = l2InfoMap.get(tok.toLowerCase())!;
    if (!l2Info.hasCode) continue;
    const seed = l2SeedMap.get(tok.toLowerCase())!;
    const scannedForL2 = scannedPairsByL2.get(tok.toLowerCase()) ?? [];

    if (scannedForL2.length > 0) {
      for (const sp of scannedForL2) {
        const l1Addr = getAddress(sp.l1Token.address);
        const pk = `${l1Addr.toLowerCase()}:${tok.toLowerCase()}`;
        if (!seenPairKey.has(pk)) {
          seenPairKey.add(pk);
          drafts.push({
            l1: l1Addr,
            l2: tok,
            l2Info,
            seed,
            scannedPair: sp,
          });
        }
      }
      // If on-chain remoteToken points to a *different* L1 token (e.g. Blast USDB.remoteToken() == DAI while L1SB also logged USDC->USDB), include it too!
      if (l2Info.onChainL1 && l2Info.onChainL1.toLowerCase() !== ZERO_ADDRESS_STR.toLowerCase()) {
        const pk = `${l2Info.onChainL1.toLowerCase()}:${tok.toLowerCase()}`;
        if (!seenPairKey.has(pk)) {
          seenPairKey.add(pk);
          drafts.push({
            l1: l2Info.onChainL1,
            l2: tok,
            l2Info,
            seed,
            scannedPair: null,
          });
        }
      }
    } else if (l2Info.onChainL1 && l2Info.onChainL1.toLowerCase() !== ZERO_ADDRESS_STR.toLowerCase()) {
      const pk = `${l2Info.onChainL1.toLowerCase()}:${tok.toLowerCase()}`;
      if (!seenPairKey.has(pk)) {
        seenPairKey.add(pk);
        drafts.push({
          l1: l2Info.onChainL1,
          l2: tok,
          l2Info,
          seed,
          scannedPair: null,
        });
      }
    } else {
      const pk = `native:${tok.toLowerCase()}`;
      if (!seenPairKey.has(pk)) {
        seenPairKey.add(pk);
        drafts.push({
          l1: null,
          l2: tok,
          l2Info,
          seed,
          scannedPair: null,
        });
      }
    }
  }

  // Query L1 deposits & L1 token metadata for pairs without scannedPair
  const draftsNeedingL1 = drafts.filter((d) => d.l1 !== null && d.scannedPair === null);
  const uniqueL1ToQuery = Array.from(
    new Set(draftsNeedingL1.map((d) => d.l1!.toLowerCase()))
  ).map((a) => getAddress(a));

  const l1MetaCalls = uniqueL1ToQuery.flatMap((tok) => [
    { target: tok, callData: CALL_SYMBOL },
    { target: tok, callData: CALL_DECIMALS },
    {
      target: tok,
      callData: encodeFunctionData({
        abi: erc20ProbeAbi,
        functionName: 'balanceOf',
        args: [l1SbAddress],
      }),
    },
  ]);

  const l1DepositCalls = draftsNeedingL1.map((d) => ({
    target: l1SbAddress,
    callData: encodeFunctionData({
      abi: bridgeDiscoveryAbi,
      functionName: 'deposits',
      args: [d.l1!, d.l2],
    }),
  }));

  const allL1AddressesForPricing = Array.from(
    new Set([
      ...drafts.filter((d) => d.l1 !== null).map((d) => d.l1!),
      MAINNET_WETH_ADDRESS,
    ])
  );
  const llamaSlug = CHAIN_TO_DEFILLAMA_SLUG[l2ChainId] ?? '';

  const [l1MetaRes, l1DepositRes, l1Prices, l2Prices] = await Promise.all([
    l1Client.aggregateCalls(l1MetaCalls),
    l1Client.aggregateCalls(l1DepositCalls),
    l1ChainId === 1
      ? fetchDeFiLlamaPricesByPrefix('ethereum', allL1AddressesForPricing, params.signal)
      : Promise.resolve(new Map<string, number>()),
    llamaSlug
      ? fetchDeFiLlamaPricesByPrefix(
          llamaSlug,
          drafts.map((d) => d.l2),
          params.signal
        )
      : Promise.resolve(new Map<string, number>()),
  ]);

  const l1MetaByAddr = new Map<string, { sym: string; dec: number; bal: bigint }>();
  uniqueL1ToQuery.forEach((tok, i) => {
    const base = i * 3;
    const sym = l1MetaRes[base]?.success
      ? decodeStringOrBytes32(l1MetaRes[base].returnData, 'UNKNOWN')
      : 'UNKNOWN';
    const dec = l1MetaRes[base + 1]?.success ? decodeUint8(l1MetaRes[base + 1].returnData, 18) : 18;
    const bal = l1MetaRes[base + 2]?.success
      ? (decodeUint256(l1MetaRes[base + 2].returnData) ?? 0n)
      : 0n;
    l1MetaByAddr.set(tok.toLowerCase(), { sym, dec, bal });
  });

  const l1DepositByPair = new Map<string, bigint>();
  draftsNeedingL1.forEach((d, idx) => {
    const r = l1DepositRes[idx];
    const dep = r?.success ? (decodeUint256(r.returnData) ?? 0n) : 0n;
    l1DepositByPair.set(`${d.l1!.toLowerCase()}:${d.l2.toLowerCase()}`, dep);
  });

  const capSource = params.capSource ?? 'l1sb_or_l2_supply';
  const sequentialOrd = params.sequentialOrd ?? false;
  const wethPrice = l1Prices.get(MAINNET_WETH_ADDRESS.toLowerCase()) ?? null;

  const assembledItems: L2TokenDirectoryItem[] = drafts.map((d) => {
    const hasL1Pair = d.l1 !== null;
    const l1AddressStr = d.l1 ?? ZERO_ADDRESS_STR;

    let l1Sym: string | null = null;
    let dec = d.l2Info.dec;
    let l1DepBig = 0n;
    let l1BalBig: bigint | null = null;
    let dest: string = acct;

    if (d.scannedPair) {
      l1Sym = d.scannedPair.l1Token.symbol;
      dec = d.scannedPair.l1Token.decimals;
      l1DepBig = BigInt(d.scannedPair.depositRaw || '0');
      l1BalBig = BigInt(d.scannedPair.l1Token.bridgeBalanceRaw || '0');
      dest =
        d.scannedPair.latestFinalize?.bridgeTo ??
        d.scannedPair.latestFinalize?.portalTxSender ??
        acct;
    } else if (d.l1) {
      const l1Meta = l1MetaByAddr.get(d.l1.toLowerCase());
      l1Sym = l1Meta?.sym ?? null;
      if (l1Meta) {
        dec = l1Meta.dec;
        l1BalBig = l1Meta.bal;
      }
      l1DepBig = l1DepositByPair.get(`${d.l1.toLowerCase()}:${d.l2.toLowerCase()}`) ?? 0n;
    }

    const sym =
      d.l2Info.sym && d.l2Info.sym !== 'UNKNOWN' && d.l2Info.sym !== 'UNDEPLOYED'
        ? d.l2Info.sym
        : (l1Sym ?? d.seed.listSymbol ?? 'UNKNOWN');

    const l2SupBig = d.l2Info.totalSupply;
    const l2SupFmt = formatUnits(l2SupBig, d.l2Info.dec);
    const l1DepFmt = formatUnits(l1DepBig, dec);

    const isCanonicalWethPredeploy =
      d.l2.toLowerCase() === '0x4300000000000000000000000000000000000004' ||
      d.l2.toLowerCase() === '0x4200000000000000000000000000000000000006';

    const priceUsd =
      (d.l1 ? l1Prices.get(d.l1.toLowerCase()) : undefined) ??
      l2Prices.get(d.l2.toLowerCase()) ??
      (isCanonicalWethPredeploy ? wethPrice : null) ??
      (d.scannedPair?.l1Token.priceUsd ?? null);

    let capBig = l2SupBig;
    let capDec = d.l2Info.dec;
    if (capSource === 'l1sb_only') {
      capBig = l1DepBig;
      capDec = dec;
    } else if (capSource === 'l1sb_or_l2_supply') {
      if (l1DepBig > 0n) {
        capBig = l1DepBig;
        capDec = dec;
      } else {
        capBig = l2SupBig;
        capDec = d.l2Info.dec;
      }
    }

    const capFmt = formatUnits(capBig, capDec);
    const capNum = Number(capFmt);
    const val = priceUsd !== null && Number.isFinite(capNum) ? capNum * priceUsd : 0;

    const l2SupNum = Number(l2SupFmt);
    const l2TotalSupplyUsd =
      priceUsd !== null && Number.isFinite(l2SupNum) ? l2SupNum * priceUsd : null;

    const l1DepNum = Number(l1DepFmt);
    const l1SbDepositsUsd =
      priceUsd !== null && Number.isFinite(l1DepNum) ? l1DepNum * priceUsd : null;

    const l1VaultBalanceFormatted =
      l1BalBig !== null ? formatUnits(l1BalBig, dec) : null;

    return {
      key: `${(hasL1Pair ? l1AddressStr : d.l2).slice(0, 10)}#0`,
      l1: l1AddressStr,
      l2: d.l2,
      dec: capDec,
      capRaw: capBig.toString(),
      amountRaw: capBig.toString(),
      capFormatted: capFmt,
      amountFormatted: capFmt,
      sym,
      l2Name: d.l2Info.name,
      l1Symbol: l1Sym,
      dest,
      val,
      ord: 0,
      grp: 0,
      hasL1Pair,
      priceUsd,
      l2TotalSupplyRaw: l2SupBig.toString(),
      l2TotalSupplyFormatted: l2SupFmt,
      l2TotalSupplyUsd,
      l1SbDepositsRaw: l1DepBig.toString(),
      l1SbDepositsFormatted: l1DepFmt,
      l1SbDepositsUsd,
      l1VaultBalanceFormatted,
      l2BridgeAddress: d.l2Info.bridge,
      sources: Array.from(d.seed.sources),
      logoUri: d.seed.logoUri,
    };
  });

  // Sort strictly by USD valuation descending
  assembledItems.sort((a, b) => {
    if (b.val !== a.val) return b.val - a.val;
    const diff = BigInt(b.capRaw) - BigInt(a.capRaw);
    if (diff !== 0n) return diff > 0n ? 1 : -1;
    return Number(b.hasL1Pair) - Number(a.hasL1Pair);
  });

  assembledItems.forEach((item, idx) => {
    const prefix = item.hasL1Pair ? item.l1.slice(0, 10) : item.l2.slice(0, 10);
    item.key = `${prefix}#${idx + 1}`;
    item.ord = sequentialOrd ? idx : 0;
  });

  const addresses = {
    L2_CDM: L2_CROSS_DOMAIN_MESSENGER_PREDEPLOY,
    L2_SB: L2_STANDARD_BRIDGE_PREDEPLOY,
    L2MP: L2_TO_L1_MESSAGE_PASSER_PREDEPLOY,
    L1_SB: l1SbAddress,
    L1_CDM: l1CdmAddress,
    PORTAL: portalAddress,
    ETH_LOCKBOX: ethLockboxAddress,
    ACCT: acct,
  };

  const unifiedJson = serializeUnifiedDirectoryJson(
    {
      chainId: l2ChainId,
      chainName: l2ChainInfo.name,
      l1ChainId,
      l1Block: Number(l1LatestBlock),
      addresses,
    },
    assembledItems,
    {
      includeAddressesHeader: params.includeAddressesHeader ?? true,
      sequentialOrd,
      capSource,
    }
  );

  const pairCount = assembledItems.filter((t) => t.hasL1Pair).length;
  const pricedCount = assembledItems.filter((t) => t.priceUsd !== null).length;
  const totalUsd = assembledItems.reduce((acc, t) => acc + (t.val > 0 ? t.val : 0), 0);

  return {
    chainId: l2ChainId,
    chainName: l2ChainInfo.name,
    l1ChainId,
    l1Block: Number(l1LatestBlock),
    l2Block: Number(l2LatestBlock),
    addresses,
    tokens: assembledItems,
    unifiedJson,
    durationMs: Date.now() - startedAt,
    stats: {
      totalCount: assembledItems.length,
      pairCount,
      l2OnlyCount: assembledItems.length - pairCount,
      pricedCount,
      totalUsd,
    },
  };
}

export const BASE_L1_STANDARD_BRIDGE: Address = '0x3154Cf16ccdb4C6d922629664174b904d80F2C35';
export const BASE_L1_SB_DEPLOY_BLOCK = 17_481_768;
export const BASE_CHAIN_ID = 8453;

const TOPIC_OPTIMISM_MINTABLE_ERC20_CREATED = keccak256(
  toHex('OptimismMintableERC20Created(address,address,address)')
);
const TOPIC_STANDARD_L2_TOKEN_CREATED = keccak256(
  toHex('StandardL2TokenCreated(address,address)')
);

const l1MintableProbeAbi = parseAbi([
  'function supportsInterface(bytes4 interfaceId) view returns (bool)',
  'function mint(address _to, uint256 _amount)',
  'function l2Token() view returns (address)',
]);

const CALL_SUPPORTS_ERC165 = encodeFunctionData({
  abi: l1MintableProbeAbi,
  functionName: 'supportsInterface',
  args: ['0x01ffc9a7'],
});
const CALL_SUPPORTS_IOPTIMISM_MINTABLE = encodeFunctionData({
  abi: l1MintableProbeAbi,
  functionName: 'supportsInterface',
  args: ['0xec4fc8e3'],
});
const CALL_SUPPORTS_ILEGACY_MINTABLE = encodeFunctionData({
  abi: l1MintableProbeAbi,
  functionName: 'supportsInterface',
  args: ['0x1d1d8b63'],
});
const CALL_L2_TOKEN = encodeFunctionData({
  abi: l1MintableProbeAbi,
  functionName: 'l2Token',
});

export interface L1MintableTokenItem {
  key: string;
  l1: string;
  l2: string;
  dec: number;
  capRaw: string;
  amountRaw: string;
  capFormatted: string;
  amountFormatted: string;
  sym: string;
  l1Name: string;
  l2Symbol: string | null;
  l2Name: string | null;
  l2HasCode: boolean;
  dest: string;
  val: number;
  ord: number;
  grp: number;
  supportsErc165: boolean;
  supportsIOptimismMintable: boolean;
  supportsILegacyMintable: boolean;
  reportedBridge: string | null;
  reportedUpperBridge: string | null;
  bridgeMatchesL1Sb: boolean;
  mintFromL1SbOk: boolean;
  mintFromNonBridgeReverts: boolean;
  dummySelectorReverts: boolean;
  passedAllConditions: boolean;
  l1TotalSupplyRaw: string;
  l1TotalSupplyFormatted: string;
  l1TotalSupplyUsd: number | null;
  l2TotalSupplyRaw: string;
  l2TotalSupplyFormatted: string;
  l2TotalSupplyUsd: number | null;
  l1SbDepositsRaw: string;
  l1SbDepositsFormatted: string;
  l1SbVaultBalanceFormatted: string;
  priceUsd: number | null;
  sources: string[];
}

export interface L1MintableScanResult {
  chainId: number;
  chainName: string;
  l1ChainId: number;
  l1Block: number;
  l2Block: number;
  targetL1Sb: string;
  addresses: {
    L2_CDM: string;
    L2_SB: string;
    L2MP: string;
    L1_SB: string;
    L1_CDM: string;
    PORTAL: string | null;
    ETH_LOCKBOX: string | null;
    ACCT: string;
  };
  tokens: L1MintableTokenItem[];
  unifiedJson: string;
  durationMs: number;
  stats: {
    candidateCount: number;
    bridgeMatchedCount: number;
    verifiedCount: number;
    activeSupplyCount: number;
    pricedCount: number;
    totalL1SupplyUsd: number;
  };
}

export function serializeL1MintableUnifiedJson(
  meta: Pick<L1MintableScanResult, 'chainId' | 'chainName' | 'l1ChainId' | 'l1Block' | 'addresses'>,
  items: L1MintableTokenItem[],
  opts?: {
    includeAddressesHeader?: boolean;
    sequentialOrd?: boolean;
  }
): string {
  const includeAddressesHeader = opts?.includeAddressesHeader ?? true;
  const sequentialOrd = opts?.sequentialOrd ?? false;

  const sorted = [...items].sort((a, b) => {
    if (b.val !== a.val) return b.val - a.val;
    const diff = BigInt(b.capRaw) - BigInt(a.capRaw);
    if (diff !== 0n) return diff > 0n ? 1 : -1;
    return a.sym.localeCompare(b.sym);
  });

  const rows = sorted.map((item, idx) => ({
    key: `${item.l1.slice(0, 10)}#${idx + 1}`,
    l1: item.l1,
    l2: item.l2,
    dec: item.dec,
    cap: `__RAW_UINT_${item.capRaw}__`,
    amount: `__RAW_UINT_${item.amountRaw}__`,
    sym: item.sym,
    dest: item.dest,
    val: item.val,
    ord: sequentialOrd ? idx : 0,
    grp: item.grp,
  }));

  const payload = includeAddressesHeader
    ? {
        chainId: meta.chainId,
        chainName: meta.chainName,
        l1ChainId: meta.l1ChainId,
        l1Block: meta.l1Block,
        addresses: meta.addresses,
        tokens: rows,
      }
    : rows;

  return JSON.stringify(payload, null, 2).replace(/"__RAW_UINT_(\d+)__"/g, '$1');
}

async function fetchLogsAdaptiveRange(
  client: SmartRpcClient,
  filter: { address?: Address; topics: unknown[] },
  fromBlock: number,
  toBlock: number,
  out: RawLogEntry[],
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) {
    throw new DOMException('Scan cancelled by user', 'AbortError');
  }
  if (fromBlock > toBlock) return;

  const res = await client.callRaw<RawLogEntry[]>('eth_getLogs', [
    {
      ...(filter.address ? { address: filter.address } : {}),
      fromBlock: `0x${fromBlock.toString(16)}`,
      toBlock: `0x${toBlock.toString(16)}`,
      topics: filter.topics,
    },
  ]);

  if (!res.error && Array.isArray(res.result)) {
    out.push(...res.result);
    return;
  }

  const errMsg = res.error?.message ?? '';
  const alchemyHint = errMsg.match(/\[(0x[0-9a-fA-F]+),\s*(0x[0-9a-fA-F]+)\]/);
  if (alchemyHint) {
    const hintedEnd = Number(BigInt(alchemyHint[2]));
    if (hintedEnd >= fromBlock && hintedEnd < toBlock) {
      const subRes = await client.callRaw<RawLogEntry[]>('eth_getLogs', [
        {
          ...(filter.address ? { address: filter.address } : {}),
          fromBlock: `0x${fromBlock.toString(16)}`,
          toBlock: `0x${hintedEnd.toString(16)}`,
          topics: filter.topics,
        },
      ]);
      if (!subRes.error && Array.isArray(subRes.result)) {
        out.push(...subRes.result);
        await fetchLogsAdaptiveRange(client, filter, hintedEnd + 1, toBlock, out, signal);
        return;
      }
    }
  }

  if (fromBlock >= toBlock) return;
  const mid = Math.floor((fromBlock + toBlock) / 2);
  await Promise.all([
    fetchLogsAdaptiveRange(client, filter, fromBlock, mid, out, signal),
    fetchLogsAdaptiveRange(client, filter, mid + 1, toBlock, out, signal),
  ]);
}

export async function inspectL1MintableTokens(params: {
  l1RpcUrl: string;
  l2RpcUrl: string;
  targetMode?: 'base' | 'selected';
  l1SbOverride?: string;
  proxyMode: ProxyMode;
  acctAddress?: string;
  existingResult?: InspectionResult | null;
  extraL1Addresses?: string[];
  includeCoinGeckoEth?: boolean;
  onProgress?: (message: string) => void;
  signal?: AbortSignal;
}): Promise<L1MintableScanResult> {
  const startedAt = Date.now();
  const targetMode = params.targetMode ?? 'base';
  const includeCoinGeckoEth = params.includeCoinGeckoEth ?? true;

  const basePreset = OP_STACK_PRESETS.find((p) => p.id === 'base-mainnet');
  const resolvedL2RpcUrl =
    targetMode === 'base' && basePreset
      ? buildPresetL2Rpc(basePreset, params.l1RpcUrl, params.l2RpcUrl)
      : params.l2RpcUrl.trim();

  const l1Client = new SmartRpcClient({
    rpcUrl: params.l1RpcUrl,
    proxyMode: params.proxyMode,
    signal: params.signal,
  });
  const l2Client = new SmartRpcClient({
    rpcUrl: resolvedL2RpcUrl,
    proxyMode: params.proxyMode,
    signal: params.signal,
  });

  params.onProgress?.('L1 / L2 エンドポイントと対象 L1StandardBridge を確認中...');

  const [l1ChainIdHex, l1BlockHex, l2ChainIdHex, l2BlockHex] = await Promise.all([
    l1Client.call<Hex>('eth_chainId'),
    l1Client.call<Hex>('eth_blockNumber'),
    l2Client.call<Hex>('eth_chainId'),
    l2Client.call<Hex>('eth_blockNumber'),
  ]);

  const l1ChainId = Number(BigInt(l1ChainIdHex));
  const l1LatestBlock = BigInt(l1BlockHex);
  const l2ChainId = Number(BigInt(l2ChainIdHex));
  const l2LatestBlock = BigInt(l2BlockHex);
  const l2ChainInfo = getChainMeta(l2ChainId);

  const [reportedOtherBridge, reportedOtherMessenger] = await Promise.all([
    readFirstValidAddress(l2Client, L2_STANDARD_BRIDGE_PREDEPLOY, ['OTHER_BRIDGE', 'otherBridge']),
    readFirstValidAddress(l2Client, L2_CROSS_DOMAIN_MESSENGER_PREDEPLOY, [
      'OTHER_MESSENGER',
      'otherMessenger',
    ]),
  ]);

  let l1SbAddress: Address | null = null;
  const trimmedOverride = params.l1SbOverride?.trim() ?? '';
  if (trimmedOverride && targetMode !== 'base') {
    if (!isAddress(trimmedOverride)) {
      throw new Error(`指定された L1SB アドレス (${params.l1SbOverride}) が不正です。`);
    }
    l1SbAddress = getAddress(trimmedOverride);
  } else if (targetMode === 'base' && trimmedOverride && isAddress(trimmedOverride)) {
    l1SbAddress = getAddress(trimmedOverride);
  } else if (targetMode === 'base') {
    l1SbAddress = reportedOtherBridge ?? BASE_L1_STANDARD_BRIDGE;
  } else {
    l1SbAddress = reportedOtherBridge;
  }

  if (!l1SbAddress) {
    throw new Error('対象チェーンの L1StandardBridge アドレスを特定できませんでした。');
  }

  const l1SbMessenger = await readFirstValidAddress(l1Client, l1SbAddress, ['MESSENGER', 'messenger']);
  const l1CdmAddress = reportedOtherMessenger ?? l1SbMessenger ?? ZERO_ADDRESS_STR;
  const portalAddress =
    l1CdmAddress !== ZERO_ADDRESS_STR
      ? await readFirstValidAddress(l1Client, l1CdmAddress, ['PORTAL', 'portal'])
      : null;

  let ethLockboxAddress: Address | null = null;
  if (portalAddress) {
    const lbRes = await l1Client
      .ethCall(
        portalAddress,
        encodeFunctionData({ abi: bridgeDiscoveryAbi, functionName: 'ethLockbox' })
      )
      .catch(() => ({ success: false, returnData: '0x' as Hex }));
    ethLockboxAddress = lbRes.success ? decodeAddress(lbRes.returnData) : null;
  }

  const acct =
    params.acctAddress && isAddress(params.acctAddress.trim())
      ? getAddress(params.acctAddress.trim())
      : DEFAULT_ACCT_ADDRESS;

  const isBaseL1Sb = l1SbAddress.toLowerCase() === BASE_L1_STANDARD_BRIDGE.toLowerCase();
  const deployBlockNum = isBaseL1Sb
    ? BASE_L1_SB_DEPLOY_BLOCK
    : Number(await findContractDeployBlock(l1Client, l1SbAddress, l1LatestBlock));
  const latestBlockNum = Number(l1LatestBlock);

  params.onProgress?.(
    `L1 候補トークン収集中 (${l2ChainInfo.name} L1SB ${l1SbAddress.slice(0, 10)}… / Block #${deployBlockNum.toLocaleString()}〜)...`
  );

  const finalizeLogs: RawLogEntry[] = [];
  const factoryLogs: RawLogEntry[] = [];

  const [, , opData, smolData, cgData] = await Promise.all([
    fetchLogsAdaptiveRange(
      l1Client,
      {
        address: l1SbAddress,
        topics: [[TOPIC_ERC20_BRIDGE_FINALIZED, TOPIC_ERC20_WITHDRAWAL_FINALIZED]],
      },
      deployBlockNum,
      latestBlockNum,
      finalizeLogs,
      params.signal
    ),
    fetchLogsAdaptiveRange(
      l1Client,
      {
        topics: [[TOPIC_OPTIMISM_MINTABLE_ERC20_CREATED, TOPIC_STANDARD_L2_TOKEN_CREATED]],
      },
      deployBlockNum,
      latestBlockNum,
      factoryLogs,
      params.signal
    ),
    fetchJsonWithTimeout<{ tokens?: RawTokenListEntry[] }>(
      'https://static.optimism.io/optimism.tokenlist.json',
      6000,
      params.signal
    ),
    fetchJsonWithTimeout<{ tokens?: RawTokenListEntry[] }>(
      `https://raw.githubusercontent.com/SmolDapp/tokenLists/main/lists/${l1ChainId}.json`,
      6000,
      params.signal
    ),
    includeCoinGeckoEth && l1ChainId === 1
      ? fetchJsonWithTimeout<{ tokens?: RawTokenListEntry[] }>(
          'https://tokens.coingecko.com/ethereum/all.json',
          7000,
          params.signal
        )
      : Promise.resolve(null),
  ]);

  interface CandidateL1Seed {
    l1: Address;
    l2Hint: Address | null;
    sources: Set<string>;
  }

  const candidateMap = new Map<string, CandidateL1Seed>();
  const addCandidate = (rawL1: string | null | undefined, rawL2: string | null | undefined, source: string) => {
    if (!rawL1 || !isAddress(rawL1)) return;
    const l1 = getAddress(rawL1);
    if (l1.toLowerCase() === ZERO_ADDRESS_STR.toLowerCase()) return;
    const key = l1.toLowerCase();
    let entry = candidateMap.get(key);
    if (!entry) {
      entry = { l1, l2Hint: null, sources: new Set<string>() };
      candidateMap.set(key, entry);
    }
    entry.sources.add(source);
    if (!entry.l2Hint && rawL2 && isAddress(rawL2)) {
      const l2Addr = getAddress(rawL2);
      if (l2Addr.toLowerCase() !== ZERO_ADDRESS_STR.toLowerCase()) {
        entry.l2Hint = l2Addr;
      }
    }
  };

  for (const log of finalizeLogs) {
    addCandidate(
      topicToAddress(log.topics?.[1]),
      topicToAddress(log.topics?.[2]),
      'L1SB_Finalize'
    );
  }
  for (const log of factoryLogs) {
    addCandidate(
      topicToAddress(log.topics?.[1]),
      topicToAddress(log.topics?.[2]),
      'FactoryLog'
    );
  }
  for (const t of opData?.tokens ?? []) {
    if (t.chainId === l1ChainId) addCandidate(t.address, null, 'OptimismList');
  }
  for (const t of smolData?.tokens ?? []) {
    if (t.chainId === l1ChainId) addCandidate(t.address, null, 'SmolDapp');
  }
  for (const t of cgData?.tokens ?? []) {
    if (t.chainId === l1ChainId) addCandidate(t.address, null, 'CoinGecko');
  }
  if (params.existingResult && params.existingResult.l2Chain.chainId === l2ChainId) {
    for (const p of params.existingResult.pairs) {
      addCandidate(p.l1Token.address, p.l2Token.address, 'L1SB Scan');
    }
  }
  for (const raw of params.extraL1Addresses ?? []) {
    addCandidate(raw, null, 'Manual');
  }

  const candidates = Array.from(candidateMap.values());
  params.onProgress?.(
    `${candidates.length.toLocaleString()} 件の L1 トークン候補に対して supportsInterface(0x01ffc9a7) と bridge() を一括照会中...`
  );

  // Parallel Multicall3 sweep across candidates
  const SWEEP_CHUNK = 80;
  const candidateChunks: CandidateL1Seed[][] = [];
  for (let i = 0; i < candidates.length; i += SWEEP_CHUNK) {
    candidateChunks.push(candidates.slice(i, i + SWEEP_CHUNK));
  }

  interface BridgeMatchedCandidate {
    seed: CandidateL1Seed;
    supportsErc165: boolean;
    reportedBridge: Address | null;
    reportedUpperBridge: Address | null;
    bridgeMatchesL1Sb: boolean;
  }

  const bridgeMatched: BridgeMatchedCandidate[] = [];
  let chunkCursor = 0;
  const workers = Array.from({ length: Math.min(5, Math.max(1, candidateChunks.length)) }, async () => {
    while (chunkCursor < candidateChunks.length) {
      const slice = candidateChunks[chunkCursor++];
      const calls = slice.flatMap((c) => [
        { target: c.l1, callData: CALL_SUPPORTS_ERC165 },
        { target: c.l1, callData: CALL_BRIDGE_LOWER },
        { target: c.l1, callData: CALL_BRIDGE_UPPER },
      ]);
      const res = await l1Client.aggregateCalls(calls);
      for (let i = 0; i < slice.length; i++) {
        const b = i * 3;
        const supRes = res[b];
        const brLowRes = res[b + 1];
        const brUpRes = res[b + 2];

        const supportsErc165 = supRes?.success ? decodeBool(supRes.returnData) === true : false;
        const reportedBridge = brLowRes?.success ? decodeAddress(brLowRes.returnData) : null;
        const reportedUpperBridge = brUpRes?.success ? decodeAddress(brUpRes.returnData) : null;
        const bridgeMatchesL1Sb = addrEq(reportedBridge, l1SbAddress);

        if (bridgeMatchesL1Sb || addrEq(reportedUpperBridge, l1SbAddress)) {
          bridgeMatched.push({
            seed: slice[i],
            supportsErc165,
            reportedBridge,
            reportedUpperBridge,
            bridgeMatchesL1Sb,
          });
        }
      }
    }
  });
  await Promise.all(workers);

  params.onProgress?.(
    `bridge() == ${l1SbAddress.slice(0, 10)}… 候補 ${bridgeMatched.length} 件を検出。mint(address,uint256) の msg.sender == L1SB 権限・残高・価格を検証中...`
  );

  // For every bridgeMatched token, verify mint(address,uint256) caller restriction & probe L1 metadata
  const mintCallData = encodeFunctionData({
    abi: l1MintableProbeAbi,
    functionName: 'mint',
    args: [acct, 1n],
  });
  const nonBridgeCallerA = '0x000000000000000000000000000000000000dEaD' as Address;
  const nonBridgeCallerB = '0x0000000000000000000000000000000000000001' as Address;

  const l1MetaCalls = bridgeMatched.flatMap((m) => [
    { target: m.seed.l1, callData: CALL_SYMBOL },
    { target: m.seed.l1, callData: CALL_NAME },
    { target: m.seed.l1, callData: CALL_DECIMALS },
    { target: m.seed.l1, callData: CALL_TOTAL_SUPPLY },
    { target: m.seed.l1, callData: CALL_REMOTE_TOKEN },
    { target: m.seed.l1, callData: CALL_L2_TOKEN },
    { target: m.seed.l1, callData: CALL_SUPPORTS_IOPTIMISM_MINTABLE },
    { target: m.seed.l1, callData: CALL_SUPPORTS_ILEGACY_MINTABLE },
    {
      target: m.seed.l1,
      callData: encodeFunctionData({
        abi: erc20ProbeAbi,
        functionName: 'balanceOf',
        args: [l1SbAddress!],
      }),
    },
  ]);

  const [l1MetaRes, mintSimResults] = await Promise.all([
    l1Client.aggregateCalls(l1MetaCalls),
    Promise.all(
      bridgeMatched.map(async (m) => {
        const [fromSb, fromDead, fromOne, dummyFromSb] = await Promise.all([
          l1Client.callRaw<Hex>('eth_call', [{ from: l1SbAddress, to: m.seed.l1, data: mintCallData }, 'latest']),
          l1Client.callRaw<Hex>('eth_call', [{ from: nonBridgeCallerA, to: m.seed.l1, data: mintCallData }, 'latest']),
          l1Client.callRaw<Hex>('eth_call', [{ from: nonBridgeCallerB, to: m.seed.l1, data: mintCallData }, 'latest']),
          l1Client.callRaw<Hex>('eth_call', [{ from: l1SbAddress, to: m.seed.l1, data: '0xdeadbeef' }, 'latest']),
        ]);
        return {
          mintFromL1SbOk: !fromSb.error,
          mintFromNonBridgeReverts: Boolean(fromDead.error) && Boolean(fromOne.error),
          dummySelectorReverts: Boolean(dummyFromSb.error),
        };
      })
    ),
  ]);

  interface EnrichedL1Row {
    match: BridgeMatchedCandidate;
    mintCheck: {
      mintFromL1SbOk: boolean;
      mintFromNonBridgeReverts: boolean;
      dummySelectorReverts: boolean;
    };
    sym: string;
    name: string;
    dec: number;
    l1TotalSupply: bigint;
    l2Address: Address;
    supportsIOptimismMintable: boolean;
    supportsILegacyMintable: boolean;
    l1SbVaultBalance: bigint;
    passedAllConditions: boolean;
  }

  const enrichedRows: EnrichedL1Row[] = bridgeMatched.map((m, idx) => {
    const b = idx * 9;
    const sym = l1MetaRes[b]?.success
      ? decodeStringOrBytes32(l1MetaRes[b].returnData, 'UNKNOWN')
      : 'UNKNOWN';
    const name = l1MetaRes[b + 1]?.success
      ? decodeStringOrBytes32(l1MetaRes[b + 1].returnData, sym)
      : sym;
    const dec = l1MetaRes[b + 2]?.success ? decodeUint8(l1MetaRes[b + 2].returnData, 18) : 18;
    const l1TotalSupply = l1MetaRes[b + 3]?.success
      ? (decodeUint256(l1MetaRes[b + 3].returnData) ?? 0n)
      : 0n;
    const rem1 = l1MetaRes[b + 4]?.success ? decodeAddress(l1MetaRes[b + 4].returnData) : null;
    const rem2 = l1MetaRes[b + 5]?.success ? decodeAddress(l1MetaRes[b + 5].returnData) : null;
    const l2Address = rem1 ?? rem2 ?? m.seed.l2Hint ?? ZERO_ADDRESS_STR;
    const supportsIOptimismMintable = l1MetaRes[b + 6]?.success
      ? decodeBool(l1MetaRes[b + 6].returnData) === true
      : false;
    const supportsILegacyMintable = l1MetaRes[b + 7]?.success
      ? decodeBool(l1MetaRes[b + 7].returnData) === true
      : false;
    const l1SbVaultBalance = l1MetaRes[b + 8]?.success
      ? (decodeUint256(l1MetaRes[b + 8].returnData) ?? 0n)
      : 0n;

    const mintCheck = mintSimResults[idx];
    const passedAllConditions =
      m.supportsErc165 &&
      m.bridgeMatchesL1Sb &&
      mintCheck.mintFromL1SbOk &&
      mintCheck.mintFromNonBridgeReverts &&
      mintCheck.dummySelectorReverts;

    return {
      match: m,
      mintCheck,
      sym,
      name,
      dec,
      l1TotalSupply,
      l2Address,
      supportsIOptimismMintable,
      supportsILegacyMintable,
      l1SbVaultBalance,
      passedAllConditions,
    };
  });

  // Strict match list: L1 token supportsInterface(0x01ffc9a7)==true, mint(address,uint256) restricted to L1SB, bridge()==L1SB
  const verifiedRows = enrichedRows.filter((r) => r.passedAllConditions);

  const l2AddressesToQuery = Array.from(
    new Set(
      verifiedRows
        .map((r) => r.l2Address)
        .filter((a) => a.toLowerCase() !== ZERO_ADDRESS_STR.toLowerCase())
    )
  );

  const l2Calls = l2AddressesToQuery.flatMap((tok) => [
    { target: tok, callData: CALL_SYMBOL },
    { target: tok, callData: CALL_NAME },
    { target: tok, callData: CALL_DECIMALS },
    { target: tok, callData: CALL_TOTAL_SUPPLY },
  ]);

  const l1DepositCalls = verifiedRows.map((r) => ({
    target: l1SbAddress!,
    callData: encodeFunctionData({
      abi: bridgeDiscoveryAbi,
      functionName: 'deposits',
      args: [r.match.seed.l1, r.l2Address],
    }),
  }));

  const llamaSlug = CHAIN_TO_DEFILLAMA_SLUG[l2ChainId] ?? '';

  const [l2MetaRes, l2CodeMap, l1DepositRes, l1Prices, l2Prices] = await Promise.all([
    l2Client.aggregateCalls(l2Calls),
    l2AddressesToQuery.length > 0
      ? l2Client.batchHasCode(l2AddressesToQuery)
      : Promise.resolve(new Map<string, boolean>()),
    l1Client.aggregateCalls(l1DepositCalls),
    l1ChainId === 1
      ? fetchDeFiLlamaPricesByPrefix(
          'ethereum',
          verifiedRows.map((r) => r.match.seed.l1),
          params.signal
        )
      : Promise.resolve(new Map<string, number>()),
    llamaSlug && l2AddressesToQuery.length > 0
      ? fetchDeFiLlamaPricesByPrefix(llamaSlug, l2AddressesToQuery, params.signal)
      : Promise.resolve(new Map<string, number>()),
  ]);

  const l2MetaByAddr = new Map<
    string,
    { hasCode: boolean; symbol: string; name: string; decimals: number; totalSupply: bigint }
  >();
  l2AddressesToQuery.forEach((tok, idx) => {
    const b = idx * 4;
    const hasCode = l2CodeMap.get(tok.toLowerCase()) ?? false;
    const symbol = hasCode && l2MetaRes[b]?.success
      ? decodeStringOrBytes32(l2MetaRes[b].returnData, 'UNKNOWN')
      : 'UNKNOWN';
    const name = hasCode && l2MetaRes[b + 1]?.success
      ? decodeStringOrBytes32(l2MetaRes[b + 1].returnData, symbol)
      : symbol;
    const decimals = hasCode && l2MetaRes[b + 2]?.success
      ? decodeUint8(l2MetaRes[b + 2].returnData, 18)
      : 18;
    const totalSupply = hasCode && l2MetaRes[b + 3]?.success
      ? (decodeUint256(l2MetaRes[b + 3].returnData) ?? 0n)
      : 0n;
    l2MetaByAddr.set(tok.toLowerCase(), { hasCode, symbol, name, decimals, totalSupply });
  });

  const items: L1MintableTokenItem[] = verifiedRows.map((row, idx) => {
    const depRes = l1DepositRes[idx];
    const l1SbDeposits = depRes?.success ? (decodeUint256(depRes.returnData) ?? 0n) : 0n;
    const l2Meta = l2MetaByAddr.get(row.l2Address.toLowerCase());

    const l1SupplyFmt = formatUnits(row.l1TotalSupply, row.dec);
    const l1SupplyNum = Number(l1SupplyFmt);
    const l2SupplyBig = l2Meta?.totalSupply ?? 0n;
    const l2Dec = l2Meta?.decimals ?? row.dec;
    const l2SupplyFmt = formatUnits(l2SupplyBig, l2Dec);
    const l2SupplyNum = Number(l2SupplyFmt);

    const priceUsd =
      l1Prices.get(row.match.seed.l1.toLowerCase()) ??
      l2Prices.get(row.l2Address.toLowerCase()) ??
      null;

    const l1TotalSupplyUsd =
      priceUsd !== null && Number.isFinite(l1SupplyNum) ? l1SupplyNum * priceUsd : null;
    const l2TotalSupplyUsd =
      priceUsd !== null && Number.isFinite(l2SupplyNum) ? l2SupplyNum * priceUsd : null;
    const val = l1TotalSupplyUsd ?? 0;

    return {
      key: `${row.match.seed.l1.slice(0, 10)}#0`,
      l1: row.match.seed.l1,
      l2: row.l2Address,
      dec: row.dec,
      capRaw: row.l1TotalSupply.toString(),
      amountRaw: row.l1TotalSupply.toString(),
      capFormatted: l1SupplyFmt,
      amountFormatted: l1SupplyFmt,
      sym: row.sym,
      l1Name: row.name,
      l2Symbol: l2Meta?.symbol ?? null,
      l2Name: l2Meta?.name ?? null,
      l2HasCode: l2Meta?.hasCode ?? false,
      dest: acct,
      val,
      ord: 0,
      grp: 0,
      supportsErc165: row.match.supportsErc165,
      supportsIOptimismMintable: row.supportsIOptimismMintable,
      supportsILegacyMintable: row.supportsILegacyMintable,
      reportedBridge: row.match.reportedBridge,
      reportedUpperBridge: row.match.reportedUpperBridge,
      bridgeMatchesL1Sb: row.match.bridgeMatchesL1Sb,
      mintFromL1SbOk: row.mintCheck.mintFromL1SbOk,
      mintFromNonBridgeReverts: row.mintCheck.mintFromNonBridgeReverts,
      dummySelectorReverts: row.mintCheck.dummySelectorReverts,
      passedAllConditions: row.passedAllConditions,
      l1TotalSupplyRaw: row.l1TotalSupply.toString(),
      l1TotalSupplyFormatted: l1SupplyFmt,
      l1TotalSupplyUsd,
      l2TotalSupplyRaw: l2SupplyBig.toString(),
      l2TotalSupplyFormatted: l2SupplyFmt,
      l2TotalSupplyUsd,
      l1SbDepositsRaw: l1SbDeposits.toString(),
      l1SbDepositsFormatted: formatUnits(l1SbDeposits, row.dec),
      l1SbVaultBalanceFormatted: formatUnits(row.l1SbVaultBalance, row.dec),
      priceUsd,
      sources: Array.from(row.match.seed.sources),
    };
  });

  // Sort: USD valuation desc -> L1 totalSupply > 0 desc -> L1 totalSupply desc -> symbol asc
  items.sort((a, b) => {
    if (b.val !== a.val) return b.val - a.val;
    const aPos = BigInt(a.l1TotalSupplyRaw) > 0n ? 1 : 0;
    const bPos = BigInt(b.l1TotalSupplyRaw) > 0n ? 1 : 0;
    if (bPos !== aPos) return bPos - aPos;
    const diff = BigInt(b.l1TotalSupplyRaw) - BigInt(a.l1TotalSupplyRaw);
    if (diff !== 0n) return diff > 0n ? 1 : -1;
    return a.sym.localeCompare(b.sym);
  });

  items.forEach((item, idx) => {
    item.key = `${item.l1.slice(0, 10)}#${idx + 1}`;
  });

  const addresses = {
    L2_CDM: L2_CROSS_DOMAIN_MESSENGER_PREDEPLOY,
    L2_SB: L2_STANDARD_BRIDGE_PREDEPLOY,
    L2MP: L2_TO_L1_MESSAGE_PASSER_PREDEPLOY,
    L1_SB: l1SbAddress,
    L1_CDM: l1CdmAddress,
    PORTAL: portalAddress,
    ETH_LOCKBOX: ethLockboxAddress,
    ACCT: acct,
  };

  const unifiedJson = serializeL1MintableUnifiedJson(
    {
      chainId: l2ChainId,
      chainName: l2ChainInfo.name,
      l1ChainId,
      l1Block: Number(l1LatestBlock),
      addresses,
    },
    items
  );

  const activeSupplyCount = items.filter((t) => BigInt(t.l1TotalSupplyRaw) > 0n).length;
  const pricedCount = items.filter((t) => t.priceUsd !== null).length;
  const totalL1SupplyUsd = items.reduce((acc, t) => acc + (t.val > 0 ? t.val : 0), 0);

  return {
    chainId: l2ChainId,
    chainName: l2ChainInfo.name,
    l1ChainId,
    l1Block: Number(l1LatestBlock),
    l2Block: Number(l2LatestBlock),
    targetL1Sb: l1SbAddress,
    addresses,
    tokens: items,
    unifiedJson,
    durationMs: Date.now() - startedAt,
    stats: {
      candidateCount: candidates.length,
      bridgeMatchedCount: bridgeMatched.length,
      verifiedCount: items.length,
      activeSupplyCount,
      pricedCount,
      totalL1SupplyUsd,
    },
  };
}



