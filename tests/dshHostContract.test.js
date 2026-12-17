'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const util = require('node:util');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const { parseFrontmatterYaml } = require('../scripts/lib/frontmatter');
const { deployDsh, detectDshCliRoot, BUNDLE_NAME } = require('../scripts/deployDsh');

// Subset of @deepseek-ai/dsh-agent `interface Agent` that dsh-runtime is
// permitted to read or invoke. `inject` is intentionally excluded even though
// newer DSH builds declare it on `Agent`: dsh-runtime must deliver context
// deterministically through `agent/pre-step` rather than `agent.inject(...)`.
const STRICT_AGENT_ALLOWLIST = Object.freeze([
  'id',
  'options',
  'session',
  'model',
  'inbox',
  'status',
  'ctx',
  'cancel',
  'whenIdle',
]);
const STRICT_AGENT_ALLOWLIST_SET = new Set(STRICT_AGENT_ALLOWLIST);
const ALLOWED_INSPECTION_SYMBOLS = new Set([
  Symbol.toStringTag,
  util.inspect.custom,
]);

function createStrictAgentProxy(backing = {}) {
  const target = Object.freeze({
    id: backing.id ?? 'strict-agent-default',
    options: backing.options ?? Object.freeze({}),
    session:
      backing.session ??
      Object.freeze({
        header: Object.freeze({
          id: backing.id ?? 'strict-agent-default',
          parentSession: null,
          cwd: ROOT,
        }),
        snapshotEvents: () => [],
        append: () => {},
      }),
    model:
      backing.model ??
      Object.freeze({
        current: () => undefined,
        select: () => {},
      }),
    inbox:
      backing.inbox ??
      Object.freeze({
        nextTurn: Object.freeze([]),
        nextStep: Object.freeze([]),
        clear: () => {},
        append: () => {},
        prepend: () => {},
        replace: () => false,
        remove: () => false,
        splice: () => [],
      }),
    status: backing.status ?? 'idle',
    get ctx() {
      return typeof backing.getCtx === 'function' ? backing.getCtx() : (backing.ctx ?? null);
    },
    cancel: backing.cancel ?? (() => {}),
    whenIdle: backing.whenIdle ?? (() => Promise.resolve()),
  });

  return new Proxy(target, {
    get(obj, prop, receiver) {
      if (typeof prop === 'symbol') {
        if (ALLOWED_INSPECTION_SYMBOLS.has(prop)) {
          return prop === Symbol.toStringTag ? 'StrictDshAgent' : undefined;
        }
        throw new TypeError(
          `StrictAgentContractViolation: illegal access to undeclared Agent symbol ${String(prop)}`,
        );
      }
      if (!STRICT_AGENT_ALLOWLIST_SET.has(prop)) {
        throw new TypeError(
          `StrictAgentContractViolation: illegal access to undeclared Agent property "${prop}"`,
        );
      }
      return Reflect.get(obj, prop, receiver);
    },
    has(_obj, prop) {
      if (typeof prop === 'symbol') {
        return ALLOWED_INSPECTION_SYMBOLS.has(prop);
      }
      if (!STRICT_AGENT_ALLOWLIST_SET.has(prop)) {
        throw new TypeError(
          `StrictAgentContractViolation: illegal "in" probe for undeclared Agent property "${prop}"`,
        );
      }
      return true;
    },
    set(_obj, prop) {
      throw new TypeError(
        `StrictAgentContractViolation: Agent handle is immutable; attempted write to "${String(prop)}"`,
      );
    },
    deleteProperty(_obj, prop) {
      throw new TypeError(
        `StrictAgentContractViolation: Agent handle is immutable; attempted delete of "${String(prop)}"`,
      );
    },
    defineProperty(_obj, prop) {
      throw new TypeError(
        `StrictAgentContractViolation: Agent handle is immutable; attempted defineProperty on "${String(prop)}"`,
      );
    },
  });
}

// Parse `cordis.patch.yml` via Mitosis's own zero-dependency YAML parser by
// neutralizing Loader-specific `!!js` scalar tags and wrapping the top-level
// sequence under a root `patches:` mapping key.
function parseCordisPatchYamlPortable(yamlText) {
  const normalizedLines = String(yamlText)
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/^(\s*[A-Za-z0-9_-]+:\s*)!!js\s+/, '$1'));
  const wrapped = [
    '---',
    'patches:',
    ...normalizedLines.map((line) => (line.trim().length > 0 ? `  ${line}` : '')),
    '---',
  ].join('\n');
  const doc = parseFrontmatterYaml(wrapped);
  if (!doc || !Array.isArray(doc.patches)) {
    throw new Error('Expected cordis.patch.yml to parse into a top-level YAML sequence');
  }
  return doc.patches;
}

function isMitosisBundleSpecifier(name) {
  return (
    typeof name === 'string' &&
    (name === BUNDLE_NAME || name.startsWith(`${BUNDLE_NAME}/`))
  );
}

function collectBundleRefsInPluginList(plugins, locationLabel, violations) {
  if (!Array.isArray(plugins)) return;
  for (const row of plugins) {
    if (!row || typeof row !== 'object') continue;
    const rowLabel = `${locationLabel} -> ${row.id || row.name || '<anonymous>'}`;
    if (isMitosisBundleSpecifier(row.name)) {
      violations.push(
        `Preset plugin list (${rowLabel}) mounts forbidden bundle entry "${row.name}" (PresetTree bypasses root ctx.loader HMR)`,
      );
    }
    if (row.group && Array.isArray(row.config)) {
      collectBundleRefsInPluginList(row.config, rowLabel, violations);
    }
    if (row.config && !Array.isArray(row.config) && Array.isArray(row.config.plugins)) {
      collectBundleRefsInPluginList(row.config.plugins, rowLabel, violations);
    }
  }
}

