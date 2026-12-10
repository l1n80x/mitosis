# Ambition Axes & Domain Calibration Reference

Operational reference for **Depth**, **Altitude**, and **Range** in `SKILL.md`.

---

## 1. The Three Axes of Ambition (beyond mere Speed)

| Axis | Core Question | Failure Mode to Avoid | High-Leverage Move |
|------|---------------|-----------------------|--------------------|
| **Depth** | *How would a field-leading expert execute this exact task?* | Model adopts "senior" vocabulary while still guessing in prose, drawing Markdown tables, and self-grading | Force industry instruments + **throwaway code probes**, raw primary materials, adversarial assumption checks, specific hard targets, and an executable outside judge |
| **Altitude** | *What is the goal beyond the goal — what happens next?* | Human acts as a manual router feeding point tasks one crash or report at a time | Step up to the durable closed-loop outcome; define thin orthogonal interfaces for parallel sub-threads; backtest on project history |
| **Range** | *What techniques from adjacent disciplines expose blind spots?* | Theatrical persona roleplay (*"Talk like a Wall Street short seller!"*) that warps tone without improving rigor | Replace deliverable nouns with outcome verbs; extract what adjacent specialists *do* (forensic reconciliation, short-seller disconfirmation, compiler diagnostics) |

### Six High-Yield Depth Techniques

1. **Industry-Grade Instruments Over Prose**: Replace hand-estimated Markdown tables with real domain tools — SQL/statistical scripts, constraint/interval solvers, AST parsers, profiler flamegraphs, or `git bisect`.
2. **Throwaway Code Probes**: Instruct the agent to write and execute ephemeral scripts to parse raw logs, test hypotheses, and compute exact invariants rather than reasoning over raw dumps in natural language.
3. **Specific Hard Targets**: Replace vague asks (*"make it faster / cleaner"*) with concrete solvable targets (*"p95 < 50ms at 200 RPS"*, *"0 uncovered cells in the state-event matrix"*).
4. **Adversarially Test Premise Assumptions**: Instruct the agent to try to **falsify** the assumed cause from raw data before building a fix or narrative around it.
5. **Produce New Predictive Signals**: When analyzing incidents, churn, or flakes, ask for the earliest measurable precursor validated on held-out data the analysis has not seen.
6. **Executable Outside Judge**: Never let the same model pass grade its own work. Require an independent falsifier: failing-then-passing reproduction test, compiler/prover/typechecker exit `0`, isolated worktree differential exploit check, headless browser screenshot, or a fresh read-only reviewer subagent.

---

## 2. Depth Calibration by Engineering Domain

Select only the row(s) matching the task:

