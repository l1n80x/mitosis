---
name: code-review
description: >-
  Audits code changes across specification compliance, engineering standards,
  and security trust boundaries. Use when reviewing any diff, branch, or module
  for defects before integration. NOT for automated fix loops
  (mitosis:code-improver), bloat/debt pruning (mitosis:mitosis-review), or
  full-spec compliance tracing (mitosis:spec-audit).
argument-hint: "[<target>] [standards|spec|security ...] [report]"
---

# Change review

Three axes, one target. Run the axes the user asked for; without a selection,
run Standards and Spec, and add Security when the change touches a trust
boundary (authentication, secrets, permissions, data access, untrusted input,
external calls, cryptography). Each axis reports separately; none substitutes
for another. A review authorizes neither fixes nor publication.

Delegation: with authorized delegation, run axes as parallel sub-agents from the
same captured target — `mitosis:code-reviewer` for Standards and Spec,
`mitosis:security-auditor` for Security — skipping non-blocking `Standards`
smell enumeration on code that a `Spec` or core-design defect already requires
rewriting. When invoked
inside an automated workflow review wave that withholds `Agent` and offers a
specialist trampoline (`mode: "dispatch"`), return wave-1 dispatch entries for
`mitosis:code-reviewer` (separate `Spec` and `Standards` prompts) and
`mitosis:security-auditor` (`Security` when trust boundaries are touched),
forwarding any sticky `rejected` ledger rulings and user decisions into each
specialist prompt and deduplicating cross-axis `file:line` findings in the
consolidation wave (`mode: "direct"`). Otherwise perform the passes yourself and
say so.

## 1. Pin the target

Review the requested scope; without an explicit base, current uncommitted work is
the target. Inspect `git status --porcelain=v1 -z` and record HEAD. Never
checkout, stash, add, reset or commit to prepare a review.

| Request | Capture |
| --- | --- |
| Branch / PR | resolve base and HEAD to commits, `git diff <merge-base> <head-sha> --` plus the commit list |
| Two commits | `git diff <a> <b> --` between the requested endpoints, no merge-base substitution |
| Staged only | `git diff --cached --`; exclude unstaged and untracked unless requested (works without HEAD) |
| Current WIP | `git diff --cached --` and `git diff --` as distinct layers; `git diff HEAD --` for the combined tracked result |
| New files | `git ls-files --others --exclude-standard -z`, then read in-scope files; respect secret exclusions |
| Branch + WIP | committed comparison plus labeled WIP layers; never add WIP to a commit-only request |

Capture diffs, selected file contents, exclusions and ref identities once,
recording hashes of reviewed files. When axes run as sub-agents, write that
snapshot to a fresh directory under the OS temporary directory (`$TMPDIR`, else
`/tmp`) — the labeled diff layers plus a manifest of ref identities, exclusions
and each reviewed file's path and hash — so every axis reads it instead of
recapturing the target. Recheck hashes before reporting; refresh evidence
changed by concurrent edits.
Declare the target empty only after checking every layer and new files.

## 2. Sources per axis

**Spec.** User requirements, public contracts and runtime correctness. In order:
the spec path, text or confirmed requirements named by the user; issue
references in commit messages (`#123`, `Closes #45`, `!67`) fetched via
`docs/agents/issue-tracker.md` (when missing, recommend the user-only
`/mitosis:tracker-setup`); a PRD, map or spec under `docs/`, `specs/` or `.scratch/`
matching the branch; otherwise ask. With no external spec, report "no external
spec available" for requirement coverage and still check existing public
contracts and demonstrable runtime defects (wrong results, data loss, broken
invariants, races).

