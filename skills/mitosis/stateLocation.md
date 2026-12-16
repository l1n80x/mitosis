# State locations and runtime compatibility

Read this when inspecting actual Mitosis state, explaining where a selection or
default is stored, or diagnosing a mismatch between the reported level, the
statusline and the injected guidance. Inspection is read-only: opening these
files never initializes, migrates or removes anything.

## Contents

- Session selection files
- Default configuration
- Legacy files and migration
- Host differences
- Troubleshooting

## Session selection files

Each host supplies a session ID in the hook payload (`session_id`); Qoder
supplies `QODER_SESSION_ID` in the environment instead. The ID selects a
directory named by its SHA-256 digest:

```text
<state root>/.mitosis-sessions/<sha256(session_id)>/.mitosis-active
```

The file holds one of `lite`, `full`, `ultra` or `off`; any other content (for
example `review` from an earlier release) reads as no selection. `off` is a
stored selection, distinct from an absent file. When the file is absent, a
`.mitosis-off` marker in the same directory reads as `off`, and failing that a
legacy `.ponytail-active` file supplies the selection; neither is consulted
while `.mitosis-active` exists.

The state root depends on the host:

| Host | State root |
|------|------------|
| Claude Code | `CLAUDE_CONFIG_DIR`, otherwise `~/.claude` |
| Codex | `PLUGIN_DATA` |
| VS Code Copilot | `COPILOT_PLUGIN_DATA`, otherwise the Claude Code root |
| Qoder | `QODER_CONFIG_DIR`, otherwise `~/.qoder` |
| DeepSeek Harness (`dsh`) | `DSH_CONFIG_DIR`, otherwise `DSH_HOME` or `~/.dsh` |

A host that supplies no session ID falls back to the shared
`<state root>/.mitosis-active`; such hosts cannot isolate concurrent sessions. A
session with a known ID never inherits that shared file.

## Default configuration

Resolution order: `MITOSIS_DEFAULT_MODE` > configuration file `defaultMode` >
`full`. `PONYTAIL_DEFAULT_MODE` is read when the new variable is unset. Only
`lite`, `full`, `ultra` and `off` are valid defaults.

Configuration file location:

| Condition | Path |
|-----------|------|
| `XDG_CONFIG_HOME` set (any platform) | `$XDG_CONFIG_HOME/mitosis/config.json` |
| macOS / Linux | `~/.config/mitosis/config.json` |
| Windows | `%APPDATA%\mitosis\config.json` |

`/mitosis:mitosis default <level>` writes `defaultMode` and preserves other keys:

```json
{ "defaultMode": "lite" }
```

Environment default in fish:

```fish
set -gx MITOSIS_DEFAULT_MODE ultra
```

In POSIX shells:

```sh
export MITOSIS_DEFAULT_MODE=ultra
```

The resolver also accepts `quietStartup` and `hideStatus` keys for hosts with a
startup toast or badge toggle; the shipped hooks and statusline read only
`defaultMode`.

## Legacy files and migration

Older installs used `ponytail` names: `.ponytail-active` beside the session
file and `<config base>/ponytail/config.json`. Reads use them as fallbacks when
the new files are absent, without copying. Activation on session start and an
explicit `default` write copy the legacy configuration to the new location; a
resume or compact that finds only a legacy flag stores that selection in
`.mitosis-active`. Originals stay in place. Bare queries, `help`,
subagent starts and the statusline never copy, create or delete files.

## Host differences

- Claude Code, Codex, and DeepSeek Harness (`dsh`) activate the default on
  `SessionStart` (startup and clear) and preserve the stored selection on
  resume and compact. On `dsh`, the in-process runtime (`scripts/dsh-runtime/index.mjs`)
  evaluates lifecycle and mode transitions directly through `hooks/lifecycleEngine.js`
  with `{ host: 'dsh' }` (resolving session state under `DSH_CONFIG_DIR`, `DSH_HOME`,
  or `~/.dsh` via `hooks/mitosis-config.js`), injects guidance at `agent/pre-step`,
  and suppresses the Claude Code `statusLine` prompt.
- Qoder has no `SessionStart`; the first ordinary prompt initializes the
  session file from the default and every prompt re-injects the guidance.
  `help` and bare queries return before that initialization.
- Copilot receives guidance only at session start. Later prompts still update
  the session file, but the hook's confirmations and mode reports are not
  displayed there; inspect the file directly.
- Subagents receive the parent session's guidance read from the same file.
  `MITOSIS_SUBAGENT_MATCHER` (a case-insensitive regex) limits injection to
  matching `agent_type` values; an unreported type or invalid regex injects.

## Troubleshooting

| Observation | Check |
|-------------|-------|
| Reported level differs from the badge | The statusline reads the session file for the `session_id` on its stdin; without an ID it reads the shared file. Compare the two files. |
| New session ignores a saved default | A valid `MITOSIS_DEFAULT_MODE` (or, when it is unset, `PONYTAIL_DEFAULT_MODE`) overrides the file; an invalid value falls through. The new `config.json`, if present, is authoritative even when invalid. |
| `default <value>` did nothing | Only `off`, `lite`, `full` and `ultra` are accepted; anything else writes nothing and prints no confirmation. |
| `/mitosis <unknown>` did nothing | Any argument other than `lite`, `full`, `ultra`, `off`, `help`, or `default` is ignored without changing the active session selection. |
| Selection lost after restart | Plain selections are session-scoped. Save a default to persist. |
| Two sessions share a level | The host supplied no `session_id`; the shared fallback file is in use. |
