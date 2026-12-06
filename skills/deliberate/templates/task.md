# GIO Worker Brief & Delta Templates

Select orthogonal specialist lenses or red-team polarities from [presets.md](presets.md) and populate the brief below. Round 1 supplies only shared requirements, constraints, and primary code/runtime pointers so initial perspectives remain independent; share peer conclusions only when necessary via explicit follow-up deltas. Omit inapplicable fields.

## Worker Brief

```markdown
# {Task Name / Ticket ID}

## Goal & Perspective
- Mode: {Independent Initial Lens | Runnable Candidate Experiment | Clean-Room Red-Team Refutation}
- Deliverable, acceptance scope, and exclusions: {what this worker owns and delivers}
- Lens question: {competing hypotheses to separate, claim to falsify, or domain question}
- Group & dependencies: {group name, prerequisite artifacts, and current status}

## Context & Primary Material
- Observed state & symptoms: {separate verified facts, proposals, and unverified claims}
- Confirmed requirements, domain terms, and constraints: {context needed to judge}
- Source, specs, and existing artifacts: {accessible paths and line ranges}
- Existing evidence & limits: {sources, premises, test conditions; safe paths for sensitive fixtures}
- Input version: {initial brief or applicable delta vN}

## Execution Boundaries
- Permitted actions & write ownership: {read-only, disjoint outDir (.scratch/...), or owned file paths; for mitosis:debug-analyst challengers, state READ-ONLY (/tmp reproducers only)}
- Restricted / unauthorized actions: {network calls, commits, repo edits when briefed read-only}
- Tools & runtime environment: {available tools, working directory, worktree isolation, limits}
- Independence status: {clean-room initial pass, or peer conclusions exposed via delta vN}
- Missing information rule: report exact blocking gaps and continue independent safe work.

## Candidate Experiment (when applicable)
- Assigned candidate: {candidate ID, design hypothesis, module/component boundary}
- Coordinator: {address; owns problem framing, criteria, shared scenarios, candidate set, and final ruling}
- Integrator: {address; owns shared runner, candidate registration, integration wiring, and optional switcher UI}
- Shared inputs: {problem statement, hard constraints, criteria, scenario suite version, and paths}
- Harness contract: {target runtime/modules, runner path, candidate entrypoint signature, repeatable command}
- Candidate requirements: {decisive behavior, real mechanism, measurement conditions; standalone HTML only if offline sharing is required}
- Method references: {accessible paths to candidateComparison.md and UI.md or LOGIC.md}
- Author duty: build and run a complete working candidate, returning source, tests, and measured output; propose shared criteria/scenario/runner changes to the coordinator rather than mutating shared yardsticks unilaterally.

## Analysis & Verification Checks
- Coverage targets: {normal, boundary, and failure scenarios, or review scope}
- Interface design: {accessible path to DESIGN-TWICE.md, real callers, and migration constraints}
- Evidence audit: {existing artifacts and claims to verify}
- Bipolar Red-Team check (required for Red-Team briefs): {specify polarity — Over-Engineering Skeptic, Failure-Mode Hunter constructing concrete counterexample inputs, or Review Finding Reproduction Gate with mandatory file:Lnn / verbatim spec citing — and return CONFIRMED / REFUTED / PROVISIONAL}
- Steelmanning: state the strongest competing explanation or design, the evidence supporting it, and the decisive test that separates them.
- Pre-mortem: state credible failure triggers, blast radius, early warning signals, and mitigations under realistic horizon, load, or operational shifts.

## Return Contract
- Recipient & channel: {coordinator address; direct return or designated message tool}
- Verdict & completion state: {candidate results, findings, or refutation verdict; separate observation, deduction, analogy, and unverified assumption}
- Raw evidence chain & independence declaration: {exact file:line spans read, commands + inputs executed, primary external sources cited, and whether any peer conclusions/deltas were seen — used for same-source evidence auditing}
- Artifacts & measurements: {source, entrypoint, fixture, and report paths; commands, inputs, outputs, versions, conditions, and unverified items}
- Trade-offs & falsifiers: {strongest counter-argument, why accepted/rejected, and what evidence would reverse this conclusion}
- Failure handling: {mitigations implemented or rationale for accepted risk}
- Open items: {decisive gaps, proposed shared-input revisions, blockers, and next check}
- Mutation summary (mutating workers only): {modified paths, verification output, and remaining items}
```

Use [candidateComparison.md](../../tdd/candidateComparison.md) with [UI.md](../../tdd/UI.md) or [LOGIC.md](../../tdd/LOGIC.md) for runnable candidate experiments, and [DESIGN-TWICE.md](../../codebase-design/DESIGN-TWICE.md) for interface comparisons. Supply accessible paths (or inline excerpts for isolated environments) and record active briefs in the [session.md](session.md) ledger.

## Follow-Up Delta (`SendMessage`)

```markdown
# Delta v{N}: {Affected Task}
- Premise or shared-input change: {newly verified primary evidence, adjudicated ruling, or scenario/runner vN update}
- Peer conclusions disclosed (`delta-contaminated v{N}`): {peer claims included here; recipient must tag subsequent outputs as exposed to delta v{N}}
- Premise to test: {specific question still requiring separation or falsification}
- Updated scope & next check: {adjusted scope and checks to rerun against the updated runner/scenarios}
```
