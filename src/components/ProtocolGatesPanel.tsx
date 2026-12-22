import { useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  MinusCircle,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { ChainEndpointMeta, ProtocolGateReport } from '../types/bridge';
import { shortenAddress } from '../lib/chains';
import { DEFAULT_ACCT_ADDRESS } from '../lib/inspector';

interface ProtocolGatesPanelProps {
  protocolGates: ProtocolGateReport;
  l1Chain: ChainEndpointMeta;
  l2Chain: ChainEndpointMeta;
  acctAddress?: string;
}

function CopyableAddress({
  label,
  address,
  explorerBaseUrl,
  isTx = false,
  full = false,
}: {
  label?: string;
  address: string | null;
  explorerBaseUrl: string | null;
  isTx?: boolean;
  full?: boolean;
}) {
  const [copied, setCopied] = useState(false);

  if (!address) {
    return <span className="font-mono text-xs text-slate-400 dark:text-slate-500">未検出</span>;
  }

  const handleCopy = async () => {
    await navigator.clipboard.writeText(address);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <span className="inline-flex items-center gap-1.5 font-mono text-xs text-slate-800 dark:text-slate-200">
      {label && (
        <span className="font-sans font-medium text-slate-500 dark:text-slate-400">{label}</span>
      )}
      <span title={address} className={full ? 'break-all' : ''}>
        {full ? address : shortenAddress(address, 10, 7)}
      </span>
      <button
        type="button"
        onClick={handleCopy}
        className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors rounded focus-visible:outline-2 focus-visible:outline-red-600 shrink-0"
        title="コピー"
        aria-label="コピー"
      >
        {copied ? (
          <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
        ) : (
          <Copy className="w-3.5 h-3.5" />
        )}
      </button>
      {explorerBaseUrl && (
        <a
          href={`${explorerBaseUrl}/${isTx ? 'tx' : 'address'}/${address}`}
          target="_blank"
          rel="noopener noreferrer"
          className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors rounded focus-visible:outline-2 focus-visible:outline-red-600 shrink-0"
          title="ブロックエクスプローラで開く"
          aria-label="ブロックエクスプローラで開く"
        >
          <ExternalLink className="w-3.5 h-3.5" />
        </a>
      )}
    </span>
  );
}

function formatSeconds(sec: number | null): string {
  if (sec === null) return '—';
  const days = sec / 86400;
  if (days >= 1 && Number.isInteger(days)) {
    return `${sec.toLocaleString()}s (${days}日)`;
  }
  const hours = sec / 3600;
  if (hours >= 1) {
    return `${sec.toLocaleString()}s (${hours.toFixed(1)}時間)`;
  }
  return `${sec.toLocaleString()}s`;
}

export function ProtocolGatesPanel({
  protocolGates,
  l1Chain,
  l2Chain,
  acctAddress = DEFAULT_ACCT_ADDRESS,
}: ProtocolGatesPanelProps) {
  const [copiedPythonConsts, setCopiedPythonConsts] = useState(false);

  const {
    l1StandardBridge: sb,
    l1CrossDomainMessenger: cdm,
    optimismPortal: portal,
    l2Predeploys,
    latestFinalizeSample: finSample,
  } = protocolGates;

  const pythonConstantsText = [
    `L2_CDM = C('${l2Predeploys.l2CrossDomainMessenger}')`,
    `L2_SB  = C('${l2Predeploys.l2StandardBridge}')`,
    `L2MP   = C('${l2Predeploys.l2ToL1MessagePasser}')`,
    `L1_SB  = C('${sb.address}')`,
    `L1_CDM = C('${cdm.address}')`,
    ...(portal.address ? [`PORTAL = C('${portal.address}')`] : []),
    ...(portal.ethLockboxAddress ? [`ETH_LOCKBOX = C('${portal.ethLockboxAddress}')`] : []),
    `ACCT   = C('${acctAddress || DEFAULT_ACCT_ADDRESS}')`,
  ].join('\n');

  const handleCopyPythonConsts = async () => {
    await navigator.clipboard.writeText(pythonConstantsText);
    setCopiedPythonConsts(true);
    setTimeout(() => setCopiedPythonConsts(false), 1800);
  };

  return (
    <section id="gates-section" className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-baseline lg:justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            01. ブリッジ基盤・プロトコルゲート判定 + 実ファイナライズ sender 検証
          </h2>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600 dark:text-slate-400">
            <CopyableAddress label="L1SB" address={sb.address} explorerBaseUrl={l1Chain.explorerUrl} />
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
              /
            </span>
            <CopyableAddress label="L1CDM" address={cdm.address} explorerBaseUrl={l1Chain.explorerUrl} />
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
              /
            </span>
            <CopyableAddress label="portal" address={portal.address} explorerBaseUrl={l1Chain.explorerUrl} />
          </div>
        </div>

        <div className="flex items-center gap-2 text-sm font-medium shrink-0">
          {protocolGates.verdict === 'OPEN' && (
            <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>プロトコルゲート OPEN (全稼働・配線整合)</span>
            </span>
          )}
          {protocolGates.verdict === 'PAUSED' && (
            <span className="inline-flex items-center gap-1.5 text-red-700 dark:text-red-400">
              <ShieldAlert className="w-4 h-4 shrink-0" />
              <span>プロトコルゲート PAUSED (緊急停止中)</span>
            </span>
          )}
          {protocolGates.verdict === 'PARTIAL' && (
            <span className="inline-flex items-center gap-1.5 text-amber-700 dark:text-amber-400">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>プロトコルゲート PARTIAL (カスタムまたはレガシー構成)</span>
            </span>
          )}
        </div>
      </div>

      {/* 3-Column Contract State Matrix */}
      <div className="grid grid-cols-1 lg:grid-cols-3 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800">
        {/* Column 1: L1StandardBridge */}
        <div className="p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              L1StandardBridge (L1SB)
            </h3>
            <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
              {sb.paused === false ? 'paused: false' : sb.paused === true ? 'paused: true' : 'paused: N/A'}
            </span>
          </div>
          <dl className="space-y-2 text-xs">
            <div className="flex items-center justify-between gap-3">
              <dt className="text-slate-500 dark:text-slate-400">コントラクト</dt>
              <dd>
                <CopyableAddress address={sb.address} explorerBaseUrl={l1Chain.explorerUrl} />
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-slate-500 dark:text-slate-400">デプロイブロック</dt>
              <dd className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                #{sb.deployBlock.toLocaleString()}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-slate-500 dark:text-slate-400">直接ETH保管残高</dt>
              <dd className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                {Number(sb.ethBalanceFormatted).toLocaleString(undefined, {
                  maximumFractionDigits: 6,
                })}{' '}
                ETH
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-slate-500 dark:text-slate-400">messenger()</dt>
              <dd>
                <CopyableAddress address={sb.messenger} explorerBaseUrl={l1Chain.explorerUrl} />
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-slate-500 dark:text-slate-400">otherBridge() (L2)</dt>
              <dd>
                <CopyableAddress address={sb.otherBridge} explorerBaseUrl={l2Chain.explorerUrl} />
              </dd>
            </div>
          </dl>
        </div>

        {/* Column 2: L1CrossDomainMessenger */}
        <div className="p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              L1CrossDomainMessenger
            </h3>
            <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
              {cdm.paused === false
                ? 'paused: false'
                : cdm.paused === true
                  ? 'paused: true'
                  : 'paused: N/A'}
            </span>
          </div>
          <dl className="space-y-2 text-xs">
            <div className="flex items-center justify-between gap-3">
              <dt className="text-slate-500 dark:text-slate-400">コントラクト</dt>
              <dd>
                <CopyableAddress address={cdm.address} explorerBaseUrl={l1Chain.explorerUrl} />
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-slate-500 dark:text-slate-400">portal()</dt>
              <dd>
                <CopyableAddress address={cdm.portal} explorerBaseUrl={l1Chain.explorerUrl} />
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-slate-500 dark:text-slate-400">otherMessenger() (L2)</dt>
              <dd>
                <CopyableAddress
                  address={cdm.otherMessenger}
                  explorerBaseUrl={l2Chain.explorerUrl}
                />
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-slate-500 dark:text-slate-400">superchainConfig()</dt>
              <dd>
                <CopyableAddress
                  address={cdm.superchainConfig}
                  explorerBaseUrl={l1Chain.explorerUrl}
                />
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-slate-500 dark:text-slate-400">L2CDM 逆参照一致</dt>
              <dd className="font-mono text-slate-800 dark:text-slate-200">
                {cdm.otherMessengerMatchesL2Cdm === true
                  ? '一致 (0x4200…0007)'
                  : cdm.otherMessengerMatchesL2Cdm === false
                    ? '不一致'
                    : '未検出'}
              </dd>
            </div>
          </dl>
        </div>

        {/* Column 3: OptimismPortal */}
        <div className="p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              OptimismPortal
            </h3>
            <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
              {portal.paused === false
                ? 'paused: false'
                : portal.paused === true
                  ? 'paused: true'
                  : 'paused: N/A'}
            </span>
          </div>
          <dl className="space-y-2 text-xs">
            <div className="flex items-center justify-between gap-3">
              <dt className="text-slate-500 dark:text-slate-400">コントラクト</dt>
              <dd>
                <CopyableAddress address={portal.address} explorerBaseUrl={l1Chain.explorerUrl} />
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-slate-500 dark:text-slate-400">Portal / Lockbox ETH</dt>
              <dd className="font-mono tabular-nums text-slate-800 dark:text-slate-200 text-right">
                {portal.ethLockboxBalanceFormatted !== null
                  ? `${Number(portal.ethLockboxBalanceFormatted).toLocaleString(undefined, { maximumFractionDigits: 2 })} ETH (Lockbox)`
                  : portal.ethBalanceFormatted !== null
                    ? `${Number(portal.ethBalanceFormatted).toLocaleString(undefined, { maximumFractionDigits: 4 })} ETH`
                    : '—'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-slate-500 dark:text-slate-400">respectedGameType</dt>
              <dd
                className="font-mono tabular-nums text-slate-800 dark:text-slate-200 truncate max-w-[210px]"
                title={portal.respectedGameTypeLabel ?? undefined}
              >
                {portal.respectedGameTypeLabel ?? '—'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-slate-500 dark:text-slate-400">証明待機 / ゲーム確定遅延</dt>
              <dd className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                {formatSeconds(portal.proofMaturityDelaySeconds)} /{' '}
                {formatSeconds(portal.disputeGameFinalityDelaySeconds)}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-slate-500 dark:text-slate-400">guardian()</dt>
              <dd>
                <CopyableAddress address={portal.guardian} explorerBaseUrl={l1Chain.explorerUrl} />
              </dd>
            </div>
          </dl>
        </div>
      </div>

      {/* Actual Finalize Data Sender Breakdown Panel */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-3">
          <div className="space-y-0.5">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              実際のファイナライズデータから検証した sender 内訳 (直近 L1SB 出金完了TX)
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              L1SB の <code className="font-mono">ERC20BridgeFinalized</code> / <code className="font-mono">ERC20WithdrawalFinalized</code> 実トランザクション calldata をデコードし、各レイヤーの実際の <code className="font-mono">sender</code> を表示しています。
            </p>
          </div>
          {finSample && (
            <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 shrink-0">
              <span className="font-mono tabular-nums">Block #{finSample.blockNumber.toLocaleString()}</span>
              <span aria-hidden="true">·</span>
              <CopyableAddress
                label="TX"
                address={finSample.txHash}
                explorerBaseUrl={l1Chain.explorerUrl}
                isTx
              />
            </div>
          )}
        </div>

        {finSample ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4 text-xs">
            <div className="space-y-1">
              <div className="text-slate-500 dark:text-slate-400">
                1. L1 tx.from (Relayer EOA)
              </div>
              <CopyableAddress
                address={finSample.l1TxFrom}
                explorerBaseUrl={l1Chain.explorerUrl}
              />
              <div className="text-[11px] text-slate-400 dark:text-slate-500">
                {finSample.entryFunction ?? 'finalizeWithdrawalTransaction'} 実行者
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-slate-500 dark:text-slate-400">
                2. Portal _tx.sender (l2Sender)
              </div>
              <CopyableAddress
                address={finSample.portalTxSender}
                explorerBaseUrl={l2Chain.explorerUrl}
              />
              <div className="text-[11px] text-slate-400 dark:text-slate-500">
                L2CrossDomainMessenger (0x4200…0007)
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-slate-500 dark:text-slate-400">
                3. L1CDM xDomainSender (_sender)
              </div>
              <CopyableAddress
                address={finSample.xDomainSender}
                explorerBaseUrl={l2Chain.explorerUrl}
              />
              <div className="text-[11px] text-slate-400 dark:text-slate-500">
                L2StandardBridge (0x4200…0010)
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-slate-500 dark:text-slate-400">
                4. L1SB msg.sender (直接呼出元)
              </div>
              <CopyableAddress
                address={finSample.l1SbCaller}
                explorerBaseUrl={l1Chain.explorerUrl}
              />
              <div className="text-[11px] text-slate-400 dark:text-slate-500">
                L1CrossDomainMessenger
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-slate-500 dark:text-slate-400">
                5. Bridge _from (L2出金元ユーザー)
              </div>
              <CopyableAddress
                address={finSample.bridgeFrom}
                explorerBaseUrl={l2Chain.explorerUrl}
              />
              <div className="text-[11px] text-slate-400 dark:text-slate-500">
                受取 to: {shortenAddress(finSample.bridgeTo, 6, 4)}
              </div>
            </div>
          </div>
        ) : (
          <div className="text-xs text-slate-500 dark:text-slate-400">
            この L1StandardBridge 上では ERC20 出金ファイナライズイベントがまだ観測されていません。
          </div>
        )}
      </div>

      {/* Chain-Specific Unified Contract Constants (L2_CDM, L2_SB, L2MP, L1_SB, ACCT) */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="space-y-0.5">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {l2Chain.name} 固有コントラクトアドレス定数 (統一JSON同梱 / Python定数用)
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              L2 プリデプロイ (<code className="font-mono">L2_CDM</code> / <code className="font-mono">L2_SB</code> / <code className="font-mono">L2MP</code>) および選択チェーン固有の <code className="font-mono">L1_SB</code>・<code className="font-mono">L1_CDM</code>・<code className="font-mono">PORTAL</code>・<code className="font-mono">ACCT</code> です。
            </p>
          </div>
          <button
            type="button"
            onClick={handleCopyPythonConsts}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 rounded-md hover:opacity-90 transition-opacity whitespace-nowrap shrink-0"
          >
            {copiedPythonConsts ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-400 dark:text-emerald-600" />
                <span>Python定数をコピーしました</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>Python定数 (C(&apos;...&apos;)) をコピー</span>
              </>
            )}
          </button>
        </div>

        <pre className="p-3.5 text-xs font-mono leading-relaxed bg-slate-950 text-slate-100 rounded-md overflow-x-auto">
          {pythonConstantsText}
        </pre>
      </div>

      {/* Protocol Gate Check Rows */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800">
        {protocolGates.checks.map((chk) => (
          <div
            key={chk.id}
            className="px-4 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs"
          >
            <div className="flex items-center gap-2.5">
              {chk.passed === true && (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              )}
              {chk.passed === false && (
                <AlertTriangle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
              )}
              {chk.passed === null && (
                <MinusCircle className="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0" />
              )}
              <span className="font-medium text-slate-800 dark:text-slate-200">{chk.label}</span>
            </div>
            <span className="font-mono text-slate-500 dark:text-slate-400 break-all sm:text-right">
              {chk.detail}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}
