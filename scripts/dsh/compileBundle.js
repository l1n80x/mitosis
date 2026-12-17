// SPDX-License-Identifier: MIT
// Copyright (c) 2026 l1n80x
// DeepSeek Harness (dsh) bundle compiler: specialist preset synthesis, YAML patch
// emission via scripts/lib/frontmatter.js, isolated skill-tree materialization,
// PTC workflow adaptation compatible with hooks/workflowEnvelope.js, and stale
// bridge/subplugin artifact cleanup.

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { splitFrontmatterDocument, dumpYaml, dumpYamlNode } = require('../lib/frontmatter');
const {
  ROLE_IDENTITY_SKILLS,
  extractExportedMeta,
  buildWorkflowToolSummary,
} = require('../surfaceCatalog');
const {
  PRESET_HEADER_PREFIX,
  DISALLOW_HEADER_PREFIX,
  THREAD_HEADER_PREFIX,
  IO_HEADER_PREFIX,
  HEADER_SUFFIX,
  isValidPresetToken,
} = require('../../hooks/workflowEnvelope');

const RETIRED_BUNDLE_ARTIFACTS = Object.freeze([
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
]);

function toPosix(p) {
  return String(p).replace(/\\/g, '/');
}

function extractMarkdownDocument(markdown, fileLabel) {
  const { frontmatter, body } = splitFrontmatterDocument(markdown, fileLabel);
  return { frontmatter, body };
}

function discoverMitosisSkills(mitosisRoot) {
  const skillsSrcDir = path.resolve(mitosisRoot, 'skills');
  const discovered = [];
  for (const entry of fs.readdirSync(skillsSrcDir).sort()) {
    const srcPath = path.join(skillsSrcDir, entry);
    const skillFile = path.join(srcPath, 'SKILL.md');
    if (!fs.statSync(srcPath).isDirectory() || !fs.existsSync(skillFile)) continue;
    const { frontmatter } = extractMarkdownDocument(fs.readFileSync(skillFile, 'utf8'), skillFile);
    if (!frontmatter.name || !frontmatter.description) {
      throw new Error(`Invalid skill frontmatter in ${skillFile}`);
    }
    discovered.push(entry);
  }
  return discovered;
}

// Only method skills a worker loads during execution belong here — never the
// dispatcher skills that spawn the worker (code-review, code-improver, audit-map,
// spec-audit, patch-validation). Deep reference links (../skills/<sk>/...) resolve
// to absolute paths in the persona text and are read directly with `read`.
function rewriteMarkdownForDshNames(text, skillSet, agentSet) {
  return String(text).replace(/(\/?)mitosis:([a-z0-9-]+)/g, (full, slash, token) => {
    if (skillSet.has(token)) {
      return `${slash}${token}`;
    }
    if (!slash && agentSet.has(token)) {
      return `mitosis-${token}`;
    }
    return full;
  });
}

// Agent frontmatter `skills: [mitosis:<skill>]` (Claude Code preloads these at
// launch). The DSH runtime injects the same skills when the specialist starts.
function parseHeldSkills(held, skillSet, fileLabel) {
  return (Array.isArray(held) ? held : []).map((entry) => {
    const m = /^mitosis:([a-z0-9-]+)$/.exec(String(entry));
    if (!m || !skillSet.has(m[1])) throw new Error(`Unknown held skill "${entry}" in ${fileLabel}`);
    return m[1];
  });
}

function deriveSpecialistSkills(shortName, rawAgentBody, availableSkillSet) {
  const matched = new Set();
  for (const s of ROLE_IDENTITY_SKILLS[shortName] || []) {
    if (availableSkillSet.has(s)) matched.add(s);
  }
  for (const m of String(rawAgentBody || '').matchAll(/\.\.\/skills\/([a-z0-9-]+)\/SKILL\.md/g)) {
    if (availableSkillSet.has(m[1])) matched.add(m[1]);
  }
  return [...matched].sort();
}

