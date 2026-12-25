import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  AlertTriangle,
  Check,
  Cloud,
  CloudUpload,
  Copy,
  Database,
  Download,
  History,
  Loader2,
  LogIn,
  LogOut,
  Pause,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Square,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import type { ProxyMode } from '../types/bridge';
import type { BridgeInventoryReport } from '../lib/bridgeInventory';
import type { PythonAuditorSettings } from '../lib/pythonChainAuditor';
import {
  FraxtalLiveFuzzerSession,
  buildCastCommandForSurvivor,
  buildSurvivorsCsv,
  buildSurvivorsJsonl,
  clearFuzzCheckpoint,
  deriveFraxtalL2RpcUrls,
  loadFuzzCheckpoint,
  maskRpcUrlForDisplay,
  reclassifySurvivor,
  type FuzzCheckpoint,
  type FuzzLiveSnapshot,
  type FuzzSurvivor,
} from '../lib/fraxtalLiveFuzzer';
import {
  deleteSavedFuzzRunFromDb,
  fuzzRunRecordToCheckpoint,
  listSavedFuzzRunsFromDb,
  saveFuzzRunCheckpointToDb,
  type SavedFuzzRunRecord,
  type StoredFuzzRunStatus,
} from '../lib/fuzzRunDb';
import { auth, signInWithGoogle, signOutUser } from '../firebase';
import { shortenAddress } from '../lib/chains';
import { copyTextWithFallback, triggerBrowserDownload } from '../lib/fileDownload';

interface FraxtalLiveFuzzerPanelProps {
  l1RpcUrl: string;
  fallbackL1RpcUrl: string;
  proxyMode: ProxyMode;
  report: BridgeInventoryReport | null;
  settings: PythonAuditorSettings;
  onUpdateSettings: (patch: Partial<PythonAuditorSettings>) => void;
  onOpenRpcOptions: () => void;
}

