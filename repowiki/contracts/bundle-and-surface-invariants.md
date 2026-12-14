---
type: Contract
title: "Bundle & Surface Validation Invariants"
description: Inventory sets, namespace disjointness, agent tool floors, and distribution allowlists enforced by scripts/checkBundle.js and scripts/buildBundle.js.
tags: [contracts, validation, bundle, skills, agents]
generated:
  by: mitosis-repowiki
  at: "2026-12-14T09:41:05.226Z"
---

# Bundle & Surface Validation Invariants

`npm run check` executes `scripts/checkBundle.js` alongside domain sub-suites (`scripts/runChecks.js`). Adding, renaming, or retiring any skill, specialist agent, or workflow requires keeping four coupled contracts aligned.

## 1. Disjoint Named Surfaces (`NAMED_SURFACES`)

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

## 2. Specialist Agent Tool Boundaries

Every `agents/*.md` frontmatter mapping allows only `name`, `description`, `tools`, and optional `color` (forbidding `model`, `memory`, `permissionMode`, `hooks`, `mcpServers`, and delegation tools `Agent`, `Task`, `SendMessage`, `TeamCreate`):

- **Universal incremental-persistence floor**: Every agent must include `Read, Write, Edit, Grep, Glob` so review snapshots, dossiers, and wiki pages can be written incrementally to disk.
- **Artifact-only no-Bash specialists (`ARTIFACT_ONLY_NO_BASH_AGENTS`)**: `architect`, `function-analyzer`, `spec-checker`, and `wiki-writer` must declare **exact** tools `["Read", "Write", "Edit", "Grep", "Glob"]` with no `Bash` access.
- **Inbound reference edge & DSH skill policy (`validateRoleIdentitySkills`)**: Every agent in `EXPECTED_AGENTS` must be referenced as `mitosis:<agent>` by at least one skill or workflow and must own an explicit `ROLE_IDENTITY_SKILLS` entry in `scripts/surfaceCatalog.js` referencing only existing non-user-only skills.

## 3. Workflow Reference Allowlist & Distribution Packaging

- Only documents listed in `WORKFLOW_REF_ALLOWED_DOCS` (`scripts/checkBundle.js`) may reference `mitosis:<workflow>` identifiers directly; other skills route users through the owning entry skill.
- `scripts/buildBundle.js` packages strictly the `CONTENTS` allowlist (`.claude-plugin`, `assets`, `skills`, `agents`, `workflows`, `hooks`, `scripts`, `tests`, `licenses`, `README.md`, `README_zh.md`, `LICENSE`, `NOTICE`, `package.json`), keeping `.scratch/`, `ref/`, and repository-local `repowiki/` state out of distributed plugin archives.
