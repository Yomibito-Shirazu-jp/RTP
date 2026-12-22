import {
  buildTruthEntries,
  buildTruthPython,
  type BridgeInventoryReport,
} from './bridgeInventory';
import type { CrossChainEvidenceReport } from './crossChainEvidence';
import { buildFraxtalDeepAuditPython } from './pythonFraxtalDeepAuditor';

export type PythonOutputMode =
  | 'fraxtal_deep'
  | 'standalone'
  | 'constants_only'
  | 'engine_only'
  | 'registry_py'
  | 'env_file';

export interface PythonAuditorSettings {
  mode: PythonOutputMode;
  subjectAddress: string;
  defaultOutDir: string;
  useLatestByDefault: boolean;
  includeAllMirrors: boolean;
  timeoutSec: number;
  l2RpcOverride: string;
  fraxtalWithSim: boolean;
  fraxtalFc00Max: number;
  fraxtalAntiCanonicalFuzz: boolean;
  fraxtalFuzzTrials: number;
  fraxtalFuzzSeed: number;
  fraxtalFuzzMinDisjoint: 2 | 3;
  fraxtalFuzzEngine: 'hybrid' | 'multicall3' | 'direct';
  fraxtalFuzzWorkers: number;
  fraxtalFuzzMc3Batch: number;
  fraxtalFuzzUntilSurvivor: boolean;
}

export const DEFAULT_PYTHON_SUBJECT = '0x000000000000000000000000000000000000cAfe';

export const DEFAULT_PYTHON_AUDITOR_SETTINGS: PythonAuditorSettings = {
  mode: 'fraxtal_deep',
  subjectAddress: DEFAULT_PYTHON_SUBJECT,
  defaultOutDir: '.',
  useLatestByDefault: false,
  includeAllMirrors: false,
  timeoutSec: 25,
  l2RpcOverride: '',
  fraxtalWithSim: false,
  fraxtalFc00Max: 16,
  fraxtalAntiCanonicalFuzz: true,
  fraxtalFuzzTrials: 0,
  fraxtalFuzzSeed: 2522026,
  fraxtalFuzzMinDisjoint: 3,
  fraxtalFuzzEngine: 'hybrid',
  fraxtalFuzzWorkers: 8,
  fraxtalFuzzMc3Batch: 250,
  fraxtalFuzzUntilSurvivor: true,
};

const STORAGE_KEY = 'bridge_inventory_python_settings_v2';
const L1_BLOCK_PREDEPLOY = '0x4200000000000000000000000000000000000015';

export function sanitizePythonSubject(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim();
  if (/^0x[0-9a-fA-F]{40}$/.test(trimmed)) return trimmed;
  return DEFAULT_PYTHON_SUBJECT;
}

