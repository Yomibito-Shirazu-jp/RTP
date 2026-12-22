import { Fragment, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  Loader2,
  MinusCircle,
  Search,
} from 'lucide-react';
import type {
  ActualFinalizeSample,
  BridgedTokenPair,
  ChainEndpointMeta,
  ProxyMode,
} from '../types/bridge';
import { shortenAddress } from '../lib/chains';
import { FALLBACK_USD_JPY_RATE, formatJpyCompact } from '../lib/currency';
import { fetchSinglePairFinalizeDetail } from '../lib/inspector';

interface PairTablePanelProps {
  pairs: BridgedTokenPair[];
  l1Chain: ChainEndpointMeta;
  l2Chain: ChainEndpointMeta;
  l1RpcUrl: string;
  proxyMode: ProxyMode;
  l1CdmAddress: string | null;
  usdJpyRate?: number;
}

type PairFilterTab = 'active' | 'open' | 'restricted' | 'all';
type PairSortKey = 'usd' | 'events' | 'finalize' | 'deposit' | 'symbol' | 'lastBlock';

function formatHumanAmount(formatted: string): string {
  const num = Number(formatted);
  if (!Number.isFinite(num)) return formatted;
  if (num === 0) return '0';
  if (num > 0 && num < 0.0001) return '< 0.0001';
  if (num >= 1_000_000_000) {
    return num.toLocaleString(undefined, { maximumFractionDigits: 2 });
  }
  return num.toLocaleString(undefined, { maximumFractionDigits: 4 });
}

