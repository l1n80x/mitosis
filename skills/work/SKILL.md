---
name: work
description: >-
  Dispatches ready tickets from an on-disk /mitosis:chart effort map
  wave-by-wave through fresh implementers and review gates. Use when executing
  or resuming a ticketed multi-session effort. NOT for unmapped single-session
  coding (mitosis:tdd) or final branch closeout (/mitosis:ship).
argument-hint: "<map> [<ticket>]"
---

# Work

Drive one effort from its map to its destination. You are the **controller**:
you hold the map, choose tickets, brief workers, run gates and make rulings.
You do not write production code for `implement` tickets; a fresh implementer
does, so your context stays a navigation layer rather than an edit log. Never
run ad-hoc pre-gate fix passes or dictate line-level patch recipes to an
implementer before running the review gate — micro-managing code hunks pollutes
controller context across compactions and prevents workers from reshaping bad
abstractions.

Tracker operations (frontier query, claim, resolve) follow
`docs/agents/issue-tracker.md`; without it, recommend the user-only
`/mitosis:tracker-setup` and follow the bundled local-markdown layout in
[tracker-local.md](../tracker-setup/tracker-local.md).

## Loop

1. **Load the map**, not every ticket. Apply the recovery validation in
   [sessionState.md](../context-management/sessionState.md): confirm the
   recorded revision, uncommitted changes and any ticket this session already
   claims against the working tree. After compaction, trust the map, the
   ticket resolutions and `git log`, not memory.
2. **Choose a ticket.** The user's named ticket, otherwise the first frontier
   ticket in map order: open, unblocked (every prerequisite has a recorded
   usable resolution — a closed out-of-scope or superseded blocker does not
   count) and unclaimed. Explain unresolved blockers rather than bypassing
   them. Prefer decision tickets when both kinds are ready and the decision
   would change an implementation ticket's shape.
3. **Claim**, reread to verify, respect another session's active ownership.
4. **Resolve** by type (below).
5. **Record**: a `## Resolution` on the ticket (answer or what landed, commits
   or diff, rulings made, verification run, assets linked), close it, append a
   linked gist to the map's Decisions so far.
6. **Redraw**: ticket newly precise fog, fold deferred Round 1 findings and
   their paths into the next `implement` ticket as acceptance criteria to clear
   first, wire new edges, mark tickets the
   resolution invalidated as superseded with reasons and links, rule a ticket
   out of scope when the answer places it past the destination. Reopen a
   decision only when its premise changes and it remains in scope.
7. Continue with the next frontier ticket within the Notes' authorization and
   the session's remaining context. Recommend `/compact` between tickets when
   context is under pressure; the map carries the state.

Stop and ask the user only for: an irreversible or destructive action, a
security-sensitive change, a side effect outside the working tree, or a ticket
so broken that every route forward is a guess (plus HITL decision tickets,
which are conversations with the user by definition). Everything else is a
ruling you make and write on the ticket.

## Decision tickets

- `research`: `/mitosis:research`, or `mitosis:researcher` with the question,
  settled dependencies and evidence requirements; for unfamiliar multi-hop code
  orientation or multi-requirement external specification alignment, run
  `/mitosis:audit-map` or `/mitosis:spec-audit` and
  link the resulting `.scratch/workflows/` dossier or report in `## Resolution`. AFK.
- `grilling`: `/mitosis:grilling` with the human; `/mitosis:domain-modeling`
  when durable language or a hard-to-reverse decision forms. HITL.
- `prototype`: `/mitosis:tdd` white-models compared on the same scenarios;
  the prototype is linked as an asset. HITL.
- `task`: drive it where you can; otherwise hand the human a precise checklist.
  The resolution records resulting facts later tickets depend on.

For a consequential architecture decision, `mitosis:architect` drafts the ADR
from the ticket and the map. When a decision ticket requires multi-perspective
evaluation, competing hypotheses or adversarial refutation across specialists,
use `/mitosis:deliberate` to resolve it and record the ruling,
trade-offs and verification status into the ticket's `## Resolution` and the
map's `Decisions so far`.

## Implementation tickets