// Enforce two architectural invariants across a parsed `cordis.patch.yml` or
// composed `EntryOptions[]` list:
// 1. ZERO `@local/dsh-mitosis` or `@local/dsh-mitosis/*` entries may appear inside
//    ANY preset's `config.plugins` list (including nested `cordis:group` children).
// 2. `@local/dsh-mitosis` must be mounted exclusively inside root `id: mitosis-realm`
//    (`name: 'cordis:group'`, `group: true`, `isolate: { workflowEngine: true }`)
//    alongside `id: mitosis-workflow-engine` (`@deepseek-ai/dsh-workflow-ptc`).
function assertExclusiveMitosisRealmMount(rows) {
  if (!Array.isArray(rows)) {
    throw new Error('Expected an array of Cordis patch or entry rows');
  }

  const violations = [];
  let realmCount = 0;
  let runtimeMountCount = 0;

  const inspectEntryRow = (entry, parentPath, isTopLevel) => {
    if (!entry || typeof entry !== 'object') return;
    const entryLabel = parentPath ? `${parentPath}/${entry.id || '<anon>'}` : String(entry.id || '<anon>');

    const isPresetRow =
      entry.name === '@deepseek-ai/dsh-agent-preset' ||
      (typeof entry.id === 'string' && entry.id.startsWith('preset-')) ||
      Array.isArray(entry?.config?.plugins);

    if (isPresetRow && Array.isArray(entry?.config?.plugins)) {
      collectBundleRefsInPluginList(entry.config.plugins, `preset(${entryLabel})`, violations);
    }

    if (entry.id === 'mitosis-realm') {
      realmCount += 1;
      if (!isTopLevel) {
        violations.push(`mitosis-realm must be mounted at root, found at "${entryLabel}"`);
      }
      if (entry.name !== 'cordis:group' || entry.group !== true) {
        violations.push('mitosis-realm must be a cordis:group with group: true');
      }
      if (entry?.isolate?.workflowEngine !== true) {
        violations.push('mitosis-realm must declare isolate: { workflowEngine: true }');
      }
      const children = Array.isArray(entry.config) ? entry.config : [];
      const wfChild = children.find((c) => c && c.id === 'mitosis-workflow-engine');
      const rtChild = children.find((c) => c && c.id === 'mitosis-runtime');
      if (!wfChild || wfChild.name !== '@deepseek-ai/dsh-workflow-ptc') {
        violations.push('mitosis-realm must mount id: mitosis-workflow-engine (@deepseek-ai/dsh-workflow-ptc)');
      }
      if (!rtChild || rtChild.name !== BUNDLE_NAME) {
        violations.push(`mitosis-realm must mount id: mitosis-runtime (${BUNDLE_NAME})`);
      }
      for (const child of children) {
        if (!child || typeof child !== 'object') continue;
        if (isMitosisBundleSpecifier(child.name)) {
          runtimeMountCount += 1;
          if (child.id !== 'mitosis-runtime' || child.name !== BUNDLE_NAME) {
            violations.push(
              `Unexpected Mitosis bundle child inside mitosis-realm: id=${child.id} name=${child.name}`,
            );
          }
        } else if (child.group && Array.isArray(child.config)) {
          for (const nested of child.config) {
            inspectEntryRow(nested, `${entryLabel}/${child.id || '<group>'}`, false);
          }
        }
      }
      return;
    }

    if (isMitosisBundleSpecifier(entry.name)) {
      runtimeMountCount += 1;
      violations.push(
        `Bundle "${entry.name}" mounted outside root mitosis-realm at "${entryLabel}"`,
      );
    }

    if (entry.group && Array.isArray(entry.config)) {
      for (const child of entry.config) {
        inspectEntryRow(child, entryLabel, false);
      }
    }
  };

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    if (Array.isArray(row.insert)) {
      for (const inserted of row.insert) {
        inspectEntryRow(inserted, '', true);
      }
    } else {
      inspectEntryRow(row, '', true);
    }
  }

  if (realmCount !== 1) {
    violations.push(`Expected exactly 1 root mitosis-realm entry, found ${realmCount}`);
  }
  if (runtimeMountCount !== 1) {
    violations.push(`Expected exactly 1 ${BUNDLE_NAME} mount, found ${runtimeMountCount}`);
  }

  if (violations.length > 0) {
    throw new Error(`DSH Cordis patch contract violation:\n- ${violations.join('\n- ')}`);
  }
}

function makeFakeDshCliWithWebPresets(baseDir) {
  const fakeCliRoot = path.join(baseDir, 'fake-dsh-cli');
  const presetsDir = path.join(
    fakeCliRoot,
    'node_modules',
    '@deepseek-ai',
    'dsh-web-app',
    'presets',
  );
  fs.mkdirSync(presetsDir, { recursive: true });
  fs.writeFileSync(
    path.join(fakeCliRoot, 'package.json'),
    '{"name":"fake-dsh-cli","version":"0.0.0"}\n',
    'utf8',
  );
  for (const preset of ['standard', 'ptc']) {
    const disabledLine = preset === 'ptc' ? '                disabled: true\n' : '';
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
        `${disabledLine}                config:`,
        '                  provider: spawn',
        '',
      ].join('\n'),
      'utf8',
    );
  }
  return fakeCliRoot;
}

function withIsolatedDshEnv(dshHome, fn) {
  const saved = {
    DSH_HOME: process.env.DSH_HOME,
    DSH_CONFIG_DIR: process.env.DSH_CONFIG_DIR,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    MITOSIS_DEFAULT_MODE: process.env.MITOSIS_DEFAULT_MODE,
    PONYTAIL_DEFAULT_MODE: process.env.PONYTAIL_DEFAULT_MODE,
    MITOSIS_HOST: process.env.MITOSIS_HOST,
    MITOSIS_SUBAGENT_MATCHER: process.env.MITOSIS_SUBAGENT_MATCHER,
    MITOSIS_ALLOW_NO_VERIFY: process.env.MITOSIS_ALLOW_NO_VERIFY,
  };
  const xdgDir = path.join(dshHome, 'xdg-config');
  fs.mkdirSync(xdgDir, { recursive: true });
  process.env.DSH_HOME = dshHome;
  process.env.DSH_CONFIG_DIR = path.join(dshHome, 'mitosis-state');
  process.env.XDG_CONFIG_HOME = xdgDir;
  delete process.env.MITOSIS_DEFAULT_MODE;
  delete process.env.PONYTAIL_DEFAULT_MODE;
  delete process.env.MITOSIS_HOST;
  delete process.env.MITOSIS_SUBAGENT_MATCHER;
  delete process.env.MITOSIS_ALLOW_NO_VERIFY;

  const restore = () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };

  let res;
  try {
    res = fn();
  } catch (err) {
    restore();
    throw err;
  }
  if (res && typeof res.then === 'function') {
    return res.finally(restore);
  }
  restore();
  return res;
}

