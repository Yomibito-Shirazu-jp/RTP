import {
  decodeAbiParameters,
  encodeAbiParameters,
  encodeFunctionData,
  formatUnits,
  getAddress,
  isAddress,
  keccak256,
  parseAbi,
  toHex,
  type Address,
  type Hex,
} from 'viem';
import type { InspectionResult, ProxyMode } from '../types/bridge';
import {
  OP_STACK_PRESETS,
  buildL1FallbackList,
  buildPresetL2Rpc,
  buildPresetL2RpcCandidates,
  getChainMeta,
} from './chains';
import {
  SmartRpcClient,
  decodeAddress,
  decodeBool,
  decodeStringOrBytes32,
  decodeUint256,
  decodeUint8,
} from './rpcClient';

// EIP-1967 standard proxy slots
export const EIP1967_IMPLEMENTATION_SLOT: Hex =
  '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
export const EIP1967_ADMIN_SLOT: Hex =
  '0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103';

const ZERO_ADDRESS: Address = '0x0000000000000000000000000000000000000000';
const L2_STANDARD_BRIDGE_PREDEPLOY: Address = '0x4200000000000000000000000000000000000010';
const L2_CROSS_DOMAIN_MESSENGER_PREDEPLOY: Address = '0x4200000000000000000000000000000000000007';
const L2_TO_L1_MESSAGE_PASSER_PREDEPLOY: Address = '0x4200000000000000000000000000000000000016';

const TOPIC_ERC20_DEPOSIT_INITIATED = keccak256(
  toHex('ERC20DepositInitiated(address,address,address,address,uint256,bytes)')
);
const TOPIC_ERC20_BRIDGE_INITIATED = keccak256(
  toHex('ERC20BridgeInitiated(address,address,address,address,uint256,bytes)')
);

const bridgeAbi = parseAbi([
  'function deposits(address l1Token, address l2Token) view returns (uint256)',
  'function version() view returns (string)',
  'function paused() view returns (bool)',
  'function MESSENGER() view returns (address)',
  'function messenger() view returns (address)',
  'function OTHER_BRIDGE() view returns (address)',
  'function otherBridge() view returns (address)',
  'function PORTAL() view returns (address)',
  'function portal() view returns (address)',
  'function OTHER_MESSENGER() view returns (address)',
  'function otherMessenger() view returns (address)',
  'function systemConfig() view returns (address)',
  'function superchainConfig() view returns (address)',
  'function ethLockbox() view returns (address)',
  'function disputeGameFactory() view returns (address)',
  'function getImplementation() view returns (address)',
  'function getOwner() view returns (address)',
]);

const erc20Abi = parseAbi([
  'function symbol() view returns (string)',
  'function name() view returns (string)',
  'function decimals() view returns (uint8)',
  'function balanceOf(address account) view returns (uint256)',
]);

const CALL_VERSION = encodeFunctionData({ abi: bridgeAbi, functionName: 'version' });
const CALL_PAUSED = encodeFunctionData({ abi: bridgeAbi, functionName: 'paused' });
const CALL_MESSENGER_UPPER = encodeFunctionData({ abi: bridgeAbi, functionName: 'MESSENGER' });
const CALL_MESSENGER_LOWER = encodeFunctionData({ abi: bridgeAbi, functionName: 'messenger' });
const CALL_OTHER_BRIDGE_UPPER = encodeFunctionData({ abi: bridgeAbi, functionName: 'OTHER_BRIDGE' });
const CALL_OTHER_BRIDGE_LOWER = encodeFunctionData({ abi: bridgeAbi, functionName: 'otherBridge' });
const CALL_PORTAL_UPPER = encodeFunctionData({ abi: bridgeAbi, functionName: 'PORTAL' });
const CALL_PORTAL_LOWER = encodeFunctionData({ abi: bridgeAbi, functionName: 'portal' });
const CALL_OTHER_MESSENGER_UPPER = encodeFunctionData({ abi: bridgeAbi, functionName: 'OTHER_MESSENGER' });
const CALL_OTHER_MESSENGER_LOWER = encodeFunctionData({ abi: bridgeAbi, functionName: 'otherMessenger' });
const CALL_SYSTEM_CONFIG = encodeFunctionData({ abi: bridgeAbi, functionName: 'systemConfig' });
const CALL_SUPERCHAIN_CONFIG = encodeFunctionData({ abi: bridgeAbi, functionName: 'superchainConfig' });
const CALL_ETH_LOCKBOX = encodeFunctionData({ abi: bridgeAbi, functionName: 'ethLockbox' });
const CALL_DISPUTE_GAME_FACTORY = encodeFunctionData({ abi: bridgeAbi, functionName: 'disputeGameFactory' });
const CALL_SYMBOL = encodeFunctionData({ abi: erc20Abi, functionName: 'symbol' });
const CALL_NAME = encodeFunctionData({ abi: erc20Abi, functionName: 'name' });
const CALL_DECIMALS = encodeFunctionData({ abi: erc20Abi, functionName: 'decimals' });

export const DEPOSITS_ABI_SELECTOR: Hex = encodeFunctionData({
  abi: bridgeAbi,
  functionName: 'deposits',
  args: [ZERO_ADDRESS, ZERO_ADDRESS],
}).slice(0, 10) as Hex;

export interface BridgeInventoryTarget {
  id: string;
  chainId: number;
  name: string;
  l1SbAddress: Address;
  deployBlock: number;
  explorerUrl: string;
  defaultSelected?: boolean;
}

export const BRIDGE_INVENTORY_TARGETS: BridgeInventoryTarget[] = [
  {
    id: 'op-mainnet',
    chainId: 10,
    name: 'OP Mainnet',
    l1SbAddress: '0x99C9fc46f92E8a1c0deC1b1747d010903E884bE1',
    deployBlock: 12_686_786,
    explorerUrl: 'https://optimistic.etherscan.io',
    defaultSelected: true,
  },
  {
    id: 'base-mainnet',
    chainId: 8453,
    name: 'Base',
    l1SbAddress: '0x3154Cf16ccdb4C6d922629664174b904d80F2C35',
    deployBlock: 17_481_768,
    explorerUrl: 'https://basescan.org',
    defaultSelected: true,
  },
  {
    id: 'unichain-mainnet',
    chainId: 130,
    name: 'Unichain',
    l1SbAddress: '0x81014F44b0a345033bB2b3B21C7a1A308B35fEeA',
    deployBlock: 20_900_000,
    explorerUrl: 'https://uniscan.xyz',
    defaultSelected: true,
  },
  {
    id: 'worldchain-mainnet',
    chainId: 480,
    name: 'World Chain',
    l1SbAddress: '0x470458C91978D2d929704489Ad730DC3E3001113',
    deployBlock: 20_000_000,
    explorerUrl: 'https://worldscan.org',
    defaultSelected: true,
  },
  {
    id: 'soneium-mainnet',
    chainId: 1868,
    name: 'Soneium',
    l1SbAddress: '0xeb9bf100225c214Efc3E7C651ebbaDcF85177607',
    deployBlock: 21_200_000,
    explorerUrl: 'https://soneium.blockscout.com',
    defaultSelected: false,
  },
  {
    id: 'ink-mainnet',
    chainId: 57073,
    name: 'Ink',
    l1SbAddress: '0x88FF1e5b602916615391F55854588EFcBB7663f0',
    deployBlock: 21_100_000,
    explorerUrl: 'https://explorer.inkonchain.com',
    defaultSelected: false,
  },
  {
    id: 'zora-mainnet',
    chainId: 7777777,
    name: 'Zora',
    l1SbAddress: '0x3e2Ea9B92B7E48A52296fD261dc26fd995284631',
    deployBlock: 17_465_000,
    explorerUrl: 'https://explorer.zora.energy',
    defaultSelected: false,
  },
  {
    id: 'mode-mainnet',
    chainId: 34443,
    name: 'Mode',
    l1SbAddress: '0x735aDBbE72226BD52e818E7181953f42E3b0FF21',
    deployBlock: 18_950_000,
    explorerUrl: 'https://explorer.mode.network',
    defaultSelected: false,
  },
  {
    id: 'fraxtal-mainnet',
    chainId: 252,
    name: 'Fraxtal',
    l1SbAddress: '0x34C0bD5877A5Ee7099D0f5688D65F4bB9158BDE2',
    deployBlock: 19_100_000,
    explorerUrl: 'https://fraxscan.com',
    defaultSelected: false,
  },
  {
    id: 'blast-mainnet',
    chainId: 81457,
    name: 'Blast',
    l1SbAddress: '0x697402166Fbf2F22E970df8a6486Ef171dbfc524',
    deployBlock: 18_624_000,
    explorerUrl: 'https://blastscan.io',
    defaultSelected: true,
  },
];

export type MappingKeyOrder = 'L1_TO_L2' | 'L2_TO_L1';
export type Phase1Verdict = 'MATCH' | 'MISMATCH' | 'UNVERIFIED';
export type OnChainSlotVerdict = 'PASS' | 'FAIL' | 'UNVERIFIED';
export type VaultReconciliationStatus = 'EXACT' | 'SURPLUS' | 'DEFICIT';
export type TableComparisonVerdict = 'MATCH' | 'MISMATCH' | 'NOT_PROVIDED' | 'UNVERIFIED';

export interface SlotProofPairEntry {
  index: number;
  sym: string;
  l1Token: Address;
  l2Token: Address;
  isPrimaryPair: boolean;
  derivedSlot: Hex | null;
  storageRaw: string | null;
  depositsCallRaw: string;
  match: boolean;
}

export interface ComparisonTableRowInput {
  key?: string;
  sym?: string;
  l1: Address;
  l2: Address;
  dec?: number;
  capRaw: string;
  amountRaw?: string;
  valUsd?: number;
}

export interface ParsedComparisonTable {
  chainId: number | null;
  chainName: string | null;
  l1Block: number | null;
  l1SbAddress: Address | null;
  rows: ComparisonTableRowInput[];
}

export interface BridgeProxyLayoutInfo {
  l1SbAddress: Address;
  proxyKind: 'EIP-1967 Proxy' | 'Legacy / ChugSplash Proxy' | 'Direct / Non-EIP1967';
  implementationAddress: Address | null;
  adminAddress: Address | null;
  version: string | null;
  implementationFamily: string;
  messengerAddress: Address | null;
  otherBridgeAddress: Address | null;
  paused: boolean | null;
  depositsSlot: number | null;
  keyOrder: MappingKeyOrder | null;
  slotFormula: string | null;
  slotProofVerifiedCount: number;
  slotProofTotalChecked: number;
  slotProofSummaryText: string;
  slotProofBreakdown: SlotProofPairEntry[];
}

export interface MirrorStorageRecord {
  l2Token: Address;
  derivedSlot: Hex | null;
  storageRawHex: Hex | null;
  storageRaw: string | null;
  depositsCallRaw: string;
  storageMatchesDeposits: boolean;
  formatted: string;
  tableCapRaw: string | null;
  tableAmountRaw: string | null;
  isPrimaryPair: boolean;
}

export interface BridgeInventoryTokenCheck {
  rank: number;
  sym: string;
  name: string;
  dec: number;
  l1Token: Address;
  l2Token: Address;
  l1EqualsL2: boolean;
  l1EqualsL2Warning: string | null;
  roleNotes: string[];
  // Exact raw integer values at pinned block
  derivedSlot: Hex | null;
  storageRawHex: Hex | null;
  storageRaw: string | null;
  depositsCallRaw: string;
  storageMatchesDeposits: boolean;
  slotVerdict: OnChainSlotVerdict;
  erc20BalanceOfL1SbRaw: string;
  // Formatted units & USD valuation
  storageFormatted: string;
  depositsFormatted: string;
  erc20BalanceFormatted: string;
  priceUsd: number | null;
  depositsUsd: number | null;
  erc20BalanceUsd: number | null;
  shareOfBridgeDepositsPct: number | null;
  // Multi-to-one mirror breakdown & vault reconciliation
  mirrorCount: number;
  mirrors: MirrorStorageRecord[];
  sumAllMirrorsStorageRaw: string;
  sumAllMirrorsFormatted: string;
  vaultMinusAllMirrorsRaw: string;
  vaultMinusAllMirrorsFormatted: string;
  vaultStatus: VaultReconciliationStatus;
  vaultStatusLabel: string;
  vaultExplanation: string;
  doubleCountDetected: boolean;
  doubleCountNote: string | null;
  // Table comparison (Phase 1)
  tableCapRaw: string | null;
  tableAmountRaw: string | null;
  tableDiffRaw: string | null; // storageRaw - tableCapRaw
  tableVerdict: TableComparisonVerdict;
  verdict: Phase1Verdict;
  verdictReason: string;
}