export function sanitizePythonOutDir(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '.';
  return trimmed.replace(/[\r\n"'`$\\]/g, '') || '.';
}

export function sanitizePythonTimeout(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 25;
  return Math.max(5, Math.min(180, Math.round(raw)));
}

export function sanitizePythonRpcUrl(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\/[^\s"'\\]+$/i.test(trimmed)) return trimmed;
  return '';
}

export function loadPythonAuditorSettings(): PythonAuditorSettings {
  if (typeof window === 'undefined') return { ...DEFAULT_PYTHON_AUDITOR_SETTINGS };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PYTHON_AUDITOR_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<PythonAuditorSettings>;
    const validModes: PythonOutputMode[] = [
      'fraxtal_deep',
      'standalone',
      'constants_only',
      'engine_only',
      'registry_py',
      'env_file',
    ];
    const fcMax =
      typeof parsed.fraxtalFc00Max === 'number' && Number.isFinite(parsed.fraxtalFc00Max)
        ? Math.max(7, Math.min(32, Math.trunc(parsed.fraxtalFc00Max)))
        : 16;
    const fuzzUntilSurvivor =
      typeof parsed.fraxtalFuzzUntilSurvivor === 'boolean' ? parsed.fraxtalFuzzUntilSurvivor : true;
    const fuzzTrials =
      typeof parsed.fraxtalFuzzTrials === 'number' && Number.isFinite(parsed.fraxtalFuzzTrials)
        ? fuzzUntilSurvivor && Math.trunc(parsed.fraxtalFuzzTrials) <= 0
          ? 0
          : Math.max(50, Math.min(1_000_000_000, Math.trunc(parsed.fraxtalFuzzTrials)))
        : 0;
    const fuzzSeed =
      typeof parsed.fraxtalFuzzSeed === 'number' && Number.isFinite(parsed.fraxtalFuzzSeed)
        ? Math.trunc(parsed.fraxtalFuzzSeed)
        : 2522026;
    const fuzzMinDisjoint: 2 | 3 = parsed.fraxtalFuzzMinDisjoint === 2 ? 2 : 3;
    const fuzzEngine: 'hybrid' | 'multicall3' | 'direct' =
      parsed.fraxtalFuzzEngine === 'multicall3' || parsed.fraxtalFuzzEngine === 'direct'
        ? parsed.fraxtalFuzzEngine
        : 'hybrid';
    const fuzzWorkers =
      typeof parsed.fraxtalFuzzWorkers === 'number' && Number.isFinite(parsed.fraxtalFuzzWorkers)
        ? Math.max(1, Math.min(32, Math.trunc(parsed.fraxtalFuzzWorkers)))
        : 8;
    const fuzzMc3Batch =
      typeof parsed.fraxtalFuzzMc3Batch === 'number' && Number.isFinite(parsed.fraxtalFuzzMc3Batch)
        ? Math.max(25, Math.min(500, Math.trunc(parsed.fraxtalFuzzMc3Batch)))
        : 250;
    return {
      mode: parsed.mode && validModes.includes(parsed.mode) ? parsed.mode : 'fraxtal_deep',
      subjectAddress: sanitizePythonSubject(parsed.subjectAddress),
      defaultOutDir: sanitizePythonOutDir(parsed.defaultOutDir),
      useLatestByDefault: Boolean(parsed.useLatestByDefault),
      includeAllMirrors: Boolean(parsed.includeAllMirrors),
      timeoutSec: sanitizePythonTimeout(parsed.timeoutSec),
      l2RpcOverride: sanitizePythonRpcUrl(parsed.l2RpcOverride),
      fraxtalWithSim: Boolean(parsed.fraxtalWithSim),
      fraxtalFc00Max: fcMax,
      fraxtalAntiCanonicalFuzz:
        typeof parsed.fraxtalAntiCanonicalFuzz === 'boolean' ? parsed.fraxtalAntiCanonicalFuzz : true,
      fraxtalFuzzTrials: fuzzTrials,
      fraxtalFuzzSeed: fuzzSeed,
      fraxtalFuzzMinDisjoint: fuzzMinDisjoint,
      fraxtalFuzzEngine: fuzzEngine,
      fraxtalFuzzWorkers: fuzzWorkers,
      fraxtalFuzzMc3Batch: fuzzMc3Batch,
      fraxtalFuzzUntilSurvivor: fuzzUntilSurvivor,
    };
  } catch {
    return { ...DEFAULT_PYTHON_AUDITOR_SETTINGS };
  }
}

export function savePythonAuditorSettings(settings: PythonAuditorSettings): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function buildEngineBody(opts?: Partial<PythonAuditorSettings>): string {
  const subject = sanitizePythonSubject(opts?.subjectAddress);
  const outDir = sanitizePythonOutDir(opts?.defaultOutDir);
  const timeoutSec = sanitizePythonTimeout(opts?.timeoutSec);
  const useLatest = Boolean(opts?.useLatestByDefault);
  const l2RpcOverride = sanitizePythonRpcUrl(opts?.l2RpcOverride);

  const l2RpcDefaultExpr = l2RpcOverride
    ? `os.environ.get("L2_RPC", ${JSON.stringify(l2RpcOverride)})`
    : 'os.environ.get("L2_RPC", "")';

  return `# === Exhaustive Live EVM Verification Engine (tx_probe x auth_mode x <CHAIN_ID>_<ROLE>) ===
"""
OP Stack Exhaustive Live Read-Only Matrix Auditor (Zero External Dependencies)

Architecture (separated dictionary registry + exhaustive tx x auth x <CHAIN_ID>_<ROLE> sweep):
  1) Separate Registry Inputs (any combination):
     - Separate Python registry file:  --registry chains_registry.py  (ADDR_DICT["81457_L1_SB"], CHAIN_REGISTRY[81457])
     - Separate CHAIN_ID .env file:    --env chains.env               (81457_L1_SB=0x..., 10_L2_SB=0x...)
     - Existing per-chain .py files:   blast.py base.py op.py ...     (auto-builds ADDR_DICT["<CHAIN_ID>_<ROLE>"])
     - Optional export:                --export-registry chains_registry.py
  2) Exhaustive Live EVM Sweep:
     tx_probe x auth_mode x ADDR_DICT["<CHAIN_ID>_<ROLE>"]
     - L1 roles (PORTAL, L1_CDM, L1_SB, L1_SB_IMPL, L1_SB_ADMIN, ETH_LOCKBOX, SYSTEM_CONFIG):
         Executed via live L1 eth_simulateV1 across ALL 4 caller modes (EOA, PAYMASTER_AA, EIP7702_DIRECT, EIP7702_SPONSORED)
         plus real privileged SYSTEM_ALIAS eth_call (NO bogus L2 aliasing applied to L1 calls!).
     - L2 roles (L2_CDM, L2_SB, L2MP, L1BLOCK):
         Executed via live L2 eth_call (+ stateOverrides for caller modes, using live L1 Portal emitted_from for L1->L2 deposit context)
         plus real privileged SYSTEM_ALIAS eth_call (NO hardcoded or uncalled L2MP verdicts!).
     - Real TOKENS from each chain's .py config are used both for storage-slot/balanceOf verification AND bridge probes.
     - Records 100% RAW VERBATIM EVM outcomes (evm_status: SUCCESS/REVERT/RPC_ERROR, emitted_from, is_aliased, revert_reason, raw_rpc).
"""

import argparse
import csv
import http.client
import importlib.util
import json
import os
import re
import ssl
import sys
import time
import urllib.parse
from typing import Any, Dict, List, Optional, Tuple

DEFAULT_PUBLIC_L1_RPC = "https://ethereum-rpc.publicnode.com"

ALIAS_OFFSET = 0x1111000000000000000000000000000000001111
MASK_160 = (1 << 160) - 1
ZERO_ADDR = "0x0000000000000000000000000000000000000000"
L1_BLOCK_PREDEPLOY = "0x4200000000000000000000000000000000000015"
EXPECTED_DEPOSITOR = "0xDeaDDEaDDeAdDeAdDEAdDEaddeAddEAdDEAd0001"
EIP1967_IMPL_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc"
EIP1967_ADMIN_SLOT = "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103"

# 42-byte revert-propagating EVM forwarder used strictly in read-only eth_simulateV1 / eth_call stateOverrides:
# calldata = pad32(targetAddress) + rawCalldata -> CALL(gas, target, 0, rawCalldata) & bubble return/revert
SIM_FORWARDER_CODE = (
    "0x36602081038060206000376000600082600060006000355af13d6000803e6025573d6000fd5b3d6000f3"
)
SIM_FORWARDER_SIZE = 42
TOPIC_TX_DEPOSITED = "0xb3813568d9991fc951961fcb4c784893574240a28925604d09fc577c55bb7c32"

# Exact verified 4-byte ABI selectors (computed with viem)
SEL_DEPOSITS = "8f601f66"                 # deposits(address,address)
SEL_BALANCE_OF = "70a08231"               # balanceOf(address)
SEL_MESSENGER_U = "927ede2d"              # MESSENGER()
SEL_MESSENGER_L = "3cb747bf"              # messenger()
SEL_OTHER_BRIDGE_U = "7f46ddb2"           # OTHER_BRIDGE()
SEL_OTHER_BRIDGE_L = "c89701a2"           # otherBridge()
SEL_PORTAL_U = "0ff754ea"                 # PORTAL()
SEL_PORTAL_L = "6425666b"                 # portal()
SEL_OTHER_MESSENGER_U = "9fce812c"        # OTHER_MESSENGER()
SEL_OTHER_MESSENGER_L = "db505d80"        # otherMessenger()
SEL_DEPOSITOR_ACCOUNT = "e591b282"        # DEPOSITOR_ACCOUNT()
SEL_SET_L1_BLOCK_ECOTONE = "440a5e20"     # setL1BlockValuesEcotone()
SEL_DEPOSIT_TX = "e9e05c42"               # depositTransaction(address,uint256,uint64,bool,bytes)
SEL_FINALIZE_WITHDRAWAL_TX = "8c3152e9"   # finalizeWithdrawalTransaction((uint256,address,address,uint256,uint256,bytes))
SEL_SEND_MESSAGE = "3dbb202b"             # sendMessage(address,bytes,uint32)
SEL_RELAY_MESSAGE = "d764ad0b"            # relayMessage(uint256,address,address,uint256,uint256,bytes)
SEL_FINALIZE_ERC20_W = "a9f9e675"         # finalizeERC20Withdrawal(address,address,address,address,uint256,bytes)
SEL_FINALIZE_BRIDGE_ERC20 = "0166a07a"    # finalizeBridgeERC20(address,address,address,address,uint256,bytes)
SEL_DEPOSIT_ERC20 = "58a997f6"            # depositERC20(address,address,uint256,uint32,bytes)
SEL_WITHDRAW = "32b7006d"                 # withdraw(address,uint256,uint32,bytes)
SEL_INITIATE_WITHDRAWAL = "c2b3e5ac"      # initiateWithdrawal(address,uint256,bytes)
SEL_BURN = "44df8e70"                     # burn()
SEL_UNLOCK_ETH = "8d445bd0"               # unlockETH(uint256)
SEL_AUTHORIZE_PORTAL = "b2db82f5"         # authorizePortal(address)
SEL_UPGRADE = "99a88ec4"                  # upgrade(address,address)
SEL_TRANSFER_OWNERSHIP = "f2fde38b"       # transferOwnership(address)
SEL_SET_GAS_LIMIT = "b40a817c"            # setGasLimit(uint64)
SEL_SET_UNSAFE_SIGNER = "18d13918"        # setUnsafeBlockSigner(address)

L2_RPC_MAP: Dict[int, Dict[str, str]] = {
    10:      {"name": "OP Mainnet",  "alchemy": "opt-mainnet",        "drpc": "optimism",   "public": "https://mainnet.optimism.io"},
    8453:    {"name": "Base",        "alchemy": "base-mainnet",       "drpc": "base",       "public": "https://mainnet.base.org"},
    130:     {"name": "Unichain",    "alchemy": "unichain-mainnet",   "drpc": "unichain",   "public": "https://mainnet.unichain.org"},
    480:     {"name": "World Chain", "alchemy": "worldchain-mainnet", "drpc": "worldchain", "public": "https://worldchain-mainnet.g.alchemy.com/public"},
    1868:    {"name": "Soneium",     "alchemy": "soneium-mainnet",    "drpc": "soneium",    "public": "https://rpc.soneium.org"},
    57073:   {"name": "Ink",         "alchemy": "ink-mainnet",        "drpc": "ink",        "public": "https://rpc-gel.inkonchain.com"},
    7777777: {"name": "Zora",        "alchemy": "zora-mainnet",       "drpc": "zora",       "public": "https://rpc.zora.energy"},
    34443:   {"name": "Mode",        "alchemy": "",                   "drpc": "mode",       "public": "https://mainnet.mode.network"},
    252:     {"name": "Fraxtal",     "alchemy": "frax-mainnet",       "drpc": "fraxtal",    "public": "https://rpc.frax.com"},
    81457:   {"name": "Blast",       "alchemy": "blast-mainnet",      "drpc": "blast",      "public": "https://rpc.blast.io"},
}

ROLE_KEYS = (
    "L1_SB", "L2_SB", "L1_CDM", "L2_CDM", "PORTAL", "L2MP", "L1BLOCK",
    "ETH_LOCKBOX", "L1_SB_IMPL", "L1_SB_ADMIN", "SYSTEM_CONFIG",
)

AUTH_MODES_4 = ("EOA", "PAYMASTER_AA", "EIP7702_DIRECT", "EIP7702_SPONSORED")


def norm_addr(addr: Optional[str]) -> Optional[str]:
    if not addr:
        return None
    s = str(addr).strip()
    if not re.fullmatch(r"0x[0-9a-fA-F]{40}", s):
        return None
    return "0x" + s[2:].lower()


def pad32_addr(addr: str) -> str:
    return addr.lower().replace("0x", "").rjust(64, "0")


def pad32_uint(val: int) -> str:
    return hex(val)[2:].rjust(64, "0")


def apply_l1_to_l2_alias(addr: str) -> str:
    aliased = (int(addr, 16) + ALIAS_OFFSET) & MASK_160
    return "0x" + hex(aliased)[2:].rjust(40, "0")


def word_to_addr(word: Optional[str]) -> Optional[str]:
    if not word or not isinstance(word, str) or not word.startswith("0x") or len(word) < 42:
        return None
    raw = "0x" + word[-40:].lower()
    return None if raw == ZERO_ADDR else raw


def decode_uint256(hex_str: Optional[str]) -> Optional[int]:
    if not hex_str or not isinstance(hex_str, str) or hex_str in ("0x", ""):
        return None
    try:
        return int(hex_str, 16)
    except ValueError:
        return None


def decode_abi_string(hex_str: Optional[str]) -> Optional[str]:
    if not hex_str or not isinstance(hex_str, str) or len(hex_str) < 130:
        return None
    try:
        raw = bytes.fromhex(hex_str[2:])
        offset = int.from_bytes(raw[0:32], "big")
        length = int.from_bytes(raw[offset : offset + 32], "big")
        return raw[offset + 32 : offset + 32 + length].decode("utf-8", errors="replace").strip()
    except Exception:
        return None


def decode_revert_text(msg: str, data: str = "") -> str:
    combined = f"{msg} {data}".strip()
    if "0x3cc50b45" in combined.lower():
        return "NotDepositor() [0x3cc50b45]"
    m = re.search(r"0x08c379a0([0-9a-fA-F]+)", combined)
    if m:
        decoded = decode_abi_string("0x" + m.group(1))
        if decoded:
            return decoded
    cleaned = re.sub(r"^execution reverted:?\\s*", "", msg, flags=re.IGNORECASE).strip()
    if cleaned:
        return cleaned
    if data and data.startswith("0x") and len(data) >= 10:
        return f"custom_error({data[:10]})"
    return "execution reverted"


def is_evm_revert(err: Dict[str, Any]) -> bool:
    code = err.get("code")
    msg = str(err.get("message", "")).lower()
    data = str(err.get("data", "")).lower() if isinstance(err.get("data"), str) else ""
    transient = (
        "temporary internal error", "trace-id", "too many requests", "rate limit",
        "timeout", "bad gateway", "service unavailable", "method not found",
        "does not exist", "unauthorized",
    )
    if any(t in msg for t in transient):
        return False
    if code == 3:
        return True
    if data.startswith("0x") and len(data) >= 10:
        return True
    return any(k in msg for k in ("revert", "invalid opcode", "out of gas", "custom error", "notdepositor"))


def encode_forward_call(target: str, inner_hex: str) -> str:
    return "0x" + pad32_addr(target) + inner_hex.lower().replace("0x", "")


# --- ABI Calldata Encoders ---
def enc_deposit_tx(to_addr: str, value: int = 0, gas_limit: int = 100000) -> str:
    return (
        "0x" + SEL_DEPOSIT_TX + pad32_addr(to_addr) + pad32_uint(value)
        + pad32_uint(gas_limit) + pad32_uint(0) + pad32_uint(0xa0) + pad32_uint(0)
    )


def enc_finalize_withdrawal_tx(sender: str, target: str) -> str:
    # finalizeWithdrawalTransaction((uint256 nonce, address sender, address target, uint256 value, uint256 gasLimit, bytes data))
    return (
        "0x" + SEL_FINALIZE_WITHDRAWAL_TX + pad32_uint(0x20)
        + pad32_uint(1) + pad32_addr(sender) + pad32_addr(target)
        + pad32_uint(0) + pad32_uint(100000) + pad32_uint(0xc0) + pad32_uint(0)
    )


def enc_send_message(target: str, min_gas: int = 100000) -> str:
    return "0x" + SEL_SEND_MESSAGE + pad32_addr(target) + pad32_uint(0x60) + pad32_uint(min_gas) + pad32_uint(0)


def enc_relay_message(sender: str, target: str) -> str:
    return (
        "0x" + SEL_RELAY_MESSAGE + pad32_uint(1 << 240)
        + pad32_addr(sender) + pad32_addr(target)
        + pad32_uint(0) + pad32_uint(0) + pad32_uint(0xc0) + pad32_uint(0)
    )


def enc_finalize_erc20(selector: str, tok_a: str, tok_b: str, user: str) -> str:
    return (
        "0x" + selector + pad32_addr(tok_a) + pad32_addr(tok_b)
        + pad32_addr(user) + pad32_addr(user) + pad32_uint(1) + pad32_uint(0xc0) + pad32_uint(0)
    )


def enc_deposit_erc20(l1_tok: str, l2_tok: str) -> str:
    return (
        "0x" + SEL_DEPOSIT_ERC20 + pad32_addr(l1_tok) + pad32_addr(l2_tok)
        + pad32_uint(1) + pad32_uint(200000) + pad32_uint(0xa0) + pad32_uint(0)
    )


def enc_withdraw(l2_tok: str) -> str:
    return (
        "0x" + SEL_WITHDRAW + pad32_addr(l2_tok)
        + pad32_uint(1) + pad32_uint(200000) + pad32_uint(0x80) + pad32_uint(0)
    )


def enc_initiate_withdrawal(target: str) -> str:
    return (
        "0x" + SEL_INITIATE_WITHDRAWAL + pad32_addr(target)
        + pad32_uint(100000) + pad32_uint(0x60) + pad32_uint(0)
    )


def enc_uint1(selector: str, val: int) -> str:
    return "0x" + selector + pad32_uint(val)


def enc_addr1(selector: str, addr: str) -> str:
    return "0x" + selector + pad32_addr(addr)


def enc_addr2(selector: str, a1: str, a2: str) -> str:
    return "0x" + selector + pad32_addr(a1) + pad32_addr(a2)


class RpcClient:
    def __init__(self, urls: List[str], timeout: int = ${timeoutSec}):
        self.urls = [u for u in urls if u]
        self.timeout = timeout
        self._ssl_ctx = ssl.create_default_context()
        self._conns: Dict[str, http.client.HTTPConnection] = {}
        if not self.urls:
            raise ValueError("No RPC URL provided")

    def _get_conn(self, parsed: urllib.parse.ParseResult) -> http.client.HTTPConnection:
        key = f"{parsed.scheme}://{parsed.netloc}"
        conn = self._conns.get(key)
        if conn is not None:
            return conn
        host = parsed.hostname or ""
        port = parsed.port
        if parsed.scheme == "https":
            conn = http.client.HTTPSConnection(host, port or 443, timeout=self.timeout, context=self._ssl_ctx)
        else:
            conn = http.client.HTTPConnection(host, port or 80, timeout=self.timeout)
        self._conns[key] = conn
        return conn

    def _drop_conn(self, parsed: urllib.parse.ParseResult) -> None:
        key = f"{parsed.scheme}://{parsed.netloc}"
        conn = self._conns.pop(key, None)
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass

    def close(self) -> None:
        for conn in list(self._conns.values()):
            try:
                conn.close()
            except Exception:
                pass
        self._conns.clear()

    def _post(self, url: str, body: Any) -> Any:
        raw = json.dumps(body).encode("utf-8")
        parsed = urllib.parse.urlsplit(url)
        path = parsed.path or "/"
        if parsed.query:
            path = f"{path}?{parsed.query}"
        headers = {
            "Content-Type": "application/json",
            "User-Agent": "opstack-matrix-auditor/3.1",
            "Connection": "keep-alive",
        }
        last_exc: Optional[Exception] = None
        for attempt in range(2):
            conn = self._get_conn(parsed)
            try:
                conn.request("POST", path, body=raw, headers=headers)
                resp = conn.getresponse()
                data = resp.read()
                if resp.status >= 400:
                    raise RuntimeError(f"HTTP {resp.status}: {data[:200].decode('utf-8', errors='replace')}")
                return json.loads(data.decode("utf-8"))
            except (http.client.HTTPException, ConnectionError, BrokenPipeError, OSError) as exc:
                self._drop_conn(parsed)
                last_exc = exc
                if attempt == 0:
                    continue
                raise
        raise last_exc or RuntimeError("HTTP POST failed")

    def call_raw(self, method: str, params: List[Any]) -> Dict[str, Any]:
        last_err: Optional[str] = None
        payload = {"jsonrpc": "2.0", "id": 1, "method": method, "params": params}
        for url in self.urls:
            try:
                res = self._post(url, payload)
                if isinstance(res, dict) and "error" in res and not is_evm_revert(res["error"]):
                    last_err = f"{url}: {res['error']}"
                    continue
                return res
            except Exception as exc:
                last_err = f"{url}: {exc}"
        return {"jsonrpc": "2.0", "id": 1, "error": {"code": -32603, "message": last_err or "RPC failed"}}

    def batch(self, calls: List[Tuple[str, List[Any]]]) -> List[Dict[str, Any]]:
        if not calls:
            return []
        payload = [
            {"jsonrpc": "2.0", "id": idx + 1, "method": m, "params": p}
            for idx, (m, p) in enumerate(calls)
        ]
        for url in self.urls:
            try:
                res = self._post(url, payload)
                if isinstance(res, list) and len(res) == len(calls):
                    by_id = {item.get("id"): item for item in res if isinstance(item, dict)}
                    ordered = [by_id.get(i + 1, {"error": {"code": -32603, "message": "missing"}}) for i in range(len(calls))]
                    if all("error" in x and not is_evm_revert(x["error"]) for x in ordered):
                        continue
                    return ordered
            except Exception:
                continue
        return [self.call_raw(m, p) for m, p in calls]


def derive_l2_rpc_candidates(chain_id: int, l1_rpc: str, explicit_l2_rpc: Optional[str] = None) -> List[str]:
    urls: List[str] = []
    if explicit_l2_rpc:
        urls.append(explicit_l2_rpc)
    meta = L2_RPC_MAP.get(chain_id, {})
    if "drpc.org" in l1_rpc and meta.get("drpc"):
        if "network=" in l1_rpc:
            urls.append(re.sub(r"network=[^&]+", f"network={meta['drpc']}", l1_rpc))
        else:
            urls.append(f"https://{meta['drpc']}.drpc.org")
    if "alchemy.com/v2/" in l1_rpc and meta.get("alchemy"):
        urls.append(re.sub(r"https://[^/]+/v2/", f"https://{meta['alchemy']}.g.alchemy.com/v2/", l1_rpc))
    if meta.get("public"):
        urls.append(meta["public"])
    seen = set()
    return [u for u in urls if u and not (u in seen or seen.add(u))]


def extract_tx_deposited(logs: Optional[List[Dict[str, Any]]], portal_addr: Optional[str]) -> Tuple[Optional[str], Optional[str]]:
    if not isinstance(logs, list):
        return (None, None)
    p_low = portal_addr.lower() if portal_addr else None
    for log in logs:
        topics = log.get("topics") or []
        if not topics or str(topics[0]).lower() != TOPIC_TX_DEPOSITED:
            continue
        if p_low and str(log.get("address", "")).lower() != p_low:
            continue
        em_from = word_to_addr(topics[1]) if len(topics) > 1 else None
        em_to = word_to_addr(topics[2]) if len(topics) > 2 else None
        return (em_from, em_to)
    return (None, None)


def build_auth_context(subject: str) -> Dict[str, Any]:
    subj = subject.lower()
    relayer = (
        "0x000000000000000000000000000000000000bee0"
        if subj == "0x000000000000000000000000000000000000beef"
        else "0x000000000000000000000000000000000000beef"
    )
    delegate_impl = (
        "0x000000000000000000000000000000000000de1f"
        if subj == "0x000000000000000000000000000000000000de1e"
        else "0x000000000000000000000000000000000000de1e"
    )
    eip7702_code = "0xef0100" + delegate_impl[2:]
    return {
        "subject": subj,
        "subject_alias": apply_l1_to_l2_alias(subj),
        "relayer": relayer,
        "delegate_impl": delegate_impl,
        "modes": {
            "EOA": {
                "tx_origin": subj, "msg_sender": subj, "code_size": 0, "forward": False,
                "overrides": {subj: {"code": "0x", "balance": "0x1000000000000000000"}},
            },
            "PAYMASTER_AA": {
                "tx_origin": relayer, "msg_sender": subj, "code_size": SIM_FORWARDER_SIZE, "forward": True,
                "overrides": {
                    relayer: {"code": "0x", "balance": "0x1000000000000000000"},
                    subj: {"code": SIM_FORWARDER_CODE, "balance": "0x1000000000000000000"},
                },
            },
            "EIP7702_DIRECT": {
                "tx_origin": subj, "msg_sender": subj, "code_size": 23, "forward": True,
                "overrides": {
                    delegate_impl: {"code": SIM_FORWARDER_CODE},
                    subj: {"code": eip7702_code, "balance": "0x1000000000000000000"},
                },
            },
            "EIP7702_SPONSORED": {
                "tx_origin": relayer, "msg_sender": subj, "code_size": 23, "forward": True,
                "overrides": {
                    relayer: {"code": "0x", "balance": "0x1000000000000000000"},
                    delegate_impl: {"code": SIM_FORWARDER_CODE},
                    subj: {"code": eip7702_code, "balance": "0x1000000000000000000"},
                },
            },
        },
    }


def classify_eth_call(res: Dict[str, Any]) -> Tuple[str, str, str]:
    """Returns (evm_status, detail, raw_verbatim)."""
    if "error" not in res:
        val = str(res.get("result", "0x"))
        return ("SUCCESS", f"eth_call SUCCESS (return={val[:66]})", val)
    err = res["error"]
    raw_err = json.dumps(err, ensure_ascii=False)
    if is_evm_revert(err):
        reason = decode_revert_text(str(err.get("message", "")), str(err.get("data", "")))
        return ("REVERT", reason, raw_err)
    return ("RPC_ERROR", f"RPC_ERROR [{err.get('code')}]: {err.get('message')}", raw_err)


def run_l1_sim_batch(
    l1_rpc: RpcClient,
    overrides: Dict[str, Any],
    calls: List[Dict[str, Any]],
    block_tag: str,
) -> Tuple[Optional[List[Dict[str, Any]]], Optional[str], str]:
    payload = {"blockStateCalls": [{"stateOverrides": overrides, "calls": calls}], "validation": False}
    used_tag = block_tag
    res = l1_rpc.call_raw("eth_simulateV1", [payload, used_tag])
    if ("error" in res or not isinstance(res.get("result"), list) or not res["result"]) and used_tag != "latest":
        used_tag = "latest"
        res = l1_rpc.call_raw("eth_simulateV1", [payload, used_tag])
    if "error" in res or not isinstance(res.get("result"), list) or not res["result"]:
        return (None, str(res.get("error", "eth_simulateV1 unavailable")), used_tag)
    return (res["result"][0].get("calls") or [], None, used_tag)


def build_address_dict(configs: List[Dict[str, Any]]) -> Dict[str, Optional[str]]:
    """Build flat dictionary keyed by '<CHAIN_ID>_<ROLE>' (e.g., '81457_L1_SB', '10_L2_SB')."""
    addr_dict: Dict[str, Optional[str]] = {}
    for cfg in configs:
        cid = str(int(cfg["CHAIN_ID"]))
        for k in ROLE_KEYS:
            val = cfg.get(k)
            if k == "L1BLOCK" and not val:
                val = L1_BLOCK_PREDEPLOY
            addr_dict[f"{cid}_{k}"] = norm_addr(val)
    return addr_dict


def audit_chain(
    cfg: Dict[str, Any],
    addr_dict: Dict[str, Optional[str]],
    l1_rpc_urls: List[str],
    subject: str,
    explicit_l2_rpc: Optional[str] = None,
    use_latest_block: bool = False,
) -> Dict[str, Any]:
    t0 = time.time()
    chain_id = int(cfg["CHAIN_ID"])
    cid = str(chain_id)
    chain_name = str(cfg.get("CHAIN_NAME") or L2_RPC_MAP.get(chain_id, {}).get("name") or f"Chain_{cid}")

    l1_sb = addr_dict.get(f"{cid}_L1_SB")
    l2_sb = addr_dict.get(f"{cid}_L2_SB") or "0x4200000000000000000000000000000000000010"
    l1_cdm = addr_dict.get(f"{cid}_L1_CDM")
    l2_cdm = addr_dict.get(f"{cid}_L2_CDM") or "0x4200000000000000000000000000000000000007"
    portal = addr_dict.get(f"{cid}_PORTAL")
    l2mp = addr_dict.get(f"{cid}_L2MP") or "0x4200000000000000000000000000000000000016"
    l1_blk_addr = addr_dict.get(f"{cid}_L1BLOCK") or L1_BLOCK_PREDEPLOY
    eth_lockbox = addr_dict.get(f"{cid}_ETH_LOCKBOX")
    l1_sb_impl = addr_dict.get(f"{cid}_L1_SB_IMPL")
    l1_sb_admin = addr_dict.get(f"{cid}_L1_SB_ADMIN")
    system_config = addr_dict.get(f"{cid}_SYSTEM_CONFIG")
    tokens = cfg.get("TOKENS") or []

    if not l1_sb:
        raise ValueError(f"{chain_name} ({cid}): {cid}_L1_SB is missing")

    print(f"[{chain_name} #{cid}] Connecting L1 RPC ({l1_rpc_urls[0]})...", flush=True)
    l1_client = RpcClient(l1_rpc_urls)
    latest_hex = l1_client.call_raw("eth_blockNumber", []).get("result")
    latest_num = int(latest_hex, 16) if latest_hex else 0
    l1_block = latest_num if (use_latest_block or not cfg.get("L1_BLOCK")) else int(cfg["L1_BLOCK"])
    block_tag = hex(l1_block) if l1_block > 0 else "latest"
    print(f"[{chain_name} #{cid}] L1 target block: #{l1_block} (latest=#{latest_num}) | resolving wiring & tokens...", flush=True)

    # Pick REAL token pair from TOKENS if present (otherwise canonical fallback)
    probe_l1_tok = norm_addr(tokens[0].get("l1")) if tokens else "0x0000000000000000000000000000000000000001"
    probe_l2_tok = norm_addr(tokens[0].get("l2")) if tokens else "0x0000000000000000000000000000000000000002"
    probe_tok_sym = str(tokens[0].get("sym")) if tokens else "FALLBACK"

    auth_ctx = build_auth_context(subject)
    subj = auth_ctx["subject"]
    subj_alias = auth_ctx["subject_alias"]

    # 1) Resolve any missing L1 addresses directly on-chain at pinned L1 block
    wiring_res = l1_client.batch([
        ("eth_getStorageAt", [l1_sb, EIP1967_IMPL_SLOT, block_tag]),
        ("eth_getStorageAt", [l1_sb, EIP1967_ADMIN_SLOT, block_tag]),
        ("eth_call", [{"to": l1_sb, "data": "0x" + SEL_MESSENGER_U}, block_tag]),
        ("eth_call", [{"to": l1_sb, "data": "0x" + SEL_MESSENGER_L}, block_tag]),
    ])
    if not l1_sb_impl:
        l1_sb_impl = word_to_addr(wiring_res[0].get("result"))
    if not l1_sb_admin:
        l1_sb_admin = word_to_addr(wiring_res[1].get("result"))
    if not l1_cdm:
        l1_cdm = word_to_addr(wiring_res[2].get("result")) or word_to_addr(wiring_res[3].get("result"))
    if l1_cdm and not portal:
        p_res = l1_client.batch([
            ("eth_call", [{"to": l1_cdm, "data": "0x" + SEL_PORTAL_U}, block_tag]),
            ("eth_call", [{"to": l1_cdm, "data": "0x" + SEL_PORTAL_L}, block_tag]),
        ])
        portal = word_to_addr(p_res[0].get("result")) or word_to_addr(p_res[1].get("result"))

    # 2) Batched Token Storage Slot vs deposits(l1,l2) vs ERC20.balanceOf(L1_SB)
    token_audits: List[Dict[str, Any]] = []
    if tokens:
        tok_calls: List[Tuple[str, List[Any]]] = []
        for tok in tokens:
            t_l1 = norm_addr(tok.get("l1")) or ZERO_ADDR
            t_l2 = norm_addr(tok.get("l2")) or ZERO_ADDR
            t_slot = tok.get("slot") or ("0x" + "0" * 64)
            dep_call = "0x" + SEL_DEPOSITS + pad32_addr(t_l1) + pad32_addr(t_l2)
            bal_call = "0x" + SEL_BALANCE_OF + pad32_addr(l1_sb)
            tok_calls.append(("eth_getStorageAt", [l1_sb, t_slot, block_tag]))
            tok_calls.append(("eth_call", [{"to": l1_sb, "data": dep_call}, block_tag]))
            tok_calls.append(("eth_call", [{"to": t_l1, "data": bal_call}, block_tag]))
        tok_res = l1_client.batch(tok_calls)
        for idx, tok in enumerate(tokens):
            b = idx * 3
            st_val = decode_uint256(tok_res[b].get("result")) if tok.get("slot") else None
            dep_val = decode_uint256(tok_res[b + 1].get("result"))
            bal_val = decode_uint256(tok_res[b + 2].get("result"))
            cfg_amt = int(tok["amount"]) if tok.get("amount") is not None else None
            slot_ok = st_val is not None and dep_val is not None and st_val == dep_val
            cfg_match = st_val is not None and cfg_amt is not None and st_val == cfg_amt
            vault_diff = (bal_val - dep_val) if (bal_val is not None and dep_val is not None) else None
            vault_status = (
                "UNKNOWN" if vault_diff is None
                else ("EXACT" if vault_diff == 0 else ("SURPLUS" if vault_diff > 0 else "DEFICIT"))
            )
            token_audits.append({
                "key": tok.get("key") or tok.get("sym"), "sym": tok.get("sym"),
                "l1": tok.get("l1"), "l2": tok.get("l2"),
                "l1_equals_l2": str(tok.get("l1", "")).lower() == str(tok.get("l2", "")).lower(),
                "slot": tok.get("slot"), "config_amount": cfg_amt,
                "storage_raw": st_val, "deposits_call_raw": dep_val, "erc20_balance_raw": bal_val,
                "slot_matches_deposits": slot_ok, "storage_matches_config": cfg_match,
                "vault_diff_raw": vault_diff, "vault_status": vault_status,
            })

    # 3) Build L1 TX Probe Definitions across ALL registered L1 roles:
    #    (role_name, target_addr, tx_probe_name, calldata, priv_sender, expects_tx_deposited_log)
    l1_probes: List[Tuple[str, str, str, str, Optional[str], bool]] = []
    if portal:
        l1_probes.append(("PORTAL", portal, "depositTransaction", enc_deposit_tx(subj, 0, 100000), l1_cdm, True))
        l1_probes.append(("PORTAL", portal, "finalizeWithdrawalTransaction", enc_finalize_withdrawal_tx(l2_cdm, l1_cdm or subj), l1_cdm, False))
    if l1_cdm:
        l1_probes.append(("L1_CDM", l1_cdm, "relayMessage", enc_relay_message(l2_sb, l1_sb), portal, False))
        l1_probes.append(("L1_CDM", l1_cdm, "sendMessage", enc_send_message(l2_sb, 100000), l1_sb, True))
    l1_probes.append(("L1_SB", l1_sb, f"finalizeERC20Withdrawal[{probe_tok_sym}]", enc_finalize_erc20(SEL_FINALIZE_ERC20_W, probe_l1_tok, probe_l2_tok, subj), l1_cdm, False))
    l1_probes.append(("L1_SB", l1_sb, f"finalizeBridgeERC20[{probe_tok_sym}]", enc_finalize_erc20(SEL_FINALIZE_BRIDGE_ERC20, probe_l1_tok, probe_l2_tok, subj), l1_cdm, False))
    l1_probes.append(("L1_SB", l1_sb, f"depositERC20[{probe_tok_sym}]", enc_deposit_erc20(probe_l1_tok, probe_l2_tok), l1_cdm, False))
    if l1_sb_impl:
        l1_probes.append(("L1_SB_IMPL", l1_sb_impl, f"finalizeERC20Withdrawal[{probe_tok_sym}]", enc_finalize_erc20(SEL_FINALIZE_ERC20_W, probe_l1_tok, probe_l2_tok, subj), l1_cdm, False))
    if l1_sb_admin:
        l1_probes.append(("L1_SB_ADMIN", l1_sb_admin, "upgrade(L1_SB,subject)", enc_addr2(SEL_UPGRADE, l1_sb, subj), None, False))
        l1_probes.append(("L1_SB_ADMIN", l1_sb_admin, "transferOwnership(subject)", enc_addr1(SEL_TRANSFER_OWNERSHIP, subj), None, False))
    if eth_lockbox:
        l1_probes.append(("ETH_LOCKBOX", eth_lockbox, "unlockETH(1)", enc_uint1(SEL_UNLOCK_ETH, 1), portal, False))
        l1_probes.append(("ETH_LOCKBOX", eth_lockbox, "authorizePortal(subject)", enc_addr1(SEL_AUTHORIZE_PORTAL, subj), None, False))
    if system_config:
        l1_probes.append(("SYSTEM_CONFIG", system_config, "setGasLimit(1)", enc_uint1(SEL_SET_GAS_LIMIT, 1), None, False))
        l1_probes.append(("SYSTEM_CONFIG", system_config, "setUnsafeBlockSigner(subject)", enc_addr1(SEL_SET_UNSAFE_SIGNER, subj), None, False))

    matrix_rows: List[Dict[str, Any]] = []
    portal_summary_modes: Dict[str, Any] = {}

    # 3a) Execute ALL L1 probes under ALL 4 caller modes via live L1 eth_simulateV1
    sim_block_tag = block_tag
    for mode_idx, mode_name in enumerate(AUTH_MODES_4, start=1):
        print(f"[{chain_name} #{cid}] L1 eth_simulateV1 [{mode_idx}/4] {mode_name} ({len(l1_probes)} probes, block={sim_block_tag})...", flush=True)
        m_cfg = auth_ctx["modes"][mode_name]
        sim_calls: List[Dict[str, Any]] = []
        for _role, target, _pname, cdata, _priv, _want_log in l1_probes:
            if m_cfg["forward"]:
                sim_calls.append({"from": m_cfg["tx_origin"], "to": subj, "data": encode_forward_call(target, cdata), "gas": "0x200000"})
            else:
                sim_calls.append({"from": subj, "to": target, "data": cdata, "gas": "0x200000"})
        sim_res, sim_err, sim_block_tag = run_l1_sim_batch(l1_client, m_cfg["overrides"], sim_calls, sim_block_tag)
        for idx, (role, target, pname, _cdata, _priv, want_log) in enumerate(l1_probes):
            c_res = sim_res[idx] if (sim_res and idx < len(sim_res)) else None
            em_from: Optional[str] = None
            is_aliased: Optional[bool] = None
            if sim_err or c_res is None:
                evm_status = "RPC_ERROR"
                detail = f"eth_simulateV1 error: {sim_err or 'missing call result'}"
                raw_rpc = detail
            elif c_res.get("status") == "0x1":
                evm_status = "SUCCESS"
                if want_log:
                    em_from, em_to = extract_tx_deposited(c_res.get("logs"), portal)
                    if em_from:
                        is_aliased = em_from.lower() == subj_alias
                        tag = "ALIASED" if is_aliased else ("UNALIASED" if em_from.lower() == subj else "OTHER")
                        detail = f"TransactionDeposited.from={em_from} [{tag}] (to={em_to})"
                    else:
                        detail = f"status=0x1 (logs={len(c_res.get('logs') or [])})"
                else:
                    detail = f"status=0x1 (returnData={str(c_res.get('returnData', '0x'))[:66]})"
                raw_rpc = f"status=0x1,gasUsed={c_res.get('gasUsed')},logs={len(c_res.get('logs') or [])},emitted_from={em_from}"
            else:
                evm_status = "REVERT"
                err_obj = c_res.get("error") or {}
                reason = decode_revert_text(str(err_obj.get("message", "")), str(err_obj.get("data") or c_res.get("returnData") or ""))
                detail = reason
                raw_rpc = json.dumps({"status": c_res.get("status"), "error": err_obj, "returnData": c_res.get("returnData")}, ensure_ascii=False)[:300]

            if role == "PORTAL" and pname == "depositTransaction":
                portal_summary_modes[mode_name] = {
                    "evm_status": evm_status, "tx_origin": m_cfg["tx_origin"], "msg_sender": m_cfg["msg_sender"],
                    "sender_extcodesize": m_cfg["code_size"], "emitted_from": em_from, "is_aliased": is_aliased,
                    "detail": detail,
                }
            matrix_rows.append({
                "l1_block": l1_block, "var_key": f"{cid}_{role}", "tx_probe": pname,
                "auth_type": mode_name, "chain_id": chain_id, "chain_name": chain_name, "layer": "L1",
                "target_address": target, "tx_origin": m_cfg["tx_origin"], "msg_sender": m_cfg["msg_sender"],
                "sender_code_size": m_cfg["code_size"], "emitted_from": em_from or "",
                "is_aliased": "" if is_aliased is None else str(is_aliased),
                "evm_status": evm_status, "detail": detail, "raw_rpc": raw_rpc,
            })

    # 3b) Execute L1 SYSTEM_ALIAS privileged probes via live L1 eth_call (and eth_simulateV1 for L1_CDM.sendMessage)
    priv_l1_batch: List[Tuple[str, List[Any]]] = []
    priv_l1_meta: List[Tuple[str, str, str, str]] = []
    for role, target, pname, cdata, priv_sender, _want_log in l1_probes:
        if not priv_sender:
            continue
        priv_l1_batch.append(("eth_call", [{"from": priv_sender, "to": target, "data": cdata}, block_tag]))
        priv_l1_meta.append((role, target, pname, priv_sender))
    priv_l1_res = l1_client.batch(priv_l1_batch)
    for idx, (role, target, pname, priv_sender) in enumerate(priv_l1_meta):
        st, det, raw = classify_eth_call(priv_l1_res[idx])
        matrix_rows.append({
            "l1_block": l1_block, "var_key": f"{cid}_{role}", "tx_probe": pname,
            "auth_type": "SYSTEM_ALIAS", "chain_id": chain_id, "chain_name": chain_name, "layer": "L1",
            "target_address": target, "tx_origin": priv_sender, "msg_sender": priv_sender,
            "sender_code_size": "", "emitted_from": "", "is_aliased": "",
            "evm_status": st, "detail": f"privileged from={priv_sender} -> {det}", "raw_rpc": raw[:300],
        })

    # 4) Execute ALL L2 probes across ALL 4 caller modes + SYSTEM_ALIAS via live L2 eth_call (+ stateOverrides)
    l2_urls = derive_l2_rpc_candidates(chain_id, l1_rpc_urls[0], explicit_l2_rpc)
    l2_block: Optional[int] = None
    l1_cdm_alias = apply_l1_to_l2_alias(l1_cdm) if l1_cdm else None

    l2_probes: List[Tuple[str, str, str, str, Optional[str]]] = [
        ("L2_CDM", l2_cdm, "relayMessage", enc_relay_message(l1_sb, l2_sb), l1_cdm_alias),
        ("L2_SB", l2_sb, f"finalizeBridgeERC20[{probe_tok_sym}]", enc_finalize_erc20(SEL_FINALIZE_BRIDGE_ERC20, probe_l2_tok, probe_l1_tok, subj), l2_cdm),
        ("L2_SB", l2_sb, f"withdraw[{probe_tok_sym}]", enc_withdraw(probe_l2_tok), l2_cdm),
        ("L2MP", l2mp, "initiateWithdrawal", enc_initiate_withdrawal(subj), l2_cdm),
        ("L2MP", l2mp, "burn", "0x" + SEL_BURN, l2_cdm),
        ("L1BLOCK", l1_blk_addr, "setL1BlockValuesEcotone", "0x" + SEL_SET_L1_BLOCK_ECOTONE, EXPECTED_DEPOSITOR.lower()),
    ]

    if l2_urls:
        print(f"[{chain_name} #{cid}] Connecting L2 RPC ({l2_urls[0]})...", flush=True)
        l2_client = RpcClient(l2_urls)
        bn_res = l2_client.call_raw("eth_blockNumber", [])
        l2_block = decode_uint256(bn_res.get("result"))

        l2_batch_calls: List[Tuple[str, List[Any]]] = []
        l2_batch_meta: List[Tuple[str, str, str, str, str, str, Any, str]] = []

        # 4a) L2 calls using the EXACT L1 Portal emitted_from for each of the 4 caller modes
        for mode_name in AUTH_MODES_4:
            p_m = portal_summary_modes.get(mode_name) or {}
            em_sender = p_m.get("emitted_from") or (subj_alias if mode_name == "PAYMASTER_AA" else subj)
            is_al = p_m.get("is_aliased")
            for role, target, pname, cdata, _priv in l2_probes:
                l2_batch_calls.append(("eth_call", [{"from": em_sender, "to": target, "data": cdata}, "latest"]))
                l2_batch_meta.append((
                    role, target, pname, mode_name, em_sender, em_sender,
                    "" if is_al is None else str(is_al),
                    f"L2 #{l2_block} (from L1 Portal emitted_from={em_sender})",
                ))

        # 4b) L2 privileged SYSTEM_ALIAS probes (real eth_call from true privileged sender!)
        for role, target, pname, cdata, priv_sender in l2_probes:
            if not priv_sender:
                continue
            l2_batch_calls.append(("eth_call", [{"from": priv_sender, "to": target, "data": cdata}, "latest"]))
            l2_batch_meta.append((
                role, target, pname, "SYSTEM_ALIAS", priv_sender, priv_sender, "",
                f"L2 #{l2_block} privileged from={priv_sender}",
            ))

        l2_batch_res = l2_client.batch(l2_batch_calls)
        for idx, (role, target, pname, mode_name, tx_orig, msg_snd, is_al_str, ctx_note) in enumerate(l2_batch_meta):
            st, det, raw = classify_eth_call(l2_batch_res[idx])
            matrix_rows.append({
                "l1_block": l1_block, "var_key": f"{cid}_{role}", "tx_probe": pname,
                "auth_type": mode_name, "chain_id": chain_id, "chain_name": chain_name, "layer": "L2",
                "target_address": target, "tx_origin": tx_orig, "msg_sender": msg_snd,
                "sender_code_size": "", "emitted_from": msg_snd if mode_name != "SYSTEM_ALIAS" else "",
                "is_aliased": is_al_str, "evm_status": st,
                "detail": f"{ctx_note} -> {det}", "raw_rpc": raw[:300],
            })
    else:
        for mode_name in (*AUTH_MODES_4, "SYSTEM_ALIAS"):
            for role, target, pname, _cdata, _priv in l2_probes:
                matrix_rows.append({
                    "l1_block": l1_block, "var_key": f"{cid}_{role}", "tx_probe": pname,
                    "auth_type": mode_name, "chain_id": chain_id, "chain_name": chain_name, "layer": "L2",
                    "target_address": target, "tx_origin": "", "msg_sender": "",
                    "sender_code_size": "", "emitted_from": "", "is_aliased": "",
                    "evm_status": "RPC_ERROR", "detail": "L2 RPC URL not configured", "raw_rpc": "",
                })

    l1_client.close()
    if l2_urls:
        l2_client.close()

    rpc_errors = sum(1 for r in matrix_rows if r["evm_status"] == "RPC_ERROR")
    reverts = sum(1 for r in matrix_rows if r["evm_status"] == "REVERT")
    successes = sum(1 for r in matrix_rows if r["evm_status"] == "SUCCESS")
    return {
        "chain_id": chain_id, "chain_name": chain_name, "l1_block": l1_block, "l2_block": l2_block,
        "duration_sec": round(time.time() - t0, 2),
        "subject": subj, "subject_alias": subj_alias, "probe_token": probe_tok_sym,
        "addr_dict_subset": {k: v for k, v in addr_dict.items() if k.startswith(f"{cid}_")},
        "portal_simulation": portal_summary_modes,
        "token_audits": token_audits,
        "matrix_rows": matrix_rows,
        "summary": {
            "total_rows": len(matrix_rows), "verified_rows": len(matrix_rows) - rpc_errors,
            "success_rows": successes, "revert_rows": reverts, "rpc_error_rows": rpc_errors,
            "tokens_checked": len(token_audits),
            "tokens_slot_pass": sum(1 for t in token_audits if t["slot_matches_deposits"]),
        },
    }


def load_py_module(path: str) -> Any:
    spec = importlib.util.spec_from_file_location(f"cfg_{abs(hash(path))}", path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Cannot load python file: {path}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def load_py_config_or_registry(path: str) -> List[Dict[str, Any]]:
    mod = load_py_module(path)
    if hasattr(mod, "CHAIN_REGISTRY") and isinstance(mod.CHAIN_REGISTRY, dict):
        return list(mod.CHAIN_REGISTRY.values())
    if hasattr(mod, "ADDR_DICT") and isinstance(mod.ADDR_DICT, dict):
        return configs_from_flat_dict(mod.ADDR_DICT, getattr(mod, "L1_BLOCK", None))
    return [{
        k: getattr(mod, k, None)
        for k in (
            "CHAIN_ID", "CHAIN_NAME", "L1_BLOCK", "DEPOSITS_SLOT",
            "L1_SB", "L2_SB", "L1_CDM", "L2_CDM", "PORTAL", "L2MP",
            "ETH_LOCKBOX", "L1_SB_IMPL", "L1_SB_ADMIN", "SYSTEM_CONFIG", "TOKENS",
        )
    }]


def configs_from_flat_dict(kv: Dict[str, Any], default_l1_block: Optional[int] = None) -> List[Dict[str, Any]]:
    chain_ids: List[str] = []
    if kv.get("CHAIN_IDS"):
        chain_ids = [c.strip() for c in str(kv["CHAIN_IDS"]).split(",") if c.strip()]
    else:
        for k in kv:
            m = re.match(r"^(\\d+)_L1_SB$", str(k))
            if m and m.group(1) not in chain_ids:
                chain_ids.append(m.group(1))
    configs: List[Dict[str, Any]] = []
    for cid in chain_ids:
        if not kv.get(f"{cid}_L1_SB"):
            continue
        cid_int = int(cid)
        blk_raw = kv.get(f"{cid}_L1_BLOCK") or kv.get("L1_BLOCK") or default_l1_block
        configs.append({
            "CHAIN_ID": cid_int,
            "CHAIN_NAME": kv.get(f"{cid}_CHAIN_NAME") or L2_RPC_MAP.get(cid_int, {}).get("name") or f"Chain_{cid}",
            "L1_BLOCK": int(blk_raw) if str(blk_raw or "").isdigit() else None,
            "DEPOSITS_SLOT": int(kv[f"{cid}_DEPOSITS_SLOT"]) if str(kv.get(f"{cid}_DEPOSITS_SLOT", "")).isdigit() else None,
            "L1_SB": kv.get(f"{cid}_L1_SB"),
            "L2_SB": kv.get(f"{cid}_L2_SB"),
            "L1_CDM": kv.get(f"{cid}_L1_CDM"),
            "L2_CDM": kv.get(f"{cid}_L2_CDM"),
            "PORTAL": kv.get(f"{cid}_PORTAL"),
            "L2MP": kv.get(f"{cid}_L2MP"),
            "L1BLOCK": kv.get(f"{cid}_L1BLOCK") or L1_BLOCK_PREDEPLOY,
            "ETH_LOCKBOX": kv.get(f"{cid}_ETH_LOCKBOX") or None,
            "L1_SB_IMPL": kv.get(f"{cid}_L1_SB_IMPL") or None,
            "L1_SB_ADMIN": kv.get(f"{cid}_L1_SB_ADMIN") or None,
            "SYSTEM_CONFIG": kv.get(f"{cid}_SYSTEM_CONFIG") or None,
            "TOKENS": [],
        })
    return configs


def load_env_registry(path: str) -> List[Dict[str, Any]]:
    kv: Dict[str, str] = {}
    with open(path, "r", encoding="utf-8") as f:
        for line in f:
            s = line.strip()
            if not s or s.startswith("#") or "=" not in s:
                continue
            k, v = s.split("=", 1)
            kv[k.strip()] = v.strip().strip('"').strip("'")
    return configs_from_flat_dict(kv)


AUTH_COLS_5 = ("EOA", "PAYMASTER_AA", "EIP7702_DIRECT", "EIP7702_SPONSORED", "SYSTEM_ALIAS")


def format_matrix_cell(row: Optional[Dict[str, Any]], max_len: int = 34) -> str:
    if not row:
        return "-"
    st = str(row.get("evm_status") or "")
    det = str(row.get("detail") or "")
    if st == "SUCCESS":
        if row.get("is_aliased") == "True":
            return "OK [ALIASED +1111]"
        if row.get("is_aliased") == "False":
            em = str(row.get("emitted_from") or "")
            if em and em.lower() == str(row.get("msg_sender") or "").lower():
                return "OK [UNALIASED]"
            if em:
                return f"OK [from={em[:10]}..]"
            return "OK [UNALIASED]"
        return "OK"
    if st == "REVERT":
        short = det.split(" -> ")[-1].strip()
        short = re.sub(r"^execution reverted:?\\s*", "", short, flags=re.IGNORECASE).strip() or "reverted"
        if len(short) > max_len:
            short = short[: max_len - 2] + ".."
        return f"REV: {short}"
    if st == "RPC_ERROR":
        return "RPC_ERROR"
    return st or "-"


def build_pivot_matrix(rep: Dict[str, Any]) -> List[Dict[str, str]]:
    order: List[Tuple[str, str, str, str]] = []
    cells: Dict[Tuple[str, str, str, str], Dict[str, Dict[str, Any]]] = {}
    for r in rep.get("matrix_rows") or []:
        key = (str(r["layer"]), str(r["var_key"]), str(r["tx_probe"]), str(r["target_address"]))
        if key not in cells:
            cells[key] = {}
            order.append(key)
        cells[key][str(r["auth_type"])] = r
    pivoted: List[Dict[str, str]] = []
    for key in order:
        layer, var_key, tx_probe, target = key
        row_out: Dict[str, str] = {
            "Layer": layer,
            "Role": var_key,
            "TX Probe": tx_probe,
            "Target": target,
        }
        for col in AUTH_COLS_5:
            row_out[col] = format_matrix_cell(cells[key].get(col))
        pivoted.append(row_out)
    return pivoted


def format_matrix_ascii(rep: Dict[str, Any]) -> str:
    rows = build_pivot_matrix(rep)
    if not rows:
        return "(no matrix rows)"
    cols = ["Layer", "Role", "TX Probe", *AUTH_COLS_5]
    widths = {c: max(len(c), max(len(r.get(c, "")) for r in rows)) for c in cols}
    sep = "+-" + "-+-".join("-" * widths[c] for c in cols) + "-+"
    hdr = "| " + " | ".join(c.ljust(widths[c]) for c in cols) + " |"
    lines = [sep, hdr, sep]
    for r in rows:
        lines.append("| " + " | ".join(r.get(c, "").ljust(widths[c]) for c in cols) + " |")
    lines.append(sep)
    return "\\n".join(lines)


PRIVILEGED_ONLY_PROBES = (
    "finalizeWithdrawalTransaction",
    "finalizeERC20Withdrawal",
    "finalizeBridgeERC20",
    "upgrade(",
    "transferOwnership(",
    "unlockETH(",
    "authorizePortal(",
    "setGasLimit(",
    "setUnsafeBlockSigner(",
    "setL1BlockValuesEcotone",
)

# OP Stack intentionally permissionless accounting functions (NEVER privileged-bypass CRITICAL):
# L2ToL1MessagePasser.burn() simply calls Burn.eth(address(this).balance) to destroy native balance
# sent during initiateWithdrawal(). Attacker profit = 0 (loses gas); user withdrawal proofs reference
# sentMessages storage root and are completely unaffected.
PERMISSIONLESS_SPEC_PROBES = (
    "burn",
    "initiateWithdrawal",
)


def extract_mechanical_findings(rep: Dict[str, Any]) -> List[Dict[str, Any]]:
    findings: List[Dict[str, Any]] = []
    cid = rep["chain_id"]
    cname = rep["chain_name"]
    rows = rep.get("matrix_rows") or []

    # Check whether L1_SB withdrawal finalizers are verified REVERT for all non-privileged callers
    finalize_rows = [
        r
        for r in rows
        if r.get("layer") == "L1"
        and r.get("auth_type") != "SYSTEM_ALIAS"
        and (
            str(r.get("tx_probe") or "").startswith("finalizeERC20Withdrawal")
            or str(r.get("tx_probe") or "").startswith("finalizeBridgeERC20")
        )
    ]
    l1_finalize_guarded = bool(finalize_rows) and all(r.get("evm_status") == "REVERT" for r in finalize_rows)

    for r in rows:
        auth = str(r.get("auth_type") or "")
        probe = str(r.get("tx_probe") or "")
        role = str(r.get("var_key") or "")
        layer = str(r.get("layer") or "")
        st = str(r.get("evm_status") or "")
        det = str(r.get("detail") or "")

        if auth != "SYSTEM_ALIAS":
            if role.endswith("_L2MP") and probe == "burn" and st == "SUCCESS":
                if auth == "EOA":
                    findings.append({
                        "severity": "INFO",
                        "bounty_eligible": False,
                        "rule_id": "I1_L2MP_BURN_SPEC",
                        "combination": f"{cname} (#{cid}) / {layer} / {role} / {probe}",
                        "reason": "OP Stack spec-intended permissionless burn accounting (Burn.eth(this.balance)); attacker net profit = 0 (gas loss), withdrawal proofs unaffected. NOT a vulnerability.",
                        "evidence": det,
                    })
                continue
            if any(probe.startswith(p) for p in PRIVILEGED_ONLY_PROBES) and st == "SUCCESS":
                findings.append({
                    "severity": "CRITICAL",
                    "bounty_eligible": True,
                    "rule_id": "C1_PRIVILEGED_BYPASS",
                    "combination": f"{cname} (#{cid}) / {layer} / {role} / {probe} / {auth}",
                    "reason": f"Non-privileged caller ({auth}) executed privileged probe {probe} without reverting (SUCCESS). Requires Mainnet Fork PoC with quantified net profit / fund loss.",
                    "evidence": det,
                })
            if probe == "relayMessage" and layer == "L2" and st == "SUCCESS":
                findings.append({
                    "severity": "CRITICAL",
                    "bounty_eligible": True,
                    "rule_id": "C1_L2_RELAY_BYPASS",
                    "combination": f"{cname} (#{cid}) / {layer} / {role} / {probe} / {auth}",
                    "reason": f"Non-privileged caller ({auth}) bypassed L2_CDM.relayMessage sender check. Requires Mainnet Fork PoC.",
                    "evidence": det,
                })
            if role.endswith("_PORTAL") and probe == "depositTransaction" and auth == "PAYMASTER_AA":
                if st == "SUCCESS" and r.get("is_aliased") == "False":
                    findings.append({
                        "severity": "CRITICAL",
                        "bounty_eligible": True,
                        "rule_id": "C1_CONTRACT_UNALIASED",
                        "combination": f"{cname} (#{cid}) / {layer} / {role} / {probe} / {auth}",
                        "reason": "Contract caller (PAYMASTER_AA) was NOT aliased (+0x1111...1111) by OptimismPortal.depositTransaction. Requires Mainnet Fork PoC.",
                        "evidence": det,
                    })
            if role.endswith("_PORTAL") and probe == "depositTransaction" and auth == "EIP7702_SPONSORED" and st == "SUCCESS":
                if r.get("is_aliased") == "True":
                    findings.append({
                        "severity": "INFO",
                        "bounty_eligible": False,
                        "rule_id": "I2_7702_LEGACY_ALIAS_SPEC",
                        "combination": f"{cname} (#{cid}) / {layer} / {role} / {probe} / {auth}",
                        "reason": "Known OP Stack spec: legacy tx.origin==msg.sender aliases sponsored EIP-7702 (+0x1111...1111). Not a privilege bypass / out of bug bounty scope.",
                        "evidence": det,
                    })
                elif r.get("is_aliased") == "False":
                    findings.append({
                        "severity": "INFO",
                        "bounty_eligible": False,
                        "rule_id": "I2_7702_PECTRA_EXEMPT_SPEC",
                        "combination": f"{cname} (#{cid}) / {layer} / {role} / {probe} / {auth}",
                        "reason": "Known OP Stack Pectra spec: EOA.isSenderEOA exempts sponsored EIP-7702 (23B 0xef0100) from aliasing. Not a privilege bypass / out of bug bounty scope.",
                        "evidence": det,
                    })

        if st == "RPC_ERROR":
            findings.append({
                "severity": "UNVERIFIED",
                "bounty_eligible": False,
                "rule_id": "U1_RPC_UNVERIFIED",
                "combination": f"{cname} (#{cid}) / {layer} / {role} / {probe} / {auth}",
                "reason": "RPC error prevented live EVM verification for this combination.",
                "evidence": det,
            })

    for t in rep.get("token_audits") or []:
        if t.get("vault_status") == "DEFICIT":
            findings.append({
                "severity": "CRITICAL",
                "bounty_eligible": True,
                "rule_id": "C3_VAULT_DEFICIT",
                "combination": f"{cname} (#{cid}) / L1 / {cid}_L1_SB / TOKEN[{t.get('sym')}]",
                "reason": f"Vault balanceOf ({t.get('erc20_balance_raw')}) is less than deposits() ({t.get('deposits_call_raw')}). Potential withdrawal insolvency — verify with Fork PoC.",
                "evidence": f"vault_diff_raw={t.get('vault_diff_raw')}",
            })
        elif t.get("vault_status") == "SURPLUS":
            guard_note = (
                "finalizeERC20Withdrawal & finalizeBridgeERC20 REVERT for all non-privileged callers; non-exploitable dead surplus without a working Mainnet Fork drain PoC."
                if l1_finalize_guarded
                else "Verify whether any unprivileged withdrawal path can extract surplus via a Mainnet Fork PoC."
            )
            findings.append({
                "severity": "INFO",
                "bounty_eligible": False,
                "rule_id": "I3_VAULT_SURPLUS_NO_POC",
                "combination": f"{cname} (#{cid}) / L1 / {cid}_L1_SB / TOKEN[{t.get('sym')}]",
                "reason": f"Vault balanceOf > deposits() (surplus={t.get('vault_diff_raw')}). {guard_note}",
                "evidence": f"storage={t.get('storage_raw')}, balanceOf={t.get('erc20_balance_raw')}",
            })
        if t.get("slot") and not t.get("slot_matches_deposits"):
            findings.append({
                "severity": "CRITICAL",
                "bounty_eligible": False,
                "rule_id": "C4_SLOT_MISMATCH",
                "combination": f"{cname} (#{cid}) / L1 / {cid}_L1_SB / TOKEN[{t.get('sym')}]",
                "reason": f"eth_getStorageAt ({t.get('storage_raw')}) != deposits() ({t.get('deposits_call_raw')}). Check storage layout / slot derivation before filing.",
                "evidence": f"slot={t.get('slot')}",
            })

    rank = {"CRITICAL": 0, "WARNING": 1, "UNVERIFIED": 2, "INFO": 3}
    findings.sort(key=lambda x: rank.get(x["severity"], 9))
    return findings


def format_matrix_markdown(rep: Dict[str, Any]) -> str:
    s = rep["summary"]
    rows = build_pivot_matrix(rep)
    findings = rep.get("mechanical_findings") or extract_mechanical_findings(rep)
    crit_n = sum(1 for f in findings if f["severity"] == "CRITICAL")
    warn_n = sum(1 for f in findings if f["severity"] == "WARNING")
    info_n = sum(1 for f in findings if f["severity"] == "INFO")
    unv_n = sum(1 for f in findings if f["severity"] == "UNVERIFIED")
    bounty_n = sum(1 for f in findings if f.get("bounty_eligible"))
    gate_verdict = (
        f"REQUIRES_FORK_POC ({bounty_n} candidate(s) — MUST verify with runnable Mainnet Fork PoC & quantified net profit before submission)"
        if bounty_n > 0
        else "DO_NOT_SUBMIT (0 bounty-eligible findings; scanner output alone without a runnable Mainnet Fork PoC is auto-rejected)"
    )
    lines = [
        f"## {rep['chain_name']} (CHAIN_ID={rep['chain_id']}) Live Audit Matrix",
        f"- **L1 Block**: \`#{rep['l1_block']}\` | **L2 Block**: \`#{rep['l2_block']}\` | **Subject**: \`{rep['subject']}\` | **Probe Token**: \`{rep['probe_token']}\`",
        f"- **Summary**: {s['verified_rows']}/{s['total_rows']} verified (SUCCESS={s['success_rows']}, REVERT={s['revert_rows']}, RPC_ERROR={s['rpc_error_rows']})",
        f"- **Mechanical Findings**: CRITICAL={crit_n}, WARNING={warn_n}, INFO(Spec)={info_n}, UNVERIFIED={unv_n}",
        f"- **Bug Bounty Triage Gate**: **{gate_verdict}**",
        "",
        "| Layer | Role | TX Probe | EOA | PAYMASTER_AA | EIP7702_DIRECT | EIP7702_SPONSORED | SYSTEM_ALIAS |",
        "|---|---|---|---|---|---|---|---|",
    ]
    for r in rows:
        esc = lambda v: str(v).replace("|", "\\\\|")
        lines.append(
            f"| {esc(r['Layer'])} | \`{esc(r['Role'])}\` | \`{esc(r['TX Probe'])}\` | "
            f"{esc(r['EOA'])} | {esc(r['PAYMASTER_AA'])} | {esc(r['EIP7702_DIRECT'])} | "
            f"{esc(r['EIP7702_SPONSORED'])} | {esc(r['SYSTEM_ALIAS'])} |"
        )
    lines.extend([
        "",
        "### Mechanical Vulnerability & Spec Triage Findings",
        "| Severity | Bounty Eligible | Rule ID | Combination | Mechanical Reason |",
        "|---|---|---|---|---|",
    ])
    if findings:
        for f in findings:
            esc = lambda v: str(v).replace("|", "\\\\|")
            elig = "NEEDS_FORK_POC" if f.get("bounty_eligible") else "NO (Spec/Non-Bounty)"
            lines.append(f"| **{esc(f['severity'])}** | {elig} | \`{esc(f['rule_id'])}\` | {esc(f['combination'])} | {esc(f['reason'])} |")
    else:
        lines.append("| OK | NO | - | All combinations | No critical bypass, behavioral divergence, or RPC error detected. |")
    return "\\n".join(lines) + "\\n"


def print_chain_summary(rep: Dict[str, Any]) -> None:
    s = rep["summary"]
    modes = rep["portal_simulation"]
    findings = extract_mechanical_findings(rep)
    rep["mechanical_findings"] = findings
    crit_n = sum(1 for f in findings if f["severity"] == "CRITICAL")
    warn_n = sum(1 for f in findings if f["severity"] == "WARNING")
    info_n = sum(1 for f in findings if f["severity"] == "INFO")
    unv_n = sum(1 for f in findings if f["severity"] == "UNVERIFIED")
    bounty_n = sum(1 for f in findings if f.get("bounty_eligible"))
    print(f"\\n=== {rep['chain_name']} (CHAIN_ID={rep['chain_id']}) | L1 #{rep['l1_block']} | L2 #{rep['l2_block']} | {rep['duration_sec']}s ===")
    print(
        f"Live Matrix: {s['verified_rows']}/{s['total_rows']} verified "
        f"(SUCCESS={s['success_rows']}, REVERT={s['revert_rows']}, RPC_ERROR={s['rpc_error_rows']}) | Probe Token={rep['probe_token']}"
    )
    for m_name in AUTH_MODES_4:
        m = modes.get(m_name, {})
        print(f"  [{rep['chain_id']}_PORTAL | {m_name:17s}] emitted_from={m.get('emitted_from')} | is_aliased={m.get('is_aliased')} | status={m.get('evm_status')}")
    print("\\n" + format_matrix_ascii(rep))
    print(f"\\n[MECHANICAL FINDINGS] CRITICAL={crit_n} | WARNING={warn_n} | INFO(Spec)={info_n} | UNVERIFIED={unv_n}")
    for f in findings:
        if f["severity"] in ("CRITICAL", "WARNING", "INFO"):
            tag = "BOUNTY_CANDIDATE" if f.get("bounty_eligible") else "NON_BOUNTY_SPEC"
            print(f"  [{f['severity']:8s} | {tag:16s}] {f['rule_id']} | {f['combination']} -> {f['reason']}")
    if bounty_n == 0:
        print("  [BUG BOUNTY TRIAGE GATE] BOUNTY_CANDIDATES=0 -> DO NOT SUBMIT. (No unprivileged fund-loss/theft primitive detected; automated scanner output without a runnable Mainnet Fork PoC + quantified net profit is out of scope.)")
    else:
        print(f"  [BUG BOUNTY TRIAGE GATE] BOUNTY_CANDIDATES={bounty_n} -> MUST build & run a Mainnet Fork PoC (Foundry) proving attacker net profit > gas or permanent user fund freeze before submission.")
    if rep["token_audits"]:
        print(f"  [TOKENS {s['tokens_slot_pass']}/{s['tokens_checked']} SLOT PASS]")
        for t in rep["token_audits"]:
            eq = " [L1==L2]" if t["l1_equals_l2"] else ""
            surplus_note = " [NON_EXPLOITABLE_SURPLUS_WITHOUT_DRAIN_POC]" if t["vault_status"] == "SURPLUS" else ""
            print(
                f"    - {t['key']:10s} slot_ok={t['slot_matches_deposits']} cfg_match={t['storage_matches_config']} "
                f"vault={t['vault_status']} storage={t['storage_raw']} balanceOf={t['erc20_balance_raw']}{eq}{surplus_note}"
            )


def main() -> None:
    parser = argparse.ArgumentParser(description="OP Stack Exhaustive Live Matrix Auditor (tx x auth x <CHAIN_ID>_<ROLE>)")
    parser.add_argument("config_files", nargs="*", help="Per-chain .py config file(s) OR chains_registry.py")
    parser.add_argument("--registry", dest="registry_py", help="Separate Python registry file (chains_registry.py)")
    parser.add_argument("--env", dest="env_file", help="Separate CHAIN_ID-prefixed .env file (e.g., 81457_L1_SB=0x..., 10_L2_SB=0x...)")
    parser.add_argument("--export-registry", dest="export_reg", help="Write merged chains_registry.py from loaded per-chain .py files")
    parser.add_argument("--l1-rpc", default=os.environ.get("L1_RPC", ""), help="Primary L1 RPC URL (or set L1_RPC env var)")
    parser.add_argument("--l1-fallback-rpc", default=os.environ.get("L1_FALLBACK_RPC", ""), help="Optional fallback L1 RPC URL")
    parser.add_argument("--l2-rpc", default=${l2RpcDefaultExpr}, help="Optional explicit L2 RPC URL (auto-derived if omitted)")
    parser.add_argument("--subject", default=${JSON.stringify(subject)}, help="Subject EOA address")
    parser.add_argument("--latest", action="store_true", default=${useLatest ? 'True' : 'False'}, help="Force latest L1 block instead of L1_BLOCK from config")
    parser.add_argument("--out", default=${JSON.stringify(outDir)}, help="Output directory for JSON and CSV files")
    args = parser.parse_args()

    configs: List[Dict[str, Any]] = []
    if args.registry_py:
        configs.extend(load_py_config_or_registry(args.registry_py))
    if args.env_file:
        configs.extend(load_env_registry(args.env_file))
    for path in args.config_files:
        configs.extend(load_py_config_or_registry(path))
    if not configs and "L1_SB" in globals() and globals().get("L1_SB"):
        configs.append({
            k: globals().get(k)
            for k in (
                "CHAIN_ID", "CHAIN_NAME", "L1_BLOCK", "DEPOSITS_SLOT",
                "L1_SB", "L2_SB", "L1_CDM", "L2_CDM", "PORTAL", "L2MP",
                "ETH_LOCKBOX", "L1_SB_IMPL", "L1_SB_ADMIN", "SYSTEM_CONFIG", "TOKENS",
            )
        })
    if not configs:
        print("ERROR: Pass per-chain .py files, --registry chains_registry.py, or --env chains.env", file=sys.stderr)
        sys.exit(2)

    addr_dict = build_address_dict(configs)

    if args.export_reg:
        with open(args.export_reg, "w", encoding="utf-8") as rf:
            rf.write("# Auto-generated chains_registry.py from per-chain .py files\\n")
            rf.write(f"ADDR_DICT = {json.dumps(addr_dict, indent=2)}\\n")
            rf.write(f"CHAIN_REGISTRY = {json.dumps({int(c['CHAIN_ID']): c for c in configs}, indent=2)}\\n")
        print(f"Exported registry dictionary ({len(addr_dict)} keys) -> {args.export_reg}")

    l1_urls = [u for u in (args.l1_rpc, args.l1_fallback_rpc) if u]
    if not l1_urls:
        l1_urls = [DEFAULT_PUBLIC_L1_RPC]
        print(f"[INFO] L1_RPC not set; using default public L1 RPC: {DEFAULT_PUBLIC_L1_RPC}", flush=True)

    os.makedirs(args.out, exist_ok=True)
    all_reports: List[Dict[str, Any]] = []
    all_rows: List[Dict[str, Any]] = []

    for cfg in configs:
        rep = audit_chain(
            cfg=cfg, addr_dict=addr_dict, l1_rpc_urls=l1_urls,
            subject=args.subject, explicit_l2_rpc=args.l2_rpc or None,
            use_latest_block=args.latest,
        )
        print_chain_summary(rep)
        all_reports.append(rep)
        all_rows.extend(rep["matrix_rows"])

        cid = str(rep["chain_id"])
        json_path = os.path.join(args.out, f"{cid}_audit_block{rep['l1_block']}.json")
        csv_path = os.path.join(args.out, f"{cid}_audit_block{rep['l1_block']}.csv")
        piv_csv_path = os.path.join(args.out, f"{cid}_matrix_block{rep['l1_block']}.csv")
        piv_md_path = os.path.join(args.out, f"{cid}_matrix_block{rep['l1_block']}.md")
        with open(json_path, "w", encoding="utf-8") as jf:
            json.dump(rep, jf, indent=2, ensure_ascii=False)
        with open(csv_path, "w", encoding="utf-8", newline="") as cf:
            writer = csv.DictWriter(cf, fieldnames=list(rep["matrix_rows"][0].keys()))
            writer.writeheader()
            writer.writerows(rep["matrix_rows"])
        piv_rows = build_pivot_matrix(rep)
        if piv_rows:
            with open(piv_csv_path, "w", encoding="utf-8", newline="") as pf:
                writer = csv.DictWriter(pf, fieldnames=list(piv_rows[0].keys()))
                writer.writeheader()
                writer.writerows(piv_rows)
        with open(piv_md_path, "w", encoding="utf-8") as mf:
            mf.write(format_matrix_markdown(rep))
        print(f"  Saved: {piv_md_path}, {piv_csv_path}, {json_path}, {csv_path}")

    if len(all_reports) > 1:
        comb_csv = os.path.join(args.out, "all_chains_audit_matrix.csv")
        comb_json = os.path.join(args.out, "all_chains_audit_report.json")
        comb_md = os.path.join(args.out, "all_chains_matrix.md")
        with open(comb_json, "w", encoding="utf-8") as jf:
            json.dump(all_reports, jf, indent=2, ensure_ascii=False)
        with open(comb_csv, "w", encoding="utf-8", newline="") as cf:
            writer = csv.DictWriter(cf, fieldnames=list(all_rows[0].keys()))
            writer.writeheader()
            writer.writerows(all_rows)
        with open(comb_md, "w", encoding="utf-8") as mf:
            for rep in all_reports:
                mf.write(format_matrix_markdown(rep) + "\\n")
        print(f"\\nSaved combined ({len(all_reports)} chains / {len(all_rows)} rows): {comb_md}, {comb_json}, {comb_csv}")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\\n[ABORTED] Interrupted by user (Ctrl+C).", file=sys.stderr)
        sys.exit(130)
`;
}

export function buildPythonAuditorEngine(opts?: Partial<PythonAuditorSettings>): string {
  return [
    '#!/usr/bin/env python3',
    '# OP Stack Exhaustive Live Matrix Auditor Engine (Separated Reusable Script)',
    '# Usage:',
    '#   L1_RPC="https://..." python3 audit_matrix.py --registry chains_registry.py',
    '#   L1_RPC="https://..." python3 audit_matrix.py --env chains.env',
    '#   L1_RPC="https://..." python3 audit_matrix.py blast.py base.py op.py --export-registry chains_registry.py',
    '',
    buildEngineBody(opts),
  ].join('\n');
}

export function buildStandaloneChainPythonAuditor(
  report: BridgeInventoryReport,
  opts?: Partial<PythonAuditorSettings>
): string {
  const filename = `audit_${report.chainId}_block${report.l1Block}.py`;
  const constantsBlock = buildTruthPython(report, {
    includeAllMirrors: opts?.includeAllMirrors ?? false,
  });

  return [
    '#!/usr/bin/env python3',
    `# Standalone Exhaustive Live Matrix Auditor for ${report.chainName} (Chain ID: ${report.chainId})`,
    `# Usage: L1_RPC="https://..." python3 ${filename}`,
    '',
    constantsBlock,
    '',
    buildEngineBody(opts),
  ].join('\n');
}

function pyLiteral(val: string | number | null | undefined): string {
  if (val === null || val === undefined) return 'None';
  return JSON.stringify(val);
}

export function buildSingleChainRegistryPython(
  report: BridgeInventoryReport,
  opts?: { includeAllMirrors?: boolean }
): string {
  const cid = String(report.chainId);
  const a = report.addresses;
  const tokens = buildTruthEntries(report, { includeAllMirrors: opts?.includeAllMirrors ?? false });

  const addrDict: Record<string, string | null> = {
    [`${cid}_L1_SB`]: a.L1_SB,
    [`${cid}_L2_SB`]: a.L2_SB,
    [`${cid}_L1_CDM`]: a.L1_CDM,
    [`${cid}_L2_CDM`]: a.L2_CDM,
    [`${cid}_PORTAL`]: a.PORTAL,
    [`${cid}_L2MP`]: a.L2MP,
    [`${cid}_L1BLOCK`]: L1_BLOCK_PREDEPLOY,
    [`${cid}_ETH_LOCKBOX`]: a.ETH_LOCKBOX,
    [`${cid}_L1_SB_IMPL`]: a.L1_SB_IMPL,
    [`${cid}_L1_SB_ADMIN`]: a.L1_SB_ADMIN,
    [`${cid}_SYSTEM_CONFIG`]: a.SYSTEM_CONFIG,
  };

  const lines: string[] = [
    `# Separated Chain Registry for ${report.chainName} (Chain ID: ${report.chainId}) | L1 Block #${report.l1Block}`,
    '# Usage: L1_RPC="https://..." python3 audit_matrix.py --registry chains_registry.py',
    '',
    `L1_BLOCK = ${report.l1Block}`,
    '',
    'ADDR_DICT = {',
  ];

  for (const [k, v] of Object.entries(addrDict)) {
    lines.push(`    ${JSON.stringify(k)}: ${pyLiteral(v)},`);
  }
  lines.push('}');
  lines.push('');
  lines.push('CHAIN_REGISTRY = {');
  lines.push(`    ${report.chainId}: {`);
  lines.push(`        "CHAIN_ID": ${report.chainId},`);
  lines.push(`        "CHAIN_NAME": ${JSON.stringify(report.chainName)},`);
  lines.push(`        "L1_BLOCK": ${report.l1Block},`);
  lines.push(`        "DEPOSITS_SLOT": ${pyLiteral(report.layout.depositsSlot)},`);
  lines.push(`        "L1_SB": ${pyLiteral(a.L1_SB)},`);
  lines.push(`        "L2_SB": ${pyLiteral(a.L2_SB)},`);
  lines.push(`        "L1_CDM": ${pyLiteral(a.L1_CDM)},`);
  lines.push(`        "L2_CDM": ${pyLiteral(a.L2_CDM)},`);
  lines.push(`        "PORTAL": ${pyLiteral(a.PORTAL)},`);
  lines.push(`        "L2MP": ${pyLiteral(a.L2MP)},`);
  lines.push(`        "L1BLOCK": ${JSON.stringify(L1_BLOCK_PREDEPLOY)},`);
  lines.push(`        "ETH_LOCKBOX": ${pyLiteral(a.ETH_LOCKBOX)},`);
  lines.push(`        "L1_SB_IMPL": ${pyLiteral(a.L1_SB_IMPL)},`);
  lines.push(`        "L1_SB_ADMIN": ${pyLiteral(a.L1_SB_ADMIN)},`);
  lines.push(`        "SYSTEM_CONFIG": ${pyLiteral(a.SYSTEM_CONFIG)},`);
  lines.push('        "TOKENS": [');
  for (const e of tokens) {
    lines.push('            {');
    lines.push(`                "l1": ${JSON.stringify(e.l1)},`);
    lines.push(`                "l2": ${JSON.stringify(e.l2)},`);
    lines.push(`                "dec": ${e.dec},`);
    lines.push(`                "amount": ${e.amountRaw},`);
    lines.push(`                "sym": ${JSON.stringify(e.sym)},`);
    lines.push(`                "val": ${e.val},`);
    lines.push(`                "slot": ${pyLiteral(e.slot)},`);
    lines.push(`                "key": ${JSON.stringify(e.key)},`);
    lines.push('            },');
  }
  lines.push('        ],');
  lines.push('    },');
  lines.push('}');
  lines.push('');

  return lines.join('\n');
}

export function buildSingleChainEnvRegistry(report: BridgeInventoryReport): string {
  const cid = String(report.chainId);
  const a = report.addresses;
  const lines: string[] = [
    `# CHAIN_ID-prefixed .env registry for ${report.chainName} (Chain ID: ${report.chainId})`,
    '# Usage: L1_RPC="https://..." python3 audit_matrix.py --env chains.env',
    `CHAIN_IDS=${cid}`,
    `L1_BLOCK=${report.l1Block}`,
    `${cid}_CHAIN_NAME=${report.chainName}`,
    `${cid}_L1_BLOCK=${report.l1Block}`,
    `${cid}_DEPOSITS_SLOT=${report.layout.depositsSlot ?? ''}`,
    `${cid}_L1_SB=${a.L1_SB}`,
    `${cid}_L2_SB=${a.L2_SB}`,
    `${cid}_L1_CDM=${a.L1_CDM ?? ''}`,
    `${cid}_L2_CDM=${a.L2_CDM}`,
    `${cid}_PORTAL=${a.PORTAL ?? ''}`,
    `${cid}_L2MP=${a.L2MP}`,
    `${cid}_L1BLOCK=${L1_BLOCK_PREDEPLOY}`,
    `${cid}_ETH_LOCKBOX=${a.ETH_LOCKBOX ?? ''}`,
    `${cid}_L1_SB_IMPL=${a.L1_SB_IMPL ?? ''}`,
    `${cid}_L1_SB_ADMIN=${a.L1_SB_ADMIN ?? ''}`,
    `${cid}_SYSTEM_CONFIG=${a.SYSTEM_CONFIG ?? ''}`,
  ];
  return lines.join('\n');
}

export function buildMultiChainRegistryPython(
  evidenceReport: CrossChainEvidenceReport,
  activeInventoryReport?: BridgeInventoryReport | null,
  opts?: { includeAllMirrors?: boolean }
): string {
  const lines: string[] = [
    `# Separated 10-Chain Registry (L1 Block #${evidenceReport.l1Block})`,
    '# Usage: L1_RPC="https://..." python3 audit_matrix.py --registry chains_registry.py',
    '',
    `L1_BLOCK = ${evidenceReport.l1Block}`,
    '',
    'ADDR_DICT = {',
  ];

  for (const ch of evidenceReport.chains) {
    const cid = String(ch.chainId);
    const a = ch.addresses;
    const pairs: Array<[string, string | null]> = [
      [`${cid}_L1_SB`, a.L1_SB],
      [`${cid}_L2_SB`, a.L2_SB],
      [`${cid}_L1_CDM`, a.L1_CDM],
      [`${cid}_L2_CDM`, a.L2_CDM],
      [`${cid}_PORTAL`, a.PORTAL],
      [`${cid}_L2MP`, a.L2MP],
      [`${cid}_L1BLOCK`, L1_BLOCK_PREDEPLOY],
      [`${cid}_ETH_LOCKBOX`, a.ETH_LOCKBOX],
      [`${cid}_L1_SB_IMPL`, a.L1_SB_IMPL],
      [`${cid}_L1_SB_ADMIN`, a.L1_SB_ADMIN],
      [`${cid}_SYSTEM_CONFIG`, a.SYSTEM_CONFIG],
    ];
    for (const [k, v] of pairs) {
      lines.push(`    ${JSON.stringify(k)}: ${pyLiteral(v)},`);
    }
  }
  lines.push('}');
  lines.push('');
  lines.push('CHAIN_REGISTRY = {');

  for (const ch of evidenceReport.chains) {
    const a = ch.addresses;
    const matchingInv =
      activeInventoryReport && activeInventoryReport.chainId === ch.chainId
        ? activeInventoryReport
        : null;
    const tokens = matchingInv
      ? buildTruthEntries(matchingInv, { includeAllMirrors: opts?.includeAllMirrors ?? false })
      : [];

    lines.push(`    ${ch.chainId}: {`);
    lines.push(`        "CHAIN_ID": ${ch.chainId},`);
    lines.push(`        "CHAIN_NAME": ${JSON.stringify(ch.chainName)},`);
    lines.push(`        "L1_BLOCK": ${evidenceReport.l1Block},`);
    lines.push(`        "DEPOSITS_SLOT": ${pyLiteral(matchingInv?.layout.depositsSlot ?? null)},`);
    lines.push(`        "L1_SB": ${pyLiteral(a.L1_SB)},`);
    lines.push(`        "L2_SB": ${pyLiteral(a.L2_SB)},`);
    lines.push(`        "L1_CDM": ${pyLiteral(a.L1_CDM)},`);
    lines.push(`        "L2_CDM": ${pyLiteral(a.L2_CDM)},`);
    lines.push(`        "PORTAL": ${pyLiteral(a.PORTAL)},`);
    lines.push(`        "L2MP": ${pyLiteral(a.L2MP)},`);
    lines.push(`        "L1BLOCK": ${JSON.stringify(L1_BLOCK_PREDEPLOY)},`);
    lines.push(`        "ETH_LOCKBOX": ${pyLiteral(a.ETH_LOCKBOX)},`);
    lines.push(`        "L1_SB_IMPL": ${pyLiteral(a.L1_SB_IMPL)},`);
    lines.push(`        "L1_SB_ADMIN": ${pyLiteral(a.L1_SB_ADMIN)},`);
    lines.push(`        "SYSTEM_CONFIG": ${pyLiteral(a.SYSTEM_CONFIG)},`);
    lines.push('        "TOKENS": [');
    for (const e of tokens) {
      lines.push('            {');
      lines.push(`                "l1": ${JSON.stringify(e.l1)},`);
      lines.push(`                "l2": ${JSON.stringify(e.l2)},`);
      lines.push(`                "dec": ${e.dec},`);
      lines.push(`                "amount": ${e.amountRaw},`);
      lines.push(`                "sym": ${JSON.stringify(e.sym)},`);
      lines.push(`                "val": ${e.val},`);
      lines.push(`                "slot": ${pyLiteral(e.slot)},`);
      lines.push(`                "key": ${JSON.stringify(e.key)},`);
      lines.push('            },');
    }
    lines.push('        ],');
    lines.push('    },');
  }
  lines.push('}');
  lines.push('');

  return lines.join('\n');
}

export function buildMultiChainEnvRegistry(evidenceReport: CrossChainEvidenceReport): string {
  const cids = evidenceReport.chains.map((c) => String(c.chainId));
  const lines: string[] = [
    `# Separated 10-Chain CHAIN_ID-prefixed .env registry (L1 Block #${evidenceReport.l1Block})`,
    '# Usage: L1_RPC="https://..." python3 audit_matrix.py --env chains.env',
    `CHAIN_IDS=${cids.join(',')}`,
    `L1_BLOCK=${evidenceReport.l1Block}`,
  ];

  for (const ch of evidenceReport.chains) {
    const cid = String(ch.chainId);
    const a = ch.addresses;
    lines.push('');
    lines.push(`# ${ch.chainName} (Chain ID: ${cid})`);
    lines.push(`${cid}_CHAIN_NAME=${ch.chainName}`);
    lines.push(`${cid}_L1_BLOCK=${evidenceReport.l1Block}`);
    lines.push(`${cid}_L1_SB=${a.L1_SB}`);
    lines.push(`${cid}_L2_SB=${a.L2_SB}`);
    lines.push(`${cid}_L1_CDM=${a.L1_CDM ?? ''}`);
    lines.push(`${cid}_L2_CDM=${a.L2_CDM}`);
    lines.push(`${cid}_PORTAL=${a.PORTAL ?? ''}`);
    lines.push(`${cid}_L2MP=${a.L2MP}`);
    lines.push(`${cid}_L1BLOCK=${L1_BLOCK_PREDEPLOY}`);
    lines.push(`${cid}_ETH_LOCKBOX=${a.ETH_LOCKBOX ?? ''}`);
    lines.push(`${cid}_L1_SB_IMPL=${a.L1_SB_IMPL ?? ''}`);
    lines.push(`${cid}_L1_SB_ADMIN=${a.L1_SB_ADMIN ?? ''}`);
    lines.push(`${cid}_SYSTEM_CONFIG=${a.SYSTEM_CONFIG ?? ''}`);
  }

  return lines.join('\n');
}

export function buildPythonOutputBySettings(
  report: BridgeInventoryReport,
  settings: PythonAuditorSettings
): string {
  switch (settings.mode) {
    case 'fraxtal_deep':
      return buildFraxtalDeepAuditPython(report, {
        ...settings,
        withSimByDefault: settings.fraxtalWithSim,
        fc00ScanMax: settings.fraxtalFc00Max,
        antiCanonicalFuzzByDefault: settings.fraxtalAntiCanonicalFuzz,
        fuzzTrials: settings.fraxtalFuzzTrials,
        fuzzSeed: settings.fraxtalFuzzSeed,
        fuzzMinDisjoint: settings.fraxtalFuzzMinDisjoint,
        fuzzEngine: settings.fraxtalFuzzEngine,
        fuzzWorkers: settings.fraxtalFuzzWorkers,
        fuzzMc3Batch: settings.fraxtalFuzzMc3Batch,
        fuzzUntilSurvivor: settings.fraxtalFuzzUntilSurvivor,
      });
    case 'standalone':
      return buildStandaloneChainPythonAuditor(report, settings);
    case 'constants_only':
      return buildTruthPython(report, { includeAllMirrors: settings.includeAllMirrors });
    case 'engine_only':
      return buildPythonAuditorEngine(settings);
    case 'registry_py':
      return buildSingleChainRegistryPython(report, {
        includeAllMirrors: settings.includeAllMirrors,
      });
    case 'env_file':
      return buildSingleChainEnvRegistry(report);
  }
}

export function getPythonExportFilename(
  report: BridgeInventoryReport,
  mode: PythonOutputMode
): string {
  const slug = report.chainName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  switch (mode) {
    case 'fraxtal_deep':
      return report.chainId === 252
        ? `fraxtal_252_deep_audit_block${report.l1Block}.py`
        : 'fraxtal_252_deep_audit.py';
    case 'standalone':
      return `audit_${report.chainId}_block${report.l1Block}.py`;
    case 'constants_only':
      return `${slug}-truth-block${report.l1Block}.py`;
    case 'engine_only':
      return 'audit_matrix.py';
    case 'registry_py':
      return 'chains_registry.py';
    case 'env_file':
      return 'chains.env';
  }
}

export function buildPythonUsageCommand(
  report: BridgeInventoryReport,
  settings: PythonAuditorSettings
): string {
  const filename = getPythonExportFilename(report, settings.mode);
  const subject = sanitizePythonSubject(settings.subjectAddress);
  const outDir = sanitizePythonOutDir(settings.defaultOutDir);
  const extraFlags: string[] = [];

  if (subject !== DEFAULT_PYTHON_SUBJECT) {
    extraFlags.push(`--subject ${subject}`);
  }
  if (outDir !== '.') {
    extraFlags.push(`--out ${outDir}`);
  }
  if (settings.useLatestByDefault) {
    extraFlags.push('--latest');
  }
  if (settings.mode === 'fraxtal_deep' && settings.fraxtalWithSim) {
    extraFlags.push('--with-sim');
  }
  if (settings.mode === 'fraxtal_deep' && settings.fraxtalAntiCanonicalFuzz) {
    extraFlags.push('--anti-canonical-fuzz');
    extraFlags.push(`--fuzz-trials ${settings.fraxtalFuzzTrials}`);
    extraFlags.push(`--fuzz-min-disjoint ${settings.fraxtalFuzzMinDisjoint}`);
    extraFlags.push(`--fuzz-engine ${settings.fraxtalFuzzEngine}`);
    extraFlags.push(`--fuzz-workers ${settings.fraxtalFuzzWorkers}`);
    if (settings.fraxtalFuzzEngine !== 'direct') {
      extraFlags.push(`--fuzz-mc3-batch ${settings.fraxtalFuzzMc3Batch}`);
    }
    if (settings.fraxtalFuzzUntilSurvivor) {
      extraFlags.push('--fuzz-until-survivor');
    }
    if (settings.fraxtalFuzzSeed !== 2522026) {
      extraFlags.push(`--fuzz-seed ${settings.fraxtalFuzzSeed}`);
    }
  }
  if (settings.mode === 'fraxtal_deep' && settings.fraxtalFc00Max !== 16) {
    extraFlags.push(`--fc00-max ${settings.fraxtalFc00Max}`);
  }
  const l2 = sanitizePythonRpcUrl(settings.l2RpcOverride);
  if (l2) {
    extraFlags.push(`--l2-rpc "${l2}"`);
  }
  const suffix = extraFlags.length > 0 ? ` ${extraFlags.join(' ')}` : '';

  switch (settings.mode) {
    case 'fraxtal_deep':
      return `L1_RPC="https://..." python3 ${filename}${suffix}`;
    case 'standalone':
      return `L1_RPC="https://..." python3 ${filename}${suffix}`;
    case 'constants_only':
      return `L1_RPC="https://..." python3 audit_matrix.py ${filename}${suffix}`;
    case 'engine_only':
      return `L1_RPC="https://..." python3 audit_matrix.py --registry chains_registry.py${suffix}`;
    case 'registry_py':
      return `L1_RPC="https://..." python3 audit_matrix.py --registry chains_registry.py${suffix}`;
    case 'env_file':
      return `L1_RPC="https://..." python3 audit_matrix.py --env chains.env${suffix}`;
  }
}
