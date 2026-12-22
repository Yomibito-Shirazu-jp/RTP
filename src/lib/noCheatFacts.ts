import {
  decodeAbiParameters,
  encodeFunctionData,
  formatEther,
  formatUnits,
  getAddress,
  parseAbi,
  type Address,
  type Hex,
} from 'viem';
import type { ProxyMode } from '../types/bridge';
import {
  BRIDGE_INVENTORY_TARGETS,
  type BridgeInventoryReport,
} from './bridgeInventory';
import {
  SmartRpcClient,
  decodeAddress,
  decodeBool,
  decodeStringOrBytes32,
  decodeUint256,
  isEvmExecutionRevert,
} from './rpcClient';

// Strictly NO-CHEAT constants: ZERO stateOverrides, ZERO validation:false, ZERO spoofed privileged `from`.
const EIP1967_IMPL_SLOT =
  '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc' as Hex;
const EIP1967_ADMIN_SLOT =
  '0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103' as Hex;
const ZOS_ADMIN_SLOT =
  '0x10d6a54a4754c8869d6886b5f5d7fbfa5b4522237ea5c60d11bc4e7a1ff9390b' as Hex;
const NORMAL_EOA_PROBE: Address = '0x000000000000000000000000000000000000cafe';
const BURN_ADDRESSES = new Set<string>([
  '0x000000000000000000000000000000000000dead',
  '0x0000000000000000000000000000000000000000',
]);

// Verified fast public L2 RPCs (small batch safe) for live L1<->L2 cross-layer auditing.
// Blast L2 RPC is offline/sunset; handled gracefully without failing the audit.
export const L2_PUBLIC_RPC_BY_CHAIN: Record<number, string[]> = {
  10: ['https://optimism-rpc.publicnode.com', 'https://mainnet.optimism.io'],
  8453: ['https://base-rpc.publicnode.com', 'https://mainnet.base.org'],
  130: ['https://unichain-rpc.publicnode.com', 'https://mainnet.unichain.org'],
  480: ['https://worldchain-mainnet.g.alchemy.com/public', 'https://worldchain.drpc.org'],
  1868: ['https://rpc.soneium.org'],
  57073: ['https://rpc-gel.inkonchain.com'],
  7777777: ['https://rpc.zora.energy'],
  34443: ['https://mainnet.mode.network'],
  252: ['https://rpc.frax.com'],
  81457: ['https://rpc.blast.io'],
};

// Blast native L1 yield / launch contracts (verified live on Ethereum Mainnet)
export const BLAST_EXTRA_L1_CONTRACTS = {
  LAUNCH_BRIDGE: '0x5F6AE08B8AeB7078cf2F96AFb089D7c9f51DA47d' as Address,
  ETH_YIELD_MANAGER: '0x98078db053902644191f93988341E31289E1C8FE' as Address,
  USD_YIELD_MANAGER: '0xa230285d5683C74935aD14c446e137c8c8828438' as Address,
} as const;

