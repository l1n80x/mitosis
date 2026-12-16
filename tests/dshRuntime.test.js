'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');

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

function isolateDshEnv(t, baseDir) {
  const saved = Object.fromEntries(ISOLATED_DSH_ENV_KEYS.map((key) => [key, process.env[key]]));
  const dshHome = path.join(baseDir, 'dsh-home');
  const xdgDir = path.join(baseDir, 'xdg-config');
  fs.mkdirSync(dshHome, { recursive: true });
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

test('dsh-runtime modules load directly without CLI scaffolding, expose accurate workflow tool schema, short-circuit MechanicalOp headers, and guard destructive commands', async (t) => {
  const deploySrc = fs.readFileSync(path.join(ROOT, 'scripts', 'deployDsh.js'), 'utf8');
  assert.doesNotMatch(deploySrc, /function buildBundleIndexSource\b/);
  assert.doesNotMatch(deploySrc, /function buildHooksModuleSource\b/);

  const runtimePath = path.join(ROOT, 'scripts', 'dsh-runtime', 'index.mjs');
  const runtimeSrc = fs.readFileSync(runtimePath, 'utf8');
  assert.doesNotMatch(runtimeSrc, /PRESET_MARKER_RE|DISALLOW_MARKER_RE|THREAD_MARKER_RE/);
  assert.doesNotMatch(
    runtimeSrc,
    /require\(['"]\.\.\/|import\(['"]\.\.\//,
    'dsh-runtime/index.mjs must resolve Mitosis modules via MITOSIS_ROOT, never relative repo paths',
  );

  const runtimeUrl = pathToFileURL(runtimePath).href;
  const rt = await import(runtimeUrl);
  assert.equal(rt.workflowToolPlugin, undefined, 'retired workflowToolPlugin export must be removed');
  assert.equal(rt.toolIsolationPlugin, undefined, 'retired toolIsolationPlugin export must be removed');

  // 1. Direct workflow tool schema inspection (guards against undefined workflow names!)
  const wfTool = rt.createMitosisWorkflowTool({
    workflowEngine: {
      start({ args, signal }) {
        let cancelledReason = null;
        return {
          id: 'run-direct-1',
          cancel(reason) {
            cancelledReason = reason;
          },
          result: new Promise((resolve) => {
            if (signal && signal.aborted) {
              resolve({ stopReason: 'cancelled', error: cancelledReason || 'aborted', agentsStarted: 0 });
              return;
            }
            resolve({ stopReason: 'completed', agentsStarted: 2, value: { echoedRoot: args.pluginRoot } });
          }),
          async dispose() {},
        };
      },
    },
  });

  assert.equal(wfTool.name, 'mitosis_workflow');
  assert.doesNotMatch(wfTool.description, /undefined/);
  assert.match(wfTool.description, /5 deterministic Mitosis multi-agent PTC workflows/);
  assert.ok(wfTool.parameters.workflow.enum.includes('repowiki-sync'));

  // 2. Direct MechanicalOp short-circuit via installSubagentPresetRouter
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-dsh-rt-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  isolateDshEnv(t, tmp);
  fs.mkdirSync(path.join(tmp, '.scratch'), { recursive: true });

  let llmFallthroughCalls = 0;
  const subagents = {
    async startActivation(spec) {
      llmFallthroughCalls += 1;
      return { childId: 'llm-child-1', result: Promise.resolve({ output: JSON.stringify(spec), stopReason: 'completed' }) };
    },
  };
  const restore = rt.installSubagentPresetRouter({}, subagents);
  t.after(() => restore());

  const ledgerTarget = path.join(tmp, '.scratch', 'direct.json');
  const mechSpec = {
    op: 'write_ledger',
    outDir: path.join(tmp, '.scratch'),
    ledgerPath: ledgerTarget,
    content: '{"ok":true}\n',
  };
  const receipt = await subagents.startActivation({
    cwd: tmp,
    prompt: [{ type: 'text', text: `<!--mitosis-io:${JSON.stringify(mechSpec)}-->\nFallback prompt` }],
  });
  const outcome = await receipt.result;
  assert.equal(llmFallthroughCalls, 0);
  assert.equal(outcome.stopReason, 'completed');
  assert.equal(fs.readFileSync(ledgerTarget, 'utf8'), '{"ok":true}\n');

  // 3. In-process ctx.tools.guard blocks git commit --no-verify
  const guards = [];
  rt.apply({
    tools: {
      guard(fn) {
        guards.push(fn);
      },
    },
  });
  assert.equal(guards.length, 1);
  assert.match(
    guards[0]({ name: 'bash', arguments: { command: 'git commit --no-verify -m "skip"' } }) || '',
    /BLOCKED/i,
  );
  assert.equal(guards[0]({ name: 'bash', arguments: { command: 'git status' } }), undefined);
});

test('dsh-runtime decodes workflow step envelopes in arbitrary header orders, handles unknown presets safely, and preserves static context when dynamic delta is empty', async (t) => {
  const runtimeUrl = pathToFileURL(path.join(ROOT, 'scripts', 'dsh-runtime', 'index.mjs')).href;
  const rt = await import(runtimeUrl);

  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-dsh-env-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  isolateDshEnv(t, tmp);
  fs.mkdirSync(path.join(tmp, '.scratch'), { recursive: true });

  const activationSpecs = [];
  const subagents = {
    registerProvider() {
      return () => {};
    },
    async startActivation(spec) {
      activationSpecs.push(spec);
      return {
        childId: 'child-order-1',
        result: Promise.resolve({ stopReason: 'completed', output: 'ok' }),
        async dispose() {},
      };
    },
  };
  const guards = [];
  rt.apply({
    tools: {
      guard(fn) {
        guards.push(fn);
      },
    },
  });
  const restore = rt.installSubagentPresetRouter({}, subagents);
  t.after(() => restore());

  // (a) Arbitrary header order with Direct-IO: thread -> disallow -> unknown-preset -> io still short-circuits cleanly
  const orderedLedger = path.join(tmp, '.scratch', 'ordered-direct.json');
  const ioHeader = `<!--mitosis-io:${JSON.stringify({
    op: 'write_ledger',
    outDir: path.join(tmp, '.scratch'),
    ledgerPath: orderedLedger,
    content: '{"ordered":true}\n',
  })}-->`;
  const directReceipt = await subagents.startActivation({
    cwd: tmp,
    prompt: [
      {
        type: 'text',
        text: [
          '<!--mitosis-thread:repowiki:/repowiki/ordered.md-->',
          '<!--mitosis-disallow:bash,edit-->',
          '<!--mitosis-preset:mitosis-nonexistent-role-->',
          ioHeader,
          'Fallback prompt',
        ].join('\n'),
      },
    ],
  });
  const directRes = await directReceipt.result;
  assert.equal(directRes.stopReason, 'completed');
  assert.equal(fs.readFileSync(orderedLedger, 'utf8'), '{"ordered":true}\n');
  assert.equal(activationSpecs.length, 0, 'Direct-IO must short-circuit regardless of leading header order');

  // (b) Unknown preset before disallow: unknown preset is NOT routed, disallow is still enforced, headers are stripped
  let resolveHeldChild;
  const heldPromise = new Promise((r) => {
    resolveHeldChild = r;
  });
  subagents.startActivation;
  let nextSeq = 0;
  const origSpecsLen = activationSpecs.length;
  const subagents2 = {
    async startActivation(spec) {
      activationSpecs.push(spec);
      const id = `unknown-preset-child-${++nextSeq}`;
      return {
        childId: id,
        result: heldPromise,
        async dispose() {},
      };
    },
  };
  const restore2 = rt.installSubagentPresetRouter({}, subagents2);
  t.after(() => restore2());

  const unknownPresetReceipt = await subagents2.startActivation({
    provider: 'spawn',
    prompt: [
      {
        type: 'text',
        text: [
          '<!--mitosis-preset:mitosis-unregistered-specialist-->',
          '<!--mitosis-disallow:edit-->',
          'Inspect repository state only.',
        ].join('\n'),
      },
    ],
  });
  assert.equal(activationSpecs.length, origSpecsLen + 1);
  assert.equal(activationSpecs[origSpecsLen].agentPreset, undefined, 'unregistered preset token must never route to unknown preset');
  assert.equal(activationSpecs[origSpecsLen].prompt[0].text, 'Inspect repository state only.');
  assert.match(
    guards[0]({ name: 'edit', agent: { id: unknownPresetReceipt.childId } }) || '',
    /BLOCKED: tool "edit" is disallowed/,
  );
  resolveHeldChild({ stopReason: 'completed', output: 'ok' });
  await unknownPresetReceipt.result;
});

test('dsh-runtime resumes original subagent session seed on <!--mitosis-thread:...--> repair turns and strips repeated static context', async (t) => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-dsh-resume-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  isolateDshEnv(t, tmp);

  const runtimeUrl = pathToFileURL(path.join(ROOT, 'scripts', 'dsh-runtime', 'index.mjs')).href;
  const rt = await import(runtimeUrl);

  const liveAgents = new Map();
  const activationSpecs = [];
  let registeredProvider = null;

  const parentAgent = { id: 'wf-parent-1', session: { header: { id: 'wf-parent-1', cwd: ROOT } } };
  const turn1Events = [
    { seq: 0, type: 'turn/start' },
    { seq: 1, type: 'tool/result', data: 'read hooks/repowikiEngine.js' },
    { seq: 2, type: 'turn/end' },
    { seq: 3, type: 'unbalanced/trailing' },
  ];

  let childCounter = 0;
  const subagents = {
    registerProvider(provider) {
      registeredProvider = provider;
      return () => {
        if (registeredProvider === provider) registeredProvider = null;
      };
    },
    async startActivation(spec) {
      let prepared = null;
      const childId = spec.childId || `child-seq-${++childCounter}`;
      if (spec.provider === 'mitosis-resume' && registeredProvider) {
        prepared = await registeredProvider.prepareContinuable({ sessionId: childId });
      }
      activationSpecs.push({ ...spec, prepared });
      liveAgents.set(childId, {
        id: childId,
        session: {
          header: { id: childId, parentSession: parentAgent.id, cwd: ROOT },
          snapshotEvents: () => turn1Events,
        },
      });
      const resultPromise = new Promise((resolve) => {
        setImmediate(() => {
          // Match dsh-subagent finishDisposal(): handle.dispose() unregisters childId BEFORE result.resolve()
          liveAgents.delete(childId);
          resolve({
            stopReason: 'completed',
            output: 'done',
            structured: { path: '/repowiki/quickstart.md', ok: true },
          });
        });
      });
      return {
        childId,
        result: resultPromise,
        async dispose() {},
      };
    },
  };

  const ctx = {
    get(service) {
      if (service === 'agents') return liveAgents;
      return null;
    },
  };

  const restore = rt.installSubagentPresetRouter(ctx, subagents);
  t.after(() => restore());

  assert.ok(registeredProvider, 'mitosis-resume SubagentProvider should be registered when registerProvider exists');
  assert.equal(registeredProvider.name, 'mitosis-resume');
  assert.equal(registeredProvider.capabilities.agentPreset, true);
  assert.equal(registeredProvider.capabilities.outputSchema, true);

  // Turn 1: initial writer run with thread BEFORE disallow BEFORE preset, followed immediately by workflow-ptc dispose()
  const turn1Prompt = [
    '<!--mitosis-thread:repowiki:/repowiki/quickstart.md-->',
    '<!--mitosis-disallow:bash-->',
    '<!--mitosis-preset:mitosis-wiki-writer-->',
    '[Specialist role: mitosis:wiki-writer] Writer brief',
    '[Tool boundary] Do NOT invoke or simulate disallowed tools: Bash.',
    '',
    'Author ONLY the single repository wiki page /repowiki/quickstart.md',
  ].join('\n');

  const r1 = await subagents.startActivation({
    provider: 'spawn',
    parent: parentAgent,
    prompt: [{ type: 'text', text: turn1Prompt }],
  });
  await r1.result;
  await r1.dispose();

  // Turn 2: repair turn for the same page thread (headers in reverse order + [Tool boundary] line without colon)
  const turn2Prompt = [
    '<!--mitosis-thread:repowiki:/repowiki/quickstart.md-->',
    '<!--mitosis-disallow:bash-->',
    '<!--mitosis-preset:mitosis-wiki-writer-->',
    '[Specialist role: mitosis:wiki-writer] Writer brief',
    '[Tool boundary] Do NOT invoke or simulate disallowed tools: Bash.',
    '',
    'VALIDATION REPAIR REQUIRED — deterministic verification rejected your page with these exact errors:',
    '1. Evidence range #L999-L1005 exceeds file length in scripts/deployDsh.js',
    'Fix the Markdown file and return a corrected Claim submission.',
    '<!--mitosis-thread-context-->',
    'Author ONLY the single repository wiki page /repowiki/quickstart.md (5000 chars of repeated static brief)',
  ].join('\n');

  const r2 = await subagents.startActivation({
    provider: 'spawn',
    parent: parentAgent,
    prompt: [{ type: 'text', text: turn2Prompt }],
  });

  assert.equal(activationSpecs.length, 2);
  const spec2 = activationSpecs[1];
  assert.equal(spec2.provider, 'mitosis-resume');
  assert.equal(spec2.agentPreset, 'mitosis-wiki-writer');
  assert.ok(typeof spec2.childId === 'string' && spec2.childId.length > 0);
  assert.match(spec2.prompt[0].text, /^VALIDATION REPAIR REQUIRED/);
  assert.doesNotMatch(spec2.prompt[0].text, /\[Tool boundary\]/);
  assert.doesNotMatch(spec2.prompt[0].text, /repeated static brief/);

  assert.deepEqual(spec2.prepared?.seed, turn1Events.slice(0, 3));
  await r2.result;

  // Turn 3: empty dynamicPromptBeforeCut preserves static context and strips only the cut marker without resuming
  const turn3Prompt = [
    '<!--mitosis-thread:repowiki:/repowiki/quickstart.md-->',
    '<!--mitosis-preset:mitosis-wiki-writer-->',
    '[Specialist role: mitosis:wiki-writer] Writer brief',
    '[Tool boundary] Do NOT invoke or simulate disallowed tools: Bash.',
    '<!--mitosis-thread-context-->',
    'Full static specification preserved when dynamic delta is empty.',
  ].join('\n');
  const r3 = await subagents.startActivation({
    provider: 'spawn',
    parent: parentAgent,
    prompt: [{ type: 'text', text: turn3Prompt }],
  });
  await r3.result;
  const spec3 = activationSpecs[2];
  assert.equal(spec3.provider, 'spawn');
  assert.doesNotMatch(spec3.prompt[0].text, /<!--mitosis-thread-context-->/);
  assert.match(spec3.prompt[0].text, /Full static specification preserved when dynamic delta is empty\./);

  rt.clearThreadSeedsForParent(parentAgent.id);
});
