import type { InspectionResult, PairGateStatus } from '../types/bridge';
import { buildUnifiedAddresses, DEFAULT_ACCT_ADDRESS } from './inspector';

export interface UnifiedAddressesHeader {
  L2_CDM?: string;
  L2_SB?: string;
  L2MP?: string;
  L1_SB?: string;
  L1_CDM?: string;
  PORTAL?: string | null;
  ETH_LOCKBOX?: string | null;
  ACCT?: string;
}

export interface UnifiedChartToken {
  rank: number;
  key: string;
  l1: string;
  l2: string;
  dec: number;
  capRaw: string;
  amountRaw: string;
  capUnits: number;
  amountUnits: number;
  capFormatted: string;
  amountFormatted: string;
  amountToCapPct: number | null;
  sym: string;
  dest: string;
  val: number;
  estimatedAmountUsd: number | null;
  ord: number;
  grp: number;
  isDestAcct: boolean;
  hasSeparateAmount: boolean;
  gateStatus?: PairGateStatus;
  l1VaultBalanceUsd?: number | null;
  l2TotalSupplyUsd?: number | null;
  depositEventCount?: number;
  finalizeEventCount?: number;
}

export interface UnifiedChartDataset {
  sourceKind: 'live_scan' | 'pasted_json';
  chainId: number | null;
  chainName: string;
  l1ChainId: number | null;
  l1Block: number | null;
  addresses: UnifiedAddressesHeader | null;
  tokens: UnifiedChartToken[];
  totalValUsd: number;
  pricedTokenCount: number;
  unpricedTokenCount: number;
  top10ValUsd: number;
  top10SharePct: number | null;
  acctDestCount: number;
  separateAmountCount: number;
}

function formatUnitsFloat(rawDigits: string, decimals: number): number {
  if (!/^\d+$/.test(rawDigits)) return 0;
  const clean = rawDigits.replace(/^0+/, '') || '0';
  if (clean === '0') return 0;
  const dec = Math.max(0, Math.min(36, Math.trunc(decimals || 0)));
  if (dec === 0) {
    const n = Number(clean);
    return Number.isFinite(n) ? n : 0;
  }
  const padded = clean.padStart(dec + 1, '0');
  const intPart = padded.slice(0, padded.length - dec);
  const fracPart = padded.slice(padded.length - dec, padded.length - dec + 8);
  const n = Number(`${intPart}.${fracPart}`);
  return Number.isFinite(n) ? n : 0;
}

export function formatCompactNumber(value: number, maxDecimals = 4): string {
  if (!Number.isFinite(value)) return '0';
  if (value === 0) return '0';
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) {
    return value.toLocaleString('en-US', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    });
  }
  if (abs >= 1) {
    return value.toLocaleString('en-US', {
      minimumFractionDigits: 0,
      maximumFractionDigits: Math.min(4, maxDecimals),
    });
  }
  if (abs >= 0.0001) {
    return value.toLocaleString('en-US', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 6,
    });
  }
  return value.toExponential(2);
}

export function formatUsdCompact(value: number): string {
  if (!Number.isFinite(value)) return '$0.00';
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1_000_000_000) return `${sign}$${(abs / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) {
    return `${sign}$${abs.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }
  if (abs >= 0.01) {
    return `${sign}$${abs.toFixed(2)}`;
  }
  if (abs === 0) return '$0.00';
  return `${sign}$${abs.toFixed(4)}`;
}

