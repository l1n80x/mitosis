---
name: statechart
description: >-
  Verifies concurrent state machines with TLA+/TLC and formal proofs with Lean
  4, rendering inspected statecharts and proof trees. Use when proving temporal
  safety/liveness properties or machine-checked formal theorems. NOT for tabular
  branch exhaustiveness (mitosis:case-check) or randomized property testing
  (mitosis:property-testing).
argument-hint: "<SPEC.tla | FILE.lean THEOREM> [--config FILE] [--no-vacuous] [--view FILE] [--tactics] [--out DIR]"
license: MIT
---

# Statechart

Check how a TLA+ system moves between states or how a Lean 4 theorem is proved,
compiling machine-checked invariants, counterexamples, lemma dependencies, and
proof trees into plain-English reports and Mermaid diagrams.

## Script contract

Execute the bundled zero-npm-dependency CLI (`scripts/statechart` POSIX launcher
dispatching `scripts/statechart.ts` -> detached `scripts/worker.ts` +
`scripts/janitor.ts`) on Node `22.18–22.x`, Node `>= 23.6`, Bun `>= 1.1.5`, or
Deno `>= 2.0` (when `CLAUDE_PLUGIN_ROOT` is unset, substitute this skill's
directory; on native Windows, run `node --disable-warning=ExperimentalWarning "<skill-dir>/scripts/statechart.ts"`):

```sh
"${CLAUDE_PLUGIN_ROOT}/skills/statechart/scripts/statechart" SPEC.tla --no-vacuous [--config FILE] [--view FILE] [--out DIR]
"${CLAUDE_PLUGIN_ROOT}/skills/statechart/scripts/statechart" FILE.lean THEOREM [--view FILE] [--tactics] [--out DIR]
```

- **Inputs & flags**: auto-dispatches on the first positional argument (`.lean` vs
  `.tla`). `--config FILE` and `--no-vacuous` apply only to `.tla` (exit `2` on
  `.lean`; default config `SPEC.cfg`; pass `--no-vacuous` on routine agent runs so
  `0` states, `0` rules, or initial-only `PROPERTY` declarations fail closed);
  `--tactics` applies only to `.lean` (exits `2` on `.tla`); `--out DIR` must be a
  new or empty folder (when omitted, defaults to `<SPEC>-chart` next to `SPEC.tla`
  or `<short-theorem>-proof` next to `FILE.lean`, so pass `--out /tmp/...` whenever
  checking tracked repository files).
- **Outputs**: only exits `0` and `1` write `--out` atomically (`report.md`,
  `tlc.out`, optional `tlc-<RULE>.out`, and `chart.mmd` when `<= 500` states or on
  bug paths for TLA+; `lemmas.mmd`, optional `proof.mmd`, `report.md`, and
  `facts.json` for Lean 4).
- **Exit codes**:
  - `0`: all TLA+ rules hold (matching TLC semantics when `--no-vacuous` is omitted),
    or closed Lean proof resting at most on `propext`, `Classical.choice`, and
    `Quot.sound`.
  - `1`: TLA+ rule broken, or Lean audit finding (`sorry`, failing step, open goal,
    unchecked native computation such as `native_decide` / `Lean.ofReduceBool`, or
    custom axiom).
  - `2`: invalid arguments, missing spec/config/view file, non-empty `--out`,
    `--no-vacuous` vacuity failure (`0` states, `0` rules, or initial-only
    `PROPERTY`), unsupported Lean pin, `module`-header file, missing/ambiguous/unsafe
    theorem, `--view` export or soundness violation, or hard invariant failure
    (`checkAxioms` / `checkTree`).
  - `127`: no supported Node/Bun/Deno runtime on `PATH`.
  - `130` / `143`: `SIGINT` / `SIGTERM` killed the worker process group cleanly and
    wrote nothing.

## Trust boundaries

