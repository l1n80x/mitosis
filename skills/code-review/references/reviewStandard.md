# Code Review Standard

Read this reference when adjudicating whether a change set should pass or block or resolving technical disagreements between an author/implementer and a reviewer.

## 1. Net Code Health

The primary purpose of code review is to ensure that the overall code health of the codebase improves over time while allowing developers and agents to make forward progress.

Two opposing failure modes must be balanced:
1. **Unchecked degradation**: Codebases decay through small, accumulated shortcuts when changes land under time pressure without cleanup.
2. **Perfectionist paralysis**: If a reviewer blocks every change until it is beyond reproach, forward progress stalls and authors are disincentivized from making incremental cleanups.

**The senior rule of code review:**

> Favor approving a change set once it is in a state where it definitely improves the overall code health of the system being worked on, even if the change isn't perfect.

- **Incremental improvement**: Do not delay a change that improves the maintainability, readability, and correctness of the system merely to polish every minor detail — there is no "perfect" code, only better code.
- **Never approve net degradation**: Nothing in this rule justifies landing changes that worsen overall code health (except in a genuine [emergency](emergencyReview.md)).
- **Non-blocking polish (`Nit:`)**: Always feel free to leave educational notes or polish suggestions, but prefix non-mandatory items with `Nit:` so the author or controller knows they do not block landing.

## 2. Hierarchy of Authority

When a reviewer and an author (or `mitosis:implementer`) disagree, adjudicate using this strict hierarchy:

1. **Empirical evidence**: Technical facts and data overrule opinions and personal preferences. Runtime test results, reproducible counterexamples, measured benchmarks, and verified caller contracts outweigh unverified hypotheses.
2. **Documented style standards**: On style matters, the repository's documented standards (`CODING_STANDARDS.md`, `CONTRIBUTING.md`, enforced linter/formatter rules, or accepted `design-system/<project>/MASTER.md`) are the absolute authority. Any purely stylistic point not governed by a documented repo standard is personal preference: follow existing surrounding code, or if no local convention exists, accept the author's choice.
3. **Engineering design principles**: Software design is weighed on engineering principles, not personal taste. Design choices are evaluated against domain fit, locality, interface depth, and maintenance cost. When the author demonstrates—through runnable evidence, caller traces, or solid engineering principles—that multiple approaches are equally valid, accept the author's working design.
4. **Local consistency**: If no other rule applies, ask for consistency with the existing codebase as long as that consistency does not worsen overall system code health.

## 3. Resolving Conflicts

Do not let a change sit deadlocked across repeated review rounds:

1. **Technical consensus first**: Evaluate the author's `Rulings` and trade-off analysis against the [Hierarchy of Authority](#2-hierarchy-of-authority) and [Contested Finding Rulings](reviewPushback.md#3-contested-finding-rulings).
2. **Controller ruling**: In multi-agent workflows (`/mitosis:work`, `/mitosis:ship`), the controller inspects the concrete code, test output, and caller contracts to issue an explicit ruling on the ticket rather than bouncing the same subjective dispute back and forth.
3. **Scope escalation**: When a disagreement reflects an unresolved product, security, or architectural trade-off that belongs to the user, bring the options and evidence to the user (or escalate to the maintainer/TL in human teams).
4. **Representation & open-boundary convergence**: When consecutive review rounds keep uncovering fresh edge-case counterexamples in the same parser, sanitizer, or state machine — or when `Spec` utility and `Security` fail-closed goals pull in opposite directions on unstructured inputs — flag the failure at the **representation / contract boundary** level rather than prescribing another special-case branch. Recommend replacing ad-hoc flat-text heuristics with a closed contract (typed construction, standard-library structural decode -> single-layer check -> re-encode, or fail-closed whole-value handling on malformed input) so the loop converges instead of oscillating.
