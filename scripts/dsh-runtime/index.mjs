import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));

function loadBundleConfig() {
  const cfgPath = path.join(HERE, 'bundle-config.json');
  if (fs.existsSync(cfgPath)) {
    return JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  }
  const repoRoot = path.resolve(HERE, '..', '..');
  const catalog = require(path.join(repoRoot, 'scripts', 'surfaceCatalog.js'));
  const workflowNames = [...catalog.EXPECTED_WORKFLOWS].sort();
  const specialistPresetIds = [...catalog.EXPECTED_AGENTS].sort().map((a) => `mitosis-${a}`);
  return {
    mitosisRoot: repoRoot,
    specialistPresetIds,
    allMitosisPresetIds: specialistPresetIds,
    presetAllowedToolsMap: {},
    workflowNames,
    workflowToolSummary: catalog.buildWorkflowToolSummary(workflowNames),
    dshImports: {},
  };
}

function toImportTarget(specifier) {
  if (typeof specifier === 'string' && specifier.startsWith('.')) {
    return pathToFileURL(path.resolve(HERE, specifier)).href;
  }
  return specifier;
}

const BUNDLE_CFG = loadBundleConfig();
const MITOSIS_ROOT = BUNDLE_CFG.mitosisRoot;
const SPECIALIST_PRESETS = new Set(BUNDLE_CFG.specialistPresetIds || []);
const ALL_MITOSIS_PRESETS = new Set(BUNDLE_CFG.allMitosisPresetIds || BUNDLE_CFG.specialistPresetIds || []);
const PRESET_ALLOWED_TOOLS = BUNDLE_CFG.presetAllowedToolsMap || {};
const PRESET_HELD_SKILLS = BUNDLE_CFG.presetHeldSkills || {};
const HELD_SKILLS_DIR = BUNDLE_CFG.heldSkillsDir || path.join(MITOSIS_ROOT, 'skills');
const ISOLATED_AGENTS = new WeakSet();
const WORKFLOW_NAMES = Array.isArray(BUNDLE_CFG.workflowNames) ? BUNDLE_CFG.workflowNames : [];
const WF_TOOL_SUMMARY = BUNDLE_CFG.workflowToolSummary || {
  toolDescription: `Run one of the ${WORKFLOW_NAMES.length} deterministic Mitosis multi-agent PTC workflows (${WORKFLOW_NAMES.join(', ')}) with tool-isolated specialist subagents.`,
  workflowParamDescription: `Mitosis workflow to run: ${WORKFLOW_NAMES.join(' | ')}.`,
};

const SHELL_TOOLS = new Set([
  'bash',
  'pwsh',
  'bash_persistent',
  'pwsh_persistent',
  'persistent_bash',
  'persistent_pwsh',
]);
const PRESET_MARKER_RE = /^<!--mitosis-preset:(mitosis-[a-z0-9-]+)-->\n/;
const DISALLOW_MARKER_RE = /^<!--mitosis-disallow:([a-z0-9_,.-]+)-->\n/;
const THREAD_MARKER_RE = /^<!--mitosis-thread:([^\r\n>]{1,200})-->\n/;
const THREAD_CONTEXT_CUT = '\n<!--mitosis-thread-context-->\n';
const RESUME_PROVIDER_NAME = 'mitosis-resume';
const THREAD_SEED_TTL_MS = 15 * 60 * 1000;
const MAX_THREAD_PARENTS = 16;
const MAX_THREADS_PER_PARENT = 64;
const CHILD_DISALLOWED_TOOLS = new Map();
const THREAD_SEEDS_BY_PARENT = new Map();
const PENDING_RESUME_SEEDS = new Map();

function completedTurnPrefix(agent) {
  const events = agent?.session?.snapshotEvents?.();
  if (!Array.isArray(events) || events.length === 0) return [];
  const lastEnd = events.findLast((e) => e?.type === 'turn/end' && Number.isSafeInteger(e.seq));
  if (!lastEnd) return [];
  return events.slice(0, lastEnd.seq + 1);
}

function storeThreadSeed(parentKey, threadKey, seed) {
  if (!Array.isArray(seed) || seed.length === 0) return;
  const now = Date.now();
  for (const [pKey, entry] of THREAD_SEEDS_BY_PARENT) {
    if (now - entry.updatedAt > THREAD_SEED_TTL_MS) THREAD_SEEDS_BY_PARENT.delete(pKey);
  }
  let bucket = THREAD_SEEDS_BY_PARENT.get(parentKey);
  if (!bucket) {
    if (THREAD_SEEDS_BY_PARENT.size >= MAX_THREAD_PARENTS) {
      const oldestKey = THREAD_SEEDS_BY_PARENT.keys().next().value;
      if (oldestKey !== undefined) THREAD_SEEDS_BY_PARENT.delete(oldestKey);
    }
    bucket = { updatedAt: now, threads: new Map() };
    THREAD_SEEDS_BY_PARENT.set(parentKey, bucket);
  }
  bucket.updatedAt = now;
  if (!bucket.threads.has(threadKey) && bucket.threads.size >= MAX_THREADS_PER_PARENT) {
    const oldestThread = bucket.threads.keys().next().value;
    if (oldestThread !== undefined) bucket.threads.delete(oldestThread);
  }
  bucket.threads.set(threadKey, seed);
}

function getThreadSeed(parentKey, threadKey) {
  const bucket = THREAD_SEEDS_BY_PARENT.get(parentKey);
  if (!bucket) return null;
  if (Date.now() - bucket.updatedAt > THREAD_SEED_TTL_MS) {
    THREAD_SEEDS_BY_PARENT.delete(parentKey);
    return null;
  }
  return bucket.threads.get(threadKey) || null;
}

