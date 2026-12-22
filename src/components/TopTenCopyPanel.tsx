import { useMemo, useState } from 'react';
import { Check, Copy, ExternalLink } from 'lucide-react';
import type { BridgedTokenPair, InspectionResult } from '../types/bridge';
import { shortenAddress } from '../lib/chains';
import { FALLBACK_USD_JPY_RATE, formatJpyCompact } from '../lib/currency';

interface TopTenCopyPanelProps {
  result: InspectionResult;
  usdJpyRate?: number;
}

type TopRankBy = 'usd' | 'deposit_tx' | 'finalize_tx' | 'token_amount';
type CopyFormat = 'summary_text' | 'markdown' | 'tsv' | 'json';

function formatAmount(val: string): string {
  const n = Number(val);
  if (!Number.isFinite(n)) return val;
  if (n === 0) return '0';
  if (Math.abs(n) > 0 && Math.abs(n) < 0.0001) {
    return n > 0 ? '< 0.0001' : '> -0.0001';
  }
  return n.toLocaleString('en-US', { maximumFractionDigits: 4 });
}

function formatSignedAmount(val: string): string {
  const n = Number(val);
  if (!Number.isFinite(n)) return val;
  if (n === 0) return '±0';
  const sign = n > 0 ? '+' : '';
  if (Math.abs(n) < 0.0001) {
    return n > 0 ? '+<0.0001' : '->0.0001';
  }
  return `${sign}${n.toLocaleString('en-US', { maximumFractionDigits: 4 })}`;
}

