---
name: spec-audit
description: >-
  Audits implementation compliance clause-by-clause against an external
  specification or protocol standard with cited code evidence. Use when
  verifying multi-requirement alignment between a formal document and code. NOT
  for routine single-change review (mitosis:code-review) or mapping undocumented
  code (mitosis:audit-map).
argument-hint: "<path> [--spec <doc>] [--limit <1..30>] [--out <dir>]"
license: CC-BY-SA-4.0
---

# Spec-to-Code Compliance

Two artifacts disagree, and the job is to find where. The documentation says what the system does; the code
decides what it actually does. Every gap between them is either a code defect or a documentation fix, and which
one it is is the finding.

## When to Use

You have both documentation describing intended behavior and the code that should implement it: a whitepaper
against a protocol, an RFC or standard against a parser, a design document against a service, or documented
guarantees against the functions behind them.

Use this skill for **multi-requirement external specification alignment** across whole documents and codebases.
For reviewing whether a single branch, commit range, or pull request satisfies its ticket brief, use the `Spec`
axis of `mitosis:code-review` instead.

## When NOT to Use

- Not for code with no documentation of intended behavior — there is nothing external to check against, and a
  requirement inferred from the code is checked against itself. Map the unfamiliar system first with
  `/mitosis:audit-map`.
- Not for single-diff code review without an external specification document (use `/mitosis:code-review`).
- Not for open-ended bug hunting unrelated to documented claims: a bug both artifacts are silent about is out of
  scope here, and a dangerous behavior the document explicitly endorses is reported as a problem in the document.

## Dispatch — Do Not Check Requirements Inline

Judging one requirement honestly means reading its enforcement, its callees across every branch, and its callers.
Attempting thirty requirements inline in one context window degrades silently after the first few — verdicts begin
resting on plausible function names rather than traced call chains.

1. **Whole document or multi-requirement scope (primary path)**: Invoke the `Workflow` tool on
   `mitosis:spec-compliance` (or `/mitosis:spec-compliance <path> [--spec <doc>] [--limit <n>] [--out <dir>] [--code-map <path>]`),
   passing structured `args: { path, spec, limit, outDir, codeMap }` when calling `Workflow` programmatically.
   Before dispatching, bring the code map up to date for the code in scope
   ([codeMap.md](../chart/references/codeMap.md)) and pass its path as `codeMap`.
   - Extracts verbatim checkable claims across documents and deduplicates IDs.
   - Dispatches one `mitosis:spec-checker` worker per requirement, starting from the code map, to write
     `.scratch/workflows/spec-compliance/<slug>/requirements/<NN>-<id>.md` and return a schema-bound record.
   - Sweeps the reverse direction for consequential behavior in the code that no document describes.
   - Sends every non-`implemented` verdict to two independent clean-room refutation agents (code lens + document
     lens) that can veto a divergence only by citing exact `file:Lnn` or verbatim narrowing document text.
   - Synthesizes `.scratch/workflows/spec-compliance/<slug>/REPORT.md` (including a `"Considered and Dropped"`
     audit trail for refuted claims) and returns compact structured records.
2. **Single requirement**: Dispatch `mitosis:spec-checker` via `Agent` on that one requirement with an
   explicit `outDir` under `.scratch/workflows/spec-compliance/`.
3. **When `Workflow` is unavailable (fail-closed rule)**: Do **not** fake a multi-requirement compliance sweep
   inline in the main conversation. Stop and report that `Workflow` (`mitosis:spec-compliance`) is unavailable in
   the current host/session. Only if the scope has **at most 3 requirements** (`<= 3`), offer an explicit
   single-requirement fallback (via `mitosis:spec-checker` subagents if `Agent` is available, or
   inline only with clear user notice that independent multi-lens refutation did not run).

## Reading What Comes Back

Every checked requirement receives one of six verdicts: `implemented`, `partial`, `contradicted`,
`stronger-than-spec`, `absent`, or `undecidable`.

- **`partial`** is often the highest-consequence finding: enforcement holds on the common path everyone tests and
  goes missing on an alternate branch, flag, or caller path.
- **`absent`** rests entirely on its `searched` audit log. Inspect the patterns, synonyms, modifiers, wrappers,
  and callers searched before treating an absence as settled.
- **`undecidable`** and `documentProblems` are findings against the specification itself, including inter-document
  contradictions where two documents make incompatible claims.
- **`stronger-than-spec`** marks an undocumented code constraint — low urgency today, regression hazard later when
  nothing in the spec warns maintainers that callers rely on it.

Always inspect `notChecked`, `checksFailed`, `unverified`, `refuted`, and `unreadableDocuments` before treating a
run as exhaustive: requirements ranked below `limit` were deferred, not verified, and `unverified` divergences had
no completed refutation pass.

Severity follows **consequence**, not textual distance from `MUST` wording:
- **Critical**: value or control moves in a way the document rules out, triggerable across the trust boundary or affecting users automatically (e.g. broken accounting invariant, missing required check on an external entrypoint, systematic adverse rounding).
- **High**: same class of consequence gated by a privileged role, unusual state, or unowned precondition — or enforcement present on common tested paths and missing on one reachable path.
- **Medium**: real gap whose consequence depends on an unestablished condition, currently unreachable missing error path with nothing preventing future reachability, or document ambiguity causing two components to diverge.
- **Low**: no behavioral failure — code is right and the document misdescribes it, or `stronger-than-spec` undocumented code enforcement (fix belongs in the document).

Severity rises with untrusted reachability, normal-state execution on every call, mandatory invariants other code relies on; drops with trusted-operator gating, redundant enforcement, or proven unreachability; and ignores how emphatically a `MUST` is worded.

## Domain Mapping

The core compliance questions stay constant, while what counts as a specification and where enforcement hides vary
across smart contracts, C/C++, web services, firmware/decompiled binaries, and external RFCs/standards. Read
[domainNotes.md](references/domainNotes.md) when scoping a non-contract target, narrowing sections of a large
standard, or auditing cross-layer wire, schema, and error-catalog contracts.

---
