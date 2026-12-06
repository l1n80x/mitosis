# ADR Format

Follow the project's ADR location, naming and status convention. Without one, use
`docs/adr/` with sequential names such as `0001-event-sourced-orders.md`. Create the
directory with the first record; scan the chosen location for the highest existing
number and increment it.

## Record content

Every record identifies the context, decision or proposal, and reason. A paragraph
can carry these directly:

```md
# Keep customer data in the Customer context

Status: Proposed

Ordering and Billing need to refer to the same customer, while corrections to
customer details need one owner. We propose that Customer owns those details and
other contexts reference them by ID. This avoids conflicting copies; consumers
must use Customer's interface when they need current details.
```

For a fuller record, use the fields that explain the choice and its consequences:

- **Context**: the problem, constraints and domain ownership relevant to the choice.
- **Decision or proposal**: the selected approach and its scope, including deliberate
  exclusions. Mark recommendations as proposed until accepted through the project's
  decision process.
- **Reasoning and considered options**: the trade-offs, strongest alternative and
  non-obvious reasons for rejecting it.
- **Consequences**: obligations or downstream effects created by the choice.
- **Evidence and uncertainty**: source pointers, runnable candidate results, their
  conditions, unresolved assumptions and checks still needed.
- **Rollout and follow-ups**: migration constraints, verification and responsible
  owners needed to carry out the decision.

Acceptance and verification describe different facts. Record actual test results
and unresolved assumptions even when a decision has been accepted.

## Status and revisions

Use `proposed`, `accepted`, `deprecated` or `superseded by ADR-NNNN` in the project's
status field, or a labeled line as above. Update status when the decision changes.
For a replacement decision, retain the original context and rationale, mark the
old record superseded and link the replacement. Preserve historical records so a
reader can recover why the earlier choice was reasonable.

## Examples of detail worth retaining

These examples illustrate record content; fill in the project's actual reasons
and evidence.

| Decision | Detail the record should explain |
|---|---|
| Use a monorepo; event-source the write model and project into Postgres | Ownership, consistency needs and consequences for deployment or recovery |
| Ordering and Billing communicate through events | Why synchronous HTTP was rejected, delivery expectations and failure ownership |
| Choose a database, message bus, auth provider or deployment target | Lock-in, operational constraints and migration obligations |
| Other contexts reference Customer data by ID only | Who can change the data and what consumers may rely on |
| Use manual SQL rather than an ORM | The query or operational requirements that motivate the departure |
| Exclude a cloud provider for compliance; honor a partner's response-time contract | The external constraint, its source and how compliance is checked |
| Prefer REST after considering GraphQL | The specific trade-off that would need to change before reopening the choice |
