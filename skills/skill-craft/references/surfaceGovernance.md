# Surface Governance

Operational guide for reconciling the 5-layer Claude Code and Codex skill surface
without losing cold capabilities, auditing project dual roots, isolating cold bundles,
gating invocation flags, retiring superseded copies safely, and verifying fresh-host
delivery. Invoke bundled scripts via
`python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/<script>.py"`
(substituting `<skill-root>` for `${CLAUDE_PLUGIN_ROOT}/skills/skill-craft` when `CLAUDE_PLUGIN_ROOT` is unset).

## 1. Five-layer surface model

Never answer *"how many skills load?"*, *"why did my skill disappear?"*, or *"why is
the catalog truncated?"* from `ls ~/.claude/skills` alone. Reconcile all **5 layers**
in authority order (`L1 Canonical source -> L3 Discovery policy -> L2 Installed inventory -> L4 Model-visible catalog -> L5 Runtime cold resources`):

| Layer | Role | Authoritative evidence |
|-------|------|------------------------|
| **1. Canonical source** | Git-tracked source of truth where edits happen | Source repos (`skills/<name>/SKILL.md`, `plugin.json`, `marketplace.json`), `source_contract.py` |
| **2. Installed inventory** | Materialized copies/symlinks on disk | `claude plugin list --json`, `~/.claude/skills/`, `~/.claude/plugins/cache/`, `~/.agents/skills/` (vs legacy `~/.codex/skills/`), project `.claude/skills/` and `.agents/skills/` |
| **3. Discovery policy** | Host enablement, lexical exclusions, frontmatter gates | `~/.claude/settings.json` (`enabledPlugins`), `~/.codex/config.toml` (`[[skills.config]]`), `codex-active-skills.json`, `disable-model-invocation` / `user-invocable` |
| **4. Model-visible catalog** | Actual `name: description` entries injected into the session prompt | `audit_claude_skill_surface.py`, `audit_codex_skill_surface.py`, `codex debug prompt-input` |
| **5. Runtime cold resources** | On-demand `SKILL.md` bodies, `references/*.md`, `scripts/*.py` | Reachable via `Read`/`Bash` through visible routers without spending L4 catalog budget |

| Observed symptom | Reconciliation action |
|------------------|-----------------------|
| Edited `SKILL.md`, but live session still uses old behavior | `L1 -> L2/L4` drift: never edit `~/.claude/plugins/cache/` in place; sync from L1 canonical repo and reload session |
| Enabled skills vanish near the end of the listing or descriptions clip | `L3 -> L4` catalog truncation (Codex clips around `~165` chars under heavy skill counts): run surface audits below, front-load descriptions (`<= 420` chars), and isolate leaf bundles behind an L4 router |
| Codex skill still loads (or fails to hide) despite `config.toml` rule | `L2 <-> L3` lexical path mismatch: `[[skills.config]] path = "..." enabled = false` in `~/.codex/config.toml` must match the **exact lexical discovery path** Codex scanned, not merely `realpath` |
| Project skill works in Claude Code but diverges in Codex/Agents | `L2` project dual-root drift: run `audit_project_skill_roots.py <project-root>` |

### Claude surface audit

Zero-turn offline Claude Code init catalog probe (`audit_claude_skill_surface.py`;
scrubs API keys, hits `127.0.0.1:9`):

```bash
python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/audit_claude_skill_surface.py" \
  [--claude-bin claude] [--cwd <dir>] [--catalog-jsonl <frozen.jsonl>] \
  [--require-visible <skill-name>] [--require-absent <retired-name>] [--timeout 45] [--json]
```

### Codex surface audit

Codex catalog visibility, lexical config, and truncation pressure audit
(`audit_codex_skill_surface.py`; resolves source sync inventory via
`--source-inventory-json`, `--source-sync-script`, or `MITOSIS_SKILL_SOURCE_INVENTORY`):

```bash
python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/audit_codex_skill_surface.py" \
  [--cwd <dir>] [--config ~/.codex/config.toml] [--activation-manifest <json>] \
  [--agents-root ~/.agents/skills] [--source-sync-script <path>] \
  [--source-inventory-json <json>] [--prompt-json <p.json>] [--skills-json <s.json>] \
  --require-visible <name> [--max-visible <N>] [--required-only] [--summary] [--json]
```

- **Exit codes**: both surface audit scripts return `0` = visibility and budget
  assertions satisfied, `1` = missing/unexpected skill, truncation pressure, or
  source/install drift, `2` = invalid/unavailable evidence stream. Always pass
  `--require-visible <name>` when using `--required-only`.

## 2. Project dual-root audit

Audits `<project>/.claude/skills/` against `<project>/.agents/skills/` without
modifying either tree (`audit_project_skill_roots.py`):

```bash
python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/audit_project_skill_roots.py" \
  [--json] <project-root>
```

- **Per-skill statuses**: `canonical_router` (thin intentional router to shared
  implementation), `shared_target` (clean symlink to canonical directory — preferred),
  `identical_copy` (byte-identical copies across both roots), `single_root` (present in
  one harness root only), `drift` (diverged copies), and `invalid` (broken symlink or
  malformed `SKILL.md`).
- **Exit codes**: `0` = clean, `1` = `drift` detected, `2` = `invalid` entry or root
  error.

## 3. Cold-bundle routing

Keep one concise router skill visible in L4 while specialist manuals and scripts stay
cold in L5 (`references/` or `[[skills.config]] enabled = false` in Codex). Keep
`SessionStart` and mode-activation hooks restricted to active mode state or short
retrieval pointers — never let a hook read, trim, or concatenate `SKILL.md` or
`references/*.md` bodies into resident L4 context, which silently defeats L5 progressive
disclosure and introduces a second drifting copy of instructions. After hiding any leaf
bundle, verify at least one cold capability still resolves end-to-end through the visible
router.

## 4. Invocation gating

Before setting `disable-model-invocation: true` on an existing `[AUTO]` skill merely to
save catalog tokens, check 90-day local invocation evidence (when authorized) so
actively auto-triggered workflows are not silently broken.

## 5. Recoverable retirement

Confirm every deletion, cache prune, or skill retirement with the user first:

- **Prohibited destructive commands**: never run `rm -rf` on skill directories or
  blindly run `claude plugin marketplace remove` followed by `add` (which breaks active
  sessions and discards local state).
- **Cache grace window**: check running sessions before pruning old
  `~/.claude/plugins/cache/<mkt>/<plugin>/<ver>/` directories, keeping the active and
  immediate-prior version grace window.
- **Reversible archive move**: retire superseded or duplicate local skills by moving
  them into `~/.claude/retired-skills/<reason>-<YYYY-MM-DD>/<skill-name>/` with a
  `manifest.json` recording original lexical path, `realpath`, file modes, SHA-256
  digests, `superseded_by`, and exact rollback commands.

## 6. Fresh-host delivery

When a request requires a skill to be **locally available** on the host, run
`audit_skill_delivery.py`:

```bash
python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/audit_skill_delivery.py" \
  --delivery-contract <contract.json> [--json] <skill-dir>
```

- **Contract schema**: `{"schema_version": 1, "user_outcome": "...", "scope": "marketplace|project", "source_repo": "...", "skill_name": "...", "installed_path": "...", "inventory": "..."}`.
- **Exit codes**: `1` = delivery `unknown` (static checks pass, but live host catalog
  loading and `user_outcome` still require fresh-host surface verification via
  `audit_claude_skill_surface.py` / `audit_codex_skill_surface.py`), `2` = `invalid`
  source/identity/contract.
