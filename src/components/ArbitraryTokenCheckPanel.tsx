import { useMemo, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  Check,
  Copy,
  Download,
  Loader2,
  Play,
  Plus,
  Search,
} from 'lucide-react';
import type { InspectionResult, ProxyMode } from '../types/bridge';
import { shortenAddress } from '../lib/chains';
import { formatJpyCompact, formatJpyFull } from '../lib/currency';
import {
  inspectArbitraryTokensUnified,
  type ArbitraryTokenCheckResult,
  type ArbitraryTokenPairSpec,
  type UnifiedAmountMode,
  type UnifiedDestMode,
} from '../lib/inspector';
import { formatUsdCompact, formatUsdFull } from '../lib/unifiedChart';

interface ArbitraryTokenCheckPanelProps {
  l1RpcUrl: string;
  l2RpcUrl: string;
  l1SbOverride: string;
  proxyMode: ProxyMode;
  acctAddress: string;
  usdJpyRate: number;
  result: InspectionResult | null;
  onSendJsonToChart?: (unifiedJson: string) => void;
}

function parsePairsTextarea(text: string): ArbitraryTokenPairSpec[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && !l.startsWith('//'));

  const specs: ArbitraryTokenPairSpec[] = [];
  for (const line of lines) {
    // Support: "0xL1, 0xL2", "0xL1 -> 0xL2", "0xL1 0xL2", or single address "0xL2"
    const addresses = line.match(/0x[a-fA-F0-9]{40}/g);
    if (!addresses || addresses.length === 0) {
      throw new Error(`有効なコントラクトアドレス (0x...) が見つかりません: "${line}"`);
    }
    if (addresses.length >= 2) {
      specs.push({ l1Token: addresses[0], l2Token: addresses[1] });
    } else {
      // Single address -> treat as L2 token (auto-resolves L1 via remoteToken()/l1Token())
      specs.push({ l2Token: addresses[0] });
    }
  }
  return specs;
}

