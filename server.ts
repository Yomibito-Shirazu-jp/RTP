import express from 'express';
import type { Request, Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { buildFullAllChainsDirectory } from './src/lib/allChainsServerAggregator';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ALCHEMY_NETWORK_TO_SUBDOMAIN: Record<string, string> = {
  ethereum: 'eth-mainnet',
  optimism: 'opt-mainnet',
  base: 'base-mainnet',
  unichain: 'unichain-mainnet',
  worldchain: 'worldchain-mainnet',
  soneium: 'soneium-mainnet',
  ink: 'ink-mainnet',
  zora: 'zora-mainnet',
  fraxtal: 'frax-mainnet',
  blast: 'blast-mainnet',
};

const DRPC_ALLOWED_NETWORKS = new Set([
  'ethereum',
  'optimism',
  'base',
  'unichain',
  'worldchain',
  'soneium',
  'ink',
  'zora',
  'mode',
  'fraxtal',
  'blast',
]);

function extractKeyFromMaybeUrl(raw: string | undefined, pattern: RegExp): string | null {
  const val = raw?.trim();
  if (!val) return null;
  if (/^https?:\/\//i.test(val)) {
    const m = val.match(pattern);
    return m ? m[1] : null;
  }
  return val;
}

function resolveAlchemySecret(): { apiKey: string | null; explicitL1Url: string | null } {
  const explicit =
    process.env.ALCHEMY_RPC_URL?.trim() ||
    process.env.ALCHEMY_URL?.trim() ||
    process.env.ETH_ALCHEMY_RPC_URL?.trim() ||
    null;
  const rawKey =
    process.env.ALCHEMY_API_KEY ||
    process.env.ALCHEMY_KEY ||
    process.env.ALCHEMY ||
    explicit ||
    undefined;
  const apiKey = extractKeyFromMaybeUrl(rawKey, /\.g\.alchemy\.com\/v2\/([A-Za-z0-9_-]+)/i);
  return {
    apiKey,
    explicitL1Url: explicit && /^https?:\/\//i.test(explicit) ? explicit : null,
  };
}

function resolveDrpcSecret(): { apiKey: string | null; explicitL1Url: string | null } {
  const explicit =
    process.env.DRPC_RPC_URL?.trim() ||
    process.env.DRPC_URL?.trim() ||
    process.env.ETH_DRPC_RPC_URL?.trim() ||
    null;
  const rawKey =
    process.env.DRPC_API_KEY ||
    process.env.DRPC_KEY ||
    process.env.DRPC ||
    explicit ||
    undefined;
  const apiKey = extractKeyFromMaybeUrl(rawKey, /[?&]dkey=([A-Za-z0-9_-]+)/i);
  return {
    apiKey,
    explicitL1Url: explicit && /^https?:\/\//i.test(explicit) ? explicit : null,
  };
}

function buildManagedUpstreamUrl(provider: string, network: string): string | null {
  const rawNet = network.toLowerCase();
  const net = rawNet === 'eth' ? 'ethereum' : rawNet;
  if (provider === 'alchemy') {
    const sub = ALCHEMY_NETWORK_TO_SUBDOMAIN[net];
    if (!sub) return null;
    const { apiKey, explicitL1Url } = resolveAlchemySecret();
    if (apiKey) return `https://${sub}.g.alchemy.com/v2/${apiKey}`;
    if (net === 'ethereum' && explicitL1Url) return explicitL1Url;
    return null;
  }
  if (provider === 'drpc') {
    if (!DRPC_ALLOWED_NETWORKS.has(net)) return null;
    const { apiKey, explicitL1Url } = resolveDrpcSecret();
    if (apiKey) return `https://lb.drpc.org/ogrpc?network=${net}&dkey=${apiKey}`;
    if (net === 'ethereum' && explicitL1Url) return explicitL1Url;
    return null;
  }
  return null;
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.use(express.json({ limit: '10mb' }));

  // Expose ONLY availability flags (never secret values)
  app.get('/api/rpc-providers', (_req: Request, res: Response) => {
    const alch = resolveAlchemySecret();
    const drpc = resolveDrpcSecret();
    res.json({
      alchemyConfigured: Boolean(alch.apiKey || alch.explicitL1Url),
      drpcConfigured: Boolean(drpc.apiKey || drpc.explicitL1Url),
    });
  });

  // Full multi-source OP Stack All-Chains Address Directory (Superchain Registry + L2BEAT + Predeploys + Aliases + TokenList)
  app.get('/api/all-chains-directory', async (req: Request, res: Response) => {
    try {
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const l1RpcUrl =
        buildManagedUpstreamUrl('drpc', 'ethereum') ||
        buildManagedUpstreamUrl('alchemy', 'ethereum') ||
        'https://eth.drpc.org';
      const directory = await buildFullAllChainsDirectory({ l1RpcUrl, forceRefresh });
      res.json(directory);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to build all-chains address directory';
      res.status(502).json({ error: message });
    }
  });

  // Server-side managed Alchemy / dRPC RPC forwarder using configured secrets
  app.post('/api/rpc-managed', async (req: Request, res: Response) => {
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, 25_000);
    const onClose = () => {
      if (!res.writableEnded) ctrl.abort();
    };
    res.on('close', onClose);
    try {
      const { provider, network, payload } = req.body as {
        provider?: string;
        network?: string;
        payload?: unknown;
      };
      if (!provider || !network) {
        res.status(400).json({ error: 'Missing provider or network' });
        return;
      }
      const upstreamUrl = buildManagedUpstreamUrl(provider, network);
      if (!upstreamUrl) {
        res.status(404).json({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32000, message: `Managed RPC unavailable for ${provider}/${network}` },
        });
        return;
      }

      const upstream = await fetch(upstreamUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });

      const text = await upstream.text();
      if (!res.writableEnded) {
        res.status(upstream.status).type('application/json').send(text);
      }
    } catch (err: unknown) {
      if (!res.writableEnded) {
        const message = timedOut
          ? 'Managed RPC upstream timeout (25s)'
          : err instanceof Error
            ? err.message
            : 'Managed RPC request failed';
        res.status(timedOut ? 504 : 502).json({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32603, message },
        });
      }
    } finally {
      clearTimeout(timer);
      res.off('close', onClose);
    }
  });

  // Server-side JSON-RPC forwarder to avoid browser CORS blocks on custom L1/L2 RPC endpoints
  app.post('/api/rpc-proxy', async (req: Request, res: Response) => {
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, 25_000);
    const onClose = () => {
      if (!res.writableEnded) ctrl.abort();
    };
    res.on('close', onClose);
    try {
      const { rpcUrl, payload } = req.body as { rpcUrl?: string; payload?: unknown };
      if (!rpcUrl || typeof rpcUrl !== 'string') {
        res.status(400).json({ error: 'Missing rpcUrl' });
        return;
      }

      let parsedUrl: URL;
      try {
        parsedUrl = new URL(rpcUrl);
      } catch {
        res.status(400).json({ error: 'Invalid rpcUrl format' });
        return;
      }

      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        res.status(400).json({ error: 'Only http/https RPC URLs are allowed' });
        return;
      }

      const upstream = await fetch(parsedUrl.toString(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });

      const text = await upstream.text();
      if (!res.writableEnded) {
        res.status(upstream.status).type('application/json').send(text);
      }
    } catch (err: unknown) {
      if (!res.writableEnded) {
        const message = timedOut
          ? 'Upstream RPC timeout (25s)'
          : err instanceof Error
            ? err.message
            : 'Upstream RPC request failed';
        res.status(timedOut ? 504 : 502).json({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32603, message },
        });
      }
    } finally {
      clearTimeout(timer);
      res.off('close', onClose);
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
