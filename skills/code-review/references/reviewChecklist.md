# Change Set Review Checklist

Read this reference when structuring a multi-file review pass, auditing the eight review dimensions, or deciding whether to request change decomposition.

## 1. Three-Step Navigation Across a Change Set

Manage multi-file diffs in three deliberate stages so fundamental flaws are caught early without leaving blind spots across the change set:

### Step 1: Take a broad view of the change

Read the change description, ticket spec, and overall diff shape first. Does this change make sense at all? If the change goes against the architecture, duplicates an existing subsystem, or modifies a module being retired, report that immediately and explain what alternative path should be taken instead.

### Step 2: Examine the main logical files first

Locate the file or files containing the core logical change (and their accompanying tests) first. Reading the core logic first establishes context for all smaller wiring edits.
- If the change is too large or tangled to identify a coherent core, request that it be split into smaller slices ([changeSplitting.md](../../chart/references/changeSplitting.md)).
- If a fundamental design flaw, spec miss, or unreadable core logic requires rewriting a specific component, report that blocking defect immediately and skip non-blocking `Nit:` or smell enumeration on the lines that will be replaced.

### Step 3: Inspect all remaining files in logical sequence

Never use a defect in one file as an excuse to stop reading the rest of the diff. Still inspect all remaining changed files and independent modules in a logical sequence (often reading tests before implementation to verify the intended behavioral contract) so a single review round surfaces all blocking correctness, contract, and security issues across the change set.

## 2. The Eight Core Review Dimensions

Evaluate every change set against [Code Review Standard](reviewStandard.md):

1. **Design**: Do the interactions of the pieces in this change make sense? Does this belong in this module or in a shared library? Does it integrate cleanly with the rest of the system, and is now the right time to add it?
2. **Functionality**: Does the code do what the author and spec intended, and is that behavior right for both end-users and future caller developers?
   - **Active falsification**: Do not rely on existing happy-path tests alone. Think through edge cases, empty/malformed inputs, and state transitions; construct boundary or counterexample inputs to falsify changed branches.
   - **Rendered UI behavior**: When a change affects user-visible UI or interaction flows, static code reading is rarely sufficient—verify the rendered behavior or require runnable verification.
   - **Concurrency safety**: Scrutinize shared state, async races, lock ordering, and non-atomic file/database operations. Avoid concurrency models where deadlocks or subtle race conditions are easy to introduce and hard to reason about during review.
   - **Live-overlay state parity**: When a UI or cache overlays live polled/pushed state on top of an initial snapshot, require one shared resolution helper across all consumers rather than duplicating precedence rules per component, and verify that every single-item and batch mutation refreshes the live overlay so paused or inter-poll views never freeze on stale state.
   - **Async modal generation guards**: When modals, detail drawers, or reveal actions fetch async data (especially secrets), guard response application against close, unmount, and target-ID switches with a generation or target check, and clear sensitive reactive state on close or unmount.
   - **Queued-job cancellation**: When introducing an async worker or warmup queue, verify every mutation path that invalidates queued preconditions (single edit/disable/delete, batch operations, import/overwrite, parent config/destination/proxy/status changes) cancels stale jobs, and confirm the worker re-checks authoritative state and version invariants right before acting.
   - **Silent error masking**: Flag empty `catch` blocks, swallowed errors, or fallback expressions (such as `.catch(() => [])` or returning `null` on a primary query) that convert genuine storage, network, or authorization failures into valid-looking empty states without context, and log-and-continue paths after failed security or transactional checks—distinguishing broken core paths from intentionally non-critical progressive enhancements that log/metricize degradation.
3. **Structural Simplicity**: Check complexity at every level—lines, functions, classes, and module boundaries.
   - **Comprehension threshold**: "Too complex" means either *"cannot be understood quickly by code readers"* or *"developers are likely to introduce bugs when calling or modifying this code."*
   - **Over-engineering guard**: Reject code made more generic than current requirements demand, or speculative abstractions built for future problems that have not arrived in the physical universe. Solve the concrete problem that exists now.
   - **Reader-load reduction**: Collapse single-caller pass-through wrappers or adapters with no second implementation, and shrink mutable state scope (returns over mutations; locals over fields over module state over globals) so a new reader can trace where a value comes from and what mutates it within seconds.
4. **Tests**: Require unit, integration, or property/end-to-end tests in the same change set (unless handling an [emergency](emergencyReview.md)).
   - **Behavioral sufficiency**: Map changed functions, branches, and error paths to tests; require direct behavioral assertions over tautological checks, mock-only wiring assertions, or weak "does not throw" smoke checks so tests genuinely fail when changed production logic regresses.
   - **Test maintainability**: Tests are maintained code; reject unnecessary complexity or copy-paste bloat inside test suites.
