---
name: deliberate
description: >-
  Runs adversarial multi-agent review, red-team refutation, and clean-room
  verification across independent subagents. Use when a high-stakes
  architectural choice, subtle root cause, or critical fix needs blind
  challenge rather than single-pass agreement. NOT for 1-on-1 requirement
  interviews with the user (mitosis:grilling) or routine diff review
  (mitosis:code-review).
argument-hint: "<decision, design, review, or root-cause question>"
---

# Multi-Perspective Deliberation

## Task

$ARGUMENTS

## Effort Scaling

Calibrate orchestration intensity to scale and irreversibility:
- **Factual lookups**: for single-perspective or verifiable factual lookups, use `0–1` subagent without a tournament.
- **Bounded option comparisons**: for `2–3` option comparisons, dispatch `2–3` parallel specialists and run Correlated-Evidence Auditing.
- **High-stakes rulings**: for hard-to-reverse architectural and security rulings, run full multi-agent fan-out plus a clean-room Red-Team Refutation Pass.

## Worker Mutability

Decompose open design, review, or root-cause questions into orthogonal perspectives from [templates/presets.md](templates/presets.md) and assign workers by writability tier:

| Writability Tier | Mitosis Subagents | Isolation Rule |
| --- | --- | --- |
| `SOURCE_SAFE` | `mitosis:architect`, `mitosis:code-reviewer`, `mitosis:security-auditor`, `mitosis:perf-analyst`, `mitosis:skill-reviewer`, `mitosis:task-validator` | Never modify production source/tests/configs; fan out concurrently with disjoint `.scratch/<effort>/...` draft/report paths (or inline verdict when no file is requested). |
| `ARTIFACT_WRITER` | `mitosis:function-analyzer`, `mitosis:spec-checker` | Restricted to `Read`, `Grep`, `Glob`, `Write` (`Edit` and `Bash` disabled); assign disjoint `.scratch/` `outDir` paths and never touch tracked source. |
| `Mutating` | `mitosis:implementer`, `mitosis:fixer`, `mitosis:debug-analyst`, `mitosis:researcher` (assign disjoint `.scratch/research/<slug>.md` paths when fanning out) | Modify working trees or run verification suites; partition non-overlapping file ownership (`SCOPE` or brief paths) and set `isolation: "worktree"` whenever concurrent writes could collide. |

Enforce **single-writer ownership on resume**: after resuming an active worker via `SendMessage`, never spawn a duplicate overlapping writer for the same target files ([references/deltaVerification.md](references/deltaVerification.md)).

Verify available `Agent` tools, model routing, and active permissions before delegating. When delegation is unavailable, analyze orthogonal perspectives directly and state the missing independent-review scope; when blocked on permissions, return the required action to the user rather than bypassing boundaries.

## Clean-Room Briefs

Draft isolated briefs with [templates/task.md](templates/task.md). Round 1 provides only shared requirements, constraints, and primary code/runtime pointers — never peer conclusions or coordinator leanings. Combine tightly coupled questions into one brief; assign questions needing independent evidence chains to separate agents.

## Correlated-Source Audit

Audit all returned reports for **correlated evidence** before synthesizing:
- Trace every material claim to exact `file:line` spans, executed commands and input conditions, or primary external specs.
- Collapse multiple agents citing the same file location, comment, external document, or unverified premise into **1 correlated source** (`1` vote); never inflate confidence by headcount.

## Candidate Tournaments

For unsettled architecture, interfaces, or UI/logic behavior, run competing white-models against a shared repeatable scenario runner per [candidateComparison.md](../tdd/candidateComparison.md) (with [UI.md](../tdd/UI.md), [LOGIC.md](../tdd/LOGIC.md), and [DESIGN-TWICE.md](../codebase-design/DESIGN-TWICE.md)).
- **Mechanism Grafting**: pick the strongest base on normal, boundary, and failure runs, graft validated mechanisms from runner-up candidates, and rerun the full shared scenario suite on the integrated design.

## Clean-Room Refutation

