import {
  decodeAbiParameters,
  decodeFunctionResult,
  encodeFunctionData,
  hexToString,
  parseAbi,
  type Address,
  type Hex,
} from 'viem';
import type { ProxyMode } from '../types/bridge';

export const MULTICALL3_ADDRESS: Address = '0xcA11bde05977b3631167028862bE2a173976CA11';

const multicall3Abi = parseAbi([
  'struct Call3 { address target; bool allowFailure; bytes callData; }',
  'struct Result { bool success; bytes returnData; }',
  'function aggregate3(Call3[] calls) payable returns (Result[] returnData)',
]);

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse<T = unknown> {
  jsonrpc: string;
  id: number | string | null;
  result?: T;
  error?: JsonRpcError;
}

export interface RpcCallerOptions {
  rpcUrl: string;
  fallbackRpcUrls?: string[];
  proxyMode: ProxyMode;
  signal?: AbortSignal;
  onRequest?: () => void;
  /** Per-attempt HTTP timeout covering headers + body read (default 25_000 ms). */
  requestTimeoutMs?: number;
}

const corsBlockedHosts = new Set<string>();

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new DOMException('Aborted', 'AbortError'));
      },
      { once: true }
    );
  });
}

const PROVIDER_FAILURE_SNIPPETS = [
  'temporary internal error',
  'please retry',
  'trace-id',
  'managed rpc unavailable',
  'compute units per second',
  'rate limit',
  'too many requests',
  'capacity exceeded',
  'not available on free plan',
  'no available nodes',
  'timeout',
  'timed out',
  'fetch failed',
  'upstream',
  'unauthorized',
  'forbidden',
  'invalid api key',
  'missing trie node',
  'header not found',
  'block not found',
  'internal error',
  'service unavailable',
  'bad gateway',
  'gateway timeout',
  'limit exceeded',
];

const IMMEDIATE_FAILOVER_SNIPPETS = [
  'managed rpc unavailable',
  'not available on free plan',
  'invalid api key',
  'unauthorized',
  'forbidden',
  'unsupported network',
];

export function isEvmExecutionRevert(rpcError?: JsonRpcError): boolean {
  if (!rpcError) return false;
  const msg = (rpcError.message || '').toLowerCase();
  if (PROVIDER_FAILURE_SNIPPETS.some((s) => msg.includes(s))) {
    return false;
  }
  if (rpcError.code === 3) return true;
  if (typeof rpcError.data === 'string' && /^0x[0-9a-fA-F]{8,}$/.test(rpcError.data)) {
    return true;
  }
  return (
    msg.includes('execution reverted') ||
    msg.includes('reverted') ||
    msg.includes('revert') ||
    msg.includes('vm execution error') ||
    msg.includes('invalid opcode') ||
    msg.includes('out of gas')
  );
}

export function isProviderTransientError(status: number, rpcError?: JsonRpcError): boolean {
  if (
    status === 401 ||
    status === 403 ||
    status === 404 ||
    status === 408 ||
    status === 429 ||
    status >= 500
  ) {
    return true;
  }
  if (!rpcError) return false;
  if (isEvmExecutionRevert(rpcError)) return false;
  const msg = (rpcError.message || '').toLowerCase();
  return (
    rpcError.code === 429 ||
    rpcError.code === 35 ||
    rpcError.code === -32603 ||
    rpcError.code === -32005 ||
    rpcError.code === -32011 ||
    PROVIDER_FAILURE_SNIPPETS.some((s) => msg.includes(s))
  );
}

function shouldFailoverImmediately(status: number, rpcError?: JsonRpcError): boolean {
  if (status === 401 || status === 403 || status === 404) return true;
  if (!rpcError) return false;
  if (rpcError.code === 35) return true;
  const msg = (rpcError.message || '').toLowerCase();
  return IMMEDIATE_FAILOVER_SNIPPETS.some((s) => msg.includes(s));
}

export class SmartRpcClient {
  public readonly rpcUrl: string;
  private readonly rpcUrls: string[];
  private activeIndex = 0;
  private readonly proxyMode: ProxyMode;
  private readonly signal?: AbortSignal;
  private readonly onRequest?: () => void;
  private readonly requestTimeoutMs: number;
  private nextId = 1;
  private multicallSupported: boolean | null = null;

