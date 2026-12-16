#!/usr/bin/env node

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { createHash } = require('crypto');
function sessionFlag(dir, id) {
  return path.join(dir, '.mitosis-sessions', createHash('sha256').update(id).digest('hex'), '.mitosis-active');
}

const root = path.join(__dirname, '..');

// isShellSafe gates the statusline setup snippet (issue #200): ordinary install
// paths pass, paths carrying shell metacharacters are rejected so they never get
// embedded in a shell command.
const { DEFAULT_MODE, getDefaultMode, isShellSafe, migrateLegacyConfig, writeDefaultMode } = require('../hooks/mitosis-config');
assert.equal(isShellSafe('C:\\Users\\x\\.claude\\plugins\\mitosis\\hooks\\mitosis-statusline.ps1'), true);
assert.equal(isShellSafe('/home/u/.claude/plugins/mitosis/hooks/mitosis-statusline.sh'), true);
assert.equal(isShellSafe('/tmp/a"&calc.exe&"/x.sh'), false);
assert.equal(isShellSafe('/tmp/$(calc)/x.sh'), false);
assert.equal(isShellSafe('/tmp/a;rm -rf/x.sh'), false);

// A renamed installation must preserve the user's old default once, then use
// the new config path. Review remains session-only during migration.
const migrationHome = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-config-migration-'));
const migrationXdg = path.join(migrationHome, '.config');
const legacyConfigDir = path.join(migrationXdg, 'ponytail');
fs.mkdirSync(legacyConfigDir, { recursive: true });
fs.writeFileSync(path.join(legacyConfigDir, 'config.json'), JSON.stringify({ defaultMode: 'off', quietStartup: true }));
const previousMigrationXdg = process.env.XDG_CONFIG_HOME;
const previousMitosisDefault = process.env.MITOSIS_DEFAULT_MODE;
const previousPonytailDefault = process.env.PONYTAIL_DEFAULT_MODE;
process.env.XDG_CONFIG_HOME = migrationXdg;
delete process.env.MITOSIS_DEFAULT_MODE;
delete process.env.PONYTAIL_DEFAULT_MODE;
assert.equal(getDefaultMode(), 'off');
assert.equal(fs.existsSync(path.join(migrationXdg, 'mitosis', 'config.json')), false, 'default resolution is read-only');
migrateLegacyConfig();
assert.equal(JSON.parse(fs.readFileSync(path.join(migrationXdg, 'mitosis', 'config.json'), 'utf8')).defaultMode, 'off');
fs.rmSync(path.join(migrationXdg, 'mitosis'), { recursive: true, force: true });
process.env.PONYTAIL_DEFAULT_MODE = 'lite';
assert.equal(getDefaultMode(), 'lite');
fs.rmSync(path.join(migrationXdg, 'mitosis'), { recursive: true, force: true });
process.env.PONYTAIL_DEFAULT_MODE = 'review';
assert.equal(getDefaultMode(), 'off', 'a retired or unknown env value reads as no selection');
process.env.PONYTAIL_QUIET_STARTUP = '1';
assert.equal(require('../hooks/mitosis-config').getQuietStartup(), true);
process.env.PONYTAIL_HIDE_STATUS = '1';
assert.equal(require('../hooks/mitosis-config').getHideStatus(), true);
delete process.env.PONYTAIL_QUIET_STARTUP;
delete process.env.PONYTAIL_HIDE_STATUS;
if (previousMigrationXdg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = previousMigrationXdg;
if (previousMitosisDefault === undefined) delete process.env.MITOSIS_DEFAULT_MODE; else process.env.MITOSIS_DEFAULT_MODE = previousMitosisDefault;
if (previousPonytailDefault === undefined) delete process.env.PONYTAIL_DEFAULT_MODE; else process.env.PONYTAIL_DEFAULT_MODE = previousPonytailDefault;
fs.rmSync(migrationHome, { recursive: true, force: true });

function run(script, env, input = '') {
  return spawnSync(process.execPath, [path.join(root, 'hooks', script)], {
    cwd: temp,
    env: {
      ...process.env,
      CLAUDE_PLUGIN_ROOT: '', PLUGIN_DATA: '', COPILOT_PLUGIN_DATA: '', QODER_SESSION_ID: '',
      MITOSIS_DEFAULT_MODE: '', PONYTAIL_DEFAULT_MODE: '', MITOSIS_SUBAGENT_MATCHER: '',
      XDG_CONFIG_HOME: path.join(env.HOME || temp, '.config'),
      ...env,
    },
    input,
    encoding: 'utf8',
  });
}

const runtimeMod = require('../hooks/mitosis-runtime');
const trackerMod = require('../hooks/mitosis-mode-tracker');
const activateMod = require('../hooks/mitosis-activate');
const subagentMod = require('../hooks/mitosis-subagent');

// In-process runner for high-cardinality state-machine matrix loops (identical
// env isolation + stdout capture without 1,700+ cold V8 startups). Process/pipe
// boundary tests continue using real spawnSync via run().
function runInProcess(script, env, input = '') {
  const merged = {
    ...process.env,
    CLAUDE_PLUGIN_ROOT: '', PLUGIN_DATA: '', COPILOT_PLUGIN_DATA: '', QODER_SESSION_ID: '',
    MITOSIS_DEFAULT_MODE: '', PONYTAIL_DEFAULT_MODE: '', MITOSIS_SUBAGENT_MATCHER: '',
    MITOSIS_HOST: '', DSH_HOME: '', DSH_CONFIG_HOME: '', DSH_CONFIG_DIR: '',
    XDG_CONFIG_HOME: path.join(env.HOME || temp, '.config'),
    ...env,
  };
  const saved = {};
  const keys = new Set([...Object.keys(process.env), ...Object.keys(merged)]);
  for (const k of keys) {
    saved[k] = Object.prototype.hasOwnProperty.call(process.env, k) ? process.env[k] : undefined;
    if (merged[k] === undefined) delete process.env[k];
    else process.env[k] = String(merged[k]);
  }
  const chunks = [];
  runtimeMod.setOutputSink((t) => chunks.push(t));
  try {
    if (script === 'mitosis-mode-tracker.js') {
      trackerMod.handleInput(input);
    } else if (script === 'mitosis-activate.js') {
      let payload = {};
      try { payload = JSON.parse(input) || {}; } catch {}
      if (payload && typeof payload === 'object' && !payload.cwd) payload = { ...payload, cwd: temp };
      activateMod.activate(payload);
    } else if (script === 'mitosis-subagent.js') {
      subagentMod.handleSubagent(input);
    } else {
      throw new Error('Unsupported in-process script: ' + script);
    }
    return { status: 0, stdout: chunks.join(''), stderr: '' };
  } catch (err) {
    return { status: 1, stdout: chunks.join(''), stderr: String(err && err.stack || err) };
  } finally {
    runtimeMod.setOutputSink(null);
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

// Keep the base env clean so the default-dir / native-Claude checks are
// deterministic; the CLAUDE_CONFIG_DIR and codex/copilot cases set these
// explicitly where needed. run() spreads process.env, so a PLUGIN_DATA /
// COPILOT_PLUGIN_DATA leaked from the dev or CI shell would otherwise steer
// writeHookOutput into the wrong branch and mis-fire the native assertions.
delete process.env.CLAUDE_CONFIG_DIR;
delete process.env.PLUGIN_DATA;
delete process.env.COPILOT_PLUGIN_DATA;
// A leaked subagent matcher would scope the inject-into-every-subagent assertions.
delete process.env.MITOSIS_SUBAGENT_MATCHER;
delete process.env.QODER_SESSION_ID;

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-hooks-'));
// Runs on normal exit and on assertion-throw exit; force makes it idempotent.
process.on('exit', () => fs.rmSync(temp, { recursive: true, force: true }));

const home = path.join(temp, 'home');
const pluginData = path.join(temp, 'plugin-data');
fs.mkdirSync(home, { recursive: true });

// USERPROFILE alongside HOME: os.homedir() reads USERPROFILE on Windows, HOME on POSIX.
const codexEnv = {
  HOME: home,
  USERPROFILE: home,
  PLUGIN_DATA: pluginData,
  MITOSIS_DEFAULT_MODE: 'ultra',
};
const codexState = path.join(pluginData, '.mitosis-active');

let result = run('mitosis-activate.js', codexEnv);
assert.equal(result.status, 0, result.stderr);
assert.equal(fs.readFileSync(codexState, 'utf8'), 'ultra');
let output = JSON.parse(result.stdout);
assert.equal(output.systemMessage, 'MITOSIS:ULTRA');
assert.equal(output.additionalContext, undefined, 'Codex must not emit additionalContext at top level (#573)');
assert.equal(output.hookSpecificOutput.hookEventName, 'SessionStart');
assert.match(
  output.hookSpecificOutput.additionalContext,
  /MITOSIS MODE ACTIVE — level: ultra/,
);

result = run(
  'mitosis-mode-tracker.js',
  codexEnv,
  JSON.stringify({ prompt: '@mitosis lite' }),
);
assert.equal(result.status, 0, result.stderr);
assert.equal(fs.readFileSync(codexState, 'utf8'), 'lite');
output = JSON.parse(result.stdout);
assert.equal(output.systemMessage, 'MITOSIS:LITE');

// Querying bare @mitosis should report the active level ('lite') without resetting it to default ('ultra')
result = run(
  'mitosis-mode-tracker.js',
  codexEnv,
  JSON.stringify({ prompt: '@mitosis' }),
);
assert.equal(result.status, 0, result.stderr);
assert.equal(fs.readFileSync(codexState, 'utf8'), 'lite');
output = JSON.parse(result.stdout);
assert.equal(output.additionalContext, undefined, 'Codex must not emit additionalContext at top level (#573)');
assert.equal(output.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
assert.match(
  output.hookSpecificOutput.additionalContext,
  /MITOSIS MODE ACTIVE — level: lite/,
);

result = run(
  'mitosis-mode-tracker.js',
  codexEnv,
  JSON.stringify({ prompt: 'normal mode' }),
);
assert.equal(result.status, 0, result.stderr);
assert.equal(fs.readFileSync(codexState, 'utf8'), 'off');
output = JSON.parse(result.stdout);
assert.equal(output.systemMessage, 'MITOSIS:OFF');

// A request that merely mentions "normal mode" must not deactivate mitosis.
result = run('mitosis-mode-tracker.js', codexEnv, JSON.stringify({ prompt: '@mitosis lite' }));
assert.equal(result.status, 0, result.stderr);
assert.equal(fs.readFileSync(codexState, 'utf8'), 'lite');

result = run(
  'mitosis-mode-tracker.js',
  codexEnv,
  JSON.stringify({ prompt: 'add a normal mode toggle next to dark mode' }),
);
assert.equal(result.status, 0, result.stderr);
assert.equal(
  fs.readFileSync(codexState, 'utf8'),
  'lite',
  'incidental "normal mode" in a request must not turn mitosis off',
);

const claudeEnv = {
  HOME: home,
  USERPROFILE: home,
  MITOSIS_DEFAULT_MODE: 'full',
};
delete claudeEnv.PLUGIN_DATA;

result = run('mitosis-activate.js', claudeEnv);
assert.equal(result.status, 0, result.stderr);
assert.equal(
  fs.readFileSync(path.join(home, '.claude', '.mitosis-active'), 'utf8'),
  'full',
);

// CLAUDE_CONFIG_DIR overrides ~/.claude for the flag file (issue #34).
const home2 = path.join(temp, 'home2');
fs.mkdirSync(home2, { recursive: true });
const customConfigDir = path.join(temp, 'custom-claude');
result = run('mitosis-activate.js', {
  HOME: home2,
  USERPROFILE: home2,
  CLAUDE_CONFIG_DIR: customConfigDir,
  MITOSIS_DEFAULT_MODE: 'lite',
});
assert.equal(result.status, 0, result.stderr);
assert.equal(
  fs.readFileSync(path.join(customConfigDir, '.mitosis-active'), 'utf8'),
  'lite',
);
assert.equal(
  fs.existsSync(path.join(home2, '.claude', '.mitosis-active')),
  false,
  'flag must not land in ~/.claude when CLAUDE_CONFIG_DIR is set',
);
// The statusline setup nudge must point at the configured settings.json, not a
// hardcoded ~/.claude (issue #250).
assert.ok(
  result.stdout.includes(path.join(customConfigDir, 'settings.json')),
  'statusline nudge must reference the CLAUDE_CONFIG_DIR settings.json',
);

// #483: the statusline nudge fires at most once — after it writes its flag, a
// later session stays silent instead of re-nagging on every start.
assert.ok(
  fs.existsSync(path.join(customConfigDir, '.mitosis-statusline-nudged')),
  'first nudge must write the once-only flag (#483)',
);
const secondNudge = run('mitosis-activate.js', {
  HOME: home2,
  USERPROFILE: home2,
  CLAUDE_CONFIG_DIR: customConfigDir,
  MITOSIS_DEFAULT_MODE: 'lite',
});
assert.equal(secondNudge.status, 0, secondNudge.stderr);
assert.ok(
  !secondNudge.stdout.includes('STATUSLINE SETUP NEEDED'),
  'nudge must not repeat once the flag file exists (#483)',
);

const copilotData = path.join(temp, 'copilot-data');
const codexData = path.join(temp, 'codex-data-shadow');
result = run('mitosis-activate.js', {
  HOME: home,
  USERPROFILE: home,
  COPILOT_PLUGIN_DATA: copilotData,
  PLUGIN_DATA: codexData,
  MITOSIS_DEFAULT_MODE: 'full',
});
assert.equal(result.status, 0, result.stderr);
assert.equal(fs.readFileSync(path.join(copilotData, '.mitosis-active'), 'utf8'), 'full');
assert.equal(
  fs.existsSync(path.join(codexData, '.mitosis-active')),
  false,
  'copilot hooks must not write mode state to codex PLUGIN_DATA',
);
output = JSON.parse(result.stdout);
assert.match(output.additionalContext, /MITOSIS MODE ACTIVE — level: full/);

// VS Code Copilot never sets COPILOT_PLUGIN_DATA — it only injects
// CLAUDE_PLUGIN_ROOT pointed at an agent-plugins/.../.vscode install path
// (#528). Without a fallback, isCopilot was false, so mitosis assumed
// native Claude Code and emitted the statusline nudge — noise, since VS
// Code Copilot doesn't read Claude's statusLine setting.
const vscodeHome = path.join(temp, 'vscode-copilot-home');
const vscodePluginRoot = path.join(
  vscodeHome, '.vscode', 'agent-plugins', 'github.com', 'DietrichGebert', 'mitosis', 'hooks',
);
fs.mkdirSync(vscodeHome, { recursive: true });
result = run('mitosis-activate.js', {
  HOME: vscodeHome,
  USERPROFILE: vscodeHome,
  CLAUDE_PLUGIN_ROOT: vscodePluginRoot,
  MITOSIS_DEFAULT_MODE: 'full',
});
assert.equal(result.status, 0, result.stderr);
assert.ok(
  !result.stdout.includes('STATUSLINE SETUP NEEDED'),
  'VS Code Copilot (detected via CLAUDE_PLUGIN_ROOT) must not get the Claude-only statusline nudge',
);
// isCopilot must still resolve a state dir even though COPILOT_PLUGIN_DATA
// is unset under VS Code — falling back to ~/.claude, not crashing on an
// undefined path.
assert.equal(
  fs.readFileSync(path.join(vscodeHome, '.claude', '.mitosis-active'), 'utf8'),
  'full',
  'VS Code Copilot must persist mode state under getClaudeDir(), not a path built from the unset COPILOT_PLUGIN_DATA',
);

result = run(
  'mitosis-mode-tracker.js',
  {
    HOME: home,
    USERPROFILE: home,
    COPILOT_PLUGIN_DATA: copilotData,
    PLUGIN_DATA: codexData,
  },
  JSON.stringify({ prompt: '/mitosis ultra' }),
);
assert.equal(result.status, 0, result.stderr);
assert.equal(fs.readFileSync(path.join(copilotData, '.mitosis-active'), 'utf8'), 'ultra');
assert.equal(
  fs.existsSync(path.join(codexData, '.mitosis-active')),
  false,
  'copilot mode tracker must keep codex PLUGIN_DATA untouched',
);
output = JSON.parse(result.stdout);
assert.deepEqual(output, {});

// SubagentStart hook: when mitosis mode is active it injects the ruleset into
// each subagent (issue #252). Native Claude must get the hookSpecificOutput JSON
// form, not raw stdout, or the context is dropped.
const subHome = path.join(temp, 'sub-home');
const subFlag = path.join(subHome, '.claude', '.mitosis-active');
fs.mkdirSync(path.dirname(subFlag), { recursive: true });
const subEnv = { HOME: subHome, USERPROFILE: subHome };

fs.writeFileSync(subFlag, 'full');
result = run('mitosis-subagent.js', subEnv);
assert.equal(result.status, 0, result.stderr);
output = JSON.parse(result.stdout);
assert.equal(output.hookSpecificOutput.hookEventName, 'SubagentStart');
assert.match(
  output.hookSpecificOutput.additionalContext,
  /MITOSIS MODE ACTIVE — level: full/,
);

// No flag: core rules load natively; omit engineering-mode guidance.
fs.unlinkSync(subFlag);
result = run('mitosis-subagent.js', subEnv);
assert.equal(result.status, 0, result.stderr);
assert.equal(JSON.parse(result.stdout).hookSpecificOutput.additionalContext, '');
assert.doesNotMatch(result.stdout, /MITOSIS MODE ACTIVE/);

// Codex shares claude-codex-hooks.json, so SubagentStart is reachable under Codex
// too — assert the codex branch emits the badge plus hookSpecificOutput.
const subCodex = path.join(temp, 'sub-codex');
fs.mkdirSync(subCodex, { recursive: true });
fs.writeFileSync(path.join(subCodex, '.mitosis-active'), 'full');
result = run('mitosis-subagent.js', { HOME: subHome, USERPROFILE: subHome, PLUGIN_DATA: subCodex });
assert.equal(result.status, 0, result.stderr);
output = JSON.parse(result.stdout);
assert.equal(output.systemMessage, 'MITOSIS:FULL');
assert.equal(output.additionalContext, undefined, 'Codex must not emit additionalContext at top level (#573)');
assert.equal(output.hookSpecificOutput.hookEventName, 'SubagentStart');
assert.match(output.hookSpecificOutput.additionalContext, /MITOSIS MODE ACTIVE — level: full/);

// SubagentStart scoping (issue #506): MITOSIS_SUBAGENT_MATCHER limits the
// injection to agent types whose name matches the regex. Unset keeps the
// inject-into-every-subagent behavior asserted above. The matcher is
// case-insensitive and unanchored, and every uncertain case fails open.
const scopeHome = path.join(temp, 'scope-home');
const scopeFlag = path.join(scopeHome, '.claude', '.mitosis-active');
fs.mkdirSync(path.dirname(scopeFlag), { recursive: true });
fs.writeFileSync(scopeFlag, 'full');
const scopeEnv = { HOME: scopeHome, USERPROFILE: scopeHome };

// Matching agent_type → inject; the match is case-insensitive.
result = run(
  'mitosis-subagent.js',
  { ...scopeEnv, MITOSIS_SUBAGENT_MATCHER: 'general|plan' },
  JSON.stringify({ agent_type: 'General-purpose' }),
);
assert.equal(result.status, 0, result.stderr);
output = JSON.parse(result.stdout);
assert.equal(output.hookSpecificOutput.hookEventName, 'SubagentStart');
assert.match(output.hookSpecificOutput.additionalContext, /MITOSIS MODE ACTIVE — level: full/);

// A rejected agent type receives no mode guidance or duplicate core rules.
result = run(
  'mitosis-subagent.js',
  { ...scopeEnv, MITOSIS_SUBAGENT_MATCHER: 'general|plan' },
  JSON.stringify({ agent_type: 'Explore' }),
);
assert.equal(result.status, 0, result.stderr);
assert.equal(JSON.parse(result.stdout).hookSpecificOutput.additionalContext, '');
assert.doesNotMatch(result.stdout, /MITOSIS MODE ACTIVE/);

// Anchored regex → exact match only; a superset name is rejected.
result = run(
  'mitosis-subagent.js',
  { ...scopeEnv, MITOSIS_SUBAGENT_MATCHER: '^general$' },
  JSON.stringify({ agent_type: 'general-purpose' }),
);
assert.equal(result.status, 0, result.stderr);
assert.equal(JSON.parse(result.stdout).hookSpecificOutput.additionalContext, '');
assert.doesNotMatch(result.stdout, /MITOSIS MODE ACTIVE/);

// Matcher set but agent_type absent → the platform didn't report it; fail
// open and inject rather than silently dropping the persona (issue #252).
result = run(
  'mitosis-subagent.js',
  { ...scopeEnv, MITOSIS_SUBAGENT_MATCHER: 'general' },
  JSON.stringify({}),
);
assert.equal(result.status, 0, result.stderr);
output = JSON.parse(result.stdout);
assert.match(output.hookSpecificOutput.additionalContext, /MITOSIS MODE ACTIVE — level: full/);

// Invalid regex → must not crash; fall back to injecting everywhere.
result = run(
  'mitosis-subagent.js',
  { ...scopeEnv, MITOSIS_SUBAGENT_MATCHER: '(' },
  JSON.stringify({ agent_type: 'anything' }),
);
assert.equal(result.status, 0, result.stderr);
output = JSON.parse(result.stdout);
assert.equal(output.hookSpecificOutput.hookEventName, 'SubagentStart');

// The default (no matcher) path consumes session metadata with bounded stdin
// fallback. Empty stdin still supports older hosts that supply no payload (#443).
result = run('mitosis-subagent.js', scopeEnv, '');
assert.equal(result.status, 0, result.stderr);
output = JSON.parse(result.stdout);
assert.match(output.hookSpecificOutput.additionalContext, /MITOSIS MODE ACTIVE — level: full/);

// Qoder: no SessionStart event, so UserPromptSubmit does double duty —
// it activates the default mode on first prompt (writes flag), then injects
// the ruleset via additionalContext on every prompt. Output is
// hookSpecificOutput JSON (same shape as Codex minus systemMessage).
const qoderHome = path.join(temp, 'qoder-home');
const qoderState = sessionFlag(path.join(qoderHome, '.qoder'), 'test-session-123');
fs.mkdirSync(qoderHome, { recursive: true });

const qoderEnv = {
  HOME: qoderHome,
  USERPROFILE: qoderHome,
  QODER_SESSION_ID: 'test-session-123',
  MITOSIS_DEFAULT_MODE: 'full',
};

// First prompt: no flag file yet → mode-tracker initializes from default,
// writes flag, and injects the ruleset.
result = run(
  'mitosis-mode-tracker.js',
  qoderEnv,
  JSON.stringify({ prompt: 'write a function' }),
);
assert.equal(result.status, 0, result.stderr);
assert.equal(fs.readFileSync(qoderState, 'utf8'), 'full');
output = JSON.parse(result.stdout);
assert.equal(output.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
assert.match(
  output.hookSpecificOutput.additionalContext,
  /MITOSIS MODE ACTIVE — level: full/,
);

// /mitosis ultra: mode tracker updates flag and injects ultra ruleset.
result = run(
  'mitosis-mode-tracker.js',
  qoderEnv,
  JSON.stringify({ prompt: '/mitosis ultra' }),
);
assert.equal(result.status, 0, result.stderr);
assert.equal(fs.readFileSync(qoderState, 'utf8'), 'ultra');
output = JSON.parse(result.stdout);
assert.match(
  output.hookSpecificOutput.additionalContext,
  /MITOSIS MODE CHANGED — level: ultra/,
);

// "stop mitosis": deactivates, clears flag, no ruleset output.
result = run(
  'mitosis-mode-tracker.js',
  qoderEnv,
  JSON.stringify({ prompt: 'stop mitosis' }),
);
assert.equal(result.status, 0, result.stderr);
assert.equal(fs.readFileSync(qoderState, 'utf8'), 'off', 'off must persist across subsequent Qoder prompts');
output = JSON.parse(result.stdout);
assert.equal(output.hookSpecificOutput.additionalContext, 'MITOSIS MODE OFF');

// Subagent injection via PreToolUse (task|Task matcher): when mitosis is
// active, the subagent hook injects the ruleset. Qoder shares the same
// mitosis-subagent.js script; the isQoder branch outputs hookSpecificOutput
// JSON instead of raw stdout.
fs.writeFileSync(qoderState, 'full');
result = run('mitosis-subagent.js', qoderEnv);
assert.equal(result.status, 0, result.stderr);
output = JSON.parse(result.stdout);
assert.equal(output.hookSpecificOutput.hookEventName, 'SubagentStart');
assert.match(
  output.hookSpecificOutput.additionalContext,
  /MITOSIS MODE ACTIVE — level: full/,
);
// writeDefaultMode must merge into existing config, not overwrite it (#490).
const mergeHome = path.join(temp, 'merge-home');
const mergeConfigDir = path.join(mergeHome, '.config', 'mitosis');
fs.mkdirSync(mergeConfigDir, { recursive: true });
const mergeConfigPath = path.join(mergeConfigDir, 'config.json');
fs.writeFileSync(mergeConfigPath, JSON.stringify({ defaultMode: 'full', customSetting: 42 }, null, 2));

const prevXdg = process.env.XDG_CONFIG_HOME;
process.env.XDG_CONFIG_HOME = path.join(mergeHome, '.config');
try {
  writeDefaultMode('ultra');
  const merged = JSON.parse(fs.readFileSync(mergeConfigPath, 'utf8'));
  assert.equal(merged.defaultMode, 'ultra', 'writeDefaultMode must update defaultMode');
  assert.equal(merged.customSetting, 42, 'writeDefaultMode must preserve existing config fields');
} finally {
  if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = prevXdg;
}

// #329: `/mitosis default <mode>` persists the default to config (survives
// restart), while a plain switch stays session-scoped and never touches config.
const defHome = path.join(temp, 'default-cmd-home');
const defEnv = { HOME: defHome, USERPROFILE: defHome, XDG_CONFIG_HOME: path.join(defHome, '.config') };
const defConfig = path.join(defHome, '.config', 'mitosis', 'config.json');
const defFlag = path.join(defHome, '.claude', '.mitosis-active');

result = run('mitosis-mode-tracker.js', defEnv, JSON.stringify({ prompt: '/mitosis default lite' }));
assert.equal(result.status, 0, result.stderr);
assert.equal(JSON.parse(fs.readFileSync(defConfig, 'utf8')).defaultMode, 'lite', '/mitosis default must persist the default');
assert.equal(fs.existsSync(defFlag), false, '/mitosis default must not change the session mode');

// A plain switch is transient: sets the session flag, leaves the default alone.
result = run('mitosis-mode-tracker.js', defEnv, JSON.stringify({ prompt: '/mitosis ultra' }));
assert.equal(result.status, 0, result.stderr);
assert.equal(fs.readFileSync(defFlag, 'utf8'), 'ultra', 'plain switch must set the session mode');
assert.equal(JSON.parse(fs.readFileSync(defConfig, 'utf8')).defaultMode, 'lite', 'plain switch must not persist the default');

// Unknown values (including the retired `review` flag) are not defaults: the
// command is ignored and the config stays unchanged.
for (const bad of ['review', 'loud', '']) {
  result = run('mitosis-mode-tracker.js', defEnv, JSON.stringify({ prompt: `/mitosis default ${bad}`.trimEnd() }));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(fs.readFileSync(defConfig, 'utf8')).defaultMode, 'lite', `'${bad}' must not be accepted as a default`);
  assert.doesNotMatch(result.stdout, /MITOSIS DEFAULT SET/);
}

// The config functions refuse unknown values too, not only the tracker command
// path: writing is a no-op, and a stray MITOSIS_DEFAULT_MODE=review falls back
// to the built-in default.
const revHome = path.join(temp, 'review-default-home');
const revConfigDir = path.join(revHome, '.config', 'mitosis');
fs.mkdirSync(revConfigDir, { recursive: true });
const revConfigPath = path.join(revConfigDir, 'config.json');
fs.writeFileSync(revConfigPath, JSON.stringify({ defaultMode: 'lite' }, null, 2));

const prevXdgRev = process.env.XDG_CONFIG_HOME;
const prevEnvModeRev = process.env.MITOSIS_DEFAULT_MODE;
process.env.XDG_CONFIG_HOME = path.join(revHome, '.config');
try {
  assert.equal(writeDefaultMode('review'), null, 'writeDefaultMode must refuse unknown values');
  assert.equal(JSON.parse(fs.readFileSync(revConfigPath, 'utf8')).defaultMode, 'lite', 'a refused review write must leave the config unchanged');

  delete process.env.MITOSIS_DEFAULT_MODE;
  fs.rmSync(revConfigPath);
  process.env.MITOSIS_DEFAULT_MODE = 'review';
  assert.equal(getDefaultMode(), DEFAULT_MODE, 'MITOSIS_DEFAULT_MODE=review must fall back to the built-in default');
} finally {
  if (prevXdgRev === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = prevXdgRev;
  if (prevEnvModeRev === undefined) delete process.env.MITOSIS_DEFAULT_MODE; else process.env.MITOSIS_DEFAULT_MODE = prevEnvModeRev;
}

// Report-only entry points must not even migrate legacy defaults/state or run
// Qoder's first-prompt initialization. Compare real files, not mocked writers.
function snapshotFiles(dir) {
  if (!fs.existsSync(dir)) return null;
  return fs.readdirSync(dir).sort().map((name) => {
    const file = path.join(dir, name);
    const stat = fs.statSync(file, { bigint: true });
    return stat.isDirectory()
      ? [name, snapshotFiles(file)]
      : [name, fs.readFileSync(file).toString('hex'), String(stat.mtimeNs)];
  });
}

for (const host of ['claude', 'codex', 'copilot', 'qoder']) {
  for (const state of ['lite', 'full', 'ultra', 'review', 'off', 'off-marker', 'absent', 'legacy']) {
    for (const config of ['existing', 'off', 'absent', 'legacy']) {
      const fixture = fs.mkdtempSync(path.join(temp, 'read-only-'));
      const stateDir = path.join(fixture, host === 'qoder' ? '.qoder' : 'state');
      const xdg = path.join(fixture, 'config');
      const env = {
        HOME: fixture, USERPROFILE: fixture,
        CLAUDE_CONFIG_DIR: stateDir, XDG_CONFIG_HOME: xdg,
        CLAUDE_PLUGIN_ROOT: '', PLUGIN_DATA: '', COPILOT_PLUGIN_DATA: '', QODER_SESSION_ID: '',
        MITOSIS_DEFAULT_MODE: '', PONYTAIL_DEFAULT_MODE: '',
      };
      if (host === 'codex') env.PLUGIN_DATA = stateDir;
      if (host === 'copilot') env.COPILOT_PLUGIN_DATA = stateDir;
      if (host === 'qoder') env.QODER_SESSION_ID = 'read-only-session';
      if (state !== 'absent') {
        fs.mkdirSync(stateDir, { recursive: true });
        if (state !== 'off-marker') {
          fs.writeFileSync(path.join(stateDir, state === 'legacy' ? '.ponytail-active' : '.mitosis-active'), state === 'legacy' ? 'lite' : state);
        }
        // Preserve any off sentinel used by a host, even when active state exists.
        fs.writeFileSync(path.join(stateDir, '.mitosis-off'), 'keep off marker');
      }
      if (config !== 'absent') {
        const configDir = path.join(xdg, config === 'legacy' ? 'ponytail' : 'mitosis');
        fs.mkdirSync(configDir, { recursive: true });
        fs.writeFileSync(path.join(configDir, 'config.json'), `{ "defaultMode": "${config === 'off' ? 'off' : 'ultra'}", "customSetting": 42 }\n`);
      }
      for (const prompt of ['/mitosis help', '/mitosis:mitosis help', '/mitosis review', '/mitosis debt', '/mitosis bogus', '/mitosis:mitosis review', '/mitosis:mitosis debt', '/mitosis:mitosis bogus']) {
        const before = snapshotFiles(fixture);
        const runner = state === 'lite' && config === 'existing' && prompt === '/mitosis help' ? run : runInProcess;
        const report = runner('mitosis-mode-tracker.js', env, JSON.stringify({ prompt }));
        assert.equal(report.status, 0, report.stderr);
        assert.deepEqual(snapshotFiles(fixture), before, `${host}/${state}/${config}: ${prompt} must be strictly read-only`);
        assert.doesNotMatch(report.stdout, /MITOSIS MODE (ACTIVE|CHANGED|OFF)|MITOSIS DEFAULT SET/, 'report must not announce a mode transition');
      }
      // Skill invocations are ordinary prompts to the tracker: identical effect
      // and output to an unrelated message (Qoder's first-prompt init included).
      for (const prompt of ['/mitosis-review debt repo', '/mitosis:mitosis-review debt src']) {
        const plainFixture = fs.mkdtempSync(path.join(temp, 'plain-'));
        fs.cpSync(fixture, plainFixture, { recursive: true });
        const plainEnv = Object.fromEntries(Object.entries(env).map(([key, value]) =>
          [key, typeof value === 'string' ? value.split(fixture).join(plainFixture) : value]));
        const plain = runInProcess('mitosis-mode-tracker.js', plainEnv, JSON.stringify({ prompt: 'hello there' }));
        const skill = runInProcess('mitosis-mode-tracker.js', env, JSON.stringify({ prompt }));
        assert.equal(skill.status, 0, skill.stderr);
        const strip = (tree) => tree && tree.map(([name, ...rest]) => [name, ...(Array.isArray(rest[0]) ? [strip(rest[0])] : rest.slice(0, 1))]);
        assert.deepEqual(strip(snapshotFiles(fixture)), strip(snapshotFiles(plainFixture)), `${host}/${state}/${config}: ${prompt} must behave like an ordinary prompt`);
        assert.equal(skill.stdout, plain.stdout);
        assert.doesNotMatch(skill.stdout, /MITOSIS MODE (CHANGED|OFF)|MITOSIS DEFAULT SET/);
      }
    }
  }
}

// A bare query must not initialize Qoder or emit two JSON objects.
for (const state of ['absent', 'lite', 'off']) {
  fs.rmSync(qoderState, { force: true });
  if (state !== 'absent') fs.writeFileSync(qoderState, state);
  const before = fs.existsSync(qoderState) ? fs.readFileSync(qoderState, 'utf8') : null;
  result = run('mitosis-mode-tracker.js', qoderEnv, JSON.stringify({ prompt: '/mitosis:mitosis' }));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(qoderState) ? fs.readFileSync(qoderState, 'utf8') : null, before);
  assert.equal(JSON.parse(result.stdout).hookSpecificOutput.hookEventName, 'UserPromptSubmit');
}

// Lifecycle semantics are independent of intensity text. New sessions use the
// default; resume/compact and subagents preserve stored selections. A legacy
// `review` flag from earlier releases is no selection and resumes as off.
for (const selected of ['lite', 'full', 'ultra', 'review', 'off', 'absent']) {
  for (const source of ['startup', 'clear', 'resume', 'compact']) {
    for (const defaultMode of ['lite', 'full', 'ultra', 'off']) {
      const fixture = fs.mkdtempSync(path.join(temp, 'lifecycle-'));
      const stateDir = path.join(fixture, 'state');
      const flag = path.join(stateDir, '.mitosis-active');
      fs.mkdirSync(stateDir);
      if (selected !== 'absent') fs.writeFileSync(flag, selected);
      const env = {
        HOME: fixture, USERPROFILE: fixture, PLUGIN_DATA: stateDir,
        COPILOT_PLUGIN_DATA: '', QODER_SESSION_ID: '', CLAUDE_PLUGIN_ROOT: '',
        XDG_CONFIG_HOME: path.join(fixture, 'config'), MITOSIS_DEFAULT_MODE: defaultMode,
      };
      const expected = source === 'startup' || source === 'clear'
        ? defaultMode : selected === 'absent' || selected === 'review' ? 'off' : selected;
      const lcRun = selected === 'lite' && source === 'startup' && defaultMode === 'ultra' ? run : runInProcess;
      const started = lcRun('mitosis-activate.js', env, JSON.stringify({ source }));
      assert.equal(started.status, 0, started.stderr);
      assert.equal(fs.existsSync(flag) ? fs.readFileSync(flag, 'utf8') : 'off', expected, `${source}/${selected}/${defaultMode}`);
      const startedOutput = JSON.parse(started.stdout);
      assert.equal(startedOutput.systemMessage, `MITOSIS:${expected.toUpperCase()}`);
      const context = startedOutput.hookSpecificOutput?.additionalContext || '';
      if (expected === 'off') assert.equal(context, '');
      else assert.match(context, new RegExp(`MITOSIS MODE ACTIVE — level: ${expected}`));
      const before = snapshotFiles(stateDir);
      const subagent = lcRun('mitosis-subagent.js', env);
      assert.equal(subagent.status, 0, subagent.stderr);
      assert.equal(JSON.parse(subagent.stdout).hookSpecificOutput?.additionalContext || '', context);
      assert.deepEqual(snapshotFiles(stateDir), before, 'subagent must not change the selected mode');
    }
  }
}

// `mitosis-review` is an ordinary skill, not a mode: the tracker leaves session
// state and config byte-for-byte unchanged and emits nothing for it on every
// host, in both namespaced and shorthand forms.
for (const host of ['claude', 'codex', 'copilot', 'qoder']) {
  for (const prompt of ['/mitosis-review', '/mitosis:mitosis-review diff', '@mitosis-review repo', '$mitosis:mitosis-review src']) {
    const fixture = fs.mkdtempSync(path.join(temp, 'review-skill-'));
    const stateDir = path.join(fixture, host === 'qoder' ? '.qoder' : 'state');
    const xdg = path.join(fixture, 'config');
    const configDir = path.join(xdg, 'mitosis');
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(stateDir);
    fs.writeFileSync(path.join(configDir, 'config.json'), '{ "defaultMode": "lite", "keep": true }\n');
    fs.writeFileSync(path.join(stateDir, '.mitosis-active'), 'off');
    if (host === 'qoder') {
      const flag = sessionFlag(stateDir, 'review-session');
      fs.mkdirSync(path.dirname(flag), { recursive: true });
      fs.writeFileSync(flag, 'ultra');
    }
    const before = snapshotFiles(fixture);
    const env = {
      HOME: fixture, USERPROFILE: fixture, CLAUDE_CONFIG_DIR: stateDir, XDG_CONFIG_HOME: xdg,
      PLUGIN_DATA: host === 'codex' ? stateDir : '',
      COPILOT_PLUGIN_DATA: host === 'copilot' ? stateDir : '',
      QODER_SESSION_ID: host === 'qoder' ? 'review-session' : '',
      MITOSIS_DEFAULT_MODE: '', PONYTAIL_DEFAULT_MODE: '', CLAUDE_PLUGIN_ROOT: '',
    };
    const review = run('mitosis-mode-tracker.js', env, JSON.stringify({ prompt }));
    assert.equal(review.status, 0, review.stderr);
    assert.deepEqual(snapshotFiles(fixture), before, `${host}: ${prompt} must not touch mode state or config`);
    if (host === 'qoder') {
      // Qoder re-injects the active ruleset on every prompt; the level is the stored one.
      assert.match(JSON.parse(review.stdout).hookSpecificOutput.additionalContext, /MITOSIS MODE ACTIVE — level: ultra/);
      assert.doesNotMatch(review.stdout, /MITOSIS MODE CHANGED/);
    } else {
      assert.equal(review.stdout, '');
    }
  }
}

// #932: Codex mode switch delivers the new level's ruleset alongside confirmation.
{
  const codexSwitchDir = path.join(temp, 'codex-switch-ruleset');
  fs.mkdirSync(codexSwitchDir, { recursive: true });
  const r = run(
    'mitosis-mode-tracker.js',
    { HOME: home, USERPROFILE: home, PLUGIN_DATA: codexSwitchDir },
    JSON.stringify({ prompt: '$mitosis ultra' }),
  );
  assert.equal(r.status, 0, r.stderr);
  const parsed = JSON.parse(r.stdout);
  assert.equal(parsed.systemMessage, 'MITOSIS:ULTRA');
  assert.match(parsed.hookSpecificOutput.additionalContext, /MITOSIS MODE CHANGED — level: ultra/);
  assert.match(parsed.hookSpecificOutput.additionalContext, /MITOSIS MODE ACTIVE — level: ultra/);
}

// #1057: QODER_CONFIG_DIR overrides ~/.qoder for session state storage.
{
  const qoderHome = path.join(temp, 'qoder-custom-home');
  const qoderCustom = path.join(temp, 'qoder-custom-dir');
  fs.mkdirSync(qoderHome, { recursive: true });
  const r = run(
    'mitosis-mode-tracker.js',
    {
      HOME: qoderHome,
      USERPROFILE: qoderHome,
      QODER_SESSION_ID: 'qoder-custom-sess',
      QODER_CONFIG_DIR: qoderCustom,
      MITOSIS_DEFAULT_MODE: 'lite',
    },
    JSON.stringify({ prompt: 'hello' }),
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(sessionFlag(qoderCustom, 'qoder-custom-sess'), 'utf8'), 'lite');
  assert.equal(fs.existsSync(path.join(qoderHome, '.qoder')), false);
}

// #658: Backtracking-heavy MITOSIS_SUBAGENT_MATCHER fails open quickly via vm timeout.
{
  const redosHome = path.join(temp, 'redos-home');
  const redosState = path.join(temp, 'redos-state');
  fs.mkdirSync(redosHome, { recursive: true });
  fs.mkdirSync(redosState, { recursive: true });
  fs.writeFileSync(path.join(redosState, '.mitosis-active'), 'full');
  const evilAgentType = 'a'.repeat(40) + '!';
  const t0 = Date.now();
  const r = run(
    'mitosis-subagent.js',
    {
      HOME: redosHome,
      USERPROFILE: redosHome,
      PLUGIN_DATA: redosState,
      MITOSIS_SUBAGENT_MATCHER: '^(a+)+$',
    },
    JSON.stringify({ agent_type: evilAgentType }),
  );
  const elapsed = Date.now() - t0;
  assert.equal(r.status, 0, r.stderr);
  assert.ok(elapsed < 1500, `ReDoS matcher took ${elapsed}ms instead of timing out`);
  assert.equal(JSON.parse(r.stdout).systemMessage, 'MITOSIS:FULL');
}

// Unified lifecycleEngine contract: declarative HOST_PROFILES + switchSessionMode
// across all 5 supported hosts (claude, codex, copilot, qoder, dsh).
{
  const engine = require('../hooks/lifecycleEngine');
  const {
    HOST_PROFILES,
    createModeStore,
    evaluateSessionStart,
    evaluateSubagentStart,
    evaluateUserPrompt,
    formatHookOutput,
    getMitosisInstructions,
    getSessionInstructions,
    resolveHost,
    switchSessionMode,
  } = engine;

  const expectedProfiles = [
    {
      host: 'claude',
      inlineModeSwitchGuidance: false,
      reinjectActiveModePerPrompt: false,
      statusLineNudge: true,
      envSessionIdVar: null,
      hookOutputProtocol: 'claude-hybrid',
    },
    {
      host: 'codex',
      inlineModeSwitchGuidance: true,
      reinjectActiveModePerPrompt: false,
      statusLineNudge: false,
      envSessionIdVar: null,
      hookOutputProtocol: 'codex-system-badge',
    },
    {
      host: 'copilot',
      inlineModeSwitchGuidance: false,
      reinjectActiveModePerPrompt: false,
      statusLineNudge: false,
      envSessionIdVar: null,
      hookOutputProtocol: 'copilot-session-only',
    },
    {
      host: 'qoder',
      inlineModeSwitchGuidance: true,
      reinjectActiveModePerPrompt: true,
      statusLineNudge: false,
      envSessionIdVar: 'QODER_SESSION_ID',
      hookOutputProtocol: 'hook-specific-json',
    },
    {
      host: 'dsh',
      inlineModeSwitchGuidance: true,
      reinjectActiveModePerPrompt: false,
      statusLineNudge: false,
      envSessionIdVar: null,
      hookOutputProtocol: 'hook-specific-json',
    },
  ];

  assert.equal(Object.isFrozen(HOST_PROFILES), true, 'HOST_PROFILES must be frozen');
  assert.deepEqual(
    Object.keys(HOST_PROFILES).sort(),
    expectedProfiles.map((row) => row.host).sort(),
  );

  for (const row of expectedProfiles) {
    const profile = HOST_PROFILES[row.host];
    assert.ok(profile, `missing HOST_PROFILES.${row.host}`);
    assert.equal(Object.isFrozen(profile), true, `HOST_PROFILES.${row.host} must be frozen`);
    assert.equal(profile.id, row.host);
    assert.equal(profile.inlineModeSwitchGuidance, row.inlineModeSwitchGuidance, `${row.host}.inlineModeSwitchGuidance`);
    assert.equal(profile.reinjectActiveModePerPrompt, row.reinjectActiveModePerPrompt, `${row.host}.reinjectActiveModePerPrompt`);
    assert.equal(profile.statusLineNudge, row.statusLineNudge, `${row.host}.statusLineNudge`);
    assert.equal(profile.envSessionIdVar, row.envSessionIdVar, `${row.host}.envSessionIdVar`);
    assert.equal(profile.hookOutputProtocol, row.hookOutputProtocol, `${row.host}.hookOutputProtocol`);
    assert.equal(typeof profile.resolveDefaultStateDir, 'function', `${row.host}.resolveDefaultStateDir`);

    const hostDir = fs.mkdtempSync(path.join(temp, `profile-${row.host}-`));
    const opts = { host: row.host, stateDir: hostDir };
    const resolved = resolveHost(opts);
    assert.equal(resolved.host, row.host);
    assert.equal(resolved.profile, profile);
    assert.equal(resolved.stateDir, hostDir);
    assert.equal(resolved.isClaude, row.host === 'claude');
    assert.equal(resolved.isCodex, row.host === 'codex');
    assert.equal(resolved.isCopilot, row.host === 'copilot');
    assert.equal(resolved.isQoder, row.host === 'qoder');
    assert.equal(resolved.isDsh, row.host === 'dsh');

    // 1. SessionStart statusLine nudge fires iff profile.statusLineNudge is true.
    const prevDef = process.env.MITOSIS_DEFAULT_MODE;
    process.env.MITOSIS_DEFAULT_MODE = 'lite';
    try {
      const startVerdict = evaluateSessionStart(
        { session_id: `sess-${row.host}`, source: 'startup', cwd: hostDir },
        opts,
      );
      assert.equal(startVerdict.mode, 'lite');
      assert.equal(
        startVerdict.additionalContext.includes('STATUSLINE SETUP NEEDED'),
        row.statusLineNudge,
        `${row.host}: statusLineNudge mismatch`,
      );

      // 2. switchSessionMode table across active modes, whitespace/case input, off, and invalid modes.
      for (const [rawMode, expectedMode] of [
        ['lite', 'lite'],
        [' FULL ', 'full'],
        ['ULTRA', 'ultra'],
      ]) {
        const switched = switchSessionMode(`sess-${row.host}`, rawMode, opts);
        assert.ok(switched, `${row.host}: switchSessionMode(${rawMode}) must succeed`);
        assert.equal(switched.mode, expectedMode);
        const expectedHeader = `MITOSIS MODE CHANGED — level: ${expectedMode}`;
        const expectedNotice = row.inlineModeSwitchGuidance
          ? `${expectedHeader}\n\n${getMitosisInstructions(expectedMode)}`
          : expectedHeader;
        assert.equal(switched.notice, expectedNotice, `${row.host}: notice mismatch for ${expectedMode}`);
        assert.equal(fs.readFileSync(sessionFlag(hostDir, `sess-${row.host}`), 'utf8'), expectedMode);

        // UserPromptSubmit /mitosis <mode> agrees 1-for-1 with switchSessionMode
        const promptSwitch = evaluateUserPrompt(
          { session_id: `sess-${row.host}`, prompt: `/mitosis ${expectedMode}` },
          opts,
        );
        assert.deepEqual(promptSwitch, {
          mode: expectedMode,
          additionalContext: expectedNotice,
        });
      }

      // Invalid modes leave persisted selection ('ultra') untouched and return null.
      const snapshotBeforeBad = snapshotFiles(hostDir);
      for (const badMode of ['review', 'bogus', '', null, undefined]) {
        assert.equal(
          switchSessionMode(`sess-${row.host}`, badMode, opts),
          null,
          `${row.host}: invalid mode ${String(badMode)} must return null`,
        );
      }
      assert.deepEqual(
        snapshotFiles(hostDir),
        snapshotBeforeBad,
        `${row.host}: invalid switchSessionMode calls must not mutate state`,
      );

      // 3. Ordinary prompt behavior follows profile.reinjectActiveModePerPrompt.
      const ordinary = evaluateUserPrompt(
        { session_id: `sess-${row.host}`, prompt: 'explain the invariant' },
        opts,
      );
      if (row.reinjectActiveModePerPrompt) {
        assert.deepEqual(ordinary, {
          mode: 'ultra',
          additionalContext: getMitosisInstructions('ultra'),
        });
      } else {
        assert.equal(ordinary, null, `${row.host}: ordinary prompt must emit nothing`);
      }

      // 4. Ancestor chain fallback in SubagentStart inherits stored mode across intermediate uninitialized IDs.
      const subInherited = evaluateSubagentStart(
        { session_id: `child-${row.host}`, agent_type: 'general-purpose' },
        { ...opts, ancestorSessionIds: [`mid-uninit-${row.host}`, `sess-${row.host}`] },
      );
      assert.deepEqual(subInherited, {
        mode: 'ultra',
        additionalContext: getSessionInstructions('ultra'),
      });

      // 5. switchSessionMode(..., 'off') persists explicit 'off' and returns canonical notice.
      const switchedOff = switchSessionMode(`sess-${row.host}`, 'off', opts);
      assert.deepEqual(switchedOff, {
        mode: 'off',
        notice: 'MITOSIS MODE OFF',
      });
      assert.equal(createModeStore({ session_id: `sess-${row.host}` }, opts).readMode(), 'off');
      assert.equal(
        evaluateUserPrompt({ session_id: `sess-${row.host}`, prompt: 'ordinary after off' }, opts),
        null,
        `${row.host}: explicit off must stay quiet on subsequent prompts`,
      );

      // 6. Wire output serialization follows profile.hookOutputProtocol.
      const startWire = formatHookOutput('SessionStart', 'full', 'CTX_START', opts);
      const promptWire = formatHookOutput('UserPromptSubmit', 'full', 'CTX_PROMPT', opts);
      const subWire = formatHookOutput('SubagentStart', 'full', 'CTX_SUB', opts);
      if (row.hookOutputProtocol === 'claude-hybrid') {
        assert.equal(startWire, 'CTX_START');
        assert.equal(promptWire, 'CTX_PROMPT');
        assert.deepEqual(JSON.parse(subWire), {
          hookSpecificOutput: { hookEventName: 'SubagentStart', additionalContext: 'CTX_SUB' },
        });
      } else if (row.hookOutputProtocol === 'codex-system-badge') {
        assert.deepEqual(JSON.parse(startWire), {
          systemMessage: 'MITOSIS:FULL',
          hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'CTX_START' },
        });
        assert.deepEqual(JSON.parse(promptWire), {
          systemMessage: 'MITOSIS:FULL',
          hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'CTX_PROMPT' },
        });
      } else if (row.hookOutputProtocol === 'copilot-session-only') {
        assert.deepEqual(JSON.parse(startWire), { additionalContext: 'CTX_START' });
        assert.deepEqual(JSON.parse(promptWire), {});
        assert.deepEqual(JSON.parse(subWire), {});
      } else if (row.hookOutputProtocol === 'hook-specific-json') {
        assert.deepEqual(JSON.parse(startWire), {
          hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'CTX_START' },
        });
        assert.deepEqual(JSON.parse(promptWire), {
          hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'CTX_PROMPT' },
        });
      }
    } finally {
      if (prevDef === undefined) delete process.env.MITOSIS_DEFAULT_MODE;
      else process.env.MITOSIS_DEFAULT_MODE = prevDef;
    }
  }

  // Project state (open efforts + code map) attaches in EVERY mode including 'off'.
  const projDir = fs.mkdtempSync(path.join(temp, 'proj-ctx-off-'));
  const effortDir = path.join(projDir, '.scratch', 'demo-effort');
  const codemapDir = path.join(projDir, '.scratch', 'codemap');
  fs.mkdirSync(effortDir, { recursive: true });
  fs.mkdirSync(codemapDir, { recursive: true });
  fs.writeFileSync(
    path.join(effortDir, 'map.md'),
    '# Demo Effort\n\n**Status:** working\n\n## Destination\n\nShip demo.\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(codemapDir, 'index.md'),
    '**Commit:** deadbeef\n\n## src/app.js\n\nDemo module.\n',
    'utf8',
  );
  const prevDefOff = process.env.MITOSIS_DEFAULT_MODE;
  process.env.MITOSIS_DEFAULT_MODE = 'off';
  try {
    const offStart = evaluateSessionStart(
      { session_id: 'off-with-efforts', source: 'startup', cwd: projDir },
      { host: 'dsh', stateDir: path.join(projDir, 'state') },
    );
    assert.equal(offStart.mode, 'off');
    assert.doesNotMatch(offStart.additionalContext, /MITOSIS MODE ACTIVE/);
    assert.match(offStart.additionalContext, /demo-effort/);
    assert.match(offStart.additionalContext, /codemap/i);
  } finally {
    if (prevDefOff === undefined) delete process.env.MITOSIS_DEFAULT_MODE;
    else process.env.MITOSIS_DEFAULT_MODE = prevDefOff;
  }

  // BOM-prefixed settings.json with statusLine configured suppresses Claude statusLine nudge.
  const bomClaudeDir = fs.mkdtempSync(path.join(temp, 'bom-claude-'));
  fs.writeFileSync(
    path.join(bomClaudeDir, 'settings.json'),
    '\uFEFF{"statusLine":{"type":"command","command":"echo ok"}}\n',
    'utf8',
  );
  const bomStart = evaluateSessionStart(
    { session_id: 'bom-sess', source: 'startup', cwd: bomClaudeDir },
    { host: 'claude', stateDir: bomClaudeDir },
  );
  assert.doesNotMatch(bomStart.additionalContext, /STATUSLINE SETUP NEEDED/);

  // Qoder envSessionIdVar fallback in switchSessionMode when sessionId is omitted.
  const qoderFallbackDir = fs.mkdtempSync(path.join(temp, 'qoder-switch-env-'));
  const prevQoderSid = process.env.QODER_SESSION_ID;
  process.env.QODER_SESSION_ID = 'qoder-env-sid-77';
  try {
    const qoderSwitched = switchSessionMode(null, 'lite', {
      host: 'qoder',
      stateDir: qoderFallbackDir,
    });
    assert.equal(qoderSwitched.mode, 'lite');
    assert.equal(
      fs.readFileSync(sessionFlag(qoderFallbackDir, 'qoder-env-sid-77'), 'utf8'),
      'lite',
    );
  } finally {
    if (prevQoderSid === undefined) delete process.env.QODER_SESSION_ID;
    else process.env.QODER_SESSION_ID = prevQoderSid;
  }

  // Compatibility facade export parity: external hook files re-export exact engine functions.
  assert.equal(activateMod.evaluateSessionStart, engine.evaluateSessionStart);
  assert.equal(typeof activateMod.activate, 'function');
  assert.equal(trackerMod.evaluateUserPrompt, engine.evaluateUserPrompt);
  assert.equal(typeof trackerMod.handleInput, 'function');
  assert.equal(subagentMod.evaluateSubagentStart, engine.evaluateSubagentStart);
  assert.equal(subagentMod.matchesSubagentFilter, engine.matchesSubagentFilter);
  assert.equal(typeof subagentMod.handleSubagent, 'function');
  assert.equal(runtimeMod.createModeStore, engine.createModeStore);
  assert.equal(runtimeMod.resolveHost, engine.resolveHost);
  assert.equal(runtimeMod.setOutputSink, engine.setOutputSink);
  assert.equal(runtimeMod.writeHookOutput, engine.writeHookOutput);
}

console.log('hook compatibility checks passed');
