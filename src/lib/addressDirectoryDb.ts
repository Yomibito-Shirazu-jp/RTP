import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  startAfter,
  where,
  writeBatch,
  type DocumentData,
  type Query,
  type QueryDocumentSnapshot,
  type Timestamp,
} from 'firebase/firestore';
import type { Address, Hex } from 'viem';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import type {
  AddressLayer,
  AllChainsAddressDirectory,
  ChainAddressRow,
  ChainDirectoryMeta,
} from './addressDirectory';

export interface SavedAddressDirectorySummary {
  dirId: string;
  l1Block: number;
  l1BlockHex: Hex;
  chainCount: number;
  addressCount: number;
  fetchedAtIso: string;
  createdAtMs: number;
}

const VALID_LAYERS: ReadonlySet<AddressLayer> = new Set([
  'L1',
  'L2',
  'L1->L2',
  'TOKEN_L1',
  'TOKEN_L2',
]);

function requireOwnerUid(): string {
  const uid = auth.currentUser?.uid;
  if (!uid) {
    throw new Error('Firebase に保存・読込するには Google ログインが必要です。');
  }
  return uid;
}

function makeDirectoryId(l1Block: number): string {
  const rand = Math.random().toString(36).slice(2, 8);
  const safeBlock = Math.max(0, Math.trunc(l1Block));
  return `dir_b${safeBlock}_${Date.now()}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function timestampToMs(ts: unknown, fallbackIso?: string): number {
  if (ts && typeof ts === 'object' && 'toMillis' in ts && typeof (ts as Timestamp).toMillis === 'function') {
    return (ts as Timestamp).toMillis();
  }
  if (fallbackIso) {
    const parsed = Date.parse(fallbackIso);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return 0;
}

function sanitizeEntryPayload(
  row: ChainAddressRow,
  dirId: string,
  ownerId: string,
  l1Block: number,
  sortOrder: number
) {
  const layer: AddressLayer = VALID_LAYERS.has(row.layer) ? row.layer : 'L1';
  const explorerUrl = row.explorerUrl.startsWith('https://')
    ? row.explorerUrl.slice(0, 256)
    : `https://etherscan.io/address/${row.address}`;
  return {
    dirId,
    ownerId,
    varKey: row.varKey.slice(0, 128),
    chainId: Math.max(1, Math.trunc(row.chainId)),
    chainName: row.chainName.slice(0, 80),
    layer,
    role: row.role.slice(0, 110),
    address: row.address,
    explorerUrl,
    l1Block,
    sortOrder,
    createdAt: serverTimestamp(),
  };
}

/**
 * Saves ALL rows of the All-Chains Address Directory into Firestore without any 1,000-row cap.
 * Batch 1 atomically creates /addressDirectories/{dirId} + first 450 entry documents.
 * Remaining rows are committed in concurrent 450-op batches with live progress callbacks.
 */
