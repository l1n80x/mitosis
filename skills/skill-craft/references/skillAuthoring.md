# Skill Authoring

Operational reference for checking capability ownership, researching prior art,
grounding technical claims, structuring skill directories, enforcing audience-aware
privacy, authoring frontmatter, maintaining 1-hop progressive disclosure, writing clean
prompt prose, and scaffolding canonical source bundles. Invoke every script via
`python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/<script>.py"`
(or `<skill-root>/scripts/<script>.py` when `CLAUDE_PLUGIN_ROOT` is unset).

## 1. Capability ownership

Run this check **before** generic authoring or any specialized distillation branch:

1. **Discover installed skill roots** (search for `SKILL.md` files, never directories
   named `skills`, because marketplace/cache/suite directories are named after the
   skill):
   ```bash
   find ~ -type f -name SKILL.md -not -path '*/node_modules/*' -not -path '*/.git/*' > /tmp/all-skills.txt
   for r in '/.claude/skills/' '/plugins/marketplaces/' '/plugins/cache/' '/.codex/skills/' '/.agents/skills/'; do
     printf '%6s  %s\n' "$(grep -c "$r" /tmp/all-skills.txt || true)" "$r"
   done
   xargs grep -li -e '<domain-term>' -e '<域内术语>' < /tmp/all-skills.txt
   ```
   Verify expected roots show non-zero counts so permission skips never look empty.
2. **Determine repository ownership** via `.claude-plugin/marketplace.json` (`owner`) or
   `git remote -v` (treat forks of upstream repos as third-party; when neither exists,
   ask the user rather than guessing). Do not infer ownership from the first caller:
   compare supported inputs, outputs, and update lifecycle independently.
3. **Route by ownership tier**:
   - **Owned skill**: keep one entry when tasks share identity, authorization,
     lifecycle, and user intent; add a sibling only for a distinct invocation,
     permission, or distribution boundary. State the plan's ownership chain:
     `user entry -> executable owner/upstream -> verified increment home -> update path -> completion evidence`.
   - **Third-party skill**: never clone its engine into your bundle. Keep a thin
     verified increment (invocation adapter, pitfalls, acceptance) in your workflow,
     reference the upstream skill by namespaced identity (`/suite:skill`), and ensure
     emitted identifiers resolve across the seam.
   - **Unrelated project-local skill**: re-verify and harvest portable rules into
     your skill (discarding stale or project-narrow assumptions), then follow the
     recoverable retirement sequence in `SKILL.md` Mode 3 (`references/skillMigration.md`)
     only with the owner's consent.

## 2. Prior art research

Separate **infrastructure** from **domain methodology**:

- **Domain methodology**: pull the discipline's canonical science and standards into
  context via search/docs before drafting (for example, graphical perception rankings
  for visualization, RFC/spec rules for protocols), plus the user's private SOP. Tell
  the user which field sources you are consulting.
- **Infrastructure channel priority**: (1) live conversation or explicitly approved
  mined history -> (2) local SOPs/`CLAUDE.md`/skills -> (3) installed plugins & MCPs
  -> (4) `skills.sh` -> (5) Anthropic official plugins -> (6) GitHub MCP servers ->
  (7) official API docs -> (8) npm/PyPI. Clone and read actual source, auth headers,
  tests, maintenance, proxy/network assumptions, license, and dependency weight rather
  than trusting READMEs.
- **Complementary dependency contract**: keep official/independently maintained skills
  unmodified and verify handoff; bundle only owned self-contained helpers with a single
  canonical source, or explicit offline/approved forks with provenance and replacement
  tests. Missing dependencies fail explicitly — never guess APIs or switch accounts
  silently.
- **Trigger precedence ladder**: when a skill deliberately overlaps or loses
  auto-routing to crowded installed competitors (verify early via realistic prompts):
  `rename` (if accidental) -> `description tiebreaker ("Supersedes X...")` ->
  `consolidate` (if competitor is your own) -> `manual /skill invocation` ->
  `consent-gated SessionStart routing hook` (requires explicit user approval before
  modifying global host settings; never ship static `hooks/hooks.json` uninvited).

