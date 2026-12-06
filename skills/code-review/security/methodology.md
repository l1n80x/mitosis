# Security review methodology

## Pre-Analysis: Baseline Context Building

Pin committed refs to IDs and record included staged, unstaged and specified
untracked layers. For a repository without HEAD/history or supplied before/after
directories, identify the snapshots and comparison command, then analyze source
with history marked unavailable.

```bash
# Inspect a committed baseline without checking it out
git rev-parse --verify '<base>^{commit}'
git rev-parse --verify '<head>^{commit}'
git ls-tree -r --name-only <base>
git show <base>:path/to/file
git show <head>:path/to/file
git diff <base> <head> -- path/to/file
git blame <base> -- path/to/file
```

Substitute confirmed refs and quote paths as required. Runtime checks needing a
separate checkout require authorization and isolation; keep static evidence and
executed results distinct.

Use applicable requirements and recorded decisions for intended behavior, and
baseline source/tests for prior behavior. The baseline itself may contain defects.
Capture the invariants, privilege levels, validation locations, state flows,
external assumptions and reachable call paths relevant to the changed behavior.
Deepen this context when a finding depends on another component.

Record this context with the pinned versions and scope it was built from, so
later findings can cite it. A separately installed context-building tool may
speed this up within the user's authorization and read-only constraints; the
review does not depend on one.

## Intake and triage

```bash
# Committed target
git diff <base>..<head> --stat
git log <base>..<head> --oneline
git diff <base> <head> --name-status

# PR metadata
gh pr view <number> --json files,additions,deletions

# Additional layers only when included in the requested target
git diff --cached --name-status
git diff --name-status
git ls-files --others --exclude-standard
```

Read selected staged files with `git show :path/to/file`, working versions from
the filesystem, and requested untracked files directly. An untracked inventory
is not permission to read unrelated private files. `git diff <base>` includes
tracked working changes, not untracked files. Account for renames, deletions and
exclusions. If the target changes during review, report the snapshot discrepancy
rather than silently mixing versions.

Prioritize each change by the boundary question it raises and its exposure.
Maintain coverage by changed flow: entry points, checked callers/dependencies,
remaining questions and reasons any part is unexamined. Account for test, UI,
log and comment changes through their configuration or operational effects.

## Changed-code analysis

Read both versions and trace each meaningful diff region. For refactors, check
behavioral equivalence across the affected flow:

```text
BEFORE / AFTER: relevant code and locations
CHANGE: behavioral effect
SECURITY QUESTION: invariant or boundary possibly affected
EVIDENCE: observed facts, history and unresolved assumptions
```

Use history to understand removed protection or a possible reintroduced bug:

```bash
git log -S 'removed_code' --all --oneline
git blame <baseline> -- path/to/file
git log -S 'added_code' --all -p
```

A security-related message, recent removal or re-added pattern is a reason to
investigate. Confirm that the original failure conditions and reachable attack
path still apply; neither age nor a commit keyword determines severity.

Ask what the removed code prevented, whether validation moved elsewhere, which
new surface is reachable and whether a check can be bypassed. Construct a scenario
with attacker access, required state, entry point, the changed behavior and its
consequence. Follow invalidated assumptions through callers rather than confining
the review to diff lines.

## Test evidence

Locate tests using project conventions and search affected functions, interfaces
and behaviors. Read assertions and fixtures to verify that tests reach the actual
changed flow, including relevant rejection and boundary cases. A name match is
only a search lead. Run authorized, safe checks and retain relevant output.

Distinguish inspected tests, executed results and measured coverage. Record each
verification gap with the scenario it leaves untested and deepen inspection where
it affects the security claim. Missing tests alone do not establish a vulnerability.

## Blast radius and deep context

Search references and use available symbol/call tools to locate affected callers.
Text matches can miss dynamic dispatch or include comments; validate reachability.
Trace as far as needed to answer the security question, across modules and
external interfaces rather than stopping at a numerical caller/dependency limit.

For a security-relevant flow, establish:

- Entry conditions, authentication, permissions and modifiers.
- State reads/writes, returns and externally visible effects.
- Internal calls and the invariants each assumes.
- External calls, trust assumptions, callbacks and reentrancy possibilities.
- Configuration and deployment conditions needed for exposure.
- Which callers/resources share the consequence, and which are protected elsewhere.

Isolate **the single safety fact** a risky-looking change relies on (for example,
*"this eviction path only drops entries whose lease has already expired"*) and
push that fact as far down the **five-level certainty ladder** as authorization
allows — stating explicitly where verification stopped or marking it `unproven`:
1. Asserted in prose (worthless alone).
2. Cited at an exact `file:line` or pinned dependency source.
3. Walked step-by-step showing the bad state is unreachable.
4. Executed via a real script/test calling the shipped function or library.
5. Reproduced end-to-end in the running application.

Look deliberately **where symbol grep stops**: pinned third-party library source
and local patches, microtask/unmount/teardown ordering across UI/async lifecycles,
wire JSON/protobuf/DB column compatibility across services or rolling deploys,
feature flags, and consumers multiple hops downstream.

Deepen inspection according to exposure and unresolved assumptions. Revisit the
reason for the change, prior protection and architectural context to locate the
root cause. Check related instances when validation or access-control patterns
are shared. Record exact paths left unresolved by inaccessible dependencies,
time or scope, and qualify the conclusion accordingly.

## Static analyzer coverage

When using Semgrep, CodeQL or native taint analyzers to assist review, never treat
`0 findings` as clean coverage without auditing silent exclusions and model limits:

- **Semgrep size and default ignores:** Semgrep silently skips files above `--max-target-bytes`
  (`1,000,000` bytes by default) without adding a `paths.skipped` entry or error; pass an
  explicit byte cap (`--max-target-bytes 20000000` or `0`) and report oversized files as a
  coverage gap. When the repository has no root `.semgrepignore`, note that Semgrep's built-in
  defaults skipped `dist/`, `build/`, vendored, minified and test paths.
- **CodeQL build extraction:** On compiled languages, `autobuild` and `manual` databases capture
  only compiled targets, omitting unbuilt files and inactive `#ifdef` or `cfg` branches; `none`
  reaches unbuilt files with weaker dataflow. Suspect incomplete extraction rather than clean code
  when finding counts are unexpectedly zero.
- **Startup hooks and taint sanitizers:** Inspect analyzer startup before running version probes
  or builds because autoloaders, plugins and compiler hooks can execute target code. Verify every
  sanitizer against the exact threat and value on all paths: HTML escaping never sanitizes SQL or
  shell commands, and a boolean check is not an unconditional sanitizer.

Use [adversarial.md](adversarial.md) for attacker scenarios,
[patterns.md](patterns.md) for domain leads and [reporting.md](reporting.md) for
evidence and coverage fields.

---
