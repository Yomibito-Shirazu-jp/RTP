import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  FileJson,
  GitCompare,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Terminal,
  Upload,
} from 'lucide-react';
import type { ProxyMode } from '../types/bridge';
import type { BridgeInventoryReport } from '../lib/bridgeInventory';
import { shortenAddress } from '../lib/chains';
import {
  buildNoCheatFactsMarkdown,
  buildNoCheatPythonCli,
  diffNoCheatReports,
  formatGovInline,
  runNoCheatFactsAudit,
  type NoCheatChainFacts,
  type NoCheatFactsReport,
  type NoCheatRiskCategory,
  type NoCheatSeverity,
} from '../lib/noCheatFacts';

const SNAPSHOT_STORAGE_KEY = 'nocheat_facts_baseline_v3';

interface NoCheatFactsSectionProps {
  l1RpcUrl: string;
  fallbackL1RpcUrl?: string;
  proxyMode: ProxyMode;
  pinnedBlockNumber?: number | null;
  activeInventoryReport?: BridgeInventoryReport | null;
}

function severityTextClass(sev: NoCheatSeverity): string {
  if (sev === 'CRITICAL') return 'text-red-600 dark:text-red-400 font-semibold';
  if (sev === 'WARNING') return 'text-amber-700 dark:text-amber-400 font-semibold';
  return 'text-sky-700 dark:text-sky-400 font-medium';
}

function severityRowBg(sev: NoCheatSeverity): string {
  if (sev === 'CRITICAL') return 'bg-red-50/50 dark:bg-red-950/20';
  if (sev === 'WARNING') return 'bg-amber-50/40 dark:bg-amber-950/15';
  return '';
}

function formatAgeLabel(ageHours: number | null): string {
  if (ageHours === null) return '—';
  if (ageHours >= 48) return `${(ageHours / 24).toFixed(1)}日前`;
  return `${ageHours.toFixed(1)}時間前`;
}

function formatDelayLabel(sec: number | null): string {
  if (sec === null || sec === 0) return '0秒 (なし)';
  if (sec >= 86400) return `${(sec / 86400).toFixed(1)}日 (${sec}s)`;
  if (sec >= 3600) return `${(sec / 3600).toFixed(1)}時間 (${sec}s)`;
  return `${sec}秒`;
}