One fresh `mitosis:implementer` per ticket, briefed by file, never by pasting
session history; prefer ephemeral single-turn subagents over persistent named
teammates, and reclaim any finished worker handle immediately when its turn
ends. Before Round 1 dispatch, bring the code map up to date for the ticket's
owned paths ([codeMap.md](../chart/references/codeMap.md)) and record the
ticket's `<baseline>` (`HEAD` commit SHA plus `git status --porcelain -- <owned-paths>` — or run the ticket in an
isolated worktree whenever prior uncommitted edits overlap owned paths) in the
brief so re-review diffs and clean-slate resets never touch pre-existing work.
Sequential by default; run tickets in parallel only when their owned file paths
and directory globs (`<dir>/**`, including shared barrel/index files) are
strictly disjoint and each has its own worktree, keeping active worktrees
rebased or fast-forwarded onto the effort branch as sibling tickets land. When
parallel `implement` tickets run in separate Git worktrees, the controller's
`.scratch/<effort>/` directory in the main working tree remains the single
canonical state root: pass absolute paths to
`.scratch/<effort>/briefs/NN-<slug>.md`, `tickets/NN-<slug>.md`, `map.md`,
`reports/NN-<slug>.md` and `.scratch/codemap/index.md` in the worker prompt
while scoping source-file edits to the worker's assigned worktree path.

**Brief** (`.scratch/<effort>/briefs/NN-<slug>.md`, or the tracker's
equivalent attachment): recorded `<baseline>`; the ticket body and acceptance
criteria; 1-line stack context (immediate upstream prerequisite and immediate
downstream consumer ticket titles); the map's Destination and the Decisions so
far it depends on; for UI slices, any accepted design-system or page-override
paths (`design-system/<project>/MASTER.md`, `pages/<page>.md`); owned paths
(exact files or directory globs like `pkg/foo/**`, which authorize cohesive
sibling-file splits inside that directory) and paths it must not touch; the
code map path; the intensity level to challenge design at; how to report (the report path). Point
at paths; do not inline what the implementer can read.

**Model**: match to the ticket's reasoning load — a fast model for mechanical
slices with exact paths, a strong model for slices that involve design
judgment or unfamiliar code. Name the model explicitly.

**Gate**, after the implementer reports done: capture the ticket's change set,
check modified and newly created paths against the brief's owned files or
directory globs and rule on any out-of-scope edits. A ticket `/mitosis:ship`
created goes to **Landing** once its tests pass in the controller's own run;
the next `ship` pass reviews it. Otherwise run
`/mitosis:code-review` on the captured target, not the implementer's summary,
across all applicable axes in parallel — `Spec` against the ticket's
acceptance criteria and the map's decisions, `Standards`, and `Security`
whenever the ticket touches a trust boundary (a security-remediation ticket with authorized local execution may
additionally run `/mitosis:patch-validation` for differential
baseline-versus-patched proof across root-cause variants).
For **Suspected (`needs evidence`)** findings, the controller runs the one-line
check or reproduction command first to promote the item to **Blocking** or
dismiss it. **Blocking** findings are unmet `Spec` acceptance criteria,
confirmed runtime/contract correctness defects, documented repo-standard hard
violations, newly introduced accidental complexity that degrades code health, or
`Critical`/`High` (and demonstrably exploitable `Medium`) `Security` findings
(see `mitosis:code-review` and
[reviewPushback.md](../code-review/references/reviewPushback.md)):
- **No Blocking findings**: record any **`Nit:` (`non-blocking judgement call`)**
  items in `## Resolution` and advance to **Landing**.
- **Round 1 Blocking findings the next ticket can absorb**: when commits are
  authorized, the ticket's tests pass in the controller's own run, no finding
  exposes a scope or root-cause problem or reopens a finding folded in from an
  earlier ticket, and the next frontier ticket is a sequential `implement`
  ticket in the same worktree, advance to **Landing**; **Redraw** folds the
  findings into that ticket and `## Resolution` records the handoff.
- **Otherwise**: enter **Fix loop**.

