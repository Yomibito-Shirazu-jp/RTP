import { useMemo, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  Check,
  Copy,
  Download,
  Layers,
  Loader2,
  Search,
} from 'lucide-react';
import type { InspectionResult, ProxyMode } from '../types/bridge';
import { shortenAddress } from '../lib/chains';
import { formatJpyCompact, formatJpyFull } from '../lib/currency';
import {
  inspectL2TokenDirectoryUnified,
  serializeUnifiedDirectoryJson,
  type L2TokenDirectoryCapSource,
  type L2TokenDirectoryItem,
  type L2TokenDirectoryResult,
} from '../lib/inspector';
import { formatCompactNumber, formatUsdCompact, formatUsdFull } from '../lib/unifiedChart';

interface L2TokenDirectoryPanelProps {
  l1RpcUrl: string;
  l2RpcUrl: string;
  l1SbOverride: string;
  proxyMode: ProxyMode;
  acctAddress: string;
  usdJpyRate: number;
  result: InspectionResult | null;
  onSendJsonToChart?: (unifiedJson: string) => void;
}

type DirectoryFilterTab = 'all' | 'pairs_only' | 'l2_native_only';

function itemUid(item: L2TokenDirectoryItem): string {
  return `${item.l1.toLowerCase()}:${item.l2.toLowerCase()}`;
}

