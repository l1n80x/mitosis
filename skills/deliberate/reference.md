# GIO Execution Reference

## Execution Substrates

| Substrate | When to use | Coordination mechanics |
| --- | --- | --- |
| Parallel `Agent` dispatch (default) | Standard multi-perspective design appraisals, code reviews, root-cause investigations, and white-model candidate runs | Inspect active tool schemas and model routing, then dispatch independent `Agent` calls in one turn. Set `isolation: "worktree"` only when concurrent file edits could collide. When in-flight premises or shared scenario versions change, send targeted `SendMessage` updates using the delta schema in [templates/task.md](templates/task.md) rather than broadcasting. |
| Deterministic `Workflow` scripts (when enabled by user) | Multi-stage tournaments, gated pipelines, or nested dynamic workflows run via the `Workflow` tool | Express orthogonal perspectives and candidate runs with `parallel()`, chain stages (`initial fan-out -> same-source audit -> candidate runs -> red-team refutation -> mechanism grafting`) with `pipeline()`, isolate concurrent edits with `isolation: 'worktree'`, and validate stage payloads via `StructuredOutput` to eliminate coordinator transcription drift. |

### Nested Dynamic Workflows (`workflows/*.js`)

Custom GIO `Workflow` scripts can compose Mitosis's 4 closed-form dynamic workflows directly via `await workflow(...)` or invoke their companion entry skills:

- `mitosis:audit-context` (entry `/mitosis:audit-map`, dispatches `ARTIFACT_WRITER` `mitosis:function-analyzer`): maps unfamiliar codebases into per-function `.scratch/workflows/audit-context/<slug>/functions/*.md` notes and a synthesized `DOSSIER.md` (including `unenforcedAssumptions`). Call `const ctx = await workflow('mitosis:audit-context', { path: targetPath, focus, limit: 12 })` in Stage 1 to feed compact invariants and unenforced assumptions into downstream `mitosis:security-auditor` or `mitosis:architect` briefs without spending coordinator context on per-function reads.
- `mitosis:spec-compliance` (entry `/mitosis:spec-audit`, dispatches `ARTIFACT_WRITER` `mitosis:spec-checker`): extracts external spec clauses, traces code call chains, runs dual-lens citation refutation, and writes `REPORT.md`.
- `mitosis:validate-patch` (entry `/mitosis:patch-validation`): runs differential base-versus-patched execution in isolated Git worktrees with `PPV_REACHED` reachability proof and blind exit-code handling.
- `mitosis:improve` (entry `/mitosis:code-improver`, dispatches mutating `mitosis:fixer` and read-only reviewers such as `mitosis:skill-reviewer`): runs a bounded review-and-fix loop under cross-round ledger tracking, oscillation escalation, and mechanical Git scope guards.

### Worktree Hygiene

- **Revision inspection**: inspect fixed revisions via `git -C <repo> log` / `show` while preserving uncommitted user work.
- **Branch mutation authorization**: confirm authorization before creating branches, worktrees, commits, or pushes.

### External Tool Probing

- **Schema discovery**: discover non-resident MCP server schemas via `mcp tools <server-cmd>` before invoking `mcp call` or `mcp shell`.
- **Interactive UI assertions**: Playwright checks must execute real interactions and assert state transitions; screenshots supplement rather than replace state assertions.

## Adversarial Verification

### 1. Correlated-Evidence Audit Mechanics

- **Single-source collapse**: when multiple agents cite the same `file:line`, code comment, external doc, or unverified assumption, record them as **one correlated source** (`1` vote) in the ledger.
- **Runtime proof precedence**: keep static reading separate from executed tests, reproducers, or benchmarks; static inference never overrides a runnable counterexample.
- **Delta contamination ledger**: once `SendMessage` shares peer conclusions with an agent, tag all subsequent outputs from that worker `delta-contaminated (vN)`. Spawn a fresh uncontaminated agent whenever clean-room verification is required.

### 2. Challenger Dispatch

