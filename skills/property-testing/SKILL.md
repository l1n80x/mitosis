---
name: property-testing
description: >-
  Designs and writes property-based, round-trip, differential, and stateful
  invariant tests over generated inputs. Use when testing parsers,
  serializers, normalizers, state machines, or invariants where hand-picked
  examples miss edge cases. NOT for standard example-based TDD or prototype
  comparisons (mitosis:tdd) or static branch tables (mitosis:case-check).
argument-hint: "[<path | function | invariant>]"
license: CC-BY-SA-4.0
---

# Property-Based Testing

## Where properties pay off

| Pattern | Property | Priority |
|---------|----------|----------|
| encode/decode, serialize/deserialize, pack/unpack | Roundtrip | HIGH |
| Pure function, sorting, comparators | Several | HIGH |
| Smart contract state, token supply, access control | State invariants | HIGH |
| Validator paired with a normalizer | Valid after normalize | MEDIUM |
| normalize / sanitize / canonicalize / format | Idempotence | MEDIUM |
| Builder or factory | Output invariants | LOW |

Prefer examples for straightforward CRUD or presentation behavior without useful
invariants, and honor an examples-only request. PBT can also exercise integration
or end-to-end state machines when generated scenarios, isolation and runtime cost
make it worthwhile; heavy external setup is a cost to assess, not a prohibition.

## Property catalog

| Property | Formula | Use |
|----------|---------|-----|
| Roundtrip | `decode(encode(x)) == x` | Serialization, conversion pairs |
| Idempotence | `f(f(x)) == f(x)` | Normalization, formatting, sorting |
| Invariant | Holds before and after | Any transformation |
| Commutativity | `f(a, b) == f(b, a)` | Binary and set operations |
| Associativity | `f(f(a,b), c) == f(a, f(b,c))` | Combining operations |
| Identity | `f(x, identity) == x` | Operations with a neutral element |
| Inverse | `f(g(x)) == x` | encrypt/decrypt, compress/decompress |
| Oracle | `new_impl(x) == reference(x)` | Optimization, refactoring |
| Easy to verify | `is_sorted(sort(x))` | Complex algorithms |
| No exception | No crash on valid input | Baseline |

Property names do not establish strength. Judge which incorrect implementations
each assertion would reject over the generated domain. Roundtrip alone can miss
paired errors; idempotence can hold for a constant function. Combine independent
properties and contract examples where they cover different failure modes.

## References by task

- Writing tests: [generating.md](references/generating.md); complex input
  generation: [strategies.md](references/strategies.md).
- Codecs, streams, cursors, persistence, indexes, pools, caches, and graphs:
  [stateInvariants.md](references/stateInvariants.md).
- Designing a feature around properties: [design.md](references/design.md).
- Code hard to test (mixed I/O, missing inverses):
  [refactoring.md](references/refactoring.md).
- Reviewing existing property tests: [reviewing.md](references/reviewing.md).
- Libraries by language, including Echidna/Medusa for contracts:
  [libraries.md](references/libraries.md).

## Proposing PBT

When a high-value pattern shows up mid-task, offer it once with the concrete
property ("`encode_message`/`decode_message` is a pair; generated roundtrip
inputs could cover cases our current examples miss"). If the codebase already
uses Hypothesis, fast-check, proptest or Echidna and testing is in scope, write
the applicable property test directly. Prioritize candidates by missing contract
coverage and testing cost; a declined offer ends with good example-based tests.

## Counterexample Triage

When a property fails on a shrunk counterexample, classify the cause before
changing code:

- **Generator out of domain**: the strategy produced an input outside the
  contract's preconditions; tighten the generator or make the input boundary
  explicit.
- **Property flaw**: the assertion assumed a stronger invariant than the domain
  guarantees; revise the property.
- **Requirement ambiguity**: surface the counterexample to the user or the
  effort map's decision flow.

## Defect Escalation

- **Production defect**: feed the minimal counterexample and seed into
  `/mitosis:diagnosing-bugs` or the `/mitosis:tdd` red-green-refactor loop as a
  deterministic regression test.

## Weak properties

Trivial getters and setters, a paired operation with the other half missing,
generators that ignore type constraints, and properties that copy the production
algorithm rather than testing an independent contract or reference oracle.

## Verification

Prove every new property **able to fail**: run the property against an isolated
`/tmp` scratch copy of the guarded function with a one-line fault injected (or
apply and revert that single probe edit via `Edit` — never run `git restore` or
`git checkout` over a working tree containing user changes) to confirm the
generator and assertion catch the violation. For stateful concurrency
interleavings or formal model upkeep locked to sync commits, pair with
`/mitosis:verify-harness` (`formal`).

---