### A. Feature & API implementation
- **Primary materials**: Working sibling endpoints/commands, live wire schemas (OpenAPI/Protobuf/JSON Schema), DB constraints, local `AGENTS.md`.
- **Unasked expert moves**: Pin failure, cancellation, idempotency, and partial-write rollback before the happy path; parse untrusted inputs into narrow domain types once at trust boundaries (*Parse, Don't Validate*); protect load-bearing protocol contracts.
- **Instruments & methods**: EARS behavioral clauses (*When / While / If-unwanted*), exhaustive multi-condition decision tables, Red-Green-Refactor TDD.
- **Outside judge**: Tests failing for the expected reason before the edit and exiting `0` after + schema/typechecker (`tsc --noEmit`, `mypy`) + headless UI capture for visual changes.

### B. Bug diagnosis & flaky failures
- **Primary materials**: Unedited stack traces, raw crash/diagnostic bundles, failing seed payloads, `git log -S` / `git bisect` diffs, and any working sibling path without the defect.
- **Unasked expert moves**: Separate root-cause isolation from patch design; falsify the suspected cause via throwaway reproduction script before patching; sweep sibling call sites for the same bug class.
- **Instruments & methods**: Hypothesis-driven binary-search fault isolation -> minimal deterministic reproducer, `git bisect run`, race/memory sanitizers (`-race`, ASan, `--repeat`).
- **Outside judge**: Standalone automated reproducer failing on unpatched code and passing `N/N` runs with the fix.

### C. Refactoring & legacy migration
- **Primary materials**: Actual runtime call graphs, dynamic imports/reflection sites, public export surfaces, and target-architecture exemplar module.
- **Unasked expert moves**: Lock undocumented observable quirks with characterization tests first; never mix structural moves with behavioral edits; keep every intermediate checkpoint green.
- **Instruments & methods**: Characterization tests, Parallel Change (*Expand -> Migrate -> Contract*) or incremental strangler migration, AST search (`ast-grep` / compiler references).
- **Outside judge**: Equivalent characterization outputs across old and new paths, zero remaining callers via static check, full suite exit `0`.

### D. Architecture & parallelizable systems
- **Primary materials**: Real read/write access ratios, lifecycle/sleep-wake timelines, state ownership maps, measured payload cardinalities.
- **Unasked expert moves**: Compare >= 2 genuinely distinct boundary cuts (*Design it Twice*); separate abstract mechanism from concrete vendor choice while testing where abstractions leak; carve thin orthogonal adapter interfaces so parallel workers don't collide.
- **Instruments & methods**: Deep-module interface-vs-implementation matrix, Architecture Decision Records (ADRs), runnable minimal prototypes, formal state-space or state-event completeness checks.
- **Outside judge**: Runnable side-by-side prototype comparison under identical failure/load workloads or model-checker/solver invariant proof.

### E. Security & trust boundaries
- **Primary materials**: Entry-point parsers, child-process/SQL/filesystem sinks, credential/proxy boundaries, auth middleware order, raw HTTP/IPC frames.
- **Unasked expert moves**: Compartmentalize contexts combining private data + untrusted input + external egress; test symlinks, env vars, TOCTOU races, and second-order payloads; fail closed.
- **Instruments & methods**: Threat-boundary enumeration (STRIDE / OWASP controls), argv-array process execution (`execFile`/`spawn`), `realpath` prefix confinement, isolated base-vs-patched worktree testing.
- **Outside judge**: Negative exploit test with hostile payloads (`../`, shell metacharacters, forged tokens, cross-tenant IDs) rejected cleanly + zero secret/SAST alerts.

### F. Performance, data & quantitative analysis
- **Primary materials**: Raw profiler traces, CPU/allocation flamegraphs, SQL `EXPLAIN (ANALYZE, BUFFERS)`, raw event tables queried via SQL/Python.
- **Unasked expert moves**: Measure repeatable baseline first; write throwaway statistical/benchmark scripts instead of Markdown estimates; track `p95`/`p99` & allocations; validate findings on held-out slices.
- **Instruments & methods**: Utilization/saturation/error & rate/duration profiling, benchmark harnesses (`hyperfine`, `pytest-benchmark`, `go test -bench -benchmem`), cohort/survival scripts.
- **Outside judge**: Reproducible before/after benchmark delta meeting the specific hard target + semantic output-equivalence check (or held-out prediction score).

---

## 3. Range Reframing Patterns (Noun -> Verb -> Cross-Field Actions)

| Surface Noun | Verb Reframe (*What must actually happen?*) | Recruited Fields -> Concrete Actions (Zero Roleplay) |
|--------------|---------------------------------------------|------------------------------------------------------|
| **"A status report / QBR / architecture doc"** | Getting busy decision-makers to verify cause-and-effect and commit to high-stakes decisions under uncertainty | **Investigative journalist** (trace every claim to raw primary evidence) + **Short seller** (try to disprove the team's favorite narrative from raw numbers) + **Editor** (lead with decisions and explicit trade-offs) |
| **"A monitoring dashboard / operational UI"** | Enabling an operator under stress to spot anomalies, isolate cause, and act in <60s without misclicking | **Aviation human-factors engineer** (hierarchy by abnormality, zero decorative chrome, poka-yoke guards on destructive actions) + **Cartographer** (information density, consistent scale, direct spatial comparison) |
| **"A test suite / autonomous goal gate"** | Catching subtle behavioral regressions, lazy shortcuts, and conservation violations without flake | **Property-testing researcher** (adversarial state sequences + minimal shrinking counterexamples) + **Forensic accountant** (conservation-law reconciliation across every boundary) |
| **"A CLI / SDK / plugin workflow"** | Taking a cold user or agent from zero to a verified working run without hidden state traps | **Compiler engineer** (diagnostics naming exact offending input, line, and fix) + **Safety engineer** (make invalid states unrepresentable by default) |
