# User-POV Feature Map Contract

`<project-skills>/verify-<app>/features/` is the repository's maintained source
of truth for user-facing verification. Proving only one convenient entry point is
incomplete when the feature map lists sibling entry points (such as toolbar
button, keyboard shortcut, and CLI subcommand).

## 1. Directory and `README.md` index contract

`<project-skills>/verify-<app>/features/README.md` defines four shared contracts
before linking individual `./<feature>.md` files:

1. **Baseline preconditions**: disposable data path
   (`NOTES_DATA_DIR=/tmp/notes-verify-$RUN_ID`), local URL/port, seeded records,
   `Doctor` check verifying build revision and owned data directory, and a ban on
   driving instances not started by this verification run.
2. **Driving conventions**: start from baseline unless `Preconditions:` say
   otherwise, prefer ARIA roles and accessible names over CSS selectors or DOM
   indices, keep quoted flags literal, restore mutated seed state, and preserve
   proof artifacts across cleanup.
3. **Proof and skip reporting**: capture both action and resulting state (UI:
   ARIA snapshot + screenshot showing app identity; CLI: command, stdout, stderr,
   exit code; mutations: read-only second view of stored state). Report
   unreachable entry points with the exact command attempted and unmet
   precondition — never mark a skipped entry point verified via another path.
4. **Feature entry schema**: each `<feature>.md` opens with `# <Feature Title>`
   and a one-paragraph user-visible summary, followed by **four H2 sections in
   exact order**:
   - `## Sub-features`
   - `## How to get to it (user POV)`
   - `## Driving it with <harness>`
   - `## Gotchas`

## 2. Worked feature file example (`create-note.md`)

```markdown
# Create a note

Create note lets a user save a titled note from the browser or CLI, cancel an
unfinished draft, and confirm persistence from a second user-facing view.

## Sub-features

- `create-open` opens a blank editor from each browser entry point.
- `create-save` persists a title and body.
- `create-cancel` discards an unfinished browser draft.
- `create-cli` creates the same note shape from the terminal.

## How to get to it (user POV)

- Activate the `New note` button in the browser toolbar.
- Press `n` in the browser while focus is outside an editable field.
- Run `notes create --title <title> --body <body>` in a terminal.

## Driving it with verify-notes

Preconditions:

- Notes is healthy at `http://127.0.0.1:4173` with disposable `NOTES_DATA_DIR`.
- No note is titled `Release checklist`.
- `verify-notes doctor` reports the expected URL, build SHA, and data directory.

- **Open editor.** Activate `New note` by ARIA role `button` and name `"New note"`. A form named `Note editor` appears with focus in the `Title` textbox.
- **Enter content.** Fill textbox `"Title"` with `"Release checklist"` and textbox `"Body"` with `"Tag and publish"`. The `Save note` button becomes enabled.
- **Save note.** Activate button `"Save note"`. Status `"Note saved"` appears and the heading reads `Release checklist`.
- **Confirm persistence.** Follow link `"All notes"` and reopen link `"Release checklist"`. Both saved fields render from storage.
- **Cancel draft.** Open `"New note"`, fill `"Title"` with `"Discard me"`, and activate `"Cancel"`. `All notes` contains no `Discard me` link.
- **CLI entry.** Run `notes create --title "CLI note" --body "Created from terminal" --format json`. Exit code is `0` and stdout JSON includes the new ID and title.
- **Proof.** From `All notes`, save an ARIA snapshot and screenshot to `/tmp/notes-proof-$RUN_ID/create-note/` showing both `Release checklist` and `CLI note`.

## Gotchas

- Pressing `n` inside a focused textbox types `n` instead of opening the editor.
- Titles trim leading/trailing whitespace on save; assert rendered text rather than raw input.
- A toast status alone does not prove persistence; always reopen from the list or read via CLI.
- Delete `Release checklist` and `CLI note` during fixture reset while keeping `/tmp/notes-proof-$RUN_ID/`.
```

---
