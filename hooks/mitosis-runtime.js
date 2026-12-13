const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const { getClaudeDir, getQoderDir, getDshDir, normalizeMode, writeAtomic } = require('./mitosis-config');
const { readStdinRaw } = require('./hookInput');

const STATE_FILE = '.mitosis-active';
const LEGACY_STATE_FILE = '.ponytail-active';

// mitosis: VS Code Copilot never sets COPILOT_PLUGIN_DATA — it only injects
// CLAUDE_PLUGIN_ROOT, pointed at an install path under .vscode/agent-plugins/
// (#528). Without this fallback isCopilot was false, so mitosis assumed
// native Claude Code and emitted the statusline nudge, which VS Code Copilot
// doesn't read.
function isVsCodeCopilotRoot(pluginRoot) {
  if (!pluginRoot) return false;
  return pluginRoot.split(/[\\/]+/).includes('agent-plugins') &&
    pluginRoot.toLowerCase().includes('.vscode');
}

function resolveHost(options = {}) {
  const explicitHost = typeof options?.host === 'string' ? options.host.trim().toLowerCase() : '';
  const isCopilot = explicitHost
    ? explicitHost === 'copilot'
    : (Boolean(process.env.COPILOT_PLUGIN_DATA) || isVsCodeCopilotRoot(process.env.CLAUDE_PLUGIN_ROOT));
  const isCodex = explicitHost
    ? explicitHost === 'codex'
    : (!isCopilot && Boolean(process.env.PLUGIN_DATA));
  const isQoder = explicitHost
    ? explicitHost === 'qoder'
    : (!isCopilot && !isCodex && Boolean(process.env.QODER_SESSION_ID));
  const isDsh = explicitHost
    ? explicitHost === 'dsh'
    : (!isCopilot && !isCodex && !isQoder && String(process.env.MITOSIS_HOST || '').trim().toLowerCase() === 'dsh');

  let stateDir = options?.stateDir || getClaudeDir();
  if (!options?.stateDir) {
    if (isCodex) stateDir = process.env.PLUGIN_DATA || getClaudeDir();
    // COPILOT_PLUGIN_DATA is unset under VS Code Copilot, so fall back to
    // getClaudeDir() rather than building a path from undefined.
    if (isCopilot) stateDir = process.env.COPILOT_PLUGIN_DATA || getClaudeDir();
    if (isQoder) stateDir = getQoderDir();
    if (isDsh) stateDir = getDshDir();
  }
  return { isCopilot, isCodex, isQoder, isDsh, stateDir };
}

// IDs are opaque host input, never path components. Qoder supplies its ID via
// environment; older hosts without either ID retain the unscoped legacy store.
function createModeStore(payload = {}, options = {}) {
  const { isQoder, stateDir } = resolveHost(options);
  const sessionId = typeof payload?.session_id === 'string' && payload.session_id
    ? payload.session_id
    : isQoder ? process.env.QODER_SESSION_ID : null;
  const directory = sessionId
    ? path.join(stateDir, '.mitosis-sessions', createHash('sha256').update(sessionId).digest('hex'))
    : stateDir;
  const statePath = path.join(directory, STATE_FILE);
  const legacyStatePath = path.join(directory, LEGACY_STATE_FILE);

  function setMode(mode) {
    try {
      writeAtomic(statePath, mode);
    } catch {
      // State persistence is best-effort; never block hook execution.
    }
  }

  // Explicit off distinguishes a selected disabled mode from an uninitialized
  // session, particularly on Qoder where each ordinary prompt can initialize.
  function clearMode() {
    setMode('off');
  }

  // Reads never migrate. Known sessions never inherit a shared pre-session flag.
  function readMode() {
    try {
      return normalizeMode(fs.readFileSync(statePath, 'utf8').trim());
    } catch (e) {
      if (fs.existsSync(path.join(directory, '.mitosis-off'))) return 'off';
      try {
        return normalizeMode(fs.readFileSync(legacyStatePath, 'utf8').trim());
      } catch (_) {
        return null;
      }
    }
  }

  return { clearMode, readMode, setMode };
}

let outputSink = null;
function setOutputSink(sink) {
  outputSink = typeof sink === 'function' ? sink : null;
}

// Synchronous stdout write (#1043, #1112): lifecycle hooks exit right after
// emitting JSON, and an async pipe write on macOS/Windows can drop pending bytes.
function writeOut(text) {
  if (!text) return;
  if (outputSink) {
    outputSink(text);
    return;
  }
  try {
    fs.writeSync(1, text);
  } catch (err) {
    if (err && (err.code === 'EPIPE' || err.code === 'EBADF')) return;
    try { process.stdout.write(text); } catch (_) {}
  }
}

function writeHookOutput(event, mode, context = '') {
  const { isCopilot, isCodex, isQoder, isDsh } = resolveHost();
  if (isCopilot) {
    // Copilot reads additionalContext on SessionStart; ignores output elsewhere.
    writeOut(JSON.stringify(
      event === 'SessionStart' && context ? { additionalContext: context } : {}));
    return;
  }
  if (isCodex) {
    const output = { systemMessage: `MITOSIS:${mode.toUpperCase()}` };
    if (context) {
      output.hookSpecificOutput = {
        hookEventName: event,
        additionalContext: context,
      };
    }
    writeOut(JSON.stringify(output));
    return;
  }
  if (isQoder || isDsh) {
    // Qoder and DeepSeek Harness (dsh-hook-protocol): hookSpecificOutput JSON
    // without systemMessage. Raw plain-text stdout is ignored by dsh-hook-protocol
    // on exit 0; structured hookSpecificOutput injects additionalContext cleanly.
    const output = {};
    if (context) {
      output.hookSpecificOutput = {
        hookEventName: event,
        additionalContext: context,
      };
    }
    writeOut(JSON.stringify(output));
    return;
  }
  // Native Claude: SessionStart accepts raw stdout, but SubagentStart needs the
  // hookSpecificOutput JSON form or the context is dropped.
  if (event === 'SubagentStart') {
    writeOut(JSON.stringify(
      { hookSpecificOutput: { hookEventName: event, additionalContext: context } }));
    return;
  }
  writeOut(context);
}

// Both shell entrypoints use the same readonly resolver as lifecycle hooks.
// Statusline stdin includes session_id; no ID retains legacy-host behavior.
if (require.main === module && process.argv[2] === '--statusline') {
  readStdinRaw(process.stdin, { idleTimeoutMs: 500 }).then(({ raw }) => {
    let payload = {};
    try { payload = JSON.parse(raw) || {}; } catch (_) {}
    const mode = createModeStore(payload).readMode();
    if (!mode || mode === 'off') return;
    const color = mode === 'ultra' ? 173 : 108;
    const suffix = mode === 'full' ? '' : ':' + mode.toUpperCase();
    try { process.stdout.write(`\x1b[38;5;${color}m[MITOSIS${suffix}]\x1b[0m`); } catch (_) {}
  });
}

module.exports = {
  createModeStore,
  resolveHost,
  setOutputSink,
  get isCodex() { return resolveHost().isCodex; },
  get isCopilot() { return resolveHost().isCopilot; },
  get isQoder() { return resolveHost().isQoder; },
  get isDsh() { return resolveHost().isDsh; },
  writeHookOutput,
};
