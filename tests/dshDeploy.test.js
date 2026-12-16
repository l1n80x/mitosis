const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const HOOKS_DIR = path.join(ROOT, 'hooks');
const {
  deployDsh,
  BUNDLE_NAME,
  parseCliArgs,
  registerBundleInProfile,
} = require('../scripts/deployDsh');

function runViaDshRunner(scriptName, payload, extraEnv = {}, rawTarget = null) {
  const runnerPath = path.join(HOOKS_DIR, 'dshHookRunner.js');
  const targetPath = rawTarget || path.join(HOOKS_DIR, scriptName);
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

test('dshHookRunner emits structured hookSpecificOutput JSON, suppresses statusline nudge, and confines targets to hooks/', (t) => {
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

  // Confine target strictly inside hooks/
  const outsideScript = path.join(tmpDir, 'outside.js');
  fs.writeFileSync(outsideScript, 'console.log("ESCAPED");\n', 'utf8');
  const confinedRes = runViaDshRunner('', {}, env, outsideScript);
  assert.equal(confinedRes.status, 2);
  assert.match(confinedRes.stderr, /BLOCKED: dshHookRunner target must reside inside Mitosis hooks/);
  assert.doesNotMatch(confinedRes.stdout, /ESCAPED/);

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

test('deployDsh emits zero-symlink mitosis-skills provider, in-process guard, native /mitosis command, and preset-routed mitosis_workflow tool', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis dsh deploy '));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const dshHome = path.join(tmpDir, 'dsh home');
  const bundleDir = path.join(tmpDir, 'mitosis bundle');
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
    [
      'export const name = "hooks-claude-code";',
      'export const inject = ["shell", "agents", "workingDirectory"];',
      'export const Config = {};',
      'export function apply(ctx, _config) {',
      '  ctx.on("subagent/start", async (info) => {',
      '    const child = ctx.get("agents")?.get(info.id);',
      '    const workdir = await ctx.workingDirectory.ensure(child);',
      '    const payload = {',
      '      session_id: child?.session.header.id ?? "",',
      '      transcript_path: "",',
      '      hook_event_name: "SubagentStart",',
      '      agent_id: info.id,',
      '      agent_type: "general-purpose",',
      '      cwd: workdir,',
      '    };',
      '    const spec = ctx.shell.resolve({ command: "hook", stdin: JSON.stringify(payload) + "\\n" });',
      '    const exec = await ctx.shell.execute(spec);',
      '    const res = await exec.result();',
      '    const parsed = JSON.parse(res.stdout.text);',
      '    if (parsed?.hookSpecificOutput?.additionalContext && child) {',
      '      child.inject(parsed.hookSpecificOutput.additionalContext);',
      '    }',
      '  });',
      '}',
      '',
    ].join('\n'),
    'utf8'
  );

  for (const preset of ['standard', 'ptc']) {
    const wfDisabledLine = preset === 'ptc' ? '                disabled: true\n' : '';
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
        '              - id: workflow-ptc',
        "                name: '@deepseek-ai/dsh-workflow-ptc'",
        wfDisabledLine + '                config:',
        '                  provider: spawn',
        '',
      ].join('\n'),
      'utf8'
    );
  }

  // Pre-seed legacy Mitosis skill symlinks + stale workflow files + user-owned custom skill
  fs.mkdirSync(path.join(bundleDir, 'workflows-dsh'), { recursive: true });
  fs.writeFileSync(path.join(bundleDir, 'workflows-dsh', 'retired-flow.meta.json'), '{}\n');
  fs.writeFileSync(path.join(bundleDir, 'workflows-dsh', 'retired-flow.body.js'), '// old\n');

  const externalUserSkill = path.join(tmpDir, 'my-custom-skill');
  fs.mkdirSync(externalUserSkill, { recursive: true });
  fs.mkdirSync(path.join(dshHome, 'skills'), { recursive: true });
  fs.symlinkSync(
    path.join(ROOT, 'skills', 'code-review'),
    path.join(dshHome, 'skills', 'code-review'),
    process.platform === 'win32' ? 'junction' : 'dir'
  );
  fs.symlinkSync(
    path.join(ROOT, 'skills', 'retired-mitosis-skill'),
    path.join(dshHome, 'skills', 'retired-mitosis-skill'),
    process.platform === 'win32' ? 'junction' : 'dir'
  );
  fs.symlinkSync(
    externalUserSkill,
    path.join(dshHome, 'skills', 'my-custom-skill'),
    process.platform === 'win32' ? 'junction' : 'dir'
  );

  const result = deployDsh({
    mitosisRoot: ROOT,
    dshHome,
    bundleDir,
    dshCliRoot: fakeCliRoot,
    profile: 'web',
    registerProfile: true,
  });

  const expectedSkillsCount = fs.readdirSync(path.join(ROOT, 'skills'), { withFileTypes: true }).filter((e) => e.isDirectory() && fs.existsSync(path.join(ROOT, 'skills', e.name, 'SKILL.md'))).length;
  assert.equal(result.skillsCount, expectedSkillsCount);
  assert.equal(result.prunedLegacySkillLinks, 2, 'both legacy Mitosis skill symlinks must be pruned');
  assert.equal(result.specialistsCount, 13);
  assert.equal(result.workflowsCount, 5);
  assert.equal(result.patchedWebPresets, true);

  // Zero Mitosis symlinks in <dshHome>/skills; user-owned custom skill preserved!
  assert.deepEqual(fs.readdirSync(path.join(dshHome, 'skills')), ['my-custom-skill']);
  assert.equal(fs.existsSync(path.join(bundleDir, 'workflows-dsh', 'retired-flow.meta.json')), false);

  // Verify root `mitosis-realm` (`mitosis-workflow-engine` + `mitosis-runtime`), additive `mitosis-skills`, and zero PresetTree `@local/dsh-mitosis/*` subplugins
  const patchText = fs.readFileSync(path.join(bundleDir, 'cordis.patch.yml'), 'utf8');
  assert.match(patchText, /id: "?mitosis-realm"?/);
  assert.match(patchText, /id: "?mitosis-workflow-engine"?/);
  assert.match(patchText, /id: "?mitosis-runtime"?/);
  assert.match(patchText, /id: "?mitosis-skills"?/);
  assert.match(patchText, /providerName: "?mitosis"?/);
  assert.match(patchText, /includeDefaultRoots: false/);
  assert.doesNotMatch(
    patchText,
    /@local\/dsh-mitosis\/(?:workflow-tool|tool-isolation|hooks)/,
    'PresetTree plugins must never mount @local/dsh-mitosis/* subplugins that bypass root ctx.loader HMR'
  );
  assert.doesNotMatch(patchText, /workflow-ptc[\s\S]{0,80}disabled: true/, 'workflow-ptc must be enabled in preset-ptc');

  // Verify DSH display metadata contract: 36x36 transparent icons, subpath icons/locales, and 640x300 text-free detail preview
  const pkgManifest = JSON.parse(fs.readFileSync(path.join(bundleDir, 'package.json'), 'utf8'));
  assert.equal(pkgManifest.exports['./icon'], './icon.svg');
  assert.equal(pkgManifest.exports['./hooks/icon'], './hooks-icon.svg');
  assert.equal(pkgManifest.exports['./hooks/locale/*.json'], './hooks-locale/*.json');
  assert.equal(pkgManifest.exports['./workflow-tool/icon'], './workflow-icon.svg');
  assert.equal(pkgManifest.exports['./workflow-tool/locale/*.json'], './workflow-locale/*.json');
  assert.equal(pkgManifest.exports['./tool-isolation'], './tool-isolation.js');
  assert.equal(pkgManifest.exports['./tool-isolation/icon'], './icon.svg');

  // Each named specialist mounts role-matched agent-skills/<role> + dsh-tool-skill using 100% native @deepseek-ai/* rows
  const architectSection = patchText.slice(patchText.indexOf('preset-mitosis-architect'), patchText.indexOf('preset-mitosis-code-reviewer'));
  // Root hostInsertRows must mount mitosis-skills before preset-mitosis-architect and omit external mitosis-hooks-realm subprocess wrapper
  const hostSection = patchText.slice(0, patchText.indexOf('preset-mitosis-architect'));
  assert.match(hostSection, /id: "?mitosis-skills"?/);
  assert.doesNotMatch(patchText, /mitosis-hooks-realm/, 'lifecycle & post-edit hooks must run in-process without external subprocess hooks-realm');
  assert.match(architectSection, /id: "?skill-realm"?/);
  assert.match(architectSection, /skills: true/);
  assert.match(architectSection, /@deepseek-ai\/dsh-skill/);
  assert.match(architectSection, /agent-skills\/architect"/);
  assert.match(architectSection, /write: true/);
  assert.match(architectSection, /edit: true/);
  assert.match(architectSection, /dsh-tool-skill/);
  assert.doesNotMatch(architectSection, /@local\/dsh-mitosis\//, 'specialist presets must use 100% native @deepseek-ai/* rows so live DSH hot-reload never hits subpath exports cache misses');
  const researcherSection = patchText.slice(patchText.indexOf('preset-mitosis-researcher'), patchText.indexOf('preset-mitosis-security-auditor'));
  assert.match(researcherSection, /write: true/);
  assert.match(researcherSection, /edit: true/);
  assert.match(researcherSection, /search: true/);
  assert.match(researcherSection, /fetch: true/);
  assert.match(researcherSection, /agent-skills\/researcher"/);
  // Held skills (agent frontmatter `skills:`) are injected by the runtime at specialist start, never inlined into personas
  assert.doesNotMatch(patchText, /<skill_content|# Change review/, 'held skill bodies must not be baked into preset personas');
  const runtimeCfg = JSON.parse(fs.readFileSync(path.join(bundleDir, 'bundle-config.json'), 'utf8'));
  assert.deepEqual(runtimeCfg.presetHeldSkills['mitosis-code-reviewer'], ['code-review']);
  assert.deepEqual(runtimeCfg.presetHeldSkills['mitosis-researcher'], ['research']);
  assert.equal(runtimeCfg.presetHeldSkills['mitosis-implementer'], undefined);
  assert.ok(fs.existsSync(path.join(runtimeCfg.heldSkillsDir, 'code-review', 'SKILL.md')));
  assert.deepEqual(fs.readdirSync(path.join(bundleDir, 'agent-skills', 'function-analyzer')), []);
  assert.deepEqual(fs.readdirSync(path.join(bundleDir, 'agent-skills', 'spec-checker')), []);
  assert.deepEqual(fs.readdirSync(path.join(bundleDir, 'agent-skills', 'wiki-writer')), []);
  assert.equal(fs.readdirSync(path.join(bundleDir, 'agent-skills', 'code-reviewer')).includes('code-review'), false);
  assert.equal(fs.readdirSync(path.join(bundleDir, 'agent-skills', 'security-auditor')).includes('code-review'), false);
  assert.equal(fs.readdirSync(path.join(bundleDir, 'agent-skills', 'fixer')).includes('code-improver'), false);
  assert.deepEqual(fs.readdirSync(path.join(bundleDir, 'agent-skills', 'researcher')).sort(), ['context-management', 'doc-standard', 'research', 'tdd']);
  assert.equal(fs.readdirSync(path.join(bundleDir, 'agent-skills', 'implementer')).includes('ui-design'), true);
  assert.equal(fs.readdirSync(path.join(bundleDir, 'agent-skills', 'implementer')).includes('grilling'), false);
  // Deployed DSH skill markdown strips Claude-only mitosis:<skill> and mitosis:<agent> namespace prefixes
  const dshChartSkill = fs.readFileSync(path.join(bundleDir, 'dsh-skills', 'chart', 'SKILL.md'), 'utf8');
  assert.doesNotMatch(dshChartSkill, /mitosis:(?:grilling|tdd|work|implementer)/);
  // Confined workflow presets exist with dsh-tool-skill, without polluting subagent allowedAgentPresets
  for (const wfPreset of ['mitosis-wf-ro', 'mitosis-wf-write', 'mitosis-wf-exec', 'mitosis-wf-worker']) {
    assert.match(patchText, new RegExp('id: "?preset-' + wfPreset + '"?'));
    assert.doesNotMatch(patchText, new RegExp('- "' + wfPreset + '"'), wfPreset + ' must not pollute interactive subagent allowedAgentPresets');
  }

  for (const iconFile of ['icon.svg', 'hooks-icon.svg', 'workflow-icon.svg']) {
    const svg = fs.readFileSync(path.join(bundleDir, iconFile), 'utf8');
    assert.match(svg, /viewBox="0 0 36 36"/, `${iconFile} must use 36x36 DSH icon canvas`);
    assert.doesNotMatch(svg, /<text|<style|<script|foreignObject/i, `${iconFile} must be self-contained geometry`);
  }
  const previewSvg = fs.readFileSync(path.join(bundleDir, 'docs', 'preview.svg'), 'utf8');
  assert.match(previewSvg, /viewBox="0 0 640 300"/);
  assert.doesNotMatch(previewSvg, /<text|<style|<script|foreignObject/i);
  const enMeta = JSON.parse(fs.readFileSync(path.join(bundleDir, 'locale', 'en.json'), 'utf8')).meta;
  const zhMeta = JSON.parse(fs.readFileSync(path.join(bundleDir, 'locale', 'zh.json'), 'utf8')).meta;
  assert.equal(enMeta.detail, 'docs/DETAIL.md');
  assert.equal(zhMeta.detail, 'docs/DETAIL.zh.md');
  assert.equal(fs.existsSync(path.join(bundleDir, enMeta.detail)), true);
  assert.equal(fs.existsSync(path.join(bundleDir, zhMeta.detail)), true);
  assert.ok(JSON.parse(fs.readFileSync(path.join(bundleDir, 'hooks-locale', 'zh.json'), 'utf8')).meta.title);
  assert.ok(JSON.parse(fs.readFileSync(path.join(bundleDir, 'workflow-locale', 'zh.json'), 'utf8')).meta.title);

  // Bundle runtime dsh-hooks.json omits PreToolUse (handled in-process by ctx.tools.guard)
  const runtimeHooks = JSON.parse(fs.readFileSync(path.join(bundleDir, 'dsh-hooks.json'), 'utf8'));
  assert.equal(runtimeHooks.hooks.PreToolUse, undefined);
  assert.ok(runtimeHooks.hooks.PostToolUse);
  assert.ok(runtimeHooks.hooks.SessionStart);
  assert.ok(runtimeHooks.hooks.SubagentStart);
  assert.ok(runtimeHooks.hooks.UserPromptSubmit);

  // Execute generated sync-from-mitosis.mjs inside a spaced path
  const syncRun = spawnSync(process.execPath, [path.join(bundleDir, 'sync-from-mitosis.mjs')], {
    env: { ...process.env, DSH_HOME: dshHome, DSH_CLI_ROOT: fakeCliRoot },
    encoding: 'utf8',
    timeout: 10000,
  });
  assert.equal(syncRun.status, 0, syncRun.stderr);
  assert.match(syncRun.stdout, new RegExp(`Synced ${expectedSkillsCount} skills, 13 specialist presets, 5 workflows`));

  // Exercise generated native Cordis bundle `index.js` end-to-end:
  //   1) in-process `ctx.tools.guard`
  //   2) native `/mitosis` slash command
  //   3) `ctx.subagents.startActivation` preset router
  //   4) `mitosis_workflow` tool foreground execution & cleanup
  const prevDshHome = process.env.DSH_HOME;
  const prevXdg = process.env.XDG_CONFIG_HOME;
  process.env.DSH_HOME = dshHome;
  process.env.XDG_CONFIG_HOME = path.join(tmpDir, 'xdg');
  t.after(() => {
    if (prevDshHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prevDshHome;
    if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = prevXdg;
  });

  const bundleEntry = await import(pathToFileURL(path.join(bundleDir, 'index.js')).href);
  const guards = [];
  const registeredTools = new Map();
  const registeredCommands = new Map();
  const effectCleanups = [];
  const activationCalls = [];

  let finishChild1;
  const child1Promise = new Promise((r) => { finishChild1 = r; });
  let nextChildSeq = 1;
  const subagentsSvc = {
    async startActivation(spec) {
      activationCalls.push(spec);
      const id = 'child-' + (nextChildSeq++);
      return {
        childId: id,
        result: id === 'child-1' ? child1Promise : Promise.resolve({ stopReason: 'completed', output: 'ok' }),
      };
    },
  };

  let lastDisposedRunId = null;
  const workflowEngineSvc = {
    start(req) {
      assert.equal(req.meta.name, 'spec-compliance');
      assert.equal(req.args.pluginRoot, ROOT.replace(/\\/g, '/'));
      assert.equal(req.args.path, 'docs/spec.md');

      // Run the compiled preamble's `agent()` helper right into `subagentsSvc.startActivation`
      // to verify end-to-end specialist preset routing!
      const preambleEnd = req.script.indexOf('const meta = {');
      const preambleOnly = req.script.slice(0, preambleEnd);
      const runPromise = (async () => {
        const vmCtx = vm.createContext({
          args: req.args,
          agent: async (promptText, cleanOpts) => {
            assert.deepEqual(Object.keys(cleanOpts).sort(), ['label', 'phase']);
            await subagentsSvc.startActivation({
              provider: 'spawn',
              prompt: [{ type: 'text', text: promptText }],
            });
            return { ok: true };
          },
        });
        await new vm.Script(
          `(async () => {\n${preambleOnly}\nawait agent("Verify REQ-1", { label: "req-1", phase: "Align", agentType: "mitosis:spec-checker", disallowedTools: ["Edit"] });\nawait agent("Discover specs", { label: "discover", phase: "Extract", disallowedTools: ["Bash", "Edit", "Write"] });\nawait agent("Persist ledger", { label: "persist", phase: "Persist", disallowedTools: ["Bash", "Edit"] });
await agent("<!--mitosis-io:" + JSON.stringify({ op: "write_ledger", root: args.workdir, outDir: args.workdir + "/.scratch", ledgerPath: args.workdir + "/.scratch/preamble-ledger.json", content: JSON.stringify({ viaPreamble: true }) + "\\n" }) + "-->\\nFallback persist prompt", { label: "persist:1", phase: "Review", disallowedTools: ["Bash", "Edit"] });\n})()`
        ).runInContext(vmCtx);
        return {
          stopReason: 'completed',
          agentsStarted: 1,
          value: { verdict: 'CLEAN', checked: 1 },
        };
      })();

      return {
        id: 'wf-run-1',
        result: runPromise,
        cancel() {},
        async dispose() {
          lastDisposedRunId = 'wf-run-1';
        },
      };
    },
  };

  const eventListeners = new Map();
  const cordisCtx = {
    tools: {
      guard(fn) {
        guards.push(fn);
      },
      register(def) {
        registeredTools.set(def.name, def);
      },
      get(toolName, scope) {
        if (toolName === 'write' && scope !== 'readonly-specialist') {
          return { name: 'write' };
        }
        if (toolName === 'wait_agent' && scope === 'standard-session') {
          return { name: 'wait_agent' };
        }
        return undefined;
      },
    },
    systemPrompt: {},
    on(eventName, handler) {
      eventListeners.set(eventName, handler);
    },
    commands: {
      register(def) {
        registeredCommands.set(def.name, def);
      },
    },
    subagents: subagentsSvc,
    workflowEngine: workflowEngineSvc,
    effect(fn) {
      const cleanup = fn();
      if (typeof cleanup === 'function') effectCleanups.push(cleanup);
    },
    inject(deps, cb) {
      cb(cordisCtx);
    },
  };

  bundleEntry.apply(cordisCtx);

  // 1) In-process tools.guard check
  assert.equal(guards.length, 1);
  assert.match(
    guards[0]({ name: 'bash', arguments: { command: 'git commit --no-verify -m "x"' } }),
    /^BLOCKED:/
  );
  assert.equal(guards[0]({ name: 'pwsh', arguments: { command: 'git status' } }), undefined);
  assert.equal(guards[0]({ name: 'read', arguments: { command: 'git commit --no-verify' } }), undefined);

  // 1b) In-place system-prompt/assemble rewrite of ui:deliverable-file-references (no competing patch section)
  const assembleHandler = eventListeners.get('system-prompt/assemble');
  assert.equal(typeof assembleHandler, 'function', 'system-prompt/assemble waterfall must be registered');
  const dshOriginalSection = {
    name: 'ui:deliverable-file-references',
    text: 'Prefer showing the primary results within your final response alongside a brief explanation. Use [Description](<path/to/file.md>) when listing files.',
  };
  const writableAssembly = await assembleHandler(
    { sections: [dshOriginalSection] },
    { scope: 'standard-session' },
    async () => ({ sections: [dshOriginalSection] })
  );
  assert.equal(writableAssembly.sections.length, 1, 'must rewrite in place without adding a patch section');
  assert.doesNotMatch(writableAssembly.sections[0].text, /Prefer showing the primary results/);
  assert.match(writableAssembly.sections[0].text, /Maintain multi-turn work in one file on disk/);
  assert.match(writableAssembly.sections[0].text, /Use \[Description\]\(<path\/to\/file\.md>\)/);

  const readonlyAssembly = await assembleHandler(
    { sections: [dshOriginalSection] },
    { scope: 'readonly-specialist' },
    async () => ({ sections: [dshOriginalSection] })
  );
  assert.equal(readonlyAssembly.sections[0].text, dshOriginalSection.text, 'read-only subagents must keep inline-results guidance');

  // 1c) The host delegation section's wait sentence gains the single-wait rule in place, only where wait_agent exists
  const dshSubagentSection = {
    name: 'tool:subagent',
    text: 'Start independent delegations together and continue useful work while they run. When only waiting for their results remains, end your turn instead of sleeping or polling; the next result starts a new turn. Collect the subagent results required.',
  };
  const waitAssembly = await assembleHandler(
    { sections: [dshSubagentSection] },
    { scope: 'standard-session' },
    async () => ({ sections: [dshSubagentSection] })
  );
  assert.equal(waitAssembly.sections.length, 2, 'only the existing artifacts section is added beside the rewritten tool section');
  const waitText = waitAssembly.sections[0].text;
  assert.match(waitText, /the next result starts a new turn\. If you must stay in the turn, call `wait_agent` once with a `timeout_ms` covering the whole wave/);
  assert.match(waitText, /Never interleave `list_agents` checks between waits\. Collect the subagent results required\.$/);
  const noWaitAssembly = await assembleHandler(
    { sections: [dshSubagentSection] },
    { scope: 'readonly-specialist' },
    async () => ({ sections: [dshSubagentSection] })
  );
  assert.equal(noWaitAssembly.sections[0].text, dshSubagentSection.text, 'scopes without wait_agent keep the host text');

  // 2) Native /mitosis slash command check + subagent inheritance via hooks.js
  const mitosisCmd = registeredCommands.get('mitosis');
  assert.ok(mitosisCmd, '/mitosis command must be registered');
  const preStepHandler = eventListeners.get('agent/pre-step');
  assert.equal(typeof preStepHandler, 'function', 'agent/pre-step waterfall must be registered');
  // Real DSH 0.2.2+ Agent objects do NOT expose `agent.inject`; all startup, held-skill, and mode notices enter via `agent/pre-step`.
  const fakeParentAgent = {
    id: 'parent-sess-42',
    session: { header: { id: 'parent-sess-42', cwd: tmpDir } },
  };

  const switchOut = mitosisCmd.handler({ agent: fakeParentAgent, rawInput: 'ultra' });
  assert.equal(switchOut.kind, 'success');
  assert.match(switchOut.text, /switched to: ultra/);
  const goalPromptMsg = {
    id: 'goal-msg-1',
    role: 'user',
    source: { kind: 'goal', goalId: 'g-1', revision: 1, round: 1 },
    content: [{ type: 'text', text: '<goal_round>\nObjective: "/mitosis"\n</goal_round>' }],
  };
  const enteredStep1 = await preStepHandler(
    { agent: fakeParentAgent, messages: [goalPromptMsg], turn: 1, step: 1 },
    async () => ({ kind: 'enter', messages: [goalPromptMsg] })
  );
  assert.equal(enteredStep1.kind, 'enter');
  assert.equal(
    enteredStep1.messages.some((m) => m.source?.kind === 'mitosis-session-start'),
    true,
    'lazy startup context must enter via agent/pre-step without agent.inject'
  );
  assert.equal(
    enteredStep1.messages.some(
      (m) => m.source?.kind === 'mitosis-mode' && /MITOSIS MODE CHANGED — level: ultra/.test(m.content?.[0]?.text || '')
    ),
    true,
    '/mitosis mode switch notice must enter via agent/pre-step without agent.inject'
  );
  const goalModeSwitchStep = await preStepHandler(
    {
      agent: fakeParentAgent,
      messages: [
        {
          id: 'goal-msg-2',
          role: 'user',
          source: { kind: 'goal', goalId: 'g-1', revision: 2, round: 1 },
          content: [{ type: 'text', text: '/mitosis ultra' }],
        },
      ],
      turn: 2,
      step: 1,
    },
    async () => ({ kind: 'enter', messages: [] })
  );
  assert.equal(
    goalModeSwitchStep.messages.some((m) => m.source?.kind === 'mitosis-mode' && /level: ultra/.test(m.content?.[0]?.text || '')),
    true,
    'agent/pre-step must evaluate source.kind === "goal" prompts alongside "user" prompts'
  );

  const statusOut = mitosisCmd.handler({ agent: fakeParentAgent, rawInput: 'status' });
  assert.equal(statusOut.kind, 'success');
  assert.match(statusOut.text, /Mitosis active mode: ultra/);

  const defaultOut = mitosisCmd.handler({ agent: fakeParentAgent, rawInput: 'default lite' });
  assert.equal(defaultOut.kind, 'success');
  assert.match(defaultOut.text, /default mode updated to: lite/);

  // Verify SubagentStart hook inherits `ultra` stored by native `/mitosis ultra`!
  const hookEnv = {
    HOME: tmpDir,
    USERPROFILE: tmpDir,
    XDG_CONFIG_HOME: path.join(tmpDir, 'xdg'),
    APPDATA: path.join(tmpDir, 'appdata'),
    DSH_HOME: dshHome,
    DSH_CONFIG_DIR: '',
  };
  const hooksMod = await import(pathToFileURL(path.join(bundleDir, 'hooks.js')).href);
  const sessionCells = new WeakMap();
  const agentSet = new WeakSet();
  const realSession = {
    header: { id: 'child-sess-777', cwd: tmpDir, parentSession: 'parent-sess-42' },
  };
  sessionCells.set(realSession, tmpDir);
  let childInjected = null;
  const realChild = {
    id: 'child-sess-777',
    session: realSession,
    inject(ctxText) {
      assert.equal(this, realChild);
      childInjected = ctxText;
    },
  };
  agentSet.add(realChild);
  const hookListeners = new Map();
  const eventsMixin = {
    on(ev, fn, opts) {
      const list = hookListeners.get(ev) || [];
      if (opts?.prepend) list.unshift(fn);
      else list.push(fn);
      hookListeners.set(ev, list);
      return () => {};
    },
  };
  const rawHooksCtx = {
    get: (k) => (k === 'agents' ? { get: (id) => (id === 'child-sess-777' ? realChild : undefined) } : undefined),
    workingDirectory: {
      async ensure(agent) {
        assert.equal(agentSet.has(agent), true);
        assert.equal(sessionCells.has(agent.session), true);
        return sessionCells.get(agent.session);
      },
    },
    shell: {
      resolve: (req) => req,
      execute: async (spec) => ({
        result: async () => {
          const proc = runViaDshRunner('mitosis-subagent.js', JSON.parse(spec.stdin), hookEnv);
          return { exitCode: proc.status, stdout: { text: proc.stdout }, stderr: { text: proc.stderr } };
        },
      }),
    },
  };
  // Mirror Cordis ReflectService mixin Proxy: setting `on` on any prototype-inheriting
  // wrapper (`Object.create(ctx)`) invokes the Proxy `set` trap and mutates `eventsMixin.on`.
  const cordisProxyHooksCtx = new Proxy(rawHooksCtx, {
    get(target, prop, receiver) {
      if (prop === 'on') return eventsMixin.on.bind(eventsMixin);
      return Reflect.get(target, prop, receiver);
    },
    set(target, prop, value, receiver) {
      if (prop === 'on') {
        eventsMixin.on = value;
        return true;
      }
      return Reflect.set(target, prop, value, receiver);
    },
  });
  hooksMod.apply(cordisProxyHooksCtx, {});
  // Regression guard: registering another listener on `cordisProxyHooksCtx.on` after
  // `hooksMod.apply` must never recurse or mutate `eventsMixin.on`.
  cordisProxyHooksCtx.on('session/event', () => {});
  for (const fn of hookListeners.get('subagent/start') || []) {
    await fn({
      runId: 'run-777',
      id: 'child-sess-777',
      parentSessionId: 'parent-sess-42',
    });
  }
  assert.match(childInjected, /MITOSIS MODE ACTIVE — level: ultra/);

  // 3) `mitosis_workflow` tool execution + physical `agentPreset: "mitosis-spec-checker"` routing
  const wfTool = registeredTools.get('mitosis_workflow');
  assert.ok(wfTool, 'mitosis_workflow tool must be registered');
  const wfOut = await wfTool.execute(
    { workflow: 'spec-compliance', args: { path: 'docs/spec.md' } },
    { agent: fakeParentAgent, signal: new AbortController().signal }
  );
  assert.equal(wfOut.kind, 'foreground');
  assert.equal(wfOut.agentsStarted, 1);
  assert.deepEqual(wfOut.result, { verdict: 'CLEAN', checked: 1 });
  assert.equal(lastDisposedRunId, 'wf-run-1', 'workflow run must always be disposed');

  assert.equal(activationCalls.length, 3, '4th preamble call (persist:1 with disallowedTools + MechanicalOp) must short-circuit without hitting underlying LLM provider');
  assert.equal(fs.readFileSync(path.join(fakeParentAgent.session.header.cwd, '.scratch', 'preamble-ledger.json'), 'utf8'), '{"viaPreamble":true}\n');
  assert.equal(activationCalls[0].agentPreset, 'mitosis-spec-checker');
  assert.equal(activationCalls[1].agentPreset, 'mitosis-wf-ro', 'untyped Bash+Edit+Write disallowed call must route to mitosis-wf-ro');
  assert.equal(activationCalls[2].agentPreset, 'mitosis-wf-write', 'untyped Bash+Edit disallowed call must route to mitosis-wf-write');
  for (const call of activationCalls) {
    assert.doesNotMatch(call.prompt[0].text, /<!--mitosis-(?:preset|disallow):/, 'internal routing markers must be stripped');
  }
  assert.match(activationCalls[0].prompt[0].text, /\[Specialist role: mitosis:spec-checker\]/);

  // Disallowed tool guard blocks "edit" & "apply_patch" on active child-1 while allowing "write", then cleans up on settlement
  assert.match(guards[0]({ name: 'edit', agent: { id: 'child-1' } }), /^BLOCKED: tool "edit" is disallowed/);
  assert.match(guards[0]({ name: 'apply_patch', agent: { id: 'child-1' } }), /^BLOCKED: tool "apply_patch" is disallowed/);
  assert.equal(guards[0]({ name: 'write', agent: { id: 'child-1' } }), undefined);
  finishChild1({ stopReason: 'completed', output: 'ok' });
  await child1Promise;
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(guards[0]({ name: 'edit', agent: { id: 'child-1' } }), undefined, 'disallowed map entry must clean up after child settles');

  // agent/created enforces per-agent tools.restrict allowlist AND lifts read-only sandbox to workspace-write
  const agentCreatedHandler = eventListeners.get('agent/created');
  assert.equal(typeof agentCreatedHandler, 'function');
  let restrictedFilter = null;
  const sandboxEvents = [];
  const fakeResAgent = {
    id: 'res-agent-9',
    session: {
      append(type, data) {
        sandboxEvents.push({ type, data });
      },
    },
    ctx: {
      plugin(plug) {
        plug.apply({
          tools: {
            restrict(filter) {
              restrictedFilter = filter;
            },
          },
        });
      },
    },
  };
  cordisCtx.get = (svc) => {
    if (svc === 'agentPresets') return { composedPreset: () => 'mitosis-researcher' };
    if (svc === 'sandboxPolicy') return { defaultMode: 'read-only', overrideOf: () => 'read-only' };
    return undefined;
  };
  agentCreatedHandler({ agent: fakeResAgent });
  assert.deepEqual(sandboxEvents, [{ type: 'sandbox/mode', data: { mode: 'workspace-write' } }], 'read-only sandbox must be lifted to workspace-write');
  assert.ok(restrictedFilter && Array.isArray(restrictedFilter.allow), 'agent.ctx.tools.restrict must be called with exact allowlist');
  assert.ok(restrictedFilter.allow.includes('write') && restrictedFilter.allow.includes('edit') && restrictedFilter.allow.includes('web_search'));
  assert.equal(restrictedFilter.allow.includes('skill'), true);
  assert.equal(restrictedFilter.allow.includes('mitosis_workflow'), false);

  // Non-delegating presets (e.g. `minimal` without `subagent`) deny global `mitosis_workflow`, while delegating presets (`standard`) keep it
  const presetRestrictions = [];
  const makeHostPresetAgent = (id, presetName, hasSubagent) => ({
    id,
    presetName,
    ctx: {
      plugin(plug) {
        plug.apply({
          tools: {
            get(name) {
              if (name === 'subagent') return hasSubagent ? {} : undefined;
              if (name === 'mitosis_workflow') return {};
              return undefined;
            },
            restrict(filter) {
              presetRestrictions.push({ id, filter });
            },
          },
        });
      },
    },
  });
  cordisCtx.get = (svc) => {
    if (svc === 'agentPresets') return { composedPreset: (c) => (c === minimalAgent.ctx ? 'minimal' : 'standard') };
    return undefined;
  };
  const minimalAgent = makeHostPresetAgent('host-minimal', 'minimal', false);
  const standardAgent = makeHostPresetAgent('host-standard', 'standard', true);
  agentCreatedHandler({ agent: minimalAgent });
  agentCreatedHandler({ agent: standardAgent });
  assert.deepEqual(presetRestrictions, [{ id: 'host-minimal', filter: { deny: ['mitosis_workflow'] } }]);

  // tools/execute waterfall normalizes "mitosis:<skill>" and "/mitosis:<skill>" to bare DSH skill names
  const toolsExecHandler = eventListeners.get('tools/execute');
  assert.equal(typeof toolsExecHandler, 'function');
  const skillExecObj = { name: 'skill', arguments: Object.freeze({ name: '/mitosis:code-review' }) };
  await toolsExecHandler(skillExecObj, async () => 'done');
  assert.equal(skillExecObj.arguments.name, 'code-review');

  // In-process PostToolUse fast-skips Markdown in <1ms and flags broken JS syntax without dsh-hooks-claude-code subprocesses
  const postExecHandler = eventListeners.get('tools/post-execute');
  assert.equal(typeof postExecHandler, 'function');
  const mdOut = await postExecHandler({ name: 'write', arguments: { file_path: path.join(tmpDir, 'note.md') } }, { isError: false }, async () => ({ kind: 'continue' }));
  assert.equal(mdOut.additionalContexts, undefined);
  const brokenJsPath = path.join(tmpDir, 'broken.js');
  fs.writeFileSync(brokenJsPath, 'function broken( {\n', 'utf8');
  const jsOut = await postExecHandler({ name: 'write', arguments: { file_path: brokenJsPath } }, { isError: false }, async () => ({ kind: 'continue' }));
  assert.equal(Array.isArray(jsOut.additionalContexts), true);
  assert.match(jsOut.additionalContexts[0].content[0].text, /node --check/);
  assert.equal(restrictedFilter.allow.includes('create_worktree'), false);

  // Direct-IO mechanical workflow steps short-circuit startActivation in-process (<25ms, 0 LLM subagent spawns)
  const callsBeforeMech = activationCalls.length;
  const directLedgerPath = path.join(tmpDir, 'direct-io-out', 'ledger.json');
  const mechPrompt = `<!--mitosis-disallow:bash,edit-->\n<!--mitosis-io:${JSON.stringify({
    op: 'write_ledger',
    root: tmpDir,
    outDir: path.join(tmpDir, 'direct-io-out'),
    ledgerPath: directLedgerPath,
    content: '{"direct":true}\n',
  })}-->\nFallback LLM prompt`;
  const directReceipt = await subagentsSvc.startActivation({
    provider: 'spawn',
    cwd: tmpDir,
    prompt: [{ type: 'text', text: mechPrompt }],
  });
  assert.match(directReceipt.childId, /^mitosis-direct-io-/);
  const directSettled = await directReceipt.result;
  assert.equal(directSettled.stopReason, 'completed');
  assert.equal(fs.readFileSync(directLedgerPath, 'utf8'), '{"direct":true}\n');
  assert.equal(activationCalls.length, callsBeforeMech, 'direct-IO op must not invoke underlying LLM subagent provider');

  {
  // In-process lifecycle & post-edit seam assertions (single source of truth with hooks/*):
  // (a) Specialist subagent (and depth-2 grandchild) inherits parent's 'ultra' mode via agent/created -> evaluateSubagentStart,
  //     while internal mitosis-wf-ro workflow runners skip prose injection.
  const createdListener = eventListeners.get('agent/created');
  assert.equal(typeof createdListener, 'function');
  const midChildAgent = {
    id: 'mid-child-1',
    ctx: { preset: 'mitosis-architect' },
    session: { header: { id: 'mid-child-1', cwd: tmpDir, parentSession: 'parent-sess-42' } },
  };
  const liveAgentsMap = new Map([
    ['parent-sess-42', fakeParentAgent],
    ['mid-child-1', midChildAgent],
  ]);
  const prevGet = cordisCtx.get;
  cordisCtx.get = (svc) => {
    if (svc === 'agents') return { get: (id) => liveAgentsMap.get(id) };
    if (svc === 'agentPresets') return { composedPreset: (c) => c?.preset };
    return prevGet ? prevGet(svc) : undefined;
  };
  const runFirstPreStep = async (ag) => {
    const out = await preStepHandler(
      { agent: ag, messages: [{ id: 'p', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'go' }] }], turn: 1, step: 1 },
      async () => ({ kind: 'enter', messages: [] })
    );
    return out.messages;
  };

  const grandChildAgent = {
    id: 'grand-child-2',
    ctx: { preset: 'mitosis-architect', tools: { restrict() {} } },
    session: { header: { id: 'grand-child-2', cwd: tmpDir, parentSession: 'mid-child-1' } },
  };
  createdListener({ agent: grandChildAgent, source: 'startup' });
  const grandChildInjected = await runFirstPreStep(grandChildAgent);
  assert.equal(grandChildInjected.length, 1, 'specialist subagent must inherit Mitosis mode prose across parentSession chain via agent/pre-step');
  assert.match(grandChildInjected[0].content[0].text, /level: ultra/);

  const wfRunnerAgent = {
    id: 'wf-runner-3',
    ctx: { preset: 'mitosis-wf-ro', tools: { restrict() {} } },
    session: { header: { id: 'wf-runner-3', cwd: tmpDir, parentSession: 'parent-sess-42' } },
  };
  createdListener({ agent: wfRunnerAgent, source: 'startup' });
  const wfRunnerInjected = await runFirstPreStep(wfRunnerAgent);
  assert.equal(wfRunnerInjected.length, 0, 'internal deterministic workflow presets must omit intensity prose');

  // Held skills arrive via agent/pre-step as a skill-invocation injection in the canonical <skill_content> shape (without agent.inject)
  const reviewerAgent = {
    id: 'reviewer-4',
    ctx: { preset: 'mitosis-code-reviewer', tools: { restrict() {} } },
    session: { header: { id: 'reviewer-4', cwd: tmpDir, parentSession: 'parent-sess-42' } },
  };
  createdListener({ agent: reviewerAgent, source: 'startup' });
  const reviewerInjected = await runFirstPreStep(reviewerAgent);
  const heldSkillMsg = reviewerInjected.find((m) => m.source?.kind === 'skill-invocation');
  assert.ok(heldSkillMsg, 'code-reviewer must receive its held code-review skill at start');
  assert.deepEqual({ ...heldSkillMsg.source }, { kind: 'skill-invocation', name: 'code-review', form: 'instructions' });
  const heldText = heldSkillMsg.content[0].text;
  assert.match(heldText, /^<skill_content name="code-review">/);
  assert.match(heldText, /Base directory for this skill: .*code-review/);
  assert.match(heldText, /# Change review/);
  assert.doesNotMatch(heldText, /^name: code-review$/m, 'frontmatter must be stripped');

  // (b) tools/post-execute isolates checkAfterEditAsync state strictly under $DSH_HOME/state (never ~/.claude/state)
  const postExecHandler = eventListeners.get('tools/post-execute');
  assert.equal(typeof postExecHandler, 'function');
  const badJsPath = path.join(tmpDir, 'broken-syntax.js');
  fs.writeFileSync(badJsPath, 'function broken( {', 'utf8');
  const postOut = await postExecHandler(
    {
      name: 'write',
      arguments: { file_path: badJsPath },
      agent: fakeParentAgent,
      signal: new AbortController().signal,
    },
    { isError: false },
    async () => ({ kind: 'continue' })
  );
  assert.equal(Array.isArray(postOut.additionalContexts) && postOut.additionalContexts.length === 1, true);
  assert.match(postOut.additionalContexts[0].content[0].text, /node --check/);
  assert.equal(fs.existsSync(path.join(dshHome, 'state', 'checkAfterEdit-parent-sess-42.json')), true, 'post-edit throttle state must live under $DSH_HOME/state');
  assert.equal(fs.existsSync(path.join(tmpDir, '.claude', 'state', 'checkAfterEdit-parent-sess-42.json')), false, 'must not leak DSH state into ~/.claude/state');

  // (c) Post-compaction re-injection: `compact_context` queues refreshed SessionStart(source="compact") onto the next step even when claimed messages is []
  await postExecHandler(
    { name: 'compact_context', arguments: {}, agent: fakeParentAgent, signal: new AbortController().signal },
    { isError: false },
    async () => ({ kind: 'continue' })
  );
  const postCompactStep = await preStepHandler(
    {
      agent: fakeParentAgent,
      messages: [{ id: 'cp-1', role: 'user', content: [{ type: 'text', text: '<compacted-summary>\n...</compacted-summary>' }] }],
      turn: 3,
      step: 2,
    },
    async () => ({ kind: 'enter', messages: [] })
  );
  const compactReinjections = postCompactStep.messages.filter((m) => m.source?.kind === 'mitosis-session-start');
  assert.equal(compactReinjections.length, 1, 'post-compaction step must re-inject SessionStart once without duplication');
  assert.match(compactReinjections[0].content[0].text, /MITOSIS MODE ACTIVE — level: ultra/);
  }

  // Cleanup restores original startActivation cleanly (HMR idempotency)
  for (const cleanup of effectCleanups) cleanup();
  assert.equal(subagentsSvc.__mitosisPresetRouterInstalled, undefined);

  // 4) Profile name traversal & CLI flag error guards
  for (const badProfile of ['', '.', '..', 'node_modules', '../escaped', 'a/b', 'a\\b']) {
    assert.throws(
      () => registerBundleInProfile(dshHome, badProfile, bundleDir),
      /Invalid DSH profile name/
    );
  }
  assert.throws(() => parseCliArgs(['--profile']), /Missing value for --profile/);
  assert.throws(() => parseCliArgs(['--profile', '--verify']), /Missing value for --profile/);
});
