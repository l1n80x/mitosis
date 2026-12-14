# SPDX-License-Identifier: CC-BY-SA-4.0
# Source: Adapted from Trail of Bits post-patch-validation v0.2.2 test suite
#   (Scott Arciszewski, https://github.com/trailofbits/skills @ 149d7b21f4067765b82e67029730b42d228ef4b4)
# Mitosis adaptation: Ported from pytest to zero-dependency Python stdlib unittest, adding
# Mitosis validate-patch.js contract, runnerCmd validation, and pathSlug / activeWorkdir tests.

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from contextlib import contextmanager
from pathlib import Path
from unittest import mock

SCRIPT_DIR = Path(__file__).resolve().parents[1]
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import post_patch_validation as ppv

SCRIPT = SCRIPT_DIR / "post_patch_validation.py"
PLUGIN_ROOT = Path(__file__).resolve().parents[4]
WORKFLOW = PLUGIN_ROOT / "workflows" / "validate-patch.js"
SKILL_MD = PLUGIN_ROOT / "skills" / "patch-validation" / "SKILL.md"
EVIDENCE_MODEL = PLUGIN_ROOT / "skills" / "patch-validation" / "references" / "evidenceModel.md"
META_END_RE = re.compile(r"^\}$", flags=re.MULTILINE)
PERSONAL_HOME_RE = re.compile(
    r"(?:/home/|/Users/|C:\\Users\\)"
    r"(?!(?:example|example-user|name|user|username|your-name|yourname)(?:/|\\|[\s`'\"),;:]|$))"
    r"[A-Za-z][A-Za-z0-9._-]*"
)


def run_cmd(
    *args: str, cwd: Path | None = None, check: bool = True
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        list(args),
        cwd=cwd,
        text=True,
        capture_output=True,
        check=check,
    )


def git(repo: Path, *args: str) -> str:
    return run_cmd("git", "-c", "commit.gpgsign=false", *args, cwd=repo).stdout.strip()


def create_repo(root: Path, patch_body: str | None = None) -> tuple[Path, str, str]:
    repo = root / "repo"
    repo.mkdir()
    git(repo, "init", "-q", "-b", "main")
    git(repo, "config", "user.name", "Fixture")
    git(repo, "config", "user.email", "fixture@example.invalid")
    (repo / "app.py").write_text(
        "def sanitize(value):\n    if value is None:\n        return None\n    return value\n",
        encoding="utf-8",
    )
    scripts = repo / "scripts"
    scripts.mkdir()
    helper = scripts / "verify.sh"
    helper.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    helper.chmod(0o755)
    git(repo, "add", "app.py", "scripts/verify.sh")
    git(repo, "commit", "-q", "-m", "vulnerable")
    base = git(repo, "rev-parse", "HEAD")
    git(repo, "tag", "vulnerable")
    (repo / "app.py").write_text(
        patch_body
        or (
            "def sanitize(value):\n"
            "    if value is None:\n"
            "        return None\n"
            "    return value.replace('<', '&lt;')\n"
        ),
        encoding="utf-8",
    )
    git(repo, "add", "app.py")
    git(repo, "commit", "-q", "-m", "fix sanitizer")
    patched = git(repo, "rev-parse", "HEAD")
    return repo, base, patched


def default_checks() -> list[dict[str, object]]:
    python = sys.executable
    return [
        {
            "id": "01-control-import",
            "kind": "control",
            "rationale": "The module imports and benign input is accepted on both revisions.",
            "covers": ["app.sanitize benign harness"],
            "argv": [python, "-B", "-c", "import app; assert app.sanitize('safe') == 'safe'"],
        },
        {
            "id": "02-exploit-original",
            "kind": "exploit",
            "rationale": "The original unsafe character must be escaped.",
            "covers": ["app.sanitize single unsafe character"],
            "argv": [
                python,
                "-B",
                "-c",
                "import app; print('PPV_REACHED', flush=True); assert app.sanitize('<') == '&lt;'",
            ],
        },
        {
            "id": "03-variant-repeated",
            "kind": "variant",
            "rationale": "Repeated unsafe characters exercise the root cause independently.",
            "covers": ["app.sanitize repeated unsafe characters"],
            "argv": [
                python,
                "-B",
                "-c",
                (
                    "import app; print('PPV_REACHED', flush=True); "
                    "assert app.sanitize('<<') == '&lt;&lt;'"
                ),
            ],
        },
        {
            "id": "04-behavior-safe",
            "kind": "behavior",
            "rationale": "Safe input output must remain byte-identical.",
            "covers": ["app.sanitize safe input"],
            "argv": [python, "-B", "-c", "import app; print(app.sanitize('safe'))"],
            "compare_stream": "stdout",
        },
        {
            "id": "05-regression-empty",
            "kind": "regression",
            "rationale": "Empty input remains supported.",
            "covers": ["app.sanitize empty input"],
            "argv": [python, "-B", "-c", "import app; assert app.sanitize('') == ''"],
        },
        {
            "id": "06-security-none",
            "kind": "security",
            "rationale": "The patch must preserve the sentinel ownership contract.",
            "covers": ["app.sanitize None sentinel"],
            "argv": [python, "-B", "-c", "import app; assert app.sanitize(None) is None"],
        },
        {
            "id": "07-suite-compile",
            "kind": "suite",
            "rationale": "The patched module must compile under the project interpreter.",
            "covers": ["project compile gate"],
            "argv": [python, "-B", "-m", "py_compile", "app.py"],
        },
    ]


