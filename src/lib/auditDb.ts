import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  where,
  writeBatch,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import type {
  Address7702Inspection,
  BoundaryMatrixRow,
  ChainBoundaryEvidence,
  CrossChainEvidenceReport,
  TxReceiptForensicEvidence,
} from './crossChainEvidence';
import type { Address, Hex } from 'viem';

export interface SavedAuditRunSummary {
  runId: string;
  ownerId: string;
  label: string;
  l1Block: number;
  l1BlockHex: Hex;
  durationMs: number;
  subjectAddress: Address;
  subjectAliasedOnL2: Address;
  subjectUncompressedPublicKey: string;
  subjectCompressedPublicKey: string;
  subjectL1AccountKind: CrossChainEvidenceReport['subject']['l1AccountKind'];
  subjectL1CodeSizeBytes: number;
  chainsCount: number;
  totalRows: number;
  verifiedRows: number;
  blockedRows: number;
  gapRows: number;
  unexpectedPassRows: number;
  rpcErrorRows: number;
  completenessPct: number;
  status: 'complete' | 'partial';
  createdAtIso: string;
}

export interface SavedForensicCheckRecord {
  checkId: string;
  ownerId: string;
  checkKind: 'TX_RECEIPT' | 'ADDRESS_7702';
  bridgeId: string;
  chainName: string;
  network: 'L1' | 'L2';
  targetInput: string;
  summary: string;
  details: Record<string, unknown>;
  createdAtIso: string;
}

export interface AuditRunDiffItem {
  key: string;
  authLabel: string;
  chainName: string;
  layer: 'L1' | 'L2';
  targetRole: string;
  prevVerdict: string;
  currVerdict: string;
  prevDetail: string;
  currDetail: string;
}

function makeDocId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now()}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120);
}

function clampString(val: string | null | undefined, maxLen: number, fallback = ''): string {
  const s = (val ?? fallback).trim();
  if (s.length === 0) return fallback.slice(0, maxLen);
  return s.slice(0, maxLen);
}

function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

function timestampToIso(ts: unknown): string {
  if (ts instanceof Timestamp) return ts.toDate().toISOString();
  if (ts && typeof ts === 'object' && 'toDate' in ts && typeof (ts as { toDate: () => Date }).toDate === 'function') {
    return (ts as { toDate: () => Date }).toDate().toISOString();
  }
  return new Date().toISOString();
}