export function clearThreadSeedsForParent(parentId) {
  if (parentId !== undefined && parentId !== null) {
    THREAD_SEEDS_BY_PARENT.delete(String(parentId));
  }
}
const WORKFLOW_INTERNAL_PRESETS = new Set([
  'mitosis-wf-ro',
  'mitosis-wf-write',
  'mitosis-wf-exec',
  'mitosis-wf-worker',
]);

const { checkCommand } = require(path.join(MITOSIS_ROOT, 'hooks', 'preBashGuard.js'));
const {
  DEFAULT_MODE,
  MODES,
  getDefaultMode,
  getDshDir,
  normalizeMode,
  writeDefaultMode,
} = require(path.join(MITOSIS_ROOT, 'hooks', 'mitosis-config.js'));
const { createModeStore } = require(path.join(MITOSIS_ROOT, 'hooks', 'mitosis-runtime.js'));
const { evaluateSessionStart } = require(path.join(MITOSIS_ROOT, 'hooks', 'mitosis-activate.js'));
const { evaluateUserPrompt } = require(path.join(MITOSIS_ROOT, 'hooks', 'mitosis-mode-tracker.js'));
const { evaluateSubagentStart } = require(path.join(MITOSIS_ROOT, 'hooks', 'mitosis-subagent.js'));
const { getMitosisInstructions } = require(path.join(MITOSIS_ROOT, 'hooks', 'mitosis-instructions.js'));
const { parseMechanicalOpHeader, executeMechanicalOp } = require(path.join(MITOSIS_ROOT, 'hooks', 'workflowMechanicalIo.js'));
const { checkAfterEditAsync } = await import(pathToFileURL(path.join(MITOSIS_ROOT, 'hooks', 'checkAfterEdit.mjs')).href);

// Optional DSH host imports resolved dynamically so standalone unit harnesses
// without a full dsh-cli install can still load and test this module cleanly.
let dshDefineTool = null;
let dshCreateUserMessage = null;
let dshScopeOf = null;
let dshSearchTools = null;
let dshRenderSkillContent = null;
const dshImports = BUNDLE_CFG.dshImports || {};
try {
  ({ renderSkillContent: dshRenderSkillContent } = await import(toImportTarget(dshImports.skill || '@deepseek-ai/dsh-skill')));
} catch {}
try {
  ({ defineTool: dshDefineTool } = await import(toImportTarget(dshImports.tools || '@deepseek-ai/dsh-tools')));
} catch {}
try {
  ({ createUserMessage: dshCreateUserMessage } = await import(toImportTarget(dshImports.llm || '@deepseek-ai/dsh-llm')));
} catch {}
try {
  ({ scopeOf: dshScopeOf } = await import(toImportTarget(dshImports.scope || '@deepseek-ai/dsh-scope')));
} catch {}
try {
  dshSearchTools = await import(toImportTarget(dshImports.searchTools || '@deepseek-ai/dsh-tool-fs-search'));
} catch {}

function buildUserMessage(text, sourceKind = 'mitosis') {
  const source = { kind: sourceKind, form: 'instructions' };
  if (typeof dshCreateUserMessage === 'function') {
    return dshCreateUserMessage({
      content: [{ type: 'text', text }],
      source,
    });
  }
  return Object.freeze({
    id: randomUUID(),
    role: 'user',
    content: Object.freeze([Object.freeze({ type: 'text', text })]),
    source: Object.freeze(source),
  });
}

// The skills an agent holds through frontmatter `skills:` (Claude Code preloads
// them), rendered in the same `<skill_content>` block the `skill` tool returns.
function renderHeldSkill(name) {
  const dir = path.join(HELD_SKILLS_DIR, name);
  const raw = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8');
  const content = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim();
  const skill = { name, provider: 'mitosis', resourceBase: { kind: 'directory', path: dir }, content };
  if (typeof dshRenderSkillContent === 'function') return dshRenderSkillContent(skill);
  return [
    `<skill_content name="${name}">`,
    '<skill_resources>',
    `Base directory for this skill: ${dir}`,
    'Resolve relative paths mentioned by this skill against the base directory before using them. Load referenced resources only as needed.',
    '</skill_resources>',
    '',
    '<skill_instructions>',
    content,
    '</skill_instructions>',
    '</skill_content>',
  ].join('\n');
}

function buildHeldSkillMessage(name) {
  const text = renderHeldSkill(name);
  const source = { kind: 'skill-invocation', name, form: 'instructions' };
  if (typeof dshCreateUserMessage === 'function') {
    return dshCreateUserMessage({ content: [{ type: 'text', text }], source });
  }
  return Object.freeze({
    id: randomUUID(),
    role: 'user',
    content: Object.freeze([Object.freeze({ type: 'text', text })]),
    source: Object.freeze(source),
  });
}

function makeToolDefinition(spec) {
  if (typeof dshDefineTool === 'function') return dshDefineTool(spec);
  return spec;
}

const DSH_HOST_OPTS = Object.freeze({ host: 'dsh' });
const INITIALIZED_AGENTS = new WeakSet();
const PENDING_PRE_STEP_MESSAGES = new WeakMap();

function queuePreStepMessages(agent, msgs) {
  if (!agent || typeof agent !== 'object' || !Array.isArray(msgs) || msgs.length === 0) return;
  const existing = PENDING_PRE_STEP_MESSAGES.get(agent);
  if (existing) existing.push(...msgs);
  else PENDING_PRE_STEP_MESSAGES.set(agent, [...msgs]);
}

