import { getAddress, isAddress, type Address, type Hex } from 'viem';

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

interface L2BeatChainSeed {
  slug: string;
  chainId: number;
  name: string;
  explorerUrl: string;
}

const ZERO_ADDRESS_LOWER = '0x0000000000000000000000000000000000000000';
const ALIAS_OFFSET = 0x1111000000000000000000000000000000001111n;
const MASK_160 = (1n << 160n) - 1n;

// Complete manifest of all 69 Ethereum-settled OP Stack mainnet chains tracked in L2BEAT discovered.json
const L2BEAT_OP_STACK_CHAINS: L2BeatChainSeed[] = [
  { slug: 'optimism', chainId: 10, name: 'OP Mainnet', explorerUrl: 'https://optimistic.etherscan.io' },
  { slug: 'base', chainId: 8453, name: 'Base', explorerUrl: 'https://basescan.org' },
  { slug: 'unichain', chainId: 130, name: 'Unichain', explorerUrl: 'https://uniscan.xyz' },
  { slug: 'worldchain', chainId: 480, name: 'World Chain', explorerUrl: 'https://worldscan.org' },
  { slug: 'soneium', chainId: 1868, name: 'Soneium', explorerUrl: 'https://soneium.blockscout.com' },
  { slug: 'ink', chainId: 57073, name: 'Ink', explorerUrl: 'https://explorer.inkonchain.com' },
  { slug: 'zora', chainId: 7777777, name: 'Zora', explorerUrl: 'https://explorer.zora.energy' },
  { slug: 'mode', chainId: 34443, name: 'Mode', explorerUrl: 'https://explorer.mode.network' },
  { slug: 'fraxtal', chainId: 252, name: 'Fraxtal', explorerUrl: 'https://fraxscan.com' },
  { slug: 'blast', chainId: 81457, name: 'Blast', explorerUrl: 'https://blastscan.io' },
  { slug: 'mantapacific', chainId: 169, name: 'Manta Pacific', explorerUrl: 'https://pacific-explorer.manta.network' },
  { slug: 'hashkey', chainId: 177, name: 'HashKey Chain', explorerUrl: 'https://explorer.hsk.xyz' },
  { slug: 'ethernity', chainId: 183, name: 'Epic Chain', explorerUrl: 'https://ernscan.io' },
  { slug: 'mint', chainId: 185, name: 'Mint', explorerUrl: 'https://explorer.mintchain.io' },
  { slug: 'xlayer', chainId: 196, name: 'X Layer', explorerUrl: 'https://web3.okx.com/explorer/x-layer/evm' },
  { slug: 'swan', chainId: 254, name: 'Swan Chain', explorerUrl: 'https://swanscan.io' },
  { slug: 'kroma', chainId: 255, name: 'Kroma', explorerUrl: 'https://kromascan.com' },
  { slug: 'bobanetwork', chainId: 288, name: 'Boba Network', explorerUrl: 'https://eth.bobascan.com' },
  { slug: 'orderly', chainId: 291, name: 'Orderly Network', explorerUrl: 'https://explorer.orderly.network' },
  { slug: 'shape', chainId: 360, name: 'Shape', explorerUrl: 'https://shapescan.xyz' },
  { slug: 'publicgoodsnetwork', chainId: 424, name: 'Public Goods Network', explorerUrl: 'https://explorer.publicgoods.network' },
  { slug: 'form', chainId: 478, name: 'Form', explorerUrl: 'https://explorer.form.network' },
  { slug: 'river', chainId: 550, name: 'Towns', explorerUrl: 'https://explorer.towns.com' },
  { slug: 'thebinaryholdings', chainId: 624, name: 'The Binary Holdings', explorerUrl: 'https://explorer.thebinaryholdings.com' },
  { slug: 'redstone', chainId: 690, name: 'Redstone', explorerUrl: 'https://explorer.redstone.xyz' },
  { slug: 'lyra', chainId: 957, name: 'Derive', explorerUrl: 'https://explorer.lyra.finance' },
  { slug: 'metis', chainId: 1088, name: 'Metis Andromeda', explorerUrl: 'https://explorer.metis.io' },
  { slug: 'lisk', chainId: 1135, name: 'Lisk', explorerUrl: 'https://blockscout.lisk.com' },
  { slug: 'metal', chainId: 1750, name: 'Metal L2', explorerUrl: 'https://explorer.metall2.com' },
  { slug: 'whitechain', chainId: 1875, name: 'Whitechain', explorerUrl: 'https://explorer.whitechain.io' },
  { slug: 'lightlink', chainId: 1890, name: 'LightLink', explorerUrl: 'https://phoenix.lightlink.io' },
  { slug: 'swell', chainId: 1923, name: 'Swellchain', explorerUrl: 'https://explorer.swellnetwork.io' },
  { slug: 'roninnetwork', chainId: 2020, name: 'Ronin', explorerUrl: 'https://app.roninchain.com/explorer' },
  { slug: 'phala', chainId: 2035, name: 'Phala', explorerUrl: 'https://explorer.phala.network' },
  { slug: 'snaxchain', chainId: 2192, name: 'SNAXchain', explorerUrl: 'https://explorer.snaxchain.io' },
  { slug: 'karak', chainId: 2410, name: 'K2', explorerUrl: 'https://explorer.karak.network' },
  { slug: 'gmnetwork', chainId: 2777, name: 'GM Network', explorerUrl: 'https://scan.gmnetwork.ai' },
  { slug: 'aevo', chainId: 2999, name: 'Aevo', explorerUrl: 'https://explorer.aevo.xyz' },
  { slug: 'pepeunchained', chainId: 3409, name: 'Pepe Unchained', explorerUrl: 'https://pepuscan.com' },
  { slug: 'rise', chainId: 4153, name: 'RISE', explorerUrl: 'https://explorer.risechain.com' },
  { slug: 'megaeth', chainId: 4326, name: 'MegaETH', explorerUrl: 'https://megaeth.blockscout.com' },
  { slug: 'mantle', chainId: 5000, name: 'Mantle', explorerUrl: 'https://explorer.mantle.xyz' },
  { slug: 'superseed', chainId: 5330, name: 'Superseed', explorerUrl: 'https://explorer.superseed.xyz' },
  { slug: 'settlus', chainId: 5371, name: 'Settlus', explorerUrl: 'https://mainnet.settlus.network' },
  { slug: 'race', chainId: 6805, name: 'Race Network', explorerUrl: 'https://racescan.io' },
  { slug: 'cyber', chainId: 7560, name: 'Cyber', explorerUrl: 'https://cyberscan.co' },
  { slug: 'arenaz', chainId: 7897, name: 'Arena-Z', explorerUrl: 'https://explorer.arena-z.gg' },
  { slug: 'polynomial', chainId: 8008, name: 'Polynomial', explorerUrl: 'https://polynomialscan.io' },
  { slug: 'forknet', chainId: 8338, name: 'Forknet', explorerUrl: 'https://forkscan.org' },
  { slug: 'superlumio', chainId: 8866, name: 'SuperLumio', explorerUrl: 'https://explorer.lumio.io' },
  { slug: 'hypr', chainId: 9180, name: 'Hypr', explorerUrl: 'https://explorer.hypr.network' },
  { slug: 'rss3', chainId: 12553, name: 'RSS3 Value Sublayer', explorerUrl: 'https://scan.rss3.io' },
  { slug: 'funki', chainId: 33979, name: 'Funki', explorerUrl: 'https://explorer.funkichain.com' },
  { slug: 'celo', chainId: 42220, name: 'Celo', explorerUrl: 'https://celoscan.io' },
  { slug: 'hemi', chainId: 43111, name: 'Hemi', explorerUrl: 'https://explorer.hemi.xyz' },
  { slug: 'zircuit', chainId: 48900, name: 'Zircuit', explorerUrl: 'https://explorer.zircuit.com' },
  { slug: 'lambda', chainId: 56026, name: 'Lambda Chain', explorerUrl: 'https://scan.lambda.im' },
  { slug: 'bob', chainId: 60808, name: 'BOB', explorerUrl: 'https://explorer.gobob.xyz' },
  { slug: 'optopia', chainId: 62050, name: 'Optopia', explorerUrl: 'https://scan.optopia.ai' },
  { slug: 'automata', chainId: 65536, name: 'Automata', explorerUrl: 'https://explorer.ata.network' },
  { slug: 'codex', chainId: 81224, name: 'Codex', explorerUrl: 'https://explorer.codex.xyz' },
  { slug: 'doma', chainId: 97477, name: 'Doma', explorerUrl: 'https://explorer.doma.xyz' },
  { slug: 'nillion', chainId: 98875, name: 'Nillion', explorerUrl: 'https://explorer.nillion.network' },
  { slug: 'r0ar', chainId: 193939, name: 'R0ar', explorerUrl: 'https://r0arscan.io' },
  { slug: 'silentdata', chainId: 380929, name: 'Silent Data', explorerUrl: 'https://explorer.silentdata.com' },
  { slug: 'katana', chainId: 747474, name: 'Katana', explorerUrl: 'https://katanascan.com' },
  { slug: 'xterio', chainId: 2702128, name: 'Xterio Chain', explorerUrl: 'https://eth.xterscan.io' },
  { slug: 'dbk', chainId: 20240603, name: 'DeBank Chain', explorerUrl: 'https://scan.dbkchain.io' },
  { slug: 'ancient', chainId: 888888888, name: 'Ancient8', explorerUrl: 'https://scan.ancient8.gg' },
];

