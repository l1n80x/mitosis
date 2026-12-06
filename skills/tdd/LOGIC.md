# Logic candidates

Exercise competing domain models, state transitions and data shapes with the
[shared comparison method](candidateComparison.md). Use [UI.md](UI.md) when the
choice concerns the product interface. The coordinator supplies the question,
assignments and common scenarios; the integrator owns the repeatable runner and
any shared controls. Each author supplies one assigned model and its run evidence.

## Author: implement the domain idea

Choose a representation that expresses the disputed behavior:

- A reducer for discrete events over a state value.
- A state machine when legal transitions are central.
- Functions over data for transformations without ongoing state.
- A class or module when the domain owns state over time.

Reuse the project's actual modules, dependencies and runtime. Keep presentation
and event handlers outside the domain module so the same tested implementation
can serve the comparison and production callers. A thin adapter may connect a
candidate to the runner; do not rewrite working logic into an unrelated demo.
Use in-memory state when persistence is irrelevant; otherwise use identified
scratch storage with the actual persistence mechanism.

Develop testable behavior through the [TDD loop](SKILL.md#red--green--refactor).
Build a complete runnable candidate for the deciding scenarios, including normal,
awkward and failure behavior. Run the common scenarios and return the model entry
point, setup, tests and results. Propose scenario or runner changes to the
coordinator for consistent application and reruns across affected candidates.

## Integrator: run comparable scenarios

Use the project's test runner, CLI or application runtime to call each candidate
with the same fixtures, action sequences and initial conditions. Provide a
repeatable command and reset isolated mutable state between scenarios. Report
observable outputs, transitions, failures and relevant measurements. A scripted
scenario suite is sufficient when it answers the question; a presentation layer
is not required.

Run actual concurrent workers, network boundaries or scratch persistence when
those mechanisms determine the result. A simulation can illustrate a hypothesis,
but cannot establish the real mechanism's behavior. Identify external effects and
scratch resources so experiments cannot alter production data.

## Integrator: add interaction when it helps the decision

Use an explorer only when inspecting state or trying action sequences helps
resolve the uncertainty. Build it in the project's existing runtime and call the
same candidate modules as the runner. Browser and terminal interfaces are both
options; choose for the domain and recipient rather than imposing a new stack.

Expose the question and relevant state in domain language. Provide free-play
actions and guided scenarios; starting a scenario resets to known conditions.
Show awkward and illegal-transition attempts with their actual outcomes rather
than hiding them. If candidate selection helps, apply the same initial conditions
and scenarios to each selection. Keep labels, contrast, focus and controls usable
without letting presentation constrain the domain model.

Use standalone HTML only for an actual offline sharing requirement. Reuse or
bundle the tested modules and identify any runtime limitation; an offline export
does not replace evidence from concurrency, networking or persistence it cannot
run. Verify that the delivered file works offline with its required assets.

## Integrator: retain evidence and integrate

Preserve the runner, fixtures, candidate source and run instructions with the
comparison evidence. When the task is comparison-only, return the candidates,
runner and evidence for the decision. When production integration is authorized,
integrate validated domain logic and tests, then exercise real callers,
migration and any combined design. Keep comparison-only controls out of the
production interface; retain the reproducible experiment before cleaning up its
routes or scratch resources within the current authorization.