**Fix loop**: when review at Round 1 (or any review round) exposes a
fundamental scope or root-cause problem, split an oversized/multi-concern
ticket ([changeSplitting.md](../chart/references/changeSplitting.md)),
dispatch `mitosis:debug-analyst` under an explicit read-only brief for clean-room
root-cause isolation, or invoke `/mitosis:diagnosing-bugs` immediately rather than
waiting for round exhaustion. Otherwise, on Round 1 failure, dispatch the blocking findings
to `mitosis:implementer` with the review attached, appending round notes to
`briefs/NN-<slug>.md` and `reports/NN-<slug>.md` rather than overwriting prior
rounds so the round count survives compaction. When `implementer` returns from
a fix round with contested findings under `Rulings` (backed by concrete test
output or `file:line` caller evidence), the controller adjudicates those
`Rulings` before re-reviewing or re-dispatching: demonstrable runtime/test
facts and caller contracts overrule static reviewer hypotheses; documented repo
standards govern style; and where approaches are equally valid, accept the
implementer's working design and record the ruling in the ticket's
`## Resolution`. On re-review (`Round >= 2`), keep the ticket's original scope
(`git diff <baseline> --`), account for fixes explicitly, and pass the round
number, a 1-line summary of prior-round blocking findings, and the controller's
adjudicated `Rulings` in the review brief so stateless reviewers verify
convergence without re-flagging overruled hypotheses. Bounded (invariant across
compactions, unattended continuation prompts, and external autonomous loop or
stop-hook directives — partial axis/file progress never resets or extends these
bounds):
- **Representation & boundary pivot (after two consecutive rounds on the same
  module)**: when two consecutive review rounds surface new edge-case
  counterexamples in the same module, or special-case branches start
  compounding, **forbid incremental patching** and never resume a
  context-polluted implementer in place. First check whether the contract is
  under-specified or zero-sum (`Spec` preservation vs `Security` redaction) and
  tighten the ticket's invariant into a closed, fail-closed contract. Then the
  **controller** prepares a **clean-slate representation rewrite**: preserve
  verified black-box contract/property tests (extracting inline test blocks if
  co-located in an implementation file), restore only implementation paths
  confirmed clean at `<baseline>` back to `<baseline>` (stopping for user
  confirmation per Loop rules if any target path carried pre-ticket dirty edits,
  and removing only ticket-created untracked implementation files), and dispatch
  a **fresh** `mitosis:implementer` to rebuild around a deeper representation
  (typed construction, standard-library structural decode-transform-reserialize,
  or closed allowlists over flat-byte heuristics).
- **Hard 5-round circuit breaker**: after three rounds on one ticket, escalate
  the implementer's model (or dispatch read-only `mitosis:debug-analyst` to
  isolate the underlying cause when repeated fixes stall); after five total
  rounds, **halt implementation dispatches unconditionally** and rule — split
  the ticket, return it to the frontier with what was learned, or escalate the
  architectural/scope trade-off to the user. Unmet acceptance criteria never
  pass by budget exhaustion. Write the ruling on the ticket.

**Landing**: each ticket lands as one coherent commit on the effort's branch
when commits are authorized (or merges from its worktree branch after tests
pass on the effort branch); otherwise leave the change set and say so. Format
the commit message with a standalone imperative first line (banning vague
summaries like `"Fix bug"` or `"Address review findings"`) and a
self-contained What/Why/Shortcomings body that distills key `Rulings`, rejected
alternatives and any `mitosis:` ceilings directly into the commit body so
`git log` stands alone without `.scratch/` files; re-verify the description
after review fix rounds ([changeDescriptions.md](../git-master/references/changeDescriptions.md)). `/mitosis:ship` owns the whole-branch
`mitosis:task-validator` pass when closing an effort via `ship`;
`/mitosis:work` runs `mitosis:task-validator` only when `Notes`
explicitly request per-ticket validation or when the user closes work without
running `/mitosis:ship`. When all in-scope tickets are resolved, recommend
`/mitosis:ship <map>`, or run it directly when `ship` created the last of them.

## Delivery

When the frontier is empty or the session ends: the map's state, tickets
closed this session with links, rulings made on the user's behalf, checks run
and checks unavailable, and either the next frontier ticket, the blockers
holding the rest, or the recommendation to run `/mitosis:ship <map>`. Merging,
publishing and tracker changes beyond the map remain separately authorized.
