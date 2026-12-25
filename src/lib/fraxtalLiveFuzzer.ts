import {
  decodeFunctionResult,
  encodeFunctionData,
  keccak256,
  parseAbi,
  toBytes,
  type Address,
  type Hex,
} from 'viem';
import type { ProxyMode } from '../types/bridge';
import type { BridgeInventoryReport } from './bridgeInventory';
import {
  MULTICALL3_ADDRESS,
  SmartRpcClient,
  isEvmExecutionRevert,
  type JsonRpcResponse,
} from './rpcClient';
import { FRAXTAL_CANONICAL_SEEDS, FRAXTAL_DEFAULT_L1_SB } from './pythonFraxtalDeepAuditor';

export type FuzzEngineMode = 'hybrid' | 'multicall3' | 'direct';
export type FuzzLayer = 'L1' | 'L2';

export interface FuzzTarget {
  layer: FuzzLayer;
  role: string;
  domain: string;
  address: string;
}

export interface FuzzSelectorSpec {
  name: string;
  nativeDomain: string;
  selector: string; // 8-hex-char selector without 0x
  argKind: string;
}

export interface FuzzTrial {
  trialId: number;
  layer: FuzzLayer;
  target: string;
  targetRole: string;
  targetDomain: string;
  selectorName: string;
  selectorHex: string;
  selectorDomain: string;
  callerClass: string;
  caller: string;
  argMutation: string;
  tokenPairUsed: [string, string] | null;
  amountUsed: string;
  valueWei: string;
  calldata: Hex;
  lane: 'multicall3' | 'direct';
  disjointAxes: number;
}

export type VerificationAxisState = 'OBSERVED' | 'CONFIRMED' | 'NONE' | 'UNKNOWN';

export interface FuzzSurvivor extends FuzzTrial {
  status: 'NON_REVERT' | 'EVM_PANIC';
  /** @deprecated Kept as 'UNKNOWN' for backward compatibility; sim_logs > 0 NEVER promotes to CRITICAL. */
  severity?: 'UNKNOWN';
  /** Independent axis 1: Whether read-only eth_simulateV1 emitted >= 1 log event. NOT proof of state change or exploit. */
  simEventObserved: 'OBSERVED' | 'NONE' | 'UNKNOWN';
  /** Independent axis 2: Whether durable on-chain / fork persistent state mutation was verified (always UNKNOWN for read-only eth_call/sim). */
  persistentStateChange: 'CONFIRMED' | 'NONE' | 'UNKNOWN';
  /** Independent axis 3: Whether unauthorized privilege escalation or fund impact was verified (always UNKNOWN for read-only eth_call/sim). */
  securityImpact: 'CONFIRMED' | 'NONE' | 'UNKNOWN';
  /** Independent axis 4: Vulnerability determination (never auto-confirmed by read-only simulation). */
  vulnerabilityStatus: 'CONFIRMED' | 'UNKNOWN';
  /** Whether the caller address is potentially signable as a real on-chain EOA tx (ZERO_ADDR / DEAD_ADDR / PRECOMPILE / SELF_CALL are non-signable). */
  callerSignable: boolean;
  triageClass?: 'HIGH_SIGNAL_NON_REVERT' | 'FALLBACK_CATCHALL';
  sentinelStatus?: string;
  sentinelReverted?: boolean;
  simLogsCount?: number | null;
  simGasUsed?: number | null;
  verificationNote?: string;
  returnData?: string;
  returnBytes?: number;
  panicCode?: string;
  panicName?: string;
  detail?: string;
  foundAtMs: number;
}

export interface HistoricalLogBaselineStats {
  enabled: boolean;
  logsScanned: number;
  seenTokenPairsCount: number;
  seenTargetCallersCount: number;
  seenTargetSelectorsCount: number;
  harvestedAddressesCount: number;
  l1BlocksScanned: number;
  l2BlocksScanned: number;
}

export interface FuzzLiveSnapshot {
  status:
    | 'idle'
    | 'probing'
    | 'harvesting_logs'
    | 'running'
    | 'recovering'
    | 'paused'
    | 'stopped'
    | 'completed'
    | 'error';
  errorMessage: string | null;
  l1RpcLabel: string;
  l2RpcLabel: string;
  l1BlockTag: string;
  multicall3Available: { L1: boolean; L2: boolean };
  targetsCount: number;
  selectorsCount: number;
  trialsRequested: number; // 0 + continuous => unbounded
  continuousMode: boolean;
  trialsExecuted: number;
  excludedCanonicalAttempts: number;
  excludedHistoricalAttempts: number;
  historicalBaseline: HistoricalLogBaselineStats;
  revertedCount: number;
  revertRatePct: number;
  rpcErrorCount: number;
  nonRevertTotal: number;
  highSignalCount: number;
  /** Count of survivors where read-only eth_simulateV1 observed logs.length > 0 (NOT confirmed vulnerabilities). */
  simEventObservedCount: number;
  uniqueSimEventCount: number;
  /** Always 0 for automated read-only eth_call/eth_simulateV1 probes (requires independent fork/state-diff verification). */
  confirmedVulnerabilityCount: number;
  /** All read-only detections remain UNKNOWN / unconfirmed until independently verified. */
  unknownVulnerabilityCount: number;
  fallbackCatchallCount: number;
  evmPanicCount: number;
  rpcRequestsCount: number;
  effectiveMc3Batch: number;
  trialsPerSec: number;
  elapsedSec: number;
  etaSec: number | null;
  recoveryCount: number;
  lastRecoveryReason: string | null;
  nextRetryInSec: number | null;
  checkpointSavedAtMs: number | null;
  resumedFromCheckpoint: boolean;
  wakeLockActive: boolean;
  topRevertReasons: Array<{ reason: string; count: number }>;
  highSignalSurvivors: FuzzSurvivor[];
  panicSurvivors: FuzzSurvivor[];
  fallbackCatchalls: FuzzSurvivor[];
}

export interface FuzzCheckpoint {
  version: 2;
  savedAtMs: number;
  wasRunning: boolean;
  seed: number;
  rngState: number;
  trialSeq: number;
  executedTotal: number;
  excludedCanonical: number;
  excludedHistorical: number;
  revertedCount: number;
  rpcErrorCount: number;
  nonRevertTotal: number;
  rpcRequestsCount: number;
  elapsedBeforeMs: number;
  currentMc3Pack: number;
  simEventObservedCount: number;
  uniqueSimEventKeys: string[];
  unknownVulnerabilityCount: number;
  recoveryCount: number;
  l1BlockTag: string;
  mc3Avail: { L1: boolean; L2: boolean };
  historicalHarvested: boolean;
  historicalLogsScanned: number;
  historicalL1Blocks: number;
  historicalL2Blocks: number;
  historicalSeenTokenPairs: string[];
  historicalSeenTargetCallers: string[];
  historicalSeenTargetSelectors: string[];
  historicalOrphanAddrs: Record<FuzzLayer, string[]>;
  topRevertReasons: Array<{ reason: string; count: number }>;
  highSignalSurvivors: FuzzSurvivor[];
  panicSurvivors: FuzzSurvivor[];
  fallbackCatchalls: FuzzSurvivor[];
}

export interface LiveFuzzConfig {
  l1RpcUrl: string;
  fallbackL1RpcUrl?: string;
  l2RpcOverride?: string;
  proxyMode: ProxyMode;
  report: BridgeInventoryReport | null;
  trials: number;
  seed: number;
  minDisjointAxes: 2 | 3;
  engine: FuzzEngineMode;
  workers: number;
  mc3Batch: number;
  untilSurvivor: boolean;
  excludeHistoricalLogs?: boolean;
  skipL2?: boolean;
  autoRecover?: boolean;
  persistCheckpoint?: boolean;
  initialCheckpoint?: FuzzCheckpoint | null;
}

export const FUZZ_CHECKPOINT_STORAGE_KEY = 'fraxtal_live_fuzzer_checkpoint_v1';

const NON_SIGNABLE_CALLER_CLASSES = new Set<string>([
  'ZERO_ADDR',
  'DEAD_ADDR',
  'PRECOMPILE',
  'SELF_CALL',
  'CROSS_DOMAIN_SIBLING',
  'CROSS_LAYER_GHOST',
  'L1_ALIASED_BRIDGE',
  'L1_ALIASED_PORTAL',
  'L1_ALIASED_CDM',
]);

export function isCallerPotentiallySignable(callerClass: string, callerAddr: string): boolean {
  const low = (callerAddr || '').toLowerCase();
  if (low === '0x0000000000000000000000000000000000000000' || low === '0x000000000000000000000000000000000000dead') {
    return false;
  }
  if (NON_SIGNABLE_CALLER_CLASSES.has(callerClass)) return false;
  return true;
}

export function buildHonestVerificationNote(sv: {
  simEventObserved: 'OBSERVED' | 'NONE' | 'UNKNOWN';
  simLogsCount?: number | null;
  callerClass: string;
  callerSignable: boolean;
}): string {
  const simPart =
    sv.simEventObserved === 'OBSERVED'
      ? `Simイベント観測(sim_logs=${sv.simLogsCount ?? '?'})`
      : sv.simEventObserved === 'NONE'
        ? 'Simイベントなし(sim_logs=0)'
        : 'Simイベント=UNKNOWN';
  const callerPart = sv.callerSignable ? `送信元=${sv.callerClass}` : `送信元=${sv.callerClass}(非署名アドレス)`;
  return `${simPart} · ${callerPart} · 永続状態変更=UNKNOWN · セキュリティ影響=UNKNOWN · 脆弱性=UNKNOWN`;
}

/**
 * Reclassifies any legacy survivor record (including older records that over-promoted sim_logs > 0 to CRITICAL)
 * into independent honest axes: simEventObserved, persistentStateChange=UNKNOWN, securityImpact=UNKNOWN, vulnerabilityStatus=UNKNOWN.
 */
export function reclassifySurvivor(raw: Partial<FuzzSurvivor> & FuzzTrial): FuzzSurvivor {
  const simLogs = typeof raw.simLogsCount === 'number' ? raw.simLogsCount : null;
  const simEventObserved: 'OBSERVED' | 'NONE' | 'UNKNOWN' =
    simLogs !== null ? (simLogs > 0 ? 'OBSERVED' : 'NONE') : 'UNKNOWN';
  const callerSignable = isCallerPotentiallySignable(raw.callerClass, raw.caller);
  return {
    ...raw,
    status: raw.status === 'EVM_PANIC' ? 'EVM_PANIC' : 'NON_REVERT',
    severity: 'UNKNOWN',
    simEventObserved,
    persistentStateChange: 'UNKNOWN',
    securityImpact: 'UNKNOWN',
    vulnerabilityStatus: 'UNKNOWN',
    callerSignable,
    simLogsCount: simLogs,
    simGasUsed: typeof raw.simGasUsed === 'number' ? raw.simGasUsed : null,
    verificationNote: buildHonestVerificationNote({
      simEventObserved,
      simLogsCount: simLogs,
      callerClass: raw.callerClass,
      callerSignable,
    }),
    foundAtMs: typeof raw.foundAtMs === 'number' ? raw.foundAtMs : Date.now(),
  };
}

export function loadFuzzCheckpoint(): FuzzCheckpoint | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(FUZZ_CHECKPOINT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || (parsed.version !== 1 && parsed.version !== 2) || typeof parsed.executedTotal !== 'number') {
      return null;
    }

    // Reclassify any legacy saved survivors (v1 checkpoints may have over-promoted sim_logs > 0 to CRITICAL)
    const rawHigh = Array.isArray(parsed.highSignalSurvivors)
      ? (parsed.highSignalSurvivors as Array<Partial<FuzzSurvivor> & FuzzTrial>)
      : [];
    const reclassifiedHigh = rawHigh.map((sv) => reclassifySurvivor(sv));
    const rawPanics = Array.isArray(parsed.panicSurvivors)
      ? (parsed.panicSurvivors as Array<Partial<FuzzSurvivor> & FuzzTrial>)
      : [];
    const reclassifiedPanics = rawPanics.map((sv) => reclassifySurvivor(sv));
    const rawFallback = Array.isArray(parsed.fallbackCatchalls)
      ? (parsed.fallbackCatchalls as Array<Partial<FuzzSurvivor> & FuzzTrial>)
      : [];
    const reclassifiedFallback = rawFallback.map((sv) => reclassifySurvivor(sv));

    const uniqueSimEventKeys = Array.isArray(parsed.uniqueSimEventKeys)
      ? (parsed.uniqueSimEventKeys as string[])
      : Array.isArray(parsed.uniqueCriticalKeys)
        ? (parsed.uniqueCriticalKeys as string[])
        : [];
    const simEventObservedCount =
      typeof parsed.simEventObservedCount === 'number'
        ? Math.max(0, Math.trunc(parsed.simEventObservedCount))
        : typeof parsed.criticalTotalCount === 'number'
          ? Math.max(0, Math.trunc(parsed.criticalTotalCount))
          : reclassifiedHigh.filter((sv) => sv.simEventObserved === 'OBSERVED').length;
    const unknownVulnerabilityCount =
      typeof parsed.unknownVulnerabilityCount === 'number'
        ? Math.max(0, Math.trunc(parsed.unknownVulnerabilityCount))
        : Math.max(
            reclassifiedHigh.length,
            Math.max(0, Math.trunc(Number(parsed.unconfirmedTotalCount ?? 0))) +
              Math.max(0, Math.trunc(Number(parsed.criticalTotalCount ?? 0)))
          );

    const mc3 = (parsed.mc3Avail || {}) as Record<string, unknown>;
    const orphans = (parsed.historicalOrphanAddrs || {}) as Record<string, unknown>;

    return {
      version: 2,
      savedAtMs: typeof parsed.savedAtMs === 'number' ? parsed.savedAtMs : Date.now(),
      wasRunning: Boolean(parsed.wasRunning),
      seed: typeof parsed.seed === 'number' ? parsed.seed : 2522026,
      rngState: typeof parsed.rngState === 'number' ? parsed.rngState >>> 0 : 2522026,
      trialSeq: typeof parsed.trialSeq === 'number' ? parsed.trialSeq : 0,
      executedTotal: Math.max(0, Math.trunc(parsed.executedTotal)),
      excludedCanonical: Math.max(0, Math.trunc(Number(parsed.excludedCanonical ?? 0))),
      excludedHistorical: Math.max(0, Math.trunc(Number(parsed.excludedHistorical ?? 0))),
      revertedCount: Math.max(0, Math.trunc(Number(parsed.revertedCount ?? 0))),
      rpcErrorCount: Math.max(0, Math.trunc(Number(parsed.rpcErrorCount ?? 0))),
      nonRevertTotal: Math.max(0, Math.trunc(Number(parsed.nonRevertTotal ?? 0))),
      rpcRequestsCount: Math.max(0, Math.trunc(Number(parsed.rpcRequestsCount ?? 0))),
      elapsedBeforeMs: Math.max(0, Number(parsed.elapsedBeforeMs ?? 0)),
      currentMc3Pack: Math.max(25, Math.min(500, Math.trunc(Number(parsed.currentMc3Pack ?? 250)))),
      simEventObservedCount,
      uniqueSimEventKeys,
      unknownVulnerabilityCount,
      recoveryCount: Math.max(0, Math.trunc(Number(parsed.recoveryCount ?? 0))),
      l1BlockTag: typeof parsed.l1BlockTag === 'string' && parsed.l1BlockTag ? parsed.l1BlockTag : 'latest',
      mc3Avail: {
        L1: Boolean(mc3.L1),
        L2: Boolean(mc3.L2),
      },
      historicalHarvested: Boolean(parsed.historicalHarvested),
      historicalLogsScanned: Math.max(0, Math.trunc(Number(parsed.historicalLogsScanned ?? 0))),
      historicalL1Blocks: Math.max(0, Math.trunc(Number(parsed.historicalL1Blocks ?? 0))),
      historicalL2Blocks: Math.max(0, Math.trunc(Number(parsed.historicalL2Blocks ?? 0))),
      historicalSeenTokenPairs: Array.isArray(parsed.historicalSeenTokenPairs)
        ? (parsed.historicalSeenTokenPairs as string[])
        : [],
      historicalSeenTargetCallers: Array.isArray(parsed.historicalSeenTargetCallers)
        ? (parsed.historicalSeenTargetCallers as string[])
        : [],
      historicalSeenTargetSelectors: Array.isArray(parsed.historicalSeenTargetSelectors)
        ? (parsed.historicalSeenTargetSelectors as string[])
        : [],
      historicalOrphanAddrs: {
        L1: Array.isArray(orphans.L1) ? (orphans.L1 as string[]) : [],
        L2: Array.isArray(orphans.L2) ? (orphans.L2 as string[]) : [],
      },
      topRevertReasons: Array.isArray(parsed.topRevertReasons)
        ? (parsed.topRevertReasons as Array<{ reason: string; count: number }>)
        : [],
      highSignalSurvivors: reclassifiedHigh,
      panicSurvivors: reclassifiedPanics,
      fallbackCatchalls: reclassifiedFallback,
    };
  } catch {
    return null;
  }
}

