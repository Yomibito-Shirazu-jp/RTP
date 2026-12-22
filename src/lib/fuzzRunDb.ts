import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import {
  reclassifySurvivor,
  type FuzzCheckpoint,
  type FuzzEngineMode,
  type FuzzSurvivor,
  type FuzzTrial,
} from './fraxtalLiveFuzzer';

export type StoredFuzzRunStatus =
  | 'running'
  | 'paused'
  | 'stopped'
  | 'completed'
  | 'error';

export interface SavedFuzzRunRecord {
  runId: string;
  ownerId: string;
  chainId: number;
  status: StoredFuzzRunStatus;
  stopReason: string;
  engine: FuzzEngineMode;
  seed: number;
  rngState: number;
  trialSeq: number;
  trialsRequested: number;
  trialsExecuted: number;
  excludedCanonical: number;
  excludedHistorical: number;
  revertedCount: number;
  rpcErrorCount: number;
  nonRevertTotal: number;
  simEventObservedCount: number;
  uniqueSimEventCount: number;
  confirmedVulnerabilityCount: number;
  unknownVulnerabilityCount: number;
  evmPanicCount: number;
  fallbackCatchallCount: number;
  recoveryCount: number;
  elapsedMs: number;
  currentMc3Pack: number;
  l1BlockTag: string;
  uniqueSimEventKeys: string[];
  highSignalSurvivors: FuzzSurvivor[];
  panicSurvivors: FuzzSurvivor[];
  topRevertReasons: Array<{ reason: string; count: number }>;
  historicalStats: {
    harvested: boolean;
    logsScanned: number;
    l1Blocks: number;
    l2Blocks: number;
    seenTokenPairsCount: number;
    seenTargetCallersCount: number;
    seenTargetSelectorsCount: number;
    orphanL1: string[];
    orphanL2: string[];
  };
  createdAtIso: string;
  updatedAtIso: string;
}

function makeRunId(seed: number): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `fuzz252_s${Math.abs(Math.trunc(seed))}_${Date.now()}_${rand}`
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 120);
}

function sanitizeBlockTag(tag: string | undefined): string {
  const t = (tag || 'latest').trim();
  if (/^(latest|0x[0-9a-fA-F]+)$/.test(t) && t.length <= 32) return t;
  return 'latest';
}

function sanitizeSurvivor(raw: FuzzSurvivor): Record<string, unknown> {
  const sv = reclassifySurvivor(raw);
  return {
    trialId: Math.max(0, Math.trunc(sv.trialId || 0)),
    layer: sv.layer === 'L2' ? 'L2' : 'L1',
    target: String(sv.target || '').slice(0, 64),
    targetRole: String(sv.targetRole || '').slice(0, 80),
    targetDomain: String(sv.targetDomain || '').slice(0, 64),
    selectorName: String(sv.selectorName || '').slice(0, 80),
    selectorHex: String(sv.selectorHex || '').slice(0, 16),
    selectorDomain: String(sv.selectorDomain || '').slice(0, 64),
    callerClass: String(sv.callerClass || '').slice(0, 64),
    caller: String(sv.caller || '').slice(0, 64),
    argMutation: String(sv.argMutation || '').slice(0, 120),
    tokenPairUsed: sv.tokenPairUsed
      ? [String(sv.tokenPairUsed[0]).slice(0, 64), String(sv.tokenPairUsed[1]).slice(0, 64)]
      : null,
    amountUsed: String(sv.amountUsed || '0').slice(0, 96),
    valueWei: String(sv.valueWei || '0').slice(0, 96),
    calldata: String(sv.calldata || '0x').slice(0, 1024),
    lane: sv.lane === 'direct' ? 'direct' : 'multicall3',
    disjointAxes: Math.max(0, Math.min(3, Math.trunc(sv.disjointAxes || 0))),
    status: sv.status === 'EVM_PANIC' ? 'EVM_PANIC' : 'NON_REVERT',
    severity: 'UNKNOWN',
    simEventObserved: sv.simEventObserved,
    persistentStateChange: 'UNKNOWN',
    securityImpact: 'UNKNOWN',
    vulnerabilityStatus: 'UNKNOWN',
    callerSignable: Boolean(sv.callerSignable),
    triageClass: sv.triageClass === 'FALLBACK_CATCHALL' ? 'FALLBACK_CATCHALL' : 'HIGH_SIGNAL_NON_REVERT',
    sentinelStatus: String(sv.sentinelStatus || '').slice(0, 32),
    sentinelReverted: Boolean(sv.sentinelReverted),
    simLogsCount: typeof sv.simLogsCount === 'number' ? Math.trunc(sv.simLogsCount) : null,
    simGasUsed: typeof sv.simGasUsed === 'number' ? Math.trunc(sv.simGasUsed) : null,
    verificationNote: String(sv.verificationNote || '').slice(0, 220),
    returnData: String(sv.returnData || '').slice(0, 140),
    returnBytes: Math.max(0, Math.trunc(sv.returnBytes || 0)),
    panicCode: sv.panicCode ? String(sv.panicCode).slice(0, 16) : '',
    panicName: sv.panicName ? String(sv.panicName).slice(0, 64) : '',
    detail: sv.detail ? String(sv.detail).slice(0, 160) : '',
    foundAtMs: Math.max(0, Math.trunc(sv.foundAtMs || Date.now())),
  };
}

