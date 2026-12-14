# <img src="assets/icon.svg" width="32" height="32" align="top" alt="Mitosis icon" /> Mitosis

English · [简体中文](README_zh.md)

Mitosis is a software engineering workflow suite for **Claude Code** and **DeepSeek Harness (`dsh`)**, bringing together 34 engineering skills, 13 tool-isolated specialist subagents, and 5 deterministic workflows. It unifies clean-room tooling with adapted methodologies from [Superpowers](https://github.com/obra/superpowers), [Trail of Bits Skills](https://github.com/trailofbits/skills), and other upstream projects (see [`NOTICE`](NOTICE)) under one coherent namespace.

## Why Mitosis?

Projects like Superpowers and Trail of Bits Skills demonstrated that coding agents become substantially more reliable when given explicit procedures for TDD, root-cause debugging, and security review. In day-to-day engineering, however, existing setups tend to pull toward one of two extremes: either free-form prompting where constraints vanish after `/compact` and the same context grades its own diff, or rigid process frameworks that force every five-line bug fix through a mandatory planning ceremony.

Mitosis is built around three deliberate design choices:

1. **No mandatory ceremony on small tasks.** Installing Mitosis does not inject a bootstrap router into every turn or rewrite your global `CLAUDE.md`. Straightforward edits stay direct; skills and workflows stay out of the way until a problem warrants them.
2. **Disk-backed state and isolated contexts for larger efforts.** Multi-session work is tracked in `.scratch/<effort>/map.md` and typed ticket files on disk rather than chat history. `/mitosis:work` dispatches a fresh `mitosis:implementer` subagent per ticket and gates closure on independent Spec, Standards, and Security reviews, surviving arbitrary `/compact` cycles without losing earlier rulings.
3. **Deterministic tooling where prose instructions fall short.** Multi-variable branch completeness (`case-check` via a zero-dependency Python interval solver or `z3`), TLA+ `TLC` and Lean 4 proof compilation (`statechart`), differential exploit testing in isolated Git worktrees (`patch-validation`), and bounded review-fix convergence (`code-improver`) rely on executable scripts rather than model self-assessment.

## Installation

Requires Claude Code and Node.js `22.18+` (excluding `23.0–23.5`).

```sh
claude plugin marketplace add l1n80x/mitosis
claude plugin install mitosis@mitosis --scope user
```

Restart Claude Code after installation so lifecycle hooks register.

For local development from a repository checkout:

```sh
claude plugin marketplace add /absolute/path/to/mitosis
claude plugin install mitosis@mitosis --scope user
```

### DeepSeek Harness (`dsh`)

Deploy the native `@local/dsh-mitosis` bundle into a local DeepSeek Harness profile:

```sh
npm run deploy:dsh -- --profile web --register --verify
```

Once enabled in **Plugins**, DSH sessions gain all 34 skills via `/<skill-name>` (mounted live from your checkout without touching `~/.dsh/skills`), the `/mitosis [lite|full|ultra|off]` intensity command, an in-process destructive-command guard, 13 read/write-isolated specialist subagent presets, and the `mitosis_workflow` tool for multi-phase verification loops. Re-run `npm run deploy:dsh` after pulling repository updates to refresh presets and workflows; see `node scripts/deployDsh.js --help` for custom `--profile`, `--dsh-home`, or offline `--copy-skills` options.

### Host Rules (`CLAUDE.md`)

Mitosis keeps global behavioral preferences separate from plugin capabilities. Installing the plugin does not modify your global `CLAUDE.md`; its `SessionStart` hook only tracks optional session intensity modes (`/mitosis:mitosis lite|full|ultra`) and performs a read-only scan of the current workspace for unfinished `.scratch/*/map.md` efforts and the `.scratch/codemap/index.md` code map.

## Quick Examples

```text
# Upgrade a rough request into a repository-grounded execution brief or autonomous /goal
/mitosis:prompt-brief Migrate session tokens to sliding-window refresh without breaking active clients

# Surface hidden requirements and edge cases before writing code
/mitosis:grilling Add per-tenant rate limits to the API gateway

# Check a decision table or guard chain for missing or shadowed cases
/mitosis:case-check internal/billing/tierRules.go

# Plan, execute, and verify a multi-ticket effort off a single disk map
/mitosis:chart .scratch/rate-limit/spec.md   # writes .scratch/rate-limit/map.md + tickets/
/mitosis:work .scratch/rate-limit/map.md     # fresh implementer + review gates per ticket
/mitosis:ship .scratch/rate-limit/map.md     # whole-branch validation + cross-ticket review

# Map an unfamiliar module or run independent diff reviews
/mitosis:audit-map internal/auth             # writes per-function invariants to DOSSIER.md
/mitosis:code-review main...HEAD             # separate Spec, Standards, and Security passes
/mitosis:code-improver --pr                  # bounded review-and-fix loop on the current PR

# Toggle optional session intensity (off by default)
/mitosis:mitosis full                        # set session intensity: lite | full | ultra
stop mitosis                                 # clear active intensity mode
```

## What's Inside

### Specification

- **[`prompt-brief`](skills/prompt-brief/SKILL.md)**, **[`grilling`](skills/grilling/SKILL.md)**, & **[`domain-modeling`](skills/domain-modeling/SKILL.md)**: Turns rough prompts or `/goal` briefs into repository-grounded instructions anchored to real entry points, reference implementations, and explicit verification targets (`prompt-brief`); runs multi-round ambiguity interviews (`grilling`); and maintains ubiquitous-language glossaries (`GLOSSARY.md`) with ADRs (`domain-modeling`).
- **[`tdd`](skills/tdd/SKILL.md)**: Red-green-refactor workflow with runnable white-model comparisons when competing designs cannot be settled reliably on paper.

### Verification

- **[`case-check`](skills/case-check/SKILL.md)**: Decision-table, guard-chain, and state-event completeness verification backed by a zero-dependency Python interval solver (with optional `z3` support for nonlinear constraints).
- **[`statechart`](skills/statechart/SKILL.md)** & **[`verify-harness`](skills/verify-harness/SKILL.md)**: Zero-npm-dependency TLA+ `TLC` state-space checker and Lean 4 tactic proof-tree auditor producing Mermaid diagrams and soundness reports, alongside project-local `verify-*` harnesses.

### Multi-Session Execution

- **[`chart`](skills/chart/SKILL.md)** -> **[`work`](skills/work/SKILL.md)** -> **[`ship`](skills/ship/SKILL.md)**: Turns a settled goal into a dependency-ordered effort map (`.scratch/<effort>/map.md`), executes unblocked tickets in fresh subagent contexts behind staged review gates, and validates the integrated branch (`mitosis:task-validator`) before merge or PR handover.

### Code Auditing

- **[`audit-map`](skills/audit-map/SKILL.md)**: Function-by-function invariant mapping (`mitosis:audit-context`) into `DOSSIER.md`, highlighting downstream assumptions that no caller establishes.
- **[`diagnosing-bugs`](skills/diagnosing-bugs/SKILL.md)**: Hypothesis-driven root-cause isolation that separates failure diagnosis from patch design.
- **[`code-review`](skills/code-review/SKILL.md)**, **[`spec-audit`](skills/spec-audit/SKILL.md)**, & **[`patch-validation`](skills/patch-validation/SKILL.md)**: Multi-axis diff auditing, clause-by-clause RFC/spec compliance with citation-gated refutation (`mitosis:spec-compliance`), and base-vs-patched exploit verification in isolated Git worktrees (`mitosis:validate-patch`).
- **[`code-improver`](skills/code-improver/SKILL.md)**: Bounded review-and-fix convergence (`mitosis:improve`) with a cross-round findings ledger, oscillation stop rules, and Git scope enforcement.

### Frontend Design

- **[`ui-design`](skills/ui-design/SKILL.md)**: Splits frontend work into three separate tracks (brand landing pages, editorial/content sites, and operational applications backed by a local 23-stack BM25 catalog) so dense product interfaces stay focused on task efficiency.

### Skill Authoring

- **[`skill-craft`](skills/skill-craft/SKILL.md)**: Authors, benchmarks, audits, and distills skills from real engineering sessions with pre-edit capability regression checks.

### Skill Directory

Skills are invoked as `/mitosis:<name>` (or matched automatically from their descriptions unless marked user-only).

| Category | Skills |
| --- | --- |
| **Planning** | [`prompt-brief`](skills/prompt-brief/SKILL.md) · [`grilling`](skills/grilling/SKILL.md) · [`chart`](skills/chart/SKILL.md) · [`work`](skills/work/SKILL.md) · [`ship`](skills/ship/SKILL.md) · [`triage`](skills/triage/SKILL.md) · [`tracker-setup`](skills/tracker-setup/SKILL.md) |
| **Architecture** | [`domain-modeling`](skills/domain-modeling/SKILL.md) · [`codebase-design`](skills/codebase-design/SKILL.md) · [`deliberate`](skills/deliberate/SKILL.md) |
| **Verification** | [`tdd`](skills/tdd/SKILL.md) · [`case-check`](skills/case-check/SKILL.md) · [`diagnosing-bugs`](skills/diagnosing-bugs/SKILL.md) · [`property-testing`](skills/property-testing/SKILL.md) · [`verify-harness`](skills/verify-harness/SKILL.md) · [`statechart`](skills/statechart/SKILL.md) · [`audit-map`](skills/audit-map/SKILL.md) |
| **Review** | [`code-review`](skills/code-review/SKILL.md) · [`spec-audit`](skills/spec-audit/SKILL.md) · [`patch-validation`](skills/patch-validation/SKILL.md) · [`sharp-edges`](skills/sharp-edges/SKILL.md) · [`mitosis-review`](skills/mitosis-review/SKILL.md) · [`code-improver`](skills/code-improver/SKILL.md) |
| **Frontend** | [`ui-design`](skills/ui-design/SKILL.md) |
| **Collaboration** | [`git-master`](skills/git-master/SKILL.md) · [`session-manager`](skills/session-manager/SKILL.md) · [`agents-md`](skills/agents-md/SKILL.md) · [`doc-standard`](skills/doc-standard/SKILL.md) · [`repowiki`](skills/repowiki/SKILL.md) · [`context-management`](skills/context-management/SKILL.md) |
| **Meta** | [`research`](skills/research/SKILL.md) · [`teach`](skills/teach/SKILL.md) · [`skill-craft`](skills/skill-craft/SKILL.md) · [`mitosis`](skills/mitosis/SKILL.md) |

### Subagents

| Boundary | Subagents (`mitosis:<name>`) |
| --- | --- |
| **Read-Only Review** | [`architect`](agents/architect.md) · [`code-reviewer`](agents/code-reviewer.md) · [`security-auditor`](agents/security-auditor.md) · [`perf-analyst`](agents/perf-analyst.md) · [`skill-reviewer`](agents/skill-reviewer.md) · [`task-validator`](agents/task-validator.md) |
| **Artifact Writers** | [`researcher`](agents/researcher.md) · [`function-analyzer`](agents/function-analyzer.md) · [`spec-checker`](agents/spec-checker.md) · [`wiki-writer`](agents/wiki-writer.md) |
| **Scoped Editors** | [`implementer`](agents/implementer.md) · [`fixer`](agents/fixer.md) · [`debug-analyst`](agents/debug-analyst.md) |

### Workflows

| Workflow | Script | Entry Skill |
| --- | --- | --- |
| `mitosis:improve` | [`workflows/improve.js`](workflows/improve.js) | [`code-improver`](skills/code-improver/SKILL.md) |
| `mitosis:spec-compliance` | [`workflows/spec-compliance.js`](workflows/spec-compliance.js) | [`spec-audit`](skills/spec-audit/SKILL.md) |
| `mitosis:audit-context` | [`workflows/audit-context.js`](workflows/audit-context.js) | [`audit-map`](skills/audit-map/SKILL.md) |
| `mitosis:validate-patch` | [`workflows/validate-patch.js`](workflows/validate-patch.js) | [`patch-validation`](skills/patch-validation/SKILL.md) |
| `mitosis:repowiki-sync` | [`workflows/repowiki-sync.js`](workflows/repowiki-sync.js) | [`repowiki`](skills/repowiki/SKILL.md) |

## When Not to Use Mitosis

- **You want mandatory process gates on every prompt.** Mitosis intentionally leaves routine edits unguarded so small changes stay fast. If you want your agent harness to enforce brainstorming and written plans before every task without exception, [Superpowers](https://github.com/obra/superpowers) is built directly for that workflow.
- **Most of your tasks are self-contained, single-file edits.** Claude Code's built-in tools and standard `/review` already cover small scripts and isolated fixes well without extra plugin surface area.
- **Your environment cannot run Node.js `22.18+`.** Mitosis relies on modern Node.js built-ins so its validators, hooks, and builders run with zero `npm install` runtime dependencies.
- **Formal verification modes have optional external toolchains.** Core skills require only Node.js and Python 3 standard libraries, whereas general nonlinear constraints in `case-check` use `z3`, TLA+ model checking in `statechart` uses Java 11+ (`tla2tools.jar`), and Lean proof auditing uses Lean 4 (`v4.34.1` toolchain).

## Development

```sh
npm test
npm run check
claude plugin validate .claude-plugin/plugin.json --strict
claude plugin validate .claude-plugin/marketplace.json --strict
node scripts/buildBundle.js /tmp/mitosis-bundle
```

`scripts/buildBundle.js` builds a standalone distribution excluding `ref/` and test-only corpora. Submodules under `ref/` pin upstream reference snapshots for maintainer comparison (`git submodule update --init ref/<name>`) and are never read at runtime.

## License

Original integration code, clean-room skills and subagents, validators, and test suites are licensed under MIT. Adapted upstream components retain their respective open-source licenses (`MIT`, `Apache-2.0`, `CC BY 3.0`, `CC BY-SA 4.0`); see [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE) for full terms and per-file provenance.
