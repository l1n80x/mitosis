---
type: Workflow
title: "Multi-Session Effort & RepoWiki Lifecycle"
description: How /chart, /work, /ship, .scratch/codemap/index.md, and /repowiki coordinate durable state on disk across sessions.
tags: [workflows, chart, work, ship, repowiki]
generated:
  by: mitosis-repowiki
  at: "2026-12-14T09:41:05.226Z"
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
  Chart --> Work["/work (fresh implementer -> parallel Spec/Standards/Security Gate)"]
  Work -->|"Round 1 absorbable Blocking"| Redraw["Land T_k & fold leading AC into T_{k+1}"]
  Redraw --> Work
  Work -->|"All tickets resolved"| Ship["/ship (parallel task-validator + whole-branch code-review)"]
```

- **Tarjan cycle check & frontier calculation (`hooks/effortMap.js`)**: `summarizeEffort` parses ticket headers (`Type`, `Status`, `Blocked by` split on `,` and `;`), detects dependency cycles via strongly connected components, and exposes unblocked `open` tickets (decision tickets ordered ahead of `implement` tickets) at `SessionStart`.
- **Pipelined Round-1 carry-forward (`skills/work/SKILL.md`)**: At `Gate`, `Spec`, `Standards`, and `Security` review axes run in parallel against `git diff <baseline> --`. When `T_k`'s tests pass and Round-1 `Blocking` findings are localized (neither scope/root-cause failures nor previously folded items) with a sequential `implement` ticket `T_{k+1}` next in the same worktree, `T_k` lands immediately and `Redraw` folds those findings and paths into `T_{k+1}` as leading acceptance criteria to clear first.
- **Parallel closeout (`skills/ship/SKILL.md`)**: `## 2. Verify and review` dispatches `mitosis:task-validator` and whole-branch `/mitosis:code-review` concurrently; `## 3. Hand over` reminds the user whether an existing `repowiki/` directory needs `/mitosis:repowiki --update` without running it automatically.

## RepoWiki Incremental Reconciliation (`workflows/repowiki-sync.js`)

1. **`Preflight` (`repowiki_preflight`)**: Resolves `HEAD`, non-`repowiki/` dirty files, `repowiki/INSTRUCTIONS.md`, and `.repowikiignore` + secret exclusions. For each existing Claim in `repowiki/.claims/**/*.json`, `resolveRepoEvidence` delegates to pure `relocateSpanInLines` (`hooks/repowikiCore.js`) and async `runGit` (`hooks/repoSandbox.js`) to check the SHA-256 of the cited `repo://<path>#L<start>-L<end>` span; if lines were inserted or removed earlier in the file, it relocates the range deterministically using the span hash and 3 surrounding context lines without flagging false `stale` drift. Clean `update` runs return `status: "noop"` in zero LLM tokens.
2. **`Plan` & parallel `Author`**: Schedules affected pages (always preserving `/repowiki/quickstart.md` and rejecting reserved basenames `INSTRUCTIONS.md`, `index.md`, `log.md`) across parallel `mitosis:wiki-writer` workers (` contracts` in [PTC Workflows & Mechanical I/O](../contracts/workflow-and-mechanical-io.md)).
3. **`Verify` (`repowiki_finalize`)**: Checks OKF frontmatter, code-fence-stripped relative Markdown links and GitHub `#heading` anchors, `INSTRUCTIONS.md` SHA-256 immutability, and sparse Claim coverage (`>= 1` grounded Claim per factual page, explicit resolution for every `stale`/`unresolved` Claim). Any rejected page gets at most one targeted repair wave before atomic commit of `.claims/**/*.json`, directory `index.md` files, `.page-manifest.json`, and `.last-update.json`.
