# Session state

Session state is the information a later session needs to continue safely, plus
the validation performed before acting on it. This file defines that information
and the recovery check. Each consumer chooses when and where to record it; a chat
recap does not require saving, and a handoff document does not require a second
record beside an existing tracker.

## Continuation information

- Goal, acceptance criteria and remaining scope.
- Completed, in-progress and blocked work, including uncommitted changes.
- Decisions and their reasons; assumptions still needing a check.
- Paths to source, plans, reports, runnable experiments and relevant commands.
- Authorized actions, pending approvals and which files each worker owns.
- Open questions, unresolved findings and the next action.
- Checks run, their results and the revision or inputs tested; checks still missing.

Use paths the recipient can access. Link detailed artifacts instead of copying
them into each record. Keep credentials out of the record; identify sensitive
evidence by its private location and significance.

## Where the information lives

Use the existing plan, task record, tracker or notes as the record when one
exists; add missing continuation information there rather than starting a
parallel record. Create a new record only when persistence is needed and no
suitable location exists, using the consumer's location rule. When the
information is delivered in chat or in a handoff document, state whether a
persistent record was also updated.

## Recovery validation

Before acting on a record, check that it still describes reality:

- Confirm the recorded revision, uncommitted changes and owned files against the
  working tree.
- Confirm whether background processes, delegated workers or pending approvals
  are still active; treat unverifiable status as unknown.
- Confirm that earlier check results still apply to the current code, inputs and
  environment; rerun affected checks before relying on them.
- Resolve discrepancies before repeating an action with side effects.
- Report information that cannot be recovered, and update the record when
  decisions, blockers or verification results change.
- Cross-check session notes against the shared record (`git`, the configured
  forge CLI such as `gh` or `glab` when present, and the issue tracker), tagging
  resumed threads explicitly (`[merged #N]`, `[open PR/MR #N]`,
  `[in flight <branch>]`, `[verified, uncommitted]`, `[reverted #N]`, or
  `[planned, not started]`) and surfacing prior reverted fixes so the next
  attempt does not repeat a failed approach.

## Consumers

- [work](../work/SKILL.md): the effort's map and ticket resolutions are the
  record; `work` applies the recovery validation before choosing a ticket.
- [context-management](SKILL.md): recaps, requested notes, pre-reset
  preservation, and the standalone handoff document for a new recipient.
  Single-session work without a map uses the host's plan file.
- [Deliberation session template](../deliberate/templates/session.md): worker,
  candidate, message and disagreement indexes added to the task record.
