import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Check,
  Copy,
  Download,
  FileUp,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { InspectionResult } from '../types/bridge';
import { shortenAddress } from '../lib/chains';
import { formatJpyCompact, formatJpyFull } from '../lib/currency';
import {
  formatCompactNumber,
  formatUsdCompact,
  formatUsdFull,
  inspectionResultToUnifiedChartData,
  parseUnifiedJsonText,
  serializeUnifiedSubsetJson,
  type UnifiedChartDataset,
  type UnifiedChartToken,
} from '../lib/unifiedChart';

interface DepositBarChartPanelProps {
  result: InspectionResult | null;
  acctAddress: string;
  usdJpyRate: number;
  externalUnifiedJson?: { text: string; seq: number } | null;
}

type SourceMode = 'live' | 'paste';
type ChartOrientation = 'horizontal' | 'vertical';
type ChartMetric = 'val' | 'amount_usd' | 'cap_units' | 'amount_ratio';
type ChartScale = 'linear' | 'log';
type ChartSortOrder = 'val_desc' | 'metric_desc' | 'val_asc' | 'raw_order';
type CountLimit = '15' | '30' | '50' | 'priced' | 'all';
type SegmentFilter = 'all' | 'has_finalize' | 'dest_acct' | 'restricted';

function getMetricValue(token: UnifiedChartToken, metric: ChartMetric): number {
  if (metric === 'val') return token.val;
  if (metric === 'amount_usd') return token.estimatedAmountUsd ?? 0;
  if (metric === 'cap_units') return token.capUnits;
  return token.amountToCapPct ?? 0;
}

function formatRatioPct(pct: number | null): string {
  if (pct === null || !Number.isFinite(pct)) return '—';
  if (pct === 0) return '0%';
  if (pct < 0.01) return `${pct.toFixed(4)}%`;
  if (pct < 1) return `${pct.toFixed(2)}%`;
  return `${pct.toFixed(pct >= 100 ? 0 : 2)}%`;
}

function formatMetricValue(token: UnifiedChartToken, metric: ChartMetric): string {
  if (metric === 'val') {
    return token.val > 0 ? formatUsdCompact(token.val) : '$0.00';
  }
  if (metric === 'amount_usd') {
    return token.estimatedAmountUsd !== null && token.estimatedAmountUsd > 0
      ? formatUsdCompact(token.estimatedAmountUsd)
      : '$0.00';
  }
  if (metric === 'cap_units') {
    return `${token.capFormatted} ${token.sym}`;
  }
  return formatRatioPct(token.amountToCapPct);
}

function computeBarRatio(
  value: number,
  maxValue: number,
  minPositiveValue: number,
  scale: ChartScale
): number {
  if (!Number.isFinite(value) || value <= 0 || maxValue <= 0) return 0;
  if (scale === 'linear') {
    return Math.max(0.012, Math.min(1, value / maxValue));
  }
  // Log10 scale with clean floor slightly below minPositiveValue
  const safeMin = Math.max(1e-6, minPositiveValue > 0 ? minPositiveValue : 1);
  const floorExp = Math.floor(Math.log10(safeMin)) - 0.5;
  const maxExp = Math.log10(Math.max(maxValue, safeMin * 10));
  const valExp = Math.log10(Math.max(value, Math.pow(10, floorExp)));
  const span = Math.max(0.5, maxExp - floorExp);
  return Math.max(0.03, Math.min(1, (valExp - floorExp) / span));
}

function buildAxisTicks(
  maxValue: number,
  minPositiveValue: number,
  scale: ChartScale,
  metric: ChartMetric
): Array<{ ratio: number; label: string }> {
  if (maxValue <= 0) return [];
  const formatTick = (v: number) => {
    if (metric === 'val' || metric === 'amount_usd') return formatUsdCompact(v);
    if (metric === 'amount_ratio') return `${v.toFixed(v >= 10 ? 0 : 1)}%`;
    return formatCompactNumber(v, 2);
  };

  if (scale === 'linear') {
    return [0, 0.25, 0.5, 0.75, 1].map((r) => ({
      ratio: r,
      label: formatTick(maxValue * r),
    }));
  }

  const safeMin = Math.max(1e-6, minPositiveValue > 0 ? minPositiveValue : 1);
  const floorExp = Math.floor(Math.log10(safeMin)) - 0.5;
  const maxExp = Math.log10(Math.max(maxValue, safeMin * 10));
  const span = Math.max(0.5, maxExp - floorExp);

  const ticks: Array<{ ratio: number; label: string }> = [];
  const startPow = Math.ceil(floorExp);
  const endPow = Math.floor(maxExp);
  const step = endPow - startPow > 5 ? 2 : 1;

  for (let p = startPow; p <= endPow; p += step) {
    const v = Math.pow(10, p);
    const ratio = Math.max(0, Math.min(1, (p - floorExp) / span));
    ticks.push({ ratio, label: formatTick(v) });
  }
  if (ticks.length === 0 || ticks[ticks.length - 1].ratio < 0.92) {
    ticks.push({ ratio: 1, label: formatTick(maxValue) });
  }
  return ticks;
}