Before locking high-stakes architectural rulings, single-option convergence, or severe review findings, dispatch uncontaminated challengers across two distinct verification polarities (operational rules in [reference.md](reference.md)):
- **Dual-Polarity Challenge**: for proposals or implementations, pair an **over-engineering skeptic** (challenging speculative layers, wrappers, and unnecessary commitments) against a **failure-mode hunter** (actively constructing concrete counterexample inputs to break invariants, concurrency assumptions, or trust boundaries).
- **Finding Reproduction Gate**: for review findings, execute each candidate finding's claimed failure scenario against the target file and runtime. Mark `CONFIRMED` when reproduced, and mark `REFUTED` only when backed by verifiable `file:Lnn` call-chain proof or verbatim spec `citing` — never down-classifying a reproduced defect as `REFUTED` or prompting `Default to refuted: true`.

Separate false consensus (same label, conflicting premises) from graftable equivalents (different labels, compatible mechanisms).
Record `CONFIRMED`, `REFUTED`, or `PROVISIONAL` rulings with explicit premises when environment limits block decisive checks, and return unresolved user goal/constraint choices with measured trade-offs and a concrete recommendation.

## Post-Reconciliation Delta Verification

Reconciling review findings often introduces a second wave of regressions: type or API drift, broken callers outside the edited scope, or contradictions across sections. Before declaring a high-stakes code change, architecture ruling, or specification final, apply the clean-room verification principles in [references/deltaVerification.md](references/deltaVerification.md):
- **Independent post-fix check**: have a fresh uncontaminated verifier inspect the revised artifact against the finding ledger and live workspace rather than trusting the patcher's self-report.
- **Pinned local proof over memory**: verify cited external APIs, grammar/AST node names, and toolchain flags against pinned local dependencies or a direct runtime probe.
- **Boundary-respecting blast-radius check**: check callers and tests outside the edited scope before finalizing contract changes, and record genuine cross-boundary interface needs explicitly instead of editing unowned files silently.
- **Disk artifact isolation**: keep blind drafts and blind reviews in separate scratch paths so independence does not rely on prompt instructions alone.
- **Mechanical manifest parity**: when a workstream tracks cross-artifact manifests or dependency graphs, verify parity and acyclicity mechanically rather than by eye.

## Same-Turn Collection

Whenever subagents are spawned, collect every in-flight subagent in the **same turn** and deliver the reconciled synthesis before ending the turn (unless an explicit async workflow handle is defined).
Never end a turn saying background agents are still running, and never re-delegate an atomic slice solvable within one agent's context.

## Contamination Tracking

Send targeted `SendMessage({to: "<worker>", message: "..."})` updates via [templates/task.md](templates/task.md) only when newly verified primary facts or shared runner/scenario updates invalidate an active brief.
Mark recipients `delta-contaminated` in the ledger and spawn fresh uncontaminated agents whenever clean-room verification is needed.

## Workflow Routing

Route closed-form subtasks to built-in workflows rather than hand-rolling loops:
- Unfamiliar per-function invariants -> `/mitosis:audit-map` (`mitosis:audit-context`)
- Multi-clause spec alignment -> `/mitosis:spec-audit` (`mitosis:spec-compliance`)
- Differential security-patch proof -> `/mitosis:patch-validation` (`mitosis:validate-patch`)
- Bounded review-fix convergence -> `/mitosis:code-improver` (`mitosis:improve`)
See [reference.md](reference.md) for `Workflow` script composition, failure handling, and session recovery.

## Session Continuity

Record continuation state per [sessionState.md](../context-management/sessionState.md) and embed the compact ledger from [templates/session.md](templates/session.md) inside the active plan or task file (never a second tracker).
When resolving a `/mitosis:chart` or `/mitosis:work` decision ticket, write the final ruling, same-source audit, and verification status to that ticket's `## Resolution` and link it under `Decisions so far` in `map.md`.

Structure deliverables with [templates/outputs.md](templates/outputs.md) (reusing [ADR-FORMAT.md](../domain-modeling/ADR-FORMAT.md) semantics while separating `Decision Status` from `Verification Status`).
Use `TaskStop` within current authorization to terminate unneeded in-flight workers and log any uncleaned tasks in the continuation state.