export async function saveAuditRunToDb(
  report: CrossChainEvidenceReport,
  customLabel?: string
): Promise<SavedAuditRunSummary> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('DBに保存するには Google アカウントでログインしてください。');
  }

  const runId = makeDocId(`run_b${report.l1Block}`);
  const runPath = `auditRuns/${runId}`;
  const label = clampString(
    customLabel ||
      `L1 #${report.l1Block.toLocaleString()} · ${report.completeness.verifiedRows}/${report.completeness.totalRows}実測 (${report.completeness.completenessPct}%)`,
    160,
    `L1 #${report.l1Block}`
  );

  const status: 'complete' | 'partial' =
    report.completeness.rpcErrorRows === 0 ? 'complete' : 'partial';

  const parentPayload = {
    ownerId: user.uid,
    label,
    l1Block: Math.trunc(report.l1Block),
    l1BlockHex: clampString(report.l1BlockHex, 32, '0x0'),
    durationMs: Math.max(0, Math.trunc(report.durationMs)),
    subjectAddress: report.subject.address,
    subjectAliasedOnL2: report.subject.aliasedOnL2,
    subjectUncompressedPublicKey: clampString(report.subject.uncompressedPublicKey ?? '', 132, ''),
    subjectCompressedPublicKey: clampString(report.subject.compressedPublicKey ?? '', 68, ''),
    subjectL1AccountKind: report.subject.l1AccountKind,
    subjectL1CodeSizeBytes:
      typeof report.subject.l1CodeSizeBytes === 'number'
        ? Math.trunc(report.subject.l1CodeSizeBytes)
        : -1,
    chainsCount: report.chains.length,
    totalRows: report.completeness.totalRows,
    verifiedRows: report.completeness.verifiedRows,
    blockedRows: report.completeness.blockedRows,
    gapRows: report.completeness.gapRows,
    unexpectedPassRows: report.completeness.unexpectedPassRows,
    rpcErrorRows: report.completeness.rpcErrorRows,
    completenessPct: Number(report.completeness.completenessPct.toFixed(2)),
    status,
    createdAt: serverTimestamp(),
  };

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'auditRuns', runId), parentPayload);

    for (const chain of report.chains) {
      const chainKey = chain.bridgeId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
      const chainRows = report.matrixRows.filter((r) => r.bridgeId === chain.bridgeId).slice(0, 40);
      const rpcErrorCount = chainRows.filter((r) => r.verdict === 'RPC_ERROR').length;

      batch.set(doc(db, 'auditRuns', runId, 'chainResults', chainKey), {
        runId,
        ownerId: user.uid,
        bridgeId: chainKey,
        chainId: Math.trunc(chain.chainId),
        chainName: clampString(chain.chainName, 80, chainKey),
        generationTag: clampString(chain.generationTag, 120, 'unknown'),
        portalGuardModel: clampString(chain.portalBytecode.guardModel, 64, 'UNKNOWN'),
        l2Block: typeof chain.l2Guards.l2Block === 'number' ? Math.trunc(chain.l2Guards.l2Block) : -1,
        l2Checked: Boolean(chain.l2Guards.checked),
        rpcErrorCount,
        chainData: stripUndefinedDeep(chain),
        matrixRows: stripUndefinedDeep(chainRows),
        createdAt: serverTimestamp(),
      });
    }

    await batch.commit();

    return {
      runId,
      ownerId: user.uid,
      label,
      l1Block: parentPayload.l1Block,
      l1BlockHex: report.l1BlockHex,
      durationMs: parentPayload.durationMs,
      subjectAddress: report.subject.address,
      subjectAliasedOnL2: report.subject.aliasedOnL2,
      subjectUncompressedPublicKey: parentPayload.subjectUncompressedPublicKey,
      subjectCompressedPublicKey: parentPayload.subjectCompressedPublicKey,
      subjectL1AccountKind: parentPayload.subjectL1AccountKind,
      subjectL1CodeSizeBytes: parentPayload.subjectL1CodeSizeBytes,
      chainsCount: parentPayload.chainsCount,
      totalRows: parentPayload.totalRows,
      verifiedRows: parentPayload.verifiedRows,
      blockedRows: parentPayload.blockedRows,
      gapRows: parentPayload.gapRows,
      unexpectedPassRows: parentPayload.unexpectedPassRows,
      rpcErrorRows: parentPayload.rpcErrorRows,
      completenessPct: parentPayload.completenessPct,
      status,
      createdAtIso: new Date().toISOString(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, runPath);
  }
}

export async function listSavedAuditRuns(maxRuns = 25): Promise<SavedAuditRunSummary[]> {
  const user = auth.currentUser;
  if (!user) return [];

  const colPath = 'auditRuns';
  try {
    const q = query(
      collection(db, colPath),
      where('ownerId', '==', user.uid),
      limit(Math.min(maxRuns, 50))
    );
    const snap = await getDocs(q);
    const items: SavedAuditRunSummary[] = snap.docs.map((d) => {
      const data = d.data();
      return {
        runId: d.id,
        ownerId: String(data.ownerId ?? ''),
        label: String(data.label ?? d.id),
        l1Block: Number(data.l1Block ?? 0),
        l1BlockHex: String(data.l1BlockHex ?? '0x0') as Hex,
        durationMs: Number(data.durationMs ?? 0),
        subjectAddress: String(data.subjectAddress ?? '') as Address,
        subjectAliasedOnL2: String(data.subjectAliasedOnL2 ?? '') as Address,
        subjectUncompressedPublicKey: String(data.subjectUncompressedPublicKey ?? ''),
        subjectCompressedPublicKey: String(data.subjectCompressedPublicKey ?? ''),
        subjectL1AccountKind: (data.subjectL1AccountKind ?? 'UNKNOWN') as CrossChainEvidenceReport['subject']['l1AccountKind'],
        subjectL1CodeSizeBytes: Number(data.subjectL1CodeSizeBytes ?? -1),
        chainsCount: Number(data.chainsCount ?? 0),
        totalRows: Number(data.totalRows ?? 0),
        verifiedRows: Number(data.verifiedRows ?? 0),
        blockedRows: Number(data.blockedRows ?? 0),
        gapRows: Number(data.gapRows ?? 0),
        unexpectedPassRows: Number(data.unexpectedPassRows ?? 0),
        rpcErrorRows: Number(data.rpcErrorRows ?? 0),
        completenessPct: Number(data.completenessPct ?? 0),
        status: data.status === 'complete' ? 'complete' : 'partial',
        createdAtIso: timestampToIso(data.createdAt),
      };
    });

    items.sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));
    return items;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, colPath);
  }
}