function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '-';
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  if (m < 60) return `${m}m ${s}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

function formatDbStatusLabel(status: StoredFuzzRunStatus): string {
  switch (status) {
    case 'completed':
      return '完了';
    case 'paused':
      return '一時停止';
    case 'stopped':
      return '停止保存';
    case 'error':
      return 'エラー保存';
    case 'running':
      return '実行中保存';
    default:
      return status;
  }
}

export function FraxtalLiveFuzzerPanel({
  l1RpcUrl,
  fallbackL1RpcUrl,
  proxyMode,
  report,
  settings,
  onUpdateSettings,
  onOpenRpcOptions,
}: FraxtalLiveFuzzerPanelProps) {
  const sessionRef = useRef<FraxtalLiveFuzzerSession | null>(null);
  const autoResumedOnceRef = useRef(false);
  const activeDbRunIdRef = useRef<string | null>(null);
  const lastAutoSavedStatusRef = useRef<string | null>(null);

  const [snapshot, setSnapshot] = useState<FuzzLiveSnapshot | null>(null);
  const [savedCheckpoint, setSavedCheckpoint] = useState<FuzzCheckpoint | null>(() => loadFuzzCheckpoint());
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [skipL2, setSkipL2] = useState<boolean>(false);
  const [excludeHistoricalLogs, setExcludeHistoricalLogs] = useState<boolean>(true);
  const [autoRecover, setAutoRecover] = useState<boolean>(true);

  // Firebase Auth & Firestore DB state
  const [user, setUser] = useState<User | null>(() => auth.currentUser);
  const [authBusy, setAuthBusy] = useState<boolean>(false);
  const [dbSaving, setDbSaving] = useState<boolean>(false);
  const [dbMessage, setDbMessage] = useState<string | null>(null);
  const [dbError, setDbError] = useState<string | null>(null);
  const [dbRuns, setDbRuns] = useState<SavedFuzzRunRecord[]>([]);
  const [dbLoadingList, setDbLoadingList] = useState<boolean>(false);
  const [showDbHistory, setShowDbHistory] = useState<boolean>(false);
  const [exportPreview, setExportPreview] = useState<{
    filename: string;
    content: string;
    blobUrl: string;
    formatLabel: string;
    sourceLabel: string;
    byteLength: number;
    recordCount: number;
  } | null>(null);
  const [exportCopied, setExportCopied] = useState<boolean>(false);

  useEffect(() => {
    const activeUrl = exportPreview?.blobUrl;
    return () => {
      if (activeUrl) {
        URL.revokeObjectURL(activeUrl);
      }
    };
  }, [exportPreview?.blobUrl]);

  const refreshDbRuns = useCallback(async () => {
    if (!auth.currentUser) {
      setDbRuns([]);
      return;
    }
    setDbLoadingList(true);
    try {
      const items = await listSavedFuzzRunsFromDb(20);
      setDbRuns(items);
    } catch (err) {
      setDbError(err instanceof Error ? err.message.slice(0, 140) : 'DB履歴の読込に失敗しました');
    } finally {
      setDbLoadingList(false);
    }
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      if (nextUser) {
        setDbError(null);
        void refreshDbRuns();
      } else {
        setDbRuns([]);
        activeDbRunIdRef.current = null;
      }
    });
    return unsub;
  }, [refreshDbRuns]);

  const persistToFirestoreDb = useCallback(
    async (
      cp: FuzzCheckpoint,
      dbStatus: StoredFuzzRunStatus,
      stopReason: string,
      opts?: { silent?: boolean }
    ) => {
      if (!auth.currentUser) return;
      if (cp.executedTotal <= 0 && cp.highSignalSurvivors.length === 0 && cp.panicSurvivors.length === 0) {
        return;
      }
      setDbSaving(true);
      setDbError(null);
      try {
        const res = await saveFuzzRunCheckpointToDb({
          existingRunId: activeDbRunIdRef.current,
          checkpoint: cp,
          status: dbStatus,
          stopReason,
          engine: settings.fraxtalFuzzEngine,
          trialsRequested: settings.fraxtalFuzzTrials,
        });
        activeDbRunIdRef.current = res.runId;
        setDbMessage(
          `DB保存済 (${new Date(res.savedAtIso).toLocaleTimeString()} · ${cp.executedTotal.toLocaleString()}件)`
        );
        void refreshDbRuns();
      } catch (err) {
        if (!opts?.silent) {
          setDbError(err instanceof Error ? err.message.slice(0, 160) : 'DB保存に失敗しました');
        }
      } finally {
        setDbSaving(false);
      }
    },
    [settings.fraxtalFuzzEngine, settings.fraxtalFuzzTrials, refreshDbRuns]
  );

  const startSession = useCallback(
    (checkpointToUse: FuzzCheckpoint | null, resumeDbRunId?: string | null) => {
      sessionRef.current?.discard();
      activeDbRunIdRef.current = resumeDbRunId ?? (checkpointToUse ? activeDbRunIdRef.current : null);
      lastAutoSavedStatusRef.current = null;

      const session = new FraxtalLiveFuzzerSession(
        {
          l1RpcUrl,
          fallbackL1RpcUrl,
          l2RpcOverride: settings.l2RpcOverride,
          proxyMode,
          report,
          trials: settings.fraxtalFuzzTrials,
          seed: checkpointToUse ? checkpointToUse.seed : settings.fraxtalFuzzSeed,
          minDisjointAxes: settings.fraxtalFuzzMinDisjoint,
          engine: settings.fraxtalFuzzEngine,
          workers: settings.fraxtalFuzzWorkers,
          mc3Batch: settings.fraxtalFuzzMc3Batch,
          untilSurvivor: settings.fraxtalFuzzUntilSurvivor,
          skipL2,
          excludeHistoricalLogs,
          autoRecover,
          persistCheckpoint: true,
          initialCheckpoint: checkpointToUse,
        },
        (nextSnap) => {
          if (sessionRef.current !== session) return;
          setSnapshot(nextSnap);
        }
      );
      sessionRef.current = session;
      setSavedCheckpoint(null);
      setSnapshot(session.getSnapshot());
      void session.start();
    },
    [
      l1RpcUrl,
      fallbackL1RpcUrl,
      settings.l2RpcOverride,
      settings.fraxtalFuzzTrials,
      settings.fraxtalFuzzSeed,
      settings.fraxtalFuzzMinDisjoint,
      settings.fraxtalFuzzEngine,
      settings.fraxtalFuzzWorkers,
      settings.fraxtalFuzzMc3Batch,
      settings.fraxtalFuzzUntilSurvivor,
      proxyMode,
      report,
      skipL2,
      excludeHistoricalLogs,
      autoRecover,
    ]
  );

  // Auto-save to Firestore DB whenever the run enters a stopped/paused/completed/error state
  useEffect(() => {
    if (!snapshot || !user) return;
    const st = snapshot.status;
    if (st !== 'stopped' && st !== 'paused' && st !== 'completed' && st !== 'error') {
      lastAutoSavedStatusRef.current = null;
      return;
    }
    const dedupKey = `${st}:${snapshot.trialsExecuted}:${snapshot.simEventObservedCount}`;
    if (lastAutoSavedStatusRef.current === dedupKey) return;
    lastAutoSavedStatusRef.current = dedupKey;

    const cp = sessionRef.current?.exportCheckpoint(false) ?? loadFuzzCheckpoint();
    if (!cp) return;
    const reason =
      st === 'completed'
        ? '指定回数の全探索が完了'
        : st === 'paused'
          ? '一時停止時に自動保存'
          : st === 'error'
            ? `エラー停止: ${snapshot.errorMessage || 'unknown'}`
            : '停止時に自動保存';
    void persistToFirestoreDb(cp, st, reason, { silent: true });
  }, [snapshot, user, persistToFirestoreDb]);

  // Auto-resume seamlessly if browser reloaded or crashed while a sweep was actively running
  useEffect(() => {
    if (autoResumedOnceRef.current) return;
    if (!autoRecover || !l1RpcUrl.trim()) return;
    const cp = loadFuzzCheckpoint();
    if (cp && cp.wasRunning && cp.executedTotal >= 0) {
      autoResumedOnceRef.current = true;
      startSession(cp);
    }
  }, [autoRecover, l1RpcUrl, startSession]);

  // Flush local checkpoint on tab close / reload so progress is never lost
  useEffect(() => {
    const onUnload = () => {
      const s = sessionRef.current;
      if (!s) return;
      const st = s.getSnapshot().status;
      const active =
        st === 'running' || st === 'recovering' || st === 'probing' || st === 'harvesting_logs';
      s.persistCheckpointNow(active, true);
    };
    window.addEventListener('beforeunload', onUnload);
    window.addEventListener('pagehide', onUnload);
    return () => {
      window.removeEventListener('beforeunload', onUnload);
      window.removeEventListener('pagehide', onUnload);
      sessionRef.current?.stop(true);
    };
  }, []);

  const derivedL2Urls = useMemo(
    () => deriveFraxtalL2RpcUrls(l1RpcUrl, settings.l2RpcOverride),
    [l1RpcUrl, settings.l2RpcOverride]
  );

  const l1Masked = useMemo(() => maskRpcUrlForDisplay(l1RpcUrl), [l1RpcUrl]);
  const l2Masked = useMemo(
    () => (skipL2 ? '(L1のみ)' : maskRpcUrlForDisplay(derivedL2Urls[0] || '')),
    [skipL2, derivedL2Urls]
  );

  const handlePlay = useCallback(() => {
    if (sessionRef.current && snapshot?.status === 'paused') {
      sessionRef.current.resume();
      return;
    }
    const existingCp = savedCheckpoint ?? loadFuzzCheckpoint();
    const shouldResumeCp =
      existingCp && existingCp.executedTotal > 0 && snapshot?.status !== 'completed';
    startSession(shouldResumeCp ? existingCp : null);
  }, [snapshot?.status, savedCheckpoint, startSession]);

  const handlePause = useCallback(() => {
    sessionRef.current?.pause();
    const cp = sessionRef.current?.exportCheckpoint(false) ?? loadFuzzCheckpoint();
    setSavedCheckpoint(cp);
  }, []);

  const handleStop = useCallback(() => {
    sessionRef.current?.stop(false);
    const cp = sessionRef.current?.exportCheckpoint(false) ?? loadFuzzCheckpoint();
    setSavedCheckpoint(cp);
  }, []);

  const handleReset = useCallback(() => {
    const active = sessionRef.current;
    sessionRef.current = null;
    active?.discard();
    activeDbRunIdRef.current = null;
    lastAutoSavedStatusRef.current = null;
    autoResumedOnceRef.current = true;
    clearFuzzCheckpoint();
    setSavedCheckpoint(null);
    setSnapshot(null);
    setExportPreview(null);
    setExportCopied(false);
    setDbMessage(null);
    setDbError(null);
  }, []);

  const handleManualSaveToDb = useCallback(async () => {
    if (!auth.currentUser) {
      setDbError('DB保存には Google ログインが必要です。');
      return;
    }
    const cp = sessionRef.current?.exportCheckpoint(false) ?? savedCheckpoint ?? loadFuzzCheckpoint();
    if (!cp) {
      setDbError('保存できる探索チェックポイントがまだありません。');
      return;
    }
    const rawStatus = snapshot?.status;
    const dbStatus: StoredFuzzRunStatus =
      rawStatus === 'completed' || rawStatus === 'paused' || rawStatus === 'error'
        ? rawStatus
        : rawStatus === 'running' || rawStatus === 'recovering'
          ? 'running'
          : 'stopped';
    await persistToFirestoreDb(cp, dbStatus, '手動DB保存');
  }, [snapshot?.status, savedCheckpoint, persistToFirestoreDb]);

  const handleGoogleLogin = useCallback(async () => {
    setAuthBusy(true);
    setDbError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      setDbError(err instanceof Error ? err.message.slice(0, 140) : 'Googleログインに失敗しました');
    } finally {
      setAuthBusy(false);
    }
  }, []);

  const handleLogout = useCallback(async () => {
    setAuthBusy(true);
    try {
      await signOutUser();
      setDbMessage(null);
    } finally {
      setAuthBusy(false);
    }
  }, []);

  const handleResumeFromDbRecord = useCallback(
    (rec: SavedFuzzRunRecord) => {
      const cp = fuzzRunRecordToCheckpoint(rec);
      onUpdateSettings({
        fraxtalFuzzEngine: rec.engine,
        fraxtalFuzzTrials: rec.trialsRequested,
        fraxtalFuzzSeed: rec.seed,
        fraxtalFuzzUntilSurvivor: rec.trialsRequested === 0,
      });
      startSession(cp, rec.status === 'completed' ? null : rec.runId);
      setShowDbHistory(false);
    },
    [onUpdateSettings, startSession]
  );

  const handleDeleteDbRecord = useCallback(
    async (runId: string) => {
      try {
        await deleteSavedFuzzRunFromDb(runId);
        if (activeDbRunIdRef.current === runId) {
          activeDbRunIdRef.current = null;
        }
        setDbRuns((prev) => prev.filter((r) => r.runId !== runId));
      } catch (err) {
        setDbError(err instanceof Error ? err.message.slice(0, 140) : 'DBレコードの削除に失敗しました');
      }
    },
    []
  );

  const handleCopyCast = useCallback(
    async (sv: FuzzSurvivor, key: string) => {
      const cmd = buildCastCommandForSurvivor(sv, l1RpcUrl, derivedL2Urls[0] || 'https://rpc.frax.com');
      const ok = await copyTextWithFallback(cmd);
      if (ok) {
        setCopiedId(key);
        setTimeout(() => setCopiedId((prev) => (prev === key ? null : prev)), 1500);
      }
    },
    [l1RpcUrl, derivedL2Urls]
  );

  const runExport = useCallback(
    (
      format: 'json' | 'jsonl' | 'csv',
      opts: {
        sourceLabel: string;
        filenameBase: string;
        summary: Record<string, unknown>;
        highSignalSurvivors: FuzzSurvivor[];
        panicSurvivors: FuzzSurvivor[];
      }
    ) => {
      const hs = opts.highSignalSurvivors.map(reclassifySurvivor);
      const pan = opts.panicSurvivors.map(reclassifySurvivor);
      const recordCount = hs.length + pan.length;
      let content: string;
      let mimeType: string;
      let ext: string;
      let formatLabel: string;

      if (format === 'json') {
        content = JSON.stringify(
          {
            schema: 'fraxtal_252_fuzz_export_v2',
            exportedAtIso: new Date().toISOString(),
            verificationPolicy: {
              simLogsDoesNotConfirmVulnerability: true,
              independentAxes: [
                'simEventObserved',
                'persistentStateChange',
                'securityImpact',
                'vulnerabilityStatus',
              ],
            },
            summary: opts.summary,
            highSignalSurvivors: hs,
            panicSurvivors: pan,
          },
          null,
          2
        );
        mimeType = 'application/json;charset=utf-8';
        ext = 'json';
        formatLabel = 'JSON';
      } else if (format === 'jsonl') {
        const rows = buildSurvivorsJsonl(hs, pan);
        content =
          rows.trim().length > 0
            ? rows
            : `${JSON.stringify({ recordType: 'run_summary', exportedAtIso: new Date().toISOString(), ...opts.summary })}\n`;
        mimeType = 'application/x-ndjson;charset=utf-8';
        ext = 'jsonl';
        formatLabel = 'JSONL';
      } else {
        content = buildSurvivorsCsv(hs, pan);
        mimeType = 'text/csv;charset=utf-8';
        ext = 'csv';
        formatLabel = 'CSV';
      }

      const filename = `${opts.filenameBase}.${ext}`;
      const { blobUrl, byteLength } = triggerBrowserDownload({
        filename,
        content,
        mimeType,
        autoRevokeMs: 0,
      });

      setExportCopied(false);
      setExportPreview({
        filename,
        content,
        blobUrl,
        formatLabel,
        sourceLabel: opts.sourceLabel,
        byteLength,
        recordCount,
      });
    },
    []
  );

  const handleDownload = useCallback(
    (format: 'json' | 'jsonl' | 'csv') => {
      if (snapshot) {
        runExport(format, {
          sourceLabel: `現在の探索結果 (${snapshot.trialsExecuted.toLocaleString()}件実行)`,
          filenameBase: `fraxtal_252_fuzz_survivors_${snapshot.trialsExecuted}`,
          summary: {
            status: snapshot.status,
            trialsExecuted: snapshot.trialsExecuted,
            trialsRequested: snapshot.trialsRequested,
            continuousMode: snapshot.continuousMode,
            highSignalCount: snapshot.highSignalCount,
            simEventObservedCount: snapshot.simEventObservedCount,
            uniqueSimEventCount: snapshot.uniqueSimEventCount,
            confirmedVulnerabilityCount: 0,
            unknownVulnerabilityCount: snapshot.unknownVulnerabilityCount,
            evmPanicCount: snapshot.evmPanicCount,
            revertRatePct: snapshot.revertRatePct,
            rpcRequestsCount: snapshot.rpcRequestsCount,
            rpcErrorCount: snapshot.rpcErrorCount,
          },
          highSignalSurvivors: snapshot.highSignalSurvivors,
          panicSurvivors: snapshot.panicSurvivors,
        });
        return;
      }
      if (savedCheckpoint) {
        runExport(format, {
          sourceLabel: `ローカルチェックポイント (${savedCheckpoint.executedTotal.toLocaleString()}件実行)`,
          filenameBase: `fraxtal_252_checkpoint_${savedCheckpoint.executedTotal}`,
          summary: {
            seed: savedCheckpoint.seed,
            trialsExecuted: savedCheckpoint.executedTotal,
            nonRevertTotal: savedCheckpoint.nonRevertTotal,
            highSignalCount: savedCheckpoint.highSignalSurvivors.length,
            simEventObservedCount: savedCheckpoint.simEventObservedCount,
            confirmedVulnerabilityCount: 0,
            unknownVulnerabilityCount: savedCheckpoint.unknownVulnerabilityCount,
            evmPanicCount: savedCheckpoint.panicSurvivors.length,
            rpcRequestsCount: savedCheckpoint.rpcRequestsCount,
            rpcErrorCount: savedCheckpoint.rpcErrorCount,
            savedAtIso: new Date(savedCheckpoint.savedAtMs).toISOString(),
          },
          highSignalSurvivors: savedCheckpoint.highSignalSurvivors,
          panicSurvivors: savedCheckpoint.panicSurvivors,
        });
      }
    },
    [snapshot, savedCheckpoint, runExport]
  );

  const handleDownloadDbRecord = useCallback(
    (rec: SavedFuzzRunRecord, format: 'json' | 'jsonl' | 'csv') => {
      const safeId = rec.runId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32);
      runExport(format, {
        sourceLabel: `DB保存履歴 [${formatDbStatusLabel(rec.status)}] (${rec.trialsExecuted.toLocaleString()}件実行)`,
        filenameBase: `fraxtal_252_db_${safeId}`,
        summary: {
          runId: rec.runId,
          status: rec.status,
          engine: rec.engine,
          seed: rec.seed,
          trialsExecuted: rec.trialsExecuted,
          trialsRequested: rec.trialsRequested,
          nonRevertTotal: rec.nonRevertTotal,
          highSignalCount: rec.highSignalSurvivors.length,
          simEventObservedCount: rec.simEventObservedCount,
          uniqueSimEventCount: rec.uniqueSimEventCount,
          confirmedVulnerabilityCount: 0,
          unknownVulnerabilityCount: rec.unknownVulnerabilityCount,
          evmPanicCount: rec.evmPanicCount,
          stopReason: rec.stopReason || null,
          updatedAtIso: rec.updatedAtIso,
        },
        highSignalSurvivors: rec.highSignalSurvivors,
        panicSurvivors: rec.panicSurvivors,
      });
    },
    [runExport]
  );

  const handleCopyExportPreview = useCallback(async () => {
    if (!exportPreview) return;
    const ok = await copyTextWithFallback(exportPreview.content);
    if (ok) {
      setExportCopied(true);
      setTimeout(() => setExportCopied(false), 1800);
    }
  }, [exportPreview]);

  const isRunning =
    snapshot?.status === 'running' ||
    snapshot?.status === 'recovering' ||
    snapshot?.status === 'probing' ||
    snapshot?.status === 'harvesting_logs';
  const isPaused = snapshot?.status === 'paused';
  const progressPct =
    snapshot && !snapshot.continuousMode && snapshot.trialsRequested > 0
      ? Math.min(100, (snapshot.trialsExecuted / snapshot.trialsRequested) * 100)
      : 0;

  const totalFindings = (snapshot?.highSignalCount ?? 0) + (snapshot?.evmPanicCount ?? 0);

  return (
    <section
      id="fraxtal-live-fuzzer"
      className="rounded-lg border border-red-200 dark:border-red-900/60 bg-white dark:bg-slate-900 p-4 space-y-3"
    >
      {/* Title + Quick Presets */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-slate-800">
        <div className="space-y-0.5">
          <div className="text-xs font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
            <Zap className="w-3.5 h-3.5 text-red-500" />
            <span>Fraxtal (#252) 非交差ランダム×ランダム ライブ探索ランナー（UI直接実行）</span>
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            過去ログ（L1/L2 eth_getLogs）に出現済みの組み合わせと通常ペアを全除外し、未出現空間を Multicall3 一括実行で読み取り専用探索します。Simイベント観測・永続状態変更・セキュリティ影響・脆弱性判定は独立軸で管理します。
          </div>
        </div>

        <div className="inline-flex flex-wrap items-center gap-1">
          {[
            { label: '100万', val: 1000000, continuous: false },
            { label: '1000万', val: 10000000, continuous: false },
            { label: '3000万', val: 30000000, continuous: false },
            { label: '1億', val: 100000000, continuous: false },
            { label: '∞ 連続探索（自動復旧）', val: 0, continuous: true },
          ].map((preset) => {
            const active =
              settings.fraxtalFuzzTrials === preset.val &&
              (!preset.continuous || settings.fraxtalFuzzUntilSurvivor);
            return (
              <button
                key={preset.label}
                type="button"
                disabled={isRunning}
                onClick={() =>
                  onUpdateSettings({
                    fraxtalFuzzTrials: preset.val,
                    fraxtalFuzzUntilSurvivor: preset.continuous,
                  })
                }
                className={`px-2 py-0.5 text-[10px] font-mono rounded border transition-colors disabled:opacity-50 cursor-pointer ${
                  active
                    ? 'bg-red-600 text-white border-red-600 font-semibold'
                    : 'bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-800 hover:border-slate-400'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Transport Controls Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {!isRunning ? (
            <button
              type="button"
              onClick={handlePlay}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white rounded-md shadow-xs transition-colors cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>
                {isPaused
                  ? '再開'
                  : savedCheckpoint && savedCheckpoint.executedTotal > 0
                    ? `続きから再開 (${savedCheckpoint.executedTotal.toLocaleString()}件〜)`
                    : '再生（UIで今すぐ探索）'}
              </span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handlePause}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold bg-amber-600 hover:bg-amber-700 text-white rounded-md shadow-xs transition-colors cursor-pointer"
            >
              <Pause className="w-3.5 h-3.5 fill-current" />
              <span>一時停止</span>
            </button>
          )}

          {(isRunning || isPaused) && (
            <button
              type="button"
              onClick={handleStop}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold bg-red-600 hover:bg-red-700 text-white rounded-md transition-colors cursor-pointer"
            >
              <Square className="w-3 h-3 fill-current" />
              <span>停止して保存</span>
            </button>
          )}

          {(snapshot || (savedCheckpoint && savedCheckpoint.executedTotal > 0)) && (
            <button
              type="button"
              onClick={handleReset}
              className="inline-flex items-center gap-1 px-2 py-1.5 text-[11px] font-medium bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              <span>リセット</span>
            </button>
          )}

          <select
            aria-label="実行エンジン"
            disabled={isRunning}
            value={settings.fraxtalFuzzEngine}
            onChange={(e) => {
              const v = e.target.value;
              onUpdateSettings({
                fraxtalFuzzEngine: v === 'multicall3' || v === 'direct' ? v : 'hybrid',
              });
            }}
            className="px-2 py-1 font-mono text-[11px] bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-slate-800 dark:text-slate-200 disabled:opacity-50"
          >
            <option value="hybrid">hybrid (MC3+Direct)</option>
            <option value="multicall3">multicall3 (最速)</option>
            <option value="direct">direct (全Caller偽装)</option>
          </select>

          <label className="inline-flex items-center gap-1 text-[11px] font-mono text-slate-600 dark:text-slate-400">
            <span>一括:</span>
            <input
              type="number"
              min={25}
              max={500}
              step={25}
              disabled={isRunning}
              value={settings.fraxtalFuzzMc3Batch}
              onChange={(e) =>
                onUpdateSettings({
                  fraxtalFuzzMc3Batch: Math.max(25, Math.min(500, Math.trunc(Number(e.target.value)) || 250)),
                })
              }
              className="w-14 px-1.5 py-0.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 disabled:opacity-50"
            />
          </label>

          <label className="inline-flex items-center gap-1 text-[11px] font-mono text-slate-600 dark:text-slate-400">
            <span>並列:</span>
            <input
              type="number"
              min={1}
              max={32}
              disabled={isRunning}
              value={settings.fraxtalFuzzWorkers}
              onChange={(e) =>
                onUpdateSettings({
                  fraxtalFuzzWorkers: Math.max(1, Math.min(32, Math.trunc(Number(e.target.value)) || 8)),
                })
              }
              className="w-12 px-1.5 py-0.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 disabled:opacity-50"
            />
          </label>

          <label
            className="inline-flex items-center gap-1 text-[11px] text-indigo-700 dark:text-indigo-400 cursor-pointer select-none"
            title="開始前に直近の L1/L2 過去ログ (eth_getLogs) を学習し、過去に出現したトークンペア・Caller・関数組み合わせを 100% 除外します"
          >
            <input
              type="checkbox"
              checked={excludeHistoricalLogs}
              disabled={isRunning}
              onChange={(e) => setExcludeHistoricalLogs(e.target.checked)}
              className="rounded border-slate-300 dark:border-slate-700"
            />
            <span>過去ログ未出現のみ</span>
          </label>

          <label
            className="inline-flex items-center gap-1 text-[11px] text-emerald-700 dark:text-emerald-400 cursor-pointer select-none"
            title="RPCエラー・429制限・回線切断・画面リロード時にも自動チェックポイントから自動で復旧・継続します"
          >
            <input
              type="checkbox"
              checked={autoRecover}
              disabled={isRunning}
              onChange={(e) => setAutoRecover(e.target.checked)}
              className="rounded border-slate-300 dark:border-slate-700"
            />
            <span>自動復旧ON</span>
          </label>

          <label className="inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-400 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={skipL2}
              disabled={isRunning}
              onChange={(e) => setSkipL2(e.target.checked)}
              className="rounded border-slate-300 dark:border-slate-700"
            />
            <span>L1のみ</span>
          </label>
        </div>

        {/* Active RPC Endpoints (masked) + quick link to RPC Drawer */}
        <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono text-slate-500 dark:text-slate-400">
          <span title="L1 RPC">L1: {l1Masked}</span>
          <span>|</span>
          <span title="Fraxtal L2 RPC">L2: {l2Masked}</span>
          <button
            type="button"
            onClick={onOpenRpcOptions}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-sans font-medium bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded text-slate-700 dark:text-slate-300 hover:border-slate-400 cursor-pointer"
          >
            <SlidersHorizontal className="w-2.5 h-2.5" />
            <span>RPC変更</span>
          </button>
        </div>
      </div>

      {/* Firestore DB Auto-Save & Cloud History Strip */}
      <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 px-3 py-2 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-2">
            <Database className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
            {user ? (
              <>
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  DB自動保存ON（停止・一時停止・完了時に自動保存）
                </span>
                <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
                  {user.email || user.uid.slice(0, 10)}
                </span>
                {dbMessage && (
                  <span className="text-[10px] font-mono text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                    <Cloud className="w-3 h-3" />
                    {dbMessage}
                  </span>
                )}
              </>
            ) : (
              <span className="text-slate-600 dark:text-slate-400">
                ローカル自動保存ON · 停止時のクラウドDB保存＆履歴再開を使うにはGoogleログインしてください
              </span>
            )}
          </div>

          <div className="inline-flex flex-wrap items-center gap-1.5">
            {user ? (
              <>
                <button
                  type="button"
                  disabled={dbSaving || (!snapshot && !savedCheckpoint)}
                  onClick={() => void handleManualSaveToDb()}
                  className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-semibold bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white rounded cursor-pointer"
                >
                  {dbSaving ? <Loader2 className="w-3 h-3 animate-spin" /> : <CloudUpload className="w-3 h-3" />}
                  <span>今すぐDB保存</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowDbHistory((prev) => !prev);
                    if (!showDbHistory) void refreshDbRuns();
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded hover:border-slate-400 cursor-pointer"
                >
                  <History className="w-3 h-3" />
                  <span>DB保存履歴 ({dbRuns.length}件)</span>
                </button>
                <button
                  type="button"
                  disabled={authBusy}
                  onClick={() => void handleLogout()}
                  className="inline-flex items-center gap-1 px-2 py-1 text-[10px] text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 rounded cursor-pointer"
                >
                  <LogOut className="w-3 h-3" />
                  <span>ログアウト</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={authBusy}
                onClick={() => void handleGoogleLogin()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold bg-sky-600 hover:bg-sky-700 text-white rounded cursor-pointer disabled:opacity-50"
              >
                {authBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <LogIn className="w-3 h-3" />}
                <span>GoogleログインでDB保存を有効化</span>
              </button>
            )}
          </div>
        </div>

        {dbError && (
          <div className="text-[10px] font-mono text-red-600 dark:text-red-400 break-all">
            DB通知: {dbError}
          </div>
        )}

        {user && showDbHistory && (
          <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
            {dbLoadingList ? (
              <div className="text-[11px] text-slate-500 flex items-center gap-1.5">
                <Loader2 className="w-3 h-3 animate-spin" />
                <span>DBから保存履歴を読み込み中...</span>
              </div>
            ) : dbRuns.length === 0 ? (
              <div className="text-[11px] text-slate-500">
                まだDBに保存された探索履歴はありません（停止・一時停止または「今すぐDB保存」で記録されます）。
              </div>
            ) : (
              <div className="max-h-44 overflow-y-auto space-y-1 pr-1">
                {dbRuns.map((rec) => (
                  <div
                    key={rec.runId}
                    className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-[10px] font-mono"
                  >
                    <div className="space-y-0.5">
                      <div className="text-slate-800 dark:text-slate-200">
                        <span className="font-semibold">[{formatDbStatusLabel(rec.status)}]</span>{' '}
                        実行 {rec.trialsExecuted.toLocaleString()}件 · Simイベント観測 {rec.simEventObservedCount}件 · 脆弱性確定 0件 / 未確定 {rec.unknownVulnerabilityCount}件
                      </div>
                      <div className="text-slate-500 dark:text-slate-400">
                        {new Date(rec.updatedAtIso).toLocaleString()} · {rec.engine} · seed={rec.seed}
                        {rec.stopReason ? ` · ${rec.stopReason}` : ''}
                      </div>
                    </div>
                    <div className="inline-flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleDownloadDbRecord(rec, 'json')}
                        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 text-[10px] font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded hover:border-slate-400 text-slate-700 dark:text-slate-200 cursor-pointer"
                        title="このDB保存履歴をJSONでダウンロード"
                      >
                        <Download className="w-2.5 h-2.5" />
                        <span>JSON</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDownloadDbRecord(rec, 'csv')}
                        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 text-[10px] font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded hover:border-slate-400 text-slate-700 dark:text-slate-200 cursor-pointer"
                        title="このDB保存履歴をCSVでダウンロード"
                      >
                        <Download className="w-2.5 h-2.5" />
                        <span>CSV</span>
                      </button>
                      <button
                        type="button"
                        disabled={isRunning}
                        onClick={() => handleResumeFromDbRecord(rec)}
                        className="px-2 py-0.5 text-[10px] font-sans font-semibold bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded cursor-pointer"
                      >
                        DBから続き再開
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteDbRecord(rec.runId)}
                        title="削除"
                        className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Saved Local Checkpoint Banner (when idle & previous progress exists, already reclassified to 4-axis model) */}
      {!snapshot && savedCheckpoint && savedCheckpoint.executedTotal > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 px-3 py-2 text-[11px]">
          <div className="text-emerald-900 dark:text-emerald-200 font-mono">
            前回のチェックポイントを検出（4軸再分類済）: 実行済 {savedCheckpoint.executedTotal.toLocaleString()}件 · Simイベント観測{' '}
            {savedCheckpoint.simEventObservedCount}件 · 脆弱性確定 0件 / 未確定(UNKNOWN) {savedCheckpoint.unknownVulnerabilityCount}件（保存時刻:{' '}
            {new Date(savedCheckpoint.savedAtMs).toLocaleTimeString()}）
          </div>
          <div className="inline-flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => handleDownload('json')}
              className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-mono bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded text-slate-700 dark:text-slate-200 hover:border-slate-400 cursor-pointer"
            >
              <Download className="w-3 h-3" />
              <span>JSON保存</span>
            </button>
            <button
              type="button"
              onClick={() => handleDownload('csv')}
              className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-mono bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded text-slate-700 dark:text-slate-200 hover:border-slate-400 cursor-pointer"
            >
              <Download className="w-3 h-3" />
              <span>CSV保存</span>
            </button>
            <button
              type="button"
              onClick={() => startSession(savedCheckpoint)}
              className="px-2.5 py-1 text-[11px] font-semibold bg-emerald-600 hover:bg-emerald-700 text-white rounded cursor-pointer"
            >
              続きから再開
            </button>
            <button
              type="button"
              onClick={handleReset}
              className="px-2 py-1 text-[11px] bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              破棄して最初から
            </button>
          </div>
        </div>
      )}

      {/* Inline Export Output & Fallback Box (guarantees access even when iframe sandbox blocks auto-download) */}
      {exportPreview && (
        <div className="rounded-md border border-sky-200 dark:border-sky-900/70 bg-sky-50/70 dark:bg-sky-950/30 p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="space-y-0.5">
              <div className="font-semibold text-sky-950 dark:text-sky-100 font-mono">
                エクスポート出力 [{exportPreview.formatLabel}]: {exportPreview.filename} ({(exportPreview.byteLength / 1024).toFixed(1)} KB · 検出レコード {exportPreview.recordCount}件)
              </div>
              <div className="text-[10px] text-sky-800 dark:text-sky-300">
                {exportPreview.sourceLabel} · 自動ダウンロードがプレビュー画面の制限で開始されない場合は、右の「リンクから保存（または右クリック→名前を付けて保存）」か「全文コピー」をお使いください。
              </div>
            </div>
            <div className="inline-flex flex-wrap items-center gap-1.5">
              <a
                href={exportPreview.blobUrl}
                download={exportPreview.filename}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-[10px] font-semibold bg-sky-600 hover:bg-sky-700 text-white rounded"
              >
                <Download className="w-3 h-3" />
                <span>リンクから保存</span>
              </a>
              <button
                type="button"
                onClick={() => void handleCopyExportPreview()}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-[10px] font-semibold bg-white dark:bg-slate-900 border border-sky-300 dark:border-sky-800 text-sky-900 dark:text-sky-100 rounded hover:bg-sky-100 dark:hover:bg-sky-900/40 cursor-pointer"
              >
                {exportCopied ? (
                  <>
                    <Check className="w-3 h-3 text-emerald-500" />
                    <span>コピーしました</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    <span>全文コピー</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => setExportPreview(null)}
                title="閉じる"
                className="p-1 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
          <textarea
            readOnly
            rows={6}
            value={exportPreview.content}
            onFocus={(e) => e.currentTarget.select()}
            className="w-full font-mono text-[10px] leading-relaxed p-2 rounded border border-sky-200 dark:border-sky-900 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200"
          />
        </div>
      )}

      {/* Live Telemetry & Progress */}
      {snapshot && (
        <div className="space-y-2.5 pt-1 border-t border-slate-200/80 dark:border-slate-800">
          {/* Status Banner & Progress Bar */}
          <div className="space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="inline-flex items-center gap-1.5 font-medium text-slate-800 dark:text-slate-200">
                {snapshot.status === 'probing' && (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-500" />
                    <span>Multicall3 &amp; L1/L2ブロック確認中...</span>
                  </>
                )}
                {snapshot.status === 'harvesting_logs' && (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-500" />
                    <span>過去ログ (L1/L2 eth_getLogs) を学習して未出現空間を抽出中...</span>
                  </>
                )}
                {snapshot.status === 'running' && (
                  <>
                    <Zap className="w-3.5 h-3.5 text-emerald-500 animate-pulse" />
                    <span>
                      ブラウザ直接探索中 ({settings.fraxtalFuzzEngine} × {settings.fraxtalFuzzWorkers}並列 / 1 RPC最大{snapshot.effectiveMc3Batch}件一括)
                      {snapshot.resumedFromCheckpoint ? ' · 前回チェックポイントから復旧再開済' : ''}
                    </span>
                  </>
                )}
                {snapshot.status === 'recovering' && (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-500" />
                    <span className="text-amber-700 dark:text-amber-400 font-semibold">
                      自動復旧待機中 (#{snapshot.recoveryCount}
                      {snapshot.nextRetryInSec !== null ? ` · あと${snapshot.nextRetryInSec}秒で自動再開` : ''})
                      {snapshot.lastRecoveryReason ? ` — ${snapshot.lastRecoveryReason}` : ''}
                    </span>
                  </>
                )}
                {snapshot.status === 'paused' && (
                  <span className="text-amber-600 dark:text-amber-400">
                    一時停止中（チェックポイント保存済{user ? '・DB自動保存済' : ''}）
                  </span>
                )}
                {snapshot.status === 'stopped' && (
                  <span className="text-slate-600 dark:text-slate-400">
                    停止しました（チェックポイント保存済{user ? '・DB自動保存済' : ''}・再生で続きから再開可能）
                  </span>
                )}
                {snapshot.status === 'completed' && (
                  <span className="text-emerald-600 dark:text-emerald-400">
                    指定回数の全探索が完了しました{user ? '（DB自動保存済）' : ''}
                  </span>
                )}
                {snapshot.status === 'error' && (
                  <span className="text-red-600 dark:text-red-400">
                    エラー: {snapshot.errorMessage}
                  </span>
                )}
              </div>

              <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
                MC3[L1:{snapshot.multicall3Available.L1 ? 'ON' : 'OFF'}, L2:{snapshot.multicall3Available.L2 ? 'ON' : 'OFF'}]
                {' · '}対象{snapshot.targetsCount}コントラクト × {snapshot.selectorsCount}関数
                {' · '}通常除外: {snapshot.excludedCanonicalAttempts.toLocaleString()}件
                {snapshot.historicalBaseline.enabled && (
                  <>
                    {' · '}過去ログ重複除外: {snapshot.excludedHistoricalAttempts.toLocaleString()}件
                  </>
                )}
                {snapshot.recoveryCount > 0 && (
                  <>
                    {' · '}自動復旧: {snapshot.recoveryCount}回
                  </>
                )}
                {snapshot.checkpointSavedAtMs && (
                  <>
                    {' · '}CP保存: {new Date(snapshot.checkpointSavedAtMs).toLocaleTimeString()}
                  </>
                )}
                {snapshot.wakeLockActive && ' · スリープ防止ON'}
              </div>
            </div>

            {snapshot.historicalBaseline.enabled && (
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10px] font-mono text-indigo-700 dark:text-indigo-300 bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200/70 dark:border-indigo-900/60 rounded px-2 py-1">
                <span className="font-sans font-semibold">過去ログ未出現フィルタ:</span>
                <span>
                  収集ログ {snapshot.historicalBaseline.logsScanned.toLocaleString()}件
                  (L1:{snapshot.historicalBaseline.l1BlocksScanned.toLocaleString()}blk / L2:{snapshot.historicalBaseline.l2BlocksScanned.toLocaleString()}blk)
                </span>
                <span>·</span>
                <span>
                  既出除外リスト: Pair {snapshot.historicalBaseline.seenTokenPairsCount} / Target×Caller {snapshot.historicalBaseline.seenTargetCallersCount} / Target×Fn {snapshot.historicalBaseline.seenTargetSelectorsCount}
                </span>
                <span>·</span>
                <span>
                  実在未交差アドレス: {snapshot.historicalBaseline.harvestedAddressesCount}件 (別コントラクトへ強制クロス投入)
                </span>
              </div>
            )}

            <div className="w-full h-1.5 bg-slate-200 dark:bg-slate-800 rounded-full overflow-hidden">
              {snapshot.continuousMode && isRunning ? (
                <div className="h-full w-full bg-gradient-to-r from-emerald-500 via-sky-500 to-emerald-500 animate-pulse" />
              ) : (
                <div
                  className={`h-full transition-all duration-200 ${
                    snapshot.simEventObservedCount > 0 ? 'bg-sky-500' : 'bg-emerald-500'
                  }`}
                  style={{ width: `${snapshot.continuousMode ? 100 : progressPct}%` }}
                />
              )}
            </div>
          </div>

          {/* 5 Core Metric Tiles (Independent 4-axis verification separation) */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px]">
            <div className="rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-2.5 py-1.5">
              <div className="text-[10px] text-slate-500 dark:text-slate-400">実行件数</div>
              <div className="font-mono font-bold text-slate-900 dark:text-slate-100">
                {snapshot.trialsExecuted.toLocaleString()}
                <span className="text-[10px] font-normal text-slate-400">
                  {' / '}
                  {snapshot.continuousMode ? '∞' : snapshot.trialsRequested.toLocaleString()}
                </span>
              </div>
            </div>

            <div className="rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-2.5 py-1.5">
              <div className="text-[10px] text-slate-500 dark:text-slate-400">実測スループット</div>
              <div className="font-mono font-bold text-sky-700 dark:text-sky-400">
                {snapshot.trialsPerSec.toLocaleString()} <span className="text-[10px] font-normal">/秒</span>
              </div>
              <div className="text-[9px] font-mono text-slate-400">
                経過 {formatDuration(snapshot.elapsedSec)}
                {snapshot.etaSec !== null ? ` / 残 ${formatDuration(snapshot.etaSec)}` : ''}
              </div>
            </div>

            <div className="rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-2.5 py-1.5">
              <div className="text-[10px] text-slate-500 dark:text-slate-400">Simイベント観測 (sim_logs&gt;0)</div>
              <div
                className={`font-mono font-bold ${
                  snapshot.simEventObservedCount > 0
                    ? 'text-sky-700 dark:text-sky-400'
                    : 'text-slate-700 dark:text-slate-300'
                }`}
              >
                {snapshot.simEventObservedCount} 件
                <span className="text-[10px] font-normal text-slate-400">
                  {' '}(ユニーク {snapshot.uniqueSimEventCount})
                </span>
              </div>
              <div className="text-[9px] font-mono text-slate-400">
                ※イベント観測のみ（脆弱性証明ではない）
              </div>
            </div>

            <div className="rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-2.5 py-1.5">
              <div className="text-[10px] text-slate-500 dark:text-slate-400">脆弱性判定 / 実害確認</div>
              <div className="font-mono font-bold text-slate-800 dark:text-slate-200">
                確定 0件
                <span className="text-[10px] font-normal text-amber-700 dark:text-amber-400">
                  {' '}· 未確定 {snapshot.unknownVulnerabilityCount}件
                </span>
              </div>
              <div className="text-[9px] font-mono text-slate-400">
                永続変更: UNKNOWN · 実害確認: 0 (UNKNOWN)
              </div>
            </div>

            <div className="rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-2.5 py-1.5">
              <div className="text-[10px] text-slate-500 dark:text-slate-400">リバート率 / EVM Panic</div>
              <div className="font-mono font-bold text-slate-900 dark:text-slate-100">
                {snapshot.revertRatePct.toFixed(4)}%
                <span className="text-[10px] font-normal text-amber-600 dark:text-amber-400">
                  {' '}· Panic {snapshot.evmPanicCount}
                </span>
              </div>
              <div className="text-[9px] font-mono text-slate-400">
                RPC {snapshot.rpcRequestsCount.toLocaleString()}回 / Err {snapshot.rpcErrorCount} / Fallback除外 {snapshot.fallbackCatchallCount}
              </div>
            </div>
          </div>

          {/* Top Revert Reasons Strip */}
          {snapshot.topRevertReasons.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono text-slate-500 dark:text-slate-400">
              <span className="font-sans font-semibold text-slate-600 dark:text-slate-300">主なリバート理由:</span>
              {snapshot.topRevertReasons.slice(0, 4).map((r) => (
                <span
                  key={r.reason}
                  className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                >
                  {r.reason} ({r.count.toLocaleString()})
                </span>
              ))}
            </div>
          )}

          {/* Always-available Export Strip for Current Live Run */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100 dark:border-slate-800/80 text-[10px]">
            <span className="font-mono text-slate-500 dark:text-slate-400">
              現在の実行結果エクスポート（{snapshot.trialsExecuted.toLocaleString()}件実行 · 検出 {totalFindings}件）
            </span>
            <div className="inline-flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleDownload('json')}
                className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded hover:border-slate-400 text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                <Download className="w-3 h-3" />
                <span>JSON保存</span>
              </button>
              <button
                type="button"
                onClick={() => handleDownload('jsonl')}
                className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded hover:border-slate-400 text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                <Download className="w-3 h-3" />
                <span>JSONL保存</span>
              </button>
              <button
                type="button"
                onClick={() => handleDownload('csv')}
                className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded hover:border-slate-400 text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                <Download className="w-3 h-3" />
                <span>CSV保存</span>
              </button>
            </div>
          </div>

          {/* Live Survivors & Panics Feed */}
          {totalFindings > 0 && (
            <div className="space-y-2 pt-1.5 border-t border-slate-200 dark:border-slate-800">
              <div className="rounded border border-amber-200/80 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/25 px-2.5 py-1.5 text-[10px] text-amber-900 dark:text-amber-200">
                <strong>判定基準:</strong> シミュレーション上のイベント検出 (sim_logs &gt; 0) は「イベント観測」のみを記録し、CRITICAL確定へ昇格させません。永続的な状態変更・実害（不正権限取得/資金影響）・脆弱性の有無はすべて独立した項目として <strong>UNKNOWN（未確認）</strong> で管理されます。
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-500" />
                  <span>
                    検出 {snapshot.highSignalCount}件（Simイベント観測 {snapshot.simEventObservedCount}件 / 脆弱性確定 0件 / 未確定 {snapshot.unknownVulnerabilityCount}件 / EVM Panic {snapshot.evmPanicCount}件）
                  </span>
                </div>
              </div>

              <div className="max-h-60 overflow-y-auto space-y-1.5 pr-1">
                {snapshot.highSignalSurvivors.slice(0, 35).map((rawSv) => {
                  const sv = reclassifySurvivor(rawSv);
                  const rowKey = `hs-${sv.trialId}`;
                  const hasSimEv = sv.simEventObserved === 'OBSERVED';
                  return (
                    <div
                      key={rowKey}
                      className={`rounded-md border p-2 text-[11px] font-mono space-y-1 ${
                        hasSimEv
                          ? 'border-sky-200 dark:border-sky-900/70 bg-sky-50/50 dark:bg-sky-950/25'
                          : 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`px-1.5 py-0.5 text-[10px] font-bold rounded ${
                              hasSimEv
                                ? 'bg-sky-600 text-white'
                                : 'bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                            }`}
                          >
                            {hasSimEv
                              ? `Simイベント観測(logs=${sv.simLogsCount ?? '?'}) [${sv.layer}]`
                              : `Simイベント:${sv.simEventObserved} [${sv.layer}]`}
                          </span>
                          <span className="px-1.5 py-0.5 text-[10px] rounded bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800">
                            脆弱性:UNKNOWN
                          </span>
                          <span className="px-1.5 py-0.5 text-[10px] rounded bg-slate-100 dark:bg-slate-900 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700">
                            永続変更:UNKNOWN · 影響:UNKNOWN
                          </span>
                          {!sv.callerSignable && (
                            <span
                              className="px-1.5 py-0.5 text-[10px] font-semibold rounded bg-orange-100 dark:bg-orange-950/60 text-orange-800 dark:text-orange-300 border border-orange-300 dark:border-orange-800"
                              title="実トランザクションとして署名送信できない送信元アドレスです"
                            >
                              非署名送信元:{sv.callerClass}
                            </span>
                          )}
                          <span className="font-semibold text-slate-900 dark:text-slate-100">
                            {sv.targetRole}.{sv.selectorName}
                          </span>
                          <span className="text-slate-500 dark:text-slate-400">
                            ({sv.disjointAxes}/3 非交差 · {sv.callerClass})
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleCopyCast(sv, rowKey)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          {copiedId === rowKey ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-500" />
                              <span>コピー済</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" />
                              <span>cast call</span>
                            </>
                          )}
                        </button>
                      </div>
                      <div className="text-[10px] text-slate-600 dark:text-slate-400 break-all">
                        target={shortenAddress(sv.target)} · from={shortenAddress(sv.caller)} ({sv.callerSignable ? '署名可能EOA枠' : '非署名'}) · mutation={sv.argMutation} · ret={sv.returnData || '0x'} · {sv.verificationNote}
                      </div>
                    </div>
                  );
                })}

                {snapshot.panicSurvivors.slice(0, 15).map((rawPv) => {
                  const pv = reclassifySurvivor(rawPv);
                  const rowKey = `pan-${pv.trialId}`;
                  return (
                    <div
                      key={rowKey}
                      className="rounded-md border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/20 p-2 text-[11px] font-mono space-y-1"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="px-1.5 py-0.5 text-[10px] font-bold bg-amber-600 text-white rounded">
                            PANIC {pv.panicCode} [{pv.layer}]
                          </span>
                          <span className="px-1.5 py-0.5 text-[10px] rounded bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800">
                            脆弱性:UNKNOWN
                          </span>
                          <span className="font-semibold text-slate-900 dark:text-slate-100">
                            {pv.targetRole}.{pv.selectorName}
                          </span>
                          <span className="text-amber-700 dark:text-amber-400">{pv.panicName}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleCopyCast(pv, rowKey)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          {copiedId === rowKey ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-500" />
                              <span>コピー済</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" />
                              <span>cast call</span>
                            </>
                          )}
                        </button>
                      </div>
                      <div className="text-[10px] text-slate-600 dark:text-slate-400 break-all">
                        target={shortenAddress(pv.target)} · from={shortenAddress(pv.caller)} ({pv.callerSignable ? '署名可能EOA枠' : '非署名'}) · mutation={pv.argMutation}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
