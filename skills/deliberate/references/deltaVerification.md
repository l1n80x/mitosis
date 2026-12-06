# Clean-Room Delta Verification

Guiding principles for verifying revised multi-agent deliverables after finding
reconciliation, grounding technical claims in pinned local evidence, containing
cross-boundary blast radius, and maintaining epistemic and write isolation.

## 1. Independent Post-Reconciliation Verification

Reconciling review findings frequently introduces a second wave of defects:
patched signatures drift from upstream types, tightened checks break external
tests, or a local fix contradicts another part of the same deliverable. Treat
a patcher's "all findings fixed" report as a claim to verify, not proof of
closure.

When a high-stakes code change, architectural decision, or specification has
been revised to address review findings, dispatch one fresh uncontaminated
verifier with only the revised deliverable, the finding ledger, and primary
repository sources (never draft scratchpads or the patcher's self-assessment):

- **Closure verification**: confirm each previously open finding is genuinely
  resolved at its revised location, reopening items that were only partially
  applied or contradicted elsewhere.
- **Regression hunt**: check newly added or edited snippets, signatures, flags,
  and invariants for defects introduced by the revision itself.
- **Cross-section consistency**: confirm summary tables, constants, contracts,
  and prose still agree after edits.
- **Clear pass/fail outcome**: accept closure only when no blocking regressions
  or reopened findings remain; otherwise return concrete counterexamples and
  precise locations for targeted follow-up before re-verifying.

## 2. Grounding Claims in Pinned Local Evidence

Model memory routinely hallucinates library method names, exported symbols,
compiler flags, and parser AST node labels. Do not treat remembered external
APIs or grammar rules as valid evidence in proposals, reviews, or fixes.

Follow this evidence hierarchy:
`direct local runtime or parser probe > pinned local dependency source (vendor, lockfile cache, node_modules) > live repository code > official docs > memory`.

- For **parser or grammar rules**, inspect the pinned grammar/AST definitions
  or run a minimal local parse check on representative edge syntax rather than
  guessing node names.
- For **dependency APIs**, inspect the exact version pinned in the workspace
  manifest/lockfile and check its local definitions or compile against it.
- For **build and test commands**, verify flag combinations (such as race
  detectors, build tags, or package filters) against the live toolchain before
  embedding them in acceptance checks.

## 3. Out-of-Scope Blast Radius

When work is partitioned across module or unit owners, tightening a contract can
break callers or tests outside the edited scope, while silent unowned edits
violate ownership boundaries:

- **Search outside the edited scope first**: before finalizing any change to a
  schema, route, event payload, selector, or exported signature, grep unowned
  callers and tests for affected symbols and legacy fixtures. Account for
  compatibility shims or coordinated migrations explicitly.
- **Never edit unowned surfaces silently**: keep edits inside the authorized
  scope of the active unit.

## 4. Explicit Upstream Amendments

If a downstream unit proves an upstream module lacks a minimal required seam
(such as an exported hook, option, or error sentinel), document an explicit
upstream amendment naming the target file, owning unit, minimal additive diff,
and whether it is required or optional. Never label load-bearing runtime wiring
or CI ratchet prerequisites as optional.

## 5. Epistemic Disk Isolation

For multi-author or multi-reviewer rounds where independence matters, enforce
isolation through separate artifact paths rather than relying on prompt
instructions alone:

- Place concurrent blind drafts in separate scratch paths so authors never see
  sibling drafts.
- Place independent review reports in separate review paths so reviewers read
  only the target deliverable and primary source, never author drafts or
  sibling reviews.

## 6. Mechanical Manifest Parity

When a campaign maintains structured metadata across multiple artifacts (such as
frontmatter, dependency graphs, ownership maps, or release manifests), verify
structural invariants with a deterministic check rather than manual inspection:

- Confirm the dependency graph is acyclic.
- Confirm concurrently scheduled units own disjoint write scopes.
- Confirm per-artifact metadata matches the master manifest without drift.
- Confirm no machine-local absolute home paths leaked into portable artifacts.

## 7. Single-Writer Resume Ownership

When an interrupted or paused mutating worker is resumed (for example via
`SendMessage`), preserve single-writer ownership over its target files. Never
launch a second overlapping replacement worker for the same files until the
resumed worker's state is confirmed or it has been explicitly stopped.
