export interface ChainKnownInfo {
  name: string;
  explorerUrl: string;
}

export const KNOWN_CHAINS: Record<number, ChainKnownInfo> = {
  1: { name: 'Ethereum Mainnet', explorerUrl: 'https://etherscan.io' },
  11155111: { name: 'Ethereum Sepolia', explorerUrl: 'https://sepolia.etherscan.io' },
  17000: { name: 'Ethereum Holesky', explorerUrl: 'https://holesky.etherscan.io' },
  10: { name: 'OP Mainnet', explorerUrl: 'https://optimistic.etherscan.io' },
  11155420: { name: 'OP Sepolia', explorerUrl: 'https://sepolia-optimism.etherscan.io' },
  8453: { name: 'Base Mainnet', explorerUrl: 'https://basescan.org' },
  84532: { name: 'Base Sepolia', explorerUrl: 'https://sepolia.basescan.org' },
  7777777: { name: 'Zora Mainnet', explorerUrl: 'https://explorer.zora.energy' },
  34443: { name: 'Mode Mainnet', explorerUrl: 'https://explorer.mode.network' },
  252: { name: 'Fraxtal', explorerUrl: 'https://fraxscan.com' },
  480: { name: 'World Chain', explorerUrl: 'https://worldscan.org' },
  130: { name: 'Unichain', explorerUrl: 'https://uniscan.xyz' },
  1868: { name: 'Soneium', explorerUrl: 'https://soneium.blockscout.com' },
  57073: { name: 'Ink Mainnet', explorerUrl: 'https://explorer.inkonchain.com' },
  1135: { name: 'Lisk', explorerUrl: 'https://blockscout.lisk.com' },
  7560: { name: 'Cyber', explorerUrl: 'https://cyberscan.co' },
  60808: { name: 'BOB', explorerUrl: 'https://explorer.gobob.xyz' },
  81457: { name: 'Blast', explorerUrl: 'https://blastscan.io' },
  5000: { name: 'Mantle', explorerUrl: 'https://mantlescan.xyz' },
  291: { name: 'Orderly', explorerUrl: 'https://explorer.orderly.network' },
  690: { name: 'Redstone', explorerUrl: 'https://explorer.redstone.xyz' },
  1750: { name: 'Metal L2', explorerUrl: 'https://explorer.metall2.com' },
};

export const DEFAULT_DRPC_L1_RPC = 'https://eth.drpc.org';

export interface L2ChainPreset {
  id: string;
  label: string;
  alchemySubdomain?: string;
  drpcNetwork?: string;
  drpcPublicUrl?: string;
  publicRpcUrl: string;
  l1Network: 'mainnet' | 'sepolia';
}