**Standards.** Whatever the repo documents (`CODING_STANDARDS.md`,
`CONTRIBUTING.md`, lint configs, or an accepted `design-system/<project>/MASTER.md`
and `pages/<page>.md` for UI changes) plus the smell baseline (Fowler,
*Refactoring* ch. 3): Mysterious Name · Duplicated Code · Feature Envy · Data
Clumps · Primitive Obsession · Repeated Switches · Shotgun Surgery · Divergent
Change · Speculative Generality · Message Chains · Middle Man · Refused Bequest.
A documented repo standard overrides the baseline; unaccepted aesthetic or
database suggestions and each smell are labelled judgement calls, never hard
violations. Prefix non-blocking polish or smell judgement calls (that do not
break a contract or documented repo standard) with `Nit:`; a change set passes
once it definitely improves overall system code health and satisfies the spec.
Read [references/emergencyReview.md](references/emergencyReview.md) only for
declared P0 outages, and [references/reviewPushback.md](references/reviewPushback.md)
for contested-finding `Rulings` and pushback resolution.

### Code-Health Standard & Authority Hierarchy

Balance unchecked degradation against perfectionist paralysis: approve once a
change set definitely improves overall system code health and satisfies the
spec, even if imperfect (never approve net degradation; pass with `Nit:` notes
when only minor polish remains). Adjudicate disagreements in strict order:
1. **Empirical evidence**: runtime/test results, reproducible counterexamples,
   benchmarks, and verified caller contracts overrule opinions.
2. **Documented style standards**: repo docs, enforced linters/formatters, and
   accepted `design-system/<project>/MASTER.md` govern style; uncodified style
   follows local code or the author's choice.
3. **Engineering design principles**: weigh domain fit, locality, interface
   depth, and maintenance cost; accept the author's working design when
   alternatives are equally valid.
4. **Local consistency**: follow surrounding conventions unless they worsen code
   health.

Resolve multi-round disputes via technical consensus against `Rulings`, explicit
controller rulings on tickets, user escalation on product/security trade-offs,
and **representation/boundary convergence** (replacing oscillating parser,
sanitizer, or state-machine special-case branches with a closed contract).

### Three-Step Navigation & Eight Review Dimensions

1. **Broad view**: read the change description, spec and diff shape first; step
   outside the change's chosen frame to see whether an **`Explosive insight:`**
   reshapes the problem or solution as a whole, and flag architecture conflicts,
   retired-module edits or subsystem duplication immediately with the
   alternative path.
2. **Core logic & tests**: inspect primary logical files and tests next; request
   decomposition via [changeSplitting.md](../chart/references/changeSplitting.md)
   when tangled, and report rewrite-level flaws immediately at the
   representation or contract level, not as another local patch, without
   nitpicking lines slated for replacement.
3. **All remaining files**: inspect every remaining file in logical sequence and
   zoom out to enclosing functions/files to prevent compounding bloat, so one
   round surfaces every blocking issue.

Check all eight dimensions, reading the code and its callers, not the diff alone:
- **Design**: module ownership, boundary placement, and integration fit.
- **Functionality**: active falsification beyond happy-path tests; rendered UI
  verification; concurrency/locking/atomicity; **live-overlay state parity**
  across single and batch mutations; **async modal/drawer generation guards**
  and secret clearing on close/unmount; **queued-job cancellation** and
  pre-action state/version re-checks; and **silent error masking** (empty
  `catch`, `.catch(() => [])`, or log-and-continue after failed security or
  transactional checks).
- **Structural Simplicity**: solve current requirements without speculative
  generality, single-caller pass-through wrappers, or wide mutable state.
- **Tests**: direct behavioral assertions over tautological, mock-only wiring or
  "does not throw" smoke checks, kept maintainable.
- **Naming**: clear role-communicating identifiers without line-obscuring bloat.
- **Comments**: explain *why* over *what*; prune stale comments/completed
  `TODO`s, treat internal workaround apology comments as refactoring signals,
  and flag correctness/safety-suppressing lint or type ignore directives.
- **Style Consistency**: enforce documented rules; separate mass reformatting.
- **Documentation**: keep in-scope READMEs, references, and architecture docs
  synced with behavioral or workflow changes.

### False-Positive Suppression & Security Redlines

Zero findings on a clean diff is valid — never manufacture filler:
- **Caller-guaranteed preconditions**: do not ask private helpers to re-validate
  inputs or re-wrap errors already owned by callers or upstream boundaries.