function formatUsdShort(usd: number | null): string | null {
  if (usd === null || !Number.isFinite(usd)) return null;
  if (usd >= 1_000_000) return `$${(usd / 1_000_000).toFixed(2)}M`;
  if (usd >= 1_000) return `$${usd.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
  return `$${usd.toFixed(2)}`;
}

function GateVerdictCell({ pair }: { pair: BridgedTokenPair }) {
  if (pair.gate.status === 'OPEN') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
        <span>OPEN · 引出可能</span>
      </span>
    );
  }
  if (pair.gate.status === 'RESTRICTED') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400 whitespace-nowrap">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
        <span>{pair.gate.withdrawable ? '要確認 · 差分あり' : '制限 · 引出不可'}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
      <MinusCircle className="w-3.5 h-3.5 shrink-0" />
      <span>EMPTY · 残高ゼロ</span>
    </span>
  );
}

export function PairTablePanel({
  pairs,
  l1Chain,
  l2Chain,
  l1RpcUrl,
  proxyMode,
  l1CdmAddress,
  usdJpyRate = FALLBACK_USD_JPY_RATE,
}: PairTablePanelProps) {
  const hasUsd = useMemo(
    () => pairs.some((p) => p.depositUsd !== null && p.depositUsd > 0),
    [pairs]
  );

  const [filterTab, setFilterTab] = useState<PairFilterTab>('active');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortKey, setSortKey] = useState<PairSortKey>(hasUsd ? 'usd' : 'events');
  const [pageSize, setPageSize] = useState<number>(100);
  const [expandedPairId, setExpandedPairId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [lazyFinalizeCache, setLazyFinalizeCache] = useState<
    Record<string, ActualFinalizeSample>
  >({});
  const [loadingFinalizePairId, setLoadingFinalizePairId] = useState<string | null>(null);

  const counts = useMemo(() => {
    let active = 0;
    let open = 0;
    let restricted = 0;
    for (const p of pairs) {
      if (p.gate.checks.hasDeposit) active++;
      if (p.gate.status === 'OPEN') open++;
      if (p.gate.status === 'RESTRICTED') restricted++;
    }
    return { active, open, restricted, all: pairs.length };
  }, [pairs]);

  const filteredPairs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = pairs.filter((p) => {
      if (filterTab === 'active' && !p.gate.checks.hasDeposit) return false;
      if (filterTab === 'open' && p.gate.status !== 'OPEN') return false;
      if (filterTab === 'restricted' && p.gate.status !== 'RESTRICTED') return false;

      if (!q) return true;
      return (
        p.l1Token.symbol.toLowerCase().includes(q) ||
        p.l2Token.symbol.toLowerCase().includes(q) ||
        p.l1Token.name.toLowerCase().includes(q) ||
        p.l2Token.name.toLowerCase().includes(q) ||
        p.l1Token.address.toLowerCase().includes(q) ||
        p.l2Token.address.toLowerCase().includes(q) ||
        (p.latestFinalize?.bridgeFrom.toLowerCase().includes(q) ?? false) ||
        (p.latestFinalize?.l1TxFrom?.toLowerCase().includes(q) ?? false) ||
        p.gate.issues.some((iss) => iss.toLowerCase().includes(q))
      );
    });

    list.sort((a, b) => {
      if (sortKey === 'usd') {
        const ua = a.depositUsd ?? -1;
        const ub = b.depositUsd ?? -1;
        if (ub !== ua) return ub - ua;
        return b.depositEventCount - a.depositEventCount;
      }
      if (sortKey === 'events') {
        if (b.depositEventCount !== a.depositEventCount) {
          return b.depositEventCount - a.depositEventCount;
        }
        return (b.depositUsd ?? 0) - (a.depositUsd ?? 0);
      }
      if (sortKey === 'finalize') {
        if (b.finalizeEventCount !== a.finalizeEventCount) {
          return b.finalizeEventCount - a.finalizeEventCount;
        }
        return b.depositEventCount - a.depositEventCount;
      }
      if (sortKey === 'deposit') {
        const diff = Number(b.depositFormatted) - Number(a.depositFormatted);
        if (diff !== 0) return diff;
        return b.depositEventCount - a.depositEventCount;
      }
      if (sortKey === 'symbol') {
        return a.l1Token.symbol.localeCompare(b.l1Token.symbol);
      }
      return b.lastSeenBlock - a.lastSeenBlock;
    });

    return list;
  }, [pairs, filterTab, searchQuery, sortKey]);

  const visiblePairs = useMemo(
    () => (pageSize === 0 ? filteredPairs : filteredPairs.slice(0, pageSize)),
    [filteredPairs, pageSize]
  );

  // Lazy decode finalize transaction calldata if user expands a lower-ranked pair with finalize history
  useEffect(() => {
    if (!expandedPairId) return;
    const target = pairs.find((p) => p.pairId === expandedPairId);
    if (!target || !target.latestFinalize) return;
    if (target.latestFinalize.txFetched || lazyFinalizeCache[target.pairId]) return;

    let cancelled = false;
    setLoadingFinalizePairId(target.pairId);
    fetchSinglePairFinalizeDetail(
      l1RpcUrl,
      proxyMode,
      target.latestFinalize,
      target.l1Token.decimals,
      l1CdmAddress
    )
      .then((decoded) => {
        if (!cancelled) {
          setLazyFinalizeCache((prev) => ({ ...prev, [target.pairId]: decoded }));
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingFinalizePairId(null);
      });

    return () => {
      cancelled = true;
    };
  }, [expandedPairId, pairs, lazyFinalizeCache, l1RpcUrl, proxyMode, l1CdmAddress]);

  const copyText = async (key: string, value: string) => {
    await navigator.clipboard.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  return (
    <section id="pairs-section" className="space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            04. 全列挙ペアトークン・デポジット残高・個別ゲート &amp; sender 詳細
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            行をクリックすると L1SB.deposits 台帳値・実ファイナライズTXの sender 内訳・7項目ゲート検証を展開します。
          </p>
        </div>

        {/* Interactive Filter Segmented Control */}
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg">
          <button
            type="button"
            onClick={() => setFilterTab('active')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 tabular-nums ${
              filterTab === 'active'
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            残高あり ({counts.active})
          </button>
          <button
            type="button"
            onClick={() => setFilterTab('open')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 tabular-nums ${
              filterTab === 'open'
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            OPEN ({counts.open})
          </button>
          <button
            type="button"
            onClick={() => setFilterTab('restricted')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 tabular-nums ${
              filterTab === 'restricted'
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            要確認・制限 ({counts.restricted})
          </button>
          <button
            type="button"
            onClick={() => setFilterTab('all')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 tabular-nums ${
              filterTab === 'all'
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            全ペア ({counts.all})
          </button>
        </div>
      </div>

      {/* Search & Sort Controls */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="シンボル、トークン名、0xアドレス、sender、異常コードで検索..."
            className="w-full pl-9 pr-3 py-2 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-slate-400 dark:focus:border-slate-600"
          />
        </div>

        <div className="flex items-center gap-3 text-xs">
          <label className="flex items-center gap-2 text-slate-600 dark:text-slate-400">
            <span className="whitespace-nowrap">並び順</span>
            <select
              value={sortKey}
              onChange={(e) => setSortKey(e.target.value as PairSortKey)}
              className="px-2.5 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none"
            >
              <option value="usd">USD評価額順</option>
              <option value="events">デポジット回数順</option>
              <option value="finalize">ファイナライズ回数順</option>
              <option value="deposit">トークン数量順</option>
              <option value="symbol">シンボル順 (A-Z)</option>
              <option value="lastBlock">最終ブロック順</option>
            </select>
          </label>

          <label className="flex items-center gap-2 text-slate-600 dark:text-slate-400">
            <span className="whitespace-nowrap">表示件数</span>
            <select
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value))}
              className="px-2.5 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none tabular-nums"
            >
              <option value={50}>50件</option>
              <option value={100}>100件</option>
              <option value={250}>250件</option>
              <option value={0}>全件 ({filteredPairs.length})</option>
            </select>
          </label>
        </div>
      </div>

      {/* High-Density Data Table */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/80 text-xs font-medium text-slate-500 dark:text-slate-400">
                <th className="py-2.5 pl-4 pr-2 w-8"></th>
                <th className="py-2.5 px-3 whitespace-nowrap">L1 トークン</th>
                <th className="py-2.5 px-3 whitespace-nowrap">L2 ペアトークン</th>
                <th className="py-2.5 px-3 text-right whitespace-nowrap">L1SB.deposits 残高</th>
                <th className="py-2.5 px-3 text-right whitespace-nowrap">L1SB 実保管残高</th>
                <th className="py-2.5 px-3 text-right whitespace-nowrap">需要 (L2総供給量)</th>
                <th className="py-2.5 px-3 text-right whitespace-nowrap">残高 ÷ 需要</th>
                <th className="py-2.5 px-3 text-right whitespace-nowrap">Deposit / Finalize</th>
                <th className="py-2.5 pl-3 pr-4 whitespace-nowrap">ゲート判定</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
              {visiblePairs.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-slate-500 dark:text-slate-400">
                    現在のフィルタ条件に一致するペアトークンはありません。
                  </td>
                </tr>
              ) : (
                visiblePairs.map((pair) => {
                  const isExpanded = expandedPairId === pair.pairId;
                  const fin = lazyFinalizeCache[pair.pairId] ?? pair.latestFinalize;
                  const usdLabel = formatUsdShort(pair.depositUsd);
                  const supplyUsdLabel = formatUsdShort(pair.l2Token.totalSupplyUsd);
                  const ratioVal = pair.balanceToDemandRatio;

                  return (
                    <Fragment key={pair.pairId}>
                      <tr
                        onClick={() => setExpandedPairId(isExpanded ? null : pair.pairId)}
                        className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors"
                      >
                        <td className="py-2.5 pl-4 pr-2 text-slate-400">
                          {isExpanded ? (
                            <ChevronDown className="w-4 h-4" />
                          ) : (
                            <ChevronRight className="w-4 h-4" />
                          )}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-slate-900 dark:text-slate-100">
                            {pair.l1Token.symbol}
                            <span className="ml-1.5 font-normal text-slate-400 dark:text-slate-500">
                              · {pair.l1Token.decimals}d
                            </span>
                          </div>
                          <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                            {shortenAddress(pair.l1Token.address, 8, 6)}
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-medium text-slate-800 dark:text-slate-200">
                            {pair.l2Token.symbol}
                          </div>
                          <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                            {shortenAddress(pair.l2Token.address, 8, 6)}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                          <div className="font-medium text-slate-900 dark:text-slate-100">
                            {formatHumanAmount(pair.depositFormatted)}
                          </div>
                          {usdLabel && (
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              {usdLabel} ·{' '}
                              <span className="text-emerald-700 dark:text-emerald-400">
                                {formatJpyCompact(pair.depositUsd, usdJpyRate)}
                              </span>
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {formatHumanAmount(pair.l1Token.bridgeBalanceFormatted)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {pair.l2Token.hasCode ? (
                            <>
                              <div>{formatHumanAmount(pair.l2Token.totalSupplyFormatted)}</div>
                              {supplyUsdLabel && (
                                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                  {supplyUsdLabel}
                                </div>
                              )}
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                          {ratioVal !== null ? (
                            <>
                              <div
                                className={`font-semibold ${
                                  ratioVal >= 0.995
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : 'text-amber-700 dark:text-amber-400'
                                }`}
                              >
                                {ratioVal.toFixed(2)}x
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                {(ratioVal * 100).toFixed(1)}%
                              </div>
                            </>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {pair.depositEventCount.toLocaleString()} /{' '}
                          <span className="text-slate-700 dark:text-slate-300">
                            {pair.finalizeEventCount.toLocaleString()}
                          </span>
                        </td>
                        <td className="py-2.5 pl-3 pr-4">
                          <GateVerdictCell pair={pair} />
                        </td>
                      </tr>

                      {isExpanded && (
                        <tr className="bg-slate-50/70 dark:bg-slate-950/60">
                          <td colSpan={9} className="px-6 py-5 space-y-5">
                            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 text-xs">
                              {/* Detail Col 1: L1 & L2 Addresses & Raw Balances */}
                              <div className="space-y-2.5">
                                <div className="font-semibold text-slate-900 dark:text-slate-100">
                                  トークンコントラクト・Raw残高 (uint256)
                                </div>
                                <div className="space-y-1.5 text-slate-600 dark:text-slate-400">
                                  <div className="flex items-center justify-between gap-2">
                                    <span>L1 ({pair.l1Token.name})</span>
                                    <span className="inline-flex items-center gap-1 font-mono text-slate-800 dark:text-slate-200">
                                      {shortenAddress(pair.l1Token.address, 8, 6)}
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          copyText(`l1-${pair.pairId}`, pair.l1Token.address);
                                        }}
                                        className="p-0.5 hover:text-slate-900 dark:hover:text-white"
                                        title="L1アドレスをコピー"
                                      >
                                        {copiedKey === `l1-${pair.pairId}` ? (
                                          <Check className="w-3.5 h-3.5 text-emerald-500" />
                                        ) : (
                                          <Copy className="w-3.5 h-3.5" />
                                        )}
                                      </button>
                                      {l1Chain.explorerUrl && (
                                        <a
                                          href={`${l1Chain.explorerUrl}/token/${pair.l1Token.address}`}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          onClick={(e) => e.stopPropagation()}
                                          className="p-0.5 hover:text-slate-900 dark:hover:text-white"
                                        >
                                          <ExternalLink className="w-3.5 h-3.5" />
                                        </a>
                                      )}
                                    </span>
                                  </div>

                                  <div className="flex items-center justify-between gap-2">
                                    <span>L2 ({pair.l2Token.name})</span>
                                    <span className="inline-flex items-center gap-1 font-mono text-slate-800 dark:text-slate-200">
                                      {shortenAddress(pair.l2Token.address, 8, 6)}
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          copyText(`l2-${pair.pairId}`, pair.l2Token.address);
                                        }}
                                        className="p-0.5 hover:text-slate-900 dark:hover:text-white"
                                        title="L2アドレスをコピー"
                                      >
                                        {copiedKey === `l2-${pair.pairId}` ? (
                                          <Check className="w-3.5 h-3.5 text-emerald-500" />
                                        ) : (
                                          <Copy className="w-3.5 h-3.5" />
                                        )}
                                      </button>
                                      {l2Chain.explorerUrl && (
                                        <a
                                          href={`${l2Chain.explorerUrl}/address/${pair.l2Token.address}`}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          onClick={(e) => e.stopPropagation()}
                                          className="p-0.5 hover:text-slate-900 dark:hover:text-white"
                                        >
                                          <ExternalLink className="w-3.5 h-3.5" />
                                        </a>
                                      )}
                                    </span>
                                  </div>

                                  <div className="pt-1 border-t border-slate-200 dark:border-slate-800 space-y-1 font-mono text-[11px]">
                                    <div className="flex justify-between gap-2">
                                      <span className="font-sans text-slate-500">
                                        deposits[l1][l2]:
                                      </span>
                                      <span className="text-slate-800 dark:text-slate-200 break-all text-right">
                                        {pair.depositRaw}
                                      </span>
                                    </div>
                                    <div className="flex justify-between gap-2">
                                      <span className="font-sans text-slate-500">
                                        L1 balanceOf(L1SB):
                                      </span>
                                      <span className="text-slate-800 dark:text-slate-200 break-all text-right">
                                        {pair.l1Token.bridgeBalanceRaw}
                                      </span>
                                    </div>
                                    <div className="flex justify-between gap-2">
                                      <span className="font-sans text-slate-500">
                                        L2 totalSupply():
                                      </span>
                                      <span className="text-slate-800 dark:text-slate-200 break-all text-right">
                                        {pair.l2Token.totalSupplyRaw}
                                      </span>
                                    </div>
                                  </div>
                                </div>
                              </div>

                              {/* Detail Col 2: 7-Point Gate Verification */}
                              <div className="space-y-2.5">
                                <div className="font-semibold text-slate-900 dark:text-slate-100">
                                  個別ゲート判定チェックリスト
                                </div>
                                <ul className="space-y-1.5 text-slate-700 dark:text-slate-300">
                                  {[
                                    {
                                      ok: pair.gate.checks.hasDeposit,
                                      label: 'L1SB.deposits[l1][l2] > 0 (引出枠あり)',
                                    },
                                    {
                                      ok: pair.gate.checks.protocolNotPaused,
                                      label: 'プロトコル非停止 (L1SB / L1CDM / Portal)',
                                    },
                                    {
                                      ok: pair.gate.checks.l1VaultSolvent,
                                      label: 'L1SB実トークン残高 >= ペアdeposits残高',
                                    },
                                    {
                                      ok: pair.gate.checks.l1TokenNotPaused,
                                      label: 'L1トークン自体が非停止 (paused != true)',
                                    },
                                    {
                                      ok: pair.gate.checks.l2HasContract,
                                      label: 'L2トークンアドレスにコントラクト存在',
                                    },
                                    {
                                      ok: pair.gate.checks.l2RemoteTokenMatches,
                                      label: 'L2 remoteToken() / l1Token() == L1トークン',
                                    },
                                    {
                                      ok: pair.gate.checks.l2BridgeMatches,
                                      label: 'L2 bridge() == L2StandardBridge (0x4200…0010)',
                                    },
                                  ].map((item) => (
                                    <li key={item.label} className="flex items-center gap-2">
                                      {item.ok ? (
                                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                                      ) : (
                                        <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                                      )}
                                      <span>{item.label}</span>
                                    </li>
                                  ))}
                                </ul>
                              </div>

                              {/* Detail Col 3: Actual Finalize Data Sender Breakdown */}
                              <div className="space-y-2.5 flex flex-col justify-between">
                                <div className="space-y-2">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                                      実ファイナライズデータの sender 内訳
                                    </span>
                                    {loadingFinalizePairId === pair.pairId && (
                                      <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-400" />
                                    )}
                                  </div>

                                  {fin ? (
                                    <dl className="space-y-1 text-slate-600 dark:text-slate-400 font-mono text-[11px]">
                                      <div className="flex justify-between gap-2">
                                        <dt className="font-sans">最新 Finalize TX:</dt>
                                        <dd className="inline-flex items-center gap-1 text-slate-800 dark:text-slate-200">
                                          {shortenAddress(fin.txHash, 8, 6)} (#{fin.blockNumber})
                                          {l1Chain.explorerUrl && (
                                            <a
                                              href={`${l1Chain.explorerUrl}/tx/${fin.txHash}`}
                                              target="_blank"
                                              rel="noopener noreferrer"
                                              onClick={(e) => e.stopPropagation()}
                                              className="hover:text-slate-900 dark:hover:text-white"
                                            >
                                              <ExternalLink className="w-3 h-3" />
                                            </a>
                                          )}
                                        </dd>
                                      </div>
                                      <div className="flex justify-between gap-2">
                                        <dt className="font-sans">L1 tx.from (Relayer):</dt>
                                        <dd
                                          className="text-slate-800 dark:text-slate-200"
                                          title={fin.l1TxFrom ?? undefined}
                                        >
                                          {shortenAddress(fin.l1TxFrom, 8, 6)}
                                        </dd>
                                      </div>
                                      <div className="flex justify-between gap-2">
                                        <dt className="font-sans">Portal._tx.sender:</dt>
                                        <dd
                                          className="text-slate-800 dark:text-slate-200"
                                          title={fin.portalTxSender ?? undefined}
                                        >
                                          {fin.portalTxSender
                                            ? shortenAddress(fin.portalTxSender, 8, 6)
                                            : 'Legacy/Direct'}
                                        </dd>
                                      </div>
                                      <div className="flex justify-between gap-2">
                                        <dt className="font-sans">L1CDM xDomainSender:</dt>
                                        <dd
                                          className="text-slate-800 dark:text-slate-200"
                                          title={fin.xDomainSender ?? undefined}
                                        >
                                          {shortenAddress(fin.xDomainSender, 8, 6)}
                                        </dd>
                                      </div>
                                      <div className="flex justify-between gap-2">
                                        <dt className="font-sans">L1SB msg.sender:</dt>
                                        <dd
                                          className="text-slate-800 dark:text-slate-200"
                                          title={fin.l1SbCaller ?? undefined}
                                        >
                                          {shortenAddress(fin.l1SbCaller, 8, 6)}
                                        </dd>
                                      </div>
                                      <div className="flex justify-between gap-2">
                                        <dt className="font-sans">Bridge _from (L2出金元):</dt>
                                        <dd
                                          className="text-slate-800 dark:text-slate-200"
                                          title={fin.bridgeFrom}
                                        >
                                          {shortenAddress(fin.bridgeFrom, 8, 6)}
                                        </dd>
                                      </div>
                                    </dl>
                                  ) : (
                                    <p className="text-slate-500 dark:text-slate-400">
                                      このペアはまだ L1SB 上で出金ファイナライズされた履歴がありません（Finalize 0件）。
                                    </p>
                                  )}
                                </div>

                                <div className="pt-2 flex justify-end">
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      copyText(
                                        `json-${pair.pairId}`,
                                        JSON.stringify(
                                          { ...pair, latestFinalize: fin },
                                          null,
                                          2
                                        )
                                      );
                                    }}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors whitespace-nowrap"
                                  >
                                    {copiedKey === `json-${pair.pairId}` ? (
                                      <>
                                        <Check className="w-3.5 h-3.5 text-emerald-500" />
                                        <span>コピー完了</span>
                                      </>
                                    ) : (
                                      <>
                                        <Copy className="w-3.5 h-3.5" />
                                        <span>このペアのJSONをコピー</span>
                                      </>
                                    )}
                                  </button>
                                </div>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {pageSize > 0 && filteredPairs.length > pageSize && (
          <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
            <span className="tabular-nums">
              全 {filteredPairs.length.toLocaleString()} 件中 先頭{' '}
              {visiblePairs.length.toLocaleString()} 件を表示中
            </span>
            <button
              type="button"
              onClick={() => setPageSize(0)}
              className="font-medium text-slate-900 dark:text-slate-100 hover:underline whitespace-nowrap"
            >
              残りすべてを表示 ({filteredPairs.length.toLocaleString()} 件)
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