export function L2TokenDirectoryPanel({
  l1RpcUrl,
  l2RpcUrl,
  l1SbOverride,
  proxyMode,
  acctAddress,
  usdJpyRate,
  result,
  onSendJsonToChart,
}: L2TokenDirectoryPanelProps) {
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [dirResult, setDirResult] = useState<L2TokenDirectoryResult | null>(null);

  const [filterTab, setFilterTab] = useState<DirectoryFilterTab>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [capSource, setCapSource] = useState<L2TokenDirectoryCapSource>('l1sb_or_l2_supply');
  const [includeAddressesHeader, setIncludeAddressesHeader] = useState<boolean>(true);
  const [sequentialOrd, setSequentialOrd] = useState<boolean>(false);

  const [selectedUids, setSelectedUids] = useState<Set<string>>(new Set());
  const [copiedJson, setCopiedJson] = useState<boolean>(false);
  const [copiedSelected, setCopiedSelected] = useState<boolean>(false);
  const [showFullJson, setShowFullJson] = useState<boolean>(false);

  const handleFetchDirectory = async () => {
    if (isLoading) return;
    setError(null);
    setIsLoading(true);
    try {
      const res = await inspectL2TokenDirectoryUnified({
        l1RpcUrl,
        l2RpcUrl,
        l1SbOverride,
        proxyMode,
        acctAddress,
        existingResult: result,
        capSource,
        includeAddressesHeader,
        sequentialOrd,
      });
      setDirResult(res);
      setSelectedUids(new Set());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsLoading(false);
    }
  };

  const filteredTokens = useMemo(() => {
    if (!dirResult) return [];
    const q = searchQuery.trim().toLowerCase();
    const list = dirResult.tokens.filter((t) => {
      if (filterTab === 'pairs_only' && !t.hasL1Pair) return false;
      if (filterTab === 'l2_native_only' && t.hasL1Pair) return false;
      if (q) {
        return (
          t.sym.toLowerCase().includes(q) ||
          t.l2Name.toLowerCase().includes(q) ||
          (t.l1Symbol?.toLowerCase().includes(q) ?? false) ||
          t.l1.toLowerCase().includes(q) ||
          t.l2.toLowerCase().includes(q)
        );
      }
      return true;
    });
    const getUsd = (t: L2TokenDirectoryItem) =>
      capSource === 'l1sb_only'
        ? (t.l1SbDepositsUsd ?? 0)
        : capSource === 'l2_supply'
          ? (t.l2TotalSupplyUsd ?? 0)
          : t.l1SbDepositsRaw !== '0'
            ? (t.l1SbDepositsUsd ?? 0)
            : (t.l2TotalSupplyUsd ?? 0);
    return [...list].sort((a, b) => getUsd(b) - getUsd(a));
  }, [dirResult, filterTab, searchQuery, capSource]);

  const activeUnifiedJson = useMemo(() => {
    if (!dirResult) return '';
    return serializeUnifiedDirectoryJson(dirResult, filteredTokens, {
      includeAddressesHeader,
      sequentialOrd,
      capSource,
    });
  }, [dirResult, filteredTokens, includeAddressesHeader, sequentialOrd, capSource]);

  const selectedItems = useMemo(() => {
    if (!dirResult || selectedUids.size === 0) return [];
    return dirResult.tokens.filter((t) => selectedUids.has(itemUid(t)));
  }, [dirResult, selectedUids]);

  const selectedUnifiedJson = useMemo(() => {
    if (!dirResult || selectedItems.length === 0) return '';
    return serializeUnifiedDirectoryJson(dirResult, selectedItems, {
      includeAddressesHeader,
      sequentialOrd,
      capSource,
    });
  }, [dirResult, selectedItems, includeAddressesHeader, sequentialOrd, capSource]);

  const filteredTotals = useMemo(() => {
    let usd = 0;
    let pairs = 0;
    let priced = 0;
    for (const t of filteredTokens) {
      const val =
        capSource === 'l1sb_only'
          ? (t.l1SbDepositsUsd ?? 0)
          : capSource === 'l2_supply'
            ? (t.l2TotalSupplyUsd ?? 0)
            : t.l1SbDepositsRaw !== '0'
              ? (t.l1SbDepositsUsd ?? 0)
              : (t.l2TotalSupplyUsd ?? 0);
      if (val > 0) usd += val;
      if (t.hasL1Pair) pairs++;
      if (t.priceUsd !== null) priced++;
    }
    return { usd, pairs, priced, count: filteredTokens.length };
  }, [filteredTokens, capSource]);

  const jsonPreview = useMemo(() => {
    if (!activeUnifiedJson) return { text: '', lines: 0, truncated: false };
    const lines = activeUnifiedJson.split('\n');
    const maxLines = 180;
    const truncated = !showFullJson && lines.length > maxLines;
    return {
      text: truncated ? lines.slice(0, maxLines).join('\n') : activeUnifiedJson,
      lines: lines.length,
      truncated,
    };
  }, [activeUnifiedJson, showFullJson]);

  const toggleItem = (item: L2TokenDirectoryItem) => {
    const id = itemUid(item);
    setSelectedUids((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleCopyUnified = async () => {
    if (!activeUnifiedJson) return;
    await navigator.clipboard.writeText(activeUnifiedJson);
    setCopiedJson(true);
    setTimeout(() => setCopiedJson(false), 1800);
  };

  const handleDownloadUnified = () => {
    if (!dirResult || !activeUnifiedJson) return;
    const chainSlug = dirResult.chainName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    const suffix =
      filterTab === 'pairs_only'
        ? '-pairs'
        : filterTab === 'l2_native_only'
          ? '-l2native'
          : '-l2tokens-pairs';
    const blob = new Blob([activeUnifiedJson], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `unified${suffix}-${chainSlug || 'l2'}-chain${dirResult.chainId}-block${dirResult.l1Block}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleCopySelected = async () => {
    if (!selectedUnifiedJson) return;
    await navigator.clipboard.writeText(selectedUnifiedJson);
    setCopiedSelected(true);
    setTimeout(() => setCopiedSelected(false), 1800);
  };

  const handleDownloadSelected = () => {
    if (!dirResult || !selectedUnifiedJson) return;
    const chainSlug = dirResult.chainName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    const blob = new Blob([selectedUnifiedJson], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `unified-selected-${chainSlug || 'l2'}-chain${dirResult.chainId}-block${dirResult.l1Block}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <section id="l2-directory-section" className="space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            L2 トークン一覧 &amp; L1↔L2 トークンペア → 統一フォーマット JSON 出力
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            選択中チェーン（Blast 含む）の L2 エコシステム全トークン・Predeploy（USDB / WETH 等）・L1↔L2 ペア（<code className="font-mono">remoteToken()</code> / Token List / L1SB 検出分）をオンチェーン照会し、USD評価額降順・日本円換算付きの統一 JSON フォーマットで出力します。
          </p>
        </div>

        <button
          type="button"
          onClick={handleFetchDirectory}
          disabled={isLoading}
          className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold bg-red-600 hover:bg-red-700 text-white rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
        >
          {isLoading ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>L2トークン一覧 &amp; ペア取得中...</span>
            </>
          ) : (
            <>
              <Layers className="w-3.5 h-3.5" />
              <span>L2トークン一覧 &amp; ペアを取得</span>
            </>
          )}
        </button>
      </div>

      {error && (
        <div className="border border-red-300 dark:border-red-900/70 rounded-lg bg-red-50/70 dark:bg-red-950/30 p-3 flex items-start gap-2 text-xs text-red-700 dark:text-red-300">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span className="font-mono break-all">{error}</span>
        </div>
      )}

      {dirResult && (
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
          {/* Header Meta & Actions */}
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="space-y-0.5 text-xs">
              <div className="font-semibold text-slate-900 dark:text-slate-100 font-mono tabular-nums">
                {dirResult.chainName} (Chain ID {dirResult.chainId}) · L1 #{dirResult.l1Block.toLocaleString()} / L2 #{dirResult.l2Block.toLocaleString()} · {filteredTotals.count} 件表示（ペア {filteredTotals.pairs} / 価格付 {filteredTotals.priced}）· {(dirResult.durationMs / 1000).toFixed(2)}s
              </div>
              <div className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                表示分 合計 USD: <strong className="text-slate-900 dark:text-slate-100">{formatUsdFull(filteredTotals.usd)}</strong>{' '}
                · 日本円換算:{' '}
                <strong className="text-emerald-700 dark:text-emerald-400">
                  {formatJpyCompact(filteredTotals.usd, usdJpyRate)}
                </strong>{' '}
                ({formatJpyFull(filteredTotals.usd, usdJpyRate)})
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {onSendJsonToChart && (
                <button
                  type="button"
                  onClick={() => onSendJsonToChart(activeUnifiedJson)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                >
                  <BarChart3 className="w-3.5 h-3.5 text-red-600" />
                  <span>棒グラフで表示</span>
                </button>
              )}

              <button
                type="button"
                onClick={handleCopyUnified}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
              >
                {copiedJson ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                    <span>統一JSONコピー済</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>統一JSONをコピー</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={handleDownloadUnified}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold bg-red-600 hover:bg-red-700 text-white rounded-lg transition-colors whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>統一JSONを保存</span>
              </button>
            </div>
          </div>

          {/* Filter, CapSource, Format Options & Search Strip */}
          <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden bg-white dark:bg-slate-900">
                {(
                  [
                    { id: 'all', label: `すべて (${dirResult.stats.totalCount})` },
                    { id: 'pairs_only', label: `L1↔L2 ペアのみ (${dirResult.stats.pairCount})` },
                    { id: 'l2_native_only', label: `L2ネイティブのみ (${dirResult.stats.l2OnlyCount})` },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setFilterTab(tab.id)}
                    className={`px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                      filterTab === tab.id
                        ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                        : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <select
                value={capSource}
                onChange={(e) => setCapSource(e.target.value as L2TokenDirectoryCapSource)}
                aria-label="cap/amount 算出元"
                className="px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md text-slate-900 dark:text-slate-100 focus:outline-none"
              >
                <option value="l1sb_or_l2_supply">cap: L1SB預託 → 無ければ L2総供給</option>
                <option value="l2_supply">cap: L2総供給 (totalSupply) 統一</option>
                <option value="l1sb_only">cap: L1SB預託 (deposits) のみ</option>
              </select>

              <button
                type="button"
                onClick={() => setIncludeAddressesHeader((v) => !v)}
                className={`px-2.5 py-1.5 text-xs font-medium border rounded-md whitespace-nowrap ${
                  includeAddressesHeader
                    ? 'bg-slate-900 text-white border-slate-900 dark:bg-slate-100 dark:text-slate-900 dark:border-slate-100'
                    : 'bg-white text-slate-700 border-slate-200 dark:bg-slate-900 dark:text-slate-300 dark:border-slate-800'
                }`}
              >
                {includeAddressesHeader ? 'addresses有' : '配列のみ'}
              </button>

              <button
                type="button"
                onClick={() => setSequentialOrd((v) => !v)}
                className={`px-2.5 py-1.5 text-xs font-mono border rounded-md whitespace-nowrap ${
                  sequentialOrd
                    ? 'bg-slate-900 text-white border-slate-900 dark:bg-slate-100 dark:text-slate-900 dark:border-slate-100'
                    : 'bg-white text-slate-700 border-slate-200 dark:bg-slate-900 dark:text-slate-300 dark:border-slate-800'
                }`}
              >
                ord:{sequentialOrd ? '0..n' : '0'}
              </button>
            </div>

            <div className="relative min-w-[240px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="シンボル / L1 / L2 アドレスで検索..."
                className="w-full pl-8 pr-3 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
              />
            </div>
          </div>

          {/* Selection Action Bar */}
          <div className="px-5 py-2 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                選択中: <strong className="text-slate-900 dark:text-slate-100">{selectedItems.length}</strong> 件
              </span>
              <button
                type="button"
                onClick={() => setSelectedUids(new Set(filteredTokens.map(itemUid)))}
                className="px-2 py-1 text-[11px] border border-slate-200 dark:border-slate-800 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                表示中を全チェック
              </button>
              <button
                type="button"
                onClick={() => setSelectedUids(new Set(filteredTokens.slice(0, 10).map(itemUid)))}
                className="px-2 py-1 text-[11px] border border-slate-200 dark:border-slate-800 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                USD上位10をチェック
              </button>
              {selectedItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedUids(new Set())}
                  className="px-2 py-1 text-[11px] border border-slate-200 dark:border-slate-800 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  チェック解除
                </button>
              )}
            </div>

            {selectedItems.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                {onSendJsonToChart && (
                  <button
                    type="button"
                    onClick={() => onSendJsonToChart(selectedUnifiedJson)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium border border-slate-200 dark:border-slate-800 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <BarChart3 className="w-3 h-3 text-red-600" />
                    <span>チェック分を棒グラフ表示</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleCopySelected}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium border border-slate-200 dark:border-slate-800 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  {copiedSelected ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-500" />
                      <span>選択JSONコピー済</span>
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
                  onClick={handleDownloadSelected}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 rounded hover:opacity-90"
                >
                  <Download className="w-3 h-3" />
                  <span>チェック分をJSON保存</span>
                </button>
              </div>
            )}
          </div>

          {/* Token Directory Table */}
          <div className="overflow-x-auto max-h-[420px] overflow-y-auto border-b border-slate-200 dark:border-slate-800">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 z-10 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="py-2 px-3 w-8">
                    <input
                      type="checkbox"
                      aria-label="全選択/解除"
                      checked={
                        filteredTokens.length > 0 &&
                        filteredTokens.every((t) => selectedUids.has(itemUid(t)))
                      }
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedUids(new Set(filteredTokens.map(itemUid)));
                        } else {
                          setSelectedUids(new Set());
                        }
                      }}
                    />
                  </th>
                  <th className="py-2 px-2"># / トークン</th>
                  <th className="py-2 px-3">L1 → L2 ペア (区分)</th>
                  <th className="py-2 px-3 text-right">L2 総供給 (totalSupply)</th>
                  <th className="py-2 px-3 text-right">L1SB 預託 (deposits)</th>
                  <th className="py-2 px-3 text-right">USD評価額 (降順)</th>
                  <th className="py-2 px-4 text-right">日本円換算</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {filteredTokens.map((item, idx) => {
                  const checked = selectedUids.has(itemUid(item));
                  const effectiveUsd =
                    capSource === 'l1sb_only'
                      ? (item.l1SbDepositsUsd ?? 0)
                      : capSource === 'l2_supply'
                        ? (item.l2TotalSupplyUsd ?? 0)
                        : item.l1SbDepositsRaw !== '0'
                          ? (item.l1SbDepositsUsd ?? 0)
                          : (item.l2TotalSupplyUsd ?? 0);
                  return (
                    <tr
                      key={`${itemUid(item)}-${idx}`}
                      className={`hover:bg-slate-50 dark:hover:bg-slate-800/40 ${
                        checked ? 'bg-slate-50/90 dark:bg-slate-800/30' : ''
                      }`}
                    >
                      <td className="py-2 px-3">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleItem(item)}
                          aria-label={`${item.sym} を選択`}
                        />
                      </td>
                      <td className="py-2 px-2">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          #{idx + 1} {item.sym}
                        </div>
                        <div className="font-mono text-[10px] text-slate-400">
                          {item.l2Name} · dec {item.dec} · {item.sources.join('/')}
                        </div>
                      </td>
                      <td className="py-2 px-3 font-mono text-[11px] text-slate-600 dark:text-slate-400">
                        <div>
                          {item.hasL1Pair ? (
                            <span className="text-emerald-700 dark:text-emerald-400">
                              L1: {shortenAddress(item.l1, 8, 6)}
                              {item.l1Symbol ? ` (${item.l1Symbol})` : ''}
                            </span>
                          ) : (
                            <span className="text-slate-400">L2ネイティブ (L1: 0x0000…0000)</span>
                          )}
                        </div>
                        <div>L2: {shortenAddress(item.l2, 8, 6)}</div>
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                        <div className="text-slate-900 dark:text-slate-100">
                          {formatCompactNumber(Number(item.l2TotalSupplyFormatted))}
                        </div>
                        <div className="text-[10px] text-slate-400">
                          {item.l2TotalSupplyUsd !== null ? formatUsdCompact(item.l2TotalSupplyUsd) : '—'}
                        </div>
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                        <div className="text-slate-900 dark:text-slate-100">
                          {item.l1SbDepositsRaw !== '0'
                            ? formatCompactNumber(Number(item.l1SbDepositsFormatted))
                            : '0'}
                        </div>
                        <div className="text-[10px] text-slate-400">
                          {item.l1SbDepositsUsd !== null && item.l1SbDepositsRaw !== '0'
                            ? formatUsdCompact(item.l1SbDepositsUsd)
                            : item.l1VaultBalanceFormatted !== null
                              ? `残高 ${formatCompactNumber(Number(item.l1VaultBalanceFormatted))}`
                              : '—'}
                        </div>
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                        <div className="font-bold text-slate-900 dark:text-slate-100">
                          {effectiveUsd > 0 ? formatUsdFull(effectiveUsd) : '$0.00'}
                        </div>
                        <div className="text-[10px] text-slate-400">
                          {item.priceUsd !== null ? `@$${item.priceUsd.toFixed(item.priceUsd >= 1 ? 2 : 4)}` : '価格未取得'}
                        </div>
                      </td>
                      <td className="py-2 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                        <div className="font-semibold text-emerald-700 dark:text-emerald-400">
                          {effectiveUsd > 0 ? formatJpyCompact(effectiveUsd, usdJpyRate) : '—'}
                        </div>
                        <div className="text-[10px] text-slate-400">
                          {effectiveUsd > 0 ? formatJpyFull(effectiveUsd, usdJpyRate) : '—'}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Unified JSON Preview */}
          <div className="bg-slate-950 text-slate-100">
            <div className="px-4 py-2 border-b border-slate-800 flex items-center justify-between text-[11px] font-mono text-slate-400">
              <span>
                統一フォーマット JSON プレビュー ({jsonPreview.lines.toLocaleString()} 行)
              </span>
              {jsonPreview.truncated && (
                <button
                  type="button"
                  onClick={() => setShowFullJson(true)}
                  className="text-slate-200 hover:underline"
                >
                  全行を表示 ({jsonPreview.lines} 行)
                </button>
              )}
            </div>
            <pre className="p-4 text-xs font-mono leading-relaxed overflow-x-auto max-h-[320px] overflow-y-auto">
              {jsonPreview.text}
            </pre>
          </div>
        </div>
      )}
    </section>
  );
}
