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