export async function saveAllAddressesToFirebase(
  directory: AllChainsAddressDirectory,
  onProgress?: (saved: number, total: number) => void
): Promise<SavedAddressDirectorySummary> {
  const ownerId = requireOwnerUid();
  if (!directory.rows.length) {
    throw new Error('保存対象のアドレスが0件です。');
  }

  const dirId = makeDirectoryId(directory.l1Block);
  const l1Block = Math.max(0, Math.trunc(directory.l1Block));
  const l1BlockHex: Hex = /^0x[0-9a-fA-F]+$/.test(directory.l1BlockHex)
    ? directory.l1BlockHex
    : (`0x${l1Block.toString(16)}` as Hex);
  const chainCount = Math.min(500, Math.max(1, Math.trunc(directory.chainCount)));
  const fetchedAtIso = (directory.fetchedAtIso || new Date().toISOString()).slice(0, 64);

  const seen = new Set<string>();
  const rowsToSave: ChainAddressRow[] = [];
  for (const row of directory.rows) {
    if (seen.has(row.varKey)) continue;
    if (!/^[0-9]+_[A-Z0-9_]+$/.test(row.varKey) || row.varKey.length > 128) continue;
    if (!/^[A-Z0-9_]+$/.test(row.role) || row.role.length > 110) continue;
    if (!/^0x[0-9a-fA-F]{40}$/.test(row.address)) continue;
    seen.add(row.varKey);
    rowsToSave.push(row);
  }

  if (rowsToSave.length === 0) {
    throw new Error('有効なアドレス行が見つかりませんでした。');
  }

  const total = rowsToSave.length;
  const parentRef = doc(db, 'addressDirectories', dirId);

  try {
    const CHUNK = 450;
    const firstSlice = rowsToSave.slice(0, CHUNK);

    // Batch 1: Parent doc + first <= 450 entries atomically
    const firstBatch = writeBatch(db);
    firstBatch.set(parentRef, {
      ownerId,
      l1Block,
      l1BlockHex,
      chainCount,
      addressCount: total,
      fetchedAtIso,
      createdAt: serverTimestamp(),
    });
    firstSlice.forEach((row, idx) => {
      const entryRef = doc(db, 'addressDirectories', dirId, 'entries', row.varKey);
      firstBatch.set(entryRef, sanitizeEntryPayload(row, dirId, ownerId, l1Block, idx));
    });
    await firstBatch.commit();

    let savedSoFar = firstSlice.length;
    onProgress?.(savedSoFar, total);

    // Build remaining chunks
    const remainingChunks: Array<{ offset: number; slice: ChainAddressRow[] }> = [];
    for (let offset = CHUNK; offset < total; offset += CHUNK) {
      remainingChunks.push({ offset, slice: rowsToSave.slice(offset, offset + CHUNK) });
    }

    // Commit remaining chunks with bounded concurrency (4 batches at a time)
    const CONCURRENCY = 4;
    for (let i = 0; i < remainingChunks.length; i += CONCURRENCY) {
      const group = remainingChunks.slice(i, i + CONCURRENCY);
      await Promise.all(
        group.map(async ({ offset, slice }) => {
          const batch = writeBatch(db);
          slice.forEach((row, idx) => {
            const entryRef = doc(db, 'addressDirectories', dirId, 'entries', row.varKey);
            batch.set(entryRef, sanitizeEntryPayload(row, dirId, ownerId, l1Block, offset + idx));
          });
          await batch.commit();
          savedSoFar += slice.length;
          onProgress?.(savedSoFar, total);
        })
      );
    }

    return {
      dirId,
      l1Block,
      l1BlockHex,
      chainCount,
      addressCount: total,
      fetchedAtIso,
      createdAtMs: Date.now(),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `addressDirectories/${dirId}`);
  }
}

/**
 * Lists saved address directory snapshots owned by the currently signed-in user.
 */
export async function listSavedAddressDirectories(
  maxItems = 30
): Promise<SavedAddressDirectorySummary[]> {
  const ownerId = requireOwnerUid();
  try {
    const q = query(
      collection(db, 'addressDirectories'),
      where('ownerId', '==', ownerId),
      limit(Math.min(50, Math.max(1, maxItems)))
    );
    const snap = await getDocs(q);
    const list: SavedAddressDirectorySummary[] = snap.docs.map((d) => {
      const data = d.data();
      const fetchedAtIso = String(data.fetchedAtIso ?? '');
      return {
        dirId: d.id,
        l1Block: Number(data.l1Block ?? 0),
        l1BlockHex: String(data.l1BlockHex ?? '0x0') as Hex,
        chainCount: Number(data.chainCount ?? 0),
        addressCount: Number(data.addressCount ?? 0),
        fetchedAtIso,
        createdAtMs: timestampToMs(data.createdAt, fetchedAtIso),
      };
    });

    list.sort((a, b) => b.createdAtMs - a.createdAtMs || b.l1Block - a.l1Block);
    return list;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'addressDirectories');
  }
}

/**
 * Loads ALL entry documents of a saved address directory snapshot via cursor pagination (no 1,000-row cap).
 */
