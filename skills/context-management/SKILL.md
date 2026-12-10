---
name: context-management
description: >-
  Saves and restores working state across context compaction, /clear, or
  session handoffs via structured recaps and notes. Use when a long session
  nears context limits, before clearing chat, handing work to another session,
  or resuming cold. NOT for multi-ticket planning (/mitosis:chart) or external
  technical research (mitosis:research).
argument-hint: "[recap | note | handoff <next task>]"
---

# Context management

Read [sessionState.md](sessionState.md) for the continuation information and the
recovery validation applied when resuming.

| Need | Action |
| --- | --- |
| Recap current work | Anchored summary in chat; no file unless requested |
| Preserve before intentional `/clear` | Update the task record or notes before switching to an unrelated task |
| Track issues or risks | Update the task's existing issue or risk record |
| Context pressure at an effort milestone | Recommend `/compact <focus>` with an explicit focus string |
| Requested breadcrumb | Append a short persistent note |
| Transfer to a new collaborator or session | Write a handoff document (below) |

## Recap

Organize around the continuation information: current goal, state of the work,
decisions, evidence and the next action. Name changed files and the read-only
sources needed for that action; link existing plans and evidence rather than
restating them. Keep paths and command results precise. Say whether a persistent
record was updated.

Separate remaining work you can execute autonomously from true **user-owned
action items** (product choices, approvals, irreversible operations, or missing
access). For each user-owned call, give your concrete recommendation,
user-visible impact, supporting evidence, and risk (even when low) so the user
can decide from the recap alone without opening auxiliary logs.

## Note or preserve

Use the effort's map or the host's plan file when one exists; otherwise
`.scratch/session-notes.md` in the active project. Read before appending and
preserve existing content. Size a breadcrumb to its next action and a full
preservation record to the work being resumed. Return the saved path and what to
read first; if saving fails, give the content in chat and say it was not saved.

For long-running, unattended, or multi-iteration loops, maintain an optional
append-only decision trail at `.scratch/decisions.tsv` (verify
`git check-ignore -q .scratch/decisions.tsv` before writing in an external repo,
falling back to `$TMPDIR` / `/tmp` unless `.scratch/` is ignored or authorized;
columns `ts\tphase\tdecision\twhy\tevidence\tresult`). Replace `\t`, `\r`, and `\n` with spaces, prefix any cell whose `lstrip()` begins with `=`, `+`, `-`, `@`, or
`|` with a leading `'` to prevent spreadsheet formula injection, log a `start`
row whenever a new session resumes an existing trail, and supersede overturned
calls with a new row rather than rewriting history.

## Handoff

Write a standalone document for the next collaborator, treating any supplied
arguments as that session's focus. Select and order the continuation
information for that task. Reference the existing plan or task record rather
than creating a second tracker; update the record only when decisions, blockers
or verification results changed, and say so in the document.

State the goal, current position and first action. Reference specs, plans,
ADRs, issues, commits and diffs by accessible path or URL. Identify artifacts a
remote recipient needs transferred, including context that exists only in this
session. Replace tool IDs and private installation paths with usable pointers.
Redact secrets and unnecessary personal data; record safe evidence locations and
pending authorization.

Include the recovery validation the recipient should perform first: revision and
uncommitted changes to confirm, processes or workers of unknown status, checks
whose results may be stale. List suggested skills for the next task, labeling
user-only entries as recommendations for the user to invoke.

Save to `<repo>/.scratch/handoffs/<date>-<slug>.md` when inside a writable
repository (falling back to a uniquely named file in the OS temporary directory —
`$TMPDIR`, else `/tmp`, or `%TEMP%` on Windows — when outside a writable repo or
transferring across unrelated repos), preserving existing files, and return its
absolute path and the first action. When launching a fresh CLI session with a
handoff summary, pass the file path or stdin rather than interpolating raw
summary text into a shell command. If
saving fails, provide the document in chat and report that it remains unsaved.

## Resume and compact

Before continuing from a record, compare it with the working tree, running
processes and current check results, and report what cannot be recovered.
Finish or record tightly coupled changes before interrupting them. Distinguish
`/clear` from `/compact <focus>`:
- Use `/clear` between unrelated tasks after updating the task record or notes
  the next session needs.
- Use `/compact <focus>` at recoverable milestones within an effort, passing a
  focus string that preserves: resolved problems, tried/rejected approaches and
  rulings, active user constraints, exact file paths/SHAs, and next frontier
  actions.
