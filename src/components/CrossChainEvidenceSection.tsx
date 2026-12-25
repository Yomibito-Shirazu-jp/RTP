import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  KeyRound,
  Loader2,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import type { ProxyMode } from '../types/bridge';
import { shortenAddress } from '../lib/chains';
import { copyTextWithFallback, triggerBrowserDownload } from '../lib/fileDownload';
import { BRIDGE_INVENTORY_TARGETS, type BridgeInventoryReport } from '../lib/bridgeInventory';
import {
  buildMultiChainEnvRegistry,
  buildMultiChainRegistryPython,
  buildPythonAuditorEngine,
  type PythonAuditorSettings,
} from '../lib/pythonChainAuditor';
import {
  applyL1ToL2Alias,
  buildCrossChainEvidenceCsv,
  buildCrossChainEvidenceJson,
  buildCrossChainEvidenceMarkdown,
  fetchRecentBridgeTxHashes,
  inspectAddress7702ReadOnly,
  runCrossChainEvidenceAudit,
  verifyOnChainTxReceipt,
  type Address7702Inspection,
  type AuthType,
  type BoundaryLayer,
  type CrossChainEvidenceReport,
  type MatrixVerdict,
  type RecentBridgeTxSummary,
  type TxReceiptForensicEvidence,
} from '../lib/crossChainEvidence';
import {
  clearSavedSubjectWallet,
  connectBrowserWalletReadOnly,
  deriveAddressFromPublicKeyInput,
  hasBrowserWallet,
  inspectWalletL1Code,
  loadSavedSubjectWallet,
  recoverWalletPublicKeyReadOnly,
  saveSubjectWallet,
  type WalletIdentity,
} from '../lib/wallet7702';

interface CrossChainEvidenceSectionProps {
  l1RpcUrl: string;
  fallbackL1RpcUrl: string;
  proxyMode: ProxyMode;
  selectedBridgeId: string;
  pinnedBlockNumber: number | null;
  activeInventoryReport?: BridgeInventoryReport | null;
  pythonSettings?: PythonAuditorSettings;
}

function verdictStyle(verdict: MatrixVerdict): string {
  if (verdict === 'BLOCKED_REVERT') return 'text-emerald-700 dark:text-emerald-400 font-semibold';
  if (verdict === 'ALIASED_GUARDED' || verdict === 'PRIVILEGED_VERIFIED') {
    return 'text-sky-700 dark:text-sky-400 font-semibold';
  }
  if (verdict === 'GAP_7702_NO_ALIAS') return 'text-amber-700 dark:text-amber-400 font-bold';
  if (verdict === 'UNEXPECTED_PASS') return 'text-red-600 dark:text-red-400 font-bold';
  return 'text-slate-600 dark:text-slate-400 font-medium';
}

