import contextlib
import importlib.util
import io
import json
import os
import py_compile
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))


def load_generated_fraxtal_module():
    """Generate the Fraxtal deep-audit Python script from TypeScript, compile-check it, and import it."""
    ts_snippet = (
        "import { buildFraxtalDeepAuditPython } from './src/lib/pythonFraxtalDeepAuditor.ts';"
        "process.stdout.write(buildFraxtalDeepAuditPython(null));"
    )
    proc = subprocess.run(
        ["npx", "tsx", "-e", ts_snippet],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    script_src = proc.stdout
    tmpdir = tempfile.mkdtemp(prefix="fraxtal_solvency_test_")
    script_path = os.path.join(tmpdir, "fraxtal_deep_audit.py")
    with open(script_path, "w", encoding="utf-8") as fh:
        fh.write(script_src)

    # Ensure valid Python syntax
    py_compile.compile(script_path, doraise=True)

    spec = importlib.util.spec_from_file_location("fraxtal_deep_audit_mod", script_path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules["fraxtal_deep_audit_mod"] = mod
    spec.loader.exec_module(mod)
    return mod


class FakeRpcClient:
    def __init__(self, slot_map=None, error_slots=None):
        self.slot_map = {k.lower(): v for k, v in (slot_map or {}).items()}
        self.error_slots = {k.lower() for k in (error_slots or set())}
        self.calls = []

    def batch(self, calls):
        self.calls.extend(calls)
        results = []
        for method, params in calls:
            if method == "eth_getStorageAt":
                slot = str(params[1]).lower()
                if slot in self.error_slots:
                    results.append({"error": {"code": -32000, "message": "rpc storage read timeout"}})
                else:
                    val = self.slot_map.get(slot, 0)
                    results.append({"result": "0x" + f"{val:064x}"})
            else:
                results.append({"result": "0x" + "0" * 64})
        return results


class TestFraxtalSolvencyBucketAndSlots(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.mod = load_generated_fraxtal_module()

    def test_shared_l1_two_l2_tokens_bucket_sum_unresolved_and_surplus(self):
        """Two synthetic L2 tokens sharing one L1 token:
        - bucket keeps both entries
        - supply is summed
        - verdict is not CRITICAL when deposits is unresolved
        - genuine surplus (>0.1%) produces exactly one SUPPLY_EXCEEDS_DEPOSITS
        """
        m = self.mod
        l1_shared = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48"
        l2_a = "0x1111111111111111111111111111111111111111"
        l2_b = "0x2222222222222222222222222222222222222222"

        # Part A: Deposits unresolved -> bucket keeps both, supply summed, NOT CRITICAL
        bucket_unres = m.TokenSolvencyBucket()
        k1, s1 = bucket_unres.insert({
            "sym": "USDC.a", "l1": l1_shared, "l2": l2_a, "dec": 6,
            "l2_total_supply_raw": 600_000_000,
            "deposits_raw": None,
            "storage_raw": None,
            "slot_order_used": None,
            "slot_unresolved_reason": "deposits() eth_call failed (timeout)",
        })
        k2, s2 = bucket_unres.insert({
            "sym": "USDC.b", "l1": l1_shared, "l2": l2_b, "dec": 6,
            "l2_total_supply_raw": 500_000_000,
            "deposits_raw": None,
            "storage_raw": None,
            "slot_order_used": None,
            "slot_unresolved_reason": "deposits() eth_call failed (timeout)",
        })
        self.assertEqual(s1, "INSERTED")
        self.assertEqual(s2, "INSERTED")
        self.assertEqual(len(bucket_unres.entries), 2)
        self.assertIn((l2_a, l1_shared), bucket_unres.entries)
        self.assertIn((l2_b, l1_shared), bucket_unres.entries)

        agg_unres, collisions_unres = m.aggregate_solvency_by_l1(bucket_unres)
        self.assertEqual(len(agg_unres), 1)
        row_u = agg_unres[0]
        self.assertEqual(row_u["total_l2_supply_raw"], 1_100_000_000)
        self.assertIsNone(row_u["total_l1_deposits_raw"])
        self.assertEqual(row_u["verdict"], m.SolvencyVerdict.UNRESOLVED.value)
        self.assertEqual(row_u["severity"], "INFO")
        self.assertNotEqual(row_u["severity"], "CRITICAL")
        self.assertFalse(row_u["bounty_eligible"])
        self.assertEqual(len(collisions_unres), 1)

        findings_u = m.build_solvency_findings(agg_unres, [])
        self.assertTrue(all(f["severity"] != "CRITICAL" for f in findings_u))
        self.assertTrue(all(not f["bounty_eligible"] for f in findings_u))

        # Part B: Genuine surplus (>0.1%) on shared L1 counter -> exactly ONE SUPPLY_EXCEEDS_DEPOSITS
        bucket_surplus = m.TokenSolvencyBucket()
        bucket_surplus.insert({
            "sym": "USDC.a", "l1": l1_shared, "l2": l2_a, "dec": 6,
            "l2_total_supply_raw": 600_000_000,
            "deposits_raw": 400_000_000,
            "storage_raw": 400_000_000,
            "slot_order_used": "L1_TO_L2",
        })
        bucket_surplus.insert({
            "sym": "USDC.b", "l1": l1_shared, "l2": l2_b, "dec": 6,
            "l2_total_supply_raw": 500_000_000,
            "deposits_raw": 400_000_000,
            "storage_raw": 400_000_000,
            "slot_order_used": "L1_TO_L2",
        })
        self.assertEqual(len(bucket_surplus.entries), 2)
        agg_s, _ = m.aggregate_solvency_by_l1(bucket_surplus)
        self.assertEqual(len(agg_s), 1)
        row_s = agg_s[0]
        self.assertEqual(row_s["total_l2_supply_raw"], 1_100_000_000)
        self.assertEqual(row_s["total_l1_deposits_raw"], 800_000_000)
        self.assertEqual(row_s["slot_order_used"], "L1_TO_L2")
        self.assertEqual(row_s["verdict"], m.SolvencyVerdict.SUPPLY_EXCEEDS_DEPOSITS.value)
        self.assertEqual(row_s["severity"], "CRITICAL")
        self.assertTrue(row_s["bounty_eligible"])

        findings_s = m.build_solvency_findings(agg_s, [])
        exceeds = [f for f in findings_s if f["rule_id"] == "SOLVENCY_SUPPLY_EXCEEDS_DEPOSITS"]
        self.assertEqual(len(exceeds), 1)
        self.assertEqual(exceeds[0]["severity"], "CRITICAL")
        self.assertTrue(exceeds[0]["bounty_eligible"])

    def test_no_finding_emitted_when_both_operands_none(self):
        """Strict invariant: zero findings when both sides are None (eliminating the 9 CRITICAL None!=None bugs)."""
        m = self.mod
        token_audits = [
            {
                "sym": f"TOK{i}",
                "storage_raw": None,
                "deposits_raw": None,
                "slot_order_used": None,
                "derived_slot": "0x" + "ab" * 32,
                "computed_slots": {"L1_TO_L2": "0x" + "11" * 32, "L2_TO_L1": "0x" + "22" * 32},
                "slot_unresolved_reason": "both RPC calls failed",
            }
            for i in range(9)
        ]
        solvency_both_none = [
            {
                "l1_token": "0x" + f"{i+1:040x}",
                "l2_tokens": ["0x" + f"{i+100:040x}"],
                "label": f"TOK{i}",
                "total_l2_supply_raw": None,
                "total_l1_deposits_raw": None,
                "slot_order_used": None,
                "verdict": m.SolvencyVerdict.UNRESOLVED.value,
                "severity": "INFO",
                "bounty_eligible": False,
                "reason": "both sides failed",
            }
            for i in range(9)
        ]
        findings = m.build_solvency_findings(solvency_both_none, token_audits)
        self.assertEqual(findings, [])

        # When ONLY storage_raw is None while deposits_raw resolved -> INFO with stated failure reason (NOT CRITICAL)
        partial_audit = [{
            "sym": "FRX",
            "storage_raw": None,
            "deposits_raw": 123456,
            "slot_order_used": None,
            "derived_slot": "0x" + "ab" * 32,
            "computed_slots": {"L1_TO_L2": "0x" + "11" * 32, "L2_TO_L1": "0x" + "22" * 32},
            "slot_unresolved_reason": "eth_getStorageAt timeout",
        }]
        partial_findings = m.build_solvency_findings([], partial_audit)
        self.assertEqual(len(partial_findings), 1)
        self.assertEqual(partial_findings[0]["severity"], "INFO")
        self.assertEqual(partial_findings[0]["rule_id"], "L1_SLOT_UNRESOLVED")
        self.assertIn("eth_getStorageAt", partial_findings[0]["title"])
        self.assertIn("eth_getStorageAt timeout", partial_findings[0]["title"])
        self.assertFalse(partial_findings[0]["bounty_eligible"])

    def test_duplicate_composite_key_marked_ambiguous_and_formatted(self):
        """Inserting the same (l2, l1) pair twice records it in bucket.ambiguous, tags AMBIGUOUS_KEY / SPEC_NON_BOUNTY."""
        m = self.mod
        l1_addr = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48"
        l2_addr = "0xdcc0f2d8f90fde85b10ac1c8ab57dc0ae946a543"

        bucket = m.TokenSolvencyBucket()
        _, st1 = bucket.insert({"sym": "USDC", "l1": l1_addr, "l2": l2_addr, "dec": 6, "l2_total_supply_raw": 1000, "deposits_raw": 500})
        _, st2 = bucket.insert({"sym": "USDT", "l1": l1_addr, "l2": l2_addr, "dec": 6, "l2_total_supply_raw": 1000, "deposits_raw": 500})
        self.assertEqual(st1, "INSERTED")
        self.assertEqual(st2, m.SolvencyVerdict.AMBIGUOUS_KEY.value)
        self.assertIn((l2_addr, l1_addr), bucket.ambiguous)

        agg, collisions = m.aggregate_solvency_by_l1(bucket)
        self.assertEqual(len(agg), 1)
        self.assertEqual(agg[0]["verdict"], m.SolvencyVerdict.AMBIGUOUS_KEY.value)
        self.assertEqual(agg[0]["severity"], "INFO")
        self.assertFalse(agg[0]["bounty_eligible"])

        lines = m.format_key_collisions(collisions)
        self.assertEqual(
            lines,
            [f"[KEY COLLISIONS] {l2_addr} -> 2 tokens (resolved as ambiguous, aggregated by L1)"],
        )

    def test_missing_l1_addr_records_unresolved_and_skips_slot_read(self):
        """Missing l1_addr records state UNRESOLVED and NEVER attempts a storage slot RPC read."""
        m = self.mod
        bucket = m.TokenSolvencyBucket()
        key, status = bucket.insert({
            "sym": "ORPHAN",
            "l1": None,
            "l2": "0x3333333333333333333333333333333333333333",
            "dec": 18,
        })
        self.assertIsNone(key)
        self.assertEqual(status, m.SolvencyVerdict.UNRESOLVED.value)
        self.assertEqual(len(bucket.unresolved_entries), 1)
        self.assertEqual(len(bucket.entries), 0)

        fake_rpc = FakeRpcClient()
        probe = m.resolve_deposits_slot_both_orders(
            l1_client=fake_rpc,
            l1_sb="0x34c0bd5877a5ee7099d0f5688d65f4bb9158bde2",
            l1_tok=None,
            l2_tok="0x3333333333333333333333333333333333333333",
            base_slot=2,
            deposits_call_val=None,
            deposits_call_err="skipped",
            block_tag="latest",
        )
        self.assertEqual(probe["status"], m.SolvencyVerdict.UNRESOLVED.value)
        self.assertIsNone(probe["slot_order_used"])
        self.assertEqual(fake_rpc.calls, [])

    def test_dual_order_slot_derivation_populates_slot_order_used(self):
        """Explicitly derives & probes BOTH L1_TO_L2 and L2_TO_L1 orders; echoes slots when unresolved."""
        m = self.mod
        l1_sb = "0x34c0bd5877a5ee7099d0f5688d65f4bb9158bde2"
        l1_tok = "0x5e8422345238f34275888049021821e8e08caa1f"
        l2_tok = "0xfc00000000000000000000000000000000000006"
        slots = m.derive_both_deposits_slots(l1_tok, l2_tok, 2)
        self.assertNotEqual(slots["L1_TO_L2"], slots["L2_TO_L1"])
        self.assertNotEqual(slots["SINGLE_L1_TO_L2"], slots["SINGLE_L2_TO_L1"])

        # Case 1: Only L2_TO_L1 slot holds non-zero value -> slot_order_used == "L2_TO_L1"
        rpc_rev = FakeRpcClient(slot_map={slots["L2_TO_L1"]: 777_000})
        res_rev = m.resolve_deposits_slot_both_orders(
            l1_client=rpc_rev, l1_sb=l1_sb, l1_tok=l1_tok, l2_tok=l2_tok,
            base_slot=2, deposits_call_val=777_000, deposits_call_err=None, block_tag="latest",
        )
        self.assertEqual(res_rev["status"], "RESOLVED")
        self.assertEqual(res_rev["slot_order_used"], "L2_TO_L1")
        self.assertEqual(res_rev["storage_raw"], 777_000)

        # Case 2: Only L1_TO_L2 slot holds non-zero value -> slot_order_used == "L1_TO_L2"
        rpc_fwd = FakeRpcClient(slot_map={slots["L1_TO_L2"]: 999_000})
        res_fwd = m.resolve_deposits_slot_both_orders(
            l1_client=rpc_fwd, l1_sb=l1_sb, l1_tok=l1_tok, l2_tok=l2_tok,
            base_slot=2, deposits_call_val=None, deposits_call_err="eth_call reverted", block_tag="latest",
        )
        self.assertEqual(res_fwd["status"], "RESOLVED")
        self.assertEqual(res_fwd["slot_order_used"], "L1_TO_L2")
        self.assertEqual(res_fwd["storage_raw"], 999_000)

        # Case 3: Neither yields a non-zero value and deposits() is None -> UNRESOLVED with computed slots echoed
        rpc_empty = FakeRpcClient(slot_map={})
        res_empty = m.resolve_deposits_slot_both_orders(
            l1_client=rpc_empty, l1_sb=l1_sb, l1_tok=l1_tok, l2_tok=l2_tok,
            base_slot=2, deposits_call_val=None, deposits_call_err="rpc timeout", block_tag="latest",
        )
        self.assertEqual(res_empty["status"], m.SolvencyVerdict.UNRESOLVED.value)
        self.assertIsNone(res_empty["slot_order_used"])
        self.assertIn(slots["L1_TO_L2"], res_empty["reason"])
        self.assertIn(slots["L2_TO_L1"], res_empty["reason"])

    def test_main_prints_collision_summary_and_exits_nonzero(self):
        """CLI main() prints [KEY COLLISIONS] line and exits non-zero when any collision exists."""
        m = self.mod
        l1_shared = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48"
        fake_report = {
            "schema": "fraxtal_deep_audit_v3",
            "generated_at_utc": "2026-12-21T00:00:00Z",
            "chain_id": 252,
            "chain_name": "Fraxtal",
            "l1_block": 12345678,
            "l1_timestamp": 1700000000,
            "l2_block": 999999,
            "duration_sec": 0.1,
            "no_cheat_core": True,
            "sim_enabled": False,
            "bounty_gate": {"submission_verdict": "DO_NOT_SUBMIT", "bounty_candidate_count": 0, "rationale": "none"},
            "l1_core": {
                "l1_standard_bridge": {
                    "address": "0x34c0bd5877a5ee7099d0f5688d65f4bb9158bde2",
                    "version": "2.1.0", "paused": False,
                    "deposits_base_slot": 2, "deposits_key_order": "L1_TO_L2",
                },
                "portal": {"address": "0x0000000000000000000000000000000000000001", "version": "3.0.0", "paused": False, "eth_balance_fmt": "0", "bytecode_fingerprint": {"guard_model": "modern"}},
                "system_config": {"is_custom_gas_token": False, "gas_paying_token_symbol": "ETH", "gas_paying_token": None, "portal_gas_token_balance_fmt": "0"},
            },
            "portal_gas_accounting": None,
            "vault_deficit_triage": [],
            "escape_hatch": {"architecture": "standard"},
            "l1_governance": {},
            "implementation_checks": [],
            "l2_predeploys": [],
            "fc00_predeploy_scan": [],
            "token_audits": [],
            "solvency_by_l1": [],
            "key_collisions": [{"address": l1_shared, "token_count": 2, "symbols": ["USDC.a", "USDC.b"], "kind": "SHARED_L1_TOKEN"}],
            "sim_matrix": [],
            "findings": [],
            "cast_commands": [],
        }

        with tempfile.TemporaryDirectory() as out_dir:
            buf = io.StringIO()
            with mock.patch.object(m, "run_fraxtal_deep_audit", return_value=fake_report), \
                 mock.patch.object(sys, "argv", ["fraxtal_deep_audit.py", "--out", out_dir]), \
                 contextlib.redirect_stdout(buf):
                with self.assertRaises(SystemExit) as cm:
                    m.main()
            self.assertNotEqual(cm.exception.code, 0)
            stdout_text = buf.getvalue()
            self.assertIn(
                f"[KEY COLLISIONS] {l1_shared} -> 2 tokens (resolved as ambiguous, aggregated by L1)",
                stdout_text,
            )

    def test_fix1_remote_token_only_pairing_and_self_backed(self):
        """FIX 1: Pair strictly by remoteToken(); never by symbol. Empty/reverted -> SELF_BACKED; shared L1 -> AMBIGUOUS_PAIR."""
        m = self.mod
        wfrax_l2 = "0xfc00000000000000000000000000000000000002"
        frxusd_l1 = "0xcacd6fd266af91b8aed52accc382b4e165586e29"
        frxusd_l2 = "0xfc00000000000000000000000000000000000001"
        dup_l2 = "0x4444444444444444444444444444444444444444"

        # 1) WFRAX: remoteToken() empty / 0x0 -> SELF_BACKED, paired to nothing, zero L1 slot findings
        wfrax_rec = m.pair_l2_token_by_remote_token(
            l2_addr=wfrax_l2,
            remote_token_result=None,
            display_sym="WFRAX",
            dec=18,
            extra={"l2_total_supply_raw": 50_000_000 * 10**18},
        )
        self.assertEqual(wfrax_rec["pair_status"], m.PairStatus.SELF_BACKED.value)
        self.assertIsNone(wfrax_rec["l1"])
        self.assertTrue(wfrax_rec["is_self_backed"])

        wfrax_zero = m.pair_l2_token_by_remote_token(
            l2_addr=wfrax_l2,
            remote_token_result=m.ZERO_ADDR,
            display_sym="WFRAX",
        )
        self.assertEqual(wfrax_zero["pair_status"], m.PairStatus.SELF_BACKED.value)
        self.assertIsNone(wfrax_zero["l1"])

        # 2) Symbol is strictly display-only: even with legacy display_sym="FRAX", pairs ONLY to live remoteToken (frxUSD)
        frx_rec = m.pair_l2_token_by_remote_token(
            l2_addr=frxusd_l2,
            remote_token_result=frxusd_l1,
            display_sym="FRAX",
            dec=18,
            extra={
                "l2_total_supply_raw": 100 * 10**18,
                "deposits_raw": 100 * 10**18,
                "storage_raw": 100 * 10**18,
                "slot_order_used": "L1_TO_L2",
            },
        )
        self.assertEqual(frx_rec["l1"], frxusd_l1)
        self.assertEqual(frx_rec["pair_status"], m.PairStatus.PAIRED.value)
        self.assertEqual(frx_rec["sym"], "FRAX")

        # 3) Two L2 tokens sharing one remoteToken -> keep both, AMBIGUOUS_PAIR, supplies summed (never subtracted)
        dup_rec = m.pair_l2_token_by_remote_token(
            l2_addr=dup_l2,
            remote_token_result=frxusd_l1,
            display_sym="frxUSD.alt",
            dec=18,
            extra={
                "l2_total_supply_raw": 50 * 10**18,
                "deposits_raw": 50 * 10**18,
                "storage_raw": 50 * 10**18,
                "slot_order_used": "L1_TO_L2",
            },
        )

        bucket = m.TokenSolvencyBucket()
        k_sb, st_sb = bucket.insert(wfrax_rec)
        self.assertIsNone(k_sb)
        self.assertEqual(st_sb, m.PairStatus.SELF_BACKED.value)
        self.assertEqual(len(bucket.self_backed_entries), 1)

        bucket.insert(frx_rec)
        bucket.insert(dup_rec)
        agg, collisions = m.aggregate_solvency_by_l1(bucket)
        # 1 paired L1 row (frxUSD with 2 L2 tokens) + 1 SELF_BACKED row (WFRAX paired to nothing)
        self.assertEqual(len(agg), 2)
        paired_rows = [r for r in agg if r["l1_token"] == frxusd_l1]
        self_backed_rows = [r for r in agg if r["pair_status"] == m.PairStatus.SELF_BACKED.value]
        self.assertEqual(len(paired_rows), 1)
        self.assertEqual(len(self_backed_rows), 1)
        self.assertIsNone(self_backed_rows[0]["l1_token"])
        self.assertEqual(self_backed_rows[0]["verdict"], m.SolvencyVerdict.SELF_BACKED.value)
        self.assertEqual(self_backed_rows[0]["severity"], "INFO")
        self.assertFalse(self_backed_rows[0]["bounty_eligible"])

        row = paired_rows[0]
        self.assertEqual(row["pair_status"], m.PairStatus.AMBIGUOUS_PAIR.value)
        self.assertEqual(row["total_l2_supply_raw"], 150 * 10**18)
        self.assertEqual(row["total_l1_deposits_raw"], 150 * 10**18)
        self.assertEqual(len(collisions), 1)

        findings = m.build_solvency_findings(agg, [wfrax_rec])
        ambig = [f for f in findings if f["rule_id"] == "AMBIGUOUS_PAIR"]
        self.assertEqual(len(ambig), 1)
        self.assertEqual(ambig[0]["severity"], "INFO")
        self.assertFalse(ambig[0]["bounty_eligible"])
        # SELF_BACKED WFRAX emits zero L1 slot findings
        self.assertEqual([f for f in findings if f["rule_id"].startswith("L1_SLOT")], [])

    def test_fix2_mint_path_gate_classification_and_sfrxusd_probe(self):
        """FIX 2: Mint-Path Gate classifies UNPRIVILEGED_MINT, UNBACKED_SUPPLY, YIELD_DRIFT (sfrxUSD), and UNRESOLVED."""
        m = self.mod
        canon_bridge = m.EXPECTED_L2_BRIDGE

        # Case A: l2Bridge == 0x0 -> UNPRIVILEGED_MINT, CRITICAL
        g_zero = m.classify_mint_path_gate(
            {
                "l2_bridge": None,
                "l2_bridge_is_zero": True,
                "l2_bridge_matches_expected": False,
                "mint_eoa_status": "REVERT",
                "has_yield_mechanism": False,
            },
            total_l2_supply=100 * 10**18,
            total_l1_escrow=100 * 10**18,
        )
        self.assertEqual(g_zero["classification"], m.MintPathClass.UNPRIVILEGED_MINT.value)
        self.assertEqual(g_zero["severity"], "CRITICAL")
        self.assertTrue(g_zero["bounty_eligible"])

        # Case B: mint(dead, 1e18) from EOA succeeds -> UNPRIVILEGED_MINT, CRITICAL
        g_eoa = m.classify_mint_path_gate(
            {
                "l2_bridge": canon_bridge,
                "l2_bridge_is_zero": False,
                "l2_bridge_matches_expected": True,
                "mint_eoa_status": "SUCCESS",
                "mint_eoa_detail": "0x",
                "has_yield_mechanism": True,
            },
            total_l2_supply=100 * 10**18,
            total_l1_escrow=100 * 10**18,
        )
        self.assertEqual(g_eoa["classification"], m.MintPathClass.UNPRIVILEGED_MINT.value)
        self.assertEqual(g_eoa["severity"], "CRITICAL")
        self.assertTrue(g_eoa["bounty_eligible"])

        # Case C: l2Bridge canonical + NO yield + escrow < supply -> UNBACKED_SUPPLY, CRITICAL
        g_unbacked = m.classify_mint_path_gate(
            {
                "l2_bridge": canon_bridge,
                "l2_bridge_is_zero": False,
                "l2_bridge_matches_expected": True,
                "mint_eoa_status": "REVERT",
                "has_yield_mechanism": False,
            },
            total_l2_supply=1_000_000 * 10**18,
            total_l1_escrow=500_000 * 10**18,
        )
        self.assertEqual(g_unbacked["classification"], m.MintPathClass.UNBACKED_SUPPLY.value)
        self.assertEqual(g_unbacked["severity"], "CRITICAL")
        self.assertTrue(g_unbacked["bounty_eligible"])

        # Case D: Yield-bearing (sfrxUSD 0xfc00..0008: 24.43M supply vs 286k escrow) -> YIELD_DRIFT, INFO
        sfrxusd_l2 = "0xfc00000000000000000000000000000000000008"
        sfrxusd_l1 = "0xcf62f905562626cfcdd2261162a51fd02fc9c5b6"
        minter_contract = "0x9999999999999999999999999999999999999999"
        mint_tx = "0x" + "ab" * 32

        class FakeL2Rpc:
            def call(self, method, params):
                if method == "eth_getLogs":
                    flt = params[0] if params else {}
                    fb = int(flt.get("fromBlock", "0x0"), 16)
                    tb = int(flt.get("toBlock", "0x0"), 16)
                    if fb <= 95_000 <= tb:
                        return {
                            "result": [
                                {
                                    "topics": [
                                        m.TOPIC_ERC20_TRANSFER,
                                        "0x" + "0" * 64,
                                        "0x" + m.pad32_addr("0x5555555555555555555555555555555555555555"),
                                    ],
                                    "data": "0x" + m.pad32_uint(24_000_000 * 10**18),
                                    "transactionHash": mint_tx,
                                }
                            ]
                        }
                    return {"result": []}
                return {"result": None}

            def batch(self, calls):
                out = []
                for method, params in calls:
                    if method == "eth_call":
                        data = str(params[0].get("data", "")).lower()
                        if data == "0x" + m.SEL["l2Bridge"]:
                            out.append({"result": "0x" + m.pad32_addr(canon_bridge)})
                        elif data.startswith("0x" + m.SEL["mint"]):
                            out.append({"error": {"code": 3, "message": "execution reverted: only bridge"}})
                        elif data == "0x" + m.SEL["totalAssets"]:
                            out.append({"result": "0x" + m.pad32_uint(26_000_000 * 10**18)})
                        elif data.startswith("0x" + m.SEL["convertToAssets"]):
                            out.append({"result": "0x" + m.pad32_uint(1_075_000_000_000_000_000)})
                        else:
                            out.append({"error": {"code": 3, "message": "execution reverted"}})
                    elif method == "eth_getTransactionByHash":
                        out.append({"result": {"from": "0x8888888888888888888888888888888888888888", "to": minter_contract}})
                    else:
                        out.append({"result": None})
                return out

        probe = m.probe_l2_mint_path(
            l2_client=FakeL2Rpc(),
            l2_tok=sfrxusd_l2,
            l2_block=100_000,
            subject="0x1234567890123456789012345678901234567890",
            log_lookback=50_000,
            dec=18,
        )
        self.assertTrue(probe["l2_bridge_matches_expected"])
        self.assertEqual(probe["mint_eoa_status"], "REVERT")
        self.assertTrue(probe["has_yield_mechanism"])
        self.assertEqual(probe["mint_log_count"], 1)
        self.assertTrue(len(probe["minter_callers"]) == 1)

        bucket = m.TokenSolvencyBucket()
        bucket.insert(
            m.pair_l2_token_by_remote_token(
                l2_addr=sfrxusd_l2,
                remote_token_result=sfrxusd_l1,
                display_sym="sfrxUSD",
                dec=18,
                extra={
                    "l2_total_supply_raw": 24_431_022 * 10**18,
                    "deposits_raw": 286_287 * 10**18,
                    "storage_raw": 286_287 * 10**18,
                    "slot_order_used": "L1_TO_L2",
                    "mint_path_probe": probe,
                },
            )
        )
        agg, _ = m.aggregate_solvency_by_l1(bucket)
        self.assertEqual(len(agg), 1)
        self.assertEqual(agg[0]["mint_path_gate"]["classification"], m.MintPathClass.YIELD_DRIFT.value)
        self.assertEqual(agg[0]["severity"], "INFO")
        self.assertFalse(agg[0]["bounty_eligible"])

        findings = m.build_solvency_findings(agg, [])
        yd = [f for f in findings if f["rule_id"] == "MINT_GATE_YIELD_DRIFT"]
        self.assertEqual(len(yd), 1)
        self.assertEqual(yd[0]["severity"], "INFO")
        self.assertFalse(yd[0]["bounty_eligible"])

        # Case E: Non-standard bridge + mint reverts + no yield -> UNRESOLVED, INFO
        g_unres = m.classify_mint_path_gate(
            {
                "l2_bridge": "0x7777777777777777777777777777777777777777",
                "l2_bridge_is_zero": False,
                "l2_bridge_matches_expected": False,
                "mint_eoa_status": "REVERT",
                "has_yield_mechanism": False,
            },
            total_l2_supply=1_000_000 * 10**18,
            total_l1_escrow=100_000 * 10**18,
        )
        self.assertEqual(g_unres["classification"], m.MintPathClass.UNRESOLVED.value)
        self.assertEqual(g_unres["severity"], "INFO")
        self.assertFalse(g_unres["bounty_eligible"])

    def test_fix3_fxs_portal_deficit_custodian_and_total_supply_checks(self):
        """FIX 3: Enumerates custodians, checks allowance/authorizedPortals/FXS.totalSupply(), never suppresses shortfall."""
        m = self.mod
        portal = "0x36cb6fc53808d0f21f99a3a82c9493f24903e272"
        lockbox = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        l1_sb = "0x34c0bd5877a5ee7099d0f5688d65f4bb9158bde2"
        fxs_l1 = "0x3432b6a60d23ca0dfca7761b7ab56459d9c964d0"
        amo_vault = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
        p_int_bal = 107_033_751 * 10**18
        p_cgt_bal = 56_028_322 * 10**18

        def make_fake_l1(total_supply_raw, lockbox_bal_raw, lockbox_auth, amo_bal_raw, amo_allow_raw):
            class FakeL1Rpc:
                def call(self, method, params):
                    if method == "eth_getLogs":
                        return {
                            "result": [
                                {
                                    "topics": [
                                        m.TOPIC_ERC20_TRANSFER,
                                        "0x" + m.pad32_addr(portal),
                                        "0x" + m.pad32_addr(amo_vault),
                                    ],
                                    "data": "0x" + m.pad32_uint(amo_bal_raw),
                                }
                            ]
                        }
                    if method == "eth_getCode":
                        return {"result": "0x60006000"}
                    return {"result": "0x" + "0" * 64}

                def batch(self, calls):
                    out = []
                    for method, params in calls:
                        if method == "eth_call":
                            to_a = str(params[0].get("to", "")).lower()
                            data = str(params[0].get("data", "")).lower()
                            if to_a == fxs_l1 and data == "0x" + m.SEL["totalSupply"]:
                                out.append({"result": "0x" + m.pad32_uint(total_supply_raw)})
                            elif to_a == lockbox and data.startswith("0x" + m.SEL["authorizedPortals"]):
                                out.append({"result": "0x" + m.pad32_uint(1 if lockbox_auth else 0)})
                            elif to_a == fxs_l1 and data.startswith("0x" + m.SEL["balanceOf"]):
                                holder = "0x" + data[-40:]
                                if holder == lockbox:
                                    out.append({"result": "0x" + m.pad32_uint(lockbox_bal_raw)})
                                elif holder == amo_vault:
                                    out.append({"result": "0x" + m.pad32_uint(amo_bal_raw)})
                                else:
                                    out.append({"result": "0x" + m.pad32_uint(0)})
                            elif to_a == fxs_l1 and data.startswith("0x" + m.SEL["allowance"]):
                                owner_h = "0x" + data[10 + 24 : 10 + 64]
                                if owner_h == amo_vault:
                                    out.append({"result": "0x" + m.pad32_uint(amo_allow_raw)})
                                else:
                                    out.append({"result": "0x" + m.pad32_uint(0)})
                            else:
                                out.append({"error": {"code": 3, "message": "execution reverted"}})
                        elif method == "eth_getBalance":
                            # Even with 1 ETH on Portal, must NOT silently suppress FXS shortfall!
                            out.append({"result": hex(10**18)})
                        elif method == "eth_getCode":
                            out.append({"result": "0x60006000"})
                        else:
                            out.append({"result": "0x" + "0" * 64})
                    return out

            return FakeL1Rpc()

        # Scenario 1: portal.balance() (107M) > FXS.totalSupply() (99.9M) -> ACCOUNTING_EXCEEDS_L1_TOTAL_SUPPLY
        res_exceeds = m.audit_portal_gas_token_accounting(
            l1=make_fake_l1(99_900_000 * 10**18, 0, True, 10_000_000 * 10**18, 0),
            portal=portal, portal_impl=None, portal_code="0x", eth_lockbox=lockbox,
            l1_sb=l1_sb, gas_paying_token=fxs_l1, gpt_sym="FXS", gpt_dec=18,
            p_int_bal=p_int_bal, p_cgt_bal=p_cgt_bal, btag="latest", l1_block=21_000_000, log_lookback=50_000,
        )
        self.assertTrue(res_exceeds["portal_balance_exceeds_l1_total_supply"])
        self.assertEqual(res_exceeds["accounting_status"], "ACCOUNTING_EXCEEDS_L1_TOTAL_SUPPLY")
        self.assertEqual(res_exceeds["immediately_withdrawable_raw"], p_cgt_bal)
        self.assertEqual(res_exceeds["withdrawable_shortfall_raw"], p_int_bal - p_cgt_bal)

        # Scenario 2: Real unapproved deficit (FXS totalSupply=200M, Lockbox=0, AMO=5M with allowance=0, Portal has 1 ETH)
        # Must report PORTAL_WITHDRAWAL_REVERT_RISK_DEFICIT (NO silent suppression!)
        res_deficit = m.audit_portal_gas_token_accounting(
            l1=make_fake_l1(200_000_000 * 10**18, 0, True, 5_000_000 * 10**18, 0),
            portal=portal, portal_impl=None, portal_code="0x", eth_lockbox=lockbox,
            l1_sb=l1_sb, gas_paying_token=fxs_l1, gpt_sym="FXS", gpt_dec=18,
            p_int_bal=p_int_bal, p_cgt_bal=p_cgt_bal, btag="latest", l1_block=21_000_000, log_lookback=50_000,
        )
        self.assertFalse(res_deficit["portal_balance_exceeds_l1_total_supply"])
        self.assertEqual(res_deficit["accounting_status"], "PORTAL_WITHDRAWAL_REVERT_RISK_DEFICIT")
        self.assertEqual(res_deficit["immediately_withdrawable_raw"], p_cgt_bal)
        self.assertEqual(res_deficit["withdrawable_shortfall_raw"], p_int_bal - p_cgt_bal)
        self.assertTrue(any(h["address"] == amo_vault for h in res_deficit["linked_holders"]))

        # Scenario 3: Authorized Lockbox holds 52M FXS -> 56M + 52M = 108M >= 107M -> SOLVENT_DIRECT_OR_LOCKBOX
        res_solvent = m.audit_portal_gas_token_accounting(
            l1=make_fake_l1(200_000_000 * 10**18, 52_000_000 * 10**18, True, 0, 0),
            portal=portal, portal_impl=None, portal_code="0x", eth_lockbox=lockbox,
            l1_sb=l1_sb, gas_paying_token=fxs_l1, gpt_sym="FXS", gpt_dec=18,
            p_int_bal=p_int_bal, p_cgt_bal=p_cgt_bal, btag="latest", l1_block=21_000_000, log_lookback=50_000,
        )
        self.assertEqual(res_solvent["accounting_status"], "SOLVENT_DIRECT_OR_LOCKBOX")
        self.assertEqual(res_solvent["immediately_withdrawable_raw"], p_cgt_bal + 52_000_000 * 10**18)
        self.assertEqual(res_solvent["withdrawable_shortfall_raw"], 0)

    def test_anti_canonical_exclusion_and_disjoint_generation(self):
        """Anti-Canonical Fuzzer strictly excludes ALL normal/canonical pairs & enforces 3/3 disjointness."""
        m = self.mod
        l1_sb = "0x34c0bd5877a5ee7099d0f5688d65f4bb9158bde2"
        l1_cdm = "0x126bcc31bc076b3d515f60f8a2af7cee00594730"
        portal = "0x36cb6fc53808d0f21f99a3a82c9493f24903e272"
        frxusd_l1 = "0xcacd6fd266af91b8aed52accc382b4e165586e29"
        frxusd_l2 = "0xfc00000000000000000000000000000000000001"
        frxeth_l1 = "0x5e8422345238f34275888049021821e8e08caa1f"
        frxeth_l2 = "0xfc00000000000000000000000000000000000006"
        wfrax_l2 = "0xfc00000000000000000000000000000000000002"

        l1_core = {
            "l1_standard_bridge": {"address": l1_sb, "impl": "0x1111111111111111111111111111111111111112"},
            "l1_cross_domain_messenger": {"address": l1_cdm},
            "portal": {"address": portal},
            "system_config": {"address": "0x2222222222222222222222222222222222222223", "gas_paying_token": "0x3432b6a60d23ca0dfca7761b7ab56459d9c964d0"},
            "superchain_config": {"address": "0x3333333333333333333333333333333333333334"},
            "eth_lockbox": {"address": "0x4444444444444444444444444444444444444445"},
        }
        token_audits = [
            {"sym": "frxUSD", "l1": frxusd_l1, "l2": frxusd_l2, "pair_status": "PAIRED"},
            {"sym": "frxETH", "l1": frxeth_l1, "l2": frxeth_l2, "pair_status": "PAIRED"},
            {"sym": "WFRAX", "l1": None, "l2": wfrax_l2, "pair_status": "SELF_BACKED"},
        ]
        exclusions = m.build_canonical_exclusion_set(token_audits, l1_core, [])

        # 1) Canonical (L1, L2) pair on L1 MUST be excluded
        excl, _, why = m.is_canonical_or_normal(
            {
                "layer": "L1", "target": l1_sb, "target_domain": "BRIDGE_L1",
                "selector_name": "finalizeERC20Withdrawal", "selector_domain": "BRIDGE_L1",
                "caller": "0x9999999999999999999999999999999999999999", "caller_class": "RANDOM_UNPRIVILEGED_EOA",
                "arg_mutation": "ONE_WEI", "token_pair_used": (frxusd_l1, frxusd_l2), "amount_used": 1, "value_wei": 0,
            },
            exclusions, min_disjoint_axes=2,
        )
        self.assertTrue(excl)
        self.assertEqual(why, "canonical_l1_l2_token_pair_excluded")

        # 2) Expected native caller (L1_CDM -> L1_SB) MUST be excluded
        excl_caller, _, why_caller = m.is_canonical_or_normal(
            {
                "layer": "L1", "target": l1_sb, "target_domain": "BRIDGE_L1",
                "selector_name": "uniswapV3SwapCallback", "selector_domain": "DEFI_CALLBACK",
                "caller": l1_cdm, "caller_class": "CROSS_DOMAIN_SIBLING",
                "arg_mutation": "EXTREME", "token_pair_used": None, "amount_used": 1, "value_wei": 0,
            },
            exclusions, min_disjoint_axes=2,
        )
        self.assertTrue(excl_caller)
        self.assertEqual(why_caller, "expected_native_caller_excluded")

        # 3) Spec-permissionless L2MP.burn & WFRAX empty deposit MUST be excluded
        excl_wfrax, _, _ = m.is_canonical_or_normal(
            {
                "layer": "L2", "target": wfrax_l2, "target_domain": "TOKEN_MINT_BURN",
                "selector_name": "RAW_EMPTY_WITH_VALUE", "selector_domain": "RAW_FALLBACK",
                "caller": m.DEAD_ADDR, "caller_class": "DEAD_ADDR",
                "arg_mutation": "EMPTY_CALLDATA_WITH_VALUE", "token_pair_used": None, "amount_used": 1, "value_wei": 1,
            },
            exclusions, min_disjoint_axes=2,
        )
        self.assertTrue(excl_wfrax)

        # 4) Generate 500 trials with strict 3/3 disjointness -> 100% unique, 100% disjoint, zero canonical pairs, deterministic
        targets = m.build_disjoint_target_pool(l1_core, token_audits, [], [], None, skip_l2=False)
        trials_a, excl_cnt = m.generate_disjoint_random_trials(
            targets, exclusions, l1_core, token_audits, num_trials=500, seed=4242, min_disjoint_axes=3,
        )
        trials_b, _ = m.generate_disjoint_random_trials(
            targets, exclusions, l1_core, token_audits, num_trials=500, seed=4242, min_disjoint_axes=3,
        )
        self.assertEqual(len(trials_a), 500)
        self.assertGreater(excl_cnt, 0)
        self.assertEqual([t["calldata"] for t in trials_a[:20]], [t["calldata"] for t in trials_b[:20]])
        for tr in trials_a:
            self.assertEqual(tr["disjoint_axes"], 3)
            self.assertNotEqual(tr["target_domain"], tr["selector_domain"])
            if tr["token_pair_used"]:
                p = (tr["token_pair_used"][0].lower(), tr["token_pair_used"][1].lower())
                if tr["layer"] == "L1":
                    self.assertNotIn(p, exclusions["canonical_l1_l2"])
                else:
                    self.assertNotIn(p, exclusions["canonical_l2_l1"])

    def test_anti_canonical_fuzzer_needle_in_haystack_and_sentinel_triage(self):
        """Out of hundreds of reverts, isolates 1 genuine HIGH_SIGNAL non-revert, filters catch-all fallback, and logs EVM Panic(0x11)."""
        m = self.mod
        l1_sb = "0x34c0bd5877a5ee7099d0f5688d65f4bb9158bde2"
        portal = "0x36cb6fc53808d0f21f99a3a82c9493f24903e272"
        lockbox = "0x4444444444444444444444444444444444444445"
        frxusd_l1 = "0xcacd6fd266af91b8aed52accc382b4e165586e29"
        frxusd_l2 = "0xfc00000000000000000000000000000000000001"

        l1_core = {
            "l1_standard_bridge": {"address": l1_sb},
            "l1_cross_domain_messenger": {"address": "0x126bcc31bc076b3d515f60f8a2af7cee00594730"},
            "portal": {"address": portal},
            "system_config": {"address": "0x2222222222222222222222222222222222222223"},
            "superchain_config": {"address": "0x3333333333333333333333333333333333333334"},
            "eth_lockbox": {"address": lockbox},
        }
        token_audits = [{"sym": "frxUSD", "l1": frxusd_l1, "l2": frxusd_l2, "pair_status": "PAIRED"}]

        # Pre-compute the exact deterministic trial list so we can plant 3 exact outcomes:
        #   - trial index 7  -> genuine HIGH_SIGNAL_NON_REVERT (sentinel 0xfa11bacc reverts!)
        #   - trial index 19 -> FALLBACK_CATCHALL (sentinel 0xfa11bacc ALSO returns 0x!)
        #   - trial index 31 -> EVM Panic(0x11) ARITHMETIC_OVERFLOW_UNDERFLOW
        exclusions = m.build_canonical_exclusion_set(token_audits, l1_core, [])
        targets = m.build_disjoint_target_pool(l1_core, token_audits, [], [], None, skip_l2=True)
        preview, _ = m.generate_disjoint_random_trials(targets, exclusions, l1_core, token_audits, num_trials=200, seed=9001, min_disjoint_axes=3)
        needle = preview[7]
        catchall = preview[19]
        panic_tr = preview[31]

        class FakeFuzzRpc:
            def call_raw(self, method, params):
                if method == "eth_simulateV1":
                    return {"result": [{"calls": [{"status": "0x1", "gasUsed": "0x12345", "logs": [{"topics": ["0xabc"]}]}]}]}
                return {"error": {"code": 3, "message": "execution reverted"}}

            def batch(self, calls):
                out = []
                for method, params in calls:
                    if method == "eth_call":
                        co = params[0]
                        to_a = str(co.get("to", "")).lower()
                        fr_a = str(co.get("from", "")).lower()
                        cd = str(co.get("data", "")).lower()
                        # Sentinel check
                        if cd.startswith("0xfa11bacc"):
                            if to_a == catchall["target"] and fr_a == catchall["caller"]:
                                out.append({"result": "0x"})  # Catch-all fallback succeeds identically!
                            else:
                                out.append({"error": {"code": 3, "message": "execution reverted"}})
                        elif to_a == needle["target"] and fr_a == needle["caller"] and cd == needle["calldata"].lower():
                            out.append({"result": "0x" + "0" * 63 + "1"})
                        elif to_a == catchall["target"] and fr_a == catchall["caller"] and cd == catchall["calldata"].lower():
                            out.append({"result": "0x"})
                        elif to_a == panic_tr["target"] and fr_a == panic_tr["caller"] and cd == panic_tr["calldata"].lower():
                            out.append({"error": {"code": 3, "message": "execution reverted", "data": "0x4e487b71" + f"{0x11:064x}"}})
                        else:
                            out.append({"error": {"code": 3, "message": "execution reverted: unauthorized"}})
                    else:
                        out.append({"result": "0x"})
                return out

        rep = m.run_anti_canonical_disjoint_fuzzer(
            l1=FakeFuzzRpc(), l2=None, btag="latest",
            l1_core=l1_core, token_audits=token_audits, fc00_scan=[], impl_checks=[],
            portal_gas_accounting=None, num_trials=200, seed=9001, min_disjoint_axes=3,
        )
        self.assertEqual(rep["trials_executed"], 200)
        self.assertEqual(rep["reverted_count"], 198)
        self.assertEqual(rep["high_signal_non_revert_count"], 1)
        self.assertEqual(rep["fallback_catchall_count"], 1)
        self.assertEqual(rep["evm_panic_count"], 1)

        hs = rep["high_signal_survivors"][0]
        self.assertEqual(hs["target"], needle["target"])
        self.assertEqual(hs["selector_name"], needle["selector_name"])
        self.assertTrue(hs["sentinel_reverted"])
        self.assertEqual(hs["sim_logs_count"], 1)
        self.assertEqual(hs["sim_event_observed"], "OBSERVED")
        self.assertEqual(hs["persistent_state_change"], "UNKNOWN")
        self.assertEqual(hs["security_impact"], "UNKNOWN")
        self.assertEqual(hs["vulnerability_status"], "UNKNOWN")
        self.assertEqual(hs["severity"], "UNKNOWN")
        self.assertEqual(rep["confirmed_vulnerability_count"], 0)
        self.assertEqual(rep["sim_event_observed_count"], 1)
        self.assertEqual(rep["unknown_vulnerability_count"], 1)

        pv = rep["panic_survivors"][0]
        self.assertEqual(pv["panic_code"], "0x11")
        self.assertEqual(pv["panic_name"], "ARITHMETIC_OVERFLOW_UNDERFLOW")

    def test_drpc_live_l2_derivation_and_multicall3_abi_codec(self):
        """Derives lb.drpc.live/fraxtal/<TOKEN> from ethereum URL and round-trips Multicall3.aggregate3 ABI."""
        m = self.mod
        derived = m.derive_fraxtal_l2_rpcs("https://lb.drpc.live/ethereum/DUMMY_TOKEN_ONLY", None)
        self.assertIn("https://lb.drpc.live/fraxtal/DUMMY_TOKEN_ONLY", derived)
        self.assertEqual(derived[0], "https://lb.drpc.live/fraxtal/DUMMY_TOKEN_ONLY")

        # Encode 3 calls for Multicall3.aggregate3
        calls = [
            ("0x1111111111111111111111111111111111111111", "0x12345678"),
            ("0x2222222222222222222222222222222222222222", "0x"),
            ("0x3333333333333333333333333333333333333333", "0xdeadbeef" + "00" * 32),
        ]
        encoded = m.encode_multicall3_aggregate3(calls)
        self.assertTrue(encoded.startswith("0x82ad56cb"))
        self.assertEqual((len(encoded) - 2) % 2, 0)
        # Ensure every non-empty selector in ANTI_CANONICAL_SELECTORS is an exact 8-hex-char selector
        for spec in m.ANTI_CANONICAL_SELECTORS:
            s = spec["selector"]
            if s:
                self.assertEqual(len(s), 8, f"Bad selector length for {spec['name']}: {s}")
                int(s, 16)

        # Build canonical Solidity ABI-encoded Result[] = (bool success, bytes returnData)[]
        def encode_mc3_results(items):
            n = len(items)
            head_size = n * 32
            offsets = []
            bodies = []
            cur = head_size
            for ok, ret_hex in items:
                raw_b = bytes.fromhex(ret_hex[2:]) if ret_hex.startswith("0x") and len(ret_hex) > 2 else b""
                padded_b = raw_b + b"\x00" * ((32 - len(raw_b) % 32) % 32)
                # Tuple: (bool success @0, offset_to_bytes=0x40 @32, length @64, data @96)
                tup = (
                    (1 if ok else 0).to_bytes(32, "big")
                    + (0x40).to_bytes(32, "big")
                    + len(raw_b).to_bytes(32, "big")
                    + padded_b
                )
                offsets.append(cur.to_bytes(32, "big"))
                bodies.append(tup)
                cur += len(tup)
            arr = n.to_bytes(32, "big") + b"".join(offsets) + b"".join(bodies)
            return "0x" + ((0x20).to_bytes(32, "big") + arr).hex()

        panic_hex = "0x4e487b71" + f"{0x11:064x}"
        abi_ret = encode_mc3_results([
            (True, "0x" + "00" * 31 + "01"),
            (False, "0x"),
            (False, panic_hex),
        ])
        dec = m.decode_multicall3_aggregate3_result(abi_ret)
        self.assertIsNotNone(dec)
        self.assertEqual(len(dec), 3)
        self.assertEqual(dec[0], (True, "0x" + "00" * 31 + "01"))
        self.assertEqual(dec[1], (False, "0x"))
        self.assertEqual(dec[2], (False, panic_hex))
        self.assertEqual(m._extract_panic_from_return_hex(dec[2][1]), (0x11, "ARITHMETIC_OVERFLOW_UNDERFLOW"))

    def test_multicall3_halving_and_no_false_critical_promotion(self):
        """Tests: (1) Multicall3 250-call batch halving on gas-cap, (2) sim_logs > 0 NEVER promotes to CRITICAL
        or falsely stops sweeps, and (3) all 4 independent verification axes remain honest."""
        m = self.mod
        l1_sb = "0x34c0bd5877a5ee7099d0f5688d65f4bb9158bde2"
        portal = "0x36cb6fc53808d0f21f99a3a82c9493f24903e272"
        l1_core = {
            "l1_standard_bridge": {"address": l1_sb},
            "l1_cross_domain_messenger": {"address": "0x126bcc31bc076b3d515f60f8a2af7cee00594730"},
            "portal": {"address": portal},
            "system_config": {"address": "0x2222222222222222222222222222222222222223"},
        }
        token_audits = [{
            "sym": "frxUSD",
            "l1": "0xcacd6fd266af91b8aed52accc382b4e165586e29",
            "l2": "0xfc00000000000000000000000000000000000001",
            "pair_status": "PAIRED",
        }]

        def encode_mc3_results(items):
            n = len(items)
            cur = n * 32
            offsets, bodies = [], []
            for ok, ret_hex in items:
                raw_b = bytes.fromhex(ret_hex[2:]) if ret_hex.startswith("0x") and len(ret_hex) > 2 else b""
                padded_b = raw_b + b"\x00" * ((32 - len(raw_b) % 32) % 32)
                tup = (1 if ok else 0).to_bytes(32, "big") + (0x40).to_bytes(32, "big") + len(raw_b).to_bytes(32, "big") + padded_b
                offsets.append(cur.to_bytes(32, "big"))
                bodies.append(tup)
                cur += len(tup)
            return "0x" + ((0x20).to_bytes(32, "big") + n.to_bytes(32, "big") + b"".join(offsets) + b"".join(bodies)).hex()

        class FakeMc3Rpc:
            def __init__(self, emit_logs: bool):
                self.emit_logs = emit_logs
                self.mc3_calls = 0
                self.halved_events = 0

            def call_raw(self, method, params):
                if method == "eth_getCode" and str(params[0]).lower() == m.MULTICALL3_ADDR:
                    return {"result": "0x6080604052"}
                if method == "eth_call" and str(params[0].get("to", "")).lower() == m.MULTICALL3_ADDR:
                    cd = params[0]["data"][10:]
                    arr_len = int(cd[64:128], 16)
                    if arr_len > 150:
                        self.halved_events += 1
                        return {"error": {"code": -32000, "message": "out of gas"}}
                    self.mc3_calls += 1
                    results = []
                    for i in range(arr_len):
                        if i in (2, 7, 13, 21, 34):
                            results.append((True, "0x" + "00" * 31 + "2a"))
                        elif self.mc3_calls == 1 and i == 3:
                            results.append((False, "0x4e487b71" + f"{0x11:064x}"))
                        else:
                            results.append((False, "0x"))
                    return {"result": encode_mc3_results(results)}
                if method == "eth_simulateV1":
                    logs = [{"topics": ["0xddf252ad"]}] if self.emit_logs else []
                    return {"result": [{"calls": [{"status": "0x1", "gasUsed": "0x5555", "logs": logs}]}]}
                return {"error": {"code": 3, "message": "execution reverted"}}

            def batch(self, calls):
                return [{"error": {"code": 3, "message": "execution reverted"}} for _ in calls]

        # Part A: 0-log non-revert hits record sim_event_observed=NONE/UNKNOWN and confirmed_vulnerability_count=0
        fake_no_logs = FakeMc3Rpc(emit_logs=False)
        rep_u = m.run_anti_canonical_disjoint_fuzzer(
            l1=fake_no_logs, l2=None, btag="latest",
            l1_core=l1_core, token_audits=token_audits, fc00_scan=[], impl_checks=[],
            portal_gas_accounting=None,
            num_trials=400, seed=7777, min_disjoint_axes=3,
            engine="multicall3", workers=4, multicall_batch=250,
            stop_on_first_survivor=True,
            exclude_historical_logs=False,
        )
        self.assertFalse(rep_u["stopped_early_on_survivor"])
        self.assertEqual(rep_u["trials_executed"], 400)
        self.assertEqual(rep_u["confirmed_vulnerability_count"], 0)
        self.assertEqual(rep_u["sim_event_observed_count"], 0)
        self.assertGreater(rep_u["unknown_vulnerability_count"], 0)
        self.assertGreater(fake_no_logs.halved_events, 0)

        # Part B: Even when sim_logs == 1, NEVER promote to CRITICAL or falsely stop early
        fake_logs = FakeMc3Rpc(emit_logs=True)
        with tempfile.TemporaryDirectory() as tmpd:
            jsonl_path = os.path.join(tmpd, "live_survivors.jsonl")
            rep_c = m.run_anti_canonical_disjoint_fuzzer(
                l1=fake_logs, l2=None, btag="latest",
                l1_core=l1_core, token_audits=token_audits, fc00_scan=[], impl_checks=[],
                portal_gas_accounting=None,
                num_trials=400,
                seed=7777, min_disjoint_axes=3,
                engine="multicall3", workers=4, multicall_batch=250,
                stop_on_first_survivor=True, live_jsonl_path=jsonl_path,
                exclude_historical_logs=False,
            )
            self.assertFalse(rep_c["stopped_early_on_survivor"])
            self.assertEqual(rep_c["trials_executed"], 400)
            self.assertGreater(rep_c["sim_event_observed_count"], 0)
            self.assertEqual(rep_c["confirmed_vulnerability_count"], 0)
            self.assertEqual(rep_c["persistent_state_change"], "UNKNOWN")
            self.assertEqual(rep_c["security_impact"], "UNKNOWN")
            self.assertGreater(fake_logs.halved_events, 0)
            self.assertGreaterEqual(rep_c["evm_panic_count"], 1)
            self.assertTrue(os.path.isfile(jsonl_path))
            with open(jsonl_path, "r", encoding="utf-8") as fh:
                lines = [json.loads(line) for line in fh if line.strip()]
            self.assertTrue(any(rec.get("sim_event_observed") == "OBSERVED" for rec in lines))
            self.assertFalse(any(rec.get("severity") == "CRITICAL" for rec in lines))
            self.assertTrue(all(rec.get("vulnerability_status") == "UNKNOWN" for rec in lines))

    def test_checkpoint_resume_legacy_reclassification_and_rpc_blackout_recovery(self):
        """Verifies: (1) legacy v1 checkpoints with over-classified ZERO_ADDR upgradeTo CRITICAL hits are
        automatically reclassified to 4 honest axes, and (2) RPC blackout waves auto-recover with checkpointing."""
        m = self.mod
        l1_sb = "0x34c0bd5877a5ee7099d0f5688d65f4bb9158bde2"
        portal = "0x36cb6fc53808d0f21f99a3a82c9493f24903e272"
        l1_core = {
            "l1_standard_bridge": {"address": l1_sb},
            "l1_cross_domain_messenger": {"address": "0x126bcc31bc076b3d515f60f8a2af7cee00594730"},
            "portal": {"address": portal},
            "system_config": {"address": "0x2222222222222222222222222222222222222223"},
        }
        token_audits = [{
            "sym": "frxUSD",
            "l1": "0xcacd6fd266af91b8aed52accc382b4e165586e29",
            "l2": "0xfc00000000000000000000000000000000000001",
            "pair_status": "PAIRED",
        }]

        class FlakyDirectRpc:
            def __init__(self):
                self.batch_calls = 0

            def call_raw(self, method, params):
                return {"error": {"code": 3, "message": "execution reverted"}}

            def batch(self, calls):
                self.batch_calls += 1
                # First wave triggers 100% RPC blackout (-32005 rate limit) to test self-healing recovery
                if self.batch_calls <= 2:
                    return [{"error": {"code": -32005, "message": "429 too many requests"}} for _ in calls]
                return [{"error": {"code": 3, "message": "execution reverted"}} for _ in calls]

        with tempfile.TemporaryDirectory() as tmpd:
            cp_path = os.path.join(tmpd, "legacy_cp.json")
            # Seed a legacy v1 checkpoint containing an over-promoted ZERO_ADDR -> upgradeTo CRITICAL hit
            legacy_cp = {
                "version": 1,
                "seed": 5555,
                "executed_total": 50,
                "trial_seq": 50,
                "reverted_count": 49,
                "critical_confirmed_count": 1,
                "high_signal_survivors": [
                    {
                        "trial_id": 12,
                        "layer": "L1",
                        "target": l1_sb,
                        "target_role": "L1_STANDARD_BRIDGE",
                        "target_domain": "BRIDGE_L1",
                        "selector_name": "upgradeTo",
                        "selector_hex": "3659cfe6",
                        "selector_domain": "UPGRADE",
                        "caller_class": "ZERO_ADDR",
                        "caller": m.ZERO_ADDR,
                        "arg_mutation": "MUT",
                        "token_pair_used": None,
                        "amount_used": 0,
                        "value_wei": 0,
                        "calldata": "0x3659cfe6",
                        "lane": "direct",
                        "disjoint_axes": 3,
                        "status": "NON_REVERT",
                        "severity": "CRITICAL",
                        "sim_logs_count": 1,
                        "sentinel_reverted": True,
                        "return_data": "0x",
                    }
                ],
                "panic_survivors": [],
                "fallback_catchalls": [],
            }
            with open(cp_path, "w", encoding="utf-8") as fh:
                json.dump(legacy_cp, fh)

            flaky = FlakyDirectRpc()
            rep = m.run_anti_canonical_disjoint_fuzzer(
                l1=flaky, l2=None, btag="latest",
                l1_core=l1_core, token_audits=token_audits, fc00_scan=[], impl_checks=[],
                portal_gas_accounting=None,
                num_trials=90, seed=5555, min_disjoint_axes=3,
                engine="direct", workers=1, batch_size=25,
                exclude_historical_logs=False,
                checkpoint_path=cp_path,
                resume_checkpoint=True,
                auto_recover=True,
                recovery_backoff_base_sec=0.05,
            )
            self.assertTrue(rep["resumed_from_checkpoint"])
            self.assertEqual(rep["trials_executed"], 90)
            self.assertGreaterEqual(rep["recovery_count"], 1)
            self.assertEqual(rep["confirmed_vulnerability_count"], 0)
            self.assertEqual(rep["sim_event_observed_count"], 1)
            self.assertEqual(len(rep["high_signal_survivors"]), 1)
            sv = rep["high_signal_survivors"][0]
            self.assertEqual(sv["severity"], "UNKNOWN")
            self.assertEqual(sv["sim_event_observed"], "OBSERVED")
            self.assertEqual(sv["persistent_state_change"], "UNKNOWN")
            self.assertEqual(sv["security_impact"], "UNKNOWN")
            self.assertEqual(sv["vulnerability_status"], "UNKNOWN")
            self.assertFalse(sv["caller_signable"])
            # Checkpoint on disk should now be upgraded to v2 and never contain any URL/secret
            with open(cp_path, "r", encoding="utf-8") as fh:
                saved_cp = json.load(fh)
            self.assertEqual(saved_cp["version"], 2)
            self.assertEqual(saved_cp["executed_total"], 90)
            self.assertEqual(saved_cp["confirmed_vulnerability_count"], 0)

    def test_historical_log_negative_space_exclusion_and_orphan_cross(self):
        """Harvests L1/L2 eth_getLogs, strictly excludes all seen (tokenA,tokenB)/(target,caller)/(target,selector),
        and cross-pollinates harvested real addresses onto unrelated contracts via HISTORICAL_ORPHAN_CROSS."""
        m = self.mod
        l1_sb = "0x34c0bd5877a5ee7099d0f5688d65f4bb9158bde2"
        l1_cdm = "0x126bcc31bc076b3d515f60f8a2af7cee00594730"
        portal = "0x36cb6fc53808d0f21f99a3a82c9493f24903e272"
        hist_tok_a = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa01"
        hist_tok_b = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb02"
        hist_user_from = "0xcccccccccccccccccccccccccccccccccccccc03"
        hist_user_to = "0xdddddddddddddddddddddddddddddddddddddd04"
        hist_portal_actor = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee05"

        l1_core = {
            "l1_standard_bridge": {"address": l1_sb},
            "l1_cross_domain_messenger": {"address": l1_cdm},
            "portal": {"address": portal},
            "system_config": {"address": "0x2222222222222222222222222222222222222223"},
        }

        class FakeLogRpc:
            def __init__(self, logs):
                self.logs = logs

            def call_raw(self, method, params):
                if method == "eth_getLogs":
                    return {"result": self.logs}
                if method == "eth_blockNumber":
                    return {"result": hex(20_000_000)}
                return {"result": "0x"}

        l1_logs = [
            {
                "address": l1_sb,
                "topics": [
                    m.TOPIC_HIST_ERC20_BRIDGE_INIT,
                    "0x" + m.pad32_addr(hist_tok_a),
                    "0x" + m.pad32_addr(hist_tok_b),
                    "0x" + m.pad32_addr(hist_user_from),
                ],
                "data": "0x" + m.pad32_addr(hist_user_to) + m.pad32_uint(1000),
            },
            {
                "address": portal,
                "topics": [
                    m.TOPIC_HIST_TX_DEP,
                    "0x" + m.pad32_addr(hist_portal_actor),
                    "0x" + m.pad32_addr(hist_user_to),
                ],
                "data": "0x",
            },
        ]

        baseline = m.harvest_historical_log_negative_space(
            l1=FakeLogRpc(l1_logs), l2=None, l1_block=20_000_000, l2_block=0, l1_core=l1_core,
        )
        self.assertEqual(baseline["stats"]["logs_scanned"], 2)
        self.assertIn(("L1", hist_tok_a, hist_tok_b), baseline["seen_token_pairs"])
        self.assertIn(("L1", l1_sb, hist_user_from), baseline["seen_target_callers"])
        self.assertIn(("L1", l1_sb, "depositERC20To"), baseline["seen_target_selectors"])
        self.assertIn(hist_portal_actor, baseline["harvested_addresses"])

        exclusions = m.build_canonical_exclusion_set([], l1_core, [], historical_baseline=baseline)

        # 1) Historically seen token pair MUST be excluded
        excl_p, _, why_p = m.is_canonical_or_normal(
            {
                "layer": "L1", "target": portal, "target_domain": "PORTAL",
                "selector_name": "finalizeBridgeERC20", "selector_domain": "BRIDGE_L1",
                "caller": "0x9999999999999999999999999999999999999999", "caller_class": "RANDOM_UNPRIVILEGED_EOA",
                "arg_mutation": "MUT", "token_pair_used": (hist_tok_a, hist_tok_b), "amount_used": 1, "value_wei": 0,
            },
            exclusions, min_disjoint_axes=3,
        )
        self.assertTrue(excl_p)
        self.assertEqual(why_p, "historical_log_token_pair_excluded")

        # 2) Historically seen (target, caller) MUST be excluded
        excl_c, _, why_c = m.is_canonical_or_normal(
            {
                "layer": "L1", "target": l1_sb, "target_domain": "BRIDGE_L1",
                "selector_name": "mint_2arg", "selector_domain": "TOKEN_MINT_BURN",
                "caller": hist_user_from, "caller_class": "HISTORICAL_ORPHAN_CROSS",
                "arg_mutation": "MUT", "token_pair_used": None, "amount_used": 1, "value_wei": 0,
            },
            exclusions, min_disjoint_axes=3,
        )
        self.assertTrue(excl_c)
        self.assertEqual(why_c, "historical_log_target_caller_excluded")

        # 3) Historically seen (target, selector) MUST be excluded
        excl_s, _, why_s = m.is_canonical_or_normal(
            {
                "layer": "L1", "target": l1_sb, "target_domain": "BRIDGE_L1",
                "selector_name": "depositERC20To", "selector_domain": "BRIDGE_L1",
                "caller": hist_portal_actor, "caller_class": "HISTORICAL_ORPHAN_CROSS",
                "arg_mutation": "MUT", "token_pair_used": None, "amount_used": 1, "value_wei": 0,
            },
            exclusions, min_disjoint_axes=2,
        )
        self.assertTrue(excl_s)
        self.assertEqual(why_s, "historical_log_target_selector_excluded")

        # 4) Cross-pollinating hist_portal_actor (only seen on Portal) onto L1_SB with unseen selector MUST be ACCEPTED
        excl_ok, axes_ok, why_ok = m.is_canonical_or_normal(
            {
                "layer": "L1", "target": l1_sb, "target_domain": "BRIDGE_L1",
                "selector_name": "mint_2arg", "selector_domain": "TOKEN_MINT_BURN",
                "caller": hist_portal_actor, "caller_class": "HISTORICAL_ORPHAN_CROSS",
                "arg_mutation": "MUT", "token_pair_used": None, "amount_used": 1, "value_wei": 0,
            },
            exclusions, min_disjoint_axes=3,
        )
        self.assertFalse(excl_ok)
        self.assertEqual(axes_ok, 3)
        self.assertEqual(why_ok, "DISJOINT_ACCEPTED")


if __name__ == "__main__":
    unittest.main()