export interface BridgeContractAddresses {
  L1_SB: Address;
  L2_SB: Address;
  L1_CDM: Address | null;
  L2_CDM: Address;
  PORTAL: Address | null;
  L2MP: Address;
  ETH_LOCKBOX: Address | null;
  SYSTEM_CONFIG: Address | null;
  SUPERCHAIN_CONFIG: Address | null;
  DISPUTE_GAME_FACTORY: Address | null;
  L1_SB_IMPL: Address | null;
  L1_SB_ADMIN: Address | null;
}

export interface BridgeInventoryReport {
  bridgeId: string;
  chainId: number;
  chainName: string;
  explorerUrl: string | null;
  l1Block: number;
  l1BlockHex: Hex;
  blockPinnedByUser: boolean;
  addresses: BridgeContractAddresses;
  layout: BridgeProxyLayoutInfo;
  topTokens: BridgeInventoryTokenCheck[];
  totalEnumeratedActivePairs: number;
  totalSampledDepositsUsd: number;
  overallVerdict: Phase1Verdict;
  storageSelfVerifiedAll: boolean;
  hasComparisonTable: boolean;
  durationMs: number;
  error?: string;
}

// Reference snapshot from user's Blast dataset (for 1-click Phase 1 verification test)
export const BLAST_REFERENCE_SNAPSHOT_JSON = `{
  "chainId": 81457,
  "chainName": "Blast",
  "l1ChainId": 1,
  "l1Block": 26608659,
  "addresses": {
    "L1_SB": "0x697402166Fbf2F22E970df8a6486Ef171dbfc524"
  },
  "tokens": [
    {
      "key": "0x2416092f#1",
      "l1": "0x2416092f143378750bb29b79eD961ab195CcEea5",
      "l2": "0x2416092f143378750bb29b79eD961ab195CcEea5",
      "dec": 18,
      "cap": 84485440081373543077382,
      "amount": 84485440081373543077382,
      "sym": "ezETH"
    },
    {
      "key": "0x1B6e9c73#2",
      "l1": "0x1B6e9c73beE68102d9dd4A2627f97bFf4183ab0A",
      "l2": "0x73c369F61c90f03eb0Dd172e95c90208A28dC5bc",
      "dec": 18,
      "cap": 58517813662896262228793952,
      "amount": 58658424891385139997766605,
      "sym": "OLE"
    },
    {
      "key": "0x2260FAC5#3",
      "l1": "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599",
      "l2": "0xF7bc58b8D8f97ADC129cfC4c9f45Ce3C0E1D2692",
      "dec": 8,
      "cap": 31554767,
      "amount": 31554767,
      "sym": "WBTC"
    },
    {
      "key": "0x1B6e9c73#6",
      "l1": "0x1B6e9c73beE68102d9dd4A2627f97bFf4183ab0A",
      "l2": "0xB7E2713CF55cf4b469B5a8421Ae6Fc0ED18F1467",
      "dec": 18,
      "cap": 94711000000000000000000,
      "amount": 58658424891385139997766605,
      "sym": "OLE"
    },
    {
      "key": "0x1B6e9c73#7",
      "l1": "0x1B6e9c73beE68102d9dd4A2627f97bFf4183ab0A",
      "l2": "0x9F5e9fa472263cD1E071Fcc0bb59D2B83AA024ab",
      "dec": 18,
      "cap": 35847203475923311660823,
      "amount": 58658424891385139997766605,
      "sym": "OLE"
    }
  ]
}`;

export function deriveNestedMappingSlot(
  l1Token: Address,
  l2Token: Address,
  baseSlot: bigint,
  keyOrder: MappingKeyOrder = 'L1_TO_L2'
): Hex {
  const outerKey = keyOrder === 'L1_TO_L2' ? l1Token : l2Token;
  const innerKey = keyOrder === 'L1_TO_L2' ? l2Token : l1Token;
  const outerHash = keccak256(
    encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [outerKey, baseSlot])
  );
  return keccak256(
    encodeAbiParameters([{ type: 'address' }, { type: 'bytes32' }], [innerKey, outerHash])
  );
}

function formatSlotFormula(baseSlot: number, keyOrder: MappingKeyOrder): string {
  if (keyOrder === 'L1_TO_L2') {
    return `keccak256(abi.encode(l2Token, keccak256(abi.encode(l1Token, ${baseSlot}))))`;
  }
  return `keccak256(abi.encode(l1Token, keccak256(abi.encode(l2Token, ${baseSlot}))))`;
}

function classifyImplementationFamily(
  version: string | null,
  proxyKind: BridgeProxyLayoutInfo['proxyKind'],
  chainId: number
): string {
  if (version) {
    if (chainId === 81457) {
      return `Blast L1StandardBridge (Bedrock系 v${version})`;
    }
    const major = Number(version.split('.')[0]);
    if (Number.isFinite(major) && major >= 2) {
      return `OP Stack Bedrock L1StandardBridge (v${version})`;
    }
    if (Number.isFinite(major) && major >= 1) {
      return `OP Stack Bedrock初期 L1StandardBridge (v${version})`;
    }
    return `StandardBridge (v${version})`;
  }
  if (proxyKind === 'Legacy / ChugSplash Proxy') {
    return 'Legacy L1StandardBridge (ChugSplash系)';
  }
  return 'Custom / deposits(address,address) 実装';
}

function padTopicAddress(addr: Address): Hex {
  return `0x${addr.slice(2).toLowerCase().padStart(64, '0')}` as Hex;
}

function topicToChecksumAddress(topic: string | undefined): Address | null {
  if (!topic || !topic.startsWith('0x') || topic.length < 42) return null;
  const raw = `0x${topic.slice(-40)}`;
  if (!isAddress(raw)) return null;
  const cs = getAddress(raw);
  return cs.toLowerCase() === ZERO_ADDRESS.toLowerCase() ? null : cs;
}

function storageWordToAddress(word: Hex | null | undefined): Address | null {
  if (!word || !word.startsWith('0x') || word.length < 42) return null;
  const candidate = `0x${word.slice(-40)}`;
  if (!isAddress(candidate)) return null;
  const cs = getAddress(candidate);
  return cs.toLowerCase() === ZERO_ADDRESS.toLowerCase() ? null : cs;
}

function sanitizeRawUintString(value: unknown): string | null {
  if (typeof value === 'string') {
    const t = value.trim().replace(/,/g, '');
    if (/^\d+$/.test(t)) return BigInt(t).toString();
    return null;
  }
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return BigInt(Math.trunc(value)).toString();
  }
  if (typeof value === 'bigint' && value >= 0n) {
    return value.toString();
  }
  return null;
}

export function parseComparisonTableInput(rawText: string): ParsedComparisonTable {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error('比較元データが空です。');
  }

  // Try JSON format first (Unified JSON object or array)
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const safeJson = trimmed
      .replace(/,\s*([}\]])/g, '$1')
      .replace(/"(cap|amount)"\s*:\s*(\d+)(?=\s*[,}\]])/g, '"$1": "$2"');
    const parsed = JSON.parse(safeJson) as unknown;

    let chainId: number | null = null;
    let chainName: string | null = null;
    let l1Block: number | null = null;
    let l1SbAddress: Address | null = null;
    let rawTokens: unknown[] = [];

    if (Array.isArray(parsed)) {
      rawTokens = parsed;
    } else if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      if (typeof obj.chainId === 'number') chainId = obj.chainId;
      if (typeof obj.chainName === 'string') chainName = obj.chainName;
      if (typeof obj.l1Block === 'number' && Number.isFinite(obj.l1Block)) {
        l1Block = Math.trunc(obj.l1Block);
      }
      if (obj.addresses && typeof obj.addresses === 'object') {
        const addrs = obj.addresses as Record<string, unknown>;
        if (typeof addrs.L1_SB === 'string' && isAddress(addrs.L1_SB)) {
          l1SbAddress = getAddress(addrs.L1_SB);
        }
      }
      if (Array.isArray(obj.tokens)) {
        rawTokens = obj.tokens;
      } else {
        throw new Error('JSON 内に "tokens" 配列が見つかりません。');
      }
    }

    const rows: ComparisonTableRowInput[] = [];
    for (const item of rawTokens) {
      if (!item || typeof item !== 'object') continue;
      const r = item as Record<string, unknown>;
      const rawL1 = typeof r.l1 === 'string' ? r.l1.trim() : '';
      const rawL2 = typeof r.l2 === 'string' ? r.l2.trim() : '';
      if (!isAddress(rawL1) || !isAddress(rawL2)) continue;
      const capRaw = sanitizeRawUintString(r.cap) ?? sanitizeRawUintString(r.amount);
      if (capRaw === null) continue;
      const amountRaw = sanitizeRawUintString(r.amount) ?? undefined;
      rows.push({
        key: typeof r.key === 'string' ? r.key : undefined,
        sym: typeof r.sym === 'string' ? r.sym : undefined,
        l1: getAddress(rawL1),
        l2: getAddress(rawL2),
        dec: typeof r.dec === 'number' && Number.isFinite(r.dec) ? r.dec : undefined,
        capRaw,
        amountRaw,
        valUsd: typeof r.val === 'number' && Number.isFinite(r.val) ? r.val : undefined,
      });
    }

    if (rows.length === 0) {
      throw new Error('有効な (l1, l2, cap/amount) トークン行が JSON 内に見つかりませんでした。');
    }
    return { chainId, chainName, l1Block, l1SbAddress, rows };
  }

  // Fallback: line-by-line table ("sym, 0xL1, 0xL2, rawInteger")
  const rows: ComparisonTableRowInput[] = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean || clean.startsWith('#') || clean.startsWith('//')) continue;
    const addrs = clean.match(/0x[a-fA-F0-9]{40}/g);
    if (!addrs || addrs.length < 2) continue;
    const withoutAddrs = clean.replace(/0x[a-fA-F0-9]{40}/g, ' ');
    const nums = withoutAddrs.match(/\b\d{1,78}\b/g);
    if (!nums || nums.length === 0) continue;
    const capRaw = nums[0];
    const symMatch = clean.match(/^[A-Za-z0-9._-]{1,16}/);
    rows.push({
      sym: symMatch && !symMatch[0].startsWith('0x') ? symMatch[0] : undefined,
      l1: getAddress(addrs[0]),
      l2: getAddress(addrs[1]),
      capRaw: BigInt(capRaw).toString(),
    });
  }

  if (rows.length === 0) {
    throw new Error('比較元データから (L1アドレス, L2アドレス, raw整数値) を読み取れませんでした。');
  }
  return { chainId: null, chainName: null, l1Block: null, l1SbAddress: null, rows };
}

interface RawLogEntry {
  topics?: string[];
  data?: string;
  blockNumber?: string;
}

async function fetchLogsAdaptive(
  client: SmartRpcClient,
  filter: { address: Address; topics: unknown[] },
  fromBlock: number,
  toBlock: number,
  out: RawLogEntry[],
  signal?: AbortSignal,
  depth = 0
): Promise<void> {
  if (signal?.aborted) {
    throw new DOMException('Verification cancelled', 'AbortError');
  }
  if (fromBlock > toBlock) return;

  const res = await client.callRaw<RawLogEntry[]>('eth_getLogs', [
    {
      address: filter.address,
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
          address: filter.address,
          fromBlock: `0x${fromBlock.toString(16)}`,
          toBlock: `0x${hintedEnd.toString(16)}`,
          topics: filter.topics,
        },
      ]);
      if (!subRes.error && Array.isArray(subRes.result)) {
        out.push(...subRes.result);
        await fetchLogsAdaptive(client, filter, hintedEnd + 1, toBlock, out, signal, depth + 1);
        return;
      }
    }
  }

  if (fromBlock >= toBlock || depth > 14) return;
  const mid = Math.floor((fromBlock + toBlock) / 2);
  await Promise.all([
    fetchLogsAdaptive(client, filter, fromBlock, mid, out, signal, depth + 1),
    fetchLogsAdaptive(client, filter, mid + 1, toBlock, out, signal, depth + 1),
  ]);
}

