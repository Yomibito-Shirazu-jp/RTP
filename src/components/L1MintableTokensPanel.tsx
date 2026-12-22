import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  Check,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
} from 'lucide-react';
import type { InspectionResult, ProxyMode } from '../types/bridge';
import { getChainMeta, shortenAddress } from '../lib/chains';
import { formatJpyCompact, formatJpyFull } from '../lib/currency';
import {
  BASE_L1_STANDARD_BRIDGE,
  inspectL1MintableTokens,
  serializeL1MintableUnifiedJson,
  type L1MintableScanResult,
  type L1MintableTokenItem,
} from '../lib/inspector';
import { formatCompactNumber, formatUsdCompact, formatUsdFull } from '../lib/unifiedChart';

interface L1MintableTokensPanelProps {
  l1RpcUrl: string;
  l2RpcUrl: string;
  l1SbOverride: string;
  proxyMode: ProxyMode;
  acctAddress: string;
  usdJpyRate: number;
  result: InspectionResult | null;
  onSendJsonToChart?: (unifiedJson: string) => void;
}

type MintFilterTab = 'all' | 'active_supply';

function itemUid(item: L1MintableTokenItem): string {
  return `${item.l1.toLowerCase()}:${item.l2.toLowerCase()}`;
}

export function L1MintableTokensPanel({
  l1RpcUrl,
  l2RpcUrl,
  l1SbOverride,
  proxyMode,
  acctAddress,
  usdJpyRate,
  result,
  onSendJsonToChart,
}: L1MintableTokensPanelProps) {
  const [targetMode, setTargetMode] = useState<'base' | 'selected'>('base');
  const [includeCoinGeckoEth, setIncludeCoinGeckoEth] = useState<boolean>(true);
  const [extraAddressesText, setExtraAddressesText] = useState<string>('');
  const [showExtraInput, setShowExtraInput] = useState<boolean>(false);

  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [progressMsg, setProgressMsg] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [scanResult, setScanResult] = useState<L1MintableScanResult | null>(null);

  const [filterTab, setFilterTab] = useState<MintFilterTab>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [includeAddressesHeader, setIncludeAddressesHeader] = useState<boolean>(true);
  const [sequentialOrd, setSequentialOrd] = useState<boolean>(false);

  const [selectedUids, setSelectedUids] = useState<Set<string>>(new Set());
  const [copiedAddr, setCopiedAddr] = useState<string | null>(null);
  const [copiedJson, setCopiedJson] = useState<boolean>(false);
  const [copiedSelected, setCopiedSelected] = useState<boolean>(false);
  const [showJsonPreview, setShowJsonPreview] = useState<boolean>(false);

  const abortRef = useRef<AbortController | null>(null);

  const runScan = useCallback(
    async (overrideMode?: 'base' | 'selected') => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      const mode = overrideMode ?? targetMode;
      const extraL1Addresses = extraAddressesText.match(/0x[a-fA-F0-9]{40}/g) ?? [];

      setError(null);
      setIsLoading(true);
      setProgressMsg('Base L1StandardBridge (0x3154Cf...) 対象トークン検査を開始しています...');

      try {
        const res = await inspectL1MintableTokens({
          l1RpcUrl,
          l2RpcUrl,
          targetMode: mode,
          l1SbOverride,
          proxyMode,
          acctAddress,
          existingResult: result,
          extraL1Addresses,
          includeCoinGeckoEth,
          onProgress: (msg) => setProgressMsg(msg),
          signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          setScanResult(res);
          setSelectedUids(new Set());
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          setIsLoading(false);
        }
      }
    },
    [
      targetMode,
      extraAddressesText,
      l1RpcUrl,
      l2RpcUrl,
      l1SbOverride,
      proxyMode,
      acctAddress,
      result,
      includeCoinGeckoEth,
    ]
  );

  // Auto-run Base L1 Mintable scan once on initial mount so the Base token list is immediately ready
  useEffect(() => {
    void runScan('base');
    return () => {
      abortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filteredTokens = useMemo(() => {
    if (!scanResult) return [];
    const q = searchQuery.trim().toLowerCase();
    return scanResult.tokens.filter((item) => {
      if (filterTab === 'active_supply' && BigInt(item.l1TotalSupplyRaw) <= 0n) {
        return false;
      }
      if (!q) return true;
      return (
        item.sym.toLowerCase().includes(q) ||
        item.l1Name.toLowerCase().includes(q) ||
        (item.l2Symbol?.toLowerCase().includes(q) ?? false) ||
        item.l1.toLowerCase().includes(q) ||
        item.l2.toLowerCase().includes(q)
      );
    });
  }, [scanResult, filterTab, searchQuery]);

  const activeUnifiedJson = useMemo(() => {
    if (!scanResult) return '';
    return serializeL1MintableUnifiedJson(scanResult, filteredTokens, {
      includeAddressesHeader,
      sequentialOrd,
    });
  }, [scanResult, filteredTokens, includeAddressesHeader, sequentialOrd]);

  const selectedItems = useMemo(() => {
    if (!scanResult || selectedUids.size === 0) return [];
    return scanResult.tokens.filter((t) => selectedUids.has(itemUid(t)));
  }, [scanResult, selectedUids]);

  const selectedUnifiedJson = useMemo(() => {
    if (!scanResult || selectedItems.length === 0) return '';
    return serializeL1MintableUnifiedJson(scanResult, selectedItems, {
      includeAddressesHeader,
      sequentialOrd,
    });
  }, [scanResult, selectedItems, includeAddressesHeader, sequentialOrd]);

  const filteredSummary = useMemo(() => {
    let usd = 0;
    let active = 0;
    let priced = 0;
    for (const t of filteredTokens) {
      if (t.val > 0) usd += t.val;
      if (BigInt(t.l1TotalSupplyRaw) > 0n) active++;
      if (t.priceUsd !== null) priced++;
    }
    return { usd, active, priced, count: filteredTokens.length };
  }, [filteredTokens]);

  const l1Explorer = scanResult ? getChainMeta(scanResult.l1ChainId).explorerUrl : 'https://etherscan.io';
  const l2Explorer = scanResult ? getChainMeta(scanResult.chainId).explorerUrl : 'https://basescan.org';

  const handleCopyAddress = async (addr: string) => {
    await navigator.clipboard.writeText(addr);
    setCopiedAddr(addr);
    setTimeout(() => setCopiedAddr(null), 1400);
  };

  const handleCopyJson = async () => {
    if (!activeUnifiedJson) return;
    await navigator.clipboard.writeText(activeUnifiedJson);
    setCopiedJson(true);
    setTimeout(() => setCopiedJson(false), 1800);
  };

  const handleDownloadJson = () => {
    if (!scanResult || !activeUnifiedJson) return;
    const chainSlug = scanResult.chainName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    const blob = new Blob([activeUnifiedJson], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `l1-mintable-${chainSlug || 'base'}-chain${scanResult.chainId}-block${scanResult.l1Block}.json`;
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
    if (!scanResult || !selectedUnifiedJson) return;
    const chainSlug = scanResult.chainName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    const blob = new Blob([selectedUnifiedJson], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `l1-mintable-selected-${chainSlug || 'base'}-chain${scanResult.chainId}-block${scanResult.l1Block}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const toggleItem = (item: L1MintableTokenItem) => {
    const uid = itemUid(item);
    setSelectedUids((prev) => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  };

  return (
    <section id="l1-mintable-section" className="space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Base L1 Mintable トークン一覧 (ERC-165 · mint L1SB限定 · bridge() == L1SB)
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            L1上で <code className="font-mono">supportsInterface(0x01ffc9a7) == true</code>・
            <code className="font-mono">mint(address,uint256)</code> が <code className="font-mono">msg.sender == L1StandardBridge</code> のみ許可・
            <code className="font-mono">bridge()</code> が <code className="font-mono">0x3154Cf…</code> (L1SB) を返す全トークンを実RPCで検証して一覧表示します。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="inline-flex border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden bg-white dark:bg-slate-900 text-xs">
            <button
              type="button"
              disabled={isLoading}
              onClick={() => {
                setTargetMode('base');
                void runScan('base');
              }}
              className={`px-2.5 py-1.5 font-medium whitespace-nowrap transition-colors ${
                targetMode === 'base'
                  ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              Base (0x3154Cf…)
            </button>
            <button
              type="button"
              disabled={isLoading}
              onClick={() => {
                setTargetMode('selected');
                void runScan('selected');
              }}
              className={`px-2.5 py-1.5 font-medium whitespace-nowrap transition-colors ${
                targetMode === 'selected'
                  ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              選択中チェーンL1SB
            </button>
          </div>

          <button
            type="button"
            onClick={() => setShowExtraInput((v) => !v)}
            className="px-2.5 py-2 text-xs font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            {showExtraInput ? '追加アドレスを閉じる' : '任意L1アドレス追加'}
          </button>

          <button
            type="button"
            onClick={() => void runScan()}
            disabled={isLoading}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold bg-red-600 hover:bg-red-700 text-white rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
          >
            {isLoading ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>オンチェーン検証中...</span>
              </>
            ) : (
              <>
                <RefreshCw className="w-3.5 h-3.5" />
                <span>再検証して一覧更新</span>
              </>
            )}
          </button>
        </div>
      </div>

      {showExtraInput && (
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-2.5 text-xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <label className="font-medium text-slate-700 dark:text-slate-300">
              追加検査したい L1 トークンアドレス（任意・改行またはカンマ区切り）
            </label>
            <label className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-400 cursor-pointer">
              <input
                type="checkbox"
                checked={includeCoinGeckoEth}
                onChange={(e) => setIncludeCoinGeckoEth(e.target.checked)}
              />
              <span>CoinGecko Ethereum 全リスト (~5,700件) も同時照会</span>
            </label>
          </div>
          <textarea
            value={extraAddressesText}
            onChange={(e) => setExtraAddressesText(e.target.value)}
            rows={2}
            spellCheck={false}
            placeholder="未掲載や最新デプロイの L1 アドレスを追加する場合に 0x... を入力"
            className="w-full px-3 py-2 font-mono text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
          />
        </div>
      )}

      {isLoading && (
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 flex items-center gap-3 text-xs text-slate-700 dark:text-slate-300">
          <Loader2 className="w-4 h-4 animate-spin text-red-600 shrink-0" />
          <div className="space-y-0.5">
            <div className="font-medium">{progressMsg || 'L1 / L2 トークン条件を検証しています...'}</div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
              Factoryログ · L1SB Finalizeログ · Token Lists · eth_call (supportsInterface / bridge / mint@L1SB vs 非L1SB)
            </div>
          </div>
        </div>
      )}

      {error && (
        <div className="border border-red-300 dark:border-red-900/70 rounded-lg bg-red-50/70 dark:bg-red-950/30 p-3 flex items-start gap-2 text-xs text-red-700 dark:text-red-300">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span className="font-mono break-all">{error}</span>
        </div>
      )}

      {scanResult && (
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
          {/* Summary KPI & Action Strip */}
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="space-y-0.5 text-xs">
              <div className="font-semibold text-slate-900 dark:text-slate-100 font-mono tabular-nums flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    全条件一致 {scanResult.stats.verifiedCount} 銘柄
                  </span>
                </span>
                <span className="text-slate-400">·</span>
                <span>
                  {scanResult.chainName} L1SB {shortenAddress(scanResult.targetL1Sb, 8, 6)}
                </span>
                <span className="text-slate-400">·</span>
                <span>
                  L1発行残高 &gt; 0: {scanResult.stats.activeSupplyCount} 銘柄
                </span>
                <span className="text-slate-400">·</span>
                <span>
                  候補 {scanResult.stats.candidateCount.toLocaleString()} 件照合 ({(scanResult.durationMs / 1000).toFixed(1)}s)
                </span>
              </div>
              <div className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                L1 # {scanResult.l1Block.toLocaleString()} · 表示中 L1流通総額:{' '}
                <strong className="text-slate-900 dark:text-slate-100">
                  {formatUsdFull(filteredSummary.usd)}
                </strong>{' '}
                · 日本円換算:{' '}
                <strong className="text-emerald-700 dark:text-emerald-400">
                  {formatJpyCompact(filteredSummary.usd, usdJpyRate)}
                </strong>{' '}
                ({formatJpyFull(filteredSummary.usd, usdJpyRate)})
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
                onClick={handleCopyJson}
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
                    <span>統一JSONコピー</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={handleDownloadJson}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold bg-red-600 hover:bg-red-700 text-white rounded-lg transition-colors whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>統一JSON保存</span>
              </button>
            </div>
          </div>

          {/* Filter & Search Bar */}
          <div className="px-5 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden bg-white dark:bg-slate-900">
                <button
                  type="button"
                  onClick={() => setFilterTab('all')}
                  className={`px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                    filterTab === 'all'
                      ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  すべて ({scanResult.stats.verifiedCount})
                </button>
                <button
                  type="button"
                  onClick={() => setFilterTab('active_supply')}
                  className={`px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                    filterTab === 'active_supply'
                      ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  L1発行残高 &gt; 0 のみ ({scanResult.stats.activeSupplyCount})
                </button>
              </div>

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

              <button
                type="button"
                onClick={() => setShowJsonPreview((v) => !v)}
                className="px-2.5 py-1.5 text-xs font-medium border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                {showJsonPreview ? 'JSONプレビューを閉じる' : 'JSONプレビュー表示'}
              </button>
            </div>

            <div className="relative min-w-[240px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="シンボル / L1 / L2 アドレス検索..."
                className="w-full pl-8 pr-3 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
              />
            </div>
          </div>

          {/* Selection Action Bar */}
          {selectedItems.length > 0 && (
            <div className="px-5 py-2 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2">
                <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                  チェック選択: <strong className="text-slate-900 dark:text-slate-100">{selectedItems.length}</strong> 件
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedUids(new Set())}
                  className="px-2 py-1 text-[11px] border border-slate-200 dark:border-slate-800 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  解除
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {onSendJsonToChart && (
                  <button
                    type="button"
                    onClick={() => onSendJsonToChart(selectedUnifiedJson)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium border border-slate-200 dark:border-slate-800 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <BarChart3 className="w-3 h-3 text-red-600" />
                    <span>選択分を棒グラフ</span>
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
                      <span>選択分JSONコピー</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={handleDownloadSelected}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 rounded hover:opacity-90"
                >
                  <Download className="w-3 h-3" />
                  <span>選択分JSON保存</span>
                </button>
              </div>
            </div>
          )}

          {/* Verified Tokens Table */}
          <div className="overflow-x-auto max-h-[520px] overflow-y-auto border-b border-slate-200 dark:border-slate-800">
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
                  <th className="py-2 px-3">L1 トークン ↔ ペア L2 (Base)</th>
                  <th className="py-2 px-3">オンチェーン3条件検証</th>
                  <th className="py-2 px-3 text-right">L1 発行残高 (totalSupply)</th>
                  <th className="py-2 px-3 text-right">L2 総供給 ({scanResult.chainName})</th>
                  <th className="py-2 px-4 text-right">L1評価額 (USD / 円)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {filteredTokens.map((item, idx) => {
                  const checked = selectedUids.has(itemUid(item));
                  const hasL1Supply = BigInt(item.l1TotalSupplyRaw) > 0n;
                  const targetIsBase =
                    item.reportedBridge?.toLowerCase() === BASE_L1_STANDARD_BRIDGE.toLowerCase();

                  return (
                    <tr
                      key={itemUid(item)}
                      className={`hover:bg-slate-50 dark:hover:bg-slate-800/40 ${
                        checked ? 'bg-slate-50/90 dark:bg-slate-800/30' : ''
                      }`}
                    >
                      <td className="py-2.5 px-3">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleItem(item)}
                          aria-label={`${item.sym} を選択`}
                        />
                      </td>
                      <td className="py-2.5 px-2">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          #{idx + 1} {item.sym}
                        </div>
                        <div className="font-mono text-[10px] text-slate-400">
                          {item.l1Name} · dec {item.dec} · {item.sources.join('/')}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[11px] space-y-0.5">
                        <div className="flex items-center gap-1.5 text-slate-800 dark:text-slate-200">
                          <span className="text-slate-400">L1:</span>
                          <span title={item.l1}>{shortenAddress(item.l1, 10, 6)}</span>
                          <button
                            type="button"
                            onClick={() => void handleCopyAddress(item.l1)}
                            className="p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                            title="L1アドレスをコピー"
                          >
                            {copiedAddr === item.l1 ? (
                              <Check className="w-3 h-3 text-emerald-500" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                          </button>
                          {l1Explorer && (
                            <a
                              href={`${l1Explorer}/address/${item.l1}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                              title="Etherscan で開く"
                            >
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 text-slate-500 dark:text-slate-400">
                          <span className="text-slate-400">L2:</span>
                          <span title={item.l2}>{shortenAddress(item.l2, 10, 6)}</span>
                          {item.l2Symbol && item.l2Symbol !== 'UNKNOWN' && (
                            <span className="text-[10px] text-slate-400">({item.l2Symbol})</span>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleCopyAddress(item.l2)}
                            className="p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                            title="L2アドレスをコピー"
                          >
                            {copiedAddr === item.l2 ? (
                              <Check className="w-3 h-3 text-emerald-500" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                          </button>
                          {l2Explorer && (
                            <a
                              href={`${l2Explorer}/address/${item.l2}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                              title="Basescan で開く"
                            >
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[10px] space-y-0.5 whitespace-nowrap">
                        <div className="text-emerald-700 dark:text-emerald-400">
                          ERC165(0x01ffc9a7): true
                          {item.supportsIOptimismMintable ? ' · IOptimismMintable' : ''}
                          {item.supportsILegacyMintable ? ' · ILegacyMintable' : ''}
                        </div>
                        <div className="text-slate-600 dark:text-slate-300">
                          bridge(): {shortenAddress(item.reportedBridge, 8, 4)}
                          {targetIsBase ? ' (Base L1SB)' : ''} · mint(): L1SB限定 (非SB拒否)
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                        <div
                          className={
                            hasL1Supply
                              ? 'font-semibold text-slate-900 dark:text-slate-100'
                              : 'text-slate-400'
                          }
                        >
                          {hasL1Supply
                            ? formatCompactNumber(Number(item.l1TotalSupplyFormatted))
                            : '0'}
                        </div>
                        <div className="text-[10px] text-slate-400">
                          {item.l1SbDepositsRaw !== '0'
                            ? `L1SB預託 ${formatCompactNumber(Number(item.l1SbDepositsFormatted))}`
                            : 'mint発行分'}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                        <div className="text-slate-800 dark:text-slate-200">
                          {item.l2TotalSupplyRaw !== '0'
                            ? formatCompactNumber(Number(item.l2TotalSupplyFormatted))
                            : '0'}
                        </div>
                        <div className="text-[10px] text-slate-400">
                          {item.l2TotalSupplyUsd !== null && item.l2TotalSupplyUsd > 0
                            ? formatUsdCompact(item.l2TotalSupplyUsd)
                            : item.l2HasCode
                              ? 'L2コントラクト有'
                              : '—'}
                        </div>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                        <div className="font-bold text-slate-900 dark:text-slate-100">
                          {item.val > 0 ? formatUsdFull(item.val) : hasL1Supply ? '$0.00' : '—'}
                        </div>
                        <div className="text-[10px] text-emerald-700 dark:text-emerald-400">
                          {item.val > 0
                            ? formatJpyCompact(item.val, usdJpyRate)
                            : item.priceUsd !== null
                              ? `@$${item.priceUsd.toFixed(item.priceUsd >= 1 ? 2 : 5)}`
                              : '—'}
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {filteredTokens.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                      条件に一致するトークンが見つかりませんでした。
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {showJsonPreview && (
            <pre className="p-4 text-xs font-mono leading-relaxed bg-slate-950 text-slate-100 overflow-x-auto max-h-[320px] overflow-y-auto">
              {activeUnifiedJson}
            </pre>
          )}
        </div>
      )}
    </section>
  );
}