// All 26 standard OP Stack L2 Predeploy & System addresses
const OP_STACK_L2_PREDEPLOYS: ReadonlyArray<{ role: string; address: Address }> = [
  { role: 'LEGACY_MESSAGE_PASSER', address: '0x4200000000000000000000000000000000000000' },
  { role: 'L1_MESSAGE_SENDER', address: '0x4200000000000000000000000000000000000001' },
  { role: 'DEPLOYER_WHITELIST', address: '0x4200000000000000000000000000000000000002' },
  { role: 'WETH', address: '0x4200000000000000000000000000000000000006' },
  { role: 'L2_CDM', address: '0x4200000000000000000000000000000000000007' },
  { role: 'GAS_PRICE_ORACLE', address: '0x420000000000000000000000000000000000000F' },
  { role: 'L2_SB', address: '0x4200000000000000000000000000000000000010' },
  { role: 'SEQUENCER_FEE_VAULT', address: '0x4200000000000000000000000000000000000011' },
  { role: 'L2_OPTIMISM_MINTABLE_ERC20_FACTORY', address: '0x4200000000000000000000000000000000000012' },
  { role: 'L1_BLOCK_NUMBER', address: '0x4200000000000000000000000000000000000013' },
  { role: 'L2_ERC721_BRIDGE', address: '0x4200000000000000000000000000000000000014' },
  { role: 'L1_BLOCK', address: '0x4200000000000000000000000000000000000015' },
  { role: 'L2MP', address: '0x4200000000000000000000000000000000000016' },
  { role: 'L2_OPTIMISM_MINTABLE_ERC721_FACTORY', address: '0x4200000000000000000000000000000000000017' },
  { role: 'L2_PROXY_ADMIN', address: '0x4200000000000000000000000000000000000018' },
  { role: 'BASE_FEE_VAULT', address: '0x4200000000000000000000000000000000000019' },
  { role: 'L1_FEE_VAULT', address: '0x420000000000000000000000000000000000001A' },
  { role: 'OPERATOR_FEE_VAULT', address: '0x420000000000000000000000000000000000001B' },
  { role: 'SCHEMA_REGISTRY', address: '0x4200000000000000000000000000000000000020' },
  { role: 'EAS', address: '0x4200000000000000000000000000000000000021' },
  { role: 'CROSS_L2_INBOX', address: '0x4200000000000000000000000000000000000022' },
  { role: 'L2_TO_L2_CDM', address: '0x4200000000000000000000000000000000000023' },
  { role: 'SUPERCHAIN_WETH', address: '0x4200000000000000000000000000000000000024' },
  { role: 'ETH_LIQUIDITY', address: '0x4200000000000000000000000000000000000025' },
  { role: 'SUPERCHAIN_TOKEN_BRIDGE', address: '0x4200000000000000000000000000000000000028' },
  { role: 'DEPOSITOR_ACCOUNT', address: '0xDeaDDEaDDeAdDeAdDEAdDEaddeAddEAdDEAd0001' },
];