export function ArbitraryTokenCheckPanel({
  l1RpcUrl,
  l2RpcUrl,
  l1SbOverride,
  proxyMode,
  acctAddress,
  usdJpyRate,
  result,
  onSendJsonToChart,
}: ArbitraryTokenCheckPanelProps) {
  const [singleL1, setSingleL1] = useState<string>('');
  const [singleL2, setSingleL2] = useState<string>('');
  const [pairsText, setPairsText] = useState<string>('');
  const [pairSearch, setPairSearch] = useState<string>('');

  const [amountMode, setAmountMode] = useState<UnifiedAmountMode>('finalize_or_cap');
  const [destMode, setDestMode] = useState<UnifiedDestMode>('finalize_or_acct');
  const [includeAddressesHeader, setIncludeAddressesHeader] = useState<boolean>(true);
  const [sequentialOrd, setSequentialOrd] = useState<boolean>(false);

  const [isChecking, setIsChecking] = useState<boolean>(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [checkResult, setCheckResult] = useState<ArbitraryTokenCheckResult | null>(null);
  const [copiedJson, setCopiedJson] = useState<boolean>(false);

  const matchedScannedPairs = useMemo(() => {
    if (!result) return [];
    const q = pairSearch.trim().toLowerCase();
    const list = result.pairs.filter((p) => p.gate.checks.hasDeposit);
    if (!q) return list.slice(0, 8);
    return list
      .filter(
        (p) =>
          p.l1Token.symbol.toLowerCase().includes(q) ||
          p.l2Token.symbol.toLowerCase().includes(q) ||
          p.l1Token.address.toLowerCase().includes(q) ||
          p.l2Token.address.toLowerCase().includes(q)
      )
      .slice(0, 10);
  }, [result, pairSearch]);

  const appendPairLine = (l1Addr?: string, l2Addr?: string) => {
    const line = l1Addr && l2Addr ? `${l1Addr}, ${l2Addr}` : (l2Addr || l1Addr || '').trim();
    if (!line) return;
    setPairsText((prev) => {
      const existing = prev
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (existing.some((e) => e.toLowerCase() === line.toLowerCase())) return prev;
      return existing.length > 0 ? `${existing.join('\n')}\n${line}` : line;
    });
  };

  const handleAddSinglePair = () => {
    const l1 = singleL1.trim();
    const l2 = singleL2.trim();
    if (!l1 && !l2) return;
    appendPairLine(l1 || undefined, l2 || undefined);
    setSingleL1('');
    setSingleL2('');
  };

  const handleRunCheck = async () => {
    if (isChecking) return;
    setCheckError(null);

    try {
      const specs: ArbitraryTokenPairSpec[] = [];
      if (pairsText.trim()) {
        specs.push(...parsePairsTextarea(pairsText));
      }
      if (singleL1.trim() || singleL2.trim()) {
        specs.push({
          l1Token: singleL1.trim() || undefined,
          l2Token: singleL2.trim() || undefined,
        });
      }
      if (specs.length === 0) {
        setCheckError(
          'チェックしたい L1/L2 トークンアドレスを入力するか、ペア行を追加してください。'
        );
        return;
      }

      // If any spec only has L1 address and scan result is loaded, auto-fill known L2 address
      const resolvedSpecs = specs.map((spec) => {
        if (spec.l1Token && !spec.l2Token && result) {
          const match = result.pairs.find(
            (p) => p.l1Token.address.toLowerCase() === spec.l1Token!.toLowerCase()
          );
          if (match) {
            return { l1Token: spec.l1Token, l2Token: match.l2Token.address };
          }
        }
        return spec;
      });

      setIsChecking(true);
      const res = await inspectArbitraryTokensUnified({
        l1RpcUrl,
        l2RpcUrl,
        l1SbOverride,
        proxyMode,
        acctAddress,
        pairsInput: resolvedSpecs,
        amountMode,
        destMode,
        includeAddressesHeader,
        sequentialOrd,
      });
      setCheckResult(res);
    } catch (err) {
      setCheckError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsChecking(false);
    }
  };

  const totalCheckedUsd = useMemo(() => {
    if (!checkResult) return 0;
    return checkResult.tokens.reduce((acc, t) => acc + (t.val > 0 ? t.val : 0), 0);
  }, [checkResult]);

  const handleCopyJson = async () => {
    if (!checkResult) return;
    await navigator.clipboard.writeText(checkResult.unifiedJson);
    setCopiedJson(true);
    setTimeout(() => setCopiedJson(false), 1800);
  };

  const handleDownloadJson = () => {
    if (!checkResult) return;
    const chainSlug = checkResult.chainName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    const blob = new Blob([checkResult.unifiedJson], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `unified-selected-${chainSlug || 'l2'}-chain${checkResult.chainId}-block${checkResult.l1Block}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <section id="arbitrary-check-section" className="space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            任意トークン チェック → 統一フォーマット JSON 出力
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            任意の L1/L2 トークンペア（または L2 トークン単独アドレス）を即座にオンチェーン照会し、全ペア出力と完全に同一の統一フォーマット JSON（USD評価額 降順・日本円換算付）を生成します。
          </p>
        </div>

        <button
          type="button"
          onClick={handleRunCheck}
          disabled={isChecking}
          className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold bg-red-600 hover:bg-red-700 text-white rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
        >
          {isChecking ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>オンチェーン照会中...</span>
            </>
          ) : (
            <>
              <Play className="w-3.5 h-3.5" />
              <span>任意トークンをチェック &amp; JSON生成</span>
            </>
          )}
        </button>
      </div>

      {/* Input Panel */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-5 space-y-4">
        {/* Single Pair Quick Add Row */}
        <div className="grid grid-cols-1 lg:grid-cols-[1fr_1fr_auto] gap-3 items-end">
          <div className="space-y-1">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              L1 トークンアドレス (L2単独指定時は省略可)
            </label>
            <input
              type="text"
              value={singleL1}
              onChange={(e) => setSingleL1(e.target.value)}
              placeholder="0xA0d69E286B938e21CBf7E51D71F6A4c8918f482F"
              className="w-full px-3 py-2 text-xs font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-slate-400"
            />
          </div>

          <div className="space-y-1">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              L2 トークンアドレス (remoteToken から L1 自動逆引き可)
            </label>
            <input
              type="text"
              value={singleL2}
              onChange={(e) => setSingleL2(e.target.value)}
              placeholder="0xCfA3Ef56d303AE4fAabA0592388F19d7C3399FB4"
              className="w-full px-3 py-2 text-xs font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-slate-400"
            />
          </div>

          <button
            type="button"
            onClick={handleAddSinglePair}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>リストに追加</span>
          </button>
        </div>

        {/* Multi-line batch input + Scan picker */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              複数ペア一括リスト (1行1ペア: <code className="font-mono">L1アドレス, L2アドレス</code> または <code className="font-mono">L2アドレス</code>)
            </label>
            <textarea
              value={pairsText}
              onChange={(e) => setPairsText(e.target.value)}
              rows={4}
              spellCheck={false}
              placeholder={`0xdAC17F958D2ee523a2206206994597C13D831ec7, 0x94b008aA00579c1307B0EF2c499aD98a8ce58e58\n0x163f8C2467924be0ae7B5347228CABF260318753, 0xdC6fF44d5d932Cbd77B52E5612Ba0529DC6226F1`}
              className="w-full px-3 py-2 text-xs font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-slate-400"
            />
          </div>

          <div className="space-y-2">
            {/* Options */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
              <div className="space-y-1">
                <label className="block text-[11px] text-slate-500 dark:text-slate-400">
                  amount 算出元
                </label>
                <select
                  value={amountMode}
                  onChange={(e) => setAmountMode(e.target.value as UnifiedAmountMode)}
                  className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md text-slate-900 dark:text-slate-100 focus:outline-none"
                >
                  <option value="finalize_or_cap">直近Finalize (無ければcap)</option>
                  <option value="cap">cap 同額 (deposits)</option>
                  <option value="vault">L1SB 実残高 (balanceOf)</option>
                </select>
              </div>

              <div className="space-y-1">
                <label className="block text-[11px] text-slate-500 dark:text-slate-400">
                  dest 設定
                </label>
                <select
                  value={destMode}
                  onChange={(e) => setDestMode(e.target.value as UnifiedDestMode)}
                  className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md text-slate-900 dark:text-slate-100 focus:outline-none"
                >
                  <option value="finalize_or_acct">Finalize受取先 → ACCT</option>
                  <option value="acct">常に ACCT 固定</option>
                  <option value="l1sb">L1_SB アドレス</option>
                </select>
              </div>

              <div className="space-y-1">
                <label className="block text-[11px] text-slate-500 dark:text-slate-400">
                  固有アドレス / ord
                </label>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setIncludeAddressesHeader((v) => !v)}
                    className={`flex-1 px-2 py-1.5 font-medium border rounded-md whitespace-nowrap ${
                      includeAddressesHeader
                        ? 'bg-slate-900 text-white border-slate-900 dark:bg-slate-100 dark:text-slate-900 dark:border-slate-100'
                        : 'bg-slate-50 text-slate-700 border-slate-200 dark:bg-slate-950 dark:text-slate-300 dark:border-slate-800'
                    }`}
                  >
                    {includeAddressesHeader ? 'addresses有' : '配列のみ'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSequentialOrd((v) => !v)}
                    className={`px-2 py-1.5 font-mono border rounded-md whitespace-nowrap ${
                      sequentialOrd
                        ? 'bg-slate-900 text-white border-slate-900 dark:bg-slate-100 dark:text-slate-900 dark:border-slate-100'
                        : 'bg-slate-50 text-slate-700 border-slate-200 dark:bg-slate-950 dark:text-slate-300 dark:border-slate-800'
                    }`}
                  >
                    ord:{sequentialOrd ? '0..n' : '0'}
                  </button>
                </div>
              </div>
            </div>

            {/* Quick pick from live scan if available */}
            {result && (
              <div className="space-y-1.5 pt-1">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={pairSearch}
                    onChange={(e) => setPairSearch(e.target.value)}
                    placeholder="スキャン済ペアから候補をワンクリック追加 (例: eUSD, USDT, WLD)..."
                    className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
                  />
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {matchedScannedPairs.map((p) => (
                    <button
                      key={p.pairId}
                      type="button"
                      onClick={() => appendPairLine(p.l1Token.address, p.l2Token.address)}
                      className="px-2 py-1 text-[11px] font-mono bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 rounded-md transition-colors whitespace-nowrap"
                      title={`${p.l1Token.symbol}: ${p.l1Token.address} -> ${p.l2Token.address}`}
                    >
                      + {p.l1Token.symbol}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {checkError && (
          <div className="border border-red-300 dark:border-red-900/70 rounded-lg bg-red-50/70 dark:bg-red-950/30 p-3 flex items-start gap-2 text-xs text-red-700 dark:text-red-300">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="font-mono break-all">{checkError}</span>
          </div>
        )}
      </div>

      {/* Checked Output Result */}
      {checkResult && (
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden space-y-0">
          {/* Result Summary Header */}
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="space-y-0.5 text-xs">
              <div className="font-semibold text-slate-900 dark:text-slate-100 font-mono tabular-nums">
                {checkResult.chainName} (Chain ID {checkResult.chainId}) · L1 Block #
                {checkResult.l1Block.toLocaleString()} · {checkResult.tokens.length} ペア照会完了 (
                {(checkResult.durationMs / 1000).toFixed(2)}s)
              </div>
              <div className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                合計 USD評価額: <strong className="text-slate-900 dark:text-slate-100">{formatUsdFull(totalCheckedUsd)}</strong>{' '}
                · 日本円換算:{' '}
                <strong className="text-emerald-700 dark:text-emerald-400">
                  {formatJpyCompact(totalCheckedUsd, usdJpyRate)}
                </strong>{' '}
                ({formatJpyFull(totalCheckedUsd, usdJpyRate)})
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {onSendJsonToChart && (
                <button
                  type="button"
                  onClick={() => onSendJsonToChart(checkResult.unifiedJson)}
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
                    <span>統一JSONをコピー</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={handleDownloadJson}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold bg-red-600 hover:bg-red-700 text-white rounded-lg transition-colors whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>統一JSONを保存</span>
              </button>
            </div>
          </div>

          {/* Checked Table (Sorted USD Desc) */}
          <div className="overflow-x-auto border-b border-slate-200 dark:border-slate-800">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  <th className="py-2 px-4"># / トークン</th>
                  <th className="py-2 px-3">L1 → L2 ペア</th>
                  <th className="py-2 px-3 text-right">deposits (cap)</th>
                  <th className="py-2 px-3 text-right">USD評価額 (降順)</th>
                  <th className="py-2 px-3 text-right">日本円換算</th>
                  <th className="py-2 px-4 text-right">ゲート判定</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {checkResult.tokens.map((item, idx) => (
                  <tr key={item.key} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-2 px-4">
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        #{idx + 1} {item.sym}
                      </div>
                      <div className="font-mono text-[10px] text-slate-400">
                        {item.key} · dec {item.dec}
                      </div>
                    </td>
                    <td className="py-2 px-3 font-mono text-[11px] text-slate-600 dark:text-slate-400">
                      <div>L1: {shortenAddress(item.l1, 8, 6)}</div>
                      <div>L2: {shortenAddress(item.l2, 8, 6)}</div>
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {Number(item.capFormatted).toLocaleString('en-US', {
                          maximumFractionDigits: 4,
                        })}{' '}
                        {item.sym}
                      </div>
                      <div className="text-[10px] text-slate-400">
                        L1SB残高:{' '}
                        {Number(item.bridgeBalanceFormatted).toLocaleString('en-US', {
                          maximumFractionDigits: 2,
                        })}
                      </div>
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                      <div className="font-bold text-slate-900 dark:text-slate-100">
                        {item.val > 0 ? formatUsdFull(item.val) : '$0.00'}
                      </div>
                      <div className="text-[10px] text-slate-400">
                        {item.val > 0 ? formatUsdCompact(item.val) : '価格未取得'}
                      </div>
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                      <div className="font-semibold text-emerald-700 dark:text-emerald-400">
                        {item.val > 0 ? formatJpyCompact(item.val, usdJpyRate) : '—'}
                      </div>
                      <div className="text-[10px] text-slate-400">
                        {item.val > 0 ? formatJpyFull(item.val, usdJpyRate) : '—'}
                      </div>
                    </td>
                    <td className="py-2 px-4 text-right font-mono text-[11px] whitespace-nowrap">
                      <span
                        className={
                          item.gateStatus === 'OPEN'
                            ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                            : item.gateStatus === 'RESTRICTED'
                              ? 'text-amber-700 dark:text-amber-400 font-semibold'
                              : 'text-slate-400'
                        }
                      >
                        {item.gateStatus}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Unified JSON Output Preview */}
          <pre className="p-4 text-xs font-mono leading-relaxed bg-slate-950 text-slate-100 overflow-x-auto max-h-[340px] overflow-y-auto">
            {checkResult.unifiedJson}
          </pre>
        </div>
      )}
    </section>
  );
}
