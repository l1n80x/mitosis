---
type: Architecture
title: "Dual-Host Runtime Architecture (Claude Code & DSH)"
description: How one source tree serves Claude Code subprocess hooks and DeepSeek Harness in-process Cordis plugins, presets, held-skill startup injection, session-seed resume, and isolated skill catalogs.
tags: [architecture, claude-code, dsh, hooks]
generated:
  by: mitosis-repowiki
  at: "2026-12-16T03:12:06.212Z"
---

# Dual-Host Runtime Architecture

Mitosis avoids maintaining forked skill or hook codebases by splitting host-agnostic evaluation from host-specific transport across `hooks/` and `scripts/deployDsh.js`. Return to [Quickstart](../quickstart.md) for top-level commands.

## Lifecycle & Guard Sharing

1. **Session & subagent activation (`hooks/mitosis-activate.js`, `hooks/mitosis-subagent.js`)**:
   - `evaluateSessionStart(payload, options)` resolves the active ceremony level (`lite`, `full`, `ultra`, `off`) and appends read-only project state from `hooks/effortMap.js` (`.scratch/<effort>/map.md` frontier summary) and `hooks/codeMap.js` (`.scratch/codemap/index.md` commit-pinned locator).
   - `startup` and `clear` reset to the configured default mode, whereas `compact` and `resume` preserve the session's stored runtime selection (`hooks/mitosis-activate.js`).
   - Child subagents inherit their parent session's mode via `parent_session_id` without re-injecting parent-only effort banners (`hooks/mitosis-subagent.js`).
2. **Pre-execution destructive guard & post-edit syntax check**:
   - Claude Code invokes subprocess hooks configured in `.claude-plugin/`, whereas DSH registers `ctx.tools.guard` in-process inside `@local/dsh-mitosis` and omits `PreToolUse` from `dsh-hooks.json` to eliminate per-tool subprocess spawn latency.
   - On DSH, `scripts/dsh-runtime/index.mjs` (`apply`) also executes `SessionStart` / `SubagentStart` (`ctx.on('agent/created')`), `UserPromptSubmit` (`ctx.on('agent/pre-step')` -> `evaluateUserPrompt`), `/mitosis:<skill>` tool-argument normalization (`ctx.on('tools/execute')`), and `PostToolUse` syntax diagnostics (`ctx.on('tools/post-execute')` -> `checkAfterEditAsync`) directly in-process while isolating session and diagnostic state under `$DSH_HOME` (`hooks/mitosis-runtime.js`).
   - **Stale-prose discrepancies**: Comments in `scripts/deployDsh.js` and `hooks/dsh-hooks.json` still describe `SessionStart`, `SubagentStart`, `UserPromptSubmit`, and `PostToolUse` as running by default over the `@deepseek-ai/dsh-hooks-claude-code` subprocess command bridge, and `.claude-plugin/plugin.json` plus the `scripts/deployDsh.js` file header still state `33 skills / 12 subagents / 4 workflows`. Live code ships **34 skills, 13 specialist subagents, and 5 workflows** (`scripts/surfaceCatalog.js`), omits any external `mitosis-hooks-realm` subprocess row from `cordis.patch.yml`, and retains `@local/dsh-mitosis/hooks` (`hooks-bridge.mjs` + `hooks/dshHookRunner.js`) strictly as an optional compatibility export.

## DSH Compilation, Static Runtime Modules & Skill Catalog Isolation (`scripts/deployDsh.js`, `scripts/dsh-runtime/`)

Running `npm run deploy:dsh` compiles the repository into `~/.local/share/dsh-mitosis-bundle` (`@local/dsh-mitosis`) and patches the active DSH profile (`cordis.patch.yml`):