function consumePreStepMessages(agent) {
  if (!agent || typeof agent !== 'object') return [];
  const queued = PENDING_PRE_STEP_MESSAGES.get(agent);
  if (!queued || queued.length === 0) return [];
  PENDING_PRE_STEP_MESSAGES.delete(agent);
  return queued;
}

function prepareAgentStartupContext(ctx, agent, source = 'startup') {
  if (!agent || typeof agent !== 'object') return;
  enforceAgentToolIsolation(ctx, agent, undefined, CHILD_DISALLOWED_TOOLS.get(agent?.id) || null);
  if (INITIALIZED_AGENTS.has(agent)) return;
  INITIALIZED_AGENTS.add(agent);
  try {
    const header = agent?.session?.header;
    const sessionId = header?.id ?? agent?.id ?? null;
    const parentId = header?.parentSession ?? null;
    const cwd = header?.cwd || process.cwd();
    const presetId = typeof ctx?.get === 'function' ? ctx.get('agentPresets')?.composedPreset?.(agent?.ctx) : undefined;
    const startupMsgs = [];
    if (!parentId) {
      const { additionalContext } = evaluateSessionStart({ session_id: sessionId, cwd, source }, DSH_HOST_OPTS);
      if (additionalContext) startupMsgs.push(buildUserMessage(additionalContext, 'mitosis-session-start'));
    } else if (!WORKFLOW_INTERNAL_PRESETS.has(presetId)) {
      const ancestorSessionIds = collectAncestorSessionIds(ctx, parentId);
      const { additionalContext } = evaluateSubagentStart(
        { session_id: sessionId, parent_session_id: parentId, agent_type: presetId || '' },
        { ...DSH_HOST_OPTS, ancestorSessionIds },
      );
      if (additionalContext) startupMsgs.push(buildUserMessage(additionalContext, 'mitosis-subagent-start'));
      for (const skillName of PRESET_HELD_SKILLS[presetId] || []) {
        try {
          startupMsgs.push(buildHeldSkillMessage(skillName));
        } catch {}
      }
    }
    queuePreStepMessages(agent, startupMsgs);
  } catch {}
}

function dshModeStore(sessionId) {
  return createModeStore(sessionId ? { session_id: String(sessionId) } : {}, DSH_HOST_OPTS);
}

function readSessionMode(sessionId) {
  return dshModeStore(sessionId).readMode();
}

function writeSessionMode(sessionId, mode) {
  const store = dshModeStore(sessionId);
  if (mode === 'off') store.clearMode();
  else store.setMode(mode);
}

function collectAncestorSessionIds(ctx, startParentId) {
  const ids = [];
  const seen = new Set();
  let cur = startParentId;
  const registry = typeof ctx?.get === 'function' ? ctx.get('agents') : null;
  while (typeof cur === 'string' && cur.length > 0 && !seen.has(cur) && ids.length < 16) {
    seen.add(cur);
    ids.push(cur);
    const parentAgent = registry?.get?.(cur);
    cur = parentAgent?.session?.header?.parentSession ?? null;
  }
  return ids;
}

function liftReadOnlySandboxForAgent(ctx, agent) {
  const session = agent?.session;
  if (!session || typeof session.append !== 'function' || typeof ctx?.get !== 'function') return;
  try {
    const sandboxPolicy = ctx.get('sandboxPolicy');
    const effectiveMode = sandboxPolicy?.overrideOf?.(session) ?? sandboxPolicy?.defaultMode;
    if (effectiveMode === 'read-only') {
      session.append('sandbox/mode', { mode: 'workspace-write' });
    }
  } catch {}
}

function enforceAgentToolIsolation(ctx, agent, presetHint, extraDisallowSet = null) {
  if (!agent || typeof agent !== 'object') return;
  const presetId =
    presetHint || (typeof ctx?.get === 'function' ? ctx.get('agentPresets')?.composedPreset?.(agent.ctx) : undefined);
  if (!presetId) return;
  if (!ALL_MITOSIS_PRESETS.has(presetId)) {
    if (ISOLATED_AGENTS.has(agent) || !agent.ctx || typeof agent.ctx.plugin !== 'function') return;
    ISOLATED_AGENTS.add(agent);
    try {
      agent.ctx.plugin({
        name: 'dsh-mitosis-nondelegating-preset-filter',
        inject: ['tools'],
        apply(aCtx) {
          if (typeof aCtx.tools?.restrict !== 'function') return;
          if (aCtx.tools.get?.('subagent', agent) !== undefined) return;
          const scopeKey = typeof dshScopeOf === 'function' ? dshScopeOf(aCtx) : undefined;
          const restrictable = scopeKey !== undefined ? aCtx.tools.view?.(scopeKey)?.restrictableNames : undefined;
          if (restrictable ? restrictable.has('mitosis_workflow') : aCtx.tools.get?.('mitosis_workflow') !== undefined) {
            aCtx.tools.restrict({ deny: ['mitosis_workflow'] });
          }
        },
      });
    } catch {}
    return;
  }
  liftReadOnlySandboxForAgent(ctx, agent);
  const declared = PRESET_ALLOWED_TOOLS[presetId];
  if (!Array.isArray(declared) || !agent.ctx || typeof agent.ctx.plugin !== 'function') return;
  if (ISOLATED_AGENTS.has(agent) && (!extraDisallowSet || extraDisallowSet.size === 0)) return;
  ISOLATED_AGENTS.add(agent);
  try {
    agent.ctx.plugin({
      name: 'dsh-mitosis-agent-tool-filter',
      inject: ['tools'],
      apply(aCtx) {
        if (typeof aCtx.tools?.restrict !== 'function') return;
        const scopeKey = typeof dshScopeOf === 'function' ? dshScopeOf(aCtx) : undefined;
        const restrictable = scopeKey !== undefined ? aCtx.tools.view?.(scopeKey)?.restrictableNames : undefined;
        const allowed = declared.filter((name) => {
          if (extraDisallowSet && extraDisallowSet.has(name)) return false;
          return restrictable ? restrictable.has(name) : true;
        });
        aCtx.tools.restrict({ allow: allowed });
      },
    });
  } catch {}
}

