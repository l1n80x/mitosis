# GIO Orthogonal Perspective Presets

Select complementary lenses tailored to the decision at hand and inject their focal questions into [task.md](task.md).

## Technology & Dependency Selection

| Perspective | Focus | Grounding Constraint |
| --- | --- | --- |
| Operational Maturity | Production stability, ecosystem health, maintenance velocity | Verify evidence against the pinned local runtime and lockfile versions |
| Team & Codebase Fit | Existing idioms, cognitive load, operational ownership | Use observed repository conventions rather than guessing org capacity |
| Evolution & Exit Cost | Forward compatibility, upgrade path, lock-in & migration seam | Bound to the project's real horizon; separate shipped guarantees from roadmap claims |

## Architecture & Interface Design

| Perspective | Focus | Grounding Constraint |
| --- | --- | --- |
| Simplicity / Over-Engineering Skeptic | Domain fit, deep modules, removable layers and wrappers | Test abstractions against full confirmed scope; delete speculative indirection |
| Security & Trust Boundaries | Attack surface, authn/authz, secret handling, untrusted inputs | Trace concrete attacker-controlled paths from entrypoints to sinks |
| Change Locality | Real variation points, seam placement, caller blast radius | Ground extension seams in confirmed callers or concrete variation, never hypothetical futures |
| Performance & Resource Envelope | Latency, throughput, memory/IO amplification, contention | Measure under representative workloads and state fidelity limits |
| Operability & Failure Recovery | Observability, partial-failure states, rollback, idempotency | Anchor to real failure modes that operators or callers must diagnose and recover from |

## Root-Cause Diagnosis

| Perspective | Focus | Grounding Constraint |
| --- | --- | --- |
| Symptom & Environment Boundary | Exact error, minimal reproducer, version/config diff, blast radius | Form falsifiable hypotheses to guide probes; separate observation from conjecture |
| State, Call-Chain & Concurrency | `action -> {sets, RESETS}` matrix, shared state, ordering/races | Choose probes that cleanly eliminate at least one competing root-cause hypothesis |

## Plan & Proposal Review

| Perspective | Focus | Grounding Constraint |
| --- | --- | --- |
| Execution Feasibility | Technical path, sequencing gates, hidden prerequisites | Verify touched interfaces and dependencies exist in current source |
| Failure-Mode Hunter (Pre-mortem) | Edge inputs, invariant breaks, migration hazards, data loss | Construct concrete counterexample scenarios with trigger, impact, and early signal |
| Engineering & Maintenance Cost | Implementation complexity, test burden, long-term debt ceiling | Quantify where measurable; state assumptions and upgrade triggers explicitly |
