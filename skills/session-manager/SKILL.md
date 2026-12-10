---
name: session-manager
description: >-
  Manages isolated parallel terminal workspaces (dedicated Git worktree + tmux
  session) per PR, issue, or feature branch. Use when working on multiple
  branches or agent sessions side-by-side without clobbering the main
  checkout. NOT for standard Git branch/rebase history ops
  (mitosis:git-master) or reviewing PR diffs (mitosis:code-review).
argument-hint: "<review|fix|feature|list|attach|kill|cleanup|status> [args]"
---

# Project Session Manager

Each session is a git worktree under `~/.psm/worktrees/<project>/<type>-<id>` paired with a tmux session `psm:<project>:<type>-<id>`, registered in `~/.psm/sessions.json`. The bundled script does the work; this skill invokes it and interprets its output.

```bash
PSM="${CLAUDE_PLUGIN_ROOT}/skills/session-manager/psm.sh"
bash "$PSM" <command> [args]
```

Requirements: `git` ≥ 2.5, authenticated `gh`, `jq`; `tmux` optional (sessions are created without it, with a warning). On first run the script creates `~/.psm/` with a default `projects.json` and an empty `sessions.json`.

## Commands

| Command | Effect | Example |
|---|---|---|
| `review <ref> [--no-claude] [--no-tmux]` | Fetch the PR head into a worktree, open tmux (unless `--no-tmux`) | `/mitosis:session-manager review app#123` |
| `fix <ref> [--no-claude] [--no-tmux]` | Branch `fix/<n>-<slug>` from the base, open tmux (unless `--no-tmux`) | `/mitosis:session-manager fix app#42` |
| `feature <project> <name> [--no-claude] [--no-tmux]` | Branch `feature/<name>` from the base, open tmux (unless `--no-tmux`) | `/mitosis:session-manager feature app add-webhooks` |
| `list [project]` | Registered sessions with tmux state | `/mitosis:session-manager list` |
| `attach <session>` | Print the `tmux attach` command for a session | `/mitosis:session-manager attach app:pr-123` |
| `kill <session> [--force] [--dry-run]` | Remove the worktree (unless dirty or `ahead > 0` without `--force`), kill tmux, deregister | `/mitosis:session-manager kill app:pr-123` |
| `cleanup [--force] [--dry-run]` | Kill merged-PR or closed-issue sessions; preserve dirty or `ahead > 0` sessions as `salvage` unless `--force` | `/mitosis:session-manager cleanup` |
| `status` | Current session from tmux name or cwd, working-tree cleanliness, ahead/behind counts, and read-only `git merge-tree --write-tree` conflict preview | `/mitosis:session-manager status` |

Reference formats: `app#123` (alias from `~/.psm/projects.json`), `owner/repo#123`, a GitHub PR or issue URL, or `#123` for the current directory's repository. Session IDs are `<project>:pr-<n>`, `<project>:issue-<n>`, `<project>:feat-<name>`.

## Configuration (`~/.psm/projects.json`)

```json
{
  "aliases": {
    "app": { "repo": "your-org/your-repo", "local": "~/Workspace/your-repo", "default_base": "main" }
  },
  "defaults": { "worktree_root": "~/.psm/worktrees" }
}
```

An unaliased `owner/repo` reference is cloned to `~/Workspace/<repo>` when no local checkout exists. `feature` requires an alias.

## Operating notes

- `review`, `fix` and `feature` attempt to send `claude` into the new tmux session unless `--no-claude` or `--no-tmux` is passed (positional `true`/`false` arguments for `no_claude` and `no_tmux` remain supported for backward compatibility). Tell the user a second instance will be attempted; inspect the session before claiming it started successfully. When only a headless worktree or tmux checkout without an agent is wanted, pass `--no-claude` (and `--no-tmux` when tmux is not needed).
- `kill` checks the worktree first and refuses to remove a dirty worktree or a branch with unpublished/unmerged local commits (`ahead > 0` via `git rev-list --left-right --count`) unless `--force` is passed (`--dry-run` previews what `kill` or `cleanup` would do without mutating the worktree, tmux or `sessions.json`). When `cleanup` encounters a merged PR or closed issue whose worktree is dirty or `ahead > 0` without `--force`, it refuses deletion and marks the session `salvage` in `sessions.json` (surfaced in `list` and `status`). Confirm removal unless already authorized, and preserve work or obtain explicit discard authorization before passing `--force`.
- `status` reports working-tree cleanliness, ahead/behind commit counts against the base ref, and runs a non-mutating `git merge-tree --write-tree` conflict preview without touching the index or working tree (falling back gracefully when `git` is older than 2.38). Worktrees stay fully isolated and never symlink shared `node_modules`, `.venv` or build caches across checkouts.
- An existing worktree makes `review` and `feature` exit early with an attach hint; ask whether to attach, recreate (`kill` then create) or stop.
- Without tmux, `attach` is unavailable; `status` can still infer a session from a cwd under the configured worktree root. `list` reads the registry and marks sessions `no-tmux`.
- Session context files for the new instance can be seeded from `templates/pr-review.md`, `templates/issue-fix.md` and `templates/feature.md` (placeholders `{{PR_NUMBER}}`, `{{PR_TITLE}}`, `{{ISSUE_BODY}}`, …) into the worktree when the user wants the review or fix brief in the tree.

| Script error | Meaning |
|---|---|
| `Failed to parse reference` | Not one of the four formats, or alias missing from `projects.json` |
| `Failed to fetch PR/issue` | Wrong number, wrong repository or no `gh` access |
| `Missing required dependencies` | Install `git`, `jq`, `gh` |
| `Session not found in registry` | Session ID typo, or created outside the script; inspect `~/.psm/sessions.json` |