export const OP_STACK_PRESETS: L2ChainPreset[] = [
  {
    id: 'op-mainnet',
    label: 'OP Mainnet',
    alchemySubdomain: 'opt-mainnet',
    drpcNetwork: 'optimism',
    drpcPublicUrl: 'https://optimism.drpc.org',
    publicRpcUrl: 'https://mainnet.optimism.io',
    l1Network: 'mainnet',
  },
  {
    id: 'base-mainnet',
    label: 'Base',
    alchemySubdomain: 'base-mainnet',
    drpcNetwork: 'base',
    drpcPublicUrl: 'https://base.drpc.org',
    publicRpcUrl: 'https://mainnet.base.org',
    l1Network: 'mainnet',
  },
  {
    id: 'unichain-mainnet',
    label: 'Unichain',
    alchemySubdomain: 'unichain-mainnet',
    drpcNetwork: 'unichain',
    drpcPublicUrl: 'https://unichain.drpc.org',
    publicRpcUrl: 'https://mainnet.unichain.org',
    l1Network: 'mainnet',
  },
  {
    id: 'worldchain-mainnet',
    label: 'World Chain',
    alchemySubdomain: 'worldchain-mainnet',
    drpcNetwork: 'worldchain',
    drpcPublicUrl: 'https://worldchain.drpc.org',
    publicRpcUrl: 'https://worldchain-mainnet.g.alchemy.com/public',
    l1Network: 'mainnet',
  },
  {
    id: 'soneium-mainnet',
    label: 'Soneium',
    alchemySubdomain: 'soneium-mainnet',
    drpcNetwork: 'soneium',
    drpcPublicUrl: 'https://soneium.drpc.org',
    publicRpcUrl: 'https://rpc.soneium.org',
    l1Network: 'mainnet',
  },
  {
    id: 'ink-mainnet',
    label: 'Ink',
    alchemySubdomain: 'ink-mainnet',
    drpcNetwork: 'ink',
    drpcPublicUrl: 'https://ink.drpc.org',
    publicRpcUrl: 'https://rpc-gel.inkonchain.com',
    l1Network: 'mainnet',
  },
  {
    id: 'zora-mainnet',
    label: 'Zora',
    alchemySubdomain: 'zora-mainnet',
    drpcNetwork: 'zora',
    drpcPublicUrl: 'https://zora.drpc.org',
    publicRpcUrl: 'https://rpc.zora.energy',
    l1Network: 'mainnet',
  },
  {
    id: 'mode-mainnet',
    label: 'Mode',
    drpcNetwork: 'mode',
    drpcPublicUrl: 'https://mode.drpc.org',
    publicRpcUrl: 'https://mainnet.mode.network',
    l1Network: 'mainnet',
  },
  {
    id: 'fraxtal-mainnet',
    label: 'Fraxtal',
    alchemySubdomain: 'frax-mainnet',
    drpcNetwork: 'fraxtal',
    drpcPublicUrl: 'https://fraxtal.drpc.org',
    publicRpcUrl: 'https://rpc.frax.com',
    l1Network: 'mainnet',
  },
  {
    id: 'blast-mainnet',
    label: 'Blast',
    alchemySubdomain: 'blast-mainnet',
    drpcNetwork: 'blast',
    publicRpcUrl: 'https://blast.api.pocket.network',
    l1Network: 'mainnet',
  },
  {
    id: 'lisk-mainnet',
    label: 'Lisk',
    drpcNetwork: 'lisk',
    publicRpcUrl: 'https://rpc.api.lisk.com',
    l1Network: 'mainnet',
  },
  {
    id: 'cyber-mainnet',
    label: 'Cyber',
    publicRpcUrl: 'https://cyber.alt.technology',
    l1Network: 'mainnet',
  },
  {
    id: 'bob-mainnet',
    label: 'BOB',
    publicRpcUrl: 'https://rpc.gobob.xyz',
    l1Network: 'mainnet',
  },
  {
    id: 'redstone-mainnet',
    label: 'Redstone',
    publicRpcUrl: 'https://rpc.redstonechain.com',
    l1Network: 'mainnet',
  },
];

export function extractAlchemyApiKey(rpcUrl: string): string | null {
  const match = rpcUrl.trim().match(/\.g\.alchemy\.com\/v2\/([A-Za-z0-9_-]+)/);
  return match ? match[1] : null;
}

export function extractDrpcApiKey(rpcUrl: string): string | null {
  const match = rpcUrl.trim().match(/[?&]dkey=([A-Za-z0-9_-]+)/i);
  return match ? match[1] : null;
}