export function formatUsdFull(value: number): string {
  if (!Number.isFinite(value)) return '$0.00';
  const sign = value < 0 ? '-' : '';
  return `${sign}$${Math.abs(value).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function computeBigIntRatioPct(numeratorDigits: string, denominatorDigits: string): number | null {
  if (!/^\d+$/.test(numeratorDigits) || !/^\d+$/.test(denominatorDigits)) return null;
  try {
    const num = BigInt(numeratorDigits);
    const den = BigInt(denominatorDigits);
    if (den === 0n) return null;
    const scaled = (num * 1_000_000n) / den;
    return Number(scaled) / 10_000;
  } catch {
    return null;
  }
}

function sanitizeLargeIntField(value: unknown): string {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) return trimmed;
    const n = Number(trimmed);
    if (Number.isFinite(n) && n >= 0) return BigInt(Math.trunc(n)).toString();
    return '0';
  }
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return BigInt(Math.trunc(value)).toString();
  }
  if (typeof value === 'bigint' && value >= 0n) {
    return value.toString();
  }
  return '0';
}

function finalizeDataset(
  partial: {
    sourceKind: 'live_scan' | 'pasted_json';
    chainId: number | null;
    chainName: string;
    l1ChainId: number | null;
    l1Block: number | null;
    addresses: UnifiedAddressesHeader | null;
    tokens: UnifiedChartToken[];
  }
): UnifiedChartDataset {
  const totalValUsd = partial.tokens.reduce((acc, t) => acc + (t.val > 0 ? t.val : 0), 0);
  const priced = partial.tokens.filter((t) => t.val > 0);
  const sortedByVal = [...priced].sort((a, b) => b.val - a.val);
  const top10ValUsd = sortedByVal.slice(0, 10).reduce((acc, t) => acc + t.val, 0);

  return {
    ...partial,
    totalValUsd,
    pricedTokenCount: priced.length,
    unpricedTokenCount: partial.tokens.length - priced.length,
    top10ValUsd,
    top10SharePct: totalValUsd > 0 ? (top10ValUsd / totalValUsd) * 100 : null,
    acctDestCount: partial.tokens.filter((t) => t.isDestAcct).length,
    separateAmountCount: partial.tokens.filter((t) => t.hasSeparateAmount).length,
  };
}

/**
 * Parses unified JSON text without losing precision on arbitrary-precision
 * unquoted uint256 integers in "cap" and "amount" fields.
 */
export function parseUnifiedJsonText(rawText: string): UnifiedChartDataset {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error('JSON テキストが空です。');
  }

  // Preserve arbitrarily large unquoted integers for cap/amount before JSON.parse
  const normalizedJson = trimmed.replace(
    /"(cap|amount)"\s*:\s*(\d+)(?=\s*[,}\]])/g,
    '"$1": "$2"'
  );

  let parsed: unknown;
  try {
    parsed = JSON.parse(normalizedJson);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`JSON パースに失敗しました: ${msg}`);
  }

  let chainId: number | null = null;
  let chainName = 'Pasted Unified JSON';
  let l1ChainId: number | null = null;
  let l1Block: number | null = null;
  let addresses: UnifiedAddressesHeader | null = null;
  let rawTokens: unknown[] = [];

  if (Array.isArray(parsed)) {
    rawTokens = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    if (typeof obj.chainId === 'number') chainId = obj.chainId;
    if (typeof obj.chainName === 'string' && obj.chainName.trim()) {
      chainName = obj.chainName.trim();
    }
    if (typeof obj.l1ChainId === 'number') l1ChainId = obj.l1ChainId;
    if (typeof obj.l1Block === 'number') l1Block = obj.l1Block;
    if (obj.addresses && typeof obj.addresses === 'object') {
      addresses = obj.addresses as UnifiedAddressesHeader;
    }
    if (Array.isArray(obj.tokens)) {
      rawTokens = obj.tokens;
    } else if (Array.isArray(obj.pairs)) {
      throw new Error('詳細ペア形式ではなく、統一フォーマット JSON（tokens配列）を入力してください。');
    } else {
      throw new Error('JSON 内に "tokens" 配列が見つかりませんでした。');
    }
  } else {
    throw new Error('ルート要素はオブジェクトまたは配列である必要があります。');
  }

  if (rawTokens.length === 0) {
    throw new Error('tokens 配列にトークンデータが 0 件です。');
  }

  const acctLower = (addresses?.ACCT || DEFAULT_ACCT_ADDRESS).toLowerCase();

  const tokens: UnifiedChartToken[] = rawTokens.map((item, idx) => {
    const row = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const dec = typeof row.dec === 'number' && Number.isFinite(row.dec) ? row.dec : 18;
    const capRaw = sanitizeLargeIntField(row.cap);
    const amountRaw = sanitizeLargeIntField(row.amount);
    const capUnits = formatUnitsFloat(capRaw, dec);
    const amountUnits = formatUnitsFloat(amountRaw, dec);
    const val = typeof row.val === 'number' && Number.isFinite(row.val) ? row.val : 0;
    const dest = typeof row.dest === 'string' ? row.dest : '';
    const amountToCapPct = computeBigIntRatioPct(amountRaw, capRaw);
    const estimatedAmountUsd =
      val > 0 && capUnits > 0 ? val * (amountUnits / capUnits) : null;

    return {
      rank: idx + 1,
      key: typeof row.key === 'string' && row.key ? row.key : `#${idx + 1}`,
      l1: typeof row.l1 === 'string' ? row.l1 : '',
      l2: typeof row.l2 === 'string' ? row.l2 : '',
      dec,
      capRaw,
      amountRaw,
      capUnits,
      amountUnits,
      capFormatted: formatCompactNumber(capUnits),
      amountFormatted: formatCompactNumber(amountUnits),
      amountToCapPct,
      sym: typeof row.sym === 'string' && row.sym ? row.sym : 'UNKNOWN',
      dest,
      val,
      estimatedAmountUsd,
      ord: typeof row.ord === 'number' && Number.isFinite(row.ord) ? row.ord : 0,
      grp: typeof row.grp === 'number' && Number.isFinite(row.grp) ? row.grp : 0,
      isDestAcct: dest.toLowerCase() === acctLower,
      hasSeparateAmount: capRaw !== amountRaw && BigInt(amountRaw) > 0n,
    };
  });

  return finalizeDataset({
    sourceKind: 'pasted_json',
    chainId,
    chainName,
    l1ChainId,
    l1Block,
    addresses,
    tokens,
  });
}

