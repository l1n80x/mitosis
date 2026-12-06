# Issue tracker: Local Markdown

Issues and specs (you may know a spec as a PRD) for this repo live as markdown files in `.scratch/`.

## Conventions

- One effort per directory: `.scratch/<effort>/`
- The map (spec) is `.scratch/<effort>/map.md`
- Tickets are one file per ticket at `.scratch/<effort>/tickets/NN-<slug>.md` — never a single combined tickets file. Number from `01` only in an empty directory; otherwise allocate unused IDs after inspecting existing files. Preserve existing IDs and create without overwriting.
- Triage state is recorded as a `Status:` line near the top of each ticket file (see `triage-labels.md` for the role strings)
- Comments and conversation history append to the bottom of the file under a `## Comments` heading

## When a skill says "publish to the issue tracker"

Create a new file under `.scratch/<effort>/tickets/` (creating the directory if needed).

## When a skill says "fetch the relevant ticket"

Read the file at the referenced path. The user will normally pass the path or the issue number directly.

## Map operations

Used by `/mitosis:chart`, `/mitosis:work` and `/mitosis:ship`. The **map** is a file with one **ticket** file per child.

- **Map**: `.scratch/<effort>/map.md` — must include `**Status:** working` in the top header before the first `## ` heading (updated to `**Status:** shipped` by `/mitosis:ship` when the effort closes), followed by the `Destination`, `Decisions so far`, `Notes`, `Not yet specified`, and `Out of scope` sections.
- **Ticket**: `.scratch/<effort>/tickets/NN-<slug>.md`. A `Type:` line records the ticket type (`research`/`prototype`/`grilling`/`task`/`implement`); `Status:` is `open`, `claimed`, `resolved`, `superseded` (with a reason and replacement link), or `out-of-scope` (when an answer places the ticket past the destination).
- **Identity**: retain a ticket's ID and path once referenced. Start at `01` only in an empty ticket directory; otherwise inspect existing IDs and allocate the next unused number. Create exclusively, never overwrite an existing ticket. Cross-effort links use explicit relative paths, not a bare number.
- **Blocking**: `Blocked by:` lists ticket IDs within this map or explicit ticket paths. A prerequisite is met only by an actual recorded resolution; a superseded or `out-of-scope` ticket needs its replacement or dependency evaluated rather than being treated as answered.
- **Frontier**: scan this map's `tickets/` for `open`, unblocked, unclaimed tickets in map order. Missing or malformed state is a verification gap, not permission to run it. A named ticket still requires the same prerequisite checks.
- **Claim**: record `Status: claimed`, owner/session and claim time before work, then reread. Plain Markdown is not an atomic distributed claim service: serialize claims with the project's lock mechanism or use a single coordinator when sessions compete. Do not claim simultaneous ownership based only on an earlier read.
- **Recovery**: inspect the claim owner and available task evidence before resuming. Do not steal a claim because it is old; release a confirmed abandoned claim to `open` with a note before reassignment. Do not mark interrupted work resolved.
- **Resolve**: append `## Resolution`, set `Status: resolved`, then append a gist + link to `map.md` `Decisions so far`. Preserve prior reasoning when evidence changes.
- **Briefs and reports**: `.scratch/<effort>/briefs/NN-<slug>.md` and `reports/NN-<slug>.md`, written by `work` and its implementer; never a substitute for the ticket's resolution. When parallel `implement` tickets run in separate Git worktrees, the controller's `.scratch/<effort>/` directory in the main working tree remains the single canonical state root: pass absolute paths to `.scratch/<effort>/briefs/NN-<slug>.md`, `tickets/NN-<slug>.md`, `map.md` and `reports/NN-<slug>.md` in the worker prompt while scoping source-file edits to the worker's assigned worktree path.
- **Legacy layouts**: older efforts kept `decisions/` (decision tickets) and `issues/` (implementation tickets) as separate directories. Follow their existing explicit links; treat `issues/` files with `Status: ready-for-agent` as `implement` tickets. Never renumber or move existing user records.