  constructor(opts: RpcCallerOptions) {
    this.rpcUrl = opts.rpcUrl.trim();
    const list = [this.rpcUrl, ...(opts.fallbackRpcUrls ?? [])]
      .map((u) => u.trim())
      .filter((u, idx, arr) => Boolean(u) && arr.indexOf(u) === idx);
    this.rpcUrls = list.length > 0 ? list : [this.rpcUrl];
    this.proxyMode = opts.proxyMode;
    this.signal = opts.signal;
    this.onRequest = opts.onRequest;
    this.requestTimeoutMs = Math.max(3000, Math.min(120_000, opts.requestTimeoutMs ?? 25_000));
  }

  private async postJsonSingle<T>(targetUrl: string, payload: unknown, maxAttempts: number): Promise<T> {
    const managedMatch = targetUrl.match(/^managed:\/\/(alchemy|drpc)\/([a-z0-9_-]+)$/i);
    let useProxy =
      !managedMatch &&
      (this.proxyMode === 'proxy' ||
        (this.proxyMode === 'auto' && corsBlockedHosts.has(targetUrl)));

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (this.signal?.aborted) {
        throw new DOMException('Scan cancelled by user', 'AbortError');
      }

      this.onRequest?.();

      const reqCtrl = new AbortController();
      let timedOut = false;
      const onParentAbort = () => reqCtrl.abort();
      if (this.signal) {
        if (this.signal.aborted) {
          throw new DOMException('Scan cancelled by user', 'AbortError');
        }
        this.signal.addEventListener('abort', onParentAbort, { once: true });
      }
      const timeoutTimer = setTimeout(() => {
        timedOut = true;
        reqCtrl.abort();
      }, this.requestTimeoutMs);

      try {
        let res: Response;
        let rawText: string;
        try {
          res = managedMatch
            ? await fetch('/api/rpc-managed', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  provider: managedMatch[1].toLowerCase(),
                  network: managedMatch[2].toLowerCase(),
                  payload,
                }),
                signal: reqCtrl.signal,
              })
            : useProxy
              ? await fetch('/api/rpc-proxy', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ rpcUrl: targetUrl, payload }),
                  signal: reqCtrl.signal,
                })
              : await fetch(targetUrl, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(payload),
                  signal: reqCtrl.signal,
                });

          rawText = await res.text();
        } catch (fetchErr) {
          if (timedOut && !this.signal?.aborted) {
            throw new Error(`RPC request timed out (${this.requestTimeoutMs}ms) on ${targetUrl}`);
          }
          throw fetchErr;
        } finally {
          clearTimeout(timeoutTimer);
          this.signal?.removeEventListener('abort', onParentAbort);
        }
        let json: T | null = null;
        try {
          json = JSON.parse(rawText) as T;
        } catch {
          const preview = rawText.trim().slice(0, 140) || `HTTP ${res.status}`;
          if (shouldFailoverImmediately(res.status) && this.rpcUrls.length > 1) {
            throw new Error(`RPC unavailable (${res.status}) on ${targetUrl}: ${preview}`);
          }
          if (isProviderTransientError(res.status) && attempt < maxAttempts - 1) {
            const delay = 350 * Math.pow(2, attempt) + Math.floor(Math.random() * 120);
            await sleep(delay, this.signal);
            continue;
          }
          const err = new Error(`RPC HTTP ${res.status}: ${preview}`);
          (err as Error & { noRetry?: boolean }).noRetry = res.status === 413 || res.status === 400;
          throw err;
        }

        const singleErr = !Array.isArray(json)
          ? (json as unknown as JsonRpcResponse)?.error
          : undefined;
        const batchTransientErr = Array.isArray(json)
          ? (json as unknown as Array<JsonRpcResponse>).find((item) =>
              isProviderTransientError(res.status, item?.error)
            )?.error
          : undefined;
        const effectiveErr = singleErr ?? batchTransientErr;

        if (isProviderTransientError(res.status, effectiveErr)) {
          if (shouldFailoverImmediately(res.status, effectiveErr) && this.rpcUrls.length > 1) {
            throw new Error(
              `RPC unavailable on ${targetUrl}: ${effectiveErr?.message ?? `HTTP ${res.status}`}`
            );
          }
          if (attempt < maxAttempts - 1) {
            const delay = 350 * Math.pow(2, attempt) + Math.floor(Math.random() * 120);
            await sleep(delay, this.signal);
            continue;
          }
          if (this.rpcUrls.length > 1) {
            throw new Error(
              `RPC transient/rate-limit failure on ${targetUrl}: ${effectiveErr?.message ?? `HTTP ${res.status}`}`
            );
          }
        }

        return json;
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          throw err;
        }
        if ((err as { noRetry?: boolean })?.noRetry) {
          throw err;
        }
        if (!managedMatch && !useProxy && this.proxyMode === 'auto') {
          corsBlockedHosts.add(targetUrl);
          useProxy = true;
          continue;
        }
        if (attempt < maxAttempts - 1 && !String(err).includes('RPC unavailable')) {
          const delay = 300 * Math.pow(2, attempt);
          await sleep(delay, this.signal);
          continue;
        }
        throw err;
      }
    }

    throw new Error(`RPC request failed after retries: ${targetUrl}`);
  }

  private async postJson<T>(payload: unknown): Promise<T> {
    let lastError: unknown = null;
    const totalProviders = this.rpcUrls.length;
    const attemptsPerProvider = totalProviders > 1 ? 2 : 4;

    for (let offset = 0; offset < totalProviders; offset++) {
      const idx = (this.activeIndex + offset) % totalProviders;
      const url = this.rpcUrls[idx];
      try {
        const res = await this.postJsonSingle<T>(url, payload, attemptsPerProvider);
        this.activeIndex = idx;
        return res;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          throw err;
        }
        lastError = err;
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error(`RPC request failed across all ${totalProviders} endpoints`);
  }

  async callRaw<T = unknown>(method: string, params: unknown[] = []): Promise<JsonRpcResponse<T>> {
    const payload = {
      jsonrpc: '2.0',
      id: this.nextId++,
      method,
      params,
    };
    return this.postJson<JsonRpcResponse<T>>(payload);
  }

  async call<T = unknown>(method: string, params: unknown[] = []): Promise<T> {
    const res = await this.callRaw<T>(method, params);
    if (res.error) {
      throw new Error(`RPC Error (${method}): ${res.error.message} [${res.error.code}]`);
    }
    return res.result as T;
  }

  async ethCall(to: Address, data: Hex, blockTag: string = 'latest'): Promise<{ success: boolean; returnData: Hex }> {
    const res = await this.callRaw<Hex>('eth_call', [{ to, data }, blockTag]);
    if (res.error || !res.result) {
      return { success: false, returnData: '0x' };
    }
    return { success: true, returnData: res.result };
  }

  async hasMulticall3(): Promise<boolean> {
    if (this.multicallSupported !== null) return this.multicallSupported;
    try {
      const code = await this.call<Hex>('eth_getCode', [MULTICALL3_ADDRESS, 'latest']);
      this.multicallSupported = Boolean(code && code !== '0x' && code.length > 10);
    } catch {
      this.multicallSupported = false;
    }
    return this.multicallSupported;
  }

  private async executeSlice(
    slice: Array<{ target: Address; callData: Hex }>,
    canMulticall: boolean,
    blockTag: string = 'latest'
  ): Promise<Array<{ success: boolean; returnData: Hex }>> {
    if (slice.length === 0) return [];
    if (this.signal?.aborted) {
      throw new DOMException('Scan cancelled by user', 'AbortError');
    }

    if (canMulticall) {
      try {
        const encoded = encodeFunctionData({
          abi: multicall3Abi,
          functionName: 'aggregate3',
          args: [
            slice.map((c) => ({
              target: c.target,
              allowFailure: true,
              callData: c.callData,
            })),
          ],
        });

        const res = await this.callRaw<Hex>('eth_call', [
          { to: MULTICALL3_ADDRESS, data: encoded },
          blockTag,
        ]);

        if (!res.error && res.result && res.result !== '0x') {
          const decoded = decodeFunctionResult({
            abi: multicall3Abi,
            functionName: 'aggregate3',
            data: res.result,
          });
          return decoded.map((item) => ({
            success: item.success,
            returnData: item.returnData,
          }));
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
      }

      if (slice.length > 25) {
        const mid = Math.ceil(slice.length / 2);
        const [left, right] = await Promise.all([
          this.executeSlice(slice.slice(0, mid), true, blockTag),
          this.executeSlice(slice.slice(mid), true, blockTag),
        ]);
        return [...left, ...right];
      }
    }

    // Fallback: bounded JSON-RPC batch eth_call
    const BATCH_LIMIT = 25;
    if (slice.length > BATCH_LIMIT) {
      const out: Array<{ success: boolean; returnData: Hex }> = [];
      for (let i = 0; i < slice.length; i += BATCH_LIMIT) {
        out.push(...(await this.executeSlice(slice.slice(i, i + BATCH_LIMIT), false, blockTag)));
      }
      return out;
    }

    const batchPayload = slice.map((c, idx) => ({
      jsonrpc: '2.0',
      id: idx + 1,
      method: 'eth_call',
      params: [{ to: c.target, data: c.callData }, blockTag],
    }));

    try {
      const batchRes = await this.postJson<Array<JsonRpcResponse<Hex>>>(batchPayload);
      if (Array.isArray(batchRes)) {
        const byId = new Map<number, JsonRpcResponse<Hex>>();
        for (const r of batchRes) {
          if (typeof r.id === 'number') byId.set(r.id, r);
        }
        return slice.map((_, idx) => {
          const r = byId.get(idx + 1);
          if (r && !r.error && r.result) {
            return { success: true, returnData: r.result };
          }
          return { success: false, returnData: '0x' as Hex };
        });
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
    }

    const out: Array<{ success: boolean; returnData: Hex }> = [];
    for (const c of slice) {
      out.push(
        await this.ethCall(c.target, c.callData, blockTag).catch(() => ({
          success: false,
          returnData: '0x' as Hex,
        }))
      );
    }
    return out;
  }

  async aggregateCalls(
    calls: Array<{ target: Address; callData: Hex }>,
    blockTag: string = 'latest'
  ): Promise<Array<{ success: boolean; returnData: Hex }>> {
    if (calls.length === 0) return [];

    const canMulticall = await this.hasMulticall3();
    const CHUNK_SIZE = canMulticall ? 160 : 25;
    const allResults: Array<{ success: boolean; returnData: Hex }> = [];

    for (let i = 0; i < calls.length; i += CHUNK_SIZE) {
      const slice = calls.slice(i, i + CHUNK_SIZE);
      const sliceResults = await this.executeSlice(slice, canMulticall, blockTag);
      allResults.push(...sliceResults);
    }

    return allResults;
  }

  async batchGetStorageAt(
    requests: Array<{ address: Address; slot: Hex }>,
    blockTag: string = 'latest'
  ): Promise<Array<Hex | null>> {
    if (requests.length === 0) return [];
    return this.batchCall<Hex>(
      requests.map((r) => ({
        method: 'eth_getStorageAt',
        params: [r.address, r.slot, blockTag],
      })),
      60
    );
  }

  async batchGetCode(addresses: Address[], blockTag: string = 'latest'): Promise<Map<string, Hex>> {
    const result = new Map<string, Hex>();
    if (addresses.length === 0) return result;

    const unique = Array.from(new Set(addresses.map((a) => a.toLowerCase() as Address)));
    const CHUNK = 40;
    for (let i = 0; i < unique.length; i += CHUNK) {
      const slice = unique.slice(i, i + CHUNK);
      const batchPayload = slice.map((addr, idx) => ({
        jsonrpc: '2.0',
        id: idx + 1,
        method: 'eth_getCode',
        params: [addr, blockTag],
      }));

      try {
        const batchRes = await this.postJson<Array<JsonRpcResponse<Hex>>>(batchPayload);
        if (Array.isArray(batchRes)) {
          const byId = new Map<number, JsonRpcResponse<Hex>>();
          for (const r of batchRes) {
            if (typeof r.id === 'number') byId.set(r.id, r);
          }
          slice.forEach((addr, idx) => {
            const code = byId.get(idx + 1)?.result;
            result.set(addr.toLowerCase(), code && code.startsWith('0x') ? code : '0x');
          });
          continue;
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
      }

      for (const addr of slice) {
        const code = await this.call<Hex>('eth_getCode', [addr, blockTag]).catch(() => '0x' as Hex);
        result.set(addr.toLowerCase(), code && code.startsWith('0x') ? code : '0x');
      }
    }

    return result;
  }

  async batchCall<T = unknown>(
    requests: Array<{ method: string; params: unknown[] }>,
    chunkSize: number = 60
  ): Promise<Array<T | null>> {
    if (requests.length === 0) return [];
    const results: Array<T | null> = [];

    for (let i = 0; i < requests.length; i += chunkSize) {
      const slice = requests.slice(i, i + chunkSize);
      const batchPayload = slice.map((req, idx) => ({
        jsonrpc: '2.0',
        id: idx + 1,
        method: req.method,
        params: req.params,
      }));

      try {
        const batchRes = await this.postJson<Array<JsonRpcResponse<T>>>(batchPayload);
        if (Array.isArray(batchRes)) {
          const byId = new Map<number, JsonRpcResponse<T>>();
          for (const r of batchRes) {
            if (typeof r.id === 'number') byId.set(r.id, r);
          }
          for (let idx = 0; idx < slice.length; idx++) {
            const r = byId.get(idx + 1);
            results.push(r && !r.error && r.result !== undefined ? r.result : null);
          }
          continue;
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
      }

      for (const req of slice) {
        const single = await this.call<T>(req.method, req.params).catch(() => null);
        results.push(single);
      }
    }

    return results;
  }

  async batchHasCode(addresses: Address[]): Promise<Map<string, boolean>> {
    const codeMap = await this.batchGetCode(addresses, 'latest');
    const result = new Map<string, boolean>();
    for (const [k, code] of codeMap.entries()) {
      result.set(k, Boolean(code && code !== '0x' && code.length > 2));
    }
    return result;
  }
}

export function decodeStringOrBytes32(data: Hex, fallback: string): string {
  if (!data || data === '0x' || data.length < 66) return fallback;
  try {
    if (data.length === 66) {
      const str = hexToString(data, { size: 32 }).replace(/\u0000/g, '').trim();
      return str || fallback;
    }
    const [str] = decodeAbiParameters([{ type: 'string' }], data);
    const cleaned = str.replace(/\u0000/g, '').trim();
    return cleaned || fallback;
  } catch {
    try {
      const slice32 = `0x${data.slice(2, 66)}` as Hex;
      const str = hexToString(slice32, { size: 32 }).replace(/\u0000/g, '').trim();
      return str || fallback;
    } catch {
      return fallback;
    }
  }
}

export function decodeUint256(data: Hex): bigint | null {
  if (!data || data === '0x' || data.length < 66) return null;
  try {
    const [val] = decodeAbiParameters([{ type: 'uint256' }], data);
    return val;
  } catch {
    return null;
  }
}

export function decodeUint8(data: Hex, fallback = 18): number {
  if (!data || data === '0x' || data.length < 66) return fallback;
  try {
    const [val] = decodeAbiParameters([{ type: 'uint256' }], data);
    const num = Number(val);
    return Number.isFinite(num) && num >= 0 && num <= 255 ? num : fallback;
  } catch {
    return fallback;
  }
}

export function decodeBool(data: Hex): boolean | null {
  if (!data || data === '0x' || data.length < 66) return null;
  try {
    const [val] = decodeAbiParameters([{ type: 'bool' }], data);
    return val;
  } catch {
    return null;
  }
}

export function decodeAddress(data: Hex): Address | null {
  if (!data || data === '0x' || data.length < 66) return null;
  try {
    const [addr] = decodeAbiParameters([{ type: 'address' }], data);
    if (addr === '0x0000000000000000000000000000000000000000') return null;
    return addr;
  } catch {
    return null;
  }
}
