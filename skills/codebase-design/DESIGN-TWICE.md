# Design It Twice

For an unresolved interface choice, use the shared
[runnable candidate comparison](../tdd/candidateComparison.md) with the
interface-specific brief and evidence below. This applies Ousterhout's "Design It
Twice" to the caller's work, using the vocabulary in [SKILL.md](SKILL.md).

## Frame the interface problem

Ground the decision in caller operations, current coupling and the dependencies
the module must handle. An illustrative calling example makes the constraints
concrete while leaving the proposed contract open. Use
[DEEPENING.md](DEEPENING.md) for dependency strategy and test seams.

Choose alternatives that differ in what callers know and who owns the behavior.
For example, compare a cohesive domain operation with caller-managed composition,
a contract optimized for the common caller with one supporting justified
variation, or different owners for cross-process adaptation.

When delegating an interface candidate, include the relevant source and caller
paths, domain terms, coupling, dependency contracts and migration requirements
in its technical brief. Supply accessible resource paths or the necessary content.
The shared comparison defines coordinator and candidate-author responsibilities;
attach this interface context to the existing assignment.

## Evidence specific to interfaces

Make these properties inspectable in each runnable candidate:

- **Caller contract**: types and operations, invariants, ordering, error modes,
  configuration and consequential performance assumptions.
- **Calling examples**: normal and awkward use cases, including a migrated
  existing caller when migration is part of the task.
- **Depth and leverage**: behavior the module owns, knowledge callers still need,
  and coordination or rules removed from call sites.
- **Locality**: where a foreseeable change, diagnosis and regression check would
  live; identify knowledge still duplicated across callers.
- **Seam placement**: ownership of domain behavior, dependency strategy and
  adapters, with the contracts protected by public and private test seams.
- **Migration**: affected callers, compatibility and rollout requirements,
  preserved regression cases and old tests superseded by coverage at the new seam.

Use these observations in the shared comparison's recommendation. Explain which
contract best serves the callers, where it leaves costs, and why the strongest
alternative falls short. When combining designs, verify the resulting caller
contract and migration behavior in the combined candidate.