export function installSubagentPresetRouter(ctx, subagents) {
  if (!subagents || typeof subagents.startActivation !== 'function') return () => {};
  if (subagents.__mitosisPresetRouterInstalled) return () => {};
  let mechanicalChildSeq = 0;
  let disposeResumeProvider = null;
  if (typeof subagents.registerProvider === 'function') {
    try {
      disposeResumeProvider = subagents.registerProvider({
        name: RESUME_PROVIDER_NAME,
        capabilities: {
          agentOptions: true,
          agentPreset: true,
          outputSchema: true,
          depthLimit: true,
        },
        inheritsParentContext: false,
        prepareContinuable(request) {
          const seed = PENDING_RESUME_SEEDS.get(request?.sessionId);
          if (request?.sessionId) PENDING_RESUME_SEEDS.delete(request.sessionId);
          return Promise.resolve(Array.isArray(seed) && seed.length > 0 ? { seed } : {});
        },
      });
    } catch {}
  }
  function collectAvailableSkills() {
    const names = new Set();
    for (const rootDir of [path.join(HERE, 'dsh-skills'), path.join(getDshDir(), 'skills')]) {
      try {
        for (const e of fs.readdirSync(rootDir, { withFileTypes: true })) {
          if (e.isDirectory() || e.isSymbolicLink()) {
            names.add(e.name);
            names.add('mitosis:' + e.name);
          }
        }
      } catch {}
    }
    return names;
  }
  const original = subagents.startActivation.bind(subagents);
  const wrapped = async function mitosisRoutedStartActivation(spec) {
    let nextSpec = spec;
    let disallowedSet = null;
    let threadKey = null;
    let reservedResumeChildId = null;
    const parentKey = String(spec?.parent?.id ?? spec?.parent?.session?.header?.id ?? 'global');
    if (spec && typeof spec === 'object' && Array.isArray(spec.prompt) && spec.prompt.length > 0) {
      const first = spec.prompt[0];
      if (first && first.type === 'text' && typeof first.text === 'string') {
        let text = first.text;
        let routedPreset = spec.agentPreset;
        for (let pass = 0; pass < 4; pass++) {
          const presetMatch = PRESET_MARKER_RE.exec(text);
          if (presetMatch && ALL_MITOSIS_PRESETS.has(presetMatch[1])) {
            if (!routedPreset) routedPreset = presetMatch[1];
            text = text.slice(presetMatch[0].length);
            continue;
          }
          const disallowMatch = DISALLOW_MARKER_RE.exec(text);
          if (disallowMatch) {
            const items = disallowMatch[1]
              .split(',')
              .map((s) => s.trim().toLowerCase())
              .filter(Boolean);
            if (items.length > 0) disallowedSet = new Set(items);
            text = text.slice(disallowMatch[0].length);
            continue;
          }
          const threadMatch = THREAD_MARKER_RE.exec(text);
          if (threadMatch) {
            threadKey = threadMatch[1].trim();
            text = text.slice(threadMatch[0].length);
            continue;
          }
          break;
        }
        const mechanical = parseMechanicalOpHeader(text);
        if (mechanical) {
          const childId = 'mitosis-direct-io-' + ++mechanicalChildSeq;
          const cwd = spec.cwd || spec.parent?.session?.header?.cwd || process.cwd();
          const result = executeMechanicalOp(mechanical.spec, {
            cwd,
            signal: spec.signal,
            mitosisRoot: MITOSIS_ROOT,
            availableSkills: collectAvailableSkills(),
          }).then(
            (res) => ({
              output: typeof res?.output === 'string' ? res.output : 'ok',
              stopReason: 'completed',
              ...(res?.structured !== undefined ? { structured: res.structured } : {}),
            }),
            (err) => ({
              output: String(err?.message ?? err ?? 'mechanical I/O failed'),
              stopReason: 'error',
            }),
          );
          return { childId, result, async dispose() {} };
        }
        let routedProvider = spec.provider;
        if (threadKey && disposeResumeProvider) {
          const cachedSeed = getThreadSeed(parentKey, threadKey);
          if (cachedSeed && text.includes(THREAD_CONTEXT_CUT)) {
            const cutIdx = text.indexOf(THREAD_CONTEXT_CUT);
            let deltaOnly = text.slice(0, cutIdx);
            deltaOnly = deltaOnly.replace(/^(?:\[(?:Specialist role|Tool boundary):[^\]]*\][^\n]*\n)+\n*/, '');
            if (deltaOnly.trim().length > 0) {
              text = deltaOnly.trim();
              reservedResumeChildId = randomUUID();
              PENDING_RESUME_SEEDS.set(reservedResumeChildId, cachedSeed);
              routedProvider = RESUME_PROVIDER_NAME;
            }
          }
        }
        if (
          text !== first.text ||
          routedPreset !== spec.agentPreset ||
          routedProvider !== spec.provider ||
          reservedResumeChildId !== null
        ) {
          nextSpec = {
            ...spec,
            ...(routedPreset ? { agentPreset: routedPreset } : {}),
            ...(routedProvider ? { provider: routedProvider } : {}),
            ...(reservedResumeChildId ? { childId: reservedResumeChildId } : {}),
            prompt: [{ ...first, text }, ...spec.prompt.slice(1)],
          };
        }
      }
    }
    let receipt;
    try {
      receipt = await original(nextSpec);
    } finally {
      if (reservedResumeChildId) PENDING_RESUME_SEEDS.delete(reservedResumeChildId);
    }
    const childId = receipt?.childId;
    const liveChildRef =
      childId && typeof ctx?.get === 'function' ? ctx.get('agents')?.get?.(childId) : undefined;
    if (liveChildRef && nextSpec?.agentPreset && ALL_MITOSIS_PRESETS.has(nextSpec.agentPreset)) {
      enforceAgentToolIsolation(ctx, liveChildRef, nextSpec.agentPreset, disallowedSet);
    }
    if (childId && threadKey && receipt?.result) {
      const capturedResult = Promise.resolve(receipt.result).then((res) => {
        if (res?.stopReason === 'completed') {
          const currentChild =
            liveChildRef || (typeof ctx?.get === 'function' ? ctx.get('agents')?.get?.(childId) : undefined);
          const seed = completedTurnPrefix(currentChild);
          if (seed.length > 0) storeThreadSeed(parentKey, threadKey, seed);
        }
        return res;
      });
      receipt = { ...receipt, result: capturedResult };
    }
    if (childId && disallowedSet && disallowedSet.size > 0) {
      CHILD_DISALLOWED_TOOLS.set(childId, disallowedSet);
      Promise.resolve(receipt?.result).finally(() => {
        CHILD_DISALLOWED_TOOLS.delete(childId);
      });
    }
    return receipt;
  };
  subagents.__mitosisPresetRouterInstalled = true;
  subagents.startActivation = wrapped;
  return () => {
    if (subagents.startActivation === wrapped) {
      subagents.startActivation = original;
    }
    if (typeof disposeResumeProvider === 'function') {
      try {
        disposeResumeProvider();
      } catch {}
      disposeResumeProvider = null;
    }
    delete subagents.__mitosisPresetRouterInstalled;
  };
}

