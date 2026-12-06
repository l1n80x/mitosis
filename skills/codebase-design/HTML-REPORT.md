# HTML Report Format

The architectural review is a single HTML report in the OS temp directory. The scaffold below loads Tailwind and Mermaid from CDNs and therefore needs network access; for an offline/self-contained deliverable, embed the needed styles and use inline diagrams. Use Mermaid for graph-shaped relationships and divs or inline SVG where their layout communicates the structure better.

## Scaffold

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Architecture review — {{repo name}}</title>
    <script src="https://cdn.tailwindcss.com"></script>
    <script type="module">
      import mermaid from "https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs";
      mermaid.initialize({ startOnLoad: true, theme: "neutral", securityLevel: "loose" });
    </script>
    <style>
      /* small custom layer for things Tailwind doesn't cover cleanly:
         dashed seam lines, hand-drawn-feeling arrow heads, etc. */
      .seam { stroke-dasharray: 4 4; }
      .leak { stroke: #dc2626; }
      .deep { background: linear-gradient(135deg, #0f172a, #1e293b); }
    </style>
  </head>
  <body class="bg-stone-50 text-slate-900 font-sans">
    <main class="max-w-5xl mx-auto px-6 py-12 space-y-12">
      <header>...</header>
      <section id="candidates" class="space-y-10">...</section>
      <section id="top-recommendation">...</section>
    </main>
  </body>
</html>
```

## Header

Repo name, date, and a compact legend: solid box = module, dashed line = seam, red arrow = leakage, thick dark box = deep module. No introduction paragraph — straight into the candidates.

## Candidate card

The diagrams carry the weight. Prose is sparse, plain, and uses the glossary terms (from the `/mitosis:codebase-design` skill) without ceremony.

Each candidate is one `<article>`:

- **Title** — short, names the deepening (e.g. "Collapse the Order intake pipeline").
- **Badge row** — recommendation strength (`Strong` = emerald, `Worth exploring` = amber, `Speculative` = slate), plus a tag for the dependency category (`in-process`, `local-substitutable`, `ports & adapters`, `mock`).
- **Files** — monospaced list, `font-mono text-sm`.
- **Before / After diagram** — the centrepiece. Two columns, side by side. See patterns below.
- **Problem** — one sentence. What hurts.
- **Solution** — one sentence. What changes.
- **Wins** — concrete expected gains with their basis, e.g. "Tests hit one interface", "Pricing logic stops leaking", "Delete 4 shallow wrappers". Mark unmeasured benefits as predictions.
- **ADR callout** (if applicable) — one line in an amber-tinted box.

Keep the diagram readable, with enough explanation to expose the reasoning and uncertainty. A diagram is not evidence that the proposed design has been exercised.

## Diagram patterns

Pick the pattern that communicates the candidate's structure. Reuse a pattern where it makes alternatives easier to compare; vary it when the relationship differs.

### Mermaid graph (the workhorse for dependencies / call flow)

Use a Mermaid `flowchart` or `graph` when the point is "X calls Y calls Z, and look at the mess." Wrap it in a Tailwind-styled card so it doesn't feel parachuted in. Style with classDef to colour leakage edges red and the deep module dark. Sequence diagrams work well for "before: 6 round-trips; after: 1."

```html
<div class="rounded-lg border border-slate-200 bg-white p-4">
  <pre class="mermaid">
    flowchart LR
      A[OrderHandler] --> B[OrderValidator]
      B --> C[OrderRepo]
      C -.leak.-> D[PricingClient]
      classDef leak stroke:#dc2626,stroke-width:2px;
      class C,D leak
  </pre>
</div>
```

### Hand-built boxes-and-arrows (when Mermaid's layout fights you)

Modules as `<div>`s with borders and labels. Arrows as inline SVG `<line>` or `<path>` elements positioned absolutely over a relative container. Reach for this when you want the "after" diagram to feel like one thick-bordered deep module with greyed-out internals — Mermaid won't render that with the right weight.

### Responsibility cross-section

Stack labelled bands to show the responsibilities a call passes through. Name the
behavior each layer owns and the knowledge it requires from its caller. In the
proposed layout, show where rules move and which boundaries still serve distinct
callers, lifecycles or trust requirements.

### Caller knowledge and module guarantees

For each design, place the caller's obligations beside the module's guarantees.
For example, before cancellation the caller may need to check order state, compute
a refund and coordinate payment retries. After consolidation, the caller supplies
the order and reason; the module owns eligibility, refund policy and retry state.
Show the remaining inputs, failure outcomes and responsibilities explicitly.

### Call-graph consolidation

Show the actual call tree and highlight coordination performed by the caller.
In the proposed design, move internal coordination inside its owning module while
keeping external calls and their failure boundaries visible.

## Style guidance

- Lean editorial, not corporate-dashboard. Generous whitespace. Serif optional for headings (`font-serif` works well with stone/slate).
- Colour sparingly: one accent (emerald or indigo) plus red for leakage and amber for warnings.
- Keep diagrams ~320px tall so before/after sits comfortably side by side without scrolling.
- Use `text-xs uppercase tracking-wider` for module labels inside diagrams — they should read as schematic, not as UI.
- The only scripts are the Tailwind CDN and the Mermaid ESM import. The report is otherwise static — no app code, no interactivity beyond Mermaid's own rendering.

## Top recommendation section

One larger card. Candidate name, one sentence on why, anchor link to its card. That's it.

## Explanation

Use domain names and the [codebase-design vocabulary](../codebase-design/SKILL.md)
to explain what each caller must know and what each module guarantees. For example:

- "Each order caller currently implements cancellation eligibility and refund retries."
- "The cancellation module owns those rules and returns a recorded outcome."
- "Pricing policy stays inside the pricing module; the HTTP adapter translates requests and transport failures."

Name the maintenance benefit and its evidence: affected callers, duplicated policy,
regression scenarios or observed failure paths. Distinguish expected benefits from
measured results and include limitations that could change the recommendation.
