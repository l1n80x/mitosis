---
name: tdd
description: >-
  Implements features and known fixes via red-green-refactor TDD, or compares
  competing designs with runnable prototypes. Use when building behavior
  test-first or settling an architectural/UI trade-off empirically with
  side-by-side working code. NOT for diagnosing unknown bug causes
  (mitosis:diagnosing-bugs) or generator fuzzing (mitosis:property-testing).
argument-hint: "[<feature | bug | decision>]"
---

# Test-Driven Design

Work in vertical slices: choose a behavior, observe a failing test, implement it,
and improve the design with the tests running. When a slice exposes a design
choice that changes architecture, contracts or feature shape, exercise competing
white-models through the same scenarios before committing to one.

## Choose the next behavior

Use requirements, real callers and the reported bug to choose a scenario. Test
through an interface that reaches the behavior, including the integration when
that is where the failure occurs. When proposing or comparing candidate seams,
give each seam a one-line note on what it catches and what it misses. Derive expected results independently of the
implementation: a worked example, known-good value or specification.

For a consequential unresolved design, read [candidateComparison.md](candidateComparison.md).
It adds comparison to this loop. Choose the runner by the question:

- [LOGIC.md](LOGIC.md): domain logic, state and data shape, run through the
  project's own modules and runtime.
- [UI.md](UI.md): alternative interfaces in the real application, with a focused
  switcher only when interaction helps the decision.

For settled behavior, proceed with one implementation.

## Red → green → refactor

1. Run the test and confirm it fails on the intended behavior. Fix setup or import
   errors before using the result to guide implementation.
2. Implement the behavior and run the test to green.
3. Improve the model and implementation. Rerun affected tests and callers after
   each meaningful change; use surprises to choose the next slice or experiment.

Continue through the full requirement, including boundaries, supported empty/error
cases and the original bug scenario. Keep mutable fixtures isolated and tests
order-independent. Change an expectation only when its requirement or premise
has proved wrong.

## Test design

Public-interface tests let implementations change without rewriting the suite.
Internal tests are useful when they protect a distinct component behavior; avoid
assertions that merely lock in private call order or helper structure.

- **Implementation-coupled tests** break on refactoring without a behavior change.
  Move the assertion to the interface whose behavior matters.
- **Tautological assertions** copy the production formula under test into the
  expectation (for example recomputing `price * (1 - tierDiscount(user))` inside
  the test) so a bug in that formula passes both sides. Assert against a concrete
  worked value, an independent reference oracle or a behavioral invariant; when
  input-domain or state-space coverage matters, use
  `/mitosis:property-testing`.
- **Horizontal slicing** writes the whole test suite before implementing any
  behavior. Run each test → implementation cycle before expanding the next one,
  so observations can change the design.

See [tests.md](tests.md) for examples and [mocking.md](mocking.md) for dependency
boundaries and test doubles.