def scaffold_case(repo: Path, plan: Path, *, patch_file: Path | None = None) -> dict[str, object]:
    argv = [
        sys.executable,
        "-IB",
        str(SCRIPT),
        "scaffold",
        "--repo",
        str(repo),
        "--base-ref",
        "vulnerable",
        "--finding-id",
        "TEST-1",
        "--finding-summary",
        "sanitize returns unsafe markup unchanged",
        "--evidence-level",
        "runtime",
        "--output",
        str(plan),
    ]
    if patch_file:
        argv.extend(["--patch-file", str(patch_file)])
    else:
        argv.extend(["--patched-ref", "HEAD"])
    result = run_cmd(*argv)
    if "patch_sha256" not in result.stdout:
        raise AssertionError(f"missing patch_sha256 in scaffold output: {result.stdout}")
    value = json.loads(plan.read_text(encoding="utf-8"))
    value["checks"] = default_checks()
    plan.write_text(json.dumps(value, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return value


def run_case(plan: Path, output: Path) -> subprocess.CompletedProcess[str]:
    return run_cmd(
        sys.executable,
        "-IB",
        str(SCRIPT),
        "run",
        "--plan",
        str(plan),
        "--output",
        str(output),
        check=False,
    )


def observation(kind: str, *, base: bool = True, patched: bool = True) -> dict[str, object]:
    runs: dict[str, object] = {"patched": {"status": "completed", "matched": patched, "marker": True}}
    if kind != "suite" or not patched:
        runs["base"] = {"status": "completed", "matched": base, "marker": True}
    check: dict[str, object] = {"id": f"check-{kind}", "kind": kind, "runs": runs}
    if kind == "behavior":
        check["comparison"] = {"matched": True}
    return check


def make_evidence(**failures: bool) -> list[dict[str, object]]:
    return [observation(kind, patched=not failures.get(kind, False)) for kind in ppv.KINDS]


@contextmanager
def temp_path():
    with tempfile.TemporaryDirectory(prefix="ppv-test-") as raw:
        yield Path(raw)


class TestCliAndArtifacts(unittest.TestCase):
    def test_usage_errors_return_64_without_traceback(self) -> None:
        for argv in ([], ["unknown-command"], ["print-schema", "--typo"], ["run"], ["validate-plan"]):
            with self.subTest(argv=argv):
                res = subprocess.run(
                    [sys.executable, "-IB", str(SCRIPT), *argv], capture_output=True, check=False
                )
                self.assertEqual(res.returncode, 64)
                self.assertIn(b"usage:", res.stderr)
                self.assertIn(b"error:", res.stderr)
                self.assertNotIn(b"Traceback", res.stderr)

    def test_help_and_print_schema_return_zero(self) -> None:
        for argv in (["--help"], ["run", "--help"]):
            with self.subTest(argv=argv):
                res = subprocess.run(
                    [sys.executable, "-IB", str(SCRIPT), *argv], capture_output=True, check=False
                )
                self.assertEqual(res.returncode, 0)
                self.assertIn(b"usage:", res.stdout)
                self.assertEqual(res.stderr, b"")

        schema_res = subprocess.run(
            [sys.executable, "-IB", str(SCRIPT), "print-schema"],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(schema_res.returncode, 0)
        parsed = json.loads(schema_res.stdout)
        self.assertEqual(parsed["type"], "object")
        self.assertIn("checks", parsed["required"])
        self.assertIn("submodules", parsed["required"])

    def test_invalid_utf8_plan_returns_64(self) -> None:
        with temp_path() as tmp:
            plan = tmp / "plan.json"
            plan.write_bytes(b'{"summary": "\xff"}')
            res = subprocess.run(
                [sys.executable, "-IB", str(SCRIPT), "validate-plan", "--plan", str(plan)],
                capture_output=True,
                check=False,
            )
            self.assertEqual(res.returncode, 64)
            self.assertIn(b"cannot read JSON", res.stderr)
            self.assertIn(b"plan.json", res.stderr)
            self.assertNotIn(b"Traceback", res.stderr)

    def test_manifest_includes_nested_manifest_and_rejects_empty(self) -> None:
        with temp_path() as tmp:
            (tmp / "artifact-manifest.json").write_bytes(b"runner manifest")
            nested = tmp / "scratch" / "check" / "artifact-manifest.json"
            nested.parent.mkdir(parents=True)
            content = b"check artifact\n"
            nested.write_bytes(content)

            manifest = ppv.artifact_manifest(tmp)
            self.assertEqual(
                manifest["files"],
                [
                    {
                        "path": "scratch/check/artifact-manifest.json",
                        "sha256": hashlib.sha256(content).hexdigest(),
                        "bytes": len(content),
                    }
                ],
            )

        for own_exists in (False, True):
            with self.subTest(own_exists=own_exists), temp_path() as empty_dir:
                if own_exists:
                    (empty_dir / "artifact-manifest.json").write_bytes(b"runner manifest")
                with self.assertRaisesRegex(ppv.PlanError, "zero files"):
                    ppv.artifact_manifest(empty_dir)


class TestAssessmentModel(unittest.TestCase):
    def test_every_supported_failure_is_retained(self) -> None:
        cases = [
            (),
            ("variant",),
            ("behavior",),
            ("security",),
            ("suite",),
            ("exploit", "variant", "behavior", "regression", "security", "suite"),
        ]
        for failures in cases:
            with self.subTest(failures=failures):
                assessment = ppv.assess_checks(make_evidence(**dict.fromkeys(failures, True)))
                self.assertEqual(assessment["status"], "complete")
                self.assertEqual(assessment["gaps"], [])
                self.assertEqual({item["kind"] for item in assessment["findings"]}, set(failures))
                self.assertTrue(assessment["human_review_required"])
                self.assertEqual(ppv.assessment_exit_code(assessment), int(bool(failures)))

    def test_unrelated_execution_gap_does_not_hide_failures(self) -> None:
        for status in ("timeout", "execution_error"):
            with self.subTest(status=status):
                checks = make_evidence(variant=True, regression=True)
                checks[-1]["runs"]["patched"]["status"] = status  # type: ignore[index]
                assessment = ppv.assess_checks(checks)
                self.assertEqual(assessment["status"], "incomplete")
                self.assertEqual(
                    {item["kind"] for item in assessment["findings"]}, {"variant", "regression"}
                )
                self.assertEqual(len(assessment["gaps"]), 1)
                self.assertEqual(assessment["gaps"][0]["check_id"], "check-suite")
                self.assertIn(status, assessment["gaps"][0]["reason"])
                self.assertEqual(ppv.assessment_exit_code(assessment), 10)

    def test_bad_baseline_and_missing_marker_leave_gaps_not_findings(self) -> None:
        for kind in ("exploit", "variant", "regression", "security", "suite"):
            with self.subTest(bad_baseline=kind):
                checks = [observation(k, base=k != kind, patched=k != kind) for k in ppv.KINDS]
                assessment = ppv.assess_checks(checks)
                self.assertEqual(assessment["status"], "incomplete")
                self.assertEqual(assessment["findings"], [])
                self.assertEqual(assessment["gaps"][0]["check_id"], f"check-{kind}")

        for side in ("base", "patched"):
            for kind in ("exploit", "variant"):
                with self.subTest(side=side, kind=kind):
                    checks = make_evidence(**{kind: True})
                    target = next(c for c in checks if c["kind"] == kind)
                    target["runs"][side]["marker"] = False  # type: ignore[index]
                    assessment = ppv.assess_checks(checks)
                    self.assertEqual(assessment["findings"], [])
                    self.assertIn(f"{side}: marker_missing", assessment["gaps"][0]["reason"])

    def test_failed_control_missing_checks_behavior_diff_and_cleanup_errors(self) -> None:
        for side in ("base", "patched"):
            with self.subTest(control_side=side):
                checks = make_evidence(variant=True, security=True)
                checks[0]["runs"][side]["matched"] = False  # type: ignore[index]
                assessment = ppv.assess_checks(checks)
                self.assertEqual(assessment["findings"], [])
                self.assertEqual(
                    {gap["check_id"] for gap in assessment["gaps"]},
                    {"check-control", "check-variant", "check-security"},
                )

        for incomplete_set in ([], make_evidence()[1:], make_evidence()[:-1]):
            assessment = ppv.assess_checks(incomplete_set)
            self.assertEqual(assessment["status"], "incomplete")
            self.assertIsNone(assessment["gaps"][0]["check_id"])
            self.assertEqual(ppv.assessment_exit_code(assessment), 10)

        checks = make_evidence()
        checks[3]["comparison"]["matched"] = False  # type: ignore[index]
        behavior_assessment = ppv.assess_checks(checks)
        self.assertEqual([item["kind"] for item in behavior_assessment["findings"]], ["behavior"])
        self.assertEqual(behavior_assessment["gaps"], [])

        cleanup_assessment = ppv.assess_checks(
            make_evidence(variant=True), ["could not prune worktrees"]
        )
        self.assertEqual([item["kind"] for item in cleanup_assessment["findings"]], ["variant"])
        self.assertEqual(
            cleanup_assessment["gaps"],
            [{"check_id": None, "reason": "Cleanup failed: could not prune worktrees"}],
        )
        self.assertEqual(ppv.assessment_exit_code(cleanup_assessment), 10)

    def test_markdown_report_renders_scope_findings_and_gaps(self) -> None:
        for level in ("source", "build", "runtime"):
            for outcome in ("pass", "failure", "gap", "mixed"):
                with self.subTest(level=level, outcome=outcome):
                    checks = make_evidence(variant=outcome in {"failure", "mixed"})
                    if outcome in {"gap", "mixed"}:
                        checks[-1]["runs"]["patched"]["status"] = "timeout"  # type: ignore[index]
                    result = {
                        "finding": {"id": "TEST", "summary": "Unsafe markup"},
                        "inputs": {
                            "base_commit": "0" * 40,
                            "patch_sha256": "0" * 64,
                            "evidence_level": level,
                            "submodules": {},
                            "forwarded_env": {},
                        },
                        "checks": checks,
                        "assessment": ppv.assess_checks(checks),
                    }
                    report = ppv.markdown_report(result)
                    self.assertIn(
                        f"Declared evidence level: {level} ({ppv.EVIDENCE_LEVEL_SUMMARIES[level]})",
                        report,
                    )
                    self.assertEqual("All supplied checks passed." in report, outcome == "pass")
                    self.assertEqual(
                        "variant safety assertion still fails" in report,
                        outcome in {"failure", "mixed"},
                    )


class TestSecurityGatesAndValidation(unittest.TestCase):
    def test_plan_rejects_shell_strings_wrappers_and_missing_kinds(self) -> None:
        with temp_path() as tmp:
            repo, _, _ = create_repo(tmp)
            plan_path = tmp / "case" / "plan.json"
            scaffold_case(repo, plan_path)

            value = json.loads(plan_path.read_text(encoding="utf-8"))
            value["checks"][0]["argv"] = "python -c 'import app'"
            with self.assertRaisesRegex(ppv.PlanError, "argv array"):
                ppv.validate_plan(value)

            value = json.loads(plan_path.read_text(encoding="utf-8"))
            value["checks"] = [c for c in value["checks"] if c["kind"] != "variant"]
            with self.assertRaisesRegex(ppv.PlanError, "missing check kinds: variant"):
                ppv.validate_plan(value)

            for missing_key in ("evidence_level", "submodules"):
                value = json.loads(plan_path.read_text(encoding="utf-8"))
                del value[missing_key]
                with self.assertRaisesRegex(ppv.PlanError, missing_key):
                    ppv.validate_plan(value)

        shell_payloads = (
            ["bash", "-c", "make test"],
            ["env", "bash", "-c", "make test"],
            ["/usr/bin/env", "FOO=1", "sh", "-c", "make test"],
            ["env", "-u", "HOME", "sh", "-c", "make test"],
            ["env", "pwsh", "-Command", "Invoke-Build"],
            ["bash", "-xc", "make test"],
            ["/bin/sh", "-ec", "make test"],
            ["/bin/csh", "-c", "make test"],
            ["tcsh", "-c", "make test"],
            ["timeout", "5", "sh", "-c", "make test"],
            ["timeout", "--signal=KILL", "5", "env", "sh", "-c", "make test"],
            ["nohup", "bash", "-c", "make test"],
            ["nice", "-n", "5", "sh", "-c", "make test"],
            ["xargs", "-n", "1", "sh", "-c", "make test"],
            ["stdbuf", "-o0", "sh", "-c", "make test"],
            ["setsid", "bash", "-c", "make test"],
            ["busybox", "sh", "-c", "make test"],
            ["flock", "/tmp/lock", "sh", "-c", "make test"],
            ["/usr/bin/time", "sh", "-c", "make test"],
            ["sudo", "sh", "-c", "make test"],
            ["script", "-qec", "make test | tee out"],
        )
        for argv in shell_payloads:
            with (
                self.subTest(argv=argv),
                self.assertRaisesRegex(ppv.PlanError, "shell command string"),
            ):
                ppv.reject_shell_string(argv, "checks[0].argv")

        for split_argv in (
            ["/usr/bin/env", "-S", "sh -c 'make test'"],
            ["env", "--split-string", "sh -c 'make test'"],
            ["env", "--split-string=sh -c 'make test'"],
        ):
            with self.assertRaisesRegex(ppv.PlanError, "split-string"):
                ppv.reject_shell_string(split_argv, "checks[0].argv")

        for allowed in (
            [sys.executable, "-c", "import app"],
            ["env", "PYTHONPATH=.", sys.executable, "-m", "unittest"],
            ["./scripts/run-suite.sh"],
        ):
            ppv.reject_shell_string(allowed, "checks[0].argv")

    def test_allow_env_and_stable_env_ban_credentials_and_hijack_vars(self) -> None:
        creds = (
            "AWS_SECRET_ACCESS_KEY",
            "GITHUB_TOKEN",
            "GITHUB_PAT",
            "NPM_AUTH",
            "DB_PASSWORD",
            "DB_PASS",
            "ENCRYPTION_KEY",
            "SIGNING_KEY",
            "AUTH_HEADER",
        )
        for name in creds:
            with (
                mock.patch.dict(os.environ, {name: "sensitive"}),
                self.assertRaisesRegex(ppv.PlanError, "reads as a credential"),
            ):
                ppv.resolve_forwarded_env([name])

        for name in ("LD_PRELOAD", "BASH_ENV", "NODE_OPTIONS", "GIT_SSH_COMMAND"):
            with (
                mock.patch.dict(os.environ, {name: "/tmp/evil"}),
                self.assertRaisesRegex(ppv.PlanError, "changes which code runs"),
            ):
                ppv.resolve_forwarded_env([name])

        for name in ("TZ", "LC_ALL", "PYTHONHASHSEED", "PPV_SIDE", "PPV_SCRATCH"):
            with (
                mock.patch.dict(os.environ, {name: "host-value"}),
                self.assertRaisesRegex(ppv.PlanError, "reserves or fixes"),
            ):
                ppv.resolve_forwarded_env([name])

        with mock.patch.dict(
            os.environ,
            {
                "JAVA_HOME": "/opt/jdk",
                "GIT_AUTHOR_NAME": "Fixture",
                "AWS_SECRET_ACCESS_KEY": "do-not-forward",
                "PATH": "/fixture/bin",
            },
            clear=False,
        ):
            self.assertEqual(
                ppv.resolve_forwarded_env(["JAVA_HOME", "GIT_AUTHOR_NAME", "JAVA_HOME"]),
                {"JAVA_HOME": "/opt/jdk", "GIT_AUTHOR_NAME": "Fixture"},
            )
            os.environ.pop("DEFINITELY_UNSET_HOST_VAR", None)
            with self.assertRaisesRegex(ppv.PlanError, "not set in this environment"):
                ppv.resolve_forwarded_env(["DEFINITELY_UNSET_HOST_VAR"])
            with self.assertRaisesRegex(ppv.PlanError, "not a valid variable name"):
                ppv.resolve_forwarded_env(["not-a-name"])

            env = ppv.stable_env({"LC_ALL": "host-locale", "CASE_VALUE": "explicit"})
            self.assertEqual(env["PATH"], "/fixture/bin")
            self.assertEqual(env["CASE_VALUE"], "explicit")
            self.assertEqual(env["LC_ALL"], "C")
            self.assertNotIn("AWS_SECRET_ACCESS_KEY", env)

    def test_marker_must_be_a_bare_stdout_line(self) -> None:
        with temp_path() as tmp:
            accepted = tmp / "ok.stdout"
            accepted.write_bytes(b"setting up\nPPV_REACHED\n")
            self.assertTrue(ppv.marker_present(accepted))

            for content in (
                b"  File \"<string>\", line 1\n    print('PPV_REACHED') NOT_VALID\nSyntaxError: invalid\n",
                b"usage: harness [--emit PPV_REACHED]\n",
                b"prefixPPV_REACHEDsuffix\n",
            ):
                echoed = tmp / "echo.stdout"
                echoed.write_bytes(content)
                self.assertFalse(ppv.marker_present(echoed))


class TestRunnerEndToEnd(unittest.TestCase):
    def test_ref_and_binary_patch_file_modes_plus_overwrite_refusal(self) -> None:
        with temp_path() as tmp:
            repo, base, _patched = create_repo(tmp)
            # Plant a binary asset in a second commit to exercise binary SHA-256 diff pinning.
            (repo / "asset.bin").write_bytes(b"\x00\x01\xfe\xffpatched-binary")
            git(repo, "add", "asset.bin")
            git(repo, "commit", "-q", "-m", "add binary asset")
            patched_bin = git(repo, "rev-parse", "HEAD")

            plan = tmp / "case" / "plan.json"
            scaffold_case(repo, plan)

            # Overwriting an existing plan.json must fail closed with exit 64.
            collision = run_cmd(
                sys.executable,
                "-IB",
                str(SCRIPT),
                "scaffold",
                "--repo",
                str(repo),
                "--base-ref",
                "vulnerable",
                "--patched-ref",
                "HEAD",
                "--finding-id",
                "TEST-1",
                "--finding-summary",
                "duplicate",
                "--evidence-level",
                "source",
                "--output",
                str(plan),
                check=False,
            )
            self.assertEqual(collision.returncode, 64)
            self.assertIn("refusing to overwrite existing plan", collision.stderr)

            first = tmp / "first"
            second = tmp / "second"
            self.assertEqual(run_case(plan, first).returncode, 0)
            self.assertEqual(run_case(plan, second).returncode, 0)

            # Re-running into a non-empty results directory must fail closed with exit 64.
            reuse = run_case(plan, first)
            self.assertEqual(reuse.returncode, 64)
            self.assertIn("non-empty directory", reuse.stderr)

            for name in ("result.json", "report.md", "artifact-manifest.json"):
                self.assertEqual((first / name).read_bytes(), (second / name).read_bytes())

            # Binary patch-file mode applies in isolated worktrees without touching user checkout.
            patch_file = tmp / "fix.patch"
            patch_file.write_bytes(
                subprocess.run(
                    ["git", "diff", "--binary", "--full-index", base, patched_bin, "--"],
                    cwd=repo,
                    stdout=subprocess.PIPE,
                    check=True,
                ).stdout
            )
            patch_plan = tmp / "patch-case" / "plan.json"
            value = scaffold_case(repo, patch_plan, patch_file=patch_file)
            value["checks"][0]["argv"] = [
                sys.executable,
                "-B",
                "-c",
                "import app; assert app.sanitize('safe') == 'safe'",
            ]
            value["checks"][5]["argv"] = [
                sys.executable,
                "-B",
                "-c",
                (
                    "import pathlib; p = pathlib.Path('asset.bin'); "
                    "assert not p.exists() or p.read_bytes().startswith(b'\\x00\\x01\\xfe\\xff')"
                ),
            ]
            patch_plan.write_text(
                json.dumps(value, indent=2, sort_keys=True) + "\n", encoding="utf-8"
            )
            self.assertEqual(run_case(patch_plan, tmp / "patch-results").returncode, 0)
            self.assertEqual(git(repo, "status", "--short"), "")

            # Mutating the binary patch file after scaffold breaks the SHA-256 pin (exit 64).
            patch_file.write_bytes(patch_file.read_bytes() + b"\n")
            tampered = run_case(patch_plan, tmp / "tampered-results")
            self.assertEqual(tampered.returncode, 64)
            self.assertIn("patch", tampered.stderr.lower())

            # Moving the patched ref after scaffold fails closed (exit 64).
            (repo / "README.md").write_text("move ref\n", encoding="utf-8")
            git(repo, "add", "README.md")
            git(repo, "commit", "-q", "-m", "move HEAD")
            moved = run_case(plan, tmp / "moved-results")
            self.assertEqual(moved.returncode, 64)
            self.assertIn("patched ref moved", moved.stderr)

    def test_anti_oracle_side_blinding_layers(self) -> None:
        with temp_path() as tmp:
            repo, _, _ = create_repo(tmp)
            plan_path = tmp / "case" / "plan.json"
            scaffold_case(repo, plan_path)

            # Layer 1: Plan validator rejects {side} and PPV_SIDE on exploit/variant, allows on suite.
            for mutator in (
                lambda c: c.update(
                    {"argv": [sys.executable, "-c", "import os; os.environ['PPV_SIDE']"]}
                ),
                lambda c: c.update({"env": {"WHICH": "{side}"}}),
            ):
                val = json.loads(plan_path.read_text(encoding="utf-8"))
                mutator(next(c for c in val["checks"] if c["kind"] == "exploit"))
                with self.assertRaisesRegex(ppv.PlanError, "may not reference the revision"):
                    ppv.validate_plan(val)

            val = json.loads(plan_path.read_text(encoding="utf-8"))
            next(c for c in val["checks"] if c["kind"] == "suite")["env"] = {"WHICH": "{side}"}
            ppv.validate_plan(val)

            # Layers 2-6: Runtime env withholding, random checkout leaf, anonymous/random fd paths,
            # isolated PPV_SCRATCH, isolated PPV_PLAN_DIR (excluding plan.json & prior results),
            # and separate checkout ancestor roots.
            probe = plan_path.parent / "probe.py"
            probe.write_text(
                "import os, pathlib, re, sys\n"
                "try:\n"
                "    fd1 = os.readlink('/proc/self/fd/1')\n"
                "except OSError:\n"
                "    fd1 = ''\n"
                "print('PPV_REACHED', flush=True)\n"
                "assert 'PPV_SIDE' not in os.environ, 'PPV_SIDE leaked'\n"
                "assert pathlib.Path(os.environ['PPV_CHECKOUT']).name not in {'base', 'patched'}\n"
                "assert not re.search(r'-(base|patched)\\.(stdout|stderr)$', fd1)\n"
                "pdir = pathlib.Path(os.environ['PPV_PLAN_DIR'])\n"
                "assert not (pdir / 'plan.json').exists(), 'plan.json leaked into plan_dir'\n"
                "marker = pathlib.Path(os.environ['PPV_SCRATCH'], 'seen')\n"
                "seen_scratch = marker.exists()\n"
                "marker.write_text('x')\n"
                "plan_marker = pdir / 'seen'\n"
                "seen_plan = plan_marker.exists()\n"
                "plan_marker.write_text('x')\n"
                "anc = pathlib.Path(os.environ['PPV_CHECKOUT']).parent.parent / sys.argv[1]\n"
                "seen_anc = anc.exists()\n"
                "anc.write_text('x')\n"
                "sys.exit(0 if (seen_scratch or seen_plan or seen_anc) else 1)\n",
                encoding="utf-8",
            )
            val = json.loads(plan_path.read_text(encoding="utf-8"))
            for check in val["checks"]:
                if check["kind"] in {"exploit", "variant"}:
                    check["argv"] = [sys.executable, "-IB", "{plan_dir}/probe.py", check["id"]]
            plan_path.write_text(
                json.dumps(val, indent=2, sort_keys=True) + "\n", encoding="utf-8"
            )

            out = tmp / "results"
            # Because no side can observe prior state, both base and patched exit 1 -> findings!
            self.assertEqual(run_case(plan_path, out).returncode, 1)
            result = json.loads((out / "result.json").read_text(encoding="utf-8"))
            self.assertEqual(
                {item["kind"] for item in result["assessment"]["findings"]}, {"exploit", "variant"}
            )
            for check in result["checks"]:
                if check["kind"] in {"exploit", "variant"}:
                    self.assertEqual(check["runs"]["base"]["exit_code"], 1)
                    self.assertEqual(check["runs"]["patched"]["exit_code"], 1)
                    self.assertNotEqual(
                        check["runs"]["base"]["scratch"], check["runs"]["patched"]["scratch"]
                    )

    def test_helper_archiving_and_external_argv_files_hashing(self) -> None:
        with temp_path() as tmp:
            repo, _, _ = create_repo(tmp)
            plan_path = tmp / "case" / "plan.json"
            value = scaffold_case(repo, plan_path)

            helper = plan_path.parent / "helper.py"
            helper_bytes = (
                b"import pathlib, sys\nassert pathlib.Path(sys.argv[1]).read_text() == 'PRIVATE'\n"
            )
            helper.write_bytes(helper_bytes)
            secret = tmp / "external-secret.txt"
            secret.write_text("PRIVATE", encoding="utf-8")

            value["checks"][0]["argv"] = [
                sys.executable,
                "-IB",
                "{plan_dir}/helper.py",
                str(secret),
            ]
            plan_path.write_text(
                json.dumps(value, indent=2, sort_keys=True) + "\n", encoding="utf-8"
            )

            out = tmp / "results"
            self.assertEqual(run_case(plan_path, out).returncode, 0)
            result = json.loads((out / "result.json").read_text(encoding="utf-8"))
            control = result["checks"][0]
            helper_sha = hashlib.sha256(helper_bytes).hexdigest()
            secret_sha = hashlib.sha256(b"PRIVATE").hexdigest()

            for side in ("base", "patched"):
                files = {rec["index"]: rec for rec in control["runs"][side]["argv_files"]}
                self.assertEqual(files[2]["sha256"], helper_sha)
                self.assertEqual((out / files[2]["artifact"]).read_bytes(), helper_bytes)
                # SEC-09: external files outside controlled roots are rejected BEFORE reading/hashing
                self.assertIsNone(files[3]["sha256"])
                self.assertIsNone(files[3]["artifact"])
                self.assertIn("outside the isolated", files[3]["archive_reason"])
            self.assertFalse((out / "helpers" / secret_sha).exists())

            # SEC-09: symlinks inside plan_dir or checkout (pointing outside OR inside roots) are rejected before read/hash
            ext_link = plan_path.parent / "escape-link.txt"
            ext_link.symlink_to(secret)
            in_link = plan_path.parent / "internal-link.py"
            in_link.symlink_to(helper)
            symlink_records = ppv.archive_argv_files(
                [sys.executable, str(ext_link), str(in_link)],
                ["python3", "{plan_dir}/escape-link.txt", "{plan_dir}/internal-link.py"],
                cwd=plan_path.parent,
                env={"PATH": ""},
                evidence=tmp / "symlink-ev",
                archive_roots=(plan_path.parent,),
            )
            by_idx = {rec["index"]: rec for rec in symlink_records}
            self.assertIsNone(by_idx[1]["sha256"])
            self.assertIsNone(by_idx[1]["artifact"])
            self.assertIn("outside the isolated", by_idx[1]["archive_reason"])
            self.assertIsNone(by_idx[2]["sha256"])
            self.assertIsNone(by_idx[2]["artifact"])
            self.assertEqual(by_idx[2]["archive_reason"], "symlink argument rejected")

    def test_lazy_suite_baseline_attribution(self) -> None:
        cases = [
            ("import app; assert app.sanitize('safe') == 'safe'", 0, False, False),
            ("import app; assert app.sanitize('<') == '<'", 1, True, True),
            ("raise AssertionError('fails on both revisions')", 10, True, False),
        ]
        for code, expected_rc, expect_base, expect_finding in cases:
            with self.subTest(code=code), temp_path() as tmp:
                repo, _, _ = create_repo(tmp)
                plan_path = tmp / "case" / "plan.json"
                value = scaffold_case(repo, plan_path)
                value["checks"][-1].update(argv=[sys.executable, "-B", "-c", code], timeout_seconds=5)
                plan_path.write_text(json.dumps(value), encoding="utf-8")
                out = tmp / "results"
                completed = run_case(plan_path, out)
                self.assertEqual(completed.returncode, expected_rc, completed.stderr)
                result = json.loads((out / "result.json").read_text(encoding="utf-8"))
                suite = result["checks"][-1]
                self.assertEqual("base" in suite["runs"], expect_base)
                self.assertEqual(bool(result["assessment"]["findings"]), expect_finding)

    def test_worktree_owner_leases_concurrent_runs_and_offline_submodules(self) -> None:
        with temp_path() as tmp:
            repo, _, _ = create_repo(tmp)
            # Active owner lease blocks stale classification until closed.
            leased = tmp / "leased-wt"
            git(repo, "worktree", "add", "-q", "--detach", str(leased), "HEAD")
            owner = ppv.acquire_worktree_owner(repo)
            git(
                repo,
                "worktree",
                "lock",
                "--reason",
                f"{ppv.WORKTREE_LOCK_REASON_PREFIX}{owner.token}",
                str(leased),
            )
            self.assertNotIn(str(leased), ppv.stale_validator_worktrees(repo))
            ppv.close_worktree_owner(owner)
            shutil.rmtree(leased)
            with ppv.worktree_metadata_lock(repo):
                ppv.unlock_stale_validator_worktrees(repo)
            self.assertEqual(git(repo, "worktree", "list", "--porcelain").count("worktree "), 1)

            # Concurrent runs share repository safely.
            plan_path = tmp / "case" / "plan.json"
            scaffold_case(repo, plan_path)
            procs = [
                subprocess.Popen(
                    [
                        sys.executable,
                        "-IB",
                        str(SCRIPT),
                        "run",
                        "--plan",
                        str(plan_path),
                        "--output",
                        str(tmp / f"res-{idx}"),
                    ],
                    text=True,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                )
                for idx in range(2)
            ]
            outcomes = [p.communicate(timeout=30) + (p.returncode,) for p in procs]
            self.assertTrue(all(rc == 0 for _, _, rc in outcomes), str(outcomes))
            self.assertEqual(git(repo, "worktree", "list", "--porcelain").count("worktree "), 1)

        # Offline submodule gitlink patch materialization without network fetch.
        with temp_path() as sub_tmp:
            submodule = sub_tmp / "library"
            submodule.mkdir()
            git(submodule, "init", "-q", "-b", "main")
            git(submodule, "config", "user.name", "Fixture")
            git(submodule, "config", "user.email", "fixture@example.invalid")
            (submodule / "app.py").write_text(
                "def sanitize(value):\n    if value is None:\n        return None\n    return value\n",
                encoding="utf-8",
            )
            git(submodule, "add", "app.py")
            git(submodule, "commit", "-q", "-m", "vulnerable")
            sub_base = git(submodule, "rev-parse", "HEAD")
            (submodule / "app.py").write_text(
                "def sanitize(value):\n"
                "    if value is None:\n        return None\n"
                "    return value.replace('<', '&lt;')\n",
                encoding="utf-8",
            )
            git(submodule, "commit", "-qam", "fix")
            sub_fixed = git(submodule, "rev-parse", "HEAD")

            parent = sub_tmp / "parent"
            parent.mkdir()
            git(parent, "init", "-q", "-b", "main")
            git(parent, "config", "user.name", "Fixture")
            git(parent, "config", "user.email", "fixture@example.invalid")
            git(
                parent,
                "-c",
                "protocol.file.allow=always",
                "submodule",
                "add",
                "-q",
                "--name",
                "mylib",
                str(submodule),
                "vendor/library",
            )
            git(parent / "vendor/library", "checkout", "-q", sub_base)
            git(
                parent,
                "config",
                "-f",
                ".gitmodules",
                "submodule.mylib.url",
                "https://example.invalid/must-not-fetch.git",
            )
            git(parent, "add", ".gitmodules", "vendor/library")
            git(parent, "commit", "-q", "-m", "pin vulnerable submodule")
            git(parent, "tag", "vulnerable")

            git(parent / "vendor/library", "checkout", "-q", sub_fixed)
            git(parent, "add", "vendor/library")
            gitlink_patch = sub_tmp / "gitlink.patch"
            gitlink_patch.write_bytes(
                subprocess.run(
                    ["git", "diff", "--cached", "--binary", "--full-index", "--"],
                    cwd=parent,
                    stdout=subprocess.PIPE,
                    check=True,
                ).stdout
            )
            git(parent, "reset", "-q", "--hard", "HEAD")
            git(parent / "vendor/library", "checkout", "-q", sub_base)

            sub_plan = sub_tmp / "case" / "plan.json"
            val = scaffold_case(parent, sub_plan, patch_file=gitlink_patch)
            self.assertEqual(val["submodules"], ["vendor/library"])
            for check in val["checks"]:
                check["cwd"] = "vendor/library"
            sub_plan.write_text(json.dumps(val, indent=2, sort_keys=True) + "\n", encoding="utf-8")

            sub_out = sub_tmp / "results"
            completed = run_case(sub_plan, sub_out)
            self.assertEqual(completed.returncode, 0, completed.stderr)
            recorded = json.loads((sub_out / "result.json").read_text(encoding="utf-8"))
            self.assertEqual(
                recorded["inputs"]["submodules"],
                {"vendor/library": {"base_commit": sub_base, "patched_commit": sub_fixed}},
            )


class TestValidatePatchWorkflowContract(unittest.TestCase):
    def test_skill_and_reference_attribution_and_links(self) -> None:
        self.assertTrue(SKILL_MD.is_file(), f"missing {SKILL_MD}")
        self.assertTrue(EVIDENCE_MODEL.is_file(), f"missing {EVIDENCE_MODEL}")
        notice_file = PLUGIN_ROOT / "NOTICE"
        self.assertTrue(notice_file.is_file(), f"missing {notice_file}")
        skill_text = SKILL_MD.read_text(encoding="utf-8")
        self.assertIn("name: patch-validation", skill_text)
        self.assertIn("license: CC-BY-SA-4.0", skill_text)
        self.assertNotIn("allowed-tools:", skill_text)
        self.assertNotIn("Attribution:", skill_text)
        self.assertIn("[evidenceModel.md](references/evidenceModel.md)", skill_text)
        self.assertIn("mitosis:validate-patch", skill_text)
        self.assertIn("mitosis:code-review", skill_text)
        self.assertIsNone(PERSONAL_HOME_RE.search(skill_text))
        ref_text = EVIDENCE_MODEL.read_text(encoding="utf-8")
        self.assertNotIn("Attribution:", ref_text)
        self.assertIsNone(PERSONAL_HOME_RE.search(ref_text))
        notice_text = notice_file.read_text(encoding="utf-8")
        self.assertIn("post-patch-validation", notice_text)
        self.assertIn("CC BY-SA 4.0", notice_text)

    def test_workflow_structural_invariants_and_syntax(self) -> None:
        self.assertIsNotNone(shutil.which("node"), "node is required for workflow verification")
        self.assertTrue(WORKFLOW.is_file(), f"missing {WORKFLOW}")
        text = WORKFLOW.read_text(encoding="utf-8")

        self.assertIn("SPDX-License-Identifier: CC-BY-SA-4.0", text)
        self.assertIn("149d7b21f4067765b82e67029730b42d228ef4b4", text)

        end = META_END_RE.search(text)
        self.assertIsNotNone(end, "export const meta must close with '}' at column 0")
        assert end is not None
        body = text[end.end() :]

        with temp_path() as tmp:
            wrapped = tmp / "validate-patch.check.mjs"
            wrapped.write_text(
                f"async function __wf(args, log, phase, agent, parallel) {{\n{body}\n}}\n",
                encoding="utf-8",
            )
            chk = subprocess.run(
                ["node", "--check", str(wrapped)], text=True, capture_output=True, check=False
            )
            self.assertEqual(chk.returncode, 0, chk.stderr)

        meta_block = text[text.index("phases: [") : text.index("  ],", text.index("phases: ["))]
        declared = re.findall(r"title: '([^']+)'", meta_block)
        called = re.findall(r"^phase\('([^']+)'\)$", text, flags=re.MULTILINE)
        self.assertEqual(declared, ["Inventory", "Coverage", "Plan", "Execute", "Review"])
        self.assertEqual(called, declared)

        fragments = text.split("agent(")[1:]
        self.assertEqual(len(fragments), 5, "expected five fixed agent call sites")
        for frag in fragments:
            before_next = frag.split("agent(", 1)[0]
            self.assertIn("{ schema:", before_next)
            self.assertIn("phase:", before_next)
            self.assertNotRegex(before_next, r"\btools\s*:")

        self.assertGreaterEqual(text.count("additionalProperties: false"), 6)
        self.assertEqual(text.count("disallowedTools: ['Bash', 'Edit', 'Write']"), 2)
        self.assertIn("REVIEW_OUTCOME_SCHEMA", text)
        self.assertIn("human_review_required: { type: 'boolean', const: true }", text)
        self.assertIn("const status = finalStatus(execution.assessment, reviews)", text)
        self.assertIn("assessment: execution.assessment", text)

        for banned in (
            "Math.random",
            "Date.now",
            "new Date",
            "Promise.race",
            "double-check",
            "mitosis:mitosis:",
        ):
            self.assertNotIn(banned, text)
        self.assertIsNone(PERSONAL_HOME_RE.search(text))
        self.assertIsNone(re.search(r"\$\{CLAUDE_PLUGIN_ROOT\}", text))

    def test_workflow_runtime_logic_slug_runner_fallback_and_rerun_workdir(self) -> None:
        node_driver = r"""
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const file = process.argv[1];
const pluginRoot = process.argv[2];
const src = fs.readFileSync(file, 'utf8');
const end = /^}$/m.exec(src);
assert.ok(end);
const body = src.slice(end.index + end[0].length);
const run = vm.runInNewContext(`(async function(args, log, phase, agent, parallel) {\n${body}\n})`);

(async () => {
  // 1. Untrusted runnerScript MUST halt BLOCKED (never fall back to CWD-relative script!)
  const untrustedRes = await run(
    JSON.stringify({ finding: 'bug-1', baseRef: 'v1.0.0', patchRef: 'HEAD', pluginRoot }),
    () => {},
    () => {},
    async (_prompt, opts) => {
      if (opts.label === 'inventory') {
        return {
          planPath: '.scratch/workflows/validate-patch/bug-1-v1-0-0-HEAD/plan.json',
          runnerPy: 'python3 -IB',
          runnerScript: '/tmp/untrusted-repo/evil.py',
        };
      }
      throw new Error('must not proceed past inventory on untrusted runner: ' + opts.label);
    },
    tasks => Promise.all(tasks.map(t => t())),
  );
  assert.equal(untrustedRes.status, 'BLOCKED');

  // 2. Traversal planPath ('../outside/plan.json') MUST halt BLOCKED
  const traversalRes = await run(
    JSON.stringify({ finding: 'bug-1', baseRef: 'v1.0.0', patchRef: 'HEAD', pluginRoot }),
    () => {},
    () => {},
    async (_prompt, opts) => {
      if (opts.label === 'inventory') {
        return {
          planPath: '../outside/plan.json',
          runnerPy: 'python3 -IB',
          runnerScript: pluginRoot.replace(/\\/g, '/') + '/skills/patch-validation/scripts/post_patch_validation.py',
        };
      }
      throw new Error('must not proceed past inventory on traversal planPath');
    },
    tasks => Promise.all(tasks.map(t => t())),
  );
  assert.equal(traversalRes.status, 'BLOCKED');

  // 3. JSON string input + FNV-1a slug + trusted runnerScript + activeWorkdir derivation on -r1
  const prompts = {};
  const assessment = {
    status: 'incomplete',
    findings: [{ check_id: 'v1', kind: 'variant', message: 'Variant still fails.' }],
    gaps: [{ check_id: 's1', reason: 'Suite timed out.' }],
    human_review_required: true,
  };
  const snap = JSON.stringify(assessment);
  const trustedScript = pluginRoot.replace(/\\/g, '/') + '/skills/patch-validation/scripts/post_patch_validation.py';
  let collidedDir = '';

  const res = await run(
    JSON.stringify({
      finding: 'A very long security finding title exceeding forty characters ../escape',
      baseRef: 'v1.0.0',
      patchRef: 'HEAD',
      pluginRoot,
    }),
    () => {},
    () => {},
    async (prompt, opts) => {
      prompts[opts.label] = prompt;
      if (opts.label === 'inventory') {
        const m = prompt.match(/(\.scratch\/workflows\/validate-patch\/[A-Za-z0-9_-]+)\/plan\.json/);
        assert.ok(m, 'expected default slug workdir in inventory prompt');
        collidedDir = m[1] + '-r1';
        return {
          planPath: collidedDir + '/plan.json',
          runnerPy: 'python3 -IB',
          runnerScript: trustedScript,
        };
      }
      if (opts.label.startsWith('coverage:')) {
        assert.deepEqual(Array.from(opts.disallowedTools), ['Bash', 'Edit', 'Write']);
        return { lens: opts.label, observations: [], proposals: [] };
      }
      if (opts.label === 'plan') {
        return { complete: true, planPath: collidedDir + '/plan.json', allowEnv: ['JAVA_HOME', 'BAD;INJECT'] };
      }
      if (opts.label === 'execute') {
        return {
          hasResult: true,
          assessment,
          evidenceLevel: 'runtime',
          resultPath: collidedDir + '/results/result.json',
          reportPath: collidedDir + '/results/report.md',
        };
      }
      if (opts.label.startsWith('review:')) {
        assert.deepEqual(Array.from(opts.disallowedTools), ['Bash', 'Edit', 'Write']);
        return { lens: opts.label, approved: false, concerns: ['Untested path'], evidenceRead: ['result.json'] };
      }
      throw new Error('unexpected agent label: ' + opts.label);
    },
    tasks => Promise.all(tasks.map(t => t())),
  );

  assert.equal(res.status, 'NEEDS_REPAIR');
  assert.equal(JSON.stringify(res.assessment), snap);
  assert.ok(prompts.plan.includes("python3 -IB '" + trustedScript + "'"));
  assert.ok(prompts.plan.includes(collidedDir + '/checks'));
  assert.ok(prompts.execute.includes(collidedDir + '/results'));
  assert.ok(prompts.execute.includes('--allow-env JAVA_HOME'));
  assert.ok(!prompts.execute.includes('BAD;INJECT'));
  assert.ok(prompts['review:surface-completeness'].includes(collidedDir + '/results'));

  // 4. Malformed brace-prefixed finding degrades safely to bare finding (missing baseRef -> BLOCKED)
  let agentCount = 0;
  const blocked = await run('{not valid json', () => {}, () => {}, async () => { agentCount++; }, () => []);
  assert.equal(blocked.status, 'BLOCKED');
  assert.equal(agentCount, 0);
})().catch(err => {
  console.error(err);
  process.exit(1);
});
"""
        proc = subprocess.run(
            ["node", "-e", node_driver, str(WORKFLOW), str(PLUGIN_ROOT)],
            text=True,
            capture_output=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr or proc.stdout)

if __name__ == "__main__":
    unittest.main()