function formatExactUsd(usd: number | null): string {
  if (usd === null || !Number.isFinite(usd)) return '価格未取得';
  return `$${usd.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatSignedUsd(usd: number | null): string {
  if (usd === null || !Number.isFinite(usd)) return '—';
  const sign = usd > 0 ? '+' : usd < 0 ? '-' : '±';
  return `${sign}$${Math.abs(usd).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function TopTenCopyPanel({
  result,
  usdJpyRate = FALLBACK_USD_JPY_RATE,
}: TopTenCopyPanelProps) {
  const hasUsdData = result.summary.hasUsdValuation;

  const [rankBy, setRankBy] = useState<TopRankBy>(hasUsdData ? 'usd' : 'deposit_tx');
  const [copyFormat, setCopyFormat] = useState<CopyFormat>('summary_text');
  const [copied, setCopied] = useState<boolean>(false);

  const topTenPairs: BridgedTokenPair[] = useMemo(() => {
    const active = result.pairs.filter((p) => p.gate.checks.hasDeposit);
    const base = active.length > 0 ? [...active] : [...result.pairs];

    base.sort((a, b) => {
      if (rankBy === 'usd') {
        const ua = a.depositUsd ?? -1;
        const ub = b.depositUsd ?? -1;
        if (ub !== ua) return ub - ua;
        return b.depositEventCount - a.depositEventCount;
      }
      if (rankBy === 'deposit_tx') {
        if (b.depositEventCount !== a.depositEventCount) {
          return b.depositEventCount - a.depositEventCount;
        }
        return (b.depositUsd ?? 0) - (a.depositUsd ?? 0);
      }
      if (rankBy === 'finalize_tx') {
        if (b.finalizeEventCount !== a.finalizeEventCount) {
          return b.finalizeEventCount - a.finalizeEventCount;
        }
        return (b.depositUsd ?? 0) - (a.depositUsd ?? 0);
      }
      const na = Number(a.depositFormatted);
      const nb = Number(b.depositFormatted);
      return nb - na;
    });

    return base.slice(0, 10);
  }, [result.pairs, rankBy]);

  const topTenStats = useMemo(() => {
    let topDepositUsd = 0;
    let topVaultUsd = 0;
    const seenL1 = new Set<string>();
    for (const p of topTenPairs) {
      if (p.depositUsd !== null) topDepositUsd += p.depositUsd;
      const k = p.l1Token.address.toLowerCase();
      if (!seenL1.has(k)) {
        seenL1.add(k);
        if (p.l1Token.bridgeBalanceUsd !== null) {
          topVaultUsd += p.l1Token.bridgeBalanceUsd;
        }
      }
    }
    const sharePct =
      result.summary.l1SbDepositsTotalUsd && result.summary.l1SbDepositsTotalUsd > 0
        ? (topDepositUsd / result.summary.l1SbDepositsTotalUsd) * 100
        : null;
    return { topDepositUsd, topVaultUsd, sharePct };
  }, [topTenPairs, result.summary.l1SbDepositsTotalUsd]);

  const copyPayloadText = useMemo(() => {
    const sb = result.protocolGates.l1StandardBridge.address;
    const cdm = result.protocolGates.l1CrossDomainMessenger.address;
    const portal = result.protocolGates.optimismPortal.address ?? 'N/A';
    const lockbox = result.protocolGates.optimismPortal.ethLockboxAddress;
    const protoFin = result.protocolGates.latestFinalizeSample;
    const sum = result.summary;

    if (copyFormat === 'json') {
      return JSON.stringify(
        {
          chain: `${result.l1Chain.name} (#${result.l1Chain.latestBlock}) <-> ${result.l2Chain.name} (chainId=${result.l2Chain.chainId})`,
          contracts: {
            L1SB: sb,
            L1CDM: cdm,
            portal,
            ethLockbox: lockbox,
          },
          totals: {
            l1SbActualVaultTotalUsd: sum.l1SbActualVaultTotalUsd,
            l1SbActualVaultTotalUsdFormatted: formatExactUsd(sum.l1SbActualVaultTotalUsd),
            l1SbDepositsTotalUsd: sum.l1SbDepositsTotalUsd,
            l1SbDepositsTotalUsdFormatted: formatExactUsd(sum.l1SbDepositsTotalUsd),
            openGateDepositsUsdFormatted: formatExactUsd(sum.openGateDepositsUsd),
            restrictedGateDepositsUsdFormatted: formatExactUsd(sum.restrictedGateDepositsUsd),
            vaultMinusDepositsDiffUsdFormatted: formatSignedUsd(sum.vaultMinusDepositsUsd),
            top10DepositsUsdFormatted: hasUsdData ? formatExactUsd(topTenStats.topDepositUsd) : null,
            top10SharePct:
              topTenStats.sharePct !== null ? Number(topTenStats.sharePct.toFixed(2)) : null,
            nativeEth: {
              l1SbEth: sum.l1SbEthBalanceFormatted,
              portalEth: sum.portalEthBalanceFormatted,
              ethLockboxEth: sum.ethLockboxBalanceFormatted,
            },
          },
          protocolLatestFinalizeSender: protoFin
            ? {
                txHash: protoFin.txHash,
                blockNumber: protoFin.blockNumber,
                l1TxFrom: protoFin.l1TxFrom,
                portalTxSender: protoFin.portalTxSender,
                xDomainSender: protoFin.xDomainSender,
                l1SbMsgSender: protoFin.l1SbCaller,
                bridgeFrom: protoFin.bridgeFrom,
              }
            : null,
          top10Pairs: topTenPairs.map((p, idx) => ({
            rank: idx + 1,
            pair: `${p.l1Token.symbol} -> ${p.l2Token.symbol}`,
            l1TokenAddress: p.l1Token.address,
            l2TokenAddress: p.l2Token.address,
            decimals: p.l1Token.decimals,
            l1SbActualVaultBalance: p.l1Token.bridgeBalanceFormatted,
            l1SbActualVaultBalanceRaw: p.l1Token.bridgeBalanceRaw,
            l1SbActualVaultUsd:
              p.l1Token.bridgeBalanceUsd !== null
                ? Math.round(p.l1Token.bridgeBalanceUsd * 100) / 100
                : null,
            l1SbDepositBalance: p.depositFormatted,
            l1SbDepositBalanceRaw: p.depositRaw,
            l1SbDepositUsd:
              p.depositUsd !== null ? Math.round(p.depositUsd * 100) / 100 : null,
            vaultMinusDepositsToken: p.vaultSurplusFormatted,
            gateStatus: p.gate.status,
            finalizeCount: p.finalizeEventCount,
            actualFinalizeSender: p.latestFinalize
              ? {
                  txHash: p.latestFinalize.txHash,
                  blockNumber: p.latestFinalize.blockNumber,
                  l1TxFrom: p.latestFinalize.l1TxFrom,
                  portalTxSender: p.latestFinalize.portalTxSender,
                  xDomainSender: p.latestFinalize.xDomainSender,
                  l1SbMsgSender: p.latestFinalize.l1SbCaller,
                  bridgeFrom: p.latestFinalize.bridgeFrom,
                  bridgeTo: p.latestFinalize.bridgeTo,
                }
              : null,
          })),
        },
        null,
        2
      );
    }

    if (copyFormat === 'tsv') {
      const metaRows = [
        `# L1SB 実保管総額(USD)\t${formatExactUsd(sum.l1SbActualVaultTotalUsd)}\tL1SB デポジット総額(USD)\t${formatExactUsd(sum.l1SbDepositsTotalUsd)}\t差額(実保管-デポジット)\t${formatSignedUsd(sum.vaultMinusDepositsUsd)}`,
        [
          'Rank',
          'L1_Symbol',
          'L2_Symbol',
          'L1SB_Actual_Total_Balance(実保管残高)',
          'L1SB_Actual_Total_USD',
          'L1SB_Deposit_Balance(デポジット台帳残高)',
          'L1SB_Deposit_USD',
          'Diff(実保管-デポジット)',
          'L1_Token_Address',
          'L2_Token_Address',
          'Gate_Status',
          'Finalize_Count',
          'Finalize_TxHash',
          'L1_Tx_From(Relayer)',
          'Portal_Tx_Sender(l2Sender)',
          'L1CDM_xDomainSender',
          'L1SB_msg_sender',
          'Bridge_From(L2_User)',
        ].join('\t'),
      ];

      const rows = topTenPairs.map((p, idx) => {
        const fin = p.latestFinalize;
        return [
          idx + 1,
          p.l1Token.symbol,
          p.l2Token.symbol,
          p.l1Token.bridgeBalanceFormatted,
          p.l1Token.bridgeBalanceUsd !== null ? p.l1Token.bridgeBalanceUsd.toFixed(2) : '',
          p.depositFormatted,
          p.depositUsd !== null ? p.depositUsd.toFixed(2) : '',
          p.vaultSurplusFormatted,
          p.l1Token.address,
          p.l2Token.address,
          p.gate.status,
          p.finalizeEventCount,
          fin?.txHash ?? 'NONE',
          fin?.l1TxFrom ?? 'NONE',
          fin?.portalTxSender ?? 'NONE',
          fin?.xDomainSender ?? 'NONE',
          fin?.l1SbCaller ?? 'NONE',
          fin?.bridgeFrom ?? 'NONE',
        ].join('\t');
      });

      return [...metaRows, ...rows].join('\n');
    }

    if (copyFormat === 'markdown') {
      const lines: string[] = [
        `### ${result.l2Chain.name} L1SB 総額・デポジット内訳 & 上位10ペア + 実ファイナライズ sender`,
        `- **L1SB**: \`${sb}\` / **L1CDM**: \`${cdm}\` / **portal**: \`${portal}\``,
        `- **L1 Block**: #${result.l1Chain.latestBlock} / **Protocol Gate**: ${result.protocolGates.verdict}`,
        '',
        '#### 1. L1SB 総額いくらあってデポジットはいくらか（集計明記）',
        `- **L1SB 実保管総額（コントラクト上の \`balanceOf(L1SB)\` 合計）**: **${formatExactUsd(sum.l1SbActualVaultTotalUsd)}**`,
        `- **L1SB デポジット総額（ブリッジ台帳 \`deposits[l1][l2]\` 合計）**: **${formatExactUsd(sum.l1SbDepositsTotalUsd)}**`,
        `  - うち **OPEN（標準引出可能）**: ${formatExactUsd(sum.openGateDepositsUsd)}`,
        `  - うち **RESTRICTED（要確認・制限）**: ${formatExactUsd(sum.restrictedGateDepositsUsd)}`,
        `- **差額（実保管総額 − デポジット総額）**: **${formatSignedUsd(sum.vaultMinusDepositsUsd)}**`,
        `- **上位10ペア デポジット合計**: **${hasUsdData ? formatExactUsd(topTenStats.topDepositUsd) : '—'}**${topTenStats.sharePct !== null ? ` (デポジット全体の ${topTenStats.sharePct.toFixed(2)}%)` : ''}`,
        `- **Native ETH 保管額（別枠）**: L1SB \`${Number(sum.l1SbEthBalanceFormatted).toLocaleString('en-US', { maximumFractionDigits: 4 })} ETH\` / Portal \`${sum.portalEthBalanceFormatted !== null ? Number(sum.portalEthBalanceFormatted).toLocaleString('en-US', { maximumFractionDigits: 4 }) : 'N/A'} ETH\`${sum.ethLockboxBalanceFormatted !== null ? ` / ETHLockbox \`${Number(sum.ethLockboxBalanceFormatted).toLocaleString('en-US', { maximumFractionDigits: 4 })} ETH\`` : ''}`,
      ];
      if (protoFin) {
        lines.push(
          '',
          `#### 2. 実ファイナライズTX (\`${protoFin.txHash}\`) の sender 実測値`,
          `- \`L1 tx.from\` (Relayer EOA): \`${protoFin.l1TxFrom ?? 'N/A'}\``,
          `- \`Portal._tx.sender\` (\`l2Sender\`): \`${protoFin.portalTxSender ?? 'N/A'}\` (L2CDM)`,
          `- \`L1CDM.xDomainSender\` (\`relayMessage._sender\`): \`${protoFin.xDomainSender ?? 'N/A'}\` (L2SB)`,
          `- \`L1SB msg.sender\`: \`${protoFin.l1SbCaller ?? 'N/A'}\` (L1CDM)`,
          `- \`Bridge _from\` (L2出金元): \`${protoFin.bridgeFrom}\``
        );
      }
      lines.push(
        '',
        '#### 3. 上位10トークンペア詳細',
        '| # | ペア | L1SB実保管残高 (総額) | L1SBデポジット残高 (deposits) | L1 Address | L2 Address | Gate | 実Finalize sender (xDomain / Portal / L2 _from / L1 tx.from) |',
        '|---:|---|---:|---:|---|---|---|---|'
      );

      topTenPairs.forEach((p, idx) => {
        const fin = p.latestFinalize;
        const vaultUsd =
          p.l1Token.bridgeBalanceUsd !== null
            ? ` (${formatExactUsd(p.l1Token.bridgeBalanceUsd)})`
            : '';
        const depUsd = p.depositUsd !== null ? ` (${formatExactUsd(p.depositUsd)})` : '';
        const senderDesc = fin
          ? `xDomain:\`${fin.xDomainSender ?? 'N/A'}\` / Portal:\`${fin.portalTxSender ?? 'N/A'}\` / _from:\`${fin.bridgeFrom}\` / tx.from:\`${fin.l1TxFrom ?? 'N/A'}\``
          : 'ファイナライズ実績なし';
        lines.push(
          `| ${idx + 1} | ${p.l1Token.symbol} → ${p.l2Token.symbol} | ${formatAmount(p.l1Token.bridgeBalanceFormatted)}${vaultUsd} | ${formatAmount(p.depositFormatted)}${depUsd} | \`${p.l1Token.address}\` | \`${p.l2Token.address}\` | ${p.gate.status} | ${senderDesc} |`
        );
      });

      return lines.join('\n');
    }

    // Default: summary_text (explicit, unmistakable Japanese report)
    const lines: string[] = [
      `========================================================================`,
      `【${result.l2Chain.name} (ChainID:${result.l2Chain.chainId}) L1SB 総額・デポジット額・上位10ペア・sender 監査結果】`,
      `L1SB ${sb} / L1CDM ${cdm} / portal ${portal}`,
      `計測時点: ${result.l1Chain.name} Block #${result.l1Chain.latestBlock} / Protocol Gate: ${result.protocolGates.verdict}`,
      `========================================================================`,
      `■ 結論：L1SB に総額いくらあって、デポジットはいくらか？`,
      `  ● L1SB 実保管総額 (balanceOf(L1SB) 合計)   : ${formatExactUsd(sum.l1SbActualVaultTotalUsd)}`,
      `  ● L1SB デポジット総額 (deposits[l1][l2]計) : ${formatExactUsd(sum.l1SbDepositsTotalUsd)}`,
      `      ├─ OPEN (標準引出ゲート通過分)         : ${formatExactUsd(sum.openGateDepositsUsd)} (${sum.openGatePairs} ペア)`,
      `      └─ RESTRICTED (要確認・ゲート制限分)   : ${formatExactUsd(sum.restrictedGateDepositsUsd)} (${sum.restrictedGatePairs} ペア)`,
      `  ● 差額 (実保管総額 − デポジット総額)       : ${formatSignedUsd(sum.vaultMinusDepositsUsd)} (直接送金余剰・リベース差等)`,
      `  ● 上位10ペア デポジット合計                : ${hasUsdData ? formatExactUsd(topTenStats.topDepositUsd) : '—'}${topTenStats.sharePct !== null ? ` (デポジット総額の ${topTenStats.sharePct.toFixed(2)}%)` : ''}`,
      `  ※ 価格照合済ユニークL1トークン: ${sum.pricedUniqueTokenCount}銘柄 (有効ペア全${sum.activeDepositPairs}組中、市場価格なしマイナー銘柄 ${sum.unpricedActivePairCount}組)`,
      `  ※ Native ETH (別枠保管): L1SB=${Number(sum.l1SbEthBalanceFormatted).toLocaleString('en-US', { maximumFractionDigits: 4 })} ETH / Portal=${sum.portalEthBalanceFormatted !== null ? Number(sum.portalEthBalanceFormatted).toLocaleString('en-US', { maximumFractionDigits: 4 }) : 'N/A'} ETH${sum.ethLockboxBalanceFormatted !== null ? ` / ETHLockbox(${lockbox})=${Number(sum.ethLockboxBalanceFormatted).toLocaleString('en-US', { maximumFractionDigits: 4 })} ETH` : ''}`,
      `------------------------------------------------------------------------`,
    ];

    if (protoFin) {
      lines.push(
        `■ 実際のファイナライズデータから判明した sender (最新TX: ${protoFin.txHash} @ #${protoFin.blockNumber})`,
        `  1. L1 tx.from (ファイナライズ実行EOA)     : ${protoFin.l1TxFrom ?? 'N/A'}`,
        `  2. Portal._tx.sender (portal.l2Sender)    : ${protoFin.portalTxSender ?? 'N/A'}  [L2CrossDomainMessenger]`,
        `  3. L1CDM xDomainSender (relay._sender)    : ${protoFin.xDomainSender ?? 'N/A'}  [L2StandardBridge]`,
        `  4. L1SB msg.sender (L1SBへの直接呼出元)   : ${protoFin.l1SbCaller ?? 'N/A'}  [L1CrossDomainMessenger]`,
        `  5. L1SB finalize._from (L2での出金元)     : ${protoFin.bridgeFrom}`,
        `------------------------------------------------------------------------`
      );
    }

    lines.push(`■ 上位10トークンペア（実保管残高・デポジット残高・アドレス・sender情報）`);

    topTenPairs.forEach((p, idx) => {
      const fin = p.latestFinalize;
      const vaultUsdStr =
        p.l1Token.bridgeBalanceUsd !== null
          ? ` (${formatExactUsd(p.l1Token.bridgeBalanceUsd)})`
          : '';
      const depUsdStr = p.depositUsd !== null ? ` (${formatExactUsd(p.depositUsd)})` : '';
      lines.push(
        `[${idx + 1}] ${p.l1Token.symbol} -> ${p.l2Token.symbol}  (Gate: ${p.gate.status})`,
        `  ・L1SB 実保管残高 (総額)   : ${formatAmount(p.l1Token.bridgeBalanceFormatted)} ${p.l1Token.symbol}${vaultUsdStr} [raw: ${p.l1Token.bridgeBalanceRaw}]`,
        `  ・L1SB デポジット残高      : ${formatAmount(p.depositFormatted)} ${p.l1Token.symbol}${depUsdStr} [raw: ${p.depositRaw}]`,
        `  ・差額 (実保管 − デポジット): ${formatSignedAmount(p.vaultSurplusFormatted)} ${p.l1Token.symbol}`,
        `  ・L1 Token Address         : ${p.l1Token.address}`,
        `  ・L2 Token Address         : ${p.l2Token.address}`
      );
      if (fin) {
        lines.push(
          `  ・実Finalize実績 (${p.finalizeEventCount}回) : 最新TX ${fin.txHash} (Block #${fin.blockNumber})`,
          `  ・実Finalize sender        : Portal.sender=${fin.portalTxSender ?? 'N/A'} | xDomainSender=${fin.xDomainSender ?? 'N/A'} | L1SB msg.sender=${fin.l1SbCaller ?? 'N/A'} | L2 _from=${fin.bridgeFrom} | L1 tx.from=${fin.l1TxFrom ?? 'N/A'}`
        );
      } else {
        lines.push(`  ・実Finalize実績 (0回)     : L1SB上での出金ファイナライズ履歴なし`);
      }
    });

    return lines.join('\n');
  }, [result, topTenPairs, copyFormat, hasUsdData, topTenStats]);

  const handleCopyAll = async () => {
    await navigator.clipboard.writeText(copyPayloadText);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <section id="top10-section" className="space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            02. 上位10トークンペア（総額・デポジット額・アドレス・sender情報）一括コピペ
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            「L1SB 実保管総額（いくらあるか）」と「デポジット残高（<code className="font-mono">deposits[l1][l2]</code> はいくらか）」、L1/L2アドレス、実ファイナライズ <code className="font-mono">sender</code> を明記して一括コピーします。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleCopyAll}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-red-600 hover:bg-red-700 text-white rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            {copied ? (
              <>
                <Check className="w-4 h-4" />
                <span>総額・デポジット・上位10ペア情報をコピーしました</span>
              </>
            ) : (
              <>
                <Copy className="w-4 h-4" />
                <span>総額＋上位10ペア＋sender情報をまとめてコピー</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Controls: Ranking Criterion & Copy Format */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg">
          {(
            [
              { id: 'usd', label: 'USD評価額順' },
              { id: 'deposit_tx', label: 'デポジットTX数順' },
              { id: 'finalize_tx', label: 'ファイナライズ回数順' },
              { id: 'token_amount', label: 'トークン数量順' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setRankBy(opt.id)}
              className={`px-3 py-1.5 font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                rankBy === opt.id
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg">
          {(
            [
              { id: 'summary_text', label: '整形テキスト' },
              { id: 'markdown', label: 'Markdown表' },
              { id: 'tsv', label: 'TSV (表計算用)' },
              { id: 'json', label: 'JSON' },
            ] as const
          ).map((fmt) => (
            <button
              key={fmt.id}
              type="button"
              onClick={() => setCopyFormat(fmt.id)}
              className={`px-3 py-1.5 font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                copyFormat === fmt.id
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {fmt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Top 10 Visual Table Explicitly Comparing Actual Vault Total vs Deposit Balance */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/80 text-xs font-medium text-slate-500 dark:text-slate-400">
                <th className="py-2.5 pl-4 pr-2 w-10">#</th>
                <th className="py-2.5 px-3 whitespace-nowrap">ペア (L1 → L2)</th>
                <th className="py-2.5 px-3 text-right whitespace-nowrap">
                  L1SB 実保管残高 (総額)
                </th>
                <th className="py-2.5 px-3 text-right whitespace-nowrap">
                  L1SB デポジット残高 (deposits)
                </th>
                <th className="py-2.5 px-3 whitespace-nowrap">L1 / L2 アドレス</th>
                <th className="py-2.5 pl-3 pr-4 whitespace-nowrap">
                  実ファイナライズ sender (Portal / xDomain / _from)
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
              {topTenPairs.map((p, idx) => {
                const fin = p.latestFinalize;
                return (
                  <tr
                    key={p.pairId}
                    className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors align-top"
                  >
                    <td className="py-3 pl-4 pr-2 font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {idx + 1}
                    </td>
                    <td className="py-3 px-3">
                      <div className="font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {p.l1Token.symbol} → {p.l2Token.symbol}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {p.gate.status} · Finalize {p.finalizeEventCount.toLocaleString()}件
                      </div>
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                      <div className="font-medium text-slate-800 dark:text-slate-200">
                        {formatAmount(p.l1Token.bridgeBalanceFormatted)} {p.l1Token.symbol}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {p.l1Token.bridgeBalanceUsd !== null
                          ? `${formatExactUsd(p.l1Token.bridgeBalanceUsd)} (${formatJpyCompact(p.l1Token.bridgeBalanceUsd, usdJpyRate)})`
                          : '—'}
                      </div>
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {formatAmount(p.depositFormatted)} {p.l1Token.symbol}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {p.depositUsd !== null
                          ? `${formatExactUsd(p.depositUsd)} (${formatJpyCompact(p.depositUsd, usdJpyRate)})`
                          : '—'}
                        {' · 差 '}
                        {formatSignedAmount(p.vaultSurplusFormatted)}
                      </div>
                    </td>
                    <td className="py-3 px-3 font-mono text-[11px] space-y-0.5 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      <div>
                        <span className="text-slate-400 dark:text-slate-500 mr-1">L1:</span>
                        {p.l1Token.address}
                      </div>
                      <div>
                        <span className="text-slate-400 dark:text-slate-500 mr-1">L2:</span>
                        {p.l2Token.address}
                      </div>
                    </td>
                    <td className="py-3 pl-3 pr-4 font-mono text-[11px] space-y-0.5 whitespace-nowrap">
                      {fin ? (
                        <>
                          <div className="text-slate-800 dark:text-slate-200">
                            <span className="font-sans text-slate-500 dark:text-slate-400">
                              Portal / xDomain:{' '}
                            </span>
                            {fin.portalTxSender ? shortenAddress(fin.portalTxSender, 6, 4) : 'Legacy'}{' '}
                            / {shortenAddress(fin.xDomainSender, 6, 4)}
                          </div>
                          <div className="flex items-center gap-1.5 text-slate-600 dark:text-slate-400">
                            <span className="font-sans text-slate-500 dark:text-slate-400">
                              _from / tx.from:{' '}
                            </span>
                            <span title={fin.bridgeFrom}>{shortenAddress(fin.bridgeFrom, 6, 4)}</span>
                            <span>/</span>
                            <span title={fin.l1TxFrom ?? undefined}>
                              {shortenAddress(fin.l1TxFrom, 6, 4)}
                            </span>
                            {result.l1Chain.explorerUrl && (
                              <a
                                href={`${result.l1Chain.explorerUrl}/tx/${fin.txHash}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center text-slate-500 hover:text-slate-900 dark:hover:text-white"
                                title={`Finalize TX: ${fin.txHash}`}
                              >
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            )}
                          </div>
                        </>
                      ) : (
                        <span className="font-sans text-slate-400 dark:text-slate-500">
                          ファイナライズ実績なし
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Directly Selectable / Copyable Summary Textarea */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-slate-950 text-slate-100 overflow-hidden">
        <div className="px-4 py-2 border-b border-slate-800 bg-slate-900 flex items-center justify-between text-xs text-slate-400">
          <span>コピペ用出力プレビュー（総額・デポジット額・上位10ペア・sender情報）</span>
          <button
            type="button"
            onClick={handleCopyAll}
            className="inline-flex items-center gap-1.5 font-medium text-slate-200 hover:text-white whitespace-nowrap"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-400" />
                <span>コピー完了</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>全文コピー</span>
              </>
            )}
          </button>
        </div>
        <textarea
          readOnly
          value={copyPayloadText}
          rows={18}
          onFocus={(e) => e.currentTarget.select()}
          className="w-full p-4 text-xs font-mono leading-relaxed bg-slate-950 text-slate-100 focus:outline-none resize-y"
          aria-label="総額・デポジット額・上位10トークンペア・sender情報のコピペ用テキスト"
        />
      </div>
    </section>
  );
}