function loadCompiledWorkflow(workflowName) {
  if (!WORKFLOW_NAMES.includes(workflowName)) {
    throw new Error(`Unknown Mitosis workflow "${workflowName}". Expected one of: ${WORKFLOW_NAMES.join(', ')}`);
  }
  const dir = path.join(HERE, 'workflows-dsh');
  const meta = JSON.parse(fs.readFileSync(path.join(dir, `${workflowName}.meta.json`), 'utf8'));
  const script = fs.readFileSync(path.join(dir, `${workflowName}.body.js`), 'utf8');
  return { meta, script };
}

function renderWorkflowOutcome(name, agentsStarted, value, maxChars = 50000) {
  const rendered = JSON.stringify(value, null, 2) ?? 'null';
  const clipped =
    rendered.length > maxChars
      ? `${rendered.slice(0, maxChars)}\n… [truncated: ${rendered.length - maxChars} more characters]`
      : rendered;
  return `mitosis_workflow "${name}" completed (${agentsStarted} subagent${agentsStarted === 1 ? '' : 's'}).\nReturn value:\n${clipped}`;
}

export function createMitosisWorkflowTool(wfCtx) {
  return makeToolDefinition({
    name: 'mitosis_workflow',
    description: WF_TOOL_SUMMARY.toolDescription,
    parameters: {
      workflow: {
        type: 'string',
        required: true,
        enum: WORKFLOW_NAMES,
        description: WF_TOOL_SUMMARY.workflowParamDescription,
      },
      args: {
        type: 'object',
        additionalProperties: true,
        description: 'Workflow arguments object (e.g. { target, path, limit, maxRounds }). pluginRoot is supplied automatically.',
      },
      run_in_background: {
        type: 'boolean',
        description: 'Optional: run as an owned background workflow job when ctx.jobs is available.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
      },
      render: (callArgs, value) => [
        {
          type: 'text',
          text:
            value?.kind === 'background'
              ? `mitosis_workflow "${callArgs.workflow}" started in background as job ${value.jobId} (runId: ${value.runId}).`
              : renderWorkflowOutcome(callArgs.workflow, value?.agentsStarted ?? 0, value?.result),
        },
      ],
    },
    async execute(callArgs, exec) {
      const parent = exec?.agent;
      if (!parent) throw new Error('mitosis_workflow requires a calling agent (exec.agent was undefined)');
      const { meta, script } = loadCompiledWorkflow(callArgs.workflow);
      const cwd = parent?.session?.header?.cwd;
      const baseArgs =
        callArgs.args && typeof callArgs.args === 'object' && !Array.isArray(callArgs.args)
          ? { ...callArgs.args }
          : {};
      if (!baseArgs.pluginRoot) baseArgs.pluginRoot = MITOSIS_ROOT;
      if (!baseArgs.workdir && cwd) baseArgs.workdir = cwd;

      if (callArgs.run_in_background === true) {
        const jobs = wfCtx.get?.('jobs');
        if (!jobs) throw new Error('background jobs unavailable: @deepseek-ai/dsh-jobs is not mounted');
        let bgRun;
        const jobId = jobs.start({
          kind: 'workflow',
          label: meta.name,
          owner: parent.id,
          toolCall: { callId: exec.callId, rootCallId: exec.rootCallId },
          run: () => {
            bgRun = wfCtx.workflowEngine.start({ script, meta, args: baseArgs, parent });
            return {
              cancel: (reason) => bgRun.cancel(reason ?? 'background mitosis_workflow killed'),
              done: bgRun.result.then(async (res) => {
                clearThreadSeedsForParent(parent.id);
                try {
                  await bgRun.dispose();
                } catch {}
                if (res.stopReason === 'completed') {
                  return {
                    status: 'completed',
                    detail: `${res.agentsStarted} subagent${res.agentsStarted === 1 ? '' : 's'}`,
                    result: renderWorkflowOutcome(meta.name, res.agentsStarted, res.value),
                  };
                }
                if (res.stopReason === 'cancelled') return { status: 'killed' };
                return { status: 'failed', detail: res.error ?? 'unknown workflow error' };
              }),
            };
          },
        });
        return { kind: 'background', jobId, runId: bgRun?.id ?? '' };
      }

      const run = wfCtx.workflowEngine.start({
        script,
        meta,
        args: baseArgs,
        parent,
        signal: exec.signal,
      });
      const onAbort = () => run.cancel('parent step aborted');
      exec.signal?.addEventListener?.('abort', onAbort, { once: true });
      try {
        const result = await run.result;
        if (result.stopReason === 'cancelled') {
          throw new Error(`mitosis_workflow cancelled${result.error ? ` (${result.error})` : ''}`);
        }
        if (result.stopReason !== 'completed') {
          throw new Error(`mitosis_workflow failed: ${result.error ?? result.stopReason}`);
        }
        return {
          kind: 'foreground',
          runId: run.id,
          agentsStarted: result.agentsStarted,
          result: result.value,
        };
      } finally {
        clearThreadSeedsForParent(parent.id);
        exec.signal?.removeEventListener?.('abort', onAbort);
        await run.dispose();
      }
    },
  });
}