- **View module execution**: `--view FILE` dynamically imports a local JS/TS module
  (`worker.ts`); pass only trusted view modules authored for this check, never
  untrusted third-party files.
- **Lean elaboration code execution**: Lean mode invokes `lake setup-file` (evaluating
  `lakefile.lean` / `lakefile.toml` build scripts and potentially writing `.lake/`
  or `lake-manifest.json`) and runs `Extract.lean` with `enableInitializersExecution`,
  `loadDynlib`, `plugins`, and `Elab.IO.processCommands` (`#eval`, custom
  macros/elaborators, and `[init]` hooks). Elaborating a `.lean` target executes
  arbitrary package code even without `--view` — require explicit user confirmation
  or container isolation before running on untrusted checkouts, and copy to `/tmp`
  when strict read-only checkout preservation is required.
- **Local toolchain resolution**: TLA+ checks `TLA2TOOLS` (plus `JAVA`, defaulting
  to `java` when `TLA2TOOLS` is set); Lean checks `LEAN_SYSROOT` first, then `lean`
  + `lake` (`v4.34.1`) on `PATH` (resolving relative paths from the caller's working
  directory).
- **Network toolchain downloads**: when local toolchains are unset/absent,
  `statechart` invokes `mise install` (`java@temurin-25` + SHA-256-pinned
  `tla2tools@1.7.4`, or SHA-256-pinned `lean@4.34.1` in `scripts/run.ts` and
  `scripts/lean/toolchain.ts`) — confirm network download authorization with the
  user before triggering a first-time `mise install`, or supply `TLA2TOOLS` /
  `LEAN_SYSROOT` offline.

## TLA+ workflow

### 1. Write the spec

- Encode each operator-agreed rule as an `INVARIANT` (adding a model variable if
  needed); never weaken a rule to make it pass.
- Write `Next` as an explicit disjunction of named actions (`YouPressPlay \/ YouPressStop`);
  otherwise TLC names every transition `Next`.
- Terminal states with no outgoing step fail `NoDeadlock` (named `CHECK_DEADLOCK`
  when a rule already uses `NoDeadlock`). Add a stuttering end-state action such
  as `Done == phase \in {"paid", "failed"} /\ UNCHANGED vars` and label it in `step()`.

### 2. Project an operator `--view` module

Put plain-English labels, phases, and colors in a pure `--view FILE` module
(`state()` and `group()` run at most once per model state; `step()` runs at most
once per transition):

- `state(vars)` chooses the chart topology:
  - `string` -> flat statechart: `export const state = (v) => (v.paid ? "Paid" : "Paying");`
  - `string[]` -> nested parent states: `export const state = (v) => v.main.split(".");`
  - `Record<string, ...>` -> parallel orthogonal regions: `export const state = (v) => ({ Playback: v.playback, Volume: v.volume });`
  Label states in operator domain words (no code/TLA+ identifiers). In `vars`, a
  TLA+ sequence is a 1-indexed object (`v.pc[1]`) and a set is an array.
- `step(action, from, to)` returns the arrow label as an observable event
  (`"you press play [while the file loads]"`), or `null` to hide noise. In a
  parallel regions chart, `statechart` adds cross-region `[when ...]` guards
  automatically, so do not hand-write brackets for another region's state.
- Optional `group(vars)`, `colors` (`blue`, `orange`, `purple`, `yellow`, `teal`,
  `tan`, `pink`), and `title`.
- Keep charts at `~20` arrows or fewer by coarsening `state()` first without
  merging `breaks` into `mayBreak` or merging states that break different rules.
  When returning `null` from `step()`, keep every chart state reachable from a
  start state, keep at least one outgoing arrow on non-terminal chart states,
  hide all transitions of an arrow or none, and list hidden steps in the handoff.

### 3. Interpret the TLA+ report