export function DepositBarChartPanel({
  result,
  acctAddress,
  usdJpyRate,
  externalUnifiedJson,
}: DepositBarChartPanelProps) {
  const [sourceMode, setSourceMode] = useState<SourceMode>(result ? 'live' : 'paste');
  const [pastedText, setPastedText] = useState<string>('');
  const [pastedDataset, setPastedDataset] = useState<UnifiedChartDataset | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [showPasteEditor, setShowPasteEditor] = useState<boolean>(!result);

  const [orientation, setOrientation] = useState<ChartOrientation>('horizontal');
  const [metric, setMetric] = useState<ChartMetric>('val');
  const [scale, setScale] = useState<ChartScale>('linear');
  const [sortOrder, setSortOrder] = useState<ChartSortOrder>('val_desc');
  const [countLimit, setCountLimit] = useState<CountLimit>('30');
  const [segmentFilter, setSegmentFilter] = useState<SegmentFilter>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [checkedKeys, setCheckedKeys] = useState<Set<string>>(new Set());
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Switch to live automatically when a new RPC scan finishes
  useEffect(() => {
    if (result) {
      setSourceMode('live');
      setShowPasteEditor(false);
    }
  }, [result]);

  useEffect(() => {
    if (!externalUnifiedJson?.text) return;
    try {
      const parsed = parseUnifiedJsonText(externalUnifiedJson.text);
      setPastedText(externalUnifiedJson.text);
      setPastedDataset(parsed);
      setParseError(null);
      setSourceMode('paste');
      setShowPasteEditor(false);
      const topByVal = [...parsed.tokens].sort((a, b) => b.val - a.val)[0];
      setSelectedKey(topByVal?.key ?? null);
      setCheckedKeys(new Set(parsed.tokens.map((t) => t.key)));
    } catch {
      // Ignore malformed external payload
    }
  }, [externalUnifiedJson]);

  const liveDataset = useMemo(() => {
    if (!result) return null;
    return inspectionResultToUnifiedChartData(result, acctAddress);
  }, [result, acctAddress]);

  const activeDataset = useMemo(() => {
    if (sourceMode === 'live' && liveDataset) return liveDataset;
    if (sourceMode === 'paste' && pastedDataset) return pastedDataset;
    return liveDataset ?? pastedDataset;
  }, [sourceMode, liveDataset, pastedDataset]);

  const handleParseText = (raw: string) => {
    setPastedText(raw);
    if (!raw.trim()) {
      setPastedDataset(null);
      setParseError(null);
      return;
    }
    try {
      const parsed = parseUnifiedJsonText(raw);
      setPastedDataset(parsed);
      setParseError(null);
      setSourceMode('paste');
      const topByVal = [...parsed.tokens].sort((a, b) => b.val - a.val)[0];
      setSelectedKey(topByVal?.key ?? parsed.tokens[0]?.key ?? null);
    } catch (err) {
      setParseError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleFileUpload = async (file: File) => {
    const text = await file.text();
    handleParseText(text);
    setShowPasteEditor(false);
  };

  const filteredAndSortedTokens = useMemo(() => {
    if (!activeDataset) return [];
    const q = searchQuery.trim().toLowerCase();

    const filtered = activeDataset.tokens.filter((t) => {
      if (segmentFilter === 'has_finalize' && !t.hasSeparateAmount) return false;
      if (segmentFilter === 'dest_acct' && !t.isDestAcct) return false;
      if (segmentFilter === 'restricted' && t.gateStatus !== 'RESTRICTED') return false;

      if (countLimit === 'priced' && t.val <= 0) return false;

      if (q) {
        const hay = `${t.sym} ${t.key} ${t.l1} ${t.l2} ${t.dest}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const sorted = [...filtered].sort((a, b) => {
      if (sortOrder === 'val_desc') {
        if (b.val !== a.val) return b.val - a.val;
        if (b.capUnits !== a.capUnits) return b.capUnits - a.capUnits;
        return a.rank - b.rank;
      }
      if (sortOrder === 'val_asc') {
        if (a.val !== b.val) return a.val - b.val;
        return a.rank - b.rank;
      }
      if (sortOrder === 'raw_order') {
        return a.rank - b.rank;
      }
      const diff = getMetricValue(b, metric) - getMetricValue(a, metric);
      if (diff !== 0) return diff;
      if (b.val !== a.val) return b.val - a.val;
      return a.rank - b.rank;
    });

    if (countLimit === '15') return sorted.slice(0, 15);
    if (countLimit === '30') return sorted.slice(0, 30);
    if (countLimit === '50') return sorted.slice(0, 50);
    return sorted;
  }, [activeDataset, searchQuery, segmentFilter, countLimit, metric, sortOrder]);

  const chartMath = useMemo(() => {
    const values = filteredAndSortedTokens.map((t) => getMetricValue(t, metric));
    const positiveValues = values.filter((v) => v > 0);
    const maxValue = positiveValues.length > 0 ? Math.max(...positiveValues) : 0;
    const minPositiveValue = positiveValues.length > 0 ? Math.min(...positiveValues) : 0;
    const ticks = buildAxisTicks(maxValue, minPositiveValue, scale, metric);
    return { maxValue, minPositiveValue, ticks };
  }, [filteredAndSortedTokens, metric, scale]);

  const selectedToken = useMemo(() => {
    if (!activeDataset) return null;
    if (selectedKey) {
      const found =
        filteredAndSortedTokens.find((t) => t.key === selectedKey) ??
        activeDataset.tokens.find((t) => t.key === selectedKey);
      if (found) return found;
    }
    return filteredAndSortedTokens[0] ?? activeDataset.tokens[0] ?? null;
  }, [activeDataset, filteredAndSortedTokens, selectedKey]);

  const checkedTokens = useMemo(() => {
    if (!activeDataset || checkedKeys.size === 0) return [];
    return activeDataset.tokens.filter((t) => checkedKeys.has(t.key));
  }, [activeDataset, checkedKeys]);

  const checkedTotalValUsd = useMemo(
    () => checkedTokens.reduce((acc, t) => acc + (t.val > 0 ? t.val : 0), 0),
    [checkedTokens]
  );

  const toggleCheckedKey = (key: string) => {
    setCheckedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleCopyCheckedUnifiedJson = async () => {
    if (!activeDataset || checkedTokens.length === 0) return;
    const json = serializeUnifiedSubsetJson(activeDataset, checkedTokens);
    await navigator.clipboard.writeText(json);
    setCopiedId('checked-json');
    setTimeout(() => setCopiedId(null), 1800);
  };

  const handleDownloadCheckedUnifiedJson = () => {
    if (!activeDataset || checkedTokens.length === 0) return;
    const json = serializeUnifiedSubsetJson(activeDataset, checkedTokens);
    const chainSlug = activeDataset.chainName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `unified-checked-${checkedTokens.length}tokens-${chainSlug || 'l2'}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleCopyValue = async (id: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1600);
  };

  return (
    <section id="chart-section" className="space-y-4">
      {/* Section Header */}
      <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-red-600 shrink-0" />
            <span>デポジット・資産分布 棒グラフ（統一フォーマット対応）</span>
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400 tabular-nums">
            {activeDataset ? (
              <>
                {activeDataset.chainName}
                {activeDataset.chainId !== null ? ` (Chain ID ${activeDataset.chainId})` : ''}
                {activeDataset.l1Block !== null
                  ? ` · L1 Block #${activeDataset.l1Block.toLocaleString()}`
                  : ''}
                {` · ${activeDataset.tokens.length.toLocaleString()} 銘柄`}
                {` · 価格照合 ${activeDataset.pricedTokenCount.toLocaleString()} 銘柄`}
              </>
            ) : (
              'L1/L2 スキャン結果の自動描画、またはダウンロード済みの統一 JSON の貼り付け・読込で即座に棒グラフを表示します。'
            )}
          </p>
        </div>

        {/* Data Source Toggle + File Upload */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {liveDataset && (
            <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-xs">
              <button
                type="button"
                onClick={() => {
                  setSourceMode('live');
                  setShowPasteEditor(false);
                }}
                className={`px-3 py-1.5 font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  sourceMode === 'live'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                スキャン結果を表示
              </button>
              <button
                type="button"
                onClick={() => {
                  setSourceMode('paste');
                  if (!pastedDataset) setShowPasteEditor(true);
                }}
                className={`px-3 py-1.5 font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  sourceMode === 'paste'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                統一JSON読込
              </button>
            </div>
          )}

          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json,.txt"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) {
                void handleFileUpload(file);
              }
              e.target.value = '';
            }}
          />

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            <FileUp className="w-3.5 h-3.5" />
            <span>JSONファイルを開く</span>
          </button>

          <button
            type="button"
            onClick={() => setShowPasteEditor((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            <span>{showPasteEditor ? 'JSON入力欄を閉じる' : 'JSONを貼り付けて表示'}</span>
          </button>
        </div>
      </div>

      {/* JSON Paste / Drop Area */}
      {(showPasteEditor || (!activeDataset && !result)) && (
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const file = e.dataTransfer.files?.[0];
            if (file) void handleFileUpload(file);
          }}
          className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-3"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
            <div className="space-y-0.5">
              <div className="font-semibold text-slate-900 dark:text-slate-100">
                統一フォーマット JSON 貼り付け / ドラッグ＆ドロップ
              </div>
              <div className="text-slate-500 dark:text-slate-400">
                <code className="font-mono">{'{ "addresses": {...}, "tokens": [...] }'}</code> または{' '}
                <code className="font-mono">{'[{"key":...,"cap":...,"val":...}]'}</code> に対応（巨大な整数も桁落ちせず正確に読込）。
              </div>
            </div>
            {pastedText && (
              <button
                type="button"
                onClick={() => {
                  setPastedText('');
                  setPastedDataset(null);
                  setParseError(null);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium border border-slate-200 dark:border-slate-800 rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>クリア</span>
              </button>
            )}
          </div>

          <textarea
            value={pastedText}
            onChange={(e) => handleParseText(e.target.value)}
            rows={5}
            spellCheck={false}
            placeholder={`ここに統一JSONをそのまま貼り付けてください...\n例: {\n  "chainId": 10,\n  "chainName": "OP Mainnet",\n  "addresses": { "L2_CDM": "0x...", ... },\n  "tokens": [ { "key": "0xdAC17F95#1", "sym": "USDT", "cap": 181347121245899, "val": 181144012.47, ... } ]\n}`}
            className="w-full px-3.5 py-2.5 text-xs font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-slate-400 dark:focus:border-slate-600"
          />

          {parseError && (
            <div className="text-xs text-red-600 dark:text-red-400 font-mono">
              {parseError}
            </div>
          )}

          {pastedDataset && !parseError && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-700 dark:text-emerald-400 font-mono tabular-nums">
              <span>
                読込完了: {pastedDataset.chainName} · {pastedDataset.tokens.length} 銘柄 · 合計{' '}
                {formatUsdFull(pastedDataset.totalValUsd)}
              </span>
              {showPasteEditor && (
                <button
                  type="button"
                  onClick={() => setShowPasteEditor(false)}
                  className="text-slate-600 dark:text-slate-300 underline hover:opacity-80"
                >
                  入力欄を折りたたむ
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Active Chart Workspace */}
      {activeDataset && (
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
          {/* 4-Column Summary KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800 border-b border-slate-200 dark:border-slate-800">
            <div className="p-4 space-y-1">
              <div className="text-xs text-slate-500 dark:text-slate-400">
                集計評価額合計 (Σ val)
              </div>
              <div className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {formatUsdFull(activeDataset.totalValUsd)}
              </div>
              <div className="text-[11px] font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                {formatJpyCompact(activeDataset.totalValUsd, usdJpyRate)} ({formatJpyFull(activeDataset.totalValUsd, usdJpyRate)})
              </div>
            </div>

            <div className="p-4 space-y-1">
              <div className="text-xs text-slate-500 dark:text-slate-400">
                上位10銘柄 集中度
              </div>
              <div className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {activeDataset.top10SharePct !== null
                  ? `${activeDataset.top10SharePct.toFixed(1)}%`
                  : '—'}
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                Top 10 計 {formatUsdCompact(activeDataset.top10ValUsd)} · {formatJpyCompact(activeDataset.top10ValUsd, usdJpyRate)}
              </div>
            </div>

            <div className="p-4 space-y-1">
              <div className="text-xs text-slate-500 dark:text-slate-400">
                トークン数 (USD評価あり / 全体)
              </div>
              <div className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {activeDataset.pricedTokenCount.toLocaleString()}{' '}
                <span className="text-sm font-normal text-slate-400">
                  / {activeDataset.tokens.length.toLocaleString()}
                </span>
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                価格未照合 {activeDataset.unpricedTokenCount.toLocaleString()} 銘柄
              </div>
            </div>

            <div className="p-4 space-y-1">
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Finalize実績あり / dest = ACCT
              </div>
              <div className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {activeDataset.separateAmountCount.toLocaleString()}{' '}
                <span className="text-sm font-normal text-slate-400">
                  / {activeDataset.acctDestCount.toLocaleString()} ACCT
                </span>
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                amount &lt; cap で直近出金額を検出
              </div>
            </div>
          </div>

          {/* Unified Contract Constants Strip (when addresses present) */}
          {activeDataset.addresses && (
            <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
              {(
                [
                  ['L1_SB', activeDataset.addresses.L1_SB],
                  ['L1_CDM', activeDataset.addresses.L1_CDM],
                  ['PORTAL', activeDataset.addresses.PORTAL],
                  ['L2_SB', activeDataset.addresses.L2_SB],
                  ['L2_CDM', activeDataset.addresses.L2_CDM],
                  ['L2MP', activeDataset.addresses.L2MP],
                  ['ETH_LOCKBOX', activeDataset.addresses.ETH_LOCKBOX],
                  ['ACCT', activeDataset.addresses.ACCT],
                ] as const
              )
                .filter(([, addr]) => Boolean(addr))
                .map(([label, addr]) => (
                  <button
                    key={label}
                    type="button"
                    onClick={() => handleCopyValue(`addr-${label}`, addr!)}
                    className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100 transition-colors"
                    title={`${label}: ${addr} (クリックでコピー)`}
                  >
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      {label}:
                    </span>
                    <span>{shortenAddress(addr, 6, 4)}</span>
                    {copiedId === `addr-${label}` && (
                      <Check className="w-3 h-3 text-emerald-500" />
                    )}
                  </button>
                ))}
            </div>
          )}

          {/* Chart Toolbar Controls */}
          <div className="p-4 border-b border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
              {/* Metric Switcher */}
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg">
                  {(
                    [
                      { id: 'val', label: 'USD 評価額 (val)' },
                      { id: 'amount_usd', label: 'Finalize想定USD (amount)' },
                      { id: 'cap_units', label: 'cap 数量 (トークン単位)' },
                      { id: 'amount_ratio', label: 'amount / cap 比率 (%)' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setMetric(opt.id)}
                      className={`px-3 py-1.5 font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        metric === opt.id
                          ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                {/* Scale Switcher */}
                <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg">
                  {(
                    [
                      { id: 'linear', label: '線形 (Linear)' },
                      { id: 'log', label: '対数 (Log)' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setScale(opt.id)}
                      className={`px-2.5 py-1.5 font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        scale === opt.id
                          ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                {/* Orientation Switcher */}
                <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg">
                  {(
                    [
                      { id: 'horizontal', label: '横棒グラフ' },
                      { id: 'vertical', label: '縦棒グラフ' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setOrientation(opt.id)}
                      className={`px-2.5 py-1.5 font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        orientation === opt.id
                          ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Search Input */}
              <div className="relative w-full xl:w-64 shrink-0">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="シンボル・L1/L2・dest検索..."
                  className="w-full pl-8 pr-8 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-slate-400"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                    aria-label="検索クリア"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            {/* Second Row: Top N Limit + Attribute Filter + Color Legend */}
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg">
                  {(
                    [
                      { id: '15', label: '上位15' },
                      { id: '30', label: '上位30' },
                      { id: '50', label: '上位50' },
                      { id: 'priced', label: 'USD > 0 全件' },
                      { id: 'all', label: '全件' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setCountLimit(opt.id)}
                      className={`px-2.5 py-1 font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        countLimit === opt.id
                          ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg">
                  {(
                    [
                      { id: 'val_desc', label: 'USD評価額 降順' },
                      { id: 'metric_desc', label: '選択指標 降順' },
                      { id: 'val_asc', label: 'USD評価額 昇順' },
                      { id: 'raw_order', label: '元JSON順' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setSortOrder(opt.id)}
                      className={`px-2.5 py-1 font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        sortOrder === opt.id
                          ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg">
                  {(
                    [
                      { id: 'all', label: 'すべて' },
                      { id: 'has_finalize', label: 'Finalize履歴あり' },
                      { id: 'dest_acct', label: 'dest = ACCT' },
                      ...(activeDataset.sourceKind === 'live_scan'
                        ? [{ id: 'restricted', label: '制限ペアのみ' } as const]
                        : []),
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setSegmentFilter(opt.id)}
                      className={`px-2.5 py-1 font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        segmentFilter === opt.id
                          ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Clean Color Legend (square swatches + unboxed text) */}
              <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-600 dark:text-slate-400">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 bg-red-600 inline-block rounded-[2px]" />
                  <span>選択中</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 bg-emerald-600 dark:bg-emerald-500 inline-block rounded-[2px]" />
                  <span>Finalize金額あり (amount &lt; cap)</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 bg-slate-700 dark:bg-slate-300 inline-block rounded-[2px]" />
                  <span>全額 cap 基準 (dest = ACCT 等)</span>
                </span>
                {activeDataset.sourceKind === 'live_scan' && (
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 bg-amber-500 inline-block rounded-[2px]" />
                    <span>制限判定 (RESTRICTED)</span>
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Checked Subset Unified JSON Export Strip */}
          <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-slate-700 dark:text-slate-300">
                任意チェック出力:
              </span>
              <button
                type="button"
                onClick={() =>
                  setCheckedKeys((prev) => {
                    const next = new Set(prev);
                    filteredAndSortedTokens.forEach((t) => next.add(t.key));
                    return next;
                  })
                }
                className="px-2 py-1 text-[11px] font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 whitespace-nowrap"
              >
                表示中をチェック
              </button>
              <button
                type="button"
                onClick={() =>
                  setCheckedKeys(
                    new Set(
                      [...activeDataset.tokens]
                        .sort((a, b) => b.val - a.val)
                        .slice(0, 10)
                        .map((t) => t.key)
                    )
                  )
                }
                className="px-2 py-1 text-[11px] font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 whitespace-nowrap"
              >
                USD上位10をチェック
              </button>
              {checkedKeys.size > 0 && (
                <button
                  type="button"
                  onClick={() => setCheckedKeys(new Set())}
                  className="px-2 py-1 text-[11px] font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400 whitespace-nowrap"
                >
                  チェック解除
                </button>
              )}
              <span className="font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-400">
                選択 {checkedTokens.length} 銘柄 · {formatUsdCompact(checkedTotalValUsd)} (
                {formatJpyCompact(checkedTotalValUsd, usdJpyRate)})
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={checkedTokens.length === 0}
                onClick={handleCopyCheckedUnifiedJson}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
              >
                {copiedId === 'checked-json' ? (
                  <>
                    <Check className="w-3 h-3 text-emerald-500" />
                    <span>統一JSONコピー済</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    <span>チェック分を統一JSONコピー</span>
                  </>
                )}
              </button>

              <button
                type="button"
                disabled={checkedTokens.length === 0}
                onClick={handleDownloadCheckedUnifiedJson}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold bg-red-600 hover:bg-red-700 text-white rounded-md disabled:opacity-40 whitespace-nowrap"
              >
                <Download className="w-3 h-3" />
                <span>チェック分をJSON保存</span>
              </button>
            </div>
          </div>

          {/* Chart Plot Area */}
          {filteredAndSortedTokens.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500 dark:text-slate-400">
              条件に一致するトークンが見つかりませんでした。フィルタまたは検索条件を変更してください。
            </div>
          ) : orientation === 'horizontal' ? (
            <div className="p-4 sm:p-5 space-y-2">
              {/* Top Axis Scale Reference */}
              {chartMath.ticks.length > 0 && (
                <div className="grid grid-cols-[24px_136px_1fr_150px] sm:grid-cols-[24px_186px_1fr_205px] items-center gap-3 pb-1 text-[10px] font-mono tabular-nums text-slate-400">
                  <div className="text-center">✓</div>
                  <div>ランク / トークン</div>
                  <div className="relative h-4 border-b border-slate-200 dark:border-slate-800">
                    {chartMath.ticks.map((tick, idx) => (
                      <span
                        key={idx}
                        className="absolute bottom-0.5 -translate-x-1/2 whitespace-nowrap"
                        style={{
                          left: `${Math.min(97, Math.max(3, tick.ratio * 100))}%`,
                        }}
                      >
                        {tick.label}
                      </span>
                    ))}
                  </div>
                  <div className="text-right">
                    {metric === 'val'
                      ? 'USD / 日本円換算 · 構成比'
                      : metric === 'amount_usd'
                        ? '想定USD / amount比率'
                        : metric === 'cap_units'
                          ? 'cap 数量 / USD'
                          : 'amount / cap 比率'}
                  </div>
                </div>
              )}

              {/* Horizontal Bars */}
              <div className="divide-y divide-slate-100 dark:divide-slate-800/70 max-h-[640px] overflow-y-auto pr-1">
                {filteredAndSortedTokens.map((token, idx) => {
                  const rawMetric = getMetricValue(token, metric);
                  const ratio = computeBarRatio(
                    rawMetric,
                    chartMath.maxValue,
                    chartMath.minPositiveValue,
                    scale
                  );
                  const sharePct =
                    activeDataset.totalValUsd > 0 && token.val > 0
                      ? (token.val / activeDataset.totalValUsd) * 100
                      : null;
                  const isSelected = selectedToken?.key === token.key;
                  const isChecked = checkedKeys.has(token.key);

                  const barColorClass = isSelected
                    ? 'bg-red-600'
                    : token.gateStatus === 'RESTRICTED'
                      ? 'bg-amber-500'
                      : token.hasSeparateAmount
                        ? 'bg-emerald-600 dark:bg-emerald-500'
                        : 'bg-slate-700 dark:bg-slate-300';

                  return (
                    <div
                      key={`${token.key}-${idx}`}
                      className={`w-full grid grid-cols-[24px_136px_1fr_150px] sm:grid-cols-[24px_186px_1fr_205px] items-center gap-3 py-2 px-1 rounded-md transition-colors ${
                        isSelected
                          ? 'bg-slate-100/90 dark:bg-slate-800/70'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <div className="flex items-center justify-center">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleCheckedKey(token.key)}
                          aria-label={`${token.sym} を選択`}
                          className="w-3.5 h-3.5 rounded border-slate-300 dark:border-slate-700 accent-red-600 cursor-pointer"
                        />
                      </div>

                      <button
                        type="button"
                        onClick={() => setSelectedKey(token.key)}
                        onMouseEnter={() => setSelectedKey(token.key)}
                        className="contents text-left"
                      >
                        {/* Token Identity Column */}
                        <div className="min-w-0">
                          <div className="flex items-baseline gap-1.5">
                            <span className="text-[11px] font-mono tabular-nums text-slate-400 w-7 shrink-0">
                              #{idx + 1}
                            </span>
                            <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                              {token.sym}
                            </span>
                          </div>
                          <div className="pl-8 text-[10px] font-mono text-slate-400 truncate">
                            {token.key}
                            {token.gateStatus === 'RESTRICTED'
                              ? ' · 制限'
                              : token.hasSeparateAmount
                                ? ' · Finalize有'
                                : token.isDestAcct
                                  ? ' · ACCT'
                                  : ''}
                          </div>
                        </div>

                        {/* Horizontal Bar Track */}
                        <div className="relative h-6 bg-slate-100 dark:bg-slate-950 rounded-sm overflow-hidden flex items-center">
                          {/* Subtle tick gridlines */}
                          {chartMath.ticks.map((tick, tIdx) => (
                            <span
                              key={tIdx}
                              aria-hidden="true"
                              className="absolute inset-y-0 w-px bg-slate-200/70 dark:bg-slate-800/80 pointer-events-none"
                              style={{ left: `${tick.ratio * 100}%` }}
                            />
                          ))}

                          {rawMetric > 0 && (
                            <div
                              className={`relative h-4 rounded-r-[3px] transition-all duration-150 ${barColorClass}`}
                              style={{ width: `${(ratio * 100).toFixed(2)}%` }}
                            />
                          )}
                        </div>

                        {/* Value, JPY & Share Column */}
                        <div className="text-right font-mono tabular-nums shrink-0">
                          <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {formatMetricValue(token, metric)}
                          </div>
                          <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                            {metric === 'val'
                              ? token.val > 0
                                ? `${formatJpyCompact(token.val, usdJpyRate)} · ${
                                    sharePct !== null
                                      ? `${sharePct.toFixed(sharePct >= 1 ? 1 : 2)}%`
                                      : ''
                                  }`
                                : '未照合'
                              : metric === 'amount_usd'
                                ? token.estimatedAmountUsd && token.estimatedAmountUsd > 0
                                  ? `${formatJpyCompact(token.estimatedAmountUsd, usdJpyRate)} · ${formatRatioPct(token.amountToCapPct)}`
                                  : token.amountToCapPct !== null
                                    ? `cap比 ${formatRatioPct(token.amountToCapPct)}`
                                    : '—'
                                : token.val > 0
                                  ? `${formatUsdCompact(token.val)} (${formatJpyCompact(token.val, usdJpyRate)})`
                                  : `dec ${token.dec}`}
                          </div>
                        </div>
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            /* Vertical Column Bar Chart */
            <div className="p-4 sm:p-5 space-y-3">
              <div className="overflow-x-auto pb-2">
                <div
                  className="relative min-w-[640px]"
                  style={{
                    width:
                      filteredAndSortedTokens.length > 24
                        ? `${filteredAndSortedTokens.length * 42}px`
                        : '100%',
                  }}
                >
                  <div className="flex gap-3">
                    {/* Y-Axis Labels */}
                    <div className="w-20 shrink-0 relative h-72 text-[10px] font-mono tabular-nums text-slate-400">
                      {chartMath.ticks.map((tick, idx) => (
                        <div
                          key={idx}
                          className="absolute right-1 translate-y-1/2 whitespace-nowrap"
                          style={{ bottom: `${tick.ratio * 100}%` }}
                        >
                          {tick.label}
                        </div>
                      ))}
                    </div>

                    {/* Plot Canvas */}
                    <div className="flex-1 relative h-72 border-l border-b border-slate-200 dark:border-slate-800">
                      {/* Horizontal Gridlines */}
                      {chartMath.ticks.map((tick, idx) => (
                        <div
                          key={idx}
                          aria-hidden="true"
                          className="absolute inset-x-0 border-t border-dashed border-slate-200/80 dark:border-slate-800/80 pointer-events-none"
                          style={{ bottom: `${tick.ratio * 100}%` }}
                        />
                      ))}

                      {/* Vertical Bars */}
                      <div className="absolute inset-0 flex items-end gap-1.5 px-2 pt-4">
                        {filteredAndSortedTokens.map((token, idx) => {
                          const rawMetric = getMetricValue(token, metric);
                          const ratio = computeBarRatio(
                            rawMetric,
                            chartMath.maxValue,
                            chartMath.minPositiveValue,
                            scale
                          );
                          const isSelected = selectedToken?.key === token.key;

                          const barColorClass = isSelected
                            ? 'bg-red-600'
                            : token.gateStatus === 'RESTRICTED'
                              ? 'bg-amber-500'
                              : token.hasSeparateAmount
                                ? 'bg-emerald-600 dark:bg-emerald-500'
                                : 'bg-slate-700 dark:bg-slate-300';

                          return (
                            <button
                              key={`${token.key}-${idx}`}
                              type="button"
                              onClick={() => setSelectedKey(token.key)}
                              onMouseEnter={() => setSelectedKey(token.key)}
                              className="group relative flex-1 min-w-[26px] h-full flex flex-col justify-end items-center focus:outline-none"
                              title={`#${idx + 1} ${token.sym}: ${formatMetricValue(token, metric)}`}
                            >
                              {ratio >= 0.14 && (
                                <span className="mb-1 text-[9px] font-mono tabular-nums text-slate-500 dark:text-slate-400 truncate max-w-full">
                                  {metric === 'val'
                                    ? formatUsdCompact(token.val)
                                    : metric === 'amount_usd'
                                      ? formatUsdCompact(token.estimatedAmountUsd ?? 0)
                                      : metric === 'amount_ratio'
                                        ? `${(token.amountToCapPct ?? 0).toFixed(0)}%`
                                        : token.capFormatted}
                                </span>
                              )}
                              <div
                                className={`w-full max-w-[34px] rounded-t-[3px] transition-all duration-150 group-hover:opacity-85 ${barColorClass}`}
                                style={{
                                  height: rawMetric > 0 ? `${(ratio * 100).toFixed(2)}%` : '2px',
                                }}
                              />
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  {/* X-Axis Labels */}
                  <div className="flex gap-3 mt-1.5">
                    <div className="w-20 shrink-0 text-[10px] font-mono text-slate-400 text-right pr-1">
                      銘柄
                    </div>
                    <div className="flex-1 flex gap-1.5 px-2">
                      {filteredAndSortedTokens.map((token, idx) => {
                        const isSelected = selectedToken?.key === token.key;
                        return (
                          <button
                            key={`${token.key}-lbl-${idx}`}
                            type="button"
                            onClick={() => setSelectedKey(token.key)}
                            className={`flex-1 min-w-[26px] text-center truncate text-[10px] font-mono ${
                              isSelected
                                ? 'font-bold text-red-600 dark:text-red-400'
                                : 'text-slate-600 dark:text-slate-400'
                            }`}
                          >
                            {token.sym}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Interactive Selected Bar Detail Strip */}
          {selectedToken && (
            <div className="border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 p-4">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                    <span className="font-bold text-sm text-slate-900 dark:text-slate-100">
                      {selectedToken.sym}
                    </span>
                    <span className="font-mono text-slate-500 dark:text-slate-400">
                      {selectedToken.key} · dec {selectedToken.dec}
                    </span>
                    {selectedToken.gateStatus && (
                      <span
                        className={`font-mono font-semibold ${
                          selectedToken.gateStatus === 'OPEN'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-amber-700 dark:text-amber-400'
                        }`}
                      >
                        Gate: {selectedToken.gateStatus}
                      </span>
                    )}
                    <span className="font-mono text-slate-500 dark:text-slate-400">
                      {selectedToken.isDestAcct ? 'dest = ACCT' : 'dest = 実Finalize受取先'}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-mono text-slate-600 dark:text-slate-400">
                    <button
                      type="button"
                      onClick={() => handleCopyValue('sel-l1', selectedToken.l1)}
                      className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100"
                    >
                      <span>L1: {shortenAddress(selectedToken.l1, 8, 6)}</span>
                      {copiedId === 'sel-l1' ? (
                        <Check className="w-3 h-3 text-emerald-500" />
                      ) : (
                        <Copy className="w-3 h-3 opacity-60" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleCopyValue('sel-l2', selectedToken.l2)}
                      className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100"
                    >
                      <span>L2: {shortenAddress(selectedToken.l2, 8, 6)}</span>
                      {copiedId === 'sel-l2' ? (
                        <Check className="w-3 h-3 text-emerald-500" />
                      ) : (
                        <Copy className="w-3 h-3 opacity-60" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleCopyValue('sel-dest', selectedToken.dest)}
                      className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100"
                    >
                      <span>dest: {shortenAddress(selectedToken.dest, 8, 6)}</span>
                      {copiedId === 'sel-dest' ? (
                        <Check className="w-3 h-3 text-emerald-500" />
                      ) : (
                        <Copy className="w-3 h-3 opacity-60" />
                      )}
                    </button>
                  </div>
                </div>

                {/* Exact Numeric Readouts */}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 text-xs font-mono tabular-nums shrink-0">
                  <div>
                    <div className="text-[10px] text-slate-500 dark:text-slate-400">
                      val (USD 評価額 / 日本円換算)
                    </div>
                    <div className="font-bold text-slate-900 dark:text-slate-100">
                      {formatUsdFull(selectedToken.val)}
                    </div>
                    <div className="text-[10px] text-emerald-700 dark:text-emerald-400">
                      {selectedToken.val > 0
                        ? `${formatJpyCompact(selectedToken.val, usdJpyRate)} (${formatJpyFull(selectedToken.val, usdJpyRate)})`
                        : '—'}
                    </div>
                    <div className="text-[10px] text-slate-500 dark:text-slate-400">
                      全体比{' '}
                      {activeDataset.totalValUsd > 0
                        ? `${((selectedToken.val / activeDataset.totalValUsd) * 100).toFixed(2)}%`
                        : '—'}
                    </div>
                  </div>

                  <div>
                    <div className="text-[10px] text-slate-500 dark:text-slate-400">
                      cap (L1SB 台帳残高)
                    </div>
                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                      {selectedToken.capFormatted} {selectedToken.sym}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleCopyValue('sel-cap', selectedToken.capRaw)}
                      className="text-[10px] text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 truncate max-w-[160px] block text-left"
                      title={`raw uint256: ${selectedToken.capRaw} (クリックでコピー)`}
                    >
                      {copiedId === 'sel-cap' ? 'rawコピー済' : `raw: ${selectedToken.capRaw}`}
                    </button>
                  </div>

                  <div>
                    <div className="text-[10px] text-slate-500 dark:text-slate-400">
                      amount (Finalize / 額)
                    </div>
                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                      {selectedToken.amountFormatted} {selectedToken.sym}
                    </div>
                    <div className="text-[10px] text-slate-500 dark:text-slate-400">
                      cap比 {formatRatioPct(selectedToken.amountToCapPct)}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
