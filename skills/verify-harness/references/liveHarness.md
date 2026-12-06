# Live App Verification Harness

Generate (`create`) or reconcile (`maintain`) a project-local skill
(`<project-skills>/verify-<app>/`) that launches the real application, drives it
through user entry points, captures durable proof, and cleans up safely.

## Part A: Generate a live verification skill (`live create`)

### 1. Inspect five repository facts

Answer from the checkout first; ask only what source and configs cannot reveal:

- **Surface**: identify the primary user-facing surface (web UI, CLI/TUI,
  desktop/Electron app, HTTP/RPC service, or mobile app) and note secondary
  surfaces.
- **Run**: locate the documented local startup command, ports, environment
  variables, migrations, seed data, and auth setup. If the checkout fails to
  build or boot as-is, fix or report that blocker precisely before generating
  the skill; if an unrelated missing static directory or sample config blocks
  startup, redirect it to `/tmp` via env/CLI flags first, creating in-checkout
  scaffolding only when unavoidable and removing it in cleanup.
- **Drive**: prefer existing project harnesses first (Playwright/Cypress helpers,
  PTY/expect wrappers, curl/HTTP fixtures, debug ports), falling back to
  Playwright/CDP for web/Electron, isolated tmux/PTY sessions for CLI/TUI, or
  HTTP clients for services.
- **Observe**: identify concrete proof artifacts (ARIA snapshots, screenshots
  showing app identity, terminal stdout/stderr + exit codes, response bodies,
  read-only DB/file state views).
- **Isolate**: check whether concurrent instances can isolate ports, data
  directories, and browser profiles (`APP_DATA_DIR=/tmp/<app>-verify-$RUN_ID`);
  if not, encode an explicit guard refusing to double-drive a shared user
  session.

### 2. Write `<project-skills>/verify-<app>/SKILL.md`

Include valid YAML frontmatter (`name: verify-<app>` and a third-person
`description` naming the app, surface, and trigger) plus six concrete sections
with zero placeholders:

- **Launch**: exact startup command from an empty disposable data directory
  (including migrations and seed data) and the readiness signal that proves the
  app is usable — not merely listening on a socket while init scripts still run.
  For short-lived CLIs/TUIs, build once and run each drive in an isolated PTY or
  tmux session.
- **Doctor**: a single read-only preflight check confirming process liveness,
  expected build/revision, owned port/data directory, and valid auth.
- **Drive**: concrete commands and stable handles from this repo (ARIA roles and
  accessible names, `data-testid`, route paths, CLI flags) rather than brittle
  pixel coordinates or tab counts.
- **Evidence**: proof standards and artifact output paths. Require exercising
  real user entry points (never internal state setters or test-only backdoors),
  capturing both the action and the resulting state, verifying side effects from
  a second read-only view, and empirically verifying what any `--dry-run` mode
  actually skips (files, network, git refs) rather than trusting the flag name.
- **Cleanup**: teardown steps killing only PIDs/containers/sessions started by
  the run (never `pkill` by process name) and removing scratch fixtures while
  preserving captured proof artifacts.
- **Helpers**: every shipped helper script under `<verify-skill>/scripts/` must
  be executable (`chmod +x`) with exact CLI flags and exit codes shown in
  `SKILL.md`.

### 3. Seed `<project-skills>/verify-<app>/features/`

Create `<project-skills>/verify-<app>/features/README.md` plus `1–5` core
user-facing feature files (`3–5` for multi-surface apps; `1–2` when a focused
CLI or service exposes fewer journeys) following [featureMap.md](featureMap.md). Never weaken
a feature journey when seed data lacks a precondition; record the failure and
document the precondition under `Gotchas`.

### 4. Prove the generated skill live

Execute the generated skill cold once end-to-end: `Launch` -> `Doctor` ->
`Drive` one mapped feature -> capture `Evidence` -> run `Cleanup` (including
after any failed iteration), then verify that proof artifacts still exist at the
documented path. List any setup steps handled by a local/container stand-in that
remain unverified on the production target.

---

## Part B: Maintain a live verification skill (`live maintain`)

Keep `<project-skills>/verify-<app>/` and its `features/*.md` map honest as the
application evolves. Edit only `<project-skills>/verify-<app>/` (never product
source).

### Outcomes

Classify the run as exactly one of:
- **`clean`**: every mapped feature received source and live coverage; no drift
  worth changing.
- **`changed`**: proven documentation, feature-map, or harness corrections landed
  in the verification skill directory.
- **`blocked`**: coverage or a harness fix could not finish safely; name the
  exact blocker.

### Six-step upkeep pass

1. **Locate target**: find `<project-skills>/verify-*/` containing launch/drive
   instructions and `features/`. Ask if multiple exist; stop and point to
   `live create` if none exist.
2. **Index hygiene**: reconcile `features/README.md` against `features/*.md` to
   fix missing, duplicate, or dead links.
3. **Source wave**: inspect each feature file against current source (fanning out
   one read-only subagent per feature when delegation is authorized, or walking
   sequentially) to summarize current user-POV behavior, source entry points,
   cited doc drift, and a live verification recipe. Sweep recent git churn for
   new user-facing surfaces missing from the map (requiring a concrete source
   path).
4. **Reconcile**: merge overlapping recipes into minimal app states and
   spot-check cited drift.
5. **Coordinator-owned live pass**: mandatory even when source looks unchanged.
   Drive every mapped feature live while holding three invariants throughout:
   - *Health-check discipline*: run `Doctor` before first drive, on every fresh
     session, and immediately after any failed or surprising step; reset or
     relaunch when UI state wedges on a healthy process. If `Doctor` fails due
     to skill drift, fix the skill in-scope and retry once before declaring
     `blocked`.
   - *Proof survival*: verify at the filesystem path that captured evidence
     survives every intermediate and final cleanup.
   - *Zero leaked residue*: clean up failed-iteration processes, ports, and
     scratch data before exiting (cleaning residue rather than killing a shared
     instance). Mark a feature `verified-unreachable` only with the attempted
     route and concrete unmet prerequisite (auth, entitlement, OS, external
     service). Re-drive any fixed harness script live before finishing, then run
     final teardown.
6. **Triage & report**: fix `doc drift` (outdated user-POV steps/prerequisites)
   and `harness gaps` (broken selectors/helpers) inside `<verify-skill>/`; report
   `product regressions` (broken app behavior) separately without papering over
   them in the feature map. Keep scratch run notes uncommitted.

---