- **Sound local idioms**: do not flag clear, type- and logic-sound language
  constructs or test tables merely to satisfy generic style tropes (line count,
  "magic number") when no
  behavioral defect, readability hazard, or documented repo rule is violated.
- **Out-of-scope conventions & non-security randomness**: do not demand JS-to-TS
  migration, JSDoc on clear private helpers, changes to test-fixture literals,
  or flag `Math.random()` used purely for UI visual variety or non-security
  sampling.
- **Mandatory security redlines**: never suppress non-CSPRNG (`Math.random()`)
  in tokens, IDs, nonces, or temp/file paths, or missing validation/authz at any
  trust, network, IPC, `"use server"`, or privilege boundary.
Tooling results are evidence, not a substitute for reading; a configured rule is
not proof it ran on this change. Verify cited external APIs, grammar or AST node
names, and toolchain flags against pinned local dependencies or a direct runtime
check rather than relying on memory. A remedy is a hypothesis: recommend it only
when the domain relationship and affected callers support it.

Verify suspected defects against actual inputs, types and control flow. Run
available static checks and tests within the task's authorization; existing
tests settle only what they assert. Settle each changed branch at the lowest
verification rung that decides it (`file:line` -> unreachable trace -> executed
real code probe in `/tmp` -> live app repro against isolated `/tmp` state when
authorized): branches settled by the call chain and existing tests close at
`file:line`, while `/tmp` probes are reserved for stateful, parsing/encoding,
numeric, or ordering edges that reading and existing tests leave open. Isolate
the core safety fact a risky diff depends on, check beyond symbol grep (pinned
dependency source, microtask/unmount teardown ordering, wire/DB schema
compatibility, feature flags), and state the rung reached or mark unproven
assumptions explicitly.

**Security.** Trace attacker-controlled input from entry to sink across the
changed boundaries and reachable callers, establishing the access and state
needed to reach each weakness: authentication, sessions and access control
scoped to the caller (object and tenant ownership); SQL, NoSQL, command,
template and path injection, SSRF, unsafe deserialization and output encoding;
secrets in source, configuration, logs or CI and weak or misused cryptography;
insecure configuration, container, dependency and CI/CD defaults, with CVEs from
the project's read-only audit tool (`npm audit`, `pip-audit`, `cargo audit`,
`trivy`) treated as leads until correlated with a reachable path; and error
handling or logging that exposes internals or hides security events. Diagnose
ad-hoc flat-text lexing, denylists or escape heuristics across nested encodings
as a representation flaw (typed construction, structural decode-check-reencode,
or fail-closed whole-value rejection) rather than coaching special-case
branches. Removed or loosened protection is a lead: read blame for deleted security code where history exists. Read
[security/methodology.md](security/methodology.md) for baseline context, blast
radius and history tracing; [security/adversarial.md](security/adversarial.md)
when a boundary changes and a concrete attack sequence must be modelled;
[security/patterns.md](security/patterns.md) for regression shapes; and [security/boundaryTraps.md](security/boundaryTraps.md) for recurring parser, encoding, Unicode, redaction, confinement, SSRF, mass-assignment, and exhaustion traps. When the
change introduces or modifies API choice points, configuration defaults or
cryptographic ergonomics, evaluate them with
[`mitosis:sharp-edges`](../sharp-edges/SKILL.md). Review-only:
no live exploitation, credential rotation or publication by implication. For an
exposed secret, report location and affected use and recommend rotation.

## 3. Briefs

Each pass or sub-agent receives the captured target (the snapshot directory when
delegated) and only its own sources.
Never include the author's or implementer's completion summary in an initial
review brief; on re-review rounds (`Round >= 2`), include the round number, a 1-line summary
of prior-round blocking findings, and the controller's adjudicated `Rulings`
(from the ticket record, backed by caller/test evidence) alongside the pinned
target and original scope so stateless reviewers spot recurring module-level
counterexamples without re-flagging overruled hypotheses:

