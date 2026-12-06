# External Pull Requests

Workflow for contributing strictly additive improvements to a third-party skill
repository. Every step from forking to pull request submission requires explicit user
sign-off.

## 1. User authorization gate

Never fork a repository, push a branch, or open an external pull request as a side
effect of a review. Obtain explicit user authorization confirming the target repository,
the proposed additive changes, and permission to submit the PR before taking any
mutating Git or GitHub action.

## 2. Fork workflow

1. **Fork repository**: run `gh repo fork <owner>/<repo>` after user approval.
2. **Isolate workspace**: clone the fork into `/tmp/<isolated-dir>` and read all
   existing repository documentation first to understand the author's design intent.
3. **Branch cleanly**: create a dedicated feature branch off the default branch and
   apply only strictly additive improvements.
4. **Verify before submission**: run read-only static checks (`review_skill.py`,
   `quick_validate.py`) and complete the six-item Respect Check below before opening
   the pull request.

## 3. Strictly additive invariant

**Never** delete existing files, remove functionality, rename components, or change the
skill's primary language. Preserve every existing behavior and author design choice.

## 4. Six-item respect check

Before opening any external PR, verify every item:

- [ ] No files deleted?
- [ ] No functionality removed?
- [ ] Original language preserved?
- [ ] Author's design decisions respected?
- [ ] All changes are strictly additive?
- [ ] PR clearly explains the *"why"* citing official docs without judgmental tone?

## 5. Pull request format

- **Title convention**: `refactor: Align skill with Claude Code best practices` (or
  specific `feat:` / `docs:` / `fix:` scope).
- **Required body sections**:
  - **Summary**: 2–3 constructive sentences linking official best practices.
  - **What This PR Does**: concise list of additive improvements.
  - **What This PR Does NOT Change**: mandatory respect section listing preserved
    behavior.
  - **Detailed Changes**: `Before` / `After` / `Rationale` citing docs without
    judgmental language.
  - **Files Changed**: table summarizing added or updated files.
  - **Test Plan**: actionable verification checkboxes.
