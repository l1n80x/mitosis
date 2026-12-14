#!/usr/bin/env node
// mitosis — SessionStart activation engine & CLI hook
//
// Separates host-agnostic session activation (evaluateSessionStart) from CLI
// stdout serialization (activate) so in-process runtimes (DSH) and command-hook
// hosts (Claude Code, Codex, Copilot) share one implementation.

const fs = require('fs');
const path = require('path');
const { getDefaultMode, getClaudeDir, isShellSafe, migrateLegacyConfig } = require('./mitosis-config');
const { getSessionInstructions } = require('./workflowProtocol');
const { getEffortContext } = require('./effortMap');
const { getCodeMapContext } = require('./codeMap');
const {
  createModeStore,
  resolveHost,
  writeHookOutput,
} = require('./mitosis-runtime');
const { readStdinRaw } = require('./hookInput');

function evaluateSessionStart(payload = {}, options = {}) {
  const { isCodex, isCopilot, isDsh, stateDir } = resolveHost(options);
  const claudeDir = options?.stateDir || getClaudeDir();
  const settingsPath = path.join(claudeDir, 'settings.json');
  const { source } = payload || {};
  const { clearMode, readMode, setMode } = createModeStore(payload, { ...options, stateDir });
  migrateLegacyConfig();

  // Compact/resume continue the selected runtime mode; an absent flag means off.
  // Startup/clear begin a new session and therefore use the configured default.
  const mode = source === 'compact' || source === 'resume'
    ? readMode() || 'off'
    : getDefaultMode();

  // Project state on disk: open efforts and the code map, announced in every mode.
  const cwd = (payload && payload.cwd) || process.cwd();
  const projectContext = [getEffortContext(cwd), getCodeMapContext(cwd)].filter(Boolean).join('\n\n');
  const withProjectContext = (text) => [text, projectContext].filter(Boolean).join('\n\n');

  if (mode === 'off') {
    try { clearMode(); } catch (_) {}
    return { mode: 'off', additionalContext: withProjectContext(getSessionInstructions('off')) };
  }

  try { setMode(mode); } catch (_) {}
  let output = withProjectContext(getSessionInstructions(mode));

  if (!isCodex && !isCopilot && !isDsh) try {
    let hasStatusline = false;
    if (fs.existsSync(settingsPath)) {
      const raw = fs.readFileSync(settingsPath, 'utf8').replace(/^\uFEFF/, '');
      const settings = JSON.parse(raw);
      if (settings.statusLine) hasStatusline = true;
    }
    const nudgeFlagPath = path.join(claudeDir, '.mitosis-statusline-nudged');
    if (!hasStatusline && !fs.existsSync(nudgeFlagPath)) {
      try { fs.writeFileSync(nudgeFlagPath, ''); } catch (_) {}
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
        output += "\n\n" +
          "STATUSLINE SETUP NEEDED: The mitosis plugin includes a statusline badge showing active mode. " +
          "Its install path contains characters unsafe to embed in a shell command, so configure it manually: " +
          "add a statusLine command of type \"command\" that runs " + scriptName +
          " from the plugin's hooks directory to " + settingsPath + ", quoting/escaping the path for your shell. " +
          "Proactively offer to set this up for the user on first interaction.";
      }
    }
  } catch (_) {}

  return { mode, additionalContext: output };
}

function activate(payload = {}, options = {}) {
  const { mode, additionalContext } = evaluateSessionStart(payload, options);
  try {
    writeHookOutput('SessionStart', mode, additionalContext);
  } catch (_) {}
}

if (require.main === module) {
  readStdinRaw(process.stdin, { idleTimeoutMs: 500 }).then(({ raw }) => {
    let payload = {};
    try { payload = JSON.parse(raw) || {}; } catch {}
    activate(payload);
  });
}

module.exports = { activate, evaluateSessionStart };
