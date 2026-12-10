---
name: tracker-setup
description: >-
  Configures repository issue-tracker docs, triage labels, and canonical paths
  for CONTEXT.md, GLOSSARY.md, and ADRs. Use when initializing or updating
  tracker and architecture-doc conventions before /mitosis:triage or
  /mitosis:chart. NOT for switching Mitosis session intensity
  (/mitosis:mitosis) or installing app dependencies.
disable-model-invocation: true
argument-hint: "[tracker | labels | domain]"
---

# Project configuration

Scaffold the per-repo configuration the engineering skills read:

- **Issue tracker**: where issues live (GitHub, GitLab, local markdown, or a described workflow).
- **Triage labels**: strings for the five canonical triage roles.
- **Domain docs**: where `CONTEXT.md` / `GLOSSARY.md` and ADRs live, and the consumer rules for reading them.

Explore, present findings, confirm, then write.

## 1. Explore

- `git remote -v`: GitHub, GitLab (including self-hosted) or none.
- `CLAUDE.md` / `AGENTS.md` at the root, and whether either already has an `## Agent skills` section.
- `CONTEXT.md` / `GLOSSARY.md`, `CONTEXT-MAP.md` / `GLOSSARY-MAP.md`, `docs/adr/`, `src/*/docs/adr/`.
- `docs/agents/`: prior output of this skill.
- `.scratch/`: a local-markdown tracker already in use.
- Whether `mitosis:triage` is available (a `triage` skill folder alongside this one, or in the skill list). This decides whether Section B runs.
- Monorepo signals: `pnpm-workspace.yaml`, `workspaces` in `package.json`, populated `packages/*` with their own `src/`; compare these with actual domain ownership.

## 2. Present and ask

Summarize what exists and what is missing. Ask unresolved independent choices together, with a recommended answer for each. Skip choices already settled by the request or project conventions; Section B is unnecessary without `mitosis:triage`.

**Section A: issue tracker.** `mitosis:chart`, `mitosis:work` and `mitosis:triage` read from and write to it. Propose GitHub or GitLab when the remote points there; otherwise offer:

- **GitHub**: repo Issues via `gh`.
- **GitLab**: repo Issues via [`glab`](https://gitlab.com/gitlab-org/cli).
- **Local markdown**: files under `.scratch/<feature>/` (solo projects, repos without a remote).
- **Other** (Jira, Linear, …): the user describes the workflow in a paragraph, recorded as prose.

The GitHub and GitLab templates carry a "PRs as a request surface" flag, default off; leave it off unless the user raises it. A GitHub or GitLab tracker requires a reachable remote (`gh repo view` / `glab repo view` succeeds inside the workspace); if none is configured, confirm the repository URL with the user before proceeding.

**Section B: triage labels.** One question: keep the default labels? Defaults are the five roles with label equal to name: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. Collect overrides only when the tracker already uses other names (e.g. `bug:triage`), so `mitosis:triage` reuses existing labels.

**Section C: domain docs.** Preserve an existing layout. Without one, propose a single `CONTEXT.md` (or `GLOSSARY.md` when `openwiki/CONTEXT.md` exists) plus `docs/adr/` as a starting convention; offer multiple contexts when domain ownership and language boundaries warrant them. Monorepo structure is a clue, not proof of multiple domain contexts. Include this choice in the drafts before writing.

## 3. Confirm

Show drafts of the `## Agent skills` block and of `docs/agents/issue-tracker.md`, `docs/agents/domain.md` and, when Section B ran, `docs/agents/triage-labels.md`. Let the user edit before writing.

## 4. Write

Edit `CLAUDE.md` if it exists, else `AGENTS.md`; if neither exists, ask which to create. Never create the second file when one exists. Update an existing `## Agent skills` block in place and leave surrounding user text untouched.

```markdown
## Agent skills

### Issue tracker

[one-line summary of where issues are tracked]. See `docs/agents/issue-tracker.md`.

### Triage labels

[one-line summary of the label vocabulary]. See `docs/agents/triage-labels.md`.

### Domain docs

[one-line summary of layout: "single-context" or "multi-context"]. See `docs/agents/domain.md`.
```

Include the `### Triage labels` sub-block and `docs/agents/triage-labels.md` only when Section B ran. When Section B ran on GitHub or GitLab, create any configured triage label that does not yet exist on the remote (`gh label create` / `glab label create`).

Seed templates in this folder:

- [tracker-github.md](./tracker-github.md)
- [tracker-gitlab.md](./tracker-gitlab.md)
- [tracker-local.md](./tracker-local.md)
- [triage-labels.md](./triage-labels.md)
- [domain.md](./domain.md)

For "other" trackers, write `docs/agents/issue-tracker.md` from the user's description.

## 5. Report

Name the files written and the skills that now read them. `docs/agents/*.md` can be edited directly later; rerun this skill only to switch trackers or start over.
