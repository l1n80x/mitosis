'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');

test('dsh-runtime modules load directly without CLI scaffolding, expose accurate workflow tool schema, short-circuit MechanicalOp headers, and guard destructive commands', async (t) => {
  const deploySrc = fs.readFileSync(path.join(ROOT, 'scripts', 'deployDsh.js'), 'utf8');
  assert.doesNotMatch(deploySrc, /function buildBundleIndexSource\b/);
  assert.doesNotMatch(deploySrc, /function buildHooksModuleSource\b/);

  const runtimeUrl = pathToFileURL(path.join(ROOT, 'scripts', 'dsh-runtime', 'index.mjs')).href;
  const rt = await import(runtimeUrl);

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

test('dsh-runtime hooks-bridge createHooksBridgePlugin enriches SubagentStart stdin with parent_session_id via read-only Proxy', async () => {
  const hooksUrl = pathToFileURL(path.join(ROOT, 'scripts', 'dsh-runtime', 'hooks-bridge.mjs')).href;
  const { createHooksBridgePlugin } = await import(hooksUrl);

  let capturedRequest = null;
  const fakeBridge = {
    name: 'fake-hooks-bridge',
    inject: ['shell'],
    Config: {},
    apply(proxiedCtx) {
      proxiedCtx.shell.resolve({
        stdin: JSON.stringify({ hook_event_name: 'SubagentStart', agent_id: 'child-100' }) + '\n',
      });
    },
  };

  const plugin = createHooksBridgePlugin(fakeBridge);
  plugin.apply(
    {
      on(ev, fn) {
        if (ev === 'subagent/start') fn({ id: 'child-100', parentSessionId: 'parent-42' });
      },
      get() {
        return null;
      },
      shell: {
        resolve(req) {
          capturedRequest = req;
          return { exitCode: 0 };
        },
      },
    },
    {},
  );
  const enriched = JSON.parse(capturedRequest.stdin);
  assert.equal(enriched.parent_session_id, 'parent-42');
  assert.equal(capturedRequest.stdin.endsWith('\n'), true);
});

test('dsh-runtime resumes original subagent session seed on <!--mitosis-thread:...--> repair turns and strips repeated static context', async (t) => {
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

  // Turn 1: initial writer run, followed immediately by workflow-ptc dispose()
  const turn1Prompt = [
    '<!--mitosis-preset:mitosis-wiki-writer-->',
    '<!--mitosis-thread:repowiki:/repowiki/quickstart.md-->',
    '[Specialist role: mitosis:wiki-writer] Writer brief',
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

  // Turn 2: repair turn for the same page thread
  const turn2Prompt = [
    '<!--mitosis-preset:mitosis-wiki-writer-->',
    '<!--mitosis-thread:repowiki:/repowiki/quickstart.md-->',
    '[Specialist role: mitosis:wiki-writer] Writer brief',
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
  assert.doesNotMatch(spec2.prompt[0].text, /repeated static brief/);

  assert.deepEqual(spec2.prepared?.seed, turn1Events.slice(0, 3));

  await r2.result;
  rt.clearThreadSeedsForParent(parentAgent.id);
});