function tsToIso(val: unknown): string {
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (val && typeof val === 'object' && 'toDate' in val && typeof (val as { toDate: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  return new Date().toISOString();
}

function normalizeStatus(raw: unknown): StoredFuzzRunStatus {
  if (raw === 'running' || raw === 'paused' || raw === 'stopped' || raw === 'completed' || raw === 'error') {
    return raw;
  }
  return 'stopped';
}

export async function saveFuzzRunCheckpointToDb(params: {
  existingRunId?: string | null;
  checkpoint: FuzzCheckpoint;
  status: StoredFuzzRunStatus;
  stopReason: string;
  engine: FuzzEngineMode;
  trialsRequested: number;
}): Promise<{ runId: string; savedAtIso: string }> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('DB保存には Google ログインが必要です。');
  }

  const cp = params.checkpoint;
  const runId =
    params.existingRunId && /^[a-zA-Z0-9_-]{1,128}$/.test(params.existingRunId)
      ? params.existingRunId
      : makeRunId(cp.seed);

  const uniqueKeys = cp.uniqueSimEventKeys.slice(0, 100).map((k) => String(k).slice(0, 180));
  const topHighSignal = cp.highSignalSurvivors.slice(0, 100).map(sanitizeSurvivor);
  const topPanics = cp.panicSurvivors.slice(0, 30).map(sanitizeSurvivor);
  const topReasons = cp.topRevertReasons.slice(0, 12).map((r) => ({
    reason: String(r.reason || '').slice(0, 80),
    count: Math.max(0, Math.trunc(r.count || 0)),
  }));

  const commonFields = {
    status: normalizeStatus(params.status),
    stopReason: String(params.stopReason || '').slice(0, 160),
    engine: params.engine,
    rngState: Math.max(0, cp.rngState >>> 0),
    trialSeq: Math.max(0, Math.trunc(cp.trialSeq)),
    trialsRequested: Math.max(0, Math.trunc(params.trialsRequested)),
    trialsExecuted: Math.max(0, Math.trunc(cp.executedTotal)),
    excludedCanonical: Math.max(0, Math.trunc(cp.excludedCanonical)),
    excludedHistorical: Math.max(0, Math.trunc(cp.excludedHistorical)),
    revertedCount: Math.max(0, Math.trunc(cp.revertedCount)),
    rpcErrorCount: Math.max(0, Math.trunc(cp.rpcErrorCount)),
    nonRevertTotal: Math.max(0, Math.trunc(cp.nonRevertTotal)),
    simEventObservedCount: Math.max(0, Math.trunc(cp.simEventObservedCount)),
    uniqueSimEventCount: Math.max(0, Math.min(100, uniqueKeys.length)),
    confirmedVulnerabilityCount: 0,
    unknownVulnerabilityCount: Math.max(0, Math.trunc(cp.unknownVulnerabilityCount)),
    evmPanicCount: Math.max(0, cp.panicSurvivors.length),
    fallbackCatchallCount: Math.max(0, cp.fallbackCatchalls.length),
    recoveryCount: Math.max(0, Math.trunc(cp.recoveryCount)),
    elapsedMs: Math.max(0, Math.trunc(cp.elapsedBeforeMs)),
    currentMc3Pack: Math.max(25, Math.min(500, Math.trunc(cp.currentMc3Pack))),
    l1BlockTag: sanitizeBlockTag(cp.l1BlockTag),
    uniqueSimEventKeys: uniqueKeys,
    highSignalSurvivors: topHighSignal,
    panicSurvivors: topPanics,
    topRevertReasons: topReasons,
    historicalStats: {
      harvested: Boolean(cp.historicalHarvested),
      logsScanned: Math.max(0, Math.trunc(cp.historicalLogsScanned)),
      l1Blocks: Math.max(0, Math.trunc(cp.historicalL1Blocks)),
      l2Blocks: Math.max(0, Math.trunc(cp.historicalL2Blocks)),
      seenTokenPairsCount: cp.historicalSeenTokenPairs.length,
      seenTargetCallersCount: cp.historicalSeenTargetCallers.length,
      seenTargetSelectorsCount: cp.historicalSeenTargetSelectors.length,
      orphanL1: cp.historicalOrphanAddrs.L1.slice(0, 120),
      orphanL2: cp.historicalOrphanAddrs.L2.slice(0, 120),
    },
    updatedAt: serverTimestamp(),
  };

  const docPath = `fuzzRuns/${runId}`;
  const ref = doc(db, 'fuzzRuns', runId);

  if (params.existingRunId && params.existingRunId === runId) {
    try {
      await updateDoc(ref, commonFields);
      return { runId, savedAtIso: new Date().toISOString() };
    } catch {
      // Fall through to create a fresh run doc (e.g. if previous run reached terminal state or was deleted)
    }
  }

  const freshRunId = params.existingRunId === runId ? makeRunId(cp.seed) : runId;
  const freshRef = doc(db, 'fuzzRuns', freshRunId);
  const createPayload = {
    ownerId: user.uid,
    chainId: 252,
    seed: Math.trunc(cp.seed),
    ...commonFields,
    createdAt: serverTimestamp(),
  };

  try {
    await setDoc(freshRef, createPayload);
    return { runId: freshRunId, savedAtIso: new Date().toISOString() };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, docPath);
  }
}

