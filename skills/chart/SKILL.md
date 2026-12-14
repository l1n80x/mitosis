---
name: chart
description: >-
  Decomposes an agreed specification into a dependency-ordered ticket graph on
  disk with explicit file ownership and verification gates. Use when
  coordinating multi-step work across sessions or parallel subagents. NOT for
  clarifying unsettled requirements (mitosis:grilling) or executing
  single-session tasks directly (mitosis:tdd).
argument-hint: "[<spec path | issue | url>] [spec-only]"
---

# Chart

An **effort** is work that outlives one session or needs more than one worker.
Charting gives it exactly one record: the **map**. Work that fits one session
does not need a map; use the host's plan mode and say so.

The map holds the **destination**, the **decisions so far**, the **fog** (in-scope
questions still too vague to ticket) and the **out of scope** line items. Its
children are **tickets**, each of one type:

| Type | Resolves | Mode |
|---|---|---|
| `research` | a fact a decision waits on | AFK |
| `prototype` | how it should look or behave, via white-models | HITL |
| `grilling` | an open design question, via conversation | HITL |
| `task` | manual prerequisite work (access, data moves) | HITL or AFK |
| `implement` | a tracer-bullet slice of the destination with acceptance criteria | AFK |

Decision tickets and implementation tickets share one frontier and one
blocking relation: an implementation ticket is blocked by the decisions it
depends on, and a decision may be blocked by an implementation that reveals
the facts it needs. `/mitosis:work` consumes the frontier.

## Where it lives

Consult `docs/agents/issue-tracker.md` for the tracker's map, ticket, blocking,
claim and resolution operations. Without configuration, recommend the user-only
`/mitosis:tracker-setup` and follow the bundled local-markdown layout in
[tracker-local.md](../tracker-setup/tracker-local.md)
(`.scratch/<effort>/map.md`, `tickets/NN-<slug>.md`). Writing the map and
tickets needs tracker authorization; charting authorizes neither resolving
tickets nor starting workers.

## 1. Name the destination

Reuse the user's confirmed goal and constraints. Use `/mitosis:grilling` only
for consequential gaps; `/mitosis:domain-modeling` when durable language or a
hard-to-reverse decision forms. Bring the code map up to date for the code the
destination touches ([references/codeMap.md](references/codeMap.md)), then read
that code starting from it, the project's glossary and ADRs, and `repowiki/` when
present.

Passing a spec, issue or URL means read its full body and comments first.

## 2. Write the spec into the map

The map body is the spec. Synthesize from what is already known; do not
interview again. In the local-markdown layout (`.scratch/<effort>/map.md`),
include `**Status:** working` in the top header before the first `## ` heading
so `hooks/effortMap.js` and `/mitosis:ship` read and update the effort's status
consistently.

| Field | Content |
|---|---|
| Destination | Problem and solution from the user's perspective; user stories covering the agreed scope, boundaries and failure cases |
| Decisions so far | Implementation and testing decisions already settled: modules, interfaces, schema, contracts, test seams and prior art. One linked gist per resolved ticket is appended here as work proceeds |
| Notes | Domain, skills to consult, standing preferences, branch/base, execution authorization (which ticket types `work` may run AFK, whether commits are authorized) |
| Not yet specified | The fog: in-scope questions whose shape depends on unresolved decisions |
| Out of scope | Work beyond the destination, one line each |

Use stable domain and interface names; source paths are evidence pointers to
recheck, not requirements. Inline a decision-rich snippet from a white-model
when it specifies a state machine, schema or type shape more precisely than
prose. Preserve unresolved consequential choices as decision tickets, not
invented agreements.

With `spec-only`, stop after this step and deliver the map.

## 3. Draft the tickets

**Decision tickets**: one coherent question each, with the evidence and
dependencies a fresh session needs to resume it. Default type `grilling`.