function buildSpecialistPresets(mitosisRoot, bundleDir, shouldMountSkillProvider = true) {
  const agentsDir = path.join(mitosisRoot, 'agents');
  const allSkillNames = discoverMitosisSkills(mitosisRoot);
  const availableSkillSet = new Set(allSkillNames);
  const agentFiles = fs.readdirSync(agentsDir).filter((f) => f.endsWith('.md')).sort();
  const agentNameSet = new Set(agentFiles.map((f) => f.replace(/\.md$/, '')));
  const specialistSpecs = [];
  const roleBriefMap = Object.create(null);
  const rolePresetMap = Object.create(null);
  const posixRoot = toPosix(mitosisRoot);
  const dshSkillsPosix = toPosix(path.join(bundleDir, 'dsh-skills'));
  const agentSkillsPosixRoot = toPosix(path.join(bundleDir, 'agent-skills'));

  for (const file of agentFiles) {
    const fullPath = path.join(agentsDir, file);
    const { frontmatter, body } = extractMarkdownDocument(fs.readFileSync(fullPath, 'utf8'), fullPath);
    const shortName = String(frontmatter.name || '').trim();
    if (!shortName) throw new Error(`Missing agent name in ${fullPath}`);
    const presetId = `mitosis-${shortName}`;
    if (!isValidPresetToken(presetId)) {
      throw new Error(`Invalid specialist preset identifier "${presetId}" in ${fullPath}`);
    }
    const tools = new Set(Array.isArray(frontmatter.tools) ? frontmatter.tools.map(String) : []);
    const rawDescription = String(frontmatter.description || '').trim();
    const description = rewriteMarkdownForDshNames(rawDescription, availableSkillSet, agentNameSet);
    const matchedSkills = shouldMountSkillProvider
      ? deriveSpecialistSkills(shortName, body, availableSkillSet)
      : [];

    const skillBasePosix = shouldMountSkillProvider ? dshSkillsPosix : `${posixRoot}/skills`;
    const resolvedBody = rewriteMarkdownForDshNames(
      body
        .replace(/\[([^\]]+)\]\(\.\.\/skills\/([a-z0-9-]+)\/SKILL\.md\)/g, (_m, label, sk) =>
          shouldMountSkillProvider && availableSkillSet.has(sk)
            ? `${label} (load via \`skill\` tool: \`${sk}\`)`
            : `[${label}](${skillBasePosix}/${sk}/SKILL.md)`,
        )
        .replaceAll('${CLAUDE_PLUGIN_ROOT}/skills/', `${skillBasePosix}/`)
        .replaceAll('${CLAUDE_PLUGIN_ROOT}', posixRoot)
        .replaceAll('../skills/', `${skillBasePosix}/`),
      availableSkillSet,
      agentNameSet,
    );

    const personaPrefix = [
      `You are the Mitosis specialist subagent "${presetId}".`,
      `Role summary: ${description}`,
      '',
      resolvedBody,
    ].join('\n');

    const singleLineBrief = description.replace(/\s+/g, ' ').trim();
    for (const key of [`mitosis:${shortName}`, shortName, presetId]) {
      roleBriefMap[key] = singleLineBrief;
      rolePresetMap[key] = presetId;
    }

    specialistSpecs.push({
      shortName,
      presetId,
      description,
      matchedSkills,
      heldSkills: parseHeldSkills(frontmatter.skills, availableSkillSet, fullPath),
      isolateSkills: true,
      skillDirPosix: matchedSkills.length > 0 ? `${agentSkillsPosixRoot}/${shortName}` : null,
      allowRead: tools.has('Read'),
      allowWrite: tools.has('Write'),
      allowEdit: tools.has('Edit'),
      allowGrep: tools.has('Grep'),
      allowGlob: tools.has('Glob'),
      allowBash: tools.has('Bash'),
      allowWebSearch: tools.has('WebSearch'),
      allowWebFetch: tools.has('WebFetch'),
      allowSkill: tools.has('Skill') || matchedSkills.length > 0,
      personaPrefix,
    });
  }

  const workflowInternalSpecs = [
    {
      shortName: 'wf-ro',
      presetId: 'mitosis-wf-ro',
      displayName: 'Mitosis · workflow (inspect)',
      description: 'Confined workflow step preset with Read, Grep, Glob, and Skill only (no Bash/Write/Edit/delegation/globals).',
      order: 200,
      allowRead: true,
      allowWrite: false,
      allowEdit: false,
      allowGrep: true,
      allowGlob: true,
      allowBash: false,
      allowWebSearch: false,
      allowWebFetch: false,
      allowSkill: shouldMountSkillProvider,
      skillDirPosix: shouldMountSkillProvider ? dshSkillsPosix : null,
      personaPrefix:
        'You are a confined Mitosis workflow step worker (inspect-only: Read, Grep, Glob, Skill). Follow the step prompt strictly and return the requested output.',
    },
    {
      shortName: 'wf-write',
      presetId: 'mitosis-wf-write',
      displayName: 'Mitosis · workflow (artifact-write)',
      description: 'Confined workflow step preset with Read, Grep, Glob, Write, and Skill only (no Bash/Edit/delegation/globals).',
      order: 201,
      allowRead: true,
      allowWrite: true,
      allowEdit: false,
      allowGrep: true,
      allowGlob: true,
      allowBash: false,
      allowWebSearch: false,
      allowWebFetch: false,
      allowSkill: shouldMountSkillProvider,
      skillDirPosix: shouldMountSkillProvider ? dshSkillsPosix : null,
      personaPrefix:
        'You are a confined Mitosis workflow step worker (artifact-write: Read, Grep, Glob, Write, Skill). Follow the step prompt strictly and write only the authorized artifact.',
    },
    {
      shortName: 'wf-exec',
      presetId: 'mitosis-wf-exec',
      displayName: 'Mitosis · workflow (inspect+bash)',
      description: 'Confined workflow step preset with Read, Grep, Glob, Bash, and Skill only (no Write/Edit/delegation/globals).',
      order: 202,
      allowRead: true,
      allowWrite: false,
      allowEdit: false,
      allowGrep: true,
      allowGlob: true,
      allowBash: true,
      allowWebSearch: false,
      allowWebFetch: false,
      allowSkill: shouldMountSkillProvider,
      skillDirPosix: shouldMountSkillProvider ? dshSkillsPosix : null,
      personaPrefix:
        'You are a confined Mitosis workflow step worker (inspect+bash: Read, Grep, Glob, Bash, Skill). Do not modify tracked project files.',
    },
    {
      shortName: 'wf-worker',
      presetId: 'mitosis-wf-worker',
      displayName: 'Mitosis · workflow (worker)',
      description: 'Confined workflow step preset with Read, Grep, Glob, Write, Edit, Bash, and Skill (no delegation/ask-user/globals).',
      order: 203,
      allowRead: true,
      allowWrite: true,
      allowEdit: true,
      allowGrep: true,
      allowGlob: true,
      allowBash: true,
      allowWebSearch: false,
      allowWebFetch: false,
      allowSkill: shouldMountSkillProvider,
      skillDirPosix: shouldMountSkillProvider ? dshSkillsPosix : null,
      personaPrefix:
        'You are a confined Mitosis workflow step worker. Execute the assigned workflow step strictly within its stated scope.',
    },
  ];

  const buildPresetEntry = (spec, defaultOrder) => {
    const plugins = [
      {
        id: 'persona',
        name: '@deepseek-ai/dsh-persona',
        config: {
          prefix: spec.personaPrefix,
        },
      },
      {
        id: 'agent-instructions',
        name: '@deepseek-ai/dsh-agent-instructions',
        config: {
          maxBytes: 65536,
        },
      },
      {
        id: 'time-context',
        name: '@deepseek-ai/dsh-time-context',
      },
    ];

    if (spec.allowSkill) {
      if (spec.isolateSkills && spec.skillDirPosix) {
        plugins.push({
          id: 'skill-realm',
          name: 'cordis:group',
          group: true,
          isolate: {
            skills: true,
          },
          config: [
            {
              id: 'skills',
              name: '@deepseek-ai/dsh-skill',
            },
            {
              id: 'mitosis-skills',
              name: '@deepseek-ai/dsh-skill-filesystem',
              config: {
                providerName: 'mitosis',
                includeDefaultRoots: false,
                watch: false,
                bundledSkillDir: spec.skillDirPosix,
              },
            },
            {
              id: 'tool-skill',
              name: '@deepseek-ai/dsh-tool-skill',
            },
          ],
        });
      } else {
        plugins.push({
          id: 'tool-skill',
          name: '@deepseek-ai/dsh-tool-skill',
        });
      }
    }

    plugins.push({
      id: 'tool-fs',
      name: '@deepseek-ai/dsh-tool-fs',
      config: {
        read: spec.allowRead,
        readImage: spec.allowRead,
        write: spec.allowWrite,
        edit: spec.allowEdit,
        applyPatch: false,
      },
    });

    if (spec.allowGrep || spec.allowGlob) {
      plugins.push({
        id: 'tool-fs-search',
        name: '@deepseek-ai/dsh-tool-fs-search',
        config: {
          sampleOverCapGlobResults: false,
        },
      });
    }
    if (spec.allowBash) {
      plugins.push(
        {
          id: 'tool-bash',
          name: '@deepseek-ai/dsh-tool-bash',
          disabled: { __jsExpr: "process.platform === 'win32'" },
        },
        {
          id: 'tool-pwsh',
          name: '@deepseek-ai/dsh-tool-pwsh',
          disabled: { __jsExpr: "process.platform !== 'win32'" },
        },
      );
    }
    if (spec.allowWebSearch || spec.allowWebFetch) {
      plugins.push({
        id: 'tool-web',
        name: '@deepseek-ai/dsh-tool-web',
        config: {
          search: spec.allowWebSearch,
          fetch: spec.allowWebFetch,
          searchTimeoutMs: 60000,
        },
      });
    }

    plugins.push({
      id: 'compaction',
      name: 'cordis:group',
      group: true,
      isolate: {
        compaction: true,
        toolResultPruner: true,
      },
      config: [
        {
          id: 'compaction-basic',
          name: '@deepseek-ai/dsh-compaction-basic',
        },
        {
          id: 'tool-result-pruner',
          name: '@deepseek-ai/dsh-compaction-tool-result-pruner',
          config: {
            thresholdChars: 8192,
            headChars: 4096,
            tailChars: 1024,
          },
        },
      ],
    });

    return {
      id: `preset-${spec.presetId}`,
      name: '@deepseek-ai/dsh-agent-preset',
      config: {
        id: spec.presetId,
        name: spec.displayName || `Mitosis · ${spec.shortName}`,
        description: spec.description,
        order: spec.order ?? defaultOrder,
        plugins,
      },
    };
  };

  const entries = [
    ...specialistSpecs.map((spec, idx) => buildPresetEntry(spec, 100 + idx)),
    ...workflowInternalSpecs.map((spec, idx) => buildPresetEntry(spec, 200 + idx)),
  ];
  const computeAllowedDshToolNames = (spec) => {
    const names = [];
    if (spec.allowRead) names.push('read', 'read_image');
    if (spec.allowWrite) names.push('write');
    if (spec.allowEdit) names.push('edit');
    if (spec.allowGrep) names.push('grep');
    if (spec.allowGlob) names.push('glob');
    if (spec.allowBash) names.push('bash', 'pwsh');
    if (spec.allowWebSearch) names.push('web_search');
    if (spec.allowWebFetch) names.push('web_fetch');
    if (spec.allowSkill) names.push('skill');
    return names;
  };
  const presetAllowedToolsMap = {};
  for (const spec of [...specialistSpecs, ...workflowInternalSpecs]) {
    presetAllowedToolsMap[spec.presetId] = computeAllowedDshToolNames(spec);
  }
  const allPresetIds = Object.keys(presetAllowedToolsMap);

  return {
    specialistSpecs,
    workflowInternalSpecs,
    allPresetIds,
    presetAllowedToolsMap,
    entries,
    roleBriefMap,
    rolePresetMap,
  };
}

