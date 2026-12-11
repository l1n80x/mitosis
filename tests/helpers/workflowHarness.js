// SPDX-License-Identifier: CC-BY-SA-4.0
// Adapted from Trail of Bits' code-improver plugin (`tests/workflow-harness.js`, v1.0.3 @
// 149d7b21f4067765b82e67029730b42d228ef4b4, by Paweł Płatek —
// https://github.com/trailofbits/skills/tree/149d7b21f4067765b82e67029730b42d228ef4b4/plugins/code-improver).
// Mitosis generalized harness notice: extended from a single-workflow runner into an isolated
// `node:vm` deterministic runtime harness for any Claude Code dynamic workflow script, adding
// runtime traps for nondeterministic globals (`Date.now`, `Math.random`, argless `new Date()`,
// `Date()`, `Promise.race`), strict `agent()` option and recursive JSON Schema validation,
// `parallel()` / `pipeline()` async latency-jitter simulation, hard token-budget ceilings, and
// syntax-verified two-way non-vacuous mutation testing.

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const vm = require('node:vm');

const { parseWorkflowMeta, scanWorkflowSource } = require('../../scripts/validateWorkflows');

const ALLOWED_AGENT_OPTS = new Set([
  'label',
  'phase',
  'schema',
  'model',
  'effort',
  'isolation',
  'agentType',
  'disallowedTools',
  'bashCommandClamp',
]);

const PRIMITIVE_TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  if (Object.prototype.toString.call(value) !== '[object Object]') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
}

function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (const k of keysA) {
      if (!Object.prototype.hasOwnProperty.call(b, k) || !deepEqual(a[k], b[k])) return false;
    }
    return true;
  }
  return false;
}

function validateSchemaDefinition(schema, pathLabel = 'schema', seen = new Set()) {
  const errors = [];

  function visit(node, at, isRoot) {
    if (!isPlainObject(node)) {
      errors.push(`${at}: schema node must be a plain object`);
      return;
    }
    if (isRoot) {
      if (node.type !== 'object') {
        errors.push(`${at}: root agent() schema must have type === 'object'`);
      }
      if (!isPlainObject(node.properties)) {
        errors.push(`${at}: root agent() schema must define plain-object properties`);
      }
    }
    if (seen.has(node)) return;
    seen.add(node);

    if (node.type !== undefined) {
      const types = Array.isArray(node.type) ? node.type : [node.type];
      if (types.length === 0 || types.some((t) => !PRIMITIVE_TYPES.has(t))) {
        errors.push(`${at}.type: invalid JSON Schema type ${JSON.stringify(node.type)}`);
      }
    }

    if (node.required !== undefined) {
      if (!Array.isArray(node.required)) {
        errors.push(`${at}.required: must be an array`);
      } else {
        const allowsObject =
          node.type === 'object' || (Array.isArray(node.type) && node.type.includes('object'));
        if (!allowsObject) {
          errors.push(`${at}.required: schema defines required keys without type 'object'`);
        }
        if (!isPlainObject(node.properties)) {
          errors.push(`${at}.required: schema defines required keys without plain-object properties`);
        } else {
          const seenReq = new Set();
          for (const key of node.required) {
            if (typeof key !== 'string' || !key) {
              errors.push(`${at}.required: entries must be non-empty strings`);
              continue;
            }
            if (seenReq.has(key)) {
              errors.push(`${at}.required: duplicate required key '${key}'`);
            }
            seenReq.add(key);
            if (!Object.prototype.hasOwnProperty.call(node.properties, key)) {
              errors.push(`${at}.required: key '${key}' is missing from properties`);
            }
          }
        }
      }
    }

    if (node.enum !== undefined) {
      if (!Array.isArray(node.enum) || node.enum.length === 0) {
        errors.push(`${at}.enum: must be a non-empty array`);
      }
    }

    if (node.minItems !== undefined) {
      if (typeof node.minItems !== 'number' || !Number.isInteger(node.minItems) || node.minItems < 0) {
        errors.push(`${at}.minItems: must be a non-negative integer`);
      }
    }

    if (node.additionalProperties !== undefined) {
      if (typeof node.additionalProperties !== 'boolean' && !isPlainObject(node.additionalProperties)) {
        errors.push(`${at}.additionalProperties: must be boolean or plain schema object`);
      } else if (isPlainObject(node.additionalProperties)) {
        visit(node.additionalProperties, `${at}.additionalProperties`, false);
      }
    }

    if (node.properties !== undefined) {
      if (!isPlainObject(node.properties)) {
        errors.push(`${at}.properties: must be a plain object`);
      } else {
        for (const [propKey, propSchema] of Object.entries(node.properties)) {
          visit(propSchema, `${at}.properties.${propKey}`, false);
        }
      }
    }

    if (node.items !== undefined) {
      if (Array.isArray(node.items)) {
        node.items.forEach((sub, idx) => visit(sub, `${at}.items[${idx}]`, false));
      } else {
        visit(node.items, `${at}.items`, false);
      }
    }

    if (node.prefixItems !== undefined) {
      if (!Array.isArray(node.prefixItems)) {
        errors.push(`${at}.prefixItems: must be an array`);
      } else {
        node.prefixItems.forEach((sub, idx) => visit(sub, `${at}.prefixItems[${idx}]`, false));
      }
    }

    for (const comb of ['anyOf', 'oneOf', 'allOf']) {
      if (node[comb] !== undefined) {
        if (!Array.isArray(node[comb]) || node[comb].length === 0) {
          errors.push(`${at}.${comb}: must be a non-empty array`);
        } else {
          node[comb].forEach((sub, idx) => visit(sub, `${at}.${comb}[${idx}]`, false));
        }
      }
    }
  }

  visit(schema, pathLabel, true);
  return { ok: errors.length === 0, valid: errors.length === 0, errors };
}

