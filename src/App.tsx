import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  Moon,
  RefreshCw,
  SlidersHorizontal,
  Sun,
} from 'lucide-react';
import type { ProxyMode } from './types/bridge';
import { DEFAULT_DRPC_L1_RPC, shortenAddress } from './lib/chains';
import {
  FALLBACK_USD_JPY_RATE,
  fetchLiveUsdJpyRate,
  formatJpyCompact,
  formatJpyFull,
  type UsdJpyQuote,
} from './lib/currency';
import {
  BLAST_REFERENCE_SNAPSHOT_JSON,
  BRIDGE_INVENTORY_TARGETS,
  DEPOSITS_ABI_SELECTOR,
  buildAddressEnvBlock,
  buildPhase1AuditMarkdown,
  buildTruthJson,
  getEnumeratedAddressEntries,
  parseComparisonTableInput,
  verifyBridgeTop3Inventory,
  type BridgeInventoryReport,
  type BridgeInventoryTarget,
  type OnChainSlotVerdict,
  type ParsedComparisonTable,
  type Phase1Verdict,
  type TableComparisonVerdict,
  type VaultReconciliationStatus,
} from './lib/bridgeInventory';
import {
  DEFAULT_PYTHON_AUDITOR_SETTINGS,
  buildPythonOutputBySettings,
  buildPythonUsageCommand,
  getPythonExportFilename,
  loadPythonAuditorSettings,
  savePythonAuditorSettings,
  type PythonAuditorSettings,
  type PythonOutputMode,
} from './lib/pythonChainAuditor';
import { CrossChainEvidenceSection } from './components/CrossChainEvidenceSection';
import { FraxtalLiveFuzzerPanel } from './components/FraxtalLiveFuzzerPanel';
import { NoCheatFactsSection } from './components/NoCheatFactsSection';
import { formatCompactNumber, formatUsdFull } from './lib/unifiedChart';

const DEFAULT_L1_RPC = 'https://eth-mainnet.g.alchemy.com/v2/alch_McI32D2TjaKLAgW6dKeOx';

function verdictClass(verdict: Phase1Verdict): string {
  if (verdict === 'MATCH') return 'text-emerald-700 dark:text-emerald-400 font-semibold';
  if (verdict === 'MISMATCH') return 'text-red-600 dark:text-red-400 font-semibold';
  return 'text-amber-700 dark:text-amber-400 font-semibold';
}

function slotVerdictClass(verdict: OnChainSlotVerdict): string {
  if (verdict === 'PASS') return 'text-emerald-700 dark:text-emerald-400 font-semibold';
  if (verdict === 'FAIL') return 'text-red-600 dark:text-red-400 font-semibold';
  return 'text-amber-700 dark:text-amber-400 font-semibold';
}

function vaultStatusClass(status: VaultReconciliationStatus): string {
  if (status === 'EXACT') return 'text-emerald-700 dark:text-emerald-400 font-medium';
  if (status === 'SURPLUS') return 'text-sky-700 dark:text-sky-400 font-medium';
  return 'text-red-600 dark:text-red-400 font-semibold';
}

function vaultStatusShortLabel(status: VaultReconciliationStatus): string {
  if (status === 'EXACT') return '在庫: 完全一致';
  if (status === 'SURPLUS') return '在庫: 安全側余剰';
  return '在庫: 実保有不足';
}

function tableVerdictClass(verdict: TableComparisonVerdict): string {
  if (verdict === 'MATCH') return 'text-emerald-700 dark:text-emerald-400 font-semibold';
  if (verdict === 'MISMATCH') return 'text-red-600 dark:text-red-400 font-semibold';
  if (verdict === 'NOT_PROVIDED') return 'text-slate-500 dark:text-slate-400';
  return 'text-amber-700 dark:text-amber-400 font-semibold';
}

function tableVerdictLabel(verdict: TableComparisonVerdict): string {
  if (verdict === 'MATCH') return '表照合: MATCH';
  if (verdict === 'MISMATCH') return '表照合: MISMATCH';
  if (verdict === 'NOT_PROVIDED') return '表未入力';
  return '表照合: UNVERIFIED';
}