const L1_TOKENS_CHECK = {
  STETH: { addr: '0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84' as Address, sym: 'stETH', dec: 18 },
  SDAI: { addr: '0x83F20F44975D03b1b09e64809B757c47f942BEeA' as Address, sym: 'sDAI', dec: 18 },
  DAI: { addr: '0x6B175474E89094C44Da98b954EedeAC495271d0F' as Address, sym: 'DAI', dec: 18 },
  USDC: { addr: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48' as Address, sym: 'USDC', dec: 6 },
} as const;

// Canonical L1<->L2 bridged token pairs audited on BOTH L1 and L2 (zero-cheat read-only)
export interface CanonicalVaultTokenSpec {
  chainId: number;
  sym: string;
  l1Token: Address;
  l2Token: Address;
  decimals: number;
  extraL2Mirrors?: Address[];
}

export const CANONICAL_VAULT_TOKENS: CanonicalVaultTokenSpec[] = [
  // OP Mainnet (#10)
  {
    chainId: 10,
    sym: 'USDT',
    l1Token: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
    l2Token: '0x94b008aA00579c1307B0EF2c499aD98a8ce58e58',
    decimals: 6,
  },
  {
    chainId: 10,
    sym: 'USDC.e',
    l1Token: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
    l2Token: '0x7F5c764cBc14f9669B88837ca1490cCa17c31607',
    decimals: 6,
  },
  {
    chainId: 10,
    sym: 'WBTC',
    l1Token: '0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599',
    l2Token: '0x68f180fcCe6836688e9084f035309E29Bf0A2095',
    decimals: 8,
  },
  // Base (#8453)
  {
    chainId: 8453,
    sym: 'cbETH',
    l1Token: '0xBe9895146f7AF43049ca1c1AE358B0541Ea49704',
    l2Token: '0x2Ae3F1Ec7F1F5012CFEab0185bfc7aa3cf0DEc22',
    decimals: 18,
  },
  {
    chainId: 8453,
    sym: 'USDbC',
    l1Token: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
    l2Token: '0xd9aAEc86B65D86f6A7B5B1b0c42FFA531710b6CA',
    decimals: 6,
  },
  {
    chainId: 8453,
    sym: 'tBTC',
    l1Token: '0x18084fbA666a33d37592fA2633fD49a74DD93a88',
    l2Token: '0x236aa50979D5f3De3Bd1Eeb40E81137F22ab794b',
    decimals: 18,
  },
  {
    chainId: 8453,
    sym: 'DAI',
    l1Token: '0x6B175474E89094C44Da98b954EedeAC495271d0F',
    l2Token: '0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb',
    decimals: 18,
  },
  // Unichain (#130)
  {
    chainId: 130,
    sym: 'UNI',
    l1Token: '0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984',
    l2Token: '0x8f187aA05619a017077f5308904739877ce9eA21',
    decimals: 18,
  },
  {
    chainId: 130,
    sym: 'WBTC',
    l1Token: '0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599',
    l2Token: '0x0555E30da8f98308EdB960aa94C0Db47230d2B9c',
    decimals: 8,
  },
  {
    chainId: 130,
    sym: 'USDT',
    l1Token: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
    l2Token: '0x588CE4F028D8e7B53B687865d6A67b3A54C75518',
    decimals: 6,
  },
  // World Chain (#480)
  {
    chainId: 480,
    sym: 'WLD',
    l1Token: '0x163f8C2467924be0ae7B5347228CABF260318753',
    l2Token: '0x2cFc85d8E48F8EAB294be644d9E25C3030863003',
    decimals: 18,
  },
  {
    chainId: 480,
    sym: 'WBTC',
    l1Token: '0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599',
    l2Token: '0x03C7054BCB39f7b2e5B2c7AcB37583e32D70CFA3',
    decimals: 8,
  },
  // Fraxtal (#252)
  {
    chainId: 252,
    sym: 'frxETH',
    l1Token: '0x5E8422345238F34275888049021821E8E08CAa1f',
    l2Token: '0xFC00000000000000000000000000000000000006',
    decimals: 18,
  },
  {
    chainId: 252,
    sym: 'FRAX',
    l1Token: '0x853d955aCEf822Db058eb8505911ED77F175b99e',
    l2Token: '0xFc00000000000000000000000000000000000001',
    decimals: 18,
  },
  {
    chainId: 252,
    sym: 'sfrxETH',
    l1Token: '0xac3E018457B222d93114458476f3E3416Abbe38F',
    l2Token: '0xFC00000000000000000000000000000000000005',
    decimals: 18,
  },
  {
    chainId: 252,
    sym: 'USDC.e',
    l1Token: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
    l2Token: '0xDcc0F2D8F90FDe85b10aC1c8Ab57dc0AE946A543',
    decimals: 6,
  },
  // Mode (#34443)
  {
    chainId: 34443,
    sym: 'USDC',
    l1Token: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
    l2Token: '0xd988097fb8612cc24eeC14542bC03424c656005f',
    decimals: 6,
  },
  {
    chainId: 34443,
    sym: 'USDT',
    l1Token: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
    l2Token: '0xf0F161fDA2712DB8b566946122a5af183995e2eD',
    decimals: 6,
  },
  {
    chainId: 34443,
    sym: 'weETH',
    l1Token: '0xCd5fE23C85820F7B72D0926FC9b05b43E359b7ee',
    l2Token: '0x04C0599Ae5A44757c0af6F9eC3b93da8976c150A',
    decimals: 18,
  },
  // Zora (#7777777)
  {
    chainId: 7777777,
    sym: 'USDC.e',
    l1Token: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
    l2Token: '0xCccCCccc7021b32EBb4e8C08314bD62F7c653EC4',
    decimals: 6,
  },
  // Blast (#81457)
  {
    chainId: 81457,
    sym: 'ezETH',
    l1Token: '0x2416092f143378750bb29b79eD961ab195CcEea5',
    l2Token: '0x2416092f143378750bb29b79eD961ab195CcEea5',
    decimals: 18,
  },
  {
    chainId: 81457,
    sym: 'OLE',
    l1Token: '0x1B6e9c73beE68102d9dd4A2627f97bFf4183ab0A',
    l2Token: '0x73c369F61c90f03eb0Dd172e95c90208A28dC5bc',
    decimals: 18,
    extraL2Mirrors: ['0xB7E2713CF55cf4b469B5a8421Ae6Fc0ED18F1467'],
  },
  {
    chainId: 81457,
    sym: 'WBTC',
    l1Token: '0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599',
    l2Token: '0xF7bc58b8D8f97ADC129cfC4c9f45Ce3C0E1D2692',
    decimals: 8,
  },
];

const noCheatAbi = parseAbi([
  'function version() view returns (string)',
  'function MESSENGER() view returns (address)',
  'function messenger() view returns (address)',
  'function PORTAL() view returns (address)',
  'function portal() view returns (address)',
  'function owner() view returns (address)',
  'function guardian() view returns (address)',
  'function GUARDIAN() view returns (address)',
  'function superchainConfig() view returns (address)',
  'function paused() view returns (bool)',
  'function paused(address _identifier) view returns (bool)',
  'function ethLockbox() view returns (address)',
  'function authorizedPortals(address _portal) view returns (bool)',
  'function disputeGameFactory() view returns (address)',
  'function respectedGameType() view returns (uint32)',
  'function l2Oracle() view returns (address)',
  'function latestBlockNumber() view returns (uint256)',
  'function latestOutputIndex() view returns (uint256)',
  'function getL2Output(uint256 _l2OutputIndex) view returns (bytes32 outputRoot, uint128 timestamp, uint128 l2BlockNumber)',
  'function FINALIZATION_PERIOD_SECONDS() view returns (uint256)',
  'function PROPOSER() view returns (address)',
  'function CHALLENGER() view returns (address)',
  'function gameCount() view returns (uint256)',
  'function gameAtIndex(uint256 _index) view returns (uint32 gameType, uint64 timestamp, address proxy)',
  'function getThreshold() view returns (uint256)',
  'function getOwners() view returns (address[])',
  'function getMinDelay() view returns (uint256)',
  'function insurance() view returns (address)',
  'function balanceOf(address account) view returns (uint256)',
  'function totalSupply() view returns (uint256)',
  'function deposits(address _l1Token, address _l2Token) view returns (uint256)',
  'function depositTransaction(address _to, uint256 _value, uint64 _gasLimit, bool _isCreation, bytes _data)',
  'function disputeGameFinalityDelaySeconds() view returns (uint256)',
  'function gameImpls(uint32 _gameType) view returns (address)',
  'function PROOF_THRESHOLD() view returns (uint256)',
  'function TEE_VERIFIER() view returns (address)',
  'function TEE_PROVER_REGISTRY() view returns (address)',
  'function manager() view returns (address)',
  'function getRegisteredSigners() view returns (address[])',
  'function proofCount() view returns (uint256)',
  'function teeProver() view returns (address)',
  'function zkProver() view returns (address)',
]);

const CALL_VERSION = encodeFunctionData({ abi: noCheatAbi, functionName: 'version' });
const CALL_MESSENGER_U = encodeFunctionData({ abi: noCheatAbi, functionName: 'MESSENGER' });
const CALL_MESSENGER_L = encodeFunctionData({ abi: noCheatAbi, functionName: 'messenger' });
const CALL_PORTAL_U = encodeFunctionData({ abi: noCheatAbi, functionName: 'PORTAL' });
const CALL_PORTAL_L = encodeFunctionData({ abi: noCheatAbi, functionName: 'portal' });
const CALL_OWNER = encodeFunctionData({ abi: noCheatAbi, functionName: 'owner' });
const CALL_GUARDIAN_L = encodeFunctionData({ abi: noCheatAbi, functionName: 'guardian' });
const CALL_GUARDIAN_U = encodeFunctionData({ abi: noCheatAbi, functionName: 'GUARDIAN' });
const CALL_SUPERCHAIN_CFG = encodeFunctionData({ abi: noCheatAbi, functionName: 'superchainConfig' });
const CALL_PAUSED = encodeFunctionData({ abi: noCheatAbi, functionName: 'paused' });
const CALL_ETH_LOCKBOX = encodeFunctionData({ abi: noCheatAbi, functionName: 'ethLockbox' });
const CALL_DGF = encodeFunctionData({ abi: noCheatAbi, functionName: 'disputeGameFactory' });
const CALL_RESPECTED_GT = encodeFunctionData({ abi: noCheatAbi, functionName: 'respectedGameType' });
const CALL_L2_ORACLE = encodeFunctionData({ abi: noCheatAbi, functionName: 'l2Oracle' });
const CALL_LATEST_BLK = encodeFunctionData({ abi: noCheatAbi, functionName: 'latestBlockNumber' });
const CALL_LATEST_IDX = encodeFunctionData({ abi: noCheatAbi, functionName: 'latestOutputIndex' });
const CALL_FIN_PERIOD = encodeFunctionData({ abi: noCheatAbi, functionName: 'FINALIZATION_PERIOD_SECONDS' });
const CALL_PROPOSER = encodeFunctionData({ abi: noCheatAbi, functionName: 'PROPOSER' });
const CALL_CHALLENGER = encodeFunctionData({ abi: noCheatAbi, functionName: 'CHALLENGER' });
const CALL_GAME_COUNT = encodeFunctionData({ abi: noCheatAbi, functionName: 'gameCount' });
const CALL_SAFE_THRESHOLD = encodeFunctionData({ abi: noCheatAbi, functionName: 'getThreshold' });
const CALL_SAFE_OWNERS = encodeFunctionData({ abi: noCheatAbi, functionName: 'getOwners' });
const CALL_TIMELOCK_DELAY = encodeFunctionData({ abi: noCheatAbi, functionName: 'getMinDelay' });
const CALL_INSURANCE = encodeFunctionData({ abi: noCheatAbi, functionName: 'insurance' });
const CALL_TOTAL_SUPPLY = encodeFunctionData({ abi: noCheatAbi, functionName: 'totalSupply' });
const CALL_DEPOSIT_TX = encodeFunctionData({
  abi: noCheatAbi,
  functionName: 'depositTransaction',
  args: [NORMAL_EOA_PROBE, 0n, 100000n, false, '0x'],
});

export type NoCheatSeverity = 'CRITICAL' | 'WARNING' | 'INFO';
export type NoCheatRiskCategory = 'DRAIN' | 'FREEZE';

export interface GovernanceChildEntity {
  address: Address;
  codeSizeBytes: number;
  kind: 'EOA' | 'GNOSIS_SAFE' | 'TIMELOCK' | 'BURN_ADDRESS' | 'CONTRACT';
  safeThreshold: number | null;
  safeOwnersCount: number | null;
  timelockMinDelaySec: number | null;
}

export interface GovernanceEntityFacts {
  address: Address;
  codeSizeBytes: number;
  kind: 'EOA' | 'GNOSIS_SAFE' | 'TIMELOCK' | 'CONTRACT';
  safeThreshold: number | null;
  safeOwnersCount: number | null;
  safeOwners: Address[];
  timelockMinDelaySec: number | null;
  containsBurnAddress: boolean;
  isBrickedByBurn: boolean;
  nestedChildren: GovernanceChildEntity[];
}

export interface OracleLivenessFacts {
  architecture: 'FAULT_PROOF' | 'LEGACY_ORACLE' | 'UNKNOWN';
  oracleOrDgfAddress: Address | null;
  respectedGameType: number | null;
  latestIndex: number | null;
  latestL2Block: number | null;
  latestTimestamp: number | null;
  ageHours: number | null;
  finalizationPeriodSec: number | null;
  proposer: Address | null;
  proposerCodeSizeBytes: number | null;
  proposerEthBalance: string | null;
  challenger: Address | null;
}

export interface ExtraVaultBalance {
  label: string;
  address: Address;
  admin: Address | null;
  owner: Address | null;
  ownerEntity: GovernanceEntityFacts | null;
  ethFormatted: string;
  tokens: Array<{ sym: string; formatted: string; raw: string }>;
}

export interface VaultTokenDrainCheck {
  sym: string;
  l1Token: Address;
  l2Token: Address;
  decimals: number;
  depositsRaw: string;
  depositsFormatted: string;
  extraMirrorsActiveCount: number;
  totalDepositsAllMirrorsRaw: string;
  totalDepositsAllMirrorsFormatted: string;
  balanceRaw: string;
  balanceFormatted: string;
  deficitFormatted: string | null;
  status: 'EXACT' | 'SURPLUS' | 'DEFICIT';
  // L1 proxy & owner
  isUpgradeableProxy: boolean;
  proxyImpl: Address | null;
  proxyAdmin: Address | null;
  proxyAdminOwner: Address | null;
  proxyAdminOwnerMinDelaySec: number | null;
  tokenOwner: Address | null;
  tokenOwnerGovLabel: string | null;
  // L2 cross-layer inspection (strictly no-cheat)
  l2RpcStatus: 'OK' | 'OFFLINE' | 'SKIPPED';
  l2RpcUrlUsed: string | null;
  l2TotalSupplyRaw: string | null;
  l2TotalSupplyFormatted: string | null;
  l2Overmint: boolean;
  l2IsUpgradeableProxy: boolean;
  l2ProxyImpl: Address | null;
  l2ProxyAdmin: Address | null;
  l2TokenOwner: Address | null;
  l2ControlAddress: Address | null;
  l2ControlLabel: string | null;
  l2ControlMinDelaySec: number | null;
  l2BypassesL1Council: boolean;
}

export interface NoCheatChainFacts {
  chainId: number;
  chainName: string;
  explorerUrl: string;
  l1StandardBridge: Address;
  l1StandardBridgeImpl: Address | null;
  l1StandardBridgeAdmin: Address | null;
  l1StandardBridgeVersion: string | null;
  l1Cdm: Address | null;
  portal: Address | null;
  portalImpl: Address | null;
  portalAdmin: Address | null;
  portalVersion: string | null;
  superchainConfig: Address | null;
  guardian: Address | null;
  // Pause & No-Cheat deposit probe
  portalPaused: boolean | null;
  superchainPaused: boolean | null;
  effectivePaused: boolean | null;
  depositCallStatus: 'OPEN' | 'REVERT' | 'RPC_ERROR' | 'NO_PORTAL';
  depositCallDetail: string;
  // Escape hatch / oracle / DGF
  oracle: OracleLivenessFacts;
  // Governance
  portalAdminOwner: GovernanceEntityFacts | null;
  sbAdminOwner: GovernanceEntityFacts | null;
  // Liquidity & Lockbox
  portalEthFormatted: string | null;
  ethLockbox: Address | null;
  ethLockboxEthFormatted: string | null;
  ethLockboxAuthorized: boolean | null;
  ethLockboxSharedWith: string[];
  sharedAdminWith: string[];
  sharedSuperchainConfigWith: string[];
  // Bytecode 7702 detection (no-cheat eth_getCode)
  portalBytecodeHas7702: boolean | null;
  l1SbBytecodeHas7702: boolean | null;
  // Major L1<->L2 vaulted tokens: deposits() vs balanceOf() vs L2 totalSupply() + L1/L2 ProxyAdmin & Safe
  vaultTokens: VaultTokenDrainCheck[];
  // Blast extra native yield / launch vaults
  extraVaults: ExtraVaultBalance[];
  // Reproducible no-cheat cast commands (L1 + L2)
  castCommands: string[];
}

export interface NoCheatAnomaly {
  severity: NoCheatSeverity;
  riskCategory: NoCheatRiskCategory;
  ruleId: string;
  chainId: number | null;
  chainName: string;
  title: string;
  factSummary: string;
  evidence: string;
}

export interface NoCheatFactsReport {
  schemaVersion: 3;
  generatedAtIso: string;
  l1Block: number;
  l1BlockTimestamp: number;
  durationMs: number;
  noCheatGuarantee: {
    stateOverridesUsed: false;
    validationFalseUsed: false;
    spoofedPrivilegedFromUsed: false;
    methodsUsed: string[];
  };
  chains: NoCheatChainFacts[];
  anomalies: NoCheatAnomaly[];
  summary: {
    totalChains: number;
    criticalCount: number;
    warningCount: number;
    infoCount: number;
    drainCount: number;
    drainCriticalCount: number;
    freezeCount: number;
    vaultDeficitCount: number;
    l2ProxyBypassCount: number;
    l2OvermintCount: number;
    upgradeableVaultTokenCount: number;
    liveZeroTimelockCount: number;
    brickedBurnSafeCount: number;
    sharedLockboxChains: number;
    pausedButDepositOpenCount: number;
    staleOracleCount: number;
  };
}

export interface NoCheatDiffItem {
  chainName: string;
  field: string;
  previous: string;
  current: string;
  severity: NoCheatSeverity;
}

function safeChecksum(addr: Address | null | undefined): Address | null {
  if (!addr) return null;
  try {
    return getAddress(addr);
  } catch {
    return addr;
  }
}

function decodeStorageAddress(word: Hex | null | undefined): Address | null {
  if (!word || !word.startsWith('0x') || word.length < 42) return null;
  const raw = `0x${word.slice(-40)}` as Address;
  if (raw.toLowerCase() === '0x0000000000000000000000000000000000000000') return null;
  return safeChecksum(raw);
}

function bytecodeHas7702Prefix(code: Hex | undefined): boolean | null {
  if (!code || code === '0x' || code.length <= 2) return null;
  const low = code.toLowerCase();
  return low.includes('62ef0100') || low.includes('ef0100');
}

function decodeAddressArray(data: Hex): Address[] {
  if (!data || data === '0x' || data.length < 130) return [];
  try {
    const [arr] = decodeAbiParameters([{ type: 'address[]' }], data);
    return (arr as Address[]).map((a) => safeChecksum(a) ?? a);
  } catch {
    return [];
  }
}

function decodeGameAtIndex(data: Hex): { gameType: number; timestamp: number; proxy: Address } | null {
  if (!data || data === '0x' || data.length < 2 + 64 * 3) return null;
  try {
    const [gameType, timestamp, proxy] = decodeAbiParameters(
      [{ type: 'uint32' }, { type: 'uint64' }, { type: 'address' }],
      data
    );
    return {
      gameType: Number(gameType),
      timestamp: Number(timestamp),
      proxy: safeChecksum(proxy) ?? proxy,
    };
  } catch {
    return null;
  }
}

function decodeL2Output(data: Hex): { timestamp: number; l2BlockNumber: number } | null {
  if (!data || data === '0x' || data.length < 2 + 64 * 3) return null;
  try {
    const [, timestamp, l2BlockNumber] = decodeAbiParameters(
      [{ type: 'bytes32' }, { type: 'uint128' }, { type: 'uint128' }],
      data
    );
    return {
      timestamp: Number(timestamp),
      l2BlockNumber: Number(l2BlockNumber),
    };
  } catch {
    return null;
  }
}

function formatEthFixed(weiHex: Hex | null | undefined, decimals = 2): string | null {
  if (!weiHex || !weiHex.startsWith('0x')) return null;
  try {
    const num = Number(formatEther(BigInt(weiHex)));
    if (!Number.isFinite(num)) return formatEther(BigInt(weiHex));
    return num.toLocaleString('en-US', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
  } catch {
    return null;
  }
}

function formatTokenAmount(raw: bigint, decimals: number): string {
  const num = Number(formatUnits(raw, decimals));
  if (!Number.isFinite(num)) return formatUnits(raw, decimals);
  return num.toLocaleString('en-US', {
    minimumFractionDigits: num >= 100 ? 2 : 4,
    maximumFractionDigits: num >= 100 ? 2 : 4,
  });
}

function formatSecShort(sec: number | null): string {
  if (sec === null || sec === 0) return '0s遅延';
  if (sec >= 86400) return `Timelock ${(sec / 86400).toFixed(1)}日 (${sec}s)`;
  if (sec >= 3600) return `Timelock ${(sec / 3600).toFixed(1)}時間 (${sec}s)`;
  return `Timelock ${sec}s`;
}

export function formatGovInline(g: GovernanceEntityFacts | null): string {
  if (!g) return '—';
  if (g.kind === 'EOA') return '単一EOA (0B)';
  if (g.kind === 'GNOSIS_SAFE') {
    const base = `Safe ${g.safeThreshold}/${g.safeOwnersCount}`;
    if (g.isBrickedByBurn) return `${base} [0x...dEaD 焼却済・永久ロック]`;
    const nestedSafes = g.nestedChildren.filter((ch) => ch.kind === 'GNOSIS_SAFE');
    if (nestedSafes.length > 0) {
      const sub = nestedSafes.map((ch) => `${ch.safeThreshold}/${ch.safeOwnersCount}`).join(' + ');
      return `${base} [子Safe: ${sub}]`;
    }
    return base;
  }
  if (g.kind === 'TIMELOCK') {
    return `Timelock (${g.timelockMinDelaySec ?? 0}s)`;
  }
  return `Contract (${g.codeSizeBytes}B)`;
}

interface L2TokenAuditResult {
  rpcStatus: 'OK' | 'OFFLINE';
  rpcUrlUsed: string | null;
  totalSupply: bigint | null;
  proxyImpl: Address | null;
  proxyAdmin: Address | null;
  tokenOwner: Address | null;
  controlAddress: Address | null;
  controlLabel: string | null;
  controlMinDelaySec: number | null;
}

async function auditL2TokensForChain(params: {
  chainId: number;
  specs: Array<{ tokIdx: number; spec: CanonicalVaultTokenSpec }>;
  proxyMode: ProxyMode;
  signal?: AbortSignal;
}): Promise<Map<number, L2TokenAuditResult>> {
  const { chainId, specs, proxyMode, signal } = params;
  const resultMap = new Map<number, L2TokenAuditResult>();
  const rpcCandidates = L2_PUBLIC_RPC_BY_CHAIN[chainId] ?? [];
  if (specs.length === 0 || rpcCandidates.length === 0) return resultMap;

  const markOffline = () => {
    for (const { tokIdx } of specs) {
      resultMap.set(tokIdx, {
        rpcStatus: 'OFFLINE',
        rpcUrlUsed: null,
        totalSupply: null,
        proxyImpl: null,
        proxyAdmin: null,
        tokenOwner: null,
        controlAddress: null,
        controlLabel: 'L2 RPC 停止/到達不能',
        controlMinDelaySec: null,
      });
    }
  };

  let client: SmartRpcClient | null = null;
  let workingUrl: string | null = null;
  for (const url of rpcCandidates) {
    const candidate = new SmartRpcClient({
      rpcUrl: url,
      fallbackRpcUrls: [],
      proxyMode,
      signal,
    });
    try {
      const bn = await candidate.call<Hex>('eth_blockNumber', []);
      if (bn && bn.startsWith('0x')) {
        client = candidate;
        workingUrl = url;
        break;
      }
    } catch {
      // try next L2 RPC candidate
    }
  }

  if (!client || !workingUrl) {
    markOffline();
    return resultMap;
  }

  try {
    // Phase A: totalSupply(), EIP1967 impl/admin, ZOS admin, owner() in small batches (avoid HTTP 413)
    const tokenReqs: Array<{ method: string; params: unknown[] }> = [];
    for (const { spec } of specs) {
      tokenReqs.push({ method: 'eth_call', params: [{ to: spec.l2Token, data: CALL_TOTAL_SUPPLY }, 'latest'] });
      tokenReqs.push({ method: 'eth_getStorageAt', params: [spec.l2Token, EIP1967_IMPL_SLOT, 'latest'] });
      tokenReqs.push({ method: 'eth_getStorageAt', params: [spec.l2Token, EIP1967_ADMIN_SLOT, 'latest'] });
      tokenReqs.push({ method: 'eth_getStorageAt', params: [spec.l2Token, ZOS_ADMIN_SLOT, 'latest'] });
      tokenReqs.push({ method: 'eth_call', params: [{ to: spec.l2Token, data: CALL_OWNER }, 'latest'] });
    }

    const tokenRes: Array<Hex | null> = [];
    for (let s = 0; s < tokenReqs.length; s += 8) {
      const part = tokenReqs.slice(s, s + 8);
      const batch = await client.batchCall<Hex>(part);
      tokenRes.push(...batch.map((x) => (typeof x === 'string' ? x : null)));
    }

    const rawByIdx = new Map<
      number,
      {
        totalSupply: bigint | null;
        proxyImpl: Address | null;
        proxyAdmin: Address | null;
        tokenOwner: Address | null;
      }
    >();
    const govEntities = new Set<Address>();

    specs.forEach(({ tokIdx }, i) => {
      const base = i * 5;
      const sup = tokenRes[base] ? decodeUint256(tokenRes[base]!) : null;
      const impl = decodeStorageAddress(tokenRes[base + 1]);
      const eipAdm = decodeStorageAddress(tokenRes[base + 2]);
      const adm = eipAdm ?? (!impl ? decodeStorageAddress(tokenRes[base + 3]) : null);
      const own = tokenRes[base + 4] ? safeChecksum(decodeAddress(tokenRes[base + 4]!)) : null;
      rawByIdx.set(tokIdx, { totalSupply: sup, proxyImpl: impl, proxyAdmin: adm, tokenOwner: own });
      if (adm) govEntities.add(adm);
      if (own) govEntities.add(own);
    });

    // Phase B: Inspect L2 governance entities (codeSize, owner(), getThreshold(), getOwners(), getMinDelay())
    interface L2GovMeta {
      codeSize: number;
      owner: Address | null;
      safeThreshold: number | null;
      safeOwners: Address[];
      minDelaySec: number | null;
    }
    const inspectL2Entities = async (addrs: Address[]): Promise<Map<string, L2GovMeta>> => {
      const map = new Map<string, L2GovMeta>();
      if (addrs.length === 0) return map;
      const reqs: Array<{ method: string; params: unknown[] }> = [];
      for (const a of addrs) {
        reqs.push({ method: 'eth_getCode', params: [a, 'latest'] });
        reqs.push({ method: 'eth_call', params: [{ to: a, data: CALL_OWNER }, 'latest'] });
        reqs.push({ method: 'eth_call', params: [{ to: a, data: CALL_SAFE_THRESHOLD }, 'latest'] });
        reqs.push({ method: 'eth_call', params: [{ to: a, data: CALL_SAFE_OWNERS }, 'latest'] });
        reqs.push({ method: 'eth_call', params: [{ to: a, data: CALL_TIMELOCK_DELAY }, 'latest'] });
      }
      const res: Array<Hex | null> = [];
      for (let s = 0; s < reqs.length; s += 8) {
        const batch = await client!.batchCall<Hex>(reqs.slice(s, s + 8));
        res.push(...batch.map((x) => (typeof x === 'string' ? x : null)));
      }
      addrs.forEach((a, idx) => {
        const b = idx * 5;
        const code = res[b] ?? '0x';
        const codeSize = code.length > 2 ? (code.length - 2) / 2 : 0;
        const owner = res[b + 1] ? safeChecksum(decodeAddress(res[b + 1]!)) : null;
        const thrRaw = res[b + 2] ? decodeUint256(res[b + 2]!) : null;
        const safeThreshold = thrRaw !== null && thrRaw > 0n && thrRaw < 100n ? Number(thrRaw) : null;
        const safeOwners = res[b + 3] ? decodeAddressArray(res[b + 3]!) : [];
        const delayRaw = res[b + 4] ? decodeUint256(res[b + 4]!) : null;
        const minDelaySec = delayRaw !== null ? Number(delayRaw) : null;
        map.set(a.toLowerCase(), { codeSize, owner, safeThreshold, safeOwners, minDelaySec });
      });
      return map;
    };

    const govMap1 = await inspectL2Entities(Array.from(govEntities));

    // Phase C: 1-hop drill-down into ProxyAdmin.owner() AND 1/1 Safe child owner (e.g. OP USDC.e 1/1 -> 6/9, Fraxtal ProxyAdmin -> 3/5 Safe, Base tBTC ProxyAdmin -> 1d Timelock)
    const childAddrs = new Set<Address>();
    const safeMemberCodeCheck = new Set<Address>();
    for (const meta of govMap1.values()) {
      if (meta.owner && !govMap1.has(meta.owner.toLowerCase())) {
        childAddrs.add(meta.owner);
      }
      if (meta.safeOwners.length === 1 && !govMap1.has(meta.safeOwners[0].toLowerCase())) {
        childAddrs.add(meta.safeOwners[0]);
      } else if (meta.safeOwners.length > 1 && meta.safeOwners.length <= 12) {
        for (const m of meta.safeOwners) safeMemberCodeCheck.add(m);
      }
    }

    const govMap2 = await inspectL2Entities(Array.from(childAddrs));
    const memberCodeMap = new Map<string, number>();
    const memberList = Array.from(safeMemberCodeCheck);
    if (memberList.length > 0) {
      const mRes: Array<Hex | null> = [];
      for (let s = 0; s < memberList.length; s += 8) {
        const batch = await client.batchCall<Hex>(
          memberList.slice(s, s + 8).map((m) => ({ method: 'eth_getCode', params: [m, 'latest'] }))
        );
        mRes.push(...batch.map((x) => (typeof x === 'string' ? x : null)));
      }
      memberList.forEach((m, idx) => {
        const code = mRes[idx] ?? '0x';
        memberCodeMap.set(m.toLowerCase(), code.length > 2 ? (code.length - 2) / 2 : 0);
      });
    }

    const formatL2Entity = (
      addr: Address
    ): { resolvedAddr: Address; label: string; minDelaySec: number | null } => {
      const m = govMap1.get(addr.toLowerCase()) ?? govMap2.get(addr.toLowerCase());
      if (!m) return { resolvedAddr: addr, label: 'Contract', minDelaySec: null };
      if (m.codeSize === 0) {
        return { resolvedAddr: addr, label: '単一EOA (0B, 0s遅延)', minDelaySec: 0 };
      }
      if (m.safeThreshold !== null && m.safeOwners.length > 0) {
        if (m.safeOwners.length === 1) {
          const child = govMap2.get(m.safeOwners[0].toLowerCase()) ?? govMap1.get(m.safeOwners[0].toLowerCase());
          if (child?.safeThreshold !== null && child?.safeOwners.length) {
            return {
              resolvedAddr: m.safeOwners[0],
              label: `Safe 1/1 → Safe ${child.safeThreshold}/${child.safeOwners.length} (${formatSecShort(child.minDelaySec)})`,
              minDelaySec: child.minDelaySec ?? 0,
            };
          }
        }
        const eoaCount = m.safeOwners.filter((o) => memberCodeMap.get(o.toLowerCase()) === 0).length;
        const eoaTag = eoaCount === m.safeOwners.length && eoaCount > 0 ? `${eoaCount} EOA, ` : '';
        return {
          resolvedAddr: addr,
          label: `Safe ${m.safeThreshold}/${m.safeOwners.length} [${eoaTag}${formatSecShort(m.minDelaySec)}]`,
          minDelaySec: m.minDelaySec ?? 0,
        };
      }
      if (m.minDelaySec !== null) {
        return {
          resolvedAddr: addr,
          label: formatSecShort(m.minDelaySec),
          minDelaySec: m.minDelaySec,
        };
      }
      // ProxyAdmin contract delegating to owner()
      if (m.owner) {
        const sub = formatL2Entity(m.owner);
        return {
          resolvedAddr: sub.resolvedAddr,
          label: `ProxyAdmin → ${sub.label}`,
          minDelaySec: sub.minDelaySec,
        };
      }
      return { resolvedAddr: addr, label: `Contract (${m.codeSize}B)`, minDelaySec: null };
    };

    for (const { tokIdx } of specs) {
      const raw = rawByIdx.get(tokIdx);
      if (!raw) continue;
      const primary = raw.proxyAdmin ?? raw.tokenOwner;
      let controlAddress: Address | null = null;
      let controlLabel: string | null = '標準不変 (L2 Proxy/Ownerなし)';
      let controlMinDelaySec: number | null = null;

      if (primary) {
        const formatted = formatL2Entity(primary);
        controlAddress = formatted.resolvedAddr;
        controlLabel = formatted.label;
        controlMinDelaySec = formatted.minDelaySec;
        // If both proxyAdmin and distinct tokenOwner exist, append owner note
        if (raw.proxyAdmin && raw.tokenOwner && raw.proxyAdmin.toLowerCase() !== raw.tokenOwner.toLowerCase()) {
          const ownFmt = formatL2Entity(raw.tokenOwner);
          if (ownFmt.resolvedAddr.toLowerCase() !== formatted.resolvedAddr.toLowerCase()) {
            controlLabel = `${formatted.label} ＋ token.owner=${ownFmt.label}`;
          }
        }
      } else if (raw.proxyImpl) {
        controlAddress = raw.proxyImpl;
        controlLabel = 'EIP-1967 Proxy (Admin未特定)';
      }

      resultMap.set(tokIdx, {
        rpcStatus: 'OK',
        rpcUrlUsed: workingUrl,
        totalSupply: raw.totalSupply,
        proxyImpl: raw.proxyImpl,
        proxyAdmin: raw.proxyAdmin,
        tokenOwner: raw.tokenOwner,
        controlAddress,
        controlLabel,
        controlMinDelaySec,
      });
    }
  } catch {
    markOffline();
  }

  return resultMap;
}

function buildChainCastCommands(c: {
  chainId: number;
  chainName: string;
  portal: Address | null;
  l1Sb: Address;
  portalAdmin: Address | null;
  portalAdminOwner: Address | null;
  oracle: Address | null;
  dgf: Address | null;
  ethLockbox: Address | null;
  vaultTokens: VaultTokenDrainCheck[];
}): string[] {
  const l1Rpc = 'https://ethereum-rpc.publicnode.com';
  const l2Rpc = (L2_PUBLIC_RPC_BY_CHAIN[c.chainId] ?? [])[0] ?? null;
  const cmds: string[] = [];
  if (c.portal) {
    cmds.push(`cast call ${c.portal} "paused()(bool)" --rpc-url ${l1Rpc}`);
    cmds.push(
      `cast call ${c.portal} "depositTransaction(address,uint256,uint64,bool,bytes)" ${NORMAL_EOA_PROBE} 0 100000 false 0x --from ${NORMAL_EOA_PROBE} --rpc-url ${l1Rpc}`
    );
  }
  if (c.portalAdmin) {
    cmds.push(`cast call ${c.portalAdmin} "owner()(address)" --rpc-url ${l1Rpc}`);
  }
  if (c.portalAdminOwner) {
    cmds.push(`cast call ${c.portalAdminOwner} "getThreshold()(uint256)" --rpc-url ${l1Rpc}`);
    cmds.push(`cast call ${c.portalAdminOwner} "getOwners()(address[])" --rpc-url ${l1Rpc}`);
    cmds.push(`cast call ${c.portalAdminOwner} "getMinDelay()(uint256)" --rpc-url ${l1Rpc}`);
  }
  for (const vt of c.vaultTokens) {
    if (vt.status === 'DEFICIT' || vt.l2BypassesL1Council || vt.l2Overmint || vt.isUpgradeableProxy) {
      cmds.push(
        `# [L1 ${vt.sym}] deposits vs balanceOf`
      );
      cmds.push(
        `cast call ${c.l1Sb} "deposits(address,address)(uint256)" ${vt.l1Token} ${vt.l2Token} --rpc-url ${l1Rpc}`
      );
      cmds.push(`cast call ${vt.l1Token} "balanceOf(address)(uint256)" ${c.l1Sb} --rpc-url ${l1Rpc}`);
      if (vt.isUpgradeableProxy) {
        cmds.push(`cast storage ${vt.l1Token} ${EIP1967_ADMIN_SLOT} --rpc-url ${l1Rpc}`);
        if (vt.tokenOwner) {
          cmds.push(`cast call ${vt.l1Token} "owner()(address)" --rpc-url ${l1Rpc}`);
        }
      }
      if (l2Rpc && vt.l2RpcStatus === 'OK' && (vt.l2BypassesL1Council || vt.l2Overmint)) {
        cmds.push(`# [L2 ${vt.sym}] totalSupply / ProxyAdmin / Safe (read-only)`);
        cmds.push(`cast call ${vt.l2Token} "totalSupply()(uint256)" --rpc-url ${l2Rpc}`);
        if (vt.l2ProxyAdmin) {
          cmds.push(`cast storage ${vt.l2Token} ${EIP1967_ADMIN_SLOT} --rpc-url ${l2Rpc}`);
        }
        if (vt.l2ControlAddress) {
          cmds.push(`cast call ${vt.l2ControlAddress} "getThreshold()(uint256)" --rpc-url ${l2Rpc}`);
          cmds.push(`cast call ${vt.l2ControlAddress} "getOwners()(address[])" --rpc-url ${l2Rpc}`);
        }
      }
    }
  }
  if (c.oracle) {
    cmds.push(`cast call ${c.oracle} "FINALIZATION_PERIOD_SECONDS()(uint256)" --rpc-url ${l1Rpc}`);
    cmds.push(`cast call ${c.oracle} "PROPOSER()(address)" --rpc-url ${l1Rpc}`);
  }
  if (c.dgf) {
    cmds.push(`cast call ${c.dgf} "gameCount()(uint256)" --rpc-url ${l1Rpc}`);
  }
  if (c.ethLockbox && c.portal) {
    cmds.push(`cast balance ${c.ethLockbox} --ether --rpc-url ${l1Rpc}`);
    cmds.push(
      `cast call ${c.ethLockbox} "authorizedPortals(address)(bool)" ${c.portal} --rpc-url ${l1Rpc}`
    );
  }
  return cmds;
}

export async function runNoCheatFactsAudit(params: {
  l1RpcUrl: string;
  fallbackL1RpcUrl?: string;
  proxyMode: ProxyMode;
  pinnedBlockNumber?: number | null;
  activeInventoryReport?: BridgeInventoryReport | null;
  onProgress?: (msg: string) => void;
  signal?: AbortSignal;
}): Promise<NoCheatFactsReport> {
  const t0 = performance.now();
  const {
    l1RpcUrl,
    fallbackL1RpcUrl,
    proxyMode,
    pinnedBlockNumber,
    activeInventoryReport,
    onProgress,
    signal,
  } = params;

  const client = new SmartRpcClient({
    rpcUrl: l1RpcUrl,
    fallbackRpcUrls: fallbackL1RpcUrl ? [fallbackL1RpcUrl] : ['https://ethereum-rpc.publicnode.com'],
    proxyMode,
    signal,
  });

  onProgress?.('L1 最新ブロックを取得し、全10チェーンの L1 + L2 流出例外監査を開始中...');
  const latestHex = await client.call<Hex>('eth_blockNumber', []);
  const latestNum = Number(BigInt(latestHex));
  const l1Block =
    pinnedBlockNumber && pinnedBlockNumber > 0 && pinnedBlockNumber <= latestNum
      ? pinnedBlockNumber
      : latestNum;
  const blockTag = `0x${l1Block.toString(16)}`;

  const blockObj = await client
    .call<{ timestamp?: Hex }>('eth_getBlockByNumber', [blockTag, false])
    .catch(() => null);
  const l1BlockTimestamp = blockObj?.timestamp
    ? Number(BigInt(blockObj.timestamp))
    : Math.floor(Date.now() / 1000);

  const targets = BRIDGE_INVENTORY_TARGETS;

  // Kick off L2 cross-layer token audits in parallel with L1 audits!
  const specsByChain = new Map<number, Array<{ tokIdx: number; spec: CanonicalVaultTokenSpec }>>();
  CANONICAL_VAULT_TOKENS.forEach((spec, tokIdx) => {
    const arr = specsByChain.get(spec.chainId) ?? [];
    arr.push({ tokIdx, spec });
    specsByChain.set(spec.chainId, arr);
  });

  const l2AuditPromise = Promise.all(
    Array.from(specsByChain.entries()).map(([chainId, specs]) =>
      auditL2TokensForChain({ chainId, specs, proxyMode, signal })
    )
  ).then((maps) => {
    const merged = new Map<number, L2TokenAuditResult>();
    for (const m of maps) {
      for (const [k, v] of m.entries()) merged.set(k, v);
    }
    return merged;
  });

  // STEP 1: Resolve L1_SB impl, admin, version, L1_CDM for all 10 chains
  onProgress?.('全10チェーンの L1StandardBridge / ProxyAdmin / L1_CDM を照会中（並列で各L2トークンProxy・totalSupply監査実行中）...');
  const step1StorageReqs: Array<{ method: string; params: unknown[] }> = [];
  for (const t of targets) {
    step1StorageReqs.push({ method: 'eth_getStorageAt', params: [t.l1SbAddress, EIP1967_IMPL_SLOT, blockTag] });
    step1StorageReqs.push({ method: 'eth_getStorageAt', params: [t.l1SbAddress, EIP1967_ADMIN_SLOT, blockTag] });
  }
  const step1CallReqs: Array<{ target: Address; callData: Hex }> = [];
  for (const t of targets) {
    step1CallReqs.push({ target: t.l1SbAddress, callData: CALL_VERSION });
    step1CallReqs.push({ target: t.l1SbAddress, callData: CALL_MESSENGER_U });
    step1CallReqs.push({ target: t.l1SbAddress, callData: CALL_MESSENGER_L });
  }

  const [step1StorageRes, step1CallRes] = await Promise.all([
    client.batchCall<Hex>(step1StorageReqs),
    client.aggregateCalls(step1CallReqs, blockTag),
  ]);

  const baseInfo = targets.map((t, idx) => {
    const sbImpl = decodeStorageAddress(step1StorageRes[idx * 2]);
    const sbAdmin = decodeStorageAddress(step1StorageRes[idx * 2 + 1]);
    const cBase = idx * 3;
    const sbVer = step1CallRes[cBase]?.success
      ? decodeStringOrBytes32(step1CallRes[cBase].returnData, '') || null
      : null;
    const l1Cdm =
      (step1CallRes[cBase + 1]?.success ? decodeAddress(step1CallRes[cBase + 1].returnData) : null) ??
      (step1CallRes[cBase + 2]?.success ? decodeAddress(step1CallRes[cBase + 2].returnData) : null);
    return {
      target: t,
      sbImpl,
      sbAdmin,
      sbVer,
      l1Cdm: safeChecksum(l1Cdm),
    };
  });

  // STEP 2: Resolve Portal from L1_CDM
  const portalLookupCalls: Array<{ target: Address; callData: Hex }> = [];
  const portalLookupIdx: number[] = [];
  baseInfo.forEach((b, i) => {
    if (b.l1Cdm) {
      portalLookupIdx.push(i);
      portalLookupCalls.push({ target: b.l1Cdm, callData: CALL_PORTAL_U });
      portalLookupCalls.push({ target: b.l1Cdm, callData: CALL_PORTAL_L });
    }
  });
  const portalLookupRes = await client.aggregateCalls(portalLookupCalls, blockTag);
  const portals: Array<Address | null> = baseInfo.map(() => null);
  portalLookupIdx.forEach((chainIdx, k) => {
    const p =
      (portalLookupRes[k * 2]?.success ? decodeAddress(portalLookupRes[k * 2].returnData) : null) ??
      (portalLookupRes[k * 2 + 1]?.success ? decodeAddress(portalLookupRes[k * 2 + 1].returnData) : null);
    portals[chainIdx] = safeChecksum(p);
  });

  // STEP 3: Portal impl, admin, ETH balance, version, paused, guardian, superchainConfig, ethLockbox, DGF, respectedGameType, l2Oracle
  onProgress?.('Portal ポーズ状態・共有 ETHLockbox・Oracle / DGF・主要金庫トークン残高を一括照会中...');
  const portalStorageReqs: Array<{ method: string; params: unknown[] }> = [];
  const portalCallReqs: Array<{ target: Address; callData: Hex }> = [];
  const portalIdxMap: number[] = [];

  portals.forEach((p, i) => {
    if (!p) return;
    portalIdxMap.push(i);
    portalStorageReqs.push({ method: 'eth_getStorageAt', params: [p, EIP1967_IMPL_SLOT, blockTag] });
    portalStorageReqs.push({ method: 'eth_getStorageAt', params: [p, EIP1967_ADMIN_SLOT, blockTag] });
    portalStorageReqs.push({ method: 'eth_getBalance', params: [p, blockTag] });

    portalCallReqs.push({ target: p, callData: CALL_VERSION });
    portalCallReqs.push({ target: p, callData: CALL_PAUSED });
    portalCallReqs.push({ target: p, callData: CALL_GUARDIAN_L });
    portalCallReqs.push({ target: p, callData: CALL_GUARDIAN_U });
    portalCallReqs.push({ target: p, callData: CALL_SUPERCHAIN_CFG });
    portalCallReqs.push({ target: p, callData: CALL_ETH_LOCKBOX });
    portalCallReqs.push({ target: p, callData: CALL_DGF });
    portalCallReqs.push({ target: p, callData: CALL_RESPECTED_GT });
    portalCallReqs.push({ target: p, callData: CALL_L2_ORACLE });
  });

  const [portalStorageRes, portalCallRes] = await Promise.all([
    client.batchCall<Hex>(portalStorageReqs),
    client.aggregateCalls(portalCallReqs, blockTag),
  ]);

  interface PortalData {
    impl: Address | null;
    admin: Address | null;
    ethHex: Hex | null;
    version: string | null;
    paused: boolean | null;
    guardian: Address | null;
    superchainConfig: Address | null;
    ethLockbox: Address | null;
    dgf: Address | null;
    respectedGameType: number | null;
    l2Oracle: Address | null;
  }

  const portalDataByIdx: Array<PortalData | null> = baseInfo.map(() => null);
  portalIdxMap.forEach((chainIdx, k) => {
    const sBase = k * 3;
    const cBase = k * 9;
    const rgt = portalCallRes[cBase + 7]?.success
      ? decodeUint256(portalCallRes[cBase + 7].returnData)
      : null;
    portalDataByIdx[chainIdx] = {
      impl: decodeStorageAddress(portalStorageRes[sBase]),
      admin: decodeStorageAddress(portalStorageRes[sBase + 1]),
      ethHex: portalStorageRes[sBase + 2],
      version: portalCallRes[cBase]?.success
        ? decodeStringOrBytes32(portalCallRes[cBase].returnData, '') || null
        : null,
      paused: portalCallRes[cBase + 1]?.success ? decodeBool(portalCallRes[cBase + 1].returnData) : null,
      guardian: safeChecksum(
        (portalCallRes[cBase + 2]?.success ? decodeAddress(portalCallRes[cBase + 2].returnData) : null) ??
          (portalCallRes[cBase + 3]?.success ? decodeAddress(portalCallRes[cBase + 3].returnData) : null)
      ),
      superchainConfig: safeChecksum(
        portalCallRes[cBase + 4]?.success ? decodeAddress(portalCallRes[cBase + 4].returnData) : null
      ),
      ethLockbox: safeChecksum(
        portalCallRes[cBase + 5]?.success ? decodeAddress(portalCallRes[cBase + 5].returnData) : null
      ),
      dgf: safeChecksum(
        portalCallRes[cBase + 6]?.success ? decodeAddress(portalCallRes[cBase + 6].returnData) : null
      ),
      respectedGameType: rgt !== null ? Number(rgt) : null,
      l2Oracle: safeChecksum(
        portalCallRes[cBase + 8]?.success ? decodeAddress(portalCallRes[cBase + 8].returnData) : null
      ),
    };
  });

  // STEP 4: No-cheat depositTransaction probe from normal unprivileged EOA (0x...cAfe)
  const depositProbes = await Promise.all(
    portals.map(async (p): Promise<{ status: NoCheatChainFacts['depositCallStatus']; detail: string }> => {
      if (!p) return { status: 'NO_PORTAL', detail: 'Portal 未検出' };
      try {
        const res = await client.callRaw<Hex>('eth_call', [
          { from: NORMAL_EOA_PROBE, to: p, data: CALL_DEPOSIT_TX },
          blockTag,
        ]);
        if (!res.error) {
          return {
            status: 'OPEN',
            detail: `eth_call(from=${NORMAL_EOA_PROBE}) -> 0x (非リバート・入金受付可能)`,
          };
        }
        if (isEvmExecutionRevert(res.error)) {
          return {
            status: 'REVERT',
            detail: res.error.message || 'execution reverted',
          };
        }
        return {
          status: 'RPC_ERROR',
          detail: res.error.message || 'RPC error',
        };
      } catch (err) {
        return {
          status: 'RPC_ERROR',
          detail: err instanceof Error ? err.message : String(err),
        };
      }
    })
  );

  // STEP 5: SuperchainConfig, ETHLockbox, ProxyAdmin.owner, Oracle/DGF, Vault tokens deposits/balanceOf + EIP-1967 proxy slots
  const auxCalls: Array<{ target: Address; callData: Hex }> = [];
  const auxTags: Array<{ kind: string; chainIdx: number; extra?: Address; tokIdx?: number }> = [];

  const uniqueLockboxes = new Set<Address>();
  const uniqueAdmins = new Set<Address>();
  const uniqueCodeAddrs = new Set<Address>();
  const chainIdxById = new Map<number, number>(baseInfo.map((b, i) => [b.target.chainId, i]));

  baseInfo.forEach((b, i) => {
    const pd = portalDataByIdx[i];
    const p = portals[i];
    if (b.sbImpl) uniqueCodeAddrs.add(b.sbImpl);
    if (pd?.impl) uniqueCodeAddrs.add(pd.impl);
    if (b.sbAdmin) uniqueAdmins.add(b.sbAdmin);
    if (pd?.admin) uniqueAdmins.add(pd.admin);
    if (pd?.ethLockbox) {
      uniqueLockboxes.add(pd.ethLockbox);
      if (p) {
        auxTags.push({ kind: 'lockbox_auth', chainIdx: i });
        auxCalls.push({
          target: pd.ethLockbox,
          callData: encodeFunctionData({
            abi: noCheatAbi,
            functionName: 'authorizedPortals',
            args: [p],
          }),
        });
      }
    }
    if (pd?.superchainConfig) {
      auxTags.push({ kind: 'sc_paused', chainIdx: i });
      auxCalls.push({ target: pd.superchainConfig, callData: CALL_PAUSED });
      if (p) {
        auxTags.push({ kind: 'sc_paused_portal', chainIdx: i });
        auxCalls.push({
          target: pd.superchainConfig,
          callData: encodeFunctionData({
            abi: noCheatAbi,
            functionName: 'paused',
            args: [p],
          }),
        });
      }
    }
    if (pd?.dgf) {
      auxTags.push({ kind: 'dgf_count', chainIdx: i });
      auxCalls.push({ target: pd.dgf, callData: CALL_GAME_COUNT });
    } else if (pd?.l2Oracle) {
      auxTags.push({ kind: 'ora_blk', chainIdx: i });
      auxCalls.push({ target: pd.l2Oracle, callData: CALL_LATEST_BLK });
      auxTags.push({ kind: 'ora_idx', chainIdx: i });
      auxCalls.push({ target: pd.l2Oracle, callData: CALL_LATEST_IDX });
      auxTags.push({ kind: 'ora_fin', chainIdx: i });
      auxCalls.push({ target: pd.l2Oracle, callData: CALL_FIN_PERIOD });
      auxTags.push({ kind: 'ora_proposer', chainIdx: i });
      auxCalls.push({ target: pd.l2Oracle, callData: CALL_PROPOSER });
      auxTags.push({ kind: 'ora_challenger', chainIdx: i });
      auxCalls.push({ target: pd.l2Oracle, callData: CALL_CHALLENGER });
    }
  });

  // Vault token deposits(l1, l2) + extra mirrors + ERC20.balanceOf(l1Sb)
  CANONICAL_VAULT_TOKENS.forEach((vt, tokIdx) => {
    const ci = chainIdxById.get(vt.chainId);
    if (ci === undefined) return;
    const l1Sb = baseInfo[ci].target.l1SbAddress;
    auxTags.push({ kind: 'vt_dep', chainIdx: ci, tokIdx });
    auxCalls.push({
      target: l1Sb,
      callData: encodeFunctionData({
        abi: noCheatAbi,
        functionName: 'deposits',
        args: [vt.l1Token, vt.l2Token],
      }),
    });
    for (const mirror of vt.extraL2Mirrors ?? []) {
      auxTags.push({ kind: 'vt_extra_dep', chainIdx: ci, tokIdx, extra: mirror });
      auxCalls.push({
        target: l1Sb,
        callData: encodeFunctionData({
          abi: noCheatAbi,
          functionName: 'deposits',
          args: [vt.l1Token, mirror],
        }),
      });
    }
    auxTags.push({ kind: 'vt_bal', chainIdx: ci, tokIdx });
    auxCalls.push({
      target: vt.l1Token,
      callData: encodeFunctionData({
        abi: noCheatAbi,
        functionName: 'balanceOf',
        args: [l1Sb],
      }),
    });
  });

  const adminList = Array.from(uniqueAdmins);
  for (const adm of adminList) {
    auxTags.push({ kind: 'admin_owner', chainIdx: -1, extra: adm });
    auxCalls.push({ target: adm, callData: CALL_OWNER });
  }

  const uniqueVaultTokenAddrs = Array.from(
    new Set(CANONICAL_VAULT_TOKENS.map((t) => t.l1Token))
  );
  for (const tokAddr of uniqueVaultTokenAddrs) {
    auxTags.push({ kind: 'tok_owner', chainIdx: -1, extra: tokAddr });
    auxCalls.push({ target: tokAddr, callData: CALL_OWNER });
  }
  const tokenSlotReqs: Array<{ method: string; params: unknown[] }> = [];
  for (const tokAddr of uniqueVaultTokenAddrs) {
    tokenSlotReqs.push({ method: 'eth_getStorageAt', params: [tokAddr, EIP1967_IMPL_SLOT, blockTag] });
    tokenSlotReqs.push({ method: 'eth_getStorageAt', params: [tokAddr, EIP1967_ADMIN_SLOT, blockTag] });
  }

  const lockboxList = Array.from(uniqueLockboxes);
  const [auxRes, lockboxBalances, implCodeMap, tokenSlotRes] = await Promise.all([
    client.aggregateCalls(auxCalls, blockTag),
    client.batchCall<Hex>(
      lockboxList.map((lb) => ({ method: 'eth_getBalance', params: [lb, blockTag] }))
    ),
    client.batchGetCode(Array.from(uniqueCodeAddrs), blockTag),
    client.batchCall<Hex>(tokenSlotReqs),
  ]);

  const tokenProxyByAddr = new Map<string, { impl: Address | null; admin: Address | null }>();
  uniqueVaultTokenAddrs.forEach((tokAddr, idx) => {
    tokenProxyByAddr.set(tokAddr.toLowerCase(), {
      impl: decodeStorageAddress(tokenSlotRes[idx * 2]),
      admin: decodeStorageAddress(tokenSlotRes[idx * 2 + 1]),
    });
  });

  const lockboxEthByAddr = new Map<string, string | null>();
  lockboxList.forEach((lb, idx) => {
    lockboxEthByAddr.set(lb.toLowerCase(), formatEthFixed(lockboxBalances[idx], 2));
  });

  const adminOwnerByAdmin = new Map<string, Address | null>();
  const scPausedByIdx = new Map<number, boolean | null>();
  const lockboxAuthByIdx = new Map<number, boolean | null>();
  const dgfCountByIdx = new Map<number, number>();
  const vtDepByIdx = new Map<number, bigint>();
  const vtExtraDepSumByIdx = new Map<number, bigint>();
  const vtExtraActiveCntByIdx = new Map<number, number>();
  const vtBalByIdx = new Map<number, bigint>();
  const tokOwnerByAddr = new Map<string, Address | null>();
  const oraDataByIdx = new Map<
    number,
    {
      latestBlk: number | null;
      latestIdx: number | null;
      finSec: number | null;
      proposer: Address | null;
      challenger: Address | null;
    }
  >();

  auxTags.forEach((tag, idx) => {
    const r = auxRes[idx];
    if (tag.kind === 'admin_owner' && tag.extra) {
      const own = r?.success ? safeChecksum(decodeAddress(r.returnData)) : null;
      adminOwnerByAdmin.set(tag.extra.toLowerCase(), own);
    } else if (tag.kind === 'lockbox_auth') {
      lockboxAuthByIdx.set(tag.chainIdx, r?.success ? decodeBool(r.returnData) : null);
    } else if (tag.kind === 'sc_paused' || tag.kind === 'sc_paused_portal') {
      const val = r?.success ? decodeBool(r.returnData) : null;
      if (val !== null) {
        const prev = scPausedByIdx.get(tag.chainIdx) ?? false;
        scPausedByIdx.set(tag.chainIdx, prev || val);
      }
    } else if (tag.kind === 'dgf_count') {
      const cnt = r?.success ? decodeUint256(r.returnData) : null;
      if (cnt !== null) dgfCountByIdx.set(tag.chainIdx, Number(cnt));
    } else if (tag.kind === 'vt_dep' && tag.tokIdx !== undefined) {
      const v = r?.success ? decodeUint256(r.returnData) : null;
      if (v !== null) vtDepByIdx.set(tag.tokIdx, v);
    } else if (tag.kind === 'vt_extra_dep' && tag.tokIdx !== undefined) {
      const v = r?.success ? decodeUint256(r.returnData) : null;
      if (v !== null && v > 0n) {
        vtExtraDepSumByIdx.set(tag.tokIdx, (vtExtraDepSumByIdx.get(tag.tokIdx) ?? 0n) + v);
        vtExtraActiveCntByIdx.set(tag.tokIdx, (vtExtraActiveCntByIdx.get(tag.tokIdx) ?? 0) + 1);
      }
    } else if (tag.kind === 'vt_bal' && tag.tokIdx !== undefined) {
      const v = r?.success ? decodeUint256(r.returnData) : null;
      if (v !== null) vtBalByIdx.set(tag.tokIdx, v);
    } else if (tag.kind === 'tok_owner' && tag.extra) {
      const own = r?.success ? safeChecksum(decodeAddress(r.returnData)) : null;
      tokOwnerByAddr.set(tag.extra.toLowerCase(), own);
    } else if (tag.kind.startsWith('ora_')) {
      const entry = oraDataByIdx.get(tag.chainIdx) ?? {
        latestBlk: null,
        latestIdx: null,
        finSec: null,
        proposer: null,
        challenger: null,
      };
      if (tag.kind === 'ora_blk') {
        const v = r?.success ? decodeUint256(r.returnData) : null;
        entry.latestBlk = v !== null ? Number(v) : null;
      } else if (tag.kind === 'ora_idx') {
        const v = r?.success ? decodeUint256(r.returnData) : null;
        entry.latestIdx = v !== null ? Number(v) : null;
      } else if (tag.kind === 'ora_fin') {
        const v = r?.success ? decodeUint256(r.returnData) : null;
        entry.finSec = v !== null ? Number(v) : null;
      } else if (tag.kind === 'ora_proposer') {
        entry.proposer = r?.success ? safeChecksum(decodeAddress(r.returnData)) : null;
      } else if (tag.kind === 'ora_challenger') {
        entry.challenger = r?.success ? safeChecksum(decodeAddress(r.returnData)) : null;
      }
      oraDataByIdx.set(tag.chainIdx, entry);
    }
  });

  // STEP 6: Second-level live calls: DGF/Oracle latest, Safe threshold+owners, Timelock delay, Blast YieldManagers, Token ProxyAdmin.owner() & token.owner()
  onProgress?.('L1/L2 Gnosis Safe・Timelock・外部トークン ProxyAdmin・Blast 固有金庫を解体中...');
  const uniqueOwners = Array.from(
    new Set(
      Array.from(adminOwnerByAdmin.values()).filter((a): a is Address => Boolean(a))
    )
  );
  const uniqueTokenProxyAdmins = Array.from(
    new Set(
      Array.from(tokenProxyByAddr.values())
        .map((x) => x.admin)
        .filter((a): a is Address => Boolean(a))
    )
  );

  const deepCalls: Array<{ target: Address; callData: Hex }> = [];
  const deepTags: Array<{ kind: string; chainIdx: number; addr?: Address }> = [];

  baseInfo.forEach((_, i) => {
    const pd = portalDataByIdx[i];
    if (pd?.dgf) {
      const cnt = dgfCountByIdx.get(i);
      if (cnt && cnt > 0) {
        deepTags.push({ kind: 'dgf_latest', chainIdx: i });
        deepCalls.push({
          target: pd.dgf,
          callData: encodeFunctionData({
            abi: noCheatAbi,
            functionName: 'gameAtIndex',
            args: [BigInt(cnt - 1)],
          }),
        });
      }
    } else if (pd?.l2Oracle) {
      const o = oraDataByIdx.get(i);
      if (o?.latestIdx !== null && o?.latestIdx !== undefined) {
        deepTags.push({ kind: 'ora_latest', chainIdx: i });
        deepCalls.push({
          target: pd.l2Oracle,
          callData: encodeFunctionData({
            abi: noCheatAbi,
            functionName: 'getL2Output',
            args: [BigInt(o.latestIdx)],
          }),
        });
      }
    }
  });

  for (const own of uniqueOwners) {
    deepTags.push({ kind: 'safe_thresh', chainIdx: -1, addr: own });
    deepCalls.push({ target: own, callData: CALL_SAFE_THRESHOLD });
    deepTags.push({ kind: 'safe_owners', chainIdx: -1, addr: own });
    deepCalls.push({ target: own, callData: CALL_SAFE_OWNERS });
    deepTags.push({ kind: 'tl_delay', chainIdx: -1, addr: own });
    deepCalls.push({ target: own, callData: CALL_TIMELOCK_DELAY });
  }

  for (const tpa of uniqueTokenProxyAdmins) {
    deepTags.push({ kind: 'tpa_owner', chainIdx: -1, addr: tpa });
    deepCalls.push({ target: tpa, callData: CALL_OWNER });
    deepTags.push({ kind: 'tpa_delay', chainIdx: -1, addr: tpa });
    deepCalls.push({ target: tpa, callData: CALL_TIMELOCK_DELAY });
  }

  const blastExtraList: Array<{ label: string; addr: Address }> = [
    { label: 'Blast LaunchBridge', addr: BLAST_EXTRA_L1_CONTRACTS.LAUNCH_BRIDGE },
    { label: 'Blast ETHYieldManager', addr: BLAST_EXTRA_L1_CONTRACTS.ETH_YIELD_MANAGER },
    { label: 'Blast USDYieldManager', addr: BLAST_EXTRA_L1_CONTRACTS.USD_YIELD_MANAGER },
  ];
  for (const bx of blastExtraList) {
    deepTags.push({ kind: 'bx_owner', chainIdx: -1, addr: bx.addr });
    deepCalls.push({ target: bx.addr, callData: CALL_OWNER });
    deepTags.push({ kind: 'bx_ins', chainIdx: -1, addr: bx.addr });
    deepCalls.push({ target: bx.addr, callData: CALL_INSURANCE });
    for (const tok of Object.values(L1_TOKENS_CHECK)) {
      deepTags.push({ kind: `bx_tok_${tok.sym}`, chainIdx: -1, addr: bx.addr });
      deepCalls.push({
        target: tok.addr,
        callData: encodeFunctionData({
          abi: noCheatAbi,
          functionName: 'balanceOf',
          args: [bx.addr],
        }),
      });
    }
  }

  const proposerAddrs = Array.from(
    new Set(
      Array.from(oraDataByIdx.values())
        .map((o) => o.proposer)
        .filter((a): a is Address => Boolean(a))
    )
  );
  const balAndSlotReqs: Array<{ method: string; params: unknown[] }> = [
    ...proposerAddrs.map((p) => ({ method: 'eth_getBalance', params: [p, blockTag] })),
    ...blastExtraList.map((bx) => ({ method: 'eth_getBalance', params: [bx.addr, blockTag] })),
    ...blastExtraList.map((bx) => ({
      method: 'eth_getStorageAt',
      params: [bx.addr, EIP1967_ADMIN_SLOT, blockTag],
    })),
  ];

  const [deepRes, ownerCodeMap, proposerCodeMap, balAndSlotRes] = await Promise.all([
    client.aggregateCalls(deepCalls, blockTag),
    client.batchGetCode(uniqueOwners, blockTag),
    client.batchGetCode(proposerAddrs, blockTag),
    client.batchCall<Hex>(balAndSlotReqs),
  ]);

  const proposerEthByAddr = new Map<string, string | null>();
  proposerAddrs.forEach((p, idx) => {
    proposerEthByAddr.set(p.toLowerCase(), formatEthFixed(balAndSlotRes[idx], 4));
  });

  const bxEthByAddr = new Map<string, string>();
  const bxAdminByAddr = new Map<string, Address | null>();
  blastExtraList.forEach((bx, idx) => {
    const ethHex = balAndSlotRes[proposerAddrs.length + idx];
    bxEthByAddr.set(bx.addr.toLowerCase(), formatEthFixed(ethHex, 2) ?? '0.00');
    const admWord = balAndSlotRes[proposerAddrs.length + blastExtraList.length + idx];
    bxAdminByAddr.set(bx.addr.toLowerCase(), decodeStorageAddress(admWord));
  });

  const dgfLatestByIdx = new Map<number, { gameType: number; timestamp: number; proxy: Address }>();
  const oraLatestByIdx = new Map<number, { timestamp: number; l2BlockNumber: number }>();
  const safeThreshByOwner = new Map<string, number>();
  const safeOwnersByOwner = new Map<string, Address[]>();
  const tlDelayByOwner = new Map<string, number>();
  const bxOwnerByAddr = new Map<string, Address | null>();
  const bxTokensByAddr = new Map<string, Array<{ sym: string; formatted: string; raw: string }>>();
  const tpaOwnerByAdmin = new Map<string, Address | null>();
  const tpaDelayByAdmin = new Map<string, number>();

  deepTags.forEach((tag, idx) => {
    const r = deepRes[idx];
    if (tag.kind === 'dgf_latest' && r?.success) {
      const dec = decodeGameAtIndex(r.returnData);
      if (dec) dgfLatestByIdx.set(tag.chainIdx, dec);
    } else if (tag.kind === 'ora_latest' && r?.success) {
      const dec = decodeL2Output(r.returnData);
      if (dec) oraLatestByIdx.set(tag.chainIdx, dec);
    } else if (tag.kind === 'safe_thresh' && tag.addr && r?.success) {
      const v = decodeUint256(r.returnData);
      if (v !== null && v > 0n && v < 100n) safeThreshByOwner.set(tag.addr.toLowerCase(), Number(v));
    } else if (tag.kind === 'safe_owners' && tag.addr && r?.success) {
      const arr = decodeAddressArray(r.returnData);
      if (arr.length > 0) safeOwnersByOwner.set(tag.addr.toLowerCase(), arr);
    } else if (tag.kind === 'tl_delay' && tag.addr && r?.success) {
      const v = decodeUint256(r.returnData);
      if (v !== null) tlDelayByOwner.set(tag.addr.toLowerCase(), Number(v));
    } else if (tag.kind === 'tpa_owner' && tag.addr && r?.success) {
      tpaOwnerByAdmin.set(tag.addr.toLowerCase(), safeChecksum(decodeAddress(r.returnData)));
    } else if (tag.kind === 'tpa_delay' && tag.addr && r?.success) {
      const v = decodeUint256(r.returnData);
      if (v !== null) tpaDelayByAdmin.set(tag.addr.toLowerCase(), Number(v));
    } else if (tag.kind === 'bx_owner' && tag.addr && r?.success) {
      bxOwnerByAddr.set(tag.addr.toLowerCase(), safeChecksum(decodeAddress(r.returnData)));
    } else if (tag.kind.startsWith('bx_tok_') && tag.addr && r?.success) {
      const sym = tag.kind.replace('bx_tok_', '');
      const tokMeta = Object.values(L1_TOKENS_CHECK).find((x) => x.sym === sym);
      const raw = decodeUint256(r.returnData);
      if (tokMeta && raw !== null && raw > 0n) {
        const list = bxTokensByAddr.get(tag.addr.toLowerCase()) ?? [];
        const num = Number(formatUnits(raw, tokMeta.dec));
        list.push({
          sym,
          formatted: Number.isFinite(num)
            ? num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
            : formatUnits(raw, tokMeta.dec),
          raw: raw.toString(),
        });
        bxTokensByAddr.set(tag.addr.toLowerCase(), list);
      }
    }
  });

  // STEP 7: 1-level recursive inspection of Safe child owners, Blast LaunchBridge.owner, Token ProxyAdmin.owner(), and L1 token.owner()
  const extraInspectAddrs = new Set<Address>();
  for (const owners of safeOwnersByOwner.values()) {
    for (const o of owners) {
      if (!BURN_ADDRESSES.has(o.toLowerCase())) {
        extraInspectAddrs.add(o);
      }
    }
  }
  for (const bxOwn of bxOwnerByAddr.values()) {
    if (bxOwn && !ownerCodeMap.has(bxOwn.toLowerCase())) {
      extraInspectAddrs.add(bxOwn);
    }
  }
  for (const tpaOwn of tpaOwnerByAdmin.values()) {
    if (tpaOwn) extraInspectAddrs.add(tpaOwn);
  }
  for (const tokOwn of tokOwnerByAddr.values()) {
    if (tokOwn) extraInspectAddrs.add(tokOwn);
  }

  const nestedList = Array.from(extraInspectAddrs);
  const nestedCalls: Array<{ target: Address; callData: Hex }> = [];
  const nestedTags: Array<{ kind: string; addr: Address }> = [];
  for (const addr of nestedList) {
    nestedTags.push({ kind: 'n_thresh', addr });
    nestedCalls.push({ target: addr, callData: CALL_SAFE_THRESHOLD });
    nestedTags.push({ kind: 'n_owners', addr });
    nestedCalls.push({ target: addr, callData: CALL_SAFE_OWNERS });
    nestedTags.push({ kind: 'n_delay', addr });
    nestedCalls.push({ target: addr, callData: CALL_TIMELOCK_DELAY });
  }

  const [nestedRes, nestedCodeMap, l2AuditMap] = await Promise.all([
    nestedCalls.length > 0 ? client.aggregateCalls(nestedCalls, blockTag) : Promise.resolve([]),
    nestedList.length > 0 ? client.batchGetCode(nestedList, blockTag) : Promise.resolve(new Map<string, Hex>()),
    l2AuditPromise,
  ]);

  const nestedThreshMap = new Map<string, number>();
  const nestedOwnersMap = new Map<string, Address[]>();
  const nestedDelayMap = new Map<string, number>();

  nestedTags.forEach((tag, idx) => {
    const r = nestedRes[idx];
    if (!r?.success) return;
    const low = tag.addr.toLowerCase();
    if (tag.kind === 'n_thresh') {
      const v = decodeUint256(r.returnData);
      if (v !== null && v > 0n && v < 100n) nestedThreshMap.set(low, Number(v));
    } else if (tag.kind === 'n_owners') {
      const arr = decodeAddressArray(r.returnData);
      if (arr.length > 0) nestedOwnersMap.set(low, arr);
    } else if (tag.kind === 'n_delay') {
      const v = decodeUint256(r.returnData);
      if (v !== null) nestedDelayMap.set(low, Number(v));
    }
  });

  const buildGovEntity = (addr: Address | null): GovernanceEntityFacts | null => {
    if (!addr) return null;
    const low = addr.toLowerCase();
    const code = ownerCodeMap.get(low) ?? nestedCodeMap.get(low) ?? '0x';
    const codeSizeBytes = code.length > 2 ? (code.length - 2) / 2 : 0;
    const threshold = safeThreshByOwner.get(low) ?? nestedThreshMap.get(low) ?? null;
    const owners = safeOwnersByOwner.get(low) ?? nestedOwnersMap.get(low) ?? [];
    const tlDelay = tlDelayByOwner.get(low) ?? nestedDelayMap.get(low) ?? null;
    let kind: GovernanceEntityFacts['kind'] = 'CONTRACT';
    if (codeSizeBytes === 0) kind = 'EOA';
    else if (threshold !== null && owners.length > 0) kind = 'GNOSIS_SAFE';
    else if (tlDelay !== null) kind = 'TIMELOCK';

    const burnCount = owners.filter((o) => BURN_ADDRESSES.has(o.toLowerCase())).length;
    const containsBurnAddress = burnCount > 0;
    const isBrickedByBurn =
      kind === 'GNOSIS_SAFE' &&
      containsBurnAddress &&
      threshold !== null &&
      owners.length - burnCount < threshold;

    const nestedChildren: GovernanceChildEntity[] = owners.map((o) => {
      const oLow = o.toLowerCase();
      if (BURN_ADDRESSES.has(oLow)) {
        return {
          address: o,
          codeSizeBytes: 0,
          kind: 'BURN_ADDRESS',
          safeThreshold: null,
          safeOwnersCount: null,
          timelockMinDelaySec: null,
        };
      }
      const cCode = nestedCodeMap.get(oLow) ?? ownerCodeMap.get(oLow) ?? '0x';
      const cSize = cCode.length > 2 ? (cCode.length - 2) / 2 : 0;
      const cThr = nestedThreshMap.get(oLow) ?? safeThreshByOwner.get(oLow) ?? null;
      const cOwn = nestedOwnersMap.get(oLow) ?? safeOwnersByOwner.get(oLow) ?? [];
      const cDel = nestedDelayMap.get(oLow) ?? tlDelayByOwner.get(oLow) ?? null;
      let cKind: GovernanceChildEntity['kind'] = 'CONTRACT';
      if (cSize === 0) cKind = 'EOA';
      else if (cThr !== null && cOwn.length > 0) cKind = 'GNOSIS_SAFE';
      else if (cDel !== null) cKind = 'TIMELOCK';
      return {
        address: o,
        codeSizeBytes: cSize,
        kind: cKind,
        safeThreshold: cThr,
        safeOwnersCount: cOwn.length > 0 ? cOwn.length : null,
        timelockMinDelaySec: cDel,
      };
    });

    return {
      address: addr,
      codeSizeBytes,
      kind,
      safeThreshold: threshold,
      safeOwnersCount: owners.length > 0 ? owners.length : null,
      safeOwners: owners,
      timelockMinDelaySec: tlDelay,
      containsBurnAddress,
      isBrickedByBurn,
      nestedChildren,
    };
  };

  // Build sharing maps across all 10 chains
  const lockboxChainsMap = new Map<string, string[]>();
  const adminOwnerChainsMap = new Map<string, string[]>();
  const scCfgChainsMap = new Map<string, string[]>();

  baseInfo.forEach((b, i) => {
    const pd = portalDataByIdx[i];
    const name = b.target.name;
    if (pd?.ethLockbox) {
      const k = pd.ethLockbox.toLowerCase();
      lockboxChainsMap.set(k, [...(lockboxChainsMap.get(k) ?? []), name]);
    }
    const pOwner = pd?.admin ? adminOwnerByAdmin.get(pd.admin.toLowerCase()) ?? null : null;
    const sOwner = b.sbAdmin ? adminOwnerByAdmin.get(b.sbAdmin.toLowerCase()) ?? null : null;
    const effOwner = pOwner ?? sOwner;
    if (effOwner) {
      const k = effOwner.toLowerCase();
      adminOwnerChainsMap.set(k, [...(adminOwnerChainsMap.get(k) ?? []), name]);
    }
    if (pd?.superchainConfig) {
      const k = pd.superchainConfig.toLowerCase();
      scCfgChainsMap.set(k, [...(scCfgChainsMap.get(k) ?? []), name]);
    }
  });

  // Assemble per-chain facts
  const chains: NoCheatChainFacts[] = baseInfo.map((b, i) => {
    const pd = portalDataByIdx[i];
    const p = portals[i];
    const scPaused = scPausedByIdx.get(i) ?? null;
    const effectivePaused =
      pd?.paused !== null && pd?.paused !== undefined
        ? Boolean(pd.paused || scPaused)
        : scPaused;

    const pOwnerAddr = pd?.admin ? adminOwnerByAdmin.get(pd.admin.toLowerCase()) ?? null : null;
    const sOwnerAddr = b.sbAdmin ? adminOwnerByAdmin.get(b.sbAdmin.toLowerCase()) ?? null : null;
    const effOwnerAddr = pOwnerAddr ?? sOwnerAddr;

    let oracle: OracleLivenessFacts = {
      architecture: 'UNKNOWN',
      oracleOrDgfAddress: null,
      respectedGameType: pd?.respectedGameType ?? null,
      latestIndex: null,
      latestL2Block: null,
      latestTimestamp: null,
      ageHours: null,
      finalizationPeriodSec: null,
      proposer: null,
      proposerCodeSizeBytes: null,
      proposerEthBalance: null,
      challenger: null,
    };

    if (pd?.dgf) {
      const cnt = dgfCountByIdx.get(i) ?? null;
      const latest = dgfLatestByIdx.get(i);
      const ts = latest?.timestamp ?? null;
      oracle = {
        architecture: 'FAULT_PROOF',
        oracleOrDgfAddress: pd.dgf,
        respectedGameType: pd.respectedGameType,
        latestIndex: cnt !== null ? cnt - 1 : null,
        latestL2Block: null,
        latestTimestamp: ts,
        ageHours: ts !== null ? Math.max(0, Number(((l1BlockTimestamp - ts) / 3600).toFixed(2))) : null,
        finalizationPeriodSec: null,
        proposer: null,
        proposerCodeSizeBytes: null,
        proposerEthBalance: null,
        challenger: null,
      };
    } else if (pd?.l2Oracle) {
      const o = oraDataByIdx.get(i);
      const latest = oraLatestByIdx.get(i);
      const ts = latest?.timestamp ?? null;
      const pCode = o?.proposer ? proposerCodeMap.get(o.proposer.toLowerCase()) ?? '0x' : null;
      const pCodeSize = pCode !== null ? (pCode.length > 2 ? (pCode.length - 2) / 2 : 0) : null;
      oracle = {
        architecture: 'LEGACY_ORACLE',
        oracleOrDgfAddress: pd.l2Oracle,
        respectedGameType: null,
        latestIndex: o?.latestIdx ?? null,
        latestL2Block: latest?.l2BlockNumber ?? o?.latestBlk ?? null,
        latestTimestamp: ts,
        ageHours: ts !== null ? Math.max(0, Number(((l1BlockTimestamp - ts) / 3600).toFixed(2))) : null,
        finalizationPeriodSec: o?.finSec ?? null,
        proposer: o?.proposer ?? null,
        proposerCodeSizeBytes: pCodeSize,
        proposerEthBalance: o?.proposer ? proposerEthByAddr.get(o.proposer.toLowerCase()) ?? null : null,
        challenger: o?.challenger ?? null,
      };
    }

    // Build L1 + L2 vault token drain checks for this chain
    const vaultTokens: VaultTokenDrainCheck[] = [];
    CANONICAL_VAULT_TOKENS.forEach((vt, tokIdx) => {
      if (vt.chainId !== b.target.chainId) return;
      const dep = vtDepByIdx.get(tokIdx);
      const bal = vtBalByIdx.get(tokIdx);
      const l2Info = l2AuditMap.get(tokIdx);
      if (dep === undefined || bal === undefined) return;
      const extraDep = vtExtraDepSumByIdx.get(tokIdx) ?? 0n;
      const extraActiveCnt = vtExtraActiveCntByIdx.get(tokIdx) ?? 0;
      const totalDepAll = dep + extraDep;
      const l2Sup = l2Info?.totalSupply ?? null;
      if (totalDepAll === 0n && bal === 0n && (l2Sup === null || l2Sup === 0n)) return;

      const status: VaultTokenDrainCheck['status'] =
        bal < totalDepAll ? 'DEFICIT' : bal > totalDepAll ? 'SURPLUS' : 'EXACT';
      const deficitFormatted =
        bal < totalDepAll ? `-${formatTokenAmount(totalDepAll - bal, vt.decimals)}` : null;

      const proxyMeta = tokenProxyByAddr.get(vt.l1Token.toLowerCase());
      const proxyImpl = proxyMeta?.impl ?? null;
      const proxyAdmin = proxyMeta?.admin ?? null;
      const proxyAdminOwner = proxyAdmin ? tpaOwnerByAdmin.get(proxyAdmin.toLowerCase()) ?? null : null;
      const proxyAdminOwnerMinDelaySec = proxyAdminOwner
        ? nestedDelayMap.get(proxyAdminOwner.toLowerCase()) ??
          tlDelayByOwner.get(proxyAdminOwner.toLowerCase()) ??
          null
        : proxyAdmin
          ? tpaDelayByAdmin.get(proxyAdmin.toLowerCase()) ?? null
          : null;

      const tokOwnAddr = tokOwnerByAddr.get(vt.l1Token.toLowerCase()) ?? null;
      const tokOwnEnt = buildGovEntity(tokOwnAddr);
      const tokenOwnerGovLabel = tokOwnEnt
        ? `${formatGovInline(tokOwnEnt)} (${formatSecShort(tokOwnEnt.timelockMinDelaySec)})`
        : null;

      const l2IsUpgradeableProxy = Boolean(l2Info?.proxyImpl || l2Info?.proxyAdmin);
      const l2HasExternalControl = l2IsUpgradeableProxy || Boolean(l2Info?.tokenOwner);
      const l1BackingMax = bal > totalDepAll ? bal : totalDepAll;
      const l2Overmint =
        l2Info?.rpcStatus === 'OK' &&
        l2Sup !== null &&
        l2Sup > 0n &&
        l2Sup > l1BackingMax &&
        (totalDepAll > 0n || bal > 0n);

      const minMeaningfulRaw = 10n ** BigInt(Math.max(0, vt.decimals - 2)); // >= 0.01 token
      const l2BypassesL1Council =
        l2Info?.rpcStatus === 'OK' &&
        l2HasExternalControl &&
        (l1BackingMax >= minMeaningfulRaw || (l2Sup !== null && l2Sup >= minMeaningfulRaw));

      vaultTokens.push({
        sym: vt.sym,
        l1Token: vt.l1Token,
        l2Token: vt.l2Token,
        decimals: vt.decimals,
        depositsRaw: dep.toString(),
        depositsFormatted: formatTokenAmount(dep, vt.decimals),
        extraMirrorsActiveCount: extraActiveCnt,
        totalDepositsAllMirrorsRaw: totalDepAll.toString(),
        totalDepositsAllMirrorsFormatted: formatTokenAmount(totalDepAll, vt.decimals),
        balanceRaw: bal.toString(),
        balanceFormatted: formatTokenAmount(bal, vt.decimals),
        deficitFormatted,
        status,
        isUpgradeableProxy: Boolean(proxyImpl || proxyAdmin),
        proxyImpl,
        proxyAdmin,
        proxyAdminOwner,
        proxyAdminOwnerMinDelaySec,
        tokenOwner: tokOwnAddr,
        tokenOwnerGovLabel,
        l2RpcStatus: l2Info?.rpcStatus ?? 'SKIPPED',
        l2RpcUrlUsed: l2Info?.rpcUrlUsed ?? null,
        l2TotalSupplyRaw: l2Sup !== null ? l2Sup.toString() : null,
        l2TotalSupplyFormatted: l2Sup !== null ? formatTokenAmount(l2Sup, vt.decimals) : null,
        l2Overmint,
        l2IsUpgradeableProxy,
        l2ProxyImpl: l2Info?.proxyImpl ?? null,
        l2ProxyAdmin: l2Info?.proxyAdmin ?? null,
        l2TokenOwner: l2Info?.tokenOwner ?? null,
        l2ControlAddress: l2Info?.controlAddress ?? null,
        l2ControlLabel: l2Info?.controlLabel ?? null,
        l2ControlMinDelaySec: l2Info?.controlMinDelaySec ?? null,
        l2BypassesL1Council,
      });
    });

    const extraVaults: ExtraVaultBalance[] = [];
    if (b.target.chainId === 81457) {
      for (const bx of blastExtraList) {
        const low = bx.addr.toLowerCase();
        const adm = bxAdminByAddr.get(low) ?? null;
        const own =
          (adm ? adminOwnerByAdmin.get(adm.toLowerCase()) : undefined) ??
          bxOwnerByAddr.get(low) ??
          null;
        extraVaults.push({
          label: bx.label,
          address: bx.addr,
          admin: adm,
          owner: own,
          ownerEntity: buildGovEntity(own),
          ethFormatted: bxEthByAddr.get(low) ?? '0.00',
          tokens: bxTokensByAddr.get(low) ?? [],
        });
      }
    }

    const lbShared = pd?.ethLockbox
      ? (lockboxChainsMap.get(pd.ethLockbox.toLowerCase()) ?? []).filter((n) => n !== b.target.name)
      : [];
    const admShared = effOwnerAddr
      ? (adminOwnerChainsMap.get(effOwnerAddr.toLowerCase()) ?? []).filter((n) => n !== b.target.name)
      : [];
    const scShared = pd?.superchainConfig
      ? (scCfgChainsMap.get(pd.superchainConfig.toLowerCase()) ?? []).filter((n) => n !== b.target.name)
      : [];

    return {
      chainId: b.target.chainId,
      chainName: b.target.name,
      explorerUrl: b.target.explorerUrl,
      l1StandardBridge: b.target.l1SbAddress,
      l1StandardBridgeImpl: b.sbImpl,
      l1StandardBridgeAdmin: b.sbAdmin,
      l1StandardBridgeVersion: b.sbVer,
      l1Cdm: b.l1Cdm,
      portal: p,
      portalImpl: pd?.impl ?? null,
      portalAdmin: pd?.admin ?? null,
      portalVersion: pd?.version ?? null,
      superchainConfig: pd?.superchainConfig ?? null,
      guardian: pd?.guardian ?? null,
      portalPaused: pd?.paused ?? null,
      superchainPaused: scPaused,
      effectivePaused,
      depositCallStatus: depositProbes[i].status,
      depositCallDetail: depositProbes[i].detail,
      oracle,
      portalAdminOwner: buildGovEntity(pOwnerAddr),
      sbAdminOwner: buildGovEntity(sOwnerAddr),
      portalEthFormatted: formatEthFixed(pd?.ethHex, 2),
      ethLockbox: pd?.ethLockbox ?? null,
      ethLockboxEthFormatted: pd?.ethLockbox
        ? lockboxEthByAddr.get(pd.ethLockbox.toLowerCase()) ?? null
        : null,
      ethLockboxAuthorized: lockboxAuthByIdx.get(i) ?? null,
      ethLockboxSharedWith: lbShared,
      sharedAdminWith: admShared,
      sharedSuperchainConfigWith: scShared,
      portalBytecodeHas7702: pd?.impl ? bytecodeHas7702Prefix(implCodeMap.get(pd.impl.toLowerCase())) : null,
      l1SbBytecodeHas7702: b.sbImpl ? bytecodeHas7702Prefix(implCodeMap.get(b.sbImpl.toLowerCase())) : null,
      vaultTokens,
      extraVaults,
      castCommands: buildChainCastCommands({
        chainId: b.target.chainId,
        chainName: b.target.name,
        portal: p,
        l1Sb: b.target.l1SbAddress,
        portalAdmin: pd?.admin ?? b.sbAdmin,
        portalAdminOwner: effOwnerAddr,
        oracle: pd?.l2Oracle ?? null,
        dgf: pd?.dgf ?? null,
        ethLockbox: pd?.ethLockbox ?? null,
        vaultTokens,
      }),
    };
  });

  // Live Deep Protocol Audit (strictly read-only, zero cheats):
  // (1) Silent L1StandardBridge Proxy check (L1ChugSplashProxy emits ZERO EIP-1967 Upgraded events during atomic swaps)
  // (2) AggregateVerifier (gt=621) live TEE-only vs ZK proof sampling + TEE_PROVER_REGISTRY EOA manager()
  const UPGRADED_TOPIC_HEX = 'bc7cd75a20ee27fd9adebab32041f755214dbc6bffa90cc0225b39da2e5c2d3b';
  const sbProxyAddrs = chains.map((c) => c.l1StandardBridge);
  const sbProxyCodeMap = await client.batchGetCode(sbProxyAddrs, blockTag).catch(() => new Map<string, Hex>());

  const anomalies: NoCheatAnomaly[] = [];
  const reportedSharedLockboxes = new Set<string>();
  const pectra7702Chains: string[] = [];

  for (const c of chains) {
    // Check silent L1ChugSplashProxy (missing EIP-1967 Upgraded topic)
    const sbProxyCode = sbProxyCodeMap.get(c.l1StandardBridge.toLowerCase());
    const hasDeficit = c.vaultTokens.some((vt) => vt.status === 'DEFICIT');
    if (sbProxyCode && sbProxyCode.length > 2 && !sbProxyCode.toLowerCase().includes(UPGRADED_TOPIC_HEX) && hasDeficit) {
      anomalies.push({
        severity: 'CRITICAL',
        riskCategory: 'DRAIN',
        ruleId: 'DRAIN_SILENT_CHUGSPLASH_DEFICIT',
        chainId: c.chainId,
        chainName: c.chainName,
        title: 'L1ChugSplashProxy による無イベント実装差替（Upgradedログ欠如）＋実残高欠損',
        factSummary: `${c.chainName} の L1StandardBridge Proxy (${c.l1StandardBridge}) バイトコードには標準 EIP-1967 Upgraded イベントが含まれず、ProxyAdmin 経由で Multicall3 等へ一時差替→資産抜取→復帰しても Upgraded 監視に一切引っ掛からない構造（実残高欠損 DEFICIT 併発中）。`,
        evidence: `L1_SB_Proxy=${c.l1StandardBridge} | code=${(sbProxyCode.length - 2) / 2}B | hasEip1967UpgradedTopic=false`,
      });
    }

    // Check AggregateVerifier (gt=621, e.g. Base) live proof-system state
    if (c.portal && c.oracle.architecture === 'FAULT_PROOF' && c.oracle.oracleOrDgfAddress && c.oracle.respectedGameType === 621) {
      try {
        const dgf = c.oracle.oracleOrDgfAddress;
        const [finDelayRes, implRes] = await client.aggregateCalls(
          [
            { target: c.portal, callData: encodeFunctionData({ abi: noCheatAbi, functionName: 'disputeGameFinalityDelaySeconds' }) },
            { target: dgf, callData: encodeFunctionData({ abi: noCheatAbi, functionName: 'gameImpls', args: [621] }) },
          ],
          blockTag
        );
        const finDelay = finDelayRes?.success ? decodeUint256(finDelayRes.returnData) : null;
        const aggImpl = implRes?.success ? safeChecksum(decodeAddress(implRes.returnData)) : null;
        if (aggImpl) {
          const [ptRes, teeVRes] = await client.aggregateCalls(
            [
              { target: aggImpl, callData: encodeFunctionData({ abi: noCheatAbi, functionName: 'PROOF_THRESHOLD' }) },
              { target: aggImpl, callData: encodeFunctionData({ abi: noCheatAbi, functionName: 'TEE_VERIFIER' }) },
            ],
            blockTag
          );
          const proofThreshold = ptRes?.success ? decodeUint256(ptRes.returnData) : null;
          const teeVerifier = teeVRes?.success ? safeChecksum(decodeAddress(teeVRes.returnData)) : null;

          // Sample 5 recent games for live TEE-only vs ZK proof ratio
          const gCount = c.oracle.latestIndex !== null ? c.oracle.latestIndex + 1 : 0;
          const sampleIdxs = [1, 5, 15, 30, 50].map((d) => gCount - d).filter((x) => x >= 0);
          let sampled = 0;
          let teeOnlyCnt = 0;
          let zkCnt = 0;
          if (sampleIdxs.length > 0) {
            const gRes = await client.aggregateCalls(
              sampleIdxs.map((idx) => ({
                target: dgf,
                callData: encodeFunctionData({ abi: noCheatAbi, functionName: 'gameAtIndex', args: [BigInt(idx)] }),
              })),
              blockTag
            );
            const gProxies = gRes
              .map((r) => (r?.success ? decodeGameAtIndex(r.returnData) : null))
              .filter((g): g is { gameType: number; timestamp: number; proxy: Address } => Boolean(g && g.gameType === 621));
            if (gProxies.length > 0) {
              const pCalls: Array<{ target: Address; callData: Hex }> = [];
              for (const gp of gProxies) {
                pCalls.push({ target: gp.proxy, callData: encodeFunctionData({ abi: noCheatAbi, functionName: 'proofCount' }) });
                pCalls.push({ target: gp.proxy, callData: encodeFunctionData({ abi: noCheatAbi, functionName: 'teeProver' }) });
                pCalls.push({ target: gp.proxy, callData: encodeFunctionData({ abi: noCheatAbi, functionName: 'zkProver' }) });
              }
              const pRes = await client.aggregateCalls(pCalls, blockTag);
              gProxies.forEach((_, idx) => {
                const pc = pRes[idx * 3]?.success ? decodeUint256(pRes[idx * 3].returnData) : null;
                const tp = pRes[idx * 3 + 1]?.success ? decodeAddress(pRes[idx * 3 + 1].returnData) : null;
                const zp = pRes[idx * 3 + 2]?.success ? decodeAddress(pRes[idx * 3 + 2].returnData) : null;
                if (pc !== null) {
                  sampled++;
                  if (zp) zkCnt++;
                  else if (tp && pc === 1n) teeOnlyCnt++;
                }
              });
            }
          }

          let regAddr: Address | null = null;
          let regMgr: Address | null = null;
          let regMgrCodeBytes: number | null = null;
          let signerCount: number | null = null;
          if (teeVerifier) {
            const [regRes] = await client.aggregateCalls(
              [{ target: teeVerifier, callData: encodeFunctionData({ abi: noCheatAbi, functionName: 'TEE_PROVER_REGISTRY' }) }],
              blockTag
            );
            regAddr = regRes?.success ? safeChecksum(decodeAddress(regRes.returnData)) : null;
            if (regAddr) {
              const [mgrRes, sigsRes] = await client.aggregateCalls(
                [
                  { target: regAddr, callData: encodeFunctionData({ abi: noCheatAbi, functionName: 'manager' }) },
                  { target: regAddr, callData: encodeFunctionData({ abi: noCheatAbi, functionName: 'getRegisteredSigners' }) },
                ],
                blockTag
              );
              regMgr = mgrRes?.success ? safeChecksum(decodeAddress(mgrRes.returnData)) : null;
              signerCount = sigsRes?.success ? decodeAddressArray(sigsRes.returnData).length : null;
              if (regMgr) {
                const mc = await client.batchGetCode([regMgr], blockTag);
                const hex = mc.get(regMgr.toLowerCase()) ?? '0x';
                regMgrCodeBytes = hex.length > 2 ? (hex.length - 2) / 2 : 0;
              }
            }
          }

          if (proofThreshold === 1n && sampled > 0 && zkCnt === 0) {
            anomalies.push({
              severity: 'CRITICAL',
              riskCategory: 'DRAIN',
              ruleId: 'DRAIN_PROOF_SINGLE_TEE_ONLY',
              chainId: c.chainId,
              chainName: c.chainName,
              title: `AggregateVerifier (gt=621): ZK証明 0/${sampled}件・単一TEE証明のみで確定 (Threshold=1, FinalityDelay=${finDelay ?? '?'}s)`,
              factSummary: `マルチプルーフ型 AggregateVerifier だが PROOF_THRESHOLD=1・disputeGameFinalityDelaySeconds=${finDelay ?? '?'}s に設定され、直近サンプル ${sampled}/${sampled} 件がすべて ZK 証明なし (zkProver=0x0) の AWS Nitro TEE 単独証明 (登録Signer=${signerCount ?? '?'}体) で確定中。`,
              evidence: `AggImpl=${aggImpl} | PROOF_THRESHOLD=1 | zkProofs=0/${sampled} (teeOnly=${teeOnlyCnt}) | finalityDelay=${finDelay ?? '?'}s | TEE_Signers=${signerCount ?? '?'}`,
            });
          }
          if (regAddr && regMgr && regMgrCodeBytes === 0) {
            anomalies.push({
              severity: 'CRITICAL',
              riskCategory: 'FREEZE',
              ruleId: 'FREEZE_TEE_REGISTRY_EOA_MANAGER',
              chainId: c.chainId,
              chainName: c.chainName,
              title: `TEE_PROVER_REGISTRY.manager() が単一 EOA (${signerCount ?? '?'}体の全TEE署名者を即時抹消可能)`,
              factSummary: `唯一の稼働証明層である TEE_PROVER_REGISTRY (${regAddr}) の manager() が単一 EOA (${regMgr}, 0B) に設定されており、秘密鍵1本で deregisterSigner() により全 ${signerCount ?? '?'} 体の TEE Signer を即時無効化・状態確定を停止可能。`,
              evidence: `TEE_PROVER_REGISTRY=${regAddr} | manager=${regMgr} (0B EOA) | registeredSigners=${signerCount ?? '?'}`,
            });
          }
        }
      } catch {
        // Skip optional AggregateVerifier deep check if RPC rejects
      }
    }
  }

  for (const c of chains) {
    if (c.portalBytecodeHas7702 === true) {
      pectra7702Chains.push(c.chainName);
    }

    const l1GovLabel = formatGovInline(c.portalAdminOwner ?? c.sbAdminOwner);

    // --- DRAIN RULES (流出系 — 優先表示) ---

    // D1. L1 Vault DEFICIT + L2 Proxy Bypass + L2 Over-Mint + L1 Upgradeable Vault Token + Multi-Mirror Pool
    for (const vt of c.vaultTokens) {
      if (vt.status === 'DEFICIT') {
        anomalies.push({
          severity: 'CRITICAL',
          riskCategory: 'DRAIN',
          ruleId: 'DRAIN_VAULT_DEFICIT',
          chainId: c.chainId,
          chainName: c.chainName,
          title: `L1金庫実残高欠損 DEFICIT: ${vt.sym} (${vt.deficitFormatted})`,
          factSummary: `L1StandardBridge の実保有 balanceOf (${vt.balanceFormatted} ${vt.sym}) が deposits() 帳簿 (${vt.totalDepositsAllMirrorsFormatted} ${vt.sym}) を ${vt.deficitFormatted} 下回っています（全額出金不能・先着流出リスクのオンチェーン直接事実）。`,
          evidence: `L1_SB=${c.l1StandardBridge} | L1Token=${vt.l1Token} | balanceOf=${vt.balanceFormatted} < deposits=${vt.totalDepositsAllMirrorsFormatted}`,
        });
      }

      if (vt.l2BypassesL1Council) {
        const hasZeroDelay =
          vt.l2ControlMinDelaySec === null || vt.l2ControlMinDelaySec === 0;
        const sev: NoCheatSeverity = hasZeroDelay ? 'CRITICAL' : 'WARNING';
        const proxyKind = vt.l2IsUpgradeableProxy ? 'L2 EIP-1967 Upgradeable Proxy' : 'L2 外部 owner() 権限';
        anomalies.push({
          severity: sev,
          riskCategory: 'DRAIN',
          ruleId: 'DRAIN_L2_TOKEN_PROXY_BYPASS',
          chainId: c.chainId,
          chainName: c.chainName,
          title: `L2トークン権限によるL1評議会バイパス: ${vt.sym} (L1保管 ${vt.balanceFormatted} / L2供給 ${vt.l2TotalSupplyFormatted ?? '?'})`,
          factSummary: `L1ブリッジは ${l1GovLabel} 管理だが、L2側 ${vt.sym} は ${proxyKind} 配下 (${vt.l2ControlLabel ?? '外部制御'})。L1 Security Council を経ずに L2 側単独でトークン実装変更・追加発行が可能な権限非対称構造。`,
          evidence: `L2Token=${vt.l2Token} | L2Control=${vt.l2ControlAddress ?? '-'} (${vt.l2ControlLabel ?? '-'}) | L1_deposits=${vt.totalDepositsAllMirrorsFormatted}`,
        });
      }

      if (vt.l2Overmint) {
        anomalies.push({
          severity: 'CRITICAL',
          riskCategory: 'DRAIN',
          ruleId: 'DRAIN_L2_OVERMINT_UNBACKED',
          chainId: c.chainId,
          chainName: c.chainName,
          title: `L2総供給量がL1標準ブリッジ裏付けを超過: ${vt.sym} (L2=${vt.l2TotalSupplyFormatted} > L1=${vt.balanceFormatted})`,
          factSummary: `L2 ${vt.sym} の totalSupply (${vt.l2TotalSupplyFormatted}) が L1StandardBridge の deposits (${vt.totalDepositsAllMirrorsFormatted})・実保有 balanceOf (${vt.balanceFormatted}) を超過。別経路ミント/共有コントラクトにより標準ブリッジ在庫に対して先着出金リスクが存在。`,
          evidence: `L2Token=${vt.l2Token} | L2_totalSupply=${vt.l2TotalSupplyFormatted} | L1_deposits=${vt.totalDepositsAllMirrorsFormatted} | L1_balanceOf=${vt.balanceFormatted}`,
        });
      }

      if (vt.extraMirrorsActiveCount > 0) {
        anomalies.push({
          severity: 'WARNING',
          riskCategory: 'DRAIN',
          ruleId: 'DRAIN_MULTI_MIRROR_SHARED_POOL',
          chainId: c.chainId,
          chainName: c.chainName,
          title: `同一L1トークンを複数L2ミラーで共有: ${vt.sym} (${vt.balanceFormatted})`,
          factSummary: `L1StandardBridge 内の単一 ${vt.sym} 残高プール (${vt.balanceFormatted}) が ${1 + vt.extraMirrorsActiveCount} 個の異なる L2 ミラー帳簿 (合算 ${vt.totalDepositsAllMirrorsFormatted}) で共有されている。1ミラー側のバグ・不正発行がL1共通プール残高に影響。`,
          evidence: `L1Token=${vt.l1Token} | primaryL2=${vt.l2Token} | activeExtraMirrors=${vt.extraMirrorsActiveCount} | sumDeposits=${vt.totalDepositsAllMirrorsFormatted}`,
        });
      }

      const minMeaningfulRaw = 10n ** BigInt(vt.decimals);
      if (vt.isUpgradeableProxy && BigInt(vt.balanceRaw) >= minMeaningfulRaw) {
        const delayStr = formatSecShort(vt.proxyAdminOwnerMinDelaySec);
        const isPausedBridge = c.effectivePaused === true;
        anomalies.push({
          severity: isPausedBridge ? 'CRITICAL' : 'WARNING',
          riskCategory: 'DRAIN',
          ruleId: 'DRAIN_UPGRADEABLE_VAULT_TOKEN',
          chainId: c.chainId,
          chainName: c.chainName,
          title: `L1金庫内トークン ${vt.sym} (${vt.balanceFormatted}) が生存中の外部 Upgradeable Proxy`,
          factSummary: isPausedBridge
            ? `ブリッジ側は焼却・停止済でも、保管中の ${vt.balanceFormatted} ${vt.sym} コントラクト自体は外部 ProxyAdmin (${delayStr})${vt.tokenOwner ? ` および token.owner()=${vt.tokenOwnerGovLabel ?? vt.tokenOwner}` : ''} により生存・変更可能。`
            : `L1StandardBridge 内の ${vt.balanceFormatted} ${vt.sym} は外部発行者の EIP-1967 Proxy 配下にあり、ブリッジ権限とは独立にトークン実装を変更可能 (${delayStr})。`,
          evidence: `L1Token=${vt.l1Token} | ProxyAdmin=${vt.proxyAdmin ?? '-'} | AdminOwner=${vt.proxyAdminOwner ?? '-'} (${delayStr})${vt.tokenOwner ? ` | token.owner=${vt.tokenOwner} (${vt.tokenOwnerGovLabel ?? '-'})` : ''}`,
        });
      }
    }

    // D2. Shared ETHLockbox (deduplicated per lockbox)
    if (c.ethLockbox && c.ethLockboxSharedWith.length > 0) {
      const lbKey = c.ethLockbox.toLowerCase();
      if (!reportedSharedLockboxes.has(lbKey)) {
        reportedSharedLockboxes.add(lbKey);
        const allNames = [c.chainName, ...c.ethLockboxSharedWith];
        anomalies.push({
          severity: 'CRITICAL',
          riskCategory: 'DRAIN',
          ruleId: 'DRAIN_SHARED_ETH_LOCKBOX',
          chainId: null,
          chainName: allNames.join(' + '),
          title: `共有 ETHLockbox (${c.ethLockboxEthFormatted ?? '?'} ETH) によるクロスチェーン流出波及`,
          factSummary: `${allNames.join(' と ')} が同一 ETHLockbox に authorizedPortals=true で直結。片方の Portal / Fault Proof 欠陥や不正承認だけで共有プール全額 (${c.ethLockboxEthFormatted ?? '?'} ETH) の流出に波及。`,
          evidence: `ETHLockbox=${c.ethLockbox} | balance=${c.ethLockboxEthFormatted ?? '?'} ETH | chains=${allNames.join(',')}`,
        });
      }
    }

    // D3. LIVE Governance Upgrade Paths (exclude bricked burn-address Safes from DRAIN!)
    const gov = c.portalAdminOwner ?? c.sbAdminOwner;
    if (gov) {
      if (gov.kind === 'EOA') {
        anomalies.push({
          severity: 'CRITICAL',
          riskCategory: 'DRAIN',
          ruleId: 'DRAIN_SINGLE_EOA_ADMIN',
          chainId: c.chainId,
          chainName: c.chainName,
          title: 'ProxyAdmin.owner が単一 EOA（即時アップグレード流出リスク）',
          factSummary: 'マルチシグも Timelock もなく単一秘密鍵 1 本でブリッジ実装を差し替え、L1 金庫全額を移動可能。',
          evidence: `owner=${gov.address} | codeSize=0B`,
        });
      } else if (gov.isBrickedByBurn) {
        anomalies.push({
          severity: 'CRITICAL',
          riskCategory: 'FREEZE',
          ruleId: 'FREEZE_BRICKED_BURN_SAFE',
          chainId: c.chainId,
          chainName: c.chainName,
          title: `ProxyAdmin.owner (${gov.safeThreshold}/${gov.safeOwnersCount} Safe) に焼却アドレス 0x...dEaD を含有（永久凍結）`,
          factSummary: `署名者一覧に 0x0000...dEaD が含まれており閾値 ${gov.safeThreshold} に数学的到達不能。ブリッジ側からのアップグレード流出経路は消滅している一方、ポーズ解除・救出も永久不能。`,
          evidence: `Safe=${gov.address} | threshold=${gov.safeThreshold}/${gov.safeOwnersCount} | burnOwner=0x0000...dEaD`,
        });
      } else if (gov.timelockMinDelaySec === null || gov.timelockMinDelaySec === 0) {
        const desc = formatGovInline(gov);
        anomalies.push({
          severity: 'WARNING',
          riskCategory: 'DRAIN',
          ruleId: 'DRAIN_ZERO_TIMELOCK_UPGRADE',
          chainId: c.chainId,
          chainName: c.chainName,
          title: `生存中 ProxyAdmin.owner にオンチェーン Timelock なし (0秒遅延)`,
          factSummary: `${desc} がオンチェーン遅延 0 秒で Portal / L1StandardBridge 実装を即時差替可能（ユーザー事前退避猶予なし）。`,
          evidence: `owner=${gov.address} | ${desc} | minDelay=0s`,
        });
      }
    }

    // D4. Legacy Oracle short finalization window (< 7 days) or EOA PROPOSER
    if (c.oracle.architecture === 'LEGACY_ORACLE') {
      const shortWindow =
        c.oracle.finalizationPeriodSec !== null && c.oracle.finalizationPeriodSec < 604800;
      const eoaProposer = c.oracle.proposerCodeSizeBytes === 0;
      if (shortWindow || eoaProposer) {
        const finDays =
          c.oracle.finalizationPeriodSec !== null
            ? (c.oracle.finalizationPeriodSec / 86400).toFixed(1)
            : '?';
        const titleParts: string[] = [];
        if (shortWindow) titleParts.push(`短期確定窓 (${finDays}日)`);
        if (eoaProposer) titleParts.push('単一EOA PROPOSER');
        anomalies.push({
          severity: 'WARNING',
          riskCategory: 'DRAIN',
          ruleId: 'DRAIN_LEGACY_ORACLE_WEAK_WINDOW',
          chainId: c.chainId,
          chainName: c.chainName,
          title: `Legacy Oracle: ${titleParts.join(' ＋ ')}`,
          factSummary:
            c.effectivePaused === true
              ? `FINALIZATION_PERIOD=${c.oracle.finalizationPeriodSec}s (${finDays}日) / PROPOSER=${c.oracle.proposerCodeSizeBytes === 0 ? '単一EOA (0B)' : 'コントラクト'}。※現在は paused=true のため出金確定はブロック中。`
              : `稼働中 (paused=false) の Legacy Oracle で ${titleParts.join('・')}。Fault Proof ではなく単一提出者キーに依存。`,
          evidence: `Oracle=${c.oracle.oracleOrDgfAddress} | finPeriod=${c.oracle.finalizationPeriodSec}s | PROPOSER=${c.oracle.proposer} (code=${c.oracle.proposerCodeSizeBytes}B)`,
        });
      }
    }

    // D5. Intra-chain 7702 mismatch (Fraxtal)
    if (
      c.portalBytecodeHas7702 !== null &&
      c.l1SbBytecodeHas7702 !== null &&
      c.portalBytecodeHas7702 !== c.l1SbBytecodeHas7702
    ) {
      anomalies.push({
        severity: 'WARNING',
        riskCategory: 'DRAIN',
        ruleId: 'DRAIN_INTRA_CHAIN_7702_MIX',
        chainId: c.chainId,
        chainName: c.chainName,
        title: '同一チェーン内で Portal と L1_SB の EIP-7702 判定が分裂',
        factSummary: `Portal (7702=${String(c.portalBytecodeHas7702)}) と L1_SB (7702=${String(c.l1SbBytecodeHas7702)}) で EOA 判定が不一致。7702 委任 EOA 経由のクロスチェーン呼び出しで想定外のエイリアス有無ズレが生じる。`,
        evidence: `PortalImpl=${c.portalImpl} (v${c.portalVersion ?? '?'}) | L1_SB_Impl=${c.l1StandardBridgeImpl} (v${c.l1StandardBridgeVersion ?? '?'})`,
      });
    }

    // --- FREEZE RULES (凍結系 — 全件表示・流出系の下に整理) ---

    // F1. Blast LaunchBridge bricked burn Safe check
    for (const ev of c.extraVaults) {
      if (ev.ownerEntity?.isBrickedByBurn) {
        anomalies.push({
          severity: 'WARNING',
          riskCategory: 'FREEZE',
          ruleId: 'FREEZE_EXTRA_VAULT_BRICKED',
          chainId: c.chainId,
          chainName: c.chainName,
          title: `${ev.label} の owner (${ev.ownerEntity.safeThreshold}/${ev.ownerEntity.safeOwnersCount} Safe) も 0x...dEaD 焼却済`,
          factSummary: `${ev.label} に滞留中の資産 (ETH=${ev.ethFormatted}${ev.tokens.map((t) => `, ${t.sym}=${t.formatted}`).join('')}) は別 Safe 管理だが、こちらも 0x...dEaD 含有により永久凍結。`,
          evidence: `Vault=${ev.address} | ownerSafe=${ev.owner}`,
        });
      }
    }

    // F2. Paused portal with OPEN depositTransaction
    if (c.effectivePaused === true && c.depositCallStatus === 'OPEN') {
      anomalies.push({
        severity: 'CRITICAL',
        riskCategory: 'FREEZE',
        ruleId: 'FREEZE_PAUSED_BUT_DEPOSIT_OPEN',
        chainId: c.chainId,
        chainName: c.chainName,
        title: '出金ポーズ中なのに depositTransaction 入口が開放（誤送金凍結リスク）',
        factSummary: `Portal.paused()=true（出金停止中）だが、一般EOAからの depositTransaction() がチートなし eth_call で非リバート通過。新規入金すると引き出せず凍結。`,
        evidence: `Portal=${c.portal} (v${c.portalVersion ?? '?'}) | paused=${String(c.portalPaused)} | ${c.depositCallDetail}`,
      });
    }

    // F3. Stale Oracle / DisputeGame
    if (c.oracle.ageHours !== null) {
      if (c.oracle.ageHours >= 168) {
        const days = (c.oracle.ageHours / 24).toFixed(1);
        anomalies.push({
          severity: 'CRITICAL',
          riskCategory: 'FREEZE',
          ruleId: 'FREEZE_ORACLE_STALE_CRITICAL',
          chainId: c.chainId,
          chainName: c.chainName,
          title: `L2 状態提出が ${days} 日間停止（脱出ハッチ凍結）`,
          factSummary: `${c.oracle.architecture} の最終提出から ${days} 日経過。L1 からの新規出金確定ができない休眠状態。`,
          evidence: `target=${c.oracle.oracleOrDgfAddress} | latestIdx=${c.oracle.latestIndex} | l2Block=${c.oracle.latestL2Block ?? '-'}`,
        });
      } else if (c.oracle.ageHours >= 24) {
        anomalies.push({
          severity: 'WARNING',
          riskCategory: 'FREEZE',
          ruleId: 'FREEZE_ORACLE_STALE_WARNING',
          chainId: c.chainId,
          chainName: c.chainName,
          title: `L2 状態提出が ${c.oracle.ageHours} 時間遅延`,
          factSummary: `${c.oracle.architecture} の最終提出から 24 時間以上経過。`,
          evidence: `target=${c.oracle.oracleOrDgfAddress} | latestIdx=${c.oracle.latestIndex}`,
        });
      }
    }
  }

  // D6. Consolidated Pectra EIP-7702 relayed tx.origin != msg.sender unaliased execution across 8 chains
  if (pectra7702Chains.length > 0) {
    anomalies.push({
      severity: 'WARNING',
      riskCategory: 'DRAIN',
      ruleId: 'DRAIN_7702_RELAY_EXEMPT',
      chainId: null,
      chainName: `${pectra7702Chains.length}チェーン (${pectra7702Chains.slice(0, 4).join(', ')} 他)`,
      title: `Pectra EIP-7702 対応 Portal (${pectra7702Chains.length}/10): リレー経由でも L2 で未エイリアス実行`,
      factSummary: `0xef0100 バイトコード判定実装済チェーンでは、第三者リレー (tx.origin != msg.sender) が EIP-7702 委任 EOA を経由して Portal.depositTransaction を呼んでも L1→L2 アドレスエイリアスが免除され、被害者本人名義で L2 実行される（悪意ある/バグのある 7702 委任先への署名による L2 資産流出リスク）。`,
      evidence: `対象チェーン: ${pectra7702Chains.join(', ')}`,
    });
  }

  // Active inventory report DEFICIT (DRAIN) / SURPLUS (FREEZE)
  if (activeInventoryReport) {
    const checkedKeys = new Set<string>(
      chains.flatMap((ch) => ch.vaultTokens.map((vt) => `${ch.chainId}:${vt.l1Token.toLowerCase()}`))
    );
    for (const tok of activeInventoryReport.topTokens) {
      const k = `${activeInventoryReport.chainId}:${tok.l1Token.toLowerCase()}`;
      if (tok.vaultStatus === 'DEFICIT' && !checkedKeys.has(k)) {
        anomalies.push({
          severity: 'CRITICAL',
          riskCategory: 'DRAIN',
          ruleId: 'DRAIN_VAULT_DEFICIT',
          chainId: activeInventoryReport.chainId,
          chainName: activeInventoryReport.chainName,
          title: `トークン金庫の実残高不足 DEFICIT (${tok.sym})`,
          factSummary: `L1StandardBridge の実保有 balanceOf (${tok.erc20BalanceOfL1SbRaw}) が deposits() 帳簿合算 (${tok.sumAllMirrorsStorageRaw}) を下回っています。`,
          evidence: `L1Token=${tok.l1Token} | diff=${tok.vaultMinusAllMirrorsRaw}`,
        });
      } else if (tok.vaultStatus === 'SURPLUS') {
        anomalies.push({
          severity: 'INFO',
          riskCategory: 'FREEZE',
          ruleId: 'FREEZE_VAULT_SURPLUS',
          chainId: activeInventoryReport.chainId,
          chainName: activeInventoryReport.chainName,
          title: `帳簿外余剰残高 SURPLUS (${tok.sym})`,
          factSummary: `実保有 balanceOf が deposits() 帳簿を超過（直接送金または特殊トークン仕様による滞留資産）。`,
          evidence: `L1Token=${tok.l1Token} | deposits=${tok.sumAllMirrorsStorageRaw} | balanceOf=${tok.erc20BalanceOfL1SbRaw}`,
        });
      }
    }
  }

  const catRank: Record<NoCheatRiskCategory, number> = { DRAIN: 0, FREEZE: 1 };
  const sevRank: Record<NoCheatSeverity, number> = { CRITICAL: 0, WARNING: 1, INFO: 2 };
  const rulePriority: Record<string, number> = {
    DRAIN_VAULT_DEFICIT: 0,
    DRAIN_SILENT_CHUGSPLASH_DEFICIT: 1,
    DRAIN_PROOF_SINGLE_TEE_ONLY: 2,
    DRAIN_L2_TOKEN_PROXY_BYPASS: 3,
    DRAIN_L2_OVERMINT_UNBACKED: 4,
    DRAIN_UPGRADEABLE_VAULT_TOKEN: 5,
    DRAIN_SHARED_ETH_LOCKBOX: 6,
    DRAIN_SINGLE_EOA_ADMIN: 7,
    DRAIN_MULTI_MIRROR_SHARED_POOL: 8,
  };
  anomalies.sort((a, b) => {
    const cDiff = catRank[a.riskCategory] - catRank[b.riskCategory];
    if (cDiff !== 0) return cDiff;
    const sDiff = sevRank[a.severity] - sevRank[b.severity];
    if (sDiff !== 0) return sDiff;
    return (rulePriority[a.ruleId] ?? 50) - (rulePriority[b.ruleId] ?? 50);
  });

  const criticalCount = anomalies.filter((a) => a.severity === 'CRITICAL').length;
  const warningCount = anomalies.filter((a) => a.severity === 'WARNING').length;
  const infoCount = anomalies.filter((a) => a.severity === 'INFO').length;
  const drainAnoms = anomalies.filter((a) => a.riskCategory === 'DRAIN');
  const freezeAnoms = anomalies.filter((a) => a.riskCategory === 'FREEZE');

  return {
    schemaVersion: 3,
    generatedAtIso: new Date().toISOString(),
    l1Block,
    l1BlockTimestamp,
    durationMs: Math.round(performance.now() - t0),
    noCheatGuarantee: {
      stateOverridesUsed: false,
      validationFalseUsed: false,
      spoofedPrivilegedFromUsed: false,
      methodsUsed: [
        'eth_blockNumber',
        'eth_getBlockByNumber',
        'eth_getStorageAt (L1 & L2 EIP-1967 / ZOS slots)',
        'eth_getBalance',
        'eth_getCode (L1 & L2 governance)',
        'eth_call (L1 deposits/balanceOf/Safe & L2 totalSupply/Safe + normal EOA depositTransaction probe)',
      ],
    },
    chains,
    anomalies,
    summary: {
      totalChains: chains.length,
      criticalCount,
      warningCount,
      infoCount,
      drainCount: drainAnoms.length,
      drainCriticalCount: drainAnoms.filter((a) => a.severity === 'CRITICAL').length,
      freezeCount: freezeAnoms.length,
      vaultDeficitCount: anomalies.filter((a) => a.ruleId === 'DRAIN_VAULT_DEFICIT').length,
      l2ProxyBypassCount: anomalies.filter((a) => a.ruleId === 'DRAIN_L2_TOKEN_PROXY_BYPASS').length,
      l2OvermintCount: anomalies.filter((a) => a.ruleId === 'DRAIN_L2_OVERMINT_UNBACKED').length,
      upgradeableVaultTokenCount: anomalies.filter((a) => a.ruleId === 'DRAIN_UPGRADEABLE_VAULT_TOKEN').length,
      liveZeroTimelockCount: chains.filter((c) => {
        const g = c.portalAdminOwner ?? c.sbAdminOwner;
        return Boolean(g && !g.isBrickedByBurn && (g.timelockMinDelaySec === null || g.timelockMinDelaySec === 0));
      }).length,
      brickedBurnSafeCount: chains.filter((c) => {
        const g = c.portalAdminOwner ?? c.sbAdminOwner;
        return Boolean(g?.isBrickedByBurn);
      }).length,
      sharedLockboxChains: chains.filter((c) => c.ethLockboxSharedWith.length > 0).length,
      pausedButDepositOpenCount: chains.filter(
        (c) => c.effectivePaused === true && c.depositCallStatus === 'OPEN'
      ).length,
      staleOracleCount: chains.filter((c) => (c.oracle.ageHours ?? 0) >= 24).length,
    },
  };
}

export function diffNoCheatReports(
  prev: NoCheatFactsReport,
  curr: NoCheatFactsReport
): NoCheatDiffItem[] {
  const diffs: NoCheatDiffItem[] = [];
  const prevById = new Map<number, NoCheatChainFacts>(prev.chains.map((c) => [c.chainId, c]));

  for (const c of curr.chains) {
    const p = prevById.get(c.chainId);
    if (!p) continue;
    const check = (
      field: string,
      oldVal: string | null | undefined,
      newVal: string | null | undefined,
      severity: NoCheatSeverity
    ) => {
      const a = oldVal ?? '-';
      const b = newVal ?? '-';
      if (a !== b) {
        diffs.push({ chainName: c.chainName, field, previous: a, current: b, severity });
      }
    };

    check('Portal Impl', p.portalImpl, c.portalImpl, 'CRITICAL');
    check('L1_SB Impl', p.l1StandardBridgeImpl, c.l1StandardBridgeImpl, 'CRITICAL');
    check(
      'ProxyAdmin.owner',
      (p.portalAdminOwner ?? p.sbAdminOwner)?.address,
      (c.portalAdminOwner ?? c.sbAdminOwner)?.address,
      'CRITICAL'
    );
    check(
      'Safe / Governance',
      formatGovInline(p.portalAdminOwner ?? p.sbAdminOwner),
      formatGovInline(c.portalAdminOwner ?? c.sbAdminOwner),
      'CRITICAL'
    );
    check('Portal Paused', String(p.effectivePaused), String(c.effectivePaused), 'CRITICAL');
    check('ETHLockbox Address', p.ethLockbox, c.ethLockbox, 'CRITICAL');
    check('ETHLockbox Balance (ETH)', p.ethLockboxEthFormatted, c.ethLockboxEthFormatted, 'INFO');
    check('Guardian', p.guardian, c.guardian, 'WARNING');

    const prevVtMap = new Map(
      (p.vaultTokens ?? []).map((vt) => [`${vt.l1Token.toLowerCase()}:${vt.l2Token.toLowerCase()}`, vt])
    );
    for (const vt of c.vaultTokens ?? []) {
      const oldVt = prevVtMap.get(`${vt.l1Token.toLowerCase()}:${vt.l2Token.toLowerCase()}`);
      if (oldVt) {
        check(`Token ${vt.sym} L1 Status`, oldVt.status, vt.status, 'CRITICAL');
        check(`Token ${vt.sym} L1 ProxyImpl`, oldVt.proxyImpl, vt.proxyImpl, 'CRITICAL');
        check(`Token ${vt.sym} L2 ProxyImpl`, oldVt.l2ProxyImpl, vt.l2ProxyImpl, 'CRITICAL');
        check(`Token ${vt.sym} L2 Control`, oldVt.l2ControlLabel, vt.l2ControlLabel, 'CRITICAL');
      }
    }
  }
  return diffs;
}

export function buildNoCheatFactsMarkdown(
  report: NoCheatFactsReport,
  includeFreeze = true
): string {
  const shown = includeFreeze
    ? report.anomalies
    : report.anomalies.filter((a) => a.riskCategory === 'DRAIN');

  const lines: string[] = [
    `# No-Cheat L1↔L2 On-Chain Facts Report v3 — ${includeFreeze ? 'All Findings (DRAIN First)' : 'DRAIN Only'}`,
    `- **L1 Block**: \`#${report.l1Block}\` | **Generated**: \`${report.generatedAtIso}\``,
    `- **No-Cheat Guarantee**: \`stateOverrides=false\`, \`validation:false=none\`, \`spoofedPrivilegedFrom=false\``,
    `- **Summary**: DRAIN=${report.summary.drainCount} (CRITICAL=${report.summary.drainCriticalCount}) | VaultDeficit=${report.summary.vaultDeficitCount} | L2ProxyBypass=${report.summary.l2ProxyBypassCount} | L2Overmint=${report.summary.l2OvermintCount} | L1UpgradeableToken=${report.summary.upgradeableVaultTokenCount} | FREEZE=${report.summary.freezeCount}`,
    '',
    `## ${includeFreeze ? 'All Detected Anomalies (DRAIN First)' : 'Detected DRAIN Risks'}`,
    '| Category | Severity | Rule ID | Chain | Finding | Evidence |',
    '|---|---|---|---|---|---|',
  ];
  for (const a of shown) {
    lines.push(
      `| ${a.riskCategory} | **${a.severity}** | \`${a.ruleId}\` | ${a.chainName} | ${a.title}: ${a.factSummary} | \`${a.evidence}\` |`
    );
  }
  lines.push(
    '',
    '## L1 ↔ L2 Token Drain Exception Audit Matrix',
    '| Chain | Token | L1 deposits() | L1 balanceOf() | L2 totalSupply() | L2 Control (Proxy / Safe / Delay) | L1 Proxy / Owner | Verdict |',
    '|---|---|---|---|---|---|---|---|'
  );
  for (const c of report.chains) {
    for (const vt of c.vaultTokens) {
      const verdicts: string[] = [];
      if (vt.status === 'DEFICIT') verdicts.push(`DEFICIT ${vt.deficitFormatted}`);
      if (vt.l2BypassesL1Council) verdicts.push('L2 Proxy/Owner バイパス');
      if (vt.l2Overmint) verdicts.push('L2超過ミント');
      if (vt.isUpgradeableProxy) verdicts.push('L1外部Proxy');
      if (vt.extraMirrorsActiveCount > 0) verdicts.push(`複数ミラー(${1 + vt.extraMirrorsActiveCount})`);
      lines.push(
        `| ${c.chainName} | ${vt.sym} | ${vt.totalDepositsAllMirrorsFormatted} | ${vt.balanceFormatted} (${vt.status}) | ${vt.l2TotalSupplyFormatted ?? vt.l2RpcStatus} | ${vt.l2ControlLabel ?? '-'} | ${vt.isUpgradeableProxy ? `Proxy (${formatSecShort(vt.proxyAdminOwnerMinDelaySec)})` : '標準'} | ${verdicts.join(' / ') || '標準不変'} |`
      );
    }
  }
  return lines.join('\n') + '\n';
}

export function buildNoCheatPythonCli(): string {
  const chainsPy = BRIDGE_INVENTORY_TARGETS.map(
    (t) =>
      `    {"chain_id": ${t.chainId}, "name": ${JSON.stringify(t.name)}, "l1_sb": ${JSON.stringify(t.l1SbAddress)}, "l2_rpcs": ${JSON.stringify(L2_PUBLIC_RPC_BY_CHAIN[t.chainId] ?? [])}},`
  ).join('\n');

  const vaultTokensPy = CANONICAL_VAULT_TOKENS.map(
    (vt) =>
      `    {"chain_id": ${vt.chainId}, "sym": ${JSON.stringify(vt.sym)}, "l1": ${JSON.stringify(vt.l1Token)}, "l2": ${JSON.stringify(vt.l2Token)}, "dec": ${vt.decimals}, "extra_mirrors": ${JSON.stringify(vt.extraL2Mirrors ?? [])}},`
  ).join('\n');

  return `#!/usr/bin/env python3
"""
OP Stack & Blast No-Cheat L1<->L2 On-Chain Drain Auditor v3 (Batched L1+L2 RPC, Zero Dependencies)
Strictly read-only: ZERO stateOverrides, ZERO validation:false, ZERO spoofed privileged from.
Uses ONLY: eth_blockNumber, eth_getBlockByNumber, eth_getStorageAt, eth_getBalance, eth_getCode, eth_call.

Highlights (v3):
  - Audits BOTH L1 (Ethereum Mainnet) AND L2 (OP, Base, Unichain, World, Soneium, Ink, Zora, Mode, Fraxtal; Blast L2 handled offline gracefully)
  - Detects REAL, CONCRETE DRAIN EXCEPTIONS:
      * DRAIN_VAULT_DEFICIT: L1 balanceOf < deposits() (e.g., Fraxtal frxETH -76.22 frxETH!)
      * DRAIN_L2_TOKEN_PROXY_BYPASS: L2 Upgradeable Proxy / External L2 Owner bypassing L1 Security Council (e.g., Base cbETH+USDbC 3/6 EOA Safe 0s, OP USDC.e 1/1->6/9 Safe 0s, Fraxtal 3/5 Safe 0s, Zora 2/5 Safe 0s!)
      * DRAIN_L2_OVERMINT_UNBACKED: L2 totalSupply > L1 bridge deposits/balanceOf (Fraxtal frxETH, Base tBTC, Unichain WBTC, Mode weETH!)
      * DRAIN_UPGRADEABLE_VAULT_TOKEN: Live L1 Upgradeable Proxy inside paused bridge (Blast 84,485 ezETH + live 3/5 Safe!)
      * DRAIN_SHARED_ETH_LOCKBOX (OP + Unichain 190k+ ETH), DRAIN_MULTI_MIRROR_SHARED_POOL (Blast OLE)
  - Prints ALL findings by default (DRAIN first, FREEZE right below — NEVER hides findings; pass --drain-only to filter)

Usage:
  python3 no_cheat_facts_audit.py
  python3 no_cheat_facts_audit.py --drain-only
  python3 no_cheat_facts_audit.py --diff ./no_cheat_facts_prev.json
"""

import argparse
import concurrent.futures
import http.client
import json
import os
import ssl
import time
import urllib.parse
from typing import Any, Dict, List, Optional, Tuple

DEFAULT_L1_RPC = "https://ethereum-rpc.publicnode.com"
EIP1967_IMPL_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc"
EIP1967_ADMIN_SLOT = "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103"
ZOS_ADMIN_SLOT = "0x10d6a54a4754c8869d6886b5f5d7fbfa5b4522237ea5c60d11bc4e7a1ff9390b"
NORMAL_EOA = "0x000000000000000000000000000000000000cafe"
ZERO_ADDR = "0x" + "0" * 40
BURN_ADDRS = {ZERO_ADDR, "0x000000000000000000000000000000000000dead"}

CHAINS = [
${chainsPy}
]

VAULT_TOKENS = [
${vaultTokensPy}
]

BLAST_VAULTS = [
    ("Blast LaunchBridge", "0x5F6AE08B8AeB7078cf2F96AFb089D7c9f51DA47d"),
    ("Blast ETHYieldManager", "0x98078db053902644191f93988341E31289E1C8FE"),
    ("Blast USDYieldManager", "0xa230285d5683C74935aD14c446e137c8c8828438"),
]

L1_TOKENS = [
    ("stETH", "0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84", 18),
    ("sDAI",  "0x83F20F44975D03b1b09e64809B757c47f942BEeA", 18),
    ("DAI",   "0x6B175474E89094C44Da98b954EedeAC495271d0F", 18),
    ("USDC",  "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", 6),
]

def p32_addr(a: str) -> str:
    return a.lower().replace("0x", "").rjust(64, "0")

def p32_uint(v: int) -> str:
    return hex(v)[2:].rjust(64, "0")

def w2addr(w: Optional[str]) -> Optional[str]:
    if not isinstance(w, str) or not w.startswith("0x") or len(w) < 42:
        return None
    a = "0x" + w[-40:].lower()
    return None if a == ZERO_ADDR else a

def w2uint(w: Optional[str]) -> Optional[int]:
    if not isinstance(w, str) or not w.startswith("0x") or len(w) <= 2:
        return None
    try:
        return int(w, 16)
    except ValueError:
        return None

def w2bool(w: Optional[str]) -> Optional[bool]:
    v = w2uint(w)
    return None if v is None else (v != 0)

def decode_abi_string(hex_str: Optional[str]) -> Optional[str]:
    if not isinstance(hex_str, str) or not hex_str.startswith("0x") or len(hex_str) < 130:
        return None
    try:
        raw = bytes.fromhex(hex_str[2:])
        off = int.from_bytes(raw[0:32], "big")
        ln = int.from_bytes(raw[off:off + 32], "big")
        return raw[off + 32:off + 32 + ln].decode("utf-8", errors="replace").strip() or None
    except Exception:
        return None

def decode_addr_array(hex_str: Optional[str]) -> List[str]:
    if not isinstance(hex_str, str) or not hex_str.startswith("0x") or len(hex_str) < 130:
        return []
    try:
        raw = bytes.fromhex(hex_str[2:])
        off = int.from_bytes(raw[0:32], "big")
        cnt = int.from_bytes(raw[off:off + 32], "big")
        out = []
        for i in range(min(cnt, 50)):
            s = off + 32 + i * 32
            out.append("0x" + raw[s + 12:s + 32].hex())
        return out
    except Exception:
        return []

def fmt_sec(sec: Optional[int]) -> str:
    if not sec:
        return "0s delay"
    if sec >= 86400:
        return f"Timelock {sec/86400:.1f}d ({sec}s)"
    return f"Timelock {sec}s"

class BatchRpcClient:
    def __init__(self, url: str, timeout: int = 18):
        self.url = url
        self.timeout = timeout
        self._ssl = ssl.create_default_context()
        self._parsed = urllib.parse.urlsplit(url)
        self._conn: Optional[http.client.HTTPConnection] = None

    def _get_conn(self) -> http.client.HTTPConnection:
        if self._conn is None:
            host = self._parsed.hostname or ""
            if self._parsed.scheme == "https":
                self._conn = http.client.HTTPSConnection(host, self._parsed.port or 443, timeout=self.timeout, context=self._ssl)
            else:
                self._conn = http.client.HTTPConnection(host, self._parsed.port or 80, timeout=self.timeout)
        return self._conn

    def close(self) -> None:
        if self._conn is not None:
            try:
                self._conn.close()
            except Exception:
                pass
            self._conn = None

    def _post(self, payload: Any) -> Any:
        body = json.dumps(payload).encode("utf-8")
        path = self._parsed.path or "/"
        if self._parsed.query:
            path += "?" + self._parsed.query
        headers = {"Content-Type": "application/json", "User-Agent": "no-cheat-facts/3.0", "Connection": "keep-alive"}
        for attempt in range(2):
            conn = self._get_conn()
            try:
                conn.request("POST", path, body=body, headers=headers)
                resp = conn.getresponse()
                data = resp.read()
                if resp.status >= 400:
                    raise RuntimeError(f"HTTP {resp.status}: {data[:120]!r}")
                return json.loads(data.decode("utf-8"))
            except Exception:
                self.close()
                if attempt == 1:
                    raise
        return {}

    def call_one(self, method: str, params: List[Any]) -> Dict[str, Any]:
        return self._post({"jsonrpc": "2.0", "id": 1, "method": method, "params": params})

    def batch(self, items: List[Tuple[str, str, List[Any]]], chunk: int = 40) -> Dict[str, Dict[str, Any]]:
        out: Dict[str, Dict[str, Any]] = {}
        for start in range(0, len(items), chunk):
            part = items[start:start + chunk]
            payload = [{"jsonrpc": "2.0", "id": k, "method": m, "params": p} for (k, m, p) in part]
            res = self._post(payload)
            if isinstance(res, list):
                for entry in res:
                    if isinstance(entry, dict) and "id" in entry:
                        out[str(entry["id"])] = entry
        return out

def res_ok(entry: Optional[Dict[str, Any]]) -> Optional[str]:
    if not entry or "error" in entry:
        return None
    v = entry.get("result")
    return v if isinstance(v, str) else None

def audit_l2_chain_tokens(cid: int, l2_rpcs: List[str], tokens: List[Tuple[int, Dict[str, Any]]]) -> Dict[int, Dict[str, Any]]:
    out: Dict[int, Dict[str, Any]] = {}
    if not tokens or not l2_rpcs:
        return out
    client: Optional[BatchRpcClient] = None
    used_url: Optional[str] = None
    for url in l2_rpcs:
        cand = BatchRpcClient(url, timeout=10)
        try:
            bn = res_ok(cand.call_one("eth_blockNumber", []))
            if bn and bn.startswith("0x"):
                client = cand
                used_url = url
                break
            cand.close()
        except Exception:
            cand.close()
    if not client or not used_url:
        for idx, _ in tokens:
            out[idx] = {"status": "OFFLINE", "rpc": None, "supply": None, "proxy_impl": None, "proxy_admin": None, "owner": None, "control_addr": None, "control_label": "L2 RPC offline", "delay": None}
        return out

    try:
        q1: List[Tuple[str, str, List[Any]]] = []
        for idx, vt in tokens:
            t = vt["l2"]
            q1.append((f"{idx}:sup", "eth_call", [{"to": t, "data": "0x18160ddd"}, "latest"]))
            q1.append((f"{idx}:impl", "eth_getStorageAt", [t, EIP1967_IMPL_SLOT, "latest"]))
            q1.append((f"{idx}:adm", "eth_getStorageAt", [t, EIP1967_ADMIN_SLOT, "latest"]))
            q1.append((f"{idx}:zos", "eth_getStorageAt", [t, ZOS_ADMIN_SLOT, "latest"]))
            q1.append((f"{idx}:own", "eth_call", [{"to": t, "data": "0x8da5cb5b"}, "latest"]))
        r1 = client.batch(q1, chunk=8)

        gov_addrs = set()
        raw_tok = {}
        for idx, _ in tokens:
            sup = w2uint(res_ok(r1.get(f"{idx}:sup")))
            impl = w2addr(res_ok(r1.get(f"{idx}:impl")))
            eip_adm = w2addr(res_ok(r1.get(f"{idx}:adm")))
            adm = eip_adm or (w2addr(res_ok(r1.get(f"{idx}:zos"))) if not impl else None)
            own = w2addr(res_ok(r1.get(f"{idx}:own")))
            raw_tok[idx] = (sup, impl, adm, own)
            if adm:
                gov_addrs.add(adm)
            if own:
                gov_addrs.add(own)

        def inspect_ents(addrs: List[str]) -> Dict[str, Dict[str, Any]]:
            m: Dict[str, Dict[str, Any]] = {}
            if not addrs:
                return m
            qq: List[Tuple[str, str, List[Any]]] = []
            for a in addrs:
                qq.append((f"{a}:code", "eth_getCode", [a, "latest"]))
                qq.append((f"{a}:own", "eth_call", [{"to": a, "data": "0x8da5cb5b"}, "latest"]))
                qq.append((f"{a}:thr", "eth_call", [{"to": a, "data": "0xe75235b8"}, "latest"]))
                qq.append((f"{a}:owners", "eth_call", [{"to": a, "data": "0xa0e67e2b"}, "latest"]))
                qq.append((f"{a}:del", "eth_call", [{"to": a, "data": "0xf27a0c92"}, "latest"]))
            rr = client.batch(qq, chunk=8)
            for a in addrs:
                code = res_ok(rr.get(f"{a}:code")) or "0x"
                thr = w2uint(res_ok(rr.get(f"{a}:thr")))
                if thr is not None and not (0 < thr < 100):
                    thr = None
                m[a.lower()] = {
                    "code_b": max(0, (len(code) - 2) // 2),
                    "owner": w2addr(res_ok(rr.get(f"{a}:own"))),
                    "thr": thr,
                    "owners": decode_addr_array(res_ok(rr.get(f"{a}:owners"))),
                    "delay": w2uint(res_ok(rr.get(f"{a}:del"))),
                }
            return m

        gm1 = inspect_ents(sorted(gov_addrs))
        child_addrs = set()
        member_addrs = set()
        for meta in gm1.values():
            if meta["owner"] and meta["owner"].lower() not in gm1:
                child_addrs.add(meta["owner"])
            if len(meta["owners"]) == 1 and meta["owners"][0].lower() not in gm1:
                child_addrs.add(meta["owners"][0])
            elif 1 < len(meta["owners"]) <= 12:
                for mo in meta["owners"]:
                    member_addrs.add(mo)
        gm2 = inspect_ents(sorted(child_addrs))
        m_codes: Dict[str, int] = {}
        if member_addrs:
            mr = client.batch([(f"m:{a}", "eth_getCode", [a, "latest"]) for a in sorted(member_addrs)], chunk=8)
            for a in member_addrs:
                mc = res_ok(mr.get(f"m:{a}")) or "0x"
                m_codes[a.lower()] = max(0, (len(mc) - 2) // 2)

        def fmt_ent(addr: str) -> Tuple[str, str, Optional[int]]:
            meta = gm1.get(addr.lower()) or gm2.get(addr.lower())
            if not meta:
                return addr, "Contract", None
            if meta["code_b"] == 0:
                return addr, "Single EOA (0B, 0s delay)", 0
            if meta["thr"] and meta["owners"]:
                if len(meta["owners"]) == 1:
                    sub = gm2.get(meta["owners"][0].lower()) or gm1.get(meta["owners"][0].lower())
                    if sub and sub["thr"] and sub["owners"]:
                        return meta["owners"][0], f"Safe 1/1 -> Safe {sub['thr']}/{len(sub['owners'])} ({fmt_sec(sub['delay'])})", sub["delay"] or 0
                eoa_n = sum(1 for o in meta["owners"] if m_codes.get(o.lower()) == 0)
                eoa_tag = f"{eoa_n} EOAs, " if (eoa_n == len(meta["owners"]) and eoa_n > 0) else ""
                return addr, f"Safe {meta['thr']}/{len(meta['owners'])} [{eoa_tag}{fmt_sec(meta['delay'])}]", meta["delay"] or 0
            if meta["delay"] is not None:
                return addr, fmt_sec(meta["delay"]), meta["delay"]
            if meta["owner"]:
                ra, rl, rd = fmt_ent(meta["owner"])
                return ra, f"ProxyAdmin -> {rl}", rd
            return addr, f"Contract ({meta['code_b']}B)", None

        for idx, _ in tokens:
            sup, impl, adm, own = raw_tok[idx]
            primary = adm or own
            c_addr, c_lbl, c_del = (None, "Immutable standard", None)
            if primary:
                c_addr, c_lbl, c_del = fmt_ent(primary)
            elif impl:
                c_addr, c_lbl, c_del = (impl, "EIP-1967 Proxy (admin unset)", None)
            out[idx] = {
                "status": "OK", "rpc": used_url, "supply": sup, "proxy_impl": impl,
                "proxy_admin": adm, "owner": own, "control_addr": c_addr, "control_label": c_lbl, "delay": c_del,
            }
    except Exception:
        for idx, _ in tokens:
            out[idx] = {"status": "OFFLINE", "rpc": used_url, "supply": None, "proxy_impl": None, "proxy_admin": None, "owner": None, "control_addr": None, "control_label": "L2 RPC error", "delay": None}
    finally:
        client.close()
    return out

def run_audit(l1_rpc: str, pinned_block: Optional[int]) -> Dict[str, Any]:
    t0 = time.time()
    c = BatchRpcClient(l1_rpc)
    latest = w2uint(res_ok(c.call_one("eth_blockNumber", []))) or 0
    blk = pinned_block if (pinned_block and pinned_block <= latest) else latest
    tag = hex(blk)
    blk_obj = c.call_one("eth_getBlockByNumber", [tag, False]).get("result") or {}
    blk_ts = w2uint(blk_obj.get("timestamp")) or int(time.time())
    print(f"[No-Cheat L1<->L2 Audit v3] L1 #{blk} (ts={blk_ts}) | ZERO stateOverrides | ZERO validation:false", flush=True)

    # Start L2 token audits concurrently in background threads
    by_cid: Dict[int, List[Tuple[int, Dict[str, Any]]]] = {}
    for idx, vt in enumerate(VAULT_TOKENS):
        by_cid.setdefault(vt["chain_id"], []).append((idx, vt))
    rpcs_by_cid = {ch["chain_id"]: ch["l2_rpcs"] for ch in CHAINS}
    executor = concurrent.futures.ThreadPoolExecutor(max_workers=8)
    l2_futs = [
        executor.submit(audit_l2_chain_tokens, cid, rpcs_by_cid.get(cid, []), toks)
        for cid, toks in by_cid.items()
    ]

    # Phase 1: L1_SB slots + version + messenger
    p1: List[Tuple[str, str, List[Any]]] = []
    for ch in CHAINS:
        cid, sb = ch["chain_id"], ch["l1_sb"]
        p1.append((f"{cid}:sb_impl", "eth_getStorageAt", [sb, EIP1967_IMPL_SLOT, tag]))
        p1.append((f"{cid}:sb_adm", "eth_getStorageAt", [sb, EIP1967_ADMIN_SLOT, tag]))
        p1.append((f"{cid}:sb_ver", "eth_call", [{"to": sb, "data": "0x54fd4d50"}, tag]))
        p1.append((f"{cid}:m1", "eth_call", [{"to": sb, "data": "0x927ede2d"}, tag]))
        p1.append((f"{cid}:m2", "eth_call", [{"to": sb, "data": "0x3cb747bf"}, tag]))
    r1 = c.batch(p1)

    cdms: Dict[int, Optional[str]] = {}
    sb_impls: Dict[int, Optional[str]] = {}
    sb_adms: Dict[int, Optional[str]] = {}
    sb_vers: Dict[int, Optional[str]] = {}
    p2: List[Tuple[str, str, List[Any]]] = []
    for ch in CHAINS:
        cid = ch["chain_id"]
        sb_impls[cid] = w2addr(res_ok(r1.get(f"{cid}:sb_impl")))
        sb_adms[cid] = w2addr(res_ok(r1.get(f"{cid}:sb_adm")))
        sb_vers[cid] = decode_abi_string(res_ok(r1.get(f"{cid}:sb_ver")))
        cdm = w2addr(res_ok(r1.get(f"{cid}:m1"))) or w2addr(res_ok(r1.get(f"{cid}:m2")))
        cdms[cid] = cdm
        if cdm:
            p2.append((f"{cid}:p1", "eth_call", [{"to": cdm, "data": "0x0ff754ea"}, tag]))
            p2.append((f"{cid}:p2", "eth_call", [{"to": cdm, "data": "0x6425666b"}, tag]))
    r2 = c.batch(p2)

    portals: Dict[int, Optional[str]] = {}
    dep_calldata = (
        "0xe9e05c42" + p32_addr(NORMAL_EOA) + p32_uint(0)
        + p32_uint(100000) + p32_uint(0) + p32_uint(0xa0) + p32_uint(0)
    )
    p3: List[Tuple[str, str, List[Any]]] = []
    for ch in CHAINS:
        cid = ch["chain_id"]
        portal = w2addr(res_ok(r2.get(f"{cid}:p1"))) or w2addr(res_ok(r2.get(f"{cid}:p2")))
        portals[cid] = portal
        if portal:
            p3.append((f"{cid}:p_impl", "eth_getStorageAt", [portal, EIP1967_IMPL_SLOT, tag]))
            p3.append((f"{cid}:p_adm", "eth_getStorageAt", [portal, EIP1967_ADMIN_SLOT, tag]))
            p3.append((f"{cid}:p_eth", "eth_getBalance", [portal, tag]))
            p3.append((f"{cid}:p_ver", "eth_call", [{"to": portal, "data": "0x54fd4d50"}, tag]))
            p3.append((f"{cid}:p_paused", "eth_call", [{"to": portal, "data": "0x5c975abb"}, tag]))
            p3.append((f"{cid}:p_lb", "eth_call", [{"to": portal, "data": "0xb682c444"}, tag]))
            p3.append((f"{cid}:p_dgf", "eth_call", [{"to": portal, "data": "0xf2b4e617"}, tag]))
            p3.append((f"{cid}:p_ora", "eth_call", [{"to": portal, "data": "0x9b5f694a"}, tag]))
            p3.append((f"{cid}:p_dep", "eth_call", [{"from": NORMAL_EOA, "to": portal, "data": dep_calldata}, tag]))

    sb_by_cid = {ch["chain_id"]: ch["l1_sb"] for ch in CHAINS}
    for idx, vt in enumerate(VAULT_TOKENS):
        sb = sb_by_cid[vt["chain_id"]]
        p3.append((f"vt:{idx}:dep", "eth_call", [{"to": sb, "data": "0x8f601f66" + p32_addr(vt["l1"]) + p32_addr(vt["l2"])}, tag]))
        for mi, maddr in enumerate(vt.get("extra_mirrors") or []):
            p3.append((f"vt:{idx}:mdep:{mi}", "eth_call", [{"to": sb, "data": "0x8f601f66" + p32_addr(vt["l1"]) + p32_addr(maddr)}, tag]))
        p3.append((f"vt:{idx}:bal", "eth_call", [{"to": vt["l1"], "data": "0x70a08231" + p32_addr(sb)}, tag]))
    unique_vtoks = sorted({vt["l1"].lower() for vt in VAULT_TOKENS})
    for taddr in unique_vtoks:
        p3.append((f"tok:{taddr}:impl", "eth_getStorageAt", [taddr, EIP1967_IMPL_SLOT, tag]))
        p3.append((f"tok:{taddr}:adm", "eth_getStorageAt", [taddr, EIP1967_ADMIN_SLOT, tag]))
        p3.append((f"tok:{taddr}:own", "eth_call", [{"to": taddr, "data": "0x8da5cb5b"}, tag]))
    r3 = c.batch(p3)

    p4: List[Tuple[str, str, List[Any]]] = []
    lockbox_map: Dict[str, List[str]] = {}
    unique_adms = set()
    unique_tpa = set()
    unique_codes = set()
    for ch in CHAINS:
        cid, name = ch["chain_id"], ch["name"]
        p_impl = w2addr(res_ok(r3.get(f"{cid}:p_impl")))
        p_adm = w2addr(res_ok(r3.get(f"{cid}:p_adm")))
        eff_adm = p_adm or sb_adms[cid]
        if eff_adm:
            unique_adms.add(eff_adm)
        if p_impl:
            unique_codes.add(p_impl)
        if sb_impls[cid]:
            unique_codes.add(sb_impls[cid])
        lb = w2addr(res_ok(r3.get(f"{cid}:p_lb")))
        if lb:
            lockbox_map.setdefault(lb, []).append(name)
            p4.append((f"lb:{lb}:eth", "eth_getBalance", [lb, tag]))
            if portals[cid]:
                p4.append((f"{cid}:lb_auth", "eth_call", [{"to": lb, "data": "0x0fd11077" + p32_addr(portals[cid])}, tag]))
        dgf = w2addr(res_ok(r3.get(f"{cid}:p_dgf")))
        ora = w2addr(res_ok(r3.get(f"{cid}:p_ora")))
        if dgf:
            p4.append((f"{cid}:dgf_cnt", "eth_call", [{"to": dgf, "data": "0x4d1975b4"}, tag]))
        elif ora:
            p4.append((f"{cid}:ora_idx", "eth_call", [{"to": ora, "data": "0x69f16eec"}, tag]))
            p4.append((f"{cid}:ora_fin", "eth_call", [{"to": ora, "data": "0xf4daa291"}, tag]))
            p4.append((f"{cid}:ora_prop", "eth_call", [{"to": ora, "data": "0xbffa7f0f"}, tag]))

    for adm in sorted(unique_adms):
        p4.append((f"adm:{adm}:own", "eth_call", [{"to": adm, "data": "0x8da5cb5b"}, tag]))
    for taddr in unique_vtoks:
        tpa = w2addr(res_ok(r3.get(f"tok:{taddr}:adm")))
        if tpa:
            unique_tpa.add(tpa)
            p4.append((f"tpa:{tpa}:own", "eth_call", [{"to": tpa, "data": "0x8da5cb5b"}, tag]))
            p4.append((f"tpa:{tpa}:del", "eth_call", [{"to": tpa, "data": "0xf27a0c92"}, tag]))
    for ca in sorted(unique_codes):
        p4.append((f"code:{ca}", "eth_getCode", [ca, tag]))
    for _, vaddr in BLAST_VAULTS:
        p4.append((f"bx:{vaddr}:eth", "eth_getBalance", [vaddr, tag]))
        p4.append((f"bx:{vaddr}:own", "eth_call", [{"to": vaddr, "data": "0x8da5cb5b"}, tag]))
        for tsym, taddr, _ in L1_TOKENS:
            p4.append((f"bx:{vaddr}:tok:{tsym}", "eth_call", [{"to": taddr, "data": "0x70a08231" + p32_addr(vaddr)}, tag]))
    r4 = c.batch(p4)

    p5: List[Tuple[str, str, List[Any]]] = []
    owners_to_inspect = set()
    for adm in unique_adms:
        ow = w2addr(res_ok(r4.get(f"adm:{adm}:own")))
        if ow:
            owners_to_inspect.add(ow)
    for _, vaddr in BLAST_VAULTS:
        ow = w2addr(res_ok(r4.get(f"bx:{vaddr}:own")))
        if ow:
            owners_to_inspect.add(ow)
    for taddr in unique_vtoks:
        tow = w2addr(res_ok(r3.get(f"tok:{taddr}:own")))
        if tow:
            owners_to_inspect.add(tow)
    for tpa in unique_tpa:
        ow = w2addr(res_ok(r4.get(f"tpa:{tpa}:own")))
        if ow:
            p5.append((f"tpaown:{ow}:del", "eth_call", [{"to": ow, "data": "0xf27a0c92"}, tag]))

    for ow in sorted(owners_to_inspect):
        p5.append((f"ow:{ow}:code", "eth_getCode", [ow, tag]))
        p5.append((f"ow:{ow}:thr", "eth_call", [{"to": ow, "data": "0xe75235b8"}, tag]))
        p5.append((f"ow:{ow}:owners", "eth_call", [{"to": ow, "data": "0xa0e67e2b"}, tag]))
        p5.append((f"ow:{ow}:del", "eth_call", [{"to": ow, "data": "0xf27a0c92"}, tag]))

    for ch in CHAINS:
        cid = ch["chain_id"]
        dgf = w2addr(res_ok(r3.get(f"{cid}:p_dgf")))
        ora = w2addr(res_ok(r3.get(f"{cid}:p_ora")))
        if dgf:
            gc = w2uint(res_ok(r4.get(f"{cid}:dgf_cnt")))
            if gc and gc > 0:
                p5.append((f"{cid}:dgf_last", "eth_call", [{"to": dgf, "data": "0xbb8aa1fc" + p32_uint(gc - 1)}, tag]))
        elif ora:
            oi = w2uint(res_ok(r4.get(f"{cid}:ora_idx")))
            if oi is not None:
                p5.append((f"{cid}:ora_last", "eth_call", [{"to": ora, "data": "0xa25ae557" + p32_uint(oi)}, tag]))
            prop = w2addr(res_ok(r4.get(f"{cid}:ora_prop")))
            if prop:
                p5.append((f"prop:{prop}:code", "eth_getCode", [prop, tag]))
    r5 = c.batch(p5)

    child_addrs = set()
    for ow in owners_to_inspect:
        for ch_o in decode_addr_array(res_ok(r5.get(f"ow:{ow}:owners"))):
            if ch_o.lower() not in BURN_ADDRS:
                child_addrs.add(ch_o.lower())
    p6: List[Tuple[str, str, List[Any]]] = []
    for ca in sorted(child_addrs):
        p6.append((f"ch:{ca}:thr", "eth_call", [{"to": ca, "data": "0xe75235b8"}, tag]))
        p6.append((f"ch:{ca}:owners", "eth_call", [{"to": ca, "data": "0xa0e67e2b"}, tag]))
    r6 = c.batch(p6) if p6 else {}

    l2_all: Dict[int, Dict[str, Any]] = {}
    for fut in l2_futs:
        l2_all.update(fut.result())
    executor.shutdown(wait=False)

    def summarize_gov(addr: Optional[str]) -> Optional[Dict[str, Any]]:
        if not addr:
            return None
        code = res_ok(r5.get(f"ow:{addr}:code")) or "0x"
        code_b = max(0, (len(code) - 2) // 2)
        thr = w2uint(res_ok(r5.get(f"ow:{addr}:thr")))
        if thr is not None and not (0 < thr < 100):
            thr = None
        owners = decode_addr_array(res_ok(r5.get(f"ow:{addr}:owners")))
        delay = w2uint(res_ok(r5.get(f"ow:{addr}:del")))
        burn_cnt = sum(1 for o in owners if o.lower() in BURN_ADDRS)
        is_bricked = bool(thr and owners and (len(owners) - burn_cnt) < thr)
        nested_safes = []
        for o in owners:
            ol = o.lower()
            if ol in BURN_ADDRS:
                continue
            ct = w2uint(res_ok(r6.get(f"ch:{ol}:thr")))
            co = decode_addr_array(res_ok(r6.get(f"ch:{ol}:owners")))
            if ct and 0 < ct < 100 and co:
                nested_safes.append(f"{ct}/{len(co)}")
        kind = "EOA" if code_b == 0 else ("GNOSIS_SAFE" if (thr and owners) else ("TIMELOCK" if delay is not None else "CONTRACT"))
        return {
            "address": addr, "kind": kind, "code_bytes": code_b,
            "safe_threshold": thr, "safe_owners_count": len(owners),
            "timelock_min_delay_sec": delay, "contains_burn": burn_cnt > 0,
            "is_bricked_by_burn": is_bricked, "nested_safes": nested_safes,
        }

    results: List[Dict[str, Any]] = []
    anomalies: List[Dict[str, Any]] = []
    pectra_chains: List[str] = []

    for ch in CHAINS:
        cid, name, sb = ch["chain_id"], ch["name"], ch["l1_sb"]
        portal = portals[cid]
        p_impl = w2addr(res_ok(r3.get(f"{cid}:p_impl")))
        p_adm = w2addr(res_ok(r3.get(f"{cid}:p_adm")))
        p_ver = decode_abi_string(res_ok(r3.get(f"{cid}:p_ver")))
        p_paused = w2bool(res_ok(r3.get(f"{cid}:p_paused")))
        p_wei = w2uint(res_ok(r3.get(f"{cid}:p_eth"))) or 0
        p_eth = round(p_wei / 1e18, 4)
        dep_entry = r3.get(f"{cid}:p_dep") or {}
        dep_status = "NO_PORTAL" if not portal else ("OPEN" if "error" not in dep_entry else "REVERT")

        lb = w2addr(res_ok(r3.get(f"{cid}:p_lb")))
        lb_wei = w2uint(res_ok(r4.get(f"lb:{lb}:eth"))) if lb else None
        lb_eth = round(lb_wei / 1e18, 2) if lb_wei is not None else None
        lb_auth = w2bool(res_ok(r4.get(f"{cid}:lb_auth"))) if lb else None

        dgf = w2addr(res_ok(r3.get(f"{cid}:p_dgf")))
        ora = w2addr(res_ok(r3.get(f"{cid}:p_ora")))
        ora_arch = "FAULT_PROOF" if dgf else ("LEGACY_ORACLE" if ora else "UNKNOWN")
        ora_age_h = None
        ora_blk = None
        ora_fin = w2uint(res_ok(r4.get(f"{cid}:ora_fin"))) if ora else None
        ora_prop = w2addr(res_ok(r4.get(f"{cid}:ora_prop"))) if ora else None
        ora_prop_code_b = None
        if ora_prop:
            pc = res_ok(r5.get(f"prop:{ora_prop}:code")) or "0x"
            ora_prop_code_b = max(0, (len(pc) - 2) // 2)
        if dgf:
            r_gl = res_ok(r5.get(f"{cid}:dgf_last"))
            if r_gl and len(r_gl) >= 2 + 192:
                ts = int(r_gl[2 + 64:2 + 128], 16)
                ora_age_h = round(max(0, blk_ts - ts) / 3600.0, 2)
        elif ora:
            r_ol = res_ok(r5.get(f"{cid}:ora_last"))
            if r_ol and len(r_ol) >= 2 + 192:
                ts = int(r_ol[2 + 64:2 + 128], 16)
                ora_blk = int(r_ol[2 + 128:2 + 192], 16)
                ora_age_h = round(max(0, blk_ts - ts) / 3600.0, 2)

        eff_adm = p_adm or sb_adms[cid]
        own_addr = w2addr(res_ok(r4.get(f"adm:{eff_adm}:own"))) if eff_adm else None
        gov = summarize_gov(own_addr)

        p_code = res_ok(r4.get(f"code:{p_impl}")) or "0x" if p_impl else "0x"
        sb_code = res_ok(r4.get(f"code:{sb_impls[cid]}")) or "0x" if sb_impls[cid] else "0x"
        p_7702 = ("ef0100" in p_code.lower()) if len(p_code) > 2 else None
        sb_7702 = ("ef0100" in sb_code.lower()) if len(sb_code) > 2 else None
        if p_7702 is True:
            pectra_chains.append(name)

        vtoks_out = []
        for idx, vt in enumerate(VAULT_TOKENS):
            if vt["chain_id"] != cid:
                continue
            dep = w2uint(res_ok(r3.get(f"vt:{idx}:dep")))
            bal = w2uint(res_ok(r3.get(f"vt:{idx}:bal")))
            if dep is None or bal is None:
                continue
            extra_sum = 0
            extra_cnt = 0
            for mi, _ in enumerate(vt.get("extra_mirrors") or []):
                mv = w2uint(res_ok(r3.get(f"vt:{idx}:mdep:{mi}"))) or 0
                if mv > 0:
                    extra_sum += mv
                    extra_cnt += 1
            tot_dep = dep + extra_sum
            l2i = l2_all.get(idx) or {}
            l2_sup = l2i.get("supply")
            if tot_dep == 0 and bal == 0 and not l2_sup:
                continue

            dec_div = 10 ** vt["dec"]
            status = "DEFICIT" if bal < tot_dep else ("SURPLUS" if bal > tot_dep else "EXACT")
            tl = vt["l1"].lower()
            t_impl = w2addr(res_ok(r3.get(f"tok:{tl}:impl")))
            t_adm = w2addr(res_ok(r3.get(f"tok:{tl}:adm")))
            t_tok_own = w2addr(res_ok(r3.get(f"tok:{tl}:own")))
            t_tok_gov = summarize_gov(t_tok_own) if t_tok_own else None
            t_adm_own = w2addr(res_ok(r4.get(f"tpa:{t_adm}:own"))) if t_adm else None
            t_delay = w2uint(res_ok(r5.get(f"tpaown:{t_adm_own}:del"))) if t_adm_own else (w2uint(res_ok(r4.get(f"tpa:{t_adm}:del"))) if t_adm else None)

            dep_fmt = round(tot_dep / dec_div, 4)
            bal_fmt = round(bal / dec_div, 4)
            sup_fmt = round(l2_sup / dec_div, 4) if l2_sup is not None else None
            l1_max = max(bal, tot_dep)
            l2_overmint = bool(l2i.get("status") == "OK" and l2_sup and l2_sup > l1_max and l1_max > 0)
            l2_has_ctrl = bool(l2i.get("proxy_impl") or l2i.get("proxy_admin") or l2i.get("owner"))
            l2_bypass = bool(l2i.get("status") == "OK" and l2_has_ctrl and (l1_max > 0 or (l2_sup and l2_sup > 0)))

            vtoks_out.append({
                "sym": vt["sym"], "l1_token": vt["l1"], "l2_token": vt["l2"],
                "l1_deposits": dep_fmt, "l1_balance": bal_fmt, "status": status,
                "extra_mirrors_active": extra_cnt,
                "l1_is_proxy": bool(t_impl or t_adm), "l1_proxy_admin": t_adm, "l1_proxy_admin_owner": t_adm_own,
                "l1_token_owner": t_tok_own, "l1_timelock_sec": t_delay,
                "l2_status": l2i.get("status"), "l2_total_supply": sup_fmt, "l2_overmint": l2_overmint,
                "l2_proxy_bypass": l2_bypass, "l2_control": l2i.get("control_label"), "l2_control_addr": l2i.get("control_addr"),
            })

            if status == "DEFICIT":
                anomalies.append({"risk": "DRAIN", "severity": "CRITICAL", "rule": "DRAIN_VAULT_DEFICIT", "chain": name, "detail": f"{vt['sym']} L1 balanceOf={bal_fmt:,.4f} < deposits={dep_fmt:,.4f} (DEFICIT -{(tot_dep-bal)/dec_div:,.4f})"})
            if l2_bypass:
                l2_del = l2i.get("delay")
                sev = "CRITICAL" if (l2_del is None or l2_del == 0) else "WARNING"
                anomalies.append({"risk": "DRAIN", "severity": sev, "rule": "DRAIN_L2_TOKEN_PROXY_BYPASS", "chain": name, "detail": f"{vt['sym']} (L1_bal={bal_fmt:,.2f}, L2_sup={sup_fmt:,.2f}) controlled on L2 by {l2i.get('control_label')} ({l2i.get('control_addr')}) bypassing L1 Security Council"})
            if l2_overmint:
                anomalies.append({"risk": "DRAIN", "severity": "CRITICAL", "rule": "DRAIN_L2_OVERMINT_UNBACKED", "chain": name, "detail": f"{vt['sym']} L2 totalSupply={sup_fmt:,.2f} > L1 deposits={dep_fmt:,.2f} / balanceOf={bal_fmt:,.2f}"})
            if extra_cnt > 0:
                anomalies.append({"risk": "DRAIN", "severity": "WARNING", "rule": "DRAIN_MULTI_MIRROR_SHARED_POOL", "chain": name, "detail": f"{vt['sym']} ({bal_fmt:,.2f}) shared across {1+extra_cnt} active L2 mirrors (sum deposits={dep_fmt:,.2f})"})
            if (t_impl or t_adm) and bal >= dec_div:
                sev = "CRITICAL" if p_paused else "WARNING"
                own_tag = ""
                if t_tok_gov and t_tok_gov["kind"] == "GNOSIS_SAFE":
                    own_tag = f" + token.owner=Safe {t_tok_gov['safe_threshold']}/{t_tok_gov['safe_owners_count']} ({t_tok_own})"
                elif t_tok_own:
                    own_tag = f" + token.owner={t_tok_own}"
                anomalies.append({"risk": "DRAIN", "severity": sev, "rule": "DRAIN_UPGRADEABLE_VAULT_TOKEN", "chain": name, "detail": f"{vt['sym']} ({bal_fmt:,.2f}) LIVE L1 EIP-1967 proxy (admin={t_adm}, {fmt_sec(t_delay)}{own_tag})"})

        if gov:
            if gov["kind"] == "EOA":
                anomalies.append({"risk": "DRAIN", "severity": "CRITICAL", "rule": "DRAIN_SINGLE_EOA_ADMIN", "chain": name, "detail": f"Single EOA admin {gov['address']}"})
            elif gov["is_bricked_by_burn"]:
                anomalies.append({"risk": "FREEZE", "severity": "CRITICAL", "rule": "FREEZE_BRICKED_BURN_SAFE", "chain": name, "detail": f"{gov['safe_threshold']}/{gov['safe_owners_count']} Safe ({gov['address']}) contains 0x...dEaD (permanently bricked)"})
            elif not gov["timelock_min_delay_sec"]:
                sub = f" [nested: {' + '.join(gov['nested_safes'])}]" if gov["nested_safes"] else ""
                anomalies.append({"risk": "DRAIN", "severity": "WARNING", "rule": "DRAIN_ZERO_TIMELOCK_UPGRADE", "chain": name, "detail": f"LIVE {gov['kind']} {gov['safe_threshold']}/{gov['safe_owners_count']}{sub} ({gov['address']}) with 0s Timelock"})

        if ora_arch == "LEGACY_ORACLE" and ((ora_fin is not None and ora_fin < 604800) or ora_prop_code_b == 0):
            anomalies.append({"risk": "DRAIN", "severity": "WARNING", "rule": "DRAIN_LEGACY_ORACLE_WEAK_WINDOW", "chain": name, "detail": f"finPeriod={ora_fin}s, PROPOSER={ora_prop} (code={ora_prop_code_b}B, paused={p_paused})"})
        if p_7702 is not None and sb_7702 is not None and p_7702 != sb_7702:
            anomalies.append({"risk": "DRAIN", "severity": "WARNING", "rule": "DRAIN_INTRA_CHAIN_7702_MIX", "chain": name, "detail": f"Portal 7702={p_7702} vs L1_SB 7702={sb_7702}"})

        if p_paused is True and dep_status == "OPEN":
            anomalies.append({"risk": "FREEZE", "severity": "CRITICAL", "rule": "FREEZE_PAUSED_BUT_DEPOSIT_OPEN", "chain": name, "detail": f"paused=True but depositTransaction=OPEN ({portal})"})
        if ora_age_h is not None and ora_age_h >= 168:
            anomalies.append({"risk": "FREEZE", "severity": "CRITICAL", "rule": "FREEZE_ORACLE_STALE_CRITICAL", "chain": name, "detail": f"Oracle stale for {round(ora_age_h/24, 1)} days (l2Block={ora_blk})"})

        extra_vaults = []
        if cid == 81457:
            for vlabel, vaddr in BLAST_VAULTS:
                vwei = w2uint(res_ok(r4.get(f"bx:{vaddr}:eth"))) or 0
                vown = w2addr(res_ok(r4.get(f"bx:{vaddr}:own")))
                vgov = summarize_gov(vown)
                toks = {}
                for tsym, _, tdec in L1_TOKENS:
                    tv = w2uint(res_ok(r4.get(f"bx:{vaddr}:tok:{tsym}"))) or 0
                    if tv > 0:
                        toks[tsym] = round(tv / (10 ** tdec), 4)
                extra_vaults.append({"label": vlabel, "address": vaddr, "eth": round(vwei / 1e18, 4), "tokens": toks, "owner_gov": vgov})
                if vgov and vgov["is_bricked_by_burn"]:
                    anomalies.append({"risk": "FREEZE", "severity": "WARNING", "rule": "FREEZE_EXTRA_VAULT_BRICKED", "chain": name, "detail": f"{vlabel} owner Safe ({vown}) also contains 0x...dEaD (bricked)"})

        results.append({
            "chain_id": cid, "chain_name": name, "portal": portal, "portal_impl": p_impl,
            "portal_version": p_ver, "l1_sb": sb, "l1_sb_impl": sb_impls[cid], "l1_sb_version": sb_vers[cid],
            "portal_paused": p_paused, "deposit_status": dep_status,
            "oracle_arch": ora_arch, "oracle_age_hours": ora_age_h, "oracle_l2_block": ora_blk,
            "governance": gov, "eth_lockbox": lb, "eth_lockbox_eth": lb_eth, "eth_lockbox_auth": lb_auth,
            "portal_eth": p_eth, "portal_has_7702": p_7702, "l1_sb_has_7702": sb_7702,
            "vault_tokens": vtoks_out, "extra_vaults": extra_vaults,
        })

    # Deep Protocol Checks (strictly read-only): Silent L1ChugSplashProxy + AggregateVerifier (gt=621) TEE-only / EOA manager
    upgraded_topic = "bc7cd75a20ee27fd9adebab32041f755214dbc6bffa90cc0225b39da2e5c2d3b"
    p7: List[Tuple[str, str, List[Any]]] = []
    for ch in CHAINS:
        cid, sb = ch["chain_id"], ch["l1_sb"]
        p7.append((f"{cid}:sb_pcode", "eth_getCode", [sb, tag]))
        if portals[cid]:
            p7.append((f"{cid}:rgt", "eth_call", [{"to": portals[cid], "data": "0x3c9f397c"}, tag]))
            p7.append((f"{cid}:findel", "eth_call", [{"to": portals[cid], "data": "0x952b2797"}, tag]))
    r7 = c.batch(p7)
    for ch in CHAINS:
        cid, name, sb = ch["chain_id"], ch["name"], ch["l1_sb"]
        sb_pcode = (res_ok(r7.get(f"{cid}:sb_pcode")) or "0x").lower()
        ch_res = next((x for x in results if x["chain_id"] == cid), None)
        has_def = bool(ch_res and any(v["status"] == "DEFICIT" for v in ch_res["vault_tokens"]))
        if len(sb_pcode) > 2 and upgraded_topic not in sb_pcode and has_def:
            anomalies.append({"risk": "DRAIN", "severity": "CRITICAL", "rule": "DRAIN_SILENT_CHUGSPLASH_DEFICIT", "chain": name, "detail": f"L1_SB proxy {sb} lacks EIP-1967 Upgraded event topic (silent Multicall3 swap blind spot) + live DEFICIT"})
        rgt = w2uint(res_ok(r7.get(f"{cid}:rgt")))
        dgf = w2addr(res_ok(r3.get(f"{cid}:p_dgf")))
        if rgt == 621 and dgf:
            fin_del = w2uint(res_ok(r7.get(f"{cid}:findel")))
            agg_impl = w2addr(res_ok(c.call_one("eth_call", [{"to": dgf, "data": "0x1b685b9e" + p32_uint(621)}, tag])))
            if agg_impl:
                ra = c.batch([
                    ("pt", "eth_call", [{"to": agg_impl, "data": "0x10fbee28"}, tag]),
                    ("tv", "eth_call", [{"to": agg_impl, "data": "0x1f837574"}, tag]),
                ])
                pt = w2uint(res_ok(ra.get("pt")))
                tv = w2addr(res_ok(ra.get("tv")))
                gc = w2uint(res_ok(r4.get(f"{cid}:dgf_cnt"))) or 0
                s_idxs = [gc - d for d in (1, 5, 15, 30, 50) if gc - d >= 0]
                rg = c.batch([(f"g:{i}", "eth_call", [{"to": dgf, "data": "0xbb8aa1fc" + p32_uint(i)}, tag]) for i in s_idxs])
                g_proxies = []
                for i in s_idxs:
                    raw = res_ok(rg.get(f"g:{i}"))
                    if raw and len(raw) >= 2 + 192 and int(raw[2:66], 16) == 621:
                        g_proxies.append("0x" + raw[2 + 128 + 24:2 + 192].lower())
                rp_q: List[Tuple[str, str, List[Any]]] = []
                for gi, gp in enumerate(g_proxies):
                    rp_q.append((f"pc:{gi}", "eth_call", [{"to": gp, "data": "0xaddecc06"}, tag]))
                    rp_q.append((f"tp:{gi}", "eth_call", [{"to": gp, "data": "0x1ee5d7c8"}, tag]))
                    rp_q.append((f"zp:{gi}", "eth_call", [{"to": gp, "data": "0x74f8bf32"}, tag]))
                rp = c.batch(rp_q) if rp_q else {}
                sampled = tee_only = zk_cnt = 0
                for gi in range(len(g_proxies)):
                    pcv = w2uint(res_ok(rp.get(f"pc:{gi}")))
                    tpv = w2addr(res_ok(rp.get(f"tp:{gi}")))
                    zpv = w2addr(res_ok(rp.get(f"zp:{gi}")))
                    if pcv is not None:
                        sampled += 1
                        if zpv:
                            zk_cnt += 1
                        elif tpv and pcv == 1:
                            tee_only += 1
                reg = w2addr(res_ok(c.call_one("eth_call", [{"to": tv, "data": "0x18efb9c2"}, tag]))) if tv else None
                reg_mgr = None
                mgr_code_b = None
                sig_cnt = None
                if reg:
                    rr = c.batch([
                        ("mgr", "eth_call", [{"to": reg, "data": "0x481c6a75"}, tag]),
                        ("sigs", "eth_call", [{"to": reg, "data": "0x94b2822f"}, tag]),
                    ])
                    reg_mgr = w2addr(res_ok(rr.get("mgr")))
                    sig_cnt = len(decode_addr_array(res_ok(rr.get("sigs"))))
                    if reg_mgr:
                        mc = res_ok(c.call_one("eth_getCode", [reg_mgr, tag])) or "0x"
                        mgr_code_b = max(0, (len(mc) - 2) // 2)
                if pt == 1 and sampled > 0 and zk_cnt == 0:
                    anomalies.append({"risk": "DRAIN", "severity": "CRITICAL", "rule": "DRAIN_PROOF_SINGLE_TEE_ONLY", "chain": name, "detail": f"AggregateVerifier gt=621 PROOF_THRESHOLD=1, finalityDelay={fin_del}s, zkProofs=0/{sampled} (teeOnly={tee_only}, signers={sig_cnt})"})
                if reg and reg_mgr and mgr_code_b == 0:
                    anomalies.append({"risk": "FREEZE", "severity": "CRITICAL", "rule": "FREEZE_TEE_REGISTRY_EOA_MANAGER", "chain": name, "detail": f"TEE_PROVER_REGISTRY ({reg}) manager() is single EOA {reg_mgr} (0B) -> can deregisterSigner() all {sig_cnt} TEE signers"})

    for lb_addr, chs in lockbox_map.items():
        if len(chs) > 1:
            lb_wei = w2uint(res_ok(r4.get(f"lb:{lb_addr}:eth"))) or 0
            anomalies.append({"risk": "DRAIN", "severity": "CRITICAL", "rule": "DRAIN_SHARED_ETH_LOCKBOX", "chain": "+".join(chs), "detail": f"Shared ETHLockbox {lb_addr} ({lb_wei/1e18:,.2f} ETH)"})

    if pectra_chains:
        anomalies.append({"risk": "DRAIN", "severity": "WARNING", "rule": "DRAIN_7702_RELAY_EXEMPT", "chain": f"{len(pectra_chains)} chains", "detail": f"Relayed EIP-7702 bypasses L1->L2 aliasing on: {', '.join(pectra_chains)}"})

    order = {"DRAIN": 0, "FREEZE": 1}
    sev_order = {"CRITICAL": 0, "WARNING": 1, "INFO": 2}
    rule_prio = {
        "DRAIN_VAULT_DEFICIT": 0, "DRAIN_SILENT_CHUGSPLASH_DEFICIT": 1, "DRAIN_PROOF_SINGLE_TEE_ONLY": 2,
        "DRAIN_L2_TOKEN_PROXY_BYPASS": 3, "DRAIN_L2_OVERMINT_UNBACKED": 4, "DRAIN_UPGRADEABLE_VAULT_TOKEN": 5,
        "DRAIN_SHARED_ETH_LOCKBOX": 6, "DRAIN_SINGLE_EOA_ADMIN": 7, "DRAIN_MULTI_MIRROR_SHARED_POOL": 8,
    }
    anomalies.sort(key=lambda x: (order[x["risk"]], sev_order[x["severity"]], rule_prio.get(x["rule"], 50)))

    c.close()
    return {
        "schema_version": 3,
        "l1_block": blk,
        "l1_block_timestamp": blk_ts,
        "duration_sec": round(time.time() - t0, 2),
        "no_cheat_guarantee": {"state_overrides": False, "validation_false": False, "spoofed_from": False},
        "chains": results,
        "anomalies": anomalies,
    }

def main() -> None:
    ap = argparse.ArgumentParser(description="OP Stack & Blast No-Cheat L1<->L2 Drain Auditor v3")
    ap.add_argument("--l1-rpc", default=os.environ.get("L1_RPC", DEFAULT_L1_RPC))
    ap.add_argument("--block", type=int, default=None, help="Optional pinned L1 block number")
    ap.add_argument("--out", default=".", help="Output directory")
    ap.add_argument("--drain-only", action="store_true", help="Filter console output to DRAIN findings only (default prints ALL: DRAIN + FREEZE)")
    ap.add_argument("--diff", default=None, help="Optional previous JSON snapshot to compare against")
    args = ap.parse_args()

    rep = run_audit(args.l1_rpc, args.block)
    os.makedirs(args.out, exist_ok=True)
    jp = os.path.join(args.out, f"no_cheat_facts_v3_block{rep['l1_block']}.json")
    with open(jp, "w", encoding="utf-8") as f:
        json.dump(rep, f, indent=2, ensure_ascii=False)

    drain_list = [a for a in rep["anomalies"] if a["risk"] == "DRAIN"]
    freeze_list = [a for a in rep["anomalies"] if a["risk"] == "FREEZE"]
    print(f"\\n=== No-Cheat L1<->L2 Audit v3 (L1 #{rep['l1_block']} | {rep['duration_sec']}s | DRAIN={len(drain_list)} / FREEZE={len(freeze_list)}) ===")
    print("--- [DRAIN / 流出系リスク] ---")
    for a in drain_list:
        print(f"  [DRAIN ][{a['severity']:8s}] {a['rule']} | {a['chain']} -> {a['detail']}")
    if not args.drain_only:
        print("--- [FREEZE / 凍結系リスク] ---")
        for a in freeze_list:
            print(f"  [FREEZE][{a['severity']:8s}] {a['rule']} | {a['chain']} -> {a['detail']}")
    print(f"Saved: {jp}")

    if args.diff and os.path.exists(args.diff):
        with open(args.diff, "r", encoding="utf-8") as f:
            prev = json.load(f)
        prev_map = {x["chain_id"]: x for x in prev.get("chains", [])}
        print(f"\\n=== Snapshot Diff vs {args.diff} (L1 #{prev.get('l1_block')} -> #{rep['l1_block']}) ===")
        diffs = 0
        for row in rep["chains"]:
            old = prev_map.get(row["chain_id"])
            if not old:
                continue
            for k in ("portal_impl", "l1_sb_impl", "portal_paused", "deposit_status", "eth_lockbox"):
                if old.get(k) != row.get(k):
                    diffs += 1
                    print(f"  [DIFF] {row['chain_name']} | {k}: {old.get(k)} -> {row.get(k)}")
            if (old.get("governance") or {}).get("address") != (row.get("governance") or {}).get("address"):
                diffs += 1
                print(f"  [DIFF] {row['chain_name']} | governance.address changed")
        if diffs == 0:
            print("  No structural changes detected.")

if __name__ == "__main__":
    main()
`;
}
