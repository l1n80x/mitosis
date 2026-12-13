---
name: prompt-brief
description: >-
  Distills raw asks into high-leverage execution prompts, autonomous /goal
  contracts, or zero-context subagent briefs. Use when sharpening task framing
  and acceptance criteria before execution or delegation. NOT for multi-turn
  requirement interviews (mitosis:grilling) or multi-ticket effort plans
  (/mitosis:chart).
argument-hint: "[<raw request | path>] [--axis auto|depth|altitude|range|all] [--for prompt|goal|delegation]"
---

# High-Leverage Prompt & Goal Synthesis

Turn a terse user request into a **higher-leverage** engineering prompt or
autonomous `/goal` objective — never a wordier, padded version. Built on two
foundations:

1. **Context Provenance**: *"How is the model supposed to know what I mean?"*
   Every constraint or pattern exists in only four places — training weights,
   context window, codebase (`AGENTS.md` / sibling modules), or your prompt.
   Point directly at **where the truth and gold-standard reference live**
   instead of adding prose adjectives.
2. **Three Axes of Ambition**: **Depth** (real instruments, raw data, specific
   hard targets, outside judge), **Altitude** (closed-loop outcome beyond the
   single task), and **Range** (noun-to-verb reframing + cross-field actions
   with zero persona roleplay).

## Core contract

1. **Diagnose before rewriting**: run the pre-rewrite diagnosis first so missing
   information sources, gold-standard references, expert blind spots, and the
   outside judge are explicit before emitting the prompt.
2. **Draft-first boundary**: unless the user explicitly asks to rewrite *and*
   immediately run, emit the diagnosis plus copy-ready prompt / `/goal` block
   and wait for confirmation before mutating project files or calling
   `create_goal` / `update_goal`.
3. **Probe the workspace, don't guess**: when a codebase applies and is open,
   run 1–4 fast read-only checks (`Glob`, `Grep`, `Read` on target directories,
   local `AGENTS.md` / `CLAUDE.md`, and sibling implementations) so the
   rewritten prompt cites **exact file paths, existing gold-standard exemplars,
   and real check commands** without repeating `AGENTS.md` boilerplate. Because
   fast probes only sample the repo, rank decision criteria by priority and keep
   unsettled designs open to cleaner native seams found in full source rather
   than locking in a closed *A vs B* menu.
4. **Protect load-bearing invariants**: distinguish load-bearing foundations
   (protocols, schemas, lifecycle invariants, security boundaries) from edge
   cosmetics, keep every side-effecting step unambiguously mandatory or excluded
   end-to-end (never *"do X"* then *"if X"*), and forbid restarting live
   services hosting the agent. Ask at most one question only if two incompatible
   outcomes remain; for multi-round scoping, point to `mitosis:grilling`.

## Step 1: Pre-Rewrite Diagnosis (Context + Ambition Axes)

Consult [references/contextProvenance.md](references/contextProvenance.md) and
[references/ambitionAxes.md](references/ambitionAxes.md) to answer the active
lenses before writing the prompt:

### Lens 0 — Context Provenance & Gold Standard
- **Open codebase**: name the exact folders/files, the **gold-standard anchor**
  (existing module/CLI/test showing "what good looks like"), and the
  **load-bearing vs peripheral** invariant split — putting *only* unspoken
  constraints missing from the repo and `AGENTS.md` into the prompt.
- **Unmounted codebase** (code task, but repo paths cannot be probed yet): emit
  a *One-Two Punch* (Punch 1 read-only locator + Punch 2 execution prompt)
  instead of guessing fake file paths.
- **Non-code / analytical / creative task**: skip repo probes and anchor directly
  to raw domain datasets, primary documents, or attached artifacts.

### Axis A — Depth (*Always run: execute like a field-leading practitioner*)
1. **Unasked expert moves**: What top specialists do here without being asked —
   including **adversarially testing built-in assumptions** against raw data and
   setting a **specific hard target** rather than *"improve / try your best"*.