const CANONICAL_ROLE_MAP: Record<string, string> = {
  L1StandardBridgeProxy: 'L1_SB',
  L1StandardBridge: 'L1_SB',
  L1CrossDomainMessengerProxy: 'L1_CDM',
  L1CrossDomainMessenger: 'L1_CDM',
  OptimismPortalProxy: 'PORTAL',
  OptimismPortal: 'PORTAL',
  OptimismPortal2: 'PORTAL',
  BlastPortal: 'PORTAL',
  SystemConfigProxy: 'SYSTEM_CONFIG',
  SystemConfig: 'SYSTEM_CONFIG',
  SuperchainConfig: 'SUPERCHAIN_CONFIG',
  SuperchainConfigProxy: 'SUPERCHAIN_CONFIG',
  DisputeGameFactoryProxy: 'DISPUTE_GAME_FACTORY',
  DisputeGameFactory: 'DISPUTE_GAME_FACTORY',
  EthLockboxProxy: 'ETH_LOCKBOX',
  ETHLockbox: 'ETH_LOCKBOX',
  ETHLockboxProxy: 'ETH_LOCKBOX',
  L2OutputOracleProxy: 'L2_ORACLE',
  L2OutputOracle: 'L2_ORACLE',
  AnchorStateRegistryProxy: 'ANCHOR_STATE_REGISTRY',
  AnchorStateRegistry: 'ANCHOR_STATE_REGISTRY',
  DelayedWETHProxy: 'DELAYED_WETH',
  DelayedWETH: 'DELAYED_WETH',
  L1ERC721BridgeProxy: 'L1_ERC721_BRIDGE',
  L1ERC721Bridge: 'L1_ERC721_BRIDGE',
  OptimismMintableERC20FactoryProxy: 'L1_OPTIMISM_MINTABLE_ERC20_FACTORY',
  OptimismMintableERC20Factory: 'L1_OPTIMISM_MINTABLE_ERC20_FACTORY',
  AddressManager: 'ADDRESS_MANAGER',
  ProxyAdmin: 'PROXY_ADMIN',
  ProxyAdminOwner: 'PROXY_ADMIN_OWNER',
  SystemConfigOwner: 'SYSTEM_CONFIG_OWNER',
  BatchSubmitter: 'BATCH_SUBMITTER',
  UnsafeBlockSigner: 'UNSAFE_BLOCK_SIGNER',
  Guardian: 'GUARDIAN',
  Challenger: 'CHALLENGER',
  Proposer: 'PROPOSER',
  MIPS: 'MIPS',
  PreimageOracle: 'PREIMAGE_ORACLE',
  PermissionedDisputeGame: 'PERMISSIONED_DISPUTE_GAME',
  FaultDisputeGame: 'FAULT_DISPUTE_GAME',
  SuperFaultDisputeGame: 'SUPER_FAULT_DISPUTE_GAME',
  ProtocolVersionsProxy: 'PROTOCOL_VERSIONS',
  ProtocolVersions: 'PROTOCOL_VERSIONS',
};

