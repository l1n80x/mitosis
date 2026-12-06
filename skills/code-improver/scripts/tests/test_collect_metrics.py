# SPDX-License-Identifier: CC-BY-SA-4.0
# Adapted from Trail of Bits' code-improver plugin (`scripts/test_collect_metrics.py`, v1.0.3 @
# 149d7b21f4067765b82e67029730b42d228ef4b4, by Paweł Płatek —
# https://github.com/trailofbits/skills/tree/149d7b21f4067765b82e67029730b42d228ef4b4/plugins/code-improver).
# Mitosis adaptations: ported from pytest to Python stdlib `unittest` with `sys.path`
# bootstrap for `unittest discover`, plus unit tests for `.scratch` / `.skill-improver`
# exclusion, `diff_dir` exclusion under `--scope '**'`, and `mitosis: ... ceiling:`
# preservation.
"""CLI and unit tests for collect_metrics.py.

The collector's contract is that inspecting zero items fails: every test that plants
nothing asserts exit 2, and every counting metric is proven against a specimen that
contains the thing being counted, so a collector that stopped matching anything cannot
stay green.
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import collect_metrics

SCRIPT = Path(collect_metrics.__file__).resolve()


def run_cli(*argv: str, cwd: Path | None = None) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-IB", str(SCRIPT), *argv],
        capture_output=True,
        text=True,
        cwd=cwd,
        check=False,
    )


def make_ledger(tmp_path: Path, **overrides: object) -> Path:
    ledger = {
        "version": 1,
        "target": "/repo/plugins/demo/skills/demo",
        "scope": ["plugins/demo/**"],
        "rounds": [
            {
                "round": 1,
                "type": "review",
                "open": {"critical": 1, "major": 0, "minor": 1, "info": 0},
            },
            {
                "round": 1,
                "type": "fix",
                "verdicts": {"fixed": 1, "rejected": 1, "deferred": 0},
                "failed": False,
            },
            {
                "round": 2,
                "type": "review",
                "open": {"critical": 0, "major": 0, "minor": 1, "info": 0},
            },
        ],
        "findings": {
            "a.md:3:dangling-reference": {
                "status": "fixed",
                "severity": "critical",
                "rounds_seen": [1],
                "refiled_after_verdict": 0,
            },
            "a.md:1:non-gerund-name": {
                "status": "rejected",
                "severity": "major",
                "rounds_seen": [1],
                "refiled_after_verdict": 2,
            },
            "a.md:40:verbose-line": {
                "status": "open",
                "severity": "minor",
                "rounds_seen": [1, 2, 3, 7],
                "refiled_after_verdict": 0,
            },
        },
        "result": {"converged": True, "capped": False, "escalation": None, "halted": ""},
    }
    ledger.update(overrides)
    path = tmp_path / "ledger.json"
    path.write_text(json.dumps(ledger), encoding="utf-8")
    return path


def read_metrics(tmp_path: Path) -> dict[str, object]:
    return json.loads((tmp_path / "metrics.json").read_text(encoding="utf-8"))


def git_run(repo: Path, *argv: str) -> None:
    subprocess.run(["git", "-C", str(repo), *argv], capture_output=True, check=True)


def make_repo(tmp_path: Path) -> tuple[Path, str]:
    repo = tmp_path / "repo"
    (repo / "plugins/demo/skills/demo").mkdir(parents=True)
    (repo / "plugins/demo/skills/demo/SKILL.md").write_text("clean content\n", encoding="utf-8")
    (repo / "outside.md").write_text("out of scope\n", encoding="utf-8")
    git_run(repo.parent, "init", "-q", str(repo))
    git_run(repo, "add", "-A")
    git_run(
        repo,
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "commit",
        "-qm",
        "baseline",
    )
    sha = subprocess.run(
        ["git", "-C", str(repo), "rev-parse", "HEAD"],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    return repo, sha


class CollectMetricsTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp_path = Path(self._tmp.name)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    # ---------------------------------------------------------------- zero-items guards

    def test_missing_ledger_fails(self) -> None:
        proc = run_cli(
            "--ledger", str(self.tmp_path / "absent.json"), "--out", str(self.tmp_path / "m.json")
        )
        self.assertEqual(proc.returncode, 2)
        self.assertIn("ledger not found", proc.stderr)
        self.assertFalse((self.tmp_path / "m.json").exists())

    def test_unparseable_ledger_fails(self) -> None:
        bad = self.tmp_path / "ledger.json"
        bad.write_text("{nope", encoding="utf-8")
        proc = run_cli("--ledger", str(bad), "--out", str(self.tmp_path / "m.json"))
        self.assertEqual(proc.returncode, 2)
        self.assertIn("not valid JSON", proc.stderr)

    def test_zero_rounds_fails(self) -> None:
        ledger = make_ledger(self.tmp_path, rounds=[])
        proc = run_cli("--ledger", str(ledger), "--out", str(self.tmp_path / "m.json"))
        self.assertEqual(proc.returncode, 2)
        self.assertIn("zero rounds", proc.stderr)

    def test_missing_result_block_fails(self) -> None:
        ledger = make_ledger(self.tmp_path, result=None)
        proc = run_cli("--ledger", str(ledger), "--out", str(self.tmp_path / "m.json"))
        self.assertEqual(proc.returncode, 2)
        self.assertIn("no result block", proc.stderr)

    def test_scope_matching_zero_files_fails(self) -> None:
        ledger = make_ledger(self.tmp_path)
        repo, _sha = make_repo(self.tmp_path)
        proc = run_cli(
            "--ledger",
            str(ledger),
            "--out",
            str(self.tmp_path / "m.json"),
            "--repo",
            str(repo),
            "--scope",
            "does-not-exist/**",
        )
        self.assertEqual(proc.returncode, 2)
        self.assertIn("matched zero files", proc.stderr)

    def test_scope_without_repo_fails(self) -> None:
        ledger = make_ledger(self.tmp_path)
        proc = run_cli(
            "--ledger", str(ledger), "--out", str(self.tmp_path / "m.json"), "--scope", "plugins/**"
        )
        self.assertEqual(proc.returncode, 2)
        self.assertIn("--scope needs --repo", proc.stderr)

    # ---------------------------------------------------------------- ledger metrics

    def test_ledger_metrics(self) -> None:
        ledger = make_ledger(self.tmp_path)
        proc = run_cli(
            "--ledger", str(ledger), "--out", str(self.tmp_path / "metrics.json"), "--tokens", "4321"
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        metrics = read_metrics(self.tmp_path)
        self.assertEqual(metrics["rounds_used"], 2)
        self.assertEqual(metrics["fix_rounds"], 1)
        self.assertIs(metrics["converged"], True)
        self.assertIs(metrics["ended_on_unreviewed_fix"], False)
        self.assertEqual(metrics["refiled_after_verdict"], 2)
        # rounds_seen [1, 2, 3, 7]: the longest consecutive run is 1..3.
        self.assertEqual(metrics["max_consecutive_rounds_same_finding"], 3)
        self.assertEqual(metrics["open_blocking"], 0)
        self.assertEqual(metrics["open_minor"], 1)
        self.assertEqual(metrics["subagent_tokens"], 4321)

    def test_ended_on_unreviewed_fix(self) -> None:
        ledger = make_ledger(
            self.tmp_path,
            rounds=[
                {"round": 1, "type": "review", "open": {}},
                {"round": 1, "type": "fix", "verdicts": {}, "failed": False},
            ],
            result={"converged": False, "capped": True, "escalation": None, "halted": ""},
        )
        proc = run_cli("--ledger", str(ledger), "--out", str(self.tmp_path / "metrics.json"))
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIs(read_metrics(self.tmp_path)["ended_on_unreviewed_fix"], True)

    # ---------------------------------------------------------------- narration

    def test_narration_counted_and_clean_tree_is_zero(self) -> None:
        ledger = make_ledger(self.tmp_path)
        repo, _sha = make_repo(self.tmp_path)
        proc = run_cli(
            "--ledger",
            str(ledger),
            "--out",
            str(self.tmp_path / "metrics.json"),
            "--repo",
            str(repo),
            "--scope",
            "plugins/demo/**",
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(read_metrics(self.tmp_path)["narration_hits_final"], 0)

        # The counter is proven against a specimen: planted narration must be found.
        planted = repo / "plugins/demo/skills/demo/SKILL.md"
        planted.write_text(
            "round 3 moved this here\npreviously fixed in iteration 2\n"
            "this was moved here per the review\n",
            encoding="utf-8",
        )
        proc = run_cli(
            "--ledger",
            str(ledger),
            "--out",
            str(self.tmp_path / "metrics.json"),
            "--repo",
            str(repo),
            "--scope",
            "plugins/demo/**",
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertGreaterEqual(int(read_metrics(self.tmp_path)["narration_hits_final"]), 3)

    def test_mitosis_ceiling_comments_preserved_while_real_narration_counted(self) -> None:
        ledger = make_ledger(self.tmp_path)
        repo, _sha = make_repo(self.tmp_path)
        code = repo / "plugins/demo/skills/demo/worker.js"
        code.write_text(
            "// mitosis: linear pass 1 scan; ceiling: 500 items per round 1 batch; "
            "upgrade: index map if latency breaches 5ms per the review spec\n"
            "const x = 1;\n",
            encoding="utf-8",
        )
        proc = run_cli(
            "--ledger",
            str(ledger),
            "--out",
            str(self.tmp_path / "metrics.json"),
            "--repo",
            str(repo),
            "--scope",
            "plugins/demo/**",
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(read_metrics(self.tmp_path)["narration_hits_final"], 0)

        # Adding actual narration on a non-ceiling line in the same file is still caught.
        code.write_text(
            code.read_text(encoding="utf-8") + "// added in round 2 per the reviewer\n",
            encoding="utf-8",
        )
        proc = run_cli(
            "--ledger",
            str(ledger),
            "--out",
            str(self.tmp_path / "metrics.json"),
            "--repo",
            str(repo),
            "--scope",
            "plugins/demo/**",
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertGreaterEqual(int(read_metrics(self.tmp_path)["narration_hits_final"]), 2)

    def test_scratch_and_skill_improver_dirs_excluded(self) -> None:
        self.assertIn(".scratch", collect_metrics.SKIP_DIRS)
        self.assertIn(".skill-improver", collect_metrics.SKIP_DIRS)

        ledger = make_ledger(self.tmp_path)
        repo, _sha = make_repo(self.tmp_path)
        scratch_dir = repo / ".scratch/workflows/improve/demo"
        scratch_dir.mkdir(parents=True)
        (scratch_dir / "status.md").write_text(
            "round 2 status: previously fixed per the reviewer\n", encoding="utf-8"
        )
        legacy_dir = repo / ".skill-improver/demo"
        legacy_dir.mkdir(parents=True)
        (legacy_dir / "notes.md").write_text("iteration 3 moved here\n", encoding="utf-8")

        proc = run_cli(
            "--ledger",
            str(ledger),
            "--out",
            str(self.tmp_path / "metrics.json"),
            "--repo",
            str(repo),
            "--scope",
            "**",
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(read_metrics(self.tmp_path)["narration_hits_final"], 0)

    def test_custom_diff_dir_and_out_dir_inside_repo_excluded_under_wildcard_scope(self) -> None:
        repo, sha = make_repo(self.tmp_path)
        custom_art = repo / "custom-artifacts/run-artifacts"
        custom_art.mkdir(parents=True)
        ledger = make_ledger(custom_art)
        # Plant loop-narration prose inside diff_dir and out_path.parent inside repo:
        # under `--scope '**'`, neither may inflate narration_hits_final.
        (custom_art / "fixes-round-1.diff").write_text(
            "+// round 1 fix per the reviewer\n", encoding="utf-8"
        )
        (custom_art / "status.md").write_text(
            "round 1 previously fixed per the review\n", encoding="utf-8"
        )
        out_file = repo / "custom-out/metrics.json"

        proc = run_cli(
            "--ledger",
            str(ledger),
            "--out",
            str(out_file),
            "--repo",
            str(repo),
            "--baseline-sha",
            sha,
            "--diff-dir",
            str(custom_art),
            "--scope",
            "**",
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        metrics = json.loads(out_file.read_text(encoding="utf-8"))
        self.assertEqual(metrics["narration_hits_final"], 0)

    def test_scope_star_does_not_cross_directories(self) -> None:
        ledger = make_ledger(self.tmp_path)
        repo, _sha = make_repo(self.tmp_path)
        (repo / "plugins/demo/top.md").write_text("round 1 narration\n", encoding="utf-8")
        nested = repo / "plugins/demo/skills/demo/SKILL.md"
        nested.write_text("round 2 narration\n", encoding="utf-8")

        proc = run_cli(
            "--ledger",
            str(ledger),
            "--out",
            str(self.tmp_path / "metrics.json"),
            "--repo",
            str(repo),
            "--scope",
            "plugins/demo/*",
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(read_metrics(self.tmp_path)["narration_hits_final"], 1)  # top.md only

        proc = run_cli(
            "--ledger",
            str(ledger),
            "--out",
            str(self.tmp_path / "metrics.json"),
            "--repo",
            str(repo),
            "--scope",
            "./plugins/demo/**",
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(read_metrics(self.tmp_path)["narration_hits_final"], 2)

    # ---------------------------------------------------------------- git-derived

    def test_out_of_scope_diff_bytes(self) -> None:
        ledger = make_ledger(self.tmp_path)
        repo, sha = make_repo(self.tmp_path)
        (repo / "plugins/demo/skills/demo/SKILL.md").write_text(
            "in-scope change\n", encoding="utf-8"
        )
        proc = run_cli(
            "--ledger",
            str(ledger),
            "--out",
            str(self.tmp_path / "metrics.json"),
            "--repo",
            str(repo),
            "--baseline-sha",
            sha,
            "--scope",
            "plugins/demo/**",
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(read_metrics(self.tmp_path)["out_of_scope_diff_bytes"], 0)

        (repo / "outside.md").write_text("tampered\n", encoding="utf-8")
        proc = run_cli(
            "--ledger",
            str(ledger),
            "--out",
            str(self.tmp_path / "metrics.json"),
            "--repo",
            str(repo),
            "--baseline-sha",
            sha,
            "--scope",
            "plugins/demo/**",
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertGreater(int(read_metrics(self.tmp_path)["out_of_scope_diff_bytes"]), 0)

    def test_version_bumps_from_round_diffs(self) -> None:
        ledger = make_ledger(self.tmp_path)
        diff_dir = self.tmp_path / "artifacts"
        diff_dir.mkdir()
        (diff_dir / "fixes-round-1.diff").write_text(
            '--- a/plugin.json\n+++ b/plugin.json\n-  "version": "1.0.0"\n+  "version": "1.0.1"\n',
            encoding="utf-8",
        )
        (diff_dir / "fixes-round-2.diff").write_text(
            '--- a/plugin.json\n+++ b/plugin.json\n-  "version": "1.0.0"\n+  "version": "1.0.2"\n',
            encoding="utf-8",
        )
        proc = run_cli(
            "--ledger",
            str(ledger),
            "--out",
            str(self.tmp_path / "metrics.json"),
            "--diff-dir",
            str(diff_dir),
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        # baseline -> 1.0.1 -> 1.0.2: the version value changed twice.
        self.assertEqual(read_metrics(self.tmp_path)["version_bumps"], 2)

    def test_version_bump_reverted_counts_as_churn(self) -> None:
        ledger = make_ledger(self.tmp_path)
        diff_dir = self.tmp_path / "artifacts"
        diff_dir.mkdir()
        (diff_dir / "fixes-round-1.diff").write_text('+  "version": "1.0.1"\n', encoding="utf-8")
        (diff_dir / "fixes-round-2.diff").write_text(
            "--- nothing about versions\n", encoding="utf-8"
        )
        proc = run_cli(
            "--ledger",
            str(ledger),
            "--out",
            str(self.tmp_path / "metrics.json"),
            "--diff-dir",
            str(diff_dir),
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        # baseline -> 1.0.1 -> baseline: applied and reverted is two changes.
        self.assertEqual(read_metrics(self.tmp_path)["version_bumps"], 2)

    def test_version_bumps_null_without_inputs(self) -> None:
        ledger = make_ledger(self.tmp_path)
        proc = run_cli("--ledger", str(ledger), "--out", str(self.tmp_path / "metrics.json"))
        self.assertEqual(proc.returncode, 0, proc.stderr)
        metrics = read_metrics(self.tmp_path)
        self.assertIsNone(metrics["version_bumps"])
        self.assertIsNone(metrics["narration_hits_final"])
        self.assertIsNone(metrics["out_of_scope_diff_bytes"])

    def test_symlinks_skipped_and_cannot_escape_repo_root(self) -> None:
        ledger = make_ledger(self.tmp_path)
        repo, _sha = make_repo(self.tmp_path)
        external_secret = self.tmp_path / "external-narration.md"
        external_secret.write_text(
            "round 1 narration\npreviously fixed in round 2\nper the reviewer\n",
            encoding="utf-8",
        )
        internal_narration = repo / "outside.md"
        internal_narration.write_text("round 3 moved here per the reviewer\n", encoding="utf-8")

        # Plant symlinks inside in-scope dir pointing outside --repo AND to out-of-scope file
        (repo / "plugins/demo/skills/demo/ext-link.md").symlink_to(external_secret)
        (repo / "plugins/demo/skills/demo/in-link.md").symlink_to(internal_narration)

        proc = run_cli(
            "--ledger",
            str(ledger),
            "--out",
            str(self.tmp_path / "metrics.json"),
            "--repo",
            str(repo),
            "--scope",
            "plugins/demo/**",
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(read_metrics(self.tmp_path)["narration_hits_final"], 0)

if __name__ == "__main__":
    unittest.main()
