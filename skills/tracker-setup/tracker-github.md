# Issue tracker: GitHub

Issues and PRDs for this repo live as GitHub issues. Use the `gh` CLI for all operations.

## Conventions

- **Create an issue**: `gh issue create --title "..." --body "..."`. Use a heredoc for multi-line bodies.
- **Read an issue**: `gh issue view <number> --json number,title,body,labels,comments`.
- **List issues**: `gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'` with appropriate `--label` and `--state` filters.
- **Sub-issues**: `gh issue create --parent <parent> ...` or `gh issue edit <parent> --add-sub-issue <child>` (`gh` 2.94+); on older `gh`, `gh api --method POST repos/<owner>/<repo>/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>`. Without sub-issues, put `Part of #<map>` at the top of the child body.
- **Native blocking**: `gh issue create --blocked-by <n>,<n> ...` or `gh issue edit <child> --add-blocked-by <blocker>` (`gh` 2.94+); on older `gh`, `gh api --method POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>` (`<blocker-db-id>` from `gh api repos/<owner>/<repo>/issues/<n> --jq .id`, not `#number` or `node_id`). Count open blockers with `gh api repos/<owner>/<repo>/issues/<n> --jq .issue_dependencies_summary.blocked_by` or filter `blockedBy.nodes` to `select(.state == "OPEN")` (`gh issue view <n> --json blockedBy` includes closed blockers).
- **Comment on an issue**: `gh issue comment <number> --body "..."`
- **Apply / remove labels**: `gh issue edit <number> --add-label "..."` / `--remove-label "..."`
- **Close**: post the explanation first with `gh issue comment <number> --body "..."`, then run `gh issue close <number>` (on an already-closed issue, `gh issue close --comment` silently drops the comment and still exits `0`).

Infer the repo from `git remote -v` — `gh` does this automatically when run inside a clone. In a fork, `gh` can default to the upstream parent: before the first `gh issue create` of a session, verify `gh repo view --json nameWithOwner` matches the user's target repo and confirm if it points elsewhere.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external PRs as feature requests; `/mitosis:triage` reads this flag.)_

When set to `yes`, PRs run through the same labels and states as issues, using the `gh pr` equivalents:

- **Read a PR**: `gh pr view <number>`, then `gh pr view <number> --comments` (off a TTY, `--comments` prints only comments and omits the PR body), and `gh pr diff <number>` for the diff.
- **List external PRs for triage**: `gh api --paginate 'repos/{owner}/{repo}/pulls?state=open' --jq '.[] | select(.author_association | IN("OWNER","MEMBER","COLLABORATOR") | not) | {number, title, author: .user.login, author_association, labels: [.labels[].name]}'`.
- **Comment / label / close**: `gh pr comment`, `gh pr edit --add-label`/`--remove-label`, `gh pr close`.

GitHub shares one number space across issues and PRs, so a bare `#42` may be either — resolve with `gh pr view 42` and fall back to `gh issue view 42`.

## When a skill says "publish to the issue tracker"

Create a GitHub issue.

## When a skill says "fetch the relevant ticket"

Run `gh issue view <number> --json number,title,body,labels,comments`.

## Map operations

Used by `/mitosis:chart`, `/mitosis:work` and `/mitosis:ship`. The **map** is a single issue with **child** issues as tickets.

- **Map**: a single issue labeled `wayfinder:map`, holding the `Destination`, `Decisions so far`, `Notes`, `Not yet specified`, and `Out of scope` sections. `gh issue create --label wayfinder:map`.
- **Child ticket**: an issue linked to the map as a GitHub sub-issue (`gh issue create --parent <map>` or `gh issue edit <map> --add-sub-issue <child>` on `gh` 2.94+; `gh api` on the sub-issues endpoint on older `gh`). Where sub-issues aren't enabled, add the child to a task list in the map body and put `Part of #<map>` at the top of the child body. Labels: `wayfinder:<type>` (`research`/`prototype`/`grilling`/`task`/`implement`). Unblocked `implement` tickets also carry the `ready-for-agent` triage role from `triage-labels.md`. Once claimed, the ticket is assigned to the driving session.
- **Blocking**: GitHub's **native issue dependencies** — the canonical, UI-visible representation. Add an edge with `gh issue create --blocked-by <n>,<n>` or `gh issue edit <child> --add-blocked-by <blocker>` (`gh` 2.94+), or on older `gh` via `gh api --method POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`, where `<blocker-db-id>` is the blocker's numeric **database id** (`gh api repos/<owner>/<repo>/issues/<n> --jq .id`, _not_ the `#number` or `node_id`). GitHub reports `issue_dependencies_summary.blocked_by` (open blockers only — a candidate filter). Where dependencies aren't available, fall back to a `Blocked by: #<n>, #<n>` line at the top of the child body. A ticket is unblocked only when every prerequisite has a recorded usable resolution. Closed out-of-scope or superseded blockers require following replacements or explicitly revising the dependency; closed status alone is insufficient.
- **Frontier query**: list the map's open children (`gh issue list --state open`, scoped to the map's sub-issues / task list), drop any with an open blocker (`issue_dependencies_summary.blocked_by > 0`, or an open issue in the `Blocked by` line) or an assignee; first in map order wins. This is a candidate filter, not sufficient proof of readiness: inspect prerequisite answers and supersession links before claiming, including explicitly named tickets.
- **Claim**: `gh issue edit <n> --add-assignee @me` — after rechecking readiness and ownership. Record the session owner and reread the result; assignment to the same account does not distinguish concurrent sessions. Serialize claims when no atomic ownership mechanism exists.
- **Resolve**: `gh issue comment <n> --body "<answer>"`, then `gh issue close <n>`, then append a gist + link to the map's `Decisions so far`. Implementer briefs and reports stay local under `.scratch/<effort>/`; the resolution comment links the landed commit or change set.
