# Small Changes and Decomposition Strategies

Read this reference when decomposing an effort into `implement` tickets in `/mitosis:chart` or when splitting an oversized/tangled ticket in `/mitosis:work`.

## 1. Why Small, Self-Contained Slices Win
Small, focused implementation slices (`implement` tickets / CLs):
- **Are reviewed faster and more thoroughly**: Reviewers and verification gates reason accurately about a focused diff without missing subtle defects buried in a 1,000-line change.
- **Introduce fewer bugs and waste less work**: If a design direction or assumption is wrong, catching it on a small slice avoids throwing away days of downstream implementation.
- **Avoid merge conflicts and simplify rollbacks**: Narrow file ownership minimizes parallel worktree collisions and allows clean, isolated reverts if a regression appears.

**Reviewers and controllers have full discretion to reject or split a slice solely because it is too large or mixes unrelated concerns.**

## 2. What Defines a "Small" Slice?
"Small" is defined by **conceptual cohesion** (one self-contained change), not a rigid line-count quota:
1. **Addresses just one thing**: Usually one vertical slice of a feature or one structural step, rather than an entire multi-part subsystem at once.
2. **Includes its related test code**: Logic additions or modifications land in the same slice as the unit/integration tests that verify them.
3. **Leaves the system working (`Don't Break the Build`)**: Every landed ticket must keep the build and test suite green for all callers and downstream tickets.
4. **Never checks in an unused API**: Do not make a slice so small that its contract cannot be evaluated. Any slice introducing a new API, module, or seam must include its tests and **at least one concrete caller or usage test** in the same slice (the only exception is an explicit `expand` ticket in a charted [expand–contract](#e-expandcontract-for-wide-breaking-changes) migration).
5. **Heuristics on size and file spread**: Roughly ~100 lines is a comfortable baseline and ~1,000 lines is almost always too large, but **file spread** matters just as much: a 200-line change inside one module is much easier to verify than a 200-line change scattered across 40 files.

### When Larger Changes Are Acceptable
- **Whole-file or dead-subsystem deletions**: Deleting an obsolete file or directory counts as a single conceptual line of change.
- **Trusted mechanical/automated refactorings**: Wide, deterministic renames or automated AST migrations where reviewers only need to verify the transformation rule and test suite.

## 3. Separate Refactorings and Pre-Existing Tests
Never mix broad structural refactoring with functional feature or bug-fix changes in the same ticket:
- **Separate preceding refactoring tickets**: Moving or renaming files/classes, splitting a large module, or extracting a seam should be charted as its own preceding `implement` ticket before the feature or bug-fix ticket that builds on it. (Tiny local cleanups like renaming a local variable on the direct path of a change may stay inline.)
- **Separate preceding characterization-test tickets**: When modifying pre-existing legacy code that lacks test coverage, chart a preceding ticket that adds characterization tests for the existing behavior *before* the refactoring or feature ticket runs. This proves the refactoring preserved existing behavior.
- **Independent test-framework tickets**: Introducing larger test harnesses or refactoring shared test helpers also belongs in its own slice.

## 4. Five Decomposition Patterns
When charting an effort or splitting an oversized ticket, pick the pattern that keeps each slice self-contained and green:

### A. Vertical Slicing (Tracer Bullets — Default)
Break a feature into end-to-end sub-features or operations that cut through only the layers each operation needs (e.g., implementing `Multiplication` end-to-end across model/service/UI in one ticket, and `Division` in a parallel or subsequent ticket).

### B. Stacking Changes with Explicit Stack Context
Write one small self-contained slice (`01`), and stack the next slice (`02`) directly on top of it via `Blocked by: 01`. When `/mitosis:work` briefs the implementer and reviewer on a stacked slice, it includes 1-line stack context naming the immediate upstream prerequisite and immediate downstream consumer tickets so each slice is understood in context.

### C. Splitting by File Groups or Deployment Boundaries
Separate changes that touch distinct review domains or rollback boundaries:
- Schema / protocol definition + initial caller in one ticket, broader consumer logic in a dependent ticket.
- Core mechanism code in one ticket, production configuration or feature-flag activation in a separate ticket (making rollback a 1-line config revert).

### D. Horizontal Splitting with Stubs / Seams
When layers are large and coupled, define the minimal shared mechanism or interface signature and a small stub or in-memory adapter first so client and service slices can proceed and be tested independently against the seam:
- **Mechanism, not speculative catalog**: Keep seam tickets limited to shared transport or interface mechanisms. Never pre-freeze system-wide route DTOs, error catalogs, or static ratchets across unbuilt vertical features while barring downstream consumer tickets from evolving their contracts; let per-feature contracts grow with the vertical slices that exercise them.
- **Package-cohesive path ownership**: Grant directory/package globs (`pkg/module/**`) whenever a slice may decompose into focused sibling files, reserving exact single-file paths for surgical edits and keeping concurrent tickets' globs (including barrel/index files) strictly disjoint.

### E. Expand–Contract for Wide Breaking Changes
When a wide signature or schema change cannot land green in a single slice:
1. **Expand**: Introduce the new interface/schema alongside the old one (bridging both).
2. **Migrate**: Move call sites in bounded batches sized by blast radius (each batch its own ticket blocked by `Expand`).
3. **Contract**: Delete the old interface and compatibility bridge in a final ticket blocked by all migration batches.