function matchesSingleType(value, expectedType) {
  switch (expectedType) {
    case 'object':
      return isPlainObject(value);
    case 'array':
      return Array.isArray(value);
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
    default:
      return false;
  }
}

function validateAgainstSchema(value, schema, pathLabel = '$') {
  const errors = [];

  function checkNode(val, node, at) {
    if (!isPlainObject(node)) {
      errors.push(`${at}: invalid schema node`);
      return;
    }

    if (node.type !== undefined) {
      const allowedTypes = Array.isArray(node.type) ? node.type : [node.type];
      if (!allowedTypes.some((t) => matchesSingleType(val, t))) {
        errors.push(
          `${at}: expected type ${JSON.stringify(node.type)}, got ${val === null ? 'null' : Array.isArray(val) ? 'array' : typeof val}`
        );
        return;
      }
    }

    if (Object.prototype.hasOwnProperty.call(node, 'const')) {
      if (!deepEqual(val, node.const)) {
        errors.push(`${at}: expected const ${JSON.stringify(node.const)}, got ${JSON.stringify(val)}`);
      }
    }

    if (node.enum !== undefined) {
      if (!Array.isArray(node.enum) || !node.enum.some((candidate) => deepEqual(val, candidate))) {
        errors.push(`${at}: value ${JSON.stringify(val)} is not in enum ${JSON.stringify(node.enum)}`);
      }
    }

    if (Array.isArray(val)) {
      if (typeof node.minItems === 'number' && val.length < node.minItems) {
        errors.push(`${at}: array length ${val.length} is less than minItems ${node.minItems}`);
      }
      if (typeof node.maxItems === 'number' && val.length > node.maxItems) {
        errors.push(`${at}: array length ${val.length} exceeds maxItems ${node.maxItems}`);
      }
      if (Array.isArray(node.prefixItems)) {
        const limit = Math.min(val.length, node.prefixItems.length);
        for (let idx = 0; idx < limit; idx += 1) {
          checkNode(val[idx], node.prefixItems[idx], `${at}[${idx}]`);
        }
      }
      if (node.items !== undefined) {
        if (Array.isArray(node.items)) {
          const limit = Math.min(val.length, node.items.length);
          for (let idx = 0; idx < limit; idx += 1) {
            checkNode(val[idx], node.items[idx], `${at}[${idx}]`);
          }
        } else {
          const startIdx = Array.isArray(node.prefixItems) ? node.prefixItems.length : 0;
          for (let idx = startIdx; idx < val.length; idx += 1) {
            checkNode(val[idx], node.items, `${at}[${idx}]`);
          }
        }
      }
    }

    if (isPlainObject(val)) {
      if (Array.isArray(node.required)) {
        for (const reqKey of node.required) {
          if (!Object.prototype.hasOwnProperty.call(val, reqKey) || val[reqKey] === undefined) {
            errors.push(`${at}: missing required property '${reqKey}'`);
          }
        }
      }

      const props = isPlainObject(node.properties) ? node.properties : {};
      for (const [key, propVal] of Object.entries(val)) {
        if (propVal === undefined) {
          if (Object.prototype.hasOwnProperty.call(props, key)) {
            continue;
          }
        }
        if (Object.prototype.hasOwnProperty.call(props, key)) {
          checkNode(propVal, props[key], `${at}.${key}`);
        } else if (node.additionalProperties === false) {
          errors.push(`${at}: additional property '${key}' is not allowed`);
        } else if (isPlainObject(node.additionalProperties)) {
          checkNode(propVal, node.additionalProperties, `${at}.${key}`);
        }
      }
    }

    if (Array.isArray(node.allOf)) {
      node.allOf.forEach((sub, idx) => {
        const subRes = validateAgainstSchema(val, sub, `${at}.allOf[${idx}]`);
        if (!subRes.ok) errors.push(...subRes.errors);
      });
    }

    if (Array.isArray(node.anyOf)) {
      const passed = node.anyOf.some((sub) => validateAgainstSchema(val, sub, at).ok);
      if (!passed) {
        errors.push(`${at}: value did not match any subschema in anyOf`);
      }
    }

    if (Array.isArray(node.oneOf)) {
      const matchCount = node.oneOf.filter((sub) => validateAgainstSchema(val, sub, at).ok).length;
      if (matchCount !== 1) {
        errors.push(`${at}: expected value to match exactly 1 subschema in oneOf, matched ${matchCount}`);
      }
    }
  }

  checkNode(value, schema, pathLabel);
  return { ok: errors.length === 0, valid: errors.length === 0, errors };
}