function materializeDshSkillTrees(mitosisRoot, bundleDir, allSkillNames, specialistSpecs) {
  const skillsSrcRoot = path.join(mitosisRoot, 'skills');
  const dshSkillsDir = path.join(bundleDir, 'dsh-skills');
  const agentSkillsRoot = path.join(bundleDir, 'agent-skills');
  const skillSet = new Set(allSkillNames);
  const agentSet = new Set(specialistSpecs.map((s) => s.shortName));
  const linkKind = process.platform === 'win32' ? 'junction' : 'dir';

  fs.rmSync(dshSkillsDir, { recursive: true, force: true });
  fs.mkdirSync(dshSkillsDir, { recursive: true });

  for (const skillName of allSkillNames) {
    const srcDir = path.join(skillsSrcRoot, skillName);
    const dstDir = path.join(dshSkillsDir, skillName);
    fs.mkdirSync(dstDir, { recursive: true });
    const rawSkillMd = fs.readFileSync(path.join(srcDir, 'SKILL.md'), 'utf8');
    fs.writeFileSync(
      path.join(dstDir, 'SKILL.md'),
      rewriteMarkdownForDshNames(rawSkillMd, skillSet, agentSet),
      'utf8',
    );
    for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
      if (entry.name === 'SKILL.md') continue;
      const targetPath = path.join(srcDir, entry.name);
      const linkPath = path.join(dstDir, entry.name);
      if (entry.isDirectory()) {
        fs.symlinkSync(targetPath, linkPath, linkKind);
      } else {
        fs.symlinkSync(targetPath, linkPath, 'file');
      }
    }
  }

  fs.rmSync(agentSkillsRoot, { recursive: true, force: true });
  fs.mkdirSync(agentSkillsRoot, { recursive: true });
  for (const spec of specialistSpecs) {
    const agentDir = path.join(agentSkillsRoot, spec.shortName);
    fs.mkdirSync(agentDir, { recursive: true });
    for (const skillName of spec.matchedSkills || []) {
      const targetDir = path.join(dshSkillsDir, skillName);
      if (!fs.existsSync(targetDir)) continue;
      fs.symlinkSync(targetDir, path.join(agentDir, skillName), linkKind);
    }
  }

  return { dshSkillsDir, agentSkillsRoot };
}

