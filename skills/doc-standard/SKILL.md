---
name: doc-standard
description: >-
  Writes, updates, and reconciles project docs so design docs, runbooks, and
  READMEs match actual code behavior and links. Use when docs contradict each
  other, drift from runtime reality, or need a canonical home. NOT for
  AGENTS.md instruction trees (mitosis:agents-md) or domain glossaries and
  ADRs (mitosis:domain-modeling).
user-invocable: false
---

# Project documentation

Locate the document that owns the topic (`openwiki/`, `docs/README.md`, or the
existing index) and update it in place rather than creating a second record;
reconcile conflicting claims by checking the project's policy precedence and
approval status while keeping implementation-vs-policy gaps visible (file names,
timestamps, and status labels alone never confer authority).

## Placement and links

Follow the project's directory, naming and metadata conventions. Split content
by reader purpose and independent maintenance, keeping an entry link.
Continuation information reuses [sessionState.md](../context-management/sessionState.md)
inside existing plans, notes or handoffs.

| Use | Resolved against | Example |
|---|---|---|
| Repository-locating path | repository root | `docs/designNotes.md` |
| Markdown relative link | the document's directory | `[design](../designNotes.md)` from `docs/guides/start.md` |
| Tool absolute path | the confirmed filesystem location | project root joined with the repository path |

Validate links by the publishing system's rules: site root routing, case,
extension and heading anchors. When moving a file, check inbound and outbound
links. Public documents use portable paths, never personal absolute paths.

## Status and supersession

Use the project's status semantics; where a distinction is needed: `draft`
(pending confirmation), `active` (maintained, constraints from its source and
approval scope), `superseded` (links the replacement and states scope),
`archived` (historical, distinct from current guidance). Before superseding,
verify the content migrated completely and dependent content stays reachable.
Update references that point at current state; keep deliberate links to
historical decisions and say why. Deleting history requires authorization.

Record metadata as actually known: purpose, basis, status, verification date or
source revision, run conditions, supersession.

## Section mode

Keep one Diátaxis purpose per page or section: separate tutorials (learning by
doing with expected visible outputs), how-to guides (direct task steps), dry
reference lookups, and design/why explanations — split and link rather than
mixing historical commentary into operational lookup tables.

## Procedural steps

- **Guard-before-action order**: put preconditions, environment checks, and
  destructive warnings *before* the command they guard; write one direct action
  per step using exact symbol, flag, and path names; and pair any live repository
  inventory count or directory-tree listing with the command that regenerates it.
- **Unambiguous referents**: bind every `it`, `this`, and `they` to a single
  explicit noun rather than a whole clause, and keep one canonical name per
  concept across the document.

## After writing

Changes to product scope, design decisions, phase dependencies, public
interfaces or domain concepts are reflected in the documents that own them;
examples, templates and related notes agree with the body; affected links,
anchors, supersession and navigation resolve; report the project's doc checks
and what still needs verification in the publishing environment. When merging
duplicates, keep one clear maintenance location and reader entry.