function createDeterministicContext() {
  const context = vm.createContext(Object.create(null));
  vm.runInContext(
    `'use strict';
    (() => {
      const RealDate = Date;
      function DeterministicDate(...ctorArgs) {
        if (!new.target) {
          throw new Error('Date() without new is disabled in the deterministic Workflow runtime');
        }
        if (ctorArgs.length === 0) {
          throw new Error('new Date() without arguments is disabled in the deterministic Workflow runtime');
        }
        return new RealDate(...ctorArgs);
      }
      DeterministicDate.prototype = RealDate.prototype;
      DeterministicDate.UTC = RealDate.UTC.bind(RealDate);
      DeterministicDate.parse = RealDate.parse.bind(RealDate);
      DeterministicDate.now = function now() {
        throw new Error('Date.now() is disabled in the deterministic Workflow runtime');
      };
      Object.freeze(DeterministicDate);
      globalThis.Date = DeterministicDate;

      Math.random = function random() {
        throw new Error('Math.random() is disabled in the deterministic Workflow runtime');
      };
      Object.freeze(Math);

      Promise.race = function race() {
        throw new Error('Promise.race() is disabled in the deterministic Workflow runtime');
      };

      for (const forbidden of [
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'setImmediate',
        'clearImmediate',
        'fetch',
        'process',
        'require',
        'performance',
        'crypto',
      ]) {
        try {
          delete globalThis[forbidden];
        } catch {}
      }
    })();`,
    context
  );
  return context;
}

function transformWorkflowBody(rawSource, filename, checkFileStem = true) {
  const scanned = scanWorkflowSource(rawSource);
  const metaRes = parseWorkflowMeta(rawSource, { filename: checkFileStem ? filename : undefined, _scanned: scanned });
  if (metaRes.exportOffset === -1) {
    const reason = metaRes.errors[0] ? metaRes.errors[0].message : "missing leading 'export const meta'";
    throw new SyntaxError(`${filename}: ${reason}`);
  }
  const chars = rawSource.split('');
  if (chars.length > 0 && rawSource.charCodeAt(0) === 0xfeff) {
    chars[0] = ' ';
  }
  for (let k = 0; k < scanned.shebangEnd; k += 1) {
    if (chars[k] !== '\n' && chars[k] !== '\r') chars[k] = ' ';
  }
  for (let k = 0; k < 6; k += 1) {
    const idx = metaRes.exportOffset + k;
    if (idx < chars.length && chars[idx] !== '\n' && chars[idx] !== '\r') {
      chars[idx] = ' ';
    }
  }
  return {
    transformed: chars.join(''),
    meta: metaRes.meta,
    metaErrors: metaRes.errors,
    scanned,
  };
}

