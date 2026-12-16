---
type: Contract
title: "PTC Workflows & Mechanical Host I/O"
description: Replay-determinism rules, canonical PTC prelude parity, portable DSH JSON Schema validation, order-independent hooks/workflowEnvelope.js prompt envelopes, and zero-LLM host execution via hooks/workflowMechanicalIo.js.
tags: [workflows, ptc, determinism, mechanical-io, envelope]
generated:
  by: mitosis-repowiki
  at: "2026-12-16T12:10:32.174Z"
---

# PTC Workflows & Mechanical Host I/O

Mitosis ships five deterministic multi-agent workflows in `workflows/`: `audit-context.js`, `improve.js`, `repowiki-sync.js`, `spec-compliance.js`, and `validate-patch.js`. See [Bundle & Surface Invariants](bundle-and-surface-invariants.md) for registration rules and [Dual-Host Runtime Architecture](../architecture/dual-host-runtime.md) for host execution wiring.

## Sandbox, Canonical Prelude Parity & Determinism Contract (`scripts/validateWorkflows.js`)

Workflow scripts execute inside a replayable journaled runtime exposing `phase()`, `agent()`, `parallel()`, `log()`, `budget`, and `args` without runtime `import` or `require`. Static validation enforces:

- **Top-level `export const meta`**: declares `name`, `description`, `whenToUse`, and ordered `phases` (`title`, `detail`, optional `model`). Every `phase('...')` call and `agent(..., { phase })` option must match a declared phase title.
- **Banned non-deterministic and host APIs**: `Date.now`, `new Date`, `Math.random`, `crypto.randomUUID`, `Promise.race`, `setTimeout`, `require(...)`, `process`, `__dirname`, `__filename`, and prototype-chain accessors (`.constructor`, `.__proto__`, `.prototype`) are rejected statically so `resumeFromRunId` replays follow identical control flow.
- **Canonical PTC prelude helper parity (`CANONICAL_PRELUDE_SOURCES`, `CANONICAL_PRELUDE_HELPERS`)**: Because PTC sandboxes forbid `import`/`require`, `workflows/*.js` remain self-contained files while `scripts/validateWorkflows.js` enforces normalized source parity across shared prelude helpers (`tokenizeCli`, `fnv1aHex`, `pathSlug`, `sanitizeOutDir`, `withMechanicalOp`, `withThreadHeader`), rejects retired helper aliases (`RETIRED_PRELUDE_ALIASES`), and forbids dynamic `<!--mitosis-thread:...-->` template interpolation outside canonical `withThreadHeader(threadKey, prompt)`.
- **Two-wave `parallel(...)` barrier for specialist fallback**: When fanning out across parallel workers (such as `mitosis:function-analyzer` in `workflows/audit-context.js` or `mitosis:wiki-writer` in `workflows/repowiki-sync.js`), Wave 1 catches errors into tagged value objects (`{ status: 'ok' | 'unregistered' | 'transient' }`) without nesting `agent()` calls inside `.catch()`, preserving deterministic journal `callIndex` assignment under completion-latency jitter before Wave 2 retries failed indices.

### Portable Claude Code + DSH JSON Schema Subset (`validateSchemaNode`)

Both Claude Code's structured output validator and DeepSeek Harness (`@deepseek-ai/dsh-workflow-ptc`) compile `agent(..., { schema })` contracts, and DSH rejects JSON Schema draft keywords outside its portable subset at runtime. `scripts/validateWorkflows.js` evaluates every pure top-level `*_SCHEMA` constant and inline or referenced `agent(..., { schema })` object inside a side-effect-free `node:vm` context (`isPureInitializer`, `validateSchemaNode`) so non-portable schemas fail statically:

- **Root object shape**: Every root schema passed to `agent(..., { schema })` must be a plain object with `type: 'object'` and plain-object `properties`.
- **Closed keyword allowlist (`ALLOWED_SCHEMA_KEYWORDS`)**: Only `type`, `oneOf`, `properties`, `required`, `additionalProperties`, `items`, `enum`, `const`, `description`, `title`, `default`, and `examples` are permitted. Combinators and bounds outside this set — including `anyOf`, `allOf`, `not`, `prefixItems`, `minItems`, `maxItems`, `pattern`, `minimum`, `maximum`, `$ref`, and `$defs` — are rejected statically (for example, `workflows/validate-patch.js` enforces non-empty `REVIEW_SCHEMA.properties.evidenceRead` in deterministic JavaScript post-checks rather than `minItems: 1`).
- **Scalar `type` and nullable unions via `oneOf`**: `type` must be a single string from `VALID_SCHEMA_TYPES` (`object`, `array`, `string`, `number`, `integer`, `boolean`, `null`). JSON Schema type arrays (`type: ['string', 'null']`) are forbidden; nullable fields must use `oneOf: [{ type: 'string' }, { type: 'null' }]` (as in `workflows/repowiki-sync.js` and `workflows/validate-patch.js`), and a single schema node cannot combine `type` and `oneOf`.
- **Node-level structural invariants**: `required` requires `type: 'object'` with non-empty unique keys present in `properties`; `enum` (non-empty array) and `const` each require an explicit `type` or `oneOf` on the same node; `additionalProperties` must be a `boolean`; and `items` must be a single schema object (tuple arrays `items: [...]` are unsupported in DSH `workflow-ptc`).

## Zero-LLM Mechanical Operations (`hooks/workflowMechanicalIo.js`)

Because workflow scripts cannot import `node:fs` or `node:child_process`, deterministic host operations encode a leading HTML comment envelope via `withMechanicalOp(spec, fallbackPrompt)` (backed on the Node host side by `encodeStepEnvelope` and `decodeStepEnvelope` in `hooks/workflowEnvelope.js`):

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

## Step Envelope Codec & Thread-Seed Session Resume (`hooks/workflowEnvelope.js`, `scripts/dsh-runtime/index.mjs`)

To carry specialist presets, per-step tool denials, mechanical I/O specs, and multi-turn session continuity across the sandboxed `agent(prompt, opts)` boundary on DeepSeek Harness without fragile positional regexes, `hooks/workflowEnvelope.js`, `compileWorkflowsForDsh` (`scripts/dsh/compileBundle.js`), and `installSubagentPresetRouter` (`scripts/dsh-runtime/index.mjs`) share an order-independent envelope contract:

```mermaid
sequenceDiagram
  participant WF as Workflow Script
  participant Pre as DSH Agent Preamble
  participant Router as installSubagentPresetRouter
  participant Mech as workflowMechanicalIo
  participant Prov as mitosis-resume Provider

  WF->>Pre: agent(prompt, opts)
  Pre->>Router: peel inner headers and hoist preset, disallow, thread, io above role/boundary lines
  Router->>Router: decodeStepEnvelope(first.text)
  alt env.ioPayload present
    Router->>Mech: parseMechanicalOpHeader + executeMechanicalOp(spec, ctx)
    Mech-->>Router: structured result (zero LLM turns)
  else Turn 1 with mitosis-thread key
    Router-->>WF: run child subagent and cache turn/end event seed
  else Turn 2 with cached seed and mitosis-thread-context cut
    Router->>Prov: stripThreadContextSection(env.body, { resumed: true }) and stage seed
    Prov-->>WF: resume prior session history with repair delta only
  end
```
*Order-independent step envelope decoding, zero-LLM mechanical interception, and session-seed repair resume across `hooks/workflowEnvelope.js`, `scripts/dsh/compileBundle.js`, and `scripts/dsh-runtime/index.mjs`.*