- Guard against vacuous TLC passes: without `--no-vacuous`, TLC exits `0` even when
  `Init` / `CONSTRAINT` admits `0` distinct states, `CHECK_DEADLOCK FALSE` leaves `0`
  rules, or a state predicate without `[]`/`<>`/`~>` is placed under `PROPERTY`
  (`TLC checked <Name> only in the initial states`). Pass `--no-vacuous`, or verify
  in `report.md` that distinct states `> 0`, `Rules that hold` is non-empty, and no
  initial-states-only `PROPERTY` warning appears before claiming invariants hold.
- States breaking an invariant carry `breaks` (all underlying model states break
  it) or `mayBreak` (some do). When multiple rules break on one mark, state
  explicitly which state breaks which rule.
- TLC explores past invariant violations, so keep `CONSTANTS` small or add a
  `CONSTRAINT`. After the first broken rule, `statechart` removes broken rules and
  reruns TLC up to `100,000` distinct states per pass; rules unreached at that
  cap appear under `Rules not checked` (which may hold or break).
- Above `500` distinct states (`CHART_STATES`), `chart.mmd` draws only shortest
  bug paths (and omits `chart.mmd` when every rule holds), while `report.md`
  still records state counts and all counterexamples.
- `VIEW` / `SYMMETRY` quotients and `CONSTRAINT` / `ACTION_CONSTRAINT` boundary
  states are noted in `report.md`; `tlc.out` holds the initial run and
  `tlc-<RULE>.out` holds later bug-finding runs.
- When a TLA+ spec models production code, replay every counterexample step-by-step
  against the real code via a test or live reproducer; if a step cannot occur in
  the code, fix the model before reporting a product bug.

## Lean 4 workflow

Run against `.lean` files pinned to Lean `v4.34.1` (or standalone `.lean` files
without `lean-toolchain`):

- `lemmas.mmd`: theorem dependency flowchart (`flowchart TD`, capped at `60`
  nodes), leading with docstring summaries, solid edges across compiler
  auxiliaries, dotted `via def` edges across user definitions/inductives, and
  thick edges along shortest unproven paths.
- `proof.mmd`: tactic proof tree (`flowchart TD`, capped at `40` blocks),
  translating Lean case tags (`mp`, `mpr`, `inl`, `inr`, `zero`, `succ`, `nil`,
  `cons`) into plain English and marking `Proven`, `Unproven gap (sorry)`,
  `Failing step`, and `Depends on unproven gap` (pass `--tactics` for raw tactic
  lines).
- `report.md` & `facts.json`: audit verdict, shortest unproven paths, full axiom
  list, untruncated goals/hypotheses/tactics, and `format: 1` extracted facts.

### 1. Project a Lean `--view` module

Lead with `lemmas.mmd` for non-Lean readers (`proof.mmd` as optional drill-down).
A Lean `--view FILE` may export `title`, `lemma(info)`, `group(info)`,
`branch(info)`, and `caseLabel(tag, info)`. Hiding a clean plumbing lemma
(`lemma(info) => null`) bridges edges transitively across it, preserves
`checkAxioms` parity with `Lean.collectAxioms`, and records the hidden count in
the legend and `report.md` (name hidden lemmas in your handoff).

### 2. Compiler soundness gates

- A view cannot hide the target theorem, `sorry`, failing steps, custom axioms,
  native computation nodes, or anything transitively resting on an unproven
  gap/axiom (exits `2`), and cannot alter trust classes or turn unproven nodes
  green.
- Because tactic extraction elaborates package code, Lean charts explain proofs
  and do not replace a standalone `lake build` or axiom-verification gate.

## Chart presentation

Present `chart.mmd` (TLA+) or `lemmas.mmd` + optional `proof.mmd` (Lean 4) as
fenced `mermaid` code blocks. When the user requests rendered SVG files or a
chart is too dense for inline text, follow
[references/render.md](references/render.md).

## Operator handoff

State each broken rule or unproven path in plain domain terms, explicit model
scope exclusions, any hidden steps or lemmas, and the exact rerun command with a
fresh `--out` directory.

---