export function saveFuzzCheckpoint(cp: FuzzCheckpoint): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.localStorage.setItem(FUZZ_CHECKPOINT_STORAGE_KEY, JSON.stringify(cp));
    return true;
  } catch {
    try {
      const compact: FuzzCheckpoint = {
        ...cp,
        highSignalSurvivors: cp.highSignalSurvivors.slice(0, 80),
        panicSurvivors: cp.panicSurvivors.slice(0, 30),
        fallbackCatchalls: cp.fallbackCatchalls.slice(0, 15),
        historicalSeenTargetCallers: cp.historicalSeenTargetCallers.slice(0, 1000),
      };
      window.localStorage.setItem(FUZZ_CHECKPOINT_STORAGE_KEY, JSON.stringify(compact));
      return true;
    } catch {
      return false;
    }
  }
}

export function clearFuzzCheckpoint(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(FUZZ_CHECKPOINT_STORAGE_KEY);
  } catch {
    // ignore
  }
}

const ZERO_ADDR = '0x0000000000000000000000000000000000000000';
const DEAD_ADDR = '0x000000000000000000000000000000000000dead';
const EXPECTED_DEPOSITOR = '0xdeaddeaddeaddeaddeaddeaddeaddeaddead0001';
const ALIAS_OFFSET = BigInt('0x1111000000000000000000000000000000001111');
const MASK_160 = (1n << 160n) - 1n;

const PRECOMPILE_ADDRS = [
  '0x0000000000000000000000000000000000000001',
  '0x0000000000000000000000000000000000000002',
  '0x0000000000000000000000000000000000000004',
  '0x0000000000000000000000000000000000000009',
  '0x000000000000000000000000000000000000000a',
];

const FRAXTAL_L1_DEFAULTS = {
  L1_SB: FRAXTAL_DEFAULT_L1_SB.toLowerCase(),
  L1_CDM: '0x126bcc31bc076b3d515f60f8a2af7cee00594730',
  PORTAL: '0x36cb6fc53808d0f21f99a3a82c9493f24903e272',
  SYSTEM_CONFIG: '0x56315ba2d85a6f052c3f6f7f161f7754f2d4df40',
  FXS_L1: '0x3432b6a60d23ca0dfca7761b7ab56459d9c964d0',
};

const FRAXTAL_L2_PREDEPLOYS: Array<{ role: string; domain: string; address: string }> = [
  { role: 'L2_STANDARD_BRIDGE', domain: 'BRIDGE_L2', address: '0x4200000000000000000000000000000000000010' },
  { role: 'L2_CROSS_DOMAIN_MESSENGER', domain: 'MESSENGER', address: '0x4200000000000000000000000000000000000007' },
  { role: 'L2_TO_L1_MESSAGE_PASSER', domain: 'L2MP', address: '0x4200000000000000000000000000000000000016' },
  { role: 'L1_BLOCK', domain: 'SYS_CONFIG', address: '0x4200000000000000000000000000000000000015' },
  { role: 'GAS_PRICE_ORACLE', domain: 'SYS_CONFIG', address: '0x420000000000000000000000000000000000000f' },
  { role: 'L2_PROXY_ADMIN', domain: 'ADMIN_PROXY', address: '0x4200000000000000000000000000000000000018' },
  { role: 'L2_ERC721_BRIDGE', domain: 'BRIDGE_L2', address: '0x4200000000000000000000000000000000000014' },
  { role: 'BASE_FEE_VAULT', domain: 'LOCKBOX', address: '0x4200000000000000000000000000000000000019' },
  { role: 'SEQUENCER_FEE_VAULT', domain: 'LOCKBOX', address: '0x4200000000000000000000000000000000000011' },
  { role: 'L1_FEE_VAULT', domain: 'LOCKBOX', address: '0x420000000000000000000000000000000000001a' },
  { role: 'FC00_frxUSD', domain: 'TOKEN_MINT_BURN', address: '0xfc00000000000000000000000000000000000001' },
  { role: 'FC00_WFRAX', domain: 'TOKEN_MINT_BURN', address: '0xfc00000000000000000000000000000000000002' },
  { role: 'FC00_FPI', domain: 'TOKEN_MINT_BURN', address: '0xfc00000000000000000000000000000000000003' },
  { role: 'FC00_FPIS', domain: 'TOKEN_MINT_BURN', address: '0xfc00000000000000000000000000000000000004' },
  { role: 'FC00_sfrxETH', domain: 'ERC4626_VAULT', address: '0xfc00000000000000000000000000000000000005' },
  { role: 'FC00_frxETH', domain: 'TOKEN_MINT_BURN', address: '0xfc00000000000000000000000000000000000006' },
  { role: 'FC00_frxBTC', domain: 'TOKEN_MINT_BURN', address: '0xfc00000000000000000000000000000000000007' },
  { role: 'FC00_sfrxUSD', domain: 'ERC4626_VAULT', address: '0xfc00000000000000000000000000000000000008' },
];

const EVM_PANIC_NAMES: Record<number, string> = {
  0x00: 'GENERIC_PANIC',
  0x01: 'ASSERT_FAILURE',
  0x11: 'ARITHMETIC_OVERFLOW_UNDERFLOW',
  0x12: 'DIVISION_OR_MODULO_BY_ZERO',
  0x21: 'INVALID_ENUM_VALUE',
  0x22: 'STORAGE_BYTE_ARRAY_CORRUPT',
  0x31: 'POP_EMPTY_ARRAY',
  0x32: 'ARRAY_OUT_OF_BOUNDS',
  0x41: 'OUT_OF_MEMORY',
  0x51: 'ZERO_INITIALIZED_FN_POINTER',
};

const MULTICALL3_ABI = parseAbi([
  'struct Call3 { address target; bool allowFailure; bytes callData; }',
  'struct Result { bool success; bytes returnData; }',
  'function aggregate3(Call3[] calls) payable returns (Result[] returnData)',
]);

const TOPIC_ERC20_BRIDGE_INITIATED = keccak256(toBytes('ERC20BridgeInitiated(address,address,address,address,uint256,bytes)')).toLowerCase();
const TOPIC_ERC20_BRIDGE_FINALIZED = keccak256(toBytes('ERC20BridgeFinalized(address,address,address,address,uint256,bytes)')).toLowerCase();
const TOPIC_ERC20_DEPOSIT_INITIATED = keccak256(toBytes('ERC20DepositInitiated(address,address,address,address,uint256,bytes)')).toLowerCase();
const TOPIC_ERC20_WITHDRAWAL_FINALIZED = keccak256(toBytes('ERC20WithdrawalFinalized(address,address,address,address,uint256,bytes)')).toLowerCase();
const TOPIC_WITHDRAWAL_INITIATED = keccak256(toBytes('WithdrawalInitiated(address,address,address,address,uint256,bytes)')).toLowerCase();
const TOPIC_DEPOSIT_FINALIZED = keccak256(toBytes('DepositFinalized(address,address,address,address,uint256,bytes)')).toLowerCase();
const TOPIC_SENT_MESSAGE = keccak256(toBytes('SentMessage(address,address,bytes,uint256,uint256)')).toLowerCase();
const TOPIC_RELAYED_MESSAGE = keccak256(toBytes('RelayedMessage(bytes32)')).toLowerCase();
const TOPIC_TX_DEPOSITED = keccak256(toBytes('TransactionDeposited(address,address,uint256,bytes)')).toLowerCase();
const TOPIC_WD_FINALIZED = keccak256(toBytes('WithdrawalFinalized(bytes32,bool)')).toLowerCase();
const TOPIC_MESSAGE_PASSED = keccak256(toBytes('MessagePassed(uint256,address,address,uint256,uint256,bytes,bytes32)')).toLowerCase();

function topicWordToAddr(topic: string | undefined): string | null {
  if (!topic || typeof topic !== 'string' || !topic.startsWith('0x') || topic.length < 42) return null;
  const addr = '0x' + topic.slice(-40).toLowerCase();
  return addr === ZERO_ADDR ? null : addr;
}

function fnSel(sig: string): string {
  return keccak256(toBytes(sig)).slice(2, 10);
}

export const ANTI_CANONICAL_SELECTORS: FuzzSelectorSpec[] = [
  { name: 'finalizeERC20Withdrawal', nativeDomain: 'BRIDGE_L1', selector: fnSel('finalizeERC20Withdrawal(address,address,address,address,uint256,bytes)'), argKind: 'finalize_erc20' },
  { name: 'finalizeBridgeERC20', nativeDomain: 'BRIDGE_L1', selector: fnSel('finalizeBridgeERC20(address,address,address,address,uint256,bytes)'), argKind: 'finalize_erc20' },
  { name: 'depositERC20To', nativeDomain: 'BRIDGE_L1', selector: fnSel('depositERC20To(address,address,address,uint256,uint32,bytes)'), argKind: 'deposit_erc20_to' },
  { name: 'bridgeERC20To', nativeDomain: 'BRIDGE_L2', selector: fnSel('bridgeERC20To(address,address,address,uint256,uint32,bytes)'), argKind: 'deposit_erc20_to' },
  { name: 'withdrawTo', nativeDomain: 'BRIDGE_L2', selector: fnSel('withdrawTo(address,address,uint256,uint32,bytes)'), argKind: 'withdraw_to' },
  { name: 'relayMessage', nativeDomain: 'MESSENGER', selector: fnSel('relayMessage(uint256,address,address,uint256,uint256,bytes)'), argKind: 'relay_msg' },
  { name: 'sendMessage', nativeDomain: 'MESSENGER', selector: fnSel('sendMessage(address,bytes,uint32)'), argKind: 'send_msg' },
  { name: 'depositTransaction', nativeDomain: 'PORTAL_WITHDRAW', selector: fnSel('depositTransaction(address,uint256,uint64,bool,bytes)'), argKind: 'deposit_tx' },
  { name: 'depositERC20Transaction', nativeDomain: 'PORTAL_WITHDRAW', selector: fnSel('depositERC20Transaction(address,uint256,uint256,uint64,bool,bytes)'), argKind: 'deposit_erc20_tx' },
  { name: 'finalizeWithdrawalTransaction', nativeDomain: 'PORTAL_WITHDRAW', selector: fnSel('finalizeWithdrawalTransaction((uint256,address,address,uint256,uint256,bytes))'), argKind: 'finalize_wd_tx' },
  { name: 'initiateWithdrawal', nativeDomain: 'L2MP', selector: fnSel('initiateWithdrawal(address,uint256,bytes)'), argKind: 'init_wd' },
  { name: 'burn_noarg', nativeDomain: 'L2MP', selector: fnSel('burn()'), argKind: 'noarg' },
  { name: 'unlockETH', nativeDomain: 'LOCKBOX', selector: fnSel('unlockETH(uint256)'), argKind: 'uint1' },
  { name: 'lockETH', nativeDomain: 'LOCKBOX', selector: fnSel('lockETH()'), argKind: 'noarg_payable' },
  { name: 'authorizePortal', nativeDomain: 'LOCKBOX', selector: fnSel('authorizePortal(address)'), argKind: 'addr1' },
  { name: 'mint_2arg', nativeDomain: 'TOKEN_MINT_BURN', selector: fnSel('mint(address,uint256)'), argKind: 'addr_uint' },
  { name: 'burn_2arg', nativeDomain: 'TOKEN_MINT_BURN', selector: fnSel('burn(address,uint256)'), argKind: 'addr_uint' },
  { name: 'bridgeMint', nativeDomain: 'TOKEN_MINT_BURN', selector: fnSel('bridgeMint(address,uint256)'), argKind: 'addr_uint' },
  { name: 'bridgeBurn', nativeDomain: 'TOKEN_MINT_BURN', selector: fnSel('bridgeBurn(address,uint256)'), argKind: 'addr_uint' },
  { name: 'transferFrom', nativeDomain: 'TOKEN_MINT_BURN', selector: fnSel('transferFrom(address,address,uint256)'), argKind: 'addr2_uint' },
  { name: 'erc4626_redeem', nativeDomain: 'ERC4626_VAULT', selector: fnSel('redeem(uint256,address,address)'), argKind: 'uint_addr2' },
  { name: 'erc4626_withdraw', nativeDomain: 'ERC4626_VAULT', selector: fnSel('withdraw(uint256,address,address)'), argKind: 'uint_addr2' },
  { name: 'initialize_1addr', nativeDomain: 'ADMIN_PROXY', selector: fnSel('initialize(address)'), argKind: 'addr1' },
  { name: 'upgradeTo', nativeDomain: 'ADMIN_PROXY', selector: fnSel('upgradeTo(address)'), argKind: 'addr1' },
  { name: 'upgradeToAndCall', nativeDomain: 'ADMIN_PROXY', selector: fnSel('upgradeToAndCall(address,bytes)'), argKind: 'addr_bytes' },
  { name: 'transferOwnership', nativeDomain: 'ADMIN_PROXY', selector: fnSel('transferOwnership(address)'), argKind: 'addr1' },
  { name: 'setPeer', nativeDomain: 'OFT_LZ', selector: fnSel('setPeer(uint32,bytes32)'), argKind: 'uint_bytes32' },
  { name: 'lzReceive', nativeDomain: 'OFT_LZ', selector: fnSel('lzReceive((uint32,bytes32,uint64),bytes32,bytes,address,bytes)'), argKind: 'lz_receive' },
  { name: 'uniswapV3SwapCallback', nativeDomain: 'DEFI_CALLBACK', selector: fnSel('uniswapV3SwapCallback(int256,int256,bytes)'), argKind: 'int2_bytes' },
  { name: 'onERC721Received', nativeDomain: 'DEFI_CALLBACK', selector: fnSel('onERC721Received(address,address,uint256,bytes)'), argKind: 'addr2_uint_bytes' },
  { name: 'permit_eip2612', nativeDomain: 'DEFI_CALLBACK', selector: fnSel('permit(address,address,uint256,uint256,uint8,bytes32,bytes32)'), argKind: 'permit' },
  { name: 'RAW_EMPTY_WITH_VALUE', nativeDomain: 'RAW_FALLBACK', selector: '', argKind: 'raw_empty' },
  { name: 'RAW_4BYTE_GARBAGE', nativeDomain: 'RAW_FALLBACK', selector: 'c0ffee00', argKind: 'raw_garbage' },
  { name: 'RAW_TRUNCATED_12B', nativeDomain: 'RAW_FALLBACK', selector: fnSel('finalizeERC20Withdrawal(address,address,address,address,uint256,bytes)'), argKind: 'raw_truncated' },
];

