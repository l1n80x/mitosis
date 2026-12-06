# Compare runnable designs

A white-model is a runnable candidate that exercises the behavior deciding an
unresolved architecture, contract, feature or experience choice.

The coordinator owns the comparison: question, shared criteria and scenarios,
candidate set, assignments and decision. The coordinator or a designated
integrator owns the repeatable runner, connects submissions and integrates the
selected design. Each author builds and tests only the assigned candidate and
returns its artifacts and evidence. One person can hold these roles when working
alone. An interactive switcher or explorer is optional: add one only when direct
interaction helps decide the question.

## Coordinator: frame the comparison

State the decision, requirements and observations that would distinguish the
alternatives. Choose materially different candidates around the disputed
assumptions; include the current design when it remains credible. Add, revise or
merge assignments as the comparison exposes gaps.

Choose shared criteria relevant to the task: correctness, completeness, domain
fit, usability, performance and maintenance cost. Treat hard requirements as
pass/fail conditions. Include interface depth, accessibility or other specialist
criteria when they affect the choice.

Derive common normal, boundary and failure scenarios from requirements and real
callers. Include the awkward case that prompted the comparison and behavior that
must survive migration. Give each author the question, constraints, scenarios,
assigned design, candidate boundary and the runner's calling convention. For
independent proposals, share these inputs before sharing other authors' conclusions.

Name the runner owner and its location, the candidate entry points and isolated
resources. Prefer the project's actual modules, test runner, CLI or application
runtime over a separate demonstration stack. Use the project's experiment location
and authorized tools. Under read-only or plan restrictions, evaluate supplied runs
or describe the experiment still needed.

## Author: build and exercise the assigned candidate

Use the [TDD loop](SKILL.md#red--green--refactor) for testable behavior. Evaluate
presentation and interaction through the shared user scenarios. Match fidelity to
the decision: concurrency, persistence, I/O and integration choices need those
mechanisms running. UI stubs can isolate presentation; backend claims need backend
evidence.

Implement within the assigned files and candidate boundary. Keep experiments
isolated from production data and unrelated changes. Run the common scenarios on
your candidate, improve it as failures expose missing behavior or a poor model,
and return:

- Runnable source, fixtures, setup and run commands, including the candidate entry
  point the integrator needs.
- Results tied to the candidate revision, scenario version, dependencies and
  runtime conditions; failures and unrun checks as well as successful runs.
- Trade-offs, counterevidence and any proposed correction to shared assumptions,
  scenarios or runner behavior.

The coordinator evaluates proposed comparison changes and sends the same update
to affected authors. Authors rerun the affected scenarios on their candidates.

## Coordinator and integrator: compare and integrate

Run the candidates through the shared runner and check that the results answer
the same question. Compare performance on equivalent workloads, recording
variability when it could change the choice. Explain the trade-offs, strongest
alternative and remaining uncertainty against the full requirements. Bring
unresolved user choices back with the evidence.

Combine useful parts and rerun the shared scenarios on the combined design. Keep
runnable experiments and decision evidence at a location linked from the existing
plan or decision record.

- **Comparison-only or decision tickets** (`prototype` tickets, design spikes):
  stop with the runnable candidates, shared scenarios, run evidence and
  recommendation; link the prototype as an asset and wait for selection or
  implementation authorization.
- **Authorized implementation**: carry suitable candidate logic, scenarios and
  tests into production. Earlier results support the code, dependencies and
  conditions actually tested; rerun checks affected by changes. Verify new
  wiring, combined behavior, affected callers and migration against the full
  requirement. Before removing experimental routes or components, preserve what
  is needed to rerun the comparison. Remove variant switches and
  comparison-only scaffolding from the shipped surface. Release scratch
  resources within the cleanup authority and record any that remain.

## Runner details

Read the resource matching the deciding behavior, using the same ownership:

- [LOGIC.md](LOGIC.md): domain modules run through the project's runtime, with an
  explorer only when interaction helps the decision.
- [UI.md](UI.md): candidates in the real application, an optional focused switcher
  and route cleanup.
- [Interface design](../codebase-design/DESIGN-TWICE.md): caller examples,
  depth, locality, seams and migration.
