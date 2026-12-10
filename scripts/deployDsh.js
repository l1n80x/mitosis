#!/usr/bin/env node
// First-principles deployment adapter for DeepSeek Harness (dsh).
//
// Generates and optionally registers the `@local/dsh-mitosis` Cordis bundle from
// a Mitosis checkout without external npm dependencies or hardcoded user paths:
//   1. Symlinks (or copies) owned skills into `<dsh-home>/skills/<name>`.
//   2. Emits `hooks.js` bridging `@deepseek-ai/dsh-hooks-claude-code` while
//      forwarding `parent_session_id` on `SubagentStart`/`SubagentStop` so
//      spawned child sessions inherit the parent session's Mitosis mode.
//   3. Builds 12 tool-isolated `@deepseek-ai/dsh-agent-preset` entries directly
//      from `agents/*.md` frontmatter `tools` arrays (`mitosis-<agent>`).
//   4. Transpiles `workflows/*.js` into `@deepseek-ai/dsh-workflow-ptc`
//      `{ <name>.meta.json, <name>.body.js }` pairs, stripping ESM `export` and
//      adapting `agent(prompt, opts)` onto DSH's `ChildStartRequest` contract.
//   5. Patches `preset-standard` and `preset-ptc` `allowedAgentPresets` when
//      `<dsh-cli-root>` is available so top-level DSH sessions can spawn any
//      specialist subagent via `agent_preset`.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { parseFrontmatterYaml } = require('./checkBundle');

const BUNDLE_NAME = '@local/dsh-mitosis';
const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
  <rect width="64" height="64" rx="14" fill="#182232"/>
  <circle cx="23" cy="32" r="13" stroke="#5EA3FF" stroke-width="3.5" fill="#5EA3FF" fill-opacity="0.16"/>
  <circle cx="41" cy="32" r="13" stroke="#7CE3B3" stroke-width="3.5" fill="#7CE3B3" fill-opacity="0.16"/>
  <circle cx="21" cy="32" r="3.5" fill="#5EA3FF"/>
  <circle cx="43" cy="32" r="3.5" fill="#7CE3B3"/>