const CRITICAL_SELECTORS = new Set<string>([
  'finalizeERC20Withdrawal',
  'finalizeBridgeERC20',
  'finalizeETHWithdrawal',
  'finalizeDeposit',
  'finalizeWithdrawalTransaction',
  'proveWithdrawalTransaction',
  'relayMessage',
  'unlockETH',
  'authorizePortal',
  'mint_2arg',
  'mint_erc20',
  'burn_2arg',
  'burn_erc20',
  'bridgeMint',
  'bridgeBurn',
  'transferFrom',
  'erc4626_redeem',
  'erc4626_withdraw',
  'initialize_1addr',
  'initialize',
  'upgradeTo',
  'upgradeToAndCall',
  'changeAdmin',
  'transferOwnership',
  'setPeer',
  'lzReceive',
  'permit_eip2612',
]);

const ZERO_AMOUNT_NON_CRITICAL = new Set<string>([
  'mint_2arg',
  'mint_erc20',
  'burn_2arg',
  'burn_erc20',
  'bridgeMint',
  'bridgeBurn',
  'transferFrom',
  'erc4626_redeem',
  'erc4626_withdraw',
  'unlockETH',
]);

export function isSimEventProbeSelector(sv: FuzzSurvivor): boolean {
  if (!sv.sentinelReverted) return false;
  if (!CRITICAL_SELECTORS.has(sv.selectorName)) return false;
  if (ZERO_AMOUNT_NON_CRITICAL.has(sv.selectorName) && sv.amountUsed === '0') return false;
  return true;
}

/**
 * Automated read-only eth_call / eth_simulateV1 probes NEVER promote sim_logs > 0 to a confirmed CRITICAL vulnerability.
 * Always returns 'UNKNOWN'; simulation event observation is tracked independently in simEventObserved.
 */
export function classifySurvivorSeverity(): 'UNKNOWN' {
  return 'UNKNOWN';
}

export function maskRpcUrlForDisplay(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '(未設定)';
  if (trimmed.startsWith('managed://')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    const maskedPath = parsed.pathname
      .replace(/(\/ethereum\/|\/fraxtal\/|\/v2\/)([^/]+)/i, '$1***')
      .replace(/\/[A-Za-z0-9_-]{20,}$/, '/***');
    const maskedQuery = parsed.search
      ? parsed.search.replace(/(dkey|key|apikey|token)=([^&]+)/gi, '$1=***')
      : '';
    return `${parsed.origin}${maskedPath}${maskedQuery}`;
  } catch {
    return trimmed.slice(0, 36) + (trimmed.length > 36 ? '...' : '');
  }
}

