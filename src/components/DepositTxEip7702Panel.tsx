import { Fragment, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  Loader2,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type {
  AccountCodeClassification,
  ChainEndpointMeta,
  DepositTxAnalysisReport,
  DepositTxRecord,
  Eip7702Verdict,
  ProxyMode,
  TokenDepositSummary,
} from '../types/bridge';
import { shortenAddress } from '../lib/chains';
import { inspectTokenDepositHistory } from '../lib/inspector';

interface DepositTxEip7702PanelProps {
  report: DepositTxAnalysisReport;
  l1Chain: ChainEndpointMeta;
  l2Chain: ChainEndpointMeta;
  l1RpcUrl: string;
  l2RpcUrl: string;
  proxyMode: ProxyMode;
  l1SbAddress: string;
  deployBlock: number;
}

type PanelViewMode = 'tokens' | 'txs';
type Eip7702Filter =
  | 'all'
  | 'eip7702'
  | 'delegated_eoa'
  | 'type4'
  | 'standard_eoa'
  | 'contract';
type TokenSortKey =
  | 'cumulativeUsd'
  | 'currentUsd'
  | 'demandUsd'
  | 'balanceToDemand'
  | 'txCount'
  | 'eip7702'
  | 'lastBlock';
type DemandBasis = 'l2Supply' | 'finalized' | 'dailyDeposit';
type TxSortKey = 'amountDesc' | 'blockDesc';

interface DeepTokenCacheEntry {
  records: DepositTxRecord[];
  inspectedTxCount: number;
  eip7702TxCount: number;
  type4SetCodeTxCount: number;
  delegatedEoaTxCount: number;
  standardEoaTxCount: number;
  smartContractTxCount: number;
  observedDelegates: string[];
}

function formatHumanNum(val: string): string {
  const num = Number(val);
  if (!Number.isFinite(num)) return val;
  if (num === 0) return '0';
  if (num > 0 && num < 0.0001) return '< 0.0001';
  if (num >= 1_000_000_000) {
    return num.toLocaleString(undefined, { maximumFractionDigits: 2 });
  }
  return num.toLocaleString(undefined, { maximumFractionDigits: 4 });
}

function formatUsdCompact(usd: number | null): string | null {
  if (usd === null || !Number.isFinite(usd)) return null;
  if (usd >= 1_000_000_000) return `$${(usd / 1_000_000_000).toFixed(2)}B`;
  if (usd >= 1_000_000) return `$${(usd / 1_000_000).toFixed(2)}M`;
  if (usd >= 1_000) return `$${usd.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
  return `$${usd.toFixed(2)}`;
}

function verdictLabel(verdict: Eip7702Verdict): string {
  switch (verdict) {
    case 'TYPE4_AND_DELEGATED':
      return 'EIP-7702 (Type 0x4 + 0xef0100)';
    case 'TYPE4_SETCODE_TX':
      return 'EIP-7702 (Type 0x4 SetCode TX)';
    case 'DELEGATED_EOA':
      return 'EIP-7702 (Delegated EOA 0xef0100)';
    case 'SMART_CONTRACT':
      return 'Contract / Router';
    case 'STANDARD_EOA':
      return '通常 EOA';
    default:
      return '未判定';
  }
}

function matchesEip7702FilterRecord(rec: DepositTxRecord, filter: Eip7702Filter): boolean {
  if (filter === 'all') return true;
  if (filter === 'eip7702') return rec.isEip7702;
  if (filter === 'delegated_eoa') {
    return (
      rec.eip7702Verdict === 'DELEGATED_EOA' ||
      rec.eip7702Verdict === 'TYPE4_AND_DELEGATED'
    );
  }
  if (filter === 'type4') {
    return (
      rec.eip7702Verdict === 'TYPE4_SETCODE_TX' ||
      rec.eip7702Verdict === 'TYPE4_AND_DELEGATED'
    );
  }
  if (filter === 'standard_eoa') return rec.eip7702Verdict === 'STANDARD_EOA';
  if (filter === 'contract') return rec.eip7702Verdict === 'SMART_CONTRACT';
  return true;
}

function AccountClassCell({
  account,
  explorerUrl,
  fallbackAddress,
}: {
  account: AccountCodeClassification | null;
  explorerUrl: string | null;
  fallbackAddress?: string | null;
}) {
  const addr = account?.address ?? fallbackAddress;
  if (!addr) return <span className="text-slate-400">—</span>;

  return (
    <div className="space-y-0.5">
      <div className="flex items-center gap-1.5 font-mono text-[11px]">
        <span className="text-slate-800 dark:text-slate-200">{shortenAddress(addr, 6, 4)}</span>
        {explorerUrl && (
          <a
            href={`${explorerUrl}/address/${addr}`}
            target="_blank"
            rel="noreferrer"
            className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
            title={addr}
          >
            <ExternalLink className="w-3 h-3" />
          </a>
        )}
      </div>
      {account && (
        <div className="text-[11px] font-mono">
          {account.kind === 'EIP7702_DELEGATED_EOA' ? (
            <span className="text-amber-700 dark:text-amber-400 font-semibold">
              7702 Delegate → {shortenAddress(account.delegateAddress, 6, 4)}
            </span>
          ) : account.kind === 'CONTRACT' ? (
            <span className="text-sky-700 dark:text-sky-400">
              Contract ({account.codeSizeBytes.toLocaleString()}B)
            </span>
          ) : (
            <span className="text-slate-500 dark:text-slate-400">EOA (code=0x)</span>
          )}
        </div>
      )}
    </div>
  );
}

export function DepositTxEip7702Panel({
  report,
  l1Chain,
  l2Chain,
  l1RpcUrl,
  l2RpcUrl,
  proxyMode,
  l1SbAddress,
  deployBlock,
}: DepositTxEip7702PanelProps) {
  const [viewMode, setViewMode] = useState<PanelViewMode>('tokens');
  const [eip7702Filter, setEip7702Filter] = useState<Eip7702Filter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortKey, setSortKey] = useState<TokenSortKey>('cumulativeUsd');
  const [demandBasis, setDemandBasis] = useState<DemandBasis>('l2Supply');
  const [txSortKey, setTxSortKey] = useState<TxSortKey>('amountDesc');
  const [pageSize, setPageSize] = useState<number>(60);
  const [expandedTokenAddr, setExpandedTokenAddr] = useState<string | null>(null);
  const [deepCache, setDeepCache] = useState<Record<string, DeepTokenCacheEntry>>({});
  const [loadingTokenAddr, setLoadingTokenAddr] = useState<string | null>(null);
  const [loadErrorByToken, setLoadErrorByToken] = useState<Record<string, string>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const handleCopyText = async (key: string, value: string) => {
    await navigator.clipboard.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1600);
  };

  // Merge deep-inspected per-token stats seamlessly into tokenSummaries
  const mergedTokens = useMemo<TokenDepositSummary[]>(() => {
    return report.tokenSummaries.map((tok) => {
      const deep = deepCache[tok.l1TokenAddress.toLowerCase()];
      if (!deep) return tok;
      return {
        ...tok,
        inspectedTxCount: deep.inspectedTxCount,
        eip7702TxCount: deep.eip7702TxCount,
        type4SetCodeTxCount: deep.type4SetCodeTxCount,
        delegatedEoaTxCount: deep.delegatedEoaTxCount,
        standardEoaTxCount: deep.standardEoaTxCount,
        smartContractTxCount: deep.smartContractTxCount,
        eip7702RatioPct:
          deep.inspectedTxCount > 0
            ? Math.round((deep.eip7702TxCount / deep.inspectedTxCount) * 1000) / 10
            : null,
        observedDelegates: deep.observedDelegates,
        recentDepositTxs: deep.records,
      };
    });
  }, [report.tokenSummaries, deepCache]);

  // Combined TX list across initial inspected TXs + any deep-fetched TXs (deduped)
  const allInspectedTxs = useMemo<DepositTxRecord[]>(() => {
    const map = new Map<string, DepositTxRecord>();
    for (const r of report.recentInspectedTxs) {
      map.set(`${r.txHash.toLowerCase()}:${r.logIndex}`, r);
    }
    for (const entry of Object.values(deepCache)) {
      for (const r of entry.records) {
        map.set(`${r.txHash.toLowerCase()}:${r.logIndex}`, r);
      }
    }
    return Array.from(map.values()).sort(
      (a, b) => b.blockNumber - a.blockNumber || b.logIndex - a.logIndex
    );
  }, [report.recentInspectedTxs, deepCache]);

  const liveSummary = useMemo(() => {
    const delegates = new Set<string>(report.uniqueObservedDelegates);
    let tokensWith7702 = 0;
    for (const tok of mergedTokens) {
      if (tok.eip7702TxCount > 0) tokensWith7702++;
      for (const d of tok.observedDelegates) delegates.add(d);
    }
    return {
      inspectedTxCount: allInspectedTxs.length,
      eip7702TxCount: allInspectedTxs.filter((r) => r.isEip7702).length,
      type4Count: allInspectedTxs.filter(
        (r) =>
          r.eip7702Verdict === 'TYPE4_AND_DELEGATED' || r.eip7702Verdict === 'TYPE4_SETCODE_TX'
      ).length,
      delegatedEoaCount: allInspectedTxs.filter(
        (r) =>
          r.eip7702Verdict === 'TYPE4_AND_DELEGATED' || r.eip7702Verdict === 'DELEGATED_EOA'
      ).length,
      standardEoaCount: allInspectedTxs.filter((r) => r.eip7702Verdict === 'STANDARD_EOA').length,
      smartContractCount: allInspectedTxs.filter((r) => r.eip7702Verdict === 'SMART_CONTRACT')
        .length,
      tokensWith7702,
      observedDelegates: Array.from(delegates),
    };
  }, [allInspectedTxs, mergedTokens, report.uniqueObservedDelegates]);

  const filteredTokens = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = mergedTokens.filter((tok) => {
      if (eip7702Filter === 'eip7702' && tok.eip7702TxCount === 0) return false;
      if (eip7702Filter === 'delegated_eoa' && tok.delegatedEoaTxCount === 0) return false;
      if (eip7702Filter === 'type4' && tok.type4SetCodeTxCount === 0) return false;
      if (eip7702Filter === 'standard_eoa' && tok.standardEoaTxCount === 0) return false;
      if (eip7702Filter === 'contract' && tok.smartContractTxCount === 0) return false;

      if (!q) return true;
      return (
        tok.l1Symbol.toLowerCase().includes(q) ||
        tok.l1Name.toLowerCase().includes(q) ||
        tok.l1TokenAddress.toLowerCase().includes(q) ||
        tok.l2Symbols.some((s) => s.toLowerCase().includes(q)) ||
        tok.l2TokenAddresses.some((a) => a.toLowerCase().includes(q)) ||
        tok.observedDelegates.some((d) => d.toLowerCase().includes(q)) ||
        tok.recentDepositTxs.some(
          (r) =>
            r.txHash.toLowerCase().includes(q) ||
            r.eventFrom.toLowerCase().includes(q) ||
            (r.l1TxFrom?.toLowerCase().includes(q) ?? false)
        )
      );
    });

    const getDemandUsdForSort = (t: TokenDepositSummary): number => {
      if (demandBasis === 'finalized') return t.cumulativeFinalizedUsd ?? -1;
      if (demandBasis === 'dailyDeposit') return t.dailyDepositDemandUsd ?? -1;
      return t.l2TotalSupplyUsd ?? -1;
    };

    const getRatioForSort = (t: TokenDepositSummary): number => {
      if (demandBasis === 'finalized') return t.balanceToFinalizedRatio ?? -1;
      if (demandBasis === 'dailyDeposit') return t.balanceDaysOfDemand ?? -1;
      return t.balanceToL2SupplyRatio ?? -1;
    };

    list.sort((a, b) => {
      if (sortKey === 'cumulativeUsd') {
        const ua = a.cumulativeDepositedUsd ?? -1;
        const ub = b.cumulativeDepositedUsd ?? -1;
        if (ub !== ua) return ub - ua;
        const ca = a.currentDepositBalanceUsd ?? -1;
        const cb = b.currentDepositBalanceUsd ?? -1;
        if (cb !== ca) return cb - ca;
        const numDiff = Number(b.cumulativeDepositedFormatted) - Number(a.cumulativeDepositedFormatted);
        if (Number.isFinite(numDiff) && numDiff !== 0) return numDiff;
        return b.totalDepositTxCount - a.totalDepositTxCount;
      }
      if (sortKey === 'currentUsd') {
        const ua = a.currentDepositBalanceUsd ?? -1;
        const ub = b.currentDepositBalanceUsd ?? -1;
        if (ub !== ua) return ub - ua;
        const numDiff = Number(b.currentDepositBalanceFormatted) - Number(a.currentDepositBalanceFormatted);
        if (Number.isFinite(numDiff) && numDiff !== 0) return numDiff;
        return b.totalDepositTxCount - a.totalDepositTxCount;
      }
      if (sortKey === 'demandUsd') {
        const ua = getDemandUsdForSort(a);
        const ub = getDemandUsdForSort(b);
        if (ub !== ua) return ub - ua;
        return (b.cumulativeDepositedUsd ?? 0) - (a.cumulativeDepositedUsd ?? 0);
      }
      if (sortKey === 'balanceToDemand') {
        const ra = getRatioForSort(a);
        const rb = getRatioForSort(b);
        if (rb !== ra) return rb - ra;
        return (b.currentDepositBalanceUsd ?? 0) - (a.currentDepositBalanceUsd ?? 0);
      }
      if (sortKey === 'txCount') {
        if (b.totalDepositTxCount !== a.totalDepositTxCount) {
          return b.totalDepositTxCount - a.totalDepositTxCount;
        }
        return (b.cumulativeDepositedUsd ?? 0) - (a.cumulativeDepositedUsd ?? 0);
      }
      if (sortKey === 'eip7702') {
        if (b.eip7702TxCount !== a.eip7702TxCount) return b.eip7702TxCount - a.eip7702TxCount;
        return (b.cumulativeDepositedUsd ?? 0) - (a.cumulativeDepositedUsd ?? 0);
      }
      return b.lastDepositBlock - a.lastDepositBlock;
    });

    return list;
  }, [mergedTokens, eip7702Filter, searchQuery, sortKey, demandBasis]);

  const compareTxRecords = (a: DepositTxRecord, b: DepositTxRecord, mode: TxSortKey): number => {
    if (mode === 'amountDesc') {
      const ua = a.amountUsd ?? -1;
      const ub = b.amountUsd ?? -1;
      if (ub !== ua) return ub - ua;
      const numDiff = Number(b.amountFormatted) - Number(a.amountFormatted);
      if (Number.isFinite(numDiff) && numDiff !== 0) return numDiff;
    }
    return b.blockNumber - a.blockNumber || b.logIndex - a.logIndex;
  };

  const filteredTxs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = allInspectedTxs.filter((r) => {
      if (!matchesEip7702FilterRecord(r, eip7702Filter)) return false;
      if (!q) return true;
      return (
        r.txHash.toLowerCase().includes(q) ||
        r.l1Symbol.toLowerCase().includes(q) ||
        r.l1TokenAddress.toLowerCase().includes(q) ||
        r.l2TokenAddress.toLowerCase().includes(q) ||
        r.eventFrom.toLowerCase().includes(q) ||
        (r.l1TxFrom?.toLowerCase().includes(q) ?? false) ||
        (r.eventTo?.toLowerCase().includes(q) ?? false) ||
        r.eip7702DelegateAddresses.some((d) => d.toLowerCase().includes(q))
      );
    });
    list.sort((a, b) => compareTxRecords(a, b, txSortKey));
    return list;
  }, [allInspectedTxs, eip7702Filter, searchQuery, txSortKey]);

  const handleInspectMoreForToken = async (tok: TokenDepositSummary) => {
    const key = tok.l1TokenAddress.toLowerCase();
    if (loadingTokenAddr === key) return;
    setLoadingTokenAddr(key);
    setLoadErrorByToken((prev) => {
      const copy = { ...prev };
      delete copy[key];
      return copy;
    });

    try {
      const l2Map: Record<string, string> = {};
      tok.l2TokenAddresses.forEach((addr, idx) => {
        l2Map[addr.toLowerCase()] = tok.l2Symbols[idx] ?? 'UNKNOWN';
      });
      const res = await inspectTokenDepositHistory({
        l1RpcUrl,
        l2RpcUrl,
        proxyMode,
        l1SbAddress,
        l1TokenAddress: tok.l1TokenAddress,
        l1Symbol: tok.l1Symbol,
        decimals: tok.decimals,
        priceUsd: tok.priceUsd,
        deployBlock,
        latestBlock: l1Chain.latestBlock,
        l2SymbolsByAddress: l2Map,
        limit: 50,
      });
      setDeepCache((prev) => ({
        ...prev,
        [key]: res,
      }));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setLoadErrorByToken((prev) => ({ ...prev, [key]: msg }));
    } finally {
      setLoadingTokenAddr(null);
    }
  };

  const handleCopyVisibleJson = () => {
    const payload =
      viewMode === 'tokens'
        ? {
            l1ChainId: l1Chain.chainId,
            l2ChainId: l2Chain.chainId,
            l1StandardBridge: l1SbAddress,
            filter: eip7702Filter,
            tokenCount: filteredTokens.length,
            tokens: filteredTokens,
          }
        : {
            l1ChainId: l1Chain.chainId,
            l2ChainId: l2Chain.chainId,
            l1StandardBridge: l1SbAddress,
            filter: eip7702Filter,
            txCount: filteredTxs.length,
            transactions: filteredTxs,
          };
    handleCopyText('visible-json', JSON.stringify(payload, null, 2));
  };

  const visibleTokens = filteredTokens.slice(0, pageSize);
  const visibleTxs = filteredTxs.slice(0, pageSize);

  return (
    <section id="deposits-section" className="space-y-4">
      {/* Section Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            03. トークン別 デポジットTXベース集計 &amp; EIP-7702 判定
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            全デポジットイベントからトークン別の累計入金TX数・入金者数・累計デポジット量を算出し、実TXの{' '}
            <code className="font-mono">type=0x4 (authorizationList)</code> 及び{' '}
            <code className="font-mono">eth_getCode</code> の{' '}
            <code className="font-mono">0xef0100</code> Delegation Designator で EIP-7702 を判定しています。
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleCopyVisibleJson}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            {copiedKey === 'visible-json' ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-500" />
                <span>表示データをコピーしました</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>表示中の{viewMode === 'tokens' ? 'トークン集計' : 'TX一覧'}をJSONコピー</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* EIP-7702 KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800">
        <div className="p-4 space-y-1">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            実測検証 デポジットTX
          </div>
          <div className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {liveSummary.inspectedTxCount.toLocaleString()} 件
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            全 {mergedTokens.length.toLocaleString()} トークンから抽出
          </div>
        </div>

        <div className="p-4 space-y-1">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            EIP-7702 検出 TX合計
          </div>
          <div className="text-xl font-bold font-mono tabular-nums text-amber-600 dark:text-amber-400">
            {liveSummary.eip7702TxCount.toLocaleString()} 件
          </div>
          <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            割合{' '}
            {liveSummary.inspectedTxCount > 0
              ? ((liveSummary.eip7702TxCount / liveSummary.inspectedTxCount) * 100).toFixed(1)
              : '0.0'}
            % · {liveSummary.tokensWith7702} トークン
          </div>
        </div>

        <div className="p-4 space-y-1">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            Delegated EOA (0xef0100) / Type 0x4
          </div>
          <div className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {liveSummary.delegatedEoaCount.toLocaleString()} / {liveSummary.type4Count.toLocaleString()}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            委任済アカウント vs SetCode同時実行TX
          </div>
        </div>

        <div className="p-4 space-y-1">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            通常 EOA / Smart Contract
          </div>
          <div className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {liveSummary.standardEoaCount.toLocaleString()} /{' '}
            {liveSummary.smartContractCount.toLocaleString()}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            EOA直接実行 vs Router・AAコントラクト経由
          </div>
        </div>

        <div className="p-4 space-y-1 col-span-2 lg:col-span-1">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            観測された 7702 Delegate 先
          </div>
          <div className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {liveSummary.observedDelegates.length.toLocaleString()} 種類
          </div>
          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
            {liveSummary.observedDelegates.length > 0
              ? liveSummary.observedDelegates
                  .slice(0, 2)
                  .map((d) => shortenAddress(d, 6, 4))
                  .join(', ')
              : '未検出'}
          </div>
        </div>
      </div>

      {/* Observed Delegate Contracts Strip (when detected) */}
      {liveSummary.observedDelegates.length > 0 && (
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-slate-50 dark:bg-slate-900/60 px-4 py-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
          <span className="font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
            <ShieldAlert className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
            <span>検出された EIP-7702 Delegate コントラクト:</span>
          </span>
          {liveSummary.observedDelegates.map((addr) => (
            <span key={addr} className="inline-flex items-center gap-1 font-mono text-[11px] text-slate-800 dark:text-slate-200">
              <span>{addr}</span>
              {l1Chain.explorerUrl && (
                <a
                  href={`${l1Chain.explorerUrl}/address/${addr}`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
              <button
                type="button"
                onClick={() => handleCopyText(`del-${addr}`, addr)}
                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                title="アドレスをコピー"
              >
                {copiedKey === `del-${addr}` ? (
                  <Check className="w-3 h-3 text-emerald-500" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
              </button>
            </span>
          ))}
        </div>
      )}

      {/* View Mode + Filter + Search Controls */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {/* View Mode Tabs */}
          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-xs">
            <button
              type="button"
              onClick={() => {
                setViewMode('tokens');
                setPageSize(60);
              }}
              className={`px-3 py-1.5 font-medium rounded-md transition-colors whitespace-nowrap ${
                viewMode === 'tokens'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              トークン別集計 ({filteredTokens.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setViewMode('txs');
                setPageSize(80);
              }}
              className={`px-3 py-1.5 font-medium rounded-md transition-colors whitespace-nowrap ${
                viewMode === 'txs'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              デポジットTX一覧 ({filteredTxs.length})
            </button>
          </div>

          {/* EIP-7702 Filter Tabs */}
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-xs">
            {(
              [
                { id: 'all', label: 'すべて' },
                { id: 'eip7702', label: `EIP-7702のみ (${liveSummary.eip7702TxCount})` },
                { id: 'delegated_eoa', label: '0xef0100委任EOA' },
                { id: 'type4', label: 'Type 0x4 SetCode' },
                { id: 'standard_eoa', label: '通常EOA' },
                { id: 'contract', label: 'Contract/Router' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setEip7702Filter(tab.id)}
                className={`px-2.5 py-1.5 font-medium rounded-md transition-colors whitespace-nowrap ${
                  eip7702Filter === tab.id
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="relative flex-1 sm:w-64">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="トークン / TX / 入金者 / Delegate検索"
              className="w-full pl-8 pr-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-slate-400"
            />
          </div>

          {viewMode === 'tokens' ? (
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={demandBasis}
                onChange={(e) => setDemandBasis(e.target.value as DemandBasis)}
                className="px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-800 dark:text-slate-200 focus:outline-none"
              >
                <option value="l2Supply">需要基準: L2総供給量 (保有需要)</option>
                <option value="finalized">需要基準: 累計出金額 (Finalize)</option>
                <option value="dailyDeposit">需要基準: 日次入金ペース (/日)</option>
              </select>

              <select
                value={sortKey}
                onChange={(e) => setSortKey(e.target.value as TokenSortKey)}
                className="px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-800 dark:text-slate-200 focus:outline-none"
              >
                <option value="cumulativeUsd">ソート: 累計デポジット金額高い順 (USD)</option>
                <option value="currentUsd">ソート: 現在デポジット残高高い順 (USD)</option>
                <option value="demandUsd">ソート: 需要高い順 (USD)</option>
                <option value="balanceToDemand">ソート: 残高÷需要 高い順</option>
                <option value="txCount">ソート: デポジットTX数順</option>
                <option value="eip7702">ソート: EIP-7702検出数順</option>
                <option value="lastBlock">ソート: 最終ブロック順</option>
              </select>
            </div>
          ) : (
            <select
              value={txSortKey}
              onChange={(e) => setTxSortKey(e.target.value as TxSortKey)}
              className="px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-800 dark:text-slate-200 focus:outline-none"
            >
              <option value="amountDesc">ソート: デポジット金額高い順</option>
              <option value="blockDesc">ソート: 最新ブロック順</option>
            </select>
          )}
        </div>
      </div>

      {/* Main Data Table */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
        {viewMode === 'tokens' ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 pl-4 pr-2 w-8"></th>
                  <th className="py-2.5 px-3">L1 トークン / L2 先</th>
                  <th className="py-2.5 px-3 text-right">累計 Deposit TX / 入金者</th>
                  <th className="py-2.5 px-3 text-right">累計デポジット額</th>
                  <th className="py-2.5 px-3 text-right">現在残高 (L1SB)</th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">
                    需要 (
                    {demandBasis === 'l2Supply'
                      ? 'L2総供給'
                      : demandBasis === 'finalized'
                        ? '累計出金'
                        : '日次入金'}
                    )
                  </th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">残高 ÷ 需要</th>
                  <th className="py-2.5 px-3">EIP-7702 判定結果 (実測TX)</th>
                  <th className="py-2.5 px-3">検出 Delegate / 最終Block</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
                {visibleTokens.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-10 text-center text-slate-500 dark:text-slate-400">
                      条件に一致するトークンが見つかりませんでした。
                    </td>
                  </tr>
                ) : (
                  visibleTokens.map((tok) => {
                    const tokKey = tok.l1TokenAddress.toLowerCase();
                    const isExpanded = expandedTokenAddr === tokKey;
                    const isLoadingMore = loadingTokenAddr === tokKey;
                    const errMsg = loadErrorByToken[tokKey];
                    const cumUsdStr = formatUsdCompact(tok.cumulativeDepositedUsd);
                    const curUsdStr = formatUsdCompact(tok.currentDepositBalanceUsd);
                    const hasDeepCache = Boolean(deepCache[tokKey]);

                    const demandPrimary =
                      demandBasis === 'l2Supply'
                        ? formatUsdCompact(tok.l2TotalSupplyUsd) ??
                          `${formatHumanNum(tok.l2TotalSupplyFormatted)} ${tok.l1Symbol}`
                        : demandBasis === 'finalized'
                          ? formatUsdCompact(tok.cumulativeFinalizedUsd) ??
                            `${formatHumanNum(tok.cumulativeFinalizedFormatted)} ${tok.l1Symbol}`
                          : formatUsdCompact(tok.dailyDepositDemandUsd) !== null
                            ? `${formatUsdCompact(tok.dailyDepositDemandUsd)}/日`
                            : `${formatHumanNum(tok.dailyDepositDemandFormatted)}/日`;

                    const demandSub =
                      demandBasis === 'l2Supply'
                        ? `${formatHumanNum(tok.l2TotalSupplyFormatted)} ${tok.l1Symbol}`
                        : demandBasis === 'finalized'
                          ? `${tok.totalFinalizeTxCount.toLocaleString()} Finalize TX`
                          : `${formatHumanNum(tok.dailyDepositDemandFormatted)} ${tok.l1Symbol}/日`;

                    const ratioValue =
                      demandBasis === 'l2Supply'
                        ? tok.balanceToL2SupplyRatio
                        : demandBasis === 'finalized'
                          ? tok.balanceToFinalizedRatio
                          : tok.balanceDaysOfDemand;

                    const ratioPrimary =
                      ratioValue === null
                        ? '—'
                        : demandBasis === 'dailyDeposit'
                          ? `${ratioValue >= 1000 ? Math.round(ratioValue).toLocaleString() : ratioValue.toFixed(1)} 日分`
                          : `${ratioValue.toFixed(2)}x`;

                    const ratioSub =
                      ratioValue === null
                        ? '需要 0'
                        : demandBasis === 'l2Supply'
                          ? `${(ratioValue * 100).toFixed(1)}%`
                          : demandBasis === 'finalized'
                            ? `残高/${Math.round(tok.totalFinalizeTxCount)}出金`
                            : `稼働 ${tok.activeDays.toLocaleString()}日`;

                    const ratioToneClass =
                      ratioValue === null
                        ? 'text-slate-400'
                        : demandBasis === 'l2Supply'
                          ? ratioValue >= 0.995
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-amber-700 dark:text-amber-400'
                          : 'text-slate-900 dark:text-slate-100';

                    return (
                      <Fragment key={tok.l1TokenAddress}>
                        <tr
                          onClick={() => setExpandedTokenAddr(isExpanded ? null : tokKey)}
                          className={`cursor-pointer transition-colors ${
                            isExpanded
                              ? 'bg-slate-50 dark:bg-slate-800/50'
                              : 'hover:bg-slate-50/80 dark:hover:bg-slate-800/30'
                          }`}
                        >
                          <td className="py-3 pl-4 pr-2 text-slate-400 align-top">
                            {isExpanded ? (
                              <ChevronDown className="w-4 h-4 mt-0.5" />
                            ) : (
                              <ChevronRight className="w-4 h-4 mt-0.5" />
                            )}
                          </td>

                          <td className="py-3 px-3 align-top">
                            <div className="font-semibold text-slate-900 dark:text-slate-100">
                              {tok.l1Symbol}{' '}
                              <span className="font-normal text-slate-500 dark:text-slate-400 text-[11px]">
                                → {tok.l2Symbols.join(', ')}
                              </span>
                            </div>
                            <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                              {shortenAddress(tok.l1TokenAddress, 8, 6)}
                            </div>
                          </td>

                          <td className="py-3 px-3 text-right font-mono tabular-nums align-top">
                            <div className="font-semibold text-slate-900 dark:text-slate-100">
                              {tok.totalDepositTxCount.toLocaleString()} TX
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              {tok.uniqueDepositorCount.toLocaleString()} users
                            </div>
                          </td>

                          <td className="py-3 px-3 text-right font-mono tabular-nums align-top">
                            <div className="text-slate-900 dark:text-slate-100 font-medium">
                              {formatHumanNum(tok.cumulativeDepositedFormatted)} {tok.l1Symbol}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              {cumUsdStr ?? 'USD価格なし'}
                            </div>
                          </td>

                          <td className="py-3 px-3 text-right font-mono tabular-nums align-top">
                            <div className="text-slate-900 dark:text-slate-100 font-medium">
                              {curUsdStr ?? `${formatHumanNum(tok.currentDepositBalanceFormatted)}`}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              {formatHumanNum(tok.currentDepositBalanceFormatted)} {tok.l1Symbol}
                            </div>
                          </td>

                          <td className="py-3 px-3 text-right font-mono tabular-nums align-top whitespace-nowrap">
                            <div className="text-slate-900 dark:text-slate-100 font-medium">
                              {demandPrimary}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              {demandSub}
                            </div>
                          </td>

                          <td className="py-3 px-3 text-right font-mono tabular-nums align-top whitespace-nowrap">
                            <div className={`font-semibold ${ratioToneClass}`}>
                              {ratioPrimary}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              {ratioSub}
                            </div>
                          </td>

                          <td className="py-3 px-3 align-top">
                            {tok.inspectedTxCount === 0 ? (
                              <span className="text-slate-400 text-[11px]">未抽出 (展開で調査)</span>
                            ) : (
                              <div className="space-y-0.5 tabular-nums">
                                <div className="flex items-center gap-1.5 font-medium">
                                  {tok.eip7702TxCount > 0 ? (
                                    <span className="text-amber-700 dark:text-amber-400 inline-flex items-center gap-1">
                                      <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                                      EIP-7702: {tok.eip7702TxCount}/{tok.inspectedTxCount}件 (
                                      {tok.eip7702RatioPct}%)
                                    </span>
                                  ) : (
                                    <span className="text-emerald-700 dark:text-emerald-400 inline-flex items-center gap-1">
                                      <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                                      0/{tok.inspectedTxCount}件 (7702なし)
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                                  EOA:{tok.standardEoaTxCount} · Contract:{tok.smartContractTxCount}
                                  {tok.type4SetCodeTxCount > 0
                                    ? ` · Type4:${tok.type4SetCodeTxCount}`
                                    : ''}
                                  {hasDeepCache ? ' · 拡張済' : ''}
                                </div>
                              </div>
                            )}
                          </td>

                          <td className="py-3 px-3 font-mono text-[11px] align-top">
                            {tok.observedDelegates.length > 0 ? (
                              <div className="text-amber-700 dark:text-amber-400">
                                {tok.observedDelegates
                                  .slice(0, 2)
                                  .map((d) => shortenAddress(d, 6, 4))
                                  .join(', ')}
                              </div>
                            ) : (
                              <div className="text-slate-400">—</div>
                            )}
                            <div className="text-slate-500 dark:text-slate-400 tabular-nums">
                              #{tok.lastDepositBlock.toLocaleString()}
                            </div>
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr className="bg-slate-50/90 dark:bg-slate-950/60">
                            <td colSpan={9} className="p-4 sm:p-5 border-t border-slate-200 dark:border-slate-800 space-y-4">
                              {/* Drawer Action Bar */}
                              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                <div className="space-y-0.5 text-xs">
                                  <div className="font-semibold text-slate-900 dark:text-slate-100">
                                    {tok.l1Symbol} ({tok.l1Name}) — 実測デポジットTX EIP-7702 判定詳細
                                  </div>
                                  <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                                    L1: {tok.l1TokenAddress} · 初回 #{tok.firstDepositBlock.toLocaleString()} → 最新 #{tok.lastDepositBlock.toLocaleString()} · 実Vault残高 {formatHumanNum(tok.currentActualVaultFormatted)} {tok.l1Symbol}
                                  </div>
                                </div>

                                <div className="flex items-center gap-2 shrink-0">
                                  <select
                                    value={txSortKey}
                                    onClick={(e) => e.stopPropagation()}
                                    onChange={(e) => {
                                      e.stopPropagation();
                                      setTxSortKey(e.target.value as TxSortKey);
                                    }}
                                    className="px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md text-slate-800 dark:text-slate-200 focus:outline-none"
                                  >
                                    <option value="amountDesc">デポジット金額高い順</option>
                                    <option value="blockDesc">最新ブロック順</option>
                                  </select>

                                  <button
                                    type="button"
                                    disabled={isLoadingMore}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleInspectMoreForToken(tok);
                                    }}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-60 transition-colors whitespace-nowrap"
                                  >
                                    {isLoadingMore ? (
                                      <>
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                        <span>最新50件を取得中...</span>
                                      </>
                                    ) : (
                                      <>
                                        <RefreshCw className="w-3.5 h-3.5" />
                                        <span>このトークンの最新50件TXを追加判定</span>
                                      </>
                                    )}
                                  </button>
                                </div>
                              </div>

                              {errMsg && (
                                <div className="p-2.5 text-xs font-mono text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 rounded-md">
                                  追加取得エラー: {errMsg}
                                </div>
                              )}

                              {/* Token Deposit TX Subtable */}
                              {tok.recentDepositTxs.length === 0 ? (
                                <div className="text-xs text-slate-500 dark:text-slate-400 py-3">
                                  現在抽出済みのTXはありません。「このトークンの最新50件TXを追加判定」ボタンを押すとオンチェーンから直近50件のデポジットTXを取得して EIP-7702 判定を実行します。
                                </div>
                              ) : (
                                <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900">
                                  <table className="w-full text-left border-collapse text-xs">
                                    <thead>
                                      <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                                        <th className="py-2 px-3">Block / TX Hash</th>
                                        <th className="py-2 px-3 text-right">デポジット数量</th>
                                        <th className="py-2 px-3">tx.from (実行元)</th>
                                        <th className="py-2 px-3">event _from (送金主)</th>
                                        <th className="py-2 px-3">TX Type / 呼出関数</th>
                                        <th className="py-2 px-3">EIP-7702 判定</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                                      {[...tok.recentDepositTxs]
                                        .sort((a, b) => compareTxRecords(a, b, txSortKey))
                                        .map((rec) => (
                                        <tr
                                          key={`${rec.txHash}:${rec.logIndex}`}
                                          className={
                                            rec.isEip7702
                                              ? 'bg-amber-50/40 dark:bg-amber-950/20'
                                              : undefined
                                          }
                                        >
                                          <td className="py-2.5 px-3 font-mono text-[11px] align-top tabular-nums">
                                            <div className="text-slate-500 dark:text-slate-400">
                                              #{rec.blockNumber.toLocaleString()}
                                            </div>
                                            <div className="flex items-center gap-1 text-slate-800 dark:text-slate-200">
                                              <span>{shortenAddress(rec.txHash, 8, 6)}</span>
                                              {l1Chain.explorerUrl && (
                                                <a
                                                  href={`${l1Chain.explorerUrl}/tx/${rec.txHash}`}
                                                  target="_blank"
                                                  rel="noreferrer"
                                                  className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                                                >
                                                  <ExternalLink className="w-3 h-3" />
                                                </a>
                                              )}
                                            </div>
                                          </td>
                                          <td className="py-2.5 px-3 text-right font-mono tabular-nums align-top">
                                            <div className="font-medium text-slate-900 dark:text-slate-100">
                                              {formatHumanNum(rec.amountFormatted)} {rec.l1Symbol}
                                            </div>
                                            {rec.amountUsd !== null && (
                                              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                                ${rec.amountUsd.toLocaleString('en-US', { maximumFractionDigits: 2 })}
                                              </div>
                                            )}
                                          </td>
                                          <td className="py-2.5 px-3 align-top">
                                            <AccountClassCell
                                              account={rec.l1TxFromAccount}
                                              explorerUrl={l1Chain.explorerUrl}
                                              fallbackAddress={rec.l1TxFrom}
                                            />
                                          </td>
                                          <td className="py-2.5 px-3 align-top">
                                            <AccountClassCell
                                              account={rec.eventFromAccount}
                                              explorerUrl={l1Chain.explorerUrl}
                                              fallbackAddress={rec.eventFrom}
                                            />
                                          </td>
                                          <td className="py-2.5 px-3 font-mono text-[11px] align-top">
                                            <div className="text-slate-800 dark:text-slate-200">
                                              type={rec.txType ?? '?'}
                                              {rec.authorizationCount > 0
                                                ? ` · auth=${rec.authorizationCount}`
                                                : ''}
                                            </div>
                                            <div className="text-slate-500 dark:text-slate-400">
                                              {rec.txMethodLabel ?? '—'}
                                            </div>
                                          </td>
                                          <td className="py-2.5 px-3 align-top">
                                            <div
                                              className={`font-medium ${
                                                rec.isEip7702
                                                  ? 'text-amber-700 dark:text-amber-400'
                                                  : rec.eip7702Verdict === 'SMART_CONTRACT'
                                                    ? 'text-sky-700 dark:text-sky-400'
                                                    : 'text-slate-700 dark:text-slate-300'
                                              }`}
                                            >
                                              {verdictLabel(rec.eip7702Verdict)}
                                            </div>
                                            {rec.eip7702DelegateAddresses.length > 0 && (
                                              <div className="text-[11px] font-mono text-amber-700/90 dark:text-amber-400/90">
                                                Delegate:{' '}
                                                {rec.eip7702DelegateAddresses
                                                  .map((d) => shortenAddress(d, 6, 4))
                                                  .join(', ')}
                                              </div>
                                            )}
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              )}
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
        ) : (
          /* TX View Table */
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-4">Block / TX Hash</th>
                  <th className="py-2.5 px-3">トークン &amp; デポジット額</th>
                  <th className="py-2.5 px-3">tx.from (実行元コード)</th>
                  <th className="py-2.5 px-3">event _from / L2 _to</th>
                  <th className="py-2.5 px-3">TX Type / 呼出関数</th>
                  <th className="py-2.5 px-4">EIP-7702 判定結果</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
                {visibleTxs.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-slate-500 dark:text-slate-400">
                      一致するデポジットTXが見つかりませんでした。
                    </td>
                  </tr>
                ) : (
                  visibleTxs.map((rec) => (
                    <tr
                      key={`${rec.txHash}:${rec.logIndex}`}
                      className={
                        rec.isEip7702
                          ? 'bg-amber-50/40 dark:bg-amber-950/20'
                          : 'hover:bg-slate-50/80 dark:hover:bg-slate-800/30'
                      }
                    >
                      <td className="py-3 px-4 font-mono text-[11px] align-top tabular-nums">
                        <div className="text-slate-500 dark:text-slate-400">
                          #{rec.blockNumber.toLocaleString()}
                        </div>
                        <div className="flex items-center gap-1.5 text-slate-900 dark:text-slate-100">
                          <span>{shortenAddress(rec.txHash, 8, 6)}</span>
                          {l1Chain.explorerUrl && (
                            <a
                              href={`${l1Chain.explorerUrl}/tx/${rec.txHash}`}
                              target="_blank"
                              rel="noreferrer"
                              className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                            >
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                      </td>

                      <td className="py-3 px-3 align-top tabular-nums">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          {formatHumanNum(rec.amountFormatted)} {rec.l1Symbol}
                        </div>
                        <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                          {rec.amountUsd !== null
                            ? `$${rec.amountUsd.toLocaleString('en-US', { maximumFractionDigits: 2 })} · `
                            : ''}
                          {rec.eventName === 'ERC20BridgeInitiated' ? 'BridgeInitiated' : 'DepositInitiated'}
                        </div>
                      </td>

                      <td className="py-3 px-3 align-top">
                        <AccountClassCell
                          account={rec.l1TxFromAccount}
                          explorerUrl={l1Chain.explorerUrl}
                          fallbackAddress={rec.l1TxFrom}
                        />
                      </td>

                      <td className="py-3 px-3 align-top space-y-1">
                        <AccountClassCell
                          account={rec.eventFromAccount}
                          explorerUrl={l1Chain.explorerUrl}
                          fallbackAddress={rec.eventFrom}
                        />
                        {rec.l2ToAccount?.kind === 'EIP7702_DELEGATED_EOA' && (
                          <div className="text-[11px] font-mono text-amber-700 dark:text-amber-400">
                            L2 _to 7702 → {shortenAddress(rec.l2ToAccount.delegateAddress, 6, 4)}
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-3 font-mono text-[11px] align-top">
                        <div className="text-slate-900 dark:text-slate-100">
                          type={rec.txType ?? '?'}
                          {rec.authorizationCount > 0 ? ` · auth=${rec.authorizationCount}` : ''}
                        </div>
                        <div className="text-slate-500 dark:text-slate-400">
                          {rec.txMethodLabel ?? '—'}
                        </div>
                      </td>

                      <td className="py-3 px-4 align-top">
                        <div
                          className={`font-semibold ${
                            rec.isEip7702
                              ? 'text-amber-700 dark:text-amber-400'
                              : rec.eip7702Verdict === 'SMART_CONTRACT'
                                ? 'text-sky-700 dark:text-sky-400'
                                : 'text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          {verdictLabel(rec.eip7702Verdict)}
                        </div>
                        {rec.eip7702DelegateAddresses.length > 0 && (
                          <div className="text-[11px] font-mono text-amber-700 dark:text-amber-400">
                            Delegate: {rec.eip7702DelegateAddresses.map((d) => shortenAddress(d, 6, 4)).join(', ')}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination Footer */}
        {((viewMode === 'tokens' && filteredTokens.length > pageSize) ||
          (viewMode === 'txs' && filteredTxs.length > pageSize)) && (
          <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 flex items-center justify-between text-xs text-slate-600 dark:text-slate-400 tabular-nums">
            <span>
              {viewMode === 'tokens'
                ? `${visibleTokens.length} / ${filteredTokens.length} トークン表示中`
                : `${visibleTxs.length} / ${filteredTxs.length} TX表示中`}
            </span>
            <button
              type="button"
              onClick={() => setPageSize((s) => s + 100)}
              className="font-medium text-slate-900 dark:text-slate-100 hover:underline whitespace-nowrap"
            >
              さらに 100 件を表示
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