2. **Rawest primary material**: Which unmediated ground truth to read first (raw
   logs, call sites, wire payloads, git diffs/bisect, ASTs, SQL query plans, RFC
   clauses) rather than pre-digested summaries.
3. **Real instruments & throwaway probes**: Which executable tools, **ephemeral
   diagnostic scripts**, or structured checks replace prose guesswork and toy
   Markdown tables (e.g., local SQL/Python queries, binary-search fault
   isolation, exhaustive decision tables, characterization tests + incremental
   parallel migration, threat-boundary analysis, or profiler flamegraphs).
4. **Outside judge**: What independent executable oracle — **never the same
   model pass grading itself** — proves correctness (failing-then-passing
   reproducer, held-out backtest, differential worktree check, build/prover exit
   `0`, headless UI check, or separate read-only judge), mounting **all real
   modules across any coupled seam** rather than mocking the counterpart and
   verifying clean teardown (`dispose` / `close`) with natural process exit.

### Axis B — Altitude (*Auto-enable for `--for goal`, recurring toil, or strategic asks*)
- **Goal beyond the goal**: What outcome is supposed to happen *next* after this
  point task? What closed-loop plumbing (log/report fetch -> commit mapping ->
  repro harness -> verification) sustains that outcome autonomously or proves via
  historical backtest that it catches failures earlier?
- **Parallel decomposition** (when multi-threaded/fan-out work applies): Can the
  work split behind a thin orthogonal contract (e.g., one isolated adapter per
  unit) so independent workers iterate without colliding?

### Axis C — Range (*Enable via `--axis range|all` or when single-field blind spots dominate*)
- **Replace nouns with verbs** -> **recruit 2–3 adjacent fields' concrete
  actions, zero theatrical roleplay** (do what a short seller, forensic
  accountant, compiler author, or human-factors engineer *does*, never imitate
  how they talk).

## Step 2: Compile for the Target Surface (`--for`)

Shape the rewritten prompt using [references/surfaceShapes.md](references/surfaceShapes.md):

| Surface | Best pairing | Key structural guarantees |
|---------|--------------|---------------------------|
| **`prompt`** (default) | **Provenance + Depth** (+ *One-Two Punch* for unmounted codebases; + optional **Altitude / Range**) | Exact folder/file + gold-standard pointers (or raw dataset anchors), load-bearing constraints, instrument/throwaway-script requirement, and executable outside judge |
| **`goal`** | **Provenance + Altitude + Depth** | Durable multi-round objective contract: primary-source baseline, gold-standard alignment, disk progress anchor, load-bearing scope fence, **outside-judge completion gate**, and **3-hypothesis block policy**. Emits the multi-line contract (plus single-line `/goal ...` when the host provides native goal tools) |
| **`delegation`** | **Provenance + Depth** (or **Range** specialist fan-out) | Self-contained zero-history subagent brief: exact file/symbol coordinates, gold-standard exemplar, explicit write/read-only scope, and raw outside-judge evidence to return |

## Output structure

Scale diagnosis density to task size and write in the user's input language
(preserving exact English code symbols, paths, tool names, and CLI commands):

1. **Pre-Rewrite Diagnosis**:
   - *Small, localized task*: fold **Provenance + Depth 1–4** into **4 crisp
     single-line bullets** (no ceremony).
   - *Substantial or `--for goal` task*: list **Context & Gold Standard**, **Depth
     1–4**, and active **Altitude / Range** shifts explicitly.
2. **Rewritten Prompt**:
   - One surgical, copy-ready fenced block with zero filler or persona fluff.
   - For `--for goal`, emit the single-line `/goal <objective>` command when the host provides native goal tools (e.g., DSH); otherwise use the multi-line contract directly (or with `/mitosis:work`).
   - *Codebase leverage note (1 line, optional)*: when a recurring operational
     `how-to` had to be spelled out because no local `AGENTS.md` or diagnostic
     dump script exists yet, note the 1-line `AGENTS.md` trail worth saving later.

Input (if omitted, rewrite the user's immediately preceding draft or ask briefly for the raw request):
$ARGUMENTS
