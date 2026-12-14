---
name: code-improver
description: >-
  Runs a scope-guarded review-and-fix convergence loop over code or skills until
  independent review passes. Use when you want automated multi-round defect
  repair rather than a static report. NOT for non-mutating review
  (mitosis:code-review) or final branch closeout (/mitosis:ship).
argument-hint: "[<PATH_OR_SKILL> | --pr [BASE_BRANCH]] [--reviewer <plugin:name>] [--scope <globs>] [--max-rounds N]"
license: CC-BY-SA-4.0
---

# Code Improver

Drive an automated review-and-fix loop over a pull-request branch, a Claude Code skill, or
any code directory/plugin by dispatching [`improve.js`](../../workflows/improve.js)
(`mitosis:improve`) via the `Workflow` tool. Each round pairs the selected reviewer with
`mitosis:fixer` under a cross-round findings ledger and mechanical git scope guard until a
review reports zero `critical`/`major` findings, then runs a checked finalize pass. All
working-tree edits remain uncommitted.

Read [loopContract.md](references/loopContract.md) before launching or continuing a run:
it defines the `allowGitInit` confirmation gate, anti-Goodhart negative boundaries, the
multi-axis review panel and its mandatory `reviewer.notes` adapter, fail-closed waiting rules,
result relaying, and the distinction between `resumeFromRunId` crash recovery and
`args.decision` continuation.

## 1. Select the target mode

