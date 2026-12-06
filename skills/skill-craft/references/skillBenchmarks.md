# Skill Benchmarks

Operational contract for selecting verification depth, calibrating check oracles,
materializing isolated A/B evaluation workspaces, validating grading schemas,
aggregating benchmark statistics, and rendering human review viewers. Run bundled
scripts with `python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/<script>.py"`
(substituting `<skill-root>` for `${CLAUDE_PLUGIN_ROOT}/skills/skill-craft` when
`CLAUDE_PLUGIN_ROOT` is unset).

## 1. Verification depth tiers

Classify every skill change **before** picking tools or spawning subagents. Higher
tiers include compatible checks from lower tiers; **Tier 3 subagent/LLM-eval loops
require explicit user authorization** of token/runtime cost before launch.

| Tier | Change profile | Required inline checks | Paid evaluation gate |
|------|----------------|------------------------|----------------------|
| **Tier 0** | Typo, formatting, pure metadata/comment fix with zero rule or script change | `quick_validate.py --format json`, link/anchor check, `audit_skill_regression.py` (`--review-not-required {typo-only,format-only}` when releasing) | None |
| **Tier 1** | Clarified guidance, added pitfall/example, or minor flag adjustment preserving workflow | Tier 0 + `security_scan.py` + `review_skill.py --json` + execute doc/CLI smoke commands directly (`capture_command.py`) | None by default |
| **Tier 2** | Modified script logic, reorganized references, merged skills, or altered decision rules | Tier 1 + full `audit_skill_regression.py` (`compare` -> `classify` -> `verify`) + deterministic test/oracle check on representative inputs including empty/known-wrong cases | Optional fresh-context `mitosis:skill-reviewer` audit; ask before paired runs |
| **Tier 3** | Brand-new skill (generic, wrapper, mined, or corpus-distilled) or major behavioral redesign | Tier 2 + end-to-end task execution on realistic prompts (hold out a test slice during drafting) + comparative baseline vs candidate evaluation when output is objective/hybrid | **Ask user first**: confirm objective vs subjective vs hybrid mode, prompt count, and model budget before spawning A/B runs or `run_loop.py` |

### Epistemic boundary

Match every verification claim to the property class its instrument actually observes:

- **Structural checks != behavioral uplift**: passing `checkBundle.js`, `quick_validate.py`,
  `review_skill.py`, unit suites, node/edge counts, or SHA-256 hashes proves static
  contract integrity only — never claim from green static checks that model discovery,
  trigger selection, or prompt execution improved.
- **No self-grading in contaminated sessions**: a session that authored or read both the
  old and new skill text cannot serve as an uncontaminated baseline or candidate run.
  Keep runtime behavioral uplift explicitly marked `NOT RUN` / `unknown` in benchmark
  records and completion summaries until isolated fresh-session paired runs complete.

### Bounded artifact capture

When inspecting large command outputs or JSON transcripts during verification, avoid
flooding context:

- **Bounded command capture** (`capture_command.py`, exit `127` on spawn error,
  otherwise preserves child exit code and writes `result.json`, `stdout.bin`,
  `stderr.bin`):
  ```bash
  python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/capture_command.py" \
    --cwd <dir> --output-dir <capture-dir> [--max-output-bytes 6000] -- <executable> [args...]
  ```
- **Chunked pointer reader** (`skill_read_plan.py`, exit `0` ok, `2` oversized or
  SHA-256 mismatch):
  ```bash
  python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/skill_read_plan.py" \
    [--max-chunk-bytes 12000] [--max-output-bytes 6000] [--expect-sha256 <hex>] \
    [--lines START:END | --chars START:END | --schema-json | --json-pointer /a/b] <path>
  ```

### Validator calibration

Before trusting any automated validator, test script, or benchmark oracle, calibrate it
against all five failure modes:

1. **Clause mapping**: map every documented contract clause to a concrete assertion so
   unimplemented promises cannot slip through unverified.
2. **Natural-corpus false-alarm probe**: run new lints against known-healthy skills to
   eliminate noisy false positives before enforcing.
3. **Adversarial oracle probes**: verify every assertion passes a valid artifact and
   **fails** both empty and plausible-but-wrong outputs.
4. **Portable binary invocation**: invoke standard tools via `python3 -IB` without
   machine-specific paths or lockfiles.
5. **Non-vacuous zero-item guard**: any checker inspecting `0` items
   (`checked_count == 0`) must fail non-zero rather than returning a vacuous green pass.

When editing bundled validators or shared library helpers (`quick_validate.py`,
`review_skill.py`, `security_scan.py`, `utils.py`, or the imported `scripts/_bounded_io/`
helper package), run both the falsifiability self-test and the offline unit suite (both
exit `0` on pass, non-zero on failure):

```bash
python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/selftest_validators.py"
python3 -IB -m unittest discover -s "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/tests" -q
```

