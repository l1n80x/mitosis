---
name: repowiki
description: >-
  Builds, updates, or queries a repository's source-grounded repowiki/
  knowledge base via parallel wiki-writer agents. Use when running /repowiki
  --init or --update, or orienting via repowiki/. NOT for per-function dossiers
  (mitosis:audit-map) or AGENTS.md files (mitosis:agents-md).
argument-hint: "[--init | --update] [<scope-message>] [--lang <locale>] [--path <dir>]"
license: MIT
---

# RepoWiki

Maintain and consume `<repo>/repowiki/`: a domain-and-workflow-organized architectural wiki backed by line-cited `repo://<path>#L<start>-L<end>` Claims, deterministic link/anchor checks, and zero-token incremental diff preflight.

## Modes of Use

1. **Generate or refresh (`--init`, `--update`, or explicit user request to build/update `repowiki/`)**: Run the generation dispatch below. Never auto-run generation during ordinary coding tasks unless requested.
2. **Orient & retrieve (when `repowiki/` already exists and the task needs codebase orientation)**:
   - Read `repowiki/quickstart.md` first (falling back to `repowiki/index.md` if `quickstart.md` is absent), then follow relative links to the 1–3 domain or workflow pages covering your task.
   - Treat `repowiki/` as an architectural map and contract synthesis, **not** a substitute for reading live code before editing: always inspect the cited source files directly before modifying code, writing tests, debugging, or rendering review/security verdicts.

## Dispatch — Do Not Author Multi-Page Wikis Inline

Multi-page repository synthesis consumes heavy exploration context and benefits from parallel per-page writers plus deterministic post-write verification:

1. **Primary path (`Workflow` tool)**:
   - If `.scratch/codemap/index.md` covers the repository (or after refreshing it per [codeMap.md](../chart/references/codeMap.md)), pass its path as `codeMap`.
   - Invoke the `Workflow` tool on `mitosis:repowiki-sync` with structured `args: { mode, message, lang, path, codeMap }` (where `mode` is `"init"` or `"update"`, omitting `mode` to auto-select `"update"` when `repowiki/` already has pages and `"init"` otherwise).
   - `Preflight` runs zero-LLM git/Claims inspection (`repowiki_preflight`), relocates shifted `#Lx-Ly` spans via 3-line surrounding context, and returns `status: "noop"` immediately on `--update` when no source files changed, no Claim issues exist, and `message` is empty.
   - `Plan` maps manifests, entrypoints, public contracts, and end-to-end workflows into a cohesive domain taxonomy (always maintaining `repowiki/quickstart.md` as the task-routing entry point, honoring `repowiki/INSTRUCTIONS.md`, and avoiding 1:1 source-directory mirrors).
   - `Author` dispatches parallel `mitosis:wiki-writer` workers — one fresh worker per planned page — writing OKF Markdown pages to disk and returning sparse `repo://` Claim reconciliations.
   - `Verify` runs deterministic frontmatter, relative-link/`#anchor`, and Claim verification (`repowiki_finalize`), pushing any validation errors back to the offending pages' original writer sessions for one targeted repair turn before atomically writing `.claims/**/*.json`, folder `index.md` files, `.page-manifest.json`, and `.last-update.json`.
2. **Single-page authoring or fallback when `Workflow` is unavailable**:
   - Never plant `.github/workflows/` CI files or inject blocks into `CLAUDE.md`, `AGENTS.md`, or `repowiki/INSTRUCTIONS.md`.
   - If `Workflow` is unavailable but `Agent` delegation is available, map the page plan once (preserving `repowiki/INSTRUCTIONS.md` and `.repowikiignore`), dispatch parallel `mitosis:wiki-writer` subagents on strictly disjoint `repowiki/.../*.md` paths, and keep each writer handle open until relative Markdown links and `repo://` line ranges verify cleanly — sending any validation errors back to the corresponding writer (`send_input` / `Agent` `resume`) rather than spawning a fresh agent.

## Non-Negotiable Output Boundaries

- **Contract surfaces + multi-file synthesis only**: pages explain public interfaces, design WHY, cross-file data/control flows, invariants, operational sharp edges, and doc-vs-code discrepancies — never single-file internal function signature dumps.
- **Language precedence**: explicit `--lang <locale>` > directive in `repowiki/INSTRUCTIONS.md` > existing `repowiki/.last-update.json` `language` on `--update` > `en` on fresh `--init`. Code identifiers, paths, and commands stay verbatim.
- **Read-only respect for repository & user brief**: `repowiki/INSTRUCTIONS.md`, repository source files, and root agent instructions are never modified by `/mitosis:repowiki`.