## 3. Evidence grounding

- **Technical claim authority ladder**: `observed runtime behavior > machine-readable contract > exercised production code > official docs > memory` (mark unverified memory explicitly). Verify `"landed"` claims against the target ref (`git show <ref>:<path>`), never commit messages alone. Treat `"not supported / impossible"` as a hypothesis until UI traffic, alternate channels, and documented identifiers are exhausted.
- **Runtime-verified examples**: verify every code snippet, security pattern, and CLI
  flag against official documentation or the target runtime before embedding it (for
  example, language semantics governed by `go.mod`, CPython interning vs value equality,
  OpenSSL `get0`/`get1` reference counts, or off-TTY `gh issue view --json` behavior). A
  cited source list never substitutes for runtime verification, because community posts
  routinely repeat version-skewed claims.
- **Time-sensitive facts**: keep release/`last verified` dates as anchors; mark
  pricing/quotas as volatile; never write `"before date X do Y, after date X do Z"`.

## 4. Bundle anatomy

- **`SKILL.md`**: routing, core decisions, and fragile steps (`<= 500` lines; zero
  `## Version` or `## Changelog` sections).
- **`scripts/`**: deterministic tools invoked via `python3 -IB`; mutable user state
  lives in `~/.<skill-name>/`, never inside the update-wiped skill directory.
- **`references/`**: single-concept `<topic><Specificity>.md` (`<= 2` words, `<= 500`
  lines) files split by independent change cadence and reader intent, kept 1-hop
  reachable from `SKILL.md`, which owns every rule and schema its work needs because the
  work may run inline (dispatched `agents/*.md` link only worked examples; plus `REQUIRED_RESOURCE_EDGES`
  when editing inside the Mitosis repository) with zero duplication of `SKILL.md`,
  multi-topic omnibus manuals, or glued `A and B` headings bundling non-covarying phases,
  surfaces, or control planes.
- **`assets/`**: output templates, boilerplate, or `<target-skill>/assets/components/`
  frozen verbatim-embed shelves (never auto-loaded into prompt context).

## 5. Audience privacy

- **Audience detection**: `quick_validate.py --audience {auto,public,private}` queries
  `gh` to determine whether the destination repository is public or private.
- **Public skill rules**: forbid personal home paths, real usernames, hardcoded
  `~/.claude/skills/` dependencies (teaching carve-outs allowed), leaked credentials,
  internal hostnames, private codenames, and customer identifiers.
- **Private skill rules**: report portability notes without rewriting working paths or
  accounts unless the owner explicitly asks. Pair automated checks (`security_scan.py`)
  with a manual semantic privacy read-through before publishing or exporting any bundle.

## 6. Frontmatter schema

- **Mitosis bundle keys**: inside the Mitosis repository (`${CLAUDE_PLUGIN_ROOT}/scripts/checkBundle.js`, or `<mitosis-repo>/scripts/checkBundle.js` containing `.claude-plugin/plugin.json` when `CLAUDE_PLUGIN_ROOT` is unset), skills allow only
  `name`, `description`, `argument-hint`, `disable-model-invocation`, `user-invocable`,
  `metadata`, and `license`; isolate subagents and tool restrictions via `agents/*.md`.
- **Standalone host keys**: standalone Claude Code skills outside Mitosis may also use
  `context: fork`, `agent`, `model`, and `hooks` (avoid `allowed-tools` unless required).
- **Fork task provenance**: any `context: fork` skill taking `$ARGUMENTS` **must** open
  with a task-provenance hard stop: if the caller supplied no target for *this*
  invocation, stop immediately rather than inferring from disk or inventing a task.
- **Description sizing**: keep `description` under `1024` chars (`quick_validate.py`
  warns `> 420`); front-load `<what it does>. Use when <primary trigger>` in the first
  `~160` chars for Codex truncation; open with `MUST be used before ...` only for hidden
  trigger moments; tune from real misfires rather than speculative up-front loops on
  brand-new skills.

## 7. Progressive disclosure

