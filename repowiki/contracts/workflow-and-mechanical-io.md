---
type: Contract
title: "PTC Workflows & Mechanical Host I/O"
description: "Replay-determinism rules for workflows/*.js and zero-LLM host filesystem/Git execution via hooks/workflowMechanicalIo.js."
tags: [workflows, ptc, determinism, mechanical-io]
generated:
  by: mitosis-repowiki
  at: "2026-12-14T09:41:05.226Z"
---

# PTC Workflows & Mechanical Host I/O

Mitosis ships five deterministic multi-agent workflows in `workflows/`: `audit-context.js`, `improve.js`, `repowiki-sync.js`, `spec-compliance.js`, and `validate-patch.js`. See [Bundle & Surface Invariants](bundle-and-surface-invariants.md) for registration rules.

## Sandbox & Static Determinism Contract (`scripts/validateWorkflows.js`)

Workflow scripts execute inside a replayable journaled runtime exposing `phase()`, `agent()`, `parallel()`, `log()`, `budget`, and `args`. Static validation enforces:

- **Top-level `export const meta`**: declares `name`, `description`, `whenToUse`, and ordered `phases` (`title`, `detail`, optional `model`). Every `phase('...')` call and `agent(..., { phase })` option must match a declared phase title.
- **Banned non-deterministic and host APIs**: `Date.now`, `new Date`, `Math.random`, `crypto.randomUUID`, `Promise.race`, `setTimeout`, `require(...)`, `process`, `__dirname`, `__filename`, and prototype-chain accessors (`.constructor`, `.__proto__`, `.prototype`) are rejected statically so `resumeFromRunId` replays follow identical control flow.
- **Two-wave `parallel(...)` barrier for specialist fallback**: When fanning out across parallel workers (such as `mitosis:function-analyzer` in `workflows/audit-context.js` or `mitosis:wiki-writer` in `workflows/repowiki-sync.js`), Wave 1 catches errors into tagged value objects (`{ status: 'ok' | 'unregistered' | 'transient' }`) without nesting `agent()` calls inside `.catch()`, preserving deterministic journal `callIndex` assignment under completion-latency jitter before Wave 2 retries failed indices.

## Zero-LLM Mechanical Operations (`hooks/workflowMechanicalIo.js`)

Because workflow scripts cannot import `node:fs` or `node:child_process`, deterministic host operations encode a leading HTML comment header via `withMechanicalOp(spec, fallbackPrompt)`:

```text
<!--mitosis-io:{"op":"repowiki_preflight",...}-->
Human-readable fallback prompt if mechanical interception is absent.
```

`parseMechanicalOpHeader` and `executeMechanicalOp` accept a closed `ALLOWED_OPS` set:

| `op` | Owner | Responsibility |
| --- | --- | --- |
| `write_ledger` | `hooks/workflowMechanicalIo.js` | Symlink-checked atomic JSON/Markdown ledger writes inside `.scratch/` |
| `git_scope_report` | `hooks/workflowMechanicalIo.js` | Out-of-scope working-tree mutation check and secret-file reset protection |
| `improve_baseline` / `improve_exit` | `hooks/workflowMechanicalIo.js` | Baseline SHA/digest capture and clean exit summary for `workflows/improve.js` |
| `patch_run_runner` | `hooks/workflowMechanicalIo.js` | Trusted plugin script verification and execution for `workflows/validate-patch.js` |
| `repowiki_preflight` / `repowiki_finalize` | `hooks/repowikiEngine.js` | Incremental Git/Claims preflight, 3-line-context span relocation, link/anchor/OKF validation, and atomic `repowiki/` persistence |

All mechanical handlers share `hooks/repoSandbox.js` for pre-collapse and canonical symlink rejection (`assertNoSymlinkPath`, `assertConfinedWriteTarget`, `hasSymlinkAlongRelative`), `.git` and secret-path exclusion (`isSecretRepoPath`, `SECRET_RESET_PATTERNS`), and non-blocking async `runGit` execution (`core.hooksPath=/dev/null` + `AbortSignal`). Pure zero-I/O RepoWiki parsing, link/anchor extraction, and 3-line-context span relocation live in `hooks/repowikiCore.js`.