## 2. Workspace materialization

Evaluation workspaces must isolate candidate and baseline runs under explicit disk and
free-space budgets (`materialize.py`, or `creator.py materialize_agent` /
`materialize.py --summary` for compact subagent receipts):

```bash
python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/materialize.py" \
  {prepare,run,finish,recover,register-output,retire} [options...]
```

- **Lifecycle**: `prepare` reserves an isolated workspace receipt -> `run` executes
  bounded child work -> `register-output` tracks produced artifacts -> `finish` seals
  usage metrics -> `recover` cleans interrupted locks -> `retire` removes obsolete
  workspaces safely.
- **Exit codes**: `0` = ok, `2` = invalid arguments/missing receipt/locked workspace,
  `20` = cumulative workspace byte budget exceeded, `21` = host free disk space below
  reserve threshold, `22` = disk measurement or I/O unknown, `23` = child command
  failed (actual child returncode recorded in receipt), `130` = interrupted (`SIGINT`).

## 3. Evaluation schemas

Organize paired evaluations in `<workspace>/iteration-<N>/`:

```text
<workspace>/iteration-1/
├── eval-0-<slug>/
│   ├── eval_metadata.json
│   ├── with_skill/          (or candidate slug)
│   │   ├── run-1/
│   │   │   ├── outputs/
│   │   │   ├── timing.json
│   │   │   └── grading.json
│   └── without_skill/       (or old_skill baseline slug)
│       └── run-1/...
├── benchmark.json
└── benchmark.md
```

Required JSON contracts (enforced by `grading_validation.py`):

- **`evals/evals.json`**: `{"skill_name": "...", "evals": [{"id": 1, "prompt": "...", "expected_output": "...", "files": [], "expectations": ["..."]}]}`.
  Test assertions/oracles against **empty and known-wrong outputs** before trusting a
  green run; determinism alone never proves correctness.
- **`timing.json`**: capture immediately on run completion from task notification
  metadata (`{"total_tokens": 84852, "duration_ms": 23332, "total_duration_seconds": 23.3}`).
- **`grading.json`**: expectations array **must** use keys `text`, `passed` (boolean),
  and `evidence` (non-empty string citing observed artifact behavior — never `name`/`met`):
  ```json
  {
    "expectations": [{"text": "...", "passed": true, "evidence": "..."}],
    "summary": {"passed": 1, "failed": 0, "total": 1, "pass_rate": 1.0},
    "execution_metrics": {"total_tool_calls": 8, "output_chars": 4120, "errors_encountered": 0},
    "claims": [{"claim": "...", "type": "factual", "verified": true, "evidence": "..."}],
    "eval_feedback": {"suggestions": [], "overall": "..."}
  }
  ```
- **Evaluation subagent roles** (keep all three roles in separate fresh contexts):
  1. **Grader** (`grading.json`): binds canonical `eval_metadata.json` `assertions` /
     `expectations`, verifies factual claims from produced artifacts (not self-reports),
     and critiques weak assertions in `eval_feedback`.
  2. **Blind Comparator** (`comparison.json`): judges anonymous outputs `A` vs `B` on
     Content and Structure rubrics without knowing which run loaded the skill.
  3. **Post-hoc Analyzer** (`analysis.json`): unblinds transcripts after grading to
     score instruction-following, flag non-discriminating assertions (green in both
     runs), and propose generalizable skill edits rather than single-prompt patches.

## 4. Benchmark aggregation

Aggregate run statistics across iterations with `aggregate_benchmark.py`:

```bash
python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/aggregate_benchmark.py" \
  <workspace>/iteration-1 --skill-name <name> --skill-path <skill-dir> \
  [--candidate with_skill] [--baseline without_skill] [-o <workspace>/iteration-1/benchmark.json]
```

Computes mean/stddev/min/max `pass_rate`, `time_seconds`, `tokens`, and `delta` across
runs, validating every `grading.json` via `grading_validation.py` and writing both
`benchmark.json` and `benchmark.md`.

## 5. Human review viewer

Launch or export the interactive review viewer (`eval-viewer/generate_review.py` +
`eval-viewer/viewer.html`):

```bash
python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/eval-viewer/generate_review.py" \
  <workspace>/iteration-1 --skill-name <name> \
  [--benchmark <workspace>/iteration-1/benchmark.json] \
  [--previous-workspace <workspace>/iteration-0] \
  [--port 3117 | --static <tmp>/eval-review.html]
```

- **Headless export**: use `--static <path>` in headless/SSH/container sessions;
  `--port 0` picks a free ephemeral local port.
- **Feedback schema**: human notes saved from the viewer write `feedback.json`
  (`{"reviews": [{"run_id": "...", "feedback": "...", "timestamp": "..."}], "status": "complete"}`);
  empty feedback means satisfied, so focus iteration on specific complaints.