function extractFunctionFromSource(rawSource, fnName, filename = '<workflow>') {
  const scanned = scanWorkflowSource(rawSource);
  const { codeOnly } = scanned;

  const ctx = createDeterministicContext();
  const topDeclRe = /(?<![.\w$])function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/g;
  let foundTarget = false;
  let match;
  let depth = 0;
  let scanPos = 0;

  while ((match = topDeclRe.exec(codeOnly)) !== null) {
    while (scanPos < match.index) {
      if (codeOnly[scanPos] === '{') depth += 1;
      else if (codeOnly[scanPos] === '}') depth = Math.max(0, depth - 1);
      scanPos += 1;
    }
    if (depth !== 0) continue;

    const declName = match[1];
    const start = match.index;
    const openParen = codeOnly.indexOf('(', start);
    let pDepth = 0;
    let bodyOpen = -1;
    for (let i = openParen; i < codeOnly.length; i += 1) {
      if (codeOnly[i] === '(') pDepth += 1;
      else if (codeOnly[i] === ')') {
        pDepth -= 1;
        if (pDepth === 0) {
          bodyOpen = codeOnly.indexOf('{', i + 1);
          break;
        }
      }
    }
    if (bodyOpen === -1) continue;

    let bDepth = 0;
    let bodyClose = -1;
    for (let i = bodyOpen; i < codeOnly.length; i += 1) {
      if (codeOnly[i] === '{') bDepth += 1;
      else if (codeOnly[i] === '}') {
        bDepth -= 1;
        if (bDepth === 0) {
          bodyClose = i;
          break;
        }
      }
    }
    if (bodyClose === -1) continue;

    const snippet = rawSource.slice(start, bodyClose + 1);
    vm.runInContext(snippet, ctx, { filename });
    if (declName === fnName) foundTarget = true;

    scanPos = bodyClose + 1;
    topDeclRe.lastIndex = bodyClose + 1;
  }

  if (foundTarget) {
    return vm.runInContext(fnName, ctx, { filename });
  }

  throw new Error(`Function '${fnName}' not found as a top-level function declaration in ${filename}`);
}

const LOAD_WORKFLOW_CACHE = new Map();

function loadWorkflow(target, options = {}) {
  let source;
  let filename;
  let checkFileStem = false;

  if (typeof target === 'string' && !target.includes('\n') && fs.existsSync(target)) {
    filename = path.resolve(target);
    source = fs.readFileSync(filename, 'utf8');
    checkFileStem = true;
  } else if (typeof target === 'string') {
    source = target;
    filename = options.filename || '<workflow>';
    checkFileStem = Boolean(options.filename);
  } else if (target && typeof target === 'object') {
    if (typeof target.source === 'string') {
      source = target.source;
      filename = target.filename ? path.resolve(target.filename) : options.filename || '<workflow>';
      checkFileStem = Boolean(target.filename || options.filename);
    } else if (typeof target.filePath === 'string') {
      filename = path.resolve(target.filePath);
      source = fs.readFileSync(filename, 'utf8');
      checkFileStem = true;
    } else {
      throw new TypeError('loadWorkflow expected a file path, workflow source string, or { filePath | source }');
    }
  } else {
    throw new TypeError('loadWorkflow expected a file path, workflow source string, or { filePath | source }');
  }

  const allowInvalid = options.allowInvalidMeta === true;
  const cacheKey = `${filename}\0${checkFileStem ? 1 : 0}\0${allowInvalid ? 1 : 0}\0${source}`;
  if (LOAD_WORKFLOW_CACHE.has(cacheKey)) {
    return LOAD_WORKFLOW_CACHE.get(cacheKey);
  }

  const { transformed, meta, metaErrors } = transformWorkflowBody(source, filename, checkFileStem);
  if (metaErrors.length > 0 && !allowInvalid) {
    const first = metaErrors[0];
    throw new Error(`${filename}:${first.line}:${first.col}: ${first.message}`);
  }

  const wrapperSource =
    '(async function(args,log,phase,agent,parallel,pipeline,budget,workflow){\n' + transformed + '\n})';
  const script = new vm.Script(wrapperSource, { filename, lineOffset: -1 });

  const compiled = {
    filename,
    source,
    meta,
    metaErrors,
    compileContext() {
      const context = createDeterministicContext();
      const fn = script.runInContext(context);
      return { context, fn };
    },
    extractFunction(fnName) {
      return extractFunctionFromSource(source, fnName, filename);
    },
  };
  if (LOAD_WORKFLOW_CACHE.size >= 128) {
    const firstKey = LOAD_WORKFLOW_CACHE.keys().next().value;
    LOAD_WORKFLOW_CACHE.delete(firstKey);
  }
  LOAD_WORKFLOW_CACHE.set(cacheKey, compiled);
  return compiled;
}

