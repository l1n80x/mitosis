const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const { spawnSync, execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const frontmatterCodec = require('../scripts/lib/frontmatter');
const { decodeStepEnvelope } = require('../hooks/workflowEnvelope');
const { parseMechanicalOpHeader, executeMechanicalOp } = require('../hooks/workflowMechanicalIo');
const {
  deployDsh,
  BUNDLE_NAME,
  parseCliArgs,
  registerBundleInProfile,
  buildSpecialistPresets,
  compileWorkflowsForDsh,
  dumpYamlNode,
} = require('../scripts/deployDsh');

const ISOLATED_DSH_ENV_KEYS = [
  'DSH_HOME',
  'DSH_CONFIG_DIR',
  'XDG_CONFIG_HOME',
  'MITOSIS_DEFAULT_MODE',
  'PONYTAIL_DEFAULT_MODE',
  'MITOSIS_HOST',
  'MITOSIS_SUBAGENT_MATCHER',
  'MITOSIS_ALLOW_NO_VERIFY',
];

function isolateDshEnv(t, dshHome, xdgDir) {
  const saved = Object.fromEntries(ISOLATED_DSH_ENV_KEYS.map((key) => [key, process.env[key]]));
  fs.mkdirSync(xdgDir, { recursive: true });
  process.env.DSH_HOME = dshHome;
  delete process.env.DSH_CONFIG_DIR;
  process.env.XDG_CONFIG_HOME = xdgDir;
  delete process.env.MITOSIS_DEFAULT_MODE;
  delete process.env.PONYTAIL_DEFAULT_MODE;
  delete process.env.MITOSIS_HOST;
  delete process.env.MITOSIS_SUBAGENT_MATCHER;
  delete process.env.MITOSIS_ALLOW_NO_VERIFY;
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

test('deployDsh stays a lean (<550 lines) orchestrator without checkBundle imports, splits assets & compiler under scripts/dsh/, and retires dead DSH bridge shims', () => {
  const deployPath = path.join(ROOT, 'scripts', 'deployDsh.js');
  const deploySrc = fs.readFileSync(deployPath, 'utf8');
  const lineCount = deploySrc.split('\n').length;
  assert.ok(lineCount < 550, `expected scripts/deployDsh.js < 550 lines, got ${lineCount}`);
  assert.doesNotMatch(deploySrc, /checkBundle/, 'scripts/deployDsh.js must not import scripts/checkBundle.js');

  assert.equal(fs.existsSync(path.join(ROOT, 'scripts', 'dsh', 'assets.js')), true);
  assert.equal(fs.existsSync(path.join(ROOT, 'scripts', 'dsh', 'compileBundle.js')), true);
  assert.equal(typeof buildSpecialistPresets, 'function');
  assert.equal(typeof compileWorkflowsForDsh, 'function');
  assert.equal(dumpYamlNode, frontmatterCodec.dumpYamlNode);

  for (const retiredRel of [
    'hooks/dsh-hooks.json',
    'hooks/dshHookRunner.js',
    'scripts/dsh-runtime/hooks-bridge.mjs',
    'scripts/dsh-runtime/workflow-tool.mjs',
    'scripts/dsh-runtime/tool-isolation.mjs',
  ]) {
    assert.equal(
      fs.existsSync(path.join(ROOT, retiredRel)),
      false,
      `retired zero-caller shim must be deleted: ${retiredRel}`,
    );
  }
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
  fs.mkdirSync(presetsDir, { recursive: true });
  fs.writeFileSync(path.join(fakeCliRoot, 'package.json'), '{"name":"fake-dsh-cli","version":"0.0.0"}\n');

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

  // Pre-seed legacy Mitosis skill symlinks + stale workflow files + retired bridge/subplugin artifacts + user-owned custom skill
  fs.mkdirSync(path.join(bundleDir, 'workflows-dsh'), { recursive: true });
  fs.writeFileSync(path.join(bundleDir, 'workflows-dsh', 'retired-flow.meta.json'), '{}\n');
  fs.writeFileSync(path.join(bundleDir, 'workflows-dsh', 'retired-flow.body.js'), '// old\n');
  const staleBundleArtifacts = [
    'hooks.js',
    'hooks-bridge.mjs',
    'workflow-tool.js',
    'workflow-tool.mjs',
    'tool-isolation.js',
    'tool-isolation.mjs',
    'dsh-hooks.json',
    'hooks-icon.svg',
    'workflow-icon.svg',
    path.join('hooks', 'legacy-hook.js'),
    path.join('hooks-locale', 'en.json'),
    path.join('workflow-locale', 'en.json'),
  ];
  for (const staleRel of staleBundleArtifacts) {
    const staleAbs = path.join(bundleDir, staleRel);
    fs.mkdirSync(path.dirname(staleAbs), { recursive: true });
    fs.writeFileSync(staleAbs, 'stale\n', 'utf8');
  }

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

  // Verify DSH display metadata contract: root-only exports, 36x36 transparent icon, 640x300 text-free detail preview, and zero stale bridge artifacts
  const pkgManifest = JSON.parse(fs.readFileSync(path.join(bundleDir, 'package.json'), 'utf8'));
  assert.equal(pkgManifest.exports['.'], './index.js');
  assert.equal(pkgManifest.exports['./icon'], './icon.svg');
  assert.equal(pkgManifest.exports['./locale/*.json'], './locale/*.json');
  assert.equal(pkgManifest.exports['./cordis.patch.yml'], './cordis.patch.yml');
  for (const retiredExport of [
    './hooks',
    './hooks/icon',
    './hooks/locale/*.json',
    './workflow-tool',
    './workflow-tool/icon',
    './workflow-tool/locale/*.json',
    './tool-isolation',
    './tool-isolation/icon',
    './tool-isolation/locale/*.json',
  ]) {
    assert.equal(pkgManifest.exports[retiredExport], undefined, `retired subpath export must be omitted: ${retiredExport}`);
  }
  for (const prunedEntry of [
    'hooks.js',
    'hooks-bridge.mjs',
    'workflow-tool.js',
    'workflow-tool.mjs',
    'tool-isolation.js',
    'tool-isolation.mjs',
    'dsh-hooks.json',
    'hooks-icon.svg',
    'workflow-icon.svg',
    'hooks',
    'hooks-locale',
    'workflow-locale',
  ]) {
    assert.equal(
      fs.existsSync(path.join(bundleDir, prunedEntry)),
      false,
      `incremental deployDsh must prune stale artifact from bundleDir: ${prunedEntry}`,
    );
    assert.equal(
      pkgManifest.files.includes(prunedEntry),
      false,
      `bundle package.json files must omit retired artifact: ${prunedEntry}`,
    );
  }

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

  const svg = fs.readFileSync(path.join(bundleDir, 'icon.svg'), 'utf8');
  assert.match(svg, /viewBox="0 0 36 36"/, 'icon.svg must use 36x36 DSH icon canvas');
  assert.doesNotMatch(svg, /<text|<style|<script|foreignObject/i, 'icon.svg must be self-contained geometry');
  const previewSvg = fs.readFileSync(path.join(bundleDir, 'docs', 'preview.svg'), 'utf8');
  assert.match(previewSvg, /viewBox="0 0 640 300"/);
  assert.doesNotMatch(previewSvg, /<text|<style|<script|foreignObject/i);
  const enMeta = JSON.parse(fs.readFileSync(path.join(bundleDir, 'locale', 'en.json'), 'utf8')).meta;
  const zhMeta = JSON.parse(fs.readFileSync(path.join(bundleDir, 'locale', 'zh.json'), 'utf8')).meta;
  assert.equal(enMeta.detail, 'docs/DETAIL.md');
  assert.equal(zhMeta.detail, 'docs/DETAIL.zh.md');
  assert.equal(fs.existsSync(path.join(bundleDir, enMeta.detail)), true);
  assert.equal(fs.existsSync(path.join(bundleDir, zhMeta.detail)), true);

  // Isolate DSH_CONFIG_DIR, DSH_HOME, XDG_CONFIG_HOME, and MITOSIS_* / PONYTAIL_* env vars
  // before spawning sync-from-mitosis.mjs or driving the generated Cordis bundle in-process.
  const xdgDir = path.join(tmpDir, 'xdg');
  isolateDshEnv(t, dshHome, xdgDir);

  // Execute generated sync-from-mitosis.mjs inside a spaced path
  const syncEnv = { ...process.env, DSH_HOME: dshHome, XDG_CONFIG_HOME: xdgDir, DSH_CLI_ROOT: fakeCliRoot };
  for (const key of ['DSH_CONFIG_DIR', 'MITOSIS_DEFAULT_MODE', 'PONYTAIL_DEFAULT_MODE', 'MITOSIS_HOST', 'MITOSIS_SUBAGENT_MATCHER', 'MITOSIS_ALLOW_NO_VERIFY']) {
    delete syncEnv[key];
  }
  const syncRun = spawnSync(process.execPath, [path.join(bundleDir, 'sync-from-mitosis.mjs')], {
    env: syncEnv,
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

  const offOut = mitosisCmd.handler({ agent: fakeParentAgent, rawInput: 'off' });
  assert.equal(offOut.kind, 'success');
  assert.match(offOut.text, /switched to: off/);
  assert.match(mitosisCmd.handler({ agent: fakeParentAgent, rawInput: 'status' }).text, /Mitosis active mode: off/);
  const offNoticeStep = await preStepHandler(
    { agent: fakeParentAgent, messages: [], turn: 2, step: 2 },
    async () => ({ kind: 'enter', messages: [] }),
  );
  assert.equal(
    offNoticeStep.messages.some((m) => m.source?.kind === 'mitosis-mode' && m.content?.[0]?.text === 'MITOSIS MODE OFF'),
    true,
    '/mitosis off must emit canonical switchSessionMode notice via hooks/lifecycleEngine.js',
  );
  // Restore ultra for downstream subagent inheritance checks
  mitosisCmd.handler({ agent: fakeParentAgent, rawInput: 'ultra' });
  await preStepHandler(
    { agent: fakeParentAgent, messages: [], turn: 2, step: 3 },
    async () => ({ kind: 'enter', messages: [] }),
  );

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

  // Held skills arrive via agent/pre-step as a skill-invocation injection in the canonical <skill_content> shape (without agent.inject),
  // using stripFrontmatter from scripts/lib/frontmatter.js (handling trailing horizontal whitespace on --- fences)
  const deployedCodeReviewSkillPath = path.join(runtimeCfg.heldSkillsDir, 'code-review', 'SKILL.md');
  const rawDeployedSkill = fs.readFileSync(deployedCodeReviewSkillPath, 'utf8');
  fs.writeFileSync(
    deployedCodeReviewSkillPath,
    rawDeployedSkill.replace(/^---\n/, '---   \n'),
    'utf8',
  );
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

  // 5) Compiled workflow preamble hoists multi-header inner envelopes (thread + io) above role/boundary lines
  const wfSampleBody = fs.readFileSync(path.join(bundleDir, 'workflows-dsh', 'repowiki-sync.body.js'), 'utf8');
  const samplePreamble = wfSampleBody.slice(0, wfSampleBody.indexOf('const meta = {'));
  let capturedEncodedPrompt = null;
  const hoistCtx = vm.createContext({
    args: { workdir: tmpDir },
    agent: (p) => {
      capturedEncodedPrompt = p;
      return Promise.resolve({ ok: true });
    },
  });
  await new vm.Script(
    `(async () => {\n${samplePreamble}\nconst inner = "<!--mitosis-thread:repowiki:/repowiki/quickstart.md-->\\n<!--mitosis-io:" + JSON.stringify({ op: "write_ledger", outDir: "/tmp/x", ledgerPath: "/tmp/x/l.json", content: "{}" }) + "-->\\nFallback body";\nawait agent(inner, { label: "w1", phase: "Author", agentType: "mitosis:wiki-writer", disallowedTools: ["Bash"] });\n})()`,
  ).runInContext(hoistCtx);
  const decodedCompiled = decodeStepEnvelope(capturedEncodedPrompt);
  assert.equal(decodedCompiled.preset, 'mitosis-wiki-writer');
  assert.ok(decodedCompiled.disallow.includes('bash'));
  assert.equal(decodedCompiled.threadKey, 'repowiki:/repowiki/quickstart.md');
  assert.equal(decodedCompiled.ioPayload?.op, 'write_ledger');
  assert.match(decodedCompiled.body, /^\[Specialist role: mitosis:wiki-writer\]/);

  // 6) Profile name traversal & CLI flag error guards
  for (const badProfile of ['', '.', '..', 'node_modules', '../escaped', 'a/b', 'a\\b']) {
    assert.throws(
      () => registerBundleInProfile(dshHome, badProfile, bundleDir),
      /Invalid DSH profile name/
    );
  }
  assert.throws(() => parseCliArgs(['--profile']), /Missing value for --profile/);
  assert.throws(() => parseCliArgs(['--profile', '--verify']), /Missing value for --profile/);
});

test('compiled DSH workflow agent() preamble freezes null-prototype role maps, fails closed on unregistered or prototype agentType, and enforces own-__proto__ io parity', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-dsh-sec-preamble-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const bundleDir = path.join(tmpDir, 'bundle');
  const workflowsDestDir = path.join(bundleDir, 'workflows-dsh');
  const { roleBriefMap, rolePresetMap } = buildSpecialistPresets(ROOT, bundleDir, true);
  compileWorkflowsForDsh(ROOT, workflowsDestDir, roleBriefMap, rolePresetMap);

  const improveBody = fs.readFileSync(path.join(workflowsDestDir, 'improve.body.js'), 'utf8');
  const preamble = improveBody.slice(0, improveBody.indexOf('const meta = {'));

  const rawCalls = [];
  const vmCtx = vm.createContext({
    args: { workdir: tmpDir },
    agent: (fullPrompt, cleanOpts) => {
      rawCalls.push({ fullPrompt, cleanOpts });
      return Promise.resolve({ ok: true });
    },
  });
  const callCompiledAgent = new vm.Script(
    `(() => {\n${preamble}\nreturn { agent, roleBriefsProto: Object.getPrototypeOf(__MITOSIS_ROLE_BRIEFS), rolePresetsProto: Object.getPrototypeOf(__MITOSIS_ROLE_PRESETS), roleBriefsFrozen: Object.isFrozen(__MITOSIS_ROLE_BRIEFS), rolePresetsFrozen: Object.isFrozen(__MITOSIS_ROLE_PRESETS) };\n})()`,
  ).runInContext(vmCtx);

  assert.equal(callCompiledAgent.roleBriefsProto, null, '__MITOSIS_ROLE_BRIEFS must use null prototype');
  assert.equal(callCompiledAgent.rolePresetsProto, null, '__MITOSIS_ROLE_PRESETS must use null prototype');
  assert.equal(callCompiledAgent.roleBriefsFrozen, true, '__MITOSIS_ROLE_BRIEFS must be frozen');
  assert.equal(callCompiledAgent.rolePresetsFrozen, true, '__MITOSIS_ROLE_PRESETS must be frozen');

  // 1) Unregistered namespaced agentType, Object.prototype keys, and non-string/malformed role keys fail closed without calling __dshRawAgent
  const invalidRoleSpecs = [
    { opts: { agentType: 'external:unregistered-reviewer', disallowedTools: ['Edit', 'Write'] }, expectedRe: /Agent type 'external:unregistered-reviewer' not found/ },
    { opts: { agentType: 'toString', disallowedTools: ['Bash', 'Edit', 'Write'] }, expectedRe: /Agent type 'toString' not found/ },
    { opts: { agentType: 'constructor', disallowedTools: ['Edit'] }, expectedRe: /Agent type 'constructor' not found/ },
    { opts: { agentType: '__proto__' }, expectedRe: /Agent type '__proto__' not found/ },
    { opts: { subagent_type: 'external:unregistered-reviewer' }, expectedRe: /Agent type 'external:unregistered-reviewer' not found/ },
    { opts: { subagent_type: 'valueOf' }, expectedRe: /Agent type 'valueOf' not found/ },
    { opts: { agentType: '   ' }, expectedRe: /Agent type '   ' not found/ },
    { opts: { agentType: 123 }, expectedRe: /Agent type '123' not found/ },
    { opts: { agentType: true }, expectedRe: /Agent type 'true' not found/ },
    { opts: { agentType: ['mitosis:code-reviewer'] }, expectedRe: /Agent type '.*' not found/ },
    { opts: { agentType: Object.create(null) }, expectedRe: /Agent type '.*' not found/ },
    { opts: { agentType: 'mitosis:code-reviewer', subagent_type: 'external:unregistered-reviewer' }, expectedRe: /Agent type 'external:unregistered-reviewer' not found/ },
  ];

  for (const { opts, expectedRe } of invalidRoleSpecs) {
    let returnedPromise;
    assert.doesNotThrow(() => {
      returnedPromise = callCompiledAgent.agent('Inspect target repository', opts);
    }, 'compiled agent() must return a rejected Promise rather than throwing synchronously');
    await assert.rejects(returnedPromise, expectedRe);
  }
  assert.equal(rawCalls.length, 0, '__dshRawAgent must never be invoked when agentType/subagent_type fails validation');

  // 2) Registered Mitosis specialist agentTypes (namespaced, short, preset-id, and subagent_type) continue to route cleanly
  await callCompiledAgent.agent('Audit diff', {
    label: 'rev-1',
    phase: 'Review',
    agentType: 'mitosis:code-reviewer',
    disallowedTools: ['Edit', 'Write'],
  });
  await callCompiledAgent.agent('Check spec via subagent_type', {
    label: 'spec-1',
    subagent_type: 'spec-checker',
    disallowedTools: ['Bash'],
  });
  // 3) No-agentType confined disallowedTools calls continue to select confined mitosis-wf-* presets
  await callCompiledAgent.agent('Read-only discovery', {
    label: 'discover',
    disallowedTools: ['Bash', 'Edit', 'Write'],
  });
  await callCompiledAgent.agent('Empty-string agentType falls back to confined preset', {
    label: 'fallback',
    agentType: '',
    disallowedTools: ['Bash', 'Edit'],
  });

  assert.equal(rawCalls.length, 4);
  const revEnv = decodeStepEnvelope(rawCalls[0].fullPrompt);
  assert.equal(revEnv.preset, 'mitosis-code-reviewer');
  assert.deepEqual(revEnv.disallow, ['apply_patch', 'edit', 'write']);
  assert.match(revEnv.body, /^\[Specialist role: mitosis:code-reviewer\] /);
  assert.deepEqual({ ...rawCalls[0].cleanOpts }, { label: 'rev-1', phase: 'Review' });

  const specEnv = decodeStepEnvelope(rawCalls[1].fullPrompt);
  assert.equal(specEnv.preset, 'mitosis-spec-checker');
  assert.ok(specEnv.disallow.includes('bash'));
  assert.match(specEnv.body, /^\[Specialist role: spec-checker\] /);

  const roEnv = decodeStepEnvelope(rawCalls[2].fullPrompt);
  assert.equal(roEnv.preset, 'mitosis-wf-ro');
  assert.ok(roEnv.disallow.includes('bash') && roEnv.disallow.includes('edit') && roEnv.disallow.includes('write'));

  const writeEnv = decodeStepEnvelope(rawCalls[3].fullPrompt);
  assert.equal(writeEnv.preset, 'mitosis-wf-write');
  assert.ok(writeEnv.disallow.includes('bash') && writeEnv.disallow.includes('edit') && !writeEnv.disallow.includes('write'));

  // 4) __peelInnerEnvelope rejects own "__proto__" keys anywhere in <!--mitosis-io:...--> JSON payloads (root or nested),
  //    halting inner header peeling before subsequent headers so threadKey cannot hoist past a malformed io line
  rawCalls.length = 0;
  const rootProtoPrompt =
    '<!--mitosis-io:{"__proto__":{"polluted":true}}-->\n<!--mitosis-thread:repowiki:/repowiki/a.md-->\nBody A';
  const nestedProtoPrompt =
    '<!--mitosis-io:{"items":[{"__proto__":1}]}-->\n<!--mitosis-thread:repowiki:/repowiki/b.md-->\nBody B';

  await callCompiledAgent.agent(rootProtoPrompt, {
    label: 'proto-root',
    disallowedTools: ['Bash', 'Edit', 'Write'],
  });
  await callCompiledAgent.agent(nestedProtoPrompt, {
    label: 'proto-nested',
    agentType: 'mitosis:wiki-writer',
    disallowedTools: ['Bash'],
  });

  assert.equal(rawCalls.length, 2);
  const decodedRootProto = decodeStepEnvelope(rawCalls[0].fullPrompt);
  assert.equal(decodedRootProto.preset, 'mitosis-wf-ro');
  assert.equal(decodedRootProto.ioPayload, null);
  assert.equal(decodedRootProto.threadKey, null, 'thread header behind own-__proto__ io line must not be hoisted');
  assert.match(decodedRootProto.body, /<!--mitosis-io:\{"__proto__":\{"polluted":true\}\}-->/);

  const decodedNestedProto = decodeStepEnvelope(rawCalls[1].fullPrompt);
  assert.equal(decodedNestedProto.preset, 'mitosis-wiki-writer');
  assert.equal(decodedNestedProto.ioPayload, null);
  assert.equal(decodedNestedProto.threadKey, null, 'thread header behind nested own-__proto__ io line must not be hoisted');
  assert.match(decodedNestedProto.body, /<!--mitosis-io:\{"items":\[\{"__proto__":1\}\]}-->/);

  const validNestedIoPrompt =
    '<!--mitosis-io:{"op":"write_ledger","meta":{"items":[{"ok":true}]}}-->\n<!--mitosis-thread:repowiki:/repowiki/c.md-->\nBody C';
  await callCompiledAgent.agent(validNestedIoPrompt, {
    label: 'valid-nested-io',
    agentType: 'mitosis:wiki-writer',
    disallowedTools: ['Bash'],
  });
  const decodedValidNestedIo = decodeStepEnvelope(rawCalls[2].fullPrompt);
  assert.equal(decodedValidNestedIo.preset, 'mitosis-wiki-writer');
  assert.equal(decodedValidNestedIo.threadKey, 'repowiki:/repowiki/c.md');
  assert.deepEqual(decodedValidNestedIo.ioPayload, { op: 'write_ledger', meta: { items: [{ ok: true }] } });

  // 5) End-to-end compiled improve.body.js specialist trampoline halts with reviewer-unavailable
  //    on unregistered external:unregistered-reviewer without spawning any specialist subagent
  const repoDir = path.join(fs.realpathSync(tmpDir), 'target-repo');
  fs.mkdirSync(path.join(repoDir, 'skills', 'demo'), { recursive: true });
  fs.writeFileSync(path.join(repoDir, 'skills', 'demo', 'SKILL.md'), '# Demo\n', 'utf8');
  execFileSync('git', ['init', '-q'], { cwd: repoDir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
  execFileSync('git', ['add', '-A'], { cwd: repoDir });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: repoDir });

  const spawnedLlmLabels = [];
  const improveVmCtx = vm.createContext({
    args: {
      target: path.join(repoDir, 'skills', 'demo'),
      reviewer: { kind: 'skill', name: 'mitosis:code-review' },
      maxRounds: 1,
    },
    phase: () => {},
    log: () => {},
    parallel: (fns) => Promise.all(fns.map((fn) => fn())),
    agent: async (encodedPrompt, cleanOpts = {}) => {
      const mech = parseMechanicalOpHeader(encodedPrompt);
      if (mech) {
        const res = await executeMechanicalOp(mech.spec, {
          cwd: repoDir,
          mitosisRoot: ROOT,
          availableSkills: new Set(['mitosis:code-review']),
        });
        return cleanOpts.schema ? res.structured : res.output;
      }
      spawnedLlmLabels.push({ label: cleanOpts.label, env: decodeStepEnvelope(encodedPrompt) });
      if (cleanOpts.label === 'review:1') {
        return {
          mode: 'dispatch',
          findings: [],
          verified_fixed: [],
          summary: 'dispatching specialist',
          agents: [
            {
              agentType: 'external:unregistered-reviewer',
              label: 'sec',
              prompt: 'Inspect target repo',
            },
          ],
        };
      }
      throw new Error(`Unexpected LLM subagent dispatch: ${cleanOpts.label}`);
    },
  });

  const improveOut = await new vm.Script(`(async () => {\n${improveBody}\n})()`, {
    filename: 'workflow:improve',
  }).runInContext(improveVmCtx);

  assert.equal(improveOut.halted, 'reviewer-unavailable');
  assert.deepEqual(
    spawnedLlmLabels.map((x) => x.label),
    ['review:1'],
    'unregistered trampoline specialist must reject in compiled agent() before reaching __dshRawAgent',
  );
  assert.equal(spawnedLlmLabels[0].env.preset, 'mitosis-wf-exec');
  assert.deepEqual(spawnedLlmLabels[0].env.disallow, ['apply_patch', 'edit', 'write']);
});



test('compileCordisPatchYaml disables native tool-workflow in web presets iff hasMitosisWorkflow is true', () => {
  const { patchShippedPresetYaml } = require('../scripts/dsh/compileBundle');
  const shippedStandard = [
    '- insert:',
    '    - id: preset-standard',
    "      name: '@deepseek-ai/dsh-agent-preset'",
    '      config:',
    '        id: standard',
    '        plugins:',
    '          - id: delegation',
    "            name: 'cordis:group'",
    '            config:',
    '              - id: tool-subagent',
    "                name: '@deepseek-ai/dsh-tool-subagent'",
    '                config:',
    '                  provider: spawn',
    '                  modelDiscovery: true',
    '              - id: workflow-ptc',
    "                name: '@deepseek-ai/dsh-workflow-ptc'",
    '                config:',
    '                  provider: spawn',
    '              - id: tool-workflow',
    "                name: '@deepseek-ai/dsh-tool-workflow'",
  ].join('\n');

  const withMitosisWf = patchShippedPresetYaml(
    shippedStandard,
    'standard',
    ['mitosis-code-reviewer'],
    'standard.patch.yml',
    { disableNativeWorkflow: true },
  );
  assert.match(
    withMitosisWf,
    /- id: tool-workflow\n\s+name: '@deepseek-ai\/dsh-tool-workflow'\n\s+disabled: true/,
    'standard preset override must disable native tool-workflow when mitosis_workflow is present',
  );

  const withoutMitosisWf = patchShippedPresetYaml(
    shippedStandard,
    'standard',
    ['mitosis-code-reviewer'],
    'standard.patch.yml',
    { disableNativeWorkflow: false },
  );
  assert.doesNotMatch(
    withoutMitosisWf,
    /disabled: true/,
    'standard preset override must preserve native tool-workflow when mitosis_workflow is absent',
  );
});
