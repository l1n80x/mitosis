---
type: Workflow
title: "Multi-Session Effort & RepoWiki Lifecycle"
description: How /chart, /work, /ship, .scratch/codemap/index.md, and /repowiki coordinate durable state, bounded work-ship return cycles, and Claim reconciliation on disk across sessions.
tags: [workflows, chart, work, ship, repowiki]
generated:
  by: mitosis-repowiki
  at: "2026-12-16T10:19:16.453Z"
---

# Multi-Session Effort & RepoWiki Lifecycle

Mitosis keeps multi-turn and multi-worker state on disk rather than in conversation memory. Three artifacts cooperate across a repository's lifecycle, each owning a distinct horizon:

| Artifact | Tracked in Git | Horizon & Role |
| --- | --- | --- |
| `.scratch/<effort>/map.md` + `tickets/NN-<slug>.md` | No (`.scratch/`) | Active multi-ticket effort frontier, decisions, briefs, reports, and resolutions (`hooks/effortMap.js`) |
| `.scratch/codemap/index.md` | No (`.scratch/`) | Ephemeral commit-pinned file and line locator (`**Commit:** <sha>`) shared with dispatched subagents and workflows (`hooks/codeMap.js`) |
| `repowiki/` | Optional / Repo-owned | Durable domain architecture, public contract synthesis, and `repo://` Claim ledger (`hooks/repowikiEngine.js`) |

## Effort Pipeline (`/chart` -> `/work` -> `/ship`)

```mermaid
flowchart LR
  Grill["/grilling (settle spec)"] --> Chart["/chart (map.md + tickets/NN-*.md)"]
  Chart --> Work["/work (fresh implementer + parallel Gate, fast-land ship tickets)"]
  Work -->|"Deferrable Round 1 Blocking"| Redraw["Land T_k & fold leading AC into T_{k+1}"]
  Redraw --> Work
  Work -->|"Recommend /ship, or direct /ship after ship ticket"| Ship["/ship (parallel task-validator + whole-branch code-review)"]
  Ship -->|"Gaps or post-fix Blocking (max 1 return)"| Work
  Ship -->|"Clean or post-return pass"| Handover["Hand over (merge, pr, keep, discard)"]
```
*Effort pipeline from specification through wave-by-wave ticket execution, deferred review on ship-created tickets, and the single-return /work and /ship verification loop.*

- **Tarjan cycle check & frontier calculation (`hooks/effortMap.js`)**: `summarizeEffort` parses ticket headers (`Type`, `Status`, `Blocked by` split on `,` and `;`), detects dependency cycles via strongly connected components, and exposes unblocked `open` tickets (decision tickets ordered ahead of `implement` tickets) at `SessionStart`.
- **Pipelined Round-1 carry-forward (`skills/work/SKILL.md`)**: At `Gate`, `Spec`, `Standards`, and `Security` review axes run in parallel against the captured ticket diff (`git diff <baseline> --` across re-review rounds). When commits are authorized, `T_k`'s tests pass in the controller's own run, and Round-1 `Blocking` findings are localized (neither scope/root-cause failures nor previously folded items) with a sequential `implement` ticket `T_{k+1}` next in the same worktree, `T_k` advances to `Landing` immediately and `Redraw` folds those findings and paths into `T_{k+1}` as leading acceptance criteria to clear first.
- **Parallel closeout & bounded `/work` <-> `/ship` return cycle (`skills/work/SKILL.md`, `skills/ship/SKILL.md`)**: When all in-scope tickets resolve on the initial `/work` pass, `Landing` and `## Delivery` recommend `/mitosis:ship <map>`. Inside `/ship`, `## 2. Verify and review` dispatches `mitosis:task-validator` and whole-branch `/mitosis:code-review` (`<base>...HEAD`) concurrently: `BLOCKED`/`REJECTED` verification gaps — or whole-branch `Blocking` findings that survive `/ship`'s single inline `mitosis:implementer` fix round — become map tickets (marked created by `ship`) and transition straight back into `/mitosis:work` without stopping for the user. During that return pass, `ship`-created tickets bypass per-ticket `Gate` code review and advance straight to `Landing` once controller-run tests pass (deferring review to the next `ship` pass), and once all in-scope tickets resolve with a `ship`-created ticket last, `/work` invokes `/mitosis:ship <map>` directly without user confirmation. `/ship` caps `ship` -> `work` returns at **one** cycle: on a pass after returning from `work`, any remaining blocking findings are recorded as unfixed and `## 3. Hand over` stops for user judgment (`merge`, `pr`, `keep`, `discard`), reminding the user whether an existing `repowiki/` directory needs `/mitosis:repowiki --update` without running it automatically.

## RepoWiki Incremental Reconciliation (`workflows/repowiki-sync.js`)

1. **`Preflight` (`repowiki_preflight`)**: Resolves `HEAD`, non-`repowiki/` dirty files, `repowiki/INSTRUCTIONS.md`, and `.repowikiignore` + secret exclusions. For each existing Claim in `repowiki/.claims/**/*.json`, `resolveRepoEvidence` delegates to pure `relocateSpanInLines` (`hooks/repowikiCore.js`) and async `runGit` (`hooks/repoSandbox.js`) to check the SHA-256 of the cited `repo://<path>#L<start>-L<end>` span; if lines were inserted or removed earlier in the file, it relocates the range deterministically using the span hash and 3 surrounding context lines without flagging false `stale` drift. Clean `update` runs return `status: "noop"` in zero LLM tokens.
2. **`Plan` & parallel `Author`**: Schedules affected pages (always preserving `/repowiki/quickstart.md` and rejecting reserved basenames `INSTRUCTIONS.md`, `index.md`, `log.md`) across parallel `mitosis:wiki-writer` workers (contracts in [PTC Workflows & Mechanical I/O](../contracts/workflow-and-mechanical-io.md)).
3. **`Verify` (`repowiki_finalize`)**: Checks OKF frontmatter, code-fence-stripped relative Markdown links and GitHub `#heading` anchors, `INSTRUCTIONS.md` SHA-256 immutability, and sparse Claim coverage (`>= 1` grounded Claim per factual page, explicit resolution for every `stale`/`unresolved` Claim). `buildAuthorPrompt` wraps per-page `Author` and repair prompts via canonical `withThreadHeader(\`repowiki:\${job.path}\`, ...)` (separating the validation error delta via `<!--mitosis-thread-context-->`), so any rejected page's single bounded repair wave resumes the original `mitosis:wiki-writer`'s cached session seed via `stripThreadContextSection` (`hooks/workflowEnvelope.js`) and `scripts/dsh-runtime/index.mjs` rather than cold-spawning (see [Dual-Host Runtime Architecture](../architecture/dual-host-runtime.md)) before atomic commit of `.claims/**/*.json`, directory `index.md` files, `.page-manifest.json`, and `.last-update.json`.