export function NoCheatFactsSection({
  l1RpcUrl,
  fallbackL1RpcUrl,
  proxyMode,
  pinnedBlockNumber,
  activeInventoryReport,
}: NoCheatFactsSectionProps) {
  const [report, setReport] = useState<NoCheatFactsReport | null>(null);
  const [baseline, setBaseline] = useState<NoCheatFactsReport | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      const raw = window.localStorage.getItem(SNAPSHOT_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as NoCheatFactsReport) : null;
    } catch {
      return null;
    }
  });
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [progressMsg, setProgressMsg] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'anomalies' | 'l1l2' | 'matrix' | 'diff'>('anomalies');
  const [riskFilter, setRiskFilter] = useState<'ALL' | 'DRAIN' | 'FREEZE'>('ALL');
  const [expandedChainId, setExpandedChainId] = useState<number | null>(8453);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const runScan = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setError(null);
    setIsLoading(true);
    setProgressMsg('チートなし実測（流出系リスク重点）を開始しています...');
    try {
      const res = await runNoCheatFactsAudit({
        l1RpcUrl,
        fallbackL1RpcUrl,
        proxyMode,
        pinnedBlockNumber,
        activeInventoryReport,
        onProgress: (m) => setProgressMsg(m),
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
  }, [l1RpcUrl, fallbackL1RpcUrl, proxyMode, pinnedBlockNumber, activeInventoryReport]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const filteredAnomalies = useMemo(() => {
    if (!report) return [];
    if (riskFilter === 'ALL') return report.anomalies;
    return report.anomalies.filter((a) => a.riskCategory === riskFilter);
  }, [report, riskFilter]);

  const l1l2TokenRows = useMemo(() => {
    if (!report) return [];
    const rows = report.chains.flatMap((c) =>
      c.vaultTokens.map((vt) => ({
        chainId: c.chainId,
        chainName: c.chainName,
        l1GovLabel: formatGovInline(c.portalAdminOwner ?? c.sbAdminOwner),
        effectivePaused: c.effectivePaused,
        vt,
      }))
    );
    const score = (r: (typeof rows)[number]) => {
      if (r.vt.status === 'DEFICIT') return 0;
      if (r.vt.l2BypassesL1Council && (r.vt.l2ControlMinDelaySec === null || r.vt.l2ControlMinDelaySec === 0)) return 1;
      if (r.vt.l2Overmint) return 2;
      if (r.vt.isUpgradeableProxy && r.effectivePaused) return 3;
      if (r.vt.l2BypassesL1Council) return 4;
      if (r.vt.extraMirrorsActiveCount > 0) return 5;
      if (r.vt.isUpgradeableProxy) return 6;
      return 10;
    };
    return rows.sort((a, b) => score(a) - score(b));
  }, [report]);

  const diffs = useMemo(() => {
    if (!baseline || !report) return [];
    return diffNoCheatReports(baseline, report);
  }, [baseline, report]);

  const handleCopy = (key: string, text: string) => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1800);
    });
  };

  const handleDownloadFile = (filename: string, content: string, mime = 'text/plain;charset=utf-8') => {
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

  const handleSaveBaseline = () => {
    if (!report) return;
    try {
      window.localStorage.setItem(SNAPSHOT_STORAGE_KEY, JSON.stringify(report));
      setBaseline(report);
      setCopiedKey('baseline_saved');
      setTimeout(() => setCopiedKey((cur) => (cur === 'baseline_saved' ? null : cur)), 1800);
    } catch {
      setError('ブラウザの localStorage へ基準スナップショットを保存できませんでした。JSON ファイル保存をご利用ください。');
    }
  };

  const handleUploadBaseline = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as NoCheatFactsReport;
        if (!parsed || !Array.isArray(parsed.chains)) {
          throw new Error('有効な No-Cheat Facts スナップショット JSON ではありません。');
        }
        setBaseline(parsed);
        setViewMode('diff');
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const renderGovSummary = (c: NoCheatChainFacts) => {
    const g = c.portalAdminOwner ?? c.sbAdminOwner;
    if (!g) return <span className="text-slate-400">—</span>;
    const isDrainLiveZero =
      !g.isBrickedByBurn &&
      (g.kind === 'EOA' || g.timelockMinDelaySec === null || g.timelockMinDelaySec === 0);
    return (
      <div className="space-y-0.5">
        <div
          className={
            g.kind === 'EOA'
              ? 'text-red-600 dark:text-red-400 font-semibold'
              : g.isBrickedByBurn
                ? 'text-slate-500 dark:text-slate-400 font-medium'
                : isDrainLiveZero
                  ? 'text-amber-700 dark:text-amber-400 font-semibold'
                  : 'text-slate-900 dark:text-slate-100 font-medium'
          }
        >
          {formatGovInline(g)}
          {!g.isBrickedByBurn && (
            <span className="text-[11px] font-normal text-slate-500 dark:text-slate-400">
              {' · '}遅延 {formatDelayLabel(g.timelockMinDelaySec)}
            </span>
          )}
        </div>
        <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
          {shortenAddress(g.address, 8, 6)}
          {c.sharedAdminWith.length > 0 && (
            <span className="ml-1.5 text-amber-700 dark:text-amber-400">
              (共有:{c.sharedAdminWith.length})
            </span>
          )}
        </div>
      </div>
    );
  };

  const categoryLabel = (cat: NoCheatRiskCategory) =>
    cat === 'DRAIN' ? '流出系' : '凍結系';

  return (
    <section className="mt-8 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
      {/* Header */}
      <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              チートなし実測ファクト自動収集 v3（L1↔L2 流出例外監査・全10チェーン）
            </h2>
            {report && (
              <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                L1 #{report.l1Block.toLocaleString()} · {(report.durationMs / 1000).toFixed(2)}s
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
            <strong className="text-slate-800 dark:text-slate-200">
              stateOverrides=0 · validation:false=0 · 特権from偽装=0
            </strong>
            （L1金庫 <code className="font-mono">deposits vs balanceOf</code> 欠損・L2 Upgradeable ProxyによるL1 Security Council バイパス・L2超過ミント・L1外部Proxy生存・共有ETHLockbox・焼却済Safeを自動実測）
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void runScan()}
            disabled={isLoading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white disabled:opacity-50 transition-colors"
          >
            {isLoading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            {isLoading ? 'L1+L2 実測中...' : report ? '再実測 (L1+L2全10チェーン)' : 'L1+L2 全10チェーン一括実測'}
          </button>

          <button
            type="button"
            onClick={() =>
              handleDownloadFile(
                'no_cheat_facts_audit_v3.py',
                buildNoCheatPythonCli(),
                'text/x-python;charset=utf-8'
              )
            }
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded text-xs font-medium border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
            title="L1+L2並列バッチRPC対応の Python CLI v3 をダウンロード"
          >
            <Download className="w-3.5 h-3.5" />
            Python CLI v3 (.py)
          </button>

          {report && (
            <>
              <button
                type="button"
                onClick={() =>
                  handleCopy('md', buildNoCheatFactsMarkdown(report, riskFilter !== 'DRAIN'))
                }
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded text-xs font-medium border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
              >
                {copiedKey === 'md' ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                MD コピー
              </button>
              <button
                type="button"
                onClick={() =>
                  handleDownloadFile(
                    `no_cheat_facts_v3_block${report.l1Block}.json`,
                    JSON.stringify(report, null, 2),
                    'application/json;charset=utf-8'
                  )
                }
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded text-xs font-medium border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
              >
                <FileJson className="w-3.5 h-3.5" />
                JSON 保存
              </button>
            </>
          )}
        </div>
      </div>

      {/* Progress / Error */}
      {isLoading && (
        <div className="px-5 py-3 bg-slate-50 dark:bg-slate-950/50 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
          <span>{progressMsg}</span>
        </div>
      )}
      {error && (
        <div className="px-5 py-3 bg-red-50 dark:bg-red-950/30 border-b border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Initial empty prompt */}
      {!report && !isLoading && (
        <div className="px-5 py-8 text-center space-y-2">
          <p className="text-xs text-slate-600 dark:text-slate-400">
            「全10チェーン一括実測」を押すと、偽装・上書きを一切使わずに<strong>資金流出につながる例外構造 (DRAIN)</strong> と凍結系 (FREEZE) を自動分離して実測します。
          </p>
          <p className="text-[11px] font-mono text-slate-500 dark:text-slate-500">
            CLI v3 (L1+L2並列バッチRPC・全件出力): python3 no_cheat_facts_audit_v3.py
          </p>
        </div>
      )}

      {/* Results */}
      {report && (
        <>
          {/* Summary Strip + View Tabs */}
          <div className="px-5 py-3 bg-slate-50/70 dark:bg-slate-950/40 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono">
              <span className="text-red-600 dark:text-red-400 font-semibold">
                流出系(DRAIN): {report.summary.drainCount}件 (CRITICAL:{report.summary.drainCriticalCount})
              </span>
              <span
                className={
                  report.summary.vaultDeficitCount > 0
                    ? 'text-red-600 dark:text-red-400 font-semibold'
                    : 'text-emerald-700 dark:text-emerald-400'
                }
              >
                L1金庫欠損: {report.summary.vaultDeficitCount}
              </span>
              <span
                className={
                  report.summary.l2ProxyBypassCount > 0
                    ? 'text-red-600 dark:text-red-400 font-semibold'
                    : 'text-slate-600 dark:text-slate-400'
                }
              >
                L2 Proxyバイパス: {report.summary.l2ProxyBypassCount}
              </span>
              <span
                className={
                  report.summary.l2OvermintCount > 0
                    ? 'text-red-600 dark:text-red-400 font-semibold'
                    : 'text-slate-600 dark:text-slate-400'
                }
              >
                L2超過ミント: {report.summary.l2OvermintCount}
              </span>
              <span className="text-slate-500 dark:text-slate-400">
                凍結系(FREEZE): {report.summary.freezeCount}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setViewMode('anomalies')}
                className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                  viewMode === 'anomalies'
                    ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                }`}
              >
                全件ファクト ({filteredAnomalies.length})
              </button>
              <button
                type="button"
                onClick={() => setViewMode('l1l2')}
                className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                  viewMode === 'l1l2'
                    ? 'bg-red-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                }`}
              >
                L1↔L2 流出例外検査 ({l1l2TokenRows.length})
              </button>
              <button
                type="button"
                onClick={() => setViewMode('matrix')}
                className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                  viewMode === 'matrix'
                    ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                }`}
              >
                10チェーン比較マトリクス
              </button>
              <button
                type="button"
                onClick={() => setViewMode('diff')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                  viewMode === 'diff'
                    ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                }`}
              >
                <GitCompare className="w-3.5 h-3.5" />
                定点差分 ({diffs.length})
              </button>
            </div>
          </div>

          {/* VIEW 1: Mechanically Extracted No-Cheat Anomalies (DRAIN-only by default) */}
          {viewMode === 'anomalies' && (
            <div>
              {/* Category Filter Bar */}
              <div className="px-5 py-2.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-white dark:bg-slate-900">
                <div className="flex items-center gap-1.5 text-xs">
                  <span className="text-slate-500 dark:text-slate-400 mr-1">表示区分:</span>
                  <button
                    type="button"
                    onClick={() => setRiskFilter('ALL')}
                    className={`px-2.5 py-1 rounded font-medium transition-colors ${
                      riskFilter === 'ALL'
                        ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                        : 'border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    すべて表示・流出系優先 ({report.anomalies.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setRiskFilter('DRAIN')}
                    className={`px-2.5 py-1 rounded font-medium transition-colors ${
                      riskFilter === 'DRAIN'
                        ? 'bg-red-600 text-white'
                        : 'border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    流出系のみ / DRAIN ({report.summary.drainCount})
                  </button>
                  <button
                    type="button"
                    onClick={() => setRiskFilter('FREEZE')}
                    className={`px-2.5 py-1 rounded font-medium transition-colors ${
                      riskFilter === 'FREEZE'
                        ? 'bg-slate-700 text-white dark:bg-slate-200 dark:text-slate-900'
                        : 'border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    凍結系のみ / FREEZE ({report.summary.freezeCount})
                  </button>
                </div>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  流出系 ({report.summary.drainCount}件) を先頭に、凍結系 ({report.summary.freezeCount}件) も含め全件を非表示なしで表示
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400 bg-slate-50/40 dark:bg-slate-950/30">
                      <th className="py-2.5 px-4 font-semibold">区分 / 重要度</th>
                      <th className="py-2.5 px-4 font-semibold">ルールID</th>
                      <th className="py-2.5 px-4 font-semibold">チェーン</th>
                      <th className="py-2.5 px-4 font-semibold">チートなし実測ファクト</th>
                      <th className="py-2.5 px-4 font-semibold">オンチェーン根拠</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {filteredAnomalies.map((a, idx) => (
                      <tr key={`${a.ruleId}-${a.chainName}-${idx}`} className={severityRowBg(a.severity)}>
                        <td className="py-2.5 px-4 font-mono whitespace-nowrap">
                          <div className={severityTextClass(a.severity)}>{a.severity}</div>
                          <div className="text-[10px] text-slate-500 dark:text-slate-400">
                            {categoryLabel(a.riskCategory)} ({a.riskCategory})
                          </div>
                        </td>
                        <td className="py-2.5 px-4 font-mono text-[11px] text-slate-700 dark:text-slate-300 whitespace-nowrap">
                          {a.ruleId}
                        </td>
                        <td className="py-2.5 px-4 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                          {a.chainName}
                          {a.chainId ? ` (#${a.chainId})` : ''}
                        </td>
                        <td className="py-2.5 px-4 text-slate-800 dark:text-slate-200">
                          <div className="font-semibold">{a.title}</div>
                          <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                            {a.factSummary}
                          </div>
                        </td>
                        <td className="py-2.5 px-4 font-mono text-[11px] text-slate-600 dark:text-slate-400 break-all max-w-[320px]">
                          {a.evidence}
                        </td>
                      </tr>
                    ))}
                    {filteredAnomalies.length === 0 && (
                      <tr>
                        <td colSpan={5} className="py-6 text-center text-slate-500 dark:text-slate-400">
                          この区分に該当する異常は検出されませんでした。
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* VIEW 1.5: Dedicated L1<->L2 Cross-Layer Drain Exception Table */}
          {viewMode === 'l1l2' && (
            <div className="overflow-x-auto">
              <div className="px-5 py-2.5 border-b border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400 bg-white dark:bg-slate-900">
                L1 <code className="font-mono">L1StandardBridge.deposits()</code> / <code className="font-mono">balanceOf()</code> と各 L2 RPC の実 <code className="font-mono">totalSupply()</code>・EIP-1967 ProxyAdmin・Safe 構成を直接照合し、<strong>L1金庫欠損 (DEFICIT)・L2 Proxy による L1 Security Council バイパス・L2超過ミント・L1外部Proxy生存</strong> を抽出しています。
              </div>
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400 bg-slate-50/40 dark:bg-slate-950/30">
                    <th className="py-2.5 px-4 font-semibold">チェーン / トークン</th>
                    <th className="py-2.5 px-4 font-semibold text-right">L1 deposits()</th>
                    <th className="py-2.5 px-4 font-semibold text-right">L1 balanceOf()</th>
                    <th className="py-2.5 px-4 font-semibold text-right">L2 totalSupply()</th>
                    <th className="py-2.5 px-4 font-semibold">L2 権限 (Proxy / Safe / 遅延)</th>
                    <th className="py-2.5 px-4 font-semibold">L1 外部Proxy / Owner</th>
                    <th className="py-2.5 px-4 font-semibold">流出例外判定</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono text-[11px]">
                  {l1l2TokenRows.map(({ chainId, chainName, l1GovLabel, effectivePaused, vt }) => {
                    const isCriticalRow =
                      vt.status === 'DEFICIT' ||
                      vt.l2Overmint ||
                      (vt.l2BypassesL1Council && (vt.l2ControlMinDelaySec === null || vt.l2ControlMinDelaySec === 0)) ||
                      (vt.isUpgradeableProxy && effectivePaused);
                    const isWarnRow = !isCriticalRow && (vt.l2BypassesL1Council || vt.isUpgradeableProxy || vt.extraMirrorsActiveCount > 0);
                    const verdicts: Array<{ text: string; tone: 'red' | 'amber' | 'emerald' }> = [];
                    if (vt.status === 'DEFICIT') verdicts.push({ text: `L1金庫欠損 ${vt.deficitFormatted}`, tone: 'red' });
                    if (vt.l2BypassesL1Council) {
                      verdicts.push({
                        text:
                          vt.l2ControlMinDelaySec === null || vt.l2ControlMinDelaySec === 0
                            ? 'L1評議会バイパス (L2 0s)'
                            : 'L2外部権限 (Timelock付)',
                        tone: vt.l2ControlMinDelaySec === null || vt.l2ControlMinDelaySec === 0 ? 'red' : 'amber',
                      });
                    }
                    if (vt.l2Overmint) verdicts.push({ text: 'L2超過ミント', tone: 'red' });
                    if (vt.isUpgradeableProxy) {
                      verdicts.push({
                        text: effectivePaused ? '停止ブリッジ内 L1 Proxy生存' : 'L1外部Proxy',
                        tone: effectivePaused ? 'red' : 'amber',
                      });
                    }
                    if (vt.extraMirrorsActiveCount > 0) {
                      verdicts.push({ text: `複数L2ミラー共有 (${1 + vt.extraMirrorsActiveCount})`, tone: 'amber' });
                    }
                    if (verdicts.length === 0) verdicts.push({ text: '標準不変 (L2 Proxy/Ownerなし)', tone: 'emerald' });

                    return (
                      <tr
                        key={`${chainId}-${vt.l1Token}-${vt.l2Token}`}
                        className={
                          isCriticalRow
                            ? 'bg-red-50/50 dark:bg-red-950/20'
                            : isWarnRow
                              ? 'bg-amber-50/40 dark:bg-amber-950/15'
                              : ''
                        }
                      >
                        <td className="py-2.5 px-4 whitespace-nowrap">
                          <div className="font-sans font-semibold text-slate-900 dark:text-slate-100">
                            {chainName} · {vt.sym}
                          </div>
                          <div className="text-[10px] text-slate-500 dark:text-slate-400">
                            L1:{shortenAddress(vt.l1Token, 6, 4)} / L2:{shortenAddress(vt.l2Token, 6, 4)}
                          </div>
                          <div className="text-[10px] font-sans text-slate-400 dark:text-slate-500">
                            L1管理: {l1GovLabel}
                          </div>
                        </td>
                        <td className="py-2.5 px-4 text-right whitespace-nowrap text-slate-800 dark:text-slate-200">
                          {vt.totalDepositsAllMirrorsFormatted}
                        </td>
                        <td
                          className={`py-2.5 px-4 text-right whitespace-nowrap ${
                            vt.status === 'DEFICIT'
                              ? 'text-red-600 dark:text-red-400 font-semibold'
                              : 'text-slate-800 dark:text-slate-200'
                          }`}
                        >
                          <div>{vt.balanceFormatted}</div>
                          <div className="text-[10px] text-slate-500">
                            {vt.status === 'DEFICIT' ? `DEFICIT (${vt.deficitFormatted})` : vt.status}
                          </div>
                        </td>
                        <td
                          className={`py-2.5 px-4 text-right whitespace-nowrap ${
                            vt.l2Overmint
                              ? 'text-red-600 dark:text-red-400 font-semibold'
                              : 'text-slate-800 dark:text-slate-200'
                          }`}
                        >
                          {vt.l2RpcStatus === 'OK' ? (
                            <>
                              <div>{vt.l2TotalSupplyFormatted ?? '—'}</div>
                              {vt.l2Overmint && <div className="text-[10px]">L1裏付け超過</div>}
                            </>
                          ) : (
                            <span className="text-slate-400">L2停止/未接続</span>
                          )}
                        </td>
                        <td className="py-2.5 px-4 max-w-[260px]">
                          <div
                            className={
                              vt.l2BypassesL1Council
                                ? vt.l2ControlMinDelaySec === null || vt.l2ControlMinDelaySec === 0
                                  ? 'text-red-600 dark:text-red-400 font-semibold'
                                  : 'text-amber-700 dark:text-amber-400 font-medium'
                                : 'text-slate-600 dark:text-slate-400'
                            }
                          >
                            {vt.l2ControlLabel ?? '—'}
                          </div>
                          {vt.l2ControlAddress && (
                            <div className="text-[10px] text-slate-500 dark:text-slate-400">
                              {shortenAddress(vt.l2ControlAddress, 8, 6)}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-4 max-w-[220px]">
                          {vt.isUpgradeableProxy ? (
                            <div className="text-amber-700 dark:text-amber-400">
                              <div>Proxy ({formatDelayLabel(vt.proxyAdminOwnerMinDelaySec)})</div>
                              {vt.tokenOwnerGovLabel && (
                                <div className="text-[10px] text-red-600 dark:text-red-400">
                                  owner: {vt.tokenOwnerGovLabel}
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="text-slate-500 dark:text-slate-400">
                              非Proxy{vt.tokenOwnerGovLabel ? ` · ${vt.tokenOwnerGovLabel}` : ''}
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-4 whitespace-nowrap font-sans">
                          <div className="space-y-0.5">
                            {verdicts.map((v, idx) => (
                              <div
                                key={idx}
                                className={
                                  v.tone === 'red'
                                    ? 'text-red-600 dark:text-red-400 font-semibold'
                                    : v.tone === 'amber'
                                      ? 'text-amber-700 dark:text-amber-400 font-medium'
                                      : 'text-emerald-700 dark:text-emerald-400'
                                }
                              >
                                {v.text}
                              </div>
                            ))}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* VIEW 2: 10-Chain Comparison Matrix with Expandable Detail & Cast Commands */}
          {viewMode === 'matrix' && (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400 bg-slate-50/40 dark:bg-slate-950/30">
                    <th className="py-2.5 px-4 font-semibold">チェーン / 世代</th>
                    <th className="py-2.5 px-4 font-semibold">権限 (ネストSafe / 焼却 / 遅延)</th>
                    <th className="py-2.5 px-4 font-semibold">ETHLockbox / 共有波及</th>
                    <th className="py-2.5 px-4 font-semibold">金庫トークン (残高 / 外部Proxy)</th>
                    <th className="py-2.5 px-4 font-semibold">Oracle / Paused</th>
                    <th className="py-2.5 px-4 font-semibold">7702 Bytecode</th>
                    <th className="py-2.5 px-4 font-semibold text-right">詳細 / cast</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {report.chains.map((c) => {
                    const isOpen = expandedChainId === c.chainId;
                    const hasDeficit = c.vaultTokens.some((vt) => vt.status === 'DEFICIT');
                    const hasSharedLb = c.ethLockboxSharedWith.length > 0;
                    const mix7702 =
                      c.portalBytecodeHas7702 !== null &&
                      c.l1SbBytecodeHas7702 !== null &&
                      c.portalBytecodeHas7702 !== c.l1SbBytecodeHas7702;

                    return (
                      <Fragment key={c.chainId}>
                        <tr
                          className={
                            hasDeficit || hasSharedLb
                              ? 'bg-red-50/40 dark:bg-red-950/20'
                              : 'hover:bg-slate-50/70 dark:hover:bg-slate-800/40'
                          }
                        >
                          <td className="py-2.5 px-4 whitespace-nowrap">
                            <div className="font-semibold text-slate-900 dark:text-slate-100">
                              {c.chainName}{' '}
                              <span className="font-mono text-[11px] font-normal text-slate-500">
                                #{c.chainId}
                              </span>
                            </div>
                            <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                              P:{c.portalVersion ?? '—'} / SB:{c.l1StandardBridgeVersion ?? '—'}
                            </div>
                          </td>

                          <td className="py-2.5 px-4 whitespace-nowrap">{renderGovSummary(c)}</td>

                          <td className="py-2.5 px-4 whitespace-nowrap font-mono text-[11px]">
                            {c.ethLockbox ? (
                              <>
                                <div className="text-slate-900 dark:text-slate-100">
                                  {c.ethLockboxEthFormatted ?? '?'} ETH
                                </div>
                                <div
                                  className={
                                    hasSharedLb
                                      ? 'text-red-600 dark:text-red-400 font-semibold'
                                      : 'text-slate-500 dark:text-slate-400'
                                  }
                                >
                                  {hasSharedLb
                                    ? `共有波及: ${c.ethLockboxSharedWith.join(', ')}`
                                    : shortenAddress(c.ethLockbox, 8, 6)}
                                </div>
                              </>
                            ) : (
                              <span className="text-slate-500 dark:text-slate-400">
                                Portal {c.portalEthFormatted ?? '0.00'} ETH
                              </span>
                            )}
                          </td>

                          <td className="py-2.5 px-4 font-mono text-[11px] whitespace-nowrap">
                            {c.vaultTokens.length > 0 ? (
                              <div className="space-y-0.5">
                                {c.vaultTokens.map((vt) => (
                                  <div
                                    key={vt.l1Token}
                                    className={
                                      vt.status === 'DEFICIT'
                                        ? 'text-red-600 dark:text-red-400 font-semibold'
                                        : vt.isUpgradeableProxy
                                          ? 'text-amber-700 dark:text-amber-400 font-medium'
                                          : 'text-slate-700 dark:text-slate-300'
                                    }
                                  >
                                    {vt.sym}: {vt.balanceFormatted} ({vt.status}
                                    {vt.isUpgradeableProxy ? ' · 外部Proxy' : ''})
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>

                          <td className="py-2.5 px-4 whitespace-nowrap font-mono text-[11px]">
                            <div className="text-slate-800 dark:text-slate-200">
                              {c.oracle.architecture} ({formatAgeLabel(c.oracle.ageHours)})
                            </div>
                            <div
                              className={
                                c.effectivePaused
                                  ? 'text-red-600 dark:text-red-400 font-semibold'
                                  : 'text-emerald-700 dark:text-emerald-400'
                              }
                            >
                              paused={String(c.effectivePaused)} / dep={c.depositCallStatus}
                            </div>
                          </td>

                          <td className="py-2.5 px-4 whitespace-nowrap font-mono text-[11px]">
                            <div className={mix7702 ? 'text-amber-700 dark:text-amber-400 font-semibold' : 'text-slate-700 dark:text-slate-300'}>
                              P:{c.portalBytecodeHas7702 === null ? '—' : c.portalBytecodeHas7702 ? '7702' : '旧式'}
                              {' / '}
                              SB:{c.l1SbBytecodeHas7702 === null ? '—' : c.l1SbBytecodeHas7702 ? '7702' : '旧式'}
                            </div>
                            {mix7702 && (
                              <div className="text-[10px] text-amber-700 dark:text-amber-400">
                                同一チェーン内混在
                              </div>
                            )}
                          </td>

                          <td className="py-2.5 px-4 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => setExpandedChainId(isOpen ? null : c.chainId)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                            >
                              {isOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                              詳細
                            </button>
                          </td>
                        </tr>

                        {isOpen && (
                          <tr key={`${c.chainId}-detail`} className="bg-slate-50/80 dark:bg-slate-950/60">
                            <td colSpan={7} className="px-5 py-4 space-y-4">
                              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
                                {/* Addresses, Nested Safe & Oracle detail */}
                                <div className="space-y-1.5 font-mono text-[11px]">
                                  <div className="font-sans text-xs font-semibold text-slate-900 dark:text-slate-100">
                                    実測コントラクト &amp; 権限階層（1段展開）
                                  </div>
                                  <div>L1_SB: {c.l1StandardBridge} (impl={c.l1StandardBridgeImpl ?? '—'})</div>
                                  <div>Portal: {c.portal ?? '—'} (impl={c.portalImpl ?? '—'})</div>
                                  <div>Guardian: {c.guardian ?? '—'}</div>
                                  {c.oracle.oracleOrDgfAddress && (
                                    <div>
                                      {c.oracle.architecture}: {c.oracle.oracleOrDgfAddress}
                                      {c.oracle.latestL2Block !== null && ` · l2Block=#${c.oracle.latestL2Block.toLocaleString()}`}
                                      {c.oracle.finalizationPeriodSec !== null && ` · finPeriod=${c.oracle.finalizationPeriodSec}s`}
                                    </div>
                                  )}
                                  {c.oracle.proposer && (
                                    <div>
                                      PROPOSER: {c.oracle.proposer} (code={c.oracle.proposerCodeSizeBytes ?? '?'}B, ETH={c.oracle.proposerEthBalance ?? '?'})
                                    </div>
                                  )}
                                  {c.oracle.challenger && <div>CHALLENGER: {c.oracle.challenger}</div>}

                                  {(c.portalAdminOwner ?? c.sbAdminOwner)?.nestedChildren.length ? (
                                    <div className="pt-1">
                                      <div className="font-sans font-semibold text-slate-800 dark:text-slate-200">
                                        Gnosis Safe 署名者構成 ({formatGovInline(c.portalAdminOwner ?? c.sbAdminOwner)}):
                                      </div>
                                      <div className="mt-1 space-y-0.5 text-[10px] text-slate-600 dark:text-slate-400">
                                        {(c.portalAdminOwner ?? c.sbAdminOwner)?.nestedChildren.map((ch) => (
                                          <div
                                            key={ch.address}
                                            className={
                                              ch.kind === 'BURN_ADDRESS'
                                                ? 'text-red-600 dark:text-red-400 font-semibold'
                                                : ch.kind === 'GNOSIS_SAFE'
                                                  ? 'text-amber-700 dark:text-amber-400'
                                                  : ''
                                            }
                                          >
                                            {ch.address} →{' '}
                                            {ch.kind === 'BURN_ADDRESS'
                                              ? 'BURN ADDRESS (焼却済・署名不能)'
                                              : ch.kind === 'GNOSIS_SAFE'
                                                ? `子Safe ${ch.safeThreshold}/${ch.safeOwnersCount} (遅延 ${formatDelayLabel(ch.timelockMinDelaySec)})`
                                                : `${ch.kind} (${ch.codeSizeBytes}B)`}
                                          </div>
                                        ))}
                                      </div>
                                    </div>
                                  ) : null}
                                </div>

                                {/* Vault Tokens + Blast Native Vaults + Cast Commands */}
                                <div className="space-y-3">
                                  {c.vaultTokens.length > 0 && (
                                    <div className="space-y-1.5">
                                      <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                                        主要金庫トークン: deposits() vs balanceOf() &amp; 外部 ProxyAdmin
                                      </div>
                                      <div className="space-y-1 font-mono text-[11px]">
                                        {c.vaultTokens.map((vt) => (
                                          <div
                                            key={`${vt.l1Token}-${vt.l2Token}`}
                                            className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900"
                                          >
                                            <div className="font-semibold text-slate-900 dark:text-slate-100">
                                              {vt.sym}: L1実残高 {vt.balanceFormatted} / L1帳簿 {vt.totalDepositsAllMirrorsFormatted} ({vt.status}
                                              {vt.deficitFormatted ? ` ${vt.deficitFormatted}` : ''})
                                              {vt.l2TotalSupplyFormatted ? ` · L2総供給 ${vt.l2TotalSupplyFormatted}` : ''}
                                            </div>
                                            <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                                              L1={vt.l1Token} · L2={vt.l2Token}
                                            </div>
                                            {vt.l2BypassesL1Council && (
                                              <div className="text-[10px] text-red-600 dark:text-red-400 font-semibold mt-0.5">
                                                L2権限バイパス: {vt.l2ControlLabel} ({vt.l2ControlAddress ?? '—'})
                                              </div>
                                            )}
                                            {vt.l2Overmint && (
                                              <div className="text-[10px] text-red-600 dark:text-red-400 font-semibold mt-0.5">
                                                L2超過ミント: L2 totalSupply ({vt.l2TotalSupplyFormatted}) &gt; L1裏付け
                                              </div>
                                            )}
                                            {vt.isUpgradeableProxy ? (
                                              <div className="text-[10px] text-amber-700 dark:text-amber-400 mt-0.5">
                                                L1 Upgradeable Proxy · Admin={vt.proxyAdmin ?? '—'} · 遅延 {formatDelayLabel(vt.proxyAdminOwnerMinDelaySec)}
                                                {vt.tokenOwnerGovLabel ? ` · token.owner=${vt.tokenOwnerGovLabel}` : ''}
                                              </div>
                                            ) : (
                                              <div className="text-[10px] text-emerald-700 dark:text-emerald-400 mt-0.5">
                                                L1 非 EIP-1967 Proxy
                                                {vt.tokenOwnerGovLabel ? ` · owner=${vt.tokenOwnerGovLabel}` : ''}
                                              </div>
                                            )}
                                          </div>
                                        ))}
                                      </div>
                                    </div>
                                  )}

                                  {c.extraVaults.length > 0 && (
                                    <div className="space-y-1.5">
                                      <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                                        Blast 固有 L1 金庫（LaunchBridge / YieldManager）
                                      </div>
                                      <div className="space-y-1 font-mono text-[11px]">
                                        {c.extraVaults.map((v) => (
                                          <div
                                            key={v.address}
                                            className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900"
                                          >
                                            <div className="font-semibold text-slate-900 dark:text-slate-100">
                                              {v.label}{' '}
                                              <span className="font-normal text-slate-500">
                                                {shortenAddress(v.address, 8, 6)}
                                              </span>
                                            </div>
                                            <div className="text-slate-700 dark:text-slate-300 mt-0.5">
                                              ETH={v.ethFormatted}
                                              {v.tokens.map((t) => ` · ${t.sym}=${t.formatted}`).join('')}
                                            </div>
                                            {v.owner && (
                                              <div className="text-[10px] text-slate-500 dark:text-slate-400">
                                                owner={v.owner} ({formatGovInline(v.ownerEntity)})
                                              </div>
                                            )}
                                          </div>
                                        ))}
                                      </div>
                                    </div>
                                  )}

                                  <div className="space-y-1.5">
                                    <div className="flex items-center justify-between">
                                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-900 dark:text-slate-100">
                                        <Terminal className="w-3.5 h-3.5" />
                                        手元で直接再現できる cast コマンド（チートなし）
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleCopy(`cast-${c.chainId}`, c.castCommands.join('\n'))
                                        }
                                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                                      >
                                        {copiedKey === `cast-${c.chainId}` ? (
                                          <Check className="w-3 h-3 text-emerald-500" />
                                        ) : (
                                          <Copy className="w-3 h-3" />
                                        )}
                                        コピー
                                      </button>
                                    </div>
                                    <pre className="p-2.5 rounded border border-slate-200 dark:border-slate-800 bg-slate-950 text-slate-200 text-[10px] font-mono overflow-x-auto leading-relaxed">
                                      {c.castCommands.join('\n')}
                                    </pre>
                                  </div>
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* VIEW 3: Snapshot Diff Monitor */}
          {viewMode === 'diff' && (
            <div className="p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-slate-600 dark:text-slate-400">
                  {baseline ? (
                    <>
                      基準スナップショット: <strong className="font-mono text-slate-900 dark:text-slate-100">L1 #{baseline.l1Block.toLocaleString()}</strong> ({baseline.generatedAtIso}) → 今回:{' '}
                      <strong className="font-mono text-slate-900 dark:text-slate-100">L1 #{report.l1Block.toLocaleString()}</strong>
                    </>
                  ) : (
                    '基準スナップショットが未保存です。「今回を基準として保存」または過去の JSON ファイルを読み込むと、実装・owner・Safe構成・トークンProxy実装・ETHLockbox の変化を自動検知します。'
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleSaveBaseline}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded text-xs font-medium bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 hover:opacity-90"
                  >
                    {copiedKey === 'baseline_saved' ? (
                      <Check className="w-3.5 h-3.5 text-emerald-500" />
                    ) : (
                      <GitCompare className="w-3.5 h-3.5" />
                    )}
                    今回を基準として保存
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded text-xs font-medium border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    過去 JSON を比較読込
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="application/json,.json"
                    onChange={handleUploadBaseline}
                    className="hidden"
                  />
                </div>
              </div>

              {baseline && diffs.length === 0 && (
                <div className="p-4 rounded border border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400">
                  基準ブロック #{baseline.l1Block.toLocaleString()} と今回 #{report.l1Block.toLocaleString()} の間で、監視対象項目に差分はありません。
                </div>
              )}

              {diffs.length > 0 && (
                <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded">
                  <table className="w-full text-left border-collapse text-xs font-mono">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400">
                        <th className="py-2 px-3">重要度</th>
                        <th className="py-2 px-3">チェーン</th>
                        <th className="py-2 px-3">変化項目</th>
                        <th className="py-2 px-3">前回 (基準)</th>
                        <th className="py-2 px-3">今回</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {diffs.map((d, i) => (
                        <tr key={`${d.chainName}-${d.field}-${i}`} className={severityRowBg(d.severity)}>
                          <td className={`py-2 px-3 ${severityTextClass(d.severity)}`}>{d.severity}</td>
                          <td className="py-2 px-3 font-sans font-medium text-slate-900 dark:text-slate-100">
                            {d.chainName}
                          </td>
                          <td className="py-2 px-3 text-slate-800 dark:text-slate-200">{d.field}</td>
                          <td className="py-2 px-3 text-slate-500 dark:text-slate-400 break-all">{d.previous}</td>
                          <td className="py-2 px-3 text-slate-900 dark:text-slate-100 break-all">{d.current}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* Scope Boundary Footer (Strict Honesty) */}
          <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
            <strong>検証範囲の明示</strong>: 本パネルは指定 L1 ブロック時点でのチートなし読み取り実測のみを記録します（
            <code className="font-mono">stateOverrides</code>・<code className="font-mono">validation:false</code>
            不使用）。未検査の ERC-20 トークン、オフチェーン署名者の秘密鍵管理、未知のスマートコントラクト論理バグは別途継続監視が必要です。
          </div>
        </>
      )}
    </section>
  );
}