function applyL1ToL2Alias(address: Address): Address {
  const aliased = (BigInt(address) + ALIAS_OFFSET) & MASK_160;
  return getAddress(`0x${aliased.toString(16).padStart(40, '0')}`);
}

function normalizeAddress(raw: unknown): Address | null {
  if (typeof raw !== 'string') return null;
  let cleaned = raw.trim();
  if (cleaned.includes(':')) {
    const parts = cleaned.split(':');
    // Only accept eth: (Ethereum L1) or bare 0x addresses
    if (parts[0].toLowerCase() !== 'eth') return null;
    cleaned = parts[1];
  }
  if (!isAddress(cleaned)) return null;
  const cs = getAddress(cleaned);
  if (cs.toLowerCase() === ZERO_ADDRESS_LOWER) return null;
  return cs;
}

function toUpperSnakeRole(rawName: string): string {
  const direct = CANONICAL_ROLE_MAP[rawName.trim()];
  if (direct) return direct;
  const snaked = rawName
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 90);
  return snaked || 'CONTRACT';
}

function normalizeTokenSymbolRole(sym: string): string {
  const clean = sym
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return `TOKEN_${clean || 'ERC20'}`;
}

interface SuperchainChainListEntry {
  name?: string;
  identifier?: string;
  chainId?: number;
  explorers?: string[];
  parent?: { type?: string; chain?: string };
}

