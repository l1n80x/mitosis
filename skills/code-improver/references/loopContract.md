# Improvement Loop Contract (`workflows/improve.js`)

Execution, adapter, safety, and continuation contract for `/mitosis:code-improver` across
its Branch/PR, Skill, and Directory/Module modes. Each mode resolves its target, reviewer
preset, and scope globs, then dispatches
[`improve.js`](../../../workflows/improve.js) (`mitosis:improve`) via the `Workflow` tool
with `mitosis:fixer` as the scoped fix worker.

## 1. Pre-launch authorization and `allowGitInit` rule

- **Git baseline requirement (`allowGitInit`)**: `workflows/improve.js` relies on a git
  repository for its mechanical post-fix scope guard, SHA-1 untracked-file digests, and
  cumulative round diffs. Before invoking `Workflow`, check
  `git -C "<target>" rev-parse --show-toplevel`:
  - Inside a git repository: omit `allowGitInit` (defaults to `false`).
  - Outside a git repository: **ask the user for explicit confirmation** before
    initializing git, explaining where `git init` will run, that common secret filenames
    (`.env*`, `*.pem`, `*.key`, `*credentials*`, `*secret*`) are unstaged from the
    baseline commit (`user.name='mitosis-improve-baseline'`), and how to remove `.git`
    afterward. Pass `"allowGitInit": true` **only** after the user confirms; without it,
    `Baseline` halts fail-closed (`ok: false`).
- **Root manifest version sync**: when improving a plugin directory (`plugin.json`
  present) with `finalize.version_bump` enabled, `improve.js` automatically keeps
  `plugin.json`, any matching `.claude-plugin/marketplace.json` entry, and
  `<plugin_dir>/package.json` (never an unrelated monorepo root `package.json`) at one
  single version increment above baseline. Pass `"finalize": {"version_bump": false}`
  whenever the user wants no version bump (such as routine PR cleanup inside a plugin).
- **Default scratch location**: when `out` is omitted, `improve.js` writes `ledger.json`,
  `ledger.md`, `status.md`, `metrics.json`, and round diffs under
  `<git_root>/.scratch/workflows/improve/<repo-rel-target-slug>` and exempts `.scratch/`
  from its untracked-file cap and out-of-scope violation checks. Pass `"out"` when the
  user wants artifacts stored elsewhere.
- **Anti-Goodhart negative boundary invariants**: mechanical `SCOPE` globs bound which files may change, not whether an edit games verification; enforce item 5 of §2 below even when tests or linter configs fall inside `SCOPE`.

## 2. Mandatory `reviewer.notes` adapter for `mitosis:code-review`

Inner review subagents inside `workflows/improve.js` see only the workflow prompt,
`reviewer.notes`, and the invoked reviewer skill/agent — they do not read this file.
Whenever `reviewer.name` is `mitosis:code-review` (or `mitosis:code-reviewer` /
`mitosis:security-auditor`), include the following adapter rules verbatim (substituting
the pinned target) inside `args.reviewer.notes`:

1. **Pinned target**:
   - Branch / PR mode (`--pr` or branch diff): review `git diff <merge-base>...HEAD`
     together with uncommitted working-tree fix hunks accumulated since baseline (`git diff <baseline-sha>`), restricted to `SCOPE`. Never substitute bare uncommitted WIP when `<merge-base>...HEAD` is clean.
   - Directory / module / skill mode: review the files matching `SCOPE`
     under `<target>` (plus current working-tree fix diffs on round 2+).
2. **Wave-1 specialist trampoline (`mode: "dispatch"`)**: workflow subagents at depth 1
   do not have the `Agent` tool. When running `mitosis:code-review`, do **not** fall back
   to single-agent inline passes: on wave 0 return `mode: "dispatch"` with specialist
   entries for `mitosis:code-reviewer` (separate `Spec` and `Standards` axis prompts) and,
   whenever the target touches authentication, secrets, permissions, untrusted input,
   external calls, cryptography, or subprocess/filesystem boundaries,
   `mitosis:security-auditor` (`Security` axis). Consolidate and deduplicate overlapping
   `file:line` findings in wave 2 (`mode: "direct"`).
3. **Forward sticky `rejected` rulings to specialists**: copy every `rejected` entry
   (`id` and `verdict_reason`) plus `ledger.decisions` from the ledger block into each
   wave-1 specialist prompt so stateless specialists verify fixes without re-flagging
   overruled hypotheses unless genuinely new evidence (`new_evidence: true`) exists.
4. **Severity mapping onto `REVIEW_SCHEMA` (`critical | major | minor | info`)**:
   - `Blocking` (`Spec` / `Standards` confirmed defect, contract miss, documented-standard
     hard violation, newly introduced accidental complexity degrading code health, or
     in-scope test deletion/skipping, assertion loosening, subject-under-test mocking, or
     linter/typechecker/test config weakening) and `Security Critical` -> `critical`
   - `Security High`, demonstrably exploitable `Security Medium` on a changed boundary,
     and `Suspected` confirmed via a read-only one-line check -> `major`
   - Concrete non-blocking maintainability or edge-case test gap worth tracking without
     blocking -> `minor`
   - Unconfirmed `Suspected` (record the exact one-line verification check in `evidence`),
     `Nit:` (`Optional:` / `FYI:` / Fowler smell judgement calls), and `Security Low` ->
     `info` (advisory only; never inflate `Nit:` or unverified `Suspected` to `major` or
     `critical`, which would force `mitosis:fixer` churn).

