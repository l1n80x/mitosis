---
name: agents-md
description: >-
  Generates or updates directory-scoped AGENTS.md and CLAUDE.md files while
  preserving custom rules. Use when setting up repo or monorepo agent
  guidelines, splitting bloated root instructions, or syncing stale commands
  with code. NOT for single-file /init, onboarding to unfamiliar code
  (mitosis:audit-map), or authoring SKILL.md (mitosis:skill-craft).
argument-hint: "[<path | scope>]"
---

# Hierarchical AGENTS.md Maintenance

Create or update hierarchical `AGENTS.md` documentation within the scope the
user requested. Loading this method is not authorization to generate files
across the whole repository.

## Scope and preservation

- Establish the requested directories and whether the task is generation, update
  or a read-only audit. A whole-codebase pass requires that scope to be
  requested. Ordinary exploration of an unfamiliar repository returns findings
  without generating instructions.
- Preserve existing human-authored guidance, including text without a `MANUAL`
  marker and any `## Agent skills` section (`docs/agents/*.md` pointers) created
  by `/mitosis:tracker-setup`; a missing marker does not establish machine ownership.
  When provenance is unclear, propose a scoped diff or ask before replacing
  conflicting guidance.
- Report orphaned files and broken parent links first. Never delete an existing
  `AGENTS.md` without specific approval. Repair confirmed links within the
  approved scope; otherwise report the suggested repair.
- Do not edit guidance outside the requested scope to complete a hierarchy.
  Link to the nearest existing applicable parent, or report a missing parent
  that needs separate authorization.

## Hierarchy

Every `AGENTS.md` except the root carries a parent tag, giving a navigable tree:

```
/AGENTS.md                          ← root (no parent tag)
├── src/AGENTS.md                   ← <!-- Parent: ../AGENTS.md -->
│   ├── src/components/AGENTS.md    ← <!-- Parent: ../AGENTS.md -->
│   └── src/utils/AGENTS.md         ← <!-- Parent: ../AGENTS.md -->
└── docs/AGENTS.md                  ← <!-- Parent: ../AGENTS.md -->
```

## Template

Use a two-tier template rather than repeating an encyclopedia in every
directory: a compact **Root `AGENTS.md` routing map** at the repository root
and a minimal **delta-only Child `AGENTS.md`** in subdirectories.

### Root `AGENTS.md` (routing map)

```markdown
<!-- Generated: {timestamp} | Updated: {timestamp} -->

# {Project Name}

{One short paragraph: repository purpose and primary stack}

## Commands

| Task | Command |
|------|---------|
| Build | `{build_command}` |
| Test | `{test_command}` |
| Check / Lint | `{check_command}` |

## Top-Level Modules

| Path | Responsibility | Guidance |
|------|----------------|----------|
| `src/` | {Core implementation} | `src/AGENTS.md` |
| `tests/` | {Test suites and fixtures} | `tests/AGENTS.md` |

## Progressive Disclosure

- Architecture & ADRs: `{path_to_architecture_or_adrs}`
- Domain glossary & contracts: `{path_to_domain_docs}`
- Repo-wide non-obvious invariants: {only judgment calls not enforceable by linters/types/hooks}

<!-- MANUAL: Any manually added notes below this line are preserved on regeneration -->
```

### Child `AGENTS.md` (delta-only)

Omit repetitive `Common Patterns` and `Internal/External Dependencies`
boilerplate when inherited from the root; record only what is specific to this
directory.

```markdown
<!-- Parent: {relative_path_to_parent}/AGENTS.md -->
<!-- Generated: {timestamp} | Updated: {timestamp} -->

# {Directory Name}

## Purpose
{One concise paragraph: local responsibility and boundaries}

## Key Files

| File | Description |
|------|-------------|
| `file.ts` | Purpose in one line |

## Local Invariants & Commands
{Only non-obvious local invariants, gotchas, or directory-scoped commands that differ from root; omit if none}

<!-- MANUAL: Any manually added notes below this line are preserved on regeneration -->
```

Empty directories: skip when there are no files and no subdirectories; write a
minimal Purpose plus Subdirectories file for a pure container; skip or minimize
for generated-only content (`*.min.js`, `*.map`); describe configuration purpose
for config-only directories.

## Workflow

1. **Map** the relevant directories, excluding generated and dependency folders
   (`node_modules`, `.git`, `dist`, `build`, `__pycache__`, `.venv`, `coverage`).
   Use an exploration agent for a broad search when authorized.
2. **Plan** by meaningful directory boundaries, tracked by depth so parents are
   written before children and parent links resolve. Group related small areas;
   split large ones at real boundaries. Process independent areas concurrently
   when authorized, never editing the same file concurrently.
