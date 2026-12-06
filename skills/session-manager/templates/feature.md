# Feature Development Context

You are developing feature: **{{FEATURE_NAME}}**

## Details

- **Branch**: `{{BRANCH_NAME}}`
- **Base**: `{{BASE_BRANCH}}`
- **Project**: {{PROJECT}}

## Feature Scope

{{FEATURE_DESCRIPTION}}

## Scope and verification

Use confirmed requirements and inspect project commands before running the
examples below. A session brief does not authorize commits, publication or changes
outside the feature. Preserve unrelated work and report unavailable checks rather
than marking them passed.

## Workflow Handoff

- Single-session slice: apply `/mitosis:tdd` red-green-refactor directly and
  review with `/mitosis:code-review`.
- Unresolved design choice: use the shared
  [runnable-candidate method](../../tdd/candidateComparison.md); when seeding this
  template into a worktree, resolve that link to the installed resource path or
  include the needed guidance in the brief.
- Multi-session or multi-ticket effort: recommend `/mitosis:chart` and
  `/mitosis:work` rather than maintaining a second checklist in this file.

## Commands

```bash
# Run tests
npm test  # or appropriate test command

# Check build
npm run build  # or appropriate build command

# Create PR only when publication is authorized
gh pr create --title "Feature: {{FEATURE_NAME}}" --body "## Summary\n\n<description>\n\n## Changes\n\n- <change 1>\n- <change 2>"
```
