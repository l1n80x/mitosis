// mitosis — unified multi-host lifecycle & intensity mode engine
//
// Consolidates per-host capability profiles, session mode persistence,
// programmatic/CLI mode transitions, instruction rendering, and hook wire
// serialization for Claude Code, Codex, Copilot, Qoder, and DeepSeek Harness.

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createHash } = require('crypto');
const {
  DEFAULT_MODE,
  getClaudeDir,
  getDefaultMode,
  getDshDir,
  getQoderDir,
  isDeactivationCommand,
  isShellSafe,
  migrateLegacyConfig,
  normalizeMode,
  writeAtomic,
  writeDefaultMode,
} = require('./mitosis-config');
const { getEffortContext } = require('./effortMap');
const { getCodeMapContext } = require('./codeMap');

const STATE_FILE = '.mitosis-active';
const LEGACY_STATE_FILE = '.ponytail-active';

const SCOPE_FRAME = 'Intensity applies to unnecessary complexity within the full requested scope.';

const MODE_GUIDANCE = Object.freeze({
  lite: 'Point out a simpler alternative at the decision in hand and state what it saves; build the requested design when the user keeps it.',
  full: 'Compare unsettled designs by domain fit and maintenance cost; reshape an abstraction when it accumulates special cases.',
  ultra: 'Challenge costly production commitments: before adding a layer, service, dependency or schema, test whether a different model or boundary removes the need, and exercise that alternative before choosing.',
});

const USER_MODE_COMMAND_RE = /^[/@$]mitosis(?::mitosis)?(?:\s+(\S+))?(?:\s+(\S+))?(?=\s|$)/;

// Declarative host capability matrix. Every behavioral difference across hosts
// is expressed as data here so lifecycle evaluators remain free of ad-hoc host
// boolean chains.
const HOST_PROFILES = Object.freeze({
  claude: Object.freeze({
    id: 'claude',
    inlineModeSwitchGuidance: false,
    reinjectActiveModePerPrompt: false,
    statusLineNudge: true,
    envSessionIdVar: null,
    hookOutputProtocol: 'claude-hybrid',
    resolveDefaultStateDir: () => getClaudeDir(),
  }),
  codex: Object.freeze({
    id: 'codex',
    inlineModeSwitchGuidance: true,
    reinjectActiveModePerPrompt: false,
    statusLineNudge: false,
    envSessionIdVar: null,
    hookOutputProtocol: 'codex-system-badge',
    resolveDefaultStateDir: (env) => env.PLUGIN_DATA || getClaudeDir(),
  }),
  copilot: Object.freeze({
    id: 'copilot',
    inlineModeSwitchGuidance: false,
    reinjectActiveModePerPrompt: false,
    statusLineNudge: false,
    envSessionIdVar: null,
    hookOutputProtocol: 'copilot-session-only',
    // COPILOT_PLUGIN_DATA is unset under VS Code Copilot, so fall back to
    // getClaudeDir() rather than building a path from undefined.
    resolveDefaultStateDir: (env) => env.COPILOT_PLUGIN_DATA || getClaudeDir(),
  }),
  qoder: Object.freeze({
    id: 'qoder',
    inlineModeSwitchGuidance: true,
    reinjectActiveModePerPrompt: true,
    statusLineNudge: false,
    envSessionIdVar: 'QODER_SESSION_ID',
    hookOutputProtocol: 'hook-specific-json',
    resolveDefaultStateDir: () => getQoderDir(),
  }),
  dsh: Object.freeze({
    id: 'dsh',
    inlineModeSwitchGuidance: true,
    reinjectActiveModePerPrompt: false,
    statusLineNudge: false,
    envSessionIdVar: null,
    hookOutputProtocol: 'hook-specific-json',
    resolveDefaultStateDir: () => getDshDir(),
  }),
});

// mitosis: infer VS Code Copilot from CLAUDE_PLUGIN_ROOT path segments (#528);
// ceiling: install paths containing .vscode and agent-plugins;
// upgrade: remove path heuristic if VS Code Copilot begins setting COPILOT_PLUGIN_DATA.
function isVsCodeCopilotRoot(pluginRoot) {
  if (!pluginRoot) return false;
  return pluginRoot.split(/[\\/]+/).includes('agent-plugins') &&
    pluginRoot.toLowerCase().includes('.vscode');
}

