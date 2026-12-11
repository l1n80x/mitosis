#!/usr/bin/env node
// mitosis — Claude Code SessionStart activation hook
//
// Runs on every session start:
//   1. Stores the session selection through the host-aware runtime resolver
//   2. Emits mitosis ruleset as hidden SessionStart context
//   3. Detects missing statusline config and emits setup nudge

const fs = require('fs');
const path = require('path');
const { getDefaultMode, getClaudeDir, isShellSafe, migrateLegacyConfig } = require('./mitosis-config');
const { getSessionInstructions } = require('./workflowProtocol');
const { getEffortContext } = require('./effortMap');
const {
  createModeStore,
  resolveHost,
  writeHookOutput,
} = require('./mitosis-runtime');
const { readStdinRaw } = require('./hookInput');

function activate(payload = {}) {
  const claudeDir = getClaudeDir();
  const settingsPath = path.join(claudeDir, 'settings.json');
  const { isCodex, isCopilot, isDsh } = resolveHost();
  const { source } = payload;
  const { clearMode, readMode, setMode } = createModeStore(payload);
  migrateLegacyConfig();
  // Compact/resume continue the selected runtime mode; an absent flag means off.
  // Startup/clear begin a new session and therefore use the configured default.
  const mode = source === 'compact' || source === 'resume'
    ? readMode() || 'off'
    : getDefaultMode();

  // Effort awareness is independent of intensity: an open map is state the
  // session must not rebuild from memory, whether or not mitosis mode is on.
  const effortContext = getEffortContext(payload.cwd || process.cwd());
  const withEfforts = (text) => (effortContext ? `${text}\n\n${effortContext}` : text);

  // Off disables the engineering intensity, not the shared workflow contract.
  if (mode === 'off') {
    try { clearMode(); } catch (_) { /* state is best-effort */ }
    writeHookOutput('SessionStart', 'off', withEfforts(getSessionInstructions('off')));
    return;
  }

  // 1. Write flag file
  try {
    setMode(mode);
  } catch (e) {
    // Silent fail -- flag is best-effort, don't block the hook
  }

  // 2. Emit the mitosis ruleset, filtered to the active intensity level.
  let output = withEfforts(getSessionInstructions(mode));

  // 3. Detect missing statusline config — nudge Claude to help set it up
  if (!isCodex && !isCopilot && !isDsh) try {
    let hasStatusline = false;
    if (fs.existsSync(settingsPath)) {
      // Strip UTF-8 BOM some editors prepend on Windows (breaks JSON.parse)
      const raw = fs.readFileSync(settingsPath, 'utf8').replace(/^\uFEFF/, '');
      const settings = JSON.parse(raw);
      if (settings.statusLine) {
        hasStatusline = true;
      }
    }

    // Nudge at most once — the flag file marks that the user has already seen
    // (and implicitly declined) the statusline setup offer. Repeating it every
    // session start turns a helpful hint into a nag.
    const nudgeFlagPath = path.join(claudeDir, '.mitosis-statusline-nudged');
    if (!hasStatusline && !fs.existsSync(nudgeFlagPath)) {
      try { fs.writeFileSync(nudgeFlagPath, ''); } catch (e) { /* best-effort */ }
      const isWindows = process.platform === 'win32';
      const scriptName = isWindows ? 'mitosis-statusline.ps1' : 'mitosis-statusline.sh';
      const scriptPath = path.join(__dirname, scriptName);
      if (isShellSafe(scriptPath)) {
        const command = isWindows
          ? `powershell -ExecutionPolicy Bypass -File "${scriptPath}"`
          : `bash "${scriptPath}"`;
        const statusLineSnippet =
          '"statusLine": { "type": "command", "command": ' + JSON.stringify(command) + ' }';
        output += "\n\n" +
          "STATUSLINE SETUP NEEDED: The mitosis plugin includes a statusline badge showing active mode " +
          "(e.g. [MITOSIS], [MITOSIS:ULTRA]). It is not configured yet. " +
          "To enable, add this to " + settingsPath + ": " +
          statusLineSnippet + " " +
          "Proactively offer to set this up for the user on first interaction.";
      } else {
        // mitosis: install path has shell metacharacters — don't embed it in a
        // command snippet; have the agent wire it up by hand instead.
        output += "\n\n" +
          "STATUSLINE SETUP NEEDED: The mitosis plugin includes a statusline badge showing active mode. " +
          "Its install path contains characters unsafe to embed in a shell command, so configure it manually: " +
          "add a statusLine command of type \"command\" that runs " + scriptName +
          " from the plugin's hooks directory to " + settingsPath + ", quoting/escaping the path for your shell. " +
          "Proactively offer to set this up for the user on first interaction.";
      }
    }
  } catch (e) {
    // Silent fail — don't block session start over statusline detection
  }

  try {
    writeHookOutput('SessionStart', mode, output);
  } catch (e) {
    // Silent fail — stdout closed/EPIPE at hook exit must not surface as a hook failure
  }
}

if (require.main === module) {
  readStdinRaw(process.stdin, { idleTimeoutMs: 500 }).then(({ raw }) => {
    let payload = {};
    try { payload = JSON.parse(raw) || {}; } catch {}
    activate(payload);
  });
}

module.exports = { activate };
