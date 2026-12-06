# UI candidates

Compare layouts, information hierarchy and primary affordances in the application
where they will be used. Apply [candidateComparison.md](candidateComparison.md)
for ownership, shared scenarios, repeatable runs and integration evidence. Use
[LOGIC.md](LOGIC.md) for domain-model choices.

## Coordinator: choose the host and assign variants

Use the existing page when the proposed UI belongs there, including a new card,
section or step. Preserve its real shell, data density, routing, data fetching and
authorization. For a genuinely new surface with no suitable host, create an isolated
route with the project's routing conventions and include the
word `prototype` in the path or filename so the throwaway route is easy to find and
remove.

Assign materially different layouts, not just different colors or copy. Give each
author a candidate key, component boundary, available data, common scenarios and
any accepted project design rules or page overrides (such as
`design-system/<project>/MASTER.md` and `pages/<page>.md`), platform constraints
and domain terms. Database or aesthetic recommendations that are not yet
accepted stay candidate inputs, not hard gates.
Name the integrator who owns host wiring and the repeatable runner. Add a shared
switcher only when moving between variants helps decide the interaction; separate
repeatable runs of each variant can be enough. The integrator owns any switcher.

## Author: build the assigned variant

Implement the assigned layout with the project's components and styling system.
Export a clearly named component and provide its entry point and props to the
integrator. Reuse sound shared primitives without sharing away the layout choice
under comparison. Report overlapping approaches to the coordinator so assignments
can be revised.

Make a complete runnable candidate for the shared scenarios, including relevant
loading, empty, error and interaction states. Isolate mutable test data. Stubs can
support rendering comparisons; use an isolated real backend when backend behavior
decides the choice. Exercise the variant and return source, fixtures, tests and
run evidence, including visible and interaction failures.

## Integrator: run in the real application

Wire candidates into the actual app and keep existing data fetching above the
selection when it is common to them. Use the same scenarios and initial conditions
for each candidate through the project's test or application runner. Preserve
realistic route, auth and data dependencies; document any substituted boundary.
Provide the start command and a repeatable way to select and reset each candidate.
Do not build a separate HTML implementation of the page. Standalone HTML is only
for an actual offline sharing requirement, reusing the tested modules and stating
which application behavior the export cannot establish.

## Integrator: optional focused switcher

When a switcher helps the comparison, mount one shared control beside the variant
subtree. Use the project's component, routing and build conventions. A query key
such as `?variant=` can make selections shareable and reloadable; preserve other
route/search parameters and the fragment. Resolve missing or unknown keys to a
known default without changing authorization or unrelated page state.

Use labeled previous/next buttons or another accessible selector, with the current
candidate name visible. If arrows cycle candidates, wrap at the ends. Bind keyboard
arrow handling only to the focused switcher navigation control, never to the
window or document. Handle only its intended navigation keys and retain visible
focus. Arrow keys elsewhere belong to the page, including its custom widgets;
a list of excluded input types is not a substitute for this focus boundary.

Keep the switcher out of production builds and ensure it does not obscure the
content being compared. Test mouse selection, keyboard navigation while the
switcher is focused, and unchanged arrow behavior after focus leaves it. For URL
selection, test reloads, unknown keys and preservation of unrelated URL state.

## Integrator: preserve evidence and finish the route

Apply the shared evidence-retention contract before removing runnable candidates
or runner components. For a comparison-only or `prototype` decision ticket, stop
with the runnable variants, switcher or repeatable runner, and comparison
evidence linked as an asset. When production integration is authorized, reuse
sound candidate code, rerun common scenarios on any combination of variants, and
finish the route:

- Existing page: integrate the selected design and remove losing variants and
  comparison controls from the shipped route.
- New surface: promote the chosen design to its real route and remove the
  throwaway route and comparison controls from the shipped surface.

Verify the final contract, accessibility, error handling and affected integrations
in the real application. Report unrun checks and remaining scratch resources.
