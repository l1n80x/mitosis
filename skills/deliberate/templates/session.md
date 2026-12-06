# GIO Session & Contamination Ledger

Embed the continuation fields from [sessionState.md](../../context-management/sessionState.md) together with the ledgers below inside the active plan or task record rather than creating a second tracker. When no task record exists and persistence is authorized, write `.scratch/gio/<session>/session.md` and return its path.

## Perspective, Same-Source & Contamination Ledger

| Lens / Worker (host name, ID, state) | Core Claim & Primary Evidence Chain | Independence & Same-Source Audit | Red-Team Verdict & Ruling |
| --- | --- | --- | --- |
| {Lens; agent name/ID, brief path, live/unknown status, owned paths} | {Claim summary; exact `file:line`, command output, or primary spec} | {`independent` \| `correlated (collapsed to 1 vote with X)` \| `delta-contaminated (vN)`} | {`CONFIRMED` \| `REFUTED (citing ...)` \| `PROVISIONAL` \| open disagreement + owner} |

Track each worker's write ownership and unsent deltas. Mark worker runtime status `unknown` unless verified via fresh messages or live host status APIs. Track unresolved pre-mortem failure modes here or in the parent task's open items.

## Runnable Candidate & Shared Runner Index (candidate tournaments only)

| Candidate & Author | Entrypoint & Repeatable Runner Command | Scenario Suite Version & Measured Output | Selection & Grafting Ruling |
| --- | --- | --- | --- |
| {Candidate ID / worker} | {Source path, candidate entrypoint, shared runner command} | {Suite `vN`; normal / boundary / failure results pointer} | {Selected base \| grafted mechanism \| retired + evidence pointer} |

Read [reference.md](../reference.md) when recovering an interrupted orchestration session.
