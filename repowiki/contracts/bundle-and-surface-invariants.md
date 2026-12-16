---
type: Contract
title: "Bundle & Surface Validation Invariants"
description: Shared frontmatter/YAML codec, inventory sets, namespace disjointness, agent tool floors, held-skill frontmatter rules, and distribution allowlists enforced by scripts/lib/frontmatter.js, scripts/checkBundle.js, and scripts/buildBundle.js.
tags: [contracts, validation, bundle, skills, agents, frontmatter]
generated:
  by: mitosis-repowiki
  at: "2026-12-16T10:19:16.453Z"
---

# Bundle & Surface Validation Invariants

`npm run check` executes `scripts/checkBundle.js` alongside domain sub-suites (`scripts/runChecks.js`). Adding, renaming, or retiring any skill, specialist agent, or workflow requires keeping the shared frontmatter codec and four coupled surface contracts aligned.

## 1. Shared Frontmatter & YAML Document Codec (`scripts/lib/frontmatter.js`)

All Markdown frontmatter validation, skill/agent compilation, and YAML patch emission share one zero-dependency codec in `scripts/lib/frontmatter.js` rather than duplicating ad-hoc YAML parsers or regex strippers:

- **Strict frontmatter parsing & document splitting (`parseFrontmatterYaml`, `splitFrontmatterDocument`, `stripFrontmatter`)**: Rejects tab indentation, unclosed fences, and ambiguous nested plain scalars while handling multi-line double/single-quoted scalars, block scalars (`|`, `>`, `|-`, `>-`), flow sequences/mappings, and UTF-8 BOM/CRLF normalization in single-pass `O(N)` scans. Used by `scripts/checkBundle.js` to validate `skills/*/SKILL.md` and `agents/*.md`, by `scripts/dsh/compileBundle.js` (`extractMarkdownDocument`), and by `scripts/dsh-runtime/index.mjs` (`renderHeldSkill`).
- **Deterministic YAML serialization (`dumpYaml`, `dumpYamlNode`)**: Serializes nested mappings, block sequences, literal block scalars, Unicode/C1-safe quoted strings, and Loader `{ __jsExpr }` expressions for DSH `cordis.patch.yml` generation (`scripts/dsh/compileBundle.js`), verified by round-trip unit suites in `tests/frontmatter.test.js`.

## 2. Disjoint Named Surfaces (`NAMED_SURFACES`)

`scripts/checkBundle.js` computes pairwise intersections across four sets:

- `skills` (`skills/<name>/SKILL.md`)
- `agents` (`EXPECTED_AGENTS` in `scripts/surfaceCatalog.js` <-> `agents/<name>.md`)
- `workflows` (`EXPECTED_WORKFLOWS` in `scripts/surfaceCatalog.js` <-> `workflows/<name>.js`)
- `retired_skills` (`RETIRED_SKILL_DIRS` — permanently reserved retired aliases)

No identifier may appear in more than one surface. Every workflow-backed capability therefore pairs a user-facing dispatcher skill with a distinct workflow name:

| Entry Skill (`/mitosis:<skill>`) | PTC Workflow (`mitosis:<workflow>`) | Specialist Worker (`mitosis:<agent>`) |
| --- | --- | --- |
| `code-improver` | `improve` | `code-reviewer`, `security-auditor`, `perf-analyst`, `fixer` |
| `spec-audit` | `spec-compliance` | `spec-checker` |
| `audit-map` | `audit-context` | `function-analyzer` |
| `patch-validation` | `validate-patch` | `security-auditor` |
| `repowiki` | `repowiki-sync` | `wiki-writer` |

## 3. Specialist Agent Tool Boundaries & Held-Skill Frontmatter

Every `agents/*.md` frontmatter mapping allows only `name`, `description`, `tools`, and optional `color` and `skills` (`ALLOWED_AGENT_KEYS` in `scripts/checkBundle.js`, forbidding `model`, `memory`, `permissionMode`, `hooks`, `mcpServers`, and delegation tools `Agent`, `Task`, `SendMessage`, `TeamCreate`):

- **Universal incremental-persistence floor**: Every agent must include `Read, Write, Edit, Grep, Glob` so review snapshots, dossiers, and wiki pages can be written incrementally to disk.
- **Artifact-only no-Bash specialists (`ARTIFACT_ONLY_NO_BASH_AGENTS`)**: `architect`, `function-analyzer`, `spec-checker`, and `wiki-writer` must declare **exact** tools `["Read", "Write", "Edit", "Grep", "Glob"]` with no `Bash` access.
- **Held-skill frontmatter (`skills`) & transitive `REQUIRED_RESOURCE_EDGES`**: When `skills` is present on `agents/*.md` (`code-reviewer` and `security-auditor` holding `mitosis:code-review`, `function-analyzer` holding `mitosis:audit-map`, `researcher` holding `mitosis:research`, `skill-reviewer` holding `mitosis:skill-craft`, and `spec-checker` holding `mitosis:spec-audit`), `scripts/checkBundle.js` requires a non-empty string list where every item matches `mitosis:<skill>`, resolves to an existing `skills/<skill>/SKILL.md`, and is excluded from `USER_ONLY_SKILLS` (`mitosis`, `tracker-setup`). Held skills preload the owning skill at specialist startup (natively on Claude Code and via runtime startup injection on DSH; see [Dual-Host Runtime Architecture](../architecture/dual-host-runtime.md)) rather than duplicating rules in the agent body or mounting upstream dispatcher skills in mid-execution `ROLE_IDENTITY_SKILLS`. During `REQUIRED_RESOURCE_EDGES` checks, `scripts/checkBundle.js` credits an `agents/*.md` consumer with each held `skills/<skill>/SKILL.md` plus one hop of Markdown links resolved inside that `SKILL.md`, whereas subagent-only resources barred from parent `SKILL.md` files by `FORBIDDEN_RESOURCE_EDGES` (`skills/audit-map/references/microExample.md`, `skills/spec-audit/references/workedExample.md`) must still be linked directly in the agent body.
- **Inbound reference edge & DSH skill policy (`validateRoleIdentitySkills`)**: Every agent in `EXPECTED_AGENTS` must be referenced as `mitosis:<agent>` by at least one skill or workflow and must own an explicit `ROLE_IDENTITY_SKILLS` entry in `scripts/surfaceCatalog.js` referencing only existing non-user-only skills.

## 4. Workflow Reference Allowlist & Distribution Packaging

- Only documents listed in `WORKFLOW_REF_ALLOWED_DOCS` (defined in `scripts/surfaceCatalog.js` and enforced during document scanning by `scripts/checkBundle.js`) may reference `mitosis:<workflow>` identifiers directly; other skills and agents route through the owning entry skill (see [PTC Workflows & Mechanical Host I/O](workflow-and-mechanical-io.md)).
- `scripts/buildBundle.js` packages strictly the `CONTENTS` allowlist (`.claude-plugin`, `assets`, `skills`, `agents`, `workflows`, `hooks`, `scripts`, `tests`, `licenses`, `README.md`, `README_zh.md`, `LICENSE`, `NOTICE`, `package.json`), keeping `.scratch/`, `ref/`, and repository-local `repowiki/` state out of distributed plugin archives.
