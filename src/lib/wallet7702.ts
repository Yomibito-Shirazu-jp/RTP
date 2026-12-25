import {
  formatEther,
  getAddress,
  hashMessage,
  keccak256,
  recoverPublicKey,
  type Address,
  type Hex,
} from 'viem';
import { publicKeyToAddress } from 'viem/accounts';
import type { ProxyMode } from '../types/bridge';
import { buildL1FallbackList } from './chains';
import { SmartRpcClient } from './rpcClient';

interface Eip1193Provider {
  isMetaMask?: boolean;
  isRabby?: boolean;
  isCoinbaseWallet?: boolean;
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
}

declare global {
  interface Window {
    ethereum?: Eip1193Provider;
  }
}

export interface WalletIdentity {
  source: 'BROWSER_WALLET' | 'PUBLIC_KEY_INPUT' | 'ADDRESS_INPUT';
  providerName: string;
  address: Address;
  chainId: number | null;
  uncompressedPublicKey: Hex | null;
  compressedPublicKey: Hex | null;
  signatureProof: Hex | null;
  signedMessage: string | null;
  l1CodeSizeBytes: number | null;
  l1AccountKind: 'EOA_EMPTY' | 'EIP7702_DELEGATED_EOA' | 'SMART_CONTRACT' | 'UNKNOWN';
  l1Eip7702Delegate: Address | null;
  l1BalanceWei: string | null;
  l1BalanceEth: string | null;
}

const SUBJECT_WALLET_STORAGE_KEY = 'bridge_proof_subject_wallet_v1';

export function loadSavedSubjectWallet(): WalletIdentity | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(SUBJECT_WALLET_STORAGE_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<WalletIdentity>;
    if (!p || typeof p.address !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(p.address)) {
      return null;
    }
    const source: WalletIdentity['source'] =
      p.source === 'BROWSER_WALLET' || p.source === 'PUBLIC_KEY_INPUT' || p.source === 'ADDRESS_INPUT'
        ? p.source
        : 'ADDRESS_INPUT';
    return {
      source,
      providerName: typeof p.providerName === 'string' ? p.providerName : '保存済ウォレット',
      address: getAddress(p.address),
      chainId: typeof p.chainId === 'number' ? p.chainId : 1,
      uncompressedPublicKey:
        typeof p.uncompressedPublicKey === 'string' && p.uncompressedPublicKey.startsWith('0x')
          ? (p.uncompressedPublicKey as Hex)
          : null,
      compressedPublicKey:
        typeof p.compressedPublicKey === 'string' && p.compressedPublicKey.startsWith('0x')
          ? (p.compressedPublicKey as Hex)
          : null,
      signatureProof: null,
      signedMessage: null,
      l1CodeSizeBytes: typeof p.l1CodeSizeBytes === 'number' ? p.l1CodeSizeBytes : null,
      l1AccountKind:
        p.l1AccountKind === 'EOA_EMPTY' ||
        p.l1AccountKind === 'EIP7702_DELEGATED_EOA' ||
        p.l1AccountKind === 'SMART_CONTRACT'
          ? p.l1AccountKind
          : 'UNKNOWN',
      l1Eip7702Delegate:
        typeof p.l1Eip7702Delegate === 'string' && /^0x[0-9a-fA-F]{40}$/.test(p.l1Eip7702Delegate)
          ? getAddress(p.l1Eip7702Delegate)
          : null,
      l1BalanceWei: typeof p.l1BalanceWei === 'string' ? p.l1BalanceWei : null,
      l1BalanceEth: typeof p.l1BalanceEth === 'string' ? p.l1BalanceEth : null,
    };
  } catch {
    return null;
  }
}

export function saveSubjectWallet(wallet: WalletIdentity): void {
  if (typeof window === 'undefined') return;
  try {
    // Store only public identity & read-only on-chain balance/code metadata (never private keys)
    const safeCopy = {
      source: wallet.source,
      providerName: wallet.providerName,
      address: wallet.address,
      chainId: wallet.chainId,
      uncompressedPublicKey: wallet.uncompressedPublicKey,
      compressedPublicKey: wallet.compressedPublicKey,
      l1CodeSizeBytes: wallet.l1CodeSizeBytes,
      l1AccountKind: wallet.l1AccountKind,
      l1Eip7702Delegate: wallet.l1Eip7702Delegate,
      l1BalanceWei: wallet.l1BalanceWei,
      l1BalanceEth: wallet.l1BalanceEth,
    };
    window.localStorage.setItem(SUBJECT_WALLET_STORAGE_KEY, JSON.stringify(safeCopy));
  } catch {
    // ignore storage quota errors
  }
}