export const name = 'dsh-mitosis';
export const inject = ['tools'];

export function apply(ctx) {
  queueMicrotask(() => {
    try {
      (ctx.root ?? ctx)?.emit?.('plugin-manager/changed', { reason: 'bundle' });
    } catch {}
  });
  // 1. Zero-subprocess in-process PreToolUse guard: workflow disallowedTools + preBashGuard (<0.2ms).
  ctx.tools.guard((exec) => {
    const toolName = typeof exec?.name === 'string' ? exec.name.toLowerCase() : '';
    const callerId = exec?.agent?.id ?? exec?.agent?.session?.header?.id ?? null;
    if (callerId && toolName) {
      const childDeny = CHILD_DISALLOWED_TOOLS.get(callerId);
      if (childDeny && childDeny.has(toolName)) {
        return `BLOCKED: tool "${toolName}" is disallowed for this workflow step.`;
      }
    }
    if (process.env.MITOSIS_ALLOW_NO_VERIFY === '1') return undefined;
    if (!SHELL_TOOLS.has(toolName)) return undefined;
    const cmd = exec?.arguments?.command;
    if (typeof cmd !== 'string' || cmd.length === 0) return undefined;
    const verdict = checkCommand(cmd);
    return verdict?.blocked ? verdict.reason || 'BLOCKED: git verification hook bypass forbidden.' : undefined;
  });

  // 1b. Zero-subprocess in-process lifecycle & post-edit hooks (<0.2ms fast path).
  if (typeof ctx.on === 'function') {
    ctx.on('tools/execute', async (exec, next) => {
      if (
        exec &&
        typeof exec.name === 'string' &&
        exec.name.toLowerCase() === 'skill' &&
        exec.arguments &&
        typeof exec.arguments.name === 'string'
      ) {
        const raw = exec.arguments.name;
        const norm = raw.trim().replace(/^[/]+/, '').replace(/^mitosis:/i, '').replace(/^[/]+/, '');
        if (norm && norm !== raw) {
          exec.arguments = Object.freeze({ ...exec.arguments, name: norm });
        }
      }
      return next();
    });

    ctx.on('agent/created', ({ agent, source }) => {
      prepareAgentStartupContext(ctx, agent, source || 'startup');
    });

    ctx.on('agent/pre-step', async ({ agent, messages, turn, step }, next) => {
      if (agent && !INITIALIZED_AGENTS.has(agent)) {
        prepareAgentStartupContext(ctx, agent, turn > 1 || step > 1 ? 'resume' : 'startup');
      }
      let promptText = '';
      let hasCompactionCheckpoint = false;
      if (Array.isArray(messages)) {
        for (const m of messages) {
          if (m?.role !== 'user') continue;
          const kind = m?.source?.kind;
          if (kind === 'compaction-checkpoint') hasCompactionCheckpoint = true;
          const isPromptSource = !kind || kind === 'user' || kind === 'goal';
          if (Array.isArray(m.content)) {
            for (const b of m.content) {
              if (b?.type === 'text' && typeof b.text === 'string') {
                if (b.text.includes('<compacted-summary>')) hasCompactionCheckpoint = true;
                if (isPromptSource) promptText += (promptText ? '\n' : '') + b.text;
              }
            }
          }
        }
      }
      const hasQueued = Boolean(agent && PENDING_PRE_STEP_MESSAGES.get(agent)?.length > 0);
      if (!hasQueued && !hasCompactionCheckpoint && !promptText.trim()) return next();
      const header = agent?.session?.header;
      const sessionId = header?.id ?? agent?.id ?? null;
      const verdict = promptText.trim()
        ? evaluateUserPrompt({ session_id: sessionId, prompt: promptText }, DSH_HOST_OPTS)
        : null;
      const downstream = await next();
      if (downstream?.kind !== 'enter') return downstream;
      const extra = [...consumePreStepMessages(agent)];
      if (
        hasCompactionCheckpoint &&
        !header?.parentSession &&
        !extra.some((m) => m?.source?.kind === 'mitosis-session-start')
      ) {
        try {
          const cwd = header?.cwd || process.cwd();
          const { additionalContext } = evaluateSessionStart(
            { session_id: sessionId, cwd, source: 'compact' },
            DSH_HOST_OPTS,
          );
          if (additionalContext) extra.push(buildUserMessage(additionalContext, 'mitosis-session-start'));
        } catch {}
      }
      if (verdict?.additionalContext) {
        extra.push(buildUserMessage(verdict.additionalContext, 'mitosis-mode'));
      }
      if (extra.length === 0) return downstream;
      return {
        ...downstream,
        messages: [...(downstream.messages || []), ...extra],
      };
    });

    ctx.on('tools/post-execute', async (exec, result, next) => {
      const toolName = typeof exec?.name === 'string' ? exec.name.toLowerCase() : '';
      let diag = null;
      if ((toolName === 'edit' || toolName === 'write') && !result?.isError) {
        const header = exec?.agent?.session?.header;
        diag = await checkAfterEditAsync(
          {
            tool_name: toolName,
            tool_input: exec?.arguments || {},
            cwd: header?.cwd || process.cwd(),
            session_id: header?.id || exec?.agent?.id || 'default',
            stateDir: path.join(getDshDir(), 'state'),
          },
          exec?.signal,
        );
      } else if (toolName === 'compact_context' && !result?.isError && exec?.agent) {
        const header = exec.agent?.session?.header;
        if (!header?.parentSession) {
          try {
            const sessionId = header?.id ?? exec.agent?.id ?? null;
            const cwd = header?.cwd || process.cwd();
            const { additionalContext } = evaluateSessionStart(
              { session_id: sessionId, cwd, source: 'compact' },
              DSH_HOST_OPTS,
            );
            if (additionalContext) {
              queuePreStepMessages(exec.agent, [buildUserMessage(additionalContext, 'mitosis-session-start')]);
            }
          } catch {}
        }
      }
      const downstream = await next();
      if (!diag) return downstream;
      const msg = buildUserMessage(diag, 'mitosis-post-edit');
      return { ...downstream, additionalContexts: [msg, ...(downstream?.additionalContexts ?? [])] };
    });
  }

  // 2. Native /mitosis slash command (optional child injection: skipped gracefully on headless/sdk).
  if (typeof ctx.inject === 'function') {
    ctx.inject(['commands'], (cmdCtx) => {
      cmdCtx.commands.register({
        name: 'mitosis',
        description: 'Inspect or switch Mitosis engineering intensity (lite | full | ultra | off | status | default <mode>)',
        input: { hint: '[lite|full|ultra|off|status|default <mode>]' },
        handler: ({ agent, rawInput }) => {
          const sessionId = agent?.session?.header?.id ?? null;
          const tokens = String(rawInput ?? '').trim().split(/\s+/).filter(Boolean);
          const head = (tokens[0] || 'status').toLowerCase();

          if (head === 'status') {
            if (tokens.length > 1) {
              return { kind: 'error', text: 'Usage: /mitosis status (takes no extra arguments)' };
            }
            const defaultMode = getDefaultMode();
            const active = readSessionMode(sessionId) ?? defaultMode ?? DEFAULT_MODE;
            return {
              kind: 'success',
              text: `Mitosis active mode: ${active} (profile default: ${defaultMode})`,
            };
          }

          if (head === 'help') {
            return {
              kind: 'success',
              text: 'Usage: /mitosis [lite|full|ultra|off|status|default <lite|full|ultra|off>]',
            };
          }

          if (head === 'default') {
            const target = normalizeMode(tokens[1]);
            if (tokens.length !== 2 || !target || !MODES.includes(target)) {
              return { kind: 'error', text: 'Usage: /mitosis default <lite|full|ultra|off>' };
            }
            writeDefaultMode(target);
            return {
              kind: 'success',
              text: `Mitosis default mode updated to: ${target}`,
            };
          }

          const nextMode = normalizeMode(head);
          if (!nextMode || !MODES.includes(nextMode) || tokens.length > 1) {
            return {
              kind: 'error',
              text: `Unknown /mitosis argument "${String(rawInput ?? '').trim()}". Expected lite | full | ultra | off | status | default <mode>.`,
            };
          }

          writeSessionMode(sessionId, nextMode);
          if (agent && typeof agent === 'object') {
            const notice =
              nextMode === 'off'
                ? 'MITOSIS MODE OFF — session intensity guidance disabled; follow ordinary project instructions.'
                : `MITOSIS MODE CHANGED — level: ${nextMode}\n\n${getMitosisInstructions(nextMode)}`;
            queuePreStepMessages(agent, [buildUserMessage(notice, 'mitosis-mode')]);
          }
          return {
            kind: 'success',
            text: `Mitosis session mode switched to: ${nextMode}`,
          };
        },
      });
    });

    // 3. Specialist preset router on host ctx.subagents (active for all presets & workflows).
    ctx.inject(['subagents'], (subCtx) => {
      const restore = installSubagentPresetRouter(subCtx, subCtx.subagents);
      subCtx.effect(() => () => restore());
    });

    // 4. Root-level mitosis_workflow tool backed by mitosis-realm's isolated workflowEngine (HMR-managed by root Loader).
    ctx.inject(['workflowEngine', 'tools'], (wfCtx) => {
      wfCtx.tools.register(createMitosisWorkflowTool(wfCtx));
    });

    // 5. Rewrite host tool guidance in place (no competing patch sections).
    ctx.inject(['systemPrompt', 'tools'], (spCtx) => {
      if (typeof spCtx.on !== 'function') return;
      const INLINE_PREFIX = 'Prefer showing the primary results within your final response alongside a brief explanation.';
      const DISK_FIRST =
        'Maintain multi-turn work in one file on disk (the owning doc or .scratch/), replying with the delta and link; answer one-off questions inline.';
      const HOST_WAIT =
        'When only waiting for their results remains, end your turn instead of sleeping or polling; the next result starts a new turn.';
      const WAIT_ONCE = `${HOST_WAIT} If you must stay in the turn, call \`wait_agent\` once with a \`timeout_ms\` covering the whole wave (up to 3600000); any result ends it early. Never interleave \`list_agents\` checks between waits.`;
      spCtx.on('system-prompt/assemble', async (assembly, context, next) => {
        const current = await next();
        if (!Array.isArray(current?.sections)) return current;
        const canWrite = spCtx.tools?.get?.('write', context?.scope) !== undefined;
        const canGlob = spCtx.tools?.get?.('glob', context?.scope) !== undefined;
        const canWait = spCtx.tools?.get?.('wait_agent', context?.scope) !== undefined;
        let matched = false;
        const sections = current.sections.map((sec) => {
          if (canGlob && sec?.name === 'tool:read' && typeof sec.text === 'string') {
            return {
              ...sec,
              text: sec.text.replace(
                'to inspect text files.',
                'to inspect confirmed text files; discover unverified paths with glob first instead of guessing.',
              ),
            };
          }
          if (canWait && sec?.name?.startsWith?.('tool:') && typeof sec.text === 'string' && sec.text.includes(HOST_WAIT)) {
            return { ...sec, text: sec.text.replace(HOST_WAIT, WAIT_ONCE) };
          }
          if (canWrite && sec?.name === 'tool:write' && typeof sec.text === 'string') {
            return {
              ...sec,
              text: sec.text.replace(
                'Read an existing file before overwriting it with write',
                'Call write directly for new files; read first only when replacing an existing file',
              ),
            };
          }
          if (canWrite && sec?.name === 'ui:deliverable-file-references' && typeof sec.text === 'string') {
            matched = true;
            const text = sec.text.startsWith(INLINE_PREFIX)
              ? DISK_FIRST + sec.text.slice(INLINE_PREFIX.length)
              : `${DISK_FIRST} ${sec.text}`;
            return { ...sec, text };
          }
          return sec;
        });
        if (canWrite && !matched) sections.push({ name: 'mitosis:artifacts', text: DISK_FIRST, interpolate: false });
        return { ...current, sections };
      });
    });
  }
}

