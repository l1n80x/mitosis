---
type: Architecture
title: "Dual-Host Runtime Architecture (Claude Code & DSH)"
description: How one source tree serves Claude Code subprocess hooks and DeepSeek Harness in-process Cordis plugins, presets, and isolated skill catalogs.
tags: [architecture, claude-code, dsh, hooks]
generated:
  by: mitosis-repowiki
  at: "2026-12-14T09:41:05.226Z"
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

## DSH Compilation, Static Runtime Modules & Skill Catalog Isolation (`scripts/deployDsh.js`, `scripts/dsh-runtime/`)

Running `npm run deploy:dsh` compiles the repository into `~/.local/share/dsh-mitosis-bundle` (`@local/dsh-mitosis`) and patches the active DSH profile (`cordis.patch.yml`):

- **Zero-symlink host skill mounting**: User-facing skills are rewritten (`mitosis:<skill>` -> `<skill>`, `mitosis:<agent>` -> `mitosis-<agent>`) into `dsh-skills/` and mounted via an additive `@deepseek-ai/dsh-skill-filesystem` provider (`id: mitosis-skills`, `includeDefaultRoots: false`), leaving `~/.dsh/skills` untouched.
- **Static ESM runtime modules (`scripts/dsh-runtime/*.mjs`)**: `deployDsh.js` writes `bundle-config.json` (root paths, preset tool maps, workflow metadata, and resolved `@deepseek-ai/*` import specifiers) and copies real syntax-checked `.mjs` modules (`index.mjs`, `workflow-tool.mjs`, `tool-isolation.mjs`, `hooks-bridge.mjs`) directly into the bundle so in-process hooks, `ctx.tools.guard`, `/mitosis`, and `mitosis_workflow` are unit-testable without string-generated JS.
- **Per-specialist skill isolation (`ROLE_IDENTITY_SKILLS` in `scripts/surfaceCatalog.js`)**: Each of the 13 `preset-mitosis-<role>` presets mounts only its own `agent-skills/<role>` directory containing method skills that worker genuinely loads during execution — never upstream dispatcher skills (for example `function-analyzer`, `spec-checker`, and `wiki-writer` mount empty `[]` catalogs so workers never waste turns invoking their parent dispatcher skill).
- **Native preset rows for live HMR**: Specialist presets emit only native `@deepseek-ai/*` plugin rows (`@deepseek-ai/dsh-skill`, `dsh-tool-skill`) and stamp `cordis.patch.yml` so live DSH file watchers hot-reload presets and workflows without restarting `dsh-web.service`.

See [PTC Workflows & Mechanical I/O](../contracts/workflow-and-mechanical-io.md) for how `mitosis_workflow` executes compiled workflows on DSH.