// Adapts `workflows/*.js` for `@deepseek-ai/dsh-workflow-ptc`'s isolated VM sandbox.
// Because `dsh-workflow-ptc` runs `<stem>.body.js` inside `vm.Script` with no `require`
// or `import`, the preamble inlines a self-contained envelope wrapper using the exact
// header tokens from `hooks/workflowEnvelope.js` — hoisting any valid leading inner
// `<!--mitosis-(preset|disallow|thread|io):...-->` lines above `[Specialist role]` and
// `[Tool boundary]` lines so `decodeStepEnvelope` in `dsh-runtime/index.mjs` decodes
// multi-header envelopes regardless of header order.
//
// Security invariants in the generated `agent(prompt, opts)` preamble:
// 1. `__MITOSIS_ROLE_BRIEFS` and `__MITOSIS_ROLE_PRESETS` are frozen `Object.create(null)`
//    tables queried strictly via `typeof key === "string" && Object.hasOwn(...)`, blocking
//    `Object.prototype` keys (`"toString"`, `"constructor"`, `"__proto__"`) and array/object
//    `ToPropertyKey` coercion.
// 2. Any non-empty `opts.agentType` / `opts.subagent_type` not registered in
//    `__MITOSIS_ROLE_PRESETS` fails closed with `Promise.reject(new Error("Agent type '<k>' not found"))`
//    (matching Claude Code's host error contract and workflow `reviewer-unavailable` / Wave-2
//    fallback gates) rather than stripping `agentType` and falling open to an unconfined default
//    delegating preset.
// 3. `__isPlainIoPayload` rejects own `"__proto__"` keys anywhere in parsed `<!--mitosis-io:...-->`
//    JSON payloads so `__peelInnerEnvelope` halts header peeling at the exact same offset as
//    `decodeStepEnvelope` in `hooks/workflowEnvelope.js`.
function compileWorkflowsForDsh(mitosisRoot, workflowsDestDir, roleBriefMap, rolePresetMap = {}) {
  const workflowsSrcDir = path.join(mitosisRoot, 'workflows');
  fs.mkdirSync(workflowsDestDir, { recursive: true });
  for (const existing of fs.readdirSync(workflowsDestDir)) {
    if (existing.endsWith('.meta.json') || existing.endsWith('.body.js')) {
      fs.unlinkSync(path.join(workflowsDestDir, existing));
    }
  }
  const posixRoot = toPosix(mitosisRoot);
  const compiled = [];

  const safeRoleBriefs = Object.create(null);
  if (roleBriefMap && typeof roleBriefMap === 'object') {
    for (const [k, v] of Object.entries(roleBriefMap)) {
      if (k && k !== '__proto__' && !/[\r\n\]]/.test(k) && typeof v === 'string') {
        safeRoleBriefs[k] = v.replace(/\s+/g, ' ').trim();
      }
    }
  }
  const safeRolePresets = Object.create(null);
  if (rolePresetMap && typeof rolePresetMap === 'object') {
    for (const [k, v] of Object.entries(rolePresetMap)) {
      if (k && k !== '__proto__' && !/[\r\n\]]/.test(k) && isValidPresetToken(v)) {
        safeRolePresets[k] = v;
      }
    }
  }

  const presetPrefixJson = JSON.stringify(PRESET_HEADER_PREFIX);
  const disallowPrefixJson = JSON.stringify(DISALLOW_HEADER_PREFIX);
  const threadPrefixJson = JSON.stringify(THREAD_HEADER_PREFIX);
  const ioPrefixJson = JSON.stringify(IO_HEADER_PREFIX);
  const suffixJson = JSON.stringify(HEADER_SUFFIX);

  for (const file of fs.readdirSync(workflowsSrcDir).filter((f) => f.endsWith('.js')).sort()) {
    const srcFile = path.join(workflowsSrcDir, file);
    const rawSource = fs.readFileSync(srcFile, 'utf8');
    const meta = extractExportedMeta(rawSource, srcFile);
    const stem = path.basename(file, '.js');

    const bodyWithoutExport = rawSource.replace(
      /^([\s\S]*?)\bexport\s+(?=const\s+meta\s*=)/,
      '$1',
    );

    const preamble = [
      `// Auto-generated DSH workflow-ptc adapter from workflows/${file}`,
      `const __MITOSIS_PLUGIN_ROOT = ${JSON.stringify(posixRoot)};`,
      'const __dshRawArgs = globalThis.args;',
      'const args = (() => {',
      '  if (__dshRawArgs && typeof __dshRawArgs === "object" && !Array.isArray(__dshRawArgs)) {',
      '    return __dshRawArgs.pluginRoot ? __dshRawArgs : { ...__dshRawArgs, pluginRoot: __MITOSIS_PLUGIN_ROOT };',
      '  }',
      '  if (typeof __dshRawArgs === "string" && __dshRawArgs.trim().startsWith("{")) {',
      '    try {',
      '      const parsed = JSON.parse(__dshRawArgs);',
      '      if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && !parsed.pluginRoot) {',
      '        return { ...parsed, pluginRoot: __MITOSIS_PLUGIN_ROOT };',
      '      }',
      '    } catch {}',
      '  }',
      '  return __dshRawArgs;',
      '})();',
      'const __dshRawAgent = globalThis.agent;',
      'const budget = globalThis.budget ?? { total: null, spent: () => 0, remaining: () => Infinity };',
      `const __MITOSIS_ROLE_BRIEFS = Object.freeze(Object.assign(Object.create(null), ${JSON.stringify(safeRoleBriefs)}));`,
      `const __MITOSIS_ROLE_PRESETS = Object.freeze(Object.assign(Object.create(null), ${JSON.stringify(safeRolePresets)}));`,
      `const __PRESET_PFX = ${presetPrefixJson};`,
      `const __DISALLOW_PFX = ${disallowPrefixJson};`,
      `const __THREAD_PFX = ${threadPrefixJson};`,
      `const __IO_PFX = ${ioPrefixJson};`,
      `const __HDR_SFX = ${suffixJson};`,
      'const __formatRoleLabel = (v) => {',
      '  try { return String(v); } catch { return Object.prototype.toString.call(v); }',
      '};',
      'const __isPlainIoPayload = (root) => {',
      '  if (!root || typeof root !== "object" || Array.isArray(root)) return false;',
      '  const proto = Object.getPrototypeOf(root);',
      '  if (proto !== null && proto !== Object.prototype) return false;',
      '  const stack = [root];',
      '  while (stack.length > 0) {',
      '    const cur = stack.pop();',
      '    if (Object.hasOwn(cur, "__proto__")) return false;',
      '    if (Array.isArray(cur)) {',
      '      for (let i = 0; i < cur.length; i += 1) {',
      '        const child = cur[i];',
      '        if (child && typeof child === "object") stack.push(child);',
      '      }',
      '    } else {',
      '      for (const k of Object.keys(cur)) {',
      '        const child = cur[k];',
      '        if (child && typeof child === "object") stack.push(child);',
      '      }',
      '    }',
      '  }',
      '  return true;',
      '};',
      'const __mapDisallowedDshTools = (rawList) => {',
      '  if (!Array.isArray(rawList) || rawList.length === 0) return [];',
      '  const out = new Set();',
      '  for (const item of rawList) {',
      '    const k = String(item || "").trim().toLowerCase();',
      '    if (!k) continue;',
      '    if (k === "read") { out.add("read"); out.add("read_image"); }',
      '    else if (k === "write") { out.add("write"); }',
      '    else if (k === "edit" || k === "multiedit" || k === "notebookedit") { out.add("edit"); out.add("apply_patch"); }',
      '    else if (k === "bash") { out.add("bash"); out.add("pwsh"); out.add("bash_persistent"); out.add("pwsh_persistent"); out.add("persistent_bash"); out.add("persistent_pwsh"); }',
      '    else if (k === "grep") { out.add("grep"); }',
      '    else if (k === "glob") { out.add("glob"); }',
      '    else if (k === "websearch") { out.add("web_search"); }',
      '    else if (k === "webfetch") { out.add("web_fetch"); }',
      '    else if (k === "skill") { out.add("skill"); }',
      '    else if (/^[a-z0-9][a-z0-9_.-]*$/.test(k) && !k.includes("--")) { out.add(k); }',
      '  }',
      '  return [...out].sort();',
      '};',
      'const __selectConfinedWorkflowPreset = (disallowedDshTools) => {',
      '  const deny = new Set(disallowedDshTools);',
      '  const noBash = deny.has("bash");',
      '  const noEdit = deny.has("edit");',
      '  const noWrite = deny.has("write");',
      '  if (noBash && noEdit && noWrite) return "mitosis-wf-ro";',
      '  if (noBash && noEdit && !noWrite) return "mitosis-wf-write";',
      '  if (!noBash && noEdit && noWrite) return "mitosis-wf-exec";',
      '  return "mitosis-wf-worker";',
      '};',
      'const __peelInnerEnvelope = (rawPrompt) => {',
      '  const seen = new Set();',
      '  const inner = { preset: null, disallow: null, thread: null, io: null };',
      '  let pos = 0;',
      '  while (pos < rawPrompt.length && seen.size < 4) {',
      '    if (!rawPrompt.startsWith("<!--mitosis-", pos)) break;',
      '    const nlIdx = rawPrompt.indexOf("\\n", pos);',
      '    const lineEnd = nlIdx === -1 ? rawPrompt.length : (nlIdx > pos && rawPrompt[nlIdx - 1] === "\\r" ? nlIdx - 1 : nlIdx);',
      '    const line = rawPrompt.slice(pos, lineEnd);',
      '    const nextPos = nlIdx === -1 ? rawPrompt.length : nlIdx + 1;',
      '    if (!line.endsWith(__HDR_SFX)) break;',
      '    if (line.startsWith(__PRESET_PFX)) {',
      '      if (seen.has("preset")) break;',
      '      const val = line.slice(__PRESET_PFX.length, line.length - __HDR_SFX.length);',
      '      if (val.length > 80 || !/^mitosis-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(val)) break;',
      '      inner.preset = line; seen.add("preset"); pos = nextPos; continue;',
      '    }',
      '    if (line.startsWith(__DISALLOW_PFX)) {',
      '      if (seen.has("disallow")) break;',
      '      const val = line.slice(__DISALLOW_PFX.length, line.length - __HDR_SFX.length);',
      '      if (!val || val.length > 512 || !val.split(",").every((t) => t.length >= 1 && t.length <= 64 && !t.includes("--") && /^[a-z0-9][a-z0-9_.-]*$/.test(t))) break;',
      '      inner.disallow = line; seen.add("disallow"); pos = nextPos; continue;',
      '    }',
      '    if (line.startsWith(__THREAD_PFX)) {',
      '      if (seen.has("thread")) break;',
      '      const val = line.slice(__THREAD_PFX.length, line.length - __HDR_SFX.length);',
      '      if (!val || val.length > 200 || val !== val.trim() || val.includes("..") || /[\\x00-\\x1f\\x7f-\\x9f<>\\\\\\u{2028}\\u{2029}]/u.test(val)) break;',
      '      inner.thread = line; seen.add("thread"); pos = nextPos; continue;',
      '    }',
      '    if (line.startsWith(__IO_PFX)) {',
      '      if (seen.has("io")) break;',
      '      const val = line.slice(__IO_PFX.length, line.length - __HDR_SFX.length);',
      '      if (!val || val.includes(__HDR_SFX)) break;',
      '      let ok = false;',
      '      try { ok = __isPlainIoPayload(JSON.parse(val)); } catch {}',
      '      if (!ok) break;',
      '      inner.io = line; seen.add("io"); pos = nextPos; continue;',
      '    }',
      '    break;',
      '  }',
      '  return { inner, body: rawPrompt.slice(pos) };',
      '};',
      'const agent = (prompt, opts) => {',
      '  if (!opts || typeof opts !== "object" || Array.isArray(opts)) {',
      '    const rawPrompt = prompt === undefined || prompt === null ? "" : String(prompt);',
      '    const { inner, body: humanBody } = rawPrompt.startsWith("<!--mitosis-") ? __peelInnerEnvelope(rawPrompt) : { inner: {}, body: rawPrompt };',
      '    const headers = [`${__PRESET_PFX}mitosis-wf-worker${__HDR_SFX}`];',
      '    if (inner.disallow) headers.push(inner.disallow);',
      '    if (inner.thread) headers.push(inner.thread);',
      '    if (inner.io) headers.push(inner.io);',
      '    const sep = humanBody.startsWith("<!--mitosis-") ? "\\n\\n" : "\\n";',
      '    return __dshRawAgent(`${headers.join("\\n")}${sep}${humanBody}`);',
      '  }',
      '  const rawAgentType = opts.agentType;',
      '  const rawSubagentType = opts.subagent_type;',
      '  const hasAgentType = rawAgentType !== undefined && rawAgentType !== null && rawAgentType !== "";',
      '  const hasSubagentType = rawSubagentType !== undefined && rawSubagentType !== null && rawSubagentType !== "";',
      '  if (hasAgentType && (typeof rawAgentType !== "string" || !Object.hasOwn(__MITOSIS_ROLE_PRESETS, rawAgentType))) {',
      '    return Promise.reject(new Error(`Agent type \'${__formatRoleLabel(rawAgentType)}\' not found`));',
      '  }',
      '  if (hasSubagentType && (typeof rawSubagentType !== "string" || !Object.hasOwn(__MITOSIS_ROLE_PRESETS, rawSubagentType))) {',
      '    return Promise.reject(new Error(`Agent type \'${__formatRoleLabel(rawSubagentType)}\' not found`));',
      '  }',
      '  if (hasAgentType && hasSubagentType && __MITOSIS_ROLE_PRESETS[rawAgentType] !== __MITOSIS_ROLE_PRESETS[rawSubagentType]) {',
      '    return Promise.reject(new Error(`Agent type \'${rawSubagentType}\' not found`));',
      '  }',
      '  const roleKey = hasAgentType ? rawAgentType : (hasSubagentType ? rawSubagentType : "");',
      '  const rawPrompt = prompt === undefined || prompt === null ? "" : String(prompt);',
      '  const { inner, body: humanBody } = rawPrompt.startsWith("<!--mitosis-") ? __peelInnerEnvelope(rawPrompt) : { inner: {}, body: rawPrompt };',
      '  const clean = {};',
      '  for (const key of ["label", "phase", "schema", "provider", "model"]) {',
      '    if (opts[key] !== undefined) clean[key] = opts[key];',
      '  }',
      '  const prefixes = [];',
      '  const rawDisallowed = opts.disallowedTools;',
      '  const mappedDisallowed = __mapDisallowedDshTools(rawDisallowed);',
      '  const targetPreset = roleKey ? __MITOSIS_ROLE_PRESETS[roleKey] : __selectConfinedWorkflowPreset(mappedDisallowed);',
      '  if (roleKey && Object.hasOwn(__MITOSIS_ROLE_BRIEFS, roleKey) && __MITOSIS_ROLE_BRIEFS[roleKey]) {',
      '    prefixes.push(`[Specialist role: ${roleKey}] ${__MITOSIS_ROLE_BRIEFS[roleKey]}`);',
      '  }',
      '  if (Array.isArray(rawDisallowed) && rawDisallowed.length > 0) {',
      '    const cleanTools = rawDisallowed.map((t) => String(t ?? "").replace(/[\\r\\n]+/g, " ").trim()).filter(Boolean);',
      '    if (cleanTools.length > 0) {',
      '      prefixes.push(`[Tool boundary] Do NOT invoke or simulate disallowed tools: ${cleanTools.join(", ")}.`);',
      '    }',
      '  }',
      '  const headers = [`${__PRESET_PFX}${targetPreset}${__HDR_SFX}`];',
      '  if (mappedDisallowed.length > 0) headers.push(`${__DISALLOW_PFX}${mappedDisallowed.join(",")}${__HDR_SFX}`);',
      '  else if (inner.disallow) headers.push(inner.disallow);',
      '  if (inner.thread) headers.push(inner.thread);',
      '  if (inner.io) headers.push(inner.io);',
      '  const bodyPrompt = prefixes.length > 0 ? (humanBody.length > 0 ? `${prefixes.join("\\n")}\\n\\n${humanBody}` : prefixes.join("\\n")) : humanBody;',
      '  const sep = bodyPrompt.startsWith("<!--mitosis-") ? "\\n\\n" : "\\n";',
      '  const fullPrompt = `${headers.join("\\n")}${sep}${bodyPrompt}`;',
      '  return __dshRawAgent(fullPrompt, clean);',
      '};',
      '',
    ].join('\n');

    const adaptedBody = preamble + bodyWithoutExport;
    // Validate against the exact wrapper compiled by @deepseek-ai/dsh-workflow-ptc.
    new vm.Script(`(async () => {\n${adaptedBody}\n})()`, {
      filename: `workflow:${meta.name}`,
      lineOffset: -1,
    });

    const cleanMeta = {
      name: meta.name,
      description: meta.description,
      ...(meta.whenToUse ? { whenToUse: meta.whenToUse } : {}),
      ...(Array.isArray(meta.phases) ? { phases: meta.phases } : {}),
    };

    fs.writeFileSync(
      path.join(workflowsDestDir, `${stem}.meta.json`),
      `${JSON.stringify(cleanMeta, null, 2)}\n`,
      'utf8',
    );
    fs.writeFileSync(path.join(workflowsDestDir, `${stem}.body.js`), adaptedBody, 'utf8');
    compiled.push(stem);
  }
  return compiled;
}

