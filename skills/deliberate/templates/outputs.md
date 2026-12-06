# GIO Deliverable Templates

Select or combine the deliverable structure matching the task, citing primary evidence and the active task record. Worker reports follow [task.md](task.md); continuation state embeds [session.md](session.md).

## Architecture / Technical Decision Record

Reuses [ADR-FORMAT.md](../../domain-modeling/ADR-FORMAT.md) field semantics while strictly separating **Decision Status** (`accepted` / `pending` / `proposed` / `deprecated` / `superseded`) from **Verification Status** (`verified` / `partially verified` / `unverified` with explicit premises and gaps — an accepted decision may still carry unverified runtime assumptions). Deliver in chat unless document writes are authorized; never create a duplicate record.

```markdown
# Decision: {Title}

- **Decision Status**: {proposed | pending | accepted | deprecated | superseded by ADR-NNNN}
- **Verification Status**: {verified | partially verified | unverified (state premises and remaining checks)}
- **Date**: {YYYY-MM-DD}

## Context & Constraints
{Problem, hard constraints, domain boundaries, and scope of current evidence}

## Candidate & Perspective Evidence
| Option | Summary | Primary Evidence & Premises | Source Lens / Audit Status |
| --- | --- | --- | --- |
| {Option} | {Design summary} | {file:line, runnable benchmark/scenario output, or spec citation; unverified parts} | {Lens; independent vs correlated source; CONFIRMED / REFUTED / PROVISIONAL} |

## Ruling & Trade-offs
{Chosen option and rationale; strongest competing argument and why not chosen; what new evidence would reverse this ruling}

## Failure Modes & Mitigations
| Failure Scenario | Trigger & Blast Radius | Early Signal / Mitigation / Accepted Ceiling |
| --- | --- | --- |
| {Credible failure} | {Concrete trigger condition and impact} | {Mitigation, upgrade trigger, or residual gap} |

## Consequences & Follow-ups
{Benefits, maintenance cost, metrics to watch, open verification items, and canonical state path}
```

Cite runnable experiment artifacts produced via [candidateComparison.md](../../tdd/candidateComparison.md).

## Option Comparison Matrix

```markdown
# Option Comparison: {Topic}

- **Decision Status**: {pending | accepted} | **Verification Status**: {verified | partially verified | unverified}

| Requirement / Decisive Scenario | Option A (Result & Evidence) | Option B (Result & Evidence) | Contract Trade-off |
| --- | --- | --- | --- |
| {Hard constraint or scenario} | {Measured output or file:line deduction + premise} | {Measured output or file:line deduction + premise} | {Impact on callers, complexity, or risk} |

## Recommendation
{Option meeting full scope and hard constraints, grafted mechanisms if any, costs, and unverified assumptions}
```

Preserve units, workload conditions, and error bounds on all measurements.

## Root-Cause Diagnostic Report

```markdown
# Diagnosis: {Symptom / Issue}

- **Decision Status**: {pending | accepted} | **Verification Status**: {verified | partially verified | unverified}

## Symptom & Reproduction
{User-visible failure, blast radius, exact reproduction command/inputs; state limits if non-reproducible locally}

## Root-Cause Chain & Eliminated Hypotheses
{Confirmed root cause or leading hypothesis with file:line + state trace; competing hypotheses ruled out and the probe that falsified each}

## Remediation & Verification
{Applied fix vs recommended fix (distinguished clearly); real-flow regression check and test output}

## Follow-ups
{Unverified boundaries, blockers, next diagnostic probe, or structural prevention}
```

## Multi-Perspective Review Report

```markdown
# Review: {Target Diff / Design / Spec}

- **Decision Status**: {pending | accepted} | **Verification Status**: {verified | partially verified | unverified}

## Overall Assessment
{Approve / Approve with conditions / Needs changes / Block; covered axes, same-source audit summary, and unverified premises}

## Verified Findings
| Finding & Location (`file:line`) | Concrete Failure Scenario & Impact | Evidence & Refutation Gate | Action / Severity |
| --- | --- | --- | --- |
| {Summary} | {Input/state -> broken contract} | {Reproduction proof or primary citation; CONFIRMED / PROVISIONAL} | {Blocking / Suspected / Nit: + fix direction} |

## Non-Blocking Notes & Residual Risks
{Separated cleanly from confirmed defects; optional simplifications are never framed as unmet requirements}

## Verification Scope & Independence Audit
{Perspectives run, correlated sources collapsed to 1 vote, missing checks or uninspected boundaries, and contract impact}
```
