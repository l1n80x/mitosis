---
name: ship
description: >-
  Runs final integrated verification, cross-ticket review, and merge/PR handover
  once an effort map's tickets are complete. Use when closing out a completed
  /mitosis:work branch for delivery. NOT for ad-hoc Git commits without an
  effort map (mitosis:git-master) or standalone diff review
  (mitosis:code-review).
argument-hint: "<map> [merge | pr | keep | discard]"
---

# Ship

All tickets are resolved; the destination is claimed. Ship checks the claim
against the branch as a whole, then hands the branch over. Per-ticket gates
already ran in `work`; this stage catches what only the integrated result can
show: interactions between tickets, criteria no single ticket owned, and
drift between the map's decisions and what actually landed.

## 1. Load

Read the map's Destination, Decisions so far, Notes (branch, base, execution
authorization) and every ticket's Resolution. Confirm all in-scope tickets are
resolved and no ticket is still claimed; if either fails, return to
`/mitosis:work`. Resolve the branch and base to commits. Confirm the working
tree is clean or that its changes belong to this effort.

## 2. Verify and review

Pin `<base>...HEAD` and run whole-branch verification and code review in
parallel:

- **Destination verification**: `ship` owns the canonical whole-branch
  `mitosis:task-validator` pass when closing an effort (`/mitosis:work` skips
  end-of-effort validation unless `Notes` request per-ticket runs or the user
  closes work without `ship`). Brief `mitosis:task-validator` with the
  Destination's user stories and acceptance criteria, the base and head commits,
  and the ticket resolutions as claimed evidence. It runs the real flows across
  ticket boundaries, not the per-ticket tests alone. `BLOCKED` or `REJECTED`
  routes gaps, together with the review's blocking findings, back to the map
  (new `implement` tickets for missing behavior, reopened decision tickets when
  a decision does not hold, or `task`/`research` tickets when environment or
  evidence is missing) and returns to `/mitosis:work`. When the effort
  implements an external multi-requirement specification or ships a security
  patch with authorized local execution, pair whole-branch verification as
  needed with `/mitosis:spec-audit` or `/mitosis:patch-validation` and carry
  their machine evidence into the handover summary (keeping `ship`'s
  single-fix-dispatch rule below rather than substituting
  `/mitosis:code-improver --pr`). Reuse an earlier verification verdict after a
  branch change or rebase **only** when `git rev-parse "<verified-sha>^{tree}"`
  equals `git rev-parse "HEAD^{tree}"`, `git merge-base <base> HEAD` still
  equals `<verified-base-sha>`, and `git status --porcelain` is clean — a
  single-commit `git patch-id` check misses earlier rebased commits and upstream
  `<base>` drift, so re-run `mitosis:task-validator` whenever the tree or
  `<base>` moved.
- **Whole-branch review**: run `/mitosis:code-review` on `<base>...HEAD` with
  Spec (the map is the spec), Standards, and Security when any ticket touched a
  trust boundary. Use the most capable model available. Findings on a whole
  branch are usually seams between tickets: name the tickets involved.

For **Suspected (`needs evidence`)** findings, the controller runs the one-line
check or reproduction command first to promote the item to **Blocking** or
dismiss it before dispatching a fix round. Trigger a fix round only for
**Blocking** findings: unmet `Spec` acceptance criteria, confirmed
runtime/contract correctness defects, documented repo-standard hard violations,
newly introduced accidental complexity that degrades code health, or
`Critical`/`High` (and demonstrably exploitable `Medium`) `Security` findings.
When only **`Nit:` (`non-blocking judgement call`)** items remain, record them
in the PR summary (or `## Shipped` section) and advance without a fix round
(see `mitosis:code-review` and
[reviewPushback.md](../code-review/references/reviewPushback.md)).

One fix dispatch: send all **Blocking** findings to a single
`mitosis:implementer` briefed with the review. When `implementer` returns with
contested findings under `Rulings` (backed by concrete test output or
`file:line` caller evidence), adjudicate those `Rulings` before re-reviewing
(demonstrable runtime/test facts and caller contracts overrule static reviewer
hypotheses; documented repo standards govern style; where approaches are
equally valid, accept the implementer's working design). Re-review the fixes
against the original scope (`git diff <base> <head> --`), accounting for fixes
explicitly and passing the controller's adjudicated `Rulings` in the review
brief, and rerun affected checks. Remaining blocking findings are recorded, not
looped: a second round means the map needs a ticket, so create it, noting in
its body that `ship` created it, and return to `/mitosis:work`. When a pass
after such a return still needs a ticket, record the remaining findings as
unfixed and hand over instead.

## 3. Hand over

Present the state: commits since base, verification verdict, review counts by
axis with the worst finding, the rulings made across the effort on the user's
behalf, and — when `repowiki/` exists in the repository — whether `repowiki/`
needs a `/mitosis:repowiki --update` refresh (never run it automatically inside
`ship`). Then the user chooses; do not choose for them:

| Choice | Action |
|---|---|
| `merge` | Merge into base locally, run the base's suite, delete the effort branch; the worktree is removed when `work` created it |
| `pr` | Push and open a PR/MR via the tracker's CLI with a standalone imperative first line (never vague summaries like `"Fix bug"` or `"Address review findings"`) and a self-contained What/Why/Shortcomings body that distills the map's Destination, Decisions so far, key `Rulings`, rejected alternatives, any `mitosis:` ceilings and the review summary directly into the PR body (re-verified after any fix round per [changeDescriptions.md](../git-master/references/changeDescriptions.md) so `git log` and the PR stand alone without `.scratch/` files); keep the worktree |
| `keep` | Leave branch and worktree; record where the effort stopped |
| `discard` | Confirm once, then delete branch and worktree; this is one of the four stop conditions |

Merging and pushing are outward-facing: the choice is the authorization, and
the actions run only within the tracker and remote the map names.

When merging via forge CLI (`gh pr merge`), read back `gh pr view <pr> --json state,mergedAt,baseRefName` before reporting merged — a zero exit code from a merge queue or `--auto` flag (`state != "MERGED"` or `mergedAt == null`) indicates **queued, not yet merged**, and stacked PRs must land against the target base branch rather than a parent feature branch.

## 4. Close the map

Append a `## Shipped` section: outcome, final commits or PR link, verification
verdict, unfixed findings, and rulings the user should know about. Update the
top-level `**Status:** shipped` header line above the first `## ` heading in
`.scratch/<effort>/map.md` (where `hooks/effortMap.js` reads it) in addition to
appending the `## Shipped` section — except leave `**Status:** working` when the
user chose `keep` or when a `merge` command entered a merge queue (`state != "MERGED"`)
and has not yet landed. Superseded or out-of-scope tickets stay as they are;
nothing is deleted.

Offer `/mitosis:skill-craft` session distillation on the effort: what the rulings, review seams and
fix rounds say about the codebase or the way the map was cut.