- **Standards brief:** target, standards list, smell baseline with its
  judgement-call qualification. Report each documented-standard violation with
  file and rule, and each smell with the hunk quoted, hard violations separated
  from judgement calls (prefix non-blocking polish or smell judgement calls with
  `Nit:`).
- **Spec brief:** target and the spec (or existing public contracts when no
  external spec exists). Report requirements missing or partial, behaviour not
  asked for, requirements that look implemented but wrong (quoting the spec
  line), and demonstrable runtime correctness defects.
- **Security brief:** target, trust boundaries, exclusions, baseline revision.
  Report per finding: `file:line`, changed behaviour, attack scenario, impact,
  evidence and confidence, remediation. Severity: **Critical** exploitable with
  severe impact · **High** serious under specific conditions · **Medium** limited
  impact or difficult exploitation · **Low** best-practice gap.

## 4. Aggregate

Present verified findings under `## Standards`, `## Spec` and `## Security`
without merging or reranking across axes. Check each against the captured
source, the cited rule, requirement or scenario; drop unsupported findings,
label remaining uncertainty, and when `Spec` and `Security` demand incompatible
behavior on the same input boundary, flag the zero-sum contract conflict
explicitly as a **Blocking** boundary/representation issue. Rank findings by
consequence, give each its `file:line`, triggering scenario, what fails,
consequence and correction direction, and classify each as one of:

1. **Blocking** (`confirmed defect`, `spec/contract miss`, `documented-standard hard violation`, `newly introduced accidental complexity degrading code health`, or `Critical`/`High` security finding — plus `Medium` security findings when concrete exploitation is demonstrated on a changed boundary).
2. **Suspected (`needs evidence`)**: a plausible defect or Medium/Low security gap whose trigger depends on unverified runtime state; state the exact one-line check or reproduction command needed for the controller to confirm or dismiss it before re-dispatching.
3. **`Nit:` (`non-blocking judgement call`)**: minor polish, clarity suggestions, Low best-practice notes, or Fowler smell judgement calls that do not break a contract or documented standard.

**`Explosive insight:`.** Beyond auditing within the change's chosen approach,
surface any earned **`Explosive insight:`** — a non-obvious realization whose
shift in perspective yields an outsized gain in how the problem is understood or
solved. Leave it at `0` unless that leverage is real and verified against the
codebase (or a `/tmp` probe). Pair it with **Blocking** when the current
approach violates a contract or degrades code health (omitting local `Nit:`s on
code it supersedes); otherwise surface it standalone without blocking approval.

When invoked inside an automated `REVIEW_SCHEMA` improvement loop, map `Blocking`/gate-tampering -> `critical`, `Security High`/confirmed `Suspected` -> `major`, non-blocking test/edge gaps -> `minor`, and unconfirmed `Suspected`, `Nit:`, `Security Low`, or standalone non-blocking `Explosive insight:` (prefixed `[Explosive insight]` in `title`) -> `info` (see `mitosis:code-reviewer` and `mitosis:security-auditor`).

End with each axis's finding count, worst issue and coverage gaps. Recommend
resolving supported Critical and High security findings before merge; merging
remains separately authorized.

With `report`, save the review as Markdown at a non-overwriting project path
following [security/reporting.md](security/reporting.md); for read-only requests
or unavailable storage, return it in chat and say nothing was saved.

Fixing: when fixes are authorized, apply them, rerun affected checks and
re-review the fixes against the original scope; for an autonomous multi-round
review-and-fix loop over a branch before opening or updating a PR, use
`/mitosis:code-improver --pr`. When reviewing an unfamiliar multi-hop codebase whose
cross-function assumptions are not yet mapped, build a dossier first with
`/mitosis:audit-map`; for multi-requirement alignment against an
external specification, RFC, or whitepaper across whole modules, use
`/mitosis:spec-audit`; and when an existing security patch needs
differential baseline-versus-patched execution proof in isolated worktrees, use
`/mitosis:patch-validation`. Failing behavior whose root cause is not yet
explained goes to `mitosis:diagnosing-bugs`; deeper over-engineering and ceiling
ledger audits go to `mitosis:mitosis-review`.