- **Zero-symlink host skill mounting**: User-facing skills are rewritten (`mitosis:<skill>` -> `<skill>`, `mitosis:<agent>` -> `mitosis-<agent>`) into `dsh-skills/` and mounted via an additive `@deepseek-ai/dsh-skill-filesystem` provider (`id: mitosis-skills`, `includeDefaultRoots: false`), leaving `~/.dsh/skills` untouched.
- **Static ESM runtime modules (`scripts/dsh-runtime/*.mjs`)**: `deployDsh.js` writes `bundle-config.json` (root paths, preset tool maps, `presetHeldSkills`, `heldSkillsDir`, workflow metadata, and resolved `@deepseek-ai/*` import specifiers) and copies real syntax-checked `.mjs` modules (`index.mjs`, `workflow-tool.mjs`, `tool-isolation.mjs`, `hooks-bridge.mjs`) directly into the bundle so in-process hooks, `ctx.tools.guard`, `/mitosis`, and `mitosis_workflow` are unit-testable without string-generated JS.
- **Per-specialist skill isolation (`ROLE_IDENTITY_SKILLS` in `scripts/surfaceCatalog.js`)**: Each of the 13 `preset-mitosis-<role>` presets mounts only its own `agent-skills/<role>` directory containing method skills that worker genuinely loads during execution — never upstream dispatcher skills (for example `function-analyzer`, `spec-checker`, and `wiki-writer` mount empty `[]` catalogs so workers never waste turns invoking their parent dispatcher skill).
- **Held-skill startup injection vs on-demand skill mounting**: Specialist frontmatter `skills: [mitosis:<skill>]` in `agents/*.md` (such as `mitosis:code-review` on `agents/code-reviewer.md`; see [Bundle & Surface Validation Invariants](../contracts/bundle-and-surface-invariants.md)) declares owning rule sets that Claude Code preloads at launch instead of duplicating skill prose inside agent definitions. On DSH, `parseHeldSkills` and `buildSpecialistPresets` (`scripts/deployDsh.js`) validate these references and record `presetHeldSkills` plus `heldSkillsDir` (`dsh-skills/`) in `bundle-config.json` rather than baking skill Markdown into `cordis.patch.yml` preset `personaPrefix` strings. When a top-level session or non-internal specialist subagent starts (`!WORKFLOW_INTERNAL_PRESETS.has(presetId)`), `prepareAgentStartupContext` (`scripts/dsh-runtime/index.mjs`, invoked on `agent/created` and lazily on `agent/pre-step` for already-live or post-HMR agents without relying on legacy `agent.inject`) queues `SessionStart` / `SubagentStart` guidance plus each held skill rendered by `buildHeldSkillMessage` / `renderHeldSkill` as `<skill_content name="...">` user messages (`source: { kind: 'skill-invocation', name, form: 'instructions' }`), draining them into `decision.messages` on `agent/pre-step` (which also evaluates both `source.kind === 'user'` and `'goal'` prompts and re-injects `SessionStart(source: 'compact')` after `compact_context` or compaction checkpoints).
- **Root-managed `mitosis-realm` & native-only preset rows for live HMR**: Every Agent Preset (`standard`, `ptc`, `cordis`, and the 13 `preset-mitosis-<role>` presets) mounts **zero** `@local/dsh-mitosis/*` subplugins inside `PresetTree` `plugins:` (which lack root `ctx.loader` entry owners and would trigger `unmanaged-plugin` HMR pending state). Instead, `cordis.patch.yml` mounts a root `cordis:group` (`id: mitosis-realm`, `isolate: { workflowEngine: true }`) pairing `@deepseek-ai/dsh-workflow-ptc` (`id: mitosis-workflow-engine`) with `@local/dsh-mitosis` (`id: mitosis-runtime`), which registers `mitosis_workflow` at root while `enforceAgentToolIsolation` masks `mitosis_workflow` out of specialist and non-delegating presets (such as `minimal`).

## Specialist Routing & Session-Seed Resume (`scripts/dsh-runtime/index.mjs`)

```mermaid
sequenceDiagram
  participant WF as Compiled PTC Workflow
  participant Router as installSubagentPresetRouter
  participant Resume as mitosis-resume Provider
  participant Cordis as Cordis agent_created Hook
  participant Child as Specialist Subagent

  WF->>Router: startActivation with preset, disallow, thread markers
  alt Cached seed exists and prompt has thread-context cut
    Router->>Router: Strip static brief after thread-context cut
    Router->>Resume: Reserve childId in PENDING_RESUME_SEEDS
    Resume-->>Child: prepareContinuable returns prior turn seed
  else Initial turn
    Router->>Child: Spawn fresh preset activation
  end
  Cordis->>Child: enforceAgentToolIsolation and evaluateSubagentStart
  Cordis->>Child: Inject buildHeldSkillMessage for presetHeldSkills
  Child-->>Router: Settle turn and snapshot completedTurnPrefix via liveChildRef
  Router->>Router: storeThreadSeed before dsh-subagent disposes childId
  Router-->>WF: Return structured result
```
*DSH specialist subagent activation, held-skill startup injection, and pre-disposal session-seed capture across `scripts/dsh-runtime/index.mjs`.*