function detectHostId(env = process.env) {
  if (Boolean(env.COPILOT_PLUGIN_DATA) || isVsCodeCopilotRoot(env.CLAUDE_PLUGIN_ROOT)) return 'copilot';
  if (Boolean(env.PLUGIN_DATA)) return 'codex';
  if (Boolean(env.QODER_SESSION_ID)) return 'qoder';
  if (String(env.MITOSIS_HOST || '').trim().toLowerCase() === 'dsh') return 'dsh';
  return 'claude';
}

function resolveHost(options = {}) {
  const explicitHost = typeof options?.host === 'string' ? options.host.trim().toLowerCase() : '';
  const host = explicitHost
    ? (Object.prototype.hasOwnProperty.call(HOST_PROFILES, explicitHost) ? explicitHost : 'claude')
    : detectHostId(process.env);
  const profile = HOST_PROFILES[host];
  const stateDir = options?.stateDir || profile.resolveDefaultStateDir(process.env);
  return {
    host,
    profile,
    isClaude: host === 'claude',
    isCopilot: host === 'copilot',
    isCodex: host === 'codex',
    isQoder: host === 'qoder',
    isDsh: host === 'dsh',
    stateDir,
  };
}

function getMitosisInstructions(mode) {
  const effectiveMode = normalizeMode(mode) || DEFAULT_MODE;
  if (effectiveMode === 'off') return '';
  return `MITOSIS MODE ACTIVE — level: ${effectiveMode}\n\n${SCOPE_FRAME} ${MODE_GUIDANCE[effectiveMode]}`;
}

// Core rules load natively from CLAUDE.md / host instructions, not lifecycle hooks.
function getSessionInstructions(mode) {
  if (!mode) return '';
  const normalized = normalizeMode(mode);
  if (normalized === 'off') return '';
  return getMitosisInstructions(normalized || mode);
}

// IDs are opaque host input, never path components. Hosts with envSessionIdVar
// (Qoder) supply session IDs via environment when payload omits session_id;
// older hosts without either ID retain the unscoped legacy store.
function createModeStore(payload = {}, options = {}) {
  const { profile, stateDir } = resolveHost(options);
  const envSessionId = profile.envSessionIdVar ? process.env[profile.envSessionIdVar] : null;
  const sessionId = typeof payload?.session_id === 'string' && payload.session_id
    ? payload.session_id
    : (typeof envSessionId === 'string' && envSessionId ? envSessionId : null);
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
  // session, particularly on hosts where ordinary prompts lazily initialize.
  function clearMode() {
    setMode('off');
  }

  // Reads never migrate. Known sessions never inherit a shared pre-session flag.
  function readMode() {
    try {
      return normalizeMode(fs.readFileSync(statePath, 'utf8').trim());
    } catch {
      if (fs.existsSync(path.join(directory, '.mitosis-off'))) return 'off';
      try {
        return normalizeMode(fs.readFileSync(legacyStatePath, 'utf8').trim());
      } catch {
        return null;
      }
    }
  }

  return { clearMode, readMode, setMode };
}

// Shared programmatic and CLI mode transition engine. Persists or clears the
// session's active mode and builds the host-appropriate transition notice.
function switchSessionMode(sessionId, nextMode, options = {}) {
  const mode = normalizeMode(nextMode);
  if (!mode) return null;
  const { profile, stateDir } = resolveHost(options);
  const payload = typeof sessionId === 'string' && sessionId ? { session_id: sessionId } : {};
  const store = createModeStore(payload, { ...options, host: profile.id, stateDir });

  if (mode === 'off') {
    store.clearMode();
    return { mode: 'off', notice: 'MITOSIS MODE OFF' };
  }

  store.setMode(mode);
  const header = `MITOSIS MODE CHANGED — level: ${mode}`;
  const notice = profile.inlineModeSwitchGuidance
    ? `${header}\n\n${getMitosisInstructions(mode)}`
    : header;
  return { mode, notice };
}