function patchShippedPresetYaml(shippedText, presetId, specialistPresetIds, patchFileName, options = {}) {
  const disableNativeWorkflow = options.disableNativeWorkflow !== false;
  const expectedHeader = `- insert:\n    - id: preset-${presetId}`;
  if (!shippedText.includes(expectedHeader)) {
    throw new Error(`Unexpected header layout in shipped ${patchFileName}`);
  }
  const allowedIds = [presetId, ...specialistPresetIds];
  const allowedYaml = [
    '                  allowedAgentPresets:',
    ...allowedIds.map((id) => `                    - ${JSON.stringify(id)}`),
  ].join('\n');
  const anchor = '                  modelDiscovery: true';
  const count = shippedText.split(anchor).length - 1;
  if (count !== 1) {
    throw new Error(`Expected exactly 1 "${anchor}" in ${patchFileName}, got ${count}`);
  }

  let patched = shippedText.replace(anchor, `${anchor}\n${allowedYaml}`);

  // In preset-ptc, `workflow-ptc` is disabled by default; enable `workflow-ptc`
  // so `mitosis_workflow` can run deterministic PTC workflows in both standard & ptc.
  if (presetId === 'ptc') {
    patched = patched.replace(
      "              - id: workflow-ptc\n                name: '@deepseek-ai/dsh-workflow-ptc'\n                disabled: true",
      "              - id: workflow-ptc\n                name: '@deepseek-ai/dsh-workflow-ptc'",
    );
  }

  if (disableNativeWorkflow) {
    patched = patched.replace(
      /(              - id: tool-workflow\n                name: '@deepseek-ai\/dsh-tool-workflow')(?!\n                disabled:)/,
      '$1\n                disabled: true',
    );
  }

  // Never mount `@local/dsh-mitosis/*` subplugins inside PresetTree `plugins:`:
  // PresetTree fibers have no root `ctx.loader` entry owner, which flags HMR as `unmanaged-plugin`.
  // `mitosis_workflow` is registered at root inside `mitosis-realm` instead.
  return patched.replace('- insert:\n', '').replace(/^    /gm, '');
}

