---
name: verify-harness
description: >-
  Creates and maintains repo-local verification skills that drive the live
  running app (verify-*) or formal proof checks. Use when setting up
  repeatable end-to-end app verification, feature maps, or project
  formal-check harnesses. NOT for general SKILL.md authoring
  (mitosis:skill-craft) or unit-level property tests
  (mitosis:property-testing).
argument-hint: "[live | formal] [create | maintain] [<target-area-or-skill>]"
license: MIT
---

# Project Verification Harnesses

Generate or maintain a project-local verification skill inside the target
repository's skill directory (`.claude/skills/` in Claude Code, `.agents/skills/`
in Codex/OpenCode, or `.cursor/skills/` when the repository already standardizes
there) so cold future agents can prove user-facing behavior or formal invariants
without guessing commands, selectors, or model drift.

## Mode router

| Mode | User intent | Reference |
|------|-------------|-----------|
| **1. Live app harness (`live create` / `live maintain`)** | Generate `<project-skills>/verify-<app>/SKILL.md` plus `<project-skills>/verify-<app>/features/*.md` to launch, health-check, drive, capture proof, and clean up a real UI/CLI/API app, or run periodic drift upkeep against the live app | [references/liveHarness.md](references/liveHarness.md), [references/featureMap.md](references/featureMap.md) |
| **2. Formal model harness (`formal create` / `formal maintain`)** | Generate a project-local formal verification skill (TLA+, Lean 4, SMT, or code-level verifier) for high-consequence invariants with sync-commit coverage tracking, or reconcile verification models after code churn | [references/formalHarness.md](references/formalHarness.md) |

For generic skill frontmatter validation, trigger tuning, or collection-wide
governance outside app/formal verification harnesses, use `/mitosis:skill-craft`.

## Shared invariants

1. **Interview the repository before the user**: determine surfaces, startup
   commands, ports, seed data, harnesses, concurrency/race exposure, and
   state-isolation constraints directly from source, manifests, tests, and docs;
   ask the user only what cannot be observed in the checkout.
2. **Product code isolation during upkeep**: `maintain` runs edit only the
   verification skill directory (`SKILL.md`, `features/`, models, properties, and
   owned helper scripts). Never modify product code during an upkeep pass unless
   explicitly requested, and never weaken a feature journey, invariant, or model
   bound merely to force a green run — report real product regressions as
   findings.
3. **Isolated mutant / end-to-end proof before handoff**: an unexecuted
   verification skill is a draft. Execute a live harness end-to-end on at least
   one mapped feature (confirming proof artifacts survive teardown), and execute
   a formal harness red-light check strictly inside `/tmp` or a disposable `git
   worktree` — never mutating product source in the live checkout (mutate a
   `/tmp` copy of the `.tla`/`.lean` model transition for standalone model
   checks, or an isolated `/tmp`/worktree source copy for code-level verifiers).
4. **Owned-PID process teardown**: never kill processes by bare name (`pkill
   node`); track and terminate only PIDs, containers, or PTY/tmux sessions
   started by this verification run.
5. **Outward-action authorization**: confirm with the user before opening pull
   requests, installing external toolchains, or starting unrequested network
   services beyond `127.0.0.1`.

## Completion verification

1. Run the generated or updated verification skill cold once end-to-end and
   confirm cleanup leaves zero orphaned processes while preserving proof
   artifacts at their documented path.
2. Validate the generated project-local skill directly when Mitosis is installed:
   `python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/quick_validate.py" --format json "<verify-skill-dir>"`
   (substituting `<mitosis-repo>/skills/skill-craft` when `CLAUDE_PLUGIN_ROOT` is
   unset), ensuring valid frontmatter (`name` and `description`) and zero
   unresolved placeholders.
3. Report the outcome (`clean`, `changed`, or `blocked` for live upkeep; `in sync`,
   `updated`, `bug`, or `blocked` for formal upkeep), exact rerun commands,
   verified scope, and unverified stand-in or bound limitations.

---