Read `$ARGUMENTS` (or the user's request) and classify the run into one of three modes
without guessing:

### Mode A — Branch / PR diff (`--pr [BASE_BRANCH]`, branch ref, or "clean up this PR/branch")
1. **Repository root**: run `git rev-parse --show-toplevel` (`target`). Fail loudly outside
   a git repository (branch mode never runs `git init`).
2. **Base branch & merge-base**: use `BASE_BRANCH` if supplied, else resolve
   `git symbolic-ref refs/remotes/origin/HEAD` to its short branch name (fallback `main`).
   Refuse if the current branch equals `<base>`. Compute `git merge-base <base> HEAD`.
3. **Changed files & `scope`**: inspect `git diff --name-only <merge-base>...HEAD` (plus
   tracked working-tree changes when requested); stop if empty. Map changed files to
   deduplicated parent directory globs `<dir>/**` so `mitosis:fixer` can update sibling
   tests (`"**"` only when root-level files changed, never `"./**"`).
4. **Reviewer & `finalize` defaults**: default to the multi-axis review panel with the
   pinned `<merge-base>...HEAD` target and severity adapter from
   [loopContract.md](references/loopContract.md#2-multi-axis-review-panel-and-mandatory-reviewernotes-adapter)
   (honoring `--reviewer <plugin>:<name>` overrides). Pass
   `"finalize": {"version_bump": false, "narration_strip": true, "docs_pass": true}` unless
   the branch is an intentional plugin release PR that bumps manifest versions.

### Mode B — Claude Code skill (`SKILL.md` path, directory containing `SKILL.md`, or skill name)
1. **Skill directory (`target`)**: use the parent directory of `<path>/SKILL.md`, an
   existing directory containing `SKILL.md`, or search `**/SKILL.md` via `Glob` and filter
   by skill name (proceed on a single match; ask on multiple matches; list skills if none).
   Check `git -C "<target>" rev-parse --show-toplevel` and follow the `allowGitInit` gate in
   [loopContract.md](references/loopContract.md#1-pre-launch-authorization-and-allowgitinit-rule)
   if unversioned.
2. **Reviewer default**: `{"kind": "agent", "name": "mitosis:skill-reviewer", "notes": "The target is a Claude Code skill directory; audit frontmatter schema and invocation controls, trigger and negative-trigger description clarity, progressive disclosure and resource links, and static script safety without executing target scripts."}`
   (overridable via `--reviewer <plugin>:<name>`, e.g. `daymade-skill:skill-reviewer`).
3. **Scope & `finalize`**: omit `scope` for a standalone skill/plugin (letting `improve.js`
   scope to the plugin directory and sync manifests when `version_bump` applies). When
   improving one skill inside a multi-skill plugin without bumping the plugin version, pass
   `"scope": ["<repo-rel-skill>/**"]` and `"finalize": {"version_bump": false, "narration_strip": true, "docs_pass": true}`.

### Mode C — General directory, module, or plugin
1. **Target (`target`)**: resolve the directory to an absolute path, verify it exists and
   is non-empty, and apply the `allowGitInit` confirmation gate from
   [loopContract.md](references/loopContract.md#1-pre-launch-authorization-and-allowgitinit-rule)
   when outside git.
2. **Reviewer (`reviewer`)**: require an explicit installed `<plugin>:<name>` reviewer. If
   the user asks for a Mitosis reviewer without a full identifier, offer and confirm:
   - `mitosis:code-review` — the multi-axis review panel: `Spec` + `Standards` (+
     `Security` on trust boundaries) agents running in parallel each round
   - `mitosis:code-reviewer` (`"kind": "agent"`) — single-agent correctness, contract,
     security, and maintainability review
   - `mitosis:security-auditor` (`"kind": "agent"`) — security boundary and OWASP audit
   - `mitosis:mitosis-review` (`"kind": "skill"`) — over-engineering and complexity audit
   - `mitosis:skill-reviewer` (`"kind": "agent"`) — read-only skill audit
   - or any installed external `<plugin>:<skill-or-agent>`.
   Whenever `mitosis:code-review`, `mitosis:code-reviewer`, or `mitosis:security-auditor`
   is used, include the mandatory adapter block from
   [loopContract.md](references/loopContract.md#2-multi-axis-review-panel-and-mandatory-reviewernotes-adapter)
   in `reviewer.notes`.
3. **Scope (`scope`)**: repo-relative globs `mitosis:fixer` may edit (`["**"]` at git root,
   never `["./**"]`). If `--scope` was omitted, propose `<repo-relative-target>/**` (or
   `"**"` at repo root) and confirm before launching.

## 2. Resolve and invoke `improve.js`

Resolve [`improve.js`](../../workflows/improve.js) from this `SKILL.md`'s installed
location (`<pluginRoot>/workflows/improve.js`), confirm it exists, and invoke `Workflow`
with `{ scriptPath: "<resolved improve.js path>", args: { ... } }`:

```json
{
  "target": "<absolute target or git root>",
  "reviewer": {
    "kind": "agent|skill",
    "name": "<plugin>:<name>",
    "notes": "<mode context + mandatory mitosis:code-review adapter when applicable>"
  },
  "scope": ["<repo-relative-glob>/**"],
  "pluginRoot": "<resolved Mitosis plugin directory>",
  "maxRounds": 5
}
```

- For the multi-axis review panel, `reviewer` carries `panel` in place of `name`.
- Pass `maxRounds` (`1..20`), `scope`, `out`, `allowGitInit`, `finalize`, or `decision`
  only when applicable.
- Follow [loopContract.md](references/loopContract.md#3-fail-closed-execution-and-task-waiting)
  to wait for completion (never ending your turn mid-run or improvising inline), relay
  `converged` / `capped` / `escalation` / `halted` / `notes` faithfully, and continue via a
  fresh run with `decision` (or `resumeFromRunId` strictly for unmodified crash recovery).

Bundled metrics script: [`scripts/collect_metrics.py`](scripts/collect_metrics.py) is
executed automatically by `improve.js` (`uv run --no-project` or `python3 -IB`) to write
`<out_dir>/metrics.json` from `ledger.json`, round diffs, and scoped files (exiting `2` if
zero items are inspected).

## When NOT to use

- **One-time read-only review**: run `/mitosis:code-review`, `mitosis:skill-reviewer`, or
  the target reviewer directly.
- **Closing a charted multi-ticket effort**: use `/mitosis:work` (per-ticket gated
  implementation) or `/mitosis:ship` (whole-branch gate, single-fix rule, and handover).
- **Initial skill drafting from scratch**: draft first with `/mitosis:skill-craft`
  before running an iterative hardening loop.

---
