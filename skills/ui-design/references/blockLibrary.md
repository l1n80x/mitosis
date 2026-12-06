# Block library schema

Reusable page blocks (hero, feature, social proof, pricing, CTA, footer, navigation, portfolio, transition) live under `blocks/<category>/<name>.md`, one block per file. Blocks bound to a design system use `blocks/<category>/<name>--<system>.md`. Every block renders standalone and passes the pre-flight check in [marketingTaste.md](marketingTaste.md#7-pre-flight).

## Frontmatter

```yaml
---
name: asymmetric-split-hero
category: hero
dial_compatibility:
  variance: [6, 10]
  motion: [3, 10]
  density: [2, 5]
when_to_use: "Landing pages with one strong asset and one strong message. Default hero for SaaS, agency, premium consumer."
not_for: "Editorial / manifesto launches where the message IS the design."
stack: ["react", "next", "tailwind", "motion"]
---
```

## Body sections

1. **Visual sketch**: short ASCII or description of the layout.
2. **Props API**: the component's interface.
3. **Code sketch**: minimal working implementation (Server Component default, Client island for motion).
4. **Mobile fallback**: explicit collapse rules for `< 768px`.
5. **Motion variants**: one variant per `MOTION_INTENSITY` band (1-3, 4-7, 8-10). Reduced-motion fallback explicit.
6. **Dark-mode notes**: token strategy specific to this block.
7. **Anti-patterns**: common ways this block goes wrong.
8. **References**: links to real examples in production.
