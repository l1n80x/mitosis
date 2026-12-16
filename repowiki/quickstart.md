---
type: Quickstart
title: "Mitosis Quickstart & Task Routing"
description: Task-oriented entry map for navigating Mitosis skills, specialist agents, PTC workflows, hooks, and DSH deployment.
tags: [quickstart, navigation, architecture]
generated:
  by: mitosis-repowiki
  at: "2026-12-16T10:19:16.453Z"
---

# Mitosis Quickstart & Task Routing

Mitosis ships **34 skills**, **13 tool-isolated specialist agents**, and **5 deterministic PTC workflows** from one Node.js (`>=22.18.0`) zero-dependency repository targeting both **Claude Code** and **DeepSeek Harness (`dsh`)**.

## Commands

| Task | Command | Contract |
| --- | --- | --- |
| Run full test suite | `npm test` | Executes all `tests/*.test.js` suites via `node --test` (`package.json`) |
| Run all static & prompt gates | `npm run check` | Runs `scripts/runChecks.js` (bundle invariants, workflow AST/replay rules, prompt quality, skill-craft, formal sub-suites) |
| Build clean distribution bundle | `npm run bundle` | Copies only allowlisted `CONTENTS` entries via `scripts/buildBundle.js` |
| Compile & hot-deploy to DSH | `npm run deploy:dsh` | Materializes `@local/dsh-mitosis` and stamps `cordis.patch.yml` for live DSH HMR without restarting `dsh-web.service` |

## Task Routing ("Where Do I Look?")

- **Understand how Claude Code and DSH share hooks, skills, and specialists**: read [Dual-Host Runtime Architecture](architecture/dual-host-runtime.md).
- **Add or debug a PTC workflow (`workflows/*.js`) or zero-LLM `<!--mitosis-io:...-->` operation**: read [PTC Workflows & Mechanical I/O](contracts/workflow-and-mechanical-io.md).
- **Add or rename a skill, specialist agent, or workflow without breaking `npm run check`**: read [Bundle & Surface Invariants](contracts/bundle-and-surface-invariants.md).
- **Trace `/chart` -> `/work` -> `/ship`, `.scratch/codemap/index.md`, or `/repowiki` Claim reconciliation**: read [Effort & RepoWiki Lifecycle](workflows/effort-and-wiki-lifecycle.md).

## Architectural Topology

```mermaid
flowchart LR
  Repo["Mitosis Source (skills/, agents/, workflows/, scripts/lib/frontmatter.js)"]
  CC["CLI Hosts (.claude-plugin + hooks/lifecycleEngine.js)"]
  DSH["scripts/deployDsh.js + scripts/dsh/* + scripts/dsh-runtime/index.mjs -> @local/dsh-mitosis"]
  Mech["hooks/workflowEnvelope.js + repoSandbox.js + workflowMechanicalIo.js + repowikiEngine.js"]
  Repo --> CC
  Repo --> DSH
  CC --> Mech
  DSH --> Mech
```

## Source Verification Rule

Treat `repowiki/` as an orientation and cross-file contract map. Always inspect the cited repository files directly before editing code, writing tests, or making review verdicts.