export function inspectionResultToUnifiedChartData(
  result: InspectionResult,
  acctAddress?: string
): UnifiedChartDataset {
  const addresses = buildUnifiedAddresses(result, acctAddress);
  const acctLower = addresses.ACCT.toLowerCase();
  const activePairs = result.pairs.filter((p) => p.gate.checks.hasDeposit);

  const tokens: UnifiedChartToken[] = activePairs.map((p, idx) => {
    const capRaw = /^\d+$/.test(p.depositRaw) ? p.depositRaw : '0';
    const finAmt = p.latestFinalize?.amountRaw;
    const amountRaw =
      finAmt && /^\d+$/.test(finAmt) && BigInt(finAmt) > 0n ? finAmt : capRaw;
    const dest = p.latestFinalize?.bridgeTo ?? p.latestFinalize?.bridgeFrom ?? addresses.ACCT;
    const dec = p.l1Token.decimals;
    const capUnits = formatUnitsFloat(capRaw, dec);
    const amountUnits = formatUnitsFloat(amountRaw, dec);
    const val = p.depositUsd !== null && Number.isFinite(p.depositUsd) ? p.depositUsd : 0;
    const amountToCapPct = computeBigIntRatioPct(amountRaw, capRaw);
    const estimatedAmountUsd =
      val > 0 && capUnits > 0 ? val * (amountUnits / capUnits) : null;

    return {
      rank: idx + 1,
      key: `${p.l1Token.address.slice(0, 10)}#${idx + 1}`,
      l1: p.l1Token.address,
      l2: p.l2Token.address,
      dec,
      capRaw,
      amountRaw,
      capUnits,
      amountUnits,
      capFormatted: formatCompactNumber(capUnits),
      amountFormatted: formatCompactNumber(amountUnits),
      amountToCapPct,
      sym: p.l1Token.symbol,
      dest,
      val,
      estimatedAmountUsd,
      ord: 0,
      grp: 0,
      isDestAcct: dest.toLowerCase() === acctLower,
      hasSeparateAmount: capRaw !== amountRaw && BigInt(amountRaw) > 0n,
      gateStatus: p.gate.status,
      l1VaultBalanceUsd: p.l1Token.bridgeBalanceUsd,
      l2TotalSupplyUsd: p.l2Token.totalSupplyUsd,
      depositEventCount: p.depositEventCount,
      finalizeEventCount: p.finalizeEventCount,
    };
  });

  return finalizeDataset({
    sourceKind: 'live_scan',
    chainId: result.l2Chain.chainId,
    chainName: result.l2Chain.name,
    l1ChainId: result.l1Chain.chainId,
    l1Block: result.l1Chain.latestBlock,
    addresses,
    tokens,
  });
}

export function serializeUnifiedSubsetJson(
  dataset: UnifiedChartDataset,
  selectedTokens: UnifiedChartToken[],
  opts?: {
    includeAddressesHeader?: boolean;
    sequentialOrd?: boolean;
  }
): string {
  const ordered = [...selectedTokens].sort((a, b) => {
    if (b.val !== a.val) return b.val - a.val;
    if (b.capUnits !== a.capUnits) return b.capUnits - a.capUnits;
    return a.rank - b.rank;
  });

  const sequentialOrd = opts?.sequentialOrd ?? false;
  const rows = ordered.map((row, idx) => ({
    key: row.l1 ? `${row.l1.slice(0, 10)}#${idx + 1}` : row.key,
    l1: row.l1,
    l2: row.l2,
    dec: row.dec,
    cap: `__RAW_UINT_${row.capRaw}__`,
    amount: `__RAW_UINT_${row.amountRaw}__`,
    sym: row.sym,
    dest: row.dest,
    val: row.val,
    ord: sequentialOrd ? idx : row.ord,
    grp: row.grp,
  }));

  const includeAddressesHeader = opts?.includeAddressesHeader ?? true;
  const payload =
    includeAddressesHeader && dataset.addresses
      ? {
          ...(dataset.chainId !== null ? { chainId: dataset.chainId } : {}),
          chainName: dataset.chainName,
          ...(dataset.l1ChainId !== null ? { l1ChainId: dataset.l1ChainId } : {}),
          ...(dataset.l1Block !== null ? { l1Block: dataset.l1Block } : {}),
          addresses: dataset.addresses,
          tokens: rows,
        }
      : rows;

  return JSON.stringify(payload, null, 2).replace(/"__RAW_UINT_(\d+)__"/g, '$1');
}