export function buildPresetL2RpcCandidates(
  preset: L2ChainPreset,
  primaryL1Rpc: string,
  secondaryL1Rpc: string = '',
  currentL2Rpc: string = ''
): string[] {
  const urls: string[] = [];
  const pushUnique = (u?: string | null) => {
    const trimmed = u?.trim();
    if (trimmed && !urls.includes(trimmed)) urls.push(trimmed);
  };

  const alchemyKey =
    extractAlchemyApiKey(primaryL1Rpc) ||
    extractAlchemyApiKey(secondaryL1Rpc) ||
    extractAlchemyApiKey(currentL2Rpc);
  const drpcKey =
    extractDrpcApiKey(primaryL1Rpc) ||
    extractDrpcApiKey(secondaryL1Rpc) ||
    extractDrpcApiKey(currentL2Rpc);

  const primaryIsDrpc = /drpc\.(org|live)|^managed:\/\/drpc\//i.test(primaryL1Rpc);
  const usesManagedAlchemy =
    /^managed:\/\/alchemy\//i.test(primaryL1Rpc) || /^managed:\/\/alchemy\//i.test(secondaryL1Rpc);
  const usesManagedDrpc =
    /^managed:\/\/drpc\//i.test(primaryL1Rpc) || /^managed:\/\/drpc\//i.test(secondaryL1Rpc);

  if (primaryIsDrpc) {
    if (preset.drpcNetwork && usesManagedDrpc) {
      pushUnique(`managed://drpc/${preset.drpcNetwork}`);
    }
    if (preset.drpcNetwork && drpcKey) {
      pushUnique(`https://lb.drpc.org/ogrpc?network=${preset.drpcNetwork}&dkey=${drpcKey}`);
    }
    pushUnique(preset.drpcPublicUrl);
    if (preset.alchemySubdomain && usesManagedAlchemy && preset.drpcNetwork) {
      pushUnique(`managed://alchemy/${preset.drpcNetwork}`);
    }
    if (preset.alchemySubdomain && alchemyKey) {
      pushUnique(`https://${preset.alchemySubdomain}.g.alchemy.com/v2/${alchemyKey}`);
    }
  } else {
    if (preset.alchemySubdomain && usesManagedAlchemy && preset.drpcNetwork) {
      pushUnique(`managed://alchemy/${preset.drpcNetwork}`);
    }
    if (preset.alchemySubdomain && alchemyKey) {
      pushUnique(`https://${preset.alchemySubdomain}.g.alchemy.com/v2/${alchemyKey}`);
    }
    if (preset.drpcNetwork && usesManagedDrpc) {
      pushUnique(`managed://drpc/${preset.drpcNetwork}`);
    }
    if (preset.drpcNetwork && drpcKey) {
      pushUnique(`https://lb.drpc.org/ogrpc?network=${preset.drpcNetwork}&dkey=${drpcKey}`);
    }
    pushUnique(preset.drpcPublicUrl);
  }

  pushUnique(preset.publicRpcUrl);
  return urls;
}

export function buildPresetL2Rpc(
  preset: L2ChainPreset,
  currentL1Rpc: string,
  currentL2Rpc: string,
  secondaryL1Rpc: string = ''
): string {
  const list = buildPresetL2RpcCandidates(preset, currentL1Rpc, secondaryL1Rpc, currentL2Rpc);
  return list[0] ?? preset.publicRpcUrl;
}

export function buildL1FallbackList(primaryL1Rpc: string, secondaryL1Rpc: string = ''): string[] {
  const out: string[] = [];
  const pushUnique = (u?: string | null) => {
    const t = u?.trim();
    if (t && t !== primaryL1Rpc.trim() && !out.includes(t)) out.push(t);
  };
  pushUnique(secondaryL1Rpc);
  pushUnique(DEFAULT_DRPC_L1_RPC);
  return out;
}

export function getChainMeta(chainId: number): { name: string; explorerUrl: string | null } {
  const known = KNOWN_CHAINS[chainId];
  if (known) return known;
  return {
    name: `Chain #${chainId}`,
    explorerUrl: null,
  };
}

export function describeGameType(gameType: number | null): string | null {
  if (gameType === null || Number.isNaN(gameType)) return null;
  const labels: Record<number, string> = {
    0: '0 · CANNON (Permissionless Fault Proof)',
    1: '1 · PERMISSIONED_CANNON',
    2: '2 · ASTERISC',
    3: '3 · ASTERISC_KONA',
    4: '4 · SUPER_CANNON',
    5: '5 · SUPER_PERMISSIONED_CANNON',
    9: '9 · CANNON_KONA / Custom Fault Proof',
    254: '254 · FAST',
    255: '255 · ALPHABET',
  };
  return labels[gameType] ?? `${gameType} · GameType #${gameType}`;
}

export function shortenAddress(addr: string | null | undefined, head = 10, tail = 7): string {
  if (!addr) return '—';
  if (addr.length <= head + tail + 2) return addr;
  return `${addr.slice(0, head)}…${addr.slice(-tail)}`;
}

export function maskRpcUrl(url: string): string {
  return url.replace(/(\/v2\/|\/v3\/|apikey=|key=)([A-Za-z0-9_-]{6})[A-Za-z0-9_-]+/gi, '$1$2…');
}