function buildBudgetController(budgetOpt) {
  if (
    budgetOpt &&
    typeof budgetOpt === 'object' &&
    typeof budgetOpt.spent === 'function' &&
    typeof budgetOpt.remaining === 'function'
  ) {
    const customTotal = budgetOpt.total === undefined ? null : budgetOpt.total;
    return {
      api: {
        total: customTotal,
        spent: () => budgetOpt.spent(),
        remaining: () => budgetOpt.remaining(),
      },
      charge() {},
    };
  }

  const cfg = budgetOpt && typeof budgetOpt === 'object' ? budgetOpt : {};
  const total = cfg.total === undefined ? null : cfg.total;
  let spentTokens = typeof cfg.initialSpent === 'number'
    ? cfg.initialSpent
    : typeof cfg.spent === 'number'
      ? cfg.spent
      : 0;
  const tokensPerCall = cfg.tokensPerCall === undefined ? 0 : cfg.tokensPerCall;

  const api = {
    total,
    spent: () => spentTokens,
    remaining: () => (total === null ? Infinity : Math.max(0, total - spentTokens)),
  };

  return {
    api,
    charge(callIndex, prompt, opts) {
      const delta =
        typeof tokensPerCall === 'function'
          ? Number(tokensPerCall(callIndex, prompt, opts)) || 0
          : Number(tokensPerCall) || 0;
      spentTokens += delta;
    },
  };
}

function validateAgentOptions(opts) {
  if (opts === undefined) return {};
  if (!isPlainObject(opts)) {
    throw new TypeError('agent() second argument (options) must be a plain object');
  }
  for (const key of Object.keys(opts)) {
    if (!ALLOWED_AGENT_OPTS.has(key)) {
      throw new Error(
        `Unsupported option '${key}' in agent() options (allowed: ${[...ALLOWED_AGENT_OPTS].join(', ')})`
      );
    }
  }
  if (opts.label !== undefined && typeof opts.label !== 'string') {
    throw new TypeError('agent() options.label must be a string');
  }
  if (opts.phase !== undefined && typeof opts.phase !== 'string') {
    throw new TypeError('agent() options.phase must be a string');
  }
  if (opts.agentType !== undefined && typeof opts.agentType !== 'string') {
    throw new TypeError('agent() options.agentType must be a string');
  }
  if (opts.disallowedTools !== undefined) {
    if (
      !Array.isArray(opts.disallowedTools) ||
      opts.disallowedTools.some((tool) => typeof tool !== 'string' || !tool)
    ) {
      throw new TypeError('agent() options.disallowedTools must be an array of non-empty strings');
    }
  }
  if (opts.schema !== undefined) {
    const schemaDefCheck = validateSchemaDefinition(opts.schema, `agent(${opts.label || '?'}).schema`);
    if (!schemaDefCheck.ok) {
      throw new Error(`Invalid agent() schema definition: ${schemaDefCheck.errors.join('; ')}`);
    }
  }
  return opts;
}

