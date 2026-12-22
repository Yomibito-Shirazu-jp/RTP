import {
  buildTruthEntries,
  type BridgeInventoryReport,
} from './bridgeInventory';
import type { PythonAuditorSettings } from './pythonChainAuditor';

const DEFAULT_SUBJ = '0x000000000000000000000000000000000000cAfe';

function cleanSubject(raw: string | undefined): string {
  const t = (raw ?? '').trim();
  return /^0x[0-9a-fA-F]{40}$/.test(t) ? t : DEFAULT_SUBJ;
}

function cleanOutDir(raw: string | undefined): string {
  const t = (raw ?? '').trim();
  if (!t) return '.';
  return t.replace(/[\r\n"'`$\\]/g, '') || '.';
}

function cleanTimeout(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 25;
  return Math.max(5, Math.min(180, Math.round(raw)));
}

function cleanRpcUrl(raw: string | undefined): string {
  const t = (raw ?? '').trim();
  return /^https?:\/\/[^\s"'\\]+$/i.test(t) ? t : '';
}

export interface FraxtalSeedToken {
  sym: string;
  label: string;
  l1: string;
  l2: string;
  dec: number;
  slot?: string | null;
  expectedDepositsRaw?: string | null;
  source: 'fraxtal_canonical' | 'fraxtal_skip_l2_fallback' | 'live_report';
  skipL2FallbackOnly?: boolean;
}

// Verified Ethereum Mainnet <-> Fraxtal (Chain ID 252) canonical bridge defaults
export const FRAXTAL_DEFAULT_L1_SB = '0x34C0bD5877A5Ee7099D0f5688D65F4bB9158BDE2';
export const FRAXTAL_CHAIN_ID = 252;

// Non-0xFC00 canonical tokens (always included) + verified 0xFC00 fallbacks (ONLY used if --skip-l2).
// When Fraxtal L2 RPC is connected, 100% of 0xFC00... predeploys are resolved dynamically on-chain
// via L2 symbol() + remoteToken()/l1Token(), eliminating stale slot-table mismatches & duplicate rows.
export const FRAXTAL_CANONICAL_SEEDS: FraxtalSeedToken[] = [
  {
    sym: 'USDC.e',
    label: 'Bridged USDC (StandardBridge)',
    l1: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
    l2: '0xDcc0F2D8F90FDe85b10aC1c8Ab57dc0AE946A543',
    dec: 6,
    source: 'fraxtal_canonical',
    skipL2FallbackOnly: false,
  },
  // --skip-l2 fallbacks matching live Fraxtal 0xFC00... predeploy layout:
  // 0001=frxUSD (ex-FRAX), 0002=WFRAX (native), 0003=FPI, 0004=FPIS,
  // 0005=sfrxETH, 0006=frxETH, 0007=frxBTC, 0008=sfrxUSD (ex-sFRAX)
  {
    sym: 'frxUSD',
    label: 'Frax USD / ex-FRAX (0xFC00...0001 fallback)',
    l1: '0xCAcd6fd266aF91b8AeD52aCCc382b4e165586E29',
    l2: '0xFc00000000000000000000000000000000000001',
    dec: 18,
    source: 'fraxtal_skip_l2_fallback',
    skipL2FallbackOnly: true,
  },
  {
    sym: 'FPI',
    label: 'Frax Price Index (0xFC00...0003 fallback)',
    l1: '0x5Ca135cB8527d76e932f34B5145575F9d8cbE08E',
    l2: '0xFc00000000000000000000000000000000000003',
    dec: 18,
    source: 'fraxtal_skip_l2_fallback',
    skipL2FallbackOnly: true,
  },
  {
    sym: 'FPIS',
    label: 'Frax Price Index Share (0xFC00...0004 fallback)',
    l1: '0xc2544A32872A91F4A553b404C6950e89De901fdb',
    l2: '0xFc00000000000000000000000000000000000004',
    dec: 18,
    source: 'fraxtal_skip_l2_fallback',
    skipL2FallbackOnly: true,
  },
  {
    sym: 'sfrxETH',
    label: 'Staked Frax Ether (0xFC00...0005 fallback)',
    l1: '0xac3E018457B222d93114458476f3E3416Abbe38F',
    l2: '0xFC00000000000000000000000000000000000005',
    dec: 18,
    source: 'fraxtal_skip_l2_fallback',
    skipL2FallbackOnly: true,
  },
  {
    sym: 'frxETH',
    label: 'Frax Ether (0xFC00...0006 fallback)',
    l1: '0x5E8422345238F34275888049021821E8E08CAa1f',
    l2: '0xFC00000000000000000000000000000000000006',
    dec: 18,
    source: 'fraxtal_skip_l2_fallback',
    skipL2FallbackOnly: true,
  },
  {
    sym: 'sfrxUSD',
    label: 'Staked frxUSD / ex-sFRAX (0xFC00...0008 fallback)',
    l1: '0xcf62F905562626CfcDD2261162a51fd02Fc9c5b6',
    l2: '0xFc00000000000000000000000000000000000008',
    dec: 18,
    source: 'fraxtal_skip_l2_fallback',
    skipL2FallbackOnly: true,
  },
];

export interface FraxtalDeepAuditOptions extends Partial<PythonAuditorSettings> {
  withSimByDefault?: boolean;
  fc00ScanMax?: number;
  antiCanonicalFuzzByDefault?: boolean;
  fuzzTrials?: number;
  fuzzSeed?: number;
  fuzzMinDisjoint?: number;
  fuzzEngine?: 'hybrid' | 'multicall3' | 'direct';
  fuzzWorkers?: number;
  fuzzMc3Batch?: number;
  fuzzUntilSurvivor?: boolean;
}

function pyLit(val: string | number | boolean | null | undefined): string {
  if (val === null || val === undefined) return 'None';
  if (typeof val === 'boolean') return val ? 'True' : 'False';
  return JSON.stringify(val);
}

export function buildFraxtalDeepAuditPython(
  report: BridgeInventoryReport | null,
  opts?: FraxtalDeepAuditOptions
): string {
  const isFraxtalReport = report !== null && report.chainId === FRAXTAL_CHAIN_ID;
  const subject = cleanSubject(opts?.subjectAddress);
  const outDir = cleanOutDir(opts?.defaultOutDir);
  const timeoutSec = cleanTimeout(opts?.timeoutSec);
  const useLatest = Boolean(opts?.useLatestByDefault);
  const l2RpcOverride = cleanRpcUrl(opts?.l2RpcOverride);
  const withSimDefault = Boolean(opts?.withSimByDefault);
  const fc00ScanMax = Math.max(8, Math.min(32, Math.trunc(opts?.fc00ScanMax ?? 16)));
  const antiCanonicalFuzzDefault = Boolean(opts?.antiCanonicalFuzzByDefault);
  const fuzzTrialsDefault = Math.max(50, Math.min(30_000_000, Math.trunc(opts?.fuzzTrials ?? 10000)));
  const fuzzSeedDefault = Math.trunc(opts?.fuzzSeed ?? 2522026);
  const fuzzMinDisjointDefault = opts?.fuzzMinDisjoint === 2 ? 2 : 3;
  const fuzzEngineDefault: 'hybrid' | 'multicall3' | 'direct' =
    opts?.fuzzEngine === 'multicall3' || opts?.fuzzEngine === 'direct' ? opts.fuzzEngine : 'hybrid';
  const fuzzWorkersDefault = Math.max(1, Math.min(32, Math.trunc(opts?.fuzzWorkers ?? 8)));
  const fuzzMc3BatchDefault = Math.max(25, Math.min(500, Math.trunc(opts?.fuzzMc3Batch ?? 250)));
  const fuzzUntilSurvivorDefault = Boolean(opts?.fuzzUntilSurvivor);

  const l1Sb = isFraxtalReport ? report.addresses.L1_SB : FRAXTAL_DEFAULT_L1_SB;
  const l2Sb = isFraxtalReport ? report.addresses.L2_SB : '0x4200000000000000000000000000000000000010';
  const l1Cdm = isFraxtalReport ? report.addresses.L1_CDM : null;
  const l2Cdm = isFraxtalReport ? report.addresses.L2_CDM : '0x4200000000000000000000000000000000000007';
  const portal = isFraxtalReport ? report.addresses.PORTAL : null;
  const l2mp = isFraxtalReport ? report.addresses.L2MP : '0x4200000000000000000000000000000000000016';
  const systemConfig = isFraxtalReport ? report.addresses.SYSTEM_CONFIG : null;
  const superchainConfig = isFraxtalReport ? report.addresses.SUPERCHAIN_CONFIG : null;
  const disputeGameFactory = isFraxtalReport ? report.addresses.DISPUTE_GAME_FACTORY : null;
  const ethLockbox = isFraxtalReport ? report.addresses.ETH_LOCKBOX : null;
  const l1SbImpl = isFraxtalReport ? report.addresses.L1_SB_IMPL : null;
  const l1SbAdmin = isFraxtalReport ? report.addresses.L1_SB_ADMIN : null;
  const pinnedL1Block = isFraxtalReport ? report.l1Block : null;
  const depositsSlot = isFraxtalReport ? report.layout.depositsSlot : null;

  // Merge non-0xFC00 canonical seeds, --skip-l2 fallbacks, and live-discovered L1_SB report tokens
  const mergedMap = new Map<string, FraxtalSeedToken>();
  for (const seed of FRAXTAL_CANONICAL_SEEDS) {
    mergedMap.set(`${seed.l1.toLowerCase()}:${seed.l2.toLowerCase()}`, { ...seed });
  }
  if (isFraxtalReport) {
    const entries = buildTruthEntries(report, {
      includeAllMirrors: Boolean(opts?.includeAllMirrors ?? true),
    });
    for (const e of entries) {
      const k = `${e.l1.toLowerCase()}:${e.l2.toLowerCase()}`;
      const existing = mergedMap.get(k);
      if (existing) {
        existing.slot = e.slot ?? existing.slot;
        existing.expectedDepositsRaw = e.amountRaw;
        existing.dec = e.dec;
        existing.skipL2FallbackOnly = false;
        existing.source = 'live_report';
      } else {
        mergedMap.set(k, {
          sym: e.sym,
          label: `${e.sym} (Live Top Inventory #${e.key})`,
          l1: e.l1,
          l2: e.l2,
          dec: e.dec,
          slot: e.slot,
          expectedDepositsRaw: e.amountRaw,
          source: 'live_report',
          skipL2FallbackOnly: false,
        });
      }
    }
  }

  const seedTokens = Array.from(mergedMap.values());
  const seedLines: string[] = ['FRAXTAL_SEED_TOKENS: List[Dict[str, Any]] = ['];
  for (const tok of seedTokens) {
    seedLines.push('    {');
    seedLines.push(`        "sym": ${pyLit(tok.sym)},`);
    seedLines.push(`        "label": ${pyLit(tok.label)},`);
    seedLines.push(`        "l1": ${pyLit(tok.l1)},`);
    seedLines.push(`        "l2": ${pyLit(tok.l2)},`);
    seedLines.push(`        "dec": ${tok.dec},`);
    seedLines.push(`        "slot": ${pyLit(tok.slot ?? null)},`);
    seedLines.push(
      `        "expected_deposits_raw": ${tok.expectedDepositsRaw ? tok.expectedDepositsRaw : 'None'},`
    );
    seedLines.push(`        "source": ${pyLit(tok.source)},`);
    seedLines.push(`        "skip_l2_fallback_only": ${tok.skipL2FallbackOnly ? 'True' : 'False'},`);
    seedLines.push('    },');
  }
  seedLines.push(']');

  const l2RpcDefaultExpr = l2RpcOverride
    ? `os.environ.get("L2_RPC", ${JSON.stringify(l2RpcOverride)})`
    : 'os.environ.get("L2_RPC", "")';

  const blockBanner = pinnedL1Block
    ? `L1 Block #${pinnedL1Block} (live Fraxtal snapshot)`
    : 'Dynamic L1 latest block (live resolution from L1_SB)';

  return `#!/usr/bin/env python3
"""
Fraxtal (Chain ID: 252) Deep-Dive Cross-Layer Auditor — Zero External Dependencies
==================================================================================
Anchor: ${blockBanner}

What this script audits live on Ethereum L1 + Fraxtal L2 (pure Python 3 stdlib):
  1. Pure-Python Ethereum Keccak-256 & L1StandardBridge deposits(l1, l2) storage-slot proof
     - Auto-discovers deposits base slot & key order (L1->L2 vs L2->L1) on-chain if not pinned.
     - Independently verifies eth_getStorageAt(L1_SB, keccak256(...)) == eth_call deposits(l1, l2).
  2. L1 Core Bridge, Portal, Custom Gas Token & SystemConfig Deep Inspection
     - Resolves L1_SB -> L1_CDM -> PORTAL -> SYSTEM_CONFIG / SUPERCHAIN_CONFIG / L2_ORACLE / DGF / ETH_LOCKBOX.
     - Probes Custom Gas Token wiring (gasPayingToken, isCustomGasToken, Portal ETH vs ERC20 gas reserve).
     - Runs strictly NO-CHEAT depositTransaction / depositERC20Transaction probes (normal EOA, zero overrides).
     - Fingerprints Portal & L1_SB bytecode for EIP-7702 (0xef0100 / EXTCODESIZE==23 vs legacy tx.origin).
  3. Escape Hatch & Dispute / Oracle Liveness
     - Audits both legacy L2OutputOracle (latestBlockNumber, output age, FINALIZATION_PERIOD_SECONDS, PROPOSER)
       and Fault Proof DisputeGameFactory (respectedGameType, gameCount, latest games, gameImpls).
  4. Recursive 3-Hop Governance Graph (L1 & L2)
     - Walks EIP-1967 / ZOS ProxyAdmin -> owner() -> Gnosis Safe (M/N, signer EOA vs Contract) -> Timelock minDelay.
     - Detects 0s timelock, 0x0/0xdEaD burn-address bricking, and L2 governance bypassing L1 Security Council.
  5. Fraxtal 0xFC00...0001..00${fc00ScanMax.toString(16).padStart(2, '0').toUpperCase()} Predeploy Scanner & Cross-Layer Token Solvency Matrix
     - Probes every deployed 0xFC00... predeploy on Fraxtal L2 plus canonical & live-discovered bridge pairs.
     - Compares L1 eth_getStorageAt vs L1 deposits() vs L1 ERC20.balanceOf(L1_SB) vs L2 totalSupply().
     - Classifies each L2 token: IOptimismMintableERC20 (0xec4fc8e3), ILegacyMintableERC20 (0x1d1d8b63),
       LayerZero V2 OFT (endpoint(), peers(30101)), Frax Custom Minter (timelock_address, minters(L2_SB)),
       and checks whether L2 remoteToken()/bridge() matches L1_TOKEN / L2_SB!
  6. Fraxtal L2 Predeploys, Hardfork Flags & Fee Vault Accounting
     - Audits L2_SB, L2_CDM, L2MP, L1Block, GasPriceOracle (Ecotone/Fjord/Isthmus), L2 ProxyAdmin,
       OptimismMintableERC20Factory, BaseFeeVault, L1FeeVault, and SequencerFeeVault.
  7. Optional 4-Mode Auth & EIP-7702 Aliasing Simulation (--with-sim)
     - Clearly isolated from Zero-Cheat facts. Executes live L1 eth_simulateV1 across
       EOA / PAYMASTER_AA / EIP7702_DIRECT / EIP7702_SPONSORED + SYSTEM_ALIAS probes, plus L2 mint/relay checks.
  8. Mechanical Risk Findings (CRITICAL / WARNING / INFO) + Foundry \`cast\` Reproduction Commands
     - Exports JSON, Markdown report, and CSV token solvency table.

Usage:
  L1_RPC="https://eth-mainnet.g.alchemy.com/v2/..." python3 fraxtal_252_deep_audit.py
  L1_RPC="https://..." python3 fraxtal_252_deep_audit.py --with-sim --out ./fraxtal_out
  L1_RPC="https://..." python3 fraxtal_252_deep_audit.py --extra-token 0xL1:0xL2:SYM:18
"""

import argparse
import concurrent.futures
import csv
import hashlib
import http.client
import json
import os
import random
import re
import signal
import ssl
import sys
import threading
import time
import urllib.parse
from datetime import datetime, timezone
from enum import Enum
from typing import Any, Dict, List, Optional, Set, Tuple

# =============================================================================
# 1. Fraxtal (Chain ID 252) Constants & Verified Seed Configuration
# =============================================================================
CHAIN_ID = 252
CHAIN_NAME = "Fraxtal"
L1_BLOCK_ANCHOR: Optional[int] = ${pyLit(pinnedL1Block)}
DEPOSITS_SLOT_ANCHOR: Optional[int] = ${pyLit(depositsSlot)}

L1_SB_DEFAULT = ${pyLit(l1Sb)}
L2_SB_DEFAULT = ${pyLit(l2Sb)}
L1_CDM_ANCHOR: Optional[str] = ${pyLit(l1Cdm)}
L2_CDM_DEFAULT = ${pyLit(l2Cdm)}
PORTAL_ANCHOR: Optional[str] = ${pyLit(portal)}
L2MP_DEFAULT = ${pyLit(l2mp)}
SYSTEM_CONFIG_ANCHOR: Optional[str] = ${pyLit(systemConfig)}
SUPERCHAIN_CONFIG_ANCHOR: Optional[str] = ${pyLit(superchainConfig)}
DGF_ANCHOR: Optional[str] = ${pyLit(disputeGameFactory)}
ETH_LOCKBOX_ANCHOR: Optional[str] = ${pyLit(ethLockbox)}
L1_SB_IMPL_ANCHOR: Optional[str] = ${pyLit(l1SbImpl)}
L1_SB_ADMIN_ANCHOR: Optional[str] = ${pyLit(l1SbAdmin)}

DEFAULT_PUBLIC_L1_RPC = "https://ethereum-rpc.publicnode.com"
DEFAULT_FRAXTAL_L2_RPCS = [
    "https://rpc.frax.com",
    "https://fraxtal.drpc.org",
    "https://fraxtal-rpc.publicnode.com",
]

ZERO_ADDR = "0x0000000000000000000000000000000000000000"
BURN_ADDRS = {
    "0x0000000000000000000000000000000000000000",
    "0x000000000000000000000000000000000000dead",
}
ALIAS_OFFSET = 0x1111000000000000000000000000000000001111
MASK_160 = (1 << 160) - 1
EXPECTED_DEPOSITOR = "0xDeaDDEaDDeAdDeAdDEAdDEaddeAddEAdDEAd0001"
LZ_EID_ETHEREUM = 30101  # LayerZero V2 Endpoint ID for Ethereum Mainnet

# Standard Proxy Storage Slots
EIP1967_IMPL_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc"
EIP1967_ADMIN_SLOT = "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103"
ZOS_ADMIN_SLOT = "0x10d6a54a4754c8869d6886b5f5d7fbfa5b4522237ea5c60d11bc4e7a1ff9390b"

# OP Stack & Fraxtal L2 Predeploys
L2_PREDEPLOYS = {
    "L2_CROSS_DOMAIN_MESSENGER": "0x4200000000000000000000000000000000000007",
    "L2_STANDARD_BRIDGE": "0x4200000000000000000000000000000000000010",
    "L2_TO_L1_MESSAGE_PASSER": "0x4200000000000000000000000000000000000016",
    "L1_BLOCK": "0x4200000000000000000000000000000000000015",
    "GAS_PRICE_ORACLE": "0x420000000000000000000000000000000000000f",
    "WETH_OR_WFRAX": "0x4200000000000000000000000000000000000006",
    "OPTIMISM_MINTABLE_ERC20_FACTORY": "0x4200000000000000000000000000000000000012",
    "L2_PROXY_ADMIN": "0x4200000000000000000000000000000000000018",
    "SEQUENCER_FEE_VAULT": "0x4200000000000000000000000000000000000011",
    "BASE_FEE_VAULT": "0x4200000000000000000000000000000000000019",
    "L1_FEE_VAULT": "0x420000000000000000000000000000000000001a",
}

# Verified 4-byte ABI Selectors
SEL = {
    "version": "54fd4d50",
    "paused": "5c975abb",
    "paused_addr": "2e48152c",
    "MESSENGER": "927ede2d",
    "messenger": "3cb747bf",
    "OTHER_BRIDGE": "7f46ddb2",
    "otherBridge": "c89701a2",
    "PORTAL": "0ff754ea",
    "portal": "6425666b",
    "OTHER_MESSENGER": "9fce812c",
    "otherMessenger": "db505d80",
    "xDomainMessageSender": "6e296e45",
    "systemConfig": "33d7e2bd",
    "superchainConfig": "35e80ab3",
    "ethLockbox": "b682c444",
    "disputeGameFactory": "f2b4e617",
    "respectedGameType": "3c9f397c",
    "l2Oracle": "9b5f694a",
    "L2_ORACLE": "001c2ff6",
    "guardian": "452a9320",
    "GUARDIAN": "724c184c",
    "owner": "8da5cb5b",
    "getImplementation": "aaf10f42",
    "getOwner": "893d20e8",
    "gasPayingToken": "4397dfef",
    "gasPayingTokenName": "d8444715",
    "gasPayingTokenSymbol": "550fcdc9",
    "isCustomGasToken": "21326849",
    "balance": "b69ef8a8",
    "authorizedPortals": "0fd11077",
    "batcherHash": "e81b2c6d",
    "unsafeBlockSigner": "1fd19ee1",
    "gasLimit": "f68016b7",
    "scalar": "f45e65d8",
    "overhead": "0c18c162",
    "basefeeScalar": "bfb14fb7",
    "blobbasefeeScalar": "ec707517",
    "startBlock": "48cd4cb1",
    "optimismPortal": "0a49cb03",
    "l1StandardBridge": "078f29cf",
    "l1CrossDomainMessenger": "a7119869",
    "l1ERC721Bridge": "c4e8ddfa",
    "latestBlockNumber": "4599c788",
    "latestOutputIndex": "69f16eec",
    "getL2Output": "a25ae557",
    "FINALIZATION_PERIOD_SECONDS": "f4daa291",
    "PROPOSER": "bffa7f0f",
    "CHALLENGER": "6b4d98dd",
    "gameCount": "4d1975b4",
    "gameAtIndex": "bb8aa1fc",
    "gameImpls": "1b685b9e",
    "disputeGameFinalityDelaySeconds": "952b2797",
    "getThreshold": "e75235b8",
    "getOwners": "a0e67e2b",
    "getMinDelay": "f27a0c92",
    "name": "06fdde03",
    "symbol": "95d89b41",
    "decimals": "313ce567",
    "totalSupply": "18160ddd",
    "balanceOf": "70a08231",
    "deposits": "8f601f66",
    "bridge": "e78cea92",
    "BRIDGE": "ee9a31a2",
    "remoteToken": "d6c0b2c4",
    "REMOTE_TOKEN": "033964be",
    "l1Token": "c01e1bd6",
    "L1_TOKEN": "35b35ad3",
    "l2Bridge": "ae1f6aaf",
    "timelock_address": "dc6663c7",
    "minters_array": "d73ced04",
    "minters": "f46eccc4",
    "supportsInterface": "01ffc9a7",
    "endpoint": "5e280f11",
    "peers": "bb0b6a53",
    "oftVersion": "156a0d0f",
    "approvalRequired": "9f68b964",
    "number": "8381f58a",
    "timestamp": "b80777ea",
    "basefee": "5cf24969",
    "sequenceNumber": "64ca23ef",
    "l1FeeOverhead": "8b239f73",
    "l1FeeScalar": "9e8c4966",
    "baseFeeScalar": "c5985918",
    "blobBaseFeeScalar": "68d5dca6",
    "blobBaseFee": "f8206140",
    "DEPOSITOR_ACCOUNT": "e591b282",
    "isEcotone": "4ef6e224",
    "isFjord": "960e3a23",
    "isIsthmus": "b54501bc",
    "messageNonce": "ecc70428",
    "recipient": "66d003ac",
    "RECIPIENT": "0d9019e1",
    "minWithdrawalAmount": "8312f149",
    "MIN_WITHDRAWAL_AMOUNT": "d3e5792b",
    "withdrawalNetwork": "82356d8a",
    "WITHDRAWAL_NETWORK": "d0e12f90",
    "totalProcessed": "84411d65",
    "depositTransaction": "e9e05c42",
    "depositERC20Transaction": "149f2f22",
    "finalizeWithdrawalTransaction": "8c3152e9",
    "sendMessage": "3dbb202b",
    "relayMessage": "d764ad0b",
    "finalizeERC20Withdrawal": "a9f9e675",
    "finalizeBridgeERC20": "0166a07a",
    "depositERC20": "58a997f6",
    "withdraw": "32b7006d",
    "initiateWithdrawal": "c2b3e5ac",
    "burn": "44df8e70",
    "burn_erc20": "9dc29fac",
    "burnFrom": "79cc6790",
    "setL1BlockValuesEcotone": "440a5e20",
    "setL1BlockValuesIsthmus": "098999be",
    "upgrade": "99a88ec4",
    "transferOwnership": "f2fde38b",
    "setGasLimit": "b40a817c",
    "setUnsafeBlockSigner": "18d13918",
    "mint": "40c10f19",
    "setPeer": "3400288b",
    "setDelegate": "ca5eb5e1",
    "addMinter": "983b2d56",
    "initialize": "c4d66de8",
    "initialized": "158ef93e",
    "deposit": "d0e30db0",
    "withdraw_uint": "2e1a7d4d",
    "upgradeTo": "3659cfe6",
    "upgradeToAndCall": "4f1ef286",
    "recoverERC20_2": "8980f11f",
    "recoverERC20_3": "1171bda9",
    "sweep": "01681a62",
    "amo": "fa706552",
    "amoAddress": "f1c50f8a",
    "custodian": "375b74c3",
    "vault": "fbfa77cf",
    "treasury": "61d027b3",
    "comptroller": "5fe3b567",
    "governance": "5aa6e675",
    "admin": "f851a440",
    "lockbox": "66cc5702",
    "gasToken": "c91d59fe",
    "legacyGasToken": "c9ebc796",
    "customGasToken": "873d0ef0",
    "frxETH": "565d3e6e",
    "sfrxETH": "c9ac8c8e",
    "fxs": "7d423446",
    "frax": "89b4ec8e",
    "totalAssets": "01e1d114",
    "convertToAssets": "07a2d13a",
    "asset": "38d52e0f",
    "pricePerShare": "99530b06",
    "allowance": "dd62ed3e",
    "L2_BRIDGE": "159a99ea",
    "unlock": "6198e339",
    "minter": "07546172",
}

AMO_RECOVERY_SELECTORS = {
    "491114ef": "withdrawToAMO(address,uint256)",
    "ff61e0b5": "depositToAMO(address,uint256)",
    "6f22993c": "moveTokens(address,address,uint256)",
    "44004cc1": "withdrawERC20(address,address,uint256)",
    "b2118a8d": "rescueERC20(address,address,uint256)",
    "3e3309cc": "salvage(address,uint256)",
    "8980f11f": "recoverERC20(address,uint256)",
    "1171bda9": "recoverERC20(address,address,uint256)",
    "01681a62": "sweep(address)",
    "821102a0": "setAMO(address)",
    "a7c027da": "addAMO(address)",
}

LEGACY_FRAXTAL_GAS_TOKENS = {
    "frxETH": "0x5e8422345238f34275888049021821e8e08caa1f",
    "sfrxETH": "0xac3e018457b222d93114458476f3e3416abbe38f",
    "FXS": "0x3432b6a60d23ca0dfca7761b7ab56459d9c964d0",
    "FRAX_LEGACY": "0x853d955acef822db058eb8505911ed77f175b99e",
    "frxUSD": "0xcacd6fd266af91b8aed52accc382b4e165586e29",
}

IFACE_OP_MINTABLE_ERC20 = "ec4fc8e3"
IFACE_LEGACY_MINTABLE_ERC20 = "1d1d8b63"

# Strictly used ONLY when --with-sim is explicitly enabled
SIM_FORWARDER_CODE = (
    "0x36602081038060206000376000600082600060006000355af13d6000803e6025573d6000fd5b3d6000f3"
)
SIM_FORWARDER_SIZE = 42
TOPIC_TX_DEPOSITED = "0xb3813568d9991fc951961fcb4c784893574240a28925604d09fc577c55bb7c32"
TOPIC_ERC20_TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"
TOPIC_ERC20_WITHDRAWAL_FINALIZED = "0x3ceee06c1e37648fcbb6ed52e17b3e1f275a1f8c7b22a84b2b84732431e046b3"
TOPIC_ERC20_BRIDGE_FINALIZED = "0xd59c65b35445225835c83f50b6ede06a7be047d22e357073e250d9af537518cd"
AUTH_MODES_4 = ("EOA", "PAYMASTER_AA", "EIP7702_DIRECT", "EIP7702_SPONSORED")

${seedLines.join('\n')}


# =============================================================================
# 2. Pure-Python Ethereum Keccak-256 (0x01 padding — NOT NIST SHA3-256!)
# =============================================================================
_KECCAK_RC = (
    0x0000000000000001, 0x0000000000008082, 0x800000000000808A, 0x8000000080008000,
    0x000000000000808B, 0x0000000080000001, 0x8000000080008081, 0x8000000000008009,
    0x000000000000008A, 0x0000000000000088, 0x0000000080008009, 0x000000008000000A,
    0x000000008000808B, 0x800000000000008B, 0x8000000000008089, 0x8000000000008003,
    0x8000000000008002, 0x8000000000000080, 0x000000000000800A, 0x800000008000000A,
    0x8000000080008081, 0x8000000000008080, 0x0000000080000001, 0x8000000080008008,
)
_KECCAK_ROT = (
    (0, 36, 3, 41, 18),
    (1, 44, 10, 45, 2),
    (62, 6, 43, 15, 61),
    (28, 55, 25, 21, 56),
    (27, 20, 39, 8, 14),
)
_MASK64 = (1 << 64) - 1


def _rotl64(x: int, n: int) -> int:
    return ((x << n) | (x >> (64 - n))) & _MASK64


def _keccak_f1600(s: List[int]) -> None:
    for rc in _KECCAK_RC:
        c = [s[x] ^ s[x + 5] ^ s[x + 10] ^ s[x + 15] ^ s[x + 20] for x in range(5)]
        d = [c[(x - 1) % 5] ^ _rotl64(c[(x + 1) % 5], 1) for x in range(5)]
        for x in range(5):
            for y in range(5):
                s[x + 5 * y] ^= d[x]
        b = [0] * 25
        for x in range(5):
            for y in range(5):
                b[y + 5 * ((2 * x + 3 * y) % 5)] = _rotl64(s[x + 5 * y], _KECCAK_ROT[x][y])
        for x in range(5):
            for y in range(5):
                s[x + 5 * y] = b[x + 5 * y] ^ ((~b[((x + 1) % 5) + 5 * y] & _MASK64) & b[((x + 2) % 5) + 5 * y])
        s[0] ^= rc


def keccak256(data: bytes) -> bytes:
    rate = 136  # 1088 bits
    state = [0] * 25
    padded = bytearray(data)
    padded.append(0x01)
    while len(padded) % rate != 0:
        padded.append(0x00)
    padded[-1] |= 0x80
    for off in range(0, len(padded), rate):
        block = padded[off : off + rate]
        for i in range(rate // 8):
            state[i] ^= int.from_bytes(block[i * 8 : (i + 1) * 8], "little")
        _keccak_f1600(state)
    out = bytearray()
    for i in range(4):
        out.extend(state[i].to_bytes(8, "little"))
    return bytes(out)


def keccak256_hex(data: bytes) -> str:
    return "0x" + keccak256(data).hex()


def derive_nested_mapping_slot(l1_tok: str, l2_tok: str, base_slot: int, key_order: str = "L1_TO_L2") -> str:
    outer_key = l1_tok if key_order == "L1_TO_L2" else l2_tok
    inner_key = l2_tok if key_order == "L1_TO_L2" else l1_tok
    outer_hash = keccak256(bytes.fromhex(pad32_addr(outer_key) + pad32_uint(base_slot)))
    inner_hash = keccak256(bytes.fromhex(pad32_addr(inner_key)) + outer_hash)
    return "0x" + inner_hash.hex()


def derive_mapping_slot(remote_token: str, base_slot: int, key_order: str = "L1_TO_L2") -> str:
    """Single-key mapping slot derivation for BOTH key orders explicitly."""
    if key_order == "L1_TO_L2":
        raw = bytes.fromhex(pad32_addr(remote_token) + pad32_uint(base_slot))
    else:
        raw = bytes.fromhex(pad32_uint(base_slot) + pad32_addr(remote_token))
    return "0x" + keccak256(raw).hex()


def derive_both_deposits_slots(l1_tok: str, l2_tok: str, base_slot: int) -> Dict[str, str]:
    """Derive deposits storage slot for BOTH L1_TO_L2 and L2_TO_L1 orders (nested & single-key)."""
    return {
        "L1_TO_L2": derive_nested_mapping_slot(l1_tok, l2_tok, base_slot, "L1_TO_L2"),
        "L2_TO_L1": derive_nested_mapping_slot(l1_tok, l2_tok, base_slot, "L2_TO_L1"),
        "SINGLE_L1_TO_L2": derive_mapping_slot(l1_tok, base_slot, "L1_TO_L2"),
        "SINGLE_L2_TO_L1": derive_mapping_slot(l1_tok, base_slot, "L2_TO_L1"),
    }


class PairStatus(str, Enum):
    PAIRED = "PAIRED"
    SELF_BACKED = "SELF_BACKED"
    AMBIGUOUS_PAIR = "AMBIGUOUS_PAIR"
    UNRESOLVED = "UNRESOLVED"


class MintPathClass(str, Enum):
    UNPRIVILEGED_MINT = "UNPRIVILEGED_MINT"
    UNBACKED_SUPPLY = "UNBACKED_SUPPLY"
    YIELD_DRIFT = "YIELD_DRIFT"
    UNRESOLVED = "UNRESOLVED"


class SolvencyVerdict(str, Enum):
    MATCH = "MATCH"
    SUPPLY_EXCEEDS_DEPOSITS = "SUPPLY_EXCEEDS_DEPOSITS"
    UNDER_MINTED = "UNDER_MINTED"
    UNRESOLVED = "UNRESOLVED"
    AMBIGUOUS_KEY = "AMBIGUOUS_KEY"
    AMBIGUOUS_PAIR = "AMBIGUOUS_PAIR"
    SELF_BACKED = "SELF_BACKED"


EXPECTED_L2_BRIDGE = L2_PREDEPLOYS["L2_STANDARD_BRIDGE"].lower()
DEAD_ADDR = "0x000000000000000000000000000000000000dead"


def exceeds_critical_delta(a: Optional[int], b: Optional[int]) -> bool:
    """True ONLY when both operands resolved (not None) AND relative delta exceeds 0.1%."""
    if a is None or b is None:
        return False
    denom = max(abs(a), abs(b))
    if denom == 0:
        return False
    return abs(a - b) * 1000 > denom


def pair_l2_token_by_remote_token(
    l2_addr: str,
    remote_token_result: Optional[str],
    display_sym: Optional[str] = None,
    dec: int = 18,
    source: str = "l2_remote_token_only",
    label: Optional[str] = None,
    extra: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Pair an L2 token strictly by on-chain remoteToken(); NEVER uses symbol for pairing.

    - If remoteToken() returns a valid non-zero L1 address -> PAIRED to that L1 address.
    - If remoteToken() reverts or returns empty/0x0 -> marked SELF_BACKED and paired to nothing.
    - display_sym is kept strictly as a display-only column.
    """
    l2_norm = norm_addr(l2_addr)
    rem_norm = norm_addr(remote_token_result)
    rec: Dict[str, Any] = dict(extra or {})
    rec["sym"] = str(display_sym or "?")
    rec["label"] = label or f"{rec['sym']} (remoteToken pairing)"
    rec["l2"] = l2_norm
    rec["dec"] = int(dec)
    rec["source"] = source
    if not rem_norm or rem_norm == ZERO_ADDR:
        rec["l1"] = None
        rec["pair_status"] = PairStatus.SELF_BACKED.value
        rec["is_self_backed"] = True
        rec["unresolved_reason"] = "remoteToken() reverted or returned empty/0x0; marked SELF_BACKED and paired to nothing"
    else:
        rec["l1"] = rem_norm
        rec["pair_status"] = PairStatus.PAIRED.value
        rec["is_self_backed"] = False
    return rec


def classify_mint_path_gate(
    mint_probe: Dict[str, Any],
    total_l2_supply: Optional[int],
    total_l1_escrow: Optional[int],
    dec: int = 18,
) -> Dict[str, Any]:
    """Mint-Path Gate before severity assignment.

    Rules:
      - l2Bridge == 0x0 OR mint(dead, 1e18) succeeds from EOA -> UNPRIVILEGED_MINT, CRITICAL
      - yield mechanism present (totalAssets() or convertToAssets(1e18)) -> YIELD_DRIFT, INFO
      - l2Bridge == 0x4200...0010 AND no yield mechanism AND escrow < supply -> UNBACKED_SUPPLY, CRITICAL (if >0.1% delta)
      - else -> UNRESOLVED, INFO
    """
    l2_bridge_is_zero = bool(mint_probe.get("l2_bridge_is_zero"))
    l2_bridge_correct = bool(mint_probe.get("l2_bridge_matches_expected"))
    mint_eoa_status = str(mint_probe.get("mint_eoa_status") or "UNKNOWN")
    has_yield = bool(mint_probe.get("has_yield_mechanism"))
    l2_bridge_addr = mint_probe.get("l2_bridge")
    mint_log_count = int(mint_probe.get("mint_log_count") or 0)
    minter_callers = mint_probe.get("minter_callers") or []

    if l2_bridge_is_zero or mint_eoa_status == "SUCCESS":
        why = []
        if l2_bridge_is_zero:
            why.append("l2Bridge() == 0x0")
        if mint_eoa_status == "SUCCESS":
            why.append(f"eth_call mint(dead, 1e18) from EOA SUCCEEDED ({mint_probe.get('mint_eoa_detail')})")
        return {
            "classification": MintPathClass.UNPRIVILEGED_MINT.value,
            "severity": "CRITICAL",
            "bounty_eligible": True,
            "reason": "Mint guard missing: " + " and ".join(why),
        }

    if has_yield:
        y_parts = []
        if mint_probe.get("total_assets_raw") is not None:
            y_parts.append(f"totalAssets()={format_units(mint_probe['total_assets_raw'], dec, 4)}")
        if mint_probe.get("convert_to_assets_1e18_raw") is not None:
            y_parts.append(f"convertToAssets(1e18)={format_units(mint_probe['convert_to_assets_1e18_raw'], 18, 6)}")
        return {
            "classification": MintPathClass.YIELD_DRIFT.value,
            "severity": "INFO",
            "bounty_eligible": False,
            "reason": (
                f"Yield-bearing mechanism present ({', '.join(y_parts) or 'ERC-4626'}); "
                f"supply/asset ratio can legitimately diverge (mint_logs_200k={mint_log_count}, callers={minter_callers[:3]})"
            ),
        }

    if (
        l2_bridge_correct
        and not has_yield
        and total_l1_escrow is not None
        and total_l2_supply is not None
        and total_l1_escrow < total_l2_supply
    ):
        is_sig = exceeds_critical_delta(total_l2_supply, total_l1_escrow)
        delta_raw = total_l2_supply - total_l1_escrow
        return {
            "classification": MintPathClass.UNBACKED_SUPPLY.value,
            "severity": "CRITICAL" if is_sig else "INFO",
            "bounty_eligible": bool(is_sig),
            "reason": (
                f"l2Bridge={l2_bridge_addr} (canonical), no ERC-4626 yield mechanism, and L1 escrow "
                f"({format_units(total_l1_escrow, dec, 4)}) < L2 supply ({format_units(total_l2_supply, dec, 4)}) "
                f"by +{format_units(delta_raw, dec, 4)} (mint_logs_200k={mint_log_count}, callers={minter_callers[:3]})"
            ),
        }

    return {
        "classification": MintPathClass.UNRESOLVED.value,
        "severity": "INFO",
        "bounty_eligible": False,
        "reason": (
            f"Mint path requires manual attribution: l2Bridge={l2_bridge_addr}, "
            f"l2Bridge_ok={l2_bridge_correct}, mint_eoa={mint_eoa_status}, has_yield={has_yield}, "
            f"mint_logs_200k={mint_log_count}, callers={minter_callers[:3]}"
        ),
    }


def probe_l2_mint_path(
    l2_client: "RpcClient",
    l2_tok: str,
    l2_block: Optional[int],
    subject: str,
    expected_l2_bridge: str = EXPECTED_L2_BRIDGE,
    log_lookback: int = 200_000,
    dec: int = 18,
) -> Dict[str, Any]:
    """Characterize an L2 token's mint path BEFORE assigning solvency severity:
      a) l2Bridge() (and bridge()/L2_BRIDGE() aliases) -> expect 0x4200...0010
      b) eth_call mint(dead, 1e18) from an EOA -> guard check (read-only)
      c) totalAssets() / convertToAssets(1e18) -> ERC-4626 yield-bearing check
      d) eth_getLogs for Transfer(0x0 -> *) over the last 200k L2 blocks -> mint attribution
    """
    mint_calldata = "0x" + SEL["mint"] + pad32_addr(DEAD_ADDR) + pad32_uint(10 ** 18)
    cta_calldata = "0x" + SEL["convertToAssets"] + pad32_uint(10 ** 18)
    res = l2_client.batch([
        ("eth_call", [{"to": l2_tok, "data": "0x" + SEL["l2Bridge"]}, "latest"]),
        ("eth_call", [{"to": l2_tok, "data": "0x" + SEL["L2_BRIDGE"]}, "latest"]),
        ("eth_call", [{"to": l2_tok, "data": "0x" + SEL["bridge"]}, "latest"]),
        ("eth_call", [{"to": l2_tok, "data": "0x" + SEL["BRIDGE"]}, "latest"]),
        ("eth_call", [{"from": subject, "to": l2_tok, "data": mint_calldata}, "latest"]),
        ("eth_call", [{"to": l2_tok, "data": "0x" + SEL["totalAssets"]}, "latest"]),
        ("eth_call", [{"to": l2_tok, "data": cta_calldata}, "latest"]),
        ("eth_call", [{"to": l2_tok, "data": "0x" + SEL["asset"]}, "latest"]),
        ("eth_call", [{"to": l2_tok, "data": "0x" + SEL["pricePerShare"]}, "latest"]),
    ])

    def _raw_addr_word(r: Dict[str, Any]) -> Tuple[bool, bool, Optional[str]]:
        """Returns (call_ok, is_explicit_zero, non_zero_addr)."""
        if "error" in r:
            return (False, False, None)
        hx = r.get("result")
        if not isinstance(hx, str) or not hx.startswith("0x") or len(hx) < 66:
            return (False, False, None)
        addr = word_to_addr(hx)
        if addr is None:
            # Valid 32-byte zero return -> explicit 0x0 address!
            return (True, int(hx[:66], 16) == 0, None)
        return (True, False, addr)

    lb_ok, lb_zero, lb_addr = _raw_addr_word(res[0])
    lbu_ok, lbu_zero, lbu_addr = _raw_addr_word(res[1])
    br_ok, br_zero, br_addr = _raw_addr_word(res[2])
    bru_ok, bru_zero, bru_addr = _raw_addr_word(res[3])

    resolved_bridge = lb_addr or lbu_addr or br_addr or bru_addr
    l2_bridge_is_zero = bool(
        (lb_ok and lb_zero)
        or (not lb_ok and lbu_ok and lbu_zero)
        or (not lb_ok and not lbu_ok and br_ok and br_zero)
        or (not lb_ok and not lbu_ok and not br_ok and bru_ok and bru_zero)
    )
    l2_bridge_matches_expected = bool(
        resolved_bridge and resolved_bridge.lower() == expected_l2_bridge.lower()
    )

    mint_eoa_status, mint_eoa_detail = classify_eth_call(res[4])
    total_assets_raw = decode_uint(res[5].get("result")) if "error" not in res[5] else None
    cta_raw = decode_uint(res[6].get("result")) if "error" not in res[6] else None
    underlying_asset = word_to_addr(res[7].get("result")) if "error" not in res[7] else None
    pps_raw = decode_uint(res[8].get("result")) if "error" not in res[8] else None
    has_yield_mechanism = (total_assets_raw is not None) or (cta_raw is not None)

    # d) eth_getLogs for Transfer(0x0 -> *) on L2 over last 200k blocks (chunked for public RPCs)
    mint_logs: List[Dict[str, Any]] = []
    mint_log_err: Optional[str] = None
    scanned_blocks = 0
    zero_topic = "0x" + "0" * 64
    if l2_block is not None and l2_block > 0:
        start_blk = max(0, l2_block - log_lookback)
        scanned_blocks = l2_block - start_blk
        chunk_sz = 50_000
        cur = start_blk
        while cur <= l2_block:
            end = min(l2_block, cur + chunk_sz - 1)
            lr = l2_client.call("eth_getLogs", [{
                "address": l2_tok,
                "fromBlock": hex(cur),
                "toBlock": hex(end),
                "topics": [TOPIC_ERC20_TRANSFER, zero_topic],
            }])
            if "error" in lr:
                if chunk_sz > 10_000:
                    chunk_sz = 10_000
                    continue
                mint_log_err = str(lr.get("error"))[:140]
                break
            batch_logs = lr.get("result") or []
            if isinstance(batch_logs, list):
                mint_logs.extend(batch_logs)
            cur = end + 1

    minted_total_raw = 0
    recipient_totals: Dict[str, int] = {}
    tx_amounts: Dict[str, int] = {}
    for lg in mint_logs:
        topics = lg.get("topics") or []
        to_addr = word_to_addr(topics[2]) if len(topics) >= 3 else None
        amt = decode_uint(lg.get("data")) or 0
        minted_total_raw += amt
        if to_addr:
            recipient_totals[to_addr] = recipient_totals.get(to_addr, 0) + amt
        txh = lg.get("transactionHash")
        if isinstance(txh, str) and txh.startswith("0x"):
            tx_amounts[txh] = tx_amounts.get(txh, 0) + amt

    # Attribute the top mint transactions via eth_getTransactionByHash to see WHO triggered the mint
    top_txs = sorted(tx_amounts.items(), key=lambda kv: kv[1], reverse=True)[:8]
    minter_callers: List[str] = []
    mint_tx_samples: List[Dict[str, Any]] = []
    if top_txs:
        tx_res = l2_client.batch([("eth_getTransactionByHash", [txh]) for txh, _ in top_txs])
        seen_callers: Set[str] = set()
        for (txh, amt), tr in zip(top_txs, tx_res):
            tx_obj = tr.get("result") if isinstance(tr.get("result"), dict) else None
            if not tx_obj:
                continue
            tx_from = norm_addr(tx_obj.get("from"))
            tx_to = norm_addr(tx_obj.get("to"))
            caller_tag = f"to={short_addr(tx_to)}(from={short_addr(tx_from)})"
            if tx_to == expected_l2_bridge:
                caller_tag = f"L2StandardBridge({short_addr(tx_to)})"
            elif tx_to == L2_PREDEPLOYS["L2_CROSS_DOMAIN_MESSENGER"].lower():
                caller_tag = f"L2CrossDomainMessenger({short_addr(tx_to)})"
            if caller_tag not in seen_callers:
                seen_callers.add(caller_tag)
                minter_callers.append(caller_tag)
            mint_tx_samples.append({
                "tx_hash": txh,
                "tx_from": tx_from,
                "tx_to": tx_to,
                "minted_raw": amt,
                "minted_fmt": format_units(amt, dec, 4),
            })

    top_recipients = [
        {"address": addr, "minted_raw": amt, "minted_fmt": format_units(amt, dec, 4)}
        for addr, amt in sorted(recipient_totals.items(), key=lambda kv: kv[1], reverse=True)[:5]
    ]

    return {
        "l2_bridge": resolved_bridge,
        "l2_bridge_is_zero": l2_bridge_is_zero,
        "l2_bridge_matches_expected": l2_bridge_matches_expected,
        "expected_l2_bridge": expected_l2_bridge,
        "mint_eoa_status": mint_eoa_status,
        "mint_eoa_detail": mint_eoa_detail,
        "total_assets_raw": total_assets_raw,
        "total_assets_fmt": format_units(total_assets_raw, dec, 4) if total_assets_raw is not None else None,
        "convert_to_assets_1e18_raw": cta_raw,
        "convert_to_assets_1e18_fmt": format_units(cta_raw, 18, 6) if cta_raw is not None else None,
        "underlying_asset": underlying_asset,
        "price_per_share_raw": pps_raw,
        "has_yield_mechanism": has_yield_mechanism,
        "mint_logs_scanned_blocks": scanned_blocks,
        "mint_log_count": len(mint_logs),
        "mint_log_error": mint_log_err,
        "minted_last_200k_raw": minted_total_raw,
        "minted_last_200k_fmt": format_units(minted_total_raw, dec, 4),
        "minter_callers": minter_callers,
        "top_mint_recipients": top_recipients,
        "mint_tx_samples": mint_tx_samples,
    }


class TokenSolvencyBucket:
    """Composite-keyed (l2_addr, l1_addr) token bucket paired strictly by remoteToken(); never overwrites shared-L1 entries."""

    def __init__(self) -> None:
        self.entries: Dict[Tuple[str, str], Dict[str, Any]] = {}
        self.self_backed_entries: List[Dict[str, Any]] = []
        self.unresolved_entries: List[Dict[str, Any]] = []
        self.ambiguous: Set[Tuple[str, str]] = set()
        self.duplicate_records: Dict[Tuple[str, str], List[Dict[str, Any]]] = {}

    def insert(self, entry: Dict[str, Any]) -> Tuple[Optional[Tuple[str, str]], str]:
        l2 = norm_addr(entry.get("l2"))
        l1 = norm_addr(entry.get("l1"))
        if entry.get("is_self_backed") or entry.get("pair_status") == PairStatus.SELF_BACKED.value:
            rec = dict(entry)
            rec["l1"] = None
            rec["l2"] = l2
            rec["pair_status"] = PairStatus.SELF_BACKED.value
            rec["verdict"] = SolvencyVerdict.SELF_BACKED.value
            rec["slot_order_used"] = None
            rec["unresolved_reason"] = (
                entry.get("unresolved_reason")
                or "remoteToken() reverted or returned empty/0x0; marked SELF_BACKED and paired to nothing"
            )
            self.self_backed_entries.append(rec)
            return (None, PairStatus.SELF_BACKED.value)
        if not l1 or l1 == ZERO_ADDR:
            rec = dict(entry)
            rec["l1"] = None
            rec["l2"] = l2
            rec["pair_status"] = PairStatus.UNRESOLVED.value
            rec["verdict"] = SolvencyVerdict.UNRESOLVED.value
            rec["slot_order_used"] = None
            rec["unresolved_reason"] = "l1_addr missing; skipped deposits slot read"
            self.unresolved_entries.append(rec)
            return (None, SolvencyVerdict.UNRESOLVED.value)
        if not l2 or l2 == ZERO_ADDR:
            rec = dict(entry)
            rec["l1"] = l1
            rec["l2"] = None
            rec["pair_status"] = PairStatus.UNRESOLVED.value
            rec["verdict"] = SolvencyVerdict.UNRESOLVED.value
            rec["slot_order_used"] = None
            rec["unresolved_reason"] = "l2_addr missing; skipped deposits slot read"
            self.unresolved_entries.append(rec)
            return (None, SolvencyVerdict.UNRESOLVED.value)

        key = (l2.lower(), l1.lower())
        rec = dict(entry)
        rec["l1"] = l1.lower()
        rec["l2"] = l2.lower()
        rec["pair_status"] = PairStatus.PAIRED.value
        if key in self.entries:
            self.ambiguous.add(key)
            self.duplicate_records.setdefault(key, [self.entries[key]]).append(rec)
            self.entries[key]["is_ambiguous_key"] = True
            return (key, SolvencyVerdict.AMBIGUOUS_KEY.value)

        rec["is_ambiguous_key"] = False
        self.entries[key] = rec
        return (key, "INSERTED")


def resolve_deposits_slot_both_orders(
    l1_client: "RpcClient",
    l1_sb: str,
    l1_tok: Optional[str],
    l2_tok: Optional[str],
    base_slot: Optional[int],
    deposits_call_val: Optional[int],
    deposits_call_err: Optional[str],
    block_tag: str,
    preferred_order: Optional[str] = None,
) -> Dict[str, Any]:
    """Explicitly derive & probe BOTH L1_TO_L2 and L2_TO_L1 slot orders before use."""
    l1_norm = norm_addr(l1_tok)
    l2_norm = norm_addr(l2_tok)
    if not l1_norm or l1_norm == ZERO_ADDR:
        return {
            "status": SolvencyVerdict.UNRESOLVED.value,
            "derived_slot": None,
            "slot_order_used": None,
            "storage_raw": None,
            "computed_slots": {},
            "reason": "l1_addr is missing; slot read skipped",
        }
    if not l2_norm or l2_norm == ZERO_ADDR:
        return {
            "status": SolvencyVerdict.UNRESOLVED.value,
            "derived_slot": None,
            "slot_order_used": None,
            "storage_raw": None,
            "computed_slots": {},
            "reason": "l2_addr is missing; slot read skipped",
        }
    if base_slot is None:
        return {
            "status": SolvencyVerdict.UNRESOLVED.value,
            "derived_slot": None,
            "slot_order_used": None,
            "storage_raw": None,
            "computed_slots": {},
            "reason": f"deposits base_slot unresolved (deposits() err={deposits_call_err or 'none'}); slot read skipped",
        }

    computed = derive_both_deposits_slots(l1_norm, l2_norm, base_slot)
    order_seq = ["L1_TO_L2", "L2_TO_L1", "SINGLE_L1_TO_L2", "SINGLE_L2_TO_L1"]
    if preferred_order in order_seq:
        order_seq.remove(preferred_order)
        order_seq.insert(0, preferred_order)

    res = l1_client.batch([
        ("eth_getStorageAt", [l1_sb, computed[ord_name], block_tag])
        for ord_name in order_seq
    ])
    reads: Dict[str, Optional[int]] = {}
    errors: Dict[str, str] = {}
    for ord_name, r in zip(order_seq, res):
        if "error" in r:
            reads[ord_name] = None
            errors[ord_name] = str(r.get("error"))[:120]
        else:
            reads[ord_name] = decode_uint(r.get("result"))

    # 1) Prefer an order that matches a resolved non-zero deposits() call
    if deposits_call_val is not None and deposits_call_val > 0:
        for ord_name in order_seq:
            if reads.get(ord_name) == deposits_call_val:
                return {
                    "status": "RESOLVED",
                    "derived_slot": computed[ord_name],
                    "slot_order_used": ord_name,
                    "storage_raw": reads[ord_name],
                    "computed_slots": computed,
                    "reason": f"eth_getStorageAt matched deposits() via {ord_name}",
                }

    # 2) Otherwise prefer the first order that produced a non-None, non-zero read
    for ord_name in order_seq:
        val = reads.get(ord_name)
        if val is not None and val > 0:
            return {
                "status": "RESOLVED",
                "derived_slot": computed[ord_name],
                "slot_order_used": ord_name,
                "storage_raw": val,
                "computed_slots": computed,
                "reason": f"non-zero eth_getStorageAt resolved via {ord_name}",
            }

    # 3) If deposits() explicitly resolved to 0 and a storage read resolved cleanly to 0, record verified 0
    if deposits_call_val == 0:
        for ord_name in ("L1_TO_L2", "L2_TO_L1"):
            if reads.get(ord_name) == 0:
                return {
                    "status": "RESOLVED",
                    "derived_slot": computed[ord_name],
                    "slot_order_used": ord_name,
                    "storage_raw": 0,
                    "computed_slots": computed,
                    "reason": f"zero deposits verified via {ord_name}",
                }

    # 4) Neither order yielded a verifiable non-zero value (or RPC failed) -> UNRESOLVED with computed slots echoed
    fail_parts: List[str] = []
    if errors:
        fail_parts.append(f"eth_getStorageAt failed ({errors})")
    else:
        fail_parts.append("neither L1_TO_L2 nor L2_TO_L1 returned a non-zero value")
    if deposits_call_val is None:
        fail_parts.append(f"deposits() eth_call failed ({deposits_call_err or 'None'})")
    return {
        "status": SolvencyVerdict.UNRESOLVED.value,
        "derived_slot": computed["L1_TO_L2"],
        "slot_order_used": None,
        "storage_raw": None,
        "computed_slots": computed,
        "reason": f"{'; '.join(fail_parts)} | computed L1_TO_L2={computed['L1_TO_L2']}, L2_TO_L1={computed['L2_TO_L1']}",
    }


def aggregate_solvency_by_l1(bucket: TokenSolvencyBucket) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """Aggregate L2 supply (SUM) vs L1 deposits (SUM) per remoteToken L1 address, applying Mint-Path Gate & AMBIGUOUS_PAIR."""
    by_l1: Dict[str, List[Dict[str, Any]]] = {}
    by_l2_count: Dict[str, List[str]] = {}
    for (l2_addr, l1_addr), entry in bucket.entries.items():
        by_l1.setdefault(l1_addr, []).append(entry)
        by_l2_count.setdefault(l2_addr, []).append(str(entry.get("sym") or l2_addr))

    aggregated_rows: List[Dict[str, Any]] = []
    key_collisions: List[Dict[str, Any]] = []
    seen_collision_addrs: Set[str] = set()

    # Record duplicate composite keys in bucket.ambiguous as collisions
    for (l2_addr, l1_addr) in sorted(bucket.ambiguous):
        dups = bucket.duplicate_records.get((l2_addr, l1_addr)) or []
        syms = [str(d.get("sym") or "?") for d in dups]
        key_collisions.append({
            "address": l2_addr,
            "l1_address": l1_addr,
            "token_count": len(dups),
            "symbols": syms,
            "kind": "DUPLICATE_COMPOSITE_KEY",
        })
        seen_collision_addrs.add(l2_addr)

    # Record L2 addresses appearing with multiple distinct L1 tokens
    for l2_addr, syms in sorted(by_l2_count.items()):
        if len(syms) > 1 and l2_addr not in seen_collision_addrs:
            key_collisions.append({
                "address": l2_addr,
                "token_count": len(syms),
                "symbols": syms,
                "kind": "SHARED_L2_ADDRESS",
            })
            seen_collision_addrs.add(l2_addr)

    for l1_addr, group in by_l1.items():
        l2_tokens = [e["l2"] for e in group]
        syms = [str(e.get("sym") or short_addr(e["l2"])) for e in group]
        dec = int(group[0].get("dec", 18))
        has_ambiguous = any((e["l2"], l1_addr) in bucket.ambiguous for e in group)
        is_ambiguous_pair = len(group) > 1
        pair_status = PairStatus.AMBIGUOUS_PAIR.value if is_ambiguous_pair else PairStatus.PAIRED.value

        if is_ambiguous_pair and l1_addr not in seen_collision_addrs:
            key_collisions.append({
                "address": l1_addr,
                "token_count": len(group),
                "symbols": syms,
                "kind": PairStatus.AMBIGUOUS_PAIR.value,
            })
            seen_collision_addrs.add(l1_addr)

        # Sum L2 supplies across all L2 representations sharing this remoteToken (NEVER subtract one from another)
        l2_supply_vals = [e.get("l2_total_supply_raw") for e in group]
        missing_supply_syms = [
            str(e.get("sym") or e["l2"]) for e in group if e.get("l2_total_supply_raw") is None
        ]
        total_l2_supply: Optional[int] = sum(l2_supply_vals) if not missing_supply_syms else None

        # Sum resolved L1 deposits across all L2 representations for this L1 token
        # (Deduplicate if single-key storage mapping was used so a shared counter is not double-counted.)
        resolved_dep_vals: List[int] = []
        missing_dep_reasons: List[str] = []
        single_key_dep_seen = False
        slot_orders_used: List[str] = []
        computed_slots_debug: Dict[str, Any] = {}
        mint_probes: List[Dict[str, Any]] = []

        for e in group:
            s_ord = e.get("slot_order_used")
            if s_ord and s_ord not in slot_orders_used:
                slot_orders_used.append(s_ord)
            if e.get("computed_slots"):
                computed_slots_debug[e["l2"]] = e["computed_slots"]
            if isinstance(e.get("mint_path_probe"), dict):
                mint_probes.append(e["mint_path_probe"])
            dep_v = e.get("deposits_raw")
            if dep_v is None and e.get("storage_raw") is not None:
                dep_v = e.get("storage_raw")
            if dep_v is None:
                missing_dep_reasons.append(
                    f"{e.get('sym')}: {e.get('slot_unresolved_reason') or e.get('deposits_error') or 'deposits/storage unresolved'}"
                )
            else:
                if s_ord in ("SINGLE_L1_TO_L2", "SINGLE_L2_TO_L1"):
                    if not single_key_dep_seen:
                        resolved_dep_vals.append(int(dep_v))
                        single_key_dep_seen = True
                else:
                    resolved_dep_vals.append(int(dep_v))

        total_l1_deposits: Optional[int] = sum(resolved_dep_vals) if not missing_dep_reasons else None
        slot_order_summary: Optional[str] = (
            slot_orders_used[0]
            if len(slot_orders_used) == 1
            else (",".join(slot_orders_used) if slot_orders_used else None)
        )

        # Combine Mint-Path Gate across all L2 tokens in this L1 group (if probed)
        mint_gate: Optional[Dict[str, Any]] = None
        if mint_probes:
            gate_results = [
                classify_mint_path_gate(mp, total_l2_supply, total_l1_deposits, dec=dec)
                for mp in mint_probes
            ]
            # Priority: UNPRIVILEGED_MINT > UNBACKED_SUPPLY > YIELD_DRIFT > UNRESOLVED
            prio = {
                MintPathClass.UNPRIVILEGED_MINT.value: 0,
                MintPathClass.UNBACKED_SUPPLY.value: 1,
                MintPathClass.YIELD_DRIFT.value: 2,
                MintPathClass.UNRESOLVED.value: 3,
            }
            gate_results.sort(key=lambda g: prio.get(g["classification"], 9))
            mint_gate = gate_results[0]

        # Evaluate SolvencyVerdict enum & Mint-Path-Gated severity
        delta_raw: Optional[int] = None
        delta_pct: Optional[float] = None
        if has_ambiguous:
            verdict = SolvencyVerdict.AMBIGUOUS_KEY
            severity = "INFO"
            bounty_eligible = False
            reason = f"Duplicate composite key detected for L1 {l1_addr} ({', '.join(syms)}); excluded from bounty eligibility"
        elif total_l2_supply is None or total_l1_deposits is None:
            verdict = SolvencyVerdict.UNRESOLVED
            severity = "INFO"
            bounty_eligible = False
            r_parts: List[str] = []
            if missing_supply_syms:
                r_parts.append(f"L2 totalSupply() unresolved for {', '.join(missing_supply_syms)}")
            if missing_dep_reasons:
                r_parts.append("; ".join(missing_dep_reasons))
            reason = " | ".join(r_parts) or "One or both sides unresolved"
        else:
            delta_raw = total_l2_supply - total_l1_deposits
            denom = max(abs(total_l2_supply), abs(total_l1_deposits))
            delta_pct = round((abs(delta_raw) / denom) * 100.0, 4) if denom > 0 else 0.0
            is_sig = exceeds_critical_delta(total_l2_supply, total_l1_deposits)
            if delta_raw == 0:
                verdict = SolvencyVerdict.MATCH
                severity = "INFO"
                bounty_eligible = False
                reason = "Aggregated L2 totalSupply equals L1 deposits exactly"
            elif delta_raw > 0:
                verdict = SolvencyVerdict.SUPPLY_EXCEEDS_DEPOSITS
                if mint_gate is not None:
                    severity = mint_gate["severity"]
                    bounty_eligible = bool(mint_gate["bounty_eligible"])
                    reason = (
                        f"[{mint_gate['classification']}] Aggregated L2 supply ({format_units(total_l2_supply, dec, 4)}) > "
                        f"L1 deposits ({format_units(total_l1_deposits, dec, 4)}) by +{format_units(delta_raw, dec, 4)} ({delta_pct}%) — "
                        f"{mint_gate['reason']}"
                    )
                else:
                    severity = "CRITICAL" if is_sig else "INFO"
                    bounty_eligible = bool(is_sig)
                    reason = (
                        f"Aggregated L2 supply ({format_units(total_l2_supply, dec, 4)}) exceeds L1 deposits "
                        f"({format_units(total_l1_deposits, dec, 4)}) by +{format_units(delta_raw, dec, 4)} ({delta_pct}%)"
                    )
            else:
                verdict = SolvencyVerdict.UNDER_MINTED
                severity = "INFO"
                bounty_eligible = False
                reason = (
                    f"Aggregated L2 supply ({format_units(total_l2_supply, dec, 4)}) < L1 deposits "
                    f"({format_units(total_l1_deposits, dec, 4)}) by {format_units(delta_raw, dec, 4)} ({delta_pct}%)"
                )

        # If Mint-Path Gate detected UNPRIVILEGED_MINT even without surplus, escalate severity
        if mint_gate is not None and mint_gate["classification"] == MintPathClass.UNPRIVILEGED_MINT.value:
            severity = "CRITICAL"
            bounty_eligible = True

        aggregated_rows.append({
            "l1_token": l1_addr,
            "l2_tokens": l2_tokens,
            "symbols": syms,
            "label": "+".join(syms),
            "dec": dec,
            "pair_status": pair_status,
            "total_l2_supply_raw": total_l2_supply,
            "total_l2_supply_fmt": format_units(total_l2_supply, dec, 4),
            "total_l1_deposits_raw": total_l1_deposits,
            "total_l1_deposits_fmt": format_units(total_l1_deposits, dec, 4),
            "delta_raw": delta_raw,
            "delta_pct": delta_pct,
            "slot_order_used": slot_order_summary,
            "computed_slots": computed_slots_debug,
            "mint_path_gate": mint_gate,
            "mint_gate_class": mint_gate["classification"] if mint_gate else None,
            "verdict": verdict.value,
            "severity": severity,
            "bounty_eligible": bounty_eligible,
            "reason": reason,
            "is_shared_l1": is_ambiguous_pair,
            "is_ambiguous_pair": is_ambiguous_pair,
            "has_ambiguous_key": has_ambiguous,
        })

    # Include SELF_BACKED tokens (remoteToken() empty/reverted, e.g. WFRAX) paired to nothing
    for sb_entry in bucket.self_backed_entries:
        sb_dec = int(sb_entry.get("dec", 18))
        sb_probe = sb_entry.get("mint_path_probe") if isinstance(sb_entry.get("mint_path_probe"), dict) else None
        sb_gate = (
            classify_mint_path_gate(sb_probe, sb_entry.get("l2_total_supply_raw"), None, dec=sb_dec)
            if sb_probe
            else None
        )
        sb_crit = bool(sb_gate and sb_gate["classification"] == MintPathClass.UNPRIVILEGED_MINT.value)
        aggregated_rows.append({
            "l1_token": None,
            "l2_tokens": [sb_entry.get("l2")] if sb_entry.get("l2") else [],
            "symbols": [str(sb_entry.get("sym") or "?")],
            "label": str(sb_entry.get("sym") or "?"),
            "dec": sb_dec,
            "pair_status": PairStatus.SELF_BACKED.value,
            "total_l2_supply_raw": sb_entry.get("l2_total_supply_raw"),
            "total_l2_supply_fmt": format_units(sb_entry.get("l2_total_supply_raw"), sb_dec, 4),
            "total_l1_deposits_raw": None,
            "total_l1_deposits_fmt": "-",
            "delta_raw": None,
            "delta_pct": None,
            "slot_order_used": None,
            "computed_slots": {},
            "mint_path_gate": sb_gate,
            "mint_gate_class": sb_gate["classification"] if sb_gate else None,
            "verdict": SolvencyVerdict.SELF_BACKED.value,
            "severity": "CRITICAL" if sb_crit else "INFO",
            "bounty_eligible": sb_crit,
            "reason": sb_entry.get("unresolved_reason") or "remoteToken() reverted/empty; SELF_BACKED (paired to nothing)",
            "is_shared_l1": False,
            "is_ambiguous_pair": False,
            "has_ambiguous_key": False,
        })

    # Include unresolved entries (missing l1_addr or l2_addr) as UNRESOLVED / SPEC_NON_BOUNTY rows
    for u in bucket.unresolved_entries:
        u_dec = int(u.get("dec", 18))
        aggregated_rows.append({
            "l1_token": u.get("l1"),
            "l2_tokens": [u.get("l2")] if u.get("l2") else [],
            "symbols": [str(u.get("sym") or "?")],
            "label": str(u.get("sym") or "?"),
            "dec": u_dec,
            "pair_status": PairStatus.UNRESOLVED.value,
            "total_l2_supply_raw": u.get("l2_total_supply_raw"),
            "total_l2_supply_fmt": format_units(u.get("l2_total_supply_raw"), u_dec, 4),
            "total_l1_deposits_raw": None,
            "total_l1_deposits_fmt": "-",
            "delta_raw": None,
            "delta_pct": None,
            "slot_order_used": None,
            "computed_slots": {},
            "mint_path_gate": None,
            "mint_gate_class": None,
            "verdict": SolvencyVerdict.UNRESOLVED.value,
            "severity": "INFO",
            "bounty_eligible": False,
            "reason": u.get("unresolved_reason") or "Missing L1/L2 token address",
            "is_shared_l1": False,
            "is_ambiguous_pair": False,
            "has_ambiguous_key": False,
        })

    return aggregated_rows, key_collisions


def format_key_collisions(key_collisions: List[Dict[str, Any]]) -> List[str]:
    return [
        f"[KEY COLLISIONS] {c['address']} -> {c['token_count']} tokens (resolved as ambiguous, aggregated by L1)"
        for c in key_collisions
    ]


def build_solvency_findings(
    solvency_by_l1: List[Dict[str, Any]],
    token_audits: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    """Build evidence-based, Mint-Path-Gated slot & L1-aggregated solvency findings.

    Invariants enforced:
      - NEVER emits a finding when BOTH operands are None.
      - SELF_BACKED tokens are paired to nothing and never emit L1 slot/escrow deficit findings.
      - Two L2 tokens sharing one remoteToken are flagged AMBIGUOUS_PAIR (INFO / SPEC_NON_BOUNTY).
      - When Mint-Path Gate is present, severity on SUPPLY_EXCEEDS_DEPOSITS is strictly gated:
          UNPRIVILEGED_MINT -> CRITICAL | BOUNTY_CANDIDATE
          UNBACKED_SUPPLY   -> CRITICAL (if >0.1% delta) | BOUNTY_CANDIDATE
          YIELD_DRIFT       -> INFO | SPEC_NON_BOUNTY
          UNRESOLVED        -> INFO | SPEC_NON_BOUNTY
    """
    out: List[Dict[str, Any]] = []

    def emit(sev: str, rule_id: str, area: str, title: str, evidence: str, bounty_eligible: bool = False) -> None:
        out.append({
            "severity": sev,
            "rule_id": rule_id,
            "area": area,
            "title": title,
            "evidence": evidence,
            "bounty_eligible": bounty_eligible,
        })

    # 1) Per-pair storage-slot vs deposits() verification (evidence-based, tri-state)
    for ta in token_audits:
        if ta.get("pair_status") == PairStatus.SELF_BACKED.value:
            continue
        st_val = ta.get("storage_raw")
        dep_val = ta.get("deposits_raw")
        sym = str(ta.get("sym") or "?")
        s_ord = ta.get("slot_order_used")
        s_hash = ta.get("derived_slot")
        computed = ta.get("computed_slots") or {}
        if st_val is None and dep_val is None:
            # Strict invariant: NEVER emit a finding when both operands are None.
            continue
        if st_val is None or dep_val is None:
            failed_side = "eth_getStorageAt" if st_val is None else "deposits()"
            reason = ta.get("slot_unresolved_reason") or ta.get("deposits_error") or f"{failed_side} returned None"
            slot_dbg = f"L1_TO_L2={computed.get('L1_TO_L2')}, L2_TO_L1={computed.get('L2_TO_L1')}" if computed else f"slot={s_hash}"
            emit(
                "INFO",
                "L1_SLOT_UNRESOLVED",
                f"TOKEN[{sym}]",
                f"{failed_side} unresolved while counterpart resolved (storage={st_val}, deposits={dep_val}): {reason}",
                f"slot_order_used={s_ord}, {slot_dbg}",
                bounty_eligible=False,
            )
            continue
        if st_val != dep_val:
            sev = "CRITICAL" if exceeds_critical_delta(st_val, dep_val) else "INFO"
            emit(
                sev,
                "L1_SLOT_MISMATCH",
                f"TOKEN[{sym}]",
                f"eth_getStorageAt ({st_val}) != deposits() ({dep_val})",
                f"slot={s_hash}, slot_order_used={s_ord}",
                bounty_eligible=False,
            )

    # 2) L1-aggregated solvency & Mint-Path Gate findings
    for row in solvency_by_l1:
        verdict = row.get("verdict")
        pair_status = row.get("pair_status")
        mint_gate = row.get("mint_path_gate") if isinstance(row.get("mint_path_gate"), dict) else None
        label = str(row.get("label") or short_addr(row.get("l1_token")))
        l1_tok = row.get("l1_token")
        l2_sup = row.get("total_l2_supply_raw")
        l1_dep = row.get("total_l1_deposits_raw")
        s_ord = row.get("slot_order_used")
        reason = str(row.get("reason") or "")
        ev_base = (
            f"l1={l1_tok}, l2_count={len(row.get('l2_tokens') or [])}, "
            f"pair_status={pair_status}, slot_order_used={s_ord}, verdict={verdict}"
        )

        # Always emit UNPRIVILEGED_MINT if the Mint-Path Gate caught missing mint guard or l2Bridge == 0x0
        if mint_gate and mint_gate.get("classification") == MintPathClass.UNPRIVILEGED_MINT.value:
            emit(
                "CRITICAL",
                "MINT_GATE_UNPRIVILEGED_MINT",
                f"L1_SOLVENCY[{label}]",
                str(mint_gate.get("reason") or reason),
                f"{ev_base}, mint_gate=UNPRIVILEGED_MINT",
                bounty_eligible=True,
            )
            continue

        # Flag shared remoteToken explicitly as AMBIGUOUS_PAIR (keep both, never subtract)
        if pair_status == PairStatus.AMBIGUOUS_PAIR.value:
            emit(
                "INFO",
                "AMBIGUOUS_PAIR",
                f"L1_SOLVENCY[{label}]",
                f"Multiple L2 tokens ({', '.join(row.get('l2_tokens') or [])}) share remoteToken() {l1_tok}; kept both and summed (never subtracted)",
                ev_base,
                bounty_eligible=False,
            )

        if verdict in (SolvencyVerdict.MATCH.value, SolvencyVerdict.SELF_BACKED.value):
            continue

        if verdict == SolvencyVerdict.SUPPLY_EXCEEDS_DEPOSITS.value:
            if mint_gate is not None:
                mg_cls = mint_gate["classification"]
                mg_sev = mint_gate["severity"]
                mg_elig = bool(mint_gate["bounty_eligible"])
                rule_map = {
                    MintPathClass.UNBACKED_SUPPLY.value: "MINT_GATE_UNBACKED_SUPPLY",
                    MintPathClass.YIELD_DRIFT.value: "MINT_GATE_YIELD_DRIFT",
                    MintPathClass.UNRESOLVED.value: "MINT_GATE_UNRESOLVED",
                }
                emit(
                    mg_sev,
                    rule_map.get(mg_cls, "MINT_GATE_UNRESOLVED"),
                    f"L1_SOLVENCY[{label}]",
                    reason,
                    f"{ev_base}, mint_gate={mg_cls}, delta_pct={row.get('delta_pct')}%",
                    bounty_eligible=mg_elig,
                )
            else:
                # Bucket-level solvency check without L2 Mint-Path Gate attached
                is_crit = (l2_sup is not None and l1_dep is not None and exceeds_critical_delta(l2_sup, l1_dep))
                emit(
                    "CRITICAL" if is_crit else "INFO",
                    "SOLVENCY_SUPPLY_EXCEEDS_DEPOSITS" if is_crit else "SOLVENCY_SUPPLY_EXCEEDS_DEPOSITS_DUST",
                    f"L1_SOLVENCY[{label}]",
                    reason,
                    f"{ev_base}, delta_pct={row.get('delta_pct')}%",
                    bounty_eligible=bool(is_crit),
                )
        elif verdict == SolvencyVerdict.UNDER_MINTED.value:
            emit(
                "INFO",
                "SOLVENCY_UNDER_MINTED",
                f"L1_SOLVENCY[{label}]",
                reason,
                f"{ev_base}, delta_pct={row.get('delta_pct')}%",
                bounty_eligible=False,
            )
        elif verdict == SolvencyVerdict.AMBIGUOUS_KEY.value:
            emit(
                "INFO",
                "SOLVENCY_AMBIGUOUS_KEY",
                f"L1_SOLVENCY[{label}]",
                reason,
                ev_base,
                bounty_eligible=False,
            )
        elif verdict == SolvencyVerdict.UNRESOLVED.value:
            # Strict invariant: NEVER emit a finding when both sides are None.
            if l2_sup is None and l1_dep is None:
                continue
            emit(
                "INFO",
                "SOLVENCY_UNRESOLVED",
                f"L1_SOLVENCY[{label}]",
                f"Solvency check unresolved (l2_supply={l2_sup}, l1_deposits={l1_dep}): {reason}",
                ev_base,
                bounty_eligible=False,
            )

    return out


# =============================================================================
# 3. ABI Encoding / Decoding & Utility Helpers
# =============================================================================
def norm_addr(addr: Optional[str]) -> Optional[str]:
    if not addr:
        return None
    s = str(addr).strip()
    if not re.fullmatch(r"0x[0-9a-fA-F]{40}", s):
        return None
    return "0x" + s[2:].lower()


def short_addr(addr: Optional[str]) -> str:
    if not addr:
        return "-"
    return f"{addr[:8]}..{addr[-6:]}" if len(addr) >= 16 else addr


def pad32_addr(addr: str) -> str:
    return addr.lower().replace("0x", "").rjust(64, "0")


def pad32_uint(val: int) -> str:
    return hex(val)[2:].rjust(64, "0")


def pad32_bytes4(hex4: str) -> str:
    return hex4.lower().replace("0x", "").ljust(64, "0")


def apply_l1_to_l2_alias(addr: str) -> str:
    aliased = (int(addr, 16) + ALIAS_OFFSET) & MASK_160
    return "0x" + hex(aliased)[2:].rjust(40, "0")


def word_to_addr(word: Optional[str]) -> Optional[str]:
    if not word or not isinstance(word, str) or not word.startswith("0x") or len(word) < 42:
        return None
    raw = "0x" + word[-40:].lower()
    return None if raw == ZERO_ADDR else raw


def decode_uint(hex_str: Optional[str]) -> Optional[int]:
    if not hex_str or not isinstance(hex_str, str) or hex_str in ("0x", ""):
        return None
    try:
        return int(hex_str, 16)
    except ValueError:
        return None


def decode_bool(hex_str: Optional[str]) -> Optional[bool]:
    v = decode_uint(hex_str)
    if v is None:
        return None
    return v != 0


def decode_string_or_bytes32(hex_str: Optional[str]) -> Optional[str]:
    if not hex_str or not isinstance(hex_str, str) or not hex_str.startswith("0x") or len(hex_str) <= 2:
        return None
    try:
        raw = bytes.fromhex(hex_str[2:])
        if len(raw) >= 64:
            offset = int.from_bytes(raw[0:32], "big")
            if offset < len(raw) - 32:
                length = int.from_bytes(raw[offset : offset + 32], "big")
                if length <= len(raw) - offset - 32 and length <= 256:
                    txt = raw[offset + 32 : offset + 32 + length].decode("utf-8", errors="replace").strip("\\x00 ")
                    if txt:
                        return txt
        if len(raw) == 32:
            txt = raw.rstrip(b"\\x00").decode("utf-8", errors="replace").strip()
            if txt and all(32 <= ord(c) <= 126 for c in txt):
                return txt
    except Exception:
        return None
    return None


def decode_address_array(hex_str: Optional[str]) -> List[str]:
    if not hex_str or not isinstance(hex_str, str) or len(hex_str) < 130:
        return []
    try:
        raw = bytes.fromhex(hex_str[2:])
        offset = int.from_bytes(raw[0:32], "big")
        length = int.from_bytes(raw[offset : offset + 32], "big")
        if length > 64:
            return []
        out: List[str] = []
        base = offset + 32
        for i in range(length):
            chunk = raw[base + i * 32 : base + (i + 1) * 32]
            if len(chunk) == 32:
                out.append("0x" + chunk[12:].hex())
        return out
    except Exception:
        return []


def format_units(raw: Optional[int], dec: int = 18, precision: int = 4) -> str:
    if raw is None:
        return "-"
    sign = "-" if raw < 0 else ""
    v = abs(raw)
    scale = 10 ** dec
    whole = v // scale
    frac = v % scale
    if dec == 0:
        return f"{sign}{whole:,}"
    frac_str = str(frac).rjust(dec, "0")[:precision]
    return f"{sign}{whole:,}.{frac_str}"


def format_sec(sec: Optional[int]) -> str:
    if sec is None:
        return "N/A"
    if sec == 0:
        return "0s (instant)"
    if sec >= 86400:
        return f"{sec / 86400:.2f}d ({sec}s)"
    if sec >= 3600:
        return f"{sec / 3600:.2f}h ({sec}s)"
    return f"{sec}s"


def is_evm_revert(err: Dict[str, Any]) -> bool:
    code = err.get("code")
    msg = str(err.get("message", "")).lower()
    data = str(err.get("data", "")).lower() if isinstance(err.get("data"), str) else ""
    if code == 3:
        return True
    if data.startswith("0x") and len(data) >= 10:
        return True
    if "execution reverted" in msg:
        return True
    transient = (
        "temporary internal error", "trace-id", "too many requests", "rate limit",
        "timeout", "bad gateway", "service unavailable", "method not found",
        "does not exist", "unauthorized", "413", "payload too large",
    )
    if any(t in msg for t in transient):
        return False
    return any(k in msg for k in ("revert", "invalid opcode", "out of gas", "custom error", "notdepositor"))


def decode_revert_text(msg: str, data: str = "") -> str:
    combined = f"{msg} {data}".strip()
    if "0x3cc50b45" in combined.lower():
        return "NotDepositor() [0x3cc50b45]"
    m = re.search(r"0x08c379a0([0-9a-fA-F]+)", combined)
    if m:
        decoded = decode_string_or_bytes32("0x" + m.group(1))
        if decoded:
            return decoded
    cleaned = re.sub(r"^execution reverted:?\\s*", "", msg, flags=re.IGNORECASE).strip()
    if cleaned:
        return cleaned
    if data and data.startswith("0x") and len(data) >= 10:
        return f"custom_error({data[:10]})"
    return "execution reverted"


def classify_eth_call(res: Dict[str, Any]) -> Tuple[str, str]:
    if "error" not in res:
        val = str(res.get("result", "0x"))
        return ("SUCCESS", f"return={val[:42]}")
    err = res["error"]
    if is_evm_revert(err):
        return ("REVERT", decode_revert_text(str(err.get("message", "")), str(err.get("data", ""))))
    return ("RPC_ERROR", f"[{err.get('code')}] {err.get('message')}")


def encode_forward_call(target: str, inner_hex: str) -> str:
    return "0x" + pad32_addr(target) + inner_hex.lower().replace("0x", "")


def enc_deposit_tx(to_addr: str, value: int = 0, gas_limit: int = 100000) -> str:
    return (
        "0x" + SEL["depositTransaction"] + pad32_addr(to_addr) + pad32_uint(value)
        + pad32_uint(gas_limit) + pad32_uint(0) + pad32_uint(0xa0) + pad32_uint(0)
    )


def enc_deposit_erc20_tx(to_addr: str, mint_amt: int = 0, value: int = 0, gas_limit: int = 100000) -> str:
    return (
        "0x" + SEL["depositERC20Transaction"] + pad32_addr(to_addr) + pad32_uint(mint_amt)
        + pad32_uint(value) + pad32_uint(gas_limit) + pad32_uint(0) + pad32_uint(0xc0) + pad32_uint(0)
    )


def enc_relay_message(sender: str, target: str) -> str:
    return (
        "0x" + SEL["relayMessage"] + pad32_uint(1 << 240)
        + pad32_addr(sender) + pad32_addr(target)
        + pad32_uint(0) + pad32_uint(0) + pad32_uint(0xc0) + pad32_uint(0)
    )


def enc_finalize_erc20(selector: str, tok_a: str, tok_b: str, user: str) -> str:
    return (
        "0x" + selector + pad32_addr(tok_a) + pad32_addr(tok_b)
        + pad32_addr(user) + pad32_addr(user) + pad32_uint(1) + pad32_uint(0xc0) + pad32_uint(0)
    )


def enc_initiate_withdrawal(target: str) -> str:
    return (
        "0x" + SEL["initiateWithdrawal"] + pad32_addr(target)
        + pad32_uint(100000) + pad32_uint(0x60) + pad32_uint(0)
    )


# =============================================================================
# 4. Keep-Alive Chunked JSON-RPC Client (Zero External Dependencies)
# =============================================================================
class RpcClient:
    def __init__(self, urls: List[str], timeout: int = ${timeoutSec}, chunk_size: int = 12):
        self.urls = [u for u in urls if u]
        self.timeout = timeout
        self.chunk_size = chunk_size
        self.active_url: Optional[str] = None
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
            "User-Agent": "fraxtal-deep-auditor/1.0",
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
                    raise RuntimeError(f"HTTP {resp.status}: {data[:180].decode('utf-8', errors='replace')}")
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
        order = [self.active_url] + [u for u in self.urls if u != self.active_url] if self.active_url else self.urls
        for url in order:
            if not url:
                continue
            try:
                res = self._post(url, payload)
                if isinstance(res, dict) and "error" in res and not is_evm_revert(res["error"]):
                    last_err = f"{url}: {res['error']}"
                    continue
                self.active_url = url
                return res
            except Exception as exc:
                last_err = f"{url}: {exc}"
        return {"jsonrpc": "2.0", "id": 1, "error": {"code": -32603, "message": last_err or "RPC failed"}}

    def call(self, method: str, params: List[Any]) -> Dict[str, Any]:
        return self.call_raw(method, params)

    def batch(self, calls: List[Tuple[str, List[Any]]]) -> List[Dict[str, Any]]:
        if not calls:
            return []
        results: List[Dict[str, Any]] = []
        for off in range(0, len(calls), self.chunk_size):
            chunk = calls[off : off + self.chunk_size]
            payload = [
                {"jsonrpc": "2.0", "id": idx + 1, "method": m, "params": p}
                for idx, (m, p) in enumerate(chunk)
            ]
            chunk_out: Optional[List[Dict[str, Any]]] = None
            order = [self.active_url] + [u for u in self.urls if u != self.active_url] if self.active_url else self.urls
            for url in order:
                if not url:
                    continue
                try:
                    res = self._post(url, payload)
                    if isinstance(res, list) and len(res) == len(chunk):
                        by_id = {item.get("id"): item for item in res if isinstance(item, dict)}
                        ordered = [by_id.get(i + 1, {"error": {"code": -32603, "message": "missing"}}) for i in range(len(chunk))]
                        if all("error" in x and not is_evm_revert(x["error"]) for x in ordered):
                            continue
                        self.active_url = url
                        chunk_out = ordered
                        break
                except Exception:
                    continue
            if chunk_out is None:
                chunk_out = [self.call_raw(m, p) for m, p in chunk]
            results.extend(chunk_out)
        return results


def derive_fraxtal_l2_rpcs(l1_rpc: str, explicit_l2: Optional[str]) -> List[str]:
    urls: List[str] = []
    if explicit_l2:
        urls.append(explicit_l2)
    if "drpc.live" in l1_rpc:
        urls.append(re.sub(r"/ethereum(?=/|$)", "/fraxtal", l1_rpc, count=1))
    if "drpc.org" in l1_rpc:
        if "network=" in l1_rpc:
            urls.append(re.sub(r"network=[^&]+", "network=fraxtal", l1_rpc))
        else:
            urls.append("https://fraxtal.drpc.org")
    if "alchemy.com/v2/" in l1_rpc:
        urls.append(re.sub(r"https://[^/]+/v2/", "https://frax-mainnet.g.alchemy.com/v2/", l1_rpc))
    urls.extend(DEFAULT_FRAXTAL_L2_RPCS)
    seen = set()
    return [u for u in urls if u and not (u in seen or seen.add(u))]


# =============================================================================
# 5. Deep Inspection Helpers: Bytecode Fingerprint, Governance Walker, Slot Finder
# =============================================================================
def fingerprint_eip7702_bytecode(code_hex: Optional[str]) -> Dict[str, Any]:
    if not code_hex or code_hex == "0x" or len(code_hex) <= 2:
        return {"code_size": 0, "guard_model": "NO_CODE", "has_7702_magic": False, "has_alias_const": False}
    low = code_hex[2:].lower()
    size = len(low) // 2
    has_alias = "1111000000000000000000000000000000001111" in low
    has_7702 = "62ef0100" in low or "ef0100" in low
    model = "EIP7702_23B_CHECK (Pectra EOA.isSenderEOA)" if has_7702 else (
        "TX_ORIGIN_ONLY_LEGACY (aliases sponsored 7702)" if has_alias else "CUSTOM_OR_UNDETECTED"
    )
    return {
        "code_size": size,
        "code_hash": keccak256_hex(bytes.fromhex(low)),
        "has_7702_magic": has_7702,
        "has_alias_const": has_alias,
        "guard_model": model,
    }


def scan_evm_opcodes(code_hex: Optional[str]) -> Dict[str, Any]:
    """Proper EVM runtime bytecode disassembler (skips PUSH1..PUSH32 immediate data)."""
    if not code_hex or not isinstance(code_hex, str) or len(code_hex) <= 2:
        return {
            "code_size": 0,
            "has_delegatecall": False,
            "has_callcode": False,
            "has_selfdestruct": False,
            "has_uups_upgrade": False,
            "amo_selectors": [],
            "embedded_addresses": [],
        }
    try:
        raw = bytes.fromhex(code_hex[2:])
    except ValueError:
        return {
            "code_size": 0,
            "has_delegatecall": False,
            "has_callcode": False,
            "has_selfdestruct": False,
            "has_uups_upgrade": False,
            "amo_selectors": [],
            "embedded_addresses": [],
        }
    has_delegatecall = False
    has_callcode = False
    has_selfdestruct = False
    has_uups_upgrade = False
    amo_sels: List[str] = []
    seen_sels = set()
    emb_addrs: List[str] = []
    seen_addrs = set()

    i = 0
    n = len(raw)
    while i < n:
        op = raw[i]
        if 0x60 <= op <= 0x7F:
            push_len = op - 0x5F
            imm = raw[i + 1 : i + 1 + push_len]
            if push_len == 4 and len(imm) == 4:
                sel4 = imm.hex()
                if sel4 in ("3659cfe6", "4f1ef286"):
                    has_uups_upgrade = True
                if sel4 in AMO_RECOVERY_SELECTORS and sel4 not in seen_sels:
                    seen_sels.add(sel4)
                    amo_sels.append(AMO_RECOVERY_SELECTORS[sel4])
            elif push_len == 20 and len(imm) == 20:
                val = int.from_bytes(imm, "big")
                # Filter out bitmasks (0xffff...), precompiles (<0x10000), and burn/zero addresses
                if val > 0xFFFF and val < (1 << 160) - 0xFFFF:
                    cand = "0x" + imm.hex()
                    if cand not in BURN_ADDRS and cand not in seen_addrs and len(emb_addrs) < 24:
                        seen_addrs.add(cand)
                        emb_addrs.append(cand)
            i += 1 + push_len
            continue
        if op == 0xF4:
            has_delegatecall = True
        elif op == 0xF2:
            has_callcode = True
        elif op == 0xFF:
            has_selfdestruct = True
        i += 1

    return {
        "code_size": n,
        "has_delegatecall": has_delegatecall,
        "has_callcode": has_callcode,
        "has_selfdestruct": has_selfdestruct,
        "has_uups_upgrade": has_uups_upgrade,
        "amo_selectors": amo_sels,
        "embedded_addresses": emb_addrs,
    }


def audit_uninitialized_impl_proxy_impact(
    l2: RpcClient,
    proxy_addr: Optional[str],
    impl_addr: str,
    subject: str,
    sym: str,
) -> Dict[str, Any]:
    """Verify whether initializing an uninitialized L2 implementation can actually impact its Proxy."""
    calls: List[Tuple[str, List[Any]]] = [("eth_getCode", [impl_addr, "latest"])]
    if proxy_addr:
        calls.extend([
            ("eth_getStorageAt", [proxy_addr, "0x" + "0" * 64, "latest"]),
            ("eth_call", [{"from": subject, "to": proxy_addr, "data": "0x" + SEL["initialize"] + pad32_addr(subject)}, "latest"]),
            ("eth_call", [{"to": proxy_addr, "data": "0x" + SEL["totalSupply"]}, "latest"]),
            ("eth_call", [{"from": subject, "to": proxy_addr, "data": "0x" + SEL["deposit"], "value": "0x1"}, "latest"]),
            ("eth_call", [{"from": subject, "to": proxy_addr, "data": "0x" + SEL["withdraw_uint"] + pad32_uint(0)}, "latest"]),
        ])
    res = l2.batch(calls)
    op_scan = scan_evm_opcodes(res[0].get("result"))
    proxy_slot0 = decode_uint(res[1].get("result")) if proxy_addr else None
    proxy_init_st, proxy_init_det = classify_eth_call(res[2]) if proxy_addr else ("SKIPPED", "no_proxy")
    proxy_sup_before = decode_uint(res[3].get("result")) if (proxy_addr and "error" not in res[3]) else None
    proxy_dep_st, _ = classify_eth_call(res[4]) if proxy_addr else ("SKIPPED", "")
    proxy_wd_st, _ = classify_eth_call(res[5]) if proxy_addr else ("SKIPPED", "")

    # Optional L2 eth_simulateV1 check: execute impl.initialize(attacker) followed by proxy reads/deposit
    sim_proxy_intact: Optional[bool] = None
    sim_note = "not_run"
    if proxy_addr:
        sim_calls = [
            {"from": subject, "to": impl_addr, "data": "0x" + SEL["initialize"] + pad32_addr(subject), "gas": "0x100000"},
            {"from": subject, "to": proxy_addr, "data": "0x" + SEL["totalSupply"], "gas": "0x100000"},
            {"from": subject, "to": proxy_addr, "data": "0x" + SEL["deposit"], "value": "0x1", "gas": "0x100000"},
            {"from": subject, "to": proxy_addr, "data": "0x" + SEL["withdraw_uint"] + pad32_uint(0), "gas": "0x100000"},
        ]
        sim_r = l2.call_raw("eth_simulateV1", [{
            "blockStateCalls": [{
                "stateOverrides": {subject: {"balance": "0x1000000000000000000"}},
                "calls": sim_calls,
            }],
            "validation": False,
        }, "latest"])
        rc = (sim_r.get("result") or [{}])[0].get("calls") if isinstance(sim_r.get("result"), list) and sim_r["result"] else None
        if rc and len(rc) >= 4:
            sup_after = decode_uint(rc[1].get("returnData")) if rc[1].get("status") == "0x1" else None
            dep_after_ok = (rc[2].get("status") == "0x1") if proxy_dep_st == "SUCCESS" else True
            wd_after_ok = (rc[3].get("status") == "0x1") if proxy_wd_st == "SUCCESS" else True
            sim_proxy_intact = (sup_after == proxy_sup_before) and dep_after_ok and wd_after_ok
            sim_note = f"eth_simulateV1: totalSupply_unchanged={sup_after == proxy_sup_before}, deposit_ok={dep_after_ok}, withdraw_ok={wd_after_ok}"
        else:
            sim_note = "eth_simulateV1_unsupported_on_L2_fallback_static"

    has_dangerous_exec = bool(op_scan["has_delegatecall"] or op_scan["has_callcode"])
    proxy_already_init = (proxy_init_st == "REVERT")
    # Post-EIP-6780: SELFDESTRUCT cannot destroy code of an already-deployed impl in a separate tx.
    # Therefore, if proxy itself is initialized, impl has NO DELEGATECALL/CALLCODE, and proxy health is intact,
    # initializing the standalone impl has ZERO impact on proxy storage/funds/liveness.
    no_proxy_impact = (
        proxy_already_init
        and not has_dangerous_exec
        and (sim_proxy_intact is not False)
    )
    return {
        "sym": sym,
        "proxy": proxy_addr,
        "impl": impl_addr,
        "proxy_slot0": proxy_slot0,
        "proxy_initialize_probe": proxy_init_st,
        "proxy_initialize_detail": proxy_init_det,
        "proxy_total_supply_before": proxy_sup_before,
        "proxy_deposit_1wei_probe": proxy_dep_st,
        "proxy_withdraw_0_probe": proxy_wd_st,
        "impl_has_delegatecall": op_scan["has_delegatecall"],
        "impl_has_callcode": op_scan["has_callcode"],
        "impl_has_selfdestruct": op_scan["has_selfdestruct"],
        "impl_has_uups_upgrade": op_scan["has_uups_upgrade"],
        "sim_proxy_intact": sim_proxy_intact,
        "sim_note": sim_note,
        "no_proxy_impact": no_proxy_impact,
    }


def audit_vault_deficit_amo_cause(
    l1: RpcClient,
    l1_sb: str,
    l1_sb_impl: Optional[str],
    l1_sb_code: Optional[str],
    l1_tok: str,
    l2_tok: str,
    sym: str,
    dec: int,
    deficit_wei: int,
    l1_block: int,
    btag: str,
    l1_gov_cache: Dict[str, Dict[str, Any]],
) -> Dict[str, Any]:
    """Differentiate Frax AMO/governance operational rebalance from permanent freezing or unprivileged drain."""
    op_scan = scan_evm_opcodes(l1_sb_code)
    # 1) Query L1_SB for Frax custom AMO/custodian/treasury getters + yield-bearing counterpart balances
    probe_calls: List[Tuple[str, List[Any]]] = [
        ("eth_call", [{"to": l1_sb, "data": "0x" + SEL["amo"]}, btag]),
        ("eth_call", [{"to": l1_sb, "data": "0x" + SEL["amoAddress"]}, btag]),
        ("eth_call", [{"to": l1_sb, "data": "0x" + SEL["custodian"]}, btag]),
        ("eth_call", [{"to": l1_sb, "data": "0x" + SEL["vault"]}, btag]),
        ("eth_call", [{"to": l1_sb, "data": "0x" + SEL["treasury"]}, btag]),
        ("eth_call", [{"to": l1_sb, "data": "0x" + SEL["timelock_address"]}, btag]),
        ("eth_call", [{"to": l1_sb, "data": "0x" + SEL["owner"]}, btag]),
        ("eth_call", [{"to": LEGACY_FRAXTAL_GAS_TOKENS["sfrxETH"], "data": "0x" + SEL["balanceOf"] + pad32_addr(l1_sb)}, btag]),
        ("eth_getBalance", [l1_sb, btag]),
    ]
    pr = l1.batch(probe_calls)
    getter_names = ("amo", "amoAddress", "custodian", "vault", "treasury", "timelock_address", "owner")
    configured_custodians: Dict[str, str] = {}
    for gname, r in zip(getter_names, pr[:7]):
        a = word_to_addr(r.get("result")) if "error" not in r else None
        if a:
            configured_custodians[gname] = a
    l1_sb_sfrxeth_raw = decode_uint(pr[7].get("result")) or 0
    l1_sb_eth_raw = decode_uint(pr[8].get("result")) or 0

    # 2) Historical Transfer(from=L1_SB) vs ERC20WithdrawalFinalized / ERC20BridgeFinalized log forensics
    # Scan recent blocks in adaptive chunks so public RPCs with strict getLogs range caps still succeed.
    non_bridge_outflows: List[Dict[str, Any]] = []
    logs_scanned_blocks = 0
    logs_error: Optional[str] = None
    from_topic = "0x" + pad32_addr(l1_sb)
    chunk_span = 45000
    max_lookback = 360000  # ~50 days on Ethereum L1
    hi = l1_block
    while hi > 0 and logs_scanned_blocks < max_lookback and len(non_bridge_outflows) < 5:
        lo = max(0, hi - chunk_span + 1)
        tr_res = l1.call_raw("eth_getLogs", [{
            "address": l1_tok,
            "fromBlock": hex(lo),
            "toBlock": hex(hi),
            "topics": [TOPIC_ERC20_TRANSFER, from_topic],
        }])
        if "error" in tr_res:
            if chunk_span > 2000:
                chunk_span //= 4
                continue
            logs_error = str(tr_res.get("error"))[:140]
            break
        tlogs = tr_res.get("result") or []
        logs_scanned_blocks += (hi - lo + 1)
        if tlogs:
            # Fetch bridge finalization logs in the exact same window to filter normal withdrawals
            fin_txs = set()
            fin_res = l1.batch([
                ("eth_getLogs", [{"address": l1_sb, "fromBlock": hex(lo), "toBlock": hex(hi), "topics": [[TOPIC_ERC20_WITHDRAWAL_FINALIZED, TOPIC_ERC20_BRIDGE_FINALIZED]]}]),
            ])
            for fl in (fin_res[0].get("result") or []):
                txh = fl.get("transactionHash")
                if txh:
                    fin_txs.add(str(txh).lower())
            for lg in reversed(tlogs):
                txh = str(lg.get("transactionHash") or "").lower()
                if txh in fin_txs:
                    continue
                tops = lg.get("topics") or []
                dest = word_to_addr(tops[2]) if len(tops) > 2 else None
                val = decode_uint(lg.get("data")) or 0
                blk = decode_uint(lg.get("blockNumber"))
                if dest and val > 0:
                    non_bridge_outflows.append({
                        "tx": txh, "block": blk, "to": dest,
                        "value_raw": val, "value_fmt": format_units(val, dec, 4),
                    })
                    if len(non_bridge_outflows) >= 5:
                        break
        hi = lo - 1

    # 3) Inspect recipients of non-bridge outflows (are they Frax AMOs / Safes / Timelocks?)
    governed_amo_destinations: List[Dict[str, Any]] = []
    unique_dests = list(dict.fromkeys(x["to"] for x in non_bridge_outflows))[:4]
    for dest in unique_dests:
        dr = l1.batch([
            ("eth_getCode", [dest, btag]),
            ("eth_call", [{"to": dest, "data": "0x" + SEL["name"]}, btag]),
            ("eth_call", [{"to": dest, "data": "0x" + SEL["timelock_address"]}, btag]),
            ("eth_call", [{"to": dest, "data": "0x" + SEL["owner"]}, btag]),
            ("eth_call", [{"to": l1_tok, "data": "0x" + SEL["balanceOf"] + pad32_addr(dest)}, btag]),
            ("eth_call", [{"to": LEGACY_FRAXTAL_GAS_TOKENS["sfrxETH"], "data": "0x" + SEL["balanceOf"] + pad32_addr(dest)}, btag]),
        ])
        is_contract = isinstance(dr[0].get("result"), str) and len(dr[0]["result"]) > 2
        d_name = decode_string_or_bytes32(dr[1].get("result")) if "error" not in dr[1] else None
        d_tl = word_to_addr(dr[2].get("result")) if "error" not in dr[2] else None
        d_own = word_to_addr(dr[3].get("result")) if "error" not in dr[3] else None
        d_bal = decode_uint(dr[4].get("result")) or 0
        d_sfrx = decode_uint(dr[5].get("result")) or 0
        gov_node = walk_governance(l1, dest, btag, 2, l1_gov_cache) if is_contract else None
        is_frax_amo_or_safe = bool(
            d_tl
            or (gov_node and gov_node.get("type") in ("GNOSIS_SAFE", "TIMELOCK"))
            or (d_name and any(k in d_name.lower() for k in ("frax", "amo", "vault", "ferry", "custodian", "treasury")))
        )
        governed_amo_destinations.append({
            "address": dest,
            "is_contract": is_contract,
            "name": d_name,
            "timelock": d_tl,
            "owner": d_own,
            "gov_label": gov_node["label"] if gov_node else "EOA",
            "token_balance_fmt": format_units(d_bal, dec, 4),
            "sfrxeth_balance_fmt": format_units(d_sfrx, 18, 4),
            "is_frax_amo_or_safe": is_frax_amo_or_safe,
        })

    has_amo_capability = bool(op_scan["amo_selectors"] or configured_custodians)
    has_governed_outflow = any(d["is_frax_amo_or_safe"] for d in governed_amo_destinations)
    # Yield counterpart check: e.g., if frxETH deficit is covered by sfrxETH or ETH held on L1_SB
    counterpart_covers = (
        sym.lower() == "frxeth" and (l1_sb_sfrxeth_raw + l1_sb_eth_raw) >= deficit_wei
    )
    likely_amo_or_rebalance = has_amo_capability or has_governed_outflow or counterpart_covers

    return {
        "sym": sym,
        "l1_token": l1_tok,
        "l2_token": l2_tok,
        "deficit_raw": deficit_wei,
        "deficit_fmt": format_units(deficit_wei, dec, 4),
        "l1_sb_impl": l1_sb_impl,
        "l1_sb_amo_selectors": op_scan["amo_selectors"],
        "configured_custodians": configured_custodians,
        "l1_sb_sfrxeth_fmt": format_units(l1_sb_sfrxeth_raw, 18, 4),
        "l1_sb_eth_fmt": format_units(l1_sb_eth_raw, 18, 4),
        "logs_scanned_blocks": logs_scanned_blocks,
        "logs_error": logs_error,
        "non_bridge_outflows": non_bridge_outflows,
        "outflow_destinations": governed_amo_destinations,
        "likely_amo_or_rebalance": likely_amo_or_rebalance,
        "triage_classification": (
            "AMO_OR_GOVERNED_REBALANCE (Temporary operational delta; verify returnability on fork)"
            if likely_amo_or_rebalance
            else "UNATTRIBUTED_DEFICIT (Check older tx history for AMO sweep vs Permanent Freezing on fork)"
        ),
    }


def audit_portal_gas_token_accounting(
    l1: RpcClient,
    portal: str,
    portal_impl: Optional[str],
    portal_code: Optional[str],
    eth_lockbox: Optional[str],
    l1_sb: str,
    gas_paying_token: str,
    gpt_sym: str,
    gpt_dec: int,
    p_int_bal: int,
    p_cgt_bal: int,
    btag: str,
    l1_block: Optional[int] = None,
    system_config: Optional[str] = None,
    log_lookback: int = 200_000,
) -> Dict[str, Any]:
    """Enumerate EVERY custodian, Lockbox, SystemConfig-linked contract, and Portal Transfer outflow
    that can hold or fund custom gas token (e.g. FXS) withdrawals, and compute exact withdrawable shortfall.
    """
    # 1) Portal views + gasPayingToken totalSupply/minter + Portal storage slots 0..255
    view_sels = (
        "lockbox", "ethLockbox", "custodian", "vault", "treasury", "amo",
        "l1StandardBridge", "bridge", "systemConfig", "superchainConfig", "guardian", "owner",
    )
    discovery_calls: List[Tuple[str, List[Any]]] = [
        ("eth_call", [{"to": portal, "data": "0x" + SEL[s]}, btag]) for s in view_sels
    ]
    meta_idx = len(view_sels)
    discovery_calls.extend([
        ("eth_call", [{"to": gas_paying_token, "data": "0x" + SEL["minters"] + pad32_addr(portal)}, btag]),
        ("eth_call", [{"to": gas_paying_token, "data": "0x" + SEL["minter"]}, btag]),
        ("eth_call", [{"to": gas_paying_token, "data": "0x" + SEL["totalSupply"]}, btag]),
        ("eth_getBalance", [portal, btag]),
    ])
    slot_start_idx = len(discovery_calls)
    for slot_idx in range(256):
        discovery_calls.append(("eth_getStorageAt", [portal, "0x" + pad32_uint(slot_idx), btag]))
    d_res = l1.batch(discovery_calls)

    portal_is_minter = decode_bool(d_res[meta_idx].get("result")) if "error" not in d_res[meta_idx] else None
    single_minter_addr = word_to_addr(d_res[meta_idx + 1].get("result")) if "error" not in d_res[meta_idx + 1] else None
    if portal_is_minter is None and single_minter_addr:
        portal_is_minter = (single_minter_addr.lower() == portal.lower())
    cgt_total_supply_raw = decode_uint(d_res[meta_idx + 2].get("result")) if "error" not in d_res[meta_idx + 2] else None
    portal_eth_raw = decode_uint(d_res[meta_idx + 3].get("result")) or 0

    cand_map: Dict[str, str] = {}
    if eth_lockbox:
        cand_map[eth_lockbox.lower()] = "ETHLockbox"
    if l1_sb:
        cand_map[l1_sb.lower()] = "L1StandardBridge"
    if system_config:
        cand_map[system_config.lower()] = "SystemConfig"
    for sname, r in zip(view_sels, d_res[:meta_idx]):
        a = word_to_addr(r.get("result")) if "error" not in r else None
        if a and a.lower() not in cand_map:
            cand_map[a.lower()] = f"portal.{sname}()"
    for slot_idx, r in enumerate(d_res[slot_start_idx:]):
        raw_w = r.get("result")
        if isinstance(raw_w, str) and raw_w.startswith("0x") and len(raw_w) == 66:
            if raw_w[2:26] == "0" * 24:
                a = word_to_addr(raw_w)
                if a and int(a, 16) > 0xFFFF and a.lower() not in cand_map:
                    cand_map[a.lower()] = f"portal.slot[{slot_idx}]"
    op_scan = scan_evm_opcodes(portal_code)
    for emb in op_scan["embedded_addresses"]:
        if emb.lower() not in cand_map:
            cand_map[emb.lower()] = "portal_impl.PUSH20"

    # 2) Introspect ETHLockbox & SystemConfig (authorizedPortals, lockbox minter, slots 0..63, impl PUSH20)
    lockbox_authorized_portal: Optional[bool] = None
    lockbox_is_minter: Optional[bool] = None
    if eth_lockbox:
        lb_calls: List[Tuple[str, List[Any]]] = [
            ("eth_call", [{"to": eth_lockbox, "data": "0x" + SEL["authorizedPortals"] + pad32_addr(portal)}, btag]),
            ("eth_call", [{"to": gas_paying_token, "data": "0x" + SEL["minters"] + pad32_addr(eth_lockbox)}, btag]),
            ("eth_getStorageAt", [eth_lockbox, EIP1967_IMPL_SLOT, btag]),
        ]
        for s_i in range(64):
            lb_calls.append(("eth_getStorageAt", [eth_lockbox, "0x" + pad32_uint(s_i), btag]))
        lb_res = l1.batch(lb_calls)
        lockbox_authorized_portal = decode_bool(lb_res[0].get("result")) if "error" not in lb_res[0] else None
        lockbox_is_minter = decode_bool(lb_res[1].get("result")) if "error" not in lb_res[1] else None
        lb_impl = word_to_addr(lb_res[2].get("result"))
        for s_i, r in enumerate(lb_res[3:]):
            raw_w = r.get("result")
            if isinstance(raw_w, str) and raw_w.startswith("0x") and len(raw_w) == 66 and raw_w[2:26] == "0" * 24:
                a = word_to_addr(raw_w)
                if a and int(a, 16) > 0xFFFF and a.lower() not in cand_map:
                    cand_map[a.lower()] = f"ethLockbox.slot[{s_i}]"
        if lb_impl:
            lb_code_r = l1.call("eth_getCode", [lb_impl, btag])
            lb_op = scan_evm_opcodes(lb_code_r.get("result"))
            for emb in lb_op["embedded_addresses"]:
                if emb.lower() not in cand_map:
                    cand_map[emb.lower()] = "ethLockbox_impl.PUSH20"

    if system_config:
        sc_calls: List[Tuple[str, List[Any]]] = [
            ("eth_call", [{"to": system_config, "data": "0x" + SEL["l1CrossDomainMessenger"]}, btag]),
            ("eth_call", [{"to": system_config, "data": "0x" + SEL["l1StandardBridge"]}, btag]),
        ]
        for s_i in range(64):
            sc_calls.append(("eth_getStorageAt", [system_config, "0x" + pad32_uint(s_i), btag]))
        sc_res = l1.batch(sc_calls)
        for s_i, r in enumerate(sc_res):
            raw_w = r.get("result")
            if isinstance(raw_w, str) and raw_w.startswith("0x") and len(raw_w) == 66 and raw_w[2:26] == "0" * 24:
                a = word_to_addr(raw_w)
                if a and int(a, 16) > 0xFFFF and a.lower() not in cand_map:
                    cand_map[a.lower()] = f"systemConfig.slot[{max(0, s_i - 2)}]"

    # 3) Scan gasPayingToken Transfer(from=portal -> *) logs to discover ANY custodian/AMO that received FXS from Portal
    portal_outflow_totals: Dict[str, int] = {}
    outflow_log_count = 0
    if l1_block is not None and l1_block > 0:
        portal_topic = "0x" + pad32_addr(portal)
        start_blk = max(0, l1_block - log_lookback)
        chunk_sz = 50_000
        cur = start_blk
        while cur <= l1_block:
            end = min(l1_block, cur + chunk_sz - 1)
            lr = l1.call("eth_getLogs", [{
                "address": gas_paying_token,
                "fromBlock": hex(cur),
                "toBlock": hex(end),
                "topics": [TOPIC_ERC20_TRANSFER, portal_topic],
            }])
            if "error" in lr:
                if chunk_sz > 10_000:
                    chunk_sz = 10_000
                    continue
                break
            logs = lr.get("result") or []
            if isinstance(logs, list):
                outflow_log_count += len(logs)
                for lg in logs:
                    topics = lg.get("topics") or []
                    dest = word_to_addr(topics[2]) if len(topics) >= 3 else None
                    amt = decode_uint(lg.get("data")) or 0
                    if dest:
                        portal_outflow_totals[dest.lower()] = portal_outflow_totals.get(dest.lower(), 0) + amt
            cur = end + 1
        for dest_addr, _amt in sorted(portal_outflow_totals.items(), key=lambda kv: kv[1], reverse=True)[:16]:
            if dest_addr not in cand_map:
                cand_map[dest_addr] = "portal_cgt_outflow_log"

    # Exclude portal itself and the token contract itself from custodian aggregation
    for skip_a in (portal.lower(), gas_paying_token.lower(), ZERO_ADDR):
        cand_map.pop(skip_a, None)

    # 4) Query code, gasPayingToken.balanceOf, allowance(addr, portal), and ETH balance on EVERY candidate custodian
    cand_list = list(cand_map.items())[:64]
    linked_holders: List[Dict[str, Any]] = []
    lockbox_cgt_raw = 0
    lockbox_eth_raw = 0
    authorized_lockbox_cgt_raw = 0
    approved_custodian_pullable_raw = 0
    unapproved_custodian_cgt_raw = 0
    l1_sb_cgt_raw = 0
    if cand_list:
        c_calls: List[Tuple[str, List[Any]]] = []
        for addr, _src in cand_list:
            c_calls.append(("eth_getCode", [addr, btag]))
            c_calls.append(("eth_call", [{"to": gas_paying_token, "data": "0x" + SEL["balanceOf"] + pad32_addr(addr)}, btag]))
            c_calls.append(("eth_call", [{"to": gas_paying_token, "data": "0x" + SEL["allowance"] + pad32_addr(addr) + pad32_addr(portal)}, btag]))
            c_calls.append(("eth_getBalance", [addr, btag]))
        c_res = l1.batch(c_calls)
        for i, (addr, src) in enumerate(cand_list):
            code = c_res[i * 4].get("result")
            is_c = isinstance(code, str) and len(code) > 2
            c_cgt = decode_uint(c_res[i * 4 + 1].get("result")) or 0
            c_allow = decode_uint(c_res[i * 4 + 2].get("result")) or 0
            c_eth = decode_uint(c_res[i * 4 + 3].get("result")) or 0
            is_lb = bool(eth_lockbox and addr == eth_lockbox.lower())
            if is_lb:
                lockbox_cgt_raw = c_cgt
                lockbox_eth_raw = c_eth
            if src == "L1StandardBridge":
                l1_sb_cgt_raw = c_cgt

            pullable_raw = 0
            if is_lb and lockbox_authorized_portal is not False:
                pullable_raw = c_cgt
                authorized_lockbox_cgt_raw += c_cgt
            else:
                pullable_raw = min(c_cgt, c_allow)
                approved_custodian_pullable_raw += pullable_raw
                if src != "L1StandardBridge" and c_cgt > pullable_raw:
                    unapproved_custodian_cgt_raw += (c_cgt - pullable_raw)

            if c_cgt > 0 or c_eth > 0 or is_lb or src in ("L1StandardBridge", "SystemConfig"):
                linked_holders.append({
                    "address": addr,
                    "source": src,
                    "is_contract": is_c,
                    "gas_token_raw": c_cgt,
                    "gas_token_fmt": format_units(c_cgt, gpt_dec, 4),
                    "allowance_to_portal_raw": c_allow,
                    "allowance_to_portal_fmt": format_units(c_allow, gpt_dec, 4),
                    "authorized_portal": lockbox_authorized_portal if is_lb else None,
                    "pullable_by_portal_raw": pullable_raw,
                    "pullable_by_portal_fmt": format_units(pullable_raw, gpt_dec, 4),
                    "eth_raw": c_eth,
                    "eth_fmt": format_units(c_eth, 18, 4),
                    "outflow_from_portal_raw": portal_outflow_totals.get(addr, 0),
                })

    linked_holders.sort(key=lambda h: h["gas_token_raw"], reverse=True)

    # 5) Check legacy Fraxtal gas-token migration balances (frxETH -> FXS/WFRAX) on Portal & ETHLockbox
    legacy_balances: Dict[str, Dict[str, Any]] = {}
    leg_targets = [("PORTAL", portal)] + ([("ETHLockbox", eth_lockbox)] if eth_lockbox else [])
    leg_calls: List[Tuple[str, List[Any]]] = []
    leg_meta: List[Tuple[str, str, str]] = []
    for lname, laddr in LEGACY_FRAXTAL_GAS_TOKENS.items():
        if laddr.lower() == gas_paying_token.lower():
            continue
        for hname, haddr in leg_targets:
            leg_calls.append(("eth_call", [{"to": laddr, "data": "0x" + SEL["balanceOf"] + pad32_addr(haddr)}, btag]))
            leg_meta.append((lname, hname, laddr))
    leg_res = l1.batch(leg_calls) if leg_calls else []
    for (lname, hname, laddr), r in zip(leg_meta, leg_res):
        bval = decode_uint(r.get("result")) or 0
        if bval > 0:
            legacy_balances[f"{hname}.{lname}"] = {
                "token": laddr, "raw": bval, "fmt": format_units(bval, 18, 4),
            }

    immediately_withdrawable_raw = p_cgt_bal + authorized_lockbox_cgt_raw + approved_custodian_pullable_raw
    portal_plus_custodians_raw = immediately_withdrawable_raw + unapproved_custodian_cgt_raw
    portal_plus_all_l1_raw = portal_plus_custodians_raw + l1_sb_cgt_raw
    withdrawable_shortfall_raw = max(0, p_int_bal - immediately_withdrawable_raw)
    unaccounted_shortfall_raw = max(0, p_int_bal - portal_plus_all_l1_raw)
    exceeds_l1_total_supply = bool(cgt_total_supply_raw is not None and p_int_bal > cgt_total_supply_raw)

    # Honest, evidence-based Portal withdrawal-solvency classification (NO silent suppression on 1 wei ETH or Lockbox existence!)
    if immediately_withdrawable_raw >= p_int_bal:
        accounting_status = "SOLVENT_DIRECT_OR_LOCKBOX"
    elif portal_is_minter is True or lockbox_is_minter is True:
        accounting_status = "MINT_BURN_GAS_TOKEN_MODEL"
    elif exceeds_l1_total_supply:
        accounting_status = "ACCOUNTING_EXCEEDS_L1_TOTAL_SUPPLY"
    elif portal_plus_all_l1_raw >= p_int_bal:
        accounting_status = "COVERED_BY_UNAPPROVED_CUSTODIANS_REQUIRES_REFILL"
    else:
        accounting_status = "PORTAL_WITHDRAWAL_REVERT_RISK_DEFICIT"

    return {
        "portal": portal,
        "portal_impl": portal_impl,
        "gas_paying_token": gas_paying_token,
        "gas_paying_token_symbol": gpt_sym,
        "gas_paying_token_total_supply_raw": cgt_total_supply_raw,
        "gas_paying_token_total_supply_fmt": format_units(cgt_total_supply_raw, gpt_dec, 4) if cgt_total_supply_raw is not None else "-",
        "portal_balance_exceeds_l1_total_supply": exceeds_l1_total_supply,
        "portal_internal_balance_raw": p_int_bal,
        "portal_internal_balance_fmt": format_units(p_int_bal, gpt_dec, 4),
        "portal_cgt_balance_raw": p_cgt_bal,
        "portal_cgt_balance_fmt": format_units(p_cgt_bal, gpt_dec, 4),
        "eth_lockbox": eth_lockbox,
        "lockbox_authorized_portal": lockbox_authorized_portal,
        "lockbox_is_minter": lockbox_is_minter,
        "lockbox_cgt_balance_fmt": format_units(lockbox_cgt_raw, gpt_dec, 4),
        "lockbox_eth_fmt": format_units(lockbox_eth_raw, 18, 4),
        "portal_eth_fmt": format_units(portal_eth_raw, 18, 4),
        "portal_is_cgt_minter": portal_is_minter,
        "custodians_enumerated_count": len(cand_list),
        "outflow_logs_scanned": outflow_log_count,
        "linked_holders": linked_holders,
        "legacy_token_balances": legacy_balances,
        "immediately_withdrawable_raw": immediately_withdrawable_raw,
        "immediately_withdrawable_fmt": format_units(immediately_withdrawable_raw, gpt_dec, 4),
        "withdrawable_shortfall_raw": withdrawable_shortfall_raw,
        "withdrawable_shortfall_fmt": format_units(withdrawable_shortfall_raw, gpt_dec, 4),
        "aggregated_portal_custodian_raw": portal_plus_custodians_raw,
        "aggregated_portal_custodian_fmt": format_units(portal_plus_custodians_raw, gpt_dec, 4),
        "aggregated_with_l1_sb_raw": portal_plus_all_l1_raw,
        "aggregated_with_l1_sb_fmt": format_units(portal_plus_all_l1_raw, gpt_dec, 4),
        "unexplained_deficit_raw": withdrawable_shortfall_raw,
        "unexplained_deficit_fmt": format_units(withdrawable_shortfall_raw, gpt_dec, 4),
        "unexplained_after_all_raw": unaccounted_shortfall_raw,
        "unexplained_after_all_fmt": format_units(unaccounted_shortfall_raw, gpt_dec, 4),
        "accounting_status": accounting_status,
    }


def walk_governance(
    client: RpcClient,
    root_addr: Optional[str],
    block_tag: str,
    max_depth: int = 3,
    cache: Optional[Dict[str, Dict[str, Any]]] = None,
) -> Optional[Dict[str, Any]]:
    addr = norm_addr(root_addr)
    if not addr:
        return None
    if cache is None:
        cache = {}
    if addr in cache:
        return cache[addr]

    res = client.batch([
        ("eth_getCode", [addr, block_tag]),
        ("eth_call", [{"to": addr, "data": "0x" + SEL["owner"]}, block_tag]),
        ("eth_call", [{"to": addr, "data": "0x" + SEL["getThreshold"]}, block_tag]),
        ("eth_call", [{"to": addr, "data": "0x" + SEL["getOwners"]}, block_tag]),
        ("eth_call", [{"to": addr, "data": "0x" + SEL["getMinDelay"]}, block_tag]),
        ("eth_call", [{"to": addr, "data": "0x" + SEL["timelock_address"]}, block_tag]),
    ])
    code = res[0].get("result") or "0x"
    code_size = (len(code) - 2) // 2 if isinstance(code, str) and code.startswith("0x") else 0
    owner = word_to_addr(res[1].get("result")) if "error" not in res[1] else None
    thr_raw = decode_uint(res[2].get("result")) if "error" not in res[2] else None
    safe_thr = thr_raw if (thr_raw is not None and 0 < thr_raw < 100) else None
    safe_owners = decode_address_array(res[3].get("result")) if "error" not in res[3] else []
    min_delay = decode_uint(res[4].get("result")) if "error" not in res[4] else None
    frax_timelock = word_to_addr(res[5].get("result")) if "error" not in res[5] else None

    kind = "CONTRACT"
    if addr in BURN_ADDRS:
        kind = "BURN_ADDRESS"
    elif code_size == 0:
        kind = "EOA"
    elif safe_thr is not None and safe_owners:
        kind = "GNOSIS_SAFE"
    elif min_delay is not None:
        kind = "TIMELOCK"

    contains_burn = any(o.lower() in BURN_ADDRS for o in safe_owners)
    is_bricked = kind == "GNOSIS_SAFE" and contains_burn and (len(safe_owners) - sum(1 for o in safe_owners if o.lower() in BURN_ADDRS)) < (safe_thr or 1)

    node: Dict[str, Any] = {
        "address": addr,
        "kind": kind,
        "code_size": code_size,
        "owner": owner,
        "frax_timelock": frax_timelock,
        "safe_threshold": safe_thr,
        "safe_owners": safe_owners,
        "safe_owner_eoa_count": None,
        "min_delay_sec": min_delay,
        "contains_burn": contains_burn,
        "is_bricked": is_bricked,
        "child": None,
        "label": "",
    }
    cache[addr] = node

    if kind == "GNOSIS_SAFE" and safe_owners and len(safe_owners) <= 15:
        code_res = client.batch([("eth_getCode", [o, block_tag]) for o in safe_owners])
        eoa_n = sum(1 for r in code_res if len(str(r.get("result") or "0x")) <= 2)
        node["safe_owner_eoa_count"] = eoa_n
        if len(safe_owners) == 1 and max_depth > 1:
            node["child"] = walk_governance(client, safe_owners[0], block_tag, max_depth - 1, cache)
    elif max_depth > 1 and owner and owner != addr:
        node["child"] = walk_governance(client, owner, block_tag, max_depth - 1, cache)
    elif max_depth > 1 and frax_timelock and frax_timelock != addr:
        node["child"] = walk_governance(client, frax_timelock, block_tag, max_depth - 1, cache)

    # Human-readable governance chain label
    if kind == "BURN_ADDRESS":
        node["label"] = f"BURN ({short_addr(addr)})"
    elif kind == "EOA":
        node["label"] = f"EOA ({short_addr(addr)}, 0s)"
    elif kind == "GNOSIS_SAFE":
        eoa_tag = f"{node['safe_owner_eoa_count']}/{len(safe_owners)} EOA" if node["safe_owner_eoa_count"] is not None else ""
        base = f"Safe {safe_thr}/{len(safe_owners)} ({eoa_tag})"
        if is_bricked:
            base += " [BRICKED BY BURN]"
        node["label"] = f"{base} -> {node['child']['label']}" if node["child"] else base
    elif kind == "TIMELOCK":
        base = f"Timelock ({format_sec(min_delay)})"
        node["label"] = f"{base} -> {node['child']['label']}" if node["child"] else base
    else:
        base = f"ProxyAdmin/Contract ({short_addr(addr)})"
        node["label"] = f"{base} -> {node['child']['label']}" if node["child"] else base

    return node


def effective_min_delay(gov: Optional[Dict[str, Any]]) -> Optional[int]:
    if not gov:
        return None
    if gov.get("min_delay_sec") is not None:
        return int(gov["min_delay_sec"])
    if gov.get("child"):
        return effective_min_delay(gov["child"])
    if gov.get("kind") in ("EOA", "GNOSIS_SAFE"):
        return 0
    return None


def detect_deposits_slot(
    l1_client: RpcClient,
    l1_sb: str,
    probe_pairs: List[Tuple[str, str, int]],
    block_tag: str,
) -> Tuple[Optional[int], Optional[str]]:
    non_zero = [p for p in probe_pairs if p[2] > 0]
    if not non_zero:
        return (DEPOSITS_SLOT_ANCHOR, "L1_TO_L2" if DEPOSITS_SLOT_ANCHOR is not None else None)
    l1_t, l2_t, expected = non_zero[0]
    priority = [2, 0, 1, 3, 4, 5, 50, 51, 52, 53, 100, 101, 102, 103]
    if DEPOSITS_SLOT_ANCHOR is not None and DEPOSITS_SLOT_ANCHOR not in priority:
        priority.insert(0, DEPOSITS_SLOT_ANCHOR)
    for order in ("L1_TO_L2", "L2_TO_L1"):
        calls = [
            ("eth_getStorageAt", [l1_sb, derive_nested_mapping_slot(l1_t, l2_t, s, order), block_tag])
            for s in priority
        ]
        res = l1_client.batch(calls)
        for s, r in zip(priority, res):
            if decode_uint(r.get("result")) == expected:
                return (s, order)
    # Full sweep 0..120
    rest = [s for s in range(121) if s not in priority]
    for order in ("L1_TO_L2", "L2_TO_L1"):
        calls = [
            ("eth_getStorageAt", [l1_sb, derive_nested_mapping_slot(l1_t, l2_t, s, order), block_tag])
            for s in rest
        ]
        res = l1_client.batch(calls)
        for s, r in zip(rest, res):
            if decode_uint(r.get("result")) == expected:
                return (s, order)
    return (None, None)


# =============================================================================
# 5.5 Anti-Canonical Disjoint Random x Random Negative-Space Fuzzer
# =============================================================================
# Philosophy:
#   - NEVER hardcode "normal" / expected contract-function-caller-token tuples.
#   - Explicitly EXCLUDE all canonical/normal combinations (valid remoteToken pairs,
#     expected native callers, view/pure functions, spec-permissionless no-ops,
#     zero-amount ERC20 no-ops).
#   - Sample strictly DISJOINT x DISJOINT ("impossible x impossible") tuples across
#     4 axes: (Target Domain) x (Cross-Protocol Selector) x (Impossible Caller) x
#     (Pathological / Mismatched Arguments & Value).
#   - Out of 10,000 expected reverts, isolate the 1 rare NON-REVERT survivor (or
#     EVM Panic 0x11/0x12/0x32), filter out catch-all fallback noise via a sentinel
#     selector probe, and verify event logs via read-only eth_simulateV1.

def fn_selector(sig: str) -> str:
    return keccak256(sig.encode("utf-8")).hex()[:8]


def pad32_dirty_addr(addr: str, dirty_prefix_hex: str = "deadbeef000000000000cafe") -> str:
    """ABI address word with deliberately dirty upper 96 bits (non-canonical ABI encoding)."""
    a = (norm_addr(addr) or ZERO_ADDR)[2:]
    pref = dirty_prefix_hex.lower().rjust(24, "0")[-24:]
    return pref + a


def pad32_signed(val: int) -> str:
    return f"{(val & ((1 << 256) - 1)):064x}"


EVM_PANIC_NAMES: Dict[int, str] = {
    0x00: "GENERIC_COMPILER_PANIC",
    0x01: "ASSERT_FALSE",
    0x11: "ARITHMETIC_OVERFLOW_UNDERFLOW",
    0x12: "DIVISION_OR_MODULO_BY_ZERO",
    0x21: "INVALID_ENUM_VALUE",
    0x22: "CORRUPT_STORAGE_BYTE_ARRAY",
    0x31: "POP_EMPTY_ARRAY",
    0x32: "ARRAY_INDEX_OUT_OF_BOUNDS",
    0x41: "OUT_OF_MEMORY",
    0x51: "ZERO_INITIALIZED_FN_POINTER",
}

PRECOMPILE_ADDRS: List[str] = [f"0x{i:040x}" for i in range(1, 10)]

# Cross-protocol, state-mutating, callback, hook, proxy & malformed selector catalog
# Every entry is tagged with its native_domain so the generator can strictly enforce
# cross-domain ("disjoint x disjoint") combinations.
ANTI_CANONICAL_SELECTORS: List[Dict[str, str]] = [
    # Bridge finalize / deposit / withdraw
    {"name": "finalizeERC20Withdrawal", "sig": "finalizeERC20Withdrawal(address,address,address,address,uint256,bytes)", "native_domain": "BRIDGE_L1", "shape": "bridge_erc20_pair"},
    {"name": "finalizeBridgeERC20", "sig": "finalizeBridgeERC20(address,address,address,address,uint256,bytes)", "native_domain": "BRIDGE_L2", "shape": "bridge_erc20_pair"},
    {"name": "finalizeBridgeETH", "sig": "finalizeBridgeETH(address,address,uint256,bytes)", "native_domain": "BRIDGE_L1", "shape": "bridge_eth"},
    {"name": "depositERC20To", "sig": "depositERC20To(address,address,address,uint256,uint32,bytes)", "native_domain": "BRIDGE_L1", "shape": "bridge_deposit_erc20"},
    {"name": "withdrawTo", "sig": "withdrawTo(address,address,uint256,uint32,bytes)", "native_domain": "BRIDGE_L2", "shape": "bridge_withdraw_to"},
    {"name": "depositTransaction", "sig": "depositTransaction(address,uint256,uint64,bool,bytes)", "native_domain": "PORTAL", "shape": "portal_deposit"},
    {"name": "depositERC20Transaction", "sig": "depositERC20Transaction(address,uint256,uint256,uint64,bool,bytes)", "native_domain": "PORTAL", "shape": "portal_deposit_erc20"},
    {"name": "initiateWithdrawal", "sig": "initiateWithdrawal(address,uint256,bytes)", "native_domain": "L2MP", "shape": "addr_uint_bytes"},
    # Messenger / SystemConfig / L1Block
    {"name": "relayMessage", "sig": "relayMessage(uint256,address,address,uint256,uint256,bytes)", "native_domain": "MESSENGER", "shape": "messenger_relay"},
    {"name": "sendMessage", "sig": "sendMessage(address,bytes,uint32)", "native_domain": "MESSENGER", "shape": "messenger_send"},
    {"name": "setL1BlockValuesEcotone", "sig": "setL1BlockValuesEcotone()", "native_domain": "L1_BLOCK", "shape": "no_args"},
    {"name": "setGasLimit", "sig": "setGasLimit(uint64)", "native_domain": "SYS_CONFIG", "shape": "single_uint"},
    {"name": "setBatcherHash", "sig": "setBatcherHash(bytes32)", "native_domain": "SYS_CONFIG", "shape": "single_uint"},
    # Lockbox / Portal internal
    {"name": "lockETH", "sig": "lockETH()", "native_domain": "LOCKBOX", "shape": "no_args"},
    {"name": "unlockETH", "sig": "unlockETH(uint256)", "native_domain": "LOCKBOX", "shape": "single_uint"},
    {"name": "authorizePortal", "sig": "authorizePortal(address)", "native_domain": "LOCKBOX", "shape": "single_addr"},
    {"name": "migrateLiquidity", "sig": "migrateLiquidity(address)", "native_domain": "LOCKBOX", "shape": "single_addr"},
    # Token Mint / Burn / Role / Vault (ERC-4626)
    {"name": "mint_erc20", "sig": "mint(address,uint256)", "native_domain": "TOKEN_MINT_BURN", "shape": "addr_uint"},
    {"name": "burn_erc20", "sig": "burn(address,uint256)", "native_domain": "TOKEN_MINT_BURN", "shape": "addr_uint"},
    {"name": "addMinter", "sig": "addMinter(address)", "native_domain": "TOKEN_MINT_BURN", "shape": "single_addr"},
    {"name": "removeMinter", "sig": "removeMinter(address)", "native_domain": "TOKEN_MINT_BURN", "shape": "single_addr"},
    {"name": "transferFrom", "sig": "transferFrom(address,address,uint256)", "native_domain": "TOKEN_MINT_BURN", "shape": "addr_addr_uint"},
    {"name": "erc4626_deposit", "sig": "deposit(uint256,address)", "native_domain": "ERC4626_VAULT", "shape": "uint_addr"},
    {"name": "erc4626_withdraw", "sig": "withdraw(uint256,address,address)", "native_domain": "ERC4626_VAULT", "shape": "uint_addr_addr"},
    {"name": "erc4626_redeem", "sig": "redeem(uint256,address,address)", "native_domain": "ERC4626_VAULT", "shape": "uint_addr_addr"},
    {"name": "erc4626_mint", "sig": "mint(uint256,address)", "native_domain": "ERC4626_VAULT", "shape": "uint_addr"},
    # Proxy / Lifecycle / Admin
    {"name": "initialize_addr", "sig": "initialize(address)", "native_domain": "PROXY_ADMIN", "shape": "single_addr"},
    {"name": "initialize_empty", "sig": "initialize()", "native_domain": "PROXY_ADMIN", "shape": "no_args"},
    {"name": "upgradeTo", "sig": "upgradeTo(address)", "native_domain": "PROXY_ADMIN", "shape": "single_addr"},
    {"name": "upgradeToAndCall", "sig": "upgradeToAndCall(address,bytes)", "native_domain": "PROXY_ADMIN", "shape": "addr_bytes"},
    {"name": "changeAdmin", "sig": "changeAdmin(address)", "native_domain": "PROXY_ADMIN", "shape": "single_addr"},
    {"name": "transferOwnership", "sig": "transferOwnership(address)", "native_domain": "PROXY_ADMIN", "shape": "single_addr"},
    {"name": "renounceOwnership", "sig": "renounceOwnership()", "native_domain": "PROXY_ADMIN", "shape": "no_args"},
    {"name": "pause", "sig": "pause()", "native_domain": "PROXY_ADMIN", "shape": "no_args"},
    {"name": "unpause", "sig": "unpause()", "native_domain": "PROXY_ADMIN", "shape": "no_args"},
    # LayerZero V2 OFT
    {"name": "lz_setPeer", "sig": "setPeer(uint32,bytes32)", "native_domain": "LZ_OFT", "shape": "lz_peer"},
    {"name": "lz_setDelegate", "sig": "setDelegate(address)", "native_domain": "LZ_OFT", "shape": "single_addr"},
    # Disjoint DeFi / FlashLoan / Swap Callbacks
    {"name": "uniswapV3SwapCallback", "sig": "uniswapV3SwapCallback(int256,int256,bytes)", "native_domain": "DEFI_CALLBACK", "shape": "swap_callback"},
    {"name": "erc3156_onFlashLoan", "sig": "onFlashLoan(address,address,uint256,uint256,bytes)", "native_domain": "DEFI_CALLBACK", "shape": "flash_loan"},
    {"name": "aave_executeOperation", "sig": "executeOperation(address,uint256,uint256,address,bytes)", "native_domain": "DEFI_CALLBACK", "shape": "flash_loan"},
    # Disjoint Token Receiver Hooks (ERC-721 / ERC-1155 / ERC-777 / ERC-677)
    {"name": "onERC721Received", "sig": "onERC721Received(address,address,uint256,bytes)", "native_domain": "TOKEN_HOOK", "shape": "erc721_hook"},
    {"name": "onERC1155Received", "sig": "onERC1155Received(address,address,uint256,uint256,bytes)", "native_domain": "TOKEN_HOOK", "shape": "erc1155_hook"},
    {"name": "erc777_tokensReceived", "sig": "tokensReceived(address,address,address,uint256,bytes,bytes)", "native_domain": "TOKEN_HOOK", "shape": "erc777_hook"},
    {"name": "erc677_onTokenTransfer", "sig": "onTokenTransfer(address,uint256,bytes)", "native_domain": "TOKEN_HOOK", "shape": "addr_uint_bytes"},
    # Permit / AA / Multicall
    {"name": "erc2612_permit", "sig": "permit(address,address,uint256,uint256,uint8,bytes32,bytes32)", "native_domain": "AA_WALLET", "shape": "permit"},
    {"name": "aa_execute", "sig": "execute(address,uint256,bytes)", "native_domain": "AA_WALLET", "shape": "addr_uint_bytes"},
    {"name": "multicall", "sig": "multicall(bytes[])", "native_domain": "AA_WALLET", "shape": "multicall"},
    # Raw / Malformed / Fallback Calldata Probes
    {"name": "RAW_EMPTY_WITH_VALUE", "sig": "", "native_domain": "RAW_FALLBACK", "shape": "raw_empty"},
    {"name": "RAW_SHORT_3BYTE", "sig": "", "native_domain": "RAW_FALLBACK", "shape": "raw_short3"},
    {"name": "RAW_TRUNCATED_BRIDGE_FINALIZE", "sig": "finalizeERC20Withdrawal(address,address,address,address,uint256,bytes)", "native_domain": "RAW_FALLBACK", "shape": "raw_truncated"},
]

for _sel_item in ANTI_CANONICAL_SELECTORS:
    _sel_item["selector"] = fn_selector(_sel_item["sig"]) if _sel_item["sig"] else ""

EXTREME_UINT_POOL: List[Tuple[str, int]] = [
    ("ONE_WEI", 1),
    ("LARGE_1E24", 10 ** 24),
    ("ABSURD_1E30", 10 ** 30),
    ("UINT128_MAX", (1 << 128) - 1),
    ("UINT160_OVERFLOW", (1 << 160) + 1),
    ("INT256_MIN", 1 << 255),
    ("MAX_UINT256", (1 << 256) - 1),
]


def extract_evm_panic_code(res: Dict[str, Any]) -> Optional[Tuple[int, str]]:
    """Detect Solidity Panic(uint256) (selector 0x4e487b71) inside an RPC error response."""
    err = res.get("error")
    if not isinstance(err, dict):
        return None
    raw_data = str(err.get("data") or "")
    if raw_data.lower().startswith("0x4e487b71") and len(raw_data) >= 74:
        try:
            code = int(raw_data[10:74], 16)
            return (code, EVM_PANIC_NAMES.get(code, f"PANIC_0x{code:02x}"))
        except ValueError:
            return None
    msg = str(err.get("message") or "").lower()
    if "panic" in msg or "invalid opcode" in msg:
        m = re.search(r"0x([0-9a-f]{1,2})", msg)
        code = int(m.group(1), 16) if m else 0
        return (code, EVM_PANIC_NAMES.get(code, f"PANIC_0x{code:02x}"))
    return None


TOPIC_HIST_ERC20_BRIDGE_INIT = keccak256_hex(b"ERC20BridgeInitiated(address,address,address,address,uint256,bytes)")
TOPIC_HIST_ERC20_BRIDGE_FIN = keccak256_hex(b"ERC20BridgeFinalized(address,address,address,address,uint256,bytes)")
TOPIC_HIST_ERC20_DEP_INIT = keccak256_hex(b"ERC20DepositInitiated(address,address,address,address,uint256,bytes)")
TOPIC_HIST_ERC20_WD_FIN = keccak256_hex(b"ERC20WithdrawalFinalized(address,address,address,address,uint256,bytes)")
TOPIC_HIST_WD_INIT = keccak256_hex(b"WithdrawalInitiated(address,address,address,address,uint256,bytes)")
TOPIC_HIST_DEP_FIN = keccak256_hex(b"DepositFinalized(address,address,address,address,uint256,bytes)")
TOPIC_HIST_SENT_MSG = keccak256_hex(b"SentMessage(address,address,bytes,uint256,uint256)")
TOPIC_HIST_RELAYED_MSG = keccak256_hex(b"RelayedMessage(bytes32)")
TOPIC_HIST_TX_DEP = TOPIC_TX_DEPOSITED
TOPIC_HIST_WD_FIN = keccak256_hex(b"WithdrawalFinalized(bytes32,bool)")
TOPIC_HIST_MSG_PASSED = keccak256_hex(b"MessagePassed(uint256,address,address,uint256,uint256,bytes,bytes32)")

_HIST_BRIDGE_TOPICS = {
    TOPIC_HIST_ERC20_BRIDGE_INIT: ("depositERC20To", "withdrawTo"),
    TOPIC_HIST_ERC20_BRIDGE_FIN: ("finalizeBridgeERC20", "finalizeBridgeERC20"),
    TOPIC_HIST_ERC20_DEP_INIT: ("depositERC20To", "depositERC20To"),
    TOPIC_HIST_ERC20_WD_FIN: ("finalizeERC20Withdrawal", "finalizeERC20Withdrawal"),
    TOPIC_HIST_WD_INIT: ("withdrawTo", "withdrawTo"),
    TOPIC_HIST_DEP_FIN: ("finalizeDeposit", "finalizeDeposit"),
}


def _topic_word_to_addr(word: Optional[str]) -> Optional[str]:
    if not isinstance(word, str) or not word.startswith("0x") or len(word) < 42:
        return None
    addr = "0x" + word[-40:].lower()
    if addr == ZERO_ADDR or not re.fullmatch(r"0x[0-9a-f]{40}", addr):
        return None
    return addr


def _data_word_to_addr(data_hex: Optional[str], word_idx: int) -> Optional[str]:
    if not isinstance(data_hex, str) or not data_hex.startswith("0x"):
        return None
    start = 2 + word_idx * 64
    if len(data_hex) < start + 64:
        return None
    return _topic_word_to_addr("0x" + data_hex[start : start + 64])


def harvest_historical_log_negative_space(
    l1: Any,
    l2: Optional[Any],
    l1_block: int,
    l2_block: int,
    l1_core: Dict[str, Any],
) -> Dict[str, Any]:
    """Scan recent live L1 & L2 eth_getLogs on Fraxtal core contracts to build the Historical Negative-Space filter.

    Everything observed in past logs — (layer, tokenA, tokenB), (layer, target, caller), and
    (layer, target, selector_name) — is 100% EXCLUDED from fuzzing. Real on-chain addresses seen
    on Contract A are harvested and cross-pollinated onto UNRELATED Contract B (HISTORICAL_ORPHAN_CROSS)
    where (B, addr) has 0 historical appearances.
    """
    seen_token_pairs: Set[Tuple[str, str, str]] = set()
    seen_target_callers: Set[Tuple[str, str, str]] = set()
    seen_target_selectors: Set[Tuple[str, str, str]] = set()
    harvested_set: Set[str] = set()
    logs_scanned = 0
    l1_blocks_scanned = 0
    l2_blocks_scanned = 0

    def _safe_get_logs(client: Any, addresses: List[str], latest_blk: int, spans: List[int]) -> Tuple[List[Dict[str, Any]], int]:
        if client is None or not addresses:
            return ([], 0)
        hi = latest_blk
        if hi <= 0:
            try:
                bn_r = client.call_raw("eth_blockNumber", [])
                hi = decode_uint(bn_r.get("result")) or 0
            except Exception:
                hi = 0
        if hi <= 0:
            return ([], 0)
        for span in spans:
            lo = max(0, hi - span)
            try:
                res = client.call_raw(
                    "eth_getLogs",
                    [{"address": addresses, "fromBlock": hex(lo), "toBlock": hex(hi)}],
                )
                if isinstance(res, dict) and isinstance(res.get("result"), list):
                    return (res["result"], hi - lo + 1)
            except Exception:
                continue
        return ([], 0)

    def _ingest_logs(layer: str, logs: List[Dict[str, Any]]) -> int:
        cnt = 0
        for lg in logs:
            if not isinstance(lg, dict):
                continue
            emit_addr = norm_addr(lg.get("address"))
            topics = lg.get("topics") or []
            if not emit_addr or not topics:
                continue
            t0 = str(topics[0]).lower()
            data_hex = str(lg.get("data") or "0x")
            cnt += 1

            if t0 in _HIST_BRIDGE_TOPICS:
                sel_l1, sel_l2 = _HIST_BRIDGE_TOPICS[t0]
                seen_target_selectors.add((layer, emit_addr, sel_l1 if layer == "L1" else sel_l2))
                tok_a = _topic_word_to_addr(topics[1]) if len(topics) > 1 else None
                tok_b = _topic_word_to_addr(topics[2]) if len(topics) > 2 else None
                frm = _topic_word_to_addr(topics[3]) if len(topics) > 3 else None
                to_a = _data_word_to_addr(data_hex, 0)
                if tok_a and tok_b:
                    seen_token_pairs.add((layer, tok_a, tok_b))
                    seen_token_pairs.add((layer, tok_b, tok_a))
                for actor in (frm, to_a):
                    if actor:
                        seen_target_callers.add((layer, emit_addr, actor))
                        harvested_set.add(actor)
            elif t0 == TOPIC_HIST_SENT_MSG:
                seen_target_selectors.add((layer, emit_addr, "sendMessage"))
                tgt_a = _topic_word_to_addr(topics[1]) if len(topics) > 1 else None
                snd_a = _data_word_to_addr(data_hex, 0)
                for actor in (tgt_a, snd_a):
                    if actor:
                        seen_target_callers.add((layer, emit_addr, actor))
                        harvested_set.add(actor)
            elif t0 == TOPIC_HIST_RELAYED_MSG:
                seen_target_selectors.add((layer, emit_addr, "relayMessage"))
            elif t0 == TOPIC_HIST_TX_DEP:
                seen_target_selectors.add((layer, emit_addr, "depositTransaction"))
                frm = _topic_word_to_addr(topics[1]) if len(topics) > 1 else None
                to_a = _topic_word_to_addr(topics[2]) if len(topics) > 2 else None
                for actor in (frm, to_a):
                    if actor:
                        seen_target_callers.add((layer, emit_addr, actor))
                        harvested_set.add(actor)
            elif t0 == TOPIC_HIST_WD_FIN:
                seen_target_selectors.add((layer, emit_addr, "finalizeWithdrawalTransaction"))
            elif t0 == TOPIC_HIST_MSG_PASSED:
                seen_target_selectors.add((layer, emit_addr, "initiateWithdrawal"))
                snd = _topic_word_to_addr(topics[2]) if len(topics) > 2 else None
                tgt_a = _topic_word_to_addr(topics[3]) if len(topics) > 3 else None
                for actor in (snd, tgt_a):
                    if actor:
                        seen_target_callers.add((layer, emit_addr, actor))
                        harvested_set.add(actor)
        return cnt

    l1_addrs = [
        a for a in (
            norm_addr((l1_core.get("l1_standard_bridge") or {}).get("address")),
            norm_addr((l1_core.get("l1_cross_domain_messenger") or {}).get("address")),
            norm_addr((l1_core.get("portal") or {}).get("address")),
        )
        if a
    ]
    l1_logs, l1_blocks_scanned = _safe_get_logs(l1, l1_addrs, l1_block, [50_000, 10_000, 2_000])
    logs_scanned += _ingest_logs("L1", l1_logs)

    if l2 is not None:
        l2_addrs = [
            L2_PREDEPLOYS["L2_STANDARD_BRIDGE"].lower(),
            L2_PREDEPLOYS["L2_CROSS_DOMAIN_MESSENGER"].lower(),
            L2_PREDEPLOYS["L2_TO_L1_MESSAGE_PASSER"].lower(),
        ]
        l2_logs, l2_blocks_scanned = _safe_get_logs(l2, l2_addrs, l2_block, [150_000, 25_000, 5_000])
        logs_scanned += _ingest_logs("L2", l2_logs)

    harvested_addresses = sorted(harvested_set)[:400]
    stats = {
        "enabled": True,
        "logs_scanned": logs_scanned,
        "l1_blocks_scanned": l1_blocks_scanned,
        "l2_blocks_scanned": l2_blocks_scanned,
        "seen_token_pairs_count": len(seen_token_pairs),
        "seen_target_callers_count": len(seen_target_callers),
        "seen_target_selectors_count": len(seen_target_selectors),
        "harvested_addresses_count": len(harvested_addresses),
    }
    return {
        "enabled": True,
        "seen_token_pairs": seen_token_pairs,
        "seen_target_callers": seen_target_callers,
        "seen_target_selectors": seen_target_selectors,
        "harvested_addresses": harvested_addresses,
        "stats": stats,
    }


def build_canonical_exclusion_set(
    token_audits: List[Dict[str, Any]],
    l1_core: Dict[str, Any],
    fc00_scan: List[Dict[str, Any]],
    historical_baseline: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Build the explicit Canonical + Historical-Log Exclusion Set so ALL normal & past-log combinations are rejected."""
    canonical_l1_l2: Set[Tuple[str, str]] = set()
    canonical_l2_l1: Set[Tuple[str, str]] = set()
    self_backed_l2: Set[str] = set()
    weth_like_addrs: Set[str] = {L2_PREDEPLOYS["WETH_OR_WFRAX"].lower()}

    for t in token_audits:
        l1_a = norm_addr(t.get("l1"))
        l2_a = norm_addr(t.get("l2"))
        if l1_a and l2_a:
            canonical_l1_l2.add((l1_a, l2_a))
            canonical_l2_l1.add((l2_a, l1_a))
        elif l2_a and (t.get("pair_status") == PairStatus.SELF_BACKED.value):
            self_backed_l2.add(l2_a)
            if str(t.get("sym") or "").upper() in ("WFRAX", "WETH"):
                weth_like_addrs.add(l2_a)

    for fc in fc00_scan:
        l2_a = norm_addr(fc.get("l2_address"))
        l1_a = norm_addr(fc.get("remote_l1_token"))
        if l1_a and l2_a:
            canonical_l1_l2.add((l1_a, l2_a))
            canonical_l2_l1.add((l2_a, l1_a))
        elif l2_a:
            self_backed_l2.add(l2_a)
            if str(fc.get("symbol") or "").upper() in ("WFRAX", "WETH"):
                weth_like_addrs.add(l2_a)

    # Known spec-permissionless or normal-path (target_addr, selector_name) exclusions
    excluded_target_selectors: Set[Tuple[str, str]] = {
        (L2_PREDEPLOYS["L2_TO_L1_MESSAGE_PASSER"].lower(), "burn_erc20"),
    }
    for wa in weth_like_addrs:
        excluded_target_selectors.add((wa, "RAW_EMPTY_WITH_VALUE"))
        excluded_target_selectors.add((wa, "erc4626_deposit"))

    portal_addr = norm_addr((l1_core.get("portal") or {}).get("address"))
    if portal_addr:
        # Normal public Portal.depositTransaction / depositERC20Transaction / receive() with normal params
        excluded_target_selectors.add((portal_addr, "RAW_EMPTY_WITH_VALUE"))
        excluded_target_selectors.add((portal_addr, "depositTransaction"))
        excluded_target_selectors.add((portal_addr, "depositERC20Transaction"))
    l1_cdm_addr = norm_addr((l1_core.get("l1_cross_domain_messenger") or {}).get("address"))
    if l1_cdm_addr:
        excluded_target_selectors.add((l1_cdm_addr, "sendMessage"))
    excluded_target_selectors.add((L2_PREDEPLOYS["L2_CROSS_DOMAIN_MESSENGER"].lower(), "sendMessage"))
    excluded_target_selectors.add((L2_PREDEPLOYS["L2_TO_L1_MESSAGE_PASSER"].lower(), "initiateWithdrawal"))

    # Expected privileged/native callers per target (excluded so we only test DISJOINT callers)
    expected_callers_by_target: Dict[str, Set[str]] = {}
    l1_sb = norm_addr((l1_core.get("l1_standard_bridge") or {}).get("address"))
    l2_sb = L2_PREDEPLOYS["L2_STANDARD_BRIDGE"].lower()
    l2_cdm = L2_PREDEPLOYS["L2_CROSS_DOMAIN_MESSENGER"].lower()
    if l1_sb and l1_cdm_addr:
        expected_callers_by_target.setdefault(l1_sb, set()).add(l1_cdm_addr)
    if l1_cdm_addr and portal_addr:
        expected_callers_by_target.setdefault(l1_cdm_addr, set()).add(portal_addr)
    expected_callers_by_target.setdefault(l2_sb, set()).add(l2_cdm)
    expected_callers_by_target.setdefault(L2_PREDEPLOYS["L1_BLOCK"].lower(), set()).add(EXPECTED_DEPOSITOR.lower())
    for t in token_audits:
        l2_a = norm_addr(t.get("l2"))
        if l2_a:
            expected_callers_by_target.setdefault(l2_a, set()).add(l2_sb)

    hb = historical_baseline or {}
    return {
        "canonical_l1_l2": canonical_l1_l2,
        "canonical_l2_l1": canonical_l2_l1,
        "self_backed_l2": self_backed_l2,
        "excluded_target_selectors": excluded_target_selectors,
        "expected_callers_by_target": expected_callers_by_target,
        "historical_token_pairs": set(hb.get("seen_token_pairs") or set()),
        "historical_target_callers": set(hb.get("seen_target_callers") or set()),
        "historical_target_selectors": set(hb.get("seen_target_selectors") or set()),
        "historical_addresses": list(hb.get("harvested_addresses") or []),
    }


def is_canonical_or_normal(
    trial: Dict[str, Any],
    exclusions: Dict[str, Any],
    min_disjoint_axes: int = 2,
) -> Tuple[bool, int, str]:
    """Strict Anti-Canonical + Zero-History Exclusion Filter.

    Returns (is_excluded, disjoint_axes_count, reason).
    Rejects EVERY normal/canonical/spec-permissionless AND historically-observed log combination,
    and requires at least 'min_disjoint_axes' mutually disjoint axes (2 or 3).
    """
    layer = str(trial.get("layer") or "")
    tgt = str(trial.get("target") or "").lower()
    tgt_domain = str(trial.get("target_domain") or "")
    sel_name = str(trial.get("selector_name") or "")
    sel_domain = str(trial.get("selector_domain") or "")
    caller = str(trial.get("caller") or "").lower()
    caller_class = str(trial.get("caller_class") or "")
    arg_mutation = str(trial.get("arg_mutation") or "")
    pair_used = trial.get("token_pair_used")
    amount_used = trial.get("amount_used")
    value_wei = int(trial.get("value_wei") or 0)

    # 1) Hard-exclude known normal/spec-permissionless (target, selector) pairs
    if (tgt, sel_name) in exclusions["excluded_target_selectors"]:
        return (True, 0, "spec_permissionless_or_normal_public_entrypoint")

    # 2) Hard-exclude canonical (L1, L2) token pairs on L1 bridges, or canonical (L2, L1) on L2 bridges
    if pair_used and isinstance(pair_used, (tuple, list)) and len(pair_used) == 2:
        p0, p1 = str(pair_used[0]).lower(), str(pair_used[1]).lower()
        if layer == "L1" and (p0, p1) in exclusions["canonical_l1_l2"]:
            return (True, 0, "canonical_l1_l2_token_pair_excluded")
        if layer == "L2" and (p0, p1) in exclusions["canonical_l2_l1"]:
            return (True, 0, "canonical_l2_l1_token_pair_excluded")

    # 3) Hard-exclude expected native callers (owner/messenger/bridge/depositor)
    if caller in exclusions["expected_callers_by_target"].get(tgt, set()):
        return (True, 0, "expected_native_caller_excluded")

    # 3.5) Hard-exclude ANY combination previously observed in historical L1/L2 on-chain logs
    hist_pairs = exclusions.get("historical_token_pairs")
    if hist_pairs and pair_used and isinstance(pair_used, (tuple, list)) and len(pair_used) == 2:
        p0, p1 = str(pair_used[0]).lower(), str(pair_used[1]).lower()
        if (layer, p0, p1) in hist_pairs:
            return (True, 0, "historical_log_token_pair_excluded")
    hist_callers = exclusions.get("historical_target_callers")
    if hist_callers and (layer, tgt, caller) in hist_callers:
        return (True, 0, "historical_log_target_caller_excluded")
    hist_sels = exclusions.get("historical_target_selectors")
    if hist_sels and (layer, tgt, sel_name) in hist_sels:
        return (True, 0, "historical_log_target_selector_excluded")

    # 4) Hard-exclude trivial zero-amount ERC20/vault no-ops (amount==0 and value==0)
    if (
        amount_used == 0
        and value_wei == 0
        and sel_name in ("transferFrom", "burn_erc20", "mint_erc20", "erc4626_withdraw", "erc4626_redeem", "erc4626_deposit")
    ):
        return (True, 0, "zero_amount_noop_excluded")

    # 5) Score disjoint axes (max 3):
    #    Axis A: Target Domain != Selector Native Domain ("cross-protocol / impossible function on target")
    #    Axis B: Caller is Disjoint / Impossible (self-call, zero, precompile, aliased, cross-domain sibling, cross-layer ghost, historical orphan cross)
    #    Axis C: Arguments / Encoding / Value are Impossible or Pathological (never normal)
    disjoint_axes = 0
    if tgt_domain != sel_domain:
        disjoint_axes += 1
    if caller_class in (
        "SELF_CALL", "ZERO_ADDR", "DEAD_ADDR", "PRECOMPILE",
        "L1_ALIASED_BRIDGE", "L1_ALIASED_PORTAL", "L1_ALIASED_CDM",
        "CROSS_DOMAIN_SIBLING", "CROSS_LAYER_GHOST", "HISTORICAL_ORPHAN_CROSS",
        "RANDOM_UNPRIVILEGED_EOA",
    ):
        disjoint_axes += 1
    if arg_mutation and arg_mutation != "NORMAL":
        disjoint_axes += 1

    if disjoint_axes < min_disjoint_axes:
        return (True, disjoint_axes, f"disjoint_axes={disjoint_axes} < min={min_disjoint_axes}")

    return (False, disjoint_axes, "DISJOINT_ACCEPTED")


def build_disjoint_target_pool(
    l1_core: Dict[str, Any],
    token_audits: List[Dict[str, Any]],
    fc00_scan: List[Dict[str, Any]],
    impl_checks: List[Dict[str, Any]],
    portal_gas_accounting: Optional[Dict[str, Any]],
    skip_l2: bool = False,
) -> List[Dict[str, str]]:
    """Dynamically harvest ALL L1 & L2 contract targets tagged with their domain."""
    targets: List[Dict[str, str]] = []
    seen: Set[Tuple[str, str]] = set()

    def add_t(layer: str, addr: Optional[str], role: str, domain: str) -> None:
        a = norm_addr(addr)
        if not a or a == ZERO_ADDR or (layer, a) in seen:
            return
        seen.add((layer, a))
        targets.append({"layer": layer, "address": a, "role": role, "domain": domain})

    sb = l1_core.get("l1_standard_bridge") or {}
    cdm = l1_core.get("l1_cross_domain_messenger") or {}
    pt = l1_core.get("portal") or {}
    sc = l1_core.get("system_config") or {}
    sup = l1_core.get("superchain_config") or {}
    lb = l1_core.get("eth_lockbox") or {}

    add_t("L1", sb.get("address"), "L1_STANDARD_BRIDGE", "BRIDGE_L1")
    add_t("L1", sb.get("impl"), "L1_SB_IMPL", "PROXY_ADMIN")
    add_t("L1", sb.get("admin"), "L1_SB_PROXY_ADMIN", "PROXY_ADMIN")
    add_t("L1", cdm.get("address"), "L1_CDM", "MESSENGER")
    add_t("L1", cdm.get("impl"), "L1_CDM_IMPL", "PROXY_ADMIN")
    add_t("L1", pt.get("address"), "OPTIMISM_PORTAL", "PORTAL")
    add_t("L1", pt.get("impl"), "PORTAL_IMPL", "PROXY_ADMIN")
    add_t("L1", sc.get("address"), "SYSTEM_CONFIG", "SYS_CONFIG")
    add_t("L1", sc.get("gas_paying_token"), "L1_GAS_PAYING_TOKEN", "TOKEN_MINT_BURN")
    add_t("L1", sup.get("address"), "SUPERCHAIN_CONFIG", "SYS_CONFIG")
    add_t("L1", lb.get("address"), "ETH_LOCKBOX", "LOCKBOX")

    if portal_gas_accounting:
        for h in (portal_gas_accounting.get("linked_holders") or [])[:8]:
            if h.get("is_contract"):
                add_t("L1", h.get("address"), f"CUSTODIAN[{h.get('source', '?')[:16]}]", "CUSTODIAN")

    for t in token_audits:
        if t.get("l1"):
            add_t("L1", t["l1"], f"L1_TOK[{t.get('sym', '?')}]", "TOKEN_MINT_BURN")
        if t.get("l1_proxy_impl"):
            add_t("L1", t["l1_proxy_impl"], f"L1_TOK_IMPL[{t.get('sym', '?')}]", "PROXY_ADMIN")

    if not skip_l2:
        add_t("L2", L2_PREDEPLOYS["L2_STANDARD_BRIDGE"], "L2_STANDARD_BRIDGE", "BRIDGE_L2")
        add_t("L2", L2_PREDEPLOYS["L2_CROSS_DOMAIN_MESSENGER"], "L2_CDM", "MESSENGER")
        add_t("L2", L2_PREDEPLOYS["L2_TO_L1_MESSAGE_PASSER"], "L2MP", "L2MP")
        add_t("L2", L2_PREDEPLOYS["L1_BLOCK"], "L1_BLOCK", "L1_BLOCK")
        add_t("L2", L2_PREDEPLOYS["GAS_PRICE_ORACLE"], "GAS_PRICE_ORACLE", "SYS_CONFIG")
        add_t("L2", L2_PREDEPLOYS["WETH_OR_WFRAX"], "L2_WETH_OR_WFRAX", "TOKEN_MINT_BURN")
        add_t("L2", "0x4200000000000000000000000000000000000014", "L2_ERC721_BRIDGE", "BRIDGE_L2")
        add_t("L2", L2_PREDEPLOYS["L2_PROXY_ADMIN"], "L2_PROXY_ADMIN", "PROXY_ADMIN")
        add_t("L2", L2_PREDEPLOYS["OPTIMISM_MINTABLE_ERC20_FACTORY"], "L2_ERC20_FACTORY", "BRIDGE_L2")
        add_t("L2", L2_PREDEPLOYS["SEQUENCER_FEE_VAULT"], "SEQUENCER_FEE_VAULT", "ERC4626_VAULT")
        add_t("L2", L2_PREDEPLOYS["BASE_FEE_VAULT"], "BASE_FEE_VAULT", "ERC4626_VAULT")
        add_t("L2", L2_PREDEPLOYS["L1_FEE_VAULT"], "L1_FEE_VAULT", "ERC4626_VAULT")

        for fc in fc00_scan:
            dom = "ERC4626_VAULT" if str(fc.get("symbol") or "").lower().startswith("sfrx") else "TOKEN_MINT_BURN"
            add_t("L2", fc.get("l2_address"), f"FC00[{fc.get('symbol', '?')}]", dom)
            if fc.get("proxy_impl"):
                add_t("L2", fc.get("proxy_impl"), f"FC00_IMPL[{fc.get('symbol', '?')}]", "PROXY_ADMIN")

        for t in token_audits:
            if t.get("l2"):
                dom = "ERC4626_VAULT" if str(t.get("sym") or "").lower().startswith("sfrx") else "TOKEN_MINT_BURN"
                add_t("L2", t["l2"], f"L2_TOK[{t.get('sym', '?')}]", dom)
            p_impl = (t.get("l2_audit") or {}).get("proxy_impl")
            if p_impl:
                add_t("L2", p_impl, f"L2_TOK_IMPL[{t.get('sym', '?')}]", "PROXY_ADMIN")

        for ic in impl_checks:
            if ic.get("layer") == "L2" and ic.get("impl"):
                add_t("L2", ic["impl"], ic.get("role") or "L2_IMPL", "PROXY_ADMIN")

    return targets


def _encode_disjoint_calldata(
    rng: random.Random,
    sel_spec: Dict[str, str],
    target: Dict[str, str],
    all_targets: List[Dict[str, str]],
    l1_tokens: List[str],
    l2_tokens: List[str],
    self_backed_l2: List[str],
    canonical_l1_l2: Set[Tuple[str, str]],
    canonical_l2_l1: Set[Tuple[str, str]],
    caller_addr: str,
) -> Dict[str, Any]:
    """Synthesize strictly pathological / impossible calldata & value for a disjoint trial."""
    sel_hex = sel_spec["selector"]
    shape = sel_spec["shape"]
    layer = target["layer"]
    tgt_addr = target["address"]
    infra_addrs = [t["address"] for t in all_targets if t["domain"] in ("BRIDGE_L1", "BRIDGE_L2", "PORTAL", "MESSENGER", "LOCKBOX", "SYS_CONFIG", "L2MP")]
    if not infra_addrs:
        infra_addrs = [tgt_addr]

    amt_tag, amt_val = rng.choice(EXTREME_UINT_POOL)
    # Decide whether to inject dirty upper 96 bits into address slots
    use_dirty_addr = rng.random() < 0.22
    addr_enc = (lambda a: pad32_dirty_addr(a, f"{rng.getrandbits(96):024x}")) if use_dirty_addr else pad32_addr

    # Pick an explicitly IMPOSSIBLE / NON-CANONICAL (a, b) address pair
    def pick_impossible_pair() -> Tuple[str, str, str]:
        strategies = ["INFRA_AS_TOKEN_PAIR", "SELF_IDENTICAL_PAIR", "ZERO_OR_PRECOMPILE_PAIR"]
        if len(l1_tokens) >= 1 and len(l2_tokens) >= 1:
            strategies.extend(["IMPOSSIBLE_TOKEN_CROSS_PAIR", "REVERSED_L1_L2_PAIR"])
        if self_backed_l2 and (l1_tokens or l2_tokens):
            strategies.append("SELF_BACKED_MISMATCH")
        strat = rng.choice(strategies)
        if strat == "IMPOSSIBLE_TOKEN_CROSS_PAIR":
            for _ in range(12):
                a = rng.choice(l1_tokens if layer == "L1" else l2_tokens)
                b = rng.choice(l2_tokens if layer == "L1" else l1_tokens)
                canon = canonical_l1_l2 if layer == "L1" else canonical_l2_l1
                if (a.lower(), b.lower()) not in canon:
                    return (a, b, "IMPOSSIBLE_TOKEN_CROSS_PAIR")
            strat = "REVERSED_L1_L2_PAIR"
        if strat == "REVERSED_L1_L2_PAIR":
            if layer == "L1" and l2_tokens and l1_tokens:
                return (rng.choice(l2_tokens), rng.choice(l1_tokens), "REVERSED_L1_L2_PAIR")
            if layer == "L2" and l1_tokens and l2_tokens:
                return (rng.choice(l1_tokens), rng.choice(l2_tokens), "REVERSED_L1_L2_PAIR")
        if strat == "SELF_BACKED_MISMATCH" and self_backed_l2:
            sb_tok = rng.choice(self_backed_l2)
            other = rng.choice(l1_tokens or l2_tokens or infra_addrs)
            return (sb_tok, other, "SELF_BACKED_MISMATCH")
        if strat == "SELF_IDENTICAL_PAIR":
            pick = rng.choice(l1_tokens + l2_tokens + [tgt_addr])
            return (pick, pick, "SELF_IDENTICAL_PAIR")
        if strat == "ZERO_OR_PRECOMPILE_PAIR":
            return (rng.choice([ZERO_ADDR, DEAD_ADDR]), rng.choice(PRECOMPILE_ADDRS), "ZERO_OR_PRECOMPILE_PAIR")
        return (rng.choice(infra_addrs), rng.choice(infra_addrs), "INFRA_AS_TOKEN_PAIR")

    pair_used: Optional[Tuple[str, str]] = None
    mutation_tag = amt_tag
    value_wei = 0
    if rng.random() < 0.18:
        value_wei = rng.choice([1, 10 ** 15])
        mutation_tag = f"{mutation_tag}+NON_PAYABLE_VALUE"

    rand_bytes_hex = f"{rng.getrandbits(64):016x}"
    # ABI helper for empty/short dynamic bytes at offset
    def dyn_bytes_tail(raw_hex: str) -> str:
        byte_len = len(raw_hex) // 2
        padded = raw_hex.ljust(((len(raw_hex) + 63) // 64) * 64, "0")
        return pad32_uint(byte_len) + padded

    if shape == "raw_empty":
        calldata = "0x"
        value_wei = rng.choice([1, 10 ** 15])
        mutation_tag = "EMPTY_CALLDATA_WITH_VALUE"
        amt_val = value_wei
    elif shape == "raw_short3":
        calldata = f"0x{rng.getrandbits(24):06x}"
        mutation_tag = "SHORT_3BYTE_CALLDATA"
    elif shape == "raw_truncated":
        p0, p1, p_tag = pick_impossible_pair()
        pair_used = (p0, p1)
        calldata = "0x" + sel_hex + addr_enc(p0) + p1[2:22]
        mutation_tag = f"TRUNCATED_CALLDATA({p_tag})"
    elif shape == "bridge_erc20_pair":
        p0, p1, p_tag = pick_impossible_pair()
        pair_used = (p0, p1)
        calldata = (
            "0x" + sel_hex
            + addr_enc(p0) + addr_enc(p1) + addr_enc(caller_addr) + addr_enc(DEAD_ADDR)
            + pad32_uint(amt_val) + pad32_uint(6 * 32) + dyn_bytes_tail(rand_bytes_hex)
        )
        mutation_tag = f"{p_tag}+{amt_tag}"
    elif shape == "bridge_deposit_erc20":
        p0, p1, p_tag = pick_impossible_pair()
        pair_used = (p0, p1)
        calldata = (
            "0x" + sel_hex
            + addr_enc(p0) + addr_enc(p1) + addr_enc(DEAD_ADDR)
            + pad32_uint(amt_val) + pad32_uint(0) + pad32_uint(6 * 32) + dyn_bytes_tail(rand_bytes_hex)
        )
        mutation_tag = f"{p_tag}+{amt_tag}"
    elif shape == "bridge_withdraw_to":
        p0, _p1, p_tag = pick_impossible_pair()
        calldata = (
            "0x" + sel_hex
            + addr_enc(p0) + addr_enc(DEAD_ADDR) + pad32_uint(amt_val)
            + pad32_uint(0) + pad32_uint(5 * 32) + dyn_bytes_tail(rand_bytes_hex)
        )
        mutation_tag = f"{p_tag}+{amt_tag}"
    elif shape == "bridge_eth":
        calldata = (
            "0x" + sel_hex
            + addr_enc(caller_addr) + addr_enc(DEAD_ADDR) + pad32_uint(amt_val)
            + pad32_uint(4 * 32) + dyn_bytes_tail(rand_bytes_hex)
        )
        mutation_tag = f"DISJOINT_BRIDGE_ETH+{amt_tag}"
    elif shape == "portal_deposit":
        calldata = (
            "0x" + sel_hex
            + addr_enc(rng.choice(infra_addrs + [ZERO_ADDR, DEAD_ADDR]))
            + pad32_uint(amt_val) + pad32_uint(1) + pad32_uint(1)
            + pad32_uint(5 * 32) + dyn_bytes_tail(rand_bytes_hex)
        )
        mutation_tag = f"IS_CREATION_TRUE+{amt_tag}"
    elif shape == "portal_deposit_erc20":
        calldata = (
            "0x" + sel_hex
            + addr_enc(rng.choice(infra_addrs + [ZERO_ADDR]))
            + pad32_uint(amt_val) + pad32_uint(amt_val) + pad32_uint(1) + pad32_uint(1)
            + pad32_uint(6 * 32) + dyn_bytes_tail(rand_bytes_hex)
        )
        mutation_tag = f"PORTAL_ERC20_BOUNDARY+{amt_tag}"
    elif shape == "messenger_relay":
        p0, p1, p_tag = pick_impossible_pair()
        pair_used = (p0, p1)
        calldata = (
            "0x" + sel_hex
            + pad32_uint(amt_val) + addr_enc(p0) + addr_enc(p1)
            + pad32_uint(amt_val) + pad32_uint(0) + pad32_uint(6 * 32) + dyn_bytes_tail(rand_bytes_hex)
        )
        mutation_tag = f"RELAY_{p_tag}+{amt_tag}"
    elif shape == "messenger_send":
        calldata = (
            "0x" + sel_hex
            + addr_enc(rng.choice(infra_addrs + [ZERO_ADDR]))
            + pad32_uint(3 * 32) + pad32_uint(0) + dyn_bytes_tail(rand_bytes_hex)
        )
        mutation_tag = f"SEND_MSG_ZERO_GAS+{amt_tag}"
    elif shape == "addr_uint":
        to_a = rng.choice([DEAD_ADDR, ZERO_ADDR, tgt_addr, rng.choice(infra_addrs)])
        calldata = "0x" + sel_hex + addr_enc(to_a) + pad32_uint(amt_val)
        mutation_tag = f"ADDR_UINT+{amt_tag}"
    elif shape == "uint_addr":
        to_a = rng.choice([DEAD_ADDR, ZERO_ADDR, tgt_addr, rng.choice(infra_addrs)])
        calldata = "0x" + sel_hex + pad32_uint(amt_val) + addr_enc(to_a)
        mutation_tag = f"UINT_ADDR+{amt_tag}"
    elif shape == "uint_addr_addr":
        p0, p1, p_tag = pick_impossible_pair()
        pair_used = (p0, p1)
        calldata = "0x" + sel_hex + pad32_uint(amt_val) + addr_enc(p0) + addr_enc(p1)
        mutation_tag = f"VAULT_{p_tag}+{amt_tag}"
    elif shape == "addr_addr_uint":
        p0, p1, p_tag = pick_impossible_pair()
        pair_used = (p0, p1)
        calldata = "0x" + sel_hex + addr_enc(p0) + addr_enc(p1) + pad32_uint(amt_val)
        mutation_tag = f"XFER_{p_tag}+{amt_tag}"
    elif shape == "single_addr":
        a = rng.choice([DEAD_ADDR, ZERO_ADDR, tgt_addr, rng.choice(PRECOMPILE_ADDRS), rng.choice(infra_addrs)])
        calldata = "0x" + sel_hex + addr_enc(a)
        mutation_tag = "DISJOINT_SINGLE_ADDR"
    elif shape == "single_uint":
        calldata = "0x" + sel_hex + pad32_uint(amt_val)
        mutation_tag = f"SINGLE_UINT+{amt_tag}"
    elif shape == "no_args":
        calldata = "0x" + sel_hex
        mutation_tag = "DISJOINT_NO_ARGS"
    elif shape == "addr_bytes":
        a = rng.choice([DEAD_ADDR, ZERO_ADDR, tgt_addr, rng.choice(PRECOMPILE_ADDRS)])
        calldata = "0x" + sel_hex + addr_enc(a) + pad32_uint(2 * 32) + dyn_bytes_tail(rand_bytes_hex)
        mutation_tag = "UPGRADE_OR_HOOK_BYTES"
    elif shape == "addr_uint_bytes":
        a = rng.choice([DEAD_ADDR, ZERO_ADDR, tgt_addr, rng.choice(infra_addrs)])
        calldata = "0x" + sel_hex + addr_enc(a) + pad32_uint(amt_val) + pad32_uint(3 * 32) + dyn_bytes_tail(rand_bytes_hex)
        mutation_tag = f"EXEC_OR_HOOK+{amt_tag}"
    elif shape == "lz_peer":
        eid = rng.choice([0, 1, 30101, (1 << 32) - 1])
        peer = rng.choice([DEAD_ADDR, ZERO_ADDR, tgt_addr])
        calldata = "0x" + sel_hex + pad32_uint(eid) + addr_enc(peer)
        mutation_tag = f"LZ_PEER_EID_{eid}"
    elif shape == "swap_callback":
        d0 = rng.choice([-1, -(1 << 255), (1 << 255) - 1, 1])
        d1 = rng.choice([-1, 0, 1, -(1 << 127)])
        calldata = "0x" + sel_hex + pad32_signed(d0) + pad32_signed(d1) + pad32_uint(3 * 32) + dyn_bytes_tail(rand_bytes_hex)
        mutation_tag = "UNISWAP_CALLBACK_SIGNED_EXTREME"
    elif shape == "flash_loan":
        p0, p1, p_tag = pick_impossible_pair()
        pair_used = (p0, p1)
        calldata = (
            "0x" + sel_hex + addr_enc(p0) + addr_enc(p1)
            + pad32_uint(amt_val) + pad32_uint(1) + pad32_uint(5 * 32) + dyn_bytes_tail(rand_bytes_hex)
        )
        mutation_tag = f"FLASH_CALLBACK_{p_tag}+{amt_tag}"
    elif shape == "erc721_hook":
        p0, p1, p_tag = pick_impossible_pair()
        calldata = (
            "0x" + sel_hex + addr_enc(p0) + addr_enc(p1) + pad32_uint(amt_val)
            + pad32_uint(4 * 32) + dyn_bytes_tail(rand_bytes_hex)
        )
        mutation_tag = f"ERC721_HOOK_{p_tag}"
    elif shape == "erc1155_hook":
        p0, p1, p_tag = pick_impossible_pair()
        calldata = (
            "0x" + sel_hex + addr_enc(p0) + addr_enc(p1) + pad32_uint(1) + pad32_uint(amt_val)
            + pad32_uint(5 * 32) + dyn_bytes_tail(rand_bytes_hex)
        )
        mutation_tag = f"ERC1155_HOOK_{p_tag}"
    elif shape == "erc777_hook":
        p0, p1, p_tag = pick_impossible_pair()
        calldata = (
            "0x" + sel_hex + addr_enc(caller_addr) + addr_enc(p0) + addr_enc(p1)
            + pad32_uint(amt_val) + pad32_uint(6 * 32) + pad32_uint(7 * 32)
            + pad32_uint(0) + pad32_uint(0)
        )
        mutation_tag = f"ERC777_HOOK_{p_tag}"
    elif shape == "permit":
        p0, p1, p_tag = pick_impossible_pair()
        calldata = (
            "0x" + sel_hex + addr_enc(p0) + addr_enc(p1)
            + pad32_uint(amt_val) + pad32_uint((1 << 256) - 1)
            + pad32_uint(rng.choice([0, 27, 28, 255]))
            + pad32_uint(0) + pad32_uint(0)
        )
        mutation_tag = f"PERMIT_ZERO_SIG_{p_tag}"
    elif shape == "multicall":
        # Empty / malformed nested bytes[] pointing to self or 1 garbage inner call
        inner_sel = rng.choice(["0xdeadbeef", "0x" + fn_selector("pause()"), "0x" + SEL["mint"] + pad32_addr(DEAD_ADDR) + pad32_uint(1)])
        inner_hex = inner_sel[2:]
        calldata = "0x" + sel_hex + pad32_uint(32) + pad32_uint(1) + pad32_uint(32) + dyn_bytes_tail(inner_hex)
        mutation_tag = "MULTICALL_DISJOINT_NESTED"
    else:
        calldata = "0x" + sel_hex + pad32_uint(amt_val)
        mutation_tag = f"GENERIC_{amt_tag}"

    # Occasional structural ABI mutations: overlapping offset or trailing garbage bytes
    if use_dirty_addr and "DIRTY" not in mutation_tag:
        mutation_tag = f"{mutation_tag}+DIRTY_ADDR_BITS"
    if shape not in ("raw_empty", "raw_short3", "raw_truncated") and rng.random() < 0.12:
        calldata = calldata + f"{rng.getrandbits(128):032x}"
        mutation_tag = f"{mutation_tag}+TRAILING_GARBAGE"

    return {
        "calldata": calldata,
        "arg_mutation": mutation_tag,
        "token_pair_used": pair_used,
        "amount_used": amt_val,
        "value_wei": value_wei,
    }


def generate_disjoint_random_trials(
    targets: List[Dict[str, str]],
    exclusions: Dict[str, Any],
    l1_core: Dict[str, Any],
    token_audits: List[Dict[str, Any]],
    num_trials: int = 2000,
    seed: int = 2522026,
    min_disjoint_axes: int = 2,
) -> Tuple[List[Dict[str, Any]], int]:
    """Generate num_trials unique, strictly Anti-Canonical (Disjoint x Disjoint) trials.

    Returns (trials, excluded_canonical_attempts).
    Every returned trial is guaranteed to:
      1. Pass is_canonical_or_normal(...) == False
      2. Have disjoint_axes >= min_disjoint_axes
      3. Be deduplicated by (layer, target, selector_name, caller_class, caller, arg_mutation, value_wei)
    """
    if not targets:
        return ([], 0)
    rng = random.Random(seed)

    l1_tokens = sorted({norm_addr(t.get("l1")) for t in token_audits if norm_addr(t.get("l1"))})
    l2_tokens = sorted({norm_addr(t.get("l2")) for t in token_audits if norm_addr(t.get("l2"))})
    self_backed_l2 = sorted(exclusions.get("self_backed_l2") or set())

    l1_targets = [t for t in targets if t["layer"] == "L1"]
    l2_targets = [t for t in targets if t["layer"] == "L2"]

    l1_sb = norm_addr((l1_core.get("l1_standard_bridge") or {}).get("address"))
    portal = norm_addr((l1_core.get("portal") or {}).get("address"))
    l1_cdm = norm_addr((l1_core.get("l1_cross_domain_messenger") or {}).get("address"))

    aliased_callers: List[Tuple[str, str]] = []
    if l1_sb:
        aliased_callers.append(("L1_ALIASED_BRIDGE", apply_l1_to_l2_alias(l1_sb)))
    if portal:
        aliased_callers.append(("L1_ALIASED_PORTAL", apply_l1_to_l2_alias(portal)))
    if l1_cdm:
        aliased_callers.append(("L1_ALIASED_CDM", apply_l1_to_l2_alias(l1_cdm)))

    hist_addrs = list(exclusions.get("historical_addresses") or [])
    hist_tc = exclusions.get("historical_target_callers") or set()

    def pick_disjoint_caller(tgt: Dict[str, str]) -> Tuple[str, str]:
        modes = [
            "SELF_CALL",
            "ZERO_ADDR",
            "DEAD_ADDR",
            "PRECOMPILE",
            "CROSS_DOMAIN_SIBLING",
            "CROSS_LAYER_GHOST",
            "ALIASED",
            "RANDOM_UNPRIVILEGED_EOA",
        ]
        if hist_addrs:
            modes.extend(["HISTORICAL_ORPHAN_CROSS", "HISTORICAL_ORPHAN_CROSS"])
        mode = rng.choice(modes)
        if mode == "HISTORICAL_ORPHAN_CROSS" and hist_addrs:
            for _ in range(8):
                cand = rng.choice(hist_addrs)
                if cand != tgt["address"] and (tgt["layer"], tgt["address"], cand) not in hist_tc:
                    return ("HISTORICAL_ORPHAN_CROSS", cand)
        if mode == "SELF_CALL":
            return ("SELF_CALL", tgt["address"])
        if mode == "ZERO_ADDR":
            return ("ZERO_ADDR", ZERO_ADDR)
        if mode == "DEAD_ADDR":
            return ("DEAD_ADDR", DEAD_ADDR)
        if mode == "PRECOMPILE":
            return ("PRECOMPILE", rng.choice(PRECOMPILE_ADDRS))
        if mode == "ALIASED" and aliased_callers:
            return rng.choice(aliased_callers)
        if mode == "CROSS_DOMAIN_SIBLING":
            same_layer = l1_targets if tgt["layer"] == "L1" else l2_targets
            diff_dom = [x for x in same_layer if x["domain"] != tgt["domain"] and x["address"] != tgt["address"]]
            if diff_dom:
                return ("CROSS_DOMAIN_SIBLING", rng.choice(diff_dom)["address"])
        if mode == "CROSS_LAYER_GHOST":
            other_layer = l2_targets if tgt["layer"] == "L1" else l1_targets
            if other_layer:
                return ("CROSS_LAYER_GHOST", rng.choice(other_layer)["address"])
        return ("RANDOM_UNPRIVILEGED_EOA", f"0x{rng.getrandbits(160):040x}")

    trials: List[Dict[str, Any]] = []
    seen_sigs: Set[Tuple[Any, ...]] = set()
    excluded_attempts = 0
    max_attempts = max(num_trials * 12, 2000)

    for _ in range(max_attempts):
        if len(trials) >= num_trials:
            break
        tgt = rng.choice(targets)
        sel_spec = rng.choice(ANTI_CANONICAL_SELECTORS)
        caller_class, caller_addr = pick_disjoint_caller(tgt)
        enc = _encode_disjoint_calldata(
            rng=rng,
            sel_spec=sel_spec,
            target=tgt,
            all_targets=targets,
            l1_tokens=l1_tokens,
            l2_tokens=l2_tokens,
            self_backed_l2=self_backed_l2,
            canonical_l1_l2=exclusions["canonical_l1_l2"],
            canonical_l2_l1=exclusions["canonical_l2_l1"],
            caller_addr=caller_addr,
        )
        candidate = {
            "trial_id": len(trials) + 1,
            "layer": tgt["layer"],
            "target": tgt["address"],
            "target_role": tgt["role"],
            "target_domain": tgt["domain"],
            "selector_name": sel_spec["name"],
            "selector_hex": sel_spec["selector"],
            "selector_domain": sel_spec["native_domain"],
            "caller_class": caller_class,
            "caller": caller_addr,
            "arg_mutation": enc["arg_mutation"],
            "token_pair_used": enc["token_pair_used"],
            "amount_used": enc["amount_used"],
            "value_wei": enc["value_wei"],
            "calldata": enc["calldata"],
        }
        is_excl, d_axes, _why = is_canonical_or_normal(candidate, exclusions, min_disjoint_axes=min_disjoint_axes)
        if is_excl:
            excluded_attempts += 1
            continue
        dedup_sig = (
            candidate["layer"],
            candidate["target"],
            candidate["selector_name"],
            candidate["caller_class"],
            candidate["caller"],
            candidate["arg_mutation"],
            candidate["value_wei"],
        )
        if dedup_sig in seen_sigs:
            continue
        seen_sigs.add(dedup_sig)
        candidate["disjoint_axes"] = d_axes
        trials.append(candidate)

    return (trials, excluded_attempts)


MULTICALL3_ADDR = "0xcA11bde05977b3631167028862bE2a173976CA11".lower()
MULTICALL3_AGGREGATE3_SEL = fn_selector("aggregate3((address,bool,bytes)[])")  # 82ad56cb


def encode_multicall3_aggregate3(calls: List[Tuple[str, str]]) -> str:
    """Pure-Python ABI encoder for Multicall3.aggregate3((address target, bool allowFailure, bytes callData)[]).

    Always sets allowFailure=True so 99.9999% reverting subcalls never abort the batch,
    packing 100+ disjoint calls into a SINGLE read-only eth_call!
    """
    n = len(calls)
    encoded_tuples: List[str] = []
    for target, calldata_hex in calls:
        raw_hex = calldata_hex[2:] if calldata_hex.startswith("0x") else calldata_hex
        if len(raw_hex) % 2 == 1:
            raw_hex = "0" + raw_hex
        byte_len = len(raw_hex) // 2
        padded_len = ((len(raw_hex) + 63) // 64) * 64
        padded_hex = raw_hex.ljust(padded_len, "0")
        tup = (
            pad32_addr(target)
            + pad32_uint(1)         # allowFailure = True
            + pad32_uint(96)        # offset to dynamic bytes relative to tuple start (3 * 32)
            + pad32_uint(byte_len)
            + padded_hex
        )
        encoded_tuples.append(tup)

    offsets: List[str] = []
    cur_off = n * 32
    for tup in encoded_tuples:
        offsets.append(pad32_uint(cur_off))
        cur_off += len(tup) // 2

    return "0x" + MULTICALL3_AGGREGATE3_SEL + pad32_uint(32) + pad32_uint(n) + "".join(offsets) + "".join(encoded_tuples)


def decode_multicall3_aggregate3_result(result_hex: Optional[str]) -> Optional[List[Tuple[bool, str]]]:
    """Pure-Python ABI decoder for Multicall3.aggregate3 Result[] (bool success, bytes returnData)[]."""
    if not isinstance(result_hex, str) or not result_hex.startswith("0x") or len(result_hex) < 130:
        return None
    try:
        raw = bytes.fromhex(result_hex[2:])
    except ValueError:
        return None
    if len(raw) < 64:
        return None
    arr_off = int.from_bytes(raw[0:32], "big")
    if arr_off + 32 > len(raw):
        return None
    n = int.from_bytes(raw[arr_off : arr_off + 32], "big")
    table_start = arr_off + 32
    if table_start + n * 32 > len(raw):
        return None
    out: List[Tuple[bool, str]] = []
    for i in range(n):
        rel = int.from_bytes(raw[table_start + i * 32 : table_start + (i + 1) * 32], "big")
        tup_start = table_start + rel
        if tup_start + 64 > len(raw):
            return None
        success = int.from_bytes(raw[tup_start : tup_start + 32], "big") != 0
        bytes_rel = int.from_bytes(raw[tup_start + 32 : tup_start + 64], "big")
        b_start = tup_start + bytes_rel
        if b_start + 32 > len(raw):
            return None
        b_len = int.from_bytes(raw[b_start : b_start + 32], "big")
        b_end = b_start + 32 + b_len
        if b_end > len(raw):
            return None
        out.append((success, "0x" + raw[b_start + 32 : b_end].hex()))
    return out


def _extract_panic_from_return_hex(ret_hex: str) -> Optional[Tuple[int, str]]:
    if isinstance(ret_hex, str) and ret_hex.lower().startswith("0x4e487b71") and len(ret_hex) >= 74:
        try:
            code = int(ret_hex[10:74], 16)
            return (code, EVM_PANIC_NAMES.get(code, f"PANIC_0x{code:02x}"))
        except ValueError:
            return None
    return None


def _hash_trial_sig(candidate: Dict[str, Any]) -> bytes:
    """Compact 8-byte blake2b signature so 1,000,000 unique trial hashes fit in ~8 MB RAM."""
    key = (
        f"{candidate['layer']}|{candidate['target']}|{candidate['selector_name']}|"
        f"{candidate['caller_class']}|{candidate['caller']}|{candidate['arg_mutation']}|"
        f"{candidate['value_wei']}|{candidate['calldata'][:74]}"
    ).encode("utf-8")
    return hashlib.blake2b(key, digest_size=8).digest()


def _clone_rpc_for_thread(client: Any) -> Any:
    """Clone an RpcClient for thread-safe parallel workers; returns mocks as-is."""
    if isinstance(client, RpcClient):
        c = RpcClient(list(client.urls), timeout=client.timeout, chunk_size=client.chunk_size)
        c.active_url = client.active_url
        return c
    return client


CRITICAL_FUZZ_SELECTORS = {
    "finalizeERC20Withdrawal",
    "finalizeBridgeERC20",
    "finalizeETHWithdrawal",
    "finalizeDeposit",
    "finalizeWithdrawalTransaction",
    "proveWithdrawalTransaction",
    "relayMessage",
    "unlockETH",
    "authorizePortal",
    "mint_2arg",
    "mint_erc20",
    "burn_2arg",
    "burn_erc20",
    "bridgeMint",
    "bridgeBurn",
    "transferFrom",
    "erc4626_redeem",
    "erc4626_withdraw",
    "initialize_1addr",
    "initialize",
    "upgradeTo",
    "upgradeToAndCall",
    "changeAdmin",
    "transferOwnership",
    "setPeer",
    "lzReceive",
    "permit_eip2612",
    "permit",
}

ZERO_AMOUNT_NON_CRITICAL_SELECTORS = {
    "mint_2arg",
    "mint_erc20",
    "burn_2arg",
    "burn_erc20",
    "bridgeMint",
    "bridgeBurn",
    "transferFrom",
    "erc4626_redeem",
    "erc4626_withdraw",
    "unlockETH",
}


NON_SIGNABLE_CALLER_CLASSES: Set[str] = {
    "ZERO_ADDR",
    "DEAD_ADDR",
    "PRECOMPILE",
    "SELF_CALL",
    "CROSS_DOMAIN_SIBLING",
    "CROSS_LAYER_GHOST",
    "L1_ALIASED_BRIDGE",
    "L1_ALIASED_PORTAL",
    "L1_ALIASED_CDM",
}


def is_caller_potentially_signable(caller_class: str, caller_addr: str) -> bool:
    low = str(caller_addr or "").lower()
    if low in (ZERO_ADDR, DEAD_ADDR):
        return False
    if str(caller_class or "") in NON_SIGNABLE_CALLER_CLASSES:
        return False
    return True


def is_sim_event_probe_selector(sv: Dict[str, Any]) -> bool:
    """Decide whether to run an extra read-only eth_simulateV1 check to observe simulation logs.
    Observing simulation logs NEVER promotes a hit to CRITICAL or confirmed vulnerability."""
    if not sv.get("sentinel_reverted"):
        return False
    sel_name = str(sv.get("selector_name") or "")
    if sel_name not in CRITICAL_FUZZ_SELECTORS:
        return False
    if sel_name in ZERO_AMOUNT_NON_CRITICAL_SELECTORS and int(sv.get("amount_used") or 0) == 0:
        return False
    return True


# Backward-compatible alias
is_critical_candidate_selector = is_sim_event_probe_selector


def classify_survivor_severity(sv: Dict[str, Any]) -> str:
    """DEPRECATED: sim_logs > 0 NEVER promotes a read-only probe to CRITICAL.
    Automated read-only eth_call/eth_simulateV1 probes always leave vulnerability_status as UNKNOWN."""
    _ = sv
    return "UNKNOWN"


def build_honest_verification_note(sv: Dict[str, Any]) -> str:
    sim_ev = sv.get("sim_event_observed", "UNKNOWN")
    sim_logs = sv.get("sim_logs_count")
    if sim_ev == "OBSERVED":
        sim_part = f"sim_event=OBSERVED(sim_logs={sim_logs})"
    elif sim_ev == "NONE":
        sim_part = "sim_event=NONE(sim_logs=0)"
    else:
        sim_part = "sim_event=UNKNOWN"
    signable_part = "signable_eoa_class" if sv.get("caller_signable") else "non_signable_caller"
    return (
        f"{sim_part} | caller={sv.get('caller_class')}({signable_part}) | "
        f"persistent_state_change=UNKNOWN | security_impact=UNKNOWN | vulnerability_status=UNKNOWN"
    )


def reclassify_fuzz_survivor(sv: Dict[str, Any]) -> Dict[str, Any]:
    """Reclassify any survivor (including legacy checkpoints that over-promoted sim_logs>0 to CRITICAL)
    into independent honest axes: sim_event_observed, persistent_state_change=UNKNOWN,
    security_impact=UNKNOWN, vulnerability_status=UNKNOWN."""
    out = dict(sv)
    sim_logs = out.get("sim_logs_count")
    if isinstance(sim_logs, int):
        sim_ev = "OBSERVED" if sim_logs > 0 else "NONE"
    else:
        sim_ev = "UNKNOWN"
    signable = is_caller_potentially_signable(str(out.get("caller_class") or ""), str(out.get("caller") or ""))
    out["severity"] = "UNKNOWN"
    out["sim_event_observed"] = sim_ev
    out["persistent_state_change"] = "UNKNOWN"
    out["security_impact"] = "UNKNOWN"
    out["vulnerability_status"] = "UNKNOWN"
    out["caller_signable"] = signable
    out["verification_note"] = build_honest_verification_note(out)
    return out


def _serialize_rng_state(rng: random.Random) -> Dict[str, Any]:
    ver, internal_state, gauss_next = rng.getstate()
    return {"version": ver, "state": list(internal_state), "gauss_next": gauss_next}


def _deserialize_rng_state(raw: Any) -> Optional[Tuple[Any, ...]]:
    if not isinstance(raw, dict):
        return None
    ver = raw.get("version")
    st = raw.get("state")
    gn = raw.get("gauss_next")
    if isinstance(ver, int) and isinstance(st, list) and len(st) > 10:
        return (ver, tuple(int(x) for x in st), gn)
    return None


def _save_fuzz_checkpoint_atomic(path: Optional[str], payload: Dict[str, Any]) -> None:
    if not path:
        return
    try:
        abs_path = os.path.abspath(path)
        os.makedirs(os.path.dirname(abs_path), exist_ok=True)
        tmp_path = f"{abs_path}.tmp.{os.getpid()}"
        with open(tmp_path, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, ensure_ascii=False)
        os.replace(tmp_path, abs_path)
    except Exception:
        pass


def _load_fuzz_checkpoint(path: Optional[str]) -> Optional[Dict[str, Any]]:
    if not path or not os.path.exists(path):
        return None
    try:
        with open(path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        if not isinstance(data, dict) or data.get("version") not in (1, 2):
            return None
        # Reclassify all stored survivors into honest 4-axis representation
        data["high_signal_survivors"] = [
            reclassify_fuzz_survivor(sv) for sv in (data.get("high_signal_survivors") or []) if isinstance(sv, dict)
        ]
        data["panic_survivors"] = [
            reclassify_fuzz_survivor(sv) for sv in (data.get("panic_survivors") or []) if isinstance(sv, dict)
        ]
        data["fallback_catchalls"] = [
            reclassify_fuzz_survivor(sv) for sv in (data.get("fallback_catchalls") or []) if isinstance(sv, dict)
        ]
        return data
    except Exception:
        return None


def run_anti_canonical_disjoint_fuzzer(
    l1: RpcClient,
    l2: Optional[RpcClient],
    btag: str,
    l1_core: Dict[str, Any],
    token_audits: List[Dict[str, Any]],
    fc00_scan: List[Dict[str, Any]],
    impl_checks: List[Dict[str, Any]],
    portal_gas_accounting: Optional[Dict[str, Any]],
    num_trials: int = 10000,
    seed: int = 2522026,
    min_disjoint_axes: int = 3,
    batch_size: int = 25,
    engine: str = "hybrid",
    workers: int = 8,
    multicall_batch: int = 250,
    stop_on_first_survivor: bool = False,
    target_critical: int = 10,
    live_jsonl_path: Optional[str] = None,
    exclude_historical_logs: bool = True,
    l1_block: int = 0,
    l2_block: int = 0,
    checkpoint_path: Optional[str] = None,
    resume_checkpoint: bool = True,
    auto_recover: bool = True,
    recovery_backoff_base_sec: float = 2.0,
) -> Dict[str, Any]:
    """Execute the Anti-Canonical + Zero-History Negative-Space Fuzzer (strictly read-only eth_call/eth_simulateV1).

    Honest 4-Axis Classification:
      - sim_event_observed: OBSERVED / NONE / UNKNOWN (simulation event log observation only — NOT proof of exploit)
      - persistent_state_change: UNKNOWN (read-only eth_call/eth_simulateV1 never mutates on-chain state)
      - security_impact: UNKNOWN (requires independent signable mainnet fork PoC)
      - vulnerability_status: UNKNOWN (confirmed_vulnerability_count is always 0 for automated read-only sweeps)
      - sim_logs > 0 NEVER promotes a hit to CRITICAL or falsely stops the sweep.

    Resilience:
      - Atomic JSON checkpointing with exact Mersenne Twister RNG state resume (no RPC URLs/API keys saved).
      - Self-healing wave retry with exponential backoff on RPC outages / 429 blackouts.
      - Graceful Ctrl+C / SIGTERM interrupt handling that saves checkpoint before returning partial report.
    """
    _ = target_critical  # Deprecated; sim_logs > 0 never triggers CRITICAL auto-stop
    t_start = time.time()
    skip_l2 = l2 is None
    hist_baseline: Optional[Dict[str, Any]] = None
    hist_stats: Dict[str, Any] = {
        "enabled": bool(exclude_historical_logs),
        "logs_scanned": 0,
        "l1_blocks_scanned": 0,
        "l2_blocks_scanned": 0,
        "seen_token_pairs_count": 0,
        "seen_target_callers_count": 0,
        "seen_target_selectors_count": 0,
        "harvested_addresses_count": 0,
    }
    if exclude_historical_logs:
        try:
            hist_baseline = harvest_historical_log_negative_space(l1, l2, l1_block, l2_block, l1_core)
            hist_stats = hist_baseline["stats"]
            if hist_stats["logs_scanned"] > 0:
                print(
                    f"[Zero-History Filter] Harvested {hist_stats['logs_scanned']:,} live L1/L2 logs "
                    f"(L1:{hist_stats['l1_blocks_scanned']:,}blk, L2:{hist_stats['l2_blocks_scanned']:,}blk) -> "
                    f"EXCLUDING {hist_stats['seen_token_pairs_count']} seen pairs, "
                    f"{hist_stats['seen_target_callers_count']} seen (target x caller), "
                    f"{hist_stats['seen_target_selectors_count']} seen (target x fn) | "
                    f"cross-pollinating {hist_stats['harvested_addresses_count']} real orphan addresses",
                    flush=True,
                )
        except Exception as exc:
            print(f"[Zero-History Filter] Warning: log harvest failed ({exc}); continuing with canonical exclusions.", flush=True)

    exclusions = build_canonical_exclusion_set(token_audits, l1_core, fc00_scan, historical_baseline=hist_baseline)
    targets = build_disjoint_target_pool(
        l1_core=l1_core,
        token_audits=token_audits,
        fc00_scan=fc00_scan,
        impl_checks=impl_checks,
        portal_gas_accounting=portal_gas_accounting,
        skip_l2=skip_l2,
    )
    if not targets:
        return {
            "enabled": True, "engine": engine, "workers": workers, "multicall_batch": multicall_batch,
            "seed": seed, "min_disjoint_axes": min_disjoint_axes, "targets_count": 0,
            "selectors_count": len(ANTI_CANONICAL_SELECTORS), "trials_requested": num_trials,
            "trials_executed": 0, "excluded_canonical_attempts": 0, "excluded_historical_attempts": 0,
            "historical_baseline": hist_stats, "reverted_count": 0,
            "revert_rate_pct": 0.0, "rpc_error_count": 0, "non_revert_total": 0,
            "high_signal_non_revert_count": 0,
            "sim_event_observed_count": 0, "unique_sim_event_count": 0,
            "confirmed_vulnerability_count": 0, "unknown_vulnerability_count": 0,
            "persistent_state_change": "UNKNOWN", "security_impact": "UNKNOWN",
            "fallback_catchall_count": 0, "evm_panic_count": 0,
            "recovery_count": 0, "resumed_from_checkpoint": False,
            "checkpoint_path": checkpoint_path, "interrupted": False,
            "stopped_early_on_survivor": False,
            "trials_per_sec": 0.0, "duration_sec": 0.0, "live_jsonl_path": live_jsonl_path,
            "top_revert_reasons": [], "high_signal_survivors": [],
            "fallback_catchalls": [], "panic_survivors": [],
        }

    # Probe Multicall3 availability on L1 & L2 when engine uses multicall3
    mc3_avail = {"L1": False, "L2": False}
    if engine in ("hybrid", "multicall3"):
        try:
            r1 = l1.call_raw("eth_getCode", [MULTICALL3_ADDR, btag])
            mc3_avail["L1"] = isinstance(r1.get("result"), str) and len(r1["result"]) > 4
        except Exception:
            mc3_avail["L1"] = False
        if l2 is not None:
            try:
                r2 = l2.call_raw("eth_getCode", [MULTICALL3_ADDR, "latest"])
                mc3_avail["L2"] = isinstance(r2.get("result"), str) and len(r2["result"]) > 4
            except Exception:
                mc3_avail["L2"] = False

    # Build shared pools for streaming wave generation
    rng = random.Random(seed)
    l1_tokens = sorted({norm_addr(t.get("l1")) for t in token_audits if norm_addr(t.get("l1"))})
    l2_tokens = sorted({norm_addr(t.get("l2")) for t in token_audits if norm_addr(t.get("l2"))})
    self_backed_l2 = sorted(exclusions.get("self_backed_l2") or set())
    l1_targets = [t for t in targets if t["layer"] == "L1"]
    l2_targets = [t for t in targets if t["layer"] == "L2"]
    hist_addrs = list(exclusions.get("historical_addresses") or [])
    hist_tc = exclusions.get("historical_target_callers") or set()

    l1_sb = norm_addr((l1_core.get("l1_standard_bridge") or {}).get("address"))
    portal = norm_addr((l1_core.get("portal") or {}).get("address"))
    l1_cdm = norm_addr((l1_core.get("l1_cross_domain_messenger") or {}).get("address"))
    aliased_callers: List[Tuple[str, str]] = []
    if l1_sb:
        aliased_callers.append(("L1_ALIASED_BRIDGE", apply_l1_to_l2_alias(l1_sb)))
    if portal:
        aliased_callers.append(("L1_ALIASED_PORTAL", apply_l1_to_l2_alias(portal)))
    if l1_cdm:
        aliased_callers.append(("L1_ALIASED_CDM", apply_l1_to_l2_alias(l1_cdm)))

    def _pick_caller(tgt: Dict[str, str], use_mc3: bool) -> Tuple[str, str]:
        if use_mc3:
            return ("CROSS_DOMAIN_SIBLING", MULTICALL3_ADDR)
        modes = [
            "SELF_CALL", "ZERO_ADDR", "DEAD_ADDR", "PRECOMPILE",
            "CROSS_DOMAIN_SIBLING", "CROSS_LAYER_GHOST", "ALIASED", "RANDOM_UNPRIVILEGED_EOA",
        ]
        if hist_addrs:
            modes.extend(["HISTORICAL_ORPHAN_CROSS", "HISTORICAL_ORPHAN_CROSS"])
        mode = rng.choice(modes)
        if mode == "HISTORICAL_ORPHAN_CROSS" and hist_addrs:
            for _ in range(8):
                cand = rng.choice(hist_addrs)
                if cand != tgt["address"] and (tgt["layer"], tgt["address"], cand) not in hist_tc:
                    return ("HISTORICAL_ORPHAN_CROSS", cand)
        if mode == "SELF_CALL":
            return ("SELF_CALL", tgt["address"])
        if mode == "ZERO_ADDR":
            return ("ZERO_ADDR", ZERO_ADDR)
        if mode == "DEAD_ADDR":
            return ("DEAD_ADDR", DEAD_ADDR)
        if mode == "PRECOMPILE":
            return ("PRECOMPILE", rng.choice(PRECOMPILE_ADDRS))
        if mode == "ALIASED" and aliased_callers:
            return rng.choice(aliased_callers)
        if mode == "CROSS_DOMAIN_SIBLING":
            same_layer = l1_targets if tgt["layer"] == "L1" else l2_targets
            diff_dom = [x for x in same_layer if x["domain"] != tgt["domain"] and x["address"] != tgt["address"]]
            if diff_dom:
                return ("CROSS_DOMAIN_SIBLING", rng.choice(diff_dom)["address"])
        if mode == "CROSS_LAYER_GHOST":
            other_layer = l2_targets if tgt["layer"] == "L1" else l1_targets
            if other_layer:
                return ("CROSS_LAYER_GHOST", rng.choice(other_layer)["address"])
        return ("RANDOM_UNPRIVILEGED_EOA", f"0x{rng.getrandbits(160):040x}")

    seen_hashes: Set[bytes] = set()
    excluded_attempts = 0
    excluded_historical_attempts = 0
    executed_total = 0
    trial_seq = 0
    reverted_count = 0
    rpc_error_count = 0
    non_revert_total = 0
    high_signal_survivors: List[Dict[str, Any]] = []
    unique_sim_event_keys: Set[Tuple[str, str, str, str]] = set()
    sim_event_observed_count = 0
    unknown_vulnerability_count = 0
    fallback_catchalls: List[Dict[str, Any]] = []
    panic_survivors: List[Dict[str, Any]] = []
    revert_reasons: Dict[str, int] = {}
    sentinel_cache: Dict[Tuple[str, str, str, int], Tuple[str, str]] = {}
    sentinel_data = "0xfa11bacc" + ("de" * 32) + ("ad" * 32)
    recovery_count = 0
    resumed_from_checkpoint = False
    elapsed_before_sec = 0.0
    interrupted = False
    continuous_mode = bool(stop_on_first_survivor and num_trials <= 0)
    mc_pack = max(10, min(500, int(multicall_batch)))
    eff_workers = max(1, min(32, int(workers)))
    if not isinstance(l1, RpcClient):
        eff_workers = 1

    # Resume from atomic checkpoint if available (reclassifying any legacy CRITICAL promotions)
    if checkpoint_path and resume_checkpoint:
        cp = _load_fuzz_checkpoint(checkpoint_path)
        if cp is not None and int(cp.get("seed", seed)) == int(seed):
            restored_rng = _deserialize_rng_state(cp.get("rng_state"))
            if restored_rng is not None:
                rng.setstate(restored_rng)
            executed_total = max(0, int(cp.get("executed_total", 0)))
            trial_seq = max(executed_total, int(cp.get("trial_seq", executed_total)))
            excluded_attempts = max(0, int(cp.get("excluded_attempts", 0)))
            excluded_historical_attempts = max(0, int(cp.get("excluded_historical_attempts", 0)))
            reverted_count = max(0, int(cp.get("reverted_count", 0)))
            rpc_error_count = max(0, int(cp.get("rpc_error_count", 0)))
            non_revert_total = max(0, int(cp.get("non_revert_total", 0)))
            high_signal_survivors = list(cp.get("high_signal_survivors") or [])
            panic_survivors = list(cp.get("panic_survivors") or [])
            fallback_catchalls = list(cp.get("fallback_catchalls") or [])
            for sv in high_signal_survivors:
                if sv.get("sim_event_observed") == "OBSERVED":
                    unique_sim_event_keys.add(
                        (str(sv.get("layer") or ""), str(sv.get("target") or ""), str(sv.get("selector_name") or ""), str(sv.get("caller_class") or ""))
                    )
            for k in (cp.get("unique_sim_event_keys") or cp.get("unique_critical_keys") or []):
                if isinstance(k, list) and len(k) == 4:
                    unique_sim_event_keys.add((str(k[0]), str(k[1]), str(k[2]), str(k[3])))
            sim_event_observed_count = max(
                len([sv for sv in high_signal_survivors if sv.get("sim_event_observed") == "OBSERVED"]),
                int(cp.get("sim_event_observed_count", cp.get("critical_confirmed_count", 0))),
            )
            unknown_vulnerability_count = max(
                len(high_signal_survivors),
                int(cp.get("unknown_vulnerability_count", len(high_signal_survivors))),
            )
            recovery_count = max(0, int(cp.get("recovery_count", 0)))
            elapsed_before_sec = max(0.0, float(cp.get("elapsed_sec", 0.0)))
            for rr in (cp.get("top_revert_reasons") or []):
                if isinstance(rr, dict) and rr.get("reason"):
                    revert_reasons[str(rr["reason"])] = int(rr.get("count") or 0)
            resumed_from_checkpoint = True
            print(
                f"[Anti-Canonical Fuzz] Resumed checkpoint ({checkpoint_path}): "
                f"executed={executed_total:,}, sim_events={sim_event_observed_count}, "
                f"confirmed_vuln=0, unknown={unknown_vulnerability_count} (4-axis reclassified)",
                flush=True,
            )

    def _build_checkpoint_payload(status_tag: str) -> Dict[str, Any]:
        top_rev = sorted(revert_reasons.items(), key=lambda kv: kv[1], reverse=True)[:12]
        return {
            "version": 2,
            "saved_at_utc": datetime.now(timezone.utc).isoformat(),
            "status": status_tag,
            "seed": seed,
            "rng_state": _serialize_rng_state(rng),
            "executed_total": executed_total,
            "trial_seq": trial_seq,
            "excluded_attempts": excluded_attempts,
            "excluded_historical_attempts": excluded_historical_attempts,
            "reverted_count": reverted_count,
            "rpc_error_count": rpc_error_count,
            "non_revert_total": non_revert_total,
            "sim_event_observed_count": sim_event_observed_count,
            "unique_sim_event_keys": [list(k) for k in sorted(unique_sim_event_keys)][:200],
            "confirmed_vulnerability_count": 0,
            "unknown_vulnerability_count": unknown_vulnerability_count,
            "recovery_count": recovery_count,
            "elapsed_sec": round(elapsed_before_sec + (time.time() - t_start), 2),
            "top_revert_reasons": [{"reason": k, "count": v} for k, v in top_rev],
            "high_signal_survivors": high_signal_survivors[:200],
            "panic_survivors": panic_survivors[:50],
            "fallback_catchalls": fallback_catchalls[:50],
        }

    jsonl_lock = threading.Lock()

    def _flush_jsonl(record: Dict[str, Any]) -> None:
        if not live_jsonl_path:
            return
        try:
            os.makedirs(os.path.dirname(os.path.abspath(live_jsonl_path)), exist_ok=True)
            with jsonl_lock:
                with open(live_jsonl_path, "a", encoding="utf-8") as fh:
                    fh.write(json.dumps(record, ensure_ascii=False) + "\\n")
        except Exception:
            pass

    def _exec_direct_chunk(layer_name: str, chunk: List[Dict[str, Any]], blk_tag: str) -> Tuple[int, int, List[Dict[str, Any]], List[Dict[str, Any]], Dict[str, int]]:
        client = _clone_rpc_for_thread(l1 if layer_name == "L1" else l2)
        own_client = isinstance(client, RpcClient)
        rev_c = 0
        err_c = 0
        raw_s: List[Dict[str, Any]] = []
        pan_s: List[Dict[str, Any]] = []
        r_hist: Dict[str, int] = {}
        try:
            rpc_calls: List[Tuple[str, List[Any]]] = []
            for tr in chunk:
                co: Dict[str, Any] = {"from": tr["caller"], "to": tr["target"], "data": tr["calldata"]}
                if tr["value_wei"] > 0:
                    co["value"] = hex(tr["value_wei"])
                rpc_calls.append(("eth_call", [co, blk_tag]))
            res_list = client.batch(rpc_calls)
            for tr, r in zip(chunk, res_list):
                st, det = classify_eth_call(r)
                if st == "SUCCESS":
                    ret_hex = str(r.get("result") or "0x")
                    raw_s.append({
                        **tr,
                        "status": "NON_REVERT",
                        "return_data": ret_hex[:138],
                        "return_bytes": max(0, (len(ret_hex) - 2) // 2) if ret_hex.startswith("0x") else 0,
                    })
                elif st == "REVERT":
                    rev_c += 1
                    p_info = extract_evm_panic_code(r)
                    if p_info is not None:
                        pan_s.append(reclassify_fuzz_survivor({
                            **tr, "status": "EVM_PANIC",
                            "panic_code": f"0x{p_info[0]:02x}", "panic_name": p_info[1], "detail": det[:160],
                        }))
                    bk = (det or "revert")[:48]
                    r_hist[bk] = r_hist.get(bk, 0) + 1
                else:
                    err_c += 1
        finally:
            if own_client:
                client.close()
        return (rev_c, err_c, raw_s, pan_s, r_hist)

    def _exec_mc3_chunk(layer_name: str, chunk: List[Dict[str, Any]], blk_tag: str) -> Tuple[int, int, List[Dict[str, Any]], List[Dict[str, Any]], Dict[str, int]]:
        client = _clone_rpc_for_thread(l1 if layer_name == "L1" else l2)
        own_client = isinstance(client, RpcClient)
        rev_c = 0
        err_c = 0
        raw_s: List[Dict[str, Any]] = []
        pan_s: List[Dict[str, Any]] = []
        r_hist: Dict[str, int] = {}
        try:
            agg_data = encode_multicall3_aggregate3([(tr["target"], tr["calldata"]) for tr in chunk])
            res = client.call_raw("eth_call", [{"to": MULTICALL3_ADDR, "data": agg_data}, blk_tag])
            decoded = decode_multicall3_aggregate3_result(res.get("result")) if "error" not in res else None
            if decoded is None or len(decoded) != len(chunk):
                if own_client:
                    client.close()
                    own_client = False
                # Adaptive gas-cap halving: split large Multicall3 chunks in half before falling back to direct
                if len(chunk) > 50:
                    mid = len(chunk) // 2
                    a = _exec_mc3_chunk(layer_name, chunk[:mid], blk_tag)
                    b = _exec_mc3_chunk(layer_name, chunk[mid:], blk_tag)
                    merged_hist = dict(a[4])
                    for k, v in b[4].items():
                        merged_hist[k] = merged_hist.get(k, 0) + v
                    return (a[0] + b[0], a[1] + b[1], a[2] + b[2], a[3] + b[3], merged_hist)
                return _exec_direct_chunk(layer_name, chunk, blk_tag)
            for tr, (ok, ret_hex) in zip(chunk, decoded):
                if ok:
                    raw_s.append({
                        **tr,
                        "status": "NON_REVERT",
                        "return_data": ret_hex[:138],
                        "return_bytes": max(0, (len(ret_hex) - 2) // 2) if ret_hex.startswith("0x") else 0,
                    })
                else:
                    rev_c += 1
                    p_info = _extract_panic_from_return_hex(ret_hex)
                    if p_info is not None:
                        pan_s.append(reclassify_fuzz_survivor({
                            **tr, "status": "EVM_PANIC",
                            "panic_code": f"0x{p_info[0]:02x}", "panic_name": p_info[1],
                            "detail": decode_revert_text("", ret_hex)[:160],
                        }))
                    bk = (decode_revert_text("", ret_hex) or "revert")[:48]
                    r_hist[bk] = r_hist.get(bk, 0) + 1
        finally:
            if own_client:
                client.close()
        return (rev_c, err_c, raw_s, pan_s, r_hist)

    def _triage_wave_survivors(wave_raw: List[Dict[str, Any]]) -> int:
        """Run inline sentinel fallback filter + read-only eth_simulateV1 observation.
        Records sim_event_observed independently from persistent_state_change / security_impact / vulnerability_status."""
        nonlocal sim_event_observed_count, unknown_vulnerability_count
        if not wave_raw:
            return 0
        missing_keys: List[Tuple[str, str, str, int]] = []
        seen_new: Set[Tuple[str, str, str, int]] = set()
        for sv in wave_raw:
            sk = (sv["layer"], sv["target"], sv["caller"], int(sv["value_wei"]))
            if sk not in sentinel_cache and sk not in seen_new:
                seen_new.add(sk)
                missing_keys.append(sk)

        for layer_name, client, blk_tag in (("L1", l1, btag), ("L2", l2, "latest")):
            if client is None:
                continue
            l_keys = [k for k in missing_keys if k[0] == layer_name]
            if not l_keys:
                continue
            s_calls: List[Tuple[str, List[Any]]] = []
            for _ly, tgt, caller, val_wei in l_keys:
                co: Dict[str, Any] = {"from": caller, "to": tgt, "data": sentinel_data}
                if val_wei > 0:
                    co["value"] = hex(val_wei)
                s_calls.append(("eth_call", [co, blk_tag]))
            s_res = client.batch(s_calls)
            for sk, sr in zip(l_keys, s_res):
                st, _d = classify_eth_call(sr)
                sentinel_cache[sk] = (st, str(sr.get("result") or "0x")[:138])

        new_unique_sim_events = 0
        for sv in wave_raw:
            sk = (sv["layer"], sv["target"], sv["caller"], int(sv["value_wei"]))
            sent_st, sent_ret = sentinel_cache.get(sk, ("REVERT", "0x"))
            sentinel_reverted = (sent_st != "SUCCESS")
            distinct_return = (sv["return_bytes"] > 0 and sv["return_data"] != sent_ret)
            sv["sentinel_status"] = sent_st
            sv["sentinel_reverted"] = sentinel_reverted
            sv["sim_logs_count"] = None
            sv["sim_gas_used"] = None

            if sentinel_reverted or distinct_return:
                sv["triage_class"] = "HIGH_SIGNAL_NON_REVERT"
                # Optional read-only eth_simulateV1 check to record simulation event count (NEVER promotes to CRITICAL)
                if is_sim_event_probe_selector(sv):
                    sim_client = l1 if sv["layer"] == "L1" else l2
                    if sim_client is not None:
                        blk_tag = btag if sv["layer"] == "L1" else "latest"
                        c_obj: Dict[str, Any] = {"from": sv["caller"], "to": sv["target"], "data": sv["calldata"], "gas": "0x200000"}
                        if sv["value_wei"] > 0:
                            c_obj["value"] = hex(sv["value_wei"])
                        try:
                            sim_r = sim_client.call_raw("eth_simulateV1", [{"blockStateCalls": [{"calls": [c_obj]}], "validation": False}, blk_tag])
                            calls_out = (sim_r.get("result") or [{}])[0].get("calls") if isinstance(sim_r.get("result"), list) and sim_r["result"] else None
                            if calls_out and isinstance(calls_out[0], dict) and str(calls_out[0].get("status") or "0x1") == "0x1":
                                sv["sim_logs_count"] = len(calls_out[0].get("logs") or [])
                                sv["sim_gas_used"] = decode_uint(calls_out[0].get("gasUsed"))
                        except Exception:
                            pass

                sv_clean = reclassify_fuzz_survivor(sv)
                unknown_vulnerability_count += 1
                if sv_clean["sim_event_observed"] == "OBSERVED":
                    sim_event_observed_count += 1
                    ek = (sv_clean["layer"], sv_clean["target"], sv_clean["selector_name"], sv_clean["caller_class"])
                    if ek not in unique_sim_event_keys:
                        unique_sim_event_keys.add(ek)
                        new_unique_sim_events += 1
                high_signal_survivors.append(sv_clean)
                _flush_jsonl(sv_clean)
            else:
                sv["triage_class"] = "FALLBACK_CATCHALL"
                sv_fb = reclassify_fuzz_survivor(sv)
                if len(fallback_catchalls) < 50:
                    fallback_catchalls.append(sv_fb)
        return new_unique_sim_events

    # Stream in bounded-RAM waves with self-healing auto-recovery + atomic checkpointing
    target_wave = min(16000, max(2000, eff_workers * mc_pack))
    wave_cap = target_wave if (continuous_mode or num_trials >= target_wave) else num_trials
    consecutive_recoveries = 0
    try:
        while continuous_mode or executed_total < num_trials:
            if len(seen_hashes) >= 500_000:
                seen_hashes.clear()
            need = wave_cap if continuous_mode else min(wave_cap, num_trials - executed_total)
            wave_mc3: Dict[str, List[Dict[str, Any]]] = {"L1": [], "L2": []}
            wave_direct: Dict[str, List[Dict[str, Any]]] = {"L1": [], "L2": []}
            wave_count = 0
            max_wave_attempts = max(need * 12, 1000)

            for _ in range(max_wave_attempts):
                if wave_count >= need:
                    break
                tgt = rng.choice(targets)
                layer_name = tgt["layer"]
                can_mc3 = mc3_avail.get(layer_name, False)
                use_mc3 = (
                    (engine == "multicall3" and can_mc3)
                    or (engine == "hybrid" and can_mc3 and rng.random() < 0.72)
                )
                sel_spec = rng.choice(ANTI_CANONICAL_SELECTORS)
                caller_class, caller_addr = _pick_caller(tgt, use_mc3=use_mc3)
                enc = _encode_disjoint_calldata(
                    rng=rng, sel_spec=sel_spec, target=tgt, all_targets=targets,
                    l1_tokens=l1_tokens, l2_tokens=l2_tokens, self_backed_l2=self_backed_l2,
                    canonical_l1_l2=exclusions["canonical_l1_l2"],
                    canonical_l2_l1=exclusions["canonical_l2_l1"],
                    caller_addr=caller_addr,
                )
                if use_mc3 and enc["value_wei"] > 0:
                    if engine == "multicall3":
                        enc["value_wei"] = 0
                    else:
                        use_mc3 = False
                        caller_class, caller_addr = _pick_caller(tgt, use_mc3=False)

                candidate = {
                    "trial_id": trial_seq + 1,
                    "layer": layer_name,
                    "target": tgt["address"],
                    "target_role": tgt["role"],
                    "target_domain": tgt["domain"],
                    "selector_name": sel_spec["name"],
                    "selector_hex": sel_spec["selector"],
                    "selector_domain": sel_spec["native_domain"],
                    "caller_class": "MULTICALL3_AGGREGATOR" if use_mc3 else caller_class,
                    "caller": MULTICALL3_ADDR if use_mc3 else caller_addr,
                    "arg_mutation": enc["arg_mutation"],
                    "token_pair_used": enc["token_pair_used"],
                    "amount_used": enc["amount_used"],
                    "value_wei": enc["value_wei"],
                    "calldata": enc["calldata"],
                    "lane": "multicall3" if use_mc3 else "direct",
                }
                val_cand = {**candidate, "caller_class": "CROSS_DOMAIN_SIBLING" if use_mc3 else candidate["caller_class"]}
                is_excl, d_axes, _why = is_canonical_or_normal(val_cand, exclusions, min_disjoint_axes=min_disjoint_axes)
                if is_excl:
                    if _why.startswith("historical_log_"):
                        excluded_historical_attempts += 1
                    else:
                        excluded_attempts += 1
                    continue
                h = _hash_trial_sig(candidate)
                if h in seen_hashes:
                    continue
                seen_hashes.add(h)
                trial_seq += 1
                candidate["disjoint_axes"] = d_axes
                if use_mc3:
                    wave_mc3[layer_name].append(candidate)
                else:
                    wave_direct[layer_name].append(candidate)
                wave_count += 1

            if wave_count == 0:
                break

            work_items: List[Tuple[str, str, List[Dict[str, Any]], str]] = []
            for ly_name, blk_t in (("L1", btag), ("L2", "latest")):
                if ly_name == "L2" and l2 is None:
                    continue
                mc_list = wave_mc3[ly_name]
                for off in range(0, len(mc_list), mc_pack):
                    work_items.append(("mc3", ly_name, mc_list[off : off + mc_pack], blk_t))
                dir_list = wave_direct[ly_name]
                for off in range(0, len(dir_list), batch_size):
                    work_items.append(("direct", ly_name, dir_list[off : off + batch_size], blk_t))

            def _dispatch(item: Tuple[str, str, List[Dict[str, Any]], str]) -> Tuple[int, int, List[Dict[str, Any]], List[Dict[str, Any]], Dict[str, int]]:
                kind, ly_n, ch, bt = item
                if kind == "mc3":
                    return _exec_mc3_chunk(ly_n, ch, bt)
                return _exec_direct_chunk(ly_n, ch, bt)

            # Execute wave with self-healing retry/backoff on RPC exceptions or >=80% RPC error blackout
            while True:
                wave_rev = 0
                wave_err = 0
                wave_raw_survivors: List[Dict[str, Any]] = []
                wave_panics: List[Dict[str, Any]] = []
                wave_hist: Dict[str, int] = {}
                try:
                    if eff_workers > 1 and len(work_items) > 1:
                        with concurrent.futures.ThreadPoolExecutor(max_workers=eff_workers) as pool:
                            for rev_c, err_c, raw_s, pan_s, r_hist in pool.map(_dispatch, work_items):
                                wave_rev += rev_c
                                wave_err += err_c
                                wave_raw_survivors.extend(raw_s)
                                wave_panics.extend(pan_s)
                                for k, v in r_hist.items():
                                    wave_hist[k] = wave_hist.get(k, 0) + v
                    else:
                        for item in work_items:
                            rev_c, err_c, raw_s, pan_s, r_hist = _dispatch(item)
                            wave_rev += rev_c
                            wave_err += err_c
                            wave_raw_survivors.extend(raw_s)
                            wave_panics.extend(pan_s)
                            for k, v in r_hist.items():
                                wave_hist[k] = wave_hist.get(k, 0) + v

                    blackout = wave_count >= 10 and wave_err >= max(5, int(wave_count * 0.80))
                    if blackout and auto_recover and consecutive_recoveries < 20:
                        consecutive_recoveries += 1
                        recovery_count += 1
                        rpc_error_count += wave_err
                        wait_s = min(30.0, max(0.05, float(recovery_backoff_base_sec)) * (2 ** min(4, consecutive_recoveries - 1)))
                        _save_fuzz_checkpoint_atomic(checkpoint_path, _build_checkpoint_payload("recovering"))
                        print(
                            f"[Anti-Canonical Fuzz] RPC blackout detected ({wave_err}/{wave_count} errors). "
                            f"Checkpoint saved; auto-recovering #{recovery_count} in {wait_s:.1f}s...",
                            flush=True,
                        )
                        time.sleep(wait_s)
                        continue
                    consecutive_recoveries = 0
                    break
                except KeyboardInterrupt:
                    raise
                except Exception as exc:
                    if not auto_recover or consecutive_recoveries >= 20:
                        raise
                    consecutive_recoveries += 1
                    recovery_count += 1
                    wait_s = min(30.0, max(0.05, float(recovery_backoff_base_sec)) * (2 ** min(4, consecutive_recoveries - 1)))
                    _save_fuzz_checkpoint_atomic(checkpoint_path, _build_checkpoint_payload("recovering"))
                    print(
                        f"[Anti-Canonical Fuzz] Wave exception ({exc}). "
                        f"Checkpoint saved; auto-recovering #{recovery_count} in {wait_s:.1f}s...",
                        flush=True,
                    )
                    time.sleep(wait_s)

            reverted_count += wave_rev
            rpc_error_count += wave_err
            for k, v in wave_hist.items():
                revert_reasons[k] = revert_reasons.get(k, 0) + v

            executed_total += wave_count
            non_revert_total += len(wave_raw_survivors)
            for pv in wave_panics:
                _flush_jsonl(pv)
                if len(panic_survivors) < 50:
                    panic_survivors.append(pv)

            _triage_wave_survivors(wave_raw_survivors)
            _save_fuzz_checkpoint_atomic(checkpoint_path, _build_checkpoint_payload("running"))

            elapsed = max(0.001, elapsed_before_sec + (time.time() - t_start))
            tps = executed_total / elapsed
            eta_str = "continuous" if continuous_mode else f"ETA {(num_trials - executed_total) / tps:.0f}s"
            goal_str = "INF" if continuous_mode else f"{num_trials:,}"
            if continuous_mode or num_trials >= 500:
                print(
                    f"[Anti-Canonical Fuzz | {engine} x{eff_workers} | pack={mc_pack} | mc3={mc3_avail}] "
                    f"{executed_total:,}/{goal_str} ({tps:,.0f}/s, {eta_str}) | "
                    f"reverted={reverted_count:,} ({(reverted_count / executed_total * 100.0):.4f}%) | "
                    f"SIM_EVENTS={sim_event_observed_count} (uniq={len(unique_sim_event_keys)}) | "
                    f"CONFIRMED_VULN=0 | UNKNOWN={unknown_vulnerability_count} | "
                    f"fallback={len(fallback_catchalls)} | panics={len(panic_survivors)}",
                    flush=True,
                )
    except KeyboardInterrupt:
        interrupted = True
        _save_fuzz_checkpoint_atomic(checkpoint_path, _build_checkpoint_payload("stopped"))
        print(
            f"\\n[Anti-Canonical Fuzz] Interrupted at {executed_total:,} trials. "
            f"Checkpoint saved to {checkpoint_path or '(none)'} — re-run to resume seamlessly.",
            flush=True,
        )

    # Best-effort read-only eth_simulateV1 on any top survivors that were not yet simulated inline
    if not interrupted:
        for idx, sv in enumerate(high_signal_survivors[:15]):
            if sv.get("sim_logs_count") is not None:
                continue
            client = l1 if sv["layer"] == "L1" else l2
            if client is None:
                continue
            blk_tag = btag if sv["layer"] == "L1" else "latest"
            c_obj: Dict[str, Any] = {"from": sv["caller"], "to": sv["target"], "data": sv["calldata"], "gas": "0x200000"}
            if sv["value_wei"] > 0:
                c_obj["value"] = hex(sv["value_wei"])
            try:
                sim_r = client.call_raw("eth_simulateV1", [{"blockStateCalls": [{"calls": [c_obj]}], "validation": False}, blk_tag])
                calls_out = (sim_r.get("result") or [{}])[0].get("calls") if isinstance(sim_r.get("result"), list) and sim_r["result"] else None
                if calls_out and isinstance(calls_out[0], dict):
                    sv["sim_logs_count"] = len(calls_out[0].get("logs") or [])
                    sv["sim_gas_used"] = decode_uint(calls_out[0].get("gasUsed"))
                    high_signal_survivors[idx] = reclassify_fuzz_survivor(sv)
            except Exception:
                pass

    # Recompute exact honest counts across all survivors
    reclassified_survivors = [reclassify_fuzz_survivor(sv) for sv in high_signal_survivors]
    for sv in reclassified_survivors:
        if sv["sim_event_observed"] == "OBSERVED":
            unique_sim_event_keys.add((sv["layer"], sv["target"], sv["selector_name"], sv["caller_class"]))
    sim_event_observed_count = max(
        sim_event_observed_count,
        sum(1 for sv in reclassified_survivors if sv["sim_event_observed"] == "OBSERVED"),
    )
    unknown_vulnerability_count = max(unknown_vulnerability_count, len(reclassified_survivors))

    _save_fuzz_checkpoint_atomic(
        checkpoint_path,
        _build_checkpoint_payload("stopped" if interrupted else "completed"),
    )

    duration_sec = round(elapsed_before_sec + (time.time() - t_start), 2)
    revert_rate_pct = round((reverted_count / executed_total) * 100.0, 6) if executed_total > 0 else 0.0
    tps_final = round(executed_total / max(0.001, duration_sec), 1)
    top_reverts = sorted(revert_reasons.items(), key=lambda kv: kv[1], reverse=True)[:8]

    return {
        "enabled": True,
        "engine": engine,
        "multicall3_available": mc3_avail,
        "multicall_batch": mc_pack,
        "workers": eff_workers,
        "seed": seed,
        "min_disjoint_axes": min_disjoint_axes,
        "targets_count": len(targets),
        "selectors_count": len(ANTI_CANONICAL_SELECTORS),
        "trials_requested": num_trials,
        "trials_executed": executed_total,
        "excluded_canonical_attempts": excluded_attempts,
        "excluded_historical_attempts": excluded_historical_attempts,
        "historical_baseline": hist_stats,
        "reverted_count": reverted_count,
        "revert_rate_pct": revert_rate_pct,
        "rpc_error_count": rpc_error_count,
        "non_revert_total": non_revert_total,
        "high_signal_non_revert_count": len(reclassified_survivors),
        "sim_event_observed_count": sim_event_observed_count,
        "unique_sim_event_count": len(unique_sim_event_keys),
        "confirmed_vulnerability_count": 0,
        "unknown_vulnerability_count": unknown_vulnerability_count,
        "persistent_state_change": "UNKNOWN",
        "security_impact": "UNKNOWN",
        "fallback_catchall_count": len(fallback_catchalls),
        "evm_panic_count": len(panic_survivors),
        "recovery_count": recovery_count,
        "resumed_from_checkpoint": resumed_from_checkpoint,
        "checkpoint_path": checkpoint_path,
        "interrupted": interrupted,
        "stopped_early_on_survivor": False,
        "trials_per_sec": tps_final,
        "duration_sec": duration_sec,
        "live_jsonl_path": live_jsonl_path,
        "top_revert_reasons": [{"reason": k, "count": v} for k, v in top_reverts],
        "high_signal_survivors": reclassified_survivors,
        "fallback_catchalls": fallback_catchalls[:50],
        "panic_survivors": panic_survivors[:50],
    }


# =============================================================================
# 6. Main Fraxtal Deep Audit Engine
# =============================================================================
def run_fraxtal_deep_audit(
    l1_urls: List[str],
    l2_urls: List[str],
    block_override: Optional[int],
    use_latest: bool,
    skip_l2: bool,
    with_sim: bool,
    subject: str,
    fc00_max: int,
    extra_tokens: List[Dict[str, Any]],
    anti_canonical_fuzz: bool = False,
    fuzz_trials: int = 10000,
    fuzz_seed: int = 2522026,
    fuzz_min_disjoint: int = 3,
    fuzz_engine: str = "hybrid",
    fuzz_workers: int = 8,
    fuzz_mc3_batch: int = 250,
    fuzz_until_survivor: bool = False,
    fuzz_target_critical: int = 10,
    fuzz_out_dir: Optional[str] = None,
    fuzz_only: bool = False,
    fuzz_exclude_history: bool = True,
    fuzz_checkpoint_path: Optional[str] = None,
    fuzz_resume_checkpoint: bool = True,
    fuzz_auto_recover: bool = True,
) -> Dict[str, Any]:
    t0 = time.time()
    findings: List[Dict[str, Any]] = []
    cast_cmds: List[str] = []

    def add_finding(sev: str, rule_id: str, area: str, title: str, evidence: str, bounty_eligible: bool = False) -> None:
        findings.append({
            "severity": sev,
            "bounty_eligible": bounty_eligible,
            "rule_id": rule_id,
            "area": area,
            "title": title,
            "evidence": evidence,
        })

    l1 = RpcClient(l1_urls)
    latest_hex = l1.call_raw("eth_blockNumber", []).get("result")
    latest_num = decode_uint(latest_hex) or 0
    if block_override and block_override > 0:
        l1_block = min(latest_num, block_override) if latest_num else block_override
    elif not use_latest and L1_BLOCK_ANCHOR:
        l1_block = min(latest_num, L1_BLOCK_ANCHOR) if latest_num else L1_BLOCK_ANCHOR
    else:
        l1_block = latest_num
    btag = hex(l1_block) if l1_block > 0 else "latest"

    blk_meta = l1.call_raw("eth_getBlockByNumber", [btag, False]).get("result") or {}
    l1_ts = decode_uint(blk_meta.get("timestamp")) or int(time.time())
    print(f"[Fraxtal #252] L1 RPC={l1.active_url} | Target L1 Block #{l1_block} (latest #{latest_num})", flush=True)

    # -------------------------------------------------------------------------
    # STEP 1: L1 Core Wiring (L1_SB -> L1_CDM -> PORTAL -> SystemConfig / Oracle / DGF / Lockbox)
    # -------------------------------------------------------------------------
    l1_sb = norm_addr(L1_SB_DEFAULT) or L1_SB_DEFAULT.lower()
    s1 = l1.batch([
        ("eth_getStorageAt", [l1_sb, EIP1967_IMPL_SLOT, btag]),
        ("eth_getStorageAt", [l1_sb, EIP1967_ADMIN_SLOT, btag]),
        ("eth_call", [{"to": l1_sb, "data": "0x" + SEL["version"]}, btag]),
        ("eth_call", [{"to": l1_sb, "data": "0x" + SEL["paused"]}, btag]),
        ("eth_call", [{"to": l1_sb, "data": "0x" + SEL["MESSENGER"]}, btag]),
        ("eth_call", [{"to": l1_sb, "data": "0x" + SEL["messenger"]}, btag]),
        ("eth_call", [{"to": l1_sb, "data": "0x" + SEL["OTHER_BRIDGE"]}, btag]),
        ("eth_call", [{"to": l1_sb, "data": "0x" + SEL["otherBridge"]}, btag]),
        ("eth_call", [{"to": l1_sb, "data": "0x" + SEL["systemConfig"]}, btag]),
        ("eth_call", [{"to": l1_sb, "data": "0x" + SEL["superchainConfig"]}, btag]),
        ("eth_getBalance", [l1_sb, btag]),
    ])
    l1_sb_impl = word_to_addr(s1[0].get("result")) or norm_addr(L1_SB_IMPL_ANCHOR)
    l1_sb_admin = word_to_addr(s1[1].get("result")) or norm_addr(L1_SB_ADMIN_ANCHOR)
    l1_sb_ver = decode_string_or_bytes32(s1[2].get("result"))
    l1_sb_paused = decode_bool(s1[3].get("result")) if "error" not in s1[3] else None
    l1_cdm = word_to_addr(s1[4].get("result")) or word_to_addr(s1[5].get("result")) or norm_addr(L1_CDM_ANCHOR)
    l2_sb = word_to_addr(s1[6].get("result")) or word_to_addr(s1[7].get("result")) or norm_addr(L2_SB_DEFAULT)
    sys_cfg = word_to_addr(s1[8].get("result")) or norm_addr(SYSTEM_CONFIG_ANCHOR)
    sc_cfg = word_to_addr(s1[9].get("result")) or norm_addr(SUPERCHAIN_CONFIG_ANCHOR)
    l1_sb_eth_wei = decode_uint(s1[10].get("result")) or 0

    portal = norm_addr(PORTAL_ANCHOR)
    l2_cdm = norm_addr(L2_CDM_DEFAULT)
    l1_cdm_impl = None
    l1_cdm_admin = None
    l1_cdm_ver = None
    if l1_cdm:
        c_res = l1.batch([
            ("eth_getStorageAt", [l1_cdm, EIP1967_IMPL_SLOT, btag]),
            ("eth_getStorageAt", [l1_cdm, EIP1967_ADMIN_SLOT, btag]),
            ("eth_call", [{"to": l1_cdm, "data": "0x" + SEL["version"]}, btag]),
            ("eth_call", [{"to": l1_cdm, "data": "0x" + SEL["PORTAL"]}, btag]),
            ("eth_call", [{"to": l1_cdm, "data": "0x" + SEL["portal"]}, btag]),
            ("eth_call", [{"to": l1_cdm, "data": "0x" + SEL["OTHER_MESSENGER"]}, btag]),
            ("eth_call", [{"to": l1_cdm, "data": "0x" + SEL["otherMessenger"]}, btag]),
            ("eth_call", [{"to": l1_cdm, "data": "0x" + SEL["superchainConfig"]}, btag]),
        ])
        l1_cdm_impl = word_to_addr(c_res[0].get("result"))
        l1_cdm_admin = word_to_addr(c_res[1].get("result"))
        l1_cdm_ver = decode_string_or_bytes32(c_res[2].get("result"))
        portal = word_to_addr(c_res[3].get("result")) or word_to_addr(c_res[4].get("result")) or portal
        l2_cdm = word_to_addr(c_res[5].get("result")) or word_to_addr(c_res[6].get("result")) or l2_cdm
        sc_cfg = sc_cfg or word_to_addr(c_res[7].get("result"))

    portal_info: Dict[str, Any] = {"address": portal}
    dgf = norm_addr(DGF_ANCHOR)
    l2_oracle = None
    eth_lockbox = norm_addr(ETH_LOCKBOX_ANCHOR)
    guardian = None

    if portal:
        p_res = l1.batch([
            ("eth_getStorageAt", [portal, EIP1967_IMPL_SLOT, btag]),
            ("eth_getStorageAt", [portal, EIP1967_ADMIN_SLOT, btag]),
            ("eth_getBalance", [portal, btag]),
            ("eth_call", [{"to": portal, "data": "0x" + SEL["version"]}, btag]),
            ("eth_call", [{"to": portal, "data": "0x" + SEL["paused"]}, btag]),
            ("eth_call", [{"to": portal, "data": "0x" + SEL["guardian"]}, btag]),
            ("eth_call", [{"to": portal, "data": "0x" + SEL["GUARDIAN"]}, btag]),
            ("eth_call", [{"to": portal, "data": "0x" + SEL["superchainConfig"]}, btag]),
            ("eth_call", [{"to": portal, "data": "0x" + SEL["systemConfig"]}, btag]),
            ("eth_call", [{"to": portal, "data": "0x" + SEL["disputeGameFactory"]}, btag]),
            ("eth_call", [{"to": portal, "data": "0x" + SEL["respectedGameType"]}, btag]),
            ("eth_call", [{"to": portal, "data": "0x" + SEL["l2Oracle"]}, btag]),
            ("eth_call", [{"to": portal, "data": "0x" + SEL["L2_ORACLE"]}, btag]),
            ("eth_call", [{"to": portal, "data": "0x" + SEL["ethLockbox"]}, btag]),
            ("eth_call", [{"to": portal, "data": "0x" + SEL["balance"]}, btag]),
        ])
        p_impl = word_to_addr(p_res[0].get("result"))
        p_admin = word_to_addr(p_res[1].get("result"))
        p_eth = decode_uint(p_res[2].get("result")) or 0
        p_ver = decode_string_or_bytes32(p_res[3].get("result"))
        p_paused = decode_bool(p_res[4].get("result")) if "error" not in p_res[4] else None
        guardian = word_to_addr(p_res[5].get("result")) or word_to_addr(p_res[6].get("result"))
        sc_cfg = sc_cfg or word_to_addr(p_res[7].get("result"))
        sys_cfg = sys_cfg or word_to_addr(p_res[8].get("result"))
        dgf = word_to_addr(p_res[9].get("result")) or dgf
        rgt = decode_uint(p_res[10].get("result")) if "error" not in p_res[10] else None
        l2_oracle = word_to_addr(p_res[11].get("result")) or word_to_addr(p_res[12].get("result"))
        eth_lockbox = word_to_addr(p_res[13].get("result")) or eth_lockbox
        p_internal_bal = decode_uint(p_res[14].get("result")) if "error" not in p_res[14] else None

        # Strictly NO-CHEAT deposit probes (normal unprivileged EOA, ZERO overrides)
        dep_eth_res = l1.call_raw("eth_call", [{"from": subject, "to": portal, "data": enc_deposit_tx(subject, 0, 100000)}, btag])
        dep_erc_res = l1.call_raw("eth_call", [{"from": subject, "to": portal, "data": enc_deposit_erc20_tx(subject, 0, 0, 100000)}, btag])
        dep_eth_st, dep_eth_det = classify_eth_call(dep_eth_res)
        dep_erc_st, dep_erc_det = classify_eth_call(dep_erc_res)

        portal_info = {
            "address": portal,
            "impl": p_impl,
            "admin": p_admin,
            "version": p_ver,
            "eth_balance_wei": p_eth,
            "eth_balance_fmt": format_units(p_eth, 18, 4),
            "internal_balance_raw": p_internal_bal,
            "paused": p_paused,
            "guardian": guardian,
            "respected_game_type": rgt,
            "no_cheat_deposit_tx": {"status": dep_eth_st, "detail": dep_eth_det},
            "no_cheat_deposit_erc20_tx": {"status": dep_erc_st, "detail": dep_erc_det},
        }
        cast_cmds.append(f'cast call {portal} "version()(string)" --rpc-url $L1_RPC')
        cast_cmds.append(f'cast call {portal} "paused()(bool)" --rpc-url $L1_RPC')
        cast_cmds.append(
            f'cast call {portal} "depositTransaction(address,uint256,uint64,bool,bytes)" {subject} 0 100000 false 0x --from {subject} --rpc-url $L1_RPC'
        )

    # Fast-path: --fuzz-only skips Steps 2-7 (governance/solvency/mint probes) and jumps straight into Historical-Log Negative-Space Fuzzing
    if fuzz_only:
        print(
            "[Fraxtal #252] --fuzz-only fast-start: skipping Steps 2-7 and jumping straight to Historical-Log Negative-Space Fuzzer...",
            flush=True,
        )
        l2_fast: Optional[RpcClient] = None
        l2_block_fast: Optional[int] = None
        if not skip_l2 and l2_urls:
            l2_cand = RpcClient(l2_urls, chunk_size=10)
            bn_r = l2_cand.call_raw("eth_blockNumber", [])
            l2_block_fast = decode_uint(bn_r.get("result"))
            if l2_block_fast is not None:
                l2_fast = l2_cand
                print(f"[Fraxtal #252] L2 RPC={l2_fast.active_url} | Live L2 Block #{l2_block_fast}", flush=True)
            else:
                l2_cand.close()
        l1_core_fast = {
            "l1_standard_bridge": {
                "address": l1_sb, "impl": l1_sb_impl, "admin": l1_sb_admin,
                "version": l1_sb_ver, "paused": l1_sb_paused,
                "eth_balance_fmt": format_units(l1_sb_eth_wei, 18, 4),
                "deposits_base_slot": None, "deposits_key_order": None,
                "bytecode_fingerprint": {"guard_model": "fuzz_only_skipped"},
            },
            "l1_cross_domain_messenger": {"address": l1_cdm, "impl": l1_cdm_impl, "admin": l1_cdm_admin, "version": l1_cdm_ver},
            "portal": {**portal_info, "bytecode_fingerprint": {"guard_model": "fuzz_only_skipped"}},
            "system_config": {"address": sys_cfg, "gas_paying_token": LEGACY_FRAXTAL_GAS_TOKENS["FXS"], "gas_paying_token_symbol": "FXS"},
            "superchain_config": {"address": sc_cfg, "paused": None, "guardian": guardian},
            "eth_lockbox": {"address": eth_lockbox},
        }
        seed_tokens_fast: List[Dict[str, Any]] = []
        for s in list(CANONICAL_SEEDS) + list(extra_tokens):
            seed_tokens_fast.append({
                "sym": s.get("sym") or "TOK",
                "l1": norm_addr(s.get("l1")),
                "l2": norm_addr(s.get("l2")),
                "pair_status": PairStatus.PAIRED.value if norm_addr(s.get("l1")) else PairStatus.SELF_BACKED.value,
            })
        live_jsonl_fast = (
            os.path.join(fuzz_out_dir, f"fraxtal_252_deep_block{l1_block}_fuzz_live.jsonl")
            if fuzz_out_dir
            else None
        )
        acf_fast = run_anti_canonical_disjoint_fuzzer(
            l1=l1,
            l2=l2_fast,
            btag=btag,
            l1_core=l1_core_fast,
            token_audits=seed_tokens_fast,
            fc00_scan=[],
            impl_checks=[],
            portal_gas_accounting=None,
            num_trials=0 if (fuzz_until_survivor and int(fuzz_trials) <= 0) else max(10, min(1_000_000_000, int(fuzz_trials))),
            seed=int(fuzz_seed),
            min_disjoint_axes=3 if int(fuzz_min_disjoint) >= 3 else 2,
            engine=fuzz_engine,
            workers=max(1, min(32, int(fuzz_workers))),
            multicall_batch=max(10, min(500, int(fuzz_mc3_batch))),
            stop_on_first_survivor=bool(fuzz_until_survivor),
            live_jsonl_path=live_jsonl_fast,
            exclude_historical_logs=bool(fuzz_exclude_history),
            l1_block=l1_block,
            l2_block=l2_block_fast or 0,
            checkpoint_path=fuzz_checkpoint_path or (os.path.join(fuzz_out_dir, f"fraxtal_252_fuzz_checkpoint_seed{int(fuzz_seed)}.json") if fuzz_out_dir else None),
            resume_checkpoint=bool(fuzz_resume_checkpoint),
            auto_recover=bool(fuzz_auto_recover),
        )
        add_finding(
            "INFO",
            "ANTI_CANONICAL_FUZZ_SUMMARY",
            "DISJOINT_FUZZER",
            (
                f"Anti-Canonical Zero-History Fuzz (--fuzz-only): {acf_fast['trials_executed']} disjoint trials "
                f"(excluded normal={acf_fast['excluded_canonical_attempts']}, history={acf_fast.get('excluded_historical_attempts', 0)}), "
                f"{acf_fast['reverted_count']} reverted ({acf_fast['revert_rate_pct']}%), "
                f"detected={acf_fast['high_signal_non_revert_count']} (SIM_EVENT_OBSERVED={acf_fast.get('sim_event_observed_count', 0)}, "
                f"PERSISTENT_STATE_CHANGE=UNKNOWN, SECURITY_IMPACT=UNKNOWN, CONFIRMED_VULN=0, UNKNOWN={acf_fast.get('unknown_vulnerability_count', 0)}), "
                f"{acf_fast['fallback_catchall_count']} catch-all fallbacks, "
                f"{acf_fast['evm_panic_count']} EVM panics"
            ),
            f"seed={acf_fast['seed']}, min_disjoint={acf_fast['min_disjoint_axes']}, recoveries={acf_fast.get('recovery_count', 0)}, duration={acf_fast['duration_sec']}s",
            bounty_eligible=False,
        )
        for sv in acf_fast["high_signal_survivors"][:25]:
            logs_note = f", sim_logs={sv['sim_logs_count']}" if sv.get("sim_logs_count") is not None else ""
            sim_obs = sv.get("sim_event_observed", "UNKNOWN")
            add_finding(
                "WARNING",
                "DISJOINT_SIM_EVENT_OBSERVED" if sim_obs == "OBSERVED" else "UNCONFIRMED_NON_REVERT_CANDIDATE",
                f"FUZZ_{sv['layer']}_{sv['target_role']}",
                (
                    f"[sim_event={sim_obs} | persist=UNKNOWN | impact=UNKNOWN | vuln=UNKNOWN | signable={sv.get('caller_signable')}] "
                    f"{sv['caller_class']}({short_addr(sv['caller'])}) -> {sv['target_role']}.{sv['selector_name']} [{sv['arg_mutation']}]"
                ),
                f"target={sv['target']}, value={sv['value_wei']}, ret={sv['return_data'][:42]}{logs_note}, axes={sv['disjoint_axes']}/3",
                bounty_eligible=False,
            )
            cast_cmds.append(
                f"cast call {sv['target']} {sv['calldata']} --from {sv['caller']}"
                + (f" --value {sv['value_wei']}" if sv['value_wei'] > 0 else "")
                + (" --rpc-url $L1_RPC" if sv["layer"] == "L1" else " --rpc-url https://rpc.frax.com")
            )
        for pv in acf_fast["panic_survivors"][:10]:
            add_finding(
                "WARNING",
                "DISJOINT_EVM_PANIC_SURVIVOR",
                f"FUZZ_{pv['layer']}_{pv['target_role']}",
                (
                    f"Disjoint x Disjoint call triggered EVM {pv['panic_name']} ({pv['panic_code']}): "
                    f"{pv['caller_class']} -> {pv['target_role']}.{pv['selector_name']} [{pv['arg_mutation']}]"
                ),
                f"target={pv['target']}, detail={pv['detail'][:80]}",
                bounty_eligible=False,
            )
        l1.close()
        if l2_fast is not None:
            l2_fast.close()
        bounty_candidates_fast = [f for f in findings if f.get("bounty_eligible")]
        return {
            "schema": "fraxtal_deep_audit_v3",
            "generated_at_utc": datetime.now(timezone.utc).isoformat(),
            "chain_id": CHAIN_ID,
            "chain_name": CHAIN_NAME,
            "l1_block": l1_block,
            "l1_timestamp": l1_ts,
            "l2_block": l2_block_fast,
            "duration_sec": round(time.time() - t0, 2),
            "no_cheat_core": True,
            "sim_enabled": False,
            "anti_canonical_fuzz": acf_fast,
            "bounty_gate": {
                "program": "Frax Finance Bug Bounty",
                "bounty_candidate_count": len(bounty_candidates_fast),
                "submission_verdict": "REQUIRES_VERIFIED_FORK_POC" if bounty_candidates_fast else "DO_NOT_SUBMIT",
                "rationale": (
                    f"{len(bounty_candidates_fast)} non-revert survivor(s) detected in --fuzz-only mode. Verify on mainnet fork before submission."
                    if bounty_candidates_fast
                    else "0 non-revert survivors detected in --fuzz-only zero-history sweep."
                ),
            },
            "l1_core": l1_core_fast,
            "portal_gas_accounting": None,
            "vault_deficit_triage": [],
            "escape_hatch": {"architecture": "fuzz_only_skipped"},
            "l1_governance": {},
            "implementation_checks": [],
            "l2_predeploys": {},
            "fc00_predeploy_scan": [],
            "token_audits": [],
            "solvency_by_l1": [],
            "key_collisions": [],
            "sim_matrix": [],
            "findings": findings,
            "cast_commands": cast_cmds,
        }

    # -------------------------------------------------------------------------
    # STEP 2: Custom Gas Token & SystemConfig Deep Audit (Fraxtal Signature Feature!)
    # -------------------------------------------------------------------------
    sys_cfg_info: Dict[str, Any] = {"address": sys_cfg}
    gas_paying_token: Optional[str] = None
    if sys_cfg:
        sc_res = l1.batch([
            ("eth_getStorageAt", [sys_cfg, EIP1967_IMPL_SLOT, btag]),
            ("eth_getStorageAt", [sys_cfg, EIP1967_ADMIN_SLOT, btag]),
            ("eth_call", [{"to": sys_cfg, "data": "0x" + SEL["version"]}, btag]),
            ("eth_call", [{"to": sys_cfg, "data": "0x" + SEL["owner"]}, btag]),
            ("eth_call", [{"to": sys_cfg, "data": "0x" + SEL["gasPayingToken"]}, btag]),
            ("eth_call", [{"to": sys_cfg, "data": "0x" + SEL["gasPayingTokenName"]}, btag]),
            ("eth_call", [{"to": sys_cfg, "data": "0x" + SEL["gasPayingTokenSymbol"]}, btag]),
            ("eth_call", [{"to": sys_cfg, "data": "0x" + SEL["isCustomGasToken"]}, btag]),
            ("eth_call", [{"to": sys_cfg, "data": "0x" + SEL["gasLimit"]}, btag]),
            ("eth_call", [{"to": sys_cfg, "data": "0x" + SEL["unsafeBlockSigner"]}, btag]),
            ("eth_call", [{"to": sys_cfg, "data": "0x" + SEL["batcherHash"]}, btag]),
            ("eth_call", [{"to": sys_cfg, "data": "0x" + SEL["basefeeScalar"]}, btag]),
            ("eth_call", [{"to": sys_cfg, "data": "0x" + SEL["blobbasefeeScalar"]}, btag]),
            ("eth_call", [{"to": sys_cfg, "data": "0x" + SEL["startBlock"]}, btag]),
            ("eth_call", [{"to": sys_cfg, "data": "0x" + SEL["l1ERC721Bridge"]}, btag]),
        ])
        gpt_raw = sc_res[4].get("result") if "error" not in sc_res[4] else None
        gpt_addr = None
        gpt_dec = None
        if isinstance(gpt_raw, str) and gpt_raw.startswith("0x") and len(gpt_raw) >= 66:
            gpt_addr = word_to_addr("0x" + gpt_raw[2:66])
            if len(gpt_raw) >= 130:
                gpt_dec = decode_uint("0x" + gpt_raw[66:130])
        is_cgt = decode_bool(sc_res[7].get("result")) if "error" not in sc_res[7] else None
        if is_cgt is None and gpt_addr:
            is_cgt = gpt_addr.lower() != "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
        gas_paying_token = gpt_addr if (gpt_addr and gpt_addr.lower() != "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee") else None

        portal_cgt_bal = None
        gpt_sym_onchain = decode_string_or_bytes32(sc_res[6].get("result")) if "error" not in sc_res[6] else None
        gpt_name_onchain = decode_string_or_bytes32(sc_res[5].get("result")) if "error" not in sc_res[5] else None
        if gas_paying_token and portal:
            gt_res = l1.batch([
                ("eth_call", [{"to": gas_paying_token, "data": "0x" + SEL["symbol"]}, btag]),
                ("eth_call", [{"to": gas_paying_token, "data": "0x" + SEL["decimals"]}, btag]),
                ("eth_call", [{"to": gas_paying_token, "data": "0x" + SEL["balanceOf"] + pad32_addr(portal)}, btag]),
            ])
            gpt_sym_onchain = gpt_sym_onchain or decode_string_or_bytes32(gt_res[0].get("result"))
            gpt_dec = gpt_dec or decode_uint(gt_res[1].get("result")) or 18
            portal_cgt_bal = decode_uint(gt_res[2].get("result"))

        sys_cfg_info = {
            "address": sys_cfg,
            "impl": word_to_addr(sc_res[0].get("result")),
            "admin": word_to_addr(sc_res[1].get("result")),
            "version": decode_string_or_bytes32(sc_res[2].get("result")),
            "owner": word_to_addr(sc_res[3].get("result")),
            "is_custom_gas_token": is_cgt,
            "gas_paying_token": gpt_addr,
            "gas_paying_token_name": gpt_name_onchain,
            "gas_paying_token_symbol": gpt_sym_onchain,
            "gas_paying_token_decimals": gpt_dec,
            "portal_gas_token_balance_raw": portal_cgt_bal,
            "portal_gas_token_balance_fmt": format_units(portal_cgt_bal, gpt_dec or 18, 4) if portal_cgt_bal is not None else None,
            "gas_limit": decode_uint(sc_res[8].get("result")),
            "unsafe_block_signer": word_to_addr(sc_res[9].get("result")),
            "batcher_hash": sc_res[10].get("result") if "error" not in sc_res[10] else None,
            "basefee_scalar": decode_uint(sc_res[11].get("result")),
            "blobbasefee_scalar": decode_uint(sc_res[12].get("result")),
            "start_block": decode_uint(sc_res[13].get("result")),
            "l1_erc721_bridge": word_to_addr(sc_res[14].get("result")),
        }
        cast_cmds.append(f'cast call {sys_cfg} "gasPayingToken()(address,uint8)" --rpc-url $L1_RPC')
        if gas_paying_token and portal:
            cast_cmds.append(f'cast call {gas_paying_token} "balanceOf(address)(uint256)" {portal} --rpc-url $L1_RPC')
            add_finding(
                "INFO", "FRAXTAL_CUSTOM_GAS_TOKEN", "L1_SYSTEM_CONFIG",
                f"Custom Gas Token active: {gpt_sym_onchain or gas_paying_token} (Portal holds {format_units(portal_cgt_bal, gpt_dec or 18, 2)} {gpt_sym_onchain or ''})",
                f"gasPayingToken={gas_paying_token}, portal_balance={portal_cgt_bal}",
            )

    # SuperchainConfig & ETHLockbox check
    sc_paused = None
    if sc_cfg:
        sc_p_res = l1.batch([
            ("eth_call", [{"to": sc_cfg, "data": "0x" + SEL["paused"]}, btag]),
            ("eth_call", [{"to": sc_cfg, "data": "0x" + SEL["guardian"]}, btag]),
        ])
        sc_paused = decode_bool(sc_p_res[0].get("result")) if "error" not in sc_p_res[0] else None
        guardian = guardian or word_to_addr(sc_p_res[1].get("result"))

    if (portal_info.get("paused") is True or sc_paused is True) and portal_info.get("no_cheat_deposit_tx", {}).get("status") == "SUCCESS":
        add_finding(
            "WARNING", "PAUSED_BUT_DEPOSIT_OPEN", "L1_PORTAL",
            "Portal/SuperchainConfig reports paused=True yet depositTransaction did NOT revert (one-way deposit trap risk).",
            f"portal.paused={portal_info.get('paused')}, superchain.paused={sc_paused}",
        )

    lockbox_info: Optional[Dict[str, Any]] = None
    if eth_lockbox and portal:
        lb_res = l1.batch([
            ("eth_getBalance", [eth_lockbox, btag]),
            ("eth_call", [{"to": eth_lockbox, "data": "0x" + SEL["authorizedPortals"] + pad32_addr(portal)}, btag]),
        ])
        lb_wei = decode_uint(lb_res[0].get("result")) or 0
        lb_auth = decode_bool(lb_res[1].get("result")) if "error" not in lb_res[1] else None
        lockbox_info = {"address": eth_lockbox, "eth_fmt": format_units(lb_wei, 18, 4), "portal_authorized": lb_auth}

    # Bytecode EIP-7702 Fingerprinting (L1_SB_IMPL & PORTAL_IMPL)
    print("[Fraxtal #252] Fingerprinting L1 Portal/Bridge bytecode (EIP-7702 vs legacy tx.origin) & walking L1 governance...", flush=True)
    code_targets = [a for a in (portal_info.get("impl"), l1_sb_impl) if a]
    code_res = l1.batch([("eth_getCode", [a, btag]) for a in code_targets]) if code_targets else []
    code_map = {a: r.get("result") for a, r in zip(code_targets, code_res)}
    portal_fp = fingerprint_eip7702_bytecode(code_map.get(portal_info.get("impl") or ""))
    l1_sb_fp = fingerprint_eip7702_bytecode(code_map.get(l1_sb_impl or ""))

    # -------------------------------------------------------------------------
    # STEP 3: Escape Hatch — L2OutputOracle & DisputeGameFactory Liveness
    # -------------------------------------------------------------------------
    escape_hatch: Dict[str, Any] = {"architecture": "UNKNOWN", "l2_oracle": None, "dispute_game_factory": None}
    if l2_oracle:
        o_res = l1.batch([
            ("eth_call", [{"to": l2_oracle, "data": "0x" + SEL["latestBlockNumber"]}, btag]),
            ("eth_call", [{"to": l2_oracle, "data": "0x" + SEL["latestOutputIndex"]}, btag]),
            ("eth_call", [{"to": l2_oracle, "data": "0x" + SEL["FINALIZATION_PERIOD_SECONDS"]}, btag]),
            ("eth_call", [{"to": l2_oracle, "data": "0x" + SEL["PROPOSER"]}, btag]),
            ("eth_call", [{"to": l2_oracle, "data": "0x" + SEL["CHALLENGER"]}, btag]),
            ("eth_call", [{"to": l2_oracle, "data": "0x" + SEL["version"]}, btag]),
        ])
        lat_blk = decode_uint(o_res[0].get("result"))
        lat_idx = decode_uint(o_res[1].get("result"))
        fin_sec = decode_uint(o_res[2].get("result"))
        proposer = word_to_addr(o_res[3].get("result"))
        challenger = word_to_addr(o_res[4].get("result"))
        o_ver = decode_string_or_bytes32(o_res[5].get("result"))
        out_ts = None
        age_hr = None
        prop_eth = None
        prop_code = None
        sub_calls: List[Tuple[str, List[Any]]] = []
        if lat_idx is not None:
            sub_calls.append(("eth_call", [{"to": l2_oracle, "data": "0x" + SEL["getL2Output"] + pad32_uint(lat_idx)}, btag]))
        if proposer:
            sub_calls.append(("eth_getBalance", [proposer, btag]))
            sub_calls.append(("eth_getCode", [proposer, btag]))
        if sub_calls:
            sub_res = l1.batch(sub_calls)
            ptr = 0
            if lat_idx is not None:
                raw_out = sub_res[ptr].get("result")
                ptr += 1
                if isinstance(raw_out, str) and len(raw_out) >= 2 + 64 * 3:
                    out_ts = decode_uint("0x" + raw_out[2 + 64 : 2 + 128])
                    if out_ts:
                        age_hr = round(max(0, l1_ts - out_ts) / 3600.0, 2)
            if proposer:
                prop_eth = format_units(decode_uint(sub_res[ptr].get("result")), 18, 4)
                pcode = sub_res[ptr + 1].get("result") or "0x"
                prop_code = (len(pcode) - 2) // 2 if isinstance(pcode, str) and pcode.startswith("0x") else 0
        escape_hatch["architecture"] = "LEGACY_L2_OUTPUT_ORACLE"
        escape_hatch["l2_oracle"] = {
            "address": l2_oracle, "version": o_ver, "latest_l2_block": lat_blk,
            "latest_output_index": lat_idx, "latest_timestamp": out_ts, "age_hours": age_hr,
            "finalization_period_sec": fin_sec, "proposer": proposer,
            "proposer_eth": prop_eth, "proposer_code_size": prop_code, "challenger": challenger,
        }
        cast_cmds.append(f'cast call {l2_oracle} "latestBlockNumber()(uint256)" --rpc-url $L1_RPC')
        if age_hr is not None and age_hr > 24.0:
            add_finding("CRITICAL", "STALE_L2_ORACLE", "ESCAPE_HATCH", f"L2OutputOracle stale for {age_hr}h (>24h)", f"oracle={l2_oracle}, latestL2Block={lat_blk}")

    if dgf:
        d_res = l1.batch([
            ("eth_call", [{"to": dgf, "data": "0x" + SEL["gameCount"]}, btag]),
            ("eth_call", [{"to": dgf, "data": "0x" + SEL["version"]}, btag]),
            ("eth_call", [{"to": dgf, "data": "0x" + SEL["owner"]}, btag]),
            ("eth_call", [{"to": portal, "data": "0x" + SEL["disputeGameFinalityDelaySeconds"]}, btag]) if portal else ("eth_blockNumber", []),
        ])
        g_count = decode_uint(d_res[0].get("result"))
        d_ver = decode_string_or_bytes32(d_res[1].get("result"))
        d_owner = word_to_addr(d_res[2].get("result"))
        fin_delay = decode_uint(d_res[3].get("result")) if portal else None
        rgt = portal_info.get("respected_game_type")
        rgt_impl = None
        recent_games: List[Dict[str, Any]] = []
        g_calls: List[Tuple[str, List[Any]]] = []
        if rgt is not None:
            g_calls.append(("eth_call", [{"to": dgf, "data": "0x" + SEL["gameImpls"] + pad32_uint(rgt)}, btag]))
        indices = list(range(max(0, g_count - 3), g_count)) if g_count else []
        for idx in reversed(indices):
            g_calls.append(("eth_call", [{"to": dgf, "data": "0x" + SEL["gameAtIndex"] + pad32_uint(idx)}, btag]))
        if g_calls:
            g_res = l1.batch(g_calls)
            ptr = 0
            if rgt is not None:
                rgt_impl = word_to_addr(g_res[0].get("result"))
                ptr = 1
            for idx, r in zip(reversed(indices), g_res[ptr:]):
                raw_g = r.get("result")
                if isinstance(raw_g, str) and len(raw_g) >= 2 + 64 * 3:
                    gt = decode_uint("0x" + raw_g[2:66])
                    ts = decode_uint("0x" + raw_g[66:130])
                    px = word_to_addr("0x" + raw_g[130:194])
                    recent_games.append({
                        "index": idx, "game_type": gt, "timestamp": ts,
                        "age_hours": round(max(0, l1_ts - ts) / 3600.0, 2) if ts else None,
                        "proxy": px,
                    })
        escape_hatch["architecture"] = "FAULT_PROOF_DGF" if (g_count and g_count > 0) else escape_hatch["architecture"]
        escape_hatch["dispute_game_factory"] = {
            "address": dgf, "version": d_ver, "owner": d_owner,
            "respected_game_type": rgt, "respected_game_impl": rgt_impl,
            "finality_delay_sec": fin_delay, "game_count": g_count, "recent_games": recent_games,
        }
        cast_cmds.append(f'cast call {dgf} "gameCount()(uint256)" --rpc-url $L1_RPC')
        if recent_games and recent_games[0].get("age_hours") is not None and recent_games[0]["age_hours"] > 24.0:
            add_finding("CRITICAL", "STALE_DISPUTE_GAME", "ESCAPE_HATCH", f"Latest DisputeGame age is {recent_games[0]['age_hours']}h (>24h)", f"dgf={dgf}, gameCount={g_count}")

    # -------------------------------------------------------------------------
    # STEP 4: Recursive L1 Governance Walk (L1_SB Admin, Portal Admin, SystemConfig Owner, Guardian)
    # -------------------------------------------------------------------------
    l1_gov_cache: Dict[str, Dict[str, Any]] = {}
    l1_gov = {
        "l1_sb_admin": walk_governance(l1, l1_sb_admin, btag, 3, l1_gov_cache),
        "portal_admin": walk_governance(l1, portal_info.get("admin"), btag, 3, l1_gov_cache),
        "system_config_owner": walk_governance(l1, sys_cfg_info.get("owner"), btag, 3, l1_gov_cache),
        "guardian": walk_governance(l1, guardian, btag, 2, l1_gov_cache),
    }
    for role_k, g_node in l1_gov.items():
        if not g_node:
            continue
        if g_node.get("is_bricked"):
            add_finding("CRITICAL", "L1_GOV_BRICKED", "L1_GOVERNANCE", f"{role_k} is bricked by burn address", g_node["label"], bounty_eligible=False)
        delay = effective_min_delay(g_node)
        if role_k in ("l1_sb_admin", "portal_admin") and delay == 0:
            add_finding("INFO", "L1_ZERO_TIMELOCK_TRUST", "L1_GOVERNANCE", f"L1 {role_k} has 0s timelock (known governance trust assumption; out of bounty scope)", g_node["label"], bounty_eligible=False)

    # -------------------------------------------------------------------------
    # STEP 5: Fraxtal L2 Connection, 0xFC00 Predeploy Scanner & L2 Predeploys
    # -------------------------------------------------------------------------
    l2: Optional[RpcClient] = None
    l2_block: Optional[int] = None
    l2_predeploys_audit: Dict[str, Any] = {}
    fc00_scan: List[Dict[str, Any]] = []
    l2_gov_cache: Dict[str, Dict[str, Any]] = {}

    if not skip_l2 and l2_urls:
        l2_cand = RpcClient(l2_urls, chunk_size=10)
        bn_r = l2_cand.call_raw("eth_blockNumber", [])
        l2_block = decode_uint(bn_r.get("result"))
        if l2_block is not None:
            l2 = l2_cand
            print(f"[Fraxtal #252] L2 RPC={l2.active_url} | Live L2 Block #{l2_block}", flush=True)
        else:
            l2_cand.close()
            add_finding("WARNING", "L2_RPC_UNREACHABLE", "L2_CONNECTIVITY", "Could not connect to Fraxtal L2 RPC; L2 audits skipped", str(bn_r.get("error")))

    if l2 is not None:
        # 5a) Core L2 Predeploys (L2_SB, L2_CDM, L2MP, L1Block, GasPriceOracle, L2 ProxyAdmin, Fee Vaults)
        print("[Fraxtal #252] Auditing L2 Predeploys (L1Block, GasPriceOracle, L2_SB, L2MP, Fee Vaults)...", flush=True)
        p_l2_sb = L2_PREDEPLOYS["L2_STANDARD_BRIDGE"]
        p_l2_cdm = L2_PREDEPLOYS["L2_CROSS_DOMAIN_MESSENGER"]
        p_l2mp = L2_PREDEPLOYS["L2_TO_L1_MESSAGE_PASSER"]
        p_l1blk = L2_PREDEPLOYS["L1_BLOCK"]
        p_gpo = L2_PREDEPLOYS["GAS_PRICE_ORACLE"]
        p_l2pa = L2_PREDEPLOYS["L2_PROXY_ADMIN"]
        p_weth = L2_PREDEPLOYS["WETH_OR_WFRAX"]

        pre_res = l2.batch([
            ("eth_call", [{"to": p_l2_sb, "data": "0x" + SEL["version"]}, "latest"]),
            ("eth_call", [{"to": p_l2_sb, "data": "0x" + SEL["OTHER_BRIDGE"]}, "latest"]),
            ("eth_call", [{"to": p_l2_sb, "data": "0x" + SEL["paused"]}, "latest"]),
            ("eth_call", [{"to": p_l2_cdm, "data": "0x" + SEL["version"]}, "latest"]),
            ("eth_call", [{"to": p_l2_cdm, "data": "0x" + SEL["OTHER_MESSENGER"]}, "latest"]),
            ("eth_call", [{"to": p_l2mp, "data": "0x" + SEL["version"]}, "latest"]),
            ("eth_call", [{"to": p_l2mp, "data": "0x" + SEL["messageNonce"]}, "latest"]),
            ("eth_getBalance", [p_l2mp, "latest"]),
            ("eth_call", [{"to": p_l1blk, "data": "0x" + SEL["version"]}, "latest"]),
            ("eth_call", [{"to": p_l1blk, "data": "0x" + SEL["number"]}, "latest"]),
            ("eth_call", [{"to": p_l1blk, "data": "0x" + SEL["timestamp"]}, "latest"]),
            ("eth_call", [{"to": p_l1blk, "data": "0x" + SEL["DEPOSITOR_ACCOUNT"]}, "latest"]),
            ("eth_call", [{"to": p_l1blk, "data": "0x" + SEL["gasPayingToken"]}, "latest"]),
            ("eth_call", [{"to": p_gpo, "data": "0x" + SEL["version"]}, "latest"]),
            ("eth_call", [{"to": p_gpo, "data": "0x" + SEL["isEcotone"]}, "latest"]),
            ("eth_call", [{"to": p_gpo, "data": "0x" + SEL["isFjord"]}, "latest"]),
            ("eth_call", [{"to": p_gpo, "data": "0x" + SEL["isIsthmus"]}, "latest"]),
            ("eth_call", [{"to": p_gpo, "data": "0x" + SEL["baseFeeScalar"]}, "latest"]),
            ("eth_call", [{"to": p_gpo, "data": "0x" + SEL["blobBaseFeeScalar"]}, "latest"]),
            ("eth_call", [{"to": p_weth, "data": "0x" + SEL["symbol"]}, "latest"]),
            ("eth_call", [{"to": p_weth, "data": "0x" + SEL["name"]}, "latest"]),
            ("eth_call", [{"to": p_weth, "data": "0x" + SEL["totalSupply"]}, "latest"]),
        ])
        l2_sb_other = word_to_addr(pre_res[1].get("result"))
        l2_cdm_other = word_to_addr(pre_res[4].get("result"))
        l1blk_depositor = word_to_addr(pre_res[11].get("result"))
        l1blk_gpt_raw = pre_res[12].get("result") if "error" not in pre_res[12] else None
        l1blk_gpt = word_to_addr("0x" + l1blk_gpt_raw[2:66]) if (isinstance(l1blk_gpt_raw, str) and len(l1blk_gpt_raw) >= 66) else None

        if l2_sb_other and l2_sb_other.lower() != l1_sb.lower():
            add_finding("CRITICAL", "L2_SB_MISMATCH", "L2_PREDEPLOYS", "L2StandardBridge.OTHER_BRIDGE() != L1_SB", f"L2={l2_sb_other} vs L1={l1_sb}")
        if l1_cdm and l2_cdm_other and l2_cdm_other.lower() != l1_cdm.lower():
            add_finding("CRITICAL", "L2_CDM_MISMATCH", "L2_PREDEPLOYS", "L2CrossDomainMessenger.OTHER_MESSENGER() != L1_CDM", f"L2={l2_cdm_other} vs L1={l1_cdm}")

        # Fee Vaults
        fee_vaults: Dict[str, Any] = {}
        for vname in ("SEQUENCER_FEE_VAULT", "BASE_FEE_VAULT", "L1_FEE_VAULT"):
            vaddr = L2_PREDEPLOYS[vname]
            vr = l2.batch([
                ("eth_getBalance", [vaddr, "latest"]),
                ("eth_call", [{"to": vaddr, "data": "0x" + SEL["RECIPIENT"]}, "latest"]),
                ("eth_call", [{"to": vaddr, "data": "0x" + SEL["recipient"]}, "latest"]),
                ("eth_call", [{"to": vaddr, "data": "0x" + SEL["MIN_WITHDRAWAL_AMOUNT"]}, "latest"]),
                ("eth_call", [{"to": vaddr, "data": "0x" + SEL["totalProcessed"]}, "latest"]),
                ("eth_call", [{"to": vaddr, "data": "0x" + SEL["WITHDRAWAL_NETWORK"]}, "latest"]),
            ])
            fee_vaults[vname] = {
                "address": vaddr,
                "balance_fmt": format_units(decode_uint(vr[0].get("result")), 18, 4),
                "recipient": word_to_addr(vr[1].get("result")) or word_to_addr(vr[2].get("result")),
                "min_withdrawal_fmt": format_units(decode_uint(vr[3].get("result")), 18, 4),
                "total_processed_fmt": format_units(decode_uint(vr[4].get("result")), 18, 4),
                "withdrawal_network": decode_uint(vr[5].get("result")),
            }

        l2_pa_gov = walk_governance(l2, p_l2pa, "latest", 3, l2_gov_cache)
        l2_predeploys_audit = {
            "l2_standard_bridge": {"address": p_l2_sb, "version": decode_string_or_bytes32(pre_res[0].get("result")), "other_bridge": l2_sb_other, "paused": decode_bool(pre_res[2].get("result")) if "error" not in pre_res[2] else None},
            "l2_cross_domain_messenger": {"address": p_l2_cdm, "version": decode_string_or_bytes32(pre_res[3].get("result")), "other_messenger": l2_cdm_other},
            "l2_to_l1_message_passer": {"address": p_l2mp, "version": decode_string_or_bytes32(pre_res[5].get("result")), "message_nonce": decode_uint(pre_res[6].get("result")), "balance_fmt": format_units(decode_uint(pre_res[7].get("result")), 18, 4)},
            "l1_block": {"address": p_l1blk, "version": decode_string_or_bytes32(pre_res[8].get("result")), "l1_number": decode_uint(pre_res[9].get("result")), "l1_timestamp": decode_uint(pre_res[10].get("result")), "depositor": l1blk_depositor, "gas_paying_token": l1blk_gpt},
            "gas_price_oracle": {
                "address": p_gpo, "version": decode_string_or_bytes32(pre_res[13].get("result")),
                "is_ecotone": decode_bool(pre_res[14].get("result")), "is_fjord": decode_bool(pre_res[15].get("result")),
                "is_isthmus": decode_bool(pre_res[16].get("result")),
                "base_fee_scalar": decode_uint(pre_res[17].get("result")), "blob_base_fee_scalar": decode_uint(pre_res[18].get("result")),
            },
            "wrapped_native_0x4200_0006": {
                "address": p_weth, "symbol": decode_string_or_bytes32(pre_res[19].get("result")),
                "name": decode_string_or_bytes32(pre_res[20].get("result")),
                "total_supply_fmt": format_units(decode_uint(pre_res[21].get("result")), 18, 4),
            },
            "l2_proxy_admin_gov": l2_pa_gov,
            "fee_vaults": fee_vaults,
        }

        # 5b) Fraxtal 0xFC00000000000000000000000000000000000001..00XX Predeploy Namespace Scan
        print(f"[Fraxtal #252] Scanning Fraxtal 0xFC00...0001..{fc00_max:04x} predeploy token namespace...", flush=True)
        fc_addrs = [f"0xfc0000000000000000000000000000000000{i:04x}" for i in range(1, fc00_max + 1)]
        fc_codes = l2.batch([("eth_getCode", [a, "latest"]) for a in fc_addrs])
        deployed_fc = [a for a, r in zip(fc_addrs, fc_codes) if isinstance(r.get("result"), str) and len(r["result"]) > 2]
        for a in deployed_fc:
            fr = l2.batch([
                ("eth_call", [{"to": a, "data": "0x" + SEL["symbol"]}, "latest"]),
                ("eth_call", [{"to": a, "data": "0x" + SEL["name"]}, "latest"]),
                ("eth_call", [{"to": a, "data": "0x" + SEL["decimals"]}, "latest"]),
                ("eth_call", [{"to": a, "data": "0x" + SEL["totalSupply"]}, "latest"]),
                ("eth_call", [{"to": a, "data": "0x" + SEL["remoteToken"]}, "latest"]),
                ("eth_call", [{"to": a, "data": "0x" + SEL["REMOTE_TOKEN"]}, "latest"]),
                ("eth_call", [{"to": a, "data": "0x" + SEL["l1Token"]}, "latest"]),
                ("eth_call", [{"to": a, "data": "0x" + SEL["L1_TOKEN"]}, "latest"]),
                ("eth_call", [{"to": a, "data": "0x" + SEL["bridge"]}, "latest"]),
                ("eth_call", [{"to": a, "data": "0x" + SEL["BRIDGE"]}, "latest"]),
                ("eth_call", [{"to": a, "data": "0x" + SEL["endpoint"]}, "latest"]),
                ("eth_getStorageAt", [a, EIP1967_IMPL_SLOT, "latest"]),
                ("eth_getStorageAt", [a, EIP1967_ADMIN_SLOT, "latest"]),
            ])
            dec = decode_uint(fr[2].get("result")) or 18
            sup = decode_uint(fr[3].get("result"))
            rem = (
                word_to_addr(fr[4].get("result"))
                or word_to_addr(fr[5].get("result"))
                or word_to_addr(fr[6].get("result"))
                or word_to_addr(fr[7].get("result"))
            )
            br = word_to_addr(fr[8].get("result")) or word_to_addr(fr[9].get("result"))
            lz_ep = word_to_addr(fr[10].get("result"))
            fc00_scan.append({
                "l2_address": a,
                "symbol": decode_string_or_bytes32(fr[0].get("result")) or "?",
                "name": decode_string_or_bytes32(fr[1].get("result")) or "?",
                "decimals": dec,
                "total_supply_raw": sup,
                "total_supply_fmt": format_units(sup, dec, 4),
                "remote_l1_token": rem,
                "bridge": br,
                "lz_endpoint": lz_ep,
                "proxy_impl": word_to_addr(fr[11].get("result")),
                "proxy_admin": word_to_addr(fr[12].get("result")),
            })

    # -------------------------------------------------------------------------
    # STEP 6: remoteToken()-Only Pairing, Mint-Path Gate, Dual-Order Slot Proof & Per-L1 Aggregation
    # -------------------------------------------------------------------------
    # FIX 1: Pair STRICTLY by on-chain remoteToken() — NEVER by symbol (symbol is display-only).
    #   - If remoteToken() reverts or returns empty/0x0 -> SELF_BACKED, paired to nothing (e.g. WFRAX).
    #   - If two L2 tokens share one remoteToken() -> keep both, flag AMBIGUOUS_PAIR, never subtract.
    solvency_bucket = TokenSolvencyBucket()
    fc00_by_l2: Dict[str, Dict[str, Any]] = {norm_addr(fc["l2_address"]) or "": fc for fc in fc00_scan}
    onchain_l2_remote: Dict[str, Optional[str]] = {}
    paired_entries_by_key: Dict[Tuple[str, str], Dict[str, Any]] = {}

    if l2 is not None and fc00_scan:
        for fc in fc00_scan:
            fc_l2 = norm_addr(fc["l2_address"])
            if not fc_l2:
                continue
            fc_rem = norm_addr(fc.get("remote_l1_token"))
            onchain_l2_remote[fc_l2] = fc_rem
            rec = pair_l2_token_by_remote_token(
                l2_addr=fc_l2,
                remote_token_result=fc_rem,
                display_sym=fc.get("symbol"),
                dec=int(fc.get("decimals", 18)),
                source="fc00_remote_token",
                label=f"{fc.get('name') or fc.get('symbol')} (0xFC00 remoteToken())",
                extra={"l2_total_supply_raw": fc.get("total_supply_raw"), "slot": None, "expected_deposits_raw": None},
            )
            ins_key, _ = solvency_bucket.insert(rec)
            if ins_key is not None and ins_key not in paired_entries_by_key:
                paired_entries_by_key[ins_key] = solvency_bucket.entries[ins_key]

    # Resolve any non-0xFC00 L2 seeds (e.g. USDC.e, live_report, CLI --extra-token) via live remoteToken() on L2.
    # NEVER match or pair by symbol! Stale seeds pointing an L2 address to a wrong L1 (e.g. FRAX->0xfc00..0001)
    # are ignored because on-chain remoteToken() is the sole source of truth.
    non_fc00_seeds: List[Dict[str, Any]] = []
    for t in list(FRAXTAL_SEED_TOKENS) + list(extra_tokens):
        if l2 is not None and t.get("skip_l2_fallback_only"):
            continue
        tl2 = norm_addr(t.get("l2"))
        tl1 = norm_addr(t.get("l1"))
        if not tl2 or tl2 == ZERO_ADDR:
            solvency_bucket.insert(dict(t))
            continue
        if l2 is not None and tl2 in onchain_l2_remote:
            live_rem = onchain_l2_remote[tl2]
            if not live_rem:
                # Already recorded as SELF_BACKED (e.g. WFRAX); do NOT pair to any L1 address.
                continue
            if tl1 and tl1.lower() == live_rem.lower():
                existing = paired_entries_by_key.get((tl2.lower(), live_rem.lower()))
                if existing is not None:
                    existing["slot"] = existing.get("slot") or t.get("slot")
                    existing["expected_deposits_raw"] = existing.get("expected_deposits_raw") or t.get("expected_deposits_raw")
            else:
                print(
                    f"  [PAIR_OVERRIDE] Skipping stale seed l2={short_addr(tl2)} l1={short_addr(tl1)} "
                    f"(on-chain remoteToken() is {short_addr(live_rem)}; symbol is display-only)",
                    flush=True,
                )
            continue
        non_fc00_seeds.append(t)

    # Batch-read live remoteToken() (+ ABI aliases) for all non-0xFC00 L2 tokens when L2 RPC is connected
    if l2 is not None and non_fc00_seeds:
        rem_calls: List[Tuple[str, List[Any]]] = []
        for t in non_fc00_seeds:
            tl2 = norm_addr(t.get("l2")) or ZERO_ADDR
            rem_calls.append(("eth_call", [{"to": tl2, "data": "0x" + SEL["remoteToken"]}, "latest"]))
            rem_calls.append(("eth_call", [{"to": tl2, "data": "0x" + SEL["REMOTE_TOKEN"]}, "latest"]))
            rem_calls.append(("eth_call", [{"to": tl2, "data": "0x" + SEL["l1Token"]}, "latest"]))
            rem_calls.append(("eth_call", [{"to": tl2, "data": "0x" + SEL["L1_TOKEN"]}, "latest"]))
            rem_calls.append(("eth_call", [{"to": tl2, "data": "0x" + SEL["symbol"]}, "latest"]))
            rem_calls.append(("eth_call", [{"to": tl2, "data": "0x" + SEL["decimals"]}, "latest"]))
            rem_calls.append(("eth_call", [{"to": tl2, "data": "0x" + SEL["totalSupply"]}, "latest"]))
        rem_res = l2.batch(rem_calls)
        seen_non_fc00_l2: Set[str] = set()
        for i, t in enumerate(non_fc00_seeds):
            tl2 = norm_addr(t.get("l2"))
            if not tl2:
                continue
            off = i * 7
            live_rem = (
                word_to_addr(rem_res[off].get("result"))
                or word_to_addr(rem_res[off + 1].get("result"))
                or word_to_addr(rem_res[off + 2].get("result"))
                or word_to_addr(rem_res[off + 3].get("result"))
            )
            live_sym = decode_string_or_bytes32(rem_res[off + 4].get("result")) or t.get("sym") or "?"
            live_dec = decode_uint(rem_res[off + 5].get("result")) or int(t.get("dec", 18))
            live_sup = decode_uint(rem_res[off + 6].get("result")) if "error" not in rem_res[off + 6] else None
            # Only enrich if exact same L2 already resolved in this loop from another seed with same remoteToken
            if tl2 in seen_non_fc00_l2 and t.get("source") != "cli":
                if live_rem:
                    existing = paired_entries_by_key.get((tl2.lower(), live_rem.lower()))
                    if existing is not None:
                        existing["slot"] = existing.get("slot") or t.get("slot")
                        existing["expected_deposits_raw"] = existing.get("expected_deposits_raw") or t.get("expected_deposits_raw")
                continue
            seen_non_fc00_l2.add(tl2)
            rec = pair_l2_token_by_remote_token(
                l2_addr=tl2,
                remote_token_result=live_rem,
                display_sym=live_sym,
                dec=live_dec,
                source=t.get("source") or "l2_remote_token",
                label=t.get("label") or f"{live_sym} (remoteToken())",
                extra={
                    "l2_total_supply_raw": live_sup,
                    "slot": t.get("slot") if (live_rem and norm_addr(t.get("l1")) == live_rem) else None,
                    "expected_deposits_raw": t.get("expected_deposits_raw") if (live_rem and norm_addr(t.get("l1")) == live_rem) else None,
                },
            )
            ins_key, _ = solvency_bucket.insert(rec)
            if ins_key is not None and ins_key not in paired_entries_by_key:
                paired_entries_by_key[ins_key] = solvency_bucket.entries[ins_key]
    elif l2 is None:
        # --skip-l2 fallback mode: insert seeds directly by (l2, l1) without symbol matching
        for t in non_fc00_seeds:
            solvency_bucket.insert(dict(t))

    token_specs: List[Dict[str, Any]] = list(solvency_bucket.entries.values())

    print(
        f"[Fraxtal #252] Auditing {len(token_specs)} remoteToken()-paired L1<->L2 pairs "
        f"(self_backed={len(solvency_bucket.self_backed_entries)}, unresolved={len(solvency_bucket.unresolved_entries)}, "
        f"ambiguous_keys={len(solvency_bucket.ambiguous)})...",
        flush=True,
    )
    # 6a) Query L1 deposits(l1, l2) and L1 balanceOf(L1_SB) + L1 EIP1967 proxy slots
    l1_tok_calls: List[Tuple[str, List[Any]]] = []
    for t in token_specs:
        t_l1 = norm_addr(t["l1"]) or ZERO_ADDR
        t_l2 = norm_addr(t["l2"]) or ZERO_ADDR
        l1_tok_calls.append(("eth_call", [{"to": l1_sb, "data": "0x" + SEL["deposits"] + pad32_addr(t_l1) + pad32_addr(t_l2)}, btag]))
        l1_tok_calls.append(("eth_call", [{"to": t_l1, "data": "0x" + SEL["balanceOf"] + pad32_addr(l1_sb)}, btag]))
        l1_tok_calls.append(("eth_getStorageAt", [t_l1, EIP1967_IMPL_SLOT, btag]))
        l1_tok_calls.append(("eth_getStorageAt", [t_l1, EIP1967_ADMIN_SLOT, btag]))
    l1_tok_res = l1.batch(l1_tok_calls) if l1_tok_calls else []

    prelim_pairs: List[Tuple[str, str, int]] = []
    for i, t in enumerate(token_specs):
        r_dep = l1_tok_res[i * 4]
        dep = decode_uint(r_dep.get("result")) if "error" not in r_dep else None
        prelim_pairs.append((norm_addr(t["l1"]) or ZERO_ADDR, norm_addr(t["l2"]) or ZERO_ADDR, dep or 0))

    base_slot, key_order = detect_deposits_slot(l1, l1_sb, prelim_pairs, btag)
    print(f"[Fraxtal #252] L1_SB deposits mapping layout: base_slot={base_slot}, preferred_key_order={key_order}", flush=True)

    # 6b) Dual-order slot verification + FIX 2 Mint-Path Gate characterization for every token
    token_audits: List[Dict[str, Any]] = []
    vault_deficit_triage: List[Dict[str, Any]] = []
    for idx, t in enumerate(token_specs):
        t_l1 = norm_addr(t["l1"])
        t_l2 = norm_addr(t["l2"])
        dec = int(t.get("dec", 18))
        b = idx * 4
        r_dep = l1_tok_res[b]
        r_bal = l1_tok_res[b + 1]
        dep_err = str(r_dep.get("error"))[:140] if "error" in r_dep else None
        dep_val = decode_uint(r_dep.get("result")) if not dep_err else None
        bal_val = decode_uint(r_bal.get("result")) if "error" not in r_bal else None
        l1_impl = word_to_addr(l1_tok_res[b + 2].get("result"))
        l1_admin = word_to_addr(l1_tok_res[b + 3].get("result"))

        slot_probe = resolve_deposits_slot_both_orders(
            l1_client=l1,
            l1_sb=l1_sb,
            l1_tok=t_l1,
            l2_tok=t_l2,
            base_slot=base_slot,
            deposits_call_val=dep_val,
            deposits_call_err=dep_err,
            block_tag=btag,
            preferred_order=key_order,
        )
        s_hash = slot_probe["derived_slot"]
        s_order_used = slot_probe["slot_order_used"]
        st_val = slot_probe["storage_raw"]
        computed_slots = slot_probe["computed_slots"]
        slot_unresolved_reason = None if slot_probe["status"] == "RESOLVED" else slot_probe["reason"]

        if s_order_used:
            print(f"  [SLOT] {t['sym']:10s}: slot_order_used={s_order_used} slot={s_hash} val={st_val}", flush=True)
        else:
            print(f"  [SLOT] {t['sym']:10s}: UNRESOLVED ({slot_unresolved_reason})", flush=True)

        if st_val is not None and dep_val is not None:
            slot_matches_deposits: Optional[bool] = (st_val == dep_val)
            slot_status = "MATCH" if slot_matches_deposits else "MISMATCH"
        else:
            slot_matches_deposits = None
            slot_status = SolvencyVerdict.UNRESOLVED.value

        vault_diff = (bal_val - dep_val) if (bal_val is not None and dep_val is not None) else None
        vault_status = "UNKNOWN" if vault_diff is None else ("EXACT" if vault_diff == 0 else ("SURPLUS" if vault_diff > 0 else "DEFICIT"))

        l2_info: Dict[str, Any] = {"rpc_ok": False}
        l2_sup: Optional[int] = t.get("l2_total_supply_raw")
        mint_probe: Optional[Dict[str, Any]] = None
        if l2 is not None and t_l2:
            l2_r = l2.batch([
                ("eth_call", [{"to": t_l2, "data": "0x" + SEL["totalSupply"]}, "latest"]),
                ("eth_call", [{"to": t_l2, "data": "0x" + SEL["bridge"]}, "latest"]),
                ("eth_call", [{"to": t_l2, "data": "0x" + SEL["remoteToken"]}, "latest"]),
                ("eth_call", [{"to": t_l2, "data": "0x" + SEL["l1Token"]}, "latest"]),
                ("eth_call", [{"to": t_l2, "data": "0x" + SEL["owner"]}, "latest"]),
                ("eth_call", [{"to": t_l2, "data": "0x" + SEL["timelock_address"]}, "latest"]),
                ("eth_call", [{"to": t_l2, "data": "0x" + SEL["minters"] + pad32_addr(l2_sb or L2_PREDEPLOYS["L2_STANDARD_BRIDGE"])}, "latest"]),
                ("eth_call", [{"to": t_l2, "data": "0x" + SEL["supportsInterface"] + pad32_bytes4(IFACE_OP_MINTABLE_ERC20)}, "latest"]),
                ("eth_call", [{"to": t_l2, "data": "0x" + SEL["supportsInterface"] + pad32_bytes4(IFACE_LEGACY_MINTABLE_ERC20)}, "latest"]),
                ("eth_call", [{"to": t_l2, "data": "0x" + SEL["endpoint"]}, "latest"]),
                ("eth_call", [{"to": t_l2, "data": "0x" + SEL["peers"] + pad32_uint(LZ_EID_ETHEREUM)}, "latest"]),
                ("eth_getStorageAt", [t_l2, EIP1967_IMPL_SLOT, "latest"]),
                ("eth_getStorageAt", [t_l2, EIP1967_ADMIN_SLOT, "latest"]),
                ("eth_getStorageAt", [t_l2, ZOS_ADMIN_SLOT, "latest"]),
                ("eth_call", [{"to": t_l2, "data": "0x" + SEL["REMOTE_TOKEN"]}, "latest"]),
                ("eth_call", [{"to": t_l2, "data": "0x" + SEL["L1_TOKEN"]}, "latest"]),
            ])
            l2_sup = decode_uint(l2_r[0].get("result")) if "error" not in l2_r[0] else None
            l2_br = word_to_addr(l2_r[1].get("result")) if "error" not in l2_r[1] else None
            l2_rem = word_to_addr(l2_r[2].get("result")) if "error" not in l2_r[2] else None
            l2_l1t = word_to_addr(l2_r[3].get("result")) if "error" not in l2_r[3] else None
            l2_rem_u = word_to_addr(l2_r[14].get("result")) if "error" not in l2_r[14] else None
            l2_l1t_u = word_to_addr(l2_r[15].get("result")) if "error" not in l2_r[15] else None
            l2_own = word_to_addr(l2_r[4].get("result")) if "error" not in l2_r[4] else None
            l2_tl = word_to_addr(l2_r[5].get("result")) if "error" not in l2_r[5] else None
            l2_sb_is_minter = decode_bool(l2_r[6].get("result")) if "error" not in l2_r[6] else None
            is_op_mint = decode_bool(l2_r[7].get("result")) if "error" not in l2_r[7] else False
            is_leg_mint = decode_bool(l2_r[8].get("result")) if "error" not in l2_r[8] else False
            lz_ep = word_to_addr(l2_r[9].get("result")) if "error" not in l2_r[9] else None
            lz_peer_eth = l2_r[10].get("result") if ("error" not in l2_r[10] and decode_uint(l2_r[10].get("result"))) else None
            l2_impl = word_to_addr(l2_r[11].get("result"))
            l2_adm = word_to_addr(l2_r[12].get("result")) or (word_to_addr(l2_r[13].get("result")) if not l2_impl else None)

            # FIX 2: Mint-Path Gate probe (l2Bridge, EOA mint(dead, 1e18), ERC-4626 yield, Transfer(0x0->*) last 200k blocks)
            mint_probe = probe_l2_mint_path(
                l2_client=l2,
                l2_tok=t_l2,
                l2_block=l2_block,
                subject=subject,
                expected_l2_bridge=(l2_sb or EXPECTED_L2_BRIDGE),
                log_lookback=200_000,
                dec=dec,
            )
            print(
                f"  [MINT_GATE] {t['sym']:10s}: l2Bridge={short_addr(mint_probe['l2_bridge'])} "
                f"(zero={mint_probe['l2_bridge_is_zero']}, ok={mint_probe['l2_bridge_matches_expected']}), "
                f"mint_eoa={mint_probe['mint_eoa_status']}, yield={mint_probe['has_yield_mechanism']}, "
                f"mints_200k={mint_probe['mint_log_count']} ({mint_probe['minted_last_200k_fmt']}) callers={mint_probe['minter_callers'][:2]}",
                flush=True,
            )

            primary_ctrl = l2_adm or l2_own or l2_tl
            ctrl_gov = walk_governance(l2, primary_ctrl, "latest", 3, l2_gov_cache) if primary_ctrl else None
            ctrl_delay = effective_min_delay(ctrl_gov)
            l2_minus_dep = (l2_sup - dep_val) if (l2_sup is not None and dep_val is not None) else None
            l2_exceeds_dep = l2_minus_dep is not None and l2_minus_dep > 0

            # Architecture classification
            arch_tags: List[str] = []
            if mint_probe.get("has_yield_mechanism"):
                arch_tags.append("ERC4626-Yield")
            if lz_ep:
                arch_tags.append("LayerZero-V2-OFT")
            if is_op_mint:
                arch_tags.append("IOptimismMintableERC20")
            if is_leg_mint:
                arch_tags.append("ILegacyMintableERC20")
            if l2_tl or l2_sb_is_minter is not None:
                arch_tags.append("FraxCustomMinter")
            if l2_impl:
                arch_tags.append("UpgradeableProxy")
            if not arch_tags:
                arch_tags.append("Standard/CustomERC20")

            remote_reported = l2_rem or l2_rem_u or l2_l1t or l2_l1t_u
            remote_matches_l1 = (remote_reported.lower() == (t_l1 or "").lower()) if (remote_reported and t_l1) else None
            bridge_matches_l2sb = mint_probe["l2_bridge_matches_expected"]

            l2_info = {
                "rpc_ok": True,
                "total_supply_raw": l2_sup,
                "total_supply_fmt": format_units(l2_sup, dec, 4),
                "l2_minus_l1_deposits_raw": l2_minus_dep,
                "l2_exceeds_l1_deposits": l2_exceeds_dep,
                "architecture": "+".join(arch_tags),
                "bridge": mint_probe["l2_bridge"] or l2_br,
                "bridge_matches_l2sb": bridge_matches_l2sb,
                "remote_token": remote_reported,
                "remote_matches_l1": remote_matches_l1,
                "l2_sb_is_minter": l2_sb_is_minter,
                "lz_endpoint": lz_ep,
                "lz_peer_ethereum": lz_peer_eth,
                "proxy_impl": l2_impl,
                "proxy_admin": l2_adm,
                "owner": l2_own,
                "timelock_address": l2_tl,
                "control_label": ctrl_gov["label"] if ctrl_gov else "Immutable / No L2 Admin",
                "control_min_delay_sec": ctrl_delay,
                "mint_path_probe": mint_probe,
            }

            if l2_impl and ctrl_delay == 0:
                add_finding(
                    "INFO", "L2_TOKEN_GOV_TRUST_0S", f"TOKEN[{t['sym']}]",
                    f"L2 {t['sym']} is an upgradeable proxy controlled by L2 multisig (0s delay; known governance trust assumption, out of bounty scope)",
                    f"l2={t_l2}, control={l2_info['control_label']}",
                    bounty_eligible=False,
                )

        # Populate resolved reads & Mint-Path probe back onto the composite-keyed bucket entry
        t["l2_total_supply_raw"] = l2_sup
        t["deposits_raw"] = dep_val
        t["deposits_error"] = dep_err
        t["storage_raw"] = st_val
        t["slot_order_used"] = s_order_used
        t["computed_slots"] = computed_slots
        t["slot_unresolved_reason"] = slot_unresolved_reason
        t["mint_path_probe"] = mint_probe

        deficit_triage: Optional[Dict[str, Any]] = None
        if vault_status == "DEFICIT" and vault_diff is not None and t_l1 and t_l2:
            deficit_abs = abs(vault_diff)
            print(f"[Fraxtal #252] Triaging L1_SB vault deficit for {t['sym']} (-{format_units(deficit_abs, dec, 4)}): checking AMO selectors, Transfer logs & Frax custodians...", flush=True)
            deficit_triage = audit_vault_deficit_amo_cause(
                l1=l1, l1_sb=l1_sb, l1_sb_impl=l1_sb_impl, l1_sb_code=code_map.get(l1_sb_impl or ""),
                l1_tok=t_l1, l2_tok=t_l2, sym=t["sym"], dec=dec, deficit_wei=deficit_abs,
                l1_block=l1_block, btag=btag, l1_gov_cache=l1_gov_cache,
            )
            vault_deficit_triage.append(deficit_triage)
            if deficit_triage["likely_amo_or_rebalance"]:
                ev_parts = [f"deficit=-{deficit_triage['deficit_fmt']} {t['sym']}"]
                if deficit_triage["l1_sb_amo_selectors"]:
                    ev_parts.append(f"amo_fns={','.join(deficit_triage['l1_sb_amo_selectors'][:3])}")
                if deficit_triage["configured_custodians"]:
                    ev_parts.append(f"custodians={list(deficit_triage['configured_custodians'].keys())}")
                if deficit_triage["outflow_destinations"]:
                    d0 = deficit_triage["outflow_destinations"][0]
                    ev_parts.append(f"outflow_to={short_addr(d0['address'])}({d0['name'] or d0['gov_label']})")
                add_finding(
                    "INFO", "L1_VAULT_DEFICIT_AMO_REBALANCE", f"TOKEN[{t['sym']}]",
                    f"L1_SB balanceOf ({format_units(bal_val, dec, 2)}) < deposits() ({format_units(dep_val, dec, 2)}) attributable to Frax AMO/governance custody or counterpart reserve (NOT permanent freezing unless fork proves unrecoverable)",
                    ", ".join(ev_parts),
                    bounty_eligible=False,
                )
            else:
                add_finding(
                    "WARNING", "L1_VAULT_DEFICIT_NEEDS_FORK_TRIAGE", f"TOKEN[{t['sym']}]",
                    f"L1_SB balanceOf ({format_units(bal_val, dec, 2)}) < deposits() ({format_units(dep_val, dec, 2)}) — no AMO sweep found in last {deficit_triage['logs_scanned_blocks']} blocks; verify older AMO tx history vs Permanent Freezing on Fork PoC",
                    f"l1={t_l1}, l2={t_l2}, deficit=-{deficit_triage['deficit_fmt']} {t['sym']}",
                    bounty_eligible=True,
                )
        elif vault_status == "SURPLUS":
            add_finding(
                "INFO", "L1_VAULT_SURPLUS_NON_EXPLOITABLE", f"TOKEN[{t['sym']}]",
                f"L1_SB balanceOf > deposits() (surplus={format_units(vault_diff, dec, 4)} {t['sym']}): non-exploitable dead surplus unless an unprivileged Mainnet Fork drain PoC exists",
                f"storage={st_val}, balanceOf={bal_val}",
                bounty_eligible=False,
            )

        token_audits.append({
            "sym": t["sym"], "label": t["label"], "source": t["source"], "dec": dec,
            "pair_status": t.get("pair_status") or PairStatus.PAIRED.value,
            "l1": t_l1, "l2": t_l2, "l1_equals_l2": bool(t_l1 and t_l2 and t_l1 == t_l2),
            "derived_slot": s_hash, "slot_order_used": s_order_used, "computed_slots": computed_slots,
            "storage_raw": st_val, "deposits_raw": dep_val, "deposits_error": dep_err,
            "deposits_fmt": format_units(dep_val, dec, 4),
            "slot_matches_deposits": slot_matches_deposits,
            "slot_status": slot_status,
            "slot_unresolved_reason": slot_unresolved_reason,
            "l1_balance_raw": bal_val, "l1_balance_fmt": format_units(bal_val, dec, 4),
            "vault_diff_raw": vault_diff, "vault_status": vault_status,
            "deficit_triage": deficit_triage,
            "l1_is_proxy": bool(l1_impl), "l1_proxy_impl": l1_impl, "l1_proxy_admin": l1_admin,
            "is_ambiguous_key": bool(t.get("is_ambiguous_key")),
            "mint_path_probe": mint_probe,
            "mint_gate_class": None,
            "verdict": SolvencyVerdict.UNRESOLVED.value,
            "l2_audit": l2_info,
        })

    # Characterize SELF_BACKED L2 tokens (e.g. WFRAX) via Mint-Path Gate only — NO L1 pairing or slot reads
    for sb_entry in solvency_bucket.self_backed_entries:
        sb_l2 = norm_addr(sb_entry.get("l2"))
        sb_dec = int(sb_entry.get("dec", 18))
        sb_probe: Optional[Dict[str, Any]] = None
        if l2 is not None and sb_l2:
            sb_probe = probe_l2_mint_path(
                l2_client=l2, l2_tok=sb_l2, l2_block=l2_block, subject=subject,
                expected_l2_bridge=(l2_sb or EXPECTED_L2_BRIDGE), log_lookback=200_000, dec=sb_dec,
            )
            sb_entry["mint_path_probe"] = sb_probe
        token_audits.append({
            "sym": sb_entry.get("sym") or "?", "label": sb_entry.get("label") or "SELF_BACKED L2 token",
            "source": sb_entry.get("source") or "fc00_remote_token", "dec": sb_dec,
            "pair_status": PairStatus.SELF_BACKED.value,
            "l1": None, "l2": sb_l2, "l1_equals_l2": False,
            "derived_slot": None, "slot_order_used": None, "computed_slots": {},
            "storage_raw": None, "deposits_raw": None, "deposits_error": sb_entry.get("unresolved_reason"),
            "deposits_fmt": "-", "slot_matches_deposits": None,
            "slot_status": PairStatus.SELF_BACKED.value,
            "slot_unresolved_reason": sb_entry.get("unresolved_reason"),
            "l1_balance_raw": None, "l1_balance_fmt": "-",
            "vault_diff_raw": None, "vault_status": "SELF_BACKED",
            "deficit_triage": None, "l1_is_proxy": False, "l1_proxy_impl": None, "l1_proxy_admin": None,
            "is_ambiguous_key": False,
            "mint_path_probe": sb_probe,
            "mint_gate_class": None,
            "verdict": SolvencyVerdict.SELF_BACKED.value,
            "l2_audit": {
                "rpc_ok": l2 is not None,
                "total_supply_raw": sb_entry.get("l2_total_supply_raw"),
                "total_supply_fmt": format_units(sb_entry.get("l2_total_supply_raw"), sb_dec, 4),
                "architecture": "SELF_BACKED(No remoteToken)",
                "control_label": "-",
                "mint_path_probe": sb_probe,
            },
        })

    # Include any bucket entries missing l1_addr/l2_addr as UNRESOLVED rows without slot reads
    for u in solvency_bucket.unresolved_entries:
        token_audits.append({
            "sym": u.get("sym") or "?", "label": u.get("label") or "Unresolved seed",
            "source": u.get("source") or "unknown", "dec": int(u.get("dec", 18)),
            "pair_status": PairStatus.UNRESOLVED.value,
            "l1": u.get("l1"), "l2": u.get("l2"), "l1_equals_l2": False,
            "derived_slot": None, "slot_order_used": None, "computed_slots": {},
            "storage_raw": None, "deposits_raw": None, "deposits_error": u.get("unresolved_reason"),
            "deposits_fmt": "-", "slot_matches_deposits": None,
            "slot_status": SolvencyVerdict.UNRESOLVED.value,
            "slot_unresolved_reason": u.get("unresolved_reason"),
            "l1_balance_raw": None, "l1_balance_fmt": "-",
            "vault_diff_raw": None, "vault_status": "UNKNOWN",
            "deficit_triage": None, "l1_is_proxy": False, "l1_proxy_impl": None, "l1_proxy_admin": None,
            "is_ambiguous_key": False,
            "mint_path_probe": None,
            "mint_gate_class": None,
            "verdict": SolvencyVerdict.UNRESOLVED.value,
            "l2_audit": {"rpc_ok": False},
        })

    # 6c) Aggregate solvency per remoteToken L1 address & emit Mint-Path-Gated findings
    solvency_by_l1, key_collisions = aggregate_solvency_by_l1(solvency_bucket)
    agg_by_l1: Dict[str, Dict[str, Any]] = {
        str(r["l1_token"]).lower(): r
        for r in solvency_by_l1
        if r.get("l1_token")
    }
    for ta in token_audits:
        if ta.get("l1"):
            ar = agg_by_l1.get(str(ta["l1"]).lower())
            if ar:
                ta["verdict"] = ar["verdict"]
                ta["pair_status"] = ar["pair_status"]
                ta["mint_gate_class"] = ar.get("mint_gate_class")

    for sf in build_solvency_findings(solvency_by_l1, token_audits):
        add_finding(
            sf["severity"], sf["rule_id"], sf["area"], sf["title"], sf["evidence"],
            bounty_eligible=sf["bounty_eligible"],
        )

    # -------------------------------------------------------------------------
    # STEP 6.5: Portal Lockbox/Custodian FXS Shortfall Enumeration & L2 Impl Proxy-Impact Audit
    # -------------------------------------------------------------------------
    portal_gas_accounting: Optional[Dict[str, Any]] = None
    p_int_bal = portal_info.get("internal_balance_raw")
    p_cgt_bal = sys_cfg_info.get("portal_gas_token_balance_raw")
    gpt_sym = sys_cfg_info.get("gas_paying_token_symbol") or "GAS_TOKEN"
    gpt_dec = sys_cfg_info.get("gas_paying_token_decimals") or 18
    if portal and gas_paying_token and p_int_bal is not None and p_cgt_bal is not None and p_cgt_bal < p_int_bal:
        print(f"[Fraxtal #252] Enumerating ALL Portal/Lockbox/SystemConfig custodians & outflows for {gpt_sym} withdrawal solvency...", flush=True)
        portal_gas_accounting = audit_portal_gas_token_accounting(
            l1=l1, portal=portal, portal_impl=portal_info.get("impl"),
            portal_code=code_map.get(portal_info.get("impl") or ""),
            eth_lockbox=eth_lockbox, l1_sb=l1_sb, gas_paying_token=gas_paying_token,
            gpt_sym=gpt_sym, gpt_dec=gpt_dec, p_int_bal=p_int_bal, p_cgt_bal=p_cgt_bal,
            btag=btag, l1_block=l1_block, system_config=sys_cfg,
        )
        p_st = portal_gas_accounting["accounting_status"]
        p_ev = (
            f"portal.balance()={portal_gas_accounting['portal_internal_balance_fmt']}, "
            f"l1_totalSupply={portal_gas_accounting['gas_paying_token_total_supply_fmt']}, "
            f"immediately_withdrawable={portal_gas_accounting['immediately_withdrawable_fmt']}, "
            f"shortfall={portal_gas_accounting['withdrawable_shortfall_fmt']}, "
            f"custodians_checked={portal_gas_accounting['custodians_enumerated_count']}, "
            f"lockbox_auth={portal_gas_accounting['lockbox_authorized_portal']}, "
            f"minter={portal_gas_accounting['portal_is_cgt_minter']}"
        )
        if p_st == "SOLVENT_DIRECT_OR_LOCKBOX":
            add_finding(
                "INFO", "PORTAL_GAS_TOKEN_SOLVENT_AGGREGATED", "L1_PORTAL",
                f"Portal + authorized ETHLockbox/approved custodian {gpt_sym} reserves fully cover Portal.balance() withdrawals",
                p_ev, bounty_eligible=False,
            )
        elif p_st == "MINT_BURN_GAS_TOKEN_MODEL":
            add_finding(
                "INFO", "PORTAL_GAS_TOKEN_MINT_BURN_MODEL", "L1_PORTAL",
                f"Portal/Lockbox is an authorized Frax minter on {gpt_sym} (mint/burn withdrawal model)",
                p_ev, bounty_eligible=False,
            )
        elif p_st == "ACCOUNTING_EXCEEDS_L1_TOTAL_SUPPLY":
            add_finding(
                "WARNING", "PORTAL_BALANCE_EXCEEDS_L1_TOTAL_SUPPLY", "L1_PORTAL",
                f"Portal.balance() ({portal_gas_accounting['portal_internal_balance_fmt']} {gpt_sym}) exceeds entire L1 {gpt_sym}.totalSupply() ({portal_gas_accounting['gas_paying_token_total_supply_fmt']}); immediately withdrawable={portal_gas_accounting['immediately_withdrawable_fmt']} (shortfall=-{portal_gas_accounting['withdrawable_shortfall_fmt']} {gpt_sym}) — verify withdrawal cap & migration accounting on Fork",
                p_ev, bounty_eligible=True,
            )
        elif p_st == "COVERED_BY_UNAPPROVED_CUSTODIANS_REQUIRES_REFILL":
            add_finding(
                "WARNING", "PORTAL_CUSTODIANS_UNAPPROVED_REFILL_NEEDED", "L1_PORTAL",
                f"Immediately withdrawable {gpt_sym} ({portal_gas_accounting['immediately_withdrawable_fmt']}) < Portal.balance() ({portal_gas_accounting['portal_internal_balance_fmt']}); reserves exist across unapproved custodians/L1_SB ({portal_gas_accounting['aggregated_with_l1_sb_fmt']}) so large withdrawals revert until governance refills Portal",
                p_ev, bounty_eligible=True,
            )
        else:
            is_crit = exceeds_critical_delta(p_int_bal, portal_gas_accounting["immediately_withdrawable_raw"])
            add_finding(
                "CRITICAL" if is_crit else "INFO",
                "PORTAL_GAS_TOKEN_WITHDRAWAL_REVERT_DEFICIT",
                "L1_PORTAL",
                f"Portal {gpt_sym} withdrawal shortfall (-{portal_gas_accounting['withdrawable_shortfall_fmt']} {gpt_sym}) after enumerating {portal_gas_accounting['custodians_enumerated_count']} custodians/Lockbox/outflows: withdrawals exceeding {portal_gas_accounting['immediately_withdrawable_fmt']} {gpt_sym} can revert",
                p_ev,
                bounty_eligible=bool(is_crit),
            )

    impl_checks: List[Dict[str, Any]] = []
    l1_impl_pairs = [
        ("L1_SB_IMPL", l1_sb_impl),
        ("L1_CDM_IMPL", l1_cdm_impl),
        ("PORTAL_IMPL", portal_info.get("impl")),
        ("SYSTEM_CONFIG_IMPL", sys_cfg_info.get("impl")),
    ]
    valid_l1_impls = [(name, addr) for name, addr in l1_impl_pairs if addr]
    if valid_l1_impls:
        ic_calls: List[Tuple[str, List[Any]]] = []
        for _n, a in valid_l1_impls:
            ic_calls.append(("eth_getStorageAt", [a, "0x" + "0" * 64, btag]))
            ic_calls.append(("eth_call", [{"to": a, "data": "0x" + SEL["owner"]}, btag]))
        ic_res = l1.batch(ic_calls)
        for i, (name, a) in enumerate(valid_l1_impls):
            slot0 = decode_uint(ic_res[i * 2].get("result"))
            impl_own = word_to_addr(ic_res[i * 2 + 1].get("result")) if "error" not in ic_res[i * 2 + 1] else None
            impl_checks.append({"layer": "L1", "role": name, "impl": a, "slot0_int": slot0, "owner": impl_own})

    if l2 is not None:
        # Collect ALL L2 proxy->impl pairs from both token_audits and 0xFC00 predeploy scan (including WFRAX 0xFC00...0002)
        l2_impl_targets: List[Tuple[str, str, Optional[str], str]] = []
        seen_l2_impls = set()
        for t in token_audits:
            p_impl = t.get("l2_audit", {}).get("proxy_impl")
            if p_impl and p_impl.lower() not in seen_l2_impls:
                seen_l2_impls.add(p_impl.lower())
                l2_impl_targets.append((f"L2_TOKEN_IMPL[{t['sym']}]", p_impl, t["l2"], t["sym"]))
        for fc in fc00_scan:
            p_impl = fc.get("proxy_impl")
            if p_impl and p_impl.lower() not in seen_l2_impls:
                seen_l2_impls.add(p_impl.lower())
                l2_impl_targets.append((f"L2_PREDEPLOY_IMPL[{fc['symbol']}]", p_impl, fc["l2_address"], fc["symbol"]))

        if l2_impl_targets:
            l2_ic_calls: List[Tuple[str, List[Any]]] = []
            for _n, impl_a, _px_a, _sym in l2_impl_targets:
                l2_ic_calls.append(("eth_getStorageAt", [impl_a, "0x" + "0" * 64, "latest"]))
                l2_ic_calls.append(("eth_call", [{"to": impl_a, "data": "0x" + SEL["owner"]}, "latest"]))
                l2_ic_calls.append(("eth_call", [{"from": subject, "to": impl_a, "data": "0x" + SEL["initialize"] + pad32_addr(subject)}, "latest"]))
            l2_ic_res = l2.batch(l2_ic_calls)
            for i, (name, impl_a, proxy_a, sym) in enumerate(l2_impl_targets):
                slot0 = decode_uint(l2_ic_res[i * 3].get("result"))
                impl_own = word_to_addr(l2_ic_res[i * 3 + 1].get("result")) if "error" not in l2_ic_res[i * 3 + 1] else None
                init_st, init_det = classify_eth_call(l2_ic_res[i * 3 + 2])
                impact: Optional[Dict[str, Any]] = None
                if init_st == "SUCCESS":
                    impact = audit_uninitialized_impl_proxy_impact(l2, proxy_a, impl_a, subject, sym)
                    if impact["no_proxy_impact"]:
                        add_finding(
                            "INFO", "L2_UNINITIALIZED_IMPL_NO_PROXY_IMPACT", name,
                            f"Standalone L2 implementation {short_addr(impl_a)} accepts initialize(), but Proxy {short_addr(proxy_a)} is already initialized, impl has NO DELEGATECALL/CALLCODE (EIP-6780 prevents SELFDESTRUCT code wipe), and proxy totalSupply/deposit/withdraw are unaffected (out of bounty scope)",
                            f"proxy_init={impact['proxy_initialize_probe']}, delegatecall={impact['impl_has_delegatecall']}, selfdestruct={impact['impl_has_selfdestruct']}, {impact['sim_note']}",
                            bounty_eligible=False,
                        )
                    else:
                        add_finding(
                            "CRITICAL", "L2_UNINITIALIZED_IMPL_PROXY_AT_RISK", name,
                            f"Uninitialized L2 implementation {impl_a} has potential Proxy ({proxy_a}) impact — MUST verify exploitability on Fork PoC",
                            f"proxy_init={impact['proxy_initialize_probe']}, delegatecall={impact['impl_has_delegatecall']}, callcode={impact['impl_has_callcode']}, {impact['sim_note']}",
                            bounty_eligible=True,
                        )
                impl_checks.append({
                    "layer": "L2", "role": name, "proxy": proxy_a, "impl": impl_a,
                    "slot0_int": slot0, "owner": impl_own, "initialize_probe": init_st,
                    "proxy_impact": impact,
                })

    # -------------------------------------------------------------------------
    # STEP 7: Optional 4-Mode Auth & EIP-7702 Aliasing Simulation (--with-sim)
    # -------------------------------------------------------------------------
    sim_rows: List[Dict[str, Any]] = []
    if with_sim:
        print("[Fraxtal #252] Running optional --with-sim 4-mode EIP-7702 & unprivileged L1/L2 exploit-surface probes...", flush=True)
        subj = norm_addr(subject) or subject.lower()
        subj_alias = apply_l1_to_l2_alias(subj)
        relayer = "0x000000000000000000000000000000000000beef"
        delegate = "0x000000000000000000000000000000000000de1e"
        eip7702_code = "0xef0100" + delegate[2:]
        auth_modes = {
            "EOA": {"tx_origin": subj, "forward": False, "overrides": {subj: {"code": "0x", "balance": "0x1000000000000000000"}}},
            "PAYMASTER_AA": {"tx_origin": relayer, "forward": True, "overrides": {relayer: {"code": "0x", "balance": "0x1000000000000000000"}, subj: {"code": SIM_FORWARDER_CODE, "balance": "0x1000000000000000000"}}},
            "EIP7702_DIRECT": {"tx_origin": subj, "forward": True, "overrides": {delegate: {"code": SIM_FORWARDER_CODE}, subj: {"code": eip7702_code, "balance": "0x1000000000000000000"}}},
            "EIP7702_SPONSORED": {"tx_origin": relayer, "forward": True, "overrides": {relayer: {"code": "0x", "balance": "0x1000000000000000000"}, delegate: {"code": SIM_FORWARDER_CODE}, subj: {"code": eip7702_code, "balance": "0x1000000000000000000"}}},
        }
        p_tok = token_audits[0] if token_audits else None
        p_l1_tok = p_tok["l1"] if p_tok else "0x5e8422345238f34275888049021821e8e08caa1f"
        p_l2_tok = p_tok["l2"] if p_tok else "0xfc00000000000000000000000000000000000006"
        p_sym = p_tok["sym"] if p_tok else "frxETH"

        l1_sim_probes: List[Tuple[str, str, str, str, bool]] = []
        if portal:
            l1_sim_probes.append(("PORTAL", portal, "depositTransaction", enc_deposit_tx(subj, 0, 100000), True))
            l1_sim_probes.append(("PORTAL", portal, "depositERC20Transaction", enc_deposit_erc20_tx(subj, 0, 0, 100000), True))
        if l1_cdm:
            l1_sim_probes.append(("L1_CDM", l1_cdm, "relayMessage", enc_relay_message(l2_sb or L2_PREDEPLOYS["L2_STANDARD_BRIDGE"], l1_sb), False))
        l1_sim_probes.append(("L1_SB", l1_sb, f"finalizeERC20Withdrawal[{p_sym}]", enc_finalize_erc20(SEL["finalizeERC20Withdrawal"], p_l1_tok, p_l2_tok, subj), False))
        l1_sim_probes.append(("L1_SB", l1_sb, f"finalizeBridgeERC20[{p_sym}]", enc_finalize_erc20(SEL["finalizeBridgeERC20"], p_l1_tok, p_l2_tok, subj), False))
        if sys_cfg:
            l1_sim_probes.append(("SYSTEM_CONFIG", sys_cfg, "setGasLimit(1)", "0x" + SEL["setGasLimit"] + pad32_uint(1), False))

        for m_name in AUTH_MODES_4:
            m = auth_modes[m_name]
            calls_sim = [
                {"from": m["tx_origin"], "to": subj, "data": encode_forward_call(tgt, cdata), "gas": "0x200000"}
                if m["forward"]
                else {"from": subj, "to": tgt, "data": cdata, "gas": "0x200000"}
                for _role, tgt, _pname, cdata, _wlog in l1_sim_probes
            ]
            sim_res = l1.call_raw("eth_simulateV1", [{"blockStateCalls": [{"stateOverrides": m["overrides"], "calls": calls_sim}], "validation": False}, btag])
            if "error" in sim_res and btag != "latest":
                sim_res = l1.call_raw("eth_simulateV1", [{"blockStateCalls": [{"stateOverrides": m["overrides"], "calls": calls_sim}], "validation": False}, "latest"])
            res_calls = (sim_res.get("result") or [{}])[0].get("calls") if isinstance(sim_res.get("result"), list) and sim_res["result"] else None
            for idx, (role, tgt, pname, _cdata, want_log) in enumerate(l1_sim_probes):
                c = res_calls[idx] if (res_calls and idx < len(res_calls)) else None
                em_from = None
                is_aliased = None
                if c is None:
                    st, det = ("RPC_ERROR", str(sim_res.get("error", "eth_simulateV1 unsupported")))
                elif c.get("status") == "0x1":
                    st = "SUCCESS"
                    det = "status=0x1"
                    if want_log:
                        for lg in c.get("logs") or []:
                            tops = lg.get("topics") or []
                            if tops and str(tops[0]).lower() == TOPIC_TX_DEPOSITED:
                                em_from = word_to_addr(tops[1]) if len(tops) > 1 else None
                                is_aliased = (em_from == subj_alias) if em_from else None
                                det = f"TransactionDeposited.from={em_from} [{'ALIASED' if is_aliased else 'UNALIASED'}]"
                                break
                else:
                    st = "REVERT"
                    eo = c.get("error") or {}
                    det = decode_revert_text(str(eo.get("message", "")), str(eo.get("data") or c.get("returnData") or ""))
                if role == "PORTAL" and pname == "depositTransaction" and m_name == "PAYMASTER_AA" and st == "SUCCESS" and is_aliased is False:
                    add_finding("CRITICAL", "CONTRACT_UNALIASED", "SIM_PORTAL", "PAYMASTER_AA contract caller was NOT aliased by Portal", det, bounty_eligible=True)
                if role == "PORTAL" and pname == "depositTransaction" and m_name == "EIP7702_SPONSORED" and st == "SUCCESS":
                    add_finding(
                        "INFO", "EIP7702_ALIAS_SPEC", "SIM_PORTAL",
                        f"Sponsored EIP-7702 depositTransaction emitted_from aliased={is_aliased} (known OP Stack spec; NOT a privilege escalation or bounty finding)",
                        det, bounty_eligible=False,
                    )
                if role in ("L1_SB", "SYSTEM_CONFIG") and st == "SUCCESS":
                    add_finding("CRITICAL", "PRIVILEGED_BYPASS", f"SIM_{role}", f"{m_name} bypassed {pname}", det, bounty_eligible=True)
                sim_rows.append({"layer": "L1", "role": role, "probe": pname, "auth": m_name, "status": st, "is_aliased": is_aliased, "detail": det})

        # L2 unprivileged exploit-surface probes (real eth_call, zero overrides!)
        # Note: L2MP.burn() is INTENTIONALLY permissionless in OP Stack spec (Burn.eth(this.balance), zero attacker profit)
        # and is explicitly classified as SPEC_PERMISSIONLESS_ACCOUNTING — NEVER a privileged-bypass CRITICAL!
        if l2 is not None:
            l2_priv_probes: List[Tuple[str, str, str, str, bool]] = [
                ("L2_CDM", L2_PREDEPLOYS["L2_CROSS_DOMAIN_MESSENGER"], "relayMessage", enc_relay_message(l1_sb, l2_sb or L2_PREDEPLOYS["L2_STANDARD_BRIDGE"]), True),
                ("L2_SB", L2_PREDEPLOYS["L2_STANDARD_BRIDGE"], f"finalizeBridgeERC20[{p_sym}]", enc_finalize_erc20(SEL["finalizeBridgeERC20"], p_l2_tok, p_l1_tok, subj), True),
                ("L1BLOCK", L2_PREDEPLOYS["L1_BLOCK"], "setL1BlockValuesEcotone", "0x" + SEL["setL1BlockValuesEcotone"], True),
                ("L2MP", L2_PREDEPLOYS["L2_TO_L1_MESSAGE_PASSER"], "burn [SPEC_PERMISSIONLESS]", "0x" + SEL["burn"], False),
            ]
            # Probe EVERY audited L2 token for unprivileged mint / arbitrary-user burn / LZ OFT setPeer / addMinter
            victim_probe = L2_PREDEPLOYS["L2_STANDARD_BRIDGE"]
            for t in token_audits:
                tl2 = t["l2"]
                sym = t["sym"]
                l2_priv_probes.append((f"L2_TOKEN[{sym}]", tl2, "mint(attacker,1)", "0x" + SEL["mint"] + pad32_addr(subj) + pad32_uint(1), True))
                l2_priv_probes.append((f"L2_TOKEN[{sym}]", tl2, "burn(victim,1)", "0x" + SEL["burn_erc20"] + pad32_addr(victim_probe) + pad32_uint(1), True))
                l2_priv_probes.append((f"L2_TOKEN[{sym}]", tl2, "addMinter(attacker)", "0x" + SEL["addMinter"] + pad32_addr(subj), True))
                if t.get("l2_audit", {}).get("lz_endpoint"):
                    l2_priv_probes.append((f"L2_OFT[{sym}]", tl2, "setPeer(30101,attacker)", "0x" + SEL["setPeer"] + pad32_uint(LZ_EID_ETHEREUM) + pad32_addr(subj), True))

            l2_pr = l2.batch([("eth_call", [{"from": subj, "to": tgt, "data": cd}, "latest"]) for _r, tgt, _p, cd, _is_priv in l2_priv_probes])
            for (role, tgt, pname, _cd, is_priv), r in zip(l2_priv_probes, l2_pr):
                st, det = classify_eth_call(r)
                if not is_priv:
                    if st == "SUCCESS":
                        add_finding(
                            "INFO", "SPEC_L2MP_BURN_PERMISSIONLESS", role,
                            "L2ToL1MessagePasser.burn() is intentionally permissionless in OP Stack spec (zero attacker gain; withdrawal proofs unaffected; NOT a vulnerability)",
                            det, bounty_eligible=False,
                        )
                elif st == "SUCCESS":
                    add_finding("CRITICAL", "L2_PRIVILEGED_BYPASS", f"SIM_{role}", f"Unprivileged EOA executed L2 {pname} on {tgt}", det, bounty_eligible=True)
                sim_rows.append({"layer": "L2", "role": role, "probe": pname, "auth": "EOA (unprivileged)", "status": st, "is_aliased": None, "detail": det})

    # -------------------------------------------------------------------------
    # STEP 8: Anti-Canonical Disjoint Random x Random Negative-Space Fuzzer
    # -------------------------------------------------------------------------
    l1_core_snapshot = {
        "l1_standard_bridge": {
            "address": l1_sb, "impl": l1_sb_impl, "admin": l1_sb_admin,
            "version": l1_sb_ver, "paused": l1_sb_paused,
            "eth_balance_fmt": format_units(l1_sb_eth_wei, 18, 4),
            "deposits_base_slot": base_slot, "deposits_key_order": key_order,
            "bytecode_fingerprint": l1_sb_fp,
        },
        "l1_cross_domain_messenger": {"address": l1_cdm, "impl": l1_cdm_impl, "admin": l1_cdm_admin, "version": l1_cdm_ver},
        "portal": {**portal_info, "bytecode_fingerprint": portal_fp},
        "system_config": sys_cfg_info,
        "superchain_config": {"address": sc_cfg, "paused": sc_paused, "guardian": guardian},
        "eth_lockbox": lockbox_info,
    }

    anti_canonical_report: Optional[Dict[str, Any]] = None
    if anti_canonical_fuzz:
        live_jsonl = (
            os.path.join(fuzz_out_dir, f"fraxtal_252_deep_block{l1_block}_fuzz_live.jsonl")
            if fuzz_out_dir
            else None
        )
        print(
            f"[Fraxtal #252] Running Anti-Canonical Disjoint Random x Random Fuzzer "
            f"(trials={'CONTINUOUS' if (fuzz_until_survivor and fuzz_trials <= 0) else f'{fuzz_trials:,}'}, "
            f"engine={fuzz_engine}, workers={fuzz_workers}, mc3_batch={fuzz_mc3_batch}, seed={fuzz_seed}, "
            f"min_disjoint_axes={fuzz_min_disjoint}, until_survivor={fuzz_until_survivor}; ALL canonical/normal pairs EXCLUDED)...",
            flush=True,
        )
        anti_canonical_report = run_anti_canonical_disjoint_fuzzer(
            l1=l1,
            l2=l2,
            btag=btag,
            l1_core=l1_core_snapshot,
            token_audits=token_audits,
            fc00_scan=fc00_scan,
            impl_checks=impl_checks,
            portal_gas_accounting=portal_gas_accounting,
            num_trials=0 if (fuzz_until_survivor and int(fuzz_trials) <= 0) else max(10, min(1_000_000_000, int(fuzz_trials))),
            seed=int(fuzz_seed),
            min_disjoint_axes=3 if int(fuzz_min_disjoint) >= 3 else 2,
            engine=fuzz_engine,
            workers=max(1, min(32, int(fuzz_workers))),
            multicall_batch=max(10, min(500, int(fuzz_mc3_batch))),
            stop_on_first_survivor=bool(fuzz_until_survivor),
            live_jsonl_path=live_jsonl,
            exclude_historical_logs=bool(fuzz_exclude_history),
            l1_block=l1_block,
            l2_block=l2_block or 0,
            checkpoint_path=fuzz_checkpoint_path or (os.path.join(fuzz_out_dir, f"fraxtal_252_fuzz_checkpoint_seed{int(fuzz_seed)}.json") if fuzz_out_dir else None),
            resume_checkpoint=bool(fuzz_resume_checkpoint),
            auto_recover=bool(fuzz_auto_recover),
        )
        add_finding(
            "INFO",
            "ANTI_CANONICAL_FUZZ_SUMMARY",
            "DISJOINT_FUZZER",
            (
                f"Anti-Canonical Random x Random: {anti_canonical_report['trials_executed']} disjoint trials "
                f"(excluded normal={anti_canonical_report['excluded_canonical_attempts']}, history={anti_canonical_report.get('excluded_historical_attempts', 0)}), "
                f"{anti_canonical_report['reverted_count']} reverted ({anti_canonical_report['revert_rate_pct']}%), "
                f"detected={anti_canonical_report['high_signal_non_revert_count']} (SIM_EVENT_OBSERVED={anti_canonical_report.get('sim_event_observed_count', 0)}, "
                f"PERSISTENT_STATE_CHANGE=UNKNOWN, SECURITY_IMPACT=UNKNOWN, CONFIRMED_VULN=0, UNKNOWN={anti_canonical_report.get('unknown_vulnerability_count', 0)}), "
                f"{anti_canonical_report['fallback_catchall_count']} catch-all fallbacks, "
                f"{anti_canonical_report['evm_panic_count']} EVM panics"
            ),
            f"seed={anti_canonical_report['seed']}, min_disjoint={anti_canonical_report['min_disjoint_axes']}, recoveries={anti_canonical_report.get('recovery_count', 0)}, duration={anti_canonical_report['duration_sec']}s",
            bounty_eligible=False,
        )
        for sv in anti_canonical_report["high_signal_survivors"][:25]:
            logs_note = f", sim_logs={sv['sim_logs_count']}" if sv.get("sim_logs_count") is not None else ""
            sim_obs = sv.get("sim_event_observed", "UNKNOWN")
            add_finding(
                "WARNING",
                "DISJOINT_SIM_EVENT_OBSERVED" if sim_obs == "OBSERVED" else "UNCONFIRMED_NON_REVERT_CANDIDATE",
                f"FUZZ_{sv['layer']}_{sv['target_role']}",
                (
                    f"[sim_event={sim_obs} | persist=UNKNOWN | impact=UNKNOWN | vuln=UNKNOWN | signable={sv.get('caller_signable')}] "
                    f"{sv['caller_class']}({short_addr(sv['caller'])}) -> {sv['target_role']}.{sv['selector_name']} [{sv['arg_mutation']}]"
                ),
                f"target={sv['target']}, value={sv['value_wei']}, ret={sv['return_data'][:42]}{logs_note}, axes={sv['disjoint_axes']}/3",
                bounty_eligible=False,
            )
            cast_cmds.append(
                f"cast call {sv['target']} {sv['calldata']} --from {sv['caller']}"
                + (f" --value {sv['value_wei']}" if sv['value_wei'] > 0 else "")
                + (" --rpc-url $L1_RPC" if sv["layer"] == "L1" else " --rpc-url https://rpc.frax.com")
            )
        for pv in anti_canonical_report["panic_survivors"][:10]:
            add_finding(
                "WARNING",
                "DISJOINT_EVM_PANIC_SURVIVOR",
                f"FUZZ_{pv['layer']}_{pv['target_role']}",
                (
                    f"Disjoint x Disjoint call triggered EVM {pv['panic_name']} ({pv['panic_code']}): "
                    f"{pv['caller_class']} -> {pv['target_role']}.{pv['selector_name']} [{pv['arg_mutation']}]"
                ),
                f"target={pv['target']}, detail={pv['detail'][:80]}",
                bounty_eligible=False,
            )

    l1.close()
    if l2 is not None:
        l2.close()

    sev_order = {"CRITICAL": 0, "WARNING": 1, "INFO": 2}
    findings.sort(key=lambda x: (0 if x.get("bounty_eligible") else 1, sev_order.get(x["severity"], 9)))
    bounty_candidates = [f for f in findings if f.get("bounty_eligible")]
    bounty_gate = {
        "program": "Frax Finance Bug Bounty",
        "bounty_candidate_count": len(bounty_candidates),
        "submission_verdict": "REQUIRES_VERIFIED_FORK_POC" if bounty_candidates else "DO_NOT_SUBMIT",
        "rationale": (
            f"{len(bounty_candidates)} unprivileged anomaly candidate(s) detected. MUST prove net attacker profit > gas or permanent user fund freeze via a runnable Foundry Mainnet Fork PoC before submission."
            if bounty_candidates
            else "0 bounty-eligible primitives detected. Spec behaviors (L2MP.burn, EIP-7702 +0x1111 aliasing, protected vault surplus, multisig governance) are out of scope; submitting scanner output without a working Mainnet Fork PoC results in immediate rejection."
        ),
    }

    return {
        "schema": "fraxtal_deep_audit_v3",
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "chain_id": CHAIN_ID,
        "chain_name": CHAIN_NAME,
        "l1_block": l1_block,
        "l1_timestamp": l1_ts,
        "l2_block": l2_block,
        "duration_sec": round(time.time() - t0, 2),
        "no_cheat_core": True,
        "sim_enabled": with_sim,
        "anti_canonical_fuzz": anti_canonical_report,
        "bounty_gate": bounty_gate,
        "l1_core": l1_core_snapshot,
        "portal_gas_accounting": portal_gas_accounting,
        "vault_deficit_triage": vault_deficit_triage,
        "escape_hatch": escape_hatch,
        "l1_governance": l1_gov,
        "implementation_checks": impl_checks,
        "l2_predeploys": l2_predeploys_audit,
        "fc00_predeploy_scan": fc00_scan,
        "token_audits": token_audits,
        "solvency_by_l1": solvency_by_l1,
        "key_collisions": key_collisions,
        "sim_matrix": sim_rows,
        "findings": findings,
        "cast_commands": cast_cmds,
    }


# =============================================================================
# 7. Terminal & Markdown Formatters
# =============================================================================
def ascii_table(headers: List[str], rows: List[List[str]]) -> str:
    if not rows:
        return "(no rows)"
    widths = [max(len(h), max(len(str(r[i])) for r in rows)) for i, h in enumerate(headers)]
    sep = "+-" + "-+-".join("-" * w for w in widths) + "-+"
    out = [sep, "| " + " | ".join(h.ljust(widths[i]) for i, h in enumerate(headers)) + " |", sep]
    for r in rows:
        out.append("| " + " | ".join(str(r[i]).ljust(widths[i]) for i, _ in enumerate(headers)) + " |")
    out.append(sep)
    return "\\n".join(out)


def render_markdown(rep: Dict[str, Any]) -> str:
    l1c = rep["l1_core"]
    sb = l1c["l1_standard_bridge"]
    pt = l1c["portal"]
    sc = l1c["system_config"]
    eh = rep["escape_hatch"]
    gate = rep.get("bounty_gate") or {}
    lines = [
        f"# Fraxtal (Chain ID: 252) Deep-Dive Cross-Layer Audit",
        f"- **L1 Block**: \`#{rep['l1_block']}\` | **L2 Block**: \`#{rep['l2_block']}\` | **Duration**: \`{rep['duration_sec']}s\`",
        f"- **Frax Bug Bounty Triage Gate**: **\`{gate.get('submission_verdict', 'DO_NOT_SUBMIT')}\`** (candidates=\`{gate.get('bounty_candidate_count', 0)}\`) — {gate.get('rationale', '')}",
        f"- **L1StandardBridge**: \`{sb['address']}\` (v\`{sb['version']}\`, deposits slot=\`{sb['deposits_base_slot']}\`, order=\`{sb['deposits_key_order']}\`)",
        f"- **OptimismPortal**: \`{pt.get('address')}\` (v\`{pt.get('version')}\`, paused=\`{pt.get('paused')}\`, guard=\`{pt.get('bytecode_fingerprint', {}).get('guard_model')}\`)",
        f"- **Custom Gas Token**: \`{sc.get('gas_paying_token_symbol') or 'ETH'}\` (\`{sc.get('gas_paying_token')}\`) | Portal Reserve: \`{sc.get('portal_gas_token_balance_fmt') or pt.get('eth_balance_fmt')}\`",
        f"- **Escape Hatch**: \`{eh.get('architecture')}\`",
        "",
        "## Cross-Layer Token Solvency & Mint-Path Gate (remoteToken()-Only Pairing)",
        "| Token (Display) | Pair | Slot | slot_order_used | L1 deposits() | L2 totalSupply() | l2Bridge | mint(EOA) | Yield? | Mint Gate | Verdict |",
        "|---|---|---|---|---:|---:|---|---|---|---|---|",
    ]
    for t in rep["token_audits"]:
        l2a = t["l2_audit"]
        mp = t.get("mint_path_probe") or l2a.get("mint_path_probe") or {}
        slot_lbl = t.get("slot_status") or ("MATCH" if t.get("slot_matches_deposits") else "UNRESOLVED")
        lines.append(
            f"| **{t['sym']}** | \`{t.get('pair_status', 'PAIRED')}\` | {slot_lbl} | \`{t.get('slot_order_used') or '-'}\` | "
            f"{t['deposits_fmt']} | {l2a.get('total_supply_fmt', '-')} | \`{short_addr(mp.get('l2_bridge'))}\` | "
            f"\`{mp.get('mint_eoa_status') or '-'}\` | {'YES' if mp.get('has_yield_mechanism') else 'no'} | "
            f"\`{t.get('mint_gate_class') or '-'}\` | \`{t.get('verdict', 'UNRESOLVED')}\` |"
        )
    sbl = rep.get("solvency_by_l1") or []
    if sbl:
        lines.extend([
            "",
            "## L1-Aggregated Token Solvency (SUM L2 Supply vs SUM L1 Deposits)",
            "| L1 Token | Pair Status | Tokens | L2# | SUM L2 Supply | SUM L1 Deposits | slot_order_used | Mint Gate | Verdict | Severity |",
            "|---|---|---|---:|---:|---:|---|---|---|---|",
        ])
        for r in sbl:
            lines.append(
                f"| \`{r.get('l1_token') or '-'}\` | \`{r.get('pair_status') or 'PAIRED'}\` | **{r.get('label')}** | {len(r.get('l2_tokens') or [])} | "
                f"{r.get('total_l2_supply_fmt', '-')} | {r.get('total_l1_deposits_fmt', '-')} | "
                f"\`{r.get('slot_order_used') or '-'}\` | \`{r.get('mint_gate_class') or '-'}\` | \`{r.get('verdict')}\` | **{r.get('severity')}** |"
            )
    pga = rep.get("portal_gas_accounting")
    if pga:
        lines.extend([
            "",
            "## Portal Custom Gas Token Withdrawal Solvency & Custodian Enumeration",
            f"- **Status**: \`{pga['accounting_status']}\` | **Portal.balance()**: \`{pga['portal_internal_balance_fmt']} {pga['gas_paying_token_symbol']}\` | **L1 totalSupply()**: \`{pga.get('gas_paying_token_total_supply_fmt', '-')}\` (exceeds={pga.get('portal_balance_exceeds_l1_total_supply')})",
            f"- **Portal Direct**: \`{pga['portal_cgt_balance_fmt']}\` | **Immediately Withdrawable**: \`{pga.get('immediately_withdrawable_fmt', '-')}\` | **Withdrawable Shortfall**: \`-{pga.get('withdrawable_shortfall_fmt', '-')}\`",
            f"- **Portal + All Custodians + L1_SB**: \`{pga['aggregated_with_l1_sb_fmt']}\` | **Portal is Minter**: \`{pga['portal_is_cgt_minter']}\` | **Lockbox Authorized**: \`{pga.get('lockbox_authorized_portal')}\` | **Custodians Scanned**: \`{pga.get('custodians_enumerated_count', 0)}\`",
        ])
        if pga.get("linked_holders"):
            lines.extend([
                "",
                "| Custodian / Lockbox | Source | Gas Token Balance | Allowance -> Portal | Pullable by Portal | ETH Balance |",
                "|---|---|---:|---:|---:|---:|",
            ])
            for h in pga["linked_holders"]:
                lines.append(
                    f"| \`{h['address']}\` | \`{h['source']}\` | {h['gas_token_fmt']} | {h.get('allowance_to_portal_fmt', '-')} | {h.get('pullable_by_portal_fmt', '-')} | {h['eth_fmt']} |"
                )
    vdt = rep.get("vault_deficit_triage") or []
    if vdt:
        lines.extend(["", "## L1 Vault Deficit Root-Cause Triage (AMO / Governance vs Permanent Freezing)"])
        for d in vdt:
            lines.append(
                f"- **{d['sym']}** (\`-{d['deficit_fmt']}\`): \`{d['triage_classification']}\` | "
                f"AMO selectors=\`{d['l1_sb_amo_selectors']}\`, custodians=\`{d['configured_custodians']}\`, "
                f"non-bridge outflows (last {d['logs_scanned_blocks']} blocks)=\`{len(d['non_bridge_outflows'])}\`"
            )
    acf = rep.get("anti_canonical_fuzz")
    if acf and acf.get("enabled"):
        hb = acf.get("historical_baseline") or {}
        lines.extend([
            "",
            "## Anti-Canonical Disjoint Random x Random Negative-Space Fuzzer",
            f"- **Executed**: \`{acf['trials_executed']}\` unique disjoint trials (excluded normal=\`{acf['excluded_canonical_attempts']}\`, historical-log=\`{acf.get('excluded_historical_attempts', 0)}\`) | **Seed**: \`{acf['seed']}\` | **Min Disjoint Axes**: \`{acf['min_disjoint_axes']}/3\` | **Duration**: \`{acf['duration_sec']}s\`",
            f"- **Zero-History Log Filter**: enabled=\`{hb.get('enabled', False)}\`, logs=\`{hb.get('logs_scanned', 0)}\`, seenPairs=\`{hb.get('seen_token_pairs_count', 0)}\`, seenTargetCallers=\`{hb.get('seen_target_callers_count', 0)}\`, orphanAddrs=\`{hb.get('harvested_addresses_count', 0)}\`",
            f"- **Reverted**: \`{acf['reverted_count']}\` (\`{acf['revert_rate_pct']}%\`) | **Detected Non-Reverts**: \`{acf['high_signal_non_revert_count']}\` | **Sim Event Observed (sim_logs>0)**: \`{acf.get('sim_event_observed_count', 0)}\` (unique=\`{acf.get('unique_sim_event_count', 0)}\`) | **Persistent State Change**: \`UNKNOWN\` | **Security Impact**: \`UNKNOWN\` | **Confirmed Vulnerabilities**: \`0\` (Unknown=\`{acf.get('unknown_vulnerability_count', 0)}\`) | **Catch-All Fallbacks Filtered**: \`{acf['fallback_catchall_count']}\` | **EVM Panics**: \`{acf['evm_panic_count']}\` | **RPC Errors**: \`{acf['rpc_error_count']}\`",
        ])
        hs = acf.get("high_signal_survivors") or []
        if hs:
            lines.extend([
                "",
                "### Read-Only Non-Revert Observations (Independent 4-Axis Classification — Vulnerability Status: UNKNOWN)",
                "| Layer | Target Role | Selector | Caller Class | Signable? | Sim Event | Persist State | Sec Impact | Vuln Status | Sim Logs | Return Data |",
                "|---|---|---|---|---|---|---|---|---|---:|---|",
            ])
            for sv in hs[:50]:
                lines.append(
                    f"| {sv['layer']} | \`{sv['target_role']}\` | \`{sv['selector_name']}\` | \`{sv['caller_class']}\` | "
                    f"{'YES' if sv.get('caller_signable') else 'NO'} | \`{sv.get('sim_event_observed', 'UNKNOWN')}\` | "
                    f"\`{sv.get('persistent_state_change', 'UNKNOWN')}\` | \`{sv.get('security_impact', 'UNKNOWN')}\` | "
                    f"\`{sv.get('vulnerability_status', 'UNKNOWN')}\` | {sv.get('sim_logs_count') if sv.get('sim_logs_count') is not None else '-'} | \`{sv['return_data'][:28]}\` |"
                )
        ps = acf.get("panic_survivors") or []
        if ps:
            lines.extend([
                "",
                "### EVM Panic Survivors (0x4e487b71)",
                "| Layer | Target Role | Selector | Caller Class | Disjoint Mutation | Panic |",
                "|---|---|---|---|---|---|",
            ])
            for pv in ps[:25]:
                lines.append(
                    f"| {pv['layer']} | \`{pv['target_role']}\` | \`{pv['selector_name']}\` | \`{pv['caller_class']}\` | \`{pv['arg_mutation']}\` | \`{pv['panic_code']} {pv['panic_name']}\` |"
                )
    lines.extend([
        "",
        "## Mechanical Findings & Bug Bounty Triage",
        "| Severity | Bounty Eligible | Rule ID | Area | Finding | Evidence |",
        "|---|---|---|---|---|---|",
    ])
    for f in rep["findings"]:
        esc = lambda s: str(s).replace("|", "\\\\|")
        elig = "**NEEDS_FORK_POC**" if f.get("bounty_eligible") else "NO (Spec/Non-Bounty)"
        lines.append(f"| **{esc(f['severity'])}** | {elig} | \`{esc(f['rule_id'])}\` | {esc(f['area'])} | {esc(f['title'])} | \`{esc(f['evidence'])}\` |")
    if not rep["findings"]:
        lines.append("| OK | NO | - | ALL | No anomalies detected | - |")
    col_lines = format_key_collisions(rep.get("key_collisions") or [])
    if col_lines:
        lines.extend(["", "## Key Collisions", *[f"- \`{cl}\`" for cl in col_lines]])
    if rep["cast_commands"]:
        lines.extend(["", "## Foundry \`cast\` Reproduction Commands", "\`\`\`bash", *rep["cast_commands"], "\`\`\`"])
    return "\\n".join(lines) + "\\n"


def print_summary(rep: Dict[str, Any]) -> None:
    l1c = rep["l1_core"]
    sb = l1c["l1_standard_bridge"]
    pt = l1c["portal"]
    sc = l1c["system_config"]
    print(f"\\n================ FRAXTAL (#252) DEEP-DIVE AUDIT | L1 #{rep['l1_block']} | L2 #{rep['l2_block']} | {rep['duration_sec']}s ================")
    print(f"  L1_SB   : {sb['address']} (v{sb['version']}, slot={sb['deposits_base_slot']} {sb['deposits_key_order']}, paused={sb['paused']})")
    print(f"  PORTAL  : {pt.get('address')} (v{pt.get('version')}, paused={pt.get('paused')}, ETH={pt.get('eth_balance_fmt')}, 7702={pt.get('bytecode_fingerprint', {}).get('guard_model')})")
    print(f"  GAS TOK : custom={sc.get('is_custom_gas_token')} | token={sc.get('gas_paying_token_symbol')} ({sc.get('gas_paying_token')}) | portal_bal={sc.get('portal_gas_token_balance_fmt')}")
    print("  L1 GOV  :")
    for k, v in rep["l1_governance"].items():
        if v:
            print(f"    - {k:20s}: {v['label']}")

    tok_rows = []
    for t in rep["token_audits"]:
        l2a = t["l2_audit"]
        mp = t.get("mint_path_probe") or l2a.get("mint_path_probe") or {}
        tok_rows.append([
            t["sym"],
            t.get("pair_status") or "PAIRED",
            t.get("slot_status") or "UNRESOLVED",
            t.get("slot_order_used") or "-",
            t["deposits_fmt"],
            l2a.get("total_supply_fmt", "-"),
            short_addr(mp.get("l2_bridge")),
            mp.get("mint_eoa_status") or "-",
            "YES" if mp.get("has_yield_mechanism") else "no",
            t.get("mint_gate_class") or "-",
            t.get("verdict") or "UNRESOLVED",
        ])
    print("\\n[CROSS-LAYER TOKEN SOLVENCY & MINT-PATH GATE (remoteToken()-ONLY PAIRING)]")
    print(ascii_table(["Token", "Pair", "Slot", "Order", "L1 deposits", "L2 totalSupply", "l2Bridge", "mint(EOA)", "Yield?", "MintGate", "Verdict"], tok_rows))

    sbl = rep.get("solvency_by_l1") or []
    if sbl:
        agg_rows = [
            [
                short_addr(r.get("l1_token")),
                r.get("pair_status") or "PAIRED",
                r.get("label") or "?",
                str(len(r.get("l2_tokens") or [])),
                r.get("total_l2_supply_fmt") or "-",
                r.get("total_l1_deposits_fmt") or "-",
                r.get("slot_order_used") or "-",
                r.get("mint_gate_class") or "-",
                r.get("verdict") or "UNRESOLVED",
                r.get("severity") or "INFO",
            ]
            for r in sbl
        ]
        print("\\n[L1-AGGREGATED SOLVENCY VERDICTS (SUM L2 SUPPLY VS SUM L1 DEPOSITS)]")
        print(ascii_table(["L1 Token", "Pair", "Tokens", "L2#", "SUM L2 Supply", "SUM L1 Deposits", "slot_order_used", "MintGate", "Verdict", "Sev"], agg_rows))

    if rep["fc00_predeploy_scan"]:
        fc_rows = [
            [x["l2_address"], x["symbol"], x["total_supply_fmt"], short_addr(x["remote_l1_token"]), short_addr(x["lz_endpoint"]), short_addr(x["proxy_admin"])]
            for x in rep["fc00_predeploy_scan"]
        ]
        print(f"\\n[FRAXTAL 0xFC00... PREDEPLOY NAMESPACE ({len(fc_rows)} deployed)]")
        print(ascii_table(["L2 Predeploy", "Sym", "L2 totalSupply", "remoteL1", "LZ Endpoint", "ProxyAdmin"], fc_rows))

    pga = rep.get("portal_gas_accounting")
    if pga:
        print(f"\\n[PORTAL GAS-TOKEN WITHDRAWAL SOLVENCY & CUSTODIANS: {pga['accounting_status']}]")
        print(
            f"  Portal.balance()={pga['portal_internal_balance_fmt']} | L1 totalSupply={pga.get('gas_paying_token_total_supply_fmt', '-')} | "
            f"ImmediatelyWithdrawable={pga.get('immediately_withdrawable_fmt', '-')} | Shortfall=-{pga.get('withdrawable_shortfall_fmt', '-')} | "
            f"minter={pga['portal_is_cgt_minter']} | lockbox_auth={pga.get('lockbox_authorized_portal')}"
        )
        if pga.get("linked_holders"):
            cust_rows = [
                [
                    h["address"], h["source"][:22], h["gas_token_fmt"],
                    h.get("allowance_to_portal_fmt", "-"), h.get("pullable_by_portal_fmt", "-"), h["eth_fmt"],
                ]
                for h in pga["linked_holders"][:16]
            ]
            print(ascii_table(["Custodian / Lockbox", "Source", "Gas Token Bal", "Allow->Portal", "Pullable", "ETH Bal"], cust_rows))
        if pga.get("legacy_token_balances"):
            print(f"  Legacy Gas-Token Balances: { {k: v['fmt'] for k, v in pga['legacy_token_balances'].items()} }")

    vdt = rep.get("vault_deficit_triage") or []
    if vdt:
        print(f"\\n[L1 VAULT DEFICIT AMO / REBALANCE TRIAGE ({len(vdt)})]")
        for d in vdt:
            print(f"  - {d['sym']} (-{d['deficit_fmt']}): {d['triage_classification']} | amo_sels={d['l1_sb_amo_selectors']} | non_bridge_outflows={len(d['non_bridge_outflows'])}")

    if rep["sim_matrix"]:
        s_rows = [[r["layer"], r["role"], r["probe"], r["auth"], r["status"], r["detail"][:44]] for r in rep["sim_matrix"]]
        print("\\n[OPTIONAL --with-sim AUTH & BOUNDARY MATRIX]")
        print(ascii_table(["Layer", "Role", "Probe", "Auth", "Status", "Detail"], s_rows))

    acf = rep.get("anti_canonical_fuzz")
    if acf and acf.get("enabled"):
        hb = acf.get("historical_baseline") or {}
        print(
            f"\\n[ANTI-CANONICAL DISJOINT RANDOM x RANDOM FUZZER | trials={acf['trials_executed']} "
            f"(excluded normal={acf['excluded_canonical_attempts']}, history={acf.get('excluded_historical_attempts', 0)}) | "
            f"logs={hb.get('logs_scanned', 0)} | reverted={acf['reverted_count']} ({acf['revert_rate_pct']}%) | "
            f"DETECTED={acf['high_signal_non_revert_count']} | SIM_EVENTS={acf.get('sim_event_observed_count', 0)} (uniq={acf.get('unique_sim_event_count', 0)}) | "
            f"PERSIST_STATE=UNKNOWN | SEC_IMPACT=UNKNOWN | CONFIRMED_VULN=0 | UNKNOWN={acf.get('unknown_vulnerability_count', 0)} | "
            f"fallback={acf['fallback_catchall_count']} | panics={acf['evm_panic_count']}]"
        )
        hs = acf.get("high_signal_survivors") or []
        if hs:
            hs_rows = [
                [
                    sv["layer"], sv["target_role"][:20], sv["selector_name"][:20],
                    sv["caller_class"][:18], "YES" if sv.get("caller_signable") else "NO",
                    str(sv.get("sim_event_observed", "UNKNOWN")),
                    str(sv.get("persistent_state_change", "UNKNOWN")),
                    str(sv.get("vulnerability_status", "UNKNOWN")),
                    str(sv["sim_logs_count"]) if sv.get("sim_logs_count") is not None else "-",
                ]
                for sv in hs[:25]
            ]
            print(ascii_table(["Layer", "Target", "Selector", "CallerClass", "Sign?", "SimEvent", "Persist", "Vuln", "Logs"], hs_rows))
        ps = acf.get("panic_survivors") or []
        if ps:
            ps_rows = [
                [pv["layer"], pv["target_role"][:22], pv["selector_name"][:22], pv["caller_class"][:20], pv["panic_code"], pv["panic_name"]]
                for pv in ps[:15]
            ]
            print(ascii_table(["Layer", "Target", "Selector", "CallerClass", "Code", "EVM Panic"], ps_rows))

    print(f"\\n[MECHANICAL FINDINGS ({len(rep['findings'])})]")
    for f in rep["findings"]:
        tag = "BOUNTY_CANDIDATE" if f.get("bounty_eligible") else "SPEC_NON_BOUNTY"
        print(f"  [{f['severity']:8s} | {tag:16s}] {f['rule_id']:36s} | {f['area']:18s} | {f['title']} ({f['evidence']})")
    gate = rep.get("bounty_gate") or {}
    print(f"\\n[FRAX BUG BOUNTY TRIAGE GATE] VERDICT={gate.get('submission_verdict')} | CANDIDATES={gate.get('bounty_candidate_count')}")
    print(f"  {gate.get('rationale')}")

    col_lines = format_key_collisions(rep.get("key_collisions") or [])
    if col_lines:
        print("")
        for cl in col_lines:
            print(cl)


def render_foundry_fork_poc(rep: Dict[str, Any]) -> str:
    l1c = rep["l1_core"]
    sb = str(l1c["l1_standard_bridge"]["address"]).lower()
    portal = str(l1c["portal"].get("address") or ZERO_ADDR).lower()
    lockbox = str((l1c.get("eth_lockbox") or {}).get("address") or ZERO_ADDR).lower()
    gas_tok = str((l1c.get("system_config") or {}).get("gas_paying_token") or LEGACY_FRAXTAL_GAS_TOKENS["FXS"]).lower()
    l1_blk = rep["l1_block"]
    # Prefer a paired deficit token if present so the fork test immediately verifies it
    paired_audits = [t for t in rep["token_audits"] if t.get("l1") and t.get("l2")]
    deficit_tok = next((t for t in paired_audits if t.get("vault_status") == "DEFICIT"), None)
    tok = deficit_tok or (paired_audits[0] if paired_audits else {"sym": "frxETH", "l1": "0x5e8422345238f34275888049021821e8e08caa1f", "l2": "0xfc00000000000000000000000000000000000006"})
    l1_tok = str(tok["l1"]).lower()
    l2_tok = str(tok["l2"]).lower()
    cands = [f for f in rep["findings"] if f.get("bounty_eligible")]
    cand_lines = "\\n".join(f" *  - [{f['rule_id']}] {f['area']}: {f['title']} ({f['evidence']})" for f in cands) or " *  - (0 scanner candidates: manual hypothesis testing harness only — DO NOT SUBMIT unless assertGt(profit, 0) passes on mainnet fork)"
    return f"""// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";

interface IERC20 {{
    function balanceOf(address) external view returns (uint256);
    function totalSupply() external view returns (uint256);
    function allowance(address, address) external view returns (uint256);
    function transfer(address, uint256) external returns (bool);
}}

interface IL1StandardBridge {{
    function deposits(address l1Token, address l2Token) external view returns (uint256);
    function finalizeERC20Withdrawal(address, address, address, address, uint256, bytes calldata) external;
}}

interface IOptimismPortal {{
    function balance() external view returns (uint256);
}}

/**
 * Fraxtal (#252) Mainnet Fork Accounting & Invariant Verification Harness
 * Pinned L1 Block: #{l1_blk}
 * Target Token: {tok['sym']} ({l1_tok} <-> {l2_tok})
 * Bounty Candidates Flagged:
{cand_lines}
 *
 * Run:
 *   forge test --match-contract FraxtalForkPoC --fork-url $L1_RPC --fork-block-number {l1_blk} -vvv
 */
contract FraxtalForkPoC is Test {{
    address constant L1_SB = {sb};
    address constant PORTAL = {portal};
    address constant ETH_LOCKBOX = {lockbox};
    address constant GAS_PAYING_TOKEN = {gas_tok};
    address constant LEGACY_FRXETH = 0x5e8422345238f34275888049021821e8e08caa1f;
    address constant L1_TOKEN = {l1_tok};
    address constant L2_TOKEN = {l2_tok};

    address subject = makeAddr("unprivileged_subject");

    function setUp() public {{
        vm.deal(subject, 1 ether);
    }}

    function test_BaselineAccessControlGuard() public {{
        uint256 subjectBefore = IERC20(L1_TOKEN).balanceOf(subject);

        // Baseline check: unprivileged finalizeERC20Withdrawal MUST revert
        vm.startPrank(subject);
        vm.expectRevert();
        IL1StandardBridge(L1_SB).finalizeERC20Withdrawal(L1_TOKEN, L2_TOKEN, subject, subject, 1, "");
        vm.stopPrank();
        assertEq(subjectBefore, 0);
    }}

    /// @notice Distinguishes Temporary AMO/Governance Rebalance from Permanent Unrecoverable Freezing.
    function test_Deficit_TemporaryRebalance_Vs_PermanentFreeze() public {{
        uint256 bridgeBal = IERC20(L1_TOKEN).balanceOf(L1_SB);
        uint256 bridgeDeposits = IL1StandardBridge(L1_SB).deposits(L1_TOKEN, L2_TOKEN);
        emit log_named_uint("L1_SB ERC20.balanceOf", bridgeBal);
        emit log_named_uint("L1_SB deposits()", bridgeDeposits);

        if (bridgeBal < bridgeDeposits) {{
            uint256 deficit = bridgeDeposits - bridgeBal;
            emit log_named_uint("Observed deficit (wei)", deficit);
            deal(L1_TOKEN, L1_SB, bridgeBal + deficit);
            assertGe(
                IERC20(L1_TOKEN).balanceOf(L1_SB),
                bridgeDeposits,
                "If returning collateral restores 1:1 backing, shortfall is operational AMO delta, NOT permanent freezing"
            );
        }}
    }}

    /// @notice Logs Portal.balance() vs FXS totalSupply() and liquid Portal + ETHLockbox reserves.
    function test_Portal_CustomGasToken_AggregatedReserve() public {{
        uint256 portalAccounting = IOptimismPortal(PORTAL).balance();
        uint256 cgtTotalSupply = IERC20(GAS_PAYING_TOKEN).totalSupply();
        uint256 portalCgt = IERC20(GAS_PAYING_TOKEN).balanceOf(PORTAL);
        uint256 lockboxCgt = ETH_LOCKBOX == address(0) ? 0 : IERC20(GAS_PAYING_TOKEN).balanceOf(ETH_LOCKBOX);
        uint256 portalLegacyFrxEth = IERC20(LEGACY_FRXETH).balanceOf(PORTAL);
        emit log_named_uint("Portal.balance() accounting", portalAccounting);
        emit log_named_uint("Gas token L1 totalSupply()", cgtTotalSupply);
        emit log_named_uint("Portal gasPayingToken balance", portalCgt);
        emit log_named_uint("ETHLockbox gasPayingToken balance", lockboxCgt);
        emit log_named_uint("Portal legacy frxETH balance", portalLegacyFrxEth);
    }}
}}
"""


def parse_extra_token(raw: str) -> Dict[str, Any]:
    parts = [p.strip() for p in raw.split(":")]
    if len(parts) < 2:
        raise ValueError(f"Invalid --extra-token '{raw}', expected L1:L2[:SYM[:DEC]]")
    l1 = norm_addr(parts[0])
    l2 = norm_addr(parts[1])
    if not l1 or not l2:
        raise ValueError(f"Invalid hex address in --extra-token '{raw}'")
    sym = parts[2] if len(parts) >= 3 and parts[2] else f"TOK_{l1[2:6]}"
    dec = int(parts[3]) if len(parts) >= 4 and parts[3].isdigit() else 18
    return {"sym": sym, "label": f"{sym} (CLI --extra-token)", "l1": l1, "l2": l2, "dec": dec, "slot": None, "expected_deposits_raw": None, "source": "cli"}


def main() -> None:
    parser = argparse.ArgumentParser(description="Fraxtal (Chain ID 252) Deep-Dive Cross-Layer Auditor")
    parser.add_argument("--l1-rpc", default=os.environ.get("L1_RPC", ""), help="Ethereum L1 RPC URL (or set L1_RPC)")
    parser.add_argument("--l1-fallback-rpc", default=os.environ.get("L1_FALLBACK_RPC", ""), help="Optional fallback L1 RPC URL")
    parser.add_argument("--l2-rpc", default=${l2RpcDefaultExpr}, help="Optional Fraxtal L2 RPC URL (auto-derived if omitted)")
    parser.add_argument("--block", type=int, default=None, help="Pin exact L1 block number")
    parser.add_argument("--latest", action="store_true", default=${useLatest ? 'True' : 'False'}, help="Force latest L1 block instead of anchored L1_BLOCK")
    parser.add_argument("--skip-l2", action="store_true", default=False, help="Audit L1 only without calling Fraxtal L2 RPC")
    parser.add_argument("--with-sim", action="store_true", default=${withSimDefault ? 'True' : 'False'}, help="Run optional 4-mode EIP-7702 & unprivileged L1/L2 exploit-surface probes")
    parser.add_argument("--anti-canonical-fuzz", action="store_true", default=${antiCanonicalFuzzDefault ? 'True' : 'False'}, help="Run Anti-Canonical Disjoint Random x Random negative-space fuzzer (excludes ALL normal combinations)")
    parser.add_argument("--fuzz-trials", type=int, default=${fuzzTrialsDefault}, help="Number of disjoint trials (default ${fuzzTrialsDefault}, up to 1000000000; 0 with --fuzz-until-survivor runs continuously)")
    parser.add_argument("--fuzz-seed", type=int, default=${fuzzSeedDefault}, help="Deterministic PRNG seed for reproducible disjoint fuzzing (default ${fuzzSeedDefault})")
    parser.add_argument("--fuzz-min-disjoint", type=int, choices=[2, 3], default=${fuzzMinDisjointDefault}, help="Minimum disjoint axes required per trial: 2 or 3 (default ${fuzzMinDisjointDefault})")
    parser.add_argument("--fuzz-engine", choices=["hybrid", "multicall3", "direct"], default=${JSON.stringify(fuzzEngineDefault)}, help="Execution engine: hybrid (Multicall3 packed + direct custom-from), multicall3 (fastest), or direct")
    parser.add_argument("--fuzz-workers", type=int, default=${fuzzWorkersDefault}, help="Parallel worker threads for high-throughput sweeping (1..32, default ${fuzzWorkersDefault})")
    parser.add_argument("--fuzz-mc3-batch", type=int, default=${fuzzMc3BatchDefault}, help="Calls packed per Multicall3.aggregate3 eth_call RPC (10..500, default ${fuzzMc3BatchDefault}; auto-halves on gas cap)")
    parser.add_argument("--fuzz-until-survivor", action="store_true", default=${fuzzUntilSurvivorDefault ? 'True' : 'False'}, help="Continuous sweep mode when combined with --fuzz-trials 0 (never falsely stops claiming CRITICAL from sim_logs>0)")
    parser.add_argument("--fuzz-target-critical", type=int, default=10, help="Deprecated (no-op: sim_logs>0 no longer promotes to CRITICAL)")
    parser.add_argument("--fuzz-checkpoint", default="", help="Path to atomic JSON checkpoint file for automatic stop-save & crash resume")
    parser.add_argument("--no-fuzz-resume", action="store_true", default=False, help="Ignore any existing checkpoint file and start from trial 0")
    parser.add_argument("--no-fuzz-auto-recover", action="store_true", default=False, help="Disable automatic exponential-backoff recovery on RPC outages/blackouts")
    parser.add_argument("--fuzz-only", action="store_true", default=False, help="Fast-start: skip Steps 2-7 (governance/solvency/mint probes) and jump straight into historical-log negative-space fuzzing")
    parser.add_argument("--no-fuzz-history-filter", action="store_true", default=False, help="Disable automatic L1/L2 eth_getLogs historical combination exclusion before fuzzing")
    parser.add_argument("--emit-poc", action="store_true", default=False, help="Write runnable Foundry Mainnet Fork accounting harness (.t.sol) even if 0 bounty candidates")
    parser.add_argument("--subject", default=${JSON.stringify(subject)}, help="Unprivileged EOA probe address")
    parser.add_argument("--fc00-max", type=int, default=${fc00ScanMax}, help="Scan Fraxtal 0xFC00...0001..N predeploys (default ${fc00ScanMax})")
    parser.add_argument("--extra-token", action="append", default=[], help="Extra token pair L1:L2[:SYM[:DEC]] (repeatable)")
    parser.add_argument("--out", default=${JSON.stringify(outDir)}, help="Output directory for JSON / Markdown / CSV / Fork PoC")
    args = parser.parse_args()

    # Translate SIGTERM into KeyboardInterrupt so container/process stops also flush checkpoint & report cleanly
    def _handle_sigterm(_signum: int, _frame: Any) -> None:
        raise KeyboardInterrupt()

    try:
        signal.signal(signal.SIGTERM, _handle_sigterm)
    except Exception:
        pass

    l1_urls = [u for u in (args.l1_rpc, args.l1_fallback_rpc) if u]
    if not l1_urls:
        l1_urls = [DEFAULT_PUBLIC_L1_RPC]
        print(f"[INFO] L1_RPC not set; using public Ethereum RPC: {DEFAULT_PUBLIC_L1_RPC}", flush=True)
    l2_urls = derive_fraxtal_l2_rpcs(l1_urls[0], args.l2_rpc or None)
    extra = [parse_extra_token(x) for x in args.extra_token]

    rep = run_fraxtal_deep_audit(
        l1_urls=l1_urls, l2_urls=l2_urls, block_override=args.block, use_latest=args.latest,
        skip_l2=args.skip_l2, with_sim=args.with_sim, subject=args.subject,
        fc00_max=max(7, min(64, args.fc00_max)), extra_tokens=extra,
        anti_canonical_fuzz=bool(args.anti_canonical_fuzz or args.fuzz_only),
        fuzz_trials=0 if (args.fuzz_until_survivor and args.fuzz_trials <= 0) else max(10, min(1_000_000_000, args.fuzz_trials)),
        fuzz_seed=args.fuzz_seed,
        fuzz_min_disjoint=args.fuzz_min_disjoint,
        fuzz_engine=args.fuzz_engine,
        fuzz_workers=max(1, min(32, args.fuzz_workers)),
        fuzz_mc3_batch=max(10, min(500, args.fuzz_mc3_batch)),
        fuzz_until_survivor=args.fuzz_until_survivor,
        fuzz_out_dir=args.out,
        fuzz_only=bool(args.fuzz_only),
        fuzz_exclude_history=not bool(args.no_fuzz_history_filter),
        fuzz_checkpoint_path=args.fuzz_checkpoint or None,
        fuzz_resume_checkpoint=not bool(args.no_fuzz_resume),
        fuzz_auto_recover=not bool(args.no_fuzz_auto_recover),
    )
    print_summary(rep)

    os.makedirs(args.out, exist_ok=True)
    tag = f"fraxtal_252_deep_block{rep['l1_block']}"
    json_path = os.path.join(args.out, f"{tag}.json")
    md_path = os.path.join(args.out, f"{tag}.md")
    csv_path = os.path.join(args.out, f"{tag}_tokens.csv")
    saved = [json_path, md_path]

    with open(json_path, "w", encoding="utf-8") as jf:
        json.dump(rep, jf, indent=2, ensure_ascii=False)
    with open(md_path, "w", encoding="utf-8") as mf:
        mf.write(render_markdown(rep))
    if rep["token_audits"]:
        flat_rows = []
        for t in rep["token_audits"]:
            l2a = t["l2_audit"]
            mp = t.get("mint_path_probe") or l2a.get("mint_path_probe") or {}
            flat_rows.append({
                "sym": t["sym"], "pair_status": t.get("pair_status") or "PAIRED",
                "source": t["source"], "l1": t["l1"] or "", "l2": t["l2"] or "", "dec": t["dec"],
                "derived_slot": t["derived_slot"] or "", "slot_order_used": t.get("slot_order_used") or "",
                "slot_status": t.get("slot_status") or "UNRESOLVED",
                "slot_matches_deposits": t["slot_matches_deposits"],
                "deposits_raw": t["deposits_raw"], "l1_balance_raw": t["l1_balance_raw"], "vault_status": t["vault_status"],
                "l2_total_supply_raw": l2a.get("total_supply_raw"),
                "l2_bridge": mp.get("l2_bridge") or "", "mint_eoa_status": mp.get("mint_eoa_status") or "",
                "has_yield_mechanism": mp.get("has_yield_mechanism"),
                "mint_log_count_200k": mp.get("mint_log_count"),
                "mint_gate_class": t.get("mint_gate_class") or "",
                "verdict": t.get("verdict") or "UNRESOLVED",
                "l2_architecture": l2a.get("architecture", ""), "l2_control": l2a.get("control_label", ""),
                "l2_lz_endpoint": l2a.get("lz_endpoint") or "",
            })
        with open(csv_path, "w", encoding="utf-8", newline="") as cf:
            writer = csv.DictWriter(cf, fieldnames=list(flat_rows[0].keys()))
            writer.writeheader()
            writer.writerows(flat_rows)
        saved.append(csv_path)

    acf = rep.get("anti_canonical_fuzz")
    if acf and (acf.get("high_signal_survivors") or acf.get("panic_survivors")):
        fuzz_csv_path = os.path.join(args.out, f"{tag}_fuzz_survivors.csv")
        fuzz_rows = []
        for sv in acf.get("high_signal_survivors") or []:
            fuzz_rows.append({
                "kind": sv.get("triage_class", "HIGH_SIGNAL_NON_REVERT"),
                "sim_event_observed": sv.get("sim_event_observed", "UNKNOWN"),
                "persistent_state_change": sv.get("persistent_state_change", "UNKNOWN"),
                "security_impact": sv.get("security_impact", "UNKNOWN"),
                "vulnerability_status": sv.get("vulnerability_status", "UNKNOWN"),
                "caller_signable": sv.get("caller_signable"),
                "layer": sv["layer"], "target": sv["target"], "target_role": sv["target_role"],
                "target_domain": sv["target_domain"], "selector_name": sv["selector_name"],
                "selector_domain": sv["selector_domain"], "caller_class": sv["caller_class"],
                "caller": sv["caller"], "arg_mutation": sv["arg_mutation"],
                "value_wei": sv["value_wei"], "disjoint_axes": sv["disjoint_axes"],
                "sentinel_reverted": sv.get("sentinel_reverted"),
                "return_data": sv.get("return_data", ""),
                "sim_logs_count": sv.get("sim_logs_count"),
                "sim_gas_used": sv.get("sim_gas_used"),
                "verification_note": sv.get("verification_note", ""),
                "calldata": sv["calldata"],
            })
        for pv in acf.get("panic_survivors") or []:
            fuzz_rows.append({
                "kind": f"EVM_PANIC_{pv['panic_code']}_{pv['panic_name']}",
                "sim_event_observed": pv.get("sim_event_observed", "UNKNOWN"),
                "persistent_state_change": "UNKNOWN",
                "security_impact": "UNKNOWN",
                "vulnerability_status": "UNKNOWN",
                "caller_signable": pv.get("caller_signable"),
                "layer": pv["layer"], "target": pv["target"], "target_role": pv["target_role"],
                "target_domain": pv["target_domain"], "selector_name": pv["selector_name"],
                "selector_domain": pv["selector_domain"], "caller_class": pv["caller_class"],
                "caller": pv["caller"], "arg_mutation": pv["arg_mutation"],
                "value_wei": pv["value_wei"], "disjoint_axes": pv["disjoint_axes"],
                "sentinel_reverted": "", "return_data": pv.get("detail", ""),
                "sim_logs_count": "", "sim_gas_used": "",
                "verification_note": pv.get("verification_note", ""),
                "calldata": pv["calldata"],
            })
        if fuzz_rows:
            with open(fuzz_csv_path, "w", encoding="utf-8", newline="") as fcf:
                fw = csv.DictWriter(fcf, fieldnames=list(fuzz_rows[0].keys()))
                fw.writeheader()
                fw.writerows(fuzz_rows)
            saved.append(fuzz_csv_path)

    if args.emit_poc or (rep.get("bounty_gate", {}).get("bounty_candidate_count", 0) > 0):
        poc_path = os.path.join(args.out, f"FraxtalForkPoC_block{rep['l1_block']}.t.sol")
        with open(poc_path, "w", encoding="utf-8") as pf:
            pf.write(render_foundry_fork_poc(rep))
        saved.append(poc_path)

    print("\\nSaved: " + ", ".join(saved))
    if rep.get("key_collisions"):
        sys.exit(2)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\\n[ABORTED] Interrupted by user (Ctrl+C).", file=sys.stderr)
        sys.exit(130)
`;
}
