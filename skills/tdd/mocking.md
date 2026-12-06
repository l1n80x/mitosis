# Test doubles at domain boundaries

Choose collaborators according to the behavior the test must establish. Prefer
real, isolated collaborators when they are practical. Use a stub, fake or mock at
a meaningful boundary to control nondeterminism, provoke a failure or avoid an
unsafe external effect. Ownership alone does not decide the boundary: an owned
remote service can need a test adapter, while an external library may be safe to
exercise directly.

## Match the seam to the claim

| Behavior under test | Useful boundary and evidence |
| --- | --- |
| A domain rule or transformation | Exercise the real domain module with independent examples; avoid mocking its internal helpers. |
| Time-dependent policy or randomized choice | Supply a clock or random source with controlled values; also cover the adapter when its behavior matters. |
| Payment or notification policy | Substitute the outbound operation to exercise refusal, timeout or retry behavior safely; check the real adapter separately. |
| Transactions, constraints, queries or migrations | Use an isolated instance of the relevant database; an in-memory fake cannot establish storage semantics. |
| Filesystem behavior | Use scratch files and the relevant filesystem operations when paths, permissions or atomicity decide the result. |
| Wire format or protocol behavior | Exercise the actual serialization and transport adapter against a controlled endpoint or contract fixture. |

A double cannot prove the behavior it replaces. Cover consequential adapters and
integrations with real mechanisms in an authorized test environment, and report
when that evidence is unavailable. Keep fixtures independent, reset mutable state
and make substituted boundaries visible in the test setup.

## Design interfaces for the domain

Pass a collaborator into the unit when controlling it serves the contract. Reuse
existing seams before adding an abstraction just for a mocking library. A narrow
domain operation can hide irrelevant transport detail; a generic transport is
appropriate when transport behavior itself is the subject of the test.

For example, an order policy can depend on an operation accepting an amount and
returning an explicit accepted/refused result. Its tests can supply either result
without reproducing HTTP routing. The adapter tests then check request encoding,
response validation and error translation. If the project already exposes a
suitable client, use it rather than wrapping every endpoint by default.

Choose an operation-shaped client or generic transport based on domain meaning,
caller needs and the existing code. Neither shape guarantees type safety or
removes conditional test setup. In typed code, define and check the actual
contracts; validate untrusted runtime data at the boundary.

## Assert required behavior, not incidental wiring

Check observable results at the seam whose contract matters. Assert calls, counts
or order when they establish a requirement such as no duplicate charge, cancellation
or avoiding a second fetch. Do not lock in private helper calls merely because the
current implementation makes them. A test that survives a refactor while losing
the required behavior is no better than one that fails on every internal change.

For structural seam design, see [seam discipline](../codebase-design/DEEPENING.md).
The distinction between state and interaction verification is developed in
[Mocks Aren't Stubs](https://martinfowler.com/articles/mocksArentStubs.html); select
the evidence needed by the domain rather than imposing either style everywhere.
