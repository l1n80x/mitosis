---
type: Contract
title: "PTC Workflows & Mechanical Host I/O"
description: Replay-determinism rules, portable DSH JSON Schema validation, thread-resume markers, and zero-LLM host filesystem/Git execution via hooks/workflowMechanicalIo.js.
tags: [workflows, ptc, determinism, mechanical-io]
generated:
  by: mitosis-repowiki
  at: "2026-12-15T06:48:12.499Z"
---

# PTC Workflows & Mechanical Host I/O

Mitosis ships five deterministic multi-agent workflows in `workflows/`: `audit-context.js`, `improve.js`, `repowiki-sync.js`, `spec-compliance.js`, and `validate-patch.js`. See [Bundle & Surface Invariants](bundle-and-surface-invariants.md) for registration rules and [Dual-Host Runtime Architecture](../architecture/dual-host-runtime.md) for host execution wiring.

## Sandbox & Static Determinism Contract (`scripts/validateWorkflows.js`)

Workflow scripts execute inside a replayable journaled runtime exposing `phase()`, `agent()`, `parallel()`, `log()`, `budget`, and `args`. Static validation enforces:

- **Top-level `export const meta`**: declares `name`, `description`, `whenToUse`, and ordered `phases` (`title`, `detail`, optional `model`). Every `phase('...')` call and `agent(..., { phase })` option must match a declared phase title.
- **Banned non-deterministic and host APIs**: `Date.now`, `new Date`, `Math.random`, `crypto.randomUUID`, `Promise.race`, `setTimeout`, `require(...)`, `process`, `__dirname`, `__filename`, and prototype-chain accessors (`.constructor`, `.__proto__`, `.prototype`) are rejected statically so `resumeFromRunId` replays follow identical control flow.
- **Two-wave `parallel(...)` barrier for specialist fallback**: When fanning out across parallel workers (such as `mitosis:function-analyzer` in `workflows/audit-context.js` or `mitosis:wiki-writer` in `workflows/repowiki-sync.js`), Wave 1 catches errors into tagged value objects (`{ status: 'ok' | 'unregistered' | 'transient' }`) without nesting `agent()` calls inside `.catch()`, preserving deterministic journal `callIndex` assignment under completion-latency jitter before Wave 2 retries failed indices.

### Portable Claude Code + DSH JSON Schema Subset (`validateSchemaNode`)

Both Claude Code's structured output validator and DeepSeek Harness (`@deepseek-ai/dsh-workflow-ptc`) compile `agent(..., { schema })` contracts, and DSH rejects JSON Schema draft keywords outside its portable subset at runtime. `scripts/validateWorkflows.js` evaluates every pure top-level `*_SCHEMA` constant and inline or referenced `agent(..., { schema })` object inside a side-effect-free `node:vm` context (`isPureInitializer`, `validateSchemaNode`) so non-portable schemas fail statically:

- **Root object shape**: Every root schema passed to `agent(..., { schema })` must be a plain object with `type: 'object'` and plain-object `properties`.
- **Closed keyword allowlist (`ALLOWED_SCHEMA_KEYWORDS`)**: Only `type`, `oneOf`, `properties`, `required`, `additionalProperties`, `items`, `enum`, `const`, `description`, `title`, `default`, and `examples` are permitted. Combinators and bounds outside this set — including `anyOf`, `allOf`, `not`, `prefixItems`, `minItems`, `maxItems`, `pattern`, `minimum`, `maximum`, `$ref`, and `$defs` — are rejected statically (for example, `workflows/validate-patch.js` enforces non-empty `REVIEW_SCHEMA.properties.evidenceRead` in deterministic JavaScript post-checks rather than `minItems: 1`).
- **Scalar `type` and nullable unions via `oneOf`**: `type` must be a single string from `VALID_SCHEMA_TYPES` (`object`, `array`, `string`, `number`, `integer`, `boolean`, `null`). JSON Schema type arrays (`type: ['string', 'null']`) are forbidden; nullable fields must use `oneOf: [{ type: 'string' }, { type: 'null' }]` (as in `workflows/repowiki-sync.js` and `workflows/validate-patch.js`), and a single schema node cannot combine `type` and `oneOf`.
- **Node-level structural invariants**: `required` requires `type: 'object'` with non-empty unique keys present in `properties`; `enum` (non-empty array) and `const` each require an explicit `type` or `oneOf` on the same node; `additionalProperties` must be a `boolean`; and `items` must be a single schema object (tuple arrays `items: [...]` are unsupported in DSH `workflow-ptc`).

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

## Prompt Routing Headers & Thread-Seed Session Resume (`scripts/dsh-runtime/index.mjs`)

To carry specialist presets, per-step tool denials, mechanical I/O specs, and multi-turn session continuity across the sandboxed `agent(prompt, opts)` boundary on DeepSeek Harness, `compileWorkflowsForDsh` (`scripts/deployDsh.js`) and `installSubagentPresetRouter` (`scripts/dsh-runtime/index.mjs`) coordinate a layered leading-comment protocol:

```mermaid
sequenceDiagram
  participant WF as Workflow Script
  participant Pre as DSH Agent Preamble
  participant Router as installSubagentPresetRouter
  participant Mech as workflowMechanicalIo
  participant Prov as mitosis-resume Provider

  WF->>Pre: agent(prompt, opts)
  Pre->>Router: prepend preset and disallow headers ahead of io or thread header
  Router->>Router: peel preset, disallow, and thread markers (up to 4 passes)
  alt prompt starts with mitosis-io header
    Router->>Mech: executeMechanicalOp(spec, ctx)
    Mech-->>Router: structured result (zero LLM turns)
  else Turn 1 with mitosis-thread key
    Router-->>WF: run child subagent and cache turn/end event seed
  else Turn 2 with cached seed and mitosis-thread-context cut
    Router->>Prov: strip suffix from cut marker and stage seed for childId
    Prov-->>WF: resume prior session history with repair delta only
  end
```
*DSH prompt-header peeling, zero-LLM mechanical interception, and session-seed repair resume across `scripts/deployDsh.js` and `scripts/dsh-runtime/index.mjs`.*

- **Header ordering and peel passes**: The compiled DSH `agent()` preamble preserves any leading `<!--mitosis-io:...-->` or `<!--mitosis-thread:...-->` line ahead of injected `[Specialist role: ...]` and `[Tool boundary]` notices, then prepends `<!--mitosis-preset:<presetId>-->` (resolved from `opts.agentType` or inferred from `opts.disallowedTools` into `mitosis-wf-ro`, `mitosis-wf-write`, `mitosis-wf-exec`, or `mitosis-wf-worker`) and `<!--mitosis-disallow:<dshToolsCsv>-->`. `installSubagentPresetRouter` peels up to four leading `preset`, `disallow`, and `thread` lines before checking `parseMechanicalOpHeader(text)` for in-process `executeMechanicalOp` short-circuiting.
- **Why thread-seed resume exists**: DSH `workflow-ptc` disposes each `agent()` handle immediately upon turn completion, unregistering the child session before a later workflow phase (such as `Verify` in `workflows/repowiki-sync.js`; see [Multi-Session Effort & RepoWiki Lifecycle](../workflows/effort-and-wiki-lifecycle.md)) runs deterministic validation. Without seed capture, a repair wave would spawn a blank subagent that lost every source file read in Turn 1 and paid full input tokens for repeated setup context.
- **Turn 1 capture & Turn 2 `<!--mitosis-thread-context-->` cut**: When a prompt carries `<!--mitosis-thread:<key>-->` (`1..200` chars) and finishes with `stopReason === 'completed'`, `installSubagentPresetRouter` snapshots the child session events up through the last balanced `turn/end` event (`completedTurnPrefix`) into `THREAD_SEEDS_BY_PARENT` under `(parentKey, threadKey)` (bounded to 16 parent runs, 64 threads per parent, and a 15-minute TTL, and evicted via `clearThreadSeedsForParent` when `mitosis_workflow` exits). On a bounded repair turn, `workflows/repowiki-sync.js` places the `VALIDATION REPAIR REQUIRED` error delta before `\n<!--mitosis-thread-context-->\n` and the full first-turn prompt after it:
  ```text
  <!--mitosis-thread:repowiki:/repowiki/quickstart.md-->
  VALIDATION REPAIR REQUIRED — deterministic verification rejected your page with these exact errors:
  ...
  <!--mitosis-thread-context-->
  Author ONLY the single repository wiki page /repowiki/quickstart.md on disk at: ...
  ```
  When `getThreadSeed(parentKey, threadKey)` hits, `installSubagentPresetRouter` truncates everything from `\n<!--mitosis-thread-context-->\n` onward (plus redundant `[Specialist role: ...]` / `[Tool boundary]` lines), binds the cached seed in `PENDING_RESUME_SEEDS` to a reserved UUID `childId`, and routes activation through the registered `mitosis-resume` subagent provider. On hosts without `registerProvider` (such as Claude Code) or on a cache miss, the HTML comments stay inert and the worker receives the complete self-contained prompt below `<!--mitosis-thread-context-->`.

## Verification Entry Points

- **Static compiler & portable schema check**: `node scripts/validateWorkflows.js` (whole `workflows/` directory JSON report) or `node scripts/validateWorkflows.js --file workflows/<name>.js`.
- **Contract & replay-determinism suites**: `tests/workflowContracts.test.js` (portable schema subset, VM sandbox isolation, and async-jitter replay across all five workflows), `tests/dshRuntime.test.js` and `tests/dshDeploy.test.js` (header peeling, zero-LLM `<!--mitosis-io:...-->` interception, and `<!--mitosis-thread:...-->` session-seed resume), and `tests/workflowMechanicalIo.test.js` / `tests/repowikiEngine.test.js` (closed `ALLOWED_OPS` and `hooks/repoSandbox.js` confinement).