function discoverAllowedModelsFromProfilePatch(profilePatchPath, dshCliRoot) {
  if (!profilePatchPath || !fs.existsSync(profilePatchPath)) return [];
  const raw = fs.readFileSync(profilePatchPath, 'utf8');
  if (dshCliRoot) {
    try {
      const { createRequire } = require('node:module');
      const req = createRequire(path.join(dshCliRoot, 'package.json'));
      const yaml = req('js-yaml');
      const entries = yaml.load(raw) || [];
      const routes = [];
      for (const row of Array.isArray(entries) ? entries : []) {
        if (row?.id === 'llm-pi-ai' && row?.config?.providers && typeof row.config.providers === 'object') {
          for (const [providerId, provCfg] of Object.entries(row.config.providers)) {
            for (const m of Array.isArray(provCfg?.models) ? provCfg.models : []) {
              if (typeof m?.id === 'string' && m.id.length > 0) {
                routes.push({ provider: providerId, model: m.id });
              }
            }
          }
        }
      }
      return routes;
    } catch {}
  }
  return [];
}

function compileCordisPatchYaml({
  mitosisRoot,
  dshCliRoot,
  profileName,
  profilePatchPath,
  bundleName,
  shouldMountSkillProvider,
  dshSkillsDir,
  specialistEntries,
  specialistIds,
  hasMitosisWorkflow = true,
}) {
  const discoveredModelRoutes = discoverAllowedModelsFromProfilePatch(profilePatchPath, dshCliRoot);

  const hostInsertRows = [
    {
      id: 'mitosis-realm',
      name: 'cordis:group',
      group: true,
      isolate: {
        workflowEngine: true,
      },
      config: [
        {
          id: 'mitosis-workflow-engine',
          name: '@deepseek-ai/dsh-workflow-ptc',
          config: {
            provider: 'spawn',
          },
        },
        {
          id: 'mitosis-runtime',
          name: bundleName,
        },
      ],
    },
  ];

  if (shouldMountSkillProvider) {
    hostInsertRows.push({
      id: 'mitosis-skills',
      name: '@deepseek-ai/dsh-skill-filesystem',
      config: {
        providerName: 'mitosis',
        includeDefaultRoots: false,
        watch: false,
        bundledSkillDir: toPosix(dshSkillsDir || path.join(mitosisRoot, 'skills')),
      },
    });
  }

  hostInsertRows.push(...specialistEntries);

  const hostAndPresetsDoc = [
    {
      insert: hostInsertRows,
    },
    ...(discoveredModelRoutes.length > 0
      ? [
          {
            id: 'subagent-model-selection-settings',
            name: '@deepseek-ai/dsh-tool-subagent/model-selection-settings',
            config: {
              enabled: true,
              allowedModels: discoveredModelRoutes,
            },
          },
        ]
      : []),
  ];

  const patchSections = [
    '# Auto-generated by scripts/deployDsh.js — re-run `npm run deploy:dsh` to refresh.',
    dumpYaml(hostAndPresetsDoc),
  ];

  let patchedWebPresets = false;
  if (dshCliRoot && profileName === 'web') {
    const presetsDir = path.join(
      dshCliRoot,
      'node_modules',
      '@deepseek-ai',
      'dsh-web-app',
      'presets',
    );
    const stdPath = path.join(presetsDir, 'standard.patch.yml');
    const ptcPath = path.join(presetsDir, 'ptc.patch.yml');
    const cordisPresetPath = path.join(presetsDir, 'cordis.patch.yml');
    if (fs.existsSync(stdPath) && fs.existsSync(ptcPath)) {
      const presetOpts = { disableNativeWorkflow: Boolean(hasMitosisWorkflow) };
      const stdOverride = patchShippedPresetYaml(
        fs.readFileSync(stdPath, 'utf8'),
        'standard',
        specialistIds,
        'standard.patch.yml',
        presetOpts,
      );
      const ptcOverride = patchShippedPresetYaml(
        fs.readFileSync(ptcPath, 'utf8'),
        'ptc',
        specialistIds,
        'ptc.patch.yml',
        presetOpts,
      );
      patchSections.push(
        '',
        `# Override standard, ptc, and cordis presets to expose the ${specialistIds.length} tool-isolated Mitosis specialist subagents and mitosis_workflow:`,
        stdOverride.trimEnd(),
        '',
        ptcOverride.trimEnd(),
      );
      if (fs.existsSync(cordisPresetPath)) {
        const cordisOverride = patchShippedPresetYaml(
          fs.readFileSync(cordisPresetPath, 'utf8'),
          'cordis',
          specialistIds,
          'cordis.patch.yml',
          presetOpts,
        );
        patchSections.push('', cordisOverride.trimEnd());
      }
      patchedWebPresets = true;
    }
  }

  return {
    yamlText: `${patchSections.join('\n')}\n`,
    patchedWebPresets,
  };
}