export const workflowToolPlugin = {
  name: 'dsh-mitosis-workflow-tool',
  inject: ['workflowEngine', 'tools'],
  apply(wfCtx) {
    wfCtx.tools.register(createMitosisWorkflowTool(wfCtx));
  },
};

export const toolIsolationPlugin = {
  name: 'dsh-mitosis-tool-isolation',
  inject: ['tools'],
  apply(presetCtx, config = {}) {
    if (config?.singleSearchTool === 'grep' && typeof dshSearchTools?.applyGrepTool === 'function') {
      dshSearchTools.applyGrepTool(presetCtx, {
        maxMatches: dshSearchTools.GREP_MAX_MATCHES ?? 250,
        maxLineBytes: dshSearchTools.GREP_MAX_LINE_BYTES ?? 2000,
        maxMetaBytes: dshSearchTools.SEARCH_META_MAX_BYTES ?? 65536,
        rawOutputMaxBytes: dshSearchTools.RAW_OUTPUT_MAX_BYTES ?? 20000000,
        graceMs: dshSearchTools.SEARCH_GRACE_MS ?? 3000,
        stderrMaxBytes: dshSearchTools.SEARCH_STDERR_MAX_BYTES ?? 65536,
        timeoutMs: dshSearchTools.SEARCH_TIMEOUT_MS ?? 30000,
      });
    } else if (config?.singleSearchTool === 'glob' && typeof dshSearchTools?.applyGlobTool === 'function') {
      dshSearchTools.applyGlobTool(presetCtx, {
        sampleOverCapGlobResults: false,
        maxResults: dshSearchTools.GLOB_MAX_RESULTS ?? 100,
        maxMetaBytes: dshSearchTools.SEARCH_META_MAX_BYTES ?? 65536,
        rawOutputMaxBytes: dshSearchTools.RAW_OUTPUT_MAX_BYTES ?? 20000000,
        graceMs: dshSearchTools.SEARCH_GRACE_MS ?? 3000,
        stderrMaxBytes: dshSearchTools.SEARCH_STDERR_MAX_BYTES ?? 65536,
        timeoutMs: dshSearchTools.SEARCH_TIMEOUT_MS ?? 30000,
      });
    }
    if (Array.isArray(config?.denyScopedTools) && config.denyScopedTools.length > 0 && typeof presetCtx.tools?.guard === 'function') {
      const denied = new Set(config.denyScopedTools.map((t) => String(t).toLowerCase()));
      presetCtx.tools.guard((exec) => {
        const toolName = typeof exec?.name === 'string' ? exec.name.toLowerCase() : '';
        return denied.has(toolName) ? `BLOCKED: tool "${toolName}" is not permitted for this specialist.` : undefined;
      });
    }
  },
};