function maybeBuildStatusLineNudge(stateDir) {
  const settingsPath = path.join(stateDir, 'settings.json');
  try {
    let hasStatusline = false;
    if (fs.existsSync(settingsPath)) {
      const raw = fs.readFileSync(settingsPath, 'utf8').replace(/^\uFEFF/, '');
      const settings = JSON.parse(raw);
      if (settings.statusLine) hasStatusline = true;
    }
    const nudgeFlagPath = path.join(stateDir, '.mitosis-statusline-nudged');
    if (!hasStatusline && !fs.existsSync(nudgeFlagPath)) {
      try { fs.writeFileSync(nudgeFlagPath, ''); } catch {}
      const isWindows = process.platform === 'win32';
      const scriptName = isWindows ? 'mitosis-statusline.ps1' : 'mitosis-statusline.sh';
      const scriptPath = path.join(__dirname, scriptName);
      if (isShellSafe(scriptPath)) {
        const command = isWindows
          ? `powershell -ExecutionPolicy Bypass -File "${scriptPath}"`
          : `bash "${scriptPath}"`;
        const statusLineSnippet =
          '"statusLine": { "type": "command", "command": ' + JSON.stringify(command) + ' }';
        return (
          'STATUSLINE SETUP NEEDED: The mitosis plugin includes a statusline badge showing active mode ' +
          '(e.g. [MITOSIS], [MITOSIS:ULTRA]). It is not configured yet. ' +
          'To enable, add this to ' + settingsPath + ': ' +
          statusLineSnippet + ' ' +
          'Proactively offer to set this up for the user on first interaction.'
        );
      }
      return (
        'STATUSLINE SETUP NEEDED: The mitosis plugin includes a statusline badge showing active mode. ' +
        'Its install path contains characters unsafe to embed in a shell command, so configure it manually: ' +
        'add a statusLine command of type "command" that runs ' + scriptName +
        " from the plugin's hooks directory to " + settingsPath + ', quoting/escaping the path for your shell. ' +
        'Proactively offer to set this up for the user on first interaction.'
      );
    }
  } catch {}
  return '';
}

function evaluateSessionStart(payload = {}, options = {}) {
  const safePayload = payload && typeof payload === 'object' ? payload : {};
  const { profile, stateDir } = resolveHost(options);
  const { source } = safePayload;
  const { clearMode, readMode, setMode } = createModeStore(safePayload, {
    ...options,
    host: profile.id,
    stateDir,
  });
  migrateLegacyConfig();

  // Compact/resume continue the selected runtime mode; an absent flag means off.
  // Startup/clear begin a new session and therefore use the configured default.
  const mode = source === 'compact' || source === 'resume'
    ? readMode() || 'off'
    : getDefaultMode();

  // Project state on disk: open efforts and the code map, announced in every mode.
  const cwd = safePayload.cwd || process.cwd();
  const projectContext = [getEffortContext(cwd), getCodeMapContext(cwd)].filter(Boolean).join('\n\n');
  const withProjectContext = (text) => [text, projectContext].filter(Boolean).join('\n\n');

  if (mode === 'off') {
    try { clearMode(); } catch {}
    return { mode: 'off', additionalContext: withProjectContext(getSessionInstructions('off')) };
  }

  try { setMode(mode); } catch {}
  let output = withProjectContext(getSessionInstructions(mode));

  if (profile.statusLineNudge) {
    const nudge = maybeBuildStatusLineNudge(stateDir);
    if (nudge) output += '\n\n' + nudge;
  }

  return { mode, additionalContext: output };
}

function evaluateUserPrompt(data = {}, options = {}) {
  if (!data || typeof data !== 'object') return null;
  const prompt = String(data.prompt || '').trim().toLowerCase();
  const { profile, stateDir } = resolveHost(options);
  const scopedOptions = { ...options, host: profile.id, stateDir };
  const store = createModeStore(data, scopedOptions);

  const command = prompt.match(USER_MODE_COMMAND_RE);
  if (command) {
    const arg = command[1] || '';
    if (arg === 'help') return null;
    if (arg === 'default') {
      const dmode = normalizeMode(command[2]);
      if (dmode) {
        writeDefaultMode(dmode);
        return {
          mode: dmode,
          additionalContext: 'MITOSIS DEFAULT SET — new sessions start in ' + dmode + '.',
        };
      }
      return null;
    }

    if (arg === '') {
      const storedMode = store.readMode();
      const mode = storedMode || getDefaultMode();
      return {
        mode,
        additionalContext:
          'MITOSIS MODE ACTIVE — level: ' + mode +
          (storedMode ? ' (stored selection)' : ' (resolved default; no stored selection)'),
      };
    }

    const switched = switchSessionMode(data.session_id, arg, scopedOptions);
    if (!switched) return null;
    return { mode: switched.mode, additionalContext: switched.notice };
  }

  if (isDeactivationCommand(prompt)) {
    const switched = switchSessionMode(data.session_id, 'off', scopedOptions);
    return { mode: switched.mode, additionalContext: switched.notice };
  }

  if (profile.reinjectActiveModePerPrompt) {
    let currentMode = store.readMode();
    if (!currentMode) {
      currentMode = getDefaultMode();
      try { store.setMode(currentMode); } catch {}
    }
    if (currentMode && currentMode !== 'off') {
      return {
        mode: currentMode,
        additionalContext: getMitosisInstructions(currentMode),
      };
    }
  }

  return null;
}

