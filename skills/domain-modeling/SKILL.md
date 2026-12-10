---
name: domain-modeling
description: >-
  Defines crisp domain terminology, bounded contexts, invariants, and
  Architecture Decision Records (GLOSSARY.md, ADRs). Use when terms are
  overloaded across services, business invariants are implicit, or
  architectural trade-offs need durable records. NOT for code-level module
  refactoring (mitosis:codebase-design) or open requirement scoping
  (mitosis:grilling).
argument-hint: "[<context | term | adr-topic>]"
---

# Domain Modeling

Sharpen domain language and relationships through concrete scenarios and the
project's current behavior. Use the terms and decisions already established in
the discussion; investigate the distinctions still unresolved.

Discussion and records are separate outputs. Challenging terms, probing scenarios
and proposing definitions happen in the conversation. Writing or editing
`CONTEXT.md` / `GLOSSARY.md`, `CONTEXT-MAP.md` / `GLOSSARY-MAP.md`, or an ADR
happens when the user's request includes document maintenance; otherwise present
the resolved language or decision in the discussion and offer to record it.

## Locate the domain context

Read the relevant glossary and decisions. Follow `GLOSSARY-MAP.md` or
`CONTEXT-MAP.md` when present to
find context boundaries, ownership and relationships, comparing that map with the
area under discussion. When only a root glossary exists, pair its definitions with
current source and decisions to establish domain ownership; if no records exist
yet, work from the current model and observed behavior. Because a shared term
such as `account` or `order` can carry distinct meanings across bounded contexts
like Ordering and Billing, resolve which context owns the current meaning before
changing shared language, and make cross-context ownership explicit when a topic
spans both.

Reuse the project's document layout (`CONTEXT.md` or `GLOSSARY.md`; prefer
`GLOSSARY.md` / `GLOSSARY-MAP.md` when `openwiki/CONTEXT.md` or another
architectural context file would make `CONTEXT.md` ambiguous). Defaults for a
single context are a root `CONTEXT.md` (or `GLOSSARY.md`) and `docs/adr/`. In a multi-context project, the map can point to
context-local records:

```text
/
├── CONTEXT-MAP.md
├── docs/adr/                         # system-wide decisions
└── src/
    ├── ordering/
    │   ├── CONTEXT.md
    │   └── docs/adr/                 # Ordering decisions
    └── billing/
        ├── CONTEXT.md
        └── docs/adr/                 # Billing decisions
```

Locate contexts from domain ownership and the existing model. Create missing
files lazily, when resolved content is ready to record.

## Refine the model

Challenge a conflicting or overloaded term at the point it affects the design.
Name the distinction and propose precise language: "Does 'account' mean the
Customer placing orders or the User who signs in?" Compare with the glossary:
"Cancellation currently means ending the whole Order. Is removing one line a
partial cancellation or a different operation?"

Probe relationships with concrete edge scenarios. For partial cancellation, ask
what happens after one line ships, which quantities remain cancellable, and who
owns the refund decision. Use the answers to clarify identities, relationships
and rules rather than merely choosing labels.

Check behavioral claims against code and tests. If the implementation only cancels
whole orders, distinguish that current behavior from the proposed partial
cancellation rule. Surface the discrepancy so the discussion can resolve whether
the model, documentation or implementation needs to change.

## Record resolved language

Update the glossary while the reasoning is fresh. Use the project's format, or
[CONTEXT-FORMAT.md](CONTEXT-FORMAT.md) for definitions, aliases and context
relationships.

Keep `CONTEXT.md` / `GLOSSARY.md` focused on domain vocabulary and relationships. Put implementation
specifications, technical decisions and unresolved working notes in their existing
specification, decision or work records.

## Decide when an ADR helps

Offer an ADR when future work would benefit from the rationale: a costly reversal,
a choice that would otherwise look surprising, or a trade-off whose alternatives
and consequences matter. A reversible choice can still merit a record when its
reasoning is easy to lose; routine choices can stay in the current work.

Relevant decisions include ownership between contexts, integration patterns,
architectural shape, technology lock-in, deliberate scope limits and constraints
that code cannot explain. Capture non-obvious rejected alternatives so future
readers can judge whether their premises still hold.

Use [ADR-FORMAT.md](ADR-FORMAT.md) for fields, status, numbering and examples.
When a domain rule, term ownership or ADR changes, feed the updated model back to
affected contracts, callers, tests and active tickets or effort maps so
implementation work does not continue against the superseded assumptions.
