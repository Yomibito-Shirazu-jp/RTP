import { useMemo, useState } from 'react';
import { Check, Copy, Download, FileSpreadsheet } from 'lucide-react';
import type { InspectionResult } from '../types/bridge';
import {
  buildExportPayload,
  buildPythonAddressConstants,
  buildUnifiedJsonString,
  DEFAULT_ACCT_ADDRESS,
  type ExportDataset,
  type ExportFormat,
  type JsonExportOptions,
  type UnifiedAmountMode,
  type UnifiedDestMode,
} from '../lib/inspector';

interface JsonWorkbenchPanelProps {
  result: InspectionResult;
  acctAddress?: string;
  onAcctAddressChange?: (addr: string) => void;
}

export function JsonWorkbenchPanel({
  result,
  acctAddress: propAcctAddress,
  onAcctAddressChange,
}: JsonWorkbenchPanelProps) {
  const [dataset, setDataset] = useState<ExportDataset>('unified');
  const [format, setFormat] = useState<ExportFormat>('json');
  const [scope, setScope] = useState<JsonExportOptions['scope']>('active_only');
  const [compactSchema, setCompactSchema] = useState<boolean>(false);
  const [localAcctAddress, setLocalAcctAddress] = useState<string>(DEFAULT_ACCT_ADDRESS);
  const [includeAddressesHeader, setIncludeAddressesHeader] = useState<boolean>(true);
  const [amountMode, setAmountMode] = useState<UnifiedAmountMode>('finalize_or_cap');
  const [destMode, setDestMode] = useState<UnifiedDestMode>('finalize_or_acct');
  const [sequentialOrd, setSequentialOrd] = useState<boolean>(false);
  const [showFullPreview, setShowFullPreview] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);
  const [copiedPy, setCopiedPy] = useState<boolean>(false);

  const acctAddress = propAcctAddress ?? localAcctAddress;
  const setAcctAddress = onAcctAddressChange ?? setLocalAcctAddress;

  const unifiedOpts = useMemo(
    () => ({
      acctAddress,
      amountMode,
      destMode,
      includeAddressesHeader,
      sequentialOrd,
    }),
    [acctAddress, amountMode, destMode, includeAddressesHeader, sequentialOrd]
  );

  const exportString = useMemo(() => {
    if (format === 'csv') {
      return buildExportPayload(result, {
        scope,
        compactSchema,
        format: 'csv',
        dataset,
        unified: unifiedOpts,
      });
    }
    if (dataset === 'unified') {
      return buildUnifiedJsonString(result, {
        scope,
        unified: unifiedOpts,
      });
    }
    const payload = buildExportPayload(result, {
      scope,
      compactSchema,
      format: 'json',
      dataset,
      unified: unifiedOpts,
    });
    return JSON.stringify(payload, null, 2);
  }, [result, scope, compactSchema, format, dataset, unifiedOpts]);

  const previewInfo = useMemo(() => {
    const lines = exportString.split('\n');
    const maxPreviewLines = 280;
    const isTruncated = !showFullPreview && lines.length > maxPreviewLines;
    const text = isTruncated ? lines.slice(0, maxPreviewLines).join('\n') : exportString;
    const byteSize = new TextEncoder().encode(exportString).length;
    return {
      text,
      totalLines: lines.length,
      isTruncated,
      kbSize: (byteSize / 1024).toFixed(1),
    };
  }, [exportString, showFullPreview]);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(exportString);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleCopyPythonConsts = async () => {
    const pyText = buildPythonAddressConstants(result, acctAddress);
    await navigator.clipboard.writeText(pyText);
    setCopiedPy(true);
    setTimeout(() => setCopiedPy(false), 1800);
  };

  const chainSlug = result.l2Chain.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

  const filePrefix =
    dataset === 'unified'
      ? `unified-${chainSlug || 'l2'}`
      : dataset === 'token_deposits'
        ? 'l1sb-token-deposits-7702'
        : dataset === 'deposit_txs'
          ? 'l1sb-deposit-txs-7702'
          : 'l1sb-pairs';

  const handleDownloadJson = () => {
    const jsonText =
      format === 'json'
        ? exportString
        : dataset === 'unified'
          ? buildUnifiedJsonString(result, { scope, unified: unifiedOpts })
          : JSON.stringify(
              buildExportPayload(result, {
                scope,
                compactSchema,
                format: 'json',
                dataset,
                unified: unifiedOpts,
              }),
              null,
              2
            );
    const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${filePrefix}-chain${result.l2Chain.chainId}-block${result.l1Chain.latestBlock}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleDownloadCsv = () => {
    const csvText =
      format === 'csv'
        ? exportString
        : buildExportPayload(result, {
            scope,
            compactSchema,
            format: 'csv',
            dataset,
            unified: unifiedOpts,
          });
    const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${filePrefix}-chain${result.l2Chain.chainId}-block${result.l1Chain.latestBlock}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <section id="json-section" className="space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            05. 統一 JSON / CSV ダウンロード（{result.l2Chain.name}）
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400 tabular-nums">
            {format.toUpperCase()} 形式 · 出力サイズ {previewInfo.kbSize} KB ·{' '}
            {previewInfo.totalLines.toLocaleString()} 行 · 固有アドレス (<code className="font-mono">L2_CDM</code> / <code className="font-mono">L2_SB</code> / <code className="font-mono">L2MP</code> / <code className="font-mono">L1_SB</code> / <code className="font-mono">ACCT</code>) + 統一ペア配列
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleCopyPythonConsts}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            {copiedPy ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-500" />
                <span>定数をコピーしました</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>Python定数コピー</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-500" />
                <span>{format.toUpperCase()}をコピーしました</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>{format.toUpperCase()}をコピー</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleDownloadCsv}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
              format === 'csv'
                ? 'bg-red-600 hover:bg-red-700 text-white'
                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>CSV保存</span>
          </button>

          <button
            type="button"
            onClick={handleDownloadJson}
            className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
              format === 'json'
                ? 'bg-red-600 hover:bg-red-700 text-white'
                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Download className="w-3.5 h-3.5" />
            <span>統一JSONをダウンロード</span>
          </button>
        </div>
      </div>

      {/* Dataset Switcher + Format + Schema Controls */}
      <div className="flex flex-col gap-3 text-xs">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          {/* Dataset Tabs */}
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg">
            {(
              [
                { id: 'unified', label: '統一フォーマット (addresses + tokens)' },
                { id: 'pairs', label: '詳細ペア & ゲート監査' },
                { id: 'token_deposits', label: 'トークン別デポジット (7702付)' },
                { id: 'deposit_txs', label: '個別デポジットTX (7702付)' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setDataset(opt.id);
                  setShowFullPreview(false);
                }}
                className={`px-3 py-1.5 font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  dataset === opt.id
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {/* Output Format Switcher (JSON | CSV) */}
            <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg">
              <button
                type="button"
                onClick={() => {
                  setFormat('json');
                  setShowFullPreview(false);
                }}
                className={`px-3 py-1.5 font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  format === 'json'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                JSON
              </button>
              <button
                type="button"
                onClick={() => {
                  setFormat('csv');
                  setShowFullPreview(false);
                }}
                className={`px-3 py-1.5 font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  format === 'csv'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                CSV
              </button>
            </div>

            {dataset === 'unified' && format === 'json' && (
              <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg">
                <button
                  type="button"
                  onClick={() => setIncludeAddressesHeader(true)}
                  className={`px-3 py-1.5 font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    includeAddressesHeader
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  固有アドレス同梱
                </button>
                <button
                  type="button"
                  onClick={() => setIncludeAddressesHeader(false)}
                  className={`px-3 py-1.5 font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    !includeAddressesHeader
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  tokens配列のみ
                </button>
              </div>
            )}

            {/* Schema Granularity Switcher */}
            {(dataset === 'pairs' || dataset === 'token_deposits') && (
              <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg">
                <button
                  type="button"
                  onClick={() => setCompactSchema(false)}
                  className={`px-3 py-1.5 font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    !compactSchema
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  フル監査スキーマ
                </button>
                <button
                  type="button"
                  onClick={() => setCompactSchema(true)}
                  className={`px-3 py-1.5 font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    compactSchema
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  コンパクトスキーマ
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Unified Options Bar */}
        {dataset === 'unified' && (
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3 p-3.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg">
            <div className="space-y-1 md:col-span-2">
              <label className="block font-medium text-slate-600 dark:text-slate-400">
                ACCT アドレス (addresses.ACCT および dest フォールバック)
              </label>
              <input
                type="text"
                value={acctAddress}
                onChange={(e) => setAcctAddress(e.target.value)}
                placeholder={DEFAULT_ACCT_ADDRESS}
                className="w-full px-3 py-1.5 font-mono text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md text-slate-900 dark:text-slate-100 focus:outline-none focus:border-slate-400"
              />
            </div>

            <div className="space-y-1">
              <label className="block font-medium text-slate-600 dark:text-slate-400">
                amount 値の算出元
              </label>
              <select
                value={amountMode}
                onChange={(e) => setAmountMode(e.target.value as UnifiedAmountMode)}
                className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md text-slate-900 dark:text-slate-100 focus:outline-none"
              >
                <option value="finalize_or_cap">直近Finalize額 (無ければ cap)</option>
                <option value="cap">cap 同額 (deposits 残高全額)</option>
                <option value="vault">L1SB 実保管残高 (balanceOf)</option>
              </select>
            </div>

            <div className="space-y-1">
              <label className="block font-medium text-slate-600 dark:text-slate-400">
                dest / ord 設定
              </label>
              <div className="flex items-center gap-2">
                <select
                  value={destMode}
                  onChange={(e) => setDestMode(e.target.value as UnifiedDestMode)}
                  className="flex-1 px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md text-slate-900 dark:text-slate-100 focus:outline-none"
                >
                  <option value="finalize_or_acct">Finalize受取先 → ACCT</option>
                  <option value="acct">常に ACCT 固定</option>
                  <option value="l1sb">L1_SB アドレス</option>
                </select>
                <button
                  type="button"
                  onClick={() => setSequentialOrd((v) => !v)}
                  className={`px-2.5 py-1.5 font-mono border rounded-md whitespace-nowrap ${
                    sequentialOrd
                      ? 'bg-slate-900 text-white border-slate-900 dark:bg-slate-100 dark:text-slate-900 dark:border-slate-100'
                      : 'bg-slate-50 text-slate-700 border-slate-200 dark:bg-slate-950 dark:text-slate-300 dark:border-slate-800'
                  }`}
                  title="ord フィールドを 0 固定にするか連番にするか切替"
                >
                  ord:{sequentialOrd ? '0..n' : '0'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Pair Filter Scope (shown when dataset === 'unified' or 'pairs') */}
        {(dataset === 'unified' || dataset === 'pairs') && (
          <div className="flex flex-wrap items-center gap-1 p-1 self-start bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg">
            {(
              [
                { id: 'active_only', label: 'デポジット残高 > 0 のみ' },
                { id: 'open_only', label: 'OPENのみ' },
                { id: 'restricted_only', label: '要確認・制限のみ' },
                { id: 'all', label: '全列挙ペア (残高0含む)' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setScope(opt.id)}
                className={`px-3 py-1.5 font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  scope === opt.id
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Export Preview Viewport */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-slate-950 text-slate-100 overflow-hidden">
        <pre className="p-4 text-xs font-mono leading-relaxed overflow-x-auto max-h-[520px] overflow-y-auto">
          {previewInfo.text}
          {previewInfo.isTruncated
            ? format === 'csv'
              ? `\n\n# ... 残り ${(previewInfo.totalLines - 280).toLocaleString()} 行はプレビュー省略中 (コピー・保存時は全件出力されます) ...`
              : `\n\n/* ... 残り ${(previewInfo.totalLines - 280).toLocaleString()} 行はプレビュー省略中 (コピー・保存時は全件出力されます) ... */`
            : ''}
        </pre>
        {previewInfo.isTruncated && (
          <div className="px-4 py-2.5 border-t border-slate-800 bg-slate-900 flex items-center justify-between text-xs text-slate-400">
            <span>高速描画のため先頭 280 行をプレビュー表示中</span>
            <button
              type="button"
              onClick={() => setShowFullPreview(true)}
              className="font-medium text-slate-200 hover:text-white hover:underline whitespace-nowrap"
            >
              全 {previewInfo.totalLines.toLocaleString()} 行を展開表示
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