export async function loadAddressDirectoryFromFirebase(
  dirId: string,
  onProgress?: (loaded: number, total: number) => void
): Promise<AllChainsAddressDirectory> {
  const ownerId = requireOwnerUid();
  const parentPath = `addressDirectories/${dirId}`;

  try {
    const parentSnap = await getDoc(doc(db, 'addressDirectories', dirId));
    if (!parentSnap.exists()) {
      throw new Error('指定されたスナップショットが Firebase 上に見つかりません。');
    }
    const meta = parentSnap.data();
    const expectedTotal = Number(meta.addressCount ?? 0);

    const PAGE_SIZE = 2000;
    const rowsWithOrder: Array<{ sortOrder: number; row: ChainAddressRow }> = [];
    let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
    const entriesCol = collection(db, 'addressDirectories', dirId, 'entries');

    while (true) {
      const q: Query<DocumentData> = cursor
        ? query(entriesCol, where('ownerId', '==', ownerId), startAfter(cursor), limit(PAGE_SIZE))
        : query(entriesCol, where('ownerId', '==', ownerId), limit(PAGE_SIZE));
      const snap = await getDocs(q);
      for (const d of snap.docs) {
        const data = d.data();
        const layerRaw = String(data.layer ?? 'L1') as AddressLayer;
        const row: ChainAddressRow = {
          varKey: String(data.varKey ?? d.id),
          chainId: Number(data.chainId ?? 0),
          chainName: String(data.chainName ?? ''),
          layer: VALID_LAYERS.has(layerRaw) ? layerRaw : 'L1',
          role: String(data.role ?? ''),
          address: String(data.address ?? '') as Address,
          explorerUrl: String(data.explorerUrl ?? ''),
        };
        rowsWithOrder.push({
          sortOrder: Number(data.sortOrder ?? 0),
          row,
        });
      }
      onProgress?.(rowsWithOrder.length, expectedTotal || rowsWithOrder.length);
      if (snap.docs.length < PAGE_SIZE) break;
      cursor = snap.docs[snap.docs.length - 1];
    }

    rowsWithOrder.sort((a, b) => a.sortOrder - b.sortOrder);
    const rows = rowsWithOrder.map((x) => x.row);

    // Reconstruct chains metadata in order of first appearance
    const chainMap = new Map<number, ChainDirectoryMeta>();
    for (const r of rows) {
      const existing = chainMap.get(r.chainId);
      if (existing) {
        existing.addressCount++;
      } else {
        const isTestnet = /sepolia|testnet|devnet/i.test(r.chainName);
        chainMap.set(r.chainId, {
          chainId: r.chainId,
          chainName: r.chainName,
          isTestnet,
          explorerUrl: r.explorerUrl.replace(/\/address\/0x[0-9a-fA-F]{40}$/, ''),
          addressCount: 1,
        });
      }
    }
    const chains = Array.from(chainMap.values());

    return {
      l1Block: Number(meta.l1Block ?? 0),
      l1BlockHex: String(meta.l1BlockHex ?? '0x0') as Hex,
      fetchedAtIso: String(meta.fetchedAtIso ?? new Date().toISOString()),
      durationMs: 0,
      chainCount: chains.length || Number(meta.chainCount ?? 0),
      chains,
      rows,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, parentPath);
  }
}

/**
 * Deletes ALL entry subdocuments (paginated in 450-op batches) and the parent snapshot document.
 */
export async function deleteAddressDirectoryFromFirebase(dirId: string): Promise<void> {
  const ownerId = requireOwnerUid();
  const parentPath = `addressDirectories/${dirId}`;

  try {
    const CHUNK = 450;
    while (true) {
      const q = query(
        collection(db, 'addressDirectories', dirId, 'entries'),
        where('ownerId', '==', ownerId),
        limit(CHUNK)
      );
      const snap = await getDocs(q);
      if (snap.empty) break;
      const batch = writeBatch(db);
      for (const d of snap.docs) {
        batch.delete(d.ref);
      }
      await batch.commit();
      if (snap.docs.length < CHUNK) break;
    }

    const parentBatch = writeBatch(db);
    parentBatch.delete(doc(db, 'addressDirectories', dirId));
    await parentBatch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, parentPath);
  }
}