- **Preset routing, tool confinement & mechanical short-circuit**: `compileWorkflowsForDsh` (`scripts/deployDsh.js`) wraps `globalThis.agent` so `agentType: "mitosis:<role>"` emits `<!--mitosis-preset:mitosis-<role>-->` (while untyped workflow steps map `disallowedTools` onto internal `mitosis-wf-ro`, `mitosis-wf-write`, `mitosis-wf-exec`, or `mitosis-wf-worker` presets that never pollute interactive `allowedAgentPresets`) and `<!--mitosis-disallow:...-->`. `installSubagentPresetRouter` strips these leading markers, short-circuits `<!--mitosis-io:...-->` headers directly to `executeMechanicalOp` (`hooks/workflowMechanicalIo.js`) with zero LLM spawn, and applies `enforceAgentToolIsolation` (lifting `read-only` sandbox policy to `workspace-write`, calling `agent.ctx.tools.restrict`, and enforcing step-scoped `CHILD_DISALLOWED_TOOLS` in `ctx.tools.guard`).
- **Pre-disposal thread-seed capture & delta-only resume (`mitosis-resume`)**: Because `dsh-workflow-ptc` disposes each subagent handle immediately upon step completion (`dsh-subagent` unregisters `childId` from `ctx.get('agents')` during disposal), multi-turn repair loops (such as `workflows/repowiki-sync.js` Phase 4 `Verify` repairing Phase 3 `Author` validation errors) would otherwise cold-spawn a blank specialist that lost all previously read files. Prompts prefixed with `<!--mitosis-thread:<key>-->` instruct `installSubagentPresetRouter` to capture `liveChildRef` at activation time — before disposal deletes `childId` — and record `completedTurnPrefix(agent)` (`session.snapshotEvents()` sliced cleanly through the last `turn/end` event) via `storeThreadSeed(parentKey, threadKey, seed)` (`15 min` TTL, bounded to `16` parents x `64` threads) once `stopReason === 'completed'`. When a follow-up turn carries the same `(parentKey, threadKey)` and contains `\n<!--mitosis-thread-context-->\n`, the router truncates the repeated static brief from the cut marker onward (plus redundant `[Specialist role: ...]` / `[Tool boundary]` prefixes), stages the cached seed in `PENDING_RESUME_SEEDS` under a reserved `childId`, and switches `provider` to `mitosis-resume` (`prepareContinuable`). `createMitosisWorkflowTool` clears parent seeds via `clearThreadSeedsForParent(parent.id)` when foreground or background runs settle.

## Verification & CLI Entry Points

- **Standalone unit verification (no `dsh-cli` install required)**: `node --test tests/dshRuntime.test.js tests/dshDeploy.test.js` exercises `scripts/dsh-runtime/*.mjs` dynamic import fallbacks, `<!--mitosis-io:...-->` short-circuiting, `presetHeldSkills` `<skill_content>` startup injection, `<!--mitosis-thread:...-->` pre-disposal seed capture and `mitosis-resume` delta stripping, and `cordis.patch.yml` generation.
- **Bundle deployment CLI (`scripts/deployDsh.js`)**: `npm run deploy:dsh -- --profile <name> --register --verify` supports `--bundle-dir <dir>`, `--dsh-home <dir>`, `--dsh-cli-root <dir>`, `--no-dsh-cli` (bare package imports), `--link-skills` / `--copy-skills` (offline `<dsh-home>/skills` materialization), and `--no-skills`.

See [PTC Workflows & Mechanical I/O](../contracts/workflow-and-mechanical-io.md) for how `mitosis_workflow` executes compiled workflows on DSH.