async function runWorkflow(workflowTarget, runOptions = {}) {
  const loaded =
    workflowTarget && typeof workflowTarget === 'object' && typeof workflowTarget.compileContext === 'function'
      ? workflowTarget
      : loadWorkflow(workflowTarget, {
          filename: runOptions.filename,
          allowInvalidMeta: runOptions.allowInvalidMeta,
        });

  const {
    args = {},
    agent: agentMock,
    workflow: nestedWorkflowMock,
    budget: budgetConfig,
    latencyMs,
    concurrency = 16,
  } = runOptions;

  if (typeof agentMock !== 'function') {
    throw new TypeError('runWorkflow requires an async/sync `agent(prompt, opts, callIndex)` mock function');
  }

  const budgetCtrl = buildBudgetController(budgetConfig);
  const calls = [];
  const logs = [];
  const phases = [];
  let currentPhase = null;

  const phaseFn = (title) => {
    const strTitle = String(title);
    currentPhase = strTitle;
    phases.push(strTitle);
  };

  const logFn = (...parts) => {
    logs.push(parts.map((p) => String(p)).join(' '));
  };

  const agentFn = async (prompt, rawOpts) => {
    if (typeof prompt !== 'string') {
      throw new TypeError(`agent() prompt must be a string, got ${typeof prompt}`);
    }
    const opts = validateAgentOptions(rawOpts);

    if (budgetCtrl.api.total !== null && budgetCtrl.api.spent() >= budgetCtrl.api.total) {
      throw new Error(
        `Workflow token budget exhausted before agent(${opts.label || '?'}) dispatch: spent ${budgetCtrl.api.spent()} >= total ${budgetCtrl.api.total}`
      );
    }

    const callIndex = calls.length;
    const callRecord = {
      callIndex,
      label: opts.label ?? null,
      phase: opts.phase ?? currentPhase,
      explicitPhase: opts.phase ?? null,
      agentType: opts.agentType ?? undefined,
      disallowedTools: opts.disallowedTools ? [...opts.disallowedTools] : undefined,
      effort: opts.effort ?? undefined,
      model: opts.model ?? undefined,
      isolation: opts.isolation ?? undefined,
      hasSchema: opts.schema !== undefined,
      prompt,
    };
    calls.push(callRecord);

    const waitMs =
      typeof latencyMs === 'function'
        ? Number(latencyMs(callIndex, prompt, opts)) || 0
        : typeof latencyMs === 'number'
          ? latencyMs
          : 0;

    if (waitMs > 0) {
      await delay(waitMs);
    } else {
      await Promise.resolve();
    }

    const mockResult = await agentMock(prompt, opts, callIndex);
    budgetCtrl.charge(callIndex, prompt, opts);

    if (mockResult && typeof mockResult === 'object' && typeof mockResult.__throw === 'string') {
      throw new Error(mockResult.__throw);
    }

    if (opts.schema !== undefined && mockResult !== null) {
      const check = validateAgainstSchema(mockResult, opts.schema, `agent(${opts.label || callIndex})`);
      if (!check.ok) {
        throw new Error(
          `Mock return value for agent(${opts.label || callIndex}) violated schema: ${check.errors.join('; ')}`
        );
      }
    }

    return mockResult;
  };

  const runWithConcurrency = async (items, worker) => {
    const total = items.length;
    if (total === 0) return [];
    const results = new Array(total);
    let nextIdx = 0;
    const slotCount = Math.max(1, Math.min(concurrency, total));
    const runners = Array.from({ length: slotCount }, async () => {
      while (nextIdx < total) {
        const myIdx = nextIdx;
        nextIdx += 1;
        results[myIdx] = await worker(items[myIdx], myIdx);
      }
    });
    await Promise.all(runners);
    return results;
  };

  const parallelFn = async (thunks) => {
    if (!Array.isArray(thunks)) {
      throw new TypeError('parallel() expects an array of thunk functions');
    }
    for (let idx = 0; idx < thunks.length; idx += 1) {
      if (typeof thunks[idx] !== 'function') {
        throw new TypeError(`parallel() entry at index ${idx} is not a function`);
      }
    }
    return runWithConcurrency(thunks, async (thunk) => {
      try {
        return await thunk();
      } catch {
        return null;
      }
    });
  };

  const pipelineFn = async (items, ...stages) => {
    if (!Array.isArray(items)) {
      throw new TypeError('pipeline() expects an array of items as its first argument');
    }
    if (stages.length === 0 || stages.some((stage) => typeof stage !== 'function')) {
      throw new TypeError('pipeline() expects one or more stage functions');
    }
    return runWithConcurrency(items, async (initialItem, itemIndex) => {
      let current = initialItem;
      for (const stage of stages) {
        try {
          current = await stage(current, itemIndex);
        } catch {
          return null;
        }
      }
      return current;
    });
  };

  const workflowFn = async (workflowName, childArgs) => {
    if (typeof nestedWorkflowMock === 'function') {
      return nestedWorkflowMock(workflowName, childArgs);
    }
    throw new Error(`Nested workflow('${workflowName}') called without a workflow mock handler`);
  };

  const { fn } = loaded.compileContext();
  const result = await fn(
    args,
    logFn,
    phaseFn,
    agentFn,
    parallelFn,
    pipelineFn,
    budgetCtrl.api,
    workflowFn
  );

  return {
    result,
    meta: loaded.meta,
    calls,
    logs,
    phases,
    budget: budgetCtrl.api,
  };
}