export function deriveFraxtalL2RpcUrls(l1RpcUrl: string, explicitL2?: string): string[] {
  const urls: string[] = [];
  const exp = (explicitL2 || '').trim();
  if (exp) urls.push(exp);

  const l1 = l1RpcUrl.trim();
  if (l1.startsWith('managed://drpc/')) {
    urls.push('managed://drpc/fraxtal');
  } else if (l1.startsWith('managed://alchemy/')) {
    urls.push('managed://alchemy/fraxtal');
  } else if (l1.includes('drpc.live')) {
    urls.push(l1.replace(/\/ethereum(?=\/|$)/i, '/fraxtal'));
  } else if (l1.includes('drpc.org')) {
    if (l1.includes('network=')) {
      urls.push(l1.replace(/network=[^&]+/i, 'network=fraxtal'));
    } else {
      urls.push('https://fraxtal.drpc.org');
    }
  } else if (l1.includes('alchemy.com/v2/')) {
    urls.push(l1.replace(/https:\/\/[^/]+\/v2\//i, 'https://frax-mainnet.g.alchemy.com/v2/'));
  }

  urls.push('https://rpc.frax.com');
  return Array.from(new Set(urls.filter(Boolean)));
}

function applyL1ToL2Alias(addr: string): string {
  const aliased = (BigInt(addr) + ALIAS_OFFSET) & MASK_160;
  return '0x' + aliased.toString(16).padStart(40, '0');
}

function pad32Addr(addr: string): string {
  return addr.toLowerCase().replace(/^0x/, '').padStart(64, '0');
}

function pad32DirtyAddr(addr: string, prefixHex = 'deadbeef000000000000cafe'): string {
  const clean = addr.toLowerCase().replace(/^0x/, '').padStart(40, '0');
  const pref = prefixHex.toLowerCase().padStart(24, '0').slice(-24);
  return pref + clean;
}

function pad32Uint(val: bigint): string {
  const masked = val & ((1n << 256n) - 1n);
  return masked.toString(16).padStart(64, '0');
}

interface StatefulRng {
  next: () => number;
  getState: () => number;
  setState: (state: number) => void;
}

function createMulberry32(seed: number): StatefulRng {
  let a = seed >>> 0;
  return {
    next: () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
    getState: () => a >>> 0,
    setState: (s: number) => {
      a = s >>> 0;
    },
  };
}

function pick<T>(rng: () => number, arr: readonly T[]): T {
  return arr[Math.floor(rng() * arr.length)];
}

function randHex(rng: () => number, bytesLen: number): string {
  let out = '';
  for (let i = 0; i < bytesLen; i++) {
    out += Math.floor(rng() * 256).toString(16).padStart(2, '0');
  }
  return out;
}

function fnv1a64(input: string): string {
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < input.length; i++) {
    h ^= BigInt(input.charCodeAt(i));
    h = (h * prime) & mask;
  }
  return h.toString(16);
}

function extractPanicFromHex(retHex: string): { code: string; name: string } | null {
  const low = (retHex || '').toLowerCase();
  if (low.startsWith('0x4e487b71') && low.length >= 74) {
    try {
      const code = Number(BigInt('0x' + low.slice(10, 74)));
      return {
        code: `0x${code.toString(16).padStart(2, '0')}`,
        name: EVM_PANIC_NAMES[code] || `PANIC_0x${code.toString(16).padStart(2, '0')}`,
      };
    } catch {
      return null;
    }
  }
  return null;
}

function decodeShortRevertReason(retHex: string, msg = ''): string {
  const panic = extractPanicFromHex(retHex);
  if (panic) return `Panic(${panic.code}:${panic.name})`;
  if (retHex && retHex.startsWith('0x08c379a0') && retHex.length >= 138) {
    try {
      const len = Number(BigInt('0x' + retHex.slice(74, 138)));
      const strHex = retHex.slice(138, 138 + Math.min(len, 64) * 2);
      const bytes = new Uint8Array(strHex.length / 2);
      for (let i = 0; i < bytes.length; i++) {
        bytes[i] = parseInt(strHex.slice(i * 2, i * 2 + 2), 16);
      }
      const text = new TextDecoder().decode(bytes).replace(/\0/g, '').trim();
      if (text) return text.slice(0, 48);
    } catch {
      // ignore
    }
  }
  if (retHex && retHex.startsWith('0x') && retHex.length >= 10) {
    return `custom_error(${retHex.slice(0, 10)})`;
  }
  const cleanMsg = msg.replace(/^execution reverted:?\s*/i, '').trim();
  return (cleanMsg || 'execution reverted').slice(0, 48);
}

export function buildCastCommandForSurvivor(sv: FuzzSurvivor, l1RpcUrl: string, l2RpcUrl: string): string {
  const rpc = sv.layer === 'L1' ? (l1RpcUrl.startsWith('http') ? '$L1_RPC' : '$L1_RPC') : (l2RpcUrl.startsWith('http') ? '$L2_RPC' : 'https://rpc.frax.com');
  const valFlag = sv.valueWei !== '0' ? ` --value ${sv.valueWei}` : '';
  return `cast call ${sv.target} ${sv.calldata} --from ${sv.caller}${valFlag} --rpc-url ${rpc}`;
}

export function buildSurvivorsCsv(survivors: FuzzSurvivor[], panics: FuzzSurvivor[]): string {
  const header = [
    'kind',
    'sim_event_observed',
    'sim_logs_count',
    'persistent_state_change',
    'security_impact',
    'vulnerability_status',
    'caller_signable',
    'layer',
    'target',
    'target_role',
    'target_domain',
    'selector_name',
    'selector_domain',
    'caller_class',
    'caller',
    'arg_mutation',
    'value_wei',
    'disjoint_axes',
    'sentinel_reverted',
    'return_data',
    'calldata',
  ];
  const escape = (v: unknown) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = [header.join(',')];
  for (const sv of survivors) {
    rows.push(
      [
        sv.triageClass || 'HIGH_SIGNAL_NON_REVERT',
        sv.simEventObserved || 'UNKNOWN',
        sv.simLogsCount ?? '',
        sv.persistentStateChange || 'UNKNOWN',
        sv.securityImpact || 'UNKNOWN',
        sv.vulnerabilityStatus || 'UNKNOWN',
        sv.callerSignable ?? false,
        sv.layer,
        sv.target,
        sv.targetRole,
        sv.targetDomain,
        sv.selectorName,
        sv.selectorDomain,
        sv.callerClass,
        sv.caller,
        sv.argMutation,
        sv.valueWei,
        sv.disjointAxes,
        sv.sentinelReverted ?? '',
        sv.returnData ?? '',
        sv.calldata,
      ]
        .map(escape)
        .join(',')
    );
  }
  for (const pv of panics) {
    rows.push(
      [
        `EVM_PANIC_${pv.panicCode}_${pv.panicName}`,
        'NONE',
        '',
        'UNKNOWN',
        'UNKNOWN',
        'UNKNOWN',
        pv.callerSignable ?? false,
        pv.layer,
        pv.target,
        pv.targetRole,
        pv.targetDomain,
        pv.selectorName,
        pv.selectorDomain,
        pv.callerClass,
        pv.caller,
        pv.argMutation,
        pv.valueWei,
        pv.disjointAxes,
        '',
        pv.detail ?? '',
        pv.calldata,
      ]
        .map(escape)
        .join(',')
    );
  }
  return rows.join('\n');
}

export function buildSurvivorsJsonl(survivors: FuzzSurvivor[], panics: FuzzSurvivor[]): string {
  return [...survivors, ...panics].map((r) => JSON.stringify(r)).join('\n');
}

export class FraxtalLiveFuzzerSession {
  private readonly cfg: LiveFuzzConfig;
  private readonly onUpdate: (snap: FuzzLiveSnapshot) => void;
  private abortController: AbortController | null = null;
  private paused = false;
  private pauseResolvers: Array<() => void> = [];
  private running = false;
  private discarded = false;

  // Persistent counters across pause/resume & checkpoint recovery
  private rngCtrl: StatefulRng;
  private rng: () => number;
  private seenHashes = new Set<string>();
  private sentinelCache = new Map<string, { status: string; returnData: string }>();
  private simProbeCache = new Map<string, { simLogsCount: number | null; simGasUsed: number | null }>();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private revertReasons = new Map<string, number>();
  private highSignalSurvivors: FuzzSurvivor[] = [];
  private panicSurvivors: FuzzSurvivor[] = [];
  private fallbackCatchalls: FuzzSurvivor[] = [];
  private uniqueSimEventKeys = new Set<string>();
  private simEventObservedCount = 0;
  private unknownVulnerabilityCount = 0;
  private executedTotal = 0;
  private excludedCanonical = 0;
  private excludedHistorical = 0;
  private revertedCount = 0;
  private rpcErrorCount = 0;
  private nonRevertTotal = 0;
  private rpcRequestsCount = 0;
  private trialSeq = 0;
  private elapsedBeforeMs = 0;
  private activeSegmentStartMs = 0;
  private currentMc3Pack: number;

  // Auto-recovery, checkpointing & Wake Lock state
  private recoveryCount = 0;
  private lastRecoveryReason: string | null = null;
  private nextRetryInSec: number | null = null;
  private checkpointSavedAtMs: number | null = null;
  private lastCheckpointWriteMs = 0;
  private resumedFromCheckpoint = false;
  private historicalHarvested = false;
  private wakeLockSentinel: { release?: () => Promise<void> } | null = null;
  private wakeLockActive = false;
  private visibilityListener: (() => void) | null = null;

  private targets: FuzzTarget[] = [];
  private l1Tokens: string[] = [];
  private l2Tokens: string[] = [];
  private selfBackedL2: string[] = ['0xfc00000000000000000000000000000000000002'];
  private canonicalL1L2 = new Set<string>();
  private canonicalL2L1 = new Set<string>();
  private expectedCallerMap = new Map<string, Set<string>>();
  private aliasedCallers: Array<[string, string]> = [];
  private coreL1Addrs = { l1Sb: '', l1Cdm: '', portal: '' };

  // Historical Log Negative-Space Graph (harvested live from recent L1 & L2 eth_getLogs)
  private historicalSeenTokenPairs = new Set<string>();
  private historicalSeenTargetCallers = new Set<string>();
  private historicalSeenTargetSelectors = new Set<string>();
  private historicalOrphanAddrs: Record<FuzzLayer, string[]> = { L1: [], L2: [] };
  private historicalLogsScanned = 0;
  private historicalL1Blocks = 0;
  private historicalL2Blocks = 0;

  private mc3Avail = { L1: false, L2: false };
  private l1BlockTag = 'latest';
  private l1RpcLabel = '';
  private l2RpcLabel = '';
  private status: FuzzLiveSnapshot['status'] = 'idle';
  private errorMessage: string | null = null;

  constructor(cfg: LiveFuzzConfig, onUpdate: (snap: FuzzLiveSnapshot) => void) {
    this.cfg = cfg;
    this.onUpdate = onUpdate;
    this.rngCtrl = createMulberry32(cfg.seed);
    this.rng = this.rngCtrl.next;
    this.currentMc3Pack = Math.max(25, Math.min(500, Math.trunc(cfg.mc3Batch)));
    this.initTargetAndExclusionPools();
    if (cfg.initialCheckpoint) {
      this.restoreFromCheckpoint(cfg.initialCheckpoint);
    }
  }

  private restoreFromCheckpoint(cp: FuzzCheckpoint): void {
    this.resumedFromCheckpoint = true;
    this.rngCtrl.setState(cp.rngState);
    this.trialSeq = cp.trialSeq;
    this.executedTotal = cp.executedTotal;
    this.excludedCanonical = cp.excludedCanonical;
    this.excludedHistorical = cp.excludedHistorical;
    this.revertedCount = cp.revertedCount;
    this.rpcErrorCount = cp.rpcErrorCount;
    this.nonRevertTotal = cp.nonRevertTotal;
    this.rpcRequestsCount = cp.rpcRequestsCount;
    this.elapsedBeforeMs = cp.elapsedBeforeMs;
    this.currentMc3Pack = Math.max(25, Math.min(500, cp.currentMc3Pack));
    this.simEventObservedCount = cp.simEventObservedCount;
    this.unknownVulnerabilityCount = cp.unknownVulnerabilityCount;
    this.uniqueSimEventKeys = new Set(cp.uniqueSimEventKeys);
    this.recoveryCount = cp.recoveryCount;
    this.l1BlockTag = cp.l1BlockTag || 'latest';
    this.mc3Avail = { ...cp.mc3Avail };
    this.historicalHarvested = cp.historicalHarvested;
    this.historicalLogsScanned = cp.historicalLogsScanned;
    this.historicalL1Blocks = cp.historicalL1Blocks;
    this.historicalL2Blocks = cp.historicalL2Blocks;
    this.historicalSeenTokenPairs = new Set(cp.historicalSeenTokenPairs);
    this.historicalSeenTargetCallers = new Set(cp.historicalSeenTargetCallers);
    this.historicalSeenTargetSelectors = new Set(cp.historicalSeenTargetSelectors);
    this.historicalOrphanAddrs = {
      L1: [...cp.historicalOrphanAddrs.L1],
      L2: [...cp.historicalOrphanAddrs.L2],
    };
    this.revertReasons = new Map(cp.topRevertReasons.map((r) => [r.reason, r.count]));
    // Always pass restored survivors through reclassifySurvivor so legacy records never show CRITICAL確定
    this.highSignalSurvivors = cp.highSignalSurvivors.map((sv) => reclassifySurvivor(sv));
    this.panicSurvivors = cp.panicSurvivors.map((sv) => reclassifySurvivor(sv));
    this.fallbackCatchalls = cp.fallbackCatchalls.map((sv) => reclassifySurvivor(sv));
    this.checkpointSavedAtMs = cp.savedAtMs;
  }

  public exportCheckpoint(wasRunning: boolean): FuzzCheckpoint {
    const nowMs = Date.now();
    const activeMs =
      this.running && !this.paused && this.activeSegmentStartMs > 0
        ? Math.max(0, nowMs - this.activeSegmentStartMs)
        : 0;
    const topRevertReasons = Array.from(this.revertReasons.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([reason, count]) => ({ reason, count }));
    return {
      version: 2,
      savedAtMs: nowMs,
      wasRunning,
      seed: this.cfg.seed,
      rngState: this.rngCtrl.getState(),
      trialSeq: this.trialSeq,
      executedTotal: this.executedTotal,
      excludedCanonical: this.excludedCanonical,
      excludedHistorical: this.excludedHistorical,
      revertedCount: this.revertedCount,
      rpcErrorCount: this.rpcErrorCount,
      nonRevertTotal: this.nonRevertTotal,
      rpcRequestsCount: this.rpcRequestsCount,
      elapsedBeforeMs: this.elapsedBeforeMs + activeMs,
      currentMc3Pack: this.currentMc3Pack,
      simEventObservedCount: this.simEventObservedCount,
      uniqueSimEventKeys: Array.from(this.uniqueSimEventKeys),
      unknownVulnerabilityCount: this.unknownVulnerabilityCount,
      recoveryCount: this.recoveryCount,
      l1BlockTag: this.l1BlockTag,
      mc3Avail: { ...this.mc3Avail },
      historicalHarvested: this.historicalHarvested,
      historicalLogsScanned: this.historicalLogsScanned,
      historicalL1Blocks: this.historicalL1Blocks,
      historicalL2Blocks: this.historicalL2Blocks,
      historicalSeenTokenPairs: Array.from(this.historicalSeenTokenPairs).slice(0, 2000),
      historicalSeenTargetCallers: Array.from(this.historicalSeenTargetCallers).slice(0, 3000),
      historicalSeenTargetSelectors: Array.from(this.historicalSeenTargetSelectors).slice(0, 1000),
      historicalOrphanAddrs: {
        L1: this.historicalOrphanAddrs.L1.slice(0, 400),
        L2: this.historicalOrphanAddrs.L2.slice(0, 400),
      },
      topRevertReasons,
      highSignalSurvivors: this.highSignalSurvivors.slice(0, 250),
      panicSurvivors: this.panicSurvivors.slice(0, 100),
      fallbackCatchalls: this.fallbackCatchalls.slice(0, 50),
    };
  }

  public persistCheckpointNow(wasRunning: boolean, force = false): void {
    if (this.discarded || this.cfg.persistCheckpoint === false) return;
    const now = Date.now();
    if (!force && now - this.lastCheckpointWriteMs < 3000) return;
    const cp = this.exportCheckpoint(wasRunning);
    if (saveFuzzCheckpoint(cp)) {
      this.lastCheckpointWriteMs = now;
      this.checkpointSavedAtMs = cp.savedAtMs;
    }
  }

  private async acquireWakeLock(): Promise<void> {
    if (typeof navigator === 'undefined') return;
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
    };
    if (!nav.wakeLock?.request) return;
    try {
      this.wakeLockSentinel = await nav.wakeLock.request('screen');
      this.wakeLockActive = true;
    } catch {
      this.wakeLockActive = false;
    }
  }

  private releaseWakeLock(): void {
    if (this.visibilityListener && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.visibilityListener);
      this.visibilityListener = null;
    }
    const sentinel = this.wakeLockSentinel;
    this.wakeLockSentinel = null;
    this.wakeLockActive = false;
    if (sentinel?.release) {
      void sentinel.release().catch(() => undefined);
    }
  }

  private async sleepForRecovery(delaySec: number, signal: AbortSignal): Promise<void> {
    let remaining = Math.max(1, Math.ceil(delaySec));
    this.nextRetryInSec = remaining;
    this.emit();

    await new Promise<void>((resolve, reject) => {
      if (signal.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      const cleanup = () => {
        clearInterval(intervalId);
        signal.removeEventListener('abort', onAbort);
        if (typeof window !== 'undefined') {
          window.removeEventListener('online', onOnline);
        }
      };
      const onAbort = () => {
        cleanup();
        reject(new DOMException('Aborted', 'AbortError'));
      };
      const onOnline = () => {
        // Network just came back online — shorten countdown to 1s for rapid resume
        if (remaining > 1) {
          remaining = 1;
          this.nextRetryInSec = 1;
          this.emit();
        }
      };
      signal.addEventListener('abort', onAbort, { once: true });
      if (typeof window !== 'undefined') {
        window.addEventListener('online', onOnline);
      }
      const intervalId = setInterval(() => {
        remaining -= 1;
        if (remaining <= 0) {
          cleanup();
          this.nextRetryInSec = null;
          resolve();
        } else {
          this.nextRetryInSec = remaining;
          this.emit();
        }
      }, 1000);
    });
  }

  private initTargetAndExclusionPools(): void {
    const isFraxtalReport = this.cfg.report && this.cfg.report.chainId === 252;
    const addrs = isFraxtalReport ? this.cfg.report!.addresses : null;

    const l1Sb = (addrs?.L1_SB || FRAXTAL_L1_DEFAULTS.L1_SB).toLowerCase();
    const l1Cdm = (addrs?.L1_CDM || FRAXTAL_L1_DEFAULTS.L1_CDM).toLowerCase();
    const portal = (addrs?.PORTAL || FRAXTAL_L1_DEFAULTS.PORTAL).toLowerCase();
    this.coreL1Addrs = { l1Sb, l1Cdm, portal };
    const sysCfg = (addrs?.SYSTEM_CONFIG || FRAXTAL_L1_DEFAULTS.SYSTEM_CONFIG).toLowerCase();
    const scCfg = addrs?.SUPERCHAIN_CONFIG?.toLowerCase() || null;
    const lockbox = addrs?.ETH_LOCKBOX?.toLowerCase() || null;
    const l1SbImpl = addrs?.L1_SB_IMPL?.toLowerCase() || null;
    const l1SbAdmin = addrs?.L1_SB_ADMIN?.toLowerCase() || null;

    const targetMap = new Map<string, FuzzTarget>();
    const addTarget = (layer: FuzzLayer, role: string, domain: string, address: string | null) => {
      if (!address || !/^0x[0-9a-f]{40}$/i.test(address)) return;
      const low = address.toLowerCase();
      if (low === ZERO_ADDR) return;
      const key = `${layer}:${low}`;
      if (!targetMap.has(key)) {
        targetMap.set(key, { layer, role, domain, address: low });
      }
    };

    addTarget('L1', 'L1_STANDARD_BRIDGE', 'BRIDGE_L1', l1Sb);
    addTarget('L1', 'L1_CROSS_DOMAIN_MESSENGER', 'MESSENGER', l1Cdm);
    addTarget('L1', 'OPTIMISM_PORTAL', 'PORTAL_WITHDRAW', portal);
    addTarget('L1', 'SYSTEM_CONFIG', 'SYS_CONFIG', sysCfg);
    addTarget('L1', 'SUPERCHAIN_CONFIG', 'SYS_CONFIG', scCfg);
    addTarget('L1', 'ETH_LOCKBOX', 'LOCKBOX', lockbox);
    addTarget('L1', 'L1_SB_IMPL', 'ADMIN_PROXY', l1SbImpl);
    addTarget('L1', 'L1_SB_ADMIN', 'ADMIN_PROXY', l1SbAdmin);
    addTarget('L1', 'GAS_PAYING_TOKEN[FXS]', 'TOKEN_MINT_BURN', FRAXTAL_L1_DEFAULTS.FXS_L1);

    const l1TokSet = new Set<string>([FRAXTAL_L1_DEFAULTS.FXS_L1]);
    const l2TokSet = new Set<string>();

    for (const seed of FRAXTAL_CANONICAL_SEEDS) {
      const l1 = seed.l1.toLowerCase();
      const l2 = seed.l2.toLowerCase();
      l1TokSet.add(l1);
      l2TokSet.add(l2);
      this.canonicalL1L2.add(`${l1}|${l2}`);
      this.canonicalL2L1.add(`${l2}|${l1}`);
      addTarget('L1', `L1_TOKEN[${seed.sym}]`, seed.sym.startsWith('sfrx') ? 'ERC4626_VAULT' : 'TOKEN_MINT_BURN', l1);
      if (!this.cfg.skipL2) {
        addTarget('L2', `L2_TOKEN[${seed.sym}]`, seed.sym.startsWith('sfrx') ? 'ERC4626_VAULT' : 'TOKEN_MINT_BURN', l2);
      }
    }

    if (isFraxtalReport && this.cfg.report) {
      for (const t of this.cfg.report.topTokens) {
        const l1 = t.l1Token.toLowerCase();
        const l2 = t.l2Token.toLowerCase();
        l1TokSet.add(l1);
        l2TokSet.add(l2);
        this.canonicalL1L2.add(`${l1}|${l2}`);
        this.canonicalL2L1.add(`${l2}|${l1}`);
        addTarget('L1', `L1_TOKEN[${t.sym}]`, 'TOKEN_MINT_BURN', l1);
        if (!this.cfg.skipL2) {
          addTarget('L2', `L2_TOKEN[${t.sym}]`, 'TOKEN_MINT_BURN', l2);
        }
      }
    }

    if (!this.cfg.skipL2) {
      for (const p of FRAXTAL_L2_PREDEPLOYS) {
        addTarget('L2', p.role, p.domain, p.address);
        if (p.role.startsWith('FC00_')) l2TokSet.add(p.address);
      }
    }

    this.targets = Array.from(targetMap.values());
    this.l1Tokens = Array.from(l1TokSet);
    this.l2Tokens = Array.from(l2TokSet);

    // Expected native callers to strictly exclude (anti-canonical)
    const addExpectedCaller = (target: string | null, caller: string | null) => {
      if (!target || !caller) return;
      const t = target.toLowerCase();
      const c = caller.toLowerCase();
      if (!this.expectedCallerMap.has(t)) this.expectedCallerMap.set(t, new Set());
      this.expectedCallerMap.get(t)!.add(c);
    };
    const l2Sb = '0x4200000000000000000000000000000000000010';
    const l2Cdm = '0x4200000000000000000000000000000000000007';
    const l1Blk = '0x4200000000000000000000000000000000000015';
    addExpectedCaller(l1Sb, l1Cdm);
    addExpectedCaller(l1Cdm, portal);
    addExpectedCaller(l1Cdm, l1Sb);
    addExpectedCaller(lockbox, portal);
    addExpectedCaller(l2Sb, l2Cdm);
    addExpectedCaller(l2Cdm, applyL1ToL2Alias(l1Cdm));
    addExpectedCaller(l1Blk, EXPECTED_DEPOSITOR);

    this.aliasedCallers = [
      ['L1_ALIASED_BRIDGE', applyL1ToL2Alias(l1Sb)],
      ['L1_ALIASED_PORTAL', applyL1ToL2Alias(portal)],
      ['L1_ALIASED_CDM', applyL1ToL2Alias(l1Cdm)],
    ];

    const l2Urls = this.cfg.skipL2 ? [] : deriveFraxtalL2RpcUrls(this.cfg.l1RpcUrl, this.cfg.l2RpcOverride);
    this.l1RpcLabel = maskRpcUrlForDisplay(this.cfg.l1RpcUrl);
    this.l2RpcLabel = l2Urls.length > 0 ? maskRpcUrlForDisplay(l2Urls[0]) : '(スキップ)';
  }

  public getSnapshot(): FuzzLiveSnapshot {
    const nowMs = Date.now();
    const activeMs = this.running && !this.paused ? nowMs - this.activeSegmentStartMs : 0;
    const elapsedSec = Math.max(0, (this.elapsedBeforeMs + activeMs) / 1000);
    const tps = elapsedSec > 0.05 ? this.executedTotal / elapsedSec : 0;
    const continuousMode = this.cfg.untilSurvivor && this.cfg.trials <= 0;
    const etaSec =
      !continuousMode && tps > 0 && this.cfg.trials > this.executedTotal
        ? (this.cfg.trials - this.executedTotal) / tps
        : null;
    const revertRatePct =
      this.executedTotal > 0 ? (this.revertedCount / this.executedTotal) * 100 : 0;
    const topRevertReasons = Array.from(this.revertReasons.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([reason, count]) => ({ reason, count }));

    return {
      status: this.status,
      errorMessage: this.errorMessage,
      l1RpcLabel: this.l1RpcLabel,
      l2RpcLabel: this.l2RpcLabel,
      l1BlockTag: this.l1BlockTag,
      multicall3Available: { ...this.mc3Avail },
      targetsCount: this.targets.length,
      selectorsCount: ANTI_CANONICAL_SELECTORS.length,
      trialsRequested: this.cfg.trials,
      continuousMode,
      trialsExecuted: this.executedTotal,
      excludedCanonicalAttempts: this.excludedCanonical,
      excludedHistoricalAttempts: this.excludedHistorical,
      historicalBaseline: {
        enabled: this.cfg.excludeHistoricalLogs !== false,
        logsScanned: this.historicalLogsScanned,
        seenTokenPairsCount: this.historicalSeenTokenPairs.size,
        seenTargetCallersCount: this.historicalSeenTargetCallers.size,
        seenTargetSelectorsCount: this.historicalSeenTargetSelectors.size,
        harvestedAddressesCount:
          this.historicalOrphanAddrs.L1.length + this.historicalOrphanAddrs.L2.length,
        l1BlocksScanned: this.historicalL1Blocks,
        l2BlocksScanned: this.historicalL2Blocks,
      },
      revertedCount: this.revertedCount,
      revertRatePct,
      rpcErrorCount: this.rpcErrorCount,
      nonRevertTotal: this.nonRevertTotal,
      highSignalCount: this.unknownVulnerabilityCount,
      simEventObservedCount: this.simEventObservedCount,
      uniqueSimEventCount: this.uniqueSimEventKeys.size,
      confirmedVulnerabilityCount: 0,
      unknownVulnerabilityCount: this.unknownVulnerabilityCount,
      fallbackCatchallCount: this.fallbackCatchalls.length,
      evmPanicCount: this.panicSurvivors.length,
      rpcRequestsCount: this.rpcRequestsCount,
      effectiveMc3Batch: this.currentMc3Pack,
      trialsPerSec: Math.round(tps),
      elapsedSec,
      etaSec,
      recoveryCount: this.recoveryCount,
      lastRecoveryReason: this.lastRecoveryReason,
      nextRetryInSec: this.nextRetryInSec,
      checkpointSavedAtMs: this.checkpointSavedAtMs,
      resumedFromCheckpoint: this.resumedFromCheckpoint,
      wakeLockActive: this.wakeLockActive,
      topRevertReasons,
      highSignalSurvivors: [...this.highSignalSurvivors],
      panicSurvivors: [...this.panicSurvivors],
      fallbackCatchalls: this.fallbackCatchalls.slice(0, 30),
    };
  }

  private emit(): void {
    if (this.discarded) return;
    this.onUpdate(this.getSnapshot());
  }

  public pause(): void {
    if (this.discarded || !this.running || this.paused) return;
    this.paused = true;
    if (this.activeSegmentStartMs > 0) {
      this.elapsedBeforeMs += Date.now() - this.activeSegmentStartMs;
      this.activeSegmentStartMs = 0;
    }
    this.status = 'paused';
    this.persistCheckpointNow(false, true);
    this.emit();
  }

  public resume(): void {
    if (this.discarded || !this.running || !this.paused) return;
    this.paused = false;
    this.activeSegmentStartMs = Date.now();
    this.status = 'running';
    const resolvers = this.pauseResolvers.splice(0);
    for (const r of resolvers) r();
    this.persistCheckpointNow(true, true);
    this.emit();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  /**
   * Immediately abort and silence this session without writing any checkpoint or emitting
   * stale snapshots. Used by Reset / Discard so in-flight RPCs cannot resurrect cleared state.
   */
  public discard(): void {
    this.discarded = true;
    this.paused = false;
    this.running = false;
    this.activeSegmentStartMs = 0;
    this.nextRetryInSec = null;
    this.stopHeartbeat();
    this.releaseWakeLock();
    const resolvers = this.pauseResolvers.splice(0);
    for (const r of resolvers) r();
    this.abortController?.abort();
  }

  public stop(preserveRunningFlag = false): void {
    if (this.discarded) return;
    if (this.running && !this.paused && this.activeSegmentStartMs > 0) {
      this.elapsedBeforeMs += Date.now() - this.activeSegmentStartMs;
      this.activeSegmentStartMs = 0;
    }
    const wasActive = this.running;
    this.paused = false;
    this.running = false;
    this.nextRetryInSec = null;
    this.stopHeartbeat();
    this.releaseWakeLock();
    const resolvers = this.pauseResolvers.splice(0);
    for (const r of resolvers) r();
    if (wasActive || this.executedTotal > 0) {
      this.persistCheckpointNow(preserveRunningFlag && wasActive, true);
    }
    this.abortController?.abort();
    if (
      this.status === 'running' ||
      this.status === 'recovering' ||
      this.status === 'paused' ||
      this.status === 'probing' ||
      this.status === 'harvesting_logs'
    ) {
      this.status = 'stopped';
      this.emit();
    }
  }

  private async waitIfPaused(): Promise<void> {
    if (!this.paused) return;
    await new Promise<void>((resolve) => {
      this.pauseResolvers.push(resolve);
    });
  }

  private pickCaller(tgt: FuzzTarget, useMc3: boolean): [string, string] {
    if (useMc3) return ['MULTICALL3_AGGREGATOR', MULTICALL3_ADDRESS.toLowerCase()];
    const mode = pick(this.rng, [
      'SELF_CALL',
      'ZERO_ADDR',
      'DEAD_ADDR',
      'PRECOMPILE',
      'CROSS_DOMAIN_SIBLING',
      'CROSS_LAYER_GHOST',
      'ALIASED',
      'HISTORICAL_ORPHAN_CROSS',
      'RANDOM_UNPRIVILEGED_EOA',
    ] as const);

    if (mode === 'SELF_CALL') return ['SELF_CALL', tgt.address];
    if (mode === 'ZERO_ADDR') return ['ZERO_ADDR', ZERO_ADDR];
    if (mode === 'DEAD_ADDR') return ['DEAD_ADDR', DEAD_ADDR];
    if (mode === 'PRECOMPILE') return ['PRECOMPILE', pick(this.rng, PRECOMPILE_ADDRS)];
    if (mode === 'ALIASED' && this.aliasedCallers.length > 0) return pick(this.rng, this.aliasedCallers);
    if (mode === 'HISTORICAL_ORPHAN_CROSS') {
      const pool = this.historicalOrphanAddrs[tgt.layer];
      if (pool.length > 0) {
        // Pick a real address observed on an UNRELATED contract in historical logs, NEVER seen on tgt.address
        for (let tries = 0; tries < 6; tries++) {
          const candidateAddr = pick(this.rng, pool);
          if (
            candidateAddr !== tgt.address &&
            !this.historicalSeenTargetCallers.has(`${tgt.layer}|${tgt.address}|${candidateAddr}`)
          ) {
            return ['HISTORICAL_ORPHAN_CROSS', candidateAddr];
          }
        }
      }
    }
    if (mode === 'CROSS_DOMAIN_SIBLING') {
      const sameLayer = this.targets.filter(
        (x) => x.layer === tgt.layer && x.domain !== tgt.domain && x.address !== tgt.address
      );
      if (sameLayer.length > 0) return ['CROSS_DOMAIN_SIBLING', pick(this.rng, sameLayer).address];
    }
    if (mode === 'CROSS_LAYER_GHOST') {
      const otherLayer = this.targets.filter((x) => x.layer !== tgt.layer);
      if (otherLayer.length > 0) return ['CROSS_LAYER_GHOST', pick(this.rng, otherLayer).address];
    }
    return ['RANDOM_UNPRIVILEGED_EOA', '0x' + randHex(this.rng, 20)];
  }

  private encodeDisjointCalldata(
    selSpec: FuzzSelectorSpec,
    tgt: FuzzTarget,
    callerAddr: string
  ): {
    calldata: Hex;
    argMutation: string;
    tokenPairUsed: [string, string] | null;
    amountUsed: string;
    valueWei: string;
  } {
    const sel = selSpec.selector;
    const ak = selSpec.argKind;
    const randAddr = () => '0x' + randHex(this.rng, 20);
    const otherTargets = this.targets.filter((x) => x.address !== tgt.address);
    const randOther = () => (otherTargets.length > 0 ? pick(this.rng, otherTargets).address : DEAD_ADDR);

    const amtChoices: Array<[string, bigint]> = [
      ['ZERO', 0n],
      ['ONE_WEI', 1n],
      ['MAX_UINT256', (1n << 256n) - 1n],
      ['MAX_INT256', (1n << 255n) - 1n],
      ['INT256_MIN_BOUNDARY', 1n << 255n],
      ['UINT128_OVERFLOW', 1n << 128n],
    ];
    const [amtTag, amtVal] = pick(this.rng, amtChoices);

    const pickDisjointTokenPair = (): [string, string, string] => {
      const strategies = ['SWAP_L1_L2_ORDER', 'SELF_TOKEN_PAIR', 'SELF_BACKED_INJECTION', 'CROSS_PAIR', 'ZERO_ADDR_INJECTION', 'DIRTY_ADDR_PAIR'] as const;
      const st = pick(this.rng, strategies);
      if (st === 'SWAP_L1_L2_ORDER' && this.l1Tokens.length > 0 && this.l2Tokens.length > 0) {
        const l1 = pick(this.rng, this.l1Tokens);
        const l2 = pick(this.rng, this.l2Tokens);
        return tgt.layer === 'L1' ? [l2, l1, 'SWAP_L1_L2_ORDER'] : [l1, l2, 'SWAP_L1_L2_ORDER'];
      }
      if (st === 'SELF_TOKEN_PAIR') return [tgt.address, tgt.address, 'SELF_TOKEN_PAIR'];
      if (st === 'SELF_BACKED_INJECTION' && this.selfBackedL2.length > 0) {
        return [pick(this.rng, this.selfBackedL2), randOther(), 'SELF_BACKED_INJECTION'];
      }
      if (st === 'ZERO_ADDR_INJECTION') return [ZERO_ADDR, randOther(), 'ZERO_ADDR_INJECTION'];
      if (st === 'CROSS_PAIR' && this.l1Tokens.length > 0 && this.l2Tokens.length > 0) {
        const a = pick(this.rng, this.l1Tokens);
        const b = pick(this.rng, this.l2Tokens);
        if (!this.canonicalL1L2.has(`${a}|${b}`) && !this.canonicalL2L1.has(`${a}|${b}`)) {
          return [a, b, 'CROSS_PAIR_MISMATCH'];
        }
      }
      return [randAddr(), randOther(), 'DIRTY_UPPER_96_BITS'];
    };

    const pickAddrWord = (a: string): [string, boolean] => {
      if (this.rng() < 0.35) return [pad32DirtyAddr(a), true];
      return [pad32Addr(a), false];
    };

    let calldata: Hex = ('0x' + sel) as Hex;
    let argMutation = amtTag;
    let tokenPairUsed: [string, string] | null = null;
    let valueWei = '0';

    if (ak === 'finalize_erc20') {
      const [t1, t2, ptag] = pickDisjointTokenPair();
      tokenPairUsed = [t1, t2];
      const [w1, d1] = pickAddrWord(t1);
      const [w2, d2] = pickAddrWord(t2);
      const recip = pick(this.rng, [ZERO_ADDR, DEAD_ADDR, tgt.address, callerAddr, randOther()]);
      const extraLen = pick(this.rng, [0, 4, 32]);
      const extraHex = extraLen > 0 ? randHex(this.rng, extraLen).padEnd(Math.ceil(extraLen / 32) * 64, '0') : '';
      calldata = ('0x' + sel + w1 + w2 + pad32Addr(callerAddr) + pad32Addr(recip) + pad32Uint(amtVal) + pad32Uint(0xc0n) + pad32Uint(BigInt(extraLen)) + extraHex) as Hex;
      argMutation = d1 || d2 ? `${ptag}+DIRTY_UPPER_96_BITS+${amtTag}` : `${ptag}+${amtTag}`;
    } else if (ak === 'deposit_erc20_to') {
      const [t1, t2, ptag] = pickDisjointTokenPair();
      tokenPairUsed = [t1, t2];
      calldata = ('0x' + sel + pad32Addr(t1) + pad32Addr(t2) + pad32Addr(pick(this.rng, [ZERO_ADDR, tgt.address, randOther()])) + pad32Uint(amtVal) + pad32Uint(pick(this.rng, [0n, 1n, 0xffffffffn])) + pad32Uint(0xc0n) + pad32Uint(0n)) as Hex;
      argMutation = `${ptag}+${amtTag}`;
    } else if (ak === 'withdraw_to') {
      const tok = pick(this.rng, [ZERO_ADDR, tgt.address, ...this.selfBackedL2, ...(this.l1Tokens.length ? [pick(this.rng, this.l1Tokens)] : [DEAD_ADDR])]);
      calldata = ('0x' + sel + pad32Addr(tok) + pad32Addr(pick(this.rng, [ZERO_ADDR, tgt.address, randOther()])) + pad32Uint(amtVal) + pad32Uint(0n) + pad32Uint(0xa0n) + pad32Uint(0n)) as Hex;
      argMutation = `DISJOINT_L2_WITHDRAW+${amtTag}`;
    } else if (ak === 'relay_msg') {
      const nonce = pick(this.rng, [0n, 1n, (1n << 240n) + BigInt(Math.floor(this.rng() * 99999)), (1n << 256n) - 1n]);
      const sender = pick(this.rng, [ZERO_ADDR, tgt.address, randOther(), callerAddr]);
      const dst = pick(this.rng, [ZERO_ADDR, tgt.address, pick(this.rng, PRECOMPILE_ADDRS), randOther()]);
      calldata = ('0x' + sel + pad32Uint(nonce) + pad32Addr(sender) + pad32Addr(dst) + pad32Uint(amtVal) + pad32Uint(0n) + pad32Uint(0xc0n) + pad32Uint(0n)) as Hex;
      argMutation = `CROSS_DOMAIN_RELAY+${amtTag}`;
    } else if (ak === 'send_msg') {
      const dst = pick(this.rng, [ZERO_ADDR, tgt.address, pick(this.rng, PRECOMPILE_ADDRS), randOther()]);
      calldata = ('0x' + sel + pad32Addr(dst) + pad32Uint(0x60n) + pad32Uint(pick(this.rng, [0n, 0xffffffffn])) + pad32Uint(4n) + 'deadbeef'.padEnd(64, '0')) as Hex;
      argMutation = 'CROSS_DOMAIN_SIBLING_TARGET';
    } else if (ak === 'deposit_tx') {
      const dst = pick(this.rng, [ZERO_ADDR, tgt.address, randOther()]);
      const isCreation = pick(this.rng, [0n, 1n]);
      calldata = ('0x' + sel + pad32Addr(dst) + pad32Uint(amtVal) + pad32Uint(pick(this.rng, [0n, 21000n, 0xffffffffffffffffn])) + pad32Uint(isCreation) + pad32Uint(0xa0n) + pad32Uint(0n)) as Hex;
      argMutation = `PORTAL_DEPOSIT_MUTATION+${amtTag}`;
    } else if (ak === 'deposit_erc20_tx') {
      const dst = pick(this.rng, [ZERO_ADDR, tgt.address, randOther()]);
      calldata = ('0x' + sel + pad32Addr(dst) + pad32Uint(amtVal) + pad32Uint(amtVal) + pad32Uint(0n) + pad32Uint(1n) + pad32Uint(0xc0n) + pad32Uint(0n)) as Hex;
      argMutation = `CGT_PORTAL_MUTATION+${amtTag}`;
    } else if (ak === 'finalize_wd_tx') {
      const sender = pick(this.rng, [ZERO_ADDR, tgt.address, randOther()]);
      const dst = pick(this.rng, [ZERO_ADDR, tgt.address, randOther()]);
      calldata = ('0x' + sel + pad32Uint(0x20n) + pad32Uint(amtVal) + pad32Addr(sender) + pad32Addr(dst) + pad32Uint(amtVal) + pad32Uint(0n) + pad32Uint(0xc0n) + pad32Uint(0n)) as Hex;
      argMutation = `FORGED_WITHDRAWAL_STRUCT+${amtTag}`;
    } else if (ak === 'init_wd') {
      calldata = ('0x' + sel + pad32Addr(pick(this.rng, [ZERO_ADDR, tgt.address, randOther()])) + pad32Uint(pick(this.rng, [0n, 1n, (1n << 256n) - 1n])) + pad32Uint(0x60n) + pad32Uint(0n)) as Hex;
      argMutation = 'CROSS_DOMAIN_INIT_WD';
    } else if (ak === 'noarg' || ak === 'noarg_payable') {
      calldata = ('0x' + sel) as Hex;
      if (ak === 'noarg_payable' && this.rng() < 0.5) {
        valueWei = '1';
        argMutation = 'NON_ZERO_VALUE_UNEXPECTED';
      } else {
        argMutation = 'ZERO_ARG_CROSS_DOMAIN';
      }
    } else if (ak === 'uint1') {
      calldata = ('0x' + sel + pad32Uint(amtVal)) as Hex;
      argMutation = `UINT_BOUNDARY+${amtTag}`;
    } else if (ak === 'addr1') {
      const [w, dirty] = pickAddrWord(pick(this.rng, [ZERO_ADDR, DEAD_ADDR, tgt.address, callerAddr, randOther()]));
      calldata = ('0x' + sel + w) as Hex;
      argMutation = dirty ? 'DIRTY_UPPER_96_BITS' : 'CROSS_DOMAIN_ADDR1';
    } else if (ak === 'addr_uint') {
      const [w, dirty] = pickAddrWord(pick(this.rng, [ZERO_ADDR, DEAD_ADDR, tgt.address, callerAddr, randOther()]));
      calldata = ('0x' + sel + w + pad32Uint(amtVal)) as Hex;
      argMutation = dirty ? `DIRTY_UPPER_96_BITS+${amtTag}` : `UNPRIV_MINT_BURN+${amtTag}`;
    } else if (ak === 'addr2_uint') {
      const a1 = pick(this.rng, [ZERO_ADDR, tgt.address, randOther()]);
      const a2 = pick(this.rng, [ZERO_ADDR, callerAddr, DEAD_ADDR]);
      calldata = ('0x' + sel + pad32Addr(a1) + pad32Addr(a2) + pad32Uint(amtVal)) as Hex;
      argMutation = `CROSS_TRANSFER_FROM+${amtTag}`;
    } else if (ak === 'uint_addr2') {
      const a1 = pick(this.rng, [ZERO_ADDR, tgt.address, callerAddr]);
      const a2 = pick(this.rng, [ZERO_ADDR, tgt.address, randOther()]);
      calldata = ('0x' + sel + pad32Uint(amtVal) + pad32Addr(a1) + pad32Addr(a2)) as Hex;
      argMutation = `VAULT_REDEEM_MUTATION+${amtTag}`;
    } else if (ak === 'addr_bytes') {
      calldata = ('0x' + sel + pad32Addr(pick(this.rng, [ZERO_ADDR, tgt.address, randOther()])) + pad32Uint(0x40n) + pad32Uint(4n) + 'deadbeef'.padEnd(64, '0')) as Hex;
      argMutation = 'UPGRADE_AND_CALL_DISJOINT';
    } else if (ak === 'uint_bytes32') {
      calldata = ('0x' + sel + pad32Uint(pick(this.rng, [0n, 30101n, 30255n, 0xffffffffn])) + pad32Addr(pick(this.rng, [ZERO_ADDR, tgt.address, randOther()]))) as Hex;
      argMutation = 'LZ_OFT_PEER_DISJOINT';
    } else if (ak === 'lz_receive') {
      calldata = ('0x' + sel + pad32Uint(0n) + pad32Addr(randOther()) + pad32Uint(1n) + pad32Uint(0n) + pad32Uint(0xe0n) + pad32Addr(callerAddr) + pad32Uint(0x100n) + pad32Uint(0n) + pad32Uint(0n)) as Hex;
      argMutation = 'LZ_RECEIVE_CROSS_DOMAIN';
    } else if (ak === 'int2_bytes') {
      const v1 = pick(this.rng, [1n << 255n, (1n << 256n) - 1n, 1n, 0n]);
      const v2 = pick(this.rng, [1n << 255n, (1n << 256n) - 1n, 0n]);
      calldata = ('0x' + sel + pad32Uint(v1) + pad32Uint(v2) + pad32Uint(0x60n) + pad32Uint(0n)) as Hex;
      argMutation = 'DEFI_CALLBACK_INT256_MIN';
    } else if (ak === 'addr2_uint_bytes') {
      calldata = ('0x' + sel + pad32Addr(callerAddr) + pad32Addr(tgt.address) + pad32Uint(amtVal) + pad32Uint(0x80n) + pad32Uint(0n)) as Hex;
      argMutation = `ERC721_CALLBACK+${amtTag}`;
    } else if (ak === 'permit') {
      calldata = ('0x' + sel + pad32Addr(tgt.address) + pad32Addr(callerAddr) + pad32Uint(amtVal) + pad32Uint((1n << 256n) - 1n) + pad32Uint(27n) + '0'.repeat(64) + '0'.repeat(64)) as Hex;
      argMutation = `ZERO_SIG_PERMIT+${amtTag}`;
    } else if (ak === 'raw_empty') {
      calldata = '0x';
      valueWei = '1';
      argMutation = 'EMPTY_CALLDATA_WITH_VALUE';
    } else if (ak === 'raw_garbage') {
      calldata = ('0x' + randHex(this.rng, pick(this.rng, [4, 7, 19, 36]))) as Hex;
      argMutation = 'RANDOM_SELECTOR_GARBAGE';
    } else if (ak === 'raw_truncated') {
      calldata = ('0x' + sel + randHex(this.rng, 8)) as Hex;
      argMutation = 'SHORT_TRUNCATED_CALLDATA';
    }

    return {
      calldata,
      argMutation,
      tokenPairUsed,
      amountUsed: amtVal.toString(),
      valueWei,
    };
  }

  private isCanonicalOrNormal(cand: FuzzTrial): { excluded: boolean; axes: number; reason?: 'canonical' | 'historical' } {
    // 1) Exclude spec-permissionless calls
    if (
      cand.target === '0x4200000000000000000000000000000000000016' &&
      cand.selectorName === 'burn_noarg'
    ) {
      return { excluded: true, axes: 0, reason: 'canonical' };
    }
    if (
      this.selfBackedL2.includes(cand.target) &&
      cand.selectorName === 'RAW_EMPTY_WITH_VALUE'
    ) {
      return { excluded: true, axes: 0, reason: 'canonical' };
    }

    // 2) Exclude canonical (L1, L2) or (L2, L1) pairs
    if (cand.tokenPairUsed) {
      const k = `${cand.tokenPairUsed[0].toLowerCase()}|${cand.tokenPairUsed[1].toLowerCase()}`;
      if (cand.layer === 'L1' && this.canonicalL1L2.has(k)) return { excluded: true, axes: 0, reason: 'canonical' };
      if (cand.layer === 'L2' && this.canonicalL2L1.has(k)) return { excluded: true, axes: 0, reason: 'canonical' };
    }

    // 3) Exclude expected native callers
    const expCallers = this.expectedCallerMap.get(cand.target);
    if (expCallers && expCallers.has(cand.caller.toLowerCase())) {
      return { excluded: true, axes: 0, reason: 'canonical' };
    }

    // 3.5) HISTORICAL LOG NEGATIVE-SPACE EXCLUSION ("過去のログにない組み合わせ"のみを残す)
    if (this.cfg.excludeHistoricalLogs !== false) {
      if (cand.tokenPairUsed) {
        const hk = `${cand.layer}|${cand.tokenPairUsed[0].toLowerCase()}|${cand.tokenPairUsed[1].toLowerCase()}`;
        if (this.historicalSeenTokenPairs.has(hk)) {
          return { excluded: true, axes: 0, reason: 'historical' };
        }
      }
      if (
        this.historicalSeenTargetCallers.has(
          `${cand.layer}|${cand.target}|${cand.caller.toLowerCase()}`
        )
      ) {
        return { excluded: true, axes: 0, reason: 'historical' };
      }
      if (
        this.historicalSeenTargetSelectors.has(
          `${cand.layer}|${cand.target}|${cand.selectorName}`
        )
      ) {
        return { excluded: true, axes: 0, reason: 'historical' };
      }
    }

    // 4) Count disjoint axes
    let axes = 0;
    if (cand.targetDomain !== cand.selectorDomain) axes += 1;
    if (
      [
        'SELF_CALL',
        'ZERO_ADDR',
        'DEAD_ADDR',
        'PRECOMPILE',
        'CROSS_DOMAIN_SIBLING',
        'CROSS_LAYER_GHOST',
        'L1_ALIASED_BRIDGE',
        'L1_ALIASED_PORTAL',
        'L1_ALIASED_CDM',
        'HISTORICAL_ORPHAN_CROSS',
        'MULTICALL3_AGGREGATOR',
      ].includes(cand.callerClass)
    ) {
      axes += 1;
    }
    if (cand.argMutation !== 'ONE_WEI') axes += 1;

    if (axes < this.cfg.minDisjointAxes) return { excluded: true, axes, reason: 'canonical' };
    return { excluded: false, axes };
  }

  private async harvestHistoricalLogs(
    l1Client: SmartRpcClient,
    l2Client: SmartRpcClient | null,
    l1LatestNum: number
  ): Promise<void> {
    if (this.cfg.excludeHistoricalLogs === false) return;

    type RpcLog = { address?: string; topics?: string[] };
    const fetchAdaptiveLogs = async (
      client: SmartRpcClient,
      addresses: string[],
      latestBlock: number,
      spans: number[]
    ): Promise<{ logs: RpcLog[]; scannedBlocks: number }> => {
      if (latestBlock <= 0 || addresses.length === 0) return { logs: [], scannedBlocks: 0 };
      for (const span of spans) {
        const fromBlk = Math.max(0, latestBlock - span);
        try {
          const res = await client.callRaw<RpcLog[]>('eth_getLogs', [
            {
              address: addresses,
              fromBlock: '0x' + fromBlk.toString(16),
              toBlock: '0x' + latestBlock.toString(16),
            },
          ]);
          if (!res.error && Array.isArray(res.result)) {
            return { logs: res.result, scannedBlocks: latestBlock - fromBlk };
          }
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') throw err;
        }
      }
      return { logs: [], scannedBlocks: 0 };
    };

    const ingestLogs = (layer: FuzzLayer, logs: RpcLog[]) => {
      const addrSet = new Set<string>(this.historicalOrphanAddrs[layer]);
      for (const lg of logs) {
        const emitter = (lg.address || '').toLowerCase();
        const topics = Array.isArray(lg.topics) ? lg.topics : [];
        const t0 = (topics[0] || '').toLowerCase();
        if (!emitter || !t0) continue;
        this.historicalLogsScanned += 1;

        if (
          t0 === TOPIC_ERC20_BRIDGE_INITIATED ||
          t0 === TOPIC_ERC20_BRIDGE_FINALIZED ||
          t0 === TOPIC_ERC20_DEPOSIT_INITIATED ||
          t0 === TOPIC_ERC20_WITHDRAWAL_FINALIZED ||
          t0 === TOPIC_WITHDRAWAL_INITIATED ||
          t0 === TOPIC_DEPOSIT_FINALIZED
        ) {
          const tokA = topicWordToAddr(topics[1]);
          const tokB = topicWordToAddr(topics[2]);
          const user = topicWordToAddr(topics[3]);
          if (tokA && tokB) {
            this.historicalSeenTokenPairs.add(`${layer}|${tokA}|${tokB}`);
          }
          if (user) {
            this.historicalSeenTargetCallers.add(`${layer}|${emitter}|${user}`);
            if (addrSet.size < 400) addrSet.add(user);
          }
          if (t0 === TOPIC_ERC20_BRIDGE_INITIATED || t0 === TOPIC_ERC20_DEPOSIT_INITIATED) {
            this.historicalSeenTargetSelectors.add(`${layer}|${emitter}|depositERC20To`);
            this.historicalSeenTargetSelectors.add(`${layer}|${emitter}|bridgeERC20To`);
          } else if (t0 === TOPIC_WITHDRAWAL_INITIATED) {
            this.historicalSeenTargetSelectors.add(`${layer}|${emitter}|withdrawTo`);
          } else {
            this.historicalSeenTargetSelectors.add(`${layer}|${emitter}|finalizeERC20Withdrawal`);
            this.historicalSeenTargetSelectors.add(`${layer}|${emitter}|finalizeBridgeERC20`);
          }
        } else if (t0 === TOPIC_SENT_MESSAGE) {
          const dst = topicWordToAddr(topics[1]);
          if (dst) {
            this.historicalSeenTargetCallers.add(`${layer}|${emitter}|${dst}`);
            if (addrSet.size < 400) addrSet.add(dst);
          }
          this.historicalSeenTargetSelectors.add(`${layer}|${emitter}|sendMessage`);
        } else if (t0 === TOPIC_RELAYED_MESSAGE) {
          this.historicalSeenTargetSelectors.add(`${layer}|${emitter}|relayMessage`);
        } else if (t0 === TOPIC_TX_DEPOSITED) {
          const fromA = topicWordToAddr(topics[1]);
          const toA = topicWordToAddr(topics[2]);
          if (fromA) {
            this.historicalSeenTargetCallers.add(`${layer}|${emitter}|${fromA}`);
            if (addrSet.size < 400) addrSet.add(fromA);
          }
          if (toA) {
            this.historicalSeenTargetCallers.add(`${layer}|${emitter}|${toA}`);
            if (addrSet.size < 400) addrSet.add(toA);
          }
          this.historicalSeenTargetSelectors.add(`${layer}|${emitter}|depositTransaction`);
        } else if (t0 === TOPIC_WD_FINALIZED) {
          this.historicalSeenTargetSelectors.add(`${layer}|${emitter}|finalizeWithdrawalTransaction`);
        } else if (t0 === TOPIC_MESSAGE_PASSED) {
          const sender = topicWordToAddr(topics[2]);
          const target = topicWordToAddr(topics[3]);
          if (sender) {
            this.historicalSeenTargetCallers.add(`${layer}|${emitter}|${sender}`);
            if (addrSet.size < 400) addrSet.add(sender);
          }
          if (target) {
            this.historicalSeenTargetCallers.add(`${layer}|${emitter}|${target}`);
            if (addrSet.size < 400) addrSet.add(target);
          }
          this.historicalSeenTargetSelectors.add(`${layer}|${emitter}|initiateWithdrawal`);
        }
      }
      this.historicalOrphanAddrs[layer] = Array.from(addrSet);
    };

    const l1Addrs = [this.coreL1Addrs.l1Sb, this.coreL1Addrs.l1Cdm, this.coreL1Addrs.portal].filter(Boolean);
    const l2Addrs = [
      '0x4200000000000000000000000000000000000010',
      '0x4200000000000000000000000000000000000007',
      '0x4200000000000000000000000000000000000016',
    ];

    const l2LatestPromise = l2Client
      ? l2Client
          .callRaw<Hex>('eth_blockNumber', [])
          .then((r) => (r.result && r.result.startsWith('0x') ? Number(BigInt(r.result)) : 0))
          .catch(() => 0)
      : Promise.resolve(0);

    const [l1Res, l2LatestNum] = await Promise.all([
      fetchAdaptiveLogs(l1Client, l1Addrs, l1LatestNum, [50_000, 10_000, 2_000]),
      l2LatestPromise,
    ]);
    this.historicalL1Blocks = l1Res.scannedBlocks;
    ingestLogs('L1', l1Res.logs);

    if (l2Client && l2LatestNum > 0) {
      const l2Res = await fetchAdaptiveLogs(l2Client, l2Addrs, l2LatestNum, [150_000, 25_000, 5_000]);
      this.historicalL2Blocks = l2Res.scannedBlocks;
      ingestLogs('L2', l2Res.logs);
    }
  }

  private async execDirectChunk(
    client: SmartRpcClient,
    chunk: FuzzTrial[],
    blockTag: string
  ): Promise<{
    reverted: number;
    rpcErrors: number;
    rawSurvivors: FuzzSurvivor[];
    panics: FuzzSurvivor[];
    reasons: Map<string, number>;
  }> {
    let reverted = 0;
    let rpcErrors = 0;
    const rawSurvivors: FuzzSurvivor[] = [];
    const panics: FuzzSurvivor[] = [];
    const reasons = new Map<string, number>();

    const batchPayload = chunk.map((tr, idx) => {
      const callObj: Record<string, string> = {
        from: tr.caller,
        to: tr.target,
        data: tr.calldata,
      };
      if (tr.valueWei !== '0') {
        callObj.value = '0x' + BigInt(tr.valueWei).toString(16);
      }
      return {
        jsonrpc: '2.0',
        id: idx + 1,
        method: 'eth_call',
        params: [callObj, blockTag],
      };
    });

    try {
      // Send batch via private helper pattern or parallel callRaw if single
      const responses = await this.sendRawBatch(client, batchPayload);
      for (let i = 0; i < chunk.length; i++) {
        const tr = chunk[i];
        const r = responses[i];
        if (!r) {
          rpcErrors += 1;
          continue;
        }
        if (!r.error && typeof r.result === 'string') {
          const retHex = r.result;
          rawSurvivors.push({
            ...tr,
            status: 'NON_REVERT',
            severity: 'UNKNOWN',
            simEventObserved: 'UNKNOWN',
            persistentStateChange: 'UNKNOWN',
            securityImpact: 'UNKNOWN',
            vulnerabilityStatus: 'UNKNOWN',
            callerSignable: isCallerPotentiallySignable(tr.callerClass, tr.caller),
            returnData: retHex.slice(0, 138),
            returnBytes: retHex.startsWith('0x') ? Math.max(0, (retHex.length - 2) / 2) : 0,
            foundAtMs: Date.now(),
          });
        } else if (r.error && isEvmExecutionRevert(r.error)) {
          reverted += 1;
          const errData = typeof r.error.data === 'string' ? r.error.data : '';
          const panic = extractPanicFromHex(errData);
          const reason = decodeShortRevertReason(errData, r.error.message);
          if (panic) {
            panics.push({
              ...tr,
              status: 'EVM_PANIC',
              severity: 'UNKNOWN',
              simEventObserved: 'NONE',
              persistentStateChange: 'UNKNOWN',
              securityImpact: 'UNKNOWN',
              vulnerabilityStatus: 'UNKNOWN',
              callerSignable: isCallerPotentiallySignable(tr.callerClass, tr.caller),
              panicCode: panic.code,
              panicName: panic.name,
              detail: reason,
              foundAtMs: Date.now(),
            });
          }
          reasons.set(reason, (reasons.get(reason) || 0) + 1);
        } else {
          rpcErrors += 1;
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      rpcErrors += chunk.length;
    }

    return { reverted, rpcErrors, rawSurvivors, panics, reasons };
  }

  private async sendRawBatch(
    client: SmartRpcClient,
    batchPayload: Array<{ jsonrpc: string; id: number; method: string; params: unknown[] }>
  ): Promise<Array<JsonRpcResponse<Hex> | undefined>> {
    // Use SmartRpcClient's internal post via a small typed call or direct fetch fallback
    // We can leverage client.callRaw for size 1, and for batches use fetch to /api/rpc-proxy or managed/direct matching client
    if (batchPayload.length === 1) {
      const r = await client.callRaw<Hex>(batchPayload[0].method, batchPayload[0].params);
      return [r];
    }

    // Use SmartRpcClient's underlying transport via batchCall? No—batchCall swallows revert errors as null!
    // Instead, send the JSON-RPC batch directly through the same managed/proxy/direct transport safely.
    const url = client.rpcUrl;
    const managedMatch = url.match(/^managed:\/\/(alchemy|drpc)\/([a-z0-9_-]+)$/i);
    this.rpcRequestsCount += 1;
    const parentSignal = this.abortController?.signal;
    const BATCH_TIMEOUT_MS = 20_000;

    const doFetchText = async (useProxy: boolean): Promise<{ ok: boolean; status: number; text: string }> => {
      const reqCtrl = new AbortController();
      let timedOut = false;
      const onParentAbort = () => reqCtrl.abort();
      if (parentSignal) {
        if (parentSignal.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        parentSignal.addEventListener('abort', onParentAbort, { once: true });
      }
      const timer = setTimeout(() => {
        timedOut = true;
        reqCtrl.abort();
      }, BATCH_TIMEOUT_MS);

      try {
        const res = managedMatch
          ? await fetch('/api/rpc-managed', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                provider: managedMatch[1].toLowerCase(),
                network: managedMatch[2].toLowerCase(),
                payload: batchPayload,
              }),
              signal: reqCtrl.signal,
            })
          : useProxy
            ? await fetch('/api/rpc-proxy', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ rpcUrl: url, payload: batchPayload }),
                signal: reqCtrl.signal,
              })
            : await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(batchPayload),
                signal: reqCtrl.signal,
              });
        const text = await res.text();
        return { ok: res.ok, status: res.status, text };
      } catch (err) {
        if (timedOut && !parentSignal?.aborted) {
          throw new Error(`Batch RPC timed out (${BATCH_TIMEOUT_MS}ms)`);
        }
        throw err;
      } finally {
        clearTimeout(timer);
        parentSignal?.removeEventListener('abort', onParentAbort);
      }
    };

    let fetched: { ok: boolean; status: number; text: string };
    try {
      fetched = await doFetchText(this.cfg.proxyMode === 'proxy');
      if (!fetched.ok && !managedMatch && this.cfg.proxyMode === 'auto') {
        fetched = await doFetchText(true);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      if (!managedMatch && this.cfg.proxyMode === 'auto') {
        fetched = await doFetchText(true);
      } else {
        throw err;
      }
    }

    let parsed: unknown = null;
    try {
      parsed = JSON.parse(fetched.text) as unknown;
    } catch {
      throw new Error(`Batch RPC non-JSON HTTP ${fetched.status}`);
    }
    if (Array.isArray(parsed)) {
      const byId = new Map<number, JsonRpcResponse<Hex>>();
      for (const item of parsed as Array<JsonRpcResponse<Hex>>) {
        if (item && typeof item.id === 'number') byId.set(item.id, item);
      }
      return batchPayload.map((req) => byId.get(req.id));
    }
    // Fallback to sequential callRaw only for small batches so a rejected batch cannot stall a worker
    const out: Array<JsonRpcResponse<Hex> | undefined> = [];
    for (const req of batchPayload.slice(0, 10)) {
      if (this.discarded || !this.running || parentSignal?.aborted) break;
      out.push(await client.callRaw<Hex>(req.method, req.params));
    }
    while (out.length < batchPayload.length) out.push(undefined);
    return out;
  }

  private async execMc3Chunk(
    client: SmartRpcClient,
    chunk: FuzzTrial[],
    blockTag: string
  ): Promise<{
    reverted: number;
    rpcErrors: number;
    rawSurvivors: FuzzSurvivor[];
    panics: FuzzSurvivor[];
    reasons: Map<string, number>;
  }> {
    let reverted = 0;
    let rpcErrors = 0;
    const rawSurvivors: FuzzSurvivor[] = [];
    const panics: FuzzSurvivor[] = [];
    const reasons = new Map<string, number>();

    try {
      const encoded = encodeFunctionData({
        abi: MULTICALL3_ABI,
        functionName: 'aggregate3',
        args: [
          chunk.map((tr) => ({
            target: tr.target as Address,
            allowFailure: true,
            callData: tr.calldata,
          })),
        ],
      });

      const res = await client.callRaw<Hex>('eth_call', [
        { to: MULTICALL3_ADDRESS, data: encoded },
        blockTag,
      ]);

      if (!res.error && res.result && res.result !== '0x') {
        const decoded = decodeFunctionResult({
          abi: MULTICALL3_ABI,
          functionName: 'aggregate3',
          data: res.result,
        });
        if (decoded.length === chunk.length) {
          for (let i = 0; i < chunk.length; i++) {
            const tr = chunk[i];
            const item = decoded[i];
            if (item.success) {
              const retHex = item.returnData;
              rawSurvivors.push({
                ...tr,
                status: 'NON_REVERT',
                severity: 'UNKNOWN',
                simEventObserved: 'UNKNOWN',
                persistentStateChange: 'UNKNOWN',
                securityImpact: 'UNKNOWN',
                vulnerabilityStatus: 'UNKNOWN',
                callerSignable: isCallerPotentiallySignable(tr.callerClass, tr.caller),
                returnData: retHex.slice(0, 138),
                returnBytes: retHex.startsWith('0x') ? Math.max(0, (retHex.length - 2) / 2) : 0,
                foundAtMs: Date.now(),
              });
            } else {
              reverted += 1;
              const retHex = item.returnData;
              const panic = extractPanicFromHex(retHex);
              const reason = decodeShortRevertReason(retHex);
              if (panic) {
                panics.push({
                  ...tr,
                  status: 'EVM_PANIC',
                  severity: 'UNKNOWN',
                  simEventObserved: 'NONE',
                  persistentStateChange: 'UNKNOWN',
                  securityImpact: 'UNKNOWN',
                  vulnerabilityStatus: 'UNKNOWN',
                  callerSignable: isCallerPotentiallySignable(tr.callerClass, tr.caller),
                  panicCode: panic.code,
                  panicName: panic.name,
                  detail: reason,
                  foundAtMs: Date.now(),
                });
              }
              reasons.set(reason, (reasons.get(reason) || 0) + 1);
            }
          }
          return { reverted, rpcErrors, rawSurvivors, panics, reasons };
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
    }

    // Adaptive gas-cap halving before falling back to direct batch
    if (chunk.length > 50) {
      const mid = Math.ceil(chunk.length / 2);
      if (this.currentMc3Pack > mid) {
        this.currentMc3Pack = mid;
      }
      const [left, right] = await Promise.all([
        this.execMc3Chunk(client, chunk.slice(0, mid), blockTag),
        this.execMc3Chunk(client, chunk.slice(mid), blockTag),
      ]);
      const merged = new Map(left.reasons);
      for (const [k, v] of right.reasons.entries()) {
        merged.set(k, (merged.get(k) || 0) + v);
      }
      return {
        reverted: left.reverted + right.reverted,
        rpcErrors: left.rpcErrors + right.rpcErrors,
        rawSurvivors: [...left.rawSurvivors, ...right.rawSurvivors],
        panics: [...left.panics, ...right.panics],
        reasons: merged,
      };
    }

    return this.execDirectChunk(client, chunk, blockTag);
  }

  private async triageWaveSurvivors(
    waveRaw: FuzzSurvivor[],
    l1Client: SmartRpcClient,
    l2Client: SmartRpcClient | null
  ): Promise<number> {
    if (waveRaw.length === 0) return 0;
    const sentinelData = ('0xfa11bacc' + 'de'.repeat(32) + 'ad'.repeat(32)) as Hex;

    const missing: Array<{ key: string; layer: FuzzLayer; target: string; caller: string; valueWei: string }> = [];
    const seenMissing = new Set<string>();
    for (const sv of waveRaw) {
      const key = `${sv.layer}|${sv.target}|${sv.caller}|${sv.valueWei}`;
      if (!this.sentinelCache.has(key) && !seenMissing.has(key)) {
        seenMissing.add(key);
        missing.push({ key, layer: sv.layer, target: sv.target, caller: sv.caller, valueWei: sv.valueWei });
      }
    }

    for (const item of missing) {
      if (this.discarded || !this.running || this.abortController?.signal.aborted) break;
      const client = item.layer === 'L1' ? l1Client : l2Client;
      if (!client) continue;
      const btag = item.layer === 'L1' ? this.l1BlockTag : 'latest';
      const co: Record<string, string> = { from: item.caller, to: item.target, data: sentinelData };
      if (item.valueWei !== '0') co.value = '0x' + BigInt(item.valueWei).toString(16);
      try {
        const res = await client.callRaw<Hex>('eth_call', [co, btag]);
        if (!res.error && typeof res.result === 'string') {
          this.sentinelCache.set(item.key, { status: 'SUCCESS', returnData: res.result.slice(0, 138) });
        } else {
          this.sentinelCache.set(item.key, { status: 'REVERT', returnData: '0x' });
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        this.sentinelCache.set(item.key, { status: 'REVERT', returnData: '0x' });
      }
    }

    let newSimEventObserved = 0;
    let simProbesThisWave = 0;
    const MAX_SIM_PROBES_PER_WAVE = 10;
    for (const sv of waveRaw) {
      if (this.discarded || !this.running || this.abortController?.signal.aborted) break;
      const key = `${sv.layer}|${sv.target}|${sv.caller}|${sv.valueWei}`;
      const sent = this.sentinelCache.get(key) || { status: 'REVERT', returnData: '0x' };
      const sentinelReverted = sent.status !== 'SUCCESS';
      const distinctReturn = (sv.returnBytes || 0) > 0 && sv.returnData !== sent.returnData;
      sv.sentinelStatus = sent.status;
      sv.sentinelReverted = sentinelReverted;
      sv.simLogsCount = null;
      sv.simGasUsed = null;
      sv.callerSignable = isCallerPotentiallySignable(sv.callerClass, sv.caller);

      if (sentinelReverted || distinctReturn) {
        sv.triageClass = 'HIGH_SIGNAL_NON_REVERT';

        // Probe read-only eth_simulateV1 strictly to observe whether simulation emits logs (NOT to claim CRITICAL!)
        if (isSimEventProbeSelector(sv)) {
          const probeKey = `${sv.layer}|${sv.target}|${sv.selectorName}|${sv.caller}|${sv.valueWei}|${sv.argMutation}`;
          const cachedProbe = this.simProbeCache.get(probeKey);
          if (cachedProbe) {
            sv.simLogsCount = cachedProbe.simLogsCount;
            sv.simGasUsed = cachedProbe.simGasUsed;
          } else if (simProbesThisWave < MAX_SIM_PROBES_PER_WAVE) {
            const simClient = sv.layer === 'L1' ? l1Client : l2Client;
            if (simClient) {
              simProbesThisWave += 1;
              const btag = sv.layer === 'L1' ? this.l1BlockTag : 'latest';
              const co: Record<string, string> = {
                from: sv.caller,
                to: sv.target,
                data: sv.calldata,
                gas: '0x200000',
              };
              if (sv.valueWei !== '0') co.value = '0x' + BigInt(sv.valueWei).toString(16);
              try {
                const simRes = await simClient.callRaw<
                  Array<{ calls?: Array<{ status?: string; gasUsed?: string; logs?: unknown[] }> }>
                >('eth_simulateV1', [{ blockStateCalls: [{ calls: [co] }], validation: false }, btag]);
                const firstCall = Array.isArray(simRes.result) ? simRes.result[0]?.calls?.[0] : undefined;
                if (firstCall && firstCall.status === '0x1') {
                  sv.simLogsCount = Array.isArray(firstCall.logs) ? firstCall.logs.length : 0;
                  sv.simGasUsed =
                    typeof firstCall.gasUsed === 'string' && firstCall.gasUsed.startsWith('0x')
                      ? Number(BigInt(firstCall.gasUsed))
                      : null;
                }
                if (this.simProbeCache.size > 4000) this.simProbeCache.clear();
                this.simProbeCache.set(probeKey, {
                  simLogsCount: sv.simLogsCount,
                  simGasUsed: sv.simGasUsed,
                });
              } catch (err) {
                if (err instanceof DOMException && err.name === 'AbortError') throw err;
              }
            }
          }
        }

        // Strict separation of independent axes: sim_logs > 0 NEVER promotes to CRITICAL or confirmed vulnerability!
        const simEventObserved: 'OBSERVED' | 'NONE' | 'UNKNOWN' =
          typeof sv.simLogsCount === 'number' ? (sv.simLogsCount > 0 ? 'OBSERVED' : 'NONE') : 'UNKNOWN';
        sv.simEventObserved = simEventObserved;
        sv.persistentStateChange = 'UNKNOWN';
        sv.securityImpact = 'UNKNOWN';
        sv.vulnerabilityStatus = 'UNKNOWN';
        sv.severity = 'UNKNOWN';
        sv.verificationNote = buildHonestVerificationNote({
          simEventObserved,
          simLogsCount: sv.simLogsCount,
          callerClass: sv.callerClass,
          callerSignable: sv.callerSignable,
        });

        this.unknownVulnerabilityCount += 1;
        if (simEventObserved === 'OBSERVED') {
          this.simEventObservedCount += 1;
          const evKey = `${sv.layer}|${sv.target}|${sv.selectorName}|${sv.callerClass}`;
          if (!this.uniqueSimEventKeys.has(evKey)) {
            this.uniqueSimEventKeys.add(evKey);
            newSimEventObserved += 1;
          }
          // Sort simulation-event-observed candidates near the top for inspection, clearly labeled as UNKNOWN vulnerability
          this.highSignalSurvivors.unshift(sv);
          if (this.highSignalSurvivors.length > 250) {
            this.highSignalSurvivors.pop();
          }
        } else {
          if (this.highSignalSurvivors.length < 250) {
            const firstNoEvIdx = this.highSignalSurvivors.findIndex((x) => x.simEventObserved !== 'OBSERVED');
            if (firstNoEvIdx === -1) this.highSignalSurvivors.push(sv);
            else this.highSignalSurvivors.splice(firstNoEvIdx, 0, sv);
          }
        }
      } else {
        sv.triageClass = 'FALLBACK_CATCHALL';
        sv.simEventObserved = 'UNKNOWN';
        sv.persistentStateChange = 'UNKNOWN';
        sv.securityImpact = 'UNKNOWN';
        sv.vulnerabilityStatus = 'UNKNOWN';
        sv.severity = 'UNKNOWN';
        if (this.fallbackCatchalls.length < 50) {
          this.fallbackCatchalls.unshift(sv);
        }
      }
    }
    return newSimEventObserved;
  }

  public async start(): Promise<void> {
    if (this.running) {
      if (this.paused) this.resume();
      return;
    }

    this.abortController = new AbortController();
    const signal = this.abortController.signal;
    this.running = true;
    this.paused = false;
    this.errorMessage = null;
    this.nextRetryInSec = null;
    const autoRecover = this.cfg.autoRecover !== false;

    // Acquire Screen Wake Lock to prevent system sleep during long multi-hour sweeps
    void this.acquireWakeLock();
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (this.running && !this.paused && !this.discarded) {
        this.emit();
      }
    }, 1000);
    if (typeof document !== 'undefined') {
      this.visibilityListener = () => {
        if (document.visibilityState === 'visible' && this.running && !this.paused) {
          void this.acquireWakeLock();
        }
      };
      document.addEventListener('visibilitychange', this.visibilityListener);
    }

    const buildClients = () => {
      const l1Client = new SmartRpcClient({
        rpcUrl: this.cfg.l1RpcUrl,
        fallbackRpcUrls: this.cfg.fallbackL1RpcUrl ? [this.cfg.fallbackL1RpcUrl] : [],
        proxyMode: this.cfg.proxyMode,
        signal,
        onRequest: () => {
          this.rpcRequestsCount += 1;
        },
      });

      const l2Urls = this.cfg.skipL2
        ? []
        : deriveFraxtalL2RpcUrls(this.cfg.l1RpcUrl, this.cfg.l2RpcOverride);
      const l2Client =
        l2Urls.length > 0
          ? new SmartRpcClient({
              rpcUrl: l2Urls[0],
              fallbackRpcUrls: l2Urls.slice(1),
              proxyMode: this.cfg.proxyMode,
              signal,
              onRequest: () => {
                this.rpcRequestsCount += 1;
              },
            })
          : null;
      return { l1Client, l2Client };
    };

    const continuousMode = this.cfg.untilSurvivor && this.cfg.trials <= 0;
    const workers = Math.max(1, Math.min(32, Math.trunc(this.cfg.workers)));
    const directBatch = 25;
    let consecutiveFailures = 0;
    let consecutiveErrorWaves = 0;
    let probedOk = this.resumedFromCheckpoint && (this.mc3Avail.L1 || this.mc3Avail.L2);

    try {
      while (this.running && !signal.aborted && (continuousMode || this.executedTotal < this.cfg.trials)) {
        const { l1Client, l2Client } = buildClients();

        try {
          if (!probedOk) {
            this.status = 'probing';
            this.emit();
            const [bnRes, l1Mc3, l2Mc3] = await Promise.all([
              l1Client.callRaw<Hex>('eth_blockNumber', []).catch(() => ({ result: undefined } as JsonRpcResponse<Hex>)),
              this.cfg.engine !== 'direct' ? l1Client.hasMulticall3().catch(() => false) : Promise.resolve(false),
              this.cfg.engine !== 'direct' && l2Client ? l2Client.hasMulticall3().catch(() => false) : Promise.resolve(false),
            ]);

            let l1LatestNum = 0;
            if (bnRes.result && typeof bnRes.result === 'string' && bnRes.result.startsWith('0x')) {
              this.l1BlockTag = bnRes.result;
              l1LatestNum = Number(BigInt(bnRes.result));
            } else if (!this.l1BlockTag || this.l1BlockTag === 'latest') {
              this.l1BlockTag = 'latest';
            }
            this.mc3Avail = { L1: l1Mc3, L2: l2Mc3 };
            probedOk = true;

            if (this.cfg.excludeHistoricalLogs !== false && !this.historicalHarvested) {
              this.status = 'harvesting_logs';
              this.emit();
              await this.harvestHistoricalLogs(l1Client, l2Client, l1LatestNum);
              this.historicalHarvested = true;
            }
          }

          this.activeSegmentStartMs = Date.now();
          this.status = 'running';
          this.nextRetryInSec = null;
          this.persistCheckpointNow(true, true);
          this.emit();

          while (this.running && !signal.aborted && (continuousMode || this.executedTotal < this.cfg.trials)) {
            await this.waitIfPaused();
            if (!this.running || signal.aborted) break;

            if (typeof navigator !== 'undefined' && navigator.onLine === false) {
              throw new Error('ネットワーク切断 (offline) を検知しました');
            }

            if (this.seenHashes.size >= 400_000) {
              this.seenHashes.clear();
            }

            const mcPack = this.currentMc3Pack;
            const targetWave = Math.min(8000, Math.max(500, workers * mcPack));
            const need = continuousMode
              ? targetWave
              : Math.min(targetWave, this.cfg.trials - this.executedTotal);

            const waveMc3: Record<FuzzLayer, FuzzTrial[]> = { L1: [], L2: [] };
            const waveDirect: Record<FuzzLayer, FuzzTrial[]> = { L1: [], L2: [] };
            let waveCount = 0;
            const maxAttempts = Math.max(need * 12, 500);

            for (let a = 0; a < maxAttempts && waveCount < need; a++) {
              const tgt = pick(this.rng, this.targets);
              const canMc3 = this.mc3Avail[tgt.layer];
              let useMc3 =
                (this.cfg.engine === 'multicall3' && canMc3) ||
                (this.cfg.engine === 'hybrid' && canMc3 && this.rng() < 0.75);
              const selSpec = pick(this.rng, ANTI_CANONICAL_SELECTORS);
              let [callerClass, callerAddr] = this.pickCaller(tgt, useMc3);
              const enc = this.encodeDisjointCalldata(selSpec, tgt, callerAddr);

              if (useMc3 && enc.valueWei !== '0') {
                if (this.cfg.engine === 'multicall3') {
                  enc.valueWei = '0';
                } else {
                  useMc3 = false;
                  [callerClass, callerAddr] = this.pickCaller(tgt, false);
                }
              }

              const cand: FuzzTrial = {
                trialId: this.trialSeq + 1,
                layer: tgt.layer,
                target: tgt.address,
                targetRole: tgt.role,
                targetDomain: tgt.domain,
                selectorName: selSpec.name,
                selectorHex: selSpec.selector,
                selectorDomain: selSpec.nativeDomain,
                callerClass,
                caller: callerAddr,
                argMutation: enc.argMutation,
                tokenPairUsed: enc.tokenPairUsed,
                amountUsed: enc.amountUsed,
                valueWei: enc.valueWei,
                calldata: enc.calldata,
                lane: useMc3 ? 'multicall3' : 'direct',
                disjointAxes: 0,
              };

              const check = this.isCanonicalOrNormal(cand);
              if (check.excluded) {
                if (check.reason === 'historical') {
                  this.excludedHistorical += 1;
                } else {
                  this.excludedCanonical += 1;
                }
                continue;
              }
              const h = fnv1a64(
                `${cand.layer}|${cand.target}|${cand.selectorName}|${cand.callerClass}|${cand.caller}|${cand.argMutation}|${cand.valueWei}|${cand.calldata.slice(0, 74)}`
              );
              if (this.seenHashes.has(h)) continue;
              this.seenHashes.add(h);

              this.trialSeq += 1;
              cand.disjointAxes = check.axes;
              if (useMc3) waveMc3[tgt.layer].push(cand);
              else waveDirect[tgt.layer].push(cand);
              waveCount += 1;
            }

            if (waveCount === 0) {
              this.seenHashes.clear();
              await new Promise<void>((r) => setTimeout(r, 50));
              continue;
            }

            type WorkItem = { kind: 'mc3' | 'direct'; layer: FuzzLayer; chunk: FuzzTrial[] };
            const workQueue: WorkItem[] = [];
            for (const layer of ['L1', 'L2'] as const) {
              if (layer === 'L2' && !l2Client) continue;
              const mList = waveMc3[layer];
              for (let i = 0; i < mList.length; i += mcPack) {
                workQueue.push({ kind: 'mc3', layer, chunk: mList.slice(i, i + mcPack) });
              }
              const dList = waveDirect[layer];
              for (let i = 0; i < dList.length; i += directBatch) {
                workQueue.push({ kind: 'direct', layer, chunk: dList.slice(i, i + directBatch) });
              }
            }

            let nextIdx = 0;
            let waveRpcErrors = 0;
            const waveRawSurvivors: FuzzSurvivor[] = [];
            const runWorker = async () => {
              while (this.running && !signal.aborted) {
                await this.waitIfPaused();
                if (!this.running || signal.aborted) break;
                const myIdx = nextIdx++;
                if (myIdx >= workQueue.length) break;
                const item = workQueue[myIdx];
                const client = item.layer === 'L1' ? l1Client : l2Client!;
                const btag = item.layer === 'L1' ? this.l1BlockTag : 'latest';
                const res =
                  item.kind === 'mc3'
                    ? await this.execMc3Chunk(client, item.chunk, btag)
                    : await this.execDirectChunk(client, item.chunk, btag);

                if (this.discarded || !this.running || signal.aborted) break;
                this.executedTotal += item.chunk.length;
                this.revertedCount += res.reverted;
                this.rpcErrorCount += res.rpcErrors;
                waveRpcErrors += res.rpcErrors;
                this.nonRevertTotal += res.rawSurvivors.length;
                for (const pv of res.panics) {
                  if (this.panicSurvivors.length < 100) this.panicSurvivors.unshift(pv);
                }
                for (const [k, v] of res.reasons.entries()) {
                  this.revertReasons.set(k, (this.revertReasons.get(k) || 0) + v);
                }
                waveRawSurvivors.push(...res.rawSurvivors);
                this.emit();
              }
            };

            const laneCount = Math.min(workers, Math.max(1, workQueue.length));
            await Promise.all(Array.from({ length: laneCount }, () => runWorker()));
            if (!this.running || signal.aborted) break;

            // Detect RPC blackout / 429 rate-limit storm (>= 80% errors in a wave) and trigger self-healing backoff
            if (waveCount > 0 && waveRpcErrors >= Math.ceil(waveCount * 0.8)) {
              consecutiveErrorWaves += 1;
              if (consecutiveErrorWaves >= 2 && this.currentMc3Pack > 50) {
                this.currentMc3Pack = Math.max(50, Math.floor(this.currentMc3Pack / 2));
              }
              if (autoRecover) {
                throw new Error(
                  `RPC応答エラー集中 (${waveRpcErrors}/${waveCount}件 / 429制限または一時切断の可能性)`
                );
              }
            } else {
              consecutiveFailures = 0;
              consecutiveErrorWaves = 0;
            }

            const newSimEv = await this.triageWaveSurvivors(waveRawSurvivors, l1Client, l2Client);
            this.persistCheckpointNow(true, newSimEv > 0);
            this.emit();

            // sim_logs > 0 is NEVER promoted to CRITICAL and NEVER triggers false early-stop!
            // Continuous mode runs until user stops or finite trial limit completes.
          }

          if (!this.running || signal.aborted) break;
          if (!continuousMode && this.executedTotal >= this.cfg.trials) break;
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            throw err;
          }
          const reason = err instanceof Error ? err.message : String(err);
          if (!autoRecover) {
            throw err;
          }
          if (this.activeSegmentStartMs > 0) {
            this.elapsedBeforeMs += Date.now() - this.activeSegmentStartMs;
            this.activeSegmentStartMs = 0;
          }
          consecutiveFailures += 1;
          this.recoveryCount += 1;
          this.lastRecoveryReason = reason.slice(0, 140);
          this.status = 'recovering';
          // Force re-probe after repeated failures in case RPC block or Multicall3 route needs refresh
          if (consecutiveFailures >= 3) {
            probedOk = false;
          }
          this.persistCheckpointNow(true, true);
          const delaySec = Math.min(30, 2 * Math.pow(2, Math.min(4, consecutiveFailures - 1)));
          await this.sleepForRecovery(delaySec, signal);
        }
      }

      if (this.running) {
        if (this.activeSegmentStartMs > 0) {
          this.elapsedBeforeMs += Date.now() - this.activeSegmentStartMs;
          this.activeSegmentStartMs = 0;
        }
        this.running = false;
        this.status = 'completed';
        this.releaseWakeLock();
        this.persistCheckpointNow(false, true);
        this.emit();
      }
    } catch (err) {
      this.stopHeartbeat();
      this.releaseWakeLock();
      if (err instanceof DOMException && err.name === 'AbortError') {
        this.running = false;
        this.status = 'stopped';
        this.emit();
        return;
      }
      this.running = false;
      this.errorMessage = err instanceof Error ? err.message : String(err);
      this.status = 'error';
      this.persistCheckpointNow(false, true);
      this.emit();
    } finally {
      this.stopHeartbeat();
    }
  }
}