5. **Anti-Goodhart negative boundaries (gate-tampering is `critical`)**: a positive
   "checks pass / findings drop" signal is valid only alongside intact verification
   boundaries. Inspect changed file paths and diff hunks inside `SCOPE` (never via brittle
   regexes over commit messages or heredoc prose) and flag as `critical` any fix hunk that:
   - deletes, comments out, or skips existing tests (`.skip`, `xit`, `@unittest.skip`,
     `#[ignore]`), replaces behavioral assertions with tautologies, or mocks out the unit
     under test to manufacture a green run;
   - weakens linter, formatter, typechecker, or test-runner configs or ignore files
     (`.eslintrc*`, `eslint.config.*`, `biome.json*`, `ruff.toml`, `.ruff.toml`,
     `pyproject.toml`, `tsconfig*.json`, `.markdownlint*`, `.shellcheckrc`) or adds
     unapproved inline rule suppressions instead of fixing the underlying defect.

## 3. Fail-closed execution and task waiting

- **Never improvise inline**: if the `Workflow` tool is unavailable or denied, stop and
  report it. Never imitate the review-and-fix loop with direct main-session edits — an
  unguarded inline loop lacks the cross-round ledger, oscillation detectors, SHA-1
  untracked-file guards, and checked finalize pass.
- **Never substitute for a missing reviewer**: if the result has
  `halted: "reviewer-unavailable"`, report which plugin or agent is missing and stop.
  Never review the target yourself.
- **Wait for completion**: `Workflow` returns a background task id immediately.
  - Interactive sessions: wait for the task completion notification before reporting;
    never reply *"the loop is running, I will report later"* and end the turn.
  - Non-interactive / scripted / CI sessions: poll `TaskOutput` with the returned task id
    until the workflow finishes, then relay the structured outcome.
  - User cancellation: stop the running workflow with `TaskStop`; `ledger.json` is
    persisted before every review and at step 0 of every fix round.

## 4. Relaying the structured outcome

Report the workflow's return object faithfully without disguising non-converged exits:

- **`converged: true`** — the final action was a clean review (`0` open `critical`/`major`
  findings) followed by a verified `Finalize` pass (which preserves legitimate terms like
  `"round-trip"` and `// mitosis: ...; ceiling: ...; upgrade: ...` comments). Report
  `rounds_run`, `fix_rounds`, `open_minor_count`, `ledger_path`, and `metrics`.
- **`capped: true`** — `maxRounds` fix rounds were spent and the review-only round
  `maxRounds + 1` still found blockers. State **capped, NOT converged** and list
  `open_blocking`. All uncommitted edits remain in the working tree.
- **`escalation` (non-null)** — iteration stopped converging (`counts-non-decreasing`,
  `recurrence`, `structural-rejection`, or `relocation`). Present `escalation.type`,
  `escalation.finding_ids`, and `escalation.message` to the user for a design ruling
  rather than spending more fix rounds.
- **`halted` (non-empty)** — a mechanical guard stopped the run (`reviewer-unavailable`,
  `reviewer-failed`, `scope-violation`, `scope-check-failed`, `untracked-files-in-scope`,
  `finalize-check-failed`, or `finalize-regression`). Surface `violations`,
  `new_untracked_files`, and `finalize_regressions` verbatim; nothing was auto-reverted.
- **`notes`** — always surface `notes` (including git initialization notices, scope
  extensions for manifest version sync, unguarded untracked file warnings, or missing
  metrics collector warnings).

## 5. Crash-resume (`resumeFromRunId`) vs decision continuation (`args.decision`)

Keep the two recovery modes strictly separate:

| Situation | Mechanism | Working-tree & journal invariant |
|---|---|---|
| **Host/network interrupt mid-run** (no new user ruling, `args` unchanged) | `Workflow({ scriptPath, resumeFromRunId })` | Replays cached `agent()` outputs from `journal.jsonl` without re-running file writes from cached `Fix` rounds. Use **only** when the working tree still holds the exact file edits produced up to the interrupt point and `args` are byte-identical. |
| **Continuing after an `escalation` ruling, manual scope cleanup, or changed `args`** | **Fresh** `Workflow({ scriptPath, args: { ..., decision: "<user ruling verbatim>" } })` (**never** pass `resumeFromRunId`) | Runs a fresh `Baseline` over the current working tree and reloads `<out_dir>/ledger.json` via `loadPriorLedger`. Findings, sticky `rejected` verdicts, and `decisions` carry forward while prior round numbers are archived into `prior_rounds` / `seen_prior` / `fixed_prior` so oscillation detectors do not misfire on round 1. |

---