export async function loadAuditRunFromDb(runId: string): Promise<CrossChainEvidenceReport | null> {
  const user = auth.currentUser;
  if (!user) return null;

  const runPath = `auditRuns/${runId}`;
  try {
    const parentSnap = await getDoc(doc(db, 'auditRuns', runId));
    if (!parentSnap.exists()) return null;
    const p = parentSnap.data();

    const childSnap = await getDocs(
      query(
        collection(db, 'auditRuns', runId, 'chainResults'),
        where('ownerId', '==', user.uid),
        limit(32)
      )
    );

    const chains: ChainBoundaryEvidence[] = [];
    const matrixRows: BoundaryMatrixRow[] = [];

    for (const cd of childSnap.docs) {
      const data = cd.data();
      if (data.chainData) {
        chains.push(data.chainData as ChainBoundaryEvidence);
      }
      if (Array.isArray(data.matrixRows)) {
        matrixRows.push(...(data.matrixRows as BoundaryMatrixRow[]));
      }
    }

    chains.sort((a, b) => a.chainId - b.chainId);

    // Recompute clusters & generation groups deterministically
    const sharedClusters: CrossChainEvidenceReport['sharedClusters'] = [];
    const groupByKey = (
      resourceType: CrossChainEvidenceReport['sharedClusters'][number]['resourceType'],
      label: string,
      getter: (c: ChainBoundaryEvidence) => string | null
    ) => {
      const map = new Map<string, { display: string; list: string[] }>();
      for (const c of chains) {
        const v = getter(c);
        if (!v) continue;
        const k = v.toLowerCase();
        const cur = map.get(k) ?? { display: v, list: [] };
        cur.list.push(c.chainName);
        map.set(k, cur);
      }
      for (const { display, list } of map.values()) {
        if (list.length > 1) {
          sharedClusters.push({ resourceType, label, addressOrKey: display, chains: list });
        }
      }
    };
    groupByKey('PROXY_ADMIN_OWNER', 'ProxyAdmin.owner 共有', (c) => c.addresses.PROXY_ADMIN_OWNER);
    groupByKey('ETH_LOCKBOX', 'ETH_LOCKBOX 共有', (c) => c.addresses.ETH_LOCKBOX);
    groupByKey('DISPUTE_GAME_FACTORY', 'DisputeGameFactory 共有', (c) => c.addresses.DISPUTE_GAME_FACTORY);

    const genMap = new Map<string, { chains: string[]; guardModel: ChainBoundaryEvidence['portalBytecode']['guardModel'] }>();
    for (const c of chains) {
      const g = genMap.get(c.generationTag) ?? { chains: [], guardModel: c.portalBytecode.guardModel };
      g.chains.push(c.chainName);
      genMap.set(c.generationTag, g);
    }

    const totalRows = matrixRows.length;
    const rpcErrorRows = matrixRows.filter((r) => r.verdict === 'RPC_ERROR').length;
    const blockedRows = matrixRows.filter((r) => r.verdict === 'BLOCKED_REVERT').length;
    const gapRows = matrixRows.filter((r) => r.verdict === 'GAP_7702_NO_ALIAS').length;
    const unexpectedPassRows = matrixRows.filter((r) => r.verdict === 'UNEXPECTED_PASS').length;
    const verifiedRows = totalRows - rpcErrorRows;

    return {
      l1Block: Number(p.l1Block ?? 0),
      l1BlockHex: String(p.l1BlockHex ?? '0x0') as Hex,
      timestampIso: timestampToIso(p.createdAt),
      durationMs: Number(p.durationMs ?? 0),
      subject: {
        address: String(p.subjectAddress) as Address,
        aliasedOnL2: String(p.subjectAliasedOnL2) as Address,
        uncompressedPublicKey: p.subjectUncompressedPublicKey ? (String(p.subjectUncompressedPublicKey) as Hex) : null,
        compressedPublicKey: p.subjectCompressedPublicKey ? (String(p.subjectCompressedPublicKey) as Hex) : null,
        l1AccountKind: p.subjectL1AccountKind ?? 'UNKNOWN',
        l1CodeSizeBytes: typeof p.subjectL1CodeSizeBytes === 'number' && p.subjectL1CodeSizeBytes >= 0 ? p.subjectL1CodeSizeBytes : null,
        l1Eip7702Delegate: null,
      },
      chains,
      matrixRows,
      sharedClusters,
      generationGroups: Array.from(genMap.entries()).map(([generationTag, info]) => ({
        generationTag,
        chains: info.chains,
        guardModel: info.guardModel,
      })),
      completeness: {
        totalRows,
        verifiedRows,
        blockedRows,
        gapRows,
        unexpectedPassRows,
        rpcErrorRows,
        completenessPct: totalRows > 0 ? Number(((verifiedRows / totalRows) * 100).toFixed(2)) : 0,
      },
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, runPath);
  }
}

