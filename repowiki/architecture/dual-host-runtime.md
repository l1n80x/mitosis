---
type: Architecture
title: "Dual-Host Runtime Architecture (Claude Code & DSH)"
description: How one source tree serves multi-host CLI hooks via hooks/lifecycleEngine.js and DeepSeek Harness in-process Cordis plugins, split DSH bundle compilation, held-skill startup injection, session-seed resume, and isolated skill catalogs.
tags: [architecture, claude-code, dsh, hooks]
generated:
  by: mitosis-repowiki
  at: "2026-12-16T12:10:32.174Z"
---

# Dual-Host Runtime Architecture

Mitosis avoids maintaining forked skill or hook codebases by separating host-agnostic policy and codecs from host-specific transport across `hooks/`, `scripts/lib/frontmatter.js`, `scripts/dsh/`, and `scripts/dsh-runtime/index.mjs`. Return to [Quickstart](../quickstart.md) for top-level commands.

## Unified Lifecycle Engine & Guard Sharing

1. **Declarative multi-host lifecycle & mode policy (`hooks/lifecycleEngine.js`)**:
   - `HOST_PROFILES` expresses per-host capability flags, state-directory resolvers, and wire output protocols as data across `claude`, `codex`, `copilot`, `qoder`, and `dsh`.
   - `evaluateSessionStart(payload, options)` resolves the active ceremony level (`lite`, `full`, `ultra`, `off`) — resetting to the configured default on `startup` and `clear` while preserving the stored session selection on `compact` and `resume` — and appends read-only project state from `hooks/effortMap.js` (`.scratch/<effort>/map.md` frontier summary) and `hooks/codeMap.js` (`.scratch/codemap/index.md` commit-pinned locator).
   - `evaluateUserPrompt`, `evaluateSubagentStart`, and `switchSessionMode` centralize `/mitosis` command handling, deactivation phrases, subagent parent-mode inheritance, and transition notices.
   - External manifest CLI hook paths (`hooks/mitosis-activate.js`, `hooks/mitosis-mode-tracker.js`, `hooks/mitosis-subagent.js`) remain on disk as thin CLI adapters delegating directly to `hooks/lifecycleEngine.js` (with the redundant `hooks/workflowProtocol.js` pass-through retired).
2. **Pre-execution destructive guard & in-process DSH hooks**:
   - Claude Code and sibling CLI hosts invoke subprocess hooks configured in `.claude-plugin/` and `hooks/hooks.json`, whereas DeepSeek Harness executes all guards and lifecycle transitions in-process inside the single root `@local/dsh-mitosis` plugin (`scripts/dsh-runtime/index.mjs`) — retiring `hooks/dsh-hooks.json`, `hooks/dshHookRunner.js`, and legacy `@local/dsh-mitosis/*` subpath shims (`hooks-bridge.mjs`, `workflow-tool.mjs`, `tool-isolation.mjs`).
   - Inside `scripts/dsh-runtime/index.mjs` (`apply`), `ctx.tools.guard` enforces step-scoped workflow `CHILD_DISALLOWED_TOOLS` and `hooks/preBashGuard.js`; `ctx.on('agent/created')` and `ctx.on('agent/pre-step')` drive `evaluateSessionStart`, `evaluateSubagentStart`, and `evaluateUserPrompt` with `{ host: 'dsh' }` (resolving state under `DSH_CONFIG_DIR`, `DSH_HOME`, or `~/.dsh` via `getDshDir()` in `hooks/mitosis-config.js`); `ctx.on('tools/execute')` normalizes `/mitosis:<skill>` names; `ctx.on('tools/post-execute')` runs `checkAfterEditAsync` (`hooks/checkAfterEdit.mjs`) and queues `compact_context` recovery; and the native `/mitosis` command delegates transitions to `switchSessionMode`.

## DSH Bundle Compiler Split, Root `mitosis-realm` & Skill Isolation (`scripts/deployDsh.js`, `scripts/dsh/*`)

Running `npm run deploy:dsh` orchestrates compilation through three cohesive modules into `~/.local/share/dsh-mitosis-bundle` (`@local/dsh-mitosis`) and stamps the target DSH profile (`cordis.patch.yml`):

- **Split orchestrator, compiler & assets (`scripts/deployDsh.js`, `scripts/dsh/compileBundle.js`, `scripts/dsh/assets.js`)**:
  - `scripts/deployDsh.js` handles CLI argument parsing, `dsh-cli` installation discovery (`detectDshCliRoot`), profile manifest registration, and optional `--verify` checks without importing `scripts/checkBundle.js`.
  - `scripts/dsh/compileBundle.js` synthesizes the 13 specialist and 4 internal workflow presets, serializes `cordis.patch.yml` via `dumpYaml` / `splitFrontmatterDocument` from `scripts/lib/frontmatter.js`, materializes rewritten skill trees, adapts `workflows/*.js` for `@deepseek-ai/dsh-workflow-ptc`, prunes `RETIRED_BUNDLE_ARTIFACTS` (`pruneRetiredBundleArtifacts`), and emits `bundle-config.json` alongside the single root `index.js` -> `index.mjs` entry (`materializeDshRuntimeFiles`).
  - `scripts/dsh/assets.js` (`writeBundleAssets`) emits the root-only `package.json` manifest, 36x36 transparent `icon.svg`, text-free 640x300 `docs/preview.svg`, `README.md`, `sync-from-mitosis.mjs`, and `en` / `zh-CN` locale metadata.