function resolveDshModuleImport(dshCliRoot, bundleDir, barePkgName) {
  if (dshCliRoot) {
    const candidate = path.join(dshCliRoot, 'node_modules', ...barePkgName.split('/'), 'lib', 'index.js');
    if (fs.existsSync(candidate)) {
      let rel = toPosix(path.relative(bundleDir, candidate));
      if (!rel.startsWith('.')) rel = `./${rel}`;
      return rel;
    }
  }
  return barePkgName;
}

function pruneRetiredBundleArtifacts(bundleDir) {
  for (const rel of RETIRED_BUNDLE_ARTIFACTS) {
    fs.rmSync(path.join(bundleDir, rel), { recursive: true, force: true });
  }
}

function materializeDshRuntimeFiles({
  mitosisRoot,
  dshCliRoot,
  bundleDir,
  specialistPresetIds,
  allMitosisPresetIds,
  presetAllowedToolsMap,
  presetHeldSkills,
  heldSkillsDir,
  workflows,
}) {
  pruneRetiredBundleArtifacts(bundleDir);

  const checkoutRuntimeDir = path.join(mitosisRoot, 'scripts', 'dsh-runtime');
  const runtimeSrcDir = fs.existsSync(path.join(checkoutRuntimeDir, 'index.mjs'))
    ? checkoutRuntimeDir
    : path.join(__dirname, '..', 'dsh-runtime');

  const workflowNames = (workflows || [])
    .map((item) => (typeof item === 'string' ? item : item && item.name))
    .filter(Boolean);

  const bundleConfig = {
    mitosisRoot: toPosix(mitosisRoot),
    specialistPresetIds,
    allMitosisPresetIds: allMitosisPresetIds || specialistPresetIds,
    presetAllowedToolsMap: presetAllowedToolsMap || {},
    presetHeldSkills: presetHeldSkills || {},
    heldSkillsDir: heldSkillsDir ? toPosix(heldSkillsDir) : null,
    workflowNames,
    workflowToolSummary: buildWorkflowToolSummary(workflowNames),
    dshImports: {
      tools: resolveDshModuleImport(dshCliRoot, bundleDir, '@deepseek-ai/dsh-tools'),
      llm: resolveDshModuleImport(dshCliRoot, bundleDir, '@deepseek-ai/dsh-llm'),
      skill: resolveDshModuleImport(dshCliRoot, bundleDir, '@deepseek-ai/dsh-skill'),
      scope: resolveDshModuleImport(dshCliRoot, bundleDir, '@deepseek-ai/dsh-scope'),
    },
  };

  fs.writeFileSync(
    path.join(bundleDir, 'bundle-config.json'),
    `${JSON.stringify(bundleConfig, null, 2)}\n`,
    'utf8',
  );
  fs.copyFileSync(path.join(runtimeSrcDir, 'index.mjs'), path.join(bundleDir, 'index.mjs'));
  fs.writeFileSync(path.join(bundleDir, 'index.js'), "export * from './index.mjs';\n", 'utf8');
}

module.exports = {
  RETIRED_BUNDLE_ARTIFACTS,
  toPosix,
  dumpYaml,
  dumpYamlNode,
  extractMarkdownDocument,
  discoverMitosisSkills,
  rewriteMarkdownForDshNames,
  parseHeldSkills,
  deriveSpecialistSkills,
  buildSpecialistPresets,
  materializeDshSkillTrees,
  compileWorkflowsForDsh,
  patchShippedPresetYaml,
  discoverAllowedModelsFromProfilePatch,
  compileCordisPatchYaml,
  resolveDshModuleImport,
  pruneRetiredBundleArtifacts,
  materializeDshRuntimeFiles,
};