let cachedOpTokenList: Array<{
  chainId: number;
  address: string;
  symbol?: string;
  decimals?: number;
  extensions?: { bridgeInfo?: Record<string, { tokenAddress?: string }> };
}> | null = null;

async function getOptimismTokenList(signal?: AbortSignal) {
  if (cachedOpTokenList) return cachedOpTokenList;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  const onAbort = () => ctrl.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const res = await fetch('https://static.optimism.io/optimism.tokenlist.json', {
      signal: ctrl.signal,
    });
    if (!res.ok) return [];
    const json = (await res.json()) as { tokens?: typeof cachedOpTokenList };
    cachedOpTokenList = json.tokens ?? [];
    return cachedOpTokenList;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

async function fetchDeFiLlamaEthereumPrices(
  addresses: Address[],
  signal?: AbortSignal
): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  const unique = Array.from(new Set(addresses.map((a) => a.toLowerCase())));
  const CHUNK = 85;
  for (let i = 0; i < unique.length; i += CHUNK) {
    if (signal?.aborted) break;
    const slice = unique.slice(i, i + CHUNK);
    const coins = slice.map((a) => `ethereum:${a}`).join(',');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5500);
    const onAbort = () => ctrl.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await fetch(`https://coins.llama.fi/prices/current/${coins}`, {
        signal: ctrl.signal,
      });
      if (!res.ok) continue;
      const data = (await res.json()) as {
        coins?: Record<string, { price?: number; confidence?: number }>;
      };
      for (const [k, v] of Object.entries(data.coins ?? {})) {
        if (
          typeof v?.price === 'number' &&
          Number.isFinite(v.price) &&
          v.price >= 0 &&
          (v.confidence === undefined || v.confidence >= 0.75)
        ) {
          map.set(k.replace(/^ethereum:/i, '').toLowerCase(), v.price);
        }
      }
    } catch {
      // ignore pricing error
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
  return map;
}

async function fetchBridgeHeldL1Tokens(
  l1Client: SmartRpcClient,
  l1SbAddress: Address,
  chainId: number,
  tableRows: ComparisonTableRowInput[],
  existingResult?: InspectionResult | null,
  signal?: AbortSignal
): Promise<{
  l1Tokens: Address[];
  knownPairs: Array<{ l1: Address; l2: Address }>;
  roughBalances: Map<string, bigint>;
}> {
  const l1Set = new Map<string, Address>();
  const roughBalances = new Map<string, bigint>();
  const pairSet = new Map<string, { l1: Address; l2: Address }>();

  const addL1 = (raw: string) => {
    if (!isAddress(raw)) return;
    const cs = getAddress(raw);
    if (cs.toLowerCase() === ZERO_ADDRESS.toLowerCase()) return;
    l1Set.set(cs.toLowerCase(), cs);
  };
  const addPair = (l1Raw: string, l2Raw: string) => {
    if (!isAddress(l1Raw) || !isAddress(l2Raw)) return;
    const l1 = getAddress(l1Raw);
    const l2 = getAddress(l2Raw);
    if (l1.toLowerCase() === ZERO_ADDRESS.toLowerCase() || l2.toLowerCase() === ZERO_ADDRESS.toLowerCase()) {
      return;
    }
    addL1(l1);
    pairSet.set(`${l1.toLowerCase()}:${l2.toLowerCase()}`, { l1, l2 });
  };

  // 1. User-provided table rows (highest priority)
  for (const r of tableRows) {
    addPair(r.l1, r.l2);
  }

  // 2. Existing full scan results if same chain
  if (existingResult && existingResult.l2Chain.chainId === chainId) {
    for (const p of existingResult.pairs) {
      if (p.gate.checks.hasDeposit) {
        addPair(p.l1Token.address, p.l2Token.address);
      }
    }
  }

  // 3. Optimism Token List known L1<->L2 pairs for this chain
  const opList = await getOptimismTokenList(signal);
  for (const t of opList) {
    if (t.chainId === 1 && isAddress(t.address)) {
      const l1Addr = getAddress(t.address);
      const bridgedL2 = t.extensions?.bridgeInfo?.[String(chainId)]?.tokenAddress;
      if (bridgedL2 && isAddress(bridgedL2)) {
        addPair(l1Addr, bridgedL2);
      } else {
        // Also seed top major L1 assets (WBTC/USDT/USDC/WETH/LINK/DAI/cbETH/ezETH etc.)
        addL1(l1Addr);
      }
    }
  }

  // 4. Fast Alchemy ERC-20 balance enumeration on L1SB (falls back silently on non-Alchemy RPC)
  let pageKey: string | undefined;
  for (let page = 0; page < 8; page++) {
    if (signal?.aborted) break;
    const params: unknown[] = pageKey ? [l1SbAddress, 'erc20', { pageKey }] : [l1SbAddress, 'erc20'];
    const res = await l1Client
      .callRaw<{
        tokenBalances?: Array<{ contractAddress?: string; tokenBalance?: string }>;
        pageKey?: string;
      }>('alchemy_getTokenBalances', params)
      .catch(() => null);
    if (!res || res.error || !res.result?.tokenBalances) break;
    for (const tb of res.result.tokenBalances) {
      if (!tb.contractAddress || !isAddress(tb.contractAddress)) continue;
      try {
        const bal = tb.tokenBalance && tb.tokenBalance !== '0x' ? BigInt(tb.tokenBalance) : 0n;
        if (bal > 0n) {
          const cs = getAddress(tb.contractAddress);
          l1Set.set(cs.toLowerCase(), cs);
          roughBalances.set(cs.toLowerCase(), bal);
        }
      } catch {
        // skip malformed hex
      }
    }
    pageKey = res.result.pageKey;
    if (!pageKey) break;
  }

  return {
    l1Tokens: Array.from(l1Set.values()),
    knownPairs: Array.from(pairSet.values()),
    roughBalances,
  };
}

async function detectDepositsSlotAndKeyOrder(
  l1Client: SmartRpcClient,
  l1SbAddress: Address,
  probePairs: Array<{ l1: Address; l2: Address; depositsRaw: bigint }>,
  blockTag: string
): Promise<{
  depositsSlot: number | null;
  keyOrder: MappingKeyOrder | null;
  slotFormula: string | null;
}> {
  const nonZero = probePairs.filter((p) => p.depositsRaw > 0n);
  if (nonZero.length === 0) {
    return { depositsSlot: null, keyOrder: null, slotFormula: null };
  }
  const primary = nonZero[0];

  // Fast-path common OP Stack / Bedrock / Legacy / Blast storage slots first
  const prioritySlots = [2, 0, 1, 3, 4, 5, 50, 51, 52, 53, 100, 101, 102, 103];
  const tryCandidates = async (
    slots: number[],
    order: MappingKeyOrder
  ): Promise<number | null> => {
    const reqs = slots.map((slot) => ({
      address: l1SbAddress,
      slot: deriveNestedMappingSlot(primary.l1, primary.l2, BigInt(slot), order),
    }));
    const words = await l1Client.batchGetStorageAt(reqs, blockTag);
    for (let i = 0; i < slots.length; i++) {
      const w = words[i];
      if (!w || w === '0x') continue;
      try {
        if (BigInt(w) === primary.depositsRaw) {
          return slots[i];
        }
      } catch {
        // ignore
      }
    }
    return null;
  };

  // 1. Priority slots L1 -> L2
  const fastL1L2 = await tryCandidates(prioritySlots, 'L1_TO_L2');
  if (fastL1L2 !== null) {
    return {
      depositsSlot: fastL1L2,
      keyOrder: 'L1_TO_L2',
      slotFormula: formatSlotFormula(fastL1L2, 'L1_TO_L2'),
    };
  }

  // 2. Priority slots L2 -> L1
  const fastL2L1 = await tryCandidates(prioritySlots, 'L2_TO_L1');
  if (fastL2L1 !== null) {
    return {
      depositsSlot: fastL2L1,
      keyOrder: 'L2_TO_L1',
      slotFormula: formatSlotFormula(fastL2L1, 'L2_TO_L1'),
    };
  }

  // 3. Exhaustive sweep 0..120 (excluding already-checked priority slots)
  const prioritySet = new Set(prioritySlots);
  const remainingSlots: number[] = [];
  for (let s = 0; s <= 120; s++) {
    if (!prioritySet.has(s)) remainingSlots.push(s);
  }

  const sweepL1L2 = await tryCandidates(remainingSlots, 'L1_TO_L2');
  if (sweepL1L2 !== null) {
    return {
      depositsSlot: sweepL1L2,
      keyOrder: 'L1_TO_L2',
      slotFormula: formatSlotFormula(sweepL1L2, 'L1_TO_L2'),
    };
  }

  const sweepL2L1 = await tryCandidates(remainingSlots, 'L2_TO_L1');
  if (sweepL2L1 !== null) {
    return {
      depositsSlot: sweepL2L1,
      keyOrder: 'L2_TO_L1',
      slotFormula: formatSlotFormula(sweepL2L1, 'L2_TO_L1'),
    };
  }

  return { depositsSlot: null, keyOrder: null, slotFormula: null };
}

export async function resolveCustomBridgeTarget(params: {
  l1RpcUrl: string;
  l2RpcUrl: string;
  l1SbOverride?: string;
  proxyMode: ProxyMode;
  signal?: AbortSignal;
}): Promise<BridgeInventoryTarget> {
  const l2Client = new SmartRpcClient({
    rpcUrl: params.l2RpcUrl,
    proxyMode: params.proxyMode,
    signal: params.signal,
  });
  const chainIdHex = await l2Client.call<Hex>('eth_chainId');
  const chainId = Number(BigInt(chainIdHex));
  const presetMatch = BRIDGE_INVENTORY_TARGETS.find((b) => b.chainId === chainId);

  let l1Sb: Address | null = null;
  if (params.l1SbOverride?.trim() && isAddress(params.l1SbOverride.trim())) {
    l1Sb = getAddress(params.l1SbOverride.trim());
  } else if (presetMatch) {
    l1Sb = presetMatch.l1SbAddress;
  } else {
    const [r1, r2] = await l2Client.aggregateCalls([
      { target: L2_STANDARD_BRIDGE_PREDEPLOY, callData: CALL_OTHER_BRIDGE_UPPER },
      { target: L2_STANDARD_BRIDGE_PREDEPLOY, callData: CALL_OTHER_BRIDGE_LOWER },
    ]);
    l1Sb =
      (r1?.success ? decodeAddress(r1.returnData) : null) ??
      (r2?.success ? decodeAddress(r2.returnData) : null);
  }

  if (!l1Sb) {
    throw new Error(`Chain #${chainId} の L1StandardBridge アドレスを自動特定できませんでした。`);
  }

  const meta = getChainMeta(chainId);
  return {
    id: presetMatch?.id ?? `custom-${chainId}`,
    chainId,
    name: presetMatch?.name ?? meta.name,
    l1SbAddress: l1Sb,
    deployBlock: presetMatch?.deployBlock ?? 12_680_000,
    explorerUrl: presetMatch?.explorerUrl ?? meta.explorerUrl ?? 'https://etherscan.io',
  };
}