interface L2BeatDiscoveredEntry {
  type?: string;
  name?: string;
  address?: string;
  values?: {
    $implementation?: string | string[];
    $admin?: string | string[];
    [key: string]: unknown;
  };
}

interface OptimismTokenEntry {
  chainId?: number;
  address?: string;
  symbol?: string;
  name?: string;
}

function extractAddressesFromUnknown(val: unknown): Address[] {
  const out: Address[] = [];
  if (typeof val === 'string') {
    const a = normalizeAddress(val);
    if (a) out.push(a);
  } else if (Array.isArray(val)) {
    for (const item of val) {
      const a = normalizeAddress(item);
      if (a) out.push(a);
    }
  }
  return out;
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs = 12000): Promise<T | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchLatestL1Block(l1RpcUrl: string): Promise<{ l1Block: number; l1BlockHex: Hex }> {
  const urls = [l1RpcUrl, 'https://eth.drpc.org', 'https://ethereum-rpc.publicnode.com'].filter(Boolean);
  for (const url of urls) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }),
        signal: ctrl.signal,
      });
      if (!res.ok) continue;
      const json = (await res.json()) as { result?: string };
      if (json.result && /^0x[0-9a-fA-F]+$/.test(json.result)) {
        return {
          l1Block: Number(BigInt(json.result)),
          l1BlockHex: json.result as Hex,
        };
      }
    } catch {
      // try next
    } finally {
      clearTimeout(timer);
    }
  }
  return { l1Block: 0, l1BlockHex: '0x0' };
}

class ChainRowCollector {
  private chainId: number;
  private chainName: string;
  private l2ExplorerBase: string;
  private l1ExplorerBase: string;
  private isTestnet: boolean;
  private usedVarKeys = new Set<string>();
  private seenAddrByLayerAndRoleBase = new Map<string, Set<string>>();
  private rows: ChainAddressRow[] = [];

  public l1Sb: Address | null = null;
  public l1Cdm: Address | null = null;
  public portal: Address | null = null;
  public l1Erc721Bridge: Address | null = null;

  constructor(params: {
    chainId: number;
    chainName: string;
    l2ExplorerBase: string;
    isTestnet: boolean;
  }) {
    this.chainId = params.chainId;
    this.chainName = params.chainName;
    this.isTestnet = params.isTestnet;
    this.l2ExplorerBase =
      params.l2ExplorerBase && params.l2ExplorerBase.startsWith('https://')
        ? params.l2ExplorerBase.replace(/\/$/, '')
        : params.isTestnet
          ? 'https://sepolia.etherscan.io'
          : 'https://etherscan.io';
    this.l1ExplorerBase = params.isTestnet
      ? 'https://sepolia.etherscan.io'
      : 'https://etherscan.io';
  }

  add(layer: AddressLayer, baseRole: string, address: Address) {
    const cleanRole = baseRole
      .toUpperCase()
      .replace(/[^A-Z0-9_]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 96) || 'CONTRACT';

    const addrLower = address.toLowerCase();
    const dedupBucketKey = `${layer}:${cleanRole}`;
    let seenAddrs = this.seenAddrByLayerAndRoleBase.get(dedupBucketKey);
    if (!seenAddrs) {
      seenAddrs = new Set<string>();
      this.seenAddrByLayerAndRoleBase.set(dedupBucketKey, seenAddrs);
    }
    // Same chain, same layer, same base role, identical address -> already recorded
    if (seenAddrs.has(addrLower)) return;
    seenAddrs.add(addrLower);

    // Ensure unique varKey across the entire chain even when multiple contracts share a base role
    let finalRole = cleanRole;
    let varKey = `${this.chainId}_${finalRole}`;
    if (this.usedVarKeys.has(varKey)) {
      let suffix = 2;
      while (this.usedVarKeys.has(`${this.chainId}_${cleanRole}_${suffix}`)) {
        suffix++;
      }
      finalRole = `${cleanRole}_${suffix}`;
      varKey = `${this.chainId}_${finalRole}`;
    }
    this.usedVarKeys.add(varKey);

    if (layer === 'L1') {
      if (cleanRole === 'L1_SB' && !this.l1Sb) this.l1Sb = address;
      if (cleanRole === 'L1_CDM' && !this.l1Cdm) this.l1Cdm = address;
      if (cleanRole === 'PORTAL' && !this.portal) this.portal = address;
      if (cleanRole === 'L1_ERC721_BRIDGE' && !this.l1Erc721Bridge) this.l1Erc721Bridge = address;
    }

    const explorerBase =
      layer === 'L1' || layer === 'TOKEN_L1' ? this.l1ExplorerBase : this.l2ExplorerBase;

    this.rows.push({
      varKey,
      chainId: this.chainId,
      chainName: this.chainName,
      layer,
      role: finalRole,
      address,
      explorerUrl: `${explorerBase}/address/${address}`,
    });
  }