5. **Naming**: A good name is long enough to communicate what the item is or does without being so long or abstract that it obscures the line.
6. **Comments**: Comments should explain **why** (invariants, trade-offs, rejected obvious alternatives), not **what**.
   - If code needs a comment to explain *what* it is doing, simplify the code instead (with narrow exceptions for complex regexes or non-obvious algorithms).
   - Check pre-existing comments and `TODO`s around the diff: remove completed `TODO`s, update stale comments invalidated by the change, and check whether any nearby comment warned against the modification being made.
   - **Workaround apology comments**: Treat long apology comments (`IMPORTANT`, `do not remove`, `fine for now`) on internal code without a verified external platform, vendor, or protocol constraint as signals to reshape the underlying symbol rather than prose to polish.
   - **Scoped lint or type suppressions**: Audit `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, `# type: ignore`, and `#[allow(...)]` directives — look up the suppressed rule and flag correctness or safety suppressions as blocking defects, keeping only style-only/faulty-rule suppressions or proven external constraints.
7. **Style Consistency**: Enforce documented repository standards as hard rules; mark purely personal style suggestions with `Nit:`. Do not mix whole-file reformatting or mass style churn into a functional change—separate formatting into its own commit/slice.
8. **Documentation**: When a change alters how users or developers build, test, configure, interact with, or release code—or deletes/deprecates a feature—verify that READMEs, reference docs, and architecture docs in scope are updated or pruned in tandem.

## 3. Whole-File Context

- **Line-level comprehension**: You may scan generated lockfiles or large data dumps, but read and understand every authored logic block. If core code is too obscure to decipher, flag its lack of clarity as a blocking issue—if the reviewer cannot understand it, future maintainers will mismodify it.
- **Enclosing scope zoom**: Diffs only show a few context lines around each hunk. Read the enclosing function and file: adding 4 lines to a 50-line function may be the tipping point where that function must be decomposed. Prevent compounding complexity caused by "just a few more lines."
- **Positive reinforcement**: When a change cleans up a gnarly invariant, adds sharp test coverage, or resolves a review finding cleanly, note what worked well and why.

## 4. Review Turnaround

Slow or heavyweight review loops degrade team velocity, frustrate authors, and create pressure to merge oversized or sub-par changes:

- **Fast turnarounds**: Respond at the next natural break point (without interrupting deep implementation flow) so multi-round reviews converge rapidly rather than stalling across days.
- **Early split requests**: When a change set is too large or mixes unrelated concerns, immediately instruct the author/controller to split it into smaller stacked slices ([changeSplitting.md](../../chart/references/changeSplitting.md)) or return high-level design/spec feedback first rather than spending hours nitpicking code that will be restructured.

## 5. Conditional Approval

- **LGTM With Comments**: When a change definitely improves system code health and all remaining notes are minor polish, optional suggestions, or non-blocking `Nit:` judgement calls, pass the gate immediately and record the `Nit:` items rather than forcing another full rework-and-re-review round-trip.

## 6. False-Positive Suppression

A clean diff with zero findings is a valid outcome—never manufacture filler findings to justify a review pass. Skip generic pattern-matched tropes unless caller traces or runtime facts in this codebase prove a real defect:

- **Redundant internal guards**: Do not demand duplicate input validation inside private/internal helpers whose callers already validate, or extra `try/catch` blocks where upstream middleware, error boundaries, or caller handlers intentionally own failure recovery.
- **Benign structural idioms**: Do not flag exhaustive `switch` statements, dispatch tables, or test tables merely for line count; self-explanatory HTTP codes, time units, or `0`/`-1` indices as "magic numbers"; `let` variables that are actually reassigned below; `?.` / property reads already narrowed by a preceding guard; fixed small-enum loops as N+1 queries; or intentionally detached `void` fire-and-forget telemetry/logging promises.
- **Out-of-scope conventions**: Do not ask JavaScript files to migrate to TypeScript, demand JSDoc on self-describing private helpers, or flag hardcoded expectations inside test fixtures and examples.
- **Non-security `Math.random()`**: Do not flag `Math.random()` used purely for UI animation jitter, visual variety, or non-security sampling.

**Mandatory security redlines (never suppress)**: Never apply the suppressions above to `Math.random()` (or any non-CSPRNG) in tokens, session/request IDs, nonces, or predictable temp/file paths, and never suppress missing validation or authorization at a trust, network, IPC, `"use server"`, or privilege-elevation boundary.

---
