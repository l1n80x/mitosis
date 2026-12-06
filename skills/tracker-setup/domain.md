# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase. Adapt the default paths below to the project's actual conventions during setup; use confirmed decisions for intended behavior and current source for implementation state, not filenames as an authority ranking.

## Before exploring, read these

- **`GLOSSARY-MAP.md` or `CONTEXT-MAP.md`**, when present — follow its links to the context records relevant to the topic.
- **`GLOSSARY.md` or `CONTEXT.md`** at the root or in the area being explored — read the relevant definitions alongside the map, where available.
- **`docs/adr/`** — read ADRs that touch the area you're about to work in. In multi-context repos, also check `src/<context>/docs/adr/` for context-scoped decisions.

If any of these files don't exist, **proceed silently**. Don't flag their absence; don't suggest creating them upfront. The `/mitosis:domain-modeling` skill creates them lazily when useful terms or decisions emerge and document maintenance is requested, including during `/mitosis:grilling` or `/mitosis:codebase-design`.

## File structure

Use domain ownership and language boundaries to identify contexts. A map can be
absent in a project with multiple contexts; compare the available documentation
with the relevant source and decisions. The layouts below illustrate where records
can live, not how to count domains.

One cohesive context:

```
/
├── CONTEXT.md
├── docs/adr/
│   ├── 0001-event-sourced-orders.md
│   └── 0002-postgres-for-write-model.md
└── src/
```

Multiple contexts with a map locating their records:

```
/
├── CONTEXT-MAP.md
├── docs/adr/                          ← system-wide decisions
└── src/
    ├── ordering/
    │   ├── CONTEXT.md
    │   └── docs/adr/                  ← context-specific decisions
    └── billing/
        ├── CONTEXT.md
        └── docs/adr/
```

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in `CONTEXT.md`. Don't drift to synonyms the glossary explicitly avoids.

If the concept you need isn't in the glossary yet, that's a signal — either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `/mitosis:domain-modeling`).

## Flag ADR conflicts

If your output contradicts an existing ADR, surface it explicitly rather than silently overriding:

> _Contradicts ADR-0007 (event-sourced orders) — but worth reopening because…_