export async function deleteAuditRunFromDb(runId: string): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;

  const runPath = `auditRuns/${runId}`;
  try {
    const childSnap = await getDocs(
      query(
        collection(db, 'auditRuns', runId, 'chainResults'),
        where('ownerId', '==', user.uid),
        limit(32)
      )
    );
    const batch = writeBatch(db);
    for (const cd of childSnap.docs) {
      batch.delete(cd.ref);
    }
    batch.delete(doc(db, 'auditRuns', runId));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, runPath);
  }
}

export async function saveForensicCheckToDb(params: {
  bridgeId: string;
  txResult?: TxReceiptForensicEvidence | null;
  addrResult?: Address7702Inspection | null;
}): Promise<SavedForensicCheckRecord | null> {
  const user = auth.currentUser;
  if (!user) return null;

  const checkId = makeDocId('chk');
  const docPath = `forensicChecks/${checkId}`;

  let payload: Record<string, unknown> | null = null;
  if (params.txResult) {
    payload = {
      ownerId: user.uid,
      checkKind: 'TX_RECEIPT',
      bridgeId: params.bridgeId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64),
      chainName: clampString(params.txResult.chainName, 80, params.bridgeId),
      network: params.txResult.network,
      targetInput: params.txResult.txHash,
      summary: clampString(params.txResult.summary, 1000, 'Tx receipt checked'),
      details: stripUndefinedDeep(params.txResult as unknown as Record<string, unknown>),
      createdAt: serverTimestamp(),
    };
  } else if (params.addrResult) {
    payload = {
      ownerId: user.uid,
      checkKind: 'ADDRESS_7702',
      bridgeId: params.bridgeId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64),
      chainName: clampString(params.addrResult.chainName, 80, params.bridgeId),
      network: params.addrResult.network,
      targetInput: params.addrResult.address,
      summary: clampString(params.addrResult.summary, 1000, 'EXTCODESIZE inspected'),
      details: stripUndefinedDeep(params.addrResult as unknown as Record<string, unknown>),
      createdAt: serverTimestamp(),
    };
  }
  if (!payload) return null;

  try {
    await setDoc(doc(db, 'forensicChecks', checkId), payload);
    return {
      checkId,
      ownerId: user.uid,
      checkKind: payload.checkKind as 'TX_RECEIPT' | 'ADDRESS_7702',
      bridgeId: String(payload.bridgeId),
      chainName: String(payload.chainName),
      network: payload.network as 'L1' | 'L2',
      targetInput: String(payload.targetInput),
      summary: String(payload.summary),
      details: payload.details as Record<string, unknown>,
      createdAtIso: new Date().toISOString(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, docPath);
  }
}