export async function verifyBridgeTop3Inventory(params: {
  target: BridgeInventoryTarget;
  l1RpcUrl: string;
  fallbackL1RpcUrl?: string;
  proxyMode: ProxyMode;
  pinnedBlockNumber?: number | null;
  comparisonTable?: ParsedComparisonTable | null;
  existingResult?: InspectionResult | null;
  topN?: number;
  onProgress?: (msg: string) => void;
  signal?: AbortSignal;
}): Promise<BridgeInventoryReport> {
  const startedAt = Date.now();
  const topN = params.topN ?? 5;
  const target: BridgeInventoryTarget = {
    ...params.target,
    l1SbAddress: getAddress(params.target.l1SbAddress.toLowerCase()),
  };

  const l1Client = new SmartRpcClient({
    rpcUrl: params.l1RpcUrl,
    fallbackRpcUrls: buildL1FallbackList(params.l1RpcUrl, params.fallbackL1RpcUrl),
    proxyMode: params.proxyMode,
    signal: params.signal,
  });

  // Only apply comparisonTable if it matches this bridge (or has no chainId/l1Sb restriction)
  const tableApplies =
    Boolean(params.comparisonTable) &&
    ((params.comparisonTable?.l1SbAddress &&
      params.comparisonTable.l1SbAddress.toLowerCase() === target.l1SbAddress.toLowerCase()) ||
      (params.comparisonTable?.chainId !== null &&
        params.comparisonTable?.chainId === target.chainId) ||
      (params.comparisonTable?.chainId === null && params.comparisonTable?.l1SbAddress === null));

  const tableRows = tableApplies ? (params.comparisonTable?.rows ?? []) : [];

  // Determine exact pinned block number
  const latestBlockHex = await l1Client.call<Hex>('eth_blockNumber');
  const latestBlockNum = Number(BigInt(latestBlockHex));

  let pinnedBlockNum = latestBlockNum;
  let blockPinnedByUser = false;
  if (
    typeof params.pinnedBlockNumber === 'number' &&
    Number.isFinite(params.pinnedBlockNumber) &&
    params.pinnedBlockNumber > 0
  ) {
    pinnedBlockNum = Math.min(latestBlockNum, Math.trunc(params.pinnedBlockNumber));
    blockPinnedByUser = true;
  } else if (tableApplies && params.comparisonTable?.l1Block) {
    pinnedBlockNum = Math.min(latestBlockNum, params.comparisonTable.l1Block);
    blockPinnedByUser = true;
  }
  const pinnedBlockHex = `0x${pinnedBlockNum.toString(16)}` as Hex;

  params.onProgress?.(
    `${target.name}: プロキシ・実装コントラクトを Block #${pinnedBlockNum.toLocaleString()} で検証中...`
  );

  // 1. Inspect L1SB Proxy & Implementation at exact pinnedBlockHex
  const [proxySlots, bridgeMetaRes] = await Promise.all([
    l1Client.batchGetStorageAt(
      [
        { address: target.l1SbAddress, slot: EIP1967_IMPLEMENTATION_SLOT },
        { address: target.l1SbAddress, slot: EIP1967_ADMIN_SLOT },
      ],
      pinnedBlockHex
    ),
    l1Client.aggregateCalls(
      [
        { target: target.l1SbAddress, callData: CALL_VERSION },
        { target: target.l1SbAddress, callData: CALL_PAUSED },
        { target: target.l1SbAddress, callData: CALL_MESSENGER_UPPER },
        { target: target.l1SbAddress, callData: CALL_MESSENGER_LOWER },
        { target: target.l1SbAddress, callData: CALL_OTHER_BRIDGE_UPPER },
        { target: target.l1SbAddress, callData: CALL_OTHER_BRIDGE_LOWER },
        { target: target.l1SbAddress, callData: CALL_SYSTEM_CONFIG },
        { target: target.l1SbAddress, callData: CALL_SUPERCHAIN_CONFIG },
      ],
      pinnedBlockHex
    ),
  ]);

  let implAddr = storageWordToAddress(proxySlots[0]);
  let adminAddr = storageWordToAddress(proxySlots[1]);
  let proxyKind: BridgeProxyLayoutInfo['proxyKind'] = implAddr
    ? 'EIP-1967 Proxy'
    : 'Direct / Non-EIP1967';

  if (!implAddr) {
    const legacyRes = await l1Client.aggregateCalls(
      [
        {
          target: target.l1SbAddress,
          callData: encodeFunctionData({ abi: bridgeAbi, functionName: 'getImplementation' }),
        },
        {
          target: target.l1SbAddress,
          callData: encodeFunctionData({ abi: bridgeAbi, functionName: 'getOwner' }),
        },
      ],
      pinnedBlockHex
    );
    const legacyImpl = legacyRes[0]?.success ? decodeAddress(legacyRes[0].returnData) : null;
    const legacyOwner = legacyRes[1]?.success ? decodeAddress(legacyRes[1].returnData) : null;
    if (legacyImpl) {
      implAddr = legacyImpl;
      adminAddr = adminAddr ?? legacyOwner;
      proxyKind = 'Legacy / ChugSplash Proxy';
    }
  }

  let versionStr: string | null = null;
  if (bridgeMetaRes[0]?.success && bridgeMetaRes[0].returnData !== '0x') {
    try {
      const [v] = decodeAbiParameters([{ type: 'string' }], bridgeMetaRes[0].returnData);
      if (v && v.trim()) versionStr = v.trim();
    } catch {
      const s = decodeStringOrBytes32(bridgeMetaRes[0].returnData, '');
      if (s) versionStr = s;
    }
  }
  const paused = bridgeMetaRes[1]?.success ? decodeBool(bridgeMetaRes[1].returnData) : null;
  const messengerAddress =
    (bridgeMetaRes[2]?.success ? decodeAddress(bridgeMetaRes[2].returnData) : null) ??
    (bridgeMetaRes[3]?.success ? decodeAddress(bridgeMetaRes[3].returnData) : null);
  const otherBridgeAddress =
    (bridgeMetaRes[4]?.success ? decodeAddress(bridgeMetaRes[4].returnData) : null) ??
    (bridgeMetaRes[5]?.success ? decodeAddress(bridgeMetaRes[5].returnData) : null);
  let systemConfigAddress =
    bridgeMetaRes[6]?.success ? decodeAddress(bridgeMetaRes[6].returnData) : null;
  let superchainConfigAddress =
    bridgeMetaRes[7]?.success ? decodeAddress(bridgeMetaRes[7].returnData) : null;

  // Resolve L1_CDM -> PORTAL / L2_CDM, and PORTAL -> ETH_LOCKBOX / SYSTEM_CONFIG / DISPUTE_GAME_FACTORY
  let portalAddress: Address | null = null;
  let l2CdmAddress: Address = L2_CROSS_DOMAIN_MESSENGER_PREDEPLOY;
  let ethLockboxAddress: Address | null = null;
  let disputeGameFactoryAddress: Address | null = null;

  if (messengerAddress) {
    const cdmRes = await l1Client.aggregateCalls(
      [
        { target: messengerAddress, callData: CALL_PORTAL_UPPER },
        { target: messengerAddress, callData: CALL_PORTAL_LOWER },
        { target: messengerAddress, callData: CALL_OTHER_MESSENGER_UPPER },
        { target: messengerAddress, callData: CALL_OTHER_MESSENGER_LOWER },
        { target: messengerAddress, callData: CALL_SUPERCHAIN_CONFIG },
      ],
      pinnedBlockHex
    );
    portalAddress =
      (cdmRes[0]?.success ? decodeAddress(cdmRes[0].returnData) : null) ??
      (cdmRes[1]?.success ? decodeAddress(cdmRes[1].returnData) : null);
    const resolvedL2Cdm =
      (cdmRes[2]?.success ? decodeAddress(cdmRes[2].returnData) : null) ??
      (cdmRes[3]?.success ? decodeAddress(cdmRes[3].returnData) : null);
    if (resolvedL2Cdm) l2CdmAddress = resolvedL2Cdm;
    superchainConfigAddress =
      superchainConfigAddress ??
      (cdmRes[4]?.success ? decodeAddress(cdmRes[4].returnData) : null);

    if (portalAddress) {
      const portalRes = await l1Client.aggregateCalls(
        [
          { target: portalAddress, callData: CALL_ETH_LOCKBOX },
          { target: portalAddress, callData: CALL_SYSTEM_CONFIG },
          { target: portalAddress, callData: CALL_SUPERCHAIN_CONFIG },
          { target: portalAddress, callData: CALL_DISPUTE_GAME_FACTORY },
        ],
        pinnedBlockHex
      );
      ethLockboxAddress = portalRes[0]?.success ? decodeAddress(portalRes[0].returnData) : null;
      systemConfigAddress =
        systemConfigAddress ??
        (portalRes[1]?.success ? decodeAddress(portalRes[1].returnData) : null);
      superchainConfigAddress =
        superchainConfigAddress ??
        (portalRes[2]?.success ? decodeAddress(portalRes[2].returnData) : null);
      disputeGameFactoryAddress =
        portalRes[3]?.success ? decodeAddress(portalRes[3].returnData) : null;
    }
  }

  const resolvedAddresses: BridgeContractAddresses = {
    L1_SB: target.l1SbAddress,
    L2_SB: otherBridgeAddress ?? L2_STANDARD_BRIDGE_PREDEPLOY,
    L1_CDM: messengerAddress,
    L2_CDM: l2CdmAddress,
    PORTAL: portalAddress,
    L2MP: L2_TO_L1_MESSAGE_PASSER_PREDEPLOY,
    ETH_LOCKBOX: ethLockboxAddress,
    SYSTEM_CONFIG: systemConfigAddress,
    SUPERCHAIN_CONFIG: superchainConfigAddress,
    DISPUTE_GAME_FACTORY: disputeGameFactoryAddress,
    L1_SB_IMPL: implAddr,
    L1_SB_ADMIN: adminAddr,
  };

  params.onProgress?.(`${target.name}: 保有 L1 トークン候補と USD 評価額を収集中...`);

  // 2. Discover candidate L1 tokens held by L1SB + prices
  const { l1Tokens, knownPairs, roughBalances } = await fetchBridgeHeldL1Tokens(
    l1Client,
    target.l1SbAddress,
    target.chainId,
    tableRows,
    params.existingResult,
    params.signal
  );

  // For any token without a rough balance from Alchemy, read balanceOf(l1Sb) at pinnedBlockHex
  const missingBalTokens = l1Tokens.filter((t) => !roughBalances.has(t.toLowerCase()));
  const [missingBalRes, priceMap] = await Promise.all([
    missingBalTokens.length > 0
      ? l1Client.aggregateCalls(
          missingBalTokens.map((tok) => ({
            target: tok,
            callData: encodeFunctionData({
              abi: erc20Abi,
              functionName: 'balanceOf',
              args: [target.l1SbAddress],
            }),
          })),
          pinnedBlockHex
        )
      : Promise.resolve([]),
    fetchDeFiLlamaEthereumPrices(l1Tokens, params.signal),
  ]);

  missingBalTokens.forEach((tok, idx) => {
    const r = missingBalRes[idx];
    const v = r?.success ? (decodeUint256(r.returnData) ?? 0n) : 0n;
    if (v > 0n) roughBalances.set(tok.toLowerCase(), v);
  });

  // Always include table L1 tokens + non-zero balance tokens
  const tableL1Set = new Set(tableRows.map((r) => r.l1.toLowerCase()));
  const activeL1Candidates = l1Tokens.filter(
    (t) => tableL1Set.has(t.toLowerCase()) || (roughBalances.get(t.toLowerCase()) ?? 0n) > 0n
  );

  // Fetch decimals for active L1 candidates to accurately rank top USD holdings
  const decCalls = activeL1Candidates.map((tok) => ({ target: tok, callData: CALL_DECIMALS }));
  const decRes = await l1Client.aggregateCalls(decCalls, pinnedBlockHex);
  const decimalsByL1 = new Map<string, number>();
  activeL1Candidates.forEach((tok, idx) => {
    const d = decRes[idx]?.success ? decodeUint8(decRes[idx].returnData, 18) : 18;
    decimalsByL1.set(tok.toLowerCase(), d);
  });

  const rankedL1 = activeL1Candidates
    .map((tok) => {
      const key = tok.toLowerCase();
      const bal = roughBalances.get(key) ?? 0n;
      const dec = decimalsByL1.get(key) ?? 18;
      const price = priceMap.get(key) ?? null;
      const units = Number(formatUnits(bal, dec));
      const estUsd = price !== null && Number.isFinite(units) ? units * price : 0;
      return {
        l1: tok,
        estUsd,
        inTable: tableL1Set.has(key),
        bal,
      };
    })
    .sort((a, b) => {
      if (a.inTable !== b.inTable) return a.inTable ? -1 : 1;
      if (b.estUsd !== a.estUsd) return b.estUsd - a.estUsd;
      return b.bal > a.bal ? 1 : b.bal < a.bal ? -1 : 0;
    });

  // Take top 14 L1 tokens (plus all table L1 tokens) for exact log-based (l1, l2) pair & mirror discovery
  const l1ToProbe = rankedL1.slice(0, Math.max(14, tableL1Set.size + 8)).map((x) => x.l1);

  params.onProgress?.(
    `${target.name}: 上位 ${l1ToProbe.length} 銘柄の L1↔L2 ペア・多対一ミラーをログ抽出中...`
  );

  // 3. Discover ALL L2 mirrors for each top L1 token via topic-filtered L1SB logs
  const pairMap = new Map<string, { l1: Address; l2: Address }>();
  const addDiscoveredPair = (l1: Address, l2: Address) => {
    pairMap.set(`${l1.toLowerCase()}:${l2.toLowerCase()}`, { l1, l2 });
  };
  for (const kp of knownPairs) {
    if (l1ToProbe.some((x) => x.toLowerCase() === kp.l1.toLowerCase())) {
      addDiscoveredPair(kp.l1, kp.l2);
    }
  }

  if (l1ToProbe.length > 0) {
    // Fast pre-check: for any knownPairs of l1ToProbe, check if their deposits already cover >= 99.95% of balanceOf(L1SB)
    const prePairs = Array.from(pairMap.values());
    const fullyCoveredL1 = new Set<string>();
    if (prePairs.length > 0) {
      const preDepRes = await l1Client.aggregateCalls(
        prePairs.map((p) => ({
          target: target.l1SbAddress,
          callData: encodeFunctionData({
            abi: bridgeAbi,
            functionName: 'deposits',
            args: [p.l1, p.l2],
          }),
        })),
        pinnedBlockHex
      );
      const depSumByL1 = new Map<string, bigint>();
      prePairs.forEach((p, idx) => {
        const v = preDepRes[idx]?.success ? (decodeUint256(preDepRes[idx].returnData) ?? 0n) : 0n;
        const k = p.l1.toLowerCase();
        depSumByL1.set(k, (depSumByL1.get(k) ?? 0n) + v);
      });
      for (const l1 of l1ToProbe) {
        const k = l1.toLowerCase();
        const bal = roughBalances.get(k) ?? 0n;
        const depSum = depSumByL1.get(k) ?? 0n;
        // If known L2 mirrors already account for >= 99.95% of L1SB vault balance, only scan recent blocks to keep OP/Base fast
        if (bal > 0n && depSum * 10000n >= bal * 9995n) {
          fullyCoveredL1.add(k);
        }
      }
    }

    const fullScanL1 = l1ToProbe.filter((a) => !fullyCoveredL1.has(a.toLowerCase()));
    const recentScanL1 = l1ToProbe.filter((a) => fullyCoveredL1.has(a.toLowerCase()));

    const logOut: RawLogEntry[] = [];
    const runChunkedScan = async (tokens: Address[], fromBlk: number) => {
      const TOPIC_CHUNK = 6;
      const chunks: Address[][] = [];
      for (let i = 0; i < tokens.length; i += TOPIC_CHUNK) {
        chunks.push(tokens.slice(i, i + TOPIC_CHUNK));
      }
      await Promise.all(
        chunks.map(async (chunk) => {
          const chunkLogs: RawLogEntry[] = [];
          await fetchLogsAdaptive(
            l1Client,
            {
              address: target.l1SbAddress,
              topics: [
                [TOPIC_ERC20_DEPOSIT_INITIATED, TOPIC_ERC20_BRIDGE_INITIATED],
                chunk.map(padTopicAddress),
              ],
            },
            fromBlk,
            pinnedBlockNum,
            chunkLogs,
            params.signal,
            0
          );
          logOut.push(...chunkLogs);
        })
      );
    };

    await Promise.all([
      fullScanL1.length > 0 ? runChunkedScan(fullScanL1, target.deployBlock) : Promise.resolve(),
      recentScanL1.length > 0
        ? runChunkedScan(recentScanL1, Math.max(target.deployBlock, pinnedBlockNum - 250_000))
        : Promise.resolve(),
    ]);

    for (const log of logOut) {
      const l1 = topicToChecksumAddress(log.topics?.[1]);
      const l2 = topicToChecksumAddress(log.topics?.[2]);
      if (l1 && l2) {
        addDiscoveredPair(l1, l2);
      }
    }
  }

  // Fallback if no pairs discovered via filtered top tokens (e.g. brand new bridge with unpriced tokens)
  if (pairMap.size === 0) {
    const fallbackLogs: RawLogEntry[] = [];
    await fetchLogsAdaptive(
      l1Client,
      {
        address: target.l1SbAddress,
        topics: [[TOPIC_ERC20_DEPOSIT_INITIATED, TOPIC_ERC20_BRIDGE_INITIATED]],
      },
      Math.max(target.deployBlock, pinnedBlockNum - 1_500_000),
      pinnedBlockNum,
      fallbackLogs,
      params.signal
    );
    for (const log of fallbackLogs) {
      const l1 = topicToChecksumAddress(log.topics?.[1]);
      const l2 = topicToChecksumAddress(log.topics?.[2]);
      if (l1 && l2) addDiscoveredPair(l1, l2);
    }
  }

  const allPairs = Array.from(pairMap.values());
  const uniqueL1ForMeta = Array.from(new Set(allPairs.map((p) => p.l1)));

  params.onProgress?.(
    `${target.name}: Block #${pinnedBlockNum.toLocaleString()} の deposits(l1,l2) と balanceOf(L1SB) を同時取得中...`
  );

  // 4. Query deposits(l1, l2), L1 token metadata, and exact ERC20.balanceOf(L1SB) AT pinnedBlockHex
  const [depCallRes, l1MetaRes, missingPrices] = await Promise.all([
    l1Client.aggregateCalls(
      allPairs.map((p) => ({
        target: target.l1SbAddress,
        callData: encodeFunctionData({
          abi: bridgeAbi,
          functionName: 'deposits',
          args: [p.l1, p.l2],
        }),
      })),
      pinnedBlockHex
    ),
    l1Client.aggregateCalls(
      uniqueL1ForMeta.flatMap((tok) => [
        { target: tok, callData: CALL_SYMBOL },
        { target: tok, callData: CALL_NAME },
        { target: tok, callData: CALL_DECIMALS },
        {
          target: tok,
          callData: encodeFunctionData({
            abi: erc20Abi,
            functionName: 'balanceOf',
            args: [target.l1SbAddress],
          }),
        },
      ]),
      pinnedBlockHex
    ),
    fetchDeFiLlamaEthereumPrices(
      uniqueL1ForMeta.filter((a) => !priceMap.has(a.toLowerCase())),
      params.signal
    ),
  ]);

  for (const [k, v] of missingPrices.entries()) {
    priceMap.set(k, v);
  }

  const l1MetaMap = new Map<
    string,
    { symbol: string; name: string; decimals: number; balanceOfL1Sb: bigint }
  >();
  uniqueL1ForMeta.forEach((tok, idx) => {
    const b = idx * 4;
    const symbol = l1MetaRes[b]?.success
      ? decodeStringOrBytes32(l1MetaRes[b].returnData, 'UNKNOWN')
      : 'UNKNOWN';
    const name = l1MetaRes[b + 1]?.success
      ? decodeStringOrBytes32(l1MetaRes[b + 1].returnData, symbol)
      : symbol;
    const decimals = l1MetaRes[b + 2]?.success
      ? decodeUint8(l1MetaRes[b + 2].returnData, 18)
      : 18;
    const balanceOfL1Sb = l1MetaRes[b + 3]?.success
      ? (decodeUint256(l1MetaRes[b + 3].returnData) ?? 0n)
      : 0n;
    l1MetaMap.set(tok.toLowerCase(), { symbol, name, decimals, balanceOfL1Sb });
  });

  // Pair deposit entries
  interface EvaluatedPair {
    l1: Address;
    l2: Address;
    depositsRaw: bigint;
    depositsFormatted: string;
    depositsUsd: number | null;
    sym: string;
    name: string;
    dec: number;
    priceUsd: number | null;
    balanceOfL1Sb: bigint;
  }

  const evaluatedPairs: EvaluatedPair[] = allPairs.map((p, idx) => {
    const depVal = depCallRes[idx]?.success ? (decodeUint256(depCallRes[idx].returnData) ?? 0n) : 0n;
    const meta = l1MetaMap.get(p.l1.toLowerCase()) ?? {
      symbol: 'UNKNOWN',
      name: 'UNKNOWN',
      decimals: 18,
      balanceOfL1Sb: 0n,
    };
    const depFmt = formatUnits(depVal, meta.decimals);
    const depNum = Number(depFmt);
    const priceUsd = priceMap.get(p.l1.toLowerCase()) ?? null;
    const depUsd = priceUsd !== null && Number.isFinite(depNum) ? depNum * priceUsd : null;
    return {
      l1: p.l1,
      l2: p.l2,
      depositsRaw: depVal,
      depositsFormatted: depFmt,
      depositsUsd: depUsd,
      sym: meta.symbol,
      name: meta.name,
      dec: meta.decimals,
      priceUsd,
      balanceOfL1Sb: meta.balanceOfL1Sb,
    };
  });

  const activePairs = evaluatedPairs.filter((p) => p.depositsRaw > 0n);
  const totalSampledDepositsUsd = activePairs.reduce(
    (acc, p) => acc + (p.depositsUsd !== null && p.depositsUsd > 0 ? p.depositsUsd : 0),
    0
  );

  // Build table lookup map by (l1, l2)
  const tableByPair = new Map<string, ComparisonTableRowInput[]>();
  const tableByL1 = new Map<string, ComparisonTableRowInput[]>();
  for (const r of tableRows) {
    const pk = `${r.l1.toLowerCase()}:${r.l2.toLowerCase()}`;
    const arr = tableByPair.get(pk) ?? [];
    arr.push(r);
    tableByPair.set(pk, arr);

    const l1Arr = tableByL1.get(r.l1.toLowerCase()) ?? [];
    l1Arr.push(r);
    tableByL1.set(r.l1.toLowerCase(), l1Arr);
  }

  // Group all mirrors by L1 token
  const mirrorsByL1 = new Map<string, EvaluatedPair[]>();
  for (const p of evaluatedPairs) {
    const k = p.l1.toLowerCase();
    const list = mirrorsByL1.get(k) ?? [];
    list.push(p);
    mirrorsByL1.set(k, list);
  }
  for (const list of mirrorsByL1.values()) {
    list.sort((a, b) => (b.depositsRaw > a.depositsRaw ? 1 : b.depositsRaw < a.depositsRaw ? -1 : 0));
  }

  // Rank distinct primary pairs for Top N:
  // If a comparison table was supplied for this bridge, prioritize its distinct L1 tokens so every target row is audited.
  const bestPairPerL1: EvaluatedPair[] = [];
  for (const list of mirrorsByL1.values()) {
    const top = list[0];
    if (top && (top.depositsRaw > 0n || tableByL1.has(top.l1.toLowerCase()))) {
      bestPairPerL1.push(top);
    }
  }
  bestPairPerL1.sort((a, b) => {
    const aInTable = tableByL1.has(a.l1.toLowerCase());
    const bInTable = tableByL1.has(b.l1.toLowerCase());
    if (aInTable !== bInTable) return aInTable ? -1 : 1;
    const aUsd = a.depositsUsd ?? -1;
    const bUsd = b.depositsUsd ?? -1;
    if (bUsd !== aUsd) return bUsd - aUsd;
    return b.depositsRaw > a.depositsRaw ? 1 : b.depositsRaw < a.depositsRaw ? -1 : 0;
  });

  const selectedBest = bestPairPerL1.slice(0, topN);

  params.onProgress?.(
    `${target.name}: eth_getStorageAt で deposits スロット位置・キー順序 (L1→L2) を自動導出・実測照合中...`
  );

  // 5. Auto-detect & mathematically prove depositsSlot + keyOrder via eth_getStorageAt at pinnedBlockHex
  const slotDetection = await detectDepositsSlotAndKeyOrder(
    l1Client,
    target.l1SbAddress,
    selectedBest.map((p) => ({ l1: p.l1, l2: p.l2, depositsRaw: p.depositsRaw })),
    pinnedBlockHex
  );

  // 6. Read eth_getStorageAt for EVERY selected Best-3 pair AND ALL their L2 mirrors at pinnedBlockHex!
  const allMirrorPairsToVerify: Array<{ l1: Address; l2: Address; pairKey: string }> = [];
  const seenMirrorKeys = new Set<string>();
  for (const primary of selectedBest) {
    const mirrors = mirrorsByL1.get(primary.l1.toLowerCase()) ?? [primary];
    for (const m of mirrors) {
      const pk = `${m.l1.toLowerCase()}:${m.l2.toLowerCase()}`;
      if (!seenMirrorKeys.has(pk)) {
        seenMirrorKeys.add(pk);
        allMirrorPairsToVerify.push({ l1: m.l1, l2: m.l2, pairKey: pk });
      }
    }
  }

  const storageByPairKey = new Map<
    string,
    { derivedSlot: Hex; rawHex: Hex | null; value: bigint | null }
  >();
  if (slotDetection.depositsSlot !== null && slotDetection.keyOrder !== null) {
    const reqs = allMirrorPairsToVerify.map((item) => {
      const derivedSlot = deriveNestedMappingSlot(
        item.l1,
        item.l2,
        BigInt(slotDetection.depositsSlot!),
        slotDetection.keyOrder!
      );
      return {
        pairKey: item.pairKey,
        address: target.l1SbAddress,
        slot: derivedSlot,
      };
    });
    const rawWords = await l1Client.batchGetStorageAt(
      reqs.map((r) => ({ address: r.address, slot: r.slot })),
      pinnedBlockHex
    );
    reqs.forEach((r, idx) => {
      const w = rawWords[idx];
      let val: bigint | null = null;
      if (w && w.startsWith('0x') && w !== '0x') {
        try {
          val = BigInt(w);
        } catch {
          val = null;
        }
      }
      storageByPairKey.set(r.pairKey, {
        derivedSlot: r.slot,
        rawHex: w ?? null,
        value: val,
      });
    });
  }

  // 7. Assemble Top N token verification records with 3-axis verdicts & full slot proof breakdown
  let slotProofVerifiedCount = 0;
  let slotProofTotalChecked = 0;
  const slotProofBreakdown: SlotProofPairEntry[] = [];

  const topTokens: BridgeInventoryTokenCheck[] = selectedBest.map((primary, idx) => {
    const primaryKey = `${primary.l1.toLowerCase()}:${primary.l2.toLowerCase()}`;
    const mirrorsRaw = mirrorsByL1.get(primary.l1.toLowerCase()) ?? [primary];
    const mirrors: MirrorStorageRecord[] = mirrorsRaw.map((m) => {
      const mk = `${m.l1.toLowerCase()}:${m.l2.toLowerCase()}`;
      const st = storageByPairKey.get(mk);
      const storageRawStr = st?.value !== null && st?.value !== undefined ? st.value.toString() : null;
      const matches = storageRawStr !== null && storageRawStr === m.depositsRaw.toString();
      slotProofTotalChecked++;
      if (matches) slotProofVerifiedCount++;
      slotProofBreakdown.push({
        index: slotProofTotalChecked,
        sym: primary.sym,
        l1Token: primary.l1,
        l2Token: m.l2,
        isPrimaryPair: mk === primaryKey,
        derivedSlot: st?.derivedSlot ?? null,
        storageRaw: storageRawStr,
        depositsCallRaw: m.depositsRaw.toString(),
        match: matches,
      });
      const tRows = tableByPair.get(mk);
      return {
        l2Token: m.l2,
        derivedSlot: st?.derivedSlot ?? null,
        storageRawHex: st?.rawHex ?? null,
        storageRaw: storageRawStr,
        depositsCallRaw: m.depositsRaw.toString(),
        storageMatchesDeposits: matches,
        formatted: m.depositsFormatted,
        tableCapRaw: tRows?.[0]?.capRaw ?? null,
        tableAmountRaw: tRows?.[0]?.amountRaw ?? null,
        isPrimaryPair: mk === primaryKey,
      };
    });

    const primaryStorage = storageByPairKey.get(primaryKey);
    const storageRawBig = primaryStorage?.value ?? null;
    const storageRawStr = storageRawBig !== null ? storageRawBig.toString() : null;
    const storageMatchesDeposits =
      storageRawStr !== null && storageRawStr === primary.depositsRaw.toString();

    const slotVerdict: OnChainSlotVerdict =
      slotDetection.depositsSlot === null || storageRawBig === null
        ? 'UNVERIFIED'
        : storageMatchesDeposits
          ? 'PASS'
          : 'FAIL';

    const sumAllMirrorsBig = mirrors.reduce(
      (acc, m) => acc + BigInt(m.storageRaw ?? m.depositsCallRaw),
      0n
    );
    const vaultMinusAllMirrorsBig = primary.balanceOfL1Sb - sumAllMirrorsBig;
    const vaultMinusFormatted = formatUnits(vaultMinusAllMirrorsBig, primary.dec);

    let vaultStatus: VaultReconciliationStatus = 'EXACT';
    let vaultStatusLabel = '完全一致 (balanceOf == Σ deposits)';
    let vaultExplanation = `コントラクト実保有 ERC20.balanceOf(L1SB) と全ミラー合算 Σ deposits が 1 wei 単位で完全一致しています（未計上余剰・不足なし）。`;
    if (vaultMinusAllMirrorsBig > 0n) {
      vaultStatus = 'SURPLUS';
      vaultStatusLabel = '安全側余剰 (balanceOf > Σ deposits)';
      vaultExplanation =
        `balanceOf(L1SB) が全既知ミラー合算 Σ deposits を +${vaultMinusFormatted} ${primary.sym} (+${vaultMinusAllMirrorsBig.toString()} raw) 上回っています。` +
        `deposits に計上されていない未記録実保有（ブリッジコントラクトへの直接 ERC-20 transfer・別経路流入・未検出ミラー等）であり、ブリッジ会計上は引き出し不可の「死に在庫（untracked surplus）」です。` +
        `引き出し可能上限 (Σ deposits) < 実保有 (balanceOf) の安全側であるため単独で資金不足ではありませんが、「在庫」を deposits（引出可能上限）と balanceOf（実保有）のどちらで定義するかで数値が変わります。`;
    } else if (vaultMinusAllMirrorsBig < 0n) {
      vaultStatus = 'DEFICIT';
      vaultStatusLabel = '実保有不足 (balanceOf < Σ deposits)';
      vaultExplanation =
        `balanceOf(L1SB) が全既知ミラー合算 Σ deposits を ${vaultMinusFormatted} ${primary.sym} (${vaultMinusAllMirrorsBig.toString()} raw) 下回っています。` +
        `リベース／手数料控除トークン、または別コントラクト保管（Lockbox / Yield Manager）等の有無を精査してください。`;
    }

    // Multi-to-one double counting detection against user table
    const tableRowsForL1 = tableByL1.get(primary.l1.toLowerCase()) ?? [];
    let doubleCountDetected = false;
    let doubleCountNote: string | null = null;
    if (tableRowsForL1.length > 1) {
      const seenL2InTable = new Set<string>();
      let duplicatePair = false;
      for (const tr of tableRowsForL1) {
        const lk = tr.l2.toLowerCase();
        if (seenL2InTable.has(lk)) duplicatePair = true;
        seenL2InTable.add(lk);
      }
      const sumTableAmount = tableRowsForL1.reduce(
        (acc, tr) => acc + (tr.amountRaw ? BigInt(tr.amountRaw) : 0n),
        0n
      );
      const repeatedVaultAmount =
        tableRowsForL1.every((tr) => tr.amountRaw && tr.amountRaw === tableRowsForL1[0].amountRaw) &&
        sumTableAmount > primary.balanceOfL1Sb;
      if (duplicatePair) {
        doubleCountDetected = true;
        doubleCountNote = `表内に同一 (L1, L2) ペアの重複行があります（二重計上リスク）。`;
      } else if (repeatedVaultAmount) {
        doubleCountDetected = true;
        doubleCountNote = `表の ${tableRowsForL1.length} ミラー行で amount に共通 L1 balanceOf (${tableRowsForL1[0].amountRaw}) が重複記載されています（cap 合計=${tableRowsForL1.reduce((a, r) => a + BigInt(r.capRaw), 0n).toString()}、amount 単純合算は二重計上になります）。`;
      }
    } else if (mirrors.length > 1) {
      doubleCountNote = `同一 L1 トークンに ${mirrors.length} 件の L2 ミラーが存在します（Σミラー=${sumAllMirrorsBig.toString()} raw）。各ミラー別に集計し、共通 balanceOf をミラー行数分だけ重複加算しないよう注意が必要です。`;
    }

    const sharePct =
      totalSampledDepositsUsd > 0 && primary.depositsUsd !== null && primary.depositsUsd > 0
        ? (primary.depositsUsd / totalSampledDepositsUsd) * 100
        : null;

    const l1EqualsL2 = primary.l1.toLowerCase() === primary.l2.toLowerCase();
    const l1EqualsL2Warning = l1EqualsL2
      ? `L1 と L2 が同一アドレス（CREATE2 等による両チェーン同アドレス配備）。deposits[l1][l2] のスロット参照自体は成立しますが、アドレスの一致／不一致だけでは L1 トークンと L2 ミラーの区別や「偽 L2 トークン」の排除検証が効きません。L2 側コントラクトの実体（bytecode・remoteToken()/l1Token()/bridge()）を別途確認する必要があります。`
      : null;

    const roleNotes: string[] = [];
    if (idx === 0 && sharePct !== null) {
      roleNotes.push(`主要在庫 (シェア ${sharePct.toFixed(2)}%)`);
    } else if (sharePct !== null) {
      roleNotes.push(`シェア ${sharePct.toFixed(2)}%`);
    }
    roleNotes.push(l1EqualsL2 ? 'L1==L2 同一アドレス (要L2側実体検証)' : 'L1≠L2 マッピング');
    if (mirrors.length > 1) {
      roleNotes.push(`多対一ミラー (${mirrors.length}件)`);
    }

    // Table comparison & explicit 3-axis verdicts
    const primaryTableRows = tableByPair.get(primaryKey);
    const tableCapRaw = primaryTableRows?.[0]?.capRaw ?? null;
    const tableAmountRaw = primaryTableRows?.[0]?.amountRaw ?? null;

    let tableDiffRaw: string | null = null;
    let tableVerdict: TableComparisonVerdict = 'NOT_PROVIDED';
    let verdict: Phase1Verdict = 'UNVERIFIED';
    let verdictReason = '';

    if (slotVerdict !== 'PASS') {
      tableVerdict = 'UNVERIFIED';
      verdict = 'UNVERIFIED';
      verdictReason =
        slotDetection.depositsSlot === null
          ? 'deposits の storage slot 番号を特定できなかったため未確定'
          : 'クライアント導出スロットの eth_getStorageAt と ABI eth_call deposits(l1,l2) が不一致または未取得';
    } else if (tableCapRaw === null) {
      tableVerdict = 'NOT_PROVIDED';
      verdict = 'UNVERIFIED';
      verdictReason =
        `オンチェーン実スロット検証 PASS（導出式 eth_getStorageAt == ABI eth_call deposits()）・在庫整合: ${vaultStatusLabel}。外部比較表は未入力のため表照合は対象外。`;
    } else {
      const tableBig = BigInt(tableCapRaw);
      const diff = storageRawBig! - tableBig;
      tableDiffRaw = diff.toString();
      if (diff === 0n) {
        tableVerdict = 'MATCH';
        verdict = 'MATCH';
        verdictReason = `オンチェーン実スロット PASS・外部表 raw integer (${tableCapRaw}) と Block #${pinnedBlockNum.toLocaleString()} の実スロット値が完全一致・在庫整合: ${vaultStatusLabel}`;
      } else {
        tableVerdict = 'MISMATCH';
        verdict = 'MISMATCH';
        verdictReason = `オンチェーン実スロット PASS だが外部表 raw integer と不一致 (差分 ${diff > 0n ? '+' : ''}${diff.toString()} raw)。表は集計スクリプト由来または別ブロック時点の数値として区別（単独で脆弱性・資金不足とは判定しません）`;
      }
    }

    const balFmt = formatUnits(primary.balanceOfL1Sb, primary.dec);
    const balNum = Number(balFmt);
    const erc20BalanceUsd =
      primary.priceUsd !== null && Number.isFinite(balNum) ? balNum * primary.priceUsd : null;

    return {
      rank: idx + 1,
      sym: primary.sym,
      name: primary.name,
      dec: primary.dec,
      l1Token: primary.l1,
      l2Token: primary.l2,
      l1EqualsL2,
      l1EqualsL2Warning,
      roleNotes,
      derivedSlot: primaryStorage?.derivedSlot ?? null,
      storageRawHex: primaryStorage?.rawHex ?? null,
      storageRaw: storageRawStr,
      depositsCallRaw: primary.depositsRaw.toString(),
      storageMatchesDeposits,
      slotVerdict,
      erc20BalanceOfL1SbRaw: primary.balanceOfL1Sb.toString(),
      storageFormatted:
        storageRawBig !== null ? formatUnits(storageRawBig, primary.dec) : '—',
      depositsFormatted: primary.depositsFormatted,
      erc20BalanceFormatted: balFmt,
      priceUsd: primary.priceUsd,
      depositsUsd: primary.depositsUsd,
      erc20BalanceUsd,
      shareOfBridgeDepositsPct: sharePct,
      mirrorCount: mirrors.length,
      mirrors,
      sumAllMirrorsStorageRaw: sumAllMirrorsBig.toString(),
      sumAllMirrorsFormatted: formatUnits(sumAllMirrorsBig, primary.dec),
      vaultMinusAllMirrorsRaw: vaultMinusAllMirrorsBig.toString(),
      vaultMinusAllMirrorsFormatted: vaultMinusFormatted,
      vaultStatus,
      vaultStatusLabel,
      vaultExplanation,
      doubleCountDetected,
      doubleCountNote,
      tableCapRaw,
      tableAmountRaw,
      tableDiffRaw,
      tableVerdict,
      verdict,
      verdictReason,
    };
  });

  const slotProofSummaryText =
    topTokens.length > 0
      ? `${topTokens
          .map((t) => (t.mirrorCount > 1 ? `${t.sym}(${t.mirrorCount}ミラー)` : `${t.sym}(1)`))
          .join(' + ')} = 計${slotProofTotalChecked}ペア`
      : '0ペア';

  const storageSelfVerifiedAll =
    topTokens.length > 0 &&
    slotDetection.depositsSlot !== null &&
    topTokens.every((t) => t.storageMatchesDeposits && t.mirrors.every((m) => m.storageMatchesDeposits));

  let overallVerdict: Phase1Verdict = 'UNVERIFIED';
  if (topTokens.length > 0 && tableRows.length > 0) {
    if (topTokens.some((t) => t.verdict === 'MISMATCH')) {
      overallVerdict = 'MISMATCH';
    } else if (topTokens.every((t) => t.verdict === 'MATCH')) {
      overallVerdict = 'MATCH';
    } else {
      overallVerdict = 'UNVERIFIED';
    }
  }

  return {
    bridgeId: target.id,
    chainId: target.chainId,
    chainName: target.name,
    explorerUrl: target.explorerUrl,
    l1Block: pinnedBlockNum,
    l1BlockHex: pinnedBlockHex,
    blockPinnedByUser,
    addresses: resolvedAddresses,
    layout: {
      l1SbAddress: target.l1SbAddress,
      proxyKind,
      implementationAddress: implAddr,
      adminAddress: adminAddr,
      version: versionStr,
      implementationFamily: classifyImplementationFamily(versionStr, proxyKind, target.chainId),
      messengerAddress,
      otherBridgeAddress,
      paused,
      depositsSlot: slotDetection.depositsSlot,
      keyOrder: slotDetection.keyOrder,
      slotFormula: slotDetection.slotFormula,
      slotProofVerifiedCount,
      slotProofTotalChecked,
      slotProofSummaryText,
      slotProofBreakdown,
    },
    topTokens,
    totalEnumeratedActivePairs: activePairs.length,
    totalSampledDepositsUsd,
    overallVerdict,
    storageSelfVerifiedAll,
    hasComparisonTable: tableRows.length > 0,
    durationMs: Date.now() - startedAt,
  };
}