3. **Generate** each file after reading enough of the directory to state
   purpose, interfaces and local conventions; use focused excerpts of large or
   generated files.
4. **Update** an existing file by reading it, separating generated sections in
   scope from `<!-- MANUAL -->` blocks, any `## Agent skills` section created by
   `/mitosis:tracker-setup`, and other human guidance, comparing against the current
   directory (files added or removed, structure changed, rules that would
   conflict), and merging: preserve `## Agent skills` intact (avoiding duplicate
   ADR/domain-glossary pointers under `## Progressive Disclosure` when already
   covered there), update authorized generated content without dropping existing
   instructions, resolve consequential conflicts with the user, and bump the
   timestamp only for content actually changed.
5. **Validate**: every in-scope `<!-- Parent: -->` path resolves on disk; every
   file or directory path listed in markdown tables exists on disk; orphaned
   files are reported, not deleted; requested areas are covered; claims match
   current source (age alone is not a reason to rewrite).

   ```bash
   find . -name "AGENTS.md" -type f -not -path "*/node_modules/*" -not -path "*/.git/*" -not -path "*/dist/*" -not -path "*/build/*" -not -path "*/__pycache__/*" -not -path "*/.venv/*" -not -path "*/coverage/*" -not -path "*/ref/*" | while read -r f; do
     dir="$(dirname "$f")"
     parent="$(sed -n 's/^<!-- Parent: \(.*\) -->$/\1/p' "$f")"
     if [[ -n "$parent" && ! -f "$dir/$parent" ]]; then
       echo "Broken parent link in $f -> $dir/$parent"
     fi
     awk -F'|' '
       /^## (Top-Level Modules|Key Files|Subdirectories)/ { in_table=1; next }
       /^## / { in_table=0 }
       in_table {
         if ($0 ~ /^\|[-: |]+\|$/) next
         for (i = 2; i <= NF; i++) {
           if ((i == 2 || $i ~ /`[^`]*AGENTS\.md`/) && match($i, /`[^`]+`/)) {
             print substr($i, RSTART + 1, RLENGTH - 2)
           }
         }
       }
     ' "$f" | while read -r entry; do
       [[ -e "$dir/$entry" ]] || echo "Missing table path in $f -> $dir/$entry"
     done
   done
   ```

6. **Report** the exact generated and updated paths, validation results, and
   unresolved ownership or orphan findings, distinguishing proposed changes from
   files written.

Prefer deterministic guardrails over steering prose: mechanical rules (banned
APIs, syntactic shapes, import boundaries, file locations) belong in linters,
pre-commit hooks, or CI checks rather than `AGENTS.md` or `CODING_STANDARDS.md`,
and an unwired check script or a repository with zero automated pre-commit/CI
guardrails should be surfaced as a finding during audits. Descriptions name real
files accurately and say something specific about the directory; generic
boilerplate is worse than a shorter file.

## Eliminating recurring agent mistakes

When an agent mistake recurs across commits, reverts, review threads, or user
corrections (`>= 2` occurrences), assume future contributors see only the file
they opened and copy the nearest compiling example. Invoking `agents-md`
authorizes `AGENTS.md` edits within the requested directory scope only: propose
Tiers 1–4 code, linter, CI, or test guardrails first and obtain explicit user
authorization before editing source, configs, or tests outside `AGENTS.md` (and
confirm before retiring any human-authored `AGENTS.md` rule). Address each
mistake class at the **highest enforceable tier** rather than appending more
prose:

1. **Architecture**: give each state slice one owner and each task one supported
   path; hide internal modules so wrong imports fail, replace hand-synced lists
   with a single source of truth, and delete deprecated paths an agent would copy.
2. **Static types**: make invalid states unrepresentable in the type system so
   misuse fails compilation directly.
3. **Replacement-naming lints**: if bad code still typechecks, add a lint or CI
   rule whose error message **names the exact file, type, or helper to use
   instead** (ratcheting only newly added occurrences when legacy debt exists).
4. **Behavioral tests**: add or repair tests so they fail when the guarded
   behavior breaks and stay green across internal refactors.
5. **`AGENTS.md` prose last**: write prose rules only for irreducible judgment
   calls; if a rule already sat in `AGENTS.md` unenforced and broke again,
   propose promoting it to Tiers 1–4 and retire the prose rule with user
   confirmation once the mechanical guardrail is active.

When authorized to add a new lint or check, prove it fails against a real past
mistake in `/tmp` or a test fixture before trusting it, run the identical check
locally and in CI, and require any inline exception to state a reason, expiry
date, and human approval.