export async function listSavedFuzzRunsFromDb(maxItems = 20): Promise<SavedFuzzRunRecord[]> {
  const user = auth.currentUser;
  if (!user) return [];

  const collPath = 'fuzzRuns';
  try {
    const q = query(
      collection(db, collPath),
      where('ownerId', '==', user.uid),
      orderBy('updatedAt', 'desc'),
      limit(Math.max(1, Math.min(50, maxItems)))
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      const hs = (data.historicalStats || {}) as Record<string, unknown>;

      // Reclassify all stored survivors (including any legacy records that over-promoted sim_logs > 0 to CRITICAL)
      const rawHigh = Array.isArray(data.highSignalSurvivors)
        ? (data.highSignalSurvivors as Array<Partial<FuzzSurvivor> & FuzzTrial>)
        : [];
      const highSignalSurvivors = rawHigh.map((sv) => reclassifySurvivor(sv));

      const rawPanics = Array.isArray(data.panicSurvivors)
        ? (data.panicSurvivors as Array<Partial<FuzzSurvivor> & FuzzTrial>)
        : [];
      const panicSurvivors = rawPanics.map((sv) => reclassifySurvivor(sv));

      const uniqueSimEventKeys: string[] = Array.isArray(data.uniqueSimEventKeys)
        ? (data.uniqueSimEventKeys as string[])
        : Array.isArray(data.uniqueCriticalKeys)
          ? (data.uniqueCriticalKeys as string[])
          : [];

      const simEventObservedCount =
        typeof data.simEventObservedCount === 'number'
          ? Math.max(0, Math.trunc(data.simEventObservedCount))
          : typeof data.criticalCount === 'number'
            ? Math.max(0, Math.trunc(data.criticalCount))
            : highSignalSurvivors.filter((sv) => sv.simEventObserved === 'OBSERVED').length;

      const unknownVulnerabilityCount =
        typeof data.unknownVulnerabilityCount === 'number'
          ? Math.max(0, Math.trunc(data.unknownVulnerabilityCount))
          : highSignalSurvivors.length + Number(data.unconfirmedCount || 0) > highSignalSurvivors.length
            ? Math.max(highSignalSurvivors.length, Number(data.unconfirmedCount || 0) + Number(data.criticalCount || 0))
            : highSignalSurvivors.length;

      return {
        runId: d.id,
        ownerId: String(data.ownerId || ''),
        chainId: Number(data.chainId || 252),
        status: normalizeStatus(data.status),
        stopReason: String(data.stopReason || ''),
        engine: (data.engine || 'hybrid') as FuzzEngineMode,
        seed: Number(data.seed || 2522026),
        rngState: Number(data.rngState || 2522026) >>> 0,
        trialSeq: Number(data.trialSeq || 0),
        trialsRequested: Number(data.trialsRequested || 0),
        trialsExecuted: Number(data.trialsExecuted || 0),
        excludedCanonical: Number(data.excludedCanonical || 0),
        excludedHistorical: Number(data.excludedHistorical || 0),
        revertedCount: Number(data.revertedCount || 0),
        rpcErrorCount: Number(data.rpcErrorCount || 0),
        nonRevertTotal: Number(data.nonRevertTotal || 0),
        simEventObservedCount,
        uniqueSimEventCount:
          typeof data.uniqueSimEventCount === 'number'
            ? Math.max(0, Math.trunc(data.uniqueSimEventCount))
            : uniqueSimEventKeys.length,
        confirmedVulnerabilityCount: 0,
        unknownVulnerabilityCount,
        evmPanicCount: Number(data.evmPanicCount || panicSurvivors.length),
        fallbackCatchallCount: Number(data.fallbackCatchallCount || 0),
        recoveryCount: Number(data.recoveryCount || 0),
        elapsedMs: Number(data.elapsedMs || 0),
        currentMc3Pack: Number(data.currentMc3Pack || 250),
        l1BlockTag: String(data.l1BlockTag || 'latest'),
        uniqueSimEventKeys,
        highSignalSurvivors,
        panicSurvivors,
        topRevertReasons: Array.isArray(data.topRevertReasons)
          ? (data.topRevertReasons as Array<{ reason: string; count: number }>)
          : [],
        historicalStats: {
          harvested: Boolean(hs.harvested),
          logsScanned: Number(hs.logsScanned || 0),
          l1Blocks: Number(hs.l1Blocks || 0),
          l2Blocks: Number(hs.l2Blocks || 0),
          seenTokenPairsCount: Number(hs.seenTokenPairsCount || 0),
          seenTargetCallersCount: Number(hs.seenTargetCallersCount || 0),
          seenTargetSelectorsCount: Number(hs.seenTargetSelectorsCount || 0),
          orphanL1: Array.isArray(hs.orphanL1) ? (hs.orphanL1 as string[]) : [],
          orphanL2: Array.isArray(hs.orphanL2) ? (hs.orphanL2 as string[]) : [],
        },
        createdAtIso: tsToIso(data.createdAt),
        updatedAtIso: tsToIso(data.updatedAt),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, collPath);
  }
}

export async function deleteSavedFuzzRunFromDb(runId: string): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const docPath = `fuzzRuns/${runId}`;
  try {
    await deleteDoc(doc(db, 'fuzzRuns', runId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
}

export function fuzzRunRecordToCheckpoint(rec: SavedFuzzRunRecord): FuzzCheckpoint {
  const reclassifiedHigh = rec.highSignalSurvivors.map((sv) => reclassifySurvivor(sv));
  const reclassifiedPanics = rec.panicSurvivors.map((sv) => reclassifySurvivor(sv));
  return {
    version: 2,
    savedAtMs: Date.parse(rec.updatedAtIso) || Date.now(),
    wasRunning: false,
    seed: rec.seed,
    rngState: rec.rngState >>> 0,
    trialSeq: rec.trialSeq,
    executedTotal: rec.trialsExecuted,
    excludedCanonical: rec.excludedCanonical,
    excludedHistorical: rec.excludedHistorical,
    revertedCount: rec.revertedCount,
    rpcErrorCount: rec.rpcErrorCount,
    nonRevertTotal: rec.nonRevertTotal,
    rpcRequestsCount: 0,
    elapsedBeforeMs: rec.elapsedMs,
    currentMc3Pack: rec.currentMc3Pack,
    simEventObservedCount: rec.simEventObservedCount,
    uniqueSimEventKeys: [...rec.uniqueSimEventKeys],
    unknownVulnerabilityCount: rec.unknownVulnerabilityCount,
    recoveryCount: rec.recoveryCount,
    l1BlockTag: rec.l1BlockTag || 'latest',
    mc3Avail: { L1: false, L2: false },
    historicalHarvested: false, // Re-harvest live eth_getLogs on cloud resume so negative-space sets stay 100% fresh
    historicalLogsScanned: rec.historicalStats.logsScanned,
    historicalL1Blocks: rec.historicalStats.l1Blocks,
    historicalL2Blocks: rec.historicalStats.l2Blocks,
    historicalSeenTokenPairs: [],
    historicalSeenTargetCallers: [],
    historicalSeenTargetSelectors: [],
    historicalOrphanAddrs: {
      L1: [...rec.historicalStats.orphanL1],
      L2: [...rec.historicalStats.orphanL2],
    },
    topRevertReasons: [...rec.topRevertReasons],
    highSignalSurvivors: reclassifiedHigh,
    panicSurvivors: reclassifiedPanics,
    fallbackCatchalls: [],
  };
}
