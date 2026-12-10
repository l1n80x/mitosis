---
name: git-master
description: >-
  Executes surgical Git history workflows: atomic commit splitting,
  interactive rebases, blame/bisect, and conflict repair. Use when untangling
  messy diffs into clean commits, hunting a breaking commit, resolving
  conflicts, or pruning branches. NOT for parallel tmux worktree workspaces
  (mitosis:session-manager).
argument-hint: "[commit | search | rebase | resolve]"
---

# Git operations

Route by the active repository task:

| Situation | Primary workflow | Key contract |
|-----------|------------------|--------------|
| Committing or describing changes | [Coherent commits](#coherent-commits) + [Style and scope](#style-and-scope) | Commit only when requested; never bypass hooks (`--no-verify` / `core.hooksPath`); stage explicit task paths/hunks; write self-contained What/Why/Shortcomings bodies |
| Tracing origin or regressions | [History search](#history-search) | Use `-S`, `-G`, `blame`, or `bisect` before guessing provenance |
| Rebasing or cleaning up branches | [Rebase safety](#rebase-safety) | Never rebase shared branches; protect dirty work; confirm history rewrites and `--force-with-lease` |
| Stopped on merge/rebase conflicts | [Resolving merge conflicts](#resolving-merge-conflicts) | Trace both intents, preserve compatible behavior, verify with project checks, never abort or stage unrelated work unauthorized |

## Coherent commits

Commit when requested. One commit should express one coherent change that can be
understood and reverted on its own. Split independent concerns; keep implementation,
its tests and necessary configuration together when they form the same change.
File count, directory count and new-versus-modified status do not determine commits.
When splitting a dirty worktree into a commit series, keep each intermediate commit
buildable with coherent imports and tests rather than deferring broken state to later commits.

`hooks/preBashGuard.js` blocks `-n` / `--no-verify`, `core.hooksPath` / `include.path`
overrides, and `HUSKY=0` / `LEFTHOOK=0` across `git commit`, `push`, `merge`,
`cherry-pick`, `rebase`, and `am`: fix failing hook checks at the root rather than
bypassing them unless the user explicitly authorizes `MITOSIS_ALLOW_NO_VERIFY=1`.

## Style and scope

Inspect recent relevant commits and project rules for message format and language.
Use `git log --oneline` and `git diff` to understand history and working changes.
Stage explicit paths or hunks belonging to the task, preserving unrelated user work.

Write self-contained commit and PR descriptions (read
[references/changeDescriptions.md](references/changeDescriptions.md) for the
full standard and good/bad examples):

- **First line**: standalone imperative summary of what the change does. Ban vague
  summaries like `"Fix bug"`, `"Update code"` or `"Address review findings"`.
- **Body (What / Why / Shortcomings)**: self-contained explanation of what changed,
  the problem context and why this approach was chosen, plus any known limitations
  or follow-ups. Distill key `Rulings`, rejected alternatives and any `mitosis:`
  ceilings directly into the commit or PR body so `git log` stands alone without
  `.scratch/` files.
- **PR structural summary**: for pull requests, lead with the smallest
  structural sketch that makes the change obvious (pseudocode, runtime call tree,
  UI component tree, shallow file tree, or minimal diff excerpt) alongside
  concrete **Before / After** verification evidence (failing-then-passing test
  output, benchmark delta, or UI screenshot).
- **PR merge risk**: on consequential pull requests, state reversibility
  (`one-way` vs `two-way` door) and blast radius.
- **Post-review sync**: re-verify and update the commit/PR description after review
  fix rounds so it accurately reflects the final landed change.

## History search

| Goal | Command |
|------|---------|
| When was "X" added? | `git log -S "X" --oneline` |
| What commits touched "X"? | `git log -G "X" --oneline` |
| How did function `fn` evolve? | `git log -L :fn:path/to/file` |
| Who wrote line N? | `git blame -L N,N file.py` |
| When did bug start? | `git bisect start && git bisect bad && git bisect good <tag>` |

## Rebase safety

- Shared branches (`main`, `master`, release branches) are never rebased.
- Push rewritten history with `--force-with-lease`, and never pass `--no-verify`
  during `git rebase`, `merge`, or `push` unless explicitly authorized by the user.
- Inspect dirty files before rebasing; preserve them with an agreed backup or stash
  and restore them afterward. History rewriting and force-pushing need confirmation
  unless already authorized. Before deleting local branches, verify merge ancestry
  or squash-merge equivalence rather than assuming `git branch -d` catches every unmerged hunk.
- When a merge or rebase stops on conflicts, follow
  [Resolving merge conflicts](#resolving-merge-conflicts) below.

## Resolving merge conflicts

Check `--ours` / `--theirs` polarity before reading hunks: in `git merge`, `--ours`
(`HEAD`) is the current branch and `--theirs` (`MERGE_HEAD`) is incoming; in
`git rebase`, `--ours` (`HEAD`) is the upstream base being replayed onto and
`--theirs` (`REBASE_HEAD`) is the commit being replayed from your branch.

1. **Inspect the current state.** Identify the merge, cherry-pick or rebase in
   progress (`git status`, `MERGE_HEAD`, `REBASE_HEAD`, `CHERRY_PICK_HEAD`),
   unmerged paths (`git diff --name-only --diff-filter=U`), staged changes and
   unrelated user work before editing.

2. **Trace each side's intent.** Inspect three-way context (`git checkout --conflict=zdiff3 -- <path>`
   when helpful, or `git log --merge -p -- <path>`), relevant commits, surrounding
   code, tests and available PR or issue discussion. Distinguish confirmed
   requirements from assumptions.

3. **Resolve each hunk.** Preserve both intents where compatible. If the merge's
   stated goal settles an incompatibility, explain the trade-off; otherwise ask
   about the blocking choice and continue independent resolutions. Do not invent
   new behavior, pick `--ours`/`--theirs` blindly, or abort the operation
   (`git merge --abort`, `git rebase --abort`) without authorization. Confirm zero
   leftover conflict markers (`git diff --check`).

4. **Verify the combined behavior.** Run relevant project checks and exercise the
   affected call paths, not only the conflicted lines. Fix regressions introduced
   by the resolution; distinguish pre-existing failures and unavailable checks.

5. **Finish within authorization.** Stage only resolved task paths (`git add -- <paths>`),
   not unrelated changes. Complete the merge commit or continue the rebase
   (`GIT_EDITOR=true git rebase --continue` in non-interactive shells) when requested
   or already authorized; otherwise report the resolved state and remaining commands.
   Recheck `git status` for cascading conflicts and preserve existing user work throughout.
