---
name: case-check
description: >-
  Solves decision tables, multi-branch guards, and state-event matrices to
  expose missing, conflicting, or shadowed cases. Use when designing complex
  business rules, permission matrices, tier logic, or guard chains where edge
  cases cannot slip through. NOT for concurrent state-space traces
  (mitosis:statechart) or random input fuzzing (mitosis:property-testing).
argument-hint: "<spec.json | -> [--backend auto|python|z3] [--format json|markdown]"
license: MIT
---

# Tabular Case Completeness Check

Turn open-ended prose reasoning into a mechanical completeness check whenever a
design, policy, parser, state transition, or bug analysis spans multiple
orthogonal variables, numeric thresholds, or subtle guard chains (grounded in
Parnas tabular expressions: total domain coverage + pairwise disjointness).

## When to compile your thinking

Reach for `case-check` instead of free-text enumeration when `>= 2` orthogonal
axes interact (`role x state x flag`), numeric thresholds risk off-by-one or
cross-variable gaps (`balance < amount + fee`), an `if / elif` chain may shadow
later branches, or a `State x Event` matrix must account for out-of-order or
duplicate events. Skip it on trivial single-branch edits.

## Script contract

Execute the bundled zero-dependency Python verifier (`scripts/caseCheck.py`) via
isolated `python3 -IB` on a scratch JSON spec under `/tmp` or stdin (`-`):

```bash
python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/case-check/scripts/caseCheck.py" /tmp/spec.json [--backend auto|python|z3] [--strict-disjoint] [--allow-catchall] [--max-witnesses N] [--format json|markdown]
```

When `CLAUDE_PLUGIN_ROOT` is unset, substitute this skill's directory for
`${CLAUDE_PLUGIN_ROOT}/skills/case-check`. Read
[references/specSchema.md](references/specSchema.md) for the JSON schema,
expression grammar, and worked patterns.

- **Backends**:
  - `python` (zero external dependencies): exact affine floor-root (`fl-1..fl+2`)
    plus Cartesian partition solver — `100%` sound and complete for enums,
    booleans, and bounded single-variable linear integer expressions (`2 * x >= 10`,
    `retries + 1 <= 3`, `-x < 5`).
  - `z3` (used automatically when `z3` is on `PATH` and cross-variable linear
    arithmetic or unbounded integers appear): compiles guards to a single batched
    `SMT-LIB 2` (`QF_LIA`) solver pass; if cross-variable arithmetic is used
    without `z3`, `caseCheck.py` fails closed (`exit 2`, `NEEDS_Z3_BACKEND`).
- **Outputs**: JSON (default) or Markdown containing `status` (`pass` / `fail`),
  `defects` (`UNCOVERED_CASE`, `CONFLICTING_RULES`, `OVERLAPPING_SAME_OUTCOME`,
  `SHADOWED_RULE`, `DEAD_RULE`, `VACUOUS_IMPOSSIBLE`, `UNREACHABLE_STATE`) with
  concrete counterexample witnesses, `warnings` (`SAME_OUTCOME_OVERLAP`), and
  `test_vectors` (one verified witness per reachable rule).
- **Exit codes**:
  - `0`: all completeness, determinism, and state-reachability checks passed.
  - `1`: at least one uncovered case, conflicting overlap, shadowed/dead rule,
    vacuous exclusion, or unreachable state was found.
  - `2`: invalid CLI flags, malformed JSON/schema, undeclared axis or enum typo,
    empty valid domain, forbidden catch-all tautology, or missing `z3` backend.

## Four-step modeling discipline

1. **Declare orthogonal axes before rules**: list every independent input
   dimension (`enum`, `bool`, bounded `int`) from requirements and callers
   first — compilers only prove completeness inside the declared universe, so
   omitting an entire real-world dimension (`refunded`, `expired`, `duplicate`)
   cannot be caught downstream.
2. **Justify impossible states explicitly**: never hide impossible combinations
   inside a silent `else`. Record each domain-impossible combination under
   `impossible` with a mandatory `reason` naming the upstream invariant or type
   boundary that prevents it (verifying whether production code actually enforces
   that boundary).
3. **Forbid catch-all wildcards during discovery**: `caseCheck.py` rejects `True`
   and semantic tautology catch-alls (`WILDCARD_FORBIDDEN`) by default because an
   `else` clause masks every case you forgot to think about. Enumerate explicit
   guards until `UNCOVERED_CASE` reaches zero.
4. **Bridge verified vectors into code and tests**: translate discovered
   `UNCOVERED_CASE` and `CONFLICTING_RULES` witnesses into concrete design
   questions (`/mitosis:grilling`) or production sum types + parameterized unit
   tests (`/mitosis:tdd`) using the emitted `test_vectors`. When temporal
   multi-step interleavings or concurrent actors matter beyond single-step
   transition tables, escalate to `/mitosis:statechart`.
