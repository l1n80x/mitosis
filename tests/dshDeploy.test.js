const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const HOOKS_DIR = path.join(ROOT, 'hooks');
const { deployDsh, BUNDLE_NAME } = require('../scripts/deployDsh');

function runViaDshRunner(scriptName, payload, extraEnv = {}) {
  const runnerPath = path.join(HOOKS_DIR, 'dshHookRunner.js');
  const targetPath = path.join(HOOKS_DIR, scriptName);
  return spawnSync(process.execPath, [runnerPath, targetPath], {
    env: {
      ...process.env,
      MITOSIS_DEFAULT_MODE: '',
      PONYTAIL_DEFAULT_MODE: '',
      MITOSIS_SUBAGENT_MATCHER: '',
      COPILOT_PLUGIN_DATA: '',
      PLUGIN_DATA: '',
      QODER_SESSION_ID: '',
      CLAUDE_PLUGIN_ROOT: ROOT,
      ...extraEnv,
    },
    input: JSON.stringify(payload),
    encoding: 'utf8',
    timeout: 8000,
  });
}

test('dshHookRunner emits structured hookSpecificOutput JSON and suppresses Claude statusline nudge', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-dsh-hooks-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const dshHome = path.join(tmpDir, 'dsh-home');
  const claudeDir = path.join(tmpDir, 'claude-dir');
  const env = {
    HOME: tmpDir,
    USERPROFILE: tmpDir,
    XDG_CONFIG_HOME: path.join(tmpDir, 'xdg'),
    APPDATA: path.join(tmpDir, 'appdata'),
    DSH_HOME: dshHome,
    DSH_CONFIG_DIR: '',
    CLAUDE_CONFIG_DIR: claudeDir,
  };

  // 1. SessionStart must return JSON with hookSpecificOutput.hookEventName === 'SessionStart',
  //    never touch CLAUDE_CONFIG_DIR, and never emit STATUSLINE SETUP NEEDED.
  const startRes = runViaDshRunner('mitosis-activate.js', {
    session_id: 'dsh-session-1',
    source: 'startup',
    cwd: tmpDir,
  }, env);
  assert.equal(startRes.status, 0, startRes.stderr);
  const startJson = JSON.parse(startRes.stdout);
  assert.equal(startJson.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.match(startJson.hookSpecificOutput.additionalContext, /MITOSIS MODE ACTIVE — level: full/);
  assert.doesNotMatch(startJson.hookSpecificOutput.additionalContext, /STATUSLINE SETUP NEEDED/);
  assert.equal(fs.existsSync(claudeDir), false, 'DSH host must not write into ~/.claude');
  assert.equal(fs.existsSync(path.join(dshHome, '.mitosis-sessions')), true);

  // 2. UserPromptSubmit mode switch must return structured JSON including updated level ruleset.
  const switchRes = runViaDshRunner('mitosis-mode-tracker.js', {
    session_id: 'dsh-session-1',
    prompt: '/mitosis ultra',
  }, env);
  assert.equal(switchRes.status, 0, switchRes.stderr);
  const switchJson = JSON.parse(switchRes.stdout);
  assert.equal(switchJson.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.match(switchJson.hookSpecificOutput.additionalContext, /MITOSIS MODE CHANGED — level: ultra/);
  assert.match(switchJson.hookSpecificOutput.additionalContext, /MITOSIS MODE ACTIVE — level: ultra/);

  // 3. SubagentStart inherits parent session selection via parent_session_id even when session_id is child's ID.
  const subRes = runViaDshRunner('mitosis-subagent.js', {
    session_id: 'dsh-child-session-99',
    parent_session_id: 'dsh-session-1',
    agent_id: 'dsh-child-session-99',
    agent_type: 'general-purpose',
  }, env);
  assert.equal(subRes.status, 0, subRes.stderr);
  const subJson = JSON.parse(subRes.stdout);
  assert.equal(subJson.hookSpecificOutput.hookEventName, 'SubagentStart');
  assert.match(subJson.hookSpecificOutput.additionalContext, /MITOSIS MODE ACTIVE — level: ultra/);

  // 4. PreToolUse preBashGuard blocks git commit --no-verify on DSH lowercase `bash` tool payloads.
  const guardBlocked = runViaDshRunner('preBashGuard.js', {
    session_id: 'dsh-session-1',
    hook_event_name: 'PreToolUse',
    tool_name: 'bash',
    tool_input: { command: 'git commit --no-verify -m "bypass"' },
  }, env);
  assert.equal(guardBlocked.status, 2);
  assert.match(guardBlocked.stderr, /BLOCKED/);

  const guardAllowed = runViaDshRunner('preBashGuard.js', {
    session_id: 'dsh-session-1',
    hook_event_name: 'PreToolUse',
    tool_name: 'bash',
    tool_input: { command: 'git status --short' },
  }, env);
  assert.equal(guardAllowed.status, 0);

  // 5. PostToolUse checkAfterEdit runs cleanly through dshHookRunner on DSH lowercase `write` payloads.
  const brokenJs = path.join(tmpDir, 'broken.mjs');
  fs.writeFileSync(brokenJs, 'export const x = (\n', 'utf8');
  const postRes = runViaDshRunner('checkAfterEdit.mjs', {
    session_id: 'dsh-session-1',
    hook_event_name: 'PostToolUse',
    cwd: tmpDir,
    tool_name: 'write',
    tool_input: { file_path: brokenJs },
  }, env);
  assert.equal(postRes.status, 0, postRes.stderr);
  const postJson = JSON.parse(postRes.stdout);
  assert.equal(postJson.continue, true);
  assert.equal(postJson.hookSpecificOutput.hookEventName, 'PostToolUse');
  assert.match(postJson.hookSpecificOutput.additionalContext, /broken\.mjs/);
});

test('deployDsh builds an isolated @local/dsh-mitosis bundle, registers profile, and compiles PTC workflows', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-dsh-deploy-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const dshHome = path.join(tmpDir, 'dsh-home');
  const bundleDir = path.join(tmpDir, 'bundle');
  const fakeCliRoot = path.join(tmpDir, 'fake-dsh-cli');
  const presetsDir = path.join(
    fakeCliRoot,
    'node_modules',
    '@deepseek-ai',
    'dsh-web-app',
    'presets'
  );
  const bridgeDir = path.join(
    fakeCliRoot,
    'node_modules',
    '@deepseek-ai',
    'dsh-hooks-claude-code',
    'lib'
  );
  fs.mkdirSync(presetsDir, { recursive: true });
  fs.mkdirSync(bridgeDir, { recursive: true });
  fs.writeFileSync(path.join(fakeCliRoot, 'package.json'), '{"name":"fake-dsh-cli","version":"0.0.0"}\n');
  fs.writeFileSync(
    path.join(bridgeDir, 'index.js'),
    'export const name = "hooks-claude-code"; export const inject = []; export const Config = {}; export function apply() {}\n'
  );
  for (const preset of ['standard', 'ptc']) {
    fs.writeFileSync(
      path.join(presetsDir, `${preset}.patch.yml`),
      [
        '- insert:',
        `    - id: preset-${preset}`,
        "      name: '@deepseek-ai/dsh-agent-preset'",
        '      config:',
        `        id: ${preset}`,
        '        plugins:',
        '          - id: delegation',
        '            name: cordis:group',
        '            group: true',
        '            config:',
        '              - id: tool-subagent',
        "                name: '@deepseek-ai/dsh-tool-subagent'",
        '                config:',
        '                  provider: spawn',
        '                  toolName: subagent',
        '                  modelSelection: true',
        '                  modelDiscovery: true',
        '',
      ].join('\n'),
      'utf8'
    );
  }

  const result = deployDsh({
    mitosisRoot: ROOT,
    dshHome,
    bundleDir,
    dshCliRoot: fakeCliRoot,
    profile: 'web',
    registerProfile: true,
  });

  assert.equal(result.skillsCount, 32);
  assert.equal(result.specialistsCount, 12);
  assert.equal(result.workflowsCount, 4);
  assert.equal(result.patchedWebPresets, true);

  // Verify bundle manifest & profile registration
  const bundleManifest = JSON.parse(fs.readFileSync(path.join(bundleDir, 'package.json'), 'utf8'));
  assert.equal(bundleManifest.name, BUNDLE_NAME);
  assert.equal(bundleManifest.dsh.bundle.patch, './cordis.patch.yml');

  const profileManifest = JSON.parse(
    fs.readFileSync(path.join(dshHome, 'profiles', 'web', 'package.json'), 'utf8')
  );
  assert.ok(profileManifest.dsh.profile.bundles.includes(BUNDLE_NAME));
  assert.equal(
    fs.realpathSync(path.join(dshHome, 'profiles', 'web', 'node_modules', '@local', 'dsh-mitosis')),
    fs.realpathSync(bundleDir)
  );

  // Verify read-only vs write-capable specialist tool isolation in cordis.patch.yml
  const patchText = fs.readFileSync(path.join(bundleDir, 'cordis.patch.yml'), 'utf8');
  assert.match(patchText, /id: "?preset-mitosis-architect"?/);
  assert.match(patchText, /id: "?preset-mitosis-implementer"?/);
  assert.match(patchText, /allowedAgentPresets:/);
  assert.match(patchText, /- "mitosis-security-auditor"/);
  assert.match(patchText, /!!js process\.platform === 'win32'/);

  // Execute a generated workflow body inside a simulated dsh-workflow-ptc VM realm to verify
  // pluginRoot injection, role-brief prefixing, and ChildStartRequest option scrubbing.
  const recordedCalls = [];
  const body = fs.readFileSync(path.join(bundleDir, 'workflows-dsh', 'validate-patch.body.js'), 'utf8');
  const context = vm.createContext({
    args: { finding: 'test', baseRef: '', patchRef: '' },
    phase: () => {},
    log: () => {},
    parallel: async (thunks) => Promise.all(thunks.map((fn) => fn())),
    pipeline: async (items) => items,
    agent: async (prompt, opts) => {
      recordedCalls.push({ prompt, opts });
      return null;
    },
  });
  const script = new vm.Script(`(async () => {\n${body}\n})()`, {
    filename: 'workflow:validate-patch',
    lineOffset: -1,
  });
  const blockedOut = await script.runInContext(context);
  assert.equal(blockedOut.status, 'BLOCKED');
  assert.equal(recordedCalls.length, 0);

  // Test agent() option scrubbing on spec-compliance preamble directly
  const specBody = fs.readFileSync(path.join(bundleDir, 'workflows-dsh', 'spec-compliance.body.js'), 'utf8');
  const preambleEnd = specBody.indexOf('const meta = {');
  assert.ok(preambleEnd > 0, 'spec-compliance preamble should precede workflow body');
  const preambleOnly = specBody.slice(0, preambleEnd);
  const agentCalls = [];
  const preambleCtx = vm.createContext({
    args: { path: '/repo' },
    agent: async (prompt, opts) => {
      agentCalls.push({ prompt, opts });
      return { ok: true };
    },
  });
  await new vm.Script(
    `(async () => {\n${preambleOnly}\nawait agent("Check clause 1", { label: "req-1", phase: "Align", agentType: "mitosis:spec-checker", disallowedTools: ["Edit"] });\nreturn args;\n})()`
  ).runInContext(preambleCtx);
  assert.equal(agentCalls.length, 1);
  assert.deepEqual(Object.keys(agentCalls[0].opts).sort(), ['label', 'phase']);
  assert.match(agentCalls[0].prompt, /\[Specialist role: mitosis:spec-checker\]/);
  assert.match(agentCalls[0].prompt, /\[Tool boundary\] Do NOT invoke or simulate disallowed tools: Edit\./);
});