test('portable static & cordis.patch.yml contract: exclusive root mitosis-realm mount, zero preset subplugins, no agent.inject, and negative validator proof', (t) => {
  const runtimeSrc = fs.readFileSync(
    path.join(ROOT, 'scripts', 'dsh-runtime', 'index.mjs'),
    'utf8',
  );
  assert.doesNotMatch(
    runtimeSrc,
    /\bagent\s*(?:\?\.)?\s*\.\s*inject\s*\(/,
    'scripts/dsh-runtime/index.mjs must never invoke agent.inject(...)',
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-dsh-contract-static-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const tmpDshHome = path.join(tmpDir, 'dsh-home');
  const tmpBundleDir = path.join(tmpDir, 'bundle');
  const fakeCliRoot = makeFakeDshCliWithWebPresets(tmpDir);

  const deployed = deployDsh({
    mitosisRoot: ROOT,
    dshHome: tmpDshHome,
    bundleDir: tmpBundleDir,
    dshCliRoot: fakeCliRoot,
    profile: 'web',
    registerProfile: true,
  });
  assert.equal(deployed.patchedWebPresets, true);

  const patchYaml = fs.readFileSync(path.join(tmpBundleDir, 'cordis.patch.yml'), 'utf8');
  const parsedPatches = parseCordisPatchYamlPortable(patchYaml);
  assertExclusiveMitosisRealmMount(parsedPatches);

  // Negative sub-assertion 1: injecting a synthetic `@local/dsh-mitosis/foo` entry
  // directly into a specialist preset's `plugins:` list MUST fail immediately.
  const mutatedSpecialist = structuredClone(parsedPatches);
  const specialistRow = mutatedSpecialist[0].insert.find(
    (row) => row && row.name === '@deepseek-ai/dsh-agent-preset',
  );
  assert.ok(specialistRow, 'expected at least one specialist @deepseek-ai/dsh-agent-preset row');
  specialistRow.config.plugins.push({
    id: 'rogue-subplugin',
    name: '@local/dsh-mitosis/foo',
  });
  assert.throws(
    () => assertExclusiveMitosisRealmMount(mutatedSpecialist),
    /Preset plugin list .* mounts forbidden bundle entry "@local\/dsh-mitosis\/foo"/,
  );

  // Negative sub-assertion 2: injecting `@local/dsh-mitosis/foo` inside a nested
  // `cordis:group` (`delegation`) of an overridden preset (`preset-standard`) MUST fail immediately.
  const mutatedWebPreset = structuredClone(parsedPatches);
  const standardOverride = mutatedWebPreset.find((row) => row && row.id === 'preset-standard');
  assert.ok(standardOverride, 'expected preset-standard override row');
  const delegationGroup = standardOverride.config.plugins.find((p) => p && p.id === 'delegation');
  assert.ok(delegationGroup && Array.isArray(delegationGroup.config));
  delegationGroup.config.push({
    id: 'rogue-nested-subplugin',
    name: '@local/dsh-mitosis/foo',
  });
  assert.throws(
    () => assertExclusiveMitosisRealmMount(mutatedWebPreset),
    /Preset plugin list .*delegation.* mounts forbidden bundle entry "@local\/dsh-mitosis\/foo"/,
  );

  // Negative sub-assertion 3: mounting `@local/dsh-mitosis` outside `mitosis-realm` MUST fail immediately.
  const mutatedRootDuplicate = structuredClone(parsedPatches);
  mutatedRootDuplicate[0].insert.push({
    id: 'stray-mitosis-root',
    name: '@local/dsh-mitosis',
  });
  assert.throws(
    () => assertExclusiveMitosisRealmMount(mutatedRootDuplicate),
    /mounted outside root mitosis-realm/,
  );
});

test('portable runtime contract: createStrictAgentProxy blocks undeclared Agent members and passes startup, held-skill, /goal, compact_context, and specialist tools.restrict', async (t) => {
  // Negative sub-assertions proving createStrictAgentProxy rejects undeclared
  // properties (including `agent.inject` and `agent.nonExistentMethod`) and mutations.
  const probeAgent = createStrictAgentProxy({ id: 'probe-1' });
  assert.equal(probeAgent.id, 'probe-1');
  assert.equal(probeAgent.status, 'idle');
  assert.throws(
    () => probeAgent.nonExistentMethod,
    {
      name: 'TypeError',
      message: /StrictAgentContractViolation: illegal access to undeclared Agent property "nonExistentMethod"/,
    },
  );
  assert.throws(
    () => probeAgent.inject,
    {
      name: 'TypeError',
      message: /StrictAgentContractViolation: illegal access to undeclared Agent property "inject"/,
    },
  );
  assert.throws(
    () => 'inject' in probeAgent,
    {
      name: 'TypeError',
      message: /StrictAgentContractViolation: illegal "in" probe for undeclared Agent property "inject"/,
    },
  );
  assert.throws(
    () => {
      probeAgent.status = 'running';
    },
    TypeError,
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-dsh-contract-portable-rt-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const tmpDshHome = path.join(tmpDir, 'dsh-home');
  const tmpBundleDir = path.join(tmpDir, 'bundle');
  const tmpWorkdir = path.join(tmpDir, 'workspace');
  fs.mkdirSync(tmpWorkdir, { recursive: true });

  deployDsh({
    mitosisRoot: ROOT,
    dshHome: tmpDshHome,
    bundleDir: tmpBundleDir,
    dshCliRoot: false,
    profile: 'headless',
    registerProfile: false,
  });

  await withIsolatedDshEnv(tmpDshHome, async () => {
    const runtimeMod = await import(
      `${pathToFileURL(path.join(tmpBundleDir, 'index.mjs')).href}?portable=${Date.now()}`
    );

    const listeners = new Map();
    const guards = [];
    const registeredTools = new Map();
    let slashCommand = null;

    const agentPresetsByCtx = new WeakMap();
    const liveAgents = new Map();
    const restrictionsByAgentCtx = new Map();

    function makeMockAgentCtx(label, visibleGlobalTools) {
      const aCtx = {
        label,
        plugin(def) {
          const fn = typeof def === 'function' ? def : def?.apply;
          if (typeof fn === 'function') {
            fn({
              tools: {
                get: (toolName) => (visibleGlobalTools.has(toolName) ? { name: toolName } : undefined),
                restrict: (filter) => {
                  restrictionsByAgentCtx.set(aCtx, filter);
                  return () => {};
                },
              },
            });
          }
        },
      };
      return Object.freeze(aCtx);
    }

    const hostSubagents = {
      registerProvider: () => () => {},
      async startActivation(spec) {
        return {
          childId: 'child-routed-1',
          spec,
          result: Promise.resolve({ output: 'ok', stopReason: 'completed' }),
          async dispose() {},
        };
      },
    };

    const mockCtx = {
      tools: {
        guard(fn) {
          guards.push(fn);
          return () => {};
        },
        register(def) {
          registeredTools.set(def.name, def);
          return () => {};
        },
        get(name) {
          return registeredTools.get(name);
        },
      },
      on(event, handler) {
        listeners.set(event, handler);
        return () => listeners.delete(event);
      },
      get(serviceName) {
        if (serviceName === 'agentPresets') {
          return {
            composedPreset: (aCtx) => (aCtx ? agentPresetsByCtx.get(aCtx) : undefined),
          };
        }
        if (serviceName === 'agents') {
          return liveAgents;
        }
        if (serviceName === 'sandboxPolicy') {
          return { defaultMode: 'read-only', overrideOf: () => 'read-only' };
        }
        return undefined;
      },
      inject(deps, cb) {
        if (deps.includes('commands')) {
          cb({
            commands: {
              register(cmd) {
                slashCommand = cmd;
              },
            },
          });
        } else if (deps.includes('subagents')) {
          cb({
            subagents: hostSubagents,
            effect: () => () => {},
            get: mockCtx.get,
          });
        } else if (deps.includes('workflowEngine')) {
          cb({
            workflowEngine: {
              start: () => ({
                id: 'wf-run-1',
                result: Promise.resolve({ stopReason: 'completed', agentsStarted: 0, value: { ok: true } }),
                cancel: () => {},
                dispose: async () => {},
              }),
            },
            tools: mockCtx.tools,
            get: mockCtx.get,
          });
        }
      },
    };

    runtimeMod.apply(mockCtx);
    assert.ok(listeners.has('agent/created'));
    assert.ok(listeners.has('agent/pre-step'));
    assert.ok(listeners.has('tools/post-execute'));
    assert.ok(slashCommand, 'expected /mitosis command registration');
    assert.ok(registeredTools.has('mitosis_workflow'), 'expected mitosis_workflow tool registration');

    // 1. Root session startup (`agent/created` -> `agent/pre-step`) against StrictDshAgent
    const globalToolNames = new Set([
      'read',
      'read_image',
      'write',
      'edit',
      'grep',
      'glob',
      'bash',
      'pwsh',
      'skill',
      'subagent',
      'mitosis_workflow',
    ]);
    const rootAgentCtx = makeMockAgentCtx('root', globalToolNames);
    agentPresetsByCtx.set(rootAgentCtx, 'standard');
    const rootAgent = createStrictAgentProxy({
      id: 'sess-root-portable',
      ctx: rootAgentCtx,
      session: Object.freeze({
        header: Object.freeze({
          id: 'sess-root-portable',
          parentSession: null,
          cwd: tmpWorkdir,
        }),
        snapshotEvents: () => [],
        append: () => {},
      }),
    });
    liveAgents.set(rootAgent.id, rootAgent);

    listeners.get('agent/created')({ agent: rootAgent, source: 'startup' });
    const initialUserMsg = {
      id: 'msg-1',
      role: 'user',
      content: [{ type: 'text', text: 'Inspect project structure' }],
      source: { kind: 'user' },
    };
    const step1 = await listeners.get('agent/pre-step')(
      { agent: rootAgent, messages: [initialUserMsg], turn: 1, step: 1 },
      async () => ({ kind: 'enter', messages: [initialUserMsg] }),
    );
    assert.equal(step1.kind, 'enter');
    assert.equal(step1.messages.length, 2);
    assert.equal(step1.messages[1].source.kind, 'mitosis-session-start');
    assert.match(step1.messages[1].content[0].text, /MITOSIS MODE ACTIVE — level: full/);

    // 2. `/goal` prompt source (`source: { kind: 'goal' }`) switching mode to `ultra`
    const goalSwitchMsg = {
      id: 'msg-goal-1',
      role: 'user',
      content: [{ type: 'text', text: '/mitosis ultra' }],
      source: { kind: 'goal' },
    };
    const step2 = await listeners.get('agent/pre-step')(
      { agent: rootAgent, messages: [goalSwitchMsg], turn: 2, step: 1 },
      async () => ({ kind: 'enter', messages: [goalSwitchMsg] }),
    );
    assert.equal(step2.messages.length, 2);
    assert.equal(step2.messages[1].source.kind, 'mitosis-mode');
    assert.match(step2.messages[1].content[0].text, /MITOSIS MODE CHANGED — level: ultra/);

    // 3. `compact_context` post-execute recovery -> subsequent `agent/pre-step`
    await listeners.get('tools/post-execute')(
      { name: 'compact_context', agent: rootAgent, arguments: {} },
      { isError: false },
      async () => ({ ok: true }),
    );
    const postCompactMsg = {
      id: 'msg-after-compact',
      role: 'user',
      content: [{ type: 'text', text: 'Continue after compaction' }],
      source: { kind: 'user' },
    };
    const step3 = await listeners.get('agent/pre-step')(
      { agent: rootAgent, messages: [postCompactMsg], turn: 3, step: 1 },
      async () => ({ kind: 'enter', messages: [postCompactMsg] }),
    );
    assert.equal(step3.messages.length, 2);
    assert.equal(step3.messages[1].source.kind, 'mitosis-session-start');
    assert.match(
      step3.messages[1].content[0].text,
      /MITOSIS MODE ACTIVE — level: ultra/,
      'compact_context recovery must preserve and re-inject active ultra mode',
    );

    // 4. Specialist subagent (`mitosis-spec-checker`) with held skill + `tools.restrict` + sandbox lift
    const sandboxAppends = [];
    const specCheckerCtx = makeMockAgentCtx('spec-checker', globalToolNames);
    agentPresetsByCtx.set(specCheckerCtx, 'mitosis-spec-checker');
    const specCheckerAgent = createStrictAgentProxy({
      id: 'sess-child-spec-checker',
      ctx: specCheckerCtx,
      session: Object.freeze({
        header: Object.freeze({
          id: 'sess-child-spec-checker',
          parentSession: rootAgent.id,
          cwd: tmpWorkdir,
        }),
        snapshotEvents: () => [],
        append: (type, payload) => sandboxAppends.push({ type, payload }),
      }),
    });
    liveAgents.set(specCheckerAgent.id, specCheckerAgent);

    listeners.get('agent/created')({ agent: specCheckerAgent, source: 'startup' });
    const specCheckerRestriction = restrictionsByAgentCtx.get(specCheckerCtx);
    assert.ok(specCheckerRestriction && Array.isArray(specCheckerRestriction.allow));
    assert.equal(specCheckerRestriction.allow.includes('read'), true);
    assert.equal(specCheckerRestriction.allow.includes('grep'), true);
    assert.equal(specCheckerRestriction.allow.includes('write'), true);
    assert.equal(specCheckerRestriction.allow.includes('bash'), false, 'spec-checker must not be granted bash');
    assert.equal(specCheckerRestriction.allow.includes('subagent'), false, 'spec-checker must not be granted subagent');
    assert.equal(
      specCheckerRestriction.allow.includes('mitosis_workflow'),
      false,
      'spec-checker must not be granted mitosis_workflow',
    );
    assert.deepEqual(sandboxAppends, [{ type: 'sandbox/mode', payload: { mode: 'workspace-write' } }]);

    const childPrompt = {
      id: 'msg-child-1',
      role: 'user',
      content: [{ type: 'text', text: 'Audit requirement clause 3.2' }],
      source: { kind: 'user' },
    };
    const childStep = await listeners.get('agent/pre-step')(
      { agent: specCheckerAgent, messages: [childPrompt], turn: 1, step: 1 },
      async () => ({ kind: 'enter', messages: [childPrompt] }),
    );
    const injectedKinds = childStep.messages.slice(1).map((m) => m.source.kind);
    assert.ok(
      injectedKinds.includes('mitosis-subagent-start'),
      'specialist subagent must inherit parent session Mitosis mode guidance',
    );
    assert.ok(
      injectedKinds.includes('skill-invocation'),
      'mitosis-spec-checker must preload held spec-audit skill via skill-invocation message',
    );
    const skillMsg = childStep.messages.find((m) => m.source.kind === 'skill-invocation');
    assert.equal(skillMsg.source.name, 'spec-audit');
    assert.match(skillMsg.content[0].text, /<skill_content name="spec-audit">/);

    // 4b. Workflow read-only preset (`mitosis-wf-ro`) excludes write, edit, bash, and delegation tools
    const wfRoCtx = makeMockAgentCtx('wf-ro', globalToolNames);
    agentPresetsByCtx.set(wfRoCtx, 'mitosis-wf-ro');
    const wfRoAgent = createStrictAgentProxy({
      id: 'sess-child-wf-ro',
      ctx: wfRoCtx,
    });
    listeners.get('agent/created')({ agent: wfRoAgent, source: 'startup' });
    const wfRoRestriction = restrictionsByAgentCtx.get(wfRoCtx);
    assert.deepEqual(wfRoRestriction, {
      allow: ['read', 'read_image', 'grep', 'glob', 'skill'],
    });

    // 5. Non-delegating preset agent denies `mitosis_workflow` without touching undeclared Agent props
    const readonlyGlobalTools = new Set(['read', 'grep', 'glob', 'mitosis_workflow']);
    const nonDelegatingCtx = makeMockAgentCtx('non-delegating', readonlyGlobalTools);
    agentPresetsByCtx.set(nonDelegatingCtx, 'custom-readonly');
    const nonDelegatingAgent = createStrictAgentProxy({
      id: 'sess-non-delegating',
      ctx: nonDelegatingCtx,
    });
    listeners.get('agent/created')({ agent: nonDelegatingAgent, source: 'startup' });
    assert.deepEqual(restrictionsByAgentCtx.get(nonDelegatingCtx), {
      deny: ['mitosis_workflow'],
    });

    // 6. Pre-bash guard with StrictDshAgent caller
    assert.equal(guards.length, 1);
    const blockedVerdict = guards[0]({
      name: 'bash',
      agent: rootAgent,
      arguments: { command: 'git commit --no-verify -m "bad"' },
    });
    assert.match(String(blockedVerdict), /BLOCKED|--no-verify/i);
  });
});

// Extract top-level member names declared inside every `interface Agent { ... }`
// block across `.d.ts` files (supporting TypeScript module augmentation).
function parseAgentInterfaceMembers(dtsTexts) {
  const members = new Set();
  for (const rawText of dtsTexts) {
    const stripped = String(rawText)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    const headerRe = /\binterface\s+Agent\s*\{/g;
    let match;
    while ((match = headerRe.exec(stripped)) !== null) {
      let depth = 1;
      let cursor = match.index + match[0].length;
      const bodyStart = cursor;
      while (cursor < stripped.length && depth > 0) {
        const ch = stripped[cursor];
        if (ch === '{') depth += 1;
        else if (ch === '}') depth -= 1;
        cursor += 1;
      }
      if (depth !== 0) {
        throw new Error('Unbalanced braces while parsing interface Agent in .d.ts');
      }
      const blockBody = stripped.slice(bodyStart, cursor - 1);
      // Only inspect top-level statements inside `interface Agent { ... }`
      // (skipping nested inline object types `{ ... }`).
      let nested = 0;
      let topLevel = '';
      for (let i = 0; i < blockBody.length; i += 1) {
        const ch = blockBody[i];
        if (ch === '{') {
          nested += 1;
        } else if (ch === '}') {
          nested = Math.max(0, nested - 1);
        } else if (nested === 0) {
          topLevel += ch;
        }
      }
      for (const stmt of topLevel.split(/[;\n]/)) {
        const trimmed = stmt.trim();
        if (!trimmed) continue;
        const propMatch = /^(?:readonly\s+)?([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:\?|:|<|\()/.exec(
          trimmed,
        );
        if (propMatch) {
          members.add(propMatch[1]);
        }
      }
    }
  }
  return members;
}

function assertAgentAllowlistMatchesInstalledDts(allowlist, dtsTexts) {
  const declaredMembers = parseAgentInterfaceMembers(dtsTexts);
  if (declaredMembers.size === 0) {
    throw new Error('Failed to extract any interface Agent members from installed .d.ts files');
  }
  const missing = allowlist.filter((prop) => !declaredMembers.has(prop));
  if (missing.length > 0) {
    throw new Error(
      `Strict Agent allowlist drifted from installed @deepseek-ai/dsh-agent interface Agent; missing in .d.ts: ${missing.join(', ')}`,
    );
  }
  return declaredMembers;
}

function resolveDshPackageEsmUrl(dshCliRoot, pkgName) {
  const pkgJsonPath = path.join(dshCliRoot, 'node_modules', ...pkgName.split('/'), 'package.json');
  if (!fs.existsSync(pkgJsonPath)) {
    throw new Error(`Expected installed DSH package manifest at ${pkgJsonPath}`);
  }
  const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
  const entryRel =
    (typeof pkgJson.exports === 'string'
      ? pkgJson.exports
      : pkgJson.exports?.['.']?.default || pkgJson.exports?.['.']) ||
    pkgJson.module ||
    pkgJson.main ||
    'lib/index.js';
  return pathToFileURL(path.resolve(path.dirname(pkgJsonPath), entryRel)).href;
}

test('real @deepseek-ai/* host integration: installed Agent .d.ts parity, dsh-app-boot profile composition, root EntryTree mitosis-realm ownership, and scoped ToolsService/LLM runtime', async (t) => {
  // Negative sub-assertion on the `.d.ts` contract checker itself (always runs):
  // removing a member (`whenIdle`) from `interface Agent` must fail loudly.
  assert.throws(
    () =>
      assertAgentAllowlistMatchesInstalledDts(STRICT_AGENT_ALLOWLIST, [
        'export interface Agent { readonly id: string; }',
        `declare module './types.ts' {
          interface Agent {
            readonly options: object;
            readonly session: object;
            readonly model: object;
            readonly inbox: object;
            readonly status: 'idle' | 'running';
            readonly ctx: object;
            cancel(cause: string): void;
          }
        }`,
      ]),
    /missing in \.d\.ts: whenIdle/,
  );

  const dshCliRoot = detectDshCliRoot();
  if (!dshCliRoot) {
    t.skip('dsh-cli installation not detected on this machine; skipping real @deepseek-ai/* host checks');
    return;
  }

  // 1. Verify STRICT_AGENT_ALLOWLIST against installed @deepseek-ai/dsh-agent .d.ts files
  const agentTypesDir = path.join(
    dshCliRoot,
    'node_modules',
    '@deepseek-ai',
    'dsh-agent',
    'lib',
    'types',
  );
  const typesDts = fs.readFileSync(path.join(agentTypesDir, 'types.d.ts'), 'utf8');
  const runtimeTypesDts = fs.readFileSync(path.join(agentTypesDir, 'runtime-types.d.ts'), 'utf8');
  const installedAgentMembers = assertAgentAllowlistMatchesInstalledDts(STRICT_AGENT_ALLOWLIST, [
    typesDts,
    runtimeTypesDts,
  ]);
  for (const prop of STRICT_AGENT_ALLOWLIST) {
    assert.equal(
      installedAgentMembers.has(prop),
      true,
      `Expected installed @deepseek-ai/dsh-agent interface Agent to declare "${prop}"`,
    );
  }

  // 2. Deploy a fresh isolated bundle into os.tmpdir() (never touching live ~/.dsh)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-dsh-contract-real-host-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const tmpDshHome = path.join(tmpDir, 'dsh-home');
  const tmpBundleDir = path.join(tmpDir, 'bundle');
  const tmpWorkdir = path.join(tmpDir, 'workspace');
  fs.mkdirSync(tmpWorkdir, { recursive: true });

  const deployResult = deployDsh({
    mitosisRoot: ROOT,
    dshHome: tmpDshHome,
    bundleDir: tmpBundleDir,
    dshCliRoot,
    profile: 'web',
    registerProfile: true,
  });
  assert.equal(deployResult.patchedWebPresets, true);
  assert.equal(deployResult.specialistsCount, 13);
  assert.equal(deployResult.workflowsCount, 5);

  // 3. Load real @deepseek-ai/dsh-app-boot (`loadOverlayPatches`, `loadProfile`, `composeEntries`)
  const appBoot = await import(resolveDshPackageEsmUrl(dshCliRoot, '@deepseek-ai/dsh-app-boot'));
  assert.equal(typeof appBoot.loadOverlayPatches, 'function');
  assert.equal(typeof appBoot.loadProfile, 'function');
  assert.equal(typeof appBoot.composeEntries, 'function');

  const overlayPatches = appBoot.loadOverlayPatches(
    'dsh',
    path.join(tmpBundleDir, 'cordis.patch.yml'),
  );
  assertExclusiveMitosisRealmMount(overlayPatches);

  const dshAppPkgJson = path.join(
    dshCliRoot,
    'node_modules',
    '@deepseek-ai',
    'dsh',
    'package.json',
  );
  const installAnchor = fs.existsSync(dshAppPkgJson)
    ? dshAppPkgJson
    : path.join(dshCliRoot, 'package.json');

  const loadedProfile = appBoot.loadProfile('dsh', 'web', installAnchor, tmpDshHome);
  assert.deepEqual(
    loadedProfile.skippedBundles,
    [],
    `Expected zero skipped bundles in real DSH profile load, got: ${JSON.stringify(loadedProfile.skippedBundles)}`,
  );
  assert.ok(
    loadedProfile.layers.some((layer) => layer.packageName === BUNDLE_NAME),
    `Expected ${BUNDLE_NAME} layer in loaded web profile`,
  );

  const composeWarnings = [];
  const composedEntries = appBoot.composeEntries(
    [...loadedProfile.layers.map((layer) => layer.patches), loadedProfile.patches],
    (msg) => composeWarnings.push(msg),
  );
  assert.deepEqual(
    composeWarnings,
    [],
    `Expected zero unmatched patch warnings during composeEntries, got: ${composeWarnings.join('; ')}`,
  );
  assertExclusiveMitosisRealmMount(composedEntries);

  const composedIds = new Set(composedEntries.map((entry) => entry.id));
  assert.equal(composedIds.has('mitosis-realm'), true);
  assert.equal(composedIds.has('mitosis-skills'), true);
  assert.equal(composedIds.has('preset-standard'), true);
  assert.equal(composedIds.has('preset-ptc'), true);
  assert.equal(composedIds.has('preset-mitosis-implementer'), true);
  assert.equal(composedIds.has('preset-mitosis-wf-ro'), true);

  // 4. Validate compiled workflow metadata via real @deepseek-ai/dsh-workflow-ptc
  const wfPtcMod = await import(
    resolveDshPackageEsmUrl(dshCliRoot, '@deepseek-ai/dsh-workflow-ptc')
  );
  assert.equal(typeof wfPtcMod.validateMeta, 'function');
  const compiledWfDir = path.join(tmpBundleDir, 'workflows-dsh');
  const metaFiles = fs.readdirSync(compiledWfDir).filter((f) => f.endsWith('.meta.json'));
  assert.equal(metaFiles.length, 5);
  for (const metaFile of metaFiles) {
    const rawMeta = JSON.parse(fs.readFileSync(path.join(compiledWfDir, metaFile), 'utf8'));
    const normalized = wfPtcMod.validateMeta(rawMeta);
    assert.equal(normalized.name, rawMeta.name);
  }

  // 5. Real @deepseek-ai/{cordis,cordis-plugin-loader,cordis-plugin-group,dsh-tools,dsh-llm,dsh-scope}
  //    integration: mount `mitosis-realm` under root EntryTree and exercise StrictDshAgent end-to-end
  const cordisMod = await import(resolveDshPackageEsmUrl(dshCliRoot, '@deepseek-ai/cordis'));
  const loaderMod = await import(
    resolveDshPackageEsmUrl(dshCliRoot, '@deepseek-ai/cordis-plugin-loader')
  );
  const groupMod = await import(
    resolveDshPackageEsmUrl(dshCliRoot, '@deepseek-ai/cordis-plugin-group')
  );
  const dshLlmMod = await import(resolveDshPackageEsmUrl(dshCliRoot, '@deepseek-ai/dsh-llm'));
  const dshToolsMod = await import(resolveDshPackageEsmUrl(dshCliRoot, '@deepseek-ai/dsh-tools'));
  const dshScopeMod = await import(resolveDshPackageEsmUrl(dshCliRoot, '@deepseek-ai/dsh-scope'));

  const { Context } = cordisMod;
  const { Loader, EntryTree } = loaderMod;
  const Group = groupMod.default || loaderMod.Group;
  const { createUserMessage } = dshLlmMod;
  const { ToolsService, defineTool } = dshToolsMod;
  const { createScope } = dshScopeMod;

  await withIsolatedDshEnv(tmpDshHome, async () => {
    const ctx = new Context();
    t.after(async () => {
      await ctx.fiber.dispose();
    });

    const presetByAgentCtx = new WeakMap();
    const liveAgents = new Map();
    const registeredCommands = new Map();

    // Provide minimal host service peers required by ToolsService, PtcWorkflowEngine, and dsh-mitosis
    ctx.provide('systemPrompt', {
      tools() {},
    });
    ctx.provide('commands', {
      register(cmd) {
        registeredCommands.set(cmd.name, cmd);
        return () => registeredCommands.delete(cmd.name);
      },
    });
    ctx.provide('subagents', {
      getProvider: (name) => (name === 'spawn' ? { name: 'spawn' } : undefined),
      registerProvider: () => () => {},
      async startActivation(spec) {
        return {
          childId: 'real-routed-child-1',
          spec,
          result: Promise.resolve({ output: 'ok', stopReason: 'completed' }),
          async dispose() {},
        };
      },
    });
    ctx.provide('ptcRuntime', { language: 'typescript' });
    ctx.provide('sandboxPolicy', {
      defaultMode: 'read-only',
      overrideOf: () => 'read-only',
    });
    ctx.provide('workingDirectory', {
      ensure: async () => tmpWorkdir,
    });
    ctx.provide('agentPresets', {
      composedPreset: (aCtx) => (aCtx ? presetByAgentCtx.get(aCtx) : undefined),
    });
    ctx.provide('agents', liveAgents);

    // Mount real ToolsService and register global baseline tools via real defineTool
    await ctx.plugin(ToolsService);
    for (const toolName of [
      'read',
      'read_image',
      'write',
      'edit',
      'grep',
      'glob',
      'bash',
      'pwsh',
      'skill',
      'subagent',
      'workflow',
    ]) {
      ctx.tools.register(
        defineTool({
          name: toolName,
          description: `Real-host test stub for ${toolName}`,
          parameters: {
            input: { type: 'string', description: 'input' },
          },
          output: {
            schema: { type: 'object', additionalProperties: true },
            render: () => [{ type: 'text', text: 'ok' }],
          },
          async execute() {
            return { ok: true };
          },
        }),
      );
    }

    const bareModuleBaseUrl = pathToFileURL(installAnchor).href;
    class HostContractLoader extends Loader {
      import(name, getOuterStack) {
        if (name.startsWith('cordis:')) return super.import(name, getOuterStack);
        if (name === BUNDLE_NAME) {
          return import(pathToFileURL(path.join(tmpBundleDir, 'index.js')).href);
        }
        if (this.internal) {
          return this.internal.import(name, bareModuleBaseUrl, {});
        }
        return super.import(name, getOuterStack);
      }
    }

    await ctx.plugin(HostContractLoader, {
      baseUrl: pathToFileURL(path.join(tmpBundleDir, 'cordis.patch.yml')).href,
    });
    assert.equal(
      ctx.loader instanceof EntryTree,
      true,
      'ctx.loader must be an EntryTree instance',
    );
    ctx.loader.builtins.group = Group;

    const mitosisRealmSpec = overlayPatches[0]?.insert?.find(
      (entry) => entry && entry.id === 'mitosis-realm',
    );
    assert.ok(mitosisRealmSpec, 'expected mitosis-realm entry in overlayPatches');

    await ctx.loader.create(structuredClone(mitosisRealmSpec));
    await ctx.loader.await();
    // Allow Cordis dependency injection microtasks (`ctx.inject(['workflowEngine', 'tools'], ...)`) to settle
    await new Promise((resolve) => setImmediate(resolve));

    // Verify root EntryTree HMR ownership of mitosis-realm, mitosis-workflow-engine, and mitosis-runtime
    const treeEntries = [...ctx.loader.entries()];
    const entriesById = new Map(treeEntries.map((entry) => [entry.id, entry]));
    assert.equal(entriesById.has('mitosis-realm'), true);
    assert.equal(entriesById.has('mitosis-workflow-engine'), true);
    assert.equal(entriesById.has('mitosis-runtime'), true);

    const wfEngineEntry = entriesById.get('mitosis-workflow-engine');
    const runtimeEntry = entriesById.get('mitosis-runtime');
    assert.equal(
      wfEngineEntry.fiber?.state,
      2,
      'mitosis-workflow-engine fiber must reach Cordis ACTIVE state (2)',
    );
    assert.equal(
      runtimeEntry.fiber?.state,
      2,
      'mitosis-runtime fiber must reach Cordis ACTIVE state (2)',
    );
    assert.equal(ctx.loader.locate(wfEngineEntry.fiber), 'mitosis-workflow-engine');
    assert.equal(ctx.loader.locate(runtimeEntry.fiber), 'mitosis-runtime');

    // Verify `isolate: { workflowEngine: true }` keeps workflowEngine private to mitosis-realm
    // while publishing `mitosis_workflow` onto root `ctx.tools` via real `defineTool`!
    assert.equal(
      ctx.get('workflowEngine'),
      undefined,
      'workflowEngine service must stay isolated inside mitosis-realm',
    );
    const wfToolDef = ctx.tools.get('mitosis_workflow');
    assert.ok(wfToolDef, 'mitosis_workflow must be registered on root ctx.tools');
    assert.equal(wfToolDef.name, 'mitosis_workflow');
    const projectedSchemas = ctx.tools.schemas();
    assert.ok(
      projectedSchemas.some((s) => s.name === 'mitosis_workflow'),
      'real ToolsService.schemas() must project mitosis_workflow schema cleanly',
    );
    assert.equal(registeredCommands.has('mitosis'), true, 'expected /mitosis slash command');

    // Drive real Cordis `agent/created` + `agent/pre-step` + `tools/post-execute` + real `createScope`
    // against `createStrictAgentProxy` instances!
    let rootScope = null;
    const rootAgent = createStrictAgentProxy({
      id: 'sess-real-root',
      getCtx: () => rootScope?.ctx ?? null,
      session: Object.freeze({
        header: Object.freeze({
          id: 'sess-real-root',
          parentSession: null,
          cwd: tmpWorkdir,
        }),
        snapshotEvents: () => [],
        append: () => {},
      }),
    });
    rootScope = createScope(ctx, rootAgent);
    t.after(async () => {
      await rootScope.dispose();
    });
    presetByAgentCtx.set(rootScope.ctx, 'standard');
    liveAgents.set(rootAgent.id, rootAgent);

    await ctx.serial('agent/created', { agent: rootAgent, source: 'startup' });
    const firstTurnInput = createUserMessage({
      content: [{ type: 'text', text: 'Start real DSH session' }],
      source: { kind: 'user' },
    });
    const preStep1 = await ctx.waterfall(
      'agent/pre-step',
      {
        agent: rootAgent,
        messages: [firstTurnInput],
        turn: 1,
        step: 1,
      },
      async () => ({ kind: 'enter', messages: [firstTurnInput] }),
    );
    assert.equal(preStep1.kind, 'enter');
    assert.equal(preStep1.messages.length, 2);
    const startupExtra = preStep1.messages[1];
    assert.equal(Object.isFrozen(startupExtra), true, 'real createUserMessage freezes returned messages');
    assert.equal(typeof startupExtra.id, 'string');
    assert.ok(startupExtra.id.length > 0);
    assert.equal(startupExtra.role, 'user');
    assert.equal(startupExtra.source.kind, 'mitosis-session-start');
    assert.equal(startupExtra.source.form, 'instructions');
    assert.match(startupExtra.content[0].text, /MITOSIS MODE ACTIVE — level: full/);

    // Test `/goal` mode switch via real createUserMessage + Cordis waterfall
    const goalPrompt = createUserMessage({
      content: [{ type: 'text', text: '/mitosis ultra' }],
      source: { kind: 'goal' },
    });
    const preStepGoal = await ctx.waterfall(
      'agent/pre-step',
      {
        agent: rootAgent,
        messages: [goalPrompt],
        turn: 2,
        step: 1,
      },
      async () => ({ kind: 'enter', messages: [goalPrompt] }),
    );
    assert.equal(preStepGoal.messages.length, 2);
    assert.equal(preStepGoal.messages[1].source.kind, 'mitosis-mode');
    assert.match(preStepGoal.messages[1].content[0].text, /MITOSIS MODE CHANGED — level: ultra/);

    // Test `compact_context` recovery via real `tools/post-execute` + subsequent `agent/pre-step`
    await ctx.waterfall(
      'tools/post-execute',
      { name: 'compact_context', agent: rootAgent, arguments: {} },
      { isError: false },
      async () => ({ content: [{ type: 'text', text: 'compacted' }] }),
    );
    const postCompactInput = createUserMessage({
      content: [{ type: 'text', text: 'Resume work after compact_context' }],
      source: { kind: 'user' },
    });
    const preStepAfterCompact = await ctx.waterfall(
      'agent/pre-step',
      {
        agent: rootAgent,
        messages: [postCompactInput],
        turn: 3,
        step: 1,
      },
      async () => ({ kind: 'enter', messages: [postCompactInput] }),
    );
    assert.equal(preStepAfterCompact.messages.length, 2);
    assert.equal(preStepAfterCompact.messages[1].source.kind, 'mitosis-session-start');
    assert.match(
      preStepAfterCompact.messages[1].content[0].text,
      /MITOSIS MODE ACTIVE — level: ultra/,
    );

    // Test specialist subagent (`mitosis-spec-checker`) with real `createScope` + real `ToolsService.restrict()`
    let specScope = null;
    const specSandboxEvents = [];
    const specAgent = createStrictAgentProxy({
      id: 'sess-real-spec-checker',
      getCtx: () => specScope?.ctx ?? null,
      session: Object.freeze({
        header: Object.freeze({
          id: 'sess-real-spec-checker',
          parentSession: rootAgent.id,
          cwd: tmpWorkdir,
        }),
        snapshotEvents: () => [],
        append: (type, payload) => specSandboxEvents.push({ type, payload }),
      }),
    });
    specScope = createScope(ctx, specAgent);
    t.after(async () => {
      await specScope.dispose();
    });
    presetByAgentCtx.set(specScope.ctx, 'mitosis-spec-checker');
    liveAgents.set(specAgent.id, specAgent);

    await ctx.serial('agent/created', { agent: specAgent, source: 'startup' });
    await new Promise((resolve) => setImmediate(resolve));

    // Real ToolsService visibility check for `specAgent` vs `rootAgent`!
    // `spec-checker` declares `tools: ["Read", "Write", "Edit", "Grep", "Glob"]`
    // and preloads `mitosis:spec-audit` as a held skill, so real `ToolsService.restrict()`
    // narrows visible global tools to that exact 6-tool set (hiding `bash`, `pwsh`,
    // `skill`, `subagent`, and `mitosis_workflow`).
    const specVisibleTools = new Set(ctx.tools.definitions(specAgent).map((d) => d.name));
    assert.deepEqual(
      [...specVisibleTools].sort(),
      ['edit', 'glob', 'grep', 'read', 'read_image', 'write'],
    );
    assert.equal(
      specVisibleTools.has('bash'),
      false,
      'real ToolsService.restrict() must hide bash from mitosis-spec-checker',
    );
    assert.equal(
      specVisibleTools.has('subagent'),
      false,
      'real ToolsService.restrict() must hide subagent from mitosis-spec-checker',
    );
    assert.equal(
      specVisibleTools.has('mitosis_workflow'),
      false,
      'real ToolsService.restrict() must hide mitosis_workflow from mitosis-spec-checker',
    );
    assert.ok(
      ctx.tools.get('mitosis_workflow', rootAgent),
      'delegating standard rootAgent must retain access to mitosis_workflow',
    );
    assert.deepEqual(specSandboxEvents, [
      { type: 'sandbox/mode', payload: { mode: 'workspace-write' } },
    ]);

    const childInput = createUserMessage({
      content: [{ type: 'text', text: 'Verify clause 4.1' }],
      source: { kind: 'user' },
    });
    const childPreStep = await ctx.waterfall(
      'agent/pre-step',
      {
        agent: specAgent,
        messages: [childInput],
        turn: 1,
        step: 1,
      },
      async () => ({ kind: 'enter', messages: [childInput] }),
    );
    assert.equal(childPreStep.messages.length, 3);
    assert.equal(childPreStep.messages[1].source.kind, 'mitosis-subagent-start');
    assert.match(childPreStep.messages[1].content[0].text, /MITOSIS MODE ACTIVE — level: ultra/);
    assert.equal(childPreStep.messages[2].source.kind, 'skill-invocation');
    assert.equal(childPreStep.messages[2].source.name, 'spec-audit');
    assert.equal(Object.isFrozen(childPreStep.messages[2]), true);
    assert.match(childPreStep.messages[2].content[0].text, /<skill_content name="spec-audit"/);

    // Real ToolsService.checkGuards() check against preBashGuard on `rootAgent`
    const guardDenial = ctx.tools.checkGuards({
      name: 'bash',
      agent: rootAgent,
      arguments: { command: 'git push --no-verify' },
    });
    assert.ok(guardDenial, 'expected real ToolsService.checkGuards() denial for --no-verify');
    const denialText = typeof guardDenial === 'string' ? guardDenial : guardDenial.reason || JSON.stringify(guardDenial);
    assert.match(denialText, /BLOCKED|--no-verify/i);

    // Native `workflow` suppression invariant when `mitosis_workflow` is present:
    // 1. Delegating `standard` rootAgent sees `mitosis_workflow` and NOT native `workflow`.
    assert.ok(ctx.tools.get('mitosis_workflow', rootAgent), 'rootAgent must see mitosis_workflow');
    assert.equal(
      ctx.tools.get('workflow', rootAgent),
      undefined,
      'native workflow tool must be disabled on delegating rootAgent when mitosis_workflow is present',
    );
    // 2. System-prompt assembly omits ghost `tool:workflow` guidance when `mitosis_workflow` suppresses `workflow`.
    const initialSections = [
      { name: 'tool:workflow', text: 'Use the workflow tool ONLY when...' },
      { name: 'core', text: 'Core instructions' },
    ];
    const assembledRootPrompt = await ctx.waterfall(
      'system-prompt/assemble',
      { sections: initialSections },
      { scope: rootAgent },
      async () => ({ sections: initialSections }),
    );
    assert.deepEqual(
      assembledRootPrompt.sections.map((s) => s.name),
      ['core', 'mitosis:artifacts'],
      'system-prompt/assemble must drop tool:workflow section when mitosis_workflow suppresses native workflow',
    );
    // 3. Guard rejects direct `workflow` execution on scopes where `mitosis_workflow` is active.
    const wfGuardDenial = ctx.tools.checkGuards({
      name: 'workflow',
      agent: rootAgent,
      arguments: {},
    });
    assert.ok(wfGuardDenial, 'expected tools.checkGuards() denial for native workflow when mitosis_workflow is active');
    const wfDenialText = typeof wfGuardDenial === 'string' ? wfGuardDenial : wfGuardDenial.reason || JSON.stringify(wfGuardDenial);
    assert.match(wfDenialText, /BLOCKED.*workflow/i);

    // 4. Preset-free host agent (`presetId === undefined`, e.g. headless/tui) also suppresses native `workflow`.
    let headlessScope = null;
    const headlessAgent = createStrictAgentProxy({
      id: 'sess-real-headless',
      getCtx: () => headlessScope?.ctx ?? null,
    });
    headlessScope = createScope(ctx, headlessAgent);
    t.after(async () => {
      await headlessScope.dispose();
    });
    liveAgents.set(headlessAgent.id, headlessAgent);
    await ctx.serial('agent/created', { agent: headlessAgent, source: 'startup' });
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(ctx.tools.get('mitosis_workflow', headlessAgent), 'preset-free headlessAgent must see mitosis_workflow');
    assert.equal(
      ctx.tools.get('workflow', headlessAgent),
      undefined,
      'preset-free headlessAgent must suppress native workflow when mitosis_workflow is present',
    );

    // 5. Converse: non-delegating preset (no `subagent`) hides `mitosis_workflow` and does NOT suppress native `workflow`.
    let minimalScope = null;
    const minimalAgent = createStrictAgentProxy({
      id: 'sess-real-minimal',
      getCtx: () => minimalScope?.ctx ?? null,
    });
    minimalScope = createScope(ctx, minimalAgent);
    t.after(async () => {
      await minimalScope.dispose();
    });
    presetByAgentCtx.set(minimalScope.ctx, 'custom-minimal');
    minimalScope.ctx.plugin({
      name: 'test-hide-subagent',
      inject: ['tools'],
      apply(mCtx) {
        mCtx.tools.restrict({ deny: ['subagent'] });
      },
    });
    await new Promise((resolve) => setImmediate(resolve));
    await ctx.serial('agent/created', { agent: minimalAgent, source: 'startup' });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(ctx.tools.get('mitosis_workflow', minimalAgent), undefined, 'non-delegating agent must hide mitosis_workflow');
    assert.ok(ctx.tools.get('workflow', minimalAgent), 'non-delegating agent without mitosis_workflow must retain native workflow');

    // 6. Converse (HMR unload): removing `mitosis-realm` from Loader removes `mitosis_workflow` and restores native `workflow` on live sessions.
    const realmEntry = entriesById.get('mitosis-realm');
    await realmEntry.update({ disabled: true });
    await ctx.loader.await();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(ctx.tools.get('mitosis_workflow', rootAgent), undefined, 'mitosis_workflow must unregister when mitosis-realm disables');
    assert.ok(
      ctx.tools.get('workflow', rootAgent),
      'native workflow must automatically restore on live rootAgent once mitosis_workflow unloads',
    );
    assert.ok(
      ctx.tools.get('workflow', headlessAgent),
      'native workflow must automatically restore on live headlessAgent once mitosis_workflow unloads',
    );

    // 7. Re-enable cycle (plugin_manager disable -> enable in same Node process):
    //    next pre-step re-applies native `workflow` suppression without re-injecting duplicate startup context.
    await realmEntry.update({ disabled: false });
    await ctx.loader.await();
    await new Promise((resolve) => setImmediate(resolve));
    const reEnabledInput = createUserMessage({
      content: [{ type: 'text', text: 'Turn after re-enabling mitosis-realm' }],
      source: { kind: 'user' },
    });
    const preStepReEnabled = await ctx.waterfall(
      'agent/pre-step',
      {
        agent: rootAgent,
        messages: [reEnabledInput],
        turn: 4,
        step: 1,
      },
      async () => ({ kind: 'enter', messages: [reEnabledInput] }),
    );
    assert.equal(preStepReEnabled.messages.length, 1, 're-enable must not re-inject duplicate mitosis-session-start');
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(ctx.tools.get('mitosis_workflow', rootAgent), 'mitosis_workflow must return after re-enable');
    assert.equal(
      ctx.tools.get('workflow', rootAgent),
      undefined,
      'native workflow must be suppressed again on live rootAgent after re-enabling mitosis-realm',
    );
  });
});