export function clearSavedSubjectWallet(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(SUBJECT_WALLET_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function hasBrowserWallet(): boolean {
  return typeof window !== 'undefined' && Boolean(window.ethereum);
}

function detectProviderName(eth: Eip1193Provider): string {
  if (eth.isRabby) return 'Rabby Wallet';
  if (eth.isCoinbaseWallet) return 'Coinbase Wallet';
  if (eth.isMetaMask) return 'MetaMask';
  return 'EIP-1193 Wallet';
}

export function compressSecp256k1PublicKey(uncompressedHex: Hex): Hex | null {
  const clean = uncompressedHex.toLowerCase().replace(/^0x/, '');
  if (clean.length !== 130 || !clean.startsWith('04')) return null;
  const x = clean.slice(2, 66);
  const yLastByte = parseInt(clean.slice(128, 130), 16);
  const prefix = yLastByte % 2 === 0 ? '02' : '03';
  return `0x${prefix}${x}` as Hex;
}

export function deriveAddressFromPublicKeyInput(input: string): {
  address: Address;
  uncompressedPublicKey: Hex | null;
  compressedPublicKey: Hex | null;
  source: 'PUBLIC_KEY_INPUT' | 'ADDRESS_INPUT';
} {
  const cleaned = input.trim();
  if (/^0x[0-9a-fA-F]{40}$/.test(cleaned)) {
    return {
      address: getAddress(cleaned),
      uncompressedPublicKey: null,
      compressedPublicKey: null,
      source: 'ADDRESS_INPUT',
    };
  }

  const normalizedHex = (cleaned.startsWith('0x') ? cleaned : `0x${cleaned}`).toLowerCase();
  // Uncompressed secp256k1 public key: 0x04 + 128 hex chars (65 bytes)
  if (/^0x04[0-9a-f]{128}$/.test(normalizedHex)) {
    const pub = normalizedHex as Hex;
    const addr = publicKeyToAddress(pub);
    return {
      address: getAddress(addr),
      uncompressedPublicKey: pub,
      compressedPublicKey: compressSecp256k1PublicKey(pub),
      source: 'PUBLIC_KEY_INPUT',
    };
  }
  // Uncompressed without 04 prefix (64 bytes = 128 hex chars)
  if (/^0x[0-9a-f]{128}$/.test(normalizedHex)) {
    const pub = `0x04${normalizedHex.slice(2)}` as Hex;
    const addr = publicKeyToAddress(pub);
    return {
      address: getAddress(addr),
      uncompressedPublicKey: pub,
      compressedPublicKey: compressSecp256k1PublicKey(pub),
      source: 'PUBLIC_KEY_INPUT',
    };
  }

  throw new Error(
    '有効なアドレス (0x + 40桁) または非圧縮公開鍵 (0x04 + 128桁) を入力してください。'
  );
}

export async function inspectWalletL1Code(params: {
  address: Address;
  l1RpcUrl: string;
  fallbackL1RpcUrl?: string;
  proxyMode: ProxyMode;
}): Promise<{
  l1CodeSizeBytes: number;
  l1AccountKind: WalletIdentity['l1AccountKind'];
  l1Eip7702Delegate: Address | null;
  l1BalanceWei: string | null;
  l1BalanceEth: string | null;
}> {
  const client = new SmartRpcClient({
    rpcUrl: params.l1RpcUrl,
    fallbackRpcUrls: buildL1FallbackList(params.l1RpcUrl, params.fallbackL1RpcUrl),
    proxyMode: params.proxyMode,
  });

  const [codeRes, balRes] = await Promise.all([
    client.callRaw<Hex>('eth_getCode', [params.address, 'latest']),
    client.callRaw<Hex>('eth_getBalance', [params.address, 'latest']).catch(() => null),
  ]);

  let l1BalanceWei: string | null = null;
  let l1BalanceEth: string | null = null;
  if (balRes?.result && typeof balRes.result === 'string' && balRes.result.startsWith('0x')) {
    try {
      const weiBig = BigInt(balRes.result);
      l1BalanceWei = weiBig.toString();
      l1BalanceEth = formatEther(weiBig);
    } catch {
      // ignore parse failure
    }
  }

  const raw = (codeRes.result ?? '0x').toLowerCase().replace(/^0x/, '');
  const size = raw.length / 2;

  if (size === 0) {
    return {
      l1CodeSizeBytes: 0,
      l1AccountKind: 'EOA_EMPTY',
      l1Eip7702Delegate: null,
      l1BalanceWei,
      l1BalanceEth,
    };
  }
  if (size === 23 && raw.startsWith('ef0100')) {
    return {
      l1CodeSizeBytes: 23,
      l1AccountKind: 'EIP7702_DELEGATED_EOA',
      l1Eip7702Delegate: getAddress(`0x${raw.slice(6, 46)}`),
      l1BalanceWei,
      l1BalanceEth,
    };
  }
  return {
    l1CodeSizeBytes: size,
    l1AccountKind: 'SMART_CONTRACT',
    l1Eip7702Delegate: null,
    l1BalanceWei,
    l1BalanceEth,
  };
}

/**
 * Connects to an EIP-1193 browser wallet strictly for read-only identity & public-key derivation.
 * Never requests transaction signing or EIP-7702 delegation authorization.
 */
export async function connectBrowserWalletReadOnly(params: {
  l1RpcUrl: string;
  fallbackL1RpcUrl?: string;
  proxyMode: ProxyMode;
}): Promise<WalletIdentity> {
  if (!hasBrowserWallet() || !window.ethereum) {
    throw new Error(
      'ブラウザウォレット (MetaMask / Rabby 等) が検出されませんでした。下の公開鍵 / アドレス直接指定をご利用ください。'
    );
  }
  const eth = window.ethereum;
  const accounts = (await eth.request({ method: 'eth_requestAccounts' })) as string[];
  if (!accounts || accounts.length === 0) {
    throw new Error('ウォレットアカウントが選択されませんでした。');
  }
  const address = getAddress(accounts[0]);
  const chainIdHex = (await eth.request({ method: 'eth_chainId' }).catch(() => null)) as
    | string
    | null;
  const chainId = chainIdHex ? Number(BigInt(chainIdHex)) : null;

  const codeInfo = await inspectWalletL1Code({
    address,
    l1RpcUrl: params.l1RpcUrl,
    fallbackL1RpcUrl: params.fallbackL1RpcUrl,
    proxyMode: params.proxyMode,
  }).catch(() => ({
    l1CodeSizeBytes: null,
    l1AccountKind: 'UNKNOWN' as const,
    l1Eip7702Delegate: null,
    l1BalanceWei: null,
    l1BalanceEth: null,
  }));

  return {
    source: 'BROWSER_WALLET',
    providerName: detectProviderName(eth),
    address,
    chainId,
    uncompressedPublicKey: null,
    compressedPublicKey: null,
    signatureProof: null,
    signedMessage: null,
    ...codeInfo,
  };
}

/**
 * Requests a benign EIP-191 personal_sign message solely to recover and verify
 * the secp256k1 public key of the connected wallet address (zero on-chain transaction).
 */
export async function recoverWalletPublicKeyReadOnly(
  identity: WalletIdentity
): Promise<WalletIdentity> {
  if (!hasBrowserWallet() || !window.ethereum) {
    throw new Error('ブラウザウォレットが接続されていません。');
  }

  const timestamp = new Date().toISOString();
  const message = [
    'Bridge Inventory Proof — Read-Only Public Key Derivation',
    `Address: ${identity.address}`,
    `Timestamp: ${timestamp}`,
    'Purpose: Derive secp256k1 public key for EIP-7702 / L1-L2 boundary audit report (no transaction, no delegation).',
  ].join('\n');

  const signature = (await window.ethereum.request({
    method: 'personal_sign',
    params: [message, identity.address],
  })) as Hex;

  const msgHash = hashMessage(message);
  const uncompressedPublicKey = await recoverPublicKey({
    hash: msgHash,
    signature,
  });
  const derivedAddr = getAddress(publicKeyToAddress(uncompressedPublicKey));
  if (derivedAddr.toLowerCase() !== identity.address.toLowerCase()) {
    throw new Error(
      `署名から復元した公開鍵アドレス (${derivedAddr}) が接続アドレス (${identity.address}) と一致しません。`
    );
  }

  return {
    ...identity,
    uncompressedPublicKey,
    compressedPublicKey: compressSecp256k1PublicKey(uncompressedPublicKey),
    signatureProof: signature,
    signedMessage: message,
  };
}

export function getPublicKeyFingerprint(pubKey: Hex | null): string | null {
  if (!pubKey) return null;
  return keccak256(pubKey).slice(0, 18);
}
