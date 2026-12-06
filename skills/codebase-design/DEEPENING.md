# Deepening

Deepen a cluster by bringing scattered behavior under a coherent caller contract.
Use the vocabulary in [SKILL.md](SKILL.md). Trace the responsibilities, state and
resource lifecycles before choosing what to combine and where collaborators remain
separate.

## Dependency contracts

Classify dependencies to choose test fidelity and substitution. For each, identify
who owns its behavior, what the module relies on, and which failures cross the seam.

### In-process

Pure computation or in-memory state without I/O. Combine behavior with shared
domain ownership and test it directly through the resulting interface. Preserve
separate modules where their lifecycles or caller contracts need independent
control.

### Local-substitutable

Storage or other local dependencies with test stand-ins, such as PGLite for
Postgres or an in-memory filesystem. Use a stand-in for the behavior it faithfully
supports; use isolated real storage for deciding semantics such as locking,
transactions and permissions. Keep substitution internal unless callers need to
select it as part of their contract.

### Remote but owned

Services controlled by the project across HTTP, gRPC or queues. Define a port for
the domain operation and let a transport adapter implement it. Keep the operation's
rules with their domain owner; network placement determines deployment, latency
and failure obligations.

An in-memory adapter can support focused logic tests. Exercise the production
adapter against an isolated owned service to verify relevant transport,
serialization and failure semantics.

### True external

Third-party services outside the project's control, such as payment or messaging
providers. Inject a port expressing the operations the module needs and implement
provider adaptation behind it. Use mock adapters for controlled responses and
failures. Verify provider-facing behavior through available sandbox or contract
checks, and identify anything those checks cannot establish.

## Place and compose seams

Specify what each collaborator promises and which side owns validation, state,
errors and lifecycle. Place substitution where it serves that responsibility or
needed variation. Production and test adapters must satisfy the same relevant
contract; a convenient fake is useful only for the behavior it represents.

Keep internal seams private. Expose dependency selection to callers when they own
that choice; otherwise wire collaborators inside the module's composition point.

## Move the tests with the behavior

Inventory the observable contracts and unique regression scenarios protected by
the old tests. Carry those scenarios to the deepened module's interface, covering
supported boundaries and failures as well as ordinary operations. Retain internal
seam tests that protect distinct contracts.

Replace an old test after equivalent behavior is demonstrably covered at the new
seam, or when its premise belongs to an intentionally retired implementation.
Record consequential coverage changes. A failing expectation calls for checking
the requirement, seam and implementation before changing the test.

Assert observable outcomes through the relevant interface so internal refactors
leave behavioral tests intact. During migration, exercise affected callers and
compatibility paths as well as the new module. Verify that the new owner has taken
over the rules and effects previously coordinated at those call sites.