  getRows(): ChainAddressRow[] {
    return this.rows;
  }

  getMeta(): ChainDirectoryMeta {
    return {
      chainId: this.chainId,
      chainName: this.chainName,
      isTestnet: this.isTestnet,
      explorerUrl: this.l2ExplorerBase,
      addressCount: this.rows.length,
    };
  }
}

let cachedDirectory: { data: AllChainsAddressDirectory; cachedAt: number } | null = null;
const CACHE_TTL_MS = 10 * 60 * 1000;

export async function buildFullAllChainsDirectory(params: {
  l1RpcUrl: string;
  forceRefresh?: boolean;
}): Promise<AllChainsAddressDirectory> {
  if (
    !params.forceRefresh &&
    cachedDirectory &&
    Date.now() - cachedDirectory.cachedAt < CACHE_TTL_MS
  ) {
    return cachedDirectory.data;
  }

  const startedAt = Date.now();

  // Phase 1: Fetch official Superchain Registry, Optimism Token List, and live L1 block in parallel
  const [blockInfo, scChainList, scAddresses, opTokenList] = await Promise.all([
    fetchLatestL1Block(params.l1RpcUrl),
    fetchJsonWithTimeout<SuperchainChainListEntry[]>(
      'https://raw.githubusercontent.com/ethereum-optimism/superchain-registry/main/chainList.json'
    ),
    fetchJsonWithTimeout<Record<string, Record<string, string>>>(
      'https://raw.githubusercontent.com/ethereum-optimism/superchain-registry/main/superchain/extra/addresses/addresses.json'
    ),
    fetchJsonWithTimeout<{ tokens?: OptimismTokenEntry[] }>(
      'https://static.optimism.io/optimism.tokenlist.json'
    ),
  ]);

  // Phase 2: Fetch L2BEAT discovered.json for all 69 mainnet OP Stack chains in parallel batches of 20
  const l2BeatDiscoveredByChainId = new Map<
    number,
    { seed: L2BeatChainSeed; entries: L2BeatDiscoveredEntry[] }
  >();
  const CONC = 20;
  for (let i = 0; i < L2BEAT_OP_STACK_CHAINS.length; i += CONC) {
    const slice = L2BEAT_OP_STACK_CHAINS.slice(i, i + CONC);
    const batchResults = await Promise.all(
      slice.map(async (seed) => {
        const json = await fetchJsonWithTimeout<{ entries?: L2BeatDiscoveredEntry[] }>(
          `https://raw.githubusercontent.com/l2beat/l2beat/main/packages/config/src/projects/${seed.slug}/discovered.json`,
          10000
        );
        return { seed, entries: json?.entries ?? [] };
      })
    );
    for (const item of batchResults) {
      l2BeatDiscoveredByChainId.set(item.seed.chainId, item);
    }
  }

  // Build unified chain registry (Ethereum L1 + all L2BEAT mainnets + all Superchain Registry chains + tokenlist chains)
  const scMetaByChainId = new Map<number, SuperchainChainListEntry>();
  for (const entry of scChainList ?? []) {
    if (typeof entry.chainId === 'number') {
      scMetaByChainId.set(entry.chainId, entry);
    }
  }

  const collectors = new Map<number, ChainRowCollector>();

  const getOrCreateCollector = (
    chainId: number,
    fallbackName: string,
    fallbackExplorer: string,
    isTestnet: boolean
  ): ChainRowCollector => {
    let c = collectors.get(chainId);
    if (!c) {
      c = new ChainRowCollector({
        chainId,
        chainName: fallbackName,
        l2ExplorerBase: fallbackExplorer,
        isTestnet,
      });
      collectors.set(chainId, c);
    }
    return c;
  };

  // Seed Ethereum L1 Mainnet & Sepolia global Superchain contracts
  const ethMain = getOrCreateCollector(1, 'Ethereum Mainnet', 'https://etherscan.io', false);
  ethMain.add('L1', 'SUPERCHAIN_CONFIG', '0x95703e0982140D16f8ebA6d158FccEde42f04a4C');
  ethMain.add('L1', 'SAFER_SAFES', '0xA8447329e52F64AED2bFc9E7a2506F7D369f483a');

  // Seed all 69 L2BEAT Mainnet OP Stack chains first (clean priority ordering)
  for (const seed of L2BEAT_OP_STACK_CHAINS) {
    const scMeta = scMetaByChainId.get(seed.chainId);
    const explorer = seed.explorerUrl || scMeta?.explorers?.[0] || 'https://etherscan.io';
    getOrCreateCollector(seed.chainId, seed.name, explorer, false);
  }

  // Seed all Superchain Registry chains (including any mainnets not in L2BEAT + all 29 testnets)
  for (const [cidStr] of Object.entries(scAddresses ?? {})) {
    const cid = Number(cidStr);
    if (!Number.isFinite(cid) || cid <= 0) continue;
    const scMeta = scMetaByChainId.get(cid);
    const parentChain = scMeta?.parent?.chain ?? 'mainnet';
    const isTestnet = parentChain !== 'mainnet';
    const name = scMeta?.name ?? `OP Chain #${cid}`;
    const explorer = scMeta?.explorers?.[0] ?? (isTestnet ? 'https://sepolia.etherscan.io' : 'https://etherscan.io');
    getOrCreateCollector(cid, name, explorer, isTestnet);
  }

  // 1) Ingest ALL Superchain Registry addresses.json entries (zero omission!)
  for (const [cidStr, addrObj] of Object.entries(scAddresses ?? {})) {
    const cid = Number(cidStr);
    const collector = collectors.get(cid);
    if (!collector || !addrObj) continue;
    for (const [rawKey, rawVal] of Object.entries(addrObj)) {
      const addr = normalizeAddress(rawVal);
      if (!addr) continue;
      const role = toUpperSnakeRole(rawKey);
      collector.add('L1', role, addr);
    }
  }

  // 2) Ingest ALL L2BEAT discovered.json Ethereum L1 contracts, proxy implementations, admins, and named EOAs (zero omission!)
  for (const [cid, item] of l2BeatDiscoveredByChainId.entries()) {
    const collector = collectors.get(cid);
    if (!collector) continue;
    for (const entry of item.entries) {
      const addr = normalizeAddress(entry.address);
      if (!addr) continue;
      // Include every named Contract and every named EOA/Multisig; for unnamed EOAs skip dead/burn placeholder only
      const isContract = entry.type === 'Contract';
      const hasName = typeof entry.name === 'string' && entry.name.trim().length > 0;
      if (!isContract && !hasName) continue;
      if (addr.toLowerCase() === '0x000000000000000000000000000000000000dead') continue;

      const baseRole = hasName ? toUpperSnakeRole(entry.name!) : 'L1_CONTRACT';
      collector.add('L1', baseRole, addr);

      // Extract $implementation and $admin proxy addresses
      const impls = extractAddressesFromUnknown(entry.values?.$implementation);
      for (const implAddr of impls) {
        if (implAddr.toLowerCase() !== addr.toLowerCase()) {
          collector.add('L1', `${baseRole}_IMPL`, implAddr);
        }
      }
      const admins = extractAddressesFromUnknown(entry.values?.$admin);
      for (const adminAddr of admins) {
        if (adminAddr.toLowerCase() !== addr.toLowerCase()) {
          collector.add('L1', `${baseRole}_ADMIN`, adminAddr);
        }
      }
    }
  }

  // 3) Add ALL 26 standard OP Stack L2 Predeploys + L1->L2 Aliases for every OP Stack L2 chain
  for (const [cid, collector] of collectors.entries()) {
    if (cid === 1 || cid === 11155111) continue;
    for (const pre of OP_STACK_L2_PREDEPLOYS) {
      collector.add('L2', pre.role, pre.address);
    }
    if (collector.l1Cdm) {
      collector.add('L1->L2', 'L1_CDM_ALIASED_ON_L2', applyL1ToL2Alias(collector.l1Cdm));
    }
    if (collector.l1Sb) {
      collector.add('L1->L2', 'L1_SB_ALIASED_ON_L2', applyL1ToL2Alias(collector.l1Sb));
    }
    if (collector.l1Erc721Bridge) {
      collector.add(
        'L1->L2',
        'L1_ERC721_BRIDGE_ALIASED_ON_L2',
        applyL1ToL2Alias(collector.l1Erc721Bridge)
      );
    }
    if (collector.portal) {
      collector.add('L1->L2', 'PORTAL_ALIASED_ON_L2', applyL1ToL2Alias(collector.portal));
    }
  }

  // 4) Ingest ALL 1,168+ Official Optimism Token List bridged token addresses (zero truncation!)
  const KNOWN_EXTRA_TOKEN_CHAINS: Record<number, { name: string; explorer: string; isTestnet: boolean }> = {
    11155111: { name: 'Ethereum Sepolia', explorer: 'https://sepolia.etherscan.io', isTestnet: true },
    84532: { name: 'Base Sepolia', explorer: 'https://sepolia.basescan.org', isTestnet: true },
    4202: { name: 'Lisk Sepolia', explorer: 'https://sepolia-blockscout.lisk.com', isTestnet: true },
  };
  for (const tok of opTokenList?.tokens ?? []) {
    const cid = typeof tok.chainId === 'number' ? tok.chainId : 0;
    const addr = normalizeAddress(tok.address);
    if (!cid || !addr) continue;
    const extra = KNOWN_EXTRA_TOKEN_CHAINS[cid];
    const collector = getOrCreateCollector(
      cid,
      extra?.name ?? `Chain #${cid}`,
      extra?.explorer ?? 'https://etherscan.io',
      extra?.isTestnet ?? false
    );
    const layer: AddressLayer = cid === 1 || cid === 11155111 ? 'TOKEN_L1' : 'TOKEN_L2';
    const role = normalizeTokenSymbolRole(tok.symbol ?? tok.name ?? 'ERC20');
    collector.add(layer, role, addr);
  }

  // Sort chains: Mainnets first (priority flagship OP Stack chains first, then ascending chainId), then Testnets
  const PRIORITY_ORDER = [1, 10, 8453, 130, 480, 1868, 57073, 7777777, 34443, 252, 81457];
  const priorityRank = (cid: number) => {
    const idx = PRIORITY_ORDER.indexOf(cid);
    return idx === -1 ? 1000 : idx;
  };

  const sortedCollectors = Array.from(collectors.values()).sort((a, b) => {
    const ma = a.getMeta();
    const mb = b.getMeta();
    if (ma.isTestnet !== mb.isTestnet) return ma.isTestnet ? 1 : -1;
    const pa = priorityRank(ma.chainId);
    const pb = priorityRank(mb.chainId);
    if (pa !== pb) return pa - pb;
    return ma.chainId - mb.chainId;
  });

  const allRows: ChainAddressRow[] = [];
  const chains: ChainDirectoryMeta[] = [];
  for (const c of sortedCollectors) {
    const rows = c.getRows();
    if (rows.length === 0) continue;
    chains.push(c.getMeta());
    allRows.push(...rows);
  }

  const result: AllChainsAddressDirectory = {
    l1Block: blockInfo.l1Block,
    l1BlockHex: blockInfo.l1BlockHex,
    fetchedAtIso: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    chainCount: chains.length,
    chains,
    rows: allRows,
  };

  cachedDirectory = { data: result, cachedAt: Date.now() };
  return result;
}