- **One-hop reference graph**: keep `SKILL.md` (`<= 500` lines) focused on mode routing,
  universal invariants, and the common path. Link every conditional workflow, schema,
  and deep checklist directly from `SKILL.md` to `references/<file>.md` (`<= 500` lines
  each; include grep anchors if large) without reference-to-reference chains that hide
  mandatory gates.
- **Full load-chain consistency**: trace `host rules -> hook -> SKILL.md -> conditional
  reference -> subagent` as one execution graph rather than writing files in isolation.
  Cut local over-explanation of baseline model competence or co-loaded host rules, ensure
  leaf `references/*.md` and `agents/*.md` never overturn entry invariants, and forbid
  activation hooks from concatenating or trimming skill Markdown into resident context.
  A dispatched agent holds its owning skill (`skills: [mitosis:<skill>]` in Mitosis)
  and keeps only its assignment, boundaries and report — never a copy of the skill's
  rules.
- **Shared schema decoupling**: when skills share a continuation or record format (such
  as `sessionState.md` or `ADR-FORMAT.md`), keep only field definitions and validation
  rules in the shared resource while each caller retains ownership of its distinct
  artifact and persistence policy (chat recap != scratch note != handoff != ticket).
- **Script interface declarations**: document for every script under `scripts/` whether
  it is read, copied, or executed, its CLI flags, outputs, dependencies, and non-zero
  failure exit codes (checkers inspecting zero items must fail non-zero, never pass
  vacuously).

## 8. Prompt prose

Write operational guidance solely for the executing agent on the active task:

- **Zero process residue**: omit revision narration, migration rationale, self-correction
  asides, and disclaimers aimed at an imagined reviewer. Keep refactoring history and
  design rationale in maintainer docs (`docs/`), out of `SKILL.md`, `references/*.md`,
  and `agents/*.md`.
- **Structural repair over defensive patches**: do not stack `"this does not mean X"`
  disclaimers onto an ambiguous rule — negative patch-stacking preserves the review
  dispute inside the prompt and compounds instruction noise. Redraw the section boundary
  or rewrite the positive decision rule directly.
- **Contextual `Claudish` editing**: eliminate formulaic self-assertion, compressed
  multi-noun stacks, and phrasing that assumes the reader saw an earlier draft
  (`https://slhck.info/software/2026/06/22/claudish.html`) by rewriting concrete passages
  in context.
- **Scoped prompt heuristics**: apply style heuristics (such as affirmative phrasing or
  emphasis tokens) only where a concrete failure case warrants them rather than as
  universal laws; state explicit negative gates (`NOT for...`, hard safety stops)
  directly whenever exclusion belongs to the contract.
- **Unbounded evidence-backed findings**: never embed fixed numerical quotas (`"find top
  3 issues"`, `"list 5 risks"`) in review or audit prompts — quotas manufacture inflated
  findings on clean targets and truncate real defects past `N`.

## 9. Bundle scaffolding

Executed via `python3 -IB`:

- **Canonical source check** (`source_contract.py`):
  ```bash
  python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/source_contract.py" \
    check-path <skill-dir> [--repo <repo>] [--scope {auto,marketplace,project}] [--phase {create,delivery}]
  ```
  Subcommand `audit` adds `[--inventory <json>] [--install-path <path>]` (or reads
  `MITOSIS_SKILL_SOURCE_INVENTORY` when `--inventory` is omitted). Exits non-zero if
  the target sits inside an ephemeral plugin/marketplace cache or fails source
  registration invariants.
- **Skill initialization** (`init_skill.py`):
  ```bash
  python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/init_skill.py" \
    <skill-name> --path <parent-dir> [--repo <repo>] [--scope {auto,marketplace,project}] [--inventory <json>]
  ```
- **Structure validation** (`quick_validate.py`):
  ```bash
  python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/quick_validate.py" \
    --format json [--audience {auto,public,private}] <skill-dir>
  ```
  Exit `0` = valid (`warnings` array still requires review, including bundled files
  unreachable from `SKILL.md`), `1` = invalid. Run `selftest_validators.py` when
  modifying validator logic itself (`scripts/utils.py` provides shared frontmatter/path
  helpers imported by the validator and eval scripts).
