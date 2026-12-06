import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "caseCheck.py"
HAS_Z3 = shutil.which("z3") is not None


def run_cli(spec, *extra_args, stdin_mode=False):
    cmd = [sys.executable, "-IB", str(SCRIPT)]
    if stdin_mode:
        cmd.extend(["-", *extra_args])
        proc = subprocess.run(cmd, input=json.dumps(spec), text=True, capture_output=True, timeout=20, check=False)
        return proc.returncode, proc.stdout, proc.stderr
    with tempfile.TemporaryDirectory() as td:
        p = Path(td) / "spec.json"
        p.write_text(json.dumps(spec), encoding="utf-8")
        cmd.extend([str(p), *extra_args])
        proc = subprocess.run(cmd, text=True, capture_output=True, timeout=20, check=False)
        return proc.returncode, proc.stdout, proc.stderr


class CaseCheckTests(unittest.TestCase):
    def test_off_by_one_threshold_hole_caught_identically_by_python_and_z3(self):
        spec = {
            "name": "tier-threshold",
            "axes": {
                "tier": ["free", "pro"],
                "amount": {"type": "int", "min": -10, "max": 500},
            },
            "invariants": ["amount >= 0"],
            "rules": [
                {"id": "free_all", "when": 'tier == "free"', "outcome": "manual_review"},
                {"id": "pro_small", "when": 'tier == "pro" and amount < 100', "outcome": "auto_approve"},
                {"id": "pro_large", "when": 'tier == "pro" and amount > 100', "outcome": "two_person_signoff"},
            ],
        }
        backends = ["python", "z3"] if HAS_Z3 else ["python"]
        for b in backends:
            rc, out, _ = run_cli(spec, "--backend", b)
            self.assertEqual(rc, 1, f"backend={b} out={out}")
            data = json.loads(out)
            self.assertEqual(data["backend"], b)
            self.assertEqual(len(data["defects"]), 1)
            defect = data["defects"][0]
            self.assertEqual(defect["kind"], "UNCOVERED_CASE")
            self.assertEqual(defect["witness"], {"tier": "pro", "amount": 100})

    def test_clean_payment_state_machine_passes_and_emits_vectors(self):
        spec = {
            "name": "payment-webhook",
            "axes": {
                "state": ["pending", "paid", "failed"],
                "event": ["ok", "fail", "cancel"],
            },
            "impossible": [
                {
                    "when": 'state in ("paid", "failed") and event == "cancel"',
                    "reason": "UI and API disable cancellation once payment settles",
                }
            ],
            "state_machine": {
                "axis": "state",
                "initial": "pending",
                "terminal": ["paid", "failed"],
            },
            "rules": [
                {"id": "settle_ok", "when": 'state == "pending" and event == "ok"', "outcome": "capture", "next_state": "paid"},
                {"id": "settle_fail", "when": 'state == "pending" and event in ("fail", "cancel")', "outcome": "abort", "next_state": "failed"},
                {"id": "dup_paid_ok", "when": 'state == "paid" and event == "ok"', "outcome": "idempotent_noop", "next_state": "paid"},
                {"id": "late_fail_after_paid", "when": 'state == "paid" and event == "fail"', "outcome": "alert_reconcile", "next_state": "paid"},
                {"id": "late_ok_after_failed", "when": 'state == "failed" and event == "ok"', "outcome": "refund_duplicate_charge", "next_state": "failed"},
                {"id": "dup_failed_fail", "when": 'state == "failed" and event == "fail"', "outcome": "idempotent_noop", "next_state": "failed"},
            ],
        }
        backends = ["python", "z3"] if HAS_Z3 else ["python"]
        for b in backends:
            rc, out, _ = run_cli(spec, "--backend", b, stdin_mode=True)
            self.assertEqual(rc, 0, out)
            data = json.loads(out)
            self.assertEqual(data["status"], "pass")
            self.assertEqual(len(data["test_vectors"]), 6)

    def test_unreachable_state_detected(self):
        spec = {
            "name": "orphan-state",
            "axes": {
                "state": ["draft", "submitted", "archived"],
                "action": ["submit"],
            },
            "state_machine": {"axis": "state", "initial": "draft"},
            "rules": [
                {"id": "r1", "when": 'state in ("draft", "submitted", "archived") and action == "submit"', "outcome": "ok", "next_state": "submitted"},
            ],
            "eval_mode": "disjoint",
        }
        rc, out, _ = run_cli(spec, "--allow-catchall")
        self.assertEqual(rc, 1, out)
        kinds = {d["kind"] for d in json.loads(out)["defects"]}
        self.assertIn("UNREACHABLE_STATE", kinds)

    @unittest.skipUnless(HAS_Z3, "z3 required for cross-variable arithmetic")
    def test_cross_variable_linear_hole_caught_by_z3_and_rejected_cleanly_by_python(self):
        spec = {
            "name": "wallet-debit",
            "axes": {
                "amount": {"type": "int", "min": 1, "max": 1000},
                "fee": {"type": "int", "min": 1, "max": 100},
                "balance": {"type": "int", "min": 0, "max": 2000},
            },
            "rules": [
                {"id": "sufficient", "when": "balance >= amount + fee", "outcome": "debit"},
                {"id": "under_principal", "when": "balance < amount", "outcome": "reject_principal"},
            ],
        }
        rc_z3, out_z3, _ = run_cli(spec, "--backend", "z3")
        self.assertEqual(rc_z3, 1, out_z3)
        d = json.loads(out_z3)["defects"][0]
        self.assertEqual(d["kind"], "UNCOVERED_CASE")
        w = d["witness"]
        self.assertGreaterEqual(w["balance"], w["amount"])
        self.assertLess(w["balance"], w["amount"] + w["fee"])

        rc_py, out_py, _ = run_cli(spec, "--backend", "python")
        self.assertEqual(rc_py, 2)
        self.assertIn("NEEDS_Z3_BACKEND", json.loads(out_py)["error"])

    def test_conflicting_overlaps_and_ordered_shadowing(self):
        spec = {
            "name": "overlap-vs-ordered",
            "axes": {"role": ["user", "admin"], "suspended": "bool"},
            "rules": [
                {"id": "r_admin", "when": 'role == "admin"', "outcome": "allow"},
                {"id": "r_susp", "when": "suspended", "outcome": "deny"},
                {"id": "r_user_ok", "when": 'role == "user" and not suspended', "outcome": "allow"},
            ],
        }
        rc, out, _ = run_cli(spec, "--backend", "python")
        self.assertEqual(rc, 1)
        data = json.loads(out)
        self.assertEqual(data["defects"][0]["kind"], "CONFLICTING_RULES")
        self.assertEqual(data["defects"][0]["witness"], {"role": "admin", "suspended": True})

        # Ordered waterfall where rule 3 is completely shadowed by rules 1 + 2
        shadow_spec = {
            "name": "shadow-test",
            "eval_mode": "ordered",
            "axes": {"retries": {"type": "int", "min": 0, "max": 5}},
            "rules": [
                {"id": "fast_retry", "when": "retries <= 3", "outcome": "retry"},
                {"id": "give_up", "when": "retries > 3", "outcome": "abort"},
                {"id": "backoff", "when": "retries == 2", "outcome": "backoff_retry"},
            ],
        }
        for b in (["python", "z3"] if HAS_Z3 else ["python"]):
            rc_s, out_s, _ = run_cli(shadow_spec, "--backend", b)
            self.assertEqual(rc_s, 1)
            kinds = [x["kind"] for x in json.loads(out_s)["defects"]]
            self.assertEqual(kinds, ["SHADOWED_RULE"])

    def test_anti_cheating_and_compiler_diagnostics(self):
        # 1. Catch-all True forbidden
        spec_true = {
            "axes": {"x": "bool"},
            "rules": [{"id": "r1", "when": "True", "outcome": "ok"}],
        }
        rc, out, _ = run_cli(spec_true)
        self.assertEqual(rc, 2)
        self.assertIn("WILDCARD_FORBIDDEN", json.loads(out)["error"])

        # 2. Semantic tautology forbidden when >1 rules
        spec_sem = {
            "axes": {"n": {"type": "int", "min": 0, "max": 10}},
            "rules": [
                {"id": "r1", "when": "n == 0", "outcome": "zero"},
                {"id": "r2", "when": "n >= 0", "outcome": "nonneg"},
            ],
        }
        rc2, out2, _ = run_cli(spec_sem, "--backend", "python")
        self.assertEqual(rc2, 2)
        self.assertIn("WILDCARD_FORBIDDEN", json.loads(out2)["error"])

        # 3. Impossible without reason rejected
        spec_imp = {
            "axes": {"x": "bool"},
            "impossible": [{"when": "x"}],
            "rules": [{"id": "r1", "when": "not x", "outcome": "ok"}],
        }
        rc3, out3, _ = run_cli(spec_imp)
        self.assertEqual(rc3, 2)
        self.assertIn("reason", json.loads(out3)["error"])

        # 4. Typo hint on enum literal and axis name
        spec_typo = {
            "axes": {"status": ["pending", "settled"]},
            "rules": [{"id": "r1", "when": 'status == "setled"', "outcome": "ok"}],
        }
        rc4, out4, _ = run_cli(spec_typo)
        self.assertEqual(rc4, 2)
        self.assertIn("settled", json.loads(out4)["error"])

        # 5. Markdown output formatting works cleanly
        spec_ok = {
            "name": "bool-flip",
            "axes": {"flag": "bool"},
            "rules": [
                {"id": "on", "when": "flag", "outcome": "enabled"},
                {"id": "off", "when": "not flag", "outcome": "disabled"},
            ],
        }
        rc5, out5, _ = run_cli(spec_ok, "--format", "markdown")
        self.assertEqual(rc5, 0)
        self.assertIn("# Case Check: bool-flip — PASS", out5)



    def test_chained_compare_ifexp_and_multi_witness_parity(self):
        spec = {
            "name": "quota-window",
            "axes": {
                "vip": "bool",
                "delta": {"type": "int", "min": -20, "max": 20},
            },
            "rules": [
                {"id": "neg_spike", "when": "delta < -10", "outcome": "alert"},
                {"id": "normal_band", "when": "-10 <= delta < (15 if vip else 10)", "outcome": "accept"},
                {"id": "high_vip", "when": "vip and delta > 15", "outcome": "throttle_soft"},
            ],
        }
        # Uncovered: (vip=True, delta=15) AND (vip=False, delta>=10)
        for b in (["python", "z3"] if HAS_Z3 else ["python"]):
            rc, out, _ = run_cli(spec, "--backend", b, "--max-witnesses", "3")
            self.assertEqual(rc, 1, f"backend={b} out={out}")
            defects = json.loads(out)["defects"]
            self.assertGreaterEqual(len(defects), 2)
            self.assertTrue(all(d["kind"] == "UNCOVERED_CASE" for d in defects))

    def test_vacuous_impossible_dead_rule_strict_disjoint_and_empty_domain(self):
        spec = {
            "name": "hygiene-defects",
            "axes": {"n": {"type": "int", "min": 0, "max": 10}, "active": "bool"},
            "invariants": ["n <= 8"],
            "impossible": [
                {"when": "n == 9", "reason": "Contradicts n <= 8 so vacuous"}
            ],
            "rules": [
                {"id": "r_low", "when": "n <= 5", "outcome": "ok"},
                {"id": "r_high", "when": "n >= 5", "outcome": "ok"},
                {"id": "r_dead", "when": "n > 8 and active", "outcome": "never"},
            ],
        }
        for b in (["python", "z3"] if HAS_Z3 else ["python"]):
            rc, out, _ = run_cli(spec, "--backend", b, "--strict-disjoint")
            self.assertEqual(rc, 1, out)
            kinds = {d["kind"] for d in json.loads(out)["defects"]}
            self.assertEqual(kinds, {"VACUOUS_IMPOSSIBLE", "DEAD_RULE", "OVERLAPPING_SAME_OUTCOME"})

        empty_spec = {
            "axes": {"n": {"type": "int", "min": 0, "max": 5}},
            "invariants": ["n > 3", "n < 2"],
            "rules": [{"id": "r1", "when": "n == 3", "outcome": "x"}],
        }
        for b in (["python", "z3"] if HAS_Z3 else ["python"]):
            rc_e, out_e, _ = run_cli(empty_spec, "--backend", b)
            self.assertEqual(rc_e, 2)
            self.assertIn("EMPTY_DOMAIN", json.loads(out_e)["error"])

    def test_ifexp_equality_membership_and_const_arithmetic_parity(self):
        # F1.1: x != (10 if vip else 20) and x in ((10 if vip else -5), 30)
        spec_eq = {
            "name": "ifexp-eq-hole",
            "axes": {"vip": "bool", "x": {"type": "int", "min": 0, "max": 30}},
            "rules": [
                {"id": "zero", "when": "x == 0", "outcome": "zero"},
                {"id": "other", "when": "x > 0 and x != (10 if vip else 20)", "outcome": "other"},
            ],
        }
        for b in (["python", "z3"] if HAS_Z3 else ["python"]):
            rc, out, _ = run_cli(spec_eq, "--backend", b, "--max-witnesses", "5")
            self.assertEqual(rc, 1, f"backend={b} out={out}")
            witnesses = [d["witness"] for d in json.loads(out)["defects"] if d["kind"] == "UNCOVERED_CASE"]
            self.assertIn({"vip": True, "x": 10}, witnesses)
            self.assertIn({"vip": False, "x": 20}, witnesses)

        # F1.2 + F13: nested arithmetic & unary minus on IfExp constants: (10 if vip else 20) + 1 < x and -(2 + 3)
        spec_arith = {
            "name": "ifexp-const-arith",
            "axes": {"vip": "bool", "x": {"type": "int", "min": -10, "max": 25}},
            "rules": [
                {"id": "neg", "when": "x <= -(2 + 3)", "outcome": "very_low"},
                {"id": "mid", "when": "-(2 + 3) < x <= (10 if vip else 20) + 1", "outcome": "mid"},
                {"id": "high", "when": "(10 if vip else 20) + 2 <= x", "outcome": "high"},
            ],
        }
        # Missing x == 12 when vip=True, and x == 22 when vip=False -> wait:
        # mid covers <= 11 (vip=True), high covers >= 12 (vip=True)! Let's leave a deliberate gap at +1 vs > +1:
        spec_arith["rules"][2]["when"] = "(10 if vip else 20) + 2 < x"
        for b in (["python", "z3"] if HAS_Z3 else ["python"]):
            rc_a, out_a, _ = run_cli(spec_arith, "--backend", b, "--max-witnesses", "5")
            self.assertEqual(rc_a, 1, f"backend={b} out={out_a}")
            w_a = [d["witness"] for d in json.loads(out_a)["defects"]]
            self.assertIn({"vip": True, "x": 12}, w_a)
            self.assertIn({"vip": False, "x": 22}, w_a)

    def test_enum_ifexp_cross_enum_rejection_and_smt_lowering(self):
        # F2.1: Mixing two different enum axes in IfExp must fail closed (exit 2)
        spec_mix = {
            "axes": {"flag": "bool", "s1": ["a", "b"], "s2": ["c", "d"]},
            "rules": [{"id": "r1", "when": "s1 == (s1 if flag else s2)", "outcome": "bad"}],
        }
        rc_m, out_m, _ = run_cli(spec_mix)
        self.assertEqual(rc_m, 2)
        self.assertIn("enum", json.loads(out_m)["error"].lower())

        # F2.2: Typo inside IfExp string branch must fail closed in both backends
        spec_typo_if = {
            "axes": {"vip": "bool", "tier": ["free", "pro"]},
            "rules": [{"id": "r1", "when": 'tier == ("bogus" if vip else "free")', "outcome": "x"}],
        }
        rc_t, out_t, _ = run_cli(spec_typo_if, "--backend", "python")
        self.assertEqual(rc_t, 2)
        self.assertIn("bogus", json.loads(out_t)["error"])

        # F2.2: Non-Name enum expressions ((tier if vip else tier) == "pro" and "admin" in (role, "user")) work in z3 + python
        spec_enum_expr = {
            "axes": {"vip": "bool", "tier": ["free", "pro"], "role": ["user", "admin"]},
            "rules": [
                {"id": "r1", "when": '(tier if vip else tier) == "pro" and "admin" in (role, "user")', "outcome": "pro_admin"},
                {"id": "r2", "when": '(tier if vip else tier) == "pro" and "admin" not in (role, "user")', "outcome": "pro_user"},
                {"id": "r3", "when": '(tier if vip else tier) == "free"', "outcome": "free_any"},
            ],
        }
        for b in (["python", "z3"] if HAS_Z3 else ["python"]):
            rc_e, out_e, _ = run_cli(spec_enum_expr, "--backend", b)
            self.assertEqual(rc_e, 0, f"backend={b} out={out_e}")

    def test_state_machine_disconnected_self_loop_caught_as_unreachable(self):
        # F3: "archived" has a valid self-loop rule so the table is domain-complete,
        # yet "archived" is never reachable from initial "draft".
        spec = {
            "name": "self-loop-orphan",
            "axes": {"state": ["draft", "submitted", "archived"], "ev": ["go", "noop"]},
            "state_machine": {"axis": "state", "initial": "draft"},
            "rules": [
                {"id": "d_go", "when": 'state == "draft" and ev == "go"', "outcome": "submit", "next_state": "submitted"},
                {"id": "d_noop", "when": 'state == "draft" and ev == "noop"', "outcome": "stay", "next_state": "draft"},
                {"id": "s_any", "when": 'state == "submitted"', "outcome": "stay", "next_state": "submitted"},
                {"id": "a_self", "when": 'state == "archived"', "outcome": "stay", "next_state": "archived"},
            ],
        }
        for b in (["python", "z3"] if HAS_Z3 else ["python"]):
            rc, out, _ = run_cli(spec, "--backend", b)
            self.assertEqual(rc, 1, f"backend={b} out={out}")
            defects = json.loads(out)["defects"]
            self.assertEqual([d["kind"] for d in defects], ["UNREACHABLE_STATE"])
            self.assertEqual(defects[0]["state"], "archived")

    def test_single_rule_tautology_and_singleton_domain_wildcard_gate(self):
        # F4.1: Single semantic tautology rule on multi-point domain must fail WILDCARD_FORBIDDEN
        spec_single_taut = {
            "axes": {"n": {"type": "int", "min": 0, "max": 10}},
            "rules": [{"id": "all", "when": "n >= 0", "outcome": "ok"}],
        }
        for b in (["python", "z3"] if HAS_Z3 else ["python"]):
            rc, out, _ = run_cli(spec_single_taut, "--backend", b)
            self.assertEqual(rc, 2, f"backend={b} out={out}")
            self.assertIn("WILDCARD_FORBIDDEN", json.loads(out)["error"])

        # F4.2: Singleton valid domain with explicit guard + dead second rule reports DEAD_RULE (exit 1), not WILDCARD_FORBIDDEN
        spec_singleton = {
            "axes": {"x": "bool"},
            "invariants": ["x"],
            "rules": [
                {"id": "r_valid", "when": "x", "outcome": "ok"},
                {"id": "r_dead", "when": "not x", "outcome": "dead"},
            ],
        }
        for b in (["python", "z3"] if HAS_Z3 else ["python"]):
            rc_s, out_s, _ = run_cli(spec_singleton, "--backend", b)
            self.assertEqual(rc_s, 1, f"backend={b} out={out_s}")
            self.assertEqual([d["kind"] for d in json.loads(out_s)["defects"]], ["DEAD_RULE"])

    def test_nested_unknown_keys_and_cli_error_contracts(self):
        # F6: Unknown keys in axes, rules, impossible, state_machine fail closed (exit 2)
        for bad_spec in (
            {"axes": {"n": {"type": "int", "minimum": 0, "maximum": 10}}, "rules": [{"id": "r1", "when": "n == 0", "outcome": "ok"}]},
            {"axes": {"x": "bool"}, "rules": [{"id": "r1", "when": "x", "outcome": "ok", "nextState": "y"}]},
            {"axes": {"x": "bool"}, "impossible": [{"when": "x", "reason": "r", "extra": 1}], "rules": [{"id": "r1", "when": "not x", "outcome": "ok"}]},
            {"axes": {"s": ["a", "b"]}, "state_machine": {"axis": "s", "init": "a"}, "rules": [{"id": "r1", "when": 's == "a"', "outcome": "ok", "next_state": "b"}]},
        ):
            rc, out, _ = run_cli(bad_spec)
            self.assertEqual(rc, 2, out)
            self.assertEqual(json.loads(out)["status"], "error")

        # F11: --max-witnesses out of range honors --format json on stdout
        rc_w, out_w, _ = run_cli({"axes": {"x": "bool"}, "rules": [{"id": "r1", "when": "x", "outcome": "ok"}]}, "--max-witnesses", "0")
        self.assertEqual(rc_w, 2)
        self.assertIn("max-witnesses", json.loads(out_w)["error"])

        # F13: Unsupported binary operator '//' reports specific operator name
        rc_div, out_div, _ = run_cli({"axes": {"n": {"type": "int", "min": 1, "max": 10}}, "rules": [{"id": "r1", "when": "n // 2 == 1", "outcome": "ok"}]})
        self.assertEqual(rc_div, 2)
        self.assertIn("FloorDiv", json.loads(out_div)["error"])

        # F5: Invalid UTF-8 spec file fails closed with exit 2 structured JSON error
        with tempfile.TemporaryDirectory() as td:
            bad_file = Path(td) / "bad.json"
            bad_file.write_bytes(b"\xff\xfe\x00")
            proc = subprocess.run(
                [sys.executable, "-IB", str(SCRIPT), str(bad_file)],
                text=True,
                capture_output=True,
                timeout=10,
                check=False,
            )
            self.assertEqual(proc.returncode, 2)
            self.assertEqual(json.loads(proc.stdout)["status"], "error")

    def test_single_var_linear_arithmetic_parity_without_z3(self):
        # Audit #7: single-variable linear arithmetic (retries + 1 <= 3, 2 * x == 10, -x < -8, (x if vip else 0) == 5)
        # must work identically in --backend python (zero external dependencies) and --backend z3.
        spec = {
            "name": "single-var-affine",
            "axes": {"vip": "bool", "x": {"type": "int", "min": 0, "max": 12}},
            "rules": [
                {"id": "low", "when": "x + 1 <= 3", "outcome": "low"},
                {"id": "mid", "when": "3 <= x and 2 * x < 10 and (x if vip else 0) != 4", "outcome": "mid"},
                {"id": "exact_five", "when": "2 * x == 10", "outcome": "five"},
                {"id": "upper", "when": "2 * x > 10 and -x >= -12", "outcome": "upper"},
            ],
        }
        # Only uncovered case: vip=True, x=4 (where (x if vip else 0) == 4)
        for b in (["python", "z3"] if HAS_Z3 else ["python"]):
            rc, out, _ = run_cli(spec, "--backend", b)
            self.assertEqual(rc, 1, f"backend={b} out={out}")
            defects = json.loads(out)["defects"]
            self.assertEqual(len(defects), 1)
            self.assertEqual(defects[0]["kind"], "UNCOVERED_CASE")
            self.assertEqual(defects[0]["witness"], {"vip": True, "x": 4})

    def test_z3_partial_abort_sm_initial_required_and_empty_rule_id(self):
        # Audit #13: mid-stream z3 abort after printing first TAG must fail closed with exit 2 (never KeyError)
        with tempfile.TemporaryDirectory() as td:
            fake_z3 = Path(td) / "z3"
            fake_z3.write_text(
                '#!/bin/sh\nprintf \'TAG:domain_valid\\nsat\\n((|ax_x| true))\\n\'\nexit 1\n',
                encoding="utf-8",
            )
            fake_z3.chmod(0o755)
            spec_file = Path(td) / "s.json"
            spec_file.write_text(
                json.dumps({"axes": {"x": "bool"}, "rules": [{"id": "r1", "when": "x", "outcome": "ok"}]}),
                encoding="utf-8",
            )
            env = {"PATH": f"{td}:/usr/bin:/bin"}
            proc = subprocess.run(
                [sys.executable, "-IB", str(SCRIPT), str(spec_file), "--backend", "z3"],
                text=True,
                capture_output=True,
                timeout=10,
                env=env,
                check=False,
            )
            self.assertEqual(proc.returncode, 2, proc.stdout + proc.stderr)
            self.assertEqual(json.loads(proc.stdout)["status"], "error")

        # Audit #14a: omitting state_machine.initial must fail closed (exit 2)
        rc_no_init, out_no_init, _ = run_cli({
            "axes": {"s": ["a", "b"]},
            "state_machine": {"axis": "s"},
            "rules": [{"id": "r1", "when": 's in ("a", "b")', "outcome": "ok", "next_state": "b"}],
        }, "--allow-catchall")
        self.assertEqual(rc_no_init, 2, out_no_init)

        # Audit #14b: initial state excluded by impossible/invariants is flagged UNREACHABLE_STATE
        spec_dead_init = {
            "axes": {"s": ["init_dead", "live"]},
            "invariants": ['s != "init_dead"'],
            "state_machine": {"axis": "s", "initial": "init_dead"},
            "rules": [{"id": "r1", "when": 's == "live"', "outcome": "ok", "next_state": "live"}],
        }
        for b in (["python", "z3"] if HAS_Z3 else ["python"]):
            rc_di, out_di, _ = run_cli(spec_dead_init, "--backend", b, "--allow-catchall")
            self.assertEqual(rc_di, 1, f"backend={b} out={out_di}")
            states_unreach = {d["state"] for d in json.loads(out_di)["defects"] if d["kind"] == "UNREACHABLE_STATE"}
            self.assertEqual(states_unreach, {"init_dead", "live"})

        # Audit #20: empty-string rule id "" must fail closed (exit 2), not coerce to "R1"
        rc_eid, out_eid, _ = run_cli({
            "axes": {"x": "bool"},
            "rules": [{"id": "", "when": "x", "outcome": "ok"}, {"id": "r2", "when": "not x", "outcome": "no"}],
        })
        self.assertEqual(rc_eid, 2, out_eid)

if __name__ == "__main__":
    unittest.main()