export function buildPhase1AuditMarkdown(
  reports: BridgeInventoryReport[],
  usdJpyRate?: number
): string {
  const lines: string[] = [];
  const rate = usdJpyRate && Number.isFinite(usdJpyRate) && usdJpyRate > 0 ? usdJpyRate : null;

  const fmtUsd = (v: number | null) =>
    v !== null && Number.isFinite(v)
      ? `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : '価格未取得';

  const fmtJpy = (v: number | null) =>
    v !== null && Number.isFinite(v) && rate
      ? `¥${Math.round(v * rate).toLocaleString('ja-JP')}`
      : null;

  for (const rep of reports) {
    lines.push(`# ${rep.chainName} ブリッジ在庫確認レポート（Phase 1: deposits オンチェーン実スロット照合）`);
    lines.push('');
    lines.push('## 1. 対象コントラクト・プロキシ・ストレージレイアウト確定情報');
    lines.push(`- **対象チェーン**: ${rep.chainName} (L2 Chain ID: \`${rep.chainId}\` / L1: Ethereum Mainnet \`1\`)`);
    lines.push(`- **参照 L1 ブロック番号**: \`#${rep.l1Block}\` (\`${rep.l1BlockHex}\`${rep.blockPinnedByUser ? '・指定ブロック固定' : '・最新ブロック固定'})`);
    lines.push(`- **L1_SB (L1StandardBridge Proxy)**: \`${rep.addresses.L1_SB}\``);
    lines.push(`- **L2_SB (L2StandardBridge)**: \`${rep.addresses.L2_SB}\``);
    lines.push(`- **L1_CDM (L1CrossDomainMessenger)**: \`${rep.addresses.L1_CDM ?? 'N/A'}\``);
    lines.push(`- **L2_CDM (L2CrossDomainMessenger)**: \`${rep.addresses.L2_CDM}\``);
    lines.push(`- **PORTAL (OptimismPortal)**: \`${rep.addresses.PORTAL ?? 'N/A'}\``);
    lines.push(`- **L2MP (L2ToL1MessagePasser)**: \`${rep.addresses.L2MP}\``);
    lines.push(`- **ETH_LOCKBOX**: \`${rep.addresses.ETH_LOCKBOX ?? 'null'}\``);
    if (rep.addresses.SYSTEM_CONFIG) lines.push(`- **SYSTEM_CONFIG**: \`${rep.addresses.SYSTEM_CONFIG}\``);
    if (rep.addresses.SUPERCHAIN_CONFIG) lines.push(`- **SUPERCHAIN_CONFIG**: \`${rep.addresses.SUPERCHAIN_CONFIG}\``);
    if (rep.addresses.DISPUTE_GAME_FACTORY) lines.push(`- **DISPUTE_GAME_FACTORY**: \`${rep.addresses.DISPUTE_GAME_FACTORY}\``);
    lines.push(`- **プロキシ種別**: ${rep.layout.proxyKind}`);
    lines.push(`- **L1_SB_IMPL (Implementation)**: \`${rep.layout.implementationAddress ?? 'N/A'}\` (EIP-1967 slot \`${EIP1967_IMPLEMENTATION_SLOT}\`)`);
    lines.push(`- **L1_SB_ADMIN (Proxy Admin)**: \`${rep.layout.adminAddress ?? 'N/A'}\` (EIP-1967 slot \`${EIP1967_ADMIN_SLOT}\`)`);
    lines.push(`- **実装種別 / version()**: ${rep.layout.implementationFamily}${rep.layout.version ? ` (\`version() == "${rep.layout.version}"\`)` : ''}`);
    lines.push(`- **paused()**: \`${rep.layout.paused === null ? 'N/A' : String(rep.layout.paused)}\``);
    lines.push(`- **deposits Storage Slot 番号**: \`${rep.layout.depositsSlot !== null ? `slot ${rep.layout.depositsSlot}` : '未特定'}\``);
    lines.push(
      `- **ネスト mapping キー順序**: \`${rep.layout.keyOrder === 'L1_TO_L2' ? 'L1 → L2 (deposits[l1Token][l2Token])' : rep.layout.keyOrder === 'L2_TO_L1' ? 'L2 → L1 (deposits[l2Token][l1Token])' : '未特定'}\``
    );
    if (rep.layout.slotFormula) {
      lines.push(`- **スロット導出式**: \`${rep.layout.slotFormula}\``);
    }
    lines.push(
      `- **独立2経路スロット検証 (ABI \`eth_call deposits(l1,l2)\` [${DEPOSITS_ABI_SELECTOR}] vs クライアント導出 \`eth_getStorageAt\`)**: **${rep.storageSelfVerifiedAll ? 'PASS' : 'FAIL / UNVERIFIED'}** (${rep.layout.slotProofVerifiedCount}/${rep.layout.slotProofTotalChecked} ペア一致: ${rep.layout.slotProofSummaryText})`
    );
    lines.push(
      `- **外部比較表との照合**: **${rep.hasComparisonTable ? rep.overallVerdict : '表未入力 (対象外)'}**${rep.hasComparisonTable ? '' : '（外部比較表が未入力のため表照合はスキップ。オンチェーン実スロット検証自体は上記 PASS）'}`
    );
    lines.push('');

    lines.push(`## 2. ベスト${rep.topTokens.length} 在庫照合記録（3軸分離判定・raw integer 厳密比較）`);
    lines.push('');
    lines.push('| # | 対象 | 区分・注意点 | Chain `eth_getStorageAt` (raw) | 実保有 `balanceOf(L1SB)` (raw) | USD評価額 (参考) | 実スロット検証 | 在庫整合 (`balanceOf` vs `Σ deposits`) | 外部表照合 |');
    lines.push('| :-: | :--- | :--- | ---: | ---: | ---: | :-: | :--- | :-: |');

    for (const t of rep.topTokens) {
      const usdCell = t.depositsUsd !== null
        ? `${fmtUsd(t.depositsUsd)}${fmtJpy(t.depositsUsd) ? ` / ${fmtJpy(t.depositsUsd)}` : ''}`
        : '—';
      const tableCell =
        t.tableVerdict === 'NOT_PROVIDED'
          ? '表未入力'
          : `**${t.tableVerdict}** (表=\`${t.tableCapRaw ?? '—'}\`)`;
      lines.push(
        `| ${t.rank} | **${t.sym}** (dec=${t.dec}) | ${t.roleNotes.join(' / ')} | \`${t.storageRaw ?? '未取得'}\` | \`${t.erc20BalanceOfL1SbRaw}\` | ${usdCell} | **${t.slotVerdict}** | ${t.vaultStatusLabel} | ${tableCell} |`
      );
    }
    lines.push('');

    lines.push(`## 3. 検証済み全 ${rep.layout.slotProofVerifiedCount}/${rep.layout.slotProofTotalChecked} スロットペア内訳（根拠一覧）`);
    lines.push(
      `> **検証手法（非トートロジーの明示）**: 経路A（EVM 実装バイトコードに対する ABI \`eth_call deposits(address,address)\` selector \`${DEPOSITS_ABI_SELECTOR}\`）と、経路B（クライアント側で導出式 \`${rep.layout.slotFormula ?? 'N/A'}\` から独立計算した 32-byte スロットに対する直接 \`eth_getStorageAt\`）を同一ブロック \`#${rep.l1Block}\` で突合し、ベーススロット番号およびキー順序がデプロイ済み実装レイアウトと一致することを全 ${rep.layout.slotProofTotalChecked} ペア（${rep.layout.slotProofSummaryText}）で確認しています。`
    );
    lines.push('');
    lines.push('| # | トークン | 種別 | L1 Token | L2 Token | 導出 32-byte Slot | 経路B `eth_getStorageAt` (raw) | 経路A `eth_call deposits()` (raw) | 結果 |');
    lines.push('| :-: | :--- | :--- | :--- | :--- | :--- | ---: | ---: | :-: |');
    for (const sp of rep.layout.slotProofBreakdown) {
      lines.push(
        `| ${sp.index} | ${sp.sym} | ${sp.isPrimaryPair ? '主要' : '追加ミラー'} | \`${sp.l1Token}\` | \`${sp.l2Token}\` | \`${sp.derivedSlot ?? 'N/A'}\` | \`${sp.storageRaw ?? 'N/A'}\` | \`${sp.depositsCallRaw}\` | **${sp.match ? 'PASS' : 'DIFF'}** |`
      );
    }
    lines.push('');

    lines.push('## 4. 各トークンの実測証跡・設計上の注意点・差額解釈');
    for (const t of rep.topTokens) {
      lines.push(`### #${t.rank} ${t.sym} (${t.name}, decimals=${t.dec})`);
      lines.push(`- **L1 Token**: \`${t.l1Token}\``);
      lines.push(`- **L2 Token**: \`${t.l2Token}\` (${t.l1EqualsL2 ? 'L1==L2 同一アドレス' : 'L1≠L2 別アドレス'})`);
      if (t.l1EqualsL2Warning) {
        lines.push(`- **⚠️ L1==L2 検証上の注意**: ${t.l1EqualsL2Warning}`);
      }
      lines.push(`- **導出 32-byte Storage Slot**: \`${t.derivedSlot ?? 'N/A'}\``);
      lines.push(
        `- **RPC 再現コマンド**: \`eth_getStorageAt("${rep.layout.l1SbAddress}", "${t.derivedSlot ?? 'N/A'}", "${rep.l1BlockHex}")\``
      );
      lines.push(`- **返却 32-byte Word (hex)**: \`${t.storageRawHex ?? 'N/A'}\``);
      lines.push(`- **経路B 会計上の deposits 実値 (` + '`eth_getStorageAt`' + ` raw)**: \`${t.storageRaw ?? 'N/A'}\` (${t.storageFormatted} ${t.sym})`);
      lines.push(`- **経路A ABI \`eth_call deposits(l1,l2)\` [${DEPOSITS_ABI_SELECTOR}] (raw)**: \`${t.depositsCallRaw}\` → **${t.slotVerdict}**`);
      lines.push(`- **実保有 \`ERC20.balanceOf(L1SB)\` (raw)**: \`${t.erc20BalanceOfL1SbRaw}\` (${t.erc20BalanceFormatted} ${t.sym})`);
      lines.push(`- **全L2ミラー合算 \`Σ deposits\` (raw)**: \`${t.sumAllMirrorsStorageRaw}\` (${t.mirrorCount} ミラー合計)`);
      lines.push(`- **実保有 − 全ミラー合算 差額 (raw)**: \`${t.vaultMinusAllMirrorsRaw}\` (${t.vaultMinusAllMirrorsFormatted} ${t.sym})`);
      lines.push(`- **在庫整合判定**: **${t.vaultStatusLabel}** — ${t.vaultExplanation}`);
      if (t.tableCapRaw !== null) {
        lines.push(`- **外部比較表の値 (raw)**: \`${t.tableCapRaw}\` / 差分 (Chain − Table): \`${t.tableDiffRaw ?? 'N/A'}\` → **${t.tableVerdict}**`);
      } else {
        lines.push(`- **外部比較表照合**: 表未入力 (対象外)`);
      }

      if (t.mirrorCount > 1 || t.doubleCountDetected) {
        lines.push(`- **多対一ミラー内訳 (${t.mirrorCount}件)**:`);
        for (const m of t.mirrors) {
          lines.push(
            `  - L2 \`${m.l2Token}\`${m.isPrimaryPair ? ' [主要]' : ''}: slot \`${m.derivedSlot ?? 'N/A'}\` → \`eth_getStorageAt\` = \`${m.storageRaw ?? 'N/A'}\` raw (${m.formatted} ${t.sym})${m.tableCapRaw ? ` / 表 cap=\`${m.tableCapRaw}\`` : ''}${m.tableAmountRaw ? ` / 表 amount=\`${m.tableAmountRaw}\`` : ''}`
          );
        }
        if (t.doubleCountNote) {
          lines.push(`  - **二重計上チェック**: ${t.doubleCountDetected ? '⚠️ 警告: ' : ''}${t.doubleCountNote}`);
        }
      }
      lines.push('');
    }
  }

  lines.push('---');
  lines.push('**判定軸の定義（3軸分離）**:');
  lines.push(`- **実スロット検証 (\`PASS / FAIL / UNVERIFIED\`)**: ABI \`eth_call deposits(l1,l2)\` (\`${DEPOSITS_ABI_SELECTOR}\`) とクライアント導出スロット \`eth_getStorageAt\` の独立2経路一致。`);
  lines.push('- **在庫整合 (\`EXACT / SURPLUS / DEFICIT\`)**: コントラクト実保有 `ERC20.balanceOf(L1SB)` と全L2ミラー合算 `Σ deposits` の比較。`SURPLUS`（`balanceOf > Σ deposits`）は未計上の死に在庫（直接送金等）であり引出可能上限 < 実保有の安全側だが、「在庫」の定義（会計残高 vs 実保有）の区別が必要。');
  lines.push('- **外部表照合 (\`MATCH / MISMATCH / 表未入力\`)**: ユーザーが比較元の表を入力した場合のみ raw integer (`uint256`) で厳密判定。未入力時は「表未入力 (対象外)」とし、オンチェーン実測の `PASS` と混同しない。');

  return lines.join('\n');
}

export interface TruthTokenEntry {
  l1: string;
  l2: string;
  dec: number;
  amountRaw: string;
  sym: string;
  val: number;
  slot: string | null;
  key: string;
}

export function buildTruthEntries(
  report: BridgeInventoryReport,
  opts?: { includeAllMirrors?: boolean }
): TruthTokenEntry[] {
  const includeAllMirrors = opts?.includeAllMirrors ?? false;
  const rows: TruthTokenEntry[] = [];

  let seq = 1;
  for (const t of report.topTokens) {
    if (includeAllMirrors && t.mirrors.length > 0) {
      for (const m of t.mirrors) {
        const rawAmt = m.storageRaw ?? m.depositsCallRaw;
        const units = Number(m.formatted);
        const val =
          t.priceUsd !== null && Number.isFinite(units) ? units * t.priceUsd : 0;
        rows.push({
          l1: t.l1Token,
          l2: m.l2Token,
          dec: t.dec,
          amountRaw: rawAmt,
          sym: t.sym,
          val,
          slot: m.storageMatchesDeposits ? m.derivedSlot : null,
          key: `${t.sym}#${seq++}`,
        });
      }
    } else {
      const rawAmt = t.storageRaw ?? t.depositsCallRaw;
      rows.push({
        l1: t.l1Token,
        l2: t.l2Token,
        dec: t.dec,
        amountRaw: rawAmt,
        sym: t.sym,
        val: t.depositsUsd !== null && Number.isFinite(t.depositsUsd) ? t.depositsUsd : 0,
        slot: t.storageMatchesDeposits ? t.derivedSlot : null,
        key: `${t.sym}#${seq++}`,
      });
    }
  }
  return rows;
}

export function getEnumeratedAddressEntries(
  report: BridgeInventoryReport
): Array<{ key: string; value: string | null; label: string }> {
  const a = report.addresses;
  const entries: Array<{ key: string; value: string | null; label: string }> = [
    { key: 'L1_SB', value: a.L1_SB, label: 'L1StandardBridge (Proxy)' },
    { key: 'L2_SB', value: a.L2_SB, label: 'L2StandardBridge' },
    { key: 'L1_CDM', value: a.L1_CDM, label: 'L1CrossDomainMessenger' },
    { key: 'L2_CDM', value: a.L2_CDM, label: 'L2CrossDomainMessenger' },
    { key: 'PORTAL', value: a.PORTAL, label: 'OptimismPortal' },
    { key: 'L2MP', value: a.L2MP, label: 'L2ToL1MessagePasser' },
    { key: 'ETH_LOCKBOX', value: a.ETH_LOCKBOX, label: 'ETHLockbox' },
    { key: 'L1_SB_IMPL', value: a.L1_SB_IMPL, label: 'L1SB Implementation' },
    { key: 'L1_SB_ADMIN', value: a.L1_SB_ADMIN, label: 'L1SB ProxyAdmin' },
  ];
  if (a.SYSTEM_CONFIG) {
    entries.push({ key: 'SYSTEM_CONFIG', value: a.SYSTEM_CONFIG, label: 'SystemConfig' });
  }
  if (a.SUPERCHAIN_CONFIG) {
    entries.push({ key: 'SUPERCHAIN_CONFIG', value: a.SUPERCHAIN_CONFIG, label: 'SuperchainConfig' });
  }
  if (a.DISPUTE_GAME_FACTORY) {
    entries.push({ key: 'DISPUTE_GAME_FACTORY', value: a.DISPUTE_GAME_FACTORY, label: 'DisputeGameFactory' });
  }
  return entries;
}

export function buildAddressEnvBlock(report: BridgeInventoryReport): string {
  const cid = String(report.chainId);
  const lines: string[] = [
    `# ${report.chainName} (Chain ID: ${cid}) | L1 Block #${report.l1Block} (${report.l1BlockHex})`,
    `${cid}_CHAIN_NAME=${report.chainName}`,
    `${cid}_L1_BLOCK=${report.l1Block}`,
    `${cid}_DEPOSITS_SLOT=${report.layout.depositsSlot ?? ''}`,
  ];
  for (const { key, value } of getEnumeratedAddressEntries(report)) {
    lines.push(`${cid}_${key}=${value ?? ''}`);
  }
  return lines.join('\n');
}

export function buildTruthJson(
  report: BridgeInventoryReport,
  opts?: { includeAllMirrors?: boolean }
): string {
  const entries = buildTruthEntries(report, opts);
  const rows = entries.map((e) => ({
    l1: e.l1,
    l2: e.l2,
    dec: e.dec,
    amount: `__RAW_UINT_${e.amountRaw}__`,
    sym: e.sym,
    val: e.val,
    slot: e.slot,
    key: e.key,
  }));

  return JSON.stringify(rows, null, 2).replace(/"__RAW_UINT_(\d+)__"/g, '$1');
}

function pyStrOrNone(v: string | null): string {
  return v === null ? 'None' : JSON.stringify(v);
}

export function buildTruthPython(
  report: BridgeInventoryReport,
  opts?: { includeAllMirrors?: boolean }
): string {
  const entries = buildTruthEntries(report, opts);
  const addrEntries = getEnumeratedAddressEntries(report);

  const lines: string[] = [
    `# ${report.chainName} (Chain ID: ${report.chainId}) | L1 Block: #${report.l1Block} (${report.l1BlockHex})`,
    `CHAIN_ID = ${report.chainId}`,
    `CHAIN_NAME = ${JSON.stringify(report.chainName)}`,
    `L1_BLOCK = ${report.l1Block}`,
    `DEPOSITS_SLOT = ${report.layout.depositsSlot === null ? 'None' : report.layout.depositsSlot}`,
    '',
  ];

  for (const { key, value } of addrEntries) {
    lines.push(`${key} = ${pyStrOrNone(value)}`);
  }

  lines.push('');
  lines.push('TOKENS = [');
  for (const e of entries) {
    lines.push('    {');
    lines.push(`        "l1": ${JSON.stringify(e.l1)},`);
    lines.push(`        "l2": ${JSON.stringify(e.l2)},`);
    lines.push(`        "dec": ${e.dec},`);
    lines.push(`        "amount": ${e.amountRaw},`);
    lines.push(`        "sym": ${JSON.stringify(e.sym)},`);
    lines.push(`        "val": ${e.val},`);
    lines.push(`        "slot": ${pyStrOrNone(e.slot)},`);
    lines.push(`        "key": ${JSON.stringify(e.key)},`);
    lines.push('    },');
  }
  lines.push(']');

  return lines.join('\n');
}

export function getPresetL2RpcForTarget(
  targetId: string,
  currentL1Rpc: string,
  currentL2Rpc: string,
  secondaryL1Rpc: string = ''
): string | null {
  const preset = OP_STACK_PRESETS.find((p) => p.id === targetId);
  if (!preset) return null;
  return buildPresetL2Rpc(preset, currentL1Rpc, currentL2Rpc, secondaryL1Rpc);
}

export function getPresetL2RpcCandidatesForTarget(
  targetId: string,
  primaryL1Rpc: string,
  secondaryL1Rpc: string = '',
  currentL2Rpc: string = ''
): string[] {
  const preset = OP_STACK_PRESETS.find((p) => p.id === targetId);
  if (!preset) return [];
  return buildPresetL2RpcCandidates(preset, primaryL1Rpc, secondaryL1Rpc, currentL2Rpc);
}