**Implementation tickets**: tracer-bullet vertical slices (read
[references/changeSplitting.md](references/changeSplitting.md)
when sizing slices, separating prefactorings/characterization tests, or choosing
among vertical, stacked, file-group, horizontal and expand–contract splitting). Each delivers a
complete, verifiable behavior through the layers it actually needs, with
explicit acceptance criteria and enough context for a fresh implementer to
locate the evidence. Size by coherent handoff scope. Broad structural
refactorings (cross-file moves, renames, module splits) and characterization
tests for pre-existing untested code are charted as separate preceding
`implement` tickets rather than mixed into functional feature or bug-fix
tickets. Prefactoring comes first only when it makes the change easier or
safer. Any `implement` ticket introducing a new API, module or seam must
include its tests and at least one concrete caller or usage test in the same
ticket, except for an explicit `expand` ticket in a charted `expand–contract`
sequence. Foundation or seam tickets ship only minimal core mechanisms (never speculative
system-wide catalogs ahead of unbuilt vertical slices — see
[references/changeSplitting.md](references/changeSplitting.md)); place trust
and redaction contracts at typed construction seams rather than outer flat-string
parsers, and declare owned boundaries as cohesive package or directory globs
(`pkg/foo/**`) when a subsystem spans or may split across sibling files. Pair positive AFK acceptance criteria with negative anti-Goodhart
boundaries: existing tests, assertions, contracts, and linter/typechecker/test
configs must not be deleted, skipped, or weakened to make the slice pass. A wide
mechanical change that cannot land green as one slice uses
**expand–contract**: expand, migrate call sites in batches sized by blast
radius (each its own ticket blocked by the expand), contract in a ticket
blocked by every batch.

Each ticket lists what **blocks** it. A ticket with no blockers can start
immediately. Wire cross-type edges where they exist; do not invent a
decision-before-implementation order the work does not need.

Once a fog question is precise, ticket it even if its answer is blocked.

## 4. Confirm granularity with the user

Present the breakdown as a numbered list: title, type, blocked-by, what it
delivers or decides. Ask whether the granularity is right, whether each edge is
a real gate, and which tickets should merge or split. This is the one sign-off
point before `work` runs.

## 5. Publish

Edges and cross-references always use real ticket IDs; never leave placeholder
`#<n>` references, which auto-link to unrelated issues. In the local-markdown
layout, allocate every `NN` first, then write the map and all tickets in one
parallel pass with their edges already final. A remote tracker assigns IDs only
on creation: create the map, then the tickets in dependency order, then fill in
cross-references in a second pass and wire the blocking edges. Keep existing
ticket identities stable; never overwrite or renumber. On
remote GitHub/GitLab trackers, apply `wayfinder:<type>` to tickets, apply the
`ready-for-agent` triage label **only** to unblocked `implement` tickets (never
to the map itself or decision tickets), and if remote `research/<name>` branches
are pushed, do not open PRs for them; in the local-markdown layout, record
`Type: implement` and keep `Status: open` (`ready-for-agent` is a remote tracker
label, not a local ticket status).

With authorized resolution, `research` tickets on the frontier may run now via
`mitosis:researcher`; otherwise deliver the map and its frontier, and recommend
`/mitosis:work <map>`.

## Ticket templates

Local file (`tickets/NN-<slug>.md`):

```markdown
# NN <Title>

**Type:** implement | research | prototype | grilling | task
**Status:** open
**Blocked by:** NN <title>, NN <title> — or "None"
**Owned paths:** `path/to/file` or `pkg/module/**`   (implementation tickets)

## Question — or — ## What to build

One coherent decision, or the end-to-end behavior from the user's perspective.

## Acceptance criteria   (implementation tickets)

- [ ] Criterion

## Evidence

Paths, prior decisions, prior art to recheck.
```

Tracker issue: the same sections (when created from an external upstream
feature/PRD issue rather than the `wayfinder:map` issue itself, include a
`## Parent` section with that source issue's title and tracker reference; link
tickets to the `wayfinder:map` issue via native sub-issues or `Part of #<map>`
per `issue-tracker.md`); type as a `wayfinder:<type>` label, blocking as the tracker's native
dependency where available (omitting the `Blocked by:` body section when native
blocking edges are set), otherwise a `Blocked by:` line at the top, and
`**Owned paths:**` kept in the issue body header on `implement` issues.
`## Resolution` is added on close, never in the body up front.