export default function App() {
  const [darkMode, setDarkMode] = useState<boolean>(true);
  const [selectedBridgeId, setSelectedBridgeId] = useState<string>('fraxtal-mainnet');
  const [l1RpcUrl, setL1RpcUrl] = useState<string>(DEFAULT_L1_RPC);
  const [fallbackL1RpcUrl, setFallbackL1RpcUrl] = useState<string>(DEFAULT_DRPC_L1_RPC);
  const [proxyMode, setProxyMode] = useState<ProxyMode>('auto');
  const [pinnedBlockInput, setPinnedBlockInput] = useState<string>('');
  const [comparisonText, setComparisonText] = useState<string>('');
  const [showOptions, setShowOptions] = useState<boolean>(false);

  const [usdJpyRate, setUsdJpyRate] = useState<number>(FALLBACK_USD_JPY_RATE);
  const [usdJpyQuote, setUsdJpyQuote] = useState<UsdJpyQuote | null>(null);

  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [progressMsg, setProgressMsg] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<BridgeInventoryReport | null>(null);

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [outputFormat, setOutputFormat] = useState<'truth_json' | 'python' | 'ai_markdown'>('python');
  const [includeAllMirrorsInJson, setIncludeAllMirrorsInJson] = useState<boolean>(false);
  const [pythonSettings, setPythonSettings] = useState<PythonAuditorSettings>(() =>
    loadPythonAuditorSettings()
  );
  const [showPythonSettings, setShowPythonSettings] = useState<boolean>(true);

  const updatePythonSettings = useCallback((patch: Partial<PythonAuditorSettings>) => {
    setPythonSettings((prev) => {
      const next: PythonAuditorSettings = { ...prev, ...patch };
      savePythonAuditorSettings(next);
      return next;
    });
  }, []);

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) root.classList.add('dark');
    else root.classList.remove('dark');
  }, [darkMode]);

  useEffect(() => {
    void fetchLiveUsdJpyRate().then((q) => {
      if (q) {
        setUsdJpyRate(q.rate);
        setUsdJpyQuote(q);
      }
    });
    void fetch('/api/rpc-providers')
      .then((r) => (r.ok ? r.json() : null))
      .then((info: { alchemyConfigured?: boolean; drpcConfigured?: boolean } | null) => {
        if (!info) return;
        if (info.alchemyConfigured) {
          setL1RpcUrl('managed://alchemy/ethereum');
          if (info.drpcConfigured) {
            setFallbackL1RpcUrl('managed://drpc/ethereum');
          }
        } else if (info.drpcConfigured) {
          setL1RpcUrl('managed://drpc/ethereum');
          setFallbackL1RpcUrl(DEFAULT_L1_RPC);
        }
      })
      .catch(() => {});
  }, []);

  const selectedTarget: BridgeInventoryTarget = useMemo(
    () =>
      BRIDGE_INVENTORY_TARGETS.find((b) => b.id === selectedBridgeId) ??
      BRIDGE_INVENTORY_TARGETS[0],
    [selectedBridgeId]
  );

  const runVerification = useCallback(
    async (opts?: {
      target?: BridgeInventoryTarget;
      blockStr?: string;
      tableStr?: string;
    }) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      const target = opts?.target ?? selectedTarget;
      const rawBlock = (opts?.blockStr ?? pinnedBlockInput).trim();
      const rawTable = (opts?.tableStr ?? comparisonText).trim();

      let pinnedBlockNumber: number | null = null;
      if (rawBlock) {
        const cleaned = rawBlock.replace(/^#/, '').replace(/,/g, '');
        const parsed = Number(cleaned);
        if (!Number.isInteger(parsed) || parsed <= 0) {
          setError(`参照ブロック番号が不正です: "${rawBlock}"`);
          return;
        }
        pinnedBlockNumber = parsed;
      }

      let parsedTable: ParsedComparisonTable | null = null;
      if (rawTable) {
        try {
          parsedTable = parseComparisonTableInput(rawTable);
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
          return;
        }
      }

      setError(null);
      setIsLoading(true);
      setProgressMsg(`${target.name}: オンチェーン在庫確認を開始しています...`);

      try {
        const res = await verifyBridgeTop3Inventory({
          target,
          l1RpcUrl,
          fallbackL1RpcUrl,
          proxyMode,
          pinnedBlockNumber,
          comparisonTable: parsedTable,
          topN: 5,
          onProgress: (msg) => setProgressMsg(msg),
          signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          setReport(res);
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          setIsLoading(false);
        }
      }
    },
    [selectedTarget, pinnedBlockInput, comparisonText, l1RpcUrl, fallbackL1RpcUrl, proxyMode]
  );

  // Auto-verify initial chain on mount so the user sees live verified facts immediately
  useEffect(() => {
    void runVerification({ target: selectedTarget });
    return () => {
      abortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSelectChain = (target: BridgeInventoryTarget) => {
    setSelectedBridgeId(target.id);
    // Clear chain-specific block/table override if user switches to another bridge unless manually kept
    void runVerification({ target });
  };

  const handleLoadBlastPreset = () => {
    const blast = BRIDGE_INVENTORY_TARGETS.find((b) => b.id === 'blast-mainnet');
    if (!blast) return;
    setSelectedBridgeId(blast.id);
    setPinnedBlockInput('26608659');
    setComparisonText(BLAST_REFERENCE_SNAPSHOT_JSON);
    setShowOptions(true);
    void runVerification({
      target: blast,
      blockStr: '26608659',
      tableStr: BLAST_REFERENCE_SNAPSHOT_JSON,
    });
  };

  const effectiveIncludeAllMirrors =
    outputFormat === 'python' ? pythonSettings.includeAllMirrors : includeAllMirrorsInJson;

  const truthJson = useMemo(() => {
    if (!report) return '';
    return buildTruthJson(report, { includeAllMirrors: includeAllMirrorsInJson });
  }, [report, includeAllMirrorsInJson]);

  const truthPython = useMemo(() => {
    if (!report) return '';
    return buildPythonOutputBySettings(report, pythonSettings);
  }, [report, pythonSettings]);

  const pythonFilename = useMemo(() => {
    if (!report) return 'audit_matrix.py';
    return getPythonExportFilename(report, pythonSettings.mode);
  }, [report, pythonSettings.mode]);

  const pythonUsageCmd = useMemo(() => {
    if (!report) return '';
    return buildPythonUsageCommand(report, pythonSettings);
  }, [report, pythonSettings]);

  const addressEnvBlock = useMemo(() => {
    if (!report) return '';
    return buildAddressEnvBlock(report);
  }, [report]);

  const enumeratedAddresses = useMemo(() => {
    if (!report) return [];
    return getEnumeratedAddressEntries(report);
  }, [report]);

  const aiShareMarkdown = useMemo(() => {
    if (!report) return '';
    return buildPhase1AuditMarkdown([report], usdJpyRate);
  }, [report, usdJpyRate]);

  const activeOutputText =
    outputFormat === 'truth_json'
      ? truthJson
      : outputFormat === 'python'
        ? truthPython
        : aiShareMarkdown;

  const handleCopy = async (key: string, text: string) => {
    if (!text) return;
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1800);
  };

  const handleDownloadOutput = (fmt: 'truth_json' | 'python') => {
    if (!report) return;
    const content = fmt === 'truth_json' ? truthJson : truthPython;
    if (!content) return;
    const slug = report.chainName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const isEnv = fmt === 'python' && pythonSettings.mode === 'env_file';
    const mime =
      fmt === 'truth_json'
        ? 'application/json;charset=utf-8'
        : isEnv
          ? 'text/plain;charset=utf-8'
          : 'text/x-python;charset=utf-8';
    const filename =
      fmt === 'truth_json'
        ? `${slug}-truth-block${report.l1Block}.json`
        : getPythonExportFilename(report, pythonSettings.mode);
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const multiMirrorTokens = useMemo(
    () =>
      report
        ? report.topTokens.filter(
            (t) => t.mirrorCount > 1 || t.doubleCountDetected || t.vaultStatus !== 'EXACT'
          )
        : [],
    [report]
  );

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Strict 3-Zone Top Bar */}
      <header className="sticky top-0 z-30 flex items-center justify-between gap-8 px-6 py-3.5 bg-white/95 dark:bg-slate-950/95 backdrop-blur-xs border-b border-slate-200 dark:border-slate-800">
        <a
          href="#chain-section"
          className="text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0"
        >
          Bridge Inventory Proof
        </a>

        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-400">
          <a
            href="#chain-section"
            className="hover:text-slate-900 dark:hover:text-slate-100 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
          >
            チェーン選択
          </a>
          <a
            href="#share-section"
            className="hover:text-slate-900 dark:hover:text-slate-100 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
          >
            アドレス・JSON / Python
          </a>
          <a
            href="#spec-section"
            className="hover:text-slate-900 dark:hover:text-slate-100 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
          >
            仕様・スロット
          </a>
          <a
            href="#top3-section"
            className="hover:text-slate-900 dark:hover:text-slate-100 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
          >
            トップ5在庫
          </a>
          <a
            href="#evidence-section"
            className="hover:text-slate-900 dark:hover:text-slate-100 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
          >
            横断境界検証
          </a>
        </nav>

        <div className="flex items-center shrink-0">
          <button
            type="button"
            disabled={!report}
            onClick={() => void handleCopy('header-primary', activeOutputText)}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-red-600 hover:bg-red-700 text-white rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            {copiedKey === 'header-primary' ? (
              <>
                <Check className="w-3.5 h-3.5" />
                <span>コピーしました</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>
                  {outputFormat === 'truth_json'
                    ? 'JSONをコピー'
                    : outputFormat === 'python'
                      ? 'Pythonをコピー'
                      : 'AIレポートをコピー'}
                </span>
              </>
            )}
          </button>
        </div>
      </header>

      <main className="flex-1 w-full max-w-[1200px] mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
        {/* Section 1: Simple 10-Chain Selector & Inventory Check Button */}
        <section id="chain-section" className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
            <div className="space-y-1">
              <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100 text-balance">
                ブリッジ在庫確認（トップ5・実スロット照合）
              </h1>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                チェーンを選ぶと、L1StandardBridge のプロキシ・実装・storage slot 位置を特定し、トップ5在庫を{' '}
                <code className="font-mono">eth_getStorageAt</code> で実測検証します。
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <span
                className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap"
                title={
                  usdJpyQuote
                    ? `為替取得元: ${usdJpyQuote.source} (${usdJpyQuote.updatedAt})`
                    : 'USD/JPY レート'
                }
              >
                1 USD = ¥{usdJpyRate.toFixed(1)}
              </span>
              <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
                ·
              </span>
              <button
                type="button"
                onClick={() => setDarkMode((d) => !d)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
                aria-label="テーマ切替"
              >
                {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
                <span>{darkMode ? 'Light' : 'Dark'}</span>
              </button>
            </div>
          </div>

          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-5 space-y-4">
            {/* 10 Bridge Buttons */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {BRIDGE_INVENTORY_TARGETS.map((target) => {
                const isActive = target.id === selectedBridgeId;
                return (
                  <button
                    key={target.id}
                    type="button"
                    disabled={isLoading}
                    onClick={() => handleSelectChain(target)}
                    className={`px-3 py-2.5 text-xs font-semibold rounded-lg border text-left transition-colors whitespace-nowrap truncate disabled:opacity-60 ${
                      isActive
                        ? 'bg-slate-900 text-white border-slate-900 dark:bg-slate-100 dark:text-slate-900 dark:border-slate-100'
                        : 'bg-slate-50 text-slate-800 border-slate-200 hover:bg-slate-100 dark:bg-slate-950 dark:text-slate-200 dark:border-slate-800 dark:hover:bg-slate-800'
                    }`}
                  >
                    {target.name}
                  </button>
                );
              })}
            </div>

            {/* Action Bar */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-slate-100 dark:border-slate-800">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono text-slate-600 dark:text-slate-400">
                <span>
                  選択中: <strong className="text-slate-900 dark:text-slate-100">{selectedTarget.name}</strong> (Chain #{selectedTarget.chainId})
                </span>
                <span aria-hidden="true">·</span>
                <span title={selectedTarget.l1SbAddress}>
                  L1SB {shortenAddress(selectedTarget.l1SbAddress, 10, 6)}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowOptions((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>RPC (Alchemy/dRPC)・比較表</span>
                  {showOptions ? (
                    <ChevronUp className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" />
                  )}
                </button>

                <button
                  type="button"
                  disabled={isLoading}
                  onClick={() => void runVerification()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-red-600 hover:bg-red-700 text-white rounded-lg transition-colors whitespace-nowrap disabled:opacity-60"
                >
                  {isLoading ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>在庫確認中...</span>
                    </>
                  ) : (
                    <>
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>ブリッジの在庫確認</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Optional Comparison Table / Block Pin / Alchemy & dRPC Failover Drawer */}
            {showOptions && (
              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-slate-800/80">
                  <div className="text-[11px] text-slate-600 dark:text-slate-400">
                    <strong className="text-slate-900 dark:text-slate-100">Alchemy ⇄ dRPC 自動フェイルオーバー有効</strong>
                    ：主系が 429/タイムアウト時に予備へ自動切替し、10チェーンの L2 RPC も両プロバイダから自動導出します。
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setL1RpcUrl(DEFAULT_L1_RPC);
                        setFallbackL1RpcUrl(DEFAULT_DRPC_L1_RPC);
                      }}
                      className="px-2.5 py-1 text-[11px] font-medium bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 rounded whitespace-nowrap"
                    >
                      Alchemy主系 + dRPC予備
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setL1RpcUrl(DEFAULT_DRPC_L1_RPC);
                        setFallbackL1RpcUrl(DEFAULT_L1_RPC);
                      }}
                      className="px-2.5 py-1 text-[11px] font-medium bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 rounded whitespace-nowrap"
                    >
                      dRPC主系 + Alchemy予備
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label
                      htmlFor="l1-rpc-input"
                      className="block font-medium text-slate-700 dark:text-slate-300"
                    >
                      主系 L1 RPC URL (Alchemy / dRPC)
                    </label>
                    <input
                      id="l1-rpc-input"
                      type="url"
                      value={l1RpcUrl}
                      onChange={(e) => setL1RpcUrl(e.target.value)}
                      placeholder="https://eth-mainnet.g.alchemy.com/v2/... または https://lb.drpc.org/ogrpc?network=ethereum&dkey=..."
                      className="w-full px-3 py-2 font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none"
                    />
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="fallback-l1-rpc-input"
                      className="block font-medium text-slate-700 dark:text-slate-300"
                    >
                      予備 L1 RPC URL (dRPC / Alchemy フェイルオーバー)
                    </label>
                    <input
                      id="fallback-l1-rpc-input"
                      type="url"
                      value={fallbackL1RpcUrl}
                      onChange={(e) => setFallbackL1RpcUrl(e.target.value)}
                      placeholder="https://eth.drpc.org または https://lb.drpc.org/ogrpc?network=ethereum&dkey=..."
                      className="w-full px-3 py-2 font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label
                      htmlFor="pinned-block-input"
                      className="block font-medium text-slate-700 dark:text-slate-300"
                    >
                      参照 L1 ブロック番号（空欄で最新）
                    </label>
                    <input
                      id="pinned-block-input"
                      type="text"
                      value={pinnedBlockInput}
                      onChange={(e) => setPinnedBlockInput(e.target.value)}
                      placeholder="例: 26608659"
                      className="w-full px-3 py-2 font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
                    />
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="proxy-mode-select"
                      className="block font-medium text-slate-700 dark:text-slate-300"
                    >
                      RPC 通信モード
                    </label>
                    <select
                      id="proxy-mode-select"
                      value={proxyMode}
                      onChange={(e) => setProxyMode(e.target.value as ProxyMode)}
                      className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none"
                    >
                      <option value="auto">自動 (直接 → CORS時プロキシ)</option>
                      <option value="direct">ブラウザ直接のみ</option>
                      <option value="proxy">サーバープロキシ経由</option>
                    </select>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="comparison-table-textarea"
                      className="font-medium text-slate-700 dark:text-slate-300"
                    >
                      比較元の表 / 統一JSON（任意・MATCH / MISMATCH 厳密判定用）
                    </label>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleLoadBlastPreset}
                        className="text-[11px] font-medium text-red-600 dark:text-red-400 hover:underline whitespace-nowrap"
                      >
                        Blast 検証表を読込 (ezETH/WBTC/OLE @ #26608659)
                      </button>
                      {comparisonText && (
                        <button
                          type="button"
                          onClick={() => {
                            setComparisonText('');
                            setPinnedBlockInput('');
                          }}
                          className="text-[11px] text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 underline whitespace-nowrap"
                        >
                          クリア
                        </button>
                      )}
                    </div>
                  </div>
                  <textarea
                    id="comparison-table-textarea"
                    value={comparisonText}
                    onChange={(e) => setComparisonText(e.target.value)}
                    rows={4}
                    spellCheck={false}
                    placeholder='指定JSON配列 [{ l1, l2, dec, amount, sym, val, slot, key }]・統一JSON（tokens配列）・"SYM, 0xL1, 0xL2, rawInteger" 形式を貼り付け可能。空欄のままでも実スロット検証を実行します。'
                    className="w-full px-3 py-2 font-mono text-[11px] bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Loading State */}
          {isLoading && (
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 flex items-center gap-3 text-xs text-slate-700 dark:text-slate-300">
              <Loader2 className="w-4 h-4 animate-spin text-red-600 shrink-0" />
              <div className="space-y-0.5">
                <div className="font-medium">{progressMsg}</div>
                <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                  EIP-1967 Proxy · deposits() · eth_getStorageAt (slot導出) · ERC20.balanceOf · 多対一ミラー検査
                </div>
              </div>
            </div>
          )}

          {/* Error State */}
          {error && (
            <div className="border border-red-300 dark:border-red-900/70 rounded-lg bg-red-50/70 dark:bg-red-950/30 p-4 flex items-start gap-2.5 text-xs text-red-800 dark:text-red-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="font-mono break-all">{error}</div>
            </div>
          )}
        </section>

        {/* Live Browser Play/Pause/Stop Runner for Fraxtal (#252) Anti-Canonical Disjoint Fuzzer */}
        {(selectedBridgeId === 'fraxtal-mainnet' || pythonSettings.mode === 'fraxtal_deep') && (
          <FraxtalLiveFuzzerPanel
            l1RpcUrl={l1RpcUrl}
            fallbackL1RpcUrl={fallbackL1RpcUrl}
            proxyMode={proxyMode}
            report={report}
            settings={pythonSettings}
            onUpdateSettings={updatePythonSettings}
            onOpenRpcOptions={() => {
              setShowOptions(true);
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />
        )}

        {/* Verified Results */}
        {report && (
          <>
            {/* Section 1: Enumerated Chain Addresses + Truth JSON & Python Output */}
            <section
              id="share-section"
              className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden"
            >
              {/* Header Bar */}
              <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    1. {report.chainName} 固有アドレス一覧 &amp; 真実出力（L1 Block #{report.l1Block.toLocaleString()}）
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    <code className="font-mono">L1_SB</code>・<code className="font-mono">L2_SB</code>・<code className="font-mono">L1_CDM</code>・<code className="font-mono">PORTAL</code> 等の実測アドレスと、<code className="font-mono">eth_getStorageAt</code> 確定値を JSON / Python でそのままコピペできます。
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {/* Direct 1-click JSON & Python Copy Buttons */}
                  <button
                    type="button"
                    onClick={() => {
                      setOutputFormat('truth_json');
                      void handleCopy('btn-json', truthJson);
                    }}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                      outputFormat === 'truth_json'
                        ? 'bg-red-600 hover:bg-red-700 text-white'
                        : 'bg-slate-900 hover:bg-slate-800 text-white dark:bg-slate-100 dark:hover:bg-slate-200 dark:text-slate-900'
                    }`}
                  >
                    {copiedKey === 'btn-json' ? (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        <span>JSON コピー済</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>JSON コピー</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setOutputFormat('python');
                      void handleCopy('btn-python', truthPython);
                    }}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                      outputFormat === 'python'
                        ? 'bg-red-600 hover:bg-red-700 text-white'
                        : 'bg-slate-900 hover:bg-slate-800 text-white dark:bg-slate-100 dark:hover:bg-slate-200 dark:text-slate-900'
                    }`}
                  >
                    {copiedKey === 'btn-python' ? (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        <span>Python コピー済</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>Python コピー</span>
                      </>
                    )}
                  </button>

                  {outputFormat === 'ai_markdown' && (
                    <button
                      type="button"
                      onClick={() => void handleCopy('btn-md', aiShareMarkdown)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold bg-red-600 hover:bg-red-700 text-white rounded-lg transition-colors whitespace-nowrap"
                    >
                      {copiedKey === 'btn-md' ? (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          <span>MD コピー済</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>MD コピー</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              </div>

              {/* Enumerated Chain-Specific Addresses (L1_SB=, L2_SB=, L1_CDM=, PORTAL=, ...) */}
              <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 font-mono">
                    固有アドレス (Chain #{report.chainId} · DEPOSITS_SLOT={report.layout.depositsSlot ?? 'null'})
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopy('addr-env', addressEnvBlock)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                  >
                    {copiedKey === 'addr-env' ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-500" />
                        <span>アドレス一覧コピー済</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        <span>アドレス一覧コピー (KEY=VALUE)</span>
                      </>
                    )}
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-1 font-mono text-[11px]">
                  {enumeratedAddresses.map((entry) => (
                    <div
                      key={entry.key}
                      className="flex items-center justify-between gap-2 py-0.5 border-b border-slate-200/60 dark:border-slate-800/60 last:border-b-0"
                    >
                      <div className="min-w-0 truncate">
                        <span className="font-semibold text-slate-900 dark:text-slate-100">
                          {entry.key}=
                        </span>
                        <span
                          className={
                            entry.value
                              ? 'text-slate-700 dark:text-slate-300'
                              : 'text-slate-400 dark:text-slate-500'
                          }
                          title={`${entry.label}: ${entry.value ?? 'null'}`}
                        >
                          {entry.value ?? 'null'}
                        </span>
                      </div>
                      {entry.value && (
                        <button
                          type="button"
                          onClick={() => void handleCopy(`addr-${entry.key}`, entry.value!)}
                          className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 shrink-0"
                          title={`${entry.key} をコピー`}
                        >
                          {copiedKey === `addr-${entry.key}` ? (
                            <Check className="w-3 h-3 text-emerald-500" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* Preview Toolbar: Format Tabs + Python Settings Toggle + Mirror Toggle + File Save */}
              <div className="px-5 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-0.5">
                  <button
                    type="button"
                    onClick={() => setOutputFormat('python')}
                    className={`px-3 py-1 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                      outputFormat === 'python'
                        ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    Python (監査スクリプト)
                  </button>
                  <button
                    type="button"
                    onClick={() => setOutputFormat('truth_json')}
                    className={`px-3 py-1 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                      outputFormat === 'truth_json'
                        ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    JSON
                  </button>
                  <button
                    type="button"
                    onClick={() => setOutputFormat('ai_markdown')}
                    className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                      outputFormat === 'ai_markdown'
                        ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    AIレポート (MD)
                  </button>
                </div>

                {outputFormat !== 'ai_markdown' && (
                  <div className="flex flex-wrap items-center gap-2">
                    {outputFormat === 'python' && (
                      <button
                        type="button"
                        onClick={() => setShowPythonSettings((v) => !v)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5" />
                        <span>Python 設定</span>
                        {showPythonSettings ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        if (outputFormat === 'python') {
                          updatePythonSettings({
                            includeAllMirrors: !pythonSettings.includeAllMirrors,
                          });
                        } else {
                          setIncludeAllMirrorsInJson((v) => !v);
                        }
                      }}
                      className="px-2.5 py-1 text-xs font-medium bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                    >
                      {effectiveIncludeAllMirrors ? '出力: 多対一ミラー全件含む' : '出力: トップ5のみ'}
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        handleDownloadOutput(outputFormat === 'python' ? 'python' : 'truth_json')
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>
                        {outputFormat === 'python' ? `${pythonFilename} 保存` : '.json 保存'}
                      </span>
                    </button>
                  </div>
                )}
              </div>

              {/* Python Settings Panel */}
              {outputFormat === 'python' && showPythonSettings && (
                <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 space-y-3.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                      Python 監査スクリプト設定（Standalone Live Matrix Auditor / 分離辞書対応）
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        savePythonAuditorSettings({ ...DEFAULT_PYTHON_AUDITOR_SETTINGS });
                        setPythonSettings({ ...DEFAULT_PYTHON_AUDITOR_SETTINGS });
                      }}
                      className="text-[11px] text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 underline whitespace-nowrap"
                    >
                      初期値に戻す
                    </button>
                  </div>

                  {/* Python Output Mode Selector */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        { id: 'fraxtal_deep', label: 'Fraxtal 深掘り監査 (fraxtal_252_deep_audit.py)' },
                        { id: 'standalone', label: '単体実行監査 (audit_<cid>.py)' },
                        { id: 'constants_only', label: '定数＋TOKENS のみ (.py)' },
                        { id: 'engine_only', label: '分離エンジン (audit_matrix.py)' },
                        { id: 'registry_py', label: 'アドレス辞書 (chains_registry.py)' },
                        { id: 'env_file', label: 'CHAIN_ID付 .env (chains.env)' },
                      ] as Array<{ id: PythonOutputMode; label: string }>
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => updatePythonSettings({ mode: m.id })}
                        className={`px-2.5 py-1 text-[11px] font-mono rounded-md border transition-colors whitespace-nowrap ${
                          pythonSettings.mode === m.id
                            ? 'bg-slate-900 text-white border-slate-900 dark:bg-slate-100 dark:text-slate-900 dark:border-slate-100 font-semibold'
                            : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100 dark:bg-slate-900 dark:text-slate-300 dark:border-slate-800 dark:hover:bg-slate-800'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>

                  {/* Fraxtal Deep-Dive Specific Options */}
                  {pythonSettings.mode === 'fraxtal_deep' && (
                    <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-[11px] text-slate-700 dark:text-slate-300 leading-relaxed">
                          <strong className="text-slate-900 dark:text-slate-100">Fraxtal (#252) 専用ディープ監査（外部ライブラリ不要・Pure Python Keccak-256内蔵）:</strong>{' '}
                          Custom Gas Token (<code className="font-mono">SystemConfig.gasPayingToken</code>)・<code className="font-mono">0xFC00...</code> Predeploy自動スキャン・L1 <code className="font-mono">eth_getStorageAt</code> ⇄ L2 <code className="font-mono">totalSupply()</code> 整合・LayerZero V2 OFT / Frax Minter / <code className="font-mono">IOptimismMintableERC20</code> 識別・L1/L2 3ホップガバナンス探索・Oracle/DGF 稼働監視・EIP-7702 バイトコード指紋を一括実行します。
                        </div>
                        {report.chainId !== 252 && (
                          <button
                            type="button"
                            disabled={isLoading}
                            onClick={() => {
                              const fraxtal = BRIDGE_INVENTORY_TARGETS.find((b) => b.id === 'fraxtal-mainnet');
                              if (fraxtal) handleSelectChain(fraxtal);
                            }}
                            className="px-2.5 py-1 text-[11px] font-semibold bg-red-600 hover:bg-red-700 text-white rounded-md transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                          >
                            Fraxtal (#252) を実測反映
                          </button>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-4 pt-1 border-t border-slate-100 dark:border-slate-800/80">
                        <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-300 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={pythonSettings.fraxtalWithSim}
                            onChange={(e) =>
                              updatePythonSettings({ fraxtalWithSim: e.target.checked })
                            }
                            className="rounded border-slate-300 dark:border-slate-700"
                          />
                          <span>--with-sim をデフォルト有効化（4認証モード EIP-7702 &amp; L2 mint 境界検証）</span>
                        </label>

                        <div className="inline-flex items-center gap-2 text-[11px] text-slate-700 dark:text-slate-300">
                          <label htmlFor="py-fc00-max" className="font-medium whitespace-nowrap">
                            --fc00-max (0xFC00...探索上限):
                          </label>
                          <input
                            id="py-fc00-max"
                            type="number"
                            min={7}
                            max={32}
                            value={pythonSettings.fraxtalFc00Max}
                            onChange={(e) =>
                              updatePythonSettings({
                                fraxtalFc00Max: Math.max(7, Math.min(32, Number(e.target.value) || 16)),
                              })
                            }
                            className="w-16 px-2 py-0.5 font-mono text-[11px] bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 focus:outline-none"
                          />
                        </div>
                      </div>

                      {/* Anti-Canonical Disjoint Random x Random Negative-Space Fuzzer Controls */}
                      <div className="pt-2 border-t border-slate-100 dark:border-slate-800/80 space-y-2">
                        <div className="flex flex-wrap items-center gap-4">
                          <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-red-700 dark:text-red-400 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={pythonSettings.fraxtalAntiCanonicalFuzz}
                              onChange={(e) =>
                                updatePythonSettings({ fraxtalAntiCanonicalFuzz: e.target.checked })
                              }
                              className="rounded border-slate-300 dark:border-slate-700"
                            />
                            <span>--anti-canonical-fuzz（通常組合わせ全除外・非交差 ランダム×ランダム探索）</span>
                          </label>
                        </div>

                        {pythonSettings.fraxtalAntiCanonicalFuzz && (
                          <div className="space-y-2 text-[11px] text-slate-700 dark:text-slate-300">
                            <div className="flex flex-wrap items-center gap-2">
                              <div className="inline-flex items-center gap-1.5">
                                <label htmlFor="py-fuzz-trials" className="font-medium whitespace-nowrap">
                                  試行回数 (--fuzz-trials):
                                </label>
                                <input
                                  id="py-fuzz-trials"
                                  type="number"
                                  min={pythonSettings.fraxtalFuzzUntilSurvivor ? 0 : 50}
                                  max={30000000}
                                  step={10000}
                                  value={pythonSettings.fraxtalFuzzTrials}
                                  onChange={(e) => {
                                    const raw = Number(e.target.value);
                                    if (pythonSettings.fraxtalFuzzUntilSurvivor && raw <= 0) {
                                      updatePythonSettings({ fraxtalFuzzTrials: 0 });
                                    } else {
                                      updatePythonSettings({
                                        fraxtalFuzzTrials: Math.max(50, Math.min(30000000, Math.trunc(raw) || 10000)),
                                      });
                                    }
                                  }}
                                  className="w-28 px-2 py-0.5 font-mono text-[11px] bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 focus:outline-none"
                                />
                              </div>

                              <div className="inline-flex flex-wrap items-center gap-1">
                                {[
                                  { label: '1万', val: 10000, until: false },
                                  { label: '100万', val: 1000000, until: false },
                                  { label: '1000万', val: 10000000, until: false },
                                  { label: '3000万', val: 30000000, until: false },
                                  { label: '∞ 発見まで継続', val: 0, until: true },
                                ].map((preset) => {
                                  const active =
                                    pythonSettings.fraxtalFuzzTrials === preset.val &&
                                    (!preset.until || pythonSettings.fraxtalFuzzUntilSurvivor);
                                  return (
                                    <button
                                      key={preset.label}
                                      type="button"
                                      onClick={() =>
                                        updatePythonSettings({
                                          fraxtalFuzzTrials: preset.val,
                                          ...(preset.until ? { fraxtalFuzzUntilSurvivor: true } : {}),
                                        })
                                      }
                                      className={`px-1.5 py-0.5 text-[10px] font-mono rounded border transition-colors ${
                                        active
                                          ? 'bg-red-600 text-white border-red-600'
                                          : 'bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-800 hover:border-slate-400'
                                      }`}
                                    >
                                      {preset.label}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-3">
                              <div className="inline-flex items-center gap-1.5">
                                <label htmlFor="py-fuzz-engine" className="font-medium whitespace-nowrap">
                                  実行エンジン:
                                </label>
                                <select
                                  id="py-fuzz-engine"
                                  value={pythonSettings.fraxtalFuzzEngine}
                                  onChange={(e) => {
                                    const v = e.target.value;
                                    updatePythonSettings({
                                      fraxtalFuzzEngine:
                                        v === 'multicall3' || v === 'direct' ? v : 'hybrid',
                                    });
                                  }}
                                  className="px-2 py-0.5 font-mono text-[11px] bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 focus:outline-none"
                                >
                                  <option value="hybrid">hybrid (Multicall3一括 + Direct偽装)</option>
                                  <option value="multicall3">multicall3 (最速・1 RPC数百件一括)</option>
                                  <option value="direct">direct (全Caller偽装)</option>
                                </select>
                              </div>

                              <div className="inline-flex items-center gap-1.5">
                                <label htmlFor="py-fuzz-mc3-batch" className="font-medium whitespace-nowrap">
                                  1 RPC一括件数:
                                </label>
                                <input
                                  id="py-fuzz-mc3-batch"
                                  type="number"
                                  min={25}
                                  max={500}
                                  step={25}
                                  value={pythonSettings.fraxtalFuzzMc3Batch}
                                  onChange={(e) =>
                                    updatePythonSettings({
                                      fraxtalFuzzMc3Batch: Math.max(25, Math.min(500, Math.trunc(Number(e.target.value)) || 250)),
                                    })
                                  }
                                  className="w-16 px-2 py-0.5 font-mono text-[11px] bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 focus:outline-none"
                                />
                              </div>

                              <div className="inline-flex items-center gap-1.5">
                                <label htmlFor="py-fuzz-workers" className="font-medium whitespace-nowrap">
                                  並列Workers:
                                </label>
                                <input
                                  id="py-fuzz-workers"
                                  type="number"
                                  min={1}
                                  max={32}
                                  value={pythonSettings.fraxtalFuzzWorkers}
                                  onChange={(e) =>
                                    updatePythonSettings({
                                      fraxtalFuzzWorkers: Math.max(1, Math.min(32, Math.trunc(Number(e.target.value)) || 8)),
                                    })
                                  }
                                  className="w-14 px-2 py-0.5 font-mono text-[11px] bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 focus:outline-none"
                                />
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-3">
                              <div className="inline-flex items-center gap-1.5">
                                <label htmlFor="py-fuzz-disjoint" className="font-medium whitespace-nowrap">
                                  非交差厳格度:
                                </label>
                                <select
                                  id="py-fuzz-disjoint"
                                  value={pythonSettings.fraxtalFuzzMinDisjoint}
                                  onChange={(e) =>
                                    updatePythonSettings({
                                      fraxtalFuzzMinDisjoint: Number(e.target.value) === 2 ? 2 : 3,
                                    })
                                  }
                                  className="px-2 py-0.5 font-mono text-[11px] bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 focus:outline-none"
                                >
                                  <option value={3}>3/3 完全非交差 (Target≠Selector × 異常Caller × 異常引数)</option>
                                  <option value={2}>2/3 非交差 (通常ペア除外・2軸以上非交差)</option>
                                </select>
                              </div>

                              <div className="inline-flex items-center gap-1.5">
                                <label htmlFor="py-fuzz-seed" className="font-medium whitespace-nowrap">
                                  Seed:
                                </label>
                                <input
                                  id="py-fuzz-seed"
                                  type="number"
                                  value={pythonSettings.fraxtalFuzzSeed}
                                  onChange={(e) =>
                                    updatePythonSettings({
                                      fraxtalFuzzSeed: Math.trunc(Number(e.target.value) || 2522026),
                                    })
                                  }
                                  className="w-24 px-2 py-0.5 font-mono text-[11px] bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 focus:outline-none"
                                />
                              </div>

                              <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-amber-700 dark:text-amber-400 cursor-pointer select-none">
                                <input
                                  type="checkbox"
                                  checked={pythonSettings.fraxtalFuzzUntilSurvivor}
                                  onChange={(e) =>
                                    updatePythonSettings({
                                      fraxtalFuzzUntilSurvivor: e.target.checked,
                                      ...(!e.target.checked && pythonSettings.fraxtalFuzzTrials === 0
                                        ? { fraxtalFuzzTrials: 1000000 }
                                        : {}),
                                    })
                                  }
                                  className="rounded border-slate-300 dark:border-slate-700"
                                />
                                <span>--fuzz-until-survivor（最初のサバイバー発見で即停止・即時JSONL保存）</span>
                              </label>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Python Runtime Parameters */}
                  <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                    <div className="md:col-span-2 space-y-1">
                      <label
                        htmlFor="py-subject-input"
                        className="block text-[11px] font-medium text-slate-700 dark:text-slate-300"
                      >
                        --subject (起点 EOA アドレス)
                      </label>
                      <input
                        id="py-subject-input"
                        type="text"
                        spellCheck={false}
                        value={pythonSettings.subjectAddress}
                        onChange={(e) => updatePythonSettings({ subjectAddress: e.target.value })}
                        placeholder="0x000000000000000000000000000000000000cAfe"
                        className="w-full px-2.5 py-1.5 font-mono text-[11px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 focus:outline-none"
                      />
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor="py-out-input"
                        className="block text-[11px] font-medium text-slate-700 dark:text-slate-300"
                      >
                        --out (JSON / CSV 出力先)
                      </label>
                      <input
                        id="py-out-input"
                        type="text"
                        spellCheck={false}
                        value={pythonSettings.defaultOutDir}
                        onChange={(e) => updatePythonSettings({ defaultOutDir: e.target.value })}
                        placeholder="."
                        className="w-full px-2.5 py-1.5 font-mono text-[11px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 focus:outline-none"
                      />
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor="py-timeout-input"
                        className="block text-[11px] font-medium text-slate-700 dark:text-slate-300"
                      >
                        RPC タイムアウト (秒)
                      </label>
                      <input
                        id="py-timeout-input"
                        type="number"
                        min={5}
                        max={180}
                        value={pythonSettings.timeoutSec}
                        onChange={(e) =>
                          updatePythonSettings({ timeoutSec: Number(e.target.value) || 25 })
                        }
                        className="w-full px-2.5 py-1.5 font-mono text-[11px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-center">
                    <div className="space-y-1">
                      <label
                        htmlFor="py-l2rpc-input"
                        className="block text-[11px] font-medium text-slate-700 dark:text-slate-300"
                      >
                        --l2-rpc 明示指定（任意・空欄で L1_RPC から自動導出）
                      </label>
                      <input
                        id="py-l2rpc-input"
                        type="url"
                        spellCheck={false}
                        value={pythonSettings.l2RpcOverride}
                        onChange={(e) => updatePythonSettings({ l2RpcOverride: e.target.value })}
                        placeholder="https://... (空欄可)"
                        className="w-full px-2.5 py-1.5 font-mono text-[11px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
                      />
                    </div>

                    <div className="flex flex-wrap items-center gap-4 pt-3 md:pt-4">
                      <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-300 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={pythonSettings.useLatestByDefault}
                          onChange={(e) =>
                            updatePythonSettings({ useLatestByDefault: e.target.checked })
                          }
                          className="rounded border-slate-300 dark:border-slate-700"
                        />
                        <span>--latest をデフォルト有効化</span>
                      </label>

                      <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-300 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={pythonSettings.includeAllMirrors}
                          onChange={(e) =>
                            updatePythonSettings({ includeAllMirrors: e.target.checked })
                          }
                          className="rounded border-slate-300 dark:border-slate-700"
                        />
                        <span>TOKENS に多対一ミラー全件を含む</span>
                      </label>
                    </div>
                  </div>

                  {/* CLI Usage Preview + Copy */}
                  <div className="flex items-center justify-between gap-2 px-3 py-2 rounded bg-slate-900 text-slate-100 font-mono text-[11px]">
                    <div className="truncate select-all" title={pythonUsageCmd}>
                      $ {pythonUsageCmd}
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleCopy('py-cli', pythonUsageCmd)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-semibold bg-slate-800 hover:bg-slate-700 text-slate-100 rounded shrink-0"
                    >
                      {copiedKey === 'py-cli' ? (
                        <>
                          <Check className="w-3 h-3 text-emerald-400" />
                          <span>コピー済</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" />
                          <span>実行コマンドコピー</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}

              <pre className="p-5 text-xs font-mono leading-relaxed bg-slate-950 text-slate-100 overflow-x-auto max-h-[460px] overflow-y-auto whitespace-pre">
                {activeOutputText}
              </pre>
            </section>

            {/* Section 2: Implementation, Proxy & Storage Layout Proof */}
            <section
              id="spec-section"
              className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden"
            >
              <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-baseline justify-between gap-2">
                <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  2. {report.chainName} 実装仕様・プロキシ・ストレージレイアウト実測確定
                </h2>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  <span>
                    L1 Block <strong className="text-slate-900 dark:text-slate-100">#{report.l1Block.toLocaleString()}</strong> ({report.l1BlockHex})
                  </span>
                  <span aria-hidden="true">·</span>
                  <span
                    className={
                      report.storageSelfVerifiedAll
                        ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                        : 'text-amber-700 dark:text-amber-400 font-semibold'
                    }
                  >
                    実スロット検証: {report.storageSelfVerifiedAll ? 'PASS' : 'UNVERIFIED'} ({report.layout.slotProofVerifiedCount}/{report.layout.slotProofTotalChecked})
                  </span>
                  <span aria-hidden="true">·</span>
                  <span
                    className={
                      report.hasComparisonTable
                        ? verdictClass(report.overallVerdict)
                        : 'text-slate-500 dark:text-slate-400'
                    }
                  >
                    外部表照合: {report.hasComparisonTable ? report.overallVerdict : '表未入力 (対象外)'}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-slate-200 dark:divide-slate-800 text-xs">
                <dl className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  <div className="px-5 py-2.5 flex items-baseline justify-between gap-4">
                    <dt className="text-slate-500 dark:text-slate-400 shrink-0">L1StandardBridge (Proxy)</dt>
                    <dd className="font-mono text-right break-all flex items-center gap-1.5">
                      <a
                        href={`https://etherscan.io/address/${report.layout.l1SbAddress}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-slate-900 dark:text-slate-100 hover:underline"
                      >
                        {report.layout.l1SbAddress}
                      </a>
                      <button
                        type="button"
                        onClick={() => void handleCopy('l1sb', report.layout.l1SbAddress)}
                        className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                        title="コピー"
                      >
                        {copiedKey === 'l1sb' ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                      </button>
                    </dd>
                  </div>
                  <div className="px-5 py-2.5 flex items-baseline justify-between gap-4">
                    <dt className="text-slate-500 dark:text-slate-400 shrink-0">Implementation (EIP-1967)</dt>
                    <dd className="font-mono text-right break-all text-slate-800 dark:text-slate-200">
                      {report.layout.implementationAddress ? (
                        <a
                          href={`https://etherscan.io/address/${report.layout.implementationAddress}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="hover:underline"
                        >
                          {report.layout.implementationAddress}
                        </a>
                      ) : (
                        '—'
                      )}
                    </dd>
                  </div>
                  <div className="px-5 py-2.5 flex items-baseline justify-between gap-4">
                    <dt className="text-slate-500 dark:text-slate-400 shrink-0">Proxy Admin / 種別</dt>
                    <dd className="font-mono text-right break-all text-slate-700 dark:text-slate-300">
                      {report.layout.proxyKind} · {shortenAddress(report.layout.adminAddress, 10, 6)}
                    </dd>
                  </div>
                  <div className="px-5 py-2.5 flex items-baseline justify-between gap-4">
                    <dt className="text-slate-500 dark:text-slate-400 shrink-0">実装ファミリー / version()</dt>
                    <dd className="font-mono text-right text-slate-900 dark:text-slate-100">
                      {report.layout.implementationFamily}
                    </dd>
                  </div>
                </dl>

                <dl className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  <div className="px-5 py-2.5 flex items-baseline justify-between gap-4">
                    <dt className="text-slate-500 dark:text-slate-400 shrink-0">deposits Storage Slot</dt>
                    <dd className="font-mono text-right font-semibold text-emerald-700 dark:text-emerald-400">
                      {report.layout.depositsSlot !== null
                        ? `slot ${report.layout.depositsSlot} (${report.layout.keyOrder === 'L1_TO_L2' ? 'キー順: L1 → L2' : 'キー順: L2 → L1'})`
                        : '未特定'}
                    </dd>
                  </div>
                  <div className="px-5 py-2.5 flex items-baseline justify-between gap-4">
                    <dt className="text-slate-500 dark:text-slate-400 shrink-0">スロット導出式</dt>
                    <dd className="font-mono text-[11px] text-right break-all text-slate-800 dark:text-slate-200">
                      {report.layout.slotFormula ?? '—'}
                    </dd>
                  </div>
                  <div className="px-5 py-2.5 flex items-baseline justify-between gap-4">
                    <dt className="text-slate-500 dark:text-slate-400 shrink-0">検証ペア内訳 ({report.layout.slotProofVerifiedCount}/{report.layout.slotProofTotalChecked})</dt>
                    <dd className="font-mono text-[11px] text-right text-slate-800 dark:text-slate-200">
                      {report.layout.slotProofSummaryText}
                    </dd>
                  </div>
                  <div className="px-5 py-2.5 flex items-baseline justify-between gap-4">
                    <dt className="text-slate-500 dark:text-slate-400 shrink-0">paused() / 所要時間</dt>
                    <dd className="font-mono text-right tabular-nums text-slate-700 dark:text-slate-300">
                      paused={report.layout.paused === null ? 'N/A' : String(report.layout.paused)} · {(report.durationMs / 1000).toFixed(1)}s
                    </dd>
                  </div>
                </dl>
              </div>

              {/* Independent 2-path verification method & full N/N pair proof */}
              <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed space-y-1">
                <div>
                  <strong className="text-slate-800 dark:text-slate-200">独立2経路検証（非トートロジー）:</strong>{' '}
                  経路A（EVM 実装に対する ABI <code className="font-mono">eth_call deposits(address,address)</code> selector <code className="font-mono">{DEPOSITS_ABI_SELECTOR}</code>）と、経路B（クライアント側で導出式から独立計算した 32-byte スロットに対する直接 <code className="font-mono">eth_getStorageAt</code>）を同一ブロックで突合し、ベーススロット位置・キー順序が実装バイトコードと一致することを全 <strong className="font-mono text-slate-900 dark:text-slate-100">{report.layout.slotProofTotalChecked} ペア</strong>（{report.layout.slotProofSummaryText}）で確定しています。
                </div>
              </div>
            </section>

            {/* Section 3: Top 5 On-Chain Inventory Table */}
            <section
              id="top3-section"
              className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden"
            >
              <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-baseline justify-between gap-2">
                <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  3. {report.chainName} トップ5 在庫照合（eth_getStorageAt 実値 vs deposits() vs ERC20.balanceOf）
                </h2>
                <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  比較基準: raw integer (uint256) · 参照ブロック #{report.l1Block.toLocaleString()}
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                      <th className="py-2.5 px-4"># / 対象トークン</th>
                      <th className="py-2.5 px-3">L1 / L2 アドレス &amp; 導出スロット</th>
                      <th className="py-2.5 px-3 text-right">表の値 (raw uint256)</th>
                      <th className="py-2.5 px-3 text-right">Chain eth_getStorageAt (raw)</th>
                      <th className="py-2.5 px-3 text-right">実保有 balanceOf(L1SB) (raw)</th>
                      <th className="py-2.5 px-3 text-right">参考評価額 (USD / 円)</th>
                      <th className="py-2.5 px-4 text-right">判定</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {report.topTokens.map((t) => {
                      const vaultDiffBig = BigInt(t.vaultMinusAllMirrorsRaw);
                      return (
                        <tr
                          key={`${t.l1Token}:${t.l2Token}`}
                          className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30 align-top"
                        >
                          <td className="py-3 px-4">
                            <div className="font-bold text-slate-900 dark:text-slate-100">
                              #{t.rank} {t.sym}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                              {t.name} · dec {t.dec}
                            </div>
                            <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-1">
                              {t.roleNotes.join(' · ')}
                            </div>
                            {t.l1EqualsL2Warning && (
                              <div className="text-[10px] text-amber-700 dark:text-amber-400 mt-1 leading-snug max-w-[230px]">
                                注意: L1==L2 のためアドレス異同だけでは偽L2排除が効かず、L2側 bytecode / remoteToken() の別途検証が必要
                              </div>
                            )}
                          </td>

                          <td className="py-3 px-3 font-mono text-[11px] space-y-1">
                            <div className="flex items-center gap-1 text-slate-800 dark:text-slate-200">
                              <span className="text-slate-400 w-8 shrink-0">L1:</span>
                              <span title={t.l1Token}>{shortenAddress(t.l1Token, 10, 6)}</span>
                              <button
                                type="button"
                                onClick={() => void handleCopy(`l1-${t.rank}`, t.l1Token)}
                                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                                title="L1アドレスをコピー"
                              >
                                {copiedKey === `l1-${t.rank}` ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                              </button>
                              <a
                                href={`https://etherscan.io/address/${t.l1Token}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                              >
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            </div>

                            <div className="flex items-center gap-1 text-slate-600 dark:text-slate-300">
                              <span className="text-slate-400 w-8 shrink-0">L2:</span>
                              <span title={t.l2Token}>{shortenAddress(t.l2Token, 10, 6)}</span>
                              <button
                                type="button"
                                onClick={() => void handleCopy(`l2-${t.rank}`, t.l2Token)}
                                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                                title="L2アドレスをコピー"
                              >
                                {copiedKey === `l2-${t.rank}` ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                              </button>
                              {report.explorerUrl && (
                                <a
                                  href={`${report.explorerUrl}/address/${t.l2Token}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                                >
                                  <ExternalLink className="w-3 h-3" />
                                </a>
                              )}
                            </div>

                            <div className="flex items-center gap-1 text-[10px] text-slate-500 dark:text-slate-400">
                              <span className="text-slate-400 w-8 shrink-0">Slot:</span>
                              <span title={t.derivedSlot ?? ''}>
                                {t.derivedSlot ? shortenAddress(t.derivedSlot, 10, 8) : '未導出'}
                              </span>
                              {t.derivedSlot && (
                                <button
                                  type="button"
                                  onClick={() => void handleCopy(`slot-${t.rank}`, t.derivedSlot!)}
                                  className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                                  title="32-byte スロットハッシュをコピー"
                                >
                                  {copiedKey === `slot-${t.rank}` ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                                </button>
                              )}
                            </div>
                          </td>

                          <td className="py-3 px-3 text-right font-mono tabular-nums text-[11px]">
                            <div className="text-slate-800 dark:text-slate-200 break-all">
                              {t.tableCapRaw ?? '表未入力'}
                            </div>
                            {t.tableDiffRaw !== null && t.tableDiffRaw !== '0' && (
                              <div className="text-[10px] text-red-600 dark:text-red-400 mt-0.5 break-all">
                                差分: {BigInt(t.tableDiffRaw) > 0n ? '+' : ''}
                                {t.tableDiffRaw}
                              </div>
                            )}
                          </td>

                          <td className="py-3 px-3 text-right font-mono tabular-nums text-[11px]">
                            <div className="font-semibold text-slate-900 dark:text-slate-100 break-all">
                              {t.storageRaw ?? '未取得'}
                            </div>
                            <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                              {t.storageRaw !== null
                                ? `${formatCompactNumber(Number(t.storageFormatted))} ${t.sym}`
                                : '—'}
                            </div>
                            <div className={`text-[10px] mt-0.5 ${slotVerdictClass(t.slotVerdict)}`}>
                              {t.slotVerdict === 'PASS'
                                ? 'ABI eth_call deposits() と一致'
                                : t.slotVerdict === 'FAIL'
                                  ? 'ABI eth_call deposits() と不一致'
                                  : 'スロット未確定'}
                            </div>
                          </td>

                          <td className="py-3 px-3 text-right font-mono tabular-nums text-[11px]">
                            <div className="text-slate-800 dark:text-slate-200 break-all">
                              {t.erc20BalanceOfL1SbRaw}
                            </div>
                            <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                              {formatCompactNumber(Number(t.erc20BalanceFormatted))} {t.sym}
                            </div>
                            <div className={`text-[10px] mt-0.5 ${vaultStatusClass(t.vaultStatus)}`}>
                              {vaultDiffBig === 0n
                                ? 'Σ deposits と完全一致'
                                : vaultDiffBig > 0n
                                  ? `安全側余剰: +${formatCompactNumber(Number(t.vaultMinusAllMirrorsFormatted))} ${t.sym}`
                                  : `実保有不足: ${formatCompactNumber(Number(t.vaultMinusAllMirrorsFormatted))} ${t.sym}`}
                            </div>
                          </td>

                          <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                            <div className="font-semibold text-slate-900 dark:text-slate-100">
                              {t.depositsUsd !== null ? formatUsdFull(t.depositsUsd) : '価格未取得'}
                            </div>
                            <div className="text-[10px] text-emerald-700 dark:text-emerald-400 mt-0.5">
                              {t.depositsUsd !== null ? formatJpyCompact(t.depositsUsd, usdJpyRate) : '—'}
                            </div>
                            {t.depositsUsd !== null && (
                              <div className="text-[10px] text-slate-400">
                                {formatJpyFull(t.depositsUsd, usdJpyRate)}
                              </div>
                            )}
                          </td>

                          <td className="py-3 px-4 text-right whitespace-nowrap space-y-0.5">
                            <div className={`text-xs font-mono ${slotVerdictClass(t.slotVerdict)}`}>
                              実スロット: {t.slotVerdict}
                            </div>
                            <div className={`text-[11px] ${vaultStatusClass(t.vaultStatus)}`}>
                              {vaultStatusShortLabel(t.vaultStatus)}
                            </div>
                            <div className={`text-[10px] font-mono ${tableVerdictClass(t.tableVerdict)}`}>
                              {tableVerdictLabel(t.tableVerdict)} · ミラー{t.mirrorCount}件
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                    {report.topTokens.length === 0 && (
                      <tr>
                        <td colSpan={7} className="py-8 text-center text-slate-500 dark:text-slate-400">
                          このブリッジに有効な ERC-20 deposits が見つかりませんでした。
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              {/* Multi-to-One Mirror Breakdown & Vault Surplus/Deficit Interpretation */}
              {multiMirrorTokens.length > 0 && (
                <div className="border-t border-slate-200 dark:border-slate-800 px-5 py-4 bg-slate-50/60 dark:bg-slate-950/40 space-y-4">
                  <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    多対一ミラー内訳・実保有差額（死に在庫／安全側余剰）の解釈
                  </div>
                  <div className="space-y-4">
                    {multiMirrorTokens.map((t) => (
                      <div key={t.l1Token} className="space-y-1.5 text-xs">
                        <div className="flex flex-wrap items-baseline justify-between gap-2 font-mono">
                          <span className="font-semibold text-slate-900 dark:text-slate-100">
                            {t.sym} (L1 {shortenAddress(t.l1Token, 10, 6)}) — {t.mirrorCount} ミラー ·{' '}
                            <span className={vaultStatusClass(t.vaultStatus)}>{t.vaultStatusLabel}</span>
                          </span>
                          <span className="text-[11px] tabular-nums text-slate-600 dark:text-slate-400">
                            Σミラー={t.sumAllMirrorsStorageRaw} · balanceOf={t.erc20BalanceOfL1SbRaw} · 差額={t.vaultMinusAllMirrorsRaw}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-700 dark:text-slate-300 leading-relaxed">
                          {t.vaultExplanation}
                        </div>
                        {t.doubleCountNote && (
                          <div
                            className={`text-[11px] ${
                              t.doubleCountDetected
                                ? 'text-amber-700 dark:text-amber-400 font-medium'
                                : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            {t.doubleCountNote}
                          </div>
                        )}
                        {t.mirrorCount > 1 && (
                          <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded bg-white dark:bg-slate-900">
                            <table className="w-full text-left border-collapse text-[11px] font-mono">
                              <thead>
                                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                                  <th className="py-1.5 px-3 font-medium">L2 ミラーアドレス</th>
                                  <th className="py-1.5 px-3 font-medium">導出 32-byte Slot</th>
                                  <th className="py-1.5 px-3 font-medium text-right">eth_getStorageAt (raw)</th>
                                  <th className="py-1.5 px-3 font-medium text-right">表 cap (raw)</th>
                                  <th className="py-1.5 px-3 font-medium text-right">2経路照合</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                                {t.mirrors.map((m) => (
                                  <tr key={m.l2Token}>
                                    <td className="py-1.5 px-3 text-slate-800 dark:text-slate-200">
                                      {m.l2Token}
                                      {m.isPrimaryPair ? ' (主要)' : ''}
                                    </td>
                                    <td className="py-1.5 px-3 text-slate-500 dark:text-slate-400">
                                      {m.derivedSlot ? shortenAddress(m.derivedSlot, 10, 8) : '—'}
                                    </td>
                                    <td className="py-1.5 px-3 text-right tabular-nums text-slate-900 dark:text-slate-100">
                                      {m.storageRaw ?? '—'}
                                    </td>
                                    <td className="py-1.5 px-3 text-right tabular-nums text-slate-600 dark:text-slate-400">
                                      {m.tableCapRaw ?? '—'}
                                    </td>
                                    <td className="py-1.5 px-3 text-right">
                                      <span
                                        className={
                                          m.storageMatchesDeposits
                                            ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                                            : 'text-red-600 dark:text-red-400 font-semibold'
                                        }
                                      >
                                        {m.storageMatchesDeposits ? 'PASS' : 'DIFF'}
                                      </span>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Audit Criteria Note */}
              <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                判定軸（3軸分離）: ① <strong>実スロット</strong> = 導出式 <code className="font-mono">eth_getStorageAt</code> と ABI <code className="font-mono">eth_call deposits()</code> ({DEPOSITS_ABI_SELECTOR}) の独立2経路一致 / ② <strong>在庫整合</strong> = 実保有 <code className="font-mono">balanceOf</code> と全ミラー合算 <code className="font-mono">Σ deposits</code> の比較（余剰は引出不可の安全側死に在庫） / ③ <strong>外部表照合</strong> = 比較表を入力した場合のみ raw <code className="font-mono">uint256</code> で厳密判定（未入力時は「表未入力」とし、実スロット PASS と混同しません）。
              </div>
            </section>
          </>
        )}

        {/* Section 3.5: Strictly No-Cheat On-Chain Facts Automator (10 Chains + Blast Sunken-Ship Scanner) */}
        <NoCheatFactsSection
          l1RpcUrl={l1RpcUrl}
          fallbackL1RpcUrl={fallbackL1RpcUrl}
          proxyMode={proxyMode}
          pinnedBlockNumber={
            pinnedBlockInput.trim() && Number.isInteger(Number(pinnedBlockInput.replace(/^#/, '').replace(/,/g, '')))
              ? Number(pinnedBlockInput.replace(/^#/, '').replace(/,/g, ''))
              : null
          }
          activeInventoryReport={report}
        />

        {/* Section 4: 10-Chain Cross-Chain Boundary, EIP-7702 EXTCODESIZE & L1/L2 Guard Evidence */}
        <CrossChainEvidenceSection
          l1RpcUrl={l1RpcUrl}
          fallbackL1RpcUrl={fallbackL1RpcUrl}
          proxyMode={proxyMode}
          selectedBridgeId={selectedBridgeId}
          pinnedBlockNumber={
            pinnedBlockInput.trim() && Number.isInteger(Number(pinnedBlockInput.replace(/^#/, '').replace(/,/g, '')))
              ? Number(pinnedBlockInput.replace(/^#/, '').replace(/,/g, ''))
              : null
          }
          activeInventoryReport={report}
          pythonSettings={pythonSettings}
        />
      </main>

      <footer className="border-t border-slate-200 dark:border-slate-800 py-4 px-6 text-xs text-slate-500 dark:text-slate-400">
        <div className="max-w-[1200px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-2">
          <span>Bridge Inventory Proof · OP Stack L1StandardBridge Storage Verifier</span>
          <span>Read-only eth_getStorageAt &amp; deposits() On-Chain Verification</span>
        </div>
      </footer>
    </div>
  );
}
