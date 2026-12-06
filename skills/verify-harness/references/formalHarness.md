# Formal Verification Harness

Generate (`formal create`) or reconcile (`formal maintain`) a project-local skill
that formally checks high-consequence invariants where unit tests rarely reach
bad interleavings or boundary inputs, keeping models locked to source commits.

## Part A: Generate a formal verification skill (`formal create`)

### 1. Target selection

Select from the codebase the strongest promise where a violation causes severe
harm (data loss, split-brain state, double-spend, deadlock, memory/parser
unsafety) and ordinary tests under-cover the state space — not the easiest
function to model.

### 2. Tool matching

Let the verification question pick the lowest-cost sound tool:
- **Branch-guard, decision-table, and single-step `State x Event` completeness**:
  tabular partition solver (`/mitosis:case-check`) to catch missing, conflicting,
  or shadowed cases across orthogonal input axes before writing multi-step
  temporal models.
- **Action ordering, retries, leases, and concurrency races**: model checker over
  a faithful small state model — default to TLA+ (`TLC`) in any language and pair
  every run with `/mitosis:statechart` so invariant violations render as shortest
  plain-English paths and passing models render as statecharts (refer to
  `/mitosis:statechart` by skill name without copying its internal CLI paths into
  generated scripts).
- **Code-level input totality, overflow, or data-structure invariants**: SMT or
  symbolic code verifier (`Kani`, `CBMC`, `CrossHair`, `Z3`) running on the real
  source; when none exists for the language, say so plainly and exercise the real
  code with `/mitosis:property-testing` generators rather than inventing an
  unverified hand translation.
- **Unbounded inductive properties where finite bounds are insufficient**: proof
  assistant (`Lean 4`, audited via `/mitosis:statechart`).

### 3. Seven quality invariants

1. **True to the code**: every modeled variable and atomic step maps `1:1` to an
   openable `file:line` in this repository; one indivisible model step equals one
   indivisible step in the implementation.
2. **Proven able to fail in isolation**: never mutate product source inside the
   live working tree. For source-level verifiers (`Kani`, `CBMC`, `CrossHair`,
   `Z3` harnesses), copy the target to `/tmp` or a disposable `git worktree`,
   inject a realistic fault (drop a guard or reorder a write), confirm the
   verifier fails with a counterexample, and remove the scratch copy. For
   standalone `.tla` or `.lean` models (where editing product source has no
   effect on the model run), copy the model to `/tmp`, weaken the modeled guard
   or split an atomic action to mirror the broken code path, confirm TLC/Lean
   fails as expected, and delete the `/tmp` copy.
3. **Findings stay findings**: if current production code violates the property,
   report the counterexample in code terms without weakening the property/bound
   or editing product code unasked.
4. **Explicit scope and bounds**: state exact model bounds, assumptions, and
   unmodeled subsystems.
5. **Plain-language legibility**: state each invariant, its user harm, and any
   counterexample trace in plain repository terms without requiring the user to
   read raw solver syntax.
6. **Single-command rerun**: pin reproducible tool versions and keep runtime fast
   enough to run on every change touching covered files.
7. **Sync-commit ledger**: record in the generated `SKILL.md` the exact covered
   files/functions and the **sync commit SHA** last confirmed to match the model,
   instructing future agents to advance that SHA only after re-verifying code-to-model fidelity.

---

## Part B: Maintain a formal verification skill (`formal maintain`)

When merges or refactors modify covered code without updating the formal model, a
stale model can keep passing on code that no longer exists. Reconcile the
verification without touching product code unless asked.

### Outcomes

Assign each check one outcome (`updated` + `bug` may co-occur when restoring
model fidelity exposes a real code defect):
- **`in sync`**: no post-sync commit altered modeled behavior, and the check passes.
- **`updated`**: verification updated to match current code, proven able to fail
  on an isolated `/tmp` or disposable-worktree mutant, and passes.
- **`bug`**: faithful model of current code violates the property (report
  counterexample and introducing commit).
- **`blocked`**: toolchain or modeling blocker prevented completion; leave sync
  commit unchanged.

### Six-step reconciliation pass

1. **Locate checks**: find project-local formal verification skills; collect each
   property, covered files/functions, bounds, run command, and recorded sync
   commit (falling back to the last commit touching the verification files if
   unrecorded, and noting that fallback). Stop and point to `formal create` if
   none exist.
2. **Run as-is first**: execute each check before editing anything; record pass
   or fail without judging drift vs bug yet.
3. **Classify every change since sync commit**: diff covered files from sync SHA
   to `HEAD` — tracking renamed/split/moved functions and newly added writers to
   guarded state fields — and classify each hunk against the model (not commit
   messages alone):
   - *No effect*: comments, formatting, or unmodeled paths.
   - *Model drift*: an indivisible step split into two, a branch/guard moved, a
     new writer touches guarded state, or value domains changed -> update model/harness.
   - *Intentional promise change*: code, tests, docs, or commit record explicitly
     redefine the contract -> update property, citing the evidence alongside old
     and new wording.
   - *Suspected broken promise*: behavior changed without evidence of a deliberate
     contract change -> treat resulting failure as a bug candidate.
4. **Update from code before rerunning**: rewrite the model/harness directly from
   current source structure rather than tuning it to make the solver pass; report
   any unavoidable bound reduction explicitly.
5. **Rerun and adjudicate**:
   - *On pass*: prove sensitivity without touching the live product checkout —
     run a red-light mutant in `/tmp` or a disposable `git worktree` (mutating a
     `/tmp` copy of the `.tla`/`.lean` action/guard for standalone models, or an
     isolated source copy for code-level verifiers), confirm the check fails, and
     remove the `/tmp` or worktree scratch artifact.
   - *On fail*: replay every step of the counterexample against the real code. If
     any transition is impossible in production code, fix the modeling error; if
     every step is reachable, report the `bug` with the introducing commit SHA,
     plain-language step trace, one-sentence harm, and a `/tmp` repro script if
     cheap (leaving the repository checkout clean).
6. **Advance sync commit**: update covered paths, bounds, and sync SHA in the
   verification skill (except on `blocked` checks), dry-run the skill
   instructions cold once, and keep verification updates separate from any
   product fix.

---
