import type { Address, Hex } from 'viem';

export type AddressLayer = 'L1' | 'L2' | 'L1->L2' | 'TOKEN_L1' | 'TOKEN_L2';

export interface ChainDirectoryMeta {
  chainId: number;
  chainName: string;
  isTestnet: boolean;
  explorerUrl: string;
  addressCount: number;
}

export interface ChainAddressRow {
  varKey: string;
  chainId: number;
  chainName: string;
  layer: AddressLayer;
  role: string;
  address: Address;
  explorerUrl: string;
}

export interface AllChainsAddressDirectory {
  l1Block: number;
  l1BlockHex: Hex;
  fetchedAtIso: string;
  durationMs: number;
  chainCount: number;
  chains: ChainDirectoryMeta[];
  rows: ChainAddressRow[];
}

export async function fetchAllChainsAddressDirectory(params?: {
  forceRefresh?: boolean;
  signal?: AbortSignal;
}): Promise<AllChainsAddressDirectory> {
  const qs = params?.forceRefresh ? '?refresh=1' : '';
  const res = await fetch(`/api/all-chains-directory${qs}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal: params?.signal,
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`全チェーンアドレス取得失敗 (HTTP ${res.status}): ${errText.slice(0, 200)}`);
  }
  const data = (await res.json()) as AllChainsAddressDirectory;
  if (!data || !Array.isArray(data.rows)) {
    throw new Error('サーバーから有効なアドレス一覧を取得できませんでした。');
  }
  return data;
}

const DIRECTORY_HEADERS = ['var_key', 'chain_id', 'chain_name', 'layer', 'role', 'address', 'l1_block'];

/**
 * Encodes the flat address directory table into standard RSV (Rows of String Values, .rsv) binary format.
 * Spec: Each non-null UTF-8 string value is terminated by 0xFF; null is 0xFE; each row is terminated by 0xFD.
 */
export function buildDirectoryRsvBytes(rows: ChainAddressRow[], l1Block: number): Uint8Array {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  let totalBytes = 0;

  const pushByte = (b: number) => {
    const arr = new Uint8Array(1);
    arr[0] = b;
    parts.push(arr);
    totalBytes += 1;
  };

  const appendRow = (cells: Array<string | number | null>) => {
    for (const cell of cells) {
      if (cell === null || cell === undefined) {
        pushByte(0xfe);
      } else {
        const encoded = encoder.encode(String(cell));
        parts.push(encoded);
        totalBytes += encoded.length;
        pushByte(0xff);
      }
    }
    pushByte(0xfd);
  };

  appendRow(DIRECTORY_HEADERS);
  for (const r of rows) {
    appendRow([r.varKey, r.chainId, r.chainName, r.layer, r.role, r.address, l1Block]);
  }

  const out = new Uint8Array(totalBytes);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/**
 * Encodes the flat address directory table into standard RFC-4180 CSV text.
 */
export function buildDirectoryCsv(rows: ChainAddressRow[], l1Block: number): string {
  const escape = (v: string | number) => {
    const s = String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines: string[] = [DIRECTORY_HEADERS.join(',')];
  for (const r of rows) {
    lines.push(
      [r.varKey, r.chainId, r.chainName, r.layer, r.role, r.address, l1Block].map(escape).join(',')
    );
  }
  return lines.join('\r\n');
}