export async function listSavedForensicChecks(maxItems = 25): Promise<SavedForensicCheckRecord[]> {
  const user = auth.currentUser;
  if (!user) return [];

  const colPath = 'forensicChecks';
  try {
    const q = query(
      collection(db, colPath),
      where('ownerId', '==', user.uid),
      orderBy('createdAt', 'desc'),
      limit(Math.min(maxItems, 50))
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        checkId: d.id,
        ownerId: String(data.ownerId ?? ''),
        checkKind: data.checkKind === 'TX_RECEIPT' ? 'TX_RECEIPT' : 'ADDRESS_7702',
        bridgeId: String(data.bridgeId ?? ''),
        chainName: String(data.chainName ?? ''),
        network: data.network === 'L1' ? 'L1' : 'L2',
        targetInput: String(data.targetInput ?? ''),
        summary: String(data.summary ?? ''),
        details: (data.details ?? {}) as Record<string, unknown>,
        createdAtIso: timestampToIso(data.createdAt),
      };
    });
  } catch {
    // Fallback without composite index requirement if index is not yet built
    try {
      const q = query(
        collection(db, colPath),
        where('ownerId', '==', user.uid),
        limit(Math.min(maxItems, 50))
      );
      const snap = await getDocs(q);
      const items = snap.docs.map((d) => {
        const data = d.data();
        return {
          checkId: d.id,
          ownerId: String(data.ownerId ?? ''),
          checkKind: (data.checkKind === 'TX_RECEIPT' ? 'TX_RECEIPT' : 'ADDRESS_7702') as 'TX_RECEIPT' | 'ADDRESS_7702',
          bridgeId: String(data.bridgeId ?? ''),
          chainName: String(data.chainName ?? ''),
          network: (data.network === 'L1' ? 'L1' : 'L2') as 'L1' | 'L2',
          targetInput: String(data.targetInput ?? ''),
          summary: String(data.summary ?? ''),
          details: (data.details ?? {}) as Record<string, unknown>,
          createdAtIso: timestampToIso(data.createdAt),
        };
      });
      items.sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));
      return items;
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, colPath);
    }
  }
}

export async function deleteForensicCheckFromDb(checkId: string): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const docPath = `forensicChecks/${checkId}`;
  try {
    await deleteDoc(doc(db, 'forensicChecks', checkId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
}

export function diffAuditReports(
  previous: CrossChainEvidenceReport,
  current: CrossChainEvidenceReport
): AuditRunDiffItem[] {
  const prevMap = new Map<string, BoundaryMatrixRow>();
  for (const r of previous.matrixRows) {
    prevMap.set(`${r.authType}:${r.bridgeId}:${r.layer}:${r.targetRole}`, r);
  }
  const diffs: AuditRunDiffItem[] = [];
  for (const curr of current.matrixRows) {
    const key = `${curr.authType}:${curr.bridgeId}:${curr.layer}:${curr.targetRole}`;
    const prev = prevMap.get(key);
    if (!prev || prev.verdict !== curr.verdict || prev.targetAddress !== curr.targetAddress) {
      diffs.push({
        key,
        authLabel: curr.authLabel,
        chainName: curr.chainName,
        layer: curr.layer,
        targetRole: curr.targetRole,
        prevVerdict: prev ? `${prev.verdictLabel} (${prev.targetAddress ?? 'N/A'})` : 'なし',
        currVerdict: `${curr.verdictLabel} (${curr.targetAddress ?? 'N/A'})`,
        prevDetail: prev?.evidenceDetail ?? '',
        currDetail: curr.evidenceDetail,
      });
    }
  }
  return diffs;
}