- **Zero-symlink host skill mounting**: User-facing skills are rewritten (`mitosis:<skill>` -> `<skill>`, `mitosis:<agent>` -> `mitosis-<agent>`) into `dsh-skills/` and mounted via an additive `@deepseek-ai/dsh-skill-filesystem` provider (`id: mitosis-skills`, `includeDefaultRoots: false`, `watch: false`), pruning legacy Mitosis symlinks while leaving user-owned skills in `<dsh-home>/skills` intact.
- **Per-specialist skill isolation (`ROLE_IDENTITY_SKILLS` in `scripts/surfaceCatalog.js`)**: Each of the 13 `preset-mitosis-<role>` presets mounts only its own `agent-skills/<role>` directory containing method skills that worker genuinely loads during execution — never upstream dispatcher skills (for example `function-analyzer`, `spec-checker`, and `wiki-writer` mount empty `[]` catalogs so workers never waste turns invoking their parent dispatcher skill).
- **Held-skill startup injection vs on-demand skill mounting**: Specialist frontmatter `skills: [mitosis:<skill>]` in `agents/*.md` (see [Bundle & Surface Validation Invariants](../contracts/bundle-and-surface-invariants.md)) declares owning rule sets preloaded at specialist launch. On DSH, `parseHeldSkills` and `buildSpecialistPresets` (`scripts/dsh/compileBundle.js`) validate these references and record `presetHeldSkills` plus `heldSkillsDir` (`dsh-skills/`) in `bundle-config.json` rather than baking skill Markdown into `cordis.patch.yml` `personaPrefix` strings. When a top-level session or non-internal specialist subagent starts (`!WORKFLOW_INTERNAL_PRESETS.has(presetId)`), `prepareAgentStartupContext` (`scripts/dsh-runtime/index.mjs`, invoked on `agent/created` and lazily on `agent/pre-step` without calling `agent.inject`) strips `SKILL.md` frontmatter via `stripFrontmatter` (`scripts/lib/frontmatter.js`), renders `<skill_content name="...">` messages (`source: { kind: 'skill-invocation', name, form: 'instructions' }`), and drains them into `decision.messages` on `agent/pre-step` (which also evaluates `user` and `goal` prompts and recovers active session mode after `compact_context` or compaction checkpoints).
- **Root-managed `mitosis-realm` & native-only preset rows for live HMR**: Every Agent Preset (`standard`, `ptc`, `cordis`, and the 17 Mitosis specialist/workflow presets) mounts **zero** `@local/dsh-mitosis` or `@local/dsh-mitosis/*` subplugins inside `PresetTree` `plugins:` (which lack root `ctx.loader` entry owners and would trigger `unmanaged-plugin` HMR state). Instead, `compileCordisPatchYaml` (`scripts/dsh/compileBundle.js`) mounts a root `cordis:group` (`id: mitosis-realm`, `isolate: { workflowEngine: true }`) pairing `@deepseek-ai/dsh-workflow-ptc` (`id: mitosis-workflow-engine`) with `@local/dsh-mitosis` (`id: mitosis-runtime`), registering `mitosis_workflow` at root (when compiled workflows exist) while `enforceAgentToolIsolation`, `system-prompt/assemble`, `ctx.tools.guard`, and `patchShippedPresetYaml` suppress DSH's native `workflow` tool and `tool:workflow` prompt section whenever `mitosis_workflow` is visible (automatically restoring native `workflow` if `mitosis_workflow` is absent or unloaded) and mask `mitosis_workflow` out of specialist and non-delegating presets via scoped `agent.ctx` `tools.restrict(...)`.

## Specialist Routing & Session-Seed Resume (`scripts/dsh-runtime/index.mjs`)

```mermaid
sequenceDiagram
  participant WF as Compiled PTC Workflow
  participant Router as installSubagentPresetRouter
  participant Resume as mitosis-resume Provider
  participant Cordis as Cordis agent_created Hook
  participant Child as Specialist Subagent

  WF->>Router: startActivation with hoisted envelope headers
  Router->>Router: decodeStepEnvelope (preset, disallow, thread, io)
  alt Cached seed exists and prompt has thread-context cut
    Router->>Router: stripThreadContextSection (resumed: true)
    Router->>Resume: Reserve childId in PENDING_RESUME_SEEDS
    Resume-->>Child: prepareContinuable returns prior turn seed
  else Initial turn
    Router->>Child: Spawn fresh preset activation
  end
  Cordis->>Child: enforceAgentToolIsolation and evaluateSubagentStart
  Cordis->>Child: Queue buildHeldSkillMessage for presetHeldSkills
  Child-->>Router: Settle turn and snapshot completedTurnPrefix via liveChildRef
  Router->>Router: storeThreadSeed before dsh-subagent disposes childId
  Router-->>WF: Return structured result
```
*DSH specialist subagent activation, order-independent envelope decoding, held-skill startup injection, and pre-disposal session-seed capture across `scripts/dsh-runtime/index.mjs`.*