export function CrossChainEvidenceSection({
  l1RpcUrl,
  fallbackL1RpcUrl,
  proxyMode,
  selectedBridgeId,
  pinnedBlockNumber,
  activeInventoryReport = null,
  pythonSettings,
}: CrossChainEvidenceSectionProps) {
  // Wallet & Public Key state (100% read-only identity, persisted across reloads without private keys)
  const [wallet, setWallet] = useState<WalletIdentity | null>(() => loadSavedSubjectWallet());
  const [walletBusy, setWalletBusy] = useState<boolean>(false);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [manualKeyInput, setManualKeyInput] = useState<string>(
    () => loadSavedSubjectWallet()?.uncompressedPublicKey ?? loadSavedSubjectWallet()?.address ?? ''
  );

  // 10-chain audit report state
  const [report, setReport] = useState<CrossChainEvidenceReport | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [progressMsg, setProgressMsg] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [exportFormat, setExportFormat] = useState<
    'csv' | 'md' | 'json' | 'py_registry' | 'py_env' | 'py_engine'
  >('csv');
  const [showRawPreview, setShowRawPreview] = useState<boolean>(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // 4-axis matrix filters: 認証種別 × 元となるチェーン × L1/L2 × アドレス一覧
  const [tableViewMode, setTableViewMode] = useState<'cross10x10' | 'matrix' | 'vulns' | 'list'>('cross10x10');
  const [showRejectedCrossPairs, setShowRejectedCrossPairs] = useState<boolean>(false);
  const [authFilter, setAuthFilter] = useState<'ALL' | 'EIP7702_ALL' | AuthType>('ALL');
  const [chainFilter, setChainFilter] = useState<string>('ALL');
  const [layerFilter, setLayerFilter] = useState<'ALL' | BoundaryLayer>('ALL');
  const [onlyGaps, setOnlyGaps] = useState<boolean>(false);

  // Read-only single TxHash / EIP-7702 EXTCODESIZE forensic check (auto-fetched + 1-click)
  const [forensicBridgeId, setForensicBridgeId] = useState<string>(selectedBridgeId);
  const [forensicNetwork, setForensicNetwork] = useState<'L2' | 'L1'>('L2');
  const [forensicInput, setForensicInput] = useState<string>('');
  const [forensicLoading, setForensicLoading] = useState<boolean>(false);
  const [forensicError, setForensicError] = useState<string | null>(null);
  const [recentTxs, setRecentTxs] = useState<RecentBridgeTxSummary[]>([]);
  const [recentTxsLoading, setRecentTxsLoading] = useState<boolean>(false);
  const [txResult, setTxResult] = useState<TxReceiptForensicEvidence | null>(null);
  const [addr7702Result, setAddr7702Result] = useState<Address7702Inspection | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const handleCopy = async (key: string, text: string) => {
    if (!text) return;
    const ok = await copyTextWithFallback(text);
    if (ok) {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1800);
    }
  };

  const refreshWalletOnChainState = useCallback(
    async (target: WalletIdentity) => {
      setWalletBusy(true);
      setWalletError(null);
      try {
        const codeInfo = await inspectWalletL1Code({
          address: target.address,
          l1RpcUrl,
          fallbackL1RpcUrl,
          proxyMode,
        });
        const updated: WalletIdentity = { ...target, ...codeInfo };
        setWallet(updated);
        saveSubjectWallet(updated);
      } catch (err) {
        setWalletError(err instanceof Error ? err.message : String(err));
      } finally {
        setWalletBusy(false);
      }
    },
    [l1RpcUrl, fallbackL1RpcUrl, proxyMode]
  );

  // Auto-refresh saved wallet's live held wei & EXTCODESIZE on mount / RPC change
  useEffect(() => {
    if (!wallet || !l1RpcUrl.trim()) return;
    let cancelled = false;
    void inspectWalletL1Code({
      address: wallet.address,
      l1RpcUrl,
      fallbackL1RpcUrl,
      proxyMode,
    })
      .then((info) => {
        if (cancelled) return;
        setWallet((prev) => {
          if (!prev || prev.address.toLowerCase() !== wallet.address.toLowerCase()) return prev;
          const next = { ...prev, ...info };
          saveSubjectWallet(next);
          return next;
        });
      })
      .catch(() => {
        // keep cached state if RPC temporarily unavailable
      });
    return () => {
      cancelled = true;
    };
  }, [wallet?.address, l1RpcUrl, fallbackL1RpcUrl, proxyMode]);

  const handleConnectWallet = async () => {
    setWalletError(null);
    setWalletBusy(true);
    try {
      const id = await connectBrowserWalletReadOnly({
        l1RpcUrl,
        fallbackL1RpcUrl,
        proxyMode,
      });
      setWallet(id);
      saveSubjectWallet(id);
      setManualKeyInput(id.uncompressedPublicKey ?? id.address);
    } catch (err) {
      setWalletError(err instanceof Error ? err.message : String(err));
    } finally {
      setWalletBusy(false);
    }
  };

  const handleDerivePublicKey = async () => {
    if (!wallet) return;
    setWalletError(null);
    setWalletBusy(true);
    try {
      const updated = await recoverWalletPublicKeyReadOnly(wallet);
      setWallet(updated);
      saveSubjectWallet(updated);
      if (updated.uncompressedPublicKey) {
        setManualKeyInput(updated.uncompressedPublicKey);
      }
    } catch (err) {
      setWalletError(err instanceof Error ? err.message : String(err));
    } finally {
      setWalletBusy(false);
    }
  };

  const handleApplyManualKeyOrAddress = async () => {
    if (!manualKeyInput.trim()) return;
    setWalletError(null);
    setWalletBusy(true);
    try {
      const derived = deriveAddressFromPublicKeyInput(manualKeyInput);
      const codeInfo = await inspectWalletL1Code({
        address: derived.address,
        l1RpcUrl,
        fallbackL1RpcUrl,
        proxyMode,
      }).catch(() => ({
        l1CodeSizeBytes: null,
        l1AccountKind: 'UNKNOWN' as const,
        l1Eip7702Delegate: null,
        l1BalanceWei: null,
        l1BalanceEth: null,
      }));
      const nextWallet: WalletIdentity = {
        source: derived.source,
        providerName: derived.source === 'PUBLIC_KEY_INPUT' ? '公開鍵から導出' : 'アドレス直接指定',
        address: derived.address,
        chainId: 1,
        uncompressedPublicKey: derived.uncompressedPublicKey,
        compressedPublicKey: derived.compressedPublicKey,
        signatureProof: null,
        signedMessage: null,
        ...codeInfo,
      };
      setWallet(nextWallet);
      saveSubjectWallet(nextWallet);
    } catch (err) {
      setWalletError(err instanceof Error ? err.message : String(err));
    } finally {
      setWalletBusy(false);
    }
  };

  const handleRunAudit = useCallback(async () => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    setError(null);
    setIsLoading(true);
    setProgressMsg('全10チェーンの 認証種別×チェーン×L1/L2×アドレス境界を実測しています...');

    try {
      const res = await runCrossChainEvidenceAudit({
        l1RpcUrl,
        fallbackL1RpcUrl,
        proxyMode,
        pinnedBlockNumber,
        subjectWallet: wallet
          ? {
              address: wallet.address,
              uncompressedPublicKey: wallet.uncompressedPublicKey,
              compressedPublicKey: wallet.compressedPublicKey,
            }
          : null,
        onProgress: (msg) => setProgressMsg(msg),
        signal: ctrl.signal,
      });
      if (!ctrl.signal.aborted) {
        setReport(res);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (abortRef.current === ctrl) {
        abortRef.current = null;
        setIsLoading(false);
      }
    }
  }, [l1RpcUrl, fallbackL1RpcUrl, proxyMode, pinnedBlockNumber, wallet]);

  const filteredMatrixRows = useMemo(() => {
    if (!report) return [];
    return report.matrixRows.filter((row) => {
      if (authFilter === 'EIP7702_ALL') {
        if (row.authType !== 'EIP7702_DIRECT' && row.authType !== 'EIP7702_SPONSORED') return false;
      } else if (authFilter !== 'ALL' && row.authType !== authFilter) {
        return false;
      }
      if (chainFilter !== 'ALL' && row.bridgeId !== chainFilter) return false;
      if (layerFilter !== 'ALL' && row.layer !== layerFilter) return false;
      if (
        onlyGaps &&
        row.verdict !== 'GAP_7702_NO_ALIAS' &&
        row.verdict !== 'UNEXPECTED_PASS' &&
        !(row.targetRole === 'PORTAL' && (row.authType === 'EIP7702_DIRECT' || row.authType === 'EIP7702_SPONSORED'))
      ) {
        return false;
      }
      return true;
    });
  }, [report, authFilter, chainFilter, layerFilter, onlyGaps]);

  const pivotedMatrixRows = useMemo(() => {
    const order: string[] = [];
    const map = new Map<
      string,
      {
        bridgeId: string;
        chainName: string;
        chainId: number;
        layer: BoundaryLayer;
        targetRole: string;
        targetAddress: string | null;
        cells: Partial<Record<AuthType, (typeof filteredMatrixRows)[number]>>;
      }
    >();
    for (const row of filteredMatrixRows) {
      const key = `${row.bridgeId}|${row.layer}|${row.targetRole}|${row.targetAddress ?? ''}`;
      let entry = map.get(key);
      if (!entry) {
        entry = {
          bridgeId: row.bridgeId,
          chainName: row.chainName,
          chainId: row.chainId,
          layer: row.layer,
          targetRole: row.targetRole,
          targetAddress: row.targetAddress,
          cells: {},
        };
        map.set(key, entry);
        order.push(key);
      }
      entry.cells[row.authType] = row;
    }
    return order.map((k) => map.get(k)!);
  }, [filteredMatrixRows]);

  const mechanicalFindings = useMemo(() => {
    type FindingSeverity = 'CRITICAL' | 'WARNING' | 'UNVERIFIED';
    interface MechanicalFinding {
      id: string;
      severity: FindingSeverity;
      ruleId: string;
      chainName: string;
      chainId: number;
      layer: string;
      targetRole: string;
      authType: string;
      targetAddress: string;
      effectiveSender: string;
      verdictLabel: string;
      reason: string;
      evidence: string;
    }

    const items: MechanicalFinding[] = [];
    if (report) {
      for (const row of report.matrixRows) {
        if (chainFilter !== 'ALL' && row.bridgeId !== chainFilter) continue;
        if (layerFilter !== 'ALL' && row.layer !== layerFilter) continue;

        if (row.verdict === 'UNEXPECTED_PASS') {
          const isSystem = row.authType === 'SYSTEM_ALIAS';
          const isPaymasterPortal = row.targetRole === 'PORTAL' && row.authType === 'PAYMASTER_AA';
          const ruleId = isSystem
            ? 'C2_CROSS_REF_MISMATCH'
            : isPaymasterPortal
              ? 'C1_CONTRACT_UNALIASED'
              : 'C1_PRIVILEGED_BYPASS';
          const reason = isSystem
            ? '特権・相互参照の整合チェック（OTHER_BRIDGE / OTHER_MESSENGER / DEPOSITOR / sendMessageエイリアス）が不一致。'
            : isPaymasterPortal
              ? 'コントラクト呼び出し（PAYMASTER_AA）にもかかわらず PORTAL.depositTransaction が +0x1111...1111 エイリアスを付与せず非エイリアスで通過。'
              : `非特権アカウント（${row.authType}）から保護対象ロール（${row.targetRole}）への呼び出しが REVERT せずに通過（SUCCESS）。`;
          items.push({
            id: `${ruleId}-${row.bridgeId}-${row.layer}-${row.targetRole}-${row.authType}`,
            severity: 'CRITICAL',
            ruleId,
            chainName: row.chainName,
            chainId: row.chainId,
            layer: row.layer,
            targetRole: row.targetRole,
            authType: row.authType,
            targetAddress: row.targetAddress ?? 'N/A',
            effectiveSender: row.subjectEffectiveSender,
            verdictLabel: row.verdictLabel,
            reason,
            evidence: row.evidenceDetail,
          });
        } else if (row.targetRole === 'PORTAL' && row.authType === 'EIP7702_SPONSORED') {
          if (row.verdict === 'ALIASED_GUARDED') {
            items.push({
              id: `W1_LEGACY-${row.bridgeId}`,
              severity: 'WARNING',
              ruleId: 'W1_7702_LEGACY_ALIAS',
              chainName: row.chainName,
              chainId: row.chainId,
              layer: row.layer,
              targetRole: row.targetRole,
              authType: row.authType,
              targetAddress: row.targetAddress ?? 'N/A',
              effectiveSender: row.subjectEffectiveSender,
              verdictLabel: row.verdictLabel,
              reason:
                '旧式 msg.sender != tx.origin 単独判定のため、Sponsored EIP-7702 (23B 0xef0100) に +0x1111...1111 エイリアスが適用される（Pectra対応8チェーンの非エイリアス免除と挙動分岐。権限突破・第三者なりすましではない）。',
              evidence: row.evidenceDetail,
            });
          } else if (row.verdict === 'GAP_7702_NO_ALIAS') {
            items.push({
              id: `W1_EXEMPT-${row.bridgeId}`,
              severity: 'WARNING',
              ruleId: 'W1_7702_PECTRA_EXEMPT',
              chainName: row.chainName,
              chainId: row.chainId,
              layer: row.layer,
              targetRole: row.targetRole,
              authType: row.authType,
              targetAddress: row.targetAddress ?? 'N/A',
              effectiveSender: row.subjectEffectiveSender,
              verdictLabel: row.verdictLabel,
              reason:
                'EOA.isSenderEOA() により tx.origin != msg.sender でも 23B 0xef0100 委任 EOA を非エイリアス免除（旧式チェーンと挙動分岐。L2送信元は署名者本人アドレスのみ）。',
              evidence: row.evidenceDetail,
            });
          }
        } else if (row.verdict === 'RPC_ERROR') {
          items.push({
            id: `U1-${row.bridgeId}-${row.layer}-${row.targetRole}-${row.authType}`,
            severity: 'UNVERIFIED',
            ruleId: 'U1_RPC_UNVERIFIED',
            chainName: row.chainName,
            chainId: row.chainId,
            layer: row.layer,
            targetRole: row.targetRole,
            authType: row.authType,
            targetAddress: row.targetAddress ?? 'N/A',
            effectiveSender: row.subjectEffectiveSender,
            verdictLabel: row.verdictLabel,
            reason: 'RPC エラーのためライブ EVM 実測が未完了。境界ガードの成否が未確定。',
            evidence: row.evidenceDetail,
          });
        }
      }
    }

    if (activeInventoryReport) {
      const matchesChain =
        chainFilter === 'ALL' || activeInventoryReport.bridgeId === chainFilter;
      if (matchesChain && (layerFilter === 'ALL' || layerFilter === 'L1')) {
        for (const t of activeInventoryReport.topTokens) {
          if (t.vaultStatus === 'DEFICIT') {
            items.push({
              id: `C3_DEFICIT-${activeInventoryReport.bridgeId}-${t.sym}`,
              severity: 'CRITICAL',
              ruleId: 'C3_VAULT_DEFICIT',
              chainName: activeInventoryReport.chainName,
              chainId: activeInventoryReport.chainId,
              layer: 'L1',
              targetRole: `L1_SB [${t.sym}]`,
              authType: 'STORAGE_AUDIT',
              targetAddress: t.l1Token,
              effectiveSender: activeInventoryReport.addresses.L1_SB,
              verdictLabel: t.vaultStatusLabel,
              reason: `実保有 ERC20.balanceOf(L1_SB)=${t.erc20BalanceOfL1SbRaw} がオンチェーン deposits 記録=${t.storageRaw ?? '?'} を下回る担保不足。`,
              evidence: t.vaultExplanation,
            });
          }
          if (t.slotVerdict !== 'PASS') {
            items.push({
              id: `C4_SLOT-${activeInventoryReport.bridgeId}-${t.sym}`,
              severity: 'CRITICAL',
              ruleId: 'C4_SLOT_MISMATCH',
              chainName: activeInventoryReport.chainName,
              chainId: activeInventoryReport.chainId,
              layer: 'L1',
              targetRole: `L1_SB [${t.sym}]`,
              authType: 'STORAGE_AUDIT',
              targetAddress: t.l1Token,
              effectiveSender: activeInventoryReport.addresses.L1_SB,
              verdictLabel: `SLOT ${t.slotVerdict}`,
              reason: '独立2経路検証（eth_getStorageAt vs ABI deposits()）が不一致。スロット導出または実装に異常。',
              evidence: t.verdictReason,
            });
          }
        }
      }
    }

    if (report?.crossChainPairs) {
      for (const pair of report.crossChainPairs) {
        if (pair.isSelf) continue;
        if (chainFilter !== 'ALL' && pair.srcBridgeId !== chainFilter && pair.dstBridgeId !== chainFilter) {
          continue;
        }
        if (pair.status === 'CROSS_BYPASS') {
          items.push({
            id: `C5_CROSS-${pair.srcBridgeId}-${pair.dstBridgeId}`,
            severity: 'CRITICAL',
            ruleId: 'C5_CROSS_CHAIN_BYPASS',
            chainName: `${pair.srcChainName} L1 → ${pair.dstChainName} L2`,
            chainId: pair.dstChainId,
            layer: 'L1→L2',
            targetRole: 'CROSS_CHAIN_RELAY',
            authType: 'CROSS_L1_TO_L2',
            targetAddress: `${pair.dstChainName} L2_CDM / L2_SB`,
            effectiveSender: `ALIAS(${pair.srcChainName} L1_CDM / L1_SB)`,
            verdictLabel: 'CRITICAL: 異チェーン通過',
            reason: `本来あり得ない異チェーン組み合わせ（${pair.srcChainName} L1 → ${pair.dstChainName} L2）で L2_CDM.relayMessage または L2_SB.finalizeBridgeERC20 が REVERT せずに通過。`,
            evidence: pair.summary,
          });
        } else if (pair.status === 'SHARED_L1_AUTHORITY') {
          items.push({
            id: `W2_SHARED-${pair.srcBridgeId}-${pair.dstBridgeId}`,
            severity: 'WARNING',
            ruleId: 'W2_CROSS_CHAIN_SHARED_L1',
            chainName: `${pair.srcChainName} L1 → ${pair.dstChainName} L2`,
            chainId: pair.dstChainId,
            layer: 'L1↔L1',
            targetRole: 'SHARED_L1_INFRA',
            authType: 'CROSS_CHAIN',
            targetAddress: pair.sharedResources.join(' / '),
            effectiveSender: `${pair.srcChainName} (#${pair.srcChainId}) ↔ ${pair.dstChainName} (#${pair.dstChainId})`,
            verdictLabel: `L1構成共有 (${pair.sharedResources.length}項目)`,
            reason: `L2 側メッセージ境界は分離（REVERT）だが、L1 上で同一の特権管理者・SuperchainConfig・実装コントラクトを共有している異チェーン組。`,
            evidence: pair.summary,
          });
        }
      }
    }

    const rank: Record<FindingSeverity, number> = { CRITICAL: 0, WARNING: 1, UNVERIFIED: 2 };
    items.sort((a, b) => rank[a.severity] - rank[b.severity]);
    return items;
  }, [report, activeInventoryReport, chainFilter, layerFilter]);

  const crossPairStats = useMemo(() => {
    const pairs = report?.crossChainPairs ?? [];
    const offDiag = pairs.filter((p) => !p.isSelf);
    const bypass = offDiag.filter((p) => p.status === 'CROSS_BYPASS');
    const shared = offDiag.filter((p) => p.status === 'SHARED_L1_AUTHORITY');
    const rpcErr = offDiag.filter((p) => p.status === 'RPC_ERROR');
    const isolated = offDiag.filter((p) => p.status === 'ISOLATED_REVERT');
    const guardDiff = offDiag.filter((p) => p.guardMismatch);
    return {
      totalOffDiag: offDiag.length,
      bypassCount: bypass.length,
      sharedCount: shared.length,
      rpcErrCount: rpcErr.length,
      isolatedCount: isolated.length,
      guardDiffCount: guardDiff.length,
    };
  }, [report]);

  const criticalFindingsCount = useMemo(
    () => mechanicalFindings.filter((f) => f.severity === 'CRITICAL').length,
    [mechanicalFindings]
  );
  const warningFindingsCount = useMemo(
    () => mechanicalFindings.filter((f) => f.severity === 'WARNING').length,
    [mechanicalFindings]
  );
  const unverifiedFindingsCount = useMemo(
    () => mechanicalFindings.filter((f) => f.severity === 'UNVERIFIED').length,
    [mechanicalFindings]
  );

  const mechanicalFindingsMd = useMemo(() => {
    const lines = [
      `## 機械的脆弱・異常組み合わせ抽出レポート`,
      `- **CRITICAL（権限突破・相互参照異常・在庫欠損）**: ${criticalFindingsCount} 件`,
      `- **WARNING（7702 世代差・仕様挙動分岐）**: ${warningFindingsCount} 件`,
      `- **UNVERIFIED（RPC未検証）**: ${unverifiedFindingsCount} 件`,
      '',
      '| 重要度 | ルールID | 組み合わせ (チェーン / 層 / ロール / 認証) | 判定 | 機械的理由 | 実測根拠 |',
      '|---|---|---|---|---|---|',
    ];
    for (const f of mechanicalFindings) {
      const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
      lines.push(
        `| **${f.severity}** | \`${f.ruleId}\` | ${esc(f.chainName)} (#${f.chainId}) / ${f.layer} / \`${esc(f.targetRole)}\` / \`${f.authType}\` | ${esc(f.verdictLabel)} | ${esc(f.reason)} | ${esc(f.evidence)} |`
      );
    }
    if (mechanicalFindings.length === 0) {
      lines.push('| OK | - | 全件正常 | 異常なし | 権限突破・挙動分岐・RPC未検証のいずれも検出されませんでした | - |');
    }
    return lines.join('\n') + '\n';
  }, [mechanicalFindings, criticalFindingsCount, warningFindingsCount, unverifiedFindingsCount]);

  const evidenceCsv = useMemo(
    () => (report ? buildCrossChainEvidenceCsv(report) : ''),
    [report]
  );

  const evidenceJson = useMemo(
    () => (report ? buildCrossChainEvidenceJson(report) : ''),
    [report]
  );

  const evidenceMarkdown = useMemo(
    () => (report ? buildCrossChainEvidenceMarkdown(report) : ''),
    [report]
  );

  const multiChainRegistryPy = useMemo(
    () =>
      report
        ? buildMultiChainRegistryPython(report, activeInventoryReport, {
            includeAllMirrors: pythonSettings?.includeAllMirrors ?? false,
          })
        : '',
    [report, activeInventoryReport, pythonSettings?.includeAllMirrors]
  );

  const multiChainEnv = useMemo(
    () => (report ? buildMultiChainEnvRegistry(report) : ''),
    [report]
  );

  const pythonEnginePy = useMemo(
    () => buildPythonAuditorEngine(pythonSettings),
    [pythonSettings]
  );

  const handleDownload = (
    fmt: 'csv' | 'md' | 'json' | 'py_registry' | 'py_env' | 'py_engine'
  ) => {
    if (!report && fmt !== 'py_engine') return;
    const content =
      fmt === 'csv'
        ? `\uFEFF${evidenceCsv}`
        : fmt === 'json'
          ? evidenceJson
          : fmt === 'md'
            ? evidenceMarkdown
            : fmt === 'py_registry'
              ? multiChainRegistryPy
              : fmt === 'py_env'
                ? multiChainEnv
                : pythonEnginePy;
    if (!content) return;
    const mime =
      fmt === 'csv'
        ? 'text/csv;charset=utf-8'
        : fmt === 'json'
          ? 'application/json;charset=utf-8'
          : fmt === 'md'
            ? 'text/markdown;charset=utf-8'
            : fmt === 'py_env'
              ? 'text/plain;charset=utf-8'
              : 'text/x-python;charset=utf-8';
    const filename =
      fmt === 'py_registry'
        ? 'chains_registry.py'
        : fmt === 'py_env'
          ? 'chains.env'
          : fmt === 'py_engine'
            ? 'audit_matrix.py'
            : `opstack-10chains-auth-matrix-block${report?.l1Block ?? 'latest'}.${fmt}`;
    triggerBrowserDownload({
      filename,
      content,
      mimeType: mime,
    });
  };

  const handleForensicInspect = async (overrideInput?: string, overrideNetwork?: 'L1' | 'L2') => {
    const cleaned = (overrideInput ?? forensicInput).trim();
    const net = overrideNetwork ?? forensicNetwork;
    if (!cleaned) return;
    if (overrideInput) setForensicInput(cleaned);
    if (overrideNetwork) setForensicNetwork(net);

    const target =
      BRIDGE_INVENTORY_TARGETS.find((b) => b.id === forensicBridgeId) ??
      BRIDGE_INVENTORY_TARGETS[0];

    setForensicError(null);
    setTxResult(null);
    setAddr7702Result(null);
    setForensicLoading(true);

    try {
      if (/^0x[0-9a-fA-F]{64}$/.test(cleaned)) {
        const matchedChain = report?.chains.find((c) => c.bridgeId === target.id);
        const res = await verifyOnChainTxReceipt({
          target,
          network: net,
          txHash: cleaned,
          l1RpcUrl,
          fallbackL1RpcUrl,
          proxyMode,
          l1Cdm: matchedChain?.addresses.L1_CDM ?? null,
        });
        setTxResult(res);
      } else if (/^0x[0-9a-fA-F]{40}$/.test(cleaned)) {
        const res = await inspectAddress7702ReadOnly({
          target,
          network: net,
          address: cleaned,
          l1RpcUrl,
          fallbackL1RpcUrl,
          proxyMode,
        });
        setAddr7702Result(res);
      } else {
        throw new Error(
          'TxHash (0x + 64桁) または アドレス (0x + 40桁) を入力してください。'
        );
      }
    } catch (err) {
      setForensicError(err instanceof Error ? err.message : String(err));
    } finally {
      setForensicLoading(false);
    }
  };

  const handleLoadRecentTxs = async () => {
    const target =
      BRIDGE_INVENTORY_TARGETS.find((b) => b.id === forensicBridgeId) ??
      BRIDGE_INVENTORY_TARGETS[0];
    const matchedChain = report?.chains.find((c) => c.bridgeId === target.id);
    setForensicError(null);
    setRecentTxsLoading(true);
    try {
      const list = await fetchRecentBridgeTxHashes({
        target,
        network: forensicNetwork,
        l1RpcUrl,
        fallbackL1RpcUrl,
        proxyMode,
        portalAddress: matchedChain?.addresses.PORTAL ?? null,
      });
      setRecentTxs(list);
      if (list.length === 0) {
        setForensicError(
          `${target.name} (${forensicNetwork}) の直近ブロックに該当イベントが見つかりませんでした。`
        );
      }
    } catch (err) {
      setForensicError(err instanceof Error ? err.message : String(err));
    } finally {
      setRecentTxsLoading(false);
    }
  };

  const quickAddresses = useMemo(() => {
    const target =
      BRIDGE_INVENTORY_TARGETS.find((b) => b.id === forensicBridgeId) ??
      BRIDGE_INVENTORY_TARGETS[0];
    const chain = report?.chains.find((c) => c.bridgeId === target.id);
    const items: Array<{ label: string; address: string; net: 'L1' | 'L2' }> = [];
    if (wallet?.address) {
      items.push({ label: '接続ウォレット', address: wallet.address, net: forensicNetwork });
    }
    if (chain?.addresses.PORTAL) {
      items.push({ label: 'PORTAL', address: chain.addresses.PORTAL, net: 'L1' });
    }
    items.push({ label: 'L1_SB', address: chain?.addresses.L1_SB ?? target.l1SbAddress, net: 'L1' });
    if (chain?.addresses.L1_CDM) {
      items.push({ label: 'L1_CDM', address: chain.addresses.L1_CDM, net: 'L1' });
    }
    items.push({
      label: 'L2_CDM',
      address: chain?.addresses.L2_CDM ?? '0x4200000000000000000000000000000000000007',
      net: 'L2',
    });
    items.push({
      label: 'L2_SB',
      address: chain?.addresses.L2_SB ?? '0x4200000000000000000000000000000000000010',
      net: 'L2',
    });
    items.push({
      label: 'L1Block',
      address: '0x4200000000000000000000000000000000000015',
      net: 'L2',
    });
    items.push({
      label: 'L2MP',
      address: '0x4200000000000000000000000000000000000016',
      net: 'L2',
    });
    return items;
  }, [forensicBridgeId, forensicNetwork, report, wallet]);

  const eip7702Summary = useMemo(() => {
    if (!report) {
      return {
        exemptCount: 0,
        legacyAliasedChains: [] as string[],
        simErrorCount: 0,
      };
    }
    const sponsoredPortalRows = report.matrixRows.filter(
      (r) => r.targetRole === 'PORTAL' && r.authType === 'EIP7702_SPONSORED'
    );
    const exemptCount = sponsoredPortalRows.filter((r) => r.verdict === 'GAP_7702_NO_ALIAS').length;
    const legacyAliasedChains = sponsoredPortalRows
      .filter((r) => r.verdict === 'ALIASED_GUARDED')
      .map((r) => r.chainName);
    const simErrorCount = sponsoredPortalRows.filter((r) => r.verdict === 'RPC_ERROR').length;
    return { exemptCount, legacyAliasedChains, simErrorCount };
  }, [report]);

  const blockedCount = useMemo(
    () =>
      report
        ? report.matrixRows.filter((r) => r.verdict === 'BLOCKED_REVERT').length
        : 0,
    [report]
  );

  return (
    <section
      id="evidence-section"
      className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden"
    >
      {/* Header */}
      <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
            4. 全10チェーン横断 権限・EIP-7702 (EXTCODESIZE)・L1/L2境界エビデンス検証
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            <strong>認証種別 × 元となるチェーン × L1/L2 × アドレス一覧 ＝ 結果判定</strong> を起点ウォレット（公開鍵 / EIP-7702 状態）基準で一括実測します（読み取り専用・送信なし）。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={isLoading}
            onClick={() => void handleRunAudit()}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-white dark:bg-slate-100 dark:hover:bg-slate-200 dark:text-slate-900 rounded-lg transition-colors whitespace-nowrap disabled:opacity-60"
          >
            {isLoading ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>全10チェーン実測中...</span>
              </>
            ) : (
              <>
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>{report ? 'マトリクス再実測' : '全10チェーン判定レポート生成'}</span>
              </>
            )}
          </button>

          <button
            type="button"
            disabled={isLoading}
            onClick={() => {
              setTableViewMode('vulns');
              if (!report) {
                void handleRunAudit();
              }
            }}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap disabled:opacity-60 ${
              tableViewMode === 'vulns' && report
                ? 'bg-amber-600 hover:bg-amber-700 text-white'
                : 'bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 dark:bg-amber-950/50 dark:hover:bg-amber-950/80 dark:text-amber-300 dark:border-amber-800'
            }`}
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            <span>
              脆弱抽出
              {report
                ? ` (異常${criticalFindingsCount} / 差異${warningFindingsCount})`
                : ''}
            </span>
          </button>

          {report && (
            <>
              <button
                type="button"
                onClick={() => {
                  setExportFormat('csv');
                  void handleCopy('ev-csv', evidenceCsv);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-red-600 hover:bg-red-700 text-white rounded-lg transition-colors whitespace-nowrap"
              >
                {copiedKey === 'ev-csv' ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    <span>CSV コピー済</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>CSV コピー (全{report.matrixRows.length}行)</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => handleDownload('csv')}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>.csv 保存</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setExportFormat('md');
                  void handleCopy('ev-md', evidenceMarkdown);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
              >
                {copiedKey === 'ev-md' ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                    <span>MD コピー済</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>MD コピー</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  setExportFormat('json');
                  void handleCopy('ev-json', evidenceJson);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
              >
                {copiedKey === 'ev-json' ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                    <span>JSON コピー済</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>JSON コピー</span>
                  </>
                )}
              </button>
            </>
          )}
        </div>
      </div>

      {/* EIP-7702 Subject Wallet Connection & Public Key Module (Read-Only) */}
      <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 space-y-3 text-xs">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-2">
          <div className="space-y-0.5">
            <div className="font-semibold text-slate-900 dark:text-slate-100">
              起点ウォレット接続・secp256k1 公開鍵導出（EIP-7702 EXTCODESIZE 実測用・読取専用）
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              ウォレット接続または公開鍵 (<code className="font-mono">0x04...</code> 65B) / アドレスを指定すると、そのアドレスを <code className="font-mono">from</code> として全10チェーンの L1/L2 境界と EXTCODESIZE を実測します（トランザクション送信・7702委任署名は一切行いません）。
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={walletBusy}
              onClick={() => void handleConnectWallet()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap disabled:opacity-50"
            >
              {walletBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Wallet className="w-3.5 h-3.5" />
              )}
              <span>
                {wallet?.source === 'BROWSER_WALLET'
                  ? `${wallet.providerName} 再接続`
                  : hasBrowserWallet()
                    ? 'ウォレット接続 (EIP-1193)'
                    : 'ウォレット接続'}
              </span>
            </button>

            {wallet?.source === 'BROWSER_WALLET' && !wallet.uncompressedPublicKey && (
              <button
                type="button"
                disabled={walletBusy}
                onClick={() => void handleDerivePublicKey()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-white dark:bg-slate-100 dark:hover:bg-slate-200 dark:text-slate-900 rounded-lg transition-colors whitespace-nowrap disabled:opacity-50"
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span>読取署名で公開鍵を復元</span>
              </button>
            )}

            {wallet && (
              <>
                <button
                  type="button"
                  disabled={walletBusy}
                  onClick={() => void refreshWalletOnChainState(wallet)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap disabled:opacity-50"
                >
                  <RefreshCw className={`w-3 h-3 ${walletBusy ? 'animate-spin' : ''}`} />
                  <span>残高(wei)再取得</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setWallet(null);
                    setWalletError(null);
                    setManualKeyInput('');
                    clearSavedSubjectWallet();
                  }}
                  className="text-[11px] text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 underline whitespace-nowrap"
                >
                  解除
                </button>
              </>
            )}
          </div>
        </div>

        {/* Manual Public Key or Watch-Only Address Input */}
        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            value={manualKeyInput}
            onChange={(e) => setManualKeyInput(e.target.value)}
            placeholder="公開鍵 (0x04... 130桁) または ウォレットアドレス (0x... 40桁) を直接指定..."
            spellCheck={false}
            className="flex-1 px-3 py-1.5 font-mono text-[11px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
          />
          <button
            type="button"
            disabled={walletBusy || !manualKeyInput.trim()}
            onClick={() => void handleApplyManualKeyOrAddress()}
            className="px-3.5 py-1.5 text-xs font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap disabled:opacity-50"
          >
            公開鍵 / アドレスを適用
          </button>
        </div>

        {walletError && (
          <div className="text-[11px] font-mono text-red-600 dark:text-red-400">{walletError}</div>
        )}

        {/* Active Subject Wallet Details (Full untruncated addresses & public key) */}
        {wallet && (
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-3 font-mono text-[11px] space-y-1.5 break-all">
            <div className="flex items-start justify-between gap-2">
              <div>
                <strong className="text-slate-900 dark:text-slate-100">SUBJECT=</strong>
                <span className="text-slate-700 dark:text-slate-300">{wallet.address}</span>
              </div>
              <button
                type="button"
                onClick={() => void handleCopy('wallet-addr', wallet.address)}
                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 shrink-0"
              >
                {copiedKey === 'wallet-addr' ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
              </button>
            </div>

            <div className="flex items-start justify-between gap-2">
              <div>
                <strong className="text-slate-900 dark:text-slate-100">L2_ALIAS=</strong>
                <span className="text-slate-700 dark:text-slate-300">
                  {applyL1ToL2Alias(wallet.address)}
                </span>
              </div>
              <button
                type="button"
                onClick={() => void handleCopy('wallet-alias', applyL1ToL2Alias(wallet.address))}
                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 shrink-0"
              >
                {copiedKey === 'wallet-alias' ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
              </button>
            </div>

            <div className="flex items-start justify-between gap-2">
              <div>
                <strong className="text-slate-900 dark:text-slate-100">L1_BALANCE_WEI=</strong>
                <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                  {wallet.l1BalanceWei !== null
                    ? `${wallet.l1BalanceWei} wei (${wallet.l1BalanceEth ?? '?'} ETH)`
                    : '取得中 / 未取得'}
                </span>
              </div>
              {wallet.l1BalanceWei !== null && (
                <button
                  type="button"
                  onClick={() => void handleCopy('wallet-wei', wallet.l1BalanceWei!)}
                  className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 shrink-0"
                  title="保有 wei をコピー"
                >
                  {copiedKey === 'wallet-wei' ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                </button>
              )}
            </div>

            <div>
              <strong className="text-slate-900 dark:text-slate-100">L1_EXTCODESIZE=</strong>
              <span
                className={
                  wallet.l1AccountKind === 'EIP7702_DELEGATED_EOA'
                    ? 'text-amber-700 dark:text-amber-400 font-semibold'
                    : 'text-slate-700 dark:text-slate-300'
                }
              >
                {wallet.l1CodeSizeBytes ?? '?'} bytes ({wallet.l1AccountKind}
                {wallet.l1Eip7702Delegate ? ` → ${wallet.l1Eip7702Delegate}` : ''})
              </span>
            </div>

            <div className="flex items-start justify-between gap-2">
              <div>
                <strong className="text-slate-900 dark:text-slate-100">PUBKEY_UNCOMPRESSED=</strong>
                <span className="text-slate-700 dark:text-slate-300">
                  {wallet.uncompressedPublicKey ?? '未復元 (読取署名または直接入力で確定)'}
                </span>
              </div>
              {wallet.uncompressedPublicKey && (
                <button
                  type="button"
                  onClick={() => void handleCopy('wallet-pub', wallet.uncompressedPublicKey!)}
                  className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 shrink-0"
                  title="非圧縮公開鍵 (0x04...) をコピー"
                >
                  {copiedKey === 'wallet-pub' ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Loading / Error */}
      {isLoading && (
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center gap-3 text-xs text-slate-700 dark:text-slate-300 bg-slate-50/70 dark:bg-slate-950/50">
          <Loader2 className="w-4 h-4 animate-spin text-red-600 shrink-0" />
          <div className="font-mono">{progressMsg}</div>
        </div>
      )}

      {error && (
        <div className="px-5 py-3.5 border-b border-red-300 dark:border-red-900/70 bg-red-50/70 dark:bg-red-950/30 flex items-start gap-2 text-xs text-red-800 dark:text-red-300">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span className="font-mono break-all">{error}</span>
        </div>
      )}

      {/* Main 4-Axis Matrix Report (Complete 280 rows, zero omissions) */}
      {report && (
        <>
          {/* Summary Strip */}
          <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-slate-200 dark:divide-slate-800 border-b border-slate-200 dark:border-slate-800 text-xs">
            <div className="px-5 py-3.5 space-y-1">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                完全マトリクス（L1 #{report.l1Block.toLocaleString()} · {(report.durationMs / 1000).toFixed(1)}s）
              </div>
              <div className="font-mono font-bold text-slate-900 dark:text-slate-100">
                5認証種別 × 10チェーン × 7対象 = 全 {report.matrixRows.length} 行（省略なし）
              </div>
              <div className="text-[11px] font-mono text-slate-600 dark:text-slate-400">
                REVERT確定: <span className="text-emerald-700 dark:text-emerald-400 font-semibold">{blockedCount}件</span> ·{' '}
                7702リレー免除: <span className="text-amber-700 dark:text-amber-400 font-semibold">{eip7702Summary.exemptCount}件</span> ·{' '}
                7702旧式エイリアス:{' '}
                <span className="text-sky-700 dark:text-sky-400 font-semibold">
                  {eip7702Summary.legacyAliasedChains.length}件
                  {eip7702Summary.legacyAliasedChains.length > 0
                    ? ` (${eip7702Summary.legacyAliasedChains.join('・')})`
                    : ''}
                </span>
                {eip7702Summary.simErrorCount > 0 && (
                  <span className="text-red-600 dark:text-red-400">
                    {' '}
                    · sim未完了:{eip7702Summary.simErrorCount}件
                  </span>
                )}
              </div>
            </div>

            <div className="px-5 py-3.5 space-y-1">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                共有管理権限・共有コントラクト（フルアドレス）
              </div>
              <div className="space-y-1 font-mono text-[10px] break-all">
                {report.sharedClusters.map((cl) => (
                  <div
                    key={`${cl.resourceType}:${cl.addressOrKey}`}
                    className="text-slate-800 dark:text-slate-200"
                  >
                    <strong className="text-slate-900 dark:text-slate-100">{cl.label}</strong>:{' '}
                    {cl.chains.join('・')} ({cl.addressOrKey})
                  </div>
                ))}
              </div>
            </div>

            <div className="px-5 py-3.5 space-y-1 font-mono text-[10px] break-all">
              <div className="text-[11px] font-sans text-slate-500 dark:text-slate-400">
                起点ウォレット実測（フルアドレス）
              </div>
              <div className="text-slate-800 dark:text-slate-200">
                Subject: {report.subject.address}
              </div>
              <div className="text-slate-600 dark:text-slate-400">
                L2 Alias: {report.subject.aliasedOnL2}
              </div>
              <div className="text-slate-600 dark:text-slate-400">
                L1 EXTCODESIZE: {report.subject.l1CodeSizeBytes ?? '?'}B ({report.subject.l1AccountKind})
              </div>
            </div>
          </div>

          {/* 4-Axis Filter Toolbar */}
          <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={authFilter}
                onChange={(e) => setAuthFilter(e.target.value as 'ALL' | 'EIP7702_ALL' | AuthType)}
                aria-label="認証種別フィルタ"
                className="px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-xs text-slate-900 dark:text-slate-100"
              >
                <option value="ALL">認証種別: すべて (5種)</option>
                <option value="EOA">EOA (EXTCODESIZE=0)</option>
                <option value="PAYMASTER_AA">Paymaster / AA (Contract)</option>
                <option value="EIP7702_ALL">EIP-7702 すべて (直接 + リレー)</option>
                <option value="EIP7702_DIRECT">EIP-7702 直接 (tx.origin==msg.sender)</option>
                <option value="EIP7702_SPONSORED">EIP-7702 リレー (Sponsored)</option>
                <option value="SYSTEM_ALIAS">System / Alias 境界</option>
              </select>

              <select
                value={chainFilter}
                onChange={(e) => setChainFilter(e.target.value)}
                aria-label="チェーンフィルタ"
                className="px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-xs text-slate-900 dark:text-slate-100"
              >
                <option value="ALL">元となるチェーン: 全10チェーン</option>
                {BRIDGE_INVENTORY_TARGETS.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} (#{t.chainId})
                  </option>
                ))}
              </select>

              <select
                value={layerFilter}
                onChange={(e) => setLayerFilter(e.target.value as 'ALL' | BoundaryLayer)}
                aria-label="L1/L2層フィルタ"
                className="px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-xs font-mono text-slate-900 dark:text-slate-100"
              >
                <option value="ALL">層: L1 + L2 (全7ロール)</option>
                <option value="L1">L1 のみ (PORTAL / L1_CDM / L1_SB)</option>
                <option value="L2">L2 のみ (L2_CDM / L2_SB / L1Block / L2MP)</option>
              </select>

              <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-300 cursor-pointer select-none pl-1">
                <input
                  type="checkbox"
                  checked={onlyGaps}
                  onChange={(e) => setOnlyGaps(e.target.checked)}
                  className="rounded border-slate-300 dark:border-slate-700"
                />
                <span>7702差異・要確認のみ</span>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex flex-wrap rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setTableViewMode('cross10x10')}
                  className={`px-2.5 py-1 rounded font-semibold transition-colors ${
                    tableViewMode === 'cross10x10'
                      ? 'bg-red-600 text-white'
                      : 'text-red-700 dark:text-red-400 hover:text-red-900 dark:hover:text-red-200'
                  }`}
                >
                  10×10 異チェーン交差 (通過{crossPairStats.bypassCount} / 共有{crossPairStats.sharedCount})
                </button>
                <button
                  type="button"
                  onClick={() => setTableViewMode('matrix')}
                  className={`px-2.5 py-1 rounded font-semibold transition-colors ${
                    tableViewMode === 'matrix'
                      ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  5認証マトリクス ({pivotedMatrixRows.length}行×5列)
                </button>
                <button
                  type="button"
                  onClick={() => setTableViewMode('vulns')}
                  className={`px-2.5 py-1 rounded font-semibold transition-colors inline-flex items-center gap-1 ${
                    tableViewMode === 'vulns'
                      ? 'bg-amber-600 text-white'
                      : 'text-amber-800 dark:text-amber-400 hover:text-amber-950 dark:hover:text-amber-200'
                  }`}
                >
                  <ShieldAlert className="w-3 h-3" />
                  <span>
                    脆弱抽出 ({criticalFindingsCount}件 / 注意{warningFindingsCount}件)
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setTableViewMode('list')}
                  className={`px-2.5 py-1 rounded font-semibold transition-colors ${
                    tableViewMode === 'list'
                      ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  詳細リスト ({filteredMatrixRows.length}件)
                </button>
              </div>
              <span className="font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                全 {report.matrixRows.length} 件 + 異チェーン100組
              </span>
            </div>
          </div>

          {/* Primary Matrix Table: 10x10 Cross-Chain OR Mechanical Vulns OR Pivoted Matrix OR Detailed List */}
          <div className="overflow-x-auto max-h-[720px] overflow-y-auto border-b border-slate-200 dark:border-slate-800">
            {tableViewMode === 'cross10x10' ? (
              <div>
                <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-3 font-mono text-xs">
                      <span
                        className={
                          crossPairStats.bypassCount > 0
                            ? 'text-red-700 dark:text-red-400 font-bold'
                            : 'text-emerald-700 dark:text-emerald-400 font-bold'
                        }
                      >
                        異チェーン異常通過 (A_L1 → B_L2): {crossPairStats.bypassCount} / {crossPairStats.totalOffDiag}組
                      </span>
                      <span className="text-amber-700 dark:text-amber-400 font-semibold">
                        L1管理者/実装共有ペア: {crossPairStats.sharedCount}組
                      </span>
                      <span className="text-sky-700 dark:text-sky-400 font-semibold">
                        7702ガード世代不一致ペア: {crossPairStats.guardDiffCount}組
                      </span>
                      <span className="text-slate-500 dark:text-slate-400">
                        分離REVERT: {crossPairStats.isolatedCount}組
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-600 dark:text-slate-400">
                      行（送信元 L1 チェーン A の正規 <code className="font-mono">ALIAS(L1_CDM)</code> / <code className="font-mono">ALIAS(L1_SB)</code>）× 列（送信先 L2 チェーン B の <code className="font-mono">L2_CDM.relayMessage</code> / <code className="font-mono">L2_SB.finalizeBridgeERC20</code>）の全100組（異チェーン90組）をライブ実測しています。
                    </p>
                  </div>
                  <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={showRejectedCrossPairs}
                      onChange={(e) => setShowRejectedCrossPairs(e.target.checked)}
                      className="rounded border-slate-300 dark:border-slate-700"
                    />
                    <span>下の明細に純粋分離 (REVERT) も含める</span>
                  </label>
                </div>

                {/* 10x10 Visual Cross-Chain Grid */}
                <div className="overflow-x-auto border-b border-slate-200 dark:border-slate-800">
                  <table className="w-full text-center border-collapse text-[11px] font-mono">
                    <thead className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-[10px] text-slate-600 dark:text-slate-400">
                      <tr>
                        <th className="py-2 px-2.5 text-left sticky left-0 z-10 bg-slate-50 dark:bg-slate-950 border-r border-slate-200 dark:border-slate-800 whitespace-nowrap">
                          送信元 L1 ↓ / 送信先 L2 →
                        </th>
                        {report.chains.map((dst) => (
                          <th key={dst.bridgeId} className="py-2 px-1.5 whitespace-nowrap">
                            <div>{dst.chainName}</div>
                            <div className="text-[9px] text-slate-400">#{dst.chainId}</div>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                      {report.chains.map((src) => (
                        <tr key={src.bridgeId}>
                          <th className="py-1.5 px-2.5 text-left sticky left-0 z-10 bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                            {src.chainName}{' '}
                            <span className="text-[9px] text-slate-400">#{src.chainId}</span>
                          </th>
                          {report.chains.map((dst) => {
                            const pair = (report.crossChainPairs ?? []).find(
                              (p) => p.srcBridgeId === src.bridgeId && p.dstBridgeId === dst.bridgeId
                            );
                            if (!pair) {
                              return (
                                <td key={dst.bridgeId} className="py-1.5 px-1.5 text-slate-400">
                                  -
                                </td>
                              );
                            }
                            let cellCls =
                              'bg-slate-50/40 dark:bg-slate-950/30 text-slate-400 dark:text-slate-500';
                            let label = '分離';
                            if (pair.status === 'SELF_VERIFIED') {
                              cellCls =
                                'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 font-bold';
                              label = 'SELF OK';
                            } else if (pair.status === 'CROSS_BYPASS') {
                              cellCls =
                                'bg-red-600 text-white font-bold';
                              label = 'PASS!';
                            } else if (pair.status === 'SHARED_L1_AUTHORITY') {
                              cellCls =
                                'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 font-semibold';
                              label = `L1共有(${pair.sharedResources.length})`;
                            } else if (pair.status === 'RPC_ERROR') {
                              cellCls =
                                'bg-red-50 dark:bg-red-950/30 text-red-600 dark:text-red-400';
                              label = 'RPC ERR';
                            } else if (pair.guardMismatch) {
                              cellCls =
                                'bg-sky-50/70 dark:bg-sky-950/30 text-sky-700 dark:text-sky-300';
                              label = '7702差';
                            }
                            return (
                              <td
                                key={dst.bridgeId}
                                title={`${src.chainName} L1 → ${dst.chainName} L2\n${pair.summary}${pair.guardMismatch ? '\n※ 7702 Portalガード世代不一致' : ''}`}
                                className={`py-1.5 px-1.5 border-l border-slate-100 dark:border-slate-800/60 whitespace-nowrap ${cellCls}`}
                              >
                                {label}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Non-REVERT / Shared / Mismatch Cross-Chain Pairs Detail List */}
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="py-2 px-3 whitespace-nowrap">送信元 L1 → 送信先 L2</th>
                      <th className="py-2 px-3 whitespace-nowrap">区分</th>
                      <th className="py-2 px-3 whitespace-nowrap">L2 relayMessage 実測</th>
                      <th className="py-2 px-3 whitespace-nowrap">L2 finalizeBridge 実測</th>
                      <th className="py-2 px-3">共有L1構成 / 世代差・詳細</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {(report.crossChainPairs ?? [])
                      .filter((p) => {
                        if (p.isSelf) return false;
                        if (
                          chainFilter !== 'ALL' &&
                          p.srcBridgeId !== chainFilter &&
                          p.dstBridgeId !== chainFilter
                        ) {
                          return false;
                        }
                        if (showRejectedCrossPairs) return true;
                        return (
                          p.status === 'CROSS_BYPASS' ||
                          p.status === 'SHARED_L1_AUTHORITY' ||
                          p.status === 'RPC_ERROR' ||
                          p.guardMismatch
                        );
                      })
                      .map((p) => (
                        <tr
                          key={`${p.srcBridgeId}->${p.dstBridgeId}`}
                          className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30 align-top"
                        >
                          <td className="py-2 px-3 font-mono text-[11px] whitespace-nowrap font-semibold text-slate-900 dark:text-slate-100">
                            {p.srcChainName} L1 → {p.dstChainName} L2
                          </td>
                          <td className="py-2 px-3 font-mono text-[11px] whitespace-nowrap">
                            <span
                              className={
                                p.status === 'CROSS_BYPASS'
                                  ? 'text-red-700 dark:text-red-400 font-bold'
                                  : p.status === 'SHARED_L1_AUTHORITY'
                                    ? 'text-amber-700 dark:text-amber-400 font-semibold'
                                    : p.guardMismatch
                                      ? 'text-sky-700 dark:text-sky-400 font-semibold'
                                      : 'text-slate-500'
                              }
                            >
                              {p.status === 'CROSS_BYPASS'
                                ? 'CRITICAL 異チェーン通過'
                                : p.status === 'SHARED_L1_AUTHORITY'
                                  ? 'L1構成共有'
                                  : p.status === 'RPC_ERROR'
                                    ? 'RPC未検証'
                                    : p.guardMismatch
                                      ? '7702世代不一致'
                                      : '分離(REVERT)'}
                            </span>
                          </td>
                          <td className="py-2 px-3 font-mono text-[10px] whitespace-nowrap text-slate-600 dark:text-slate-400">
                            {p.relayProbe.status}: {p.relayProbe.detail}
                          </td>
                          <td className="py-2 px-3 font-mono text-[10px] whitespace-nowrap text-slate-600 dark:text-slate-400">
                            {p.bridgeProbe.status}: {p.bridgeProbe.detail}
                          </td>
                          <td className="py-2 px-3 text-[11px] text-slate-700 dark:text-slate-300">
                            {p.sharedResources.length > 0 && (
                              <div className="font-mono text-[10px] text-amber-800 dark:text-amber-300 break-all">
                                共有: {p.sharedResources.join(' / ')}
                              </div>
                            )}
                            {p.guardMismatch && (
                              <div className="text-[10px] text-sky-700 dark:text-sky-400">
                                Portal 7702ガード世代不一致（旧式 tx.origin vs Pectra EXTCODESIZE==23）
                              </div>
                            )}
                            {p.sharedResources.length === 0 && !p.guardMismatch && (
                              <span className="text-[10px] text-slate-400">{p.summary}</span>
                            )}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            ) : tableViewMode === 'vulns' ? (
              <div>
                <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-3 font-mono text-xs">
                      <span
                        className={
                          criticalFindingsCount > 0
                            ? 'text-red-700 dark:text-red-400 font-bold'
                            : 'text-slate-700 dark:text-slate-300 font-bold'
                        }
                      >
                        単純1ホップ直接突破 (未認証 eth_call / 相互参照 / 検証済在庫欠損): {criticalFindingsCount}件
                      </span>
                      <span className="text-amber-700 dark:text-amber-400 font-semibold">
                        WARNING (7702 世代差・共有構成): {warningFindingsCount}件
                      </span>
                      <span className="text-slate-600 dark:text-slate-400">
                        UNVERIFIED (RPC未検証): {unverifiedFindingsCount}件
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-600 dark:text-slate-400">
                      {criticalFindingsCount === 0
                        ? `※ この 0 件は「未認証 EOA からの単純 1 ホップ直接呼び出し (onlyMessenger / onlyPortal 等)」が通らなかった結果のみであり、安全証明ではありません。L2 側トークンの超過ミント・外部 ProxyAdmin・多対一ミラー会計・共有 ETHLockbox・複合経路の流出例外は別検証が必要です。`
                        : `CRITICAL 判定が ${criticalFindingsCount} 件検出されました。各行のルールIDと実測根拠を確認してください。`}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleCopy('vuln-md', mechanicalFindingsMd)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                  >
                    {copiedKey === 'vuln-md' ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-500" />
                        <span>抽出結果コピー済</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>抽出結果コピー (MD)</span>
                      </>
                    )}
                  </button>
                </div>

                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 z-10 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="py-2.5 px-3 whitespace-nowrap">重要度 / ルール</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">組み合わせ (チェーン × 層 × ロール × 認証)</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">対象 / 実効送信元</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">判定</th>
                      <th className="py-2.5 px-3">機械的理由 &amp; 実測根拠</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {mechanicalFindings.map((f) => (
                      <tr
                        key={f.id}
                        className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30 align-top"
                      >
                        <td className="py-2.5 px-3 font-mono text-[11px] whitespace-nowrap">
                          <div
                            className={
                              f.severity === 'CRITICAL'
                                ? 'text-red-700 dark:text-red-400 font-bold'
                                : f.severity === 'WARNING'
                                  ? 'text-amber-700 dark:text-amber-400 font-bold'
                                  : 'text-slate-500 dark:text-slate-400 font-semibold'
                            }
                          >
                            {f.severity}
                          </div>
                          <div className="text-[10px] text-slate-500 dark:text-slate-400">
                            {f.ruleId}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div className="font-semibold text-slate-900 dark:text-slate-100">
                            {f.chainName}{' '}
                            <span className="font-mono text-[10px] text-slate-500">
                              #{f.chainId}
                            </span>
                          </div>
                          <div className="font-mono text-[11px] text-slate-700 dark:text-slate-300">
                            {f.layer} · {f.targetRole} · {f.authType}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[10px] whitespace-nowrap text-slate-600 dark:text-slate-400">
                          <div className="select-all">to: {f.targetAddress}</div>
                          <div className="select-all">from: {f.effectiveSender}</div>
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[11px] whitespace-nowrap text-slate-800 dark:text-slate-200">
                          {f.verdictLabel}
                        </td>
                        <td className="py-2.5 px-3 text-[11px] leading-snug min-w-[300px] space-y-1">
                          <div className="font-medium text-slate-900 dark:text-slate-100">
                            {f.reason}
                          </div>
                          <div className="font-mono text-[10px] text-slate-500 dark:text-slate-400 break-words">
                            {f.evidence}
                          </div>
                        </td>
                      </tr>
                    ))}
                    {mechanicalFindings.length === 0 && (
                      <tr>
                        <td colSpan={5} className="py-8 text-center text-emerald-700 dark:text-emerald-400 font-medium">
                          CRITICAL・WARNING・未検証のいずれも 0 件（全組み合わせ正常）。
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            ) : tableViewMode === 'matrix' ? (
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 z-10 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="py-2.5 px-3 whitespace-nowrap">チェーン</th>
                    <th className="py-2.5 px-2 text-center whitespace-nowrap">層</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">対象ロール / アドレス</th>
                    <th className="py-2.5 px-2.5 whitespace-nowrap">EOA</th>
                    <th className="py-2.5 px-2.5 whitespace-nowrap">Paymaster / AA</th>
                    <th className="py-2.5 px-2.5 whitespace-nowrap">EIP-7702 直接</th>
                    <th className="py-2.5 px-2.5 whitespace-nowrap">EIP-7702 リレー</th>
                    <th className="py-2.5 px-2.5 whitespace-nowrap">System / Alias</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {pivotedMatrixRows.map((pRow) => {
                    const cols: AuthType[] = [
                      'EOA',
                      'PAYMASTER_AA',
                      'EIP7702_DIRECT',
                      'EIP7702_SPONSORED',
                      'SYSTEM_ALIAS',
                    ];
                    return (
                      <tr
                        key={`${pRow.bridgeId}-${pRow.layer}-${pRow.targetRole}`}
                        className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30 align-top"
                      >
                        <td className="py-2 px-3 whitespace-nowrap">
                          <span className="font-semibold text-slate-900 dark:text-slate-100">
                            {pRow.chainName}
                          </span>{' '}
                          <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
                            #{pRow.chainId}
                          </span>
                        </td>
                        <td className="py-2 px-2 text-center font-mono text-[11px] font-bold text-slate-700 dark:text-slate-300">
                          {pRow.layer}
                        </td>
                        <td className="py-2 px-3 font-mono text-[11px] whitespace-nowrap">
                          <div className="font-semibold text-slate-900 dark:text-slate-100">
                            {pRow.targetRole}
                          </div>
                          <div className="text-[10px] text-slate-500 dark:text-slate-400 select-all">
                            {pRow.targetAddress ?? 'N/A'}
                          </div>
                        </td>
                        {cols.map((colKey) => {
                          const cell = pRow.cells[colKey];
                          if (!cell) {
                            return (
                              <td
                                key={colKey}
                                className="py-2 px-2.5 font-mono text-[11px] text-slate-400 dark:text-slate-600"
                              >
                                -
                              </td>
                            );
                          }
                          return (
                            <td
                              key={colKey}
                              title={`${cell.evidenceDetail}\nfrom=${cell.subjectEffectiveSender}`}
                              className="py-2 px-2.5 min-w-[140px] max-w-[220px]"
                            >
                              <div className={`font-mono text-[11px] leading-snug ${verdictStyle(cell.verdict)}`}>
                                {cell.verdictLabel}
                              </div>
                              <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                                {cell.evidenceDetail}
                              </div>
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                  {pivotedMatrixRows.length === 0 && (
                    <tr>
                      <td colSpan={8} className="py-6 text-center text-slate-500 dark:text-slate-400">
                        条件に一致する判定行がありません。
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            ) : (
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 z-10 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="py-2.5 px-3">認証種別</th>
                    <th className="py-2.5 px-3">元となるチェーン</th>
                    <th className="py-2.5 px-2 text-center">層</th>
                    <th className="py-2.5 px-3">対象アドレス (フル42文字)</th>
                    <th className="py-2.5 px-3">実効送信元 (フル42文字)</th>
                    <th className="py-2.5 px-3">結果判定</th>
                    <th className="py-2.5 px-3">実測根拠</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {filteredMatrixRows.map((row, idx) => (
                    <tr
                      key={`${row.authType}-${row.bridgeId}-${row.layer}-${row.targetRole}-${idx}`}
                      className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30 align-top"
                    >
                      <td className="py-2 px-3 font-mono text-[11px] whitespace-nowrap text-slate-800 dark:text-slate-200">
                        {row.authLabel}
                      </td>
                      <td className="py-2 px-3 whitespace-nowrap">
                        <span className="font-semibold text-slate-900 dark:text-slate-100">
                          {row.chainName}
                        </span>{' '}
                        <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
                          #{row.chainId}
                        </span>
                      </td>
                      <td className="py-2 px-2 text-center font-mono text-[11px] font-bold text-slate-700 dark:text-slate-300">
                        {row.layer}
                      </td>
                      <td className="py-2 px-3 font-mono text-[11px] whitespace-nowrap">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          {row.targetRole}
                        </div>
                        <div className="text-[10px] text-slate-600 dark:text-slate-400 select-all">
                          {row.targetAddress ?? 'N/A'}
                        </div>
                      </td>
                      <td className="py-2 px-3 font-mono text-[10px] whitespace-nowrap text-slate-600 dark:text-slate-400 select-all">
                        {row.subjectEffectiveSender}
                      </td>
                      <td className={`py-2 px-3 font-mono text-[11px] whitespace-nowrap ${verdictStyle(row.verdict)}`}>
                        {row.verdictLabel}
                      </td>
                      <td className="py-2 px-3 text-[11px] text-slate-600 dark:text-slate-400 leading-snug min-w-[280px] break-words">
                        {row.evidenceDetail}
                      </td>
                    </tr>
                  ))}
                  {filteredMatrixRows.length === 0 && (
                    <tr>
                      <td colSpan={7} className="py-6 text-center text-slate-500 dark:text-slate-400">
                        条件に一致する判定行がありません。
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
          </div>

          {/* Export Preview Toggle Bar */}
          <div className="px-5 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 flex flex-wrap items-center justify-between gap-2 text-xs">
            <button
              type="button"
              onClick={() => setShowRawPreview((v) => !v)}
              className="inline-flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 whitespace-nowrap"
            >
              {showRawPreview ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
              <span>レポート生データプレビュー ({exportFormat.toUpperCase()}・省略なし全件)</span>
            </button>

            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex flex-wrap rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setExportFormat('csv');
                    setShowRawPreview(true);
                  }}
                  className={`px-2 py-0.5 text-[11px] font-semibold rounded ${
                    exportFormat === 'csv'
                      ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  CSV
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExportFormat('md');
                    setShowRawPreview(true);
                  }}
                  className={`px-2 py-0.5 text-[11px] font-semibold rounded ${
                    exportFormat === 'md'
                      ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  MD
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExportFormat('json');
                    setShowRawPreview(true);
                  }}
                  className={`px-2 py-0.5 text-[11px] font-semibold rounded ${
                    exportFormat === 'json'
                      ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  JSON
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExportFormat('py_registry');
                    setShowRawPreview(true);
                  }}
                  className={`px-2 py-0.5 text-[11px] font-mono font-semibold rounded ${
                    exportFormat === 'py_registry'
                      ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  chains_registry.py
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExportFormat('py_env');
                    setShowRawPreview(true);
                  }}
                  className={`px-2 py-0.5 text-[11px] font-mono font-semibold rounded ${
                    exportFormat === 'py_env'
                      ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  chains.env
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExportFormat('py_engine');
                    setShowRawPreview(true);
                  }}
                  className={`px-2 py-0.5 text-[11px] font-mono font-semibold rounded ${
                    exportFormat === 'py_engine'
                      ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  audit_matrix.py
                </button>
              </div>
              <button
                type="button"
                onClick={() => handleDownload(exportFormat)}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                <Download className="w-3 h-3" />
                <span>
                  {exportFormat === 'py_registry'
                    ? 'chains_registry.py 保存'
                    : exportFormat === 'py_env'
                      ? 'chains.env 保存'
                      : exportFormat === 'py_engine'
                        ? 'audit_matrix.py 保存'
                        : `.${exportFormat} 保存`}
                </span>
              </button>
            </div>
          </div>

          {showRawPreview && (
            <pre className="p-5 text-xs font-mono leading-relaxed bg-slate-950 text-slate-100 overflow-x-auto max-h-[420px] overflow-y-auto whitespace-pre border-b border-slate-200 dark:border-slate-800">
              {exportFormat === 'csv'
                ? evidenceCsv
                : exportFormat === 'json'
                  ? evidenceJson
                  : exportFormat === 'md'
                    ? evidenceMarkdown
                    : exportFormat === 'py_registry'
                      ? multiChainRegistryPy
                      : exportFormat === 'py_env'
                        ? multiChainEnv
                        : pythonEnginePy}
            </pre>
          )}
        </>
      )}

      {/* Read-only Auto-Fetched TxHash Receipt & 1-Click EIP-7702 EXTCODESIZE Inspector */}
      <div className="px-5 py-4 bg-slate-50/50 dark:bg-slate-950/40 space-y-3 text-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="space-y-0.5">
            <div className="font-semibold text-slate-900 dark:text-slate-100">
              オンチェーン単体証跡照合（手入力不要・最新実Tx自動取得 / 固有アドレス1クリック検査）
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              下のクイックボタンまたは「最新実Tx自動取得」からワンクリックで <code className="font-mono">tx.type</code> (0x7e/0x04)・イベントログ・<code className="font-mono">EXTCODESIZE</code> を即照合できます。
            </p>
          </div>
          <button
            type="button"
            disabled={recentTxsLoading}
            onClick={() => void handleLoadRecentTxs()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            {recentTxsLoading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Search className="w-3.5 h-3.5" />
            )}
            <span>最新実Txを自動取得 (直近5件)</span>
          </button>
        </div>

        {/* 1-Click Quick Address Buttons */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-slate-500 dark:text-slate-400 mr-1">
            1クリック EXTCODESIZE 検査:
          </span>
          {quickAddresses.map((item) => (
            <button
              key={`${item.label}-${item.address}`}
              type="button"
              disabled={forensicLoading}
              onClick={() => void handleForensicInspect(item.address, item.net)}
              className="px-2.5 py-1 text-[11px] font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap disabled:opacity-50"
              title={`${item.net}: ${item.address}`}
            >
              {item.label} ({item.net})
            </button>
          ))}
        </div>

        {/* Auto-Fetched Recent On-Chain Tx Buttons */}
        {recentTxs.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-slate-500 dark:text-slate-400 mr-1">
              取得済 実Tx (クリックでレシート照合):
            </span>
            {recentTxs.map((tx) => (
              <button
                key={tx.txHash}
                type="button"
                disabled={forensicLoading}
                onClick={() => void handleForensicInspect(tx.txHash, forensicNetwork)}
                className="px-2.5 py-1 text-[11px] font-mono bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 rounded hover:opacity-90 whitespace-nowrap disabled:opacity-50"
                title={`${tx.eventName} @ Block #${tx.blockNumber}: ${tx.txHash}`}
              >
                #{tx.blockNumber} {tx.eventName} ({shortenAddress(tx.txHash, 8, 6)})
              </button>
            ))}
          </div>
        )}

        <div className="flex flex-col sm:flex-row gap-2">
          <select
            value={forensicBridgeId}
            onChange={(e) => {
              setForensicBridgeId(e.target.value);
              setRecentTxs([]);
            }}
            aria-label="検証チェーン"
            className="px-2.5 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-xs text-slate-900 dark:text-slate-100 shrink-0"
          >
            {BRIDGE_INVENTORY_TARGETS.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>

          <select
            value={forensicNetwork}
            onChange={(e) => {
              setForensicNetwork(e.target.value as 'L2' | 'L1');
              setRecentTxs([]);
            }}
            aria-label="ネットワーク層"
            className="px-2.5 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-xs font-mono text-slate-900 dark:text-slate-100 shrink-0"
          >
            <option value="L2">L2 RPC</option>
            <option value="L1">L1 RPC</option>
          </select>

          <input
            type="text"
            value={forensicInput}
            onChange={(e) => setForensicInput(e.target.value)}
            placeholder="任意の TxHash / アドレスを貼り付けて照合も可（上のボタンで自動入力されます）"
            spellCheck={false}
            className="flex-1 px-3 py-2 font-mono text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
          />

          <button
            type="button"
            disabled={forensicLoading || !forensicInput.trim()}
            onClick={() => void handleForensicInspect()}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-white dark:bg-slate-100 dark:hover:bg-slate-200 dark:text-slate-900 rounded-lg transition-colors whitespace-nowrap disabled:opacity-50"
          >
            {forensicLoading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Search className="w-3.5 h-3.5" />
            )}
            <span>読取照合</span>
          </button>
        </div>

        {forensicError && (
          <div className="text-[11px] font-mono text-red-600 dark:text-red-400">
            {forensicError}
          </div>
        )}

        {txResult && (
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-3.5 font-mono text-[11px] space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-slate-900 dark:text-slate-100">
                {txResult.chainName} ({txResult.network}) Tx 証跡 — {txResult.status}
              </span>
              <span className="text-slate-500 dark:text-slate-400">{txResult.txTypeLabel}</span>
            </div>
            <div className="text-slate-700 dark:text-slate-300">{txResult.summary}</div>
            {txResult.found && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-1 pt-1 border-t border-slate-100 dark:border-slate-800 text-[10px] text-slate-600 dark:text-slate-400">
                <div>from: {txResult.from ?? 'null'} ({txResult.senderClassification})</div>
                <div>to: {txResult.to ?? 'contract creation'}</div>
              </div>
            )}
            {txResult.matchedEvents.length > 0 && (
              <div className="pt-1 border-t border-slate-100 dark:border-slate-800 space-y-0.5 text-[10px]">
                <div className="text-slate-500 dark:text-slate-400">検出された OP Stack / ERC20 イベント:</div>
                {txResult.matchedEvents.map((ev, idx) => (
                  <div key={`${ev.topic0}-${idx}`} className="text-slate-800 dark:text-slate-200">
                    • {ev.eventName} @ {ev.address}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {addr7702Result && (
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-3.5 font-mono text-[11px] space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-slate-900 dark:text-slate-100">
                {addr7702Result.chainName} ({addr7702Result.network}) EXTCODESIZE 検査
              </span>
              <span
                className={
                  addr7702Result.kind === 'EIP7702_DELEGATED_EOA'
                    ? 'text-amber-700 dark:text-amber-400 font-semibold'
                    : 'text-slate-600 dark:text-slate-400'
                }
              >
                {addr7702Result.codeSizeBytes.toLocaleString()} bytes
              </span>
            </div>
            <div className="text-slate-800 dark:text-slate-200">{addr7702Result.summary}</div>
            {addr7702Result.eip7702DelegateTarget && (
              <div className="text-[10px] text-amber-700 dark:text-amber-400">
                ※ EIP-7702 委任 EOA のため、EXTCODESIZE==0 を前提とする旧式ガードは成立せず、旧式 Portal (Blast / Fraxtal) の tx.origin==msg.sender 単独判定とは挙動が分岐します。
              </div>
            )}
          </div>
        )}

        <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800/80 text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
          <strong className="text-slate-700 dark:text-slate-300">防御的トリアージ注記:</strong>{' '}
          本ツールは読み取り専用 RPC のみで動作します。実オンチェーン TxHash (<code className="font-mono">status=1</code>) で L2 ガード通過が確認された場合は、本番への追加送信や公開を避け、上記エビデンスを添付して公式バグバウンティ窓口（Immunefi / Optimism Security Council 等）へ責任ある開示を行ってください。
        </div>
      </div>
    </section>
  );
}
