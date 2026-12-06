# Skill Discovery

Operational reference for searching configured local repositories (`owned` first, then
`trusted`) offline before querying external CCPM registries or drafting a duplicate
skill. Search results are discovery metadata, never execution authority — audit any
unfamiliar skill before running or enabling it. Invoke bundled scripts via
`python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/<script>.py"`
(substituting `<skill-root>` for `${CLAUDE_PLUGIN_ROOT}/skills/skill-craft` when `CLAUDE_PLUGIN_ROOT` is unset).

## 1. Local source search

Config defaults to `~/.config/skills-search/sources.json` (override with `--config` /
`--cache`; source-owner inventory paths can also be supplied via
`MITOSIS_SKILL_SOURCE_INVENTORY` for `source_contract.py` and surface audits):

```bash
# Register an owned or trusted local git skill repo
python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/local_sources.py" \
  register --id <source-id> --path <repo-path> --tier {owned,trusted} \
  [--ref HEAD] [--priority 10] [--skill-root skills]

# List configured sources and index health
python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/local_sources.py" list

# Search metadata and bodies offline across tiers
python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/local_sources.py" \
  search "<query>" [--tier {owned,trusted}] [--term <extra-term>] [--limit 20]

# Read a specific file from an immutable source commit without mutating worktrees
python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/local_sources.py" \
  read --source <source-id> --commit <full-sha> --path <rel-path>
```

- **Exit codes**: `0` = complete coverage across configured sources (or verified
  immutable read), `1` = partial/incomplete source coverage or no match (inspect
  degraded sources via `list` rather than claiming nothing exists locally), `2` =
  missing/invalid source config or non-immutable ref.

## 2. Private query hygiene

`local_sources.py` runs 100% offline. Never copy proprietary internal paths, customer
names, or private codenames from a local miss into external CCPM queries — generalize to
public capability terms first.

## 3. External CCPM fallback

When local `owned`/`trusted` search has no match, run `ccpm` directly (falling back to
`npx @daymade/ccpm <subcommand>` if `ccpm` is not globally installed; supports
`@org/skill-name` namespacing):

```bash
# Read-only discovery and inspection (no confirmation needed)
ccpm search <query> [--limit <n>] [--tags <t1,t2>] [--author <name>] [--smart]
ccpm popular [--limit <n>]
ccpm recent [--limit <n>]
ccpm info <skill-name>
ccpm list

# Mutating install/update/remove (requires explicit user authorization; audit in /tmp first)
ccpm install <skill-name> [--project] [--force]
ccpm update [name] [--all]
ccpm uninstall <skill-name>
```

- **Catalog reload reminder**: after any install, update, or uninstall, tell the user to
  restart Claude Code (or start a new session) so the startup skill catalog reloads.
- **MCP alternative**: Claude Desktop/MCP hosts can configure
  `{"mcpServers": {"skill-search": {"command": "npx", "args": ["-y", "skills-search-mcp"]}}}`.
  `skills-search-mcp` queries remote CCPM only and does not inspect local
  `local_sources.py` repositories.