- **Envelope decoding, tool confinement & mechanical short-circuit**: `compileWorkflowsForDsh` (`scripts/dsh/compileBundle.js`) wraps `globalThis.agent` using header tokens from `hooks/workflowEnvelope.js`, hoisting any inner `<!--mitosis-(preset|disallow|thread|io):...-->` lines above `[Specialist role: ...]` and `[Tool boundary]` prefixes and failing closed if an unknown `agentType` is requested. `installSubagentPresetRouter` decodes the leading header block in any order via `decodeStepEnvelope` (`hooks/workflowEnvelope.js`), short-circuits `<!--mitosis-io:...-->` headers directly to `parseMechanicalOpHeader` / `executeMechanicalOp` (`hooks/workflowMechanicalIo.js`) with zero LLM spawn, and applies `enforceAgentToolIsolation` (lifting `read-only` sandbox policy to `workspace-write`, calling `agent.ctx` `tools.restrict`, and enforcing step-scoped `CHILD_DISALLOWED_TOOLS` in `ctx.tools.guard`).
- **Pre-disposal thread-seed capture & delta-only resume (`mitosis-resume`)**: Because `dsh-workflow-ptc` disposes each subagent handle immediately upon step completion, prompts carrying `<!--mitosis-thread:<key>-->` instruct `installSubagentPresetRouter` to capture `liveChildRef` at activation time and store `completedTurnPrefix(agent)` (`session.snapshotEvents()` sliced through the last `turn/end` event) via `storeThreadSeed(parentKey, threadKey, seed)` (`15 min` TTL, bounded to `16` parents x `64` threads) once `stopReason === 'completed'`. On a follow-up repair turn carrying the same `(parentKey, threadKey)` and `<!--mitosis-thread-context-->`, when `shouldResume` is `true` (cached thread seed hit with non-empty `dynamicDelta`), the router calls `stripThreadContextSection(env.body, { resumed: true })` (`hooks/workflowEnvelope.js`) to drop both the static suffix after `<!--mitosis-thread-context-->` and duplicate leading `[Specialist role]` / `[Tool boundary]` lines (already established in the cached Turn-1 seed) so only the dynamic delta is sent, stages the cached seed in `PENDING_RESUME_SEEDS`, and routes activation through `mitosis-resume` (`prepareContinuable`); when `shouldResume` is `false` (no cached seed / cold turn) or `dynamicDelta` is empty, `stripThreadContextSection` removes only the `<!--mitosis-thread-context-->` marker line while retaining the role/boundary preamble and full prompt body. Parent seeds are cleared via `clearThreadSeedsForParent(parent.id)` when `mitosis_workflow` settles.

## Verification & Real-Host Contract Harness

- **Portable & real-host DSH contract suites**:
  - `tests/dshRuntime.test.js` and `tests/dshDeploy.test.js` exercise portable `scripts/dsh/*` compilation, stale bridge pruning, `<!--mitosis-io:...-->` short-circuiting, held-skill startup injection, and `mitosis-resume` delta stripping without requiring a local `dsh-cli` installation.
  - `tests/dshHostContract.test.js` enforces a strict `Proxy` on test `Agent` handles (`createStrictAgentProxy`, throwing `TypeError` on any property outside `{ id, options, session, model, inbox, status, ctx, cancel, whenIdle }`), verifies exclusive root `mitosis-realm` mounting (with negative sub-assertions rejecting preset `@local/dsh-mitosis/*` subplugins and undeclared `Agent` reads), and — whenever `detectDshCliRoot()` locates `dsh-cli` — validates installed `@deepseek-ai/dsh-agent` `.d.ts` parity plus real `@deepseek-ai/{dsh-app-boot,cordis,cordis-plugin-loader,dsh-workflow-ptc,dsh-llm,dsh-tools,dsh-scope}` integration.
- **Bundle deployment CLI (`scripts/deployDsh.js`)**: `npm run deploy:dsh -- --profile <name> --register --verify` supports `--bundle-dir <dir>`, `--dsh-home <dir>`, `--dsh-cli-root <dir>`, `--no-dsh-cli`, `--link-skills` / `--copy-skills`, and `--no-skills`.

See [PTC Workflows & Mechanical I/O](../contracts/workflow-and-mechanical-io.md) for how `hooks/workflowEnvelope.js` and `mitosis_workflow` execute compiled workflows on DSH.
