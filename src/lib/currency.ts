export interface UsdJpyQuote {
  rate: number;
  source: string;
  updatedAt: string;
}

export const FALLBACK_USD_JPY_RATE = 155.0;

export async function fetchLiveUsdJpyRate(): Promise<UsdJpyQuote | null> {
  // 1. open.er-api.com (no API key, CORS enabled)
  try {
    const res = await fetch('https://open.er-api.com/v6/latest/USD', {
      signal: AbortSignal.timeout(6000),
    });
    if (res.ok) {
      const json = (await res.json()) as {
        rates?: { JPY?: number };
        time_last_update_utc?: string;
      };
      const jpy = json.rates?.JPY;
      if (typeof jpy === 'number' && Number.isFinite(jpy) && jpy > 10 && jpy < 1000) {
        return {
          rate: Math.round(jpy * 100) / 100,
          source: 'open.er-api.com',
          updatedAt: json.time_last_update_utc ?? new Date().toISOString(),
        };
      }
    }
  } catch {
    // Try next source
  }

  // 2. api.frankfurter.app (ECB reference rate, CORS enabled)
  try {
    const res = await fetch('https://api.frankfurter.app/latest?from=USD&to=JPY', {
      signal: AbortSignal.timeout(6000),
    });
    if (res.ok) {
      const json = (await res.json()) as {
        rates?: { JPY?: number };
        date?: string;
      };
      const jpy = json.rates?.JPY;
      if (typeof jpy === 'number' && Number.isFinite(jpy) && jpy > 10 && jpy < 1000) {
        return {
          rate: Math.round(jpy * 100) / 100,
          source: 'frankfurter.app',
          updatedAt: json.date ?? new Date().toISOString(),
        };
      }
    }
  } catch {
    // Both failed
  }

  return null;
}

export function formatJpyFull(usd: number | null | undefined, usdJpyRate: number): string {
  if (usd === null || usd === undefined || !Number.isFinite(usd) || !Number.isFinite(usdJpyRate)) {
    return '—';
  }
  const jpy = Math.round(usd * usdJpyRate);
  if (jpy < 0) {
    return `-¥${Math.abs(jpy).toLocaleString('ja-JP')}`;
  }
  return `¥${jpy.toLocaleString('ja-JP')}`;
}

export function formatJpyCompact(usd: number | null | undefined, usdJpyRate: number): string {
  if (usd === null || usd === undefined || !Number.isFinite(usd) || !Number.isFinite(usdJpyRate)) {
    return '—';
  }
  const jpy = usd * usdJpyRate;
  const abs = Math.abs(jpy);
  const sign = jpy < 0 ? '-' : '';

  if (abs >= 1_000_000_000_000) {
    return `${sign}約 ${(abs / 1_000_000_000_000).toFixed(2)}兆円`;
  }
  if (abs >= 100_000_000) {
    return `${sign}約 ${(abs / 100_000_000).toLocaleString('ja-JP', {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    })}億円`;
  }
  if (abs >= 10_000) {
    return `${sign}約 ${(abs / 10_000).toLocaleString('ja-JP', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 1,
    })}万円`;
  }
  if (abs === 0) return '¥0';
  return `${sign}¥${Math.round(abs).toLocaleString('ja-JP')}`;
}
