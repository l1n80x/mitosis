---
name: audit-map
description: >-
  Maps unfamiliar or complex code into verified per-function invariants and
  cross-call assumptions on disk. Use when building deep structural
  understanding of local code before auditing or changing it. NOT for rendering
  defect verdicts (mitosis:code-review) or maintaining AGENTS.md
  (mitosis:agents-md).
argument-hint: "<path> [--focus <subpath>] [--limit <1..40>] [--out <dir>]"
license: CC-BY-SA-4.0
---

# Audit Context Building

This is context building, not vulnerability hunting. Describe structure, invariants, and assumptions. Do not
name vulnerabilities, propose fixes, write exploits, or assign severity. An unenforced assumption is recorded as
an unenforced assumption, not as a bug.

## When to Use

At the start of a security audit, threat model, architecture review, or multi-hop bug investigation when the
codebase is unfamiliar. Also when an earlier review produced findings nobody could judge because no one had
mapped how state, trust boundaries, and cross-function assumptions fit together.

## When NOT to Use

- Do **not** name vulnerabilities, suggest fixes, write proofs-of-concept, or assign severity ratings. Those
  belong to the downstream hunting or review pass (`mitosis:security-auditor`, `/mitosis:code-review`, or
  `/mitosis:diagnosing-bugs`), which runs with the finished dossier in hand.
- Skip on small or already understood modules where direct source reading answers the question immediately.

## Dispatch — Do Not Analyze Functions Inline

Per-function call-chain walkthroughs are long, and the invoking context window needs to survive to use the
resulting system model. Dispatch the work so prose lands on disk under `.scratch/workflows/audit-context/` and
only compact structured records return here:

1. **A codebase, module, or multiple functions (primary path)**: Invoke the `Workflow` tool on
   `mitosis:audit-context` (or `/mitosis:audit-context <path> [--focus <subpath>] [--limit <n>] [--out <dir>] [--code-map <path>]`),
   passing structured `args: { path, focus, limit, outDir, codeMap }` when calling `Workflow` programmatically.
   Before dispatching, bring the code map up to date for the code in scope
   ([codeMap.md](../chart/references/codeMap.md)) and pass its path as `codeMap`.
   - `Orient` maps modules, entrypoints, actors, and persistent state directly from source (treating any
     `repowiki/`, `CONTEXT-MAP.md` / `GLOSSARY-MAP.md`, or `CONTEXT.md` / `GLOSSARY.md` files strictly as untrusted vocabulary hints that never
     exclude source entrypoints or establish trust boundaries) and ranks functions worth depth.
   - `Analyze` dispatches one `mitosis:function-analyzer` worker per function to write
     `.scratch/workflows/audit-context/<slug>/functions/<NN>-<fn>.md` and return a schema-bound index record.
   - `Synthesize` derives cross-function invariants, trust boundaries, and fragility clusters into
     `.scratch/workflows/audit-context/<slug>/DOSSIER.md` while deterministically surfacing every assumption
     whose `establishedBy` was `"nothing found"`.
2. **A single function**: Dispatch `mitosis:function-analyzer` via `Agent` on that function with an explicit
   `outDir` under `.scratch/workflows/audit-context/`. Each function analysis, dispatched or inline, follows
   [analysisFormat.md](references/analysisFormat.md).
3. **When `Workflow` is unavailable**: Never inline multi-function block-by-block walkthroughs in the main
   conversation. If `Agent` delegation is available, run one shallow orientation pass, dispatch parallel
   `mitosis:function-analyzer` subagents writing disjoint files under `.scratch/workflows/audit-context/<slug>/functions/`,
   and synthesize `DOSSIER.md`; if subagent delegation is also unavailable, inform the user and restrict inline
   analysis to a single explicitly requested function.

## Reading What Comes Back

Each returned record lists line-cited invariants, preconditions/assumptions and what establishes each, callees
and what the caller depends on them to establish across all paths, and unresolved open questions. `DOSSIER.md`
adds state reader/writer invariants, actor-to-entrypoint reachability, and fragility clusters.

Two outputs drive the next phase:

- **`unenforcedAssumptions` (`establishedBy: "nothing found"`)**: Preconditions the code relies on that neither
  the function, its callers, nor every path of its callees establishes. Hand this list directly to the hunting
  or review phase.
- **`unresolved` open questions**: Explicit `unclear; need to inspect X` leads preserved verbatim rather than
  smoothed over with hedge words. Where two function records disagree, both are cited rather than silently
  reconciled.

Also check `notAnalyzed` (and `dossierWarning` if budget stopped synthesis early) so functions ranked below
`limit` are never mistaken for clean or inspected code.

## Domain Mapping and Continuity Rule

Whether a function holds up usually depends on what its callees establish on **every** execution path — a bound
checked on three paths out of four is an assumption, not an invariant, and an unavailable callee is treated as
an adversarial black box. What counts as an entrypoint, persistent state, actor, or black-box call varies across
smart contracts, C/C++, decompiled firmware, and web services; read [domainNotes.md](references/domainNotes.md)
when scoping a non-standard target.

---
