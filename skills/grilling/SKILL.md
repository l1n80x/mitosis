---
name: grilling
description: >-
  Stress-tests vague ideas, feature requests, or draft plans via a
  codebase-grounded interview to surface hidden edge cases. Use when
  requirements have multiple plausible interpretations or unexamined failure
  modes before coding. NOT for rewriting a prompt in one shot
  (mitosis:prompt-brief) or ticketing a settled spec (/mitosis:chart).
argument-hint: "[<idea | spec | path>] [deep]"
---

# Design Interview

Reach a shared understanding by exploring the problem, testing candidate designs
and asking the questions that change the result. Bring judgment and
recommendations; decisions you can responsibly make yourself are not questions.

## Scale to the uncertainty

Read the relevant code, docs and existing decisions first and answer discoverable
facts yourself. A short prompt or words like "improve" and "refactor" are reasons
to inspect context, not automatic interview gates. Then sort what remains:

- **Blocking**: only the user can decide, and a wrong assumption would be unsafe
  or make the work useless. Ask before the affected action.
- **Important with a sensible default**: recommend, state the assumption when
  material, and continue within the authorized scope.
- **Speculative extras**: leave out unless requested.

Tell the user the relevant finding with the question:

> The music store already supports play/pause and volume. Do you want only those
> controls exposed in settings, or track selection too? I recommend exposing the
> existing controls unless selecting tracks is part of the goal.

When the user says "just proceed", use reasonable assumptions within that
authorization and ask again only for a remaining unsafe or blocking choice.

## Work in rounds

Identify purpose, scope, success criteria, constraints and open decisions. Model
the actual system: feedback loops, shared state, domain relationships and failure
conditions. Question dependencies order the interview; they do not imply the
system itself is a tree or pipeline.

Each round asks the current **frontier**: independent, material questions whose
prerequisites are settled. Number them, give a recommended answer with its
reason, word recommended-answer questions so `"yes"` directly accepts the
recommendation, and use multiple choice when alternatives are distinct and open
questions when domain knowledge is missing. A question depending on an unanswered question
waits for a later round. After the answers, update the frontier rather than
continuing a prewritten checklist. Accept concise replies such as `1b 2a` or
"defaults".

Use the host's question tool where it fits. In text:

> **Q1 (decision):** Question and meaningful alternatives.
>
> **Recommendation:** Proposed answer and its trade-off.

If a fact needs investigation, only dependent questions wait; continue with
independent ones and with authorized work. The user decides goals, constraints,
consequential trade-offs and preferences; evidence and sensible defaults settle
routine technical choices.

When a design spans multiple orthogonal input axes, permission/tier rules,
numeric thresholds, or a state-event matrix, encode the candidate branches in
`/tmp` and run `/mitosis:case-check` so omitted combinations and conflicting
guards surface mechanically as concrete frontier questions rather than hiding
in prose.

## Compare before settling

When architecture, contracts or feature shape are still open, use the shared
[runnable-candidate comparison](../tdd/candidateComparison.md) and bring its
evidence back to the interview. For a decision that needs an auditable, ADR-quality
assessment of alternatives, brief `mitosis:architect` with the decision, constraints
and candidate runs; it is read-only and returns a recommendation. A clearly specified change or approved spec proceeds
directly; revisit the interview only for newly consequential choices.

## Depth and closure

Ordinary brainstorming resolves questions that could materially change the design.
An explicitly requested deep interview also challenges assumptions, conflicting goals,
important failure modes and the strongest alternatives across all material branches,
without asking the user to repeat known facts or approve every detail.

Apply a **depth-over-breadth probe**: ask what a domain expert would verify here that was not requested, whether the design starts from pre-digested toy inputs instead of raw real-world inputs, and what independent oracle outside the author and agent proves the output right. On `deep` interviews or open architecture forks where execution is authorized, test empirically decidable forks via `/tmp` probes or white-models ([Compare before settling](#compare-before-settling)) before asking preference questions.

Record settled design state to a single working spec on disk (updating a supplied
file path in place, or `.scratch/<slug>/spec.md`) as rounds progress, keeping chat
turns focused on the active frontier questions and what changed. Tracked domain
glossaries and ADRs (`mitosis:domain-modeling`) remain opt-in when repository
documentation is part of the goal.

Converge when purpose, scope, success criteria, constraints, behavioral model,
contract surfaces and consequential trade-offs are understood. Before implementation
you can state what will be delivered, any explicit exclusions, and how completion
will be checked. Name genuine unknowns and how they will be resolved. Confirm the
converged spec on disk (linking its path with a brief delta) before production
implementation, without repeating an approval already given.

Continue with the appropriate next step: direct execution, further `mitosis:tdd`
white-models, or — when the work outlives this session — recommending
`/mitosis:chart` to write the settled design into a map.

## Visual questions

Offer a visual comparison when seeing a mockup, state transition or interaction
would materially improve the decision; keep conceptual questions in the terminal.