async function runTwoWayMutations({ source, filename = '<workflow>', scenarios, mutations }) {
  if (typeof source !== 'string' || !source.length) {
    throw new TypeError('runTwoWayMutations requires non-empty `source` string');
  }
  const scenarioEntries = Array.isArray(scenarios)
    ? scenarios.map((s) => [s.name, s.run])
    : Object.entries(scenarios || {});
  if (scenarioEntries.length === 0) {
    throw new Error('runTwoWayMutations requires at least one scenario');
  }
  if (!Array.isArray(mutations) || mutations.length === 0) {
    throw new Error('runTwoWayMutations requires at least one mutation');
  }

  const failures = [];
  let assertionCount = 0;

  // Direction 1: unmodified source must pass every scenario with >0 assertions.
  for (const [scenarioName, scenarioFn] of scenarioEntries) {
    let pairs;
    try {
      pairs = await scenarioFn(source);
    } catch (err) {
      failures.push(`baseline scenario "${scenarioName}" threw: ${err && err.message ? err.message : String(err)}`);
      continue;
    }
    if (!Array.isArray(pairs) || pairs.length === 0) {
      failures.push(`baseline scenario "${scenarioName}" returned zero assertions`);
      continue;
    }
    for (const [cond, message] of pairs) {
      if (cond) assertionCount += 1;
      else failures.push(`baseline scenario "${scenarioName}": ${message}`);
    }
  }

  // Direction 2: every mutation must be non-vacuous, syntactically valid JS, and caught by >=1 scenario.
  let caughtCount = 0;
  const caughtBy = {};

  for (const entry of mutations) {
    const label = Array.isArray(entry) ? entry[0] : entry.label;
    const mutate = Array.isArray(entry) ? entry[1] : entry.mutate;
    const mutated = mutate(source);

    if (typeof mutated !== 'string' || mutated === source) {
      failures.push(`mutation "${label}" is vacuous (mutated source === original source)`);
      continue;
    }

    try {
      loadWorkflow(mutated, { filename, allowInvalidMeta: true });
    } catch (syntaxErr) {
      failures.push(
        `mutation "${label}" produced invalid JavaScript syntax rather than a behavioral mutation: ${syntaxErr.message}`
      );
      continue;
    }

    let killer = null;
    for (const [scenarioName, scenarioFn] of scenarioEntries) {
      try {
        const pairs = await scenarioFn(mutated);
        if (!Array.isArray(pairs) || pairs.some(([cond]) => !cond)) {
          killer = scenarioName;
          break;
        }
      } catch {
        killer = scenarioName;
        break;
      }
    }

    if (killer) {
      caughtCount += 1;
      caughtBy[label] = killer;
    } else {
      failures.push(`mutation "${label}" survived all ${scenarioEntries.length} scenarios`);
    }
  }

  return {
    ok: failures.length === 0 && assertionCount > 0 && caughtCount === mutations.length,
    scenarioCount: scenarioEntries.length,
    assertionCount,
    mutationCount: mutations.length,
    caughtCount,
    caughtBy,
    failures,
  };
}

module.exports = {
  loadWorkflow,
  runWorkflow,
  validateAgainstSchema,
  validateSchemaDefinition,
  runTwoWayMutations,
};