- **Header hoisting, framing & order-independent decoding**: `encodeStepEnvelope` and `decodeStepEnvelope` (`hooks/workflowEnvelope.js`) treat the envelope header block as the maximal contiguous prefix of distinct, syntactically valid `<!--mitosis-(preset|disallow|thread|io):...-->` lines at offset 0 (rejecting cyclic or `__proto__`-bearing JSON payloads via `inspectIoGraph` and inserting a blank-line frame separator whenever a raw body itself begins with `<!--mitosis-`). In compiled DSH workflows (`compileWorkflowsForDsh` in `scripts/dsh/compileBundle.js`), the sandboxed preamble peels any inner leading headers (`__peelInnerEnvelope`), hoists them alongside `<!--mitosis-preset:<presetId>-->` and `<!--mitosis-disallow:<dshToolsCsv>-->` above `[Specialist role: ...]` and `[Tool boundary]` lines, and fails closed if an unregistered `opts.agentType` is passed. `installSubagentPresetRouter` decodes the envelope in one pass and short-circuits valid `ioPayload` operations directly to `executeMechanicalOp`.
- **Why thread-seed resume exists**: DSH `workflow-ptc` disposes each `agent()` handle immediately upon turn completion, unregistering the child session before a later workflow phase (such as `Verify` in `workflows/repowiki-sync.js`; see [Multi-Session Effort & RepoWiki Lifecycle](../workflows/effort-and-wiki-lifecycle.md)) runs deterministic validation. Without seed capture, a repair wave would spawn a blank subagent that lost every source file read in Turn 1 and paid full input tokens for repeated setup context.
- **Turn 1 capture & Turn 2 `<!--mitosis-thread-context-->` cut**: When a prompt wrapped with `withThreadHeader(threadKey, prompt)` finishes with `stopReason === 'completed'`, `installSubagentPresetRouter` snapshots the child session events up through the last balanced `turn/end` event (`completedTurnPrefix`) into `THREAD_SEEDS_BY_PARENT` under `(parentKey, threadKey)` (bounded to 16 parent runs, 64 threads per parent, and a 15-minute TTL, and evicted via `clearThreadSeedsForParent` when `mitosis_workflow` exits). On a bounded repair turn, `workflows/repowiki-sync.js` places the `VALIDATION REPAIR REQUIRED` error delta before `\n<!--mitosis-thread-context-->\n` and the full first-turn prompt after it:
  ```text
  <!--mitosis-thread:repowiki:/repowiki/quickstart.md-->
  VALIDATION REPAIR REQUIRED — deterministic verification rejected your page with these exact errors:
  ...
  <!--mitosis-thread-context-->
  Author ONLY the single repository wiki page /repowiki/quickstart.md on disk at: ...
  ```
  When `getThreadSeed(parentKey, threadKey)` hits and `env.dynamicPromptBeforeCut` is non-empty, `installSubagentPresetRouter` calls `stripThreadContextSection(env.body, { resumed: true })` (`hooks/workflowEnvelope.js`) to drop both the static suffix after `<!--mitosis-thread-context-->` and duplicate leading `[Specialist role]` / `[Tool boundary]` lines (already established in the cached Turn-1 seed) so only the dynamic delta is sent, binds the cached seed in `PENDING_RESUME_SEEDS` to a reserved UUID `childId`, and routes activation through `mitosis-resume`. On hosts without `registerProvider` (such as Claude Code), on a cache miss / cold turn (`resumed: false`), or when `dynamicDelta` is empty, `stripThreadContextSection` removes only the `<!--mitosis-thread-context-->` marker line while retaining the role/boundary preamble and full prompt body.

## Verification Entry Points

- **Static compiler, prelude parity & portable schema check**: `node scripts/validateWorkflows.js` (whole `workflows/` directory JSON report) or `node scripts/validateWorkflows.js --file workflows/<name>.js`.
- **Contract & replay-determinism suites**: `tests/workflowEnvelope.test.js` and `tests/workflowValidation.test.js` (envelope codec framing, untrusted body resistance, and canonical prelude parity), `tests/workflowContracts.test.js` (portable schema subset, VM sandbox isolation, and async-jitter replay across all five workflows), `tests/dshRuntime.test.js`, `tests/dshDeploy.test.js`, and `tests/dshHostContract.test.js` (DSH envelope routing, strict `Agent` Proxy, and real `@deepseek-ai/*` host integration), and `tests/workflowMechanicalIo.test.js` / `tests/repowikiEngine.test.js` (closed `ALLOWED_OPS` and `hooks/repoSandbox.js` confinement).
