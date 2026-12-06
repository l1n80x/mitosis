# CONTEXT.md Format

## Structure

```md
# {Context Name}

{One or two sentence description of what this context is and why it exists.}

## Language

**Order**:
{A one or two sentence description of the term and its distinguishing relationships}

**Invoice**:
A request for payment for an **Order**, sent to its **Customer** after delivery.
_Aliases_: Bill (customer-facing vocabulary)
_Avoid_: Payment — the transfer that settles an invoice, not the request itself

**Customer**:
A person or organization that places an **Order**; distinct from the User who signs in.
_Aliases_: Buyer (ordering vocabulary)
_Avoid_: User — a sign-in identity, which may act for more than one Customer
```

## Rules

- **Distinguish concepts.** Choose a canonical term where ambiguity matters. Record useful aliases and external vocabulary; use `_Avoid_` only for terms that would conflate distinct concepts in this context, not as a blanket synonym ban.
- **Define enough to use the term correctly.** Keep definitions concise, adding relationships or examples when a short definition would hide an important distinction.
- **Bold referenced glossary terms inside definitions.** When a definition mentions another domain term in the glossary, write it as `**Order**` and let the surrounding sentence express how the two relate.
- **Include domain-relevant terms.** General programming explanations usually belong elsewhere, but a technical concept with a specific domain meaning belongs in the glossary.
- **Group terms under subheadings** when natural clusters emerge. If all terms belong to a single cohesive area, a flat list is fine.

## Context map representation

`CONTEXT-MAP.md` names each context, its scope and the location of its glossary.
Relationship entries identify the participating contexts, direction of interaction
and the events, operations or shared vocabulary involved. Definitions retain their
context ownership even when two contexts use the same word.

```md
# Context Map

## Contexts

- [Ordering](./src/ordering/CONTEXT.md) — receives and tracks customer orders
- [Billing](./src/billing/CONTEXT.md) — generates invoices and processes payments
- [Fulfillment](./src/fulfillment/CONTEXT.md) — manages warehouse picking and shipping

## Relationships

- **Ordering → Fulfillment**: Ordering emits `OrderPlaced` events; Fulfillment consumes them to start picking
- **Fulfillment → Billing**: Fulfillment emits `ShipmentDispatched` events; Billing consumes them to generate invoices
- **Ordering ↔ Billing**: Shared types for `CustomerId` and `Money`
```