function matchesSubagentFilter(agentType, matcherPattern = process.env.MITOSIS_SUBAGENT_MATCHER) {
  const trimmedType = String(agentType || '').trim();
  if (!trimmedType || !matcherPattern) return true;
  let matcherRe = null;
  try {
    matcherRe = new RegExp(matcherPattern, 'i');
  } catch {
    return true;
  }
  try {
    return Boolean(
      vm.runInNewContext('re.test(s)', { re: matcherRe, s: trimmedType }, { timeout: 100 }),
    );
  } catch {
    return true;
  }
}

function evaluateSubagentStart(payload = {}, options = {}) {
  const safePayload = payload && typeof payload === 'object' ? payload : {};
  const matches = matchesSubagentFilter(
    safePayload.agent_type,
    options.subagentMatcher ?? process.env.MITOSIS_SUBAGENT_MATCHER,
  );
  let inheritedMode = 'off';
  if (matches) {
    const ancestorIds = Array.isArray(options.ancestorSessionIds)
      ? options.ancestorSessionIds.filter((id) => typeof id === 'string' && id.length > 0)
      : [];
    const candidateIds = ancestorIds.length > 0
      ? ancestorIds
      : [safePayload.parent_session_id || safePayload.session_id].filter(Boolean);
    for (const sid of candidateIds) {
      const found = createModeStore({ ...safePayload, session_id: sid }, options).readMode();
      if (found) {
        inheritedMode = found;
        break;
      }
    }
    if (candidateIds.length === 0) {
      inheritedMode = createModeStore(safePayload, options).readMode() || 'off';
    }
  }
  return {
    mode: inheritedMode,
    additionalContext: getSessionInstructions(inheritedMode),
  };
}

function formatHookOutput(event, mode, context = '', options = {}) {
  const { profile } = resolveHost(options);
  switch (profile.hookOutputProtocol) {
    case 'copilot-session-only':
      return JSON.stringify(event === 'SessionStart' && context ? { additionalContext: context } : {});
    case 'codex-system-badge': {
      const safeMode = String(mode || 'off');
      const output = { systemMessage: `MITOSIS:${safeMode.toUpperCase()}` };
      if (context) {
        output.hookSpecificOutput = {
          hookEventName: event,
          additionalContext: context,
        };
      }
      return JSON.stringify(output);
    }
    case 'hook-specific-json': {
      const output = {};
      if (context) {
        output.hookSpecificOutput = {
          hookEventName: event,
          additionalContext: context,
        };
      }
      return JSON.stringify(output);
    }
    case 'claude-hybrid':
    default:
      if (event === 'SubagentStart') {
        return JSON.stringify({
          hookSpecificOutput: { hookEventName: event, additionalContext: context },
        });
      }
      return context || '';
  }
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
    try { process.stdout.write(text); } catch {}
  }
}

function writeHookOutput(event, mode, context = '', options = {}) {
  writeOut(formatHookOutput(event, mode, context, options));
}

function renderStatuslineBadge(payload = {}, options = {}) {
  const mode = createModeStore(payload, options).readMode();
  if (!mode || mode === 'off') return '';
  const color = mode === 'ultra' ? 173 : 108;
  const suffix = mode === 'full' ? '' : ':' + mode.toUpperCase();
  return `\x1b[38;5;${color}m[MITOSIS${suffix}]\x1b[0m`;
}

module.exports = {
  HOST_PROFILES,
  MODE_GUIDANCE,
  SCOPE_FRAME,
  createModeStore,
  detectHostId,
  evaluateSessionStart,
  evaluateSubagentStart,
  evaluateUserPrompt,
  formatHookOutput,
  getMitosisInstructions,
  getSessionInstructions,
  isVsCodeCopilotRoot,
  matchesSubagentFilter,
  renderStatuslineBadge,
  resolveHost,
  setOutputSink,
  switchSessionMode,
  writeHookOutput,
};