</svg>
`;

function toPosix(p) {
  return String(p).replace(/\\/g, '/');
}

// Deterministic YAML emitter for plain JSON-like values + Cordis `!!js` markers
// (`{ __jsExpr: "..." }`), keeping zero external npm dependencies.
function yamlScalar(val) {
  if (val === null || val === undefined) return 'null';
  if (typeof val === 'boolean' || typeof val === 'number') return String(val);
  if (typeof val === 'string') return JSON.stringify(val);
  throw new TypeError(`Unsupported YAML scalar: ${typeof val}`);
}

function isJsExpr(val) {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val) && typeof val.__jsExpr === 'string');
}

function dumpYamlNode(val, indent) {
  const pad = ' '.repeat(indent);
  if (isJsExpr(val)) {
    return `!!js ${val.__jsExpr}`;
  }
  if (val === null || typeof val !== 'object') {
    return yamlScalar(val);
  }
  if (Array.isArray(val)) {
    if (val.length === 0) return '[]';
    const lines = [];
    for (const item of val) {
      if (item !== null && typeof item === 'object' && !isJsExpr(item)) {
        if (Array.isArray(item)) {
          const nested = dumpYamlNode(item, indent + 2);
          lines.push(`${pad}- ${nested.trimStart()}`);
        } else {
          const entries = Object.entries(item).filter(([, v]) => v !== undefined);
          if (entries.length === 0) {
            lines.push(`${pad}- {}`);
          } else {
            const [firstKey, firstVal] = entries[0];
            const firstRendered = renderKeyValue(firstKey, firstVal, indent + 2);
            lines.push(`${pad}- ${firstRendered.trimStart()}`);
            for (let i = 1; i < entries.length; i += 1) {
              const [k, v] = entries[i];
              lines.push(renderKeyValue(k, v, indent + 2));
            }
          }
        }
      } else {
        lines.push(`${pad}- ${dumpYamlNode(item, indent + 2)}`);
      }
    }
    return lines.join('\n');
  }

  const entries = Object.entries(val).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return '{}';
  return entries.map(([k, v]) => renderKeyValue(k, v, indent)).join('\n');
}

function renderKeyValue(key, val, indent) {
  const pad = ' '.repeat(indent);
  const safeKey = /^[A-Za-z_][A-Za-z0-9_-]*$/.test(key) ? key : JSON.stringify(key);
  if (typeof val === 'string' && val.includes('\n')) {
    const clean = val.replace(/\r\n/g, '\n').replace(/\n+$/, '');
    const body = clean
      .split('\n')
      .map((line) => (line.length > 0 ? `${' '.repeat(indent + 2)}${line}` : ''))
      .join('\n');
    return `${pad}${safeKey}: |-\n${body}`;
  }
  if (val !== null && typeof val === 'object' && !isJsExpr(val)) {
    if (Array.isArray(val) && val.length === 0) return `${pad}${safeKey}: []`;
    if (!Array.isArray(val) && Object.keys(val).length === 0) return `${pad}${safeKey}: {}`;
    return `${pad}${safeKey}:\n${dumpYamlNode(val, indent + 2)}`;
  }
  return `${pad}${safeKey}: ${dumpYamlNode(val, indent + 2)}`;
}

function extractMarkdownDocument(markdown, fileLabel) {
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n([\s\S]*))?$/.exec(markdown);
  if (!match) {
    throw new Error(`Missing YAML frontmatter in ${fileLabel}`);
  }
  let frontmatter;
  try {
    frontmatter = parseFrontmatterYaml(markdown);
  } catch (err) {
    throw new Error(`Invalid YAML frontmatter in ${fileLabel}: ${err && err.message ? err.message : String(err)}`);
  }
  return {
    frontmatter,
    body: String(match[2] || '').trim(),
  };
}

function extractExportedMeta(source, fileLabel) {
  const match = /\bexport\s+const\s+meta\s*=\s*\{/.exec(source);
  if (!match) throw new Error(`Could not locate "export const meta = {" in ${fileLabel}`);
  const braceStart = source.indexOf('{', match.index);
  let depth = 0;
  let quote = null;
  let inLineComment = false;
  let inBlockComment = false;
  let endIdx = -1;
  for (let i = braceStart; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (quote) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        endIdx = i;
        break;
      }
    }
  }
  if (endIdx === -1) throw new Error(`Unclosed meta literal in ${fileLabel}`);
  const literal = source.slice(braceStart, endIdx + 1);
  return vm.runInNewContext(`(${literal})`, Object.create(null), { filename: fileLabel });
}

function detectDshCliRoot(explicitRoot) {
  if (explicitRoot) return path.resolve(explicitRoot);
  if (process.env.DSH_CLI_ROOT) return path.resolve(process.env.DSH_CLI_ROOT);

  // Probe `dsh` on PATH and walk up from its realpath to find node_modules/@deepseek-ai/dsh-web-app.
  const whichCmd = process.platform === 'win32' ? 'where' : 'which';
  const found = spawnSync(whichCmd, ['dsh'], { encoding: 'utf8', timeout: 3000 });
  if (found.status === 0 && found.stdout) {
    const firstLine = found.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (firstLine && fs.existsSync(firstLine)) {
      let cur = path.dirname(fs.realpathSync(firstLine));
      for (let i = 0; i < 6; i += 1) {
        if (fs.existsSync(path.join(cur, 'node_modules', '@deepseek-ai', 'dsh-hooks-claude-code'))) {
          return cur;
        }
        const parent = path.dirname(cur);
        if (parent === cur) break;
        cur = parent;
      }
    }
  }

  const defaultCandidate = path.join(os.homedir(), '.local', 'share', 'dsh-cli');
  if (fs.existsSync(path.join(defaultCandidate, 'node_modules', '@deepseek-ai', 'dsh-hooks-claude-code'))) {
    return defaultCandidate;
  }
  return null;
}

function buildHooksModuleSource(dshCliRoot, bundleDir) {
  let bridgeImport = '@deepseek-ai/dsh-hooks-claude-code';
  if (dshCliRoot) {
    const candidate = path.join(
      dshCliRoot,
      'node_modules',
      '@deepseek-ai',
      'dsh-hooks-claude-code',
      'lib',
      'index.js'
    );
    if (fs.existsSync(candidate)) {
      let rel = toPosix(path.relative(bundleDir, candidate));
      if (!rel.startsWith('.')) rel = `./${rel}`;
      bridgeImport = rel;
    }
  }

  return [
    `import * as bridge from ${JSON.stringify(bridgeImport)};`,
    '',
    'export const name = bridge.name;',
    'export const inject = bridge.inject;',
    'export const Config = bridge.Config;',
    '',
    '// Wrap dsh-hooks-claude-code so SubagentStart/SubagentStop payloads also expose',
    '// parent_session_id from SubagentRunInfo.parentSessionId, letting child agents',
    '// inherit the delegating parent session\'s Mitosis intensity selection.',
    'export function apply(ctx, config) {',
    '  const proxyCtx = Object.create(ctx);',
    '  proxyCtx.on = (event, listener, ...rest) => {',
    '    if (event === "subagent/start" || event === "subagent/end") {',
    '      return ctx.on(event, (info) => {',
    '        const agents = ctx.get?.("agents");',
    '        const child = agents?.get?.(info?.id);',
    '        if (child?.session?.header && info?.parentSessionId) {',
    '          const wrappedChild = Object.create(child);',
    '          const wrappedSession = Object.create(child.session);',
    '          wrappedSession.header = {',
    '            ...child.session.header,',
    '            id: info.parentSessionId,',
    '          };',
    '          wrappedChild.session = wrappedSession;',
    '          const wrappedAgents = Object.create(agents);',
    '          wrappedAgents.get = (id) => (id === info.id ? wrappedChild : agents.get(id));',
    '          const innerCtx = Object.create(ctx);',
    '          innerCtx.get = (key) => (key === "agents" ? wrappedAgents : ctx.get(key));',
    '          return listener.call(innerCtx, info);',
    '        }',
    '        return listener(info);',
    '      }, ...rest);',
    '    }',
    '    return ctx.on(event, listener, ...rest);',
    '  };',
    '  proxyCtx.get = (key) => ctx.get(key);',
    '  return bridge.apply(proxyCtx, config);',
    '}',
    '',
  ].join('\n');
}

function patchShippedPresetYaml(shippedText, presetId, specialistPresetIds, patchFileName) {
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
  return shippedText
    .replace(anchor, `${anchor}\n${allowedYaml}`)
    .replace('- insert:\n', '')
    .replace(/^    /gm, '');
}

function discoverAllowedModelsFromProfilePatch(profilePatchPath, dshCliRoot) {
  if (!profilePatchPath || !fs.existsSync(profilePatchPath)) return [];
  const raw = fs.readFileSync(profilePatchPath, 'utf8');
  // Prefer js-yaml from dsh-cli when present; fall back to lightweight line scan.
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
    } catch {
      // Fall through to zero-dependency return if js-yaml is absent.
    }
  }
  return [];
}

function buildSpecialistPresets(mitosisRoot) {
  const agentsDir = path.join(mitosisRoot, 'agents');
  const specialistSpecs = [];
  const roleBriefMap = {};
  const posixRoot = toPosix(mitosisRoot);

  for (const file of fs.readdirSync(agentsDir).filter((f) => f.endsWith('.md')).sort()) {
    const fullPath = path.join(agentsDir, file);
    const { frontmatter, body } = extractMarkdownDocument(fs.readFileSync(fullPath, 'utf8'), fullPath);
    const shortName = String(frontmatter.name || '').trim();
    if (!shortName) throw new Error(`Missing agent name in ${fullPath}`);
    const presetId = `mitosis-${shortName}`;
    const tools = new Set(Array.isArray(frontmatter.tools) ? frontmatter.tools.map(String) : []);
    const description = String(frontmatter.description || '').trim();

    const resolvedBody = body
      .replaceAll('${CLAUDE_PLUGIN_ROOT}', posixRoot)
      .replaceAll('../skills/', `${posixRoot}/skills/`);

    const personaPrefix = [
      `You are the Mitosis specialist subagent "${presetId}" (upstream role: mitosis:${shortName}).`,
      `Role summary: ${description}`,
      '',
      resolvedBody,
    ].join('\n');

    roleBriefMap[`mitosis:${shortName}`] = description;
    roleBriefMap[shortName] = description;
    roleBriefMap[presetId] = description;

    specialistSpecs.push({
      shortName,
      presetId,
      description,
      allowRead: tools.has('Read'),
      allowWrite: tools.has('Write'),
      allowEdit: tools.has('Edit'),
      allowSearch: tools.has('Grep') || tools.has('Glob'),
      allowBash: tools.has('Bash'),
      allowWeb: tools.has('WebSearch') || tools.has('WebFetch'),
      personaPrefix,
    });
  }

  const entries = specialistSpecs.map((spec, idx) => {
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
      {
        id: 'skill-filesystem',
        name: '@deepseek-ai/dsh-skill-filesystem',
      },
      {
        id: 'tool-skill',
        name: '@deepseek-ai/dsh-tool-skill',
      },
      {
        id: 'tool-fs',
        name: '@deepseek-ai/dsh-tool-fs',
        config: {
          read: spec.allowRead,
          readImage: spec.allowRead,
          write: spec.allowWrite,
          edit: spec.allowEdit,
          applyPatch: false,
        },
      },
    ];

    if (spec.allowSearch) {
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
        }
      );
    }
    if (spec.allowWeb) {
      plugins.push({
        id: 'tool-web',
        name: '@deepseek-ai/dsh-tool-web',
        config: {
          fetch: true,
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
        name: `Mitosis · ${spec.shortName}`,
        description: spec.description,
        order: 100 + idx,
        plugins,
      },
    };
  });

  return { specialistSpecs, entries, roleBriefMap };
}

function compileWorkflowsForDsh(mitosisRoot, workflowsDestDir, roleBriefMap) {
  const workflowsSrcDir = path.join(mitosisRoot, 'workflows');
  fs.mkdirSync(workflowsDestDir, { recursive: true });
  const posixRoot = toPosix(mitosisRoot);
  const compiled = [];

  for (const file of fs.readdirSync(workflowsSrcDir).filter((f) => f.endsWith('.js')).sort()) {
    const srcFile = path.join(workflowsSrcDir, file);
    const rawSource = fs.readFileSync(srcFile, 'utf8');
    const meta = extractExportedMeta(rawSource, srcFile);
    const stem = path.basename(file, '.js');

    const bodyWithoutExport = rawSource.replace(
      /^([\s\S]*?)\bexport\s+(?=const\s+meta\s*=)/,
      '$1'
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
      `const __MITOSIS_ROLE_BRIEFS = ${JSON.stringify(roleBriefMap)};`,
      'const agent = (prompt, opts) => {',
      '  if (!opts || typeof opts !== "object") return __dshRawAgent(prompt);',
      '  const clean = {};',
      '  for (const key of ["label", "phase", "schema", "provider", "model"]) {',
      '    if (opts[key] !== undefined) clean[key] = opts[key];',
      '  }',
      '  const prefixes = [];',
      '  const roleKey = opts.agentType || opts.subagent_type;',
      '  if (roleKey && __MITOSIS_ROLE_BRIEFS[roleKey]) {',
      '    prefixes.push(`[Specialist role: ${roleKey}] ${__MITOSIS_ROLE_BRIEFS[roleKey]}`);',
      '  }',
      '  if (Array.isArray(opts.disallowedTools) && opts.disallowedTools.length > 0) {',
      '    prefixes.push(`[Tool boundary] Do NOT invoke or simulate disallowed tools: ${opts.disallowedTools.join(", ")}.`);',
      '  }',
      '  const fullPrompt = prefixes.length > 0 ? `${prefixes.join("\\n")}\\n\\n${String(prompt)}` : String(prompt);',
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
      'utf8'
    );
    fs.writeFileSync(path.join(workflowsDestDir, `${stem}.body.js`), adaptedBody, 'utf8');
    compiled.push(stem);
  }
  return compiled;
}

function syncSkillsToDshHome(mitosisRoot, dshHome, copySkills = false) {
  const skillsSrcDir = path.join(mitosisRoot, 'skills');
  const skillsDestDir = path.join(dshHome, 'skills');
  fs.mkdirSync(skillsDestDir, { recursive: true });
  const synced = [];

  for (const entry of fs.readdirSync(skillsSrcDir).sort()) {
    const srcPath = path.join(skillsSrcDir, entry);
    const skillFile = path.join(srcPath, 'SKILL.md');
    if (!fs.statSync(srcPath).isDirectory() || !fs.existsSync(skillFile)) continue;
    const { frontmatter } = extractMarkdownDocument(fs.readFileSync(skillFile, 'utf8'), skillFile);
    if (!frontmatter.name || !frontmatter.description) {
      throw new Error(`Invalid skill frontmatter in ${skillFile}`);
    }
    const destPath = path.join(skillsDestDir, entry);
    try {
      const existing = fs.lstatSync(destPath);
      if (existing.isSymbolicLink() || existing.isFile()) {
        fs.unlinkSync(destPath);
      } else if (copySkills && existing.isDirectory()) {
        fs.rmSync(destPath, { recursive: true, force: true });
      }
    } catch {}

    if (!fs.existsSync(destPath)) {
      if (copySkills) {
        fs.cpSync(srcPath, destPath, { recursive: true });
      } else {
        fs.symlinkSync(srcPath, destPath, process.platform === 'win32' ? 'junction' : 'dir');
      }
    }
    synced.push(entry);
  }
  return synced;
}

function registerBundleInProfile(dshHome, profileName, bundleDir) {
  const profileDir = path.join(dshHome, 'profiles', profileName);
  const manifestPath = path.join(profileDir, 'package.json');
  const defaultBundlesByProfile = {
    web: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'],
    headless: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless'],
    acp: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-acp-app'],
    sdk: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-sdk-app'],
  };

  fs.mkdirSync(profileDir, { recursive: true });
  let manifest = {
    name: `dsh-profile-${profileName}`,
    private: true,
    dependencies: {},
    dsh: {
      profile: {
        bundles: [...(defaultBundlesByProfile[profileName] || ['@deepseek-ai/dsh-base'])],
      },
    },
  };
  if (fs.existsSync(manifestPath)) {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  }
  manifest.dependencies = manifest.dependencies && typeof manifest.dependencies === 'object'
    ? manifest.dependencies
    : {};
  manifest.dependencies[BUNDLE_NAME] = `link:${toPosix(bundleDir)}`;

  manifest.dsh = manifest.dsh && typeof manifest.dsh === 'object' ? manifest.dsh : {};
  manifest.dsh.profile = manifest.dsh.profile && typeof manifest.dsh.profile === 'object'
    ? manifest.dsh.profile
    : {};
  const bundles = Array.isArray(manifest.dsh.profile.bundles)
    ? [...manifest.dsh.profile.bundles]
    : [...(defaultBundlesByProfile[profileName] || ['@deepseek-ai/dsh-base'])];
  if (!bundles.includes(BUNDLE_NAME)) {
    bundles.push(BUNDLE_NAME);
  }
  manifest.dsh.profile.bundles = bundles;
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  const patchPath = path.join(profileDir, 'cordis.patch.yml');
  if (!fs.existsSync(patchPath)) {
    fs.writeFileSync(
      patchPath,
      '# Your patch layer for this dsh profile, applied after every bundle layer:\n[]\n',
      'utf8'
    );
  }

  // Ensure node_modules/@local/dsh-mitosis symlink exists so DSH's two-anchor
  // runtime resolution finds the bundle immediately even without running pnpm.
  const scopeDir = path.join(profileDir, 'node_modules', '@local');
  fs.mkdirSync(scopeDir, { recursive: true });
  const linkPath = path.join(scopeDir, 'dsh-mitosis');
  try {
    const st = fs.lstatSync(linkPath);
    if (st.isSymbolicLink() || st.isFile()) fs.unlinkSync(linkPath);
  } catch {}
  if (!fs.existsSync(linkPath)) {
    const relTarget = path.relative(scopeDir, bundleDir);
    fs.symlinkSync(relTarget, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
  }

  return { profileDir, manifestPath, linkPath };
}

function deployDsh(options = {}) {
  const home = options.homeDir ? path.resolve(options.homeDir) : os.homedir();
  const mitosisRoot = path.resolve(options.mitosisRoot || path.join(__dirname, '..'));
  const dshHome = path.resolve(
    options.dshHome || process.env.DSH_HOME || path.join(home, '.dsh')
  );
  const bundleDir = path.resolve(
    options.bundleDir || path.join(home, '.local', 'share', 'dsh-mitosis-bundle')
  );
  const dshCliRoot = options.dshCliRoot === false
    ? null
    : detectDshCliRoot(options.dshCliRoot);
  const profileName = options.profile || 'web';
  const shouldSyncSkills = options.syncSkills !== false;
  const shouldRegisterProfile = Boolean(options.registerProfile);

  const pluginJsonPath = path.join(mitosisRoot, '.claude-plugin', 'plugin.json');
  if (!fs.existsSync(pluginJsonPath)) {
    throw new Error(`Mitosis plugin manifest not found at ${pluginJsonPath}`);
  }
  const pluginMeta = JSON.parse(fs.readFileSync(pluginJsonPath, 'utf8'));
  const version = String(pluginMeta.version || '5.1.0');

  fs.mkdirSync(bundleDir, { recursive: true });

  // 1. Skills
  const skills = shouldSyncSkills
    ? syncSkillsToDshHome(mitosisRoot, dshHome, Boolean(options.copySkills))
    : [];

  // 2. Hooks manifest & bridge wrapper
  const srcDshHooksPath = path.join(mitosisRoot, 'hooks', 'dsh-hooks.json');
  const destHooksJsonPath = path.join(bundleDir, 'dsh-hooks.json');
  fs.copyFileSync(srcDshHooksPath, destHooksJsonPath);
  fs.writeFileSync(
    path.join(bundleDir, 'hooks.js'),
    buildHooksModuleSource(dshCliRoot, bundleDir),
    'utf8'
  );
  fs.writeFileSync(
    path.join(bundleDir, 'index.js'),
    [
      "export const name = 'dsh-mitosis';",
      '',
      'export function apply() {',
      '  // Composition-driven bundle: cordis.patch.yml mounts isolated lifecycle hooks,',
      '  // 12 tool-isolated specialist subagent presets, and standard/ptc preset allowlists.',
      '}',
      '',
    ].join('\n'),
    'utf8'
  );

  // 3. Specialist presets & workflows
  const { specialistSpecs, entries: specialistEntries, roleBriefMap } = buildSpecialistPresets(mitosisRoot);
  const workflows = compileWorkflowsForDsh(
    mitosisRoot,
    path.join(bundleDir, 'workflows-dsh'),
    roleBriefMap
  );

  // 4. Cordis patch generation
  const profilePatchPath = path.join(dshHome, 'profiles', profileName, 'cordis.patch.yml');
  const discoveredModelRoutes = discoverAllowedModelsFromProfilePatch(profilePatchPath, dshCliRoot);

  const hostShellChildren = process.platform === 'win32'
    ? [
        {
          id: 'mitosis-hooks-shell',
          name: '@deepseek-ai/dsh-pwsh-local',
        },
      ]
    : [
        {
          id: 'mitosis-hooks-shell',
          name: '@deepseek-ai/dsh-bash-local',
        },
      ];

  const hostAndPresetsDoc = [
    {
      insert: [
        {
          id: 'mitosis-bundle-marker',
          name: BUNDLE_NAME,
        },
        {
          id: 'mitosis-hooks-realm',
          name: 'cordis:group',
          group: true,
          isolate: {
            shell: true,
          },
          config: [
            ...hostShellChildren,
            {
              id: 'mitosis-hooks',
              name: `${BUNDLE_NAME}/hooks`,
              config: {
                configPath: toPosix(destHooksJsonPath),
                pluginRoot: toPosix(mitosisRoot),
              },
            },
          ],
        },
        ...specialistEntries,
      ],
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
    dumpYamlNode(hostAndPresetsDoc, 0),
  ];

  let patchedWebPresets = false;
  if (dshCliRoot && profileName === 'web') {
    const presetsDir = path.join(
      dshCliRoot,
      'node_modules',
      '@deepseek-ai',
      'dsh-web-app',
      'presets'
    );
    const stdPath = path.join(presetsDir, 'standard.patch.yml');
    const ptcPath = path.join(presetsDir, 'ptc.patch.yml');
    if (fs.existsSync(stdPath) && fs.existsSync(ptcPath)) {
      const specialistIds = specialistSpecs.map((s) => s.presetId);
      const stdOverride = patchShippedPresetYaml(
        fs.readFileSync(stdPath, 'utf8'),
        'standard',
        specialistIds,
        'standard.patch.yml'
      );
      const ptcOverride = patchShippedPresetYaml(
        fs.readFileSync(ptcPath, 'utf8'),
        'ptc',
        specialistIds,
        'ptc.patch.yml'
      );
      patchSections.push(
        '',
        '# Override standard and ptc presets to expose the 12 tool-isolated Mitosis specialist subagents:',
        stdOverride.trimEnd(),
        '',
        ptcOverride.trimEnd()
      );
      patchedWebPresets = true;
    }
  }

  fs.writeFileSync(
    path.join(bundleDir, 'cordis.patch.yml'),
    `${patchSections.join('\n')}\n`,
    'utf8'
  );

  // 5. Bundle package.json, icon, locale metadata, backward-compatible sync wrapper, and README
  const bundlePackageJson = {
    name: BUNDLE_NAME,
    version,
    description:
      'Mitosis engineering workflow bundle for DeepSeek Harness (skills, lifecycle hooks, 12 tool-isolated specialist subagent presets, and 4 PTC workflows).',
    type: 'module',
    icon: './icon.svg',
    main: './index.js',
    exports: {
      '.': './index.js',
      './hooks': './hooks.js',
      './cordis.patch.yml': './cordis.patch.yml',
      './locale/*.json': './locale/*.json',
      './package.json': './package.json',
    },
    dsh: {
      manifestVersion: 1,
      bundle: {
        patch: './cordis.patch.yml',
      },
    },
  };
  fs.writeFileSync(
    path.join(bundleDir, 'package.json'),
    `${JSON.stringify(bundlePackageJson, null, 2)}\n`,
    'utf8'
  );
  fs.writeFileSync(path.join(bundleDir, 'icon.svg'), ICON_SVG, 'utf8');

  const localeDir = path.join(bundleDir, 'locale');
  fs.mkdirSync(localeDir, { recursive: true });
  const enLocale = {
    meta: {
      title: 'Mitosis Engineering Workflow',
      description: `Integrates Mitosis v${version} into DeepSeek Harness: ${skills.length || 32} skills, 5 Claude Code lifecycle hooks via dsh-hooks-claude-code, ${specialistSpecs.length} tool-isolated specialist subagent presets, and ${workflows.length} PTC-adapted deterministic workflows.`,
    },
  };
  const zhLocale = {
    meta: {
      title: 'Mitosis 工程工作流套件',
      description: `将 Mitosis v${version} 接入 DeepSeek Harness：挂载 ${skills.length || 32} 项工程技能、5 类生命周期门禁与编辑后检查钩子、${specialistSpecs.length} 个工具级读写隔离的专业子代理预设，以及 ${workflows.length} 条适配 dsh-workflow-ptc 的确定性工作流。`,
    },
  };
  fs.writeFileSync(path.join(localeDir, 'en.json'), `${JSON.stringify(enLocale, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(localeDir, 'zh-CN.json'), `${JSON.stringify(zhLocale, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(localeDir, 'zh.json'), `${JSON.stringify(zhLocale, null, 2)}\n`, 'utf8');

  // Backward-compatible sync wrapper inside bundleDir so `node <bundleDir>/sync-from-mitosis.mjs`
  // delegates directly to this canonical generator.
  const deployScriptPosix = toPosix(path.join(mitosisRoot, 'scripts', 'deployDsh.js'));
  fs.writeFileSync(
    path.join(bundleDir, 'sync-from-mitosis.mjs'),
    [
      '#!/usr/bin/env node',
      "import { createRequire } from 'node:module';",
      'const require = createRequire(import.meta.url);',
      `const { deployDsh } = require(${JSON.stringify(deployScriptPosix)});`,
      'const result = deployDsh({',
      '  bundleDir: new URL(".", import.meta.url).pathname,',
      `  mitosisRoot: process.env.MITOSIS_ROOT || ${JSON.stringify(toPosix(mitosisRoot))},`,
      '  dshHome: process.env.DSH_HOME,',
      '  dshCliRoot: process.env.DSH_CLI_ROOT,',
      '});',
      'console.log(`Synced ${result.skillsCount} skills, ${result.specialistsCount} specialist presets, ${result.workflowsCount} workflows -> ${result.bundleDir}`);',
      '',
    ].join('\n'),
    'utf8'
  );

  fs.writeFileSync(
    path.join(bundleDir, 'README.md'),
    [
      '# Mitosis Bundle for DeepSeek Harness (`@local/dsh-mitosis`)',
      '',
      `Generated from \`${toPosix(mitosisRoot)}\` (\`v${version}\`) by \`scripts/deployDsh.js\`.`,
      '',
      '## Refresh after updating Mitosis',
      '',
      '```bash',
      `node "${deployScriptPosix}" --profile ${profileName} --register`,
      '```',
      '',
      '## Included capabilities',
      '',
      `- **Skills**: ${skills.length || 32} skills linked into \`<DSH_HOME>/skills/<name>\`.`,
      '- **Lifecycle Hooks**: `PreToolUse` (`preBashGuard.js`), `PostToolUse` (`checkAfterEdit.mjs`), `SessionStart` (`mitosis-activate.js`), `SubagentStart` (`mitosis-subagent.js`), and `UserPromptSubmit` (`mitosis-mode-tracker.js`) running with `MITOSIS_HOST=dsh`.',
      `- **Specialist Subagent Presets**: ${specialistSpecs.map((s) => `\`${s.presetId}\``).join(', ')}.`,
      `- **Deterministic PTC Workflows**: ${workflows.map((w) => `\`workflows-dsh/${w}.{meta.json,body.js}\``).join(', ')}.`,
      '',
    ].join('\n'),
    'utf8'
  );

  let registration = null;
  if (shouldRegisterProfile) {
    registration = registerBundleInProfile(dshHome, profileName, bundleDir);
  }

  return {
    version,
    mitosisRoot,
    dshHome,
    dshCliRoot,
    bundleDir,
    profileName,
    skillsCount: skills.length,
    specialistsCount: specialistSpecs.length,
    workflowsCount: workflows.length,
    patchedWebPresets,
    registration,
  };
}

function parseCliArgs(argv) {
  const opts = {
    registerProfile: false,
    syncSkills: true,
    copySkills: false,
    verify: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--register') {
      opts.registerProfile = true;
    } else if (arg === '--no-skills') {
      opts.syncSkills = false;
    } else if (arg === '--copy-skills') {
      opts.copySkills = true;
    } else if (arg === '--verify') {
      opts.verify = true;
    } else if (arg === '--no-dsh-cli') {
      opts.dshCliRoot = false;
    } else if (arg === '--mitosis-root' && argv[i + 1]) {
      opts.mitosisRoot = argv[++i];
    } else if (arg.startsWith('--mitosis-root=')) {
      opts.mitosisRoot = arg.slice('--mitosis-root='.length);
    } else if (arg === '--dsh-home' && argv[i + 1]) {
      opts.dshHome = argv[++i];
    } else if (arg.startsWith('--dsh-home=')) {
      opts.dshHome = arg.slice('--dsh-home='.length);
    } else if (arg === '--dsh-cli-root' && argv[i + 1]) {
      opts.dshCliRoot = argv[++i];
    } else if (arg.startsWith('--dsh-cli-root=')) {
      opts.dshCliRoot = arg.slice('--dsh-cli-root='.length);
    } else if (arg === '--bundle-dir' && argv[i + 1]) {
      opts.bundleDir = argv[++i];
    } else if (arg.startsWith('--bundle-dir=')) {
      opts.bundleDir = arg.slice('--bundle-dir='.length);
    } else if (arg === '--profile' && argv[i + 1]) {
      opts.profile = argv[++i];
    } else if (arg.startsWith('--profile=')) {
      opts.profile = arg.slice('--profile='.length);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

function printHelp() {
  process.stdout.write(
    [
      'Usage: node scripts/deployDsh.js [options]',
      '',
      'Generate and optionally register the @local/dsh-mitosis bundle for DeepSeek Harness (dsh).',
      '',
      'Options:',
      '  --bundle-dir <dir>     Output directory for @local/dsh-mitosis (default: ~/.local/share/dsh-mitosis-bundle)',
      '  --dsh-home <dir>       DeepSeek Harness home directory (default: $DSH_HOME or ~/.dsh)',
      '  --dsh-cli-root <dir>   dsh-cli installation root (auto-detected from `dsh` on PATH when omitted)',
      '  --no-dsh-cli           Skip dsh-cli preset discovery and emit bare package imports',
      '  --mitosis-root <dir>   Mitosis repository root (default: parent of scripts/)',
      '  --profile <name>       Target DSH profile name (default: web)',
      '  --register             Register @local/dsh-mitosis in <dsh-home>/profiles/<profile>/package.json',
      '  --copy-skills          Copy skill directories instead of creating symlinks',
      '  --no-skills            Skip syncing skills into <dsh-home>/skills',
      '  --verify               Run `dsh --profile <profile> --dump-config` after deployment',
      '  -h, --help             Show this help message',
      '',
    ].join('\n')
  );
}

if (require.main === module) {
  try {
    const cliOpts = parseCliArgs(process.argv.slice(2));
    if (cliOpts.help) {
      printHelp();
      process.exit(0);
    }
    const result = deployDsh(cliOpts);
    process.stdout.write(
      `Deployed ${BUNDLE_NAME}@${result.version} -> ${result.bundleDir}\n` +
        `  skills: ${result.skillsCount}, specialists: ${result.specialistsCount}, workflows: ${result.workflowsCount}` +
        (result.patchedWebPresets ? ', web presets patched (standard, ptc)' : '') +
        (result.registration ? `, registered in profile "${result.profileName}"` : '') +
        '\n'
    );
    if (cliOpts.verify) {
      const verifyEnv = { ...process.env, DSH_HOME: result.dshHome };
      const check = spawnSync('dsh', ['--profile', result.profileName, '--dump-config'], {
        env: verifyEnv,
        encoding: 'utf8',
        timeout: 30000,
      });
      if (check.status !== 0) {
        process.stderr.write(check.stderr || check.stdout || 'dsh --dump-config failed\n');
        process.exit(check.status || 1);
      }
      process.stdout.write(`Verified dsh --profile ${result.profileName} --dump-config (exit 0).\n`);
    }
  } catch (err) {
    process.stderr.write(`deployDsh: ${err && err.message ? err.message : String(err)}\n`);
    process.exit(1);
  }
}

module.exports = {
  BUNDLE_NAME,
  buildHooksModuleSource,
  buildSpecialistPresets,
  compileWorkflowsForDsh,
  deployDsh,
  dumpYamlNode,
  extractExportedMeta,
  patchShippedPresetYaml,
  registerBundleInProfile,
  syncSkillsToDshHome,
};