- **Challenger selection**: dispatch `SOURCE_SAFE` specialists (`mitosis:code-reviewer`, `mitosis:security-auditor`, `mitosis:perf-analyst`, `mitosis:architect`) as clean-room challengers supplied only with the target claim, source scope, and verification commands.
- **Mutability guard**: `mitosis:debug-analyst` is mutating-capable (`Write`/`Edit`) and may serve as a clean-room challenger **only under an explicit read-only brief** confining temporary reproducers to `/tmp` with zero repository edits.
- **Design challenge polarity**: for proposals and implementations, pit an **over-engineering skeptic** (identifying removable layers, speculative abstractions, or simpler standard-library/boundary alternatives) against a **failure-mode hunter** (constructing concrete counterexample inputs for unreachable branches, type/boundary misses, load regressions, or domain-invariant violations).
- **Finding reproduction polarity**: for review findings, execute the candidate finding's claimed failure scenario against the target file and runtime. Mark reproduced scenarios `CONFIRMED` (`reproduced: true`). Matching `mitosis:spec-compliance`'s `isGroundedRefutation` gate, a `REFUTED` vote requires verifiable `file:Lnn` call-chain proof or verbatim spec `citing` (rejecting placeholders like `"N/A"` or `"none"`). Scope or standards proportionality (`revisedVerdict`) may reclassify severity (`Blocking` vs `Nit:`), never discard or mark a reproduced defect `REFUTED`, and prompts must never set a biased `Default to refuted: true` prior.
- **Verdict states**:
  - `CONFIRMED`: backed by primary code/runtime evidence and survives concrete counterexamples (for proposals/code) or reproduces the claimed failure (`reproduced: true`, for review findings).
  - `REFUTED`: overturned by a reproducible counterexample (for proposals/code) or disproved by unreachable call paths, type guarantees, or runtime execution with exact citations (`reproduced: false`, for review findings).
  - `PROVISIONAL`: blocked by environment or permission limits; must state exact operating assumptions and invalidation triggers.

## Failure Handling

| Condition | Action |
| --- | --- |
| Delegation tools unavailable | Analyze orthogonal perspectives sequentially in the current session and state the missing independent-verification scope in the report. |
| `SendMessage` delivery failure | Retain the pending delta payload and target worker in the ledger; retry after resolving the fault or reconcile at synthesis. |
| Suspected stalled worker | Inspect latest progress, errors, and brief granularity; send a targeted diagnostic prompt via `SendMessage`, narrow scope, fix environment blockers, or stop via authorized `TaskStop` before reassigning (never spawn a duplicate overlapping writer while a resumed worker owns the same files). |
| Oversized artifact write timeout | Split large writes or edits into smaller incremental chunks and confirm each write succeeds rather than retrying a single monolithic payload. |
| Isolated worktree drift | Verify the worktree base commit and uncommitted state; sync missing fixtures or the shared scenario runner and rerun affected checks. |
| Partial worker results missing | Judge whether missing evidence affects contract-level rulings; dispatch a focused check if decisive, otherwise bound the ruling explicitly. |
| Unverified citations | Trace unverified or opaque citations back to exact `file:line` spans and commands; downgrade any claim lacking primary evidence to `unverified`. |
| Blocked outward action | When permissions or outward actions are blocked, return the required approval to the user while continuing independent safe work. |
| Cleanup API restricted | Leave unrelated sessions and host internal directories untouched; record uncleaned tasks in continuation state. |

## Session Recovery

Validate recorded state against the live workspace via [sessionState.md](../context-management/sessionState.md) (HEAD revision, dirty tree, active processes, check freshness), then resume from the [templates/session.md](templates/session.md) ledger:

1. Reconcile workers, briefs, host-returned agent names/IDs, and resumable sessions. Treat runtime status as `unknown` unless confirmed by fresh messages or live host status APIs (internal directories alone do not prove liveness).
2. Reconcile candidate ownership and the shared scenario runner. Candidate authors continue their assigned candidates; the coordinator or designated integrator owns candidate registration, repeatable runner entrypoints, and any optional comparison switcher. Re-verify returned artifacts against the current scenario/runner version.
3. Evaluate pending reports, run queued red-team refutations, resolve open disagreements, and deliver unsent deltas from the ledger while preserving each worker's `delta-contaminated` exposure history.
