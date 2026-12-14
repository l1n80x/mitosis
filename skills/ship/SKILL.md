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

Verify the completed effort against `<base>...HEAD` as a whole, then hand the
branch over.

## 1. Load

Read the map's Destination, Decisions so far, Notes (branch, base, execution
authorization) and every ticket's Resolution. Confirm all in-scope tickets are
resolved and no ticket is still claimed; if either fails, return to
`/mitosis:work`. Resolve the branch and base to commits. Confirm the working
tree is clean or that its changes belong to this effort.

## 2. Verify and review

Pin `<base>...HEAD` and run whole-branch verification and code review in
parallel:

- **Destination verification**: brief `mitosis:task-validator` with the
  Destination's user stories and acceptance criteria, the base and head commits,
  and the ticket resolutions as claimed evidence so it runs real flows across
  ticket boundaries rather than per-ticket tests alone. `BLOCKED` or `REJECTED`
  routes gaps, together with the review's blocking findings, back to the map
  (new `implement` tickets for missing behavior, reopened decision tickets when
  a decision does not hold, or `task`/`research` tickets when environment or
  evidence is missing) and returns to `/mitosis:work`. Pair verification as
  needed with `/mitosis:spec-audit` (external multi-requirement specs) or
  `/mitosis:patch-validation` (security patches with authorized local
  execution) and carry their machine evidence into the handover summary without
  substituting `/mitosis:code-improver --pr`. Reuse an earlier verdict after a
  branch change or rebase **only** when `git rev-parse "<verified-sha>^{tree}"`
  equals `git rev-parse "HEAD^{tree}"`, `git merge-base <base> HEAD` still
  equals `<verified-base-sha>`, and `git status --porcelain` is clean; re-run
  `mitosis:task-validator` whenever the tree or `<base>` moved.
- **Whole-branch review**: run `/mitosis:code-review` on `<base>...HEAD` with
  Spec (the map is the spec), Standards, and Security when any ticket touched a
  trust boundary. Use the most capable model available and name the tickets
  involved at cross-ticket seams.

Run the one-line check on any **Suspected** finding to promote it to
**Blocking** or dismiss it (see `mitosis:code-review` and
[reviewPushback.md](../code-review/references/reviewPushback.md)). When only
`Nit:` items remain, record them in the PR summary (or `## Shipped`) and
advance. Otherwise send all **Blocking** findings to a single
`mitosis:implementer` briefed with the review, adjudicate any contested
`Rulings` per [reviewPushback.md](../code-review/references/reviewPushback.md),
re-review against `<base>...HEAD` (`git diff <base> <head> --`) with
adjudicated `Rulings` attached, and rerun affected checks. Do not loop a second
fix round: create a ticket marked created by `ship` and return to
`/mitosis:work`; on a pass after returning from `work`, record any remaining
blocking findings as unfixed and hand over.

## 3. Hand over

Present the state: commits since base, verification verdict, review counts by
axis with the worst finding, the rulings made across the effort on the user's
behalf, and — when `repowiki/` exists in the repository — whether `repowiki/`
needs a `/mitosis:repowiki --update` refresh (never run it automatically inside
`ship`). Then the user chooses; do not choose for them:

| Choice | Action |
|---|---|
| `merge` | Merge into base locally, run the base's suite, delete the effort branch; the worktree is removed when `work` created it |
| `pr` | Push and open a PR/MR via the tracker's CLI with a standalone imperative title and self-contained What/Why/Shortcomings body distilling Destination, Decisions so far, key `Rulings`, `mitosis:` ceilings and review summary (re-verified after any fix round per [changeDescriptions.md](../git-master/references/changeDescriptions.md) so the PR stands alone without `.scratch/`); keep the worktree |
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
