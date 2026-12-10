---
name: codebase-design
description: >-
  Reshapes coupled code into deep modules with narrow interfaces, clean
  dependency ownership, and testable seams. Use when untangling tightly
  coupled packages, designing module boundaries, or improving testability
  without brittle mocks. NOT for deleting dead bloat or tracking deferred debt
  (mitosis:mitosis-review) or defining domain glossaries
  (mitosis:domain-modeling).
argument-hint: "[<path | module>] [audit | html-report]"
---

# Codebase Design

Design modules around the work their callers need done. Keep the knowledge needed
to perform that work with the module that owns it, and expose a contract callers
can use and test without reconstructing its implementation.

| Mode | When to enter | Entry section |
|------|---------------|---------------|
| **Single-boundary design** | Designing or reshaping a module's interface, placing a seam, improving locality/testability, or supplying shared design terms to another skill | [Glossary](#glossary) → [Examine the caller's work](#examine-the-callers-work) → [Boundary ownership](#boundary-ownership) → [Seam testability](#seam-testability) |
| **Codebase deepening audit** | Scanning a repo or subsystem for architectural friction, ranking shallow-to-deep refactoring proposals, rendering a visual before/after HTML report, or grilling a chosen candidate | [Codebase deepening audit](#codebase-deepening-audit) (uses the Glossary and caller analysis above) |

## Glossary

**Module**: a function, class, package or tier-spanning slice with an interface and
an implementation.

**Interface**: everything a caller must know to use a module correctly: types,
invariants, operation ordering, error modes, configuration and consequential
performance characteristics. Distinct caller roles may use different surfaces.

**Implementation**: the code and collaborators that fulfill the module's contract.
An implementation can contain private modules and seams.

**Depth**: how much useful behavior a module provides while relieving callers of
the knowledge needed to implement it. A deep module owns the rules and coordination
behind a coherent operation. A shallow module leaves callers to understand and
assemble much of that work themselves.

**Seam** (Michael Feathers): a place where behavior can be changed without editing
the code that uses it. A seam may sit at a module's public interface or inside its
implementation. A trust boundary identifies where authority changes; a bounded
context identifies where a domain model applies. Locate substitution points with
those responsibilities in view.

**Adapter**: a concrete collaborator satisfying an interface at a seam, such as a
Postgres repository or an in-memory repository. The term describes its role at the
seam; its implementation describes how it fulfills the contract.

**Leverage**: the capability callers and tests gain from learning a contract, and
the behavior they can reuse through it.

**Locality**: how closely the rules, changes, diagnosis and verification for a
behavior stay together. Shared behavior has an identifiable owner instead of
being reconstructed across call sites.

## Examine the caller's work

Trace a normal operation and the awkward case driving the design. List what the
caller supplies, what it must know before calling, what the module guarantees,
and what the caller must do with each outcome.

For example, `cancelOrder(id)` may still require callers to check shipment state,
coordinate a refund and decide whether retrying is safe. An order-cancellation
module earns depth by owning the cancellation rules and coordination. Its
contract must still explain partial cancellation, outcomes and retry semantics.
Billing can retain ownership of refund rules behind its own interface.

Ask:

- Which domain rules or dependency details are repeated at call sites?
- Can the owning module handle them while preserving the caller's required choices?
- Are ordering, failures and configuration understandable from the contract?
- Where would a foreseeable behavior change, its diagnosis and its regression test live?

Use the **deletion test** on a suspected redundant layer: trace the same caller
operations with it removed. Identify which obligations disappear, which move to
callers, and which belong with another owner. Preserve useful adaptation,
authority checks and lifecycle management in that accounting.

## Boundary ownership

Place seams where behavior varies or responsibilities meet: domain ownership,
trust, resource lifecycle and caller needs. Give each side a clear contract for
state, effects and failures. The module may assemble private collaborators while
offering callers a cohesive operation.

Supply effectful dependencies at the composition point that owns their lifecycle.
For example, construct an order processor with a payment gateway, then let callers
submit orders through it. Tests can supply a controlled gateway without requiring
every order caller to configure payment transport.

## Seam testability

Separate computation from effects where the domain permits: calculating a discount
can return a value, while applying it updates the order under the order's rules.
Make required effects explicit and verify them through the relevant contract.

Contract tests exercise observable behavior at the interface. Retain internal
seam tests when they protect a distinct obligation; keep those seams private to
the implementation. Choose coverage from supported behavior, boundaries and
failures, and use fixtures that make the caller's required setup clear.

## Grounded abstraction

Look for a fitting implementation in the current codebase, then the standard
library, native platform, installed dependencies, and new domain-specific code.
Compare behavioral fit, supported inputs, deployment compatibility and maintenance
cost. For dependencies, check supported versions, update activity and integration
work.

Model domain concepts early. When flags and special cases accumulate, reconsider
which concept the interface should express. Make illegal states unrepresentable
where `2^N` flag combinations exceed valid domain states or where data crosses a
module or trust boundary (without inventing wrapper types for simple two-state
local booleans):

- **Sum types over boolean flag soup**: when independent booleans or nullable
  fields (`isLoading`, `isError`, `data`, `retryToken`) allow contradictory
  combinations (`2^N > valid states`), replace them with a discriminated union or
  tagged state machine whose variants carry only the fields valid in that state.
- **Parse, don't validate at boundaries**: decode untrusted strings, raw IDs, and
  loose option bags into constrained domain types once at the trust or module
  entry point rather than repeating defensive string/null checks across
  downstream callers.
- **State transition invariants**: guard multi-field invariants at
  construction/transition methods so external callers cannot mutate a single
  field into a broken intermediate state.

Exercise proposed abstractions through real callers and use the results to
refine ownership and the contract.

## Codebase deepening audit

Surface architectural friction across a codebase or subsystem and propose
**deepening opportunities**: refactors that turn shallow modules into deep ones for
testability and navigability. Read the project's domain glossary and relevant ADRs;
distinguish documented intent from current source and justify reopening a decision
when evidence warrants it.

### 1. Friction exploration

Scope before scanning. Deepening pays off where change is frequent, so take the
direction the user named, or inspect churn hot spots first (`git log --oneline -n 200` and
`git log --format=format: --name-only -n 200 | sed '/^$/d' | sort | uniq -c | sort -rn | head -20`);
widen the net when changes are scattered. Read `CONTEXT-MAP.md` when present, the
relevant `CONTEXT.md` glossaries and nearby ADRs. Use an Explore agent only when
independent exploration is useful and authorized.

Collect candidate locations from concrete maintenance friction:

- Tracing one operation crosses files that each expose only part of its rules,
  making the behavior's owner hard to find.
- A recent behavior change required synchronized edits across callers and helpers.
- Call sites repeat domain rules, dependency setup or recovery steps for the same
  operation.
- A reported bug survives helper tests because the caller coordinates those
  helpers incorrectly.
- An operation lacks regression coverage, requires unrelated subsystem setup to
  test, or has failure paths with no observable contract to test.

For each promising location, apply [Examine the caller's work](#examine-the-callers-work)
to a normal operation and the failure or change that prompted the review. Keep
source pointers to the callers, the scattered rules and the relevant tests. Apply
the **deletion test** to suspected redundant layers; use [DEEPENING.md](DEEPENING.md)
when dependency fidelity, seam placement or test migration affects the proposal.

Turn that evidence into a candidate: name the behavior's proposed owner, the caller
work it would absorb, the boundaries that remain and a regression scenario that
would demonstrate the improvement. Include migration costs and contrary evidence.
Rank candidates by the maintenance problem they would resolve and the strength of
the supporting evidence; label unmeasured benefits as predictions.

### 2. Ranked candidate delivery

Deliver the ranked candidates directly with files, problem, solution in plain
English, benefits in terms of locality, leverage and test improvement,
migration cost, regression scenario and a recommendation badge (`Strong`,
`Worth exploring`, `Speculative`), closing with a **Top recommendation**.
Domain terms come from `CONTEXT.md` ("the Order intake module", not
`"FooBarHandler"`). Surface an ADR conflict only when the friction warrants
reopening it, and mark it in the candidate ("contradicts ADR-0007; worth
reopening because...").

When a visual comparison helps or the user requests it, also write a single
HTML report to `<tmpdir>/architecture-review-<timestamp>.html` (`$TMPDIR`,
falling back to `/tmp` or `%TEMP%`), open it (`xdg-open`, `open`, `start`) when a graphical session is available, and
report the absolute path (inline styles when offline viewing is needed). Each candidate card includes a side-by-side
before/after diagram; use Tailwind via CDN for layout, Mermaid via CDN where
relationships are graph-shaped (call graphs, dependencies, sequences), and
hand-built divs or SVG for editorial visuals (mass diagrams, cross-sections).
Scaffold and patterns: [HTML-REPORT.md](HTML-REPORT.md).

If the user asked only for a scan or opportunity list, stop after delivering
the ranked candidates. When several candidates compete and none has been chosen
yet, ask which candidate to explore before designing interfaces.

### 3. Next step on a chosen candidate

Once a candidate is chosen, resolve any remaining design ambiguity with
`/mitosis:grilling` against project evidence — probing uncertain behavior with
runnable samples and walking constraints, dependencies, module boundaries,
contract surfaces and surviving tests. A system boundary backed by evidence
beats a textbook deep-module shape. When the target and contract are already
settled and implementation is authorized, proceed directly into the design and
test loop.

Pair with `/mitosis:domain-modeling` when the refactor surfaces missing
cross-feature language or an ADR-worthy boundary decision. For unresolved
interfaces, read [DESIGN-TWICE.md](DESIGN-TWICE.md) and the shared
[runnable candidate comparison](../tdd/candidateComparison.md).

## Design resources

- [DEEPENING.md](DEEPENING.md): restructuring a cluster while preserving dependency
  contracts, migration behavior and regression coverage.
- [DESIGN-TWICE.md](DESIGN-TWICE.md): the interface-specific brief and evidence
  for a consequential unresolved design choice, using the shared
  [runnable candidate comparison](../tdd/candidateComparison.md).
- [HTML-REPORT.md](HTML-REPORT.md): visual architecture report layout, candidate
  card anatomy, diagram selection (Mermaid vs SVG/div) and theme scaffold.
- [Complexity review](../mitosis-review/SKILL.md): assessing deliberate limits and
  the conditions that would justify expanding them.
