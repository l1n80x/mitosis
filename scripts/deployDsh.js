#!/usr/bin/env node
// First-principles deployment adapter for DeepSeek Harness (dsh).
//
// Generates and optionally registers the `@local/dsh-mitosis` Cordis bundle from
// a Mitosis checkout without external npm dependencies or hardcoded user paths:
//   1. Mounts all Mitosis skills via an additive host `@deepseek-ai/dsh-skill-filesystem`
//      row (`id: mitosis-skills`, `includeDefaultRoots: false`, `watch: false`) and
//      prunes any legacy Mitosis skill symlinks from `<dsh-home>/skills` (optional
//      `--link-skills` / `--copy-skills` remain available for offline exports).
//   2. Emits a native in-process Cordis entry (`index.js`) providing:
//      - zero-subprocess `ctx.tools.guard` for `preBashGuard.checkCommand` (<0.2ms);
//      - native `/mitosis` slash command (`lite|full|ultra|off|status|default <mode>`)
//        sharing the `.mitosis-sessions/<sha256(sessionId)>/.mitosis-active` state store;
//      - `mitosis_workflow` model tool (`audit-context`, `improve`, `spec-compliance`,
//        `validate-patch`) driving `ctx.workflowEngine` (`dsh-workflow-ptc`) while
//        routing `agentType: "mitosis:<role>"` to real tool-isolated `agentPreset:
//        "mitosis-<role>"` activations at `ctx.subagents.startActivation`.
//   3. Emits `hooks.js` bridging `@deepseek-ai/dsh-hooks-claude-code` for
//      `SessionStart`, `SubagentStart` (forwarding `parent_session_id`),
//      `UserPromptSubmit`, and `PostToolUse` (`checkAfterEdit.mjs`).
//   4. Builds 12 tool-isolated `@deepseek-ai/dsh-agent-preset` entries directly
//      from `agents/*.md` frontmatter `tools` arrays (`mitosis-<agent>`), and
//      patches `preset-standard` / `preset-ptc` (`allowedAgentPresets` + enabling
//      `workflow-ptc` inside `preset-ptc`).

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { parseFrontmatterYaml } = require('./checkBundle');

const BUNDLE_NAME = '@local/dsh-mitosis';

// Official DSH 36x36 transparent-canvas icon family (Plugin Manager draws the outer 48px/40px hairline card frame;
// zero opaque background tile, zero <text>/<style>/scripts, genuine mask cutouts for light & dark themes).
const ICON_SVG = `<svg width="36" height="36" viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg">
  <g mask="url(#mitosis-root-cutout)">
    <path d="M13 10.5C9.41 10.5 6.5 13.86 6.5 18C6.5 22.14 9.41 25.5 13 25.5C15.42 25.5 17.08 23.72 18 22.1C18.92 23.72 20.58 25.5 23 25.5C26.59 25.5 29.5 22.14 29.5 18C29.5 13.86 26.59 10.5 23 10.5C20.58 10.5 18.92 12.28 18 13.9C17.08 12.28 15.42 10.5 13 10.5Z" fill="url(#mitosis-lobe-left)" fill-opacity="0.88" />
    <path d="M18 13.9C18.92 12.28 20.58 10.5 23 10.5C26.59 10.5 29.5 13.86 29.5 18C29.5 22.14 26.59 25.5 23 25.5C20.58 25.5 18.92 23.72 18 22.1C17.36 20.96 17.05 19.54 17.05 18C17.05 16.46 17.36 15.04 18 13.9Z" fill="url(#mitosis-lobe-right)" fill-opacity="0.92" />
  </g>
  <circle cx="12.6" cy="18" r="1.45" fill="#67C7FE" />
  <circle cx="23.4" cy="18" r="1.45" fill="#41E1AC" />
  <defs>
    <mask id="mitosis-root-cutout" maskUnits="userSpaceOnUse" x="0" y="0" width="36" height="36">
      <rect width="36" height="36" fill="#FFFFFF" />
      <circle cx="12.6" cy="18" r="3.1" fill="#000000" />
      <circle cx="23.4" cy="18" r="3.1" fill="#000000" />
    </mask>
    <linearGradient id="mitosis-lobe-left" x1="7" y1="11" x2="19" y2="25" gradientUnits="userSpaceOnUse">
      <stop stop-color="#7AC2FF" />
      <stop offset="1" stop-color="#4561EE" />
    </linearGradient>
    <linearGradient id="mitosis-lobe-right" x1="17" y1="11" x2="29" y2="25" gradientUnits="userSpaceOnUse">
      <stop stop-color="#6AECB6" />
      <stop offset="1" stop-color="#2FA7B8" />
    </linearGradient>
  </defs>
</svg>
`;

const HOOKS_ICON_SVG = `<svg width="36" height="36" viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg">
  <path d="M18 6.8L27.5 10.1V17.4C27.5 22.95 23.45 27.9 18 29.4C12.55 27.9 8.5 22.95 8.5 17.4V10.1L18 6.8Z" fill="url(#mitosis-hooks-shield)" fill-opacity="0.84" />
  <path d="M12.5 18.2H15.1L16.7 14.4L19.3 21.6L21.1 18.2H23.5" stroke="#FFFFFF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
  <defs>
    <linearGradient id="mitosis-hooks-shield" x1="18" y1="6.8" x2="18" y2="29.4" gradientUnits="userSpaceOnUse">
      <stop stop-color="#7AC2FF" />
      <stop offset="1" stop-color="#4A65E8" />
    </linearGradient>
  </defs>
</svg>
`;

const WORKFLOW_ICON_SVG = `<svg width="36" height="36" viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg">
  <g mask="url(#mitosis-wf-cutout)">
    <path d="M11.5 18H14.5C16.2 18 17.2 12.5 19.5 12.5H23.5M14.5 18C16.2 18 17.2 23.5 19.5 23.5H23.5" stroke="url(#mitosis-wf-track)" stroke-width="2.6" stroke-linecap="round" />
    <circle cx="10.5" cy="18" r="3.6" fill="url(#mitosis-wf-node-a)" />
    <circle cx="25" cy="12.5" r="3.4" fill="url(#mitosis-wf-node-b)" />
    <circle cx="25" cy="23.5" r="3.4" fill="url(#mitosis-wf-node-c)" />
  </g>
  <defs>
    <mask id="mitosis-wf-cutout" maskUnits="userSpaceOnUse" x="0" y="0" width="36" height="36">
      <rect width="36" height="36" fill="#FFFFFF" />
      <circle cx="10.5" cy="18" r="1.45" fill="#000000" />
      <circle cx="25" cy="12.5" r="1.35" fill="#000000" />
      <circle cx="25" cy="23.5" r="1.35" fill="#000000" />
    </mask>
    <linearGradient id="mitosis-wf-track" x1="11" y1="12.5" x2="25" y2="23.5" gradientUnits="userSpaceOnUse">
      <stop stop-color="#7AC2FF" />
      <stop offset="1" stop-color="#45D9E7" />
    </linearGradient>
    <linearGradient id="mitosis-wf-node-a" x1="7" y1="14.5" x2="14" y2="21.5" gradientUnits="userSpaceOnUse">
      <stop stop-color="#7AC2FF" />
      <stop offset="1" stop-color="#4561EE" />
    </linearGradient>
    <linearGradient id="mitosis-wf-node-b" x1="21.5" y1="9" x2="28.5" y2="16" gradientUnits="userSpaceOnUse">
      <stop stop-color="#6AECB6" />
      <stop offset="1" stop-color="#2FA7B8" />
    </linearGradient>
    <linearGradient id="mitosis-wf-node-c" x1="21.5" y1="20" x2="28.5" y2="27" gradientUnits="userSpaceOnUse">
      <stop stop-color="#86B8F5" />
      <stop offset="1" stop-color="#5269E1" />
    </linearGradient>
  </defs>
</svg>
`;

// Text-free 640x300 detail illustration adhering strictly to DSH plugin-details.md:
// zero <text>/<style>/scripts/foreignObject, 32px safe margins, light & dark theme adaptive via semi-transparent layers.
const PREVIEW_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="300" viewBox="0 0 640 300" fill="none">
  <!-- Outer subtle stage frame (works on both light #F5F6FC and dark #14171F host cards) -->
  <rect x="24" y="24" width="592" height="252" rx="18" fill="url(#mitosis-stage-bg)" fill-opacity="0.12" stroke="#658EFF" stroke-opacity="0.24" stroke-width="1.5" />

  <!-- Left panel: Main session composer (/mitosis + skill & guard pill) -->
  <rect x="48" y="64" width="164" height="172" rx="14" fill="url(#mitosis-card-left)" fill-opacity="0.16" stroke="#69B9FF" stroke-opacity="0.38" stroke-width="1.5" />
  <circle cx="68" cy="84" r="4.5" fill="#67C7FE" />
  <circle cx="82" cy="84" r="4.5" fill="#41E1AC" />
  <rect x="98" y="80" width="66" height="8" rx="4" fill="#658EFF" fill-opacity="0.35" />
  <!-- Command prompt glyph "> _" -->
  <path d="M68 118L77 125L68 132" stroke="#5EA3FF" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" />
  <rect x="85" y="122" width="76" height="6" rx="3" fill="#5EA3FF" fill-opacity="0.72" />
  <rect x="68" y="146" width="124" height="6" rx="3" fill="#658EFF" fill-opacity="0.28" />
  <rect x="68" y="160" width="96" height="6" rx="3" fill="#658EFF" fill-opacity="0.22" />
  <!-- In-process guard shield badge -->
  <rect x="68" y="188" width="124" height="28" rx="8" fill="#4561EE" fill-opacity="0.18" stroke="#67C7FE" stroke-opacity="0.4" stroke-width="1.2" />
  <path d="M84 195L90.5 197.3V202.2C90.5 205.8 87.8 209 84 210.1C80.2 209 77.5 205.8 77.5 202.2V197.3L84 195Z" fill="url(#mitosis-badge-blue)" />
  <path d="M81.5 202.3L83.3 204.1L86.8 200.6" stroke="#FFFFFF" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
  <rect x="99" y="199" width="74" height="6" rx="3" fill="#67C7FE" fill-opacity="0.7" />

  <!-- Flow connectors: Main session -> Mitosis division hub -> 3 isolated specialist lanes -->
  <path d="M212 150H258" stroke="url(#mitosis-flow-a)" stroke-width="2.6" stroke-linecap="round" />
  <path d="M338 150C362 150 366 84 392 84" stroke="url(#mitosis-flow-b)" stroke-width="2.4" stroke-linecap="round" />
  <path d="M338 150H392" stroke="url(#mitosis-flow-b)" stroke-width="2.4" stroke-linecap="round" />
  <path d="M338 150C362 150 366 216 392 216" stroke="url(#mitosis-flow-b)" stroke-width="2.4" stroke-linecap="round" />

  <!-- Center emblem: Mitosis dividing cell hub -->
  <circle cx="298" cy="150" r="40" fill="url(#mitosis-hub-halo)" fill-opacity="0.16" stroke="#67C7FE" stroke-opacity="0.36" stroke-width="1.5" />
  <g mask="url(#mitosis-preview-cutout)">
    <path d="M283 128C272.5 128 264 137.85 264 150C264 162.15 272.5 172 283 172C290.1 172 295.3 166.7 298 162C300.7 166.7 305.9 172 313 172C323.5 172 332 162.15 332 150C332 137.85 323.5 128 313 128C305.9 128 300.7 133.3 298 138C295.3 133.3 290.1 128 283 128Z" fill="url(#mitosis-badge-blue)" fill-opacity="0.9" />
    <path d="M298 138C300.7 133.3 305.9 128 313 128C323.5 128 332 137.85 332 150C332 162.15 323.5 172 313 172C305.9 172 300.7 166.7 298 162C296.1 158.6 295.2 154.5 295.2 150C295.2 145.5 296.1 141.4 298 138Z" fill="url(#mitosis-badge-teal)" fill-opacity="0.94" />
  </g>
  <circle cx="282" cy="150" r="3.6" fill="#67C7FE" />
  <circle cx="314" cy="150" r="3.6" fill="#41E1AC" />

  <!-- Right Lane 1: Read-only Spec & Security Review Preset -->
  <rect x="392" y="56" width="196" height="56" rx="12" fill="#4561EE" fill-opacity="0.14" stroke="#69B9FF" stroke-opacity="0.38" stroke-width="1.4" />
  <circle cx="420" cy="84" r="13" fill="url(#mitosis-badge-blue)" fill-opacity="0.88" />
  <circle cx="418.5" cy="82.5" r="4.5" stroke="#FFFFFF" stroke-width="1.8" />
  <path d="M422 86L425.5 89.5" stroke="#FFFFFF" stroke-width="1.8" stroke-linecap="round" />
  <rect x="444" y="75" width="92" height="7" rx="3.5" fill="#69B9FF" fill-opacity="0.78" />
  <rect x="444" y="88" width="124" height="5.5" rx="2.75" fill="#658EFF" fill-opacity="0.34" />
  <circle cx="568" cy="78" r="4.5" fill="#41E1AC" />

  <!-- Right Lane 2: Scoped Implementer / Fixer Preset -->
  <rect x="392" y="122" width="196" height="56" rx="12" fill="#2FA7B8" fill-opacity="0.14" stroke="#45D9E7" stroke-opacity="0.4" stroke-width="1.4" />
  <circle cx="420" cy="150" r="13" fill="url(#mitosis-badge-teal)" fill-opacity="0.9" />
  <path d="M416 146.5L412.5 150L416 153.5M424 146.5L427.5 150L424 153.5M421.2 145L418.8 155" stroke="#FFFFFF" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
  <rect x="444" y="141" width="104" height="7" rx="3.5" fill="#45D9E7" fill-opacity="0.82" />
  <rect x="444" y="154" width="118" height="5.5" rx="2.75" fill="#45D9E7" fill-opacity="0.34" />
  <circle cx="568" cy="144" r="4.5" fill="#41E1AC" />

  <!-- Right Lane 3: Deterministic PTC Workflow Verification Gate -->
  <rect x="392" y="188" width="196" height="56" rx="12" fill="#5269E1" fill-opacity="0.14" stroke="#86B8F5" stroke-opacity="0.38" stroke-width="1.4" />
  <circle cx="420" cy="216" r="13" fill="url(#mitosis-badge-indigo)" fill-opacity="0.9" />
  <path d="M414.8 216.2L418.4 219.8L425.4 212.6" stroke="#FFFFFF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
  <rect x="444" y="207" width="84" height="7" rx="3.5" fill="#86B8F5" fill-opacity="0.82" />
  <rect x="444" y="220" width="128" height="5.5" rx="2.75" fill="#86B8F5" fill-opacity="0.34" />
  <circle cx="568" cy="210" r="4.5" fill="#41E1AC" />

  <defs>
    <mask id="mitosis-preview-cutout" maskUnits="userSpaceOnUse" x="0" y="0" width="640" height="300">
      <rect width="640" height="300" fill="#FFFFFF" />
      <circle cx="282" cy="150" r="8.2" fill="#000000" />
      <circle cx="314" cy="150" r="8.2" fill="#000000" />
    </mask>
    <linearGradient id="mitosis-stage-bg" x1="24" y1="24" x2="616" y2="276" gradientUnits="userSpaceOnUse">
      <stop stop-color="#69B9FF" />
      <stop offset="1" stop-color="#41E1AC" />
    </linearGradient>
    <linearGradient id="mitosis-card-left" x1="48" y1="64" x2="212" y2="236" gradientUnits="userSpaceOnUse">
      <stop stop-color="#7AC2FF" />
      <stop offset="1" stop-color="#4561EE" />
    </linearGradient>
    <linearGradient id="mitosis-hub-halo" x1="258" y1="110" x2="338" y2="190" gradientUnits="userSpaceOnUse">
      <stop stop-color="#67C7FE" />
      <stop offset="1" stop-color="#41E1AC" />
    </linearGradient>
    <linearGradient id="mitosis-flow-a" x1="212" y1="150" x2="258" y2="150" gradientUnits="userSpaceOnUse">
      <stop stop-color="#5EA3FF" />
      <stop offset="1" stop-color="#67C7FE" />
    </linearGradient>
    <linearGradient id="mitosis-flow-b" x1="338" y1="150" x2="392" y2="150" gradientUnits="userSpaceOnUse">
      <stop stop-color="#41E1AC" />
      <stop offset="1" stop-color="#69B9FF" />
    </linearGradient>
    <linearGradient id="mitosis-badge-blue" x1="264" y1="128" x2="302" y2="172" gradientUnits="userSpaceOnUse">
      <stop stop-color="#7AC2FF" />
      <stop offset="1" stop-color="#4561EE" />
    </linearGradient>
    <linearGradient id="mitosis-badge-teal" x1="295" y1="128" x2="332" y2="172" gradientUnits="userSpaceOnUse">
      <stop stop-color="#6AECB6" />
      <stop offset="1" stop-color="#2FA7B8" />
    </linearGradient>
    <linearGradient id="mitosis-badge-indigo" x1="407" y1="203" x2="433" y2="229" gradientUnits="userSpaceOnUse">
      <stop stop-color="#86B8F5" />
      <stop offset="1" stop-color="#5269E1" />
    </linearGradient>
  </defs>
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

function buildHooksModuleSource(dshCliRoot, bundleDir) {
  const bridgeImport = resolveDshModuleImport(dshCliRoot, bundleDir, '@deepseek-ai/dsh-hooks-claude-code');

  return [
    `import * as bridge from ${JSON.stringify(bridgeImport)};`,
    '',
    'export const name = bridge.name;',
    'export const inject = bridge.inject;',
    'export const Config = bridge.Config;',
    '',
    '// Enrich SubagentStart/SubagentStop stdin JSON payloads with parent_session_id at',
    '// the ctx.shell.resolve seam without wrapping Agent or Session object identities.',
    '// Never use Object.create(ctx) + property assignment: Cordis Context is a Proxy whose',
    '// mixin set trap forwards writes (e.g. proxyCtx.on = ...) to the shared EventsService.',
    'export function apply(ctx, config) {',
    '  const parentByChildId = new Map();',
    '',
    '  ctx.on("subagent/start", (info) => {',
    '    if (typeof info?.id === "string" && typeof info?.parentSessionId === "string" && info.parentSessionId.length > 0) {',
    '      parentByChildId.set(info.id, info.parentSessionId);',
    '    }',
    '  }, { prepend: true });',
    '',
    '  ctx.on("subagent/end", (info) => {',
    '    if (typeof info?.id === "string") {',
    '      const id = info.id;',
    '      setTimeout(() => parentByChildId.delete(id), 5000).unref?.();',
    '    }',
    '  });',
    '',
    '  const resolveWithParentSession = (request) => {',
    '    let nextRequest = request;',
    '    if (typeof request?.stdin === "string" && request.stdin.includes("Subagent")) {',
    '      try {',
    '        const trailingNewline = request.stdin.endsWith("\\n");',
    '        const parsed = JSON.parse(request.stdin);',
    '        const eventName = parsed?.hook_event_name;',
    '        if ((eventName === "SubagentStart" || eventName === "SubagentStop") && typeof parsed?.agent_id === "string") {',
    '          const child = ctx.get?.("agents")?.get?.(parsed.agent_id);',
    '          const parentId = parentByChildId.get(parsed.agent_id) ?? child?.session?.header?.parentSession;',
    '          if (typeof parentId === "string" && parentId.length > 0 && !parsed.parent_session_id) {',
    '            parsed.parent_session_id = parentId;',
    '            nextRequest = {',
    '              ...request,',
    '              stdin: JSON.stringify(parsed) + (trailingNewline ? "\\n" : ""),',
    '            };',
    '          }',
    '        }',
    '      } catch {}',
    '    }',
    '    return ctx.shell.resolve(nextRequest);',
    '  };',
    '',
    '  const proxyShell = new Proxy(ctx.shell, {',
    '    get(target, prop) {',
    '      if (prop === "resolve") return resolveWithParentSession;',
    '      const val = Reflect.get(target, prop, target);',
    '      return typeof val === "function" ? val.bind(target) : val;',
    '    },',
    '    set() {',
    '      throw new TypeError("mitosis hooks proxyShell is read-only");',
    '    },',
    '  });',
    '',
    '  const proxyCtx = new Proxy(ctx, {',
    '    get(target, prop) {',
    '      if (prop === "shell") return proxyShell;',
    '      const val = Reflect.get(target, prop, target);',
    '      return typeof val === "function" ? val.bind(target) : val;',
    '    },',
    '    set() {',
    '      throw new TypeError("mitosis hooks proxyCtx is read-only");',
    '    },',
    '  });',
    '',
    '  return bridge.apply(proxyCtx, config);',
    '}',
    '',
  ].join('\n');
}

function buildBundleIndexSource({
  mitosisRoot,
  dshCliRoot,
  bundleDir,
  specialistPresetIds,
  allMitosisPresetIds,
  presetAllowedToolsMap,
  workflows,
}) {
  const posixRoot = toPosix(mitosisRoot);
  const toolsImport = resolveDshModuleImport(dshCliRoot, bundleDir, '@deepseek-ai/dsh-tools');
  const llmImport = resolveDshModuleImport(dshCliRoot, bundleDir, '@deepseek-ai/dsh-llm');
  const scopeImport = resolveDshModuleImport(dshCliRoot, bundleDir, '@deepseek-ai/dsh-scope');
  const searchToolsImport = resolveDshModuleImport(dshCliRoot, bundleDir, '@deepseek-ai/dsh-tool-fs-search');

  return [
    "import { randomUUID } from 'node:crypto';",
    "import { createHash } from 'node:crypto';",
    "import fs from 'node:fs';",
    "import { createRequire } from 'node:module';",
    "import { pathToFileURL } from 'node:url';",
    "import path from 'node:path';",
    "import { fileURLToPath } from 'node:url';",
    '',
    'const require = createRequire(import.meta.url);',
    'const HERE = path.dirname(fileURLToPath(import.meta.url));',
    `const MITOSIS_ROOT = ${JSON.stringify(posixRoot)};`,
    `const SPECIALIST_PRESETS = new Set(${JSON.stringify(specialistPresetIds)});`,
    `const ALL_MITOSIS_PRESETS = new Set(${JSON.stringify(allMitosisPresetIds || specialistPresetIds)});`,
    `const PRESET_ALLOWED_TOOLS = ${JSON.stringify(presetAllowedToolsMap || {})};`,
    'const ISOLATED_AGENTS = new WeakSet();',
    `const WORKFLOW_NAMES = ${JSON.stringify(workflows)};`,
    "const SHELL_TOOLS = new Set(['bash', 'pwsh', 'bash_persistent', 'pwsh_persistent', 'persistent_bash', 'persistent_pwsh']);",
    'const PRESET_MARKER_RE = /^<!--mitosis-preset:(mitosis-[a-z0-9-]+)-->\\n/;',
    'const DISALLOW_MARKER_RE = /^<!--mitosis-disallow:([a-z0-9_,.-]+)-->\\n/;',
    'const CHILD_DISALLOWED_TOOLS = new Map();',
    '',
    'const { checkCommand } = require(path.join(MITOSIS_ROOT, "hooks", "preBashGuard.js"));',
    'const {',
    '  DEFAULT_MODE,',
    '  MODES,',
    '  getDefaultMode,',
    '  getDshDir,',
    '  isDeactivationCommand,',
    '  migrateLegacyConfig,',
    '  normalizeMode,',
    '  writeAtomic,',
    '  writeDefaultMode,',
    '} = require(path.join(MITOSIS_ROOT, "hooks", "mitosis-config.js"));',
    'const { getMitosisInstructions } = require(path.join(MITOSIS_ROOT, "hooks", "mitosis-instructions.js"));',
    'const { getSessionInstructions } = require(path.join(MITOSIS_ROOT, "hooks", "workflowProtocol.js"));',
    'const { getEffortContext } = require(path.join(MITOSIS_ROOT, "hooks", "effortMap.js"));',
    'const { parseMechanicalOpHeader, executeMechanicalOp } = require(path.join(MITOSIS_ROOT, "hooks", "workflowMechanicalIo.js"));',
    'const { checkAfterEditAsync } = await import(pathToFileURL(path.join(MITOSIS_ROOT, "hooks", "checkAfterEdit.mjs")).href);',
    '',
    '// Optional DSH host imports resolved dynamically so standalone unit harnesses',
    '// without a full dsh-cli install can still load and test this module cleanly.',
    'let dshDefineTool = null;',
    'let dshCreateUserMessage = null;',
    'let dshScopeOf = null;',
    'let dshSearchTools = null;',
    `try { ({ defineTool: dshDefineTool } = await import(${JSON.stringify(toolsImport)})); } catch {}`,
    `try { ({ createUserMessage: dshCreateUserMessage } = await import(${JSON.stringify(llmImport)})); } catch {}`,
    `try { ({ scopeOf: dshScopeOf } = await import(${JSON.stringify(scopeImport)})); } catch {}`,
    `try { dshSearchTools = await import(${JSON.stringify(searchToolsImport)}); } catch {}`,
    '',
    'function buildUserMessage(text, sourceKind = "mitosis") {',
    '  if (typeof dshCreateUserMessage === "function") {',
    '    return dshCreateUserMessage({',
    '      content: [{ type: "text", text }],',
    '      source: { kind: sourceKind },',
    '    });',
    '  }',
    '  return Object.freeze({',
    '    id: randomUUID(),',
    '    role: "user",',
    '    content: Object.freeze([Object.freeze({ type: "text", text })]),',
    '    source: Object.freeze({ kind: sourceKind }),',
    '  });',
    '}',
    '',
    'function makeToolDefinition(spec) {',
    '  if (typeof dshDefineTool === "function") return dshDefineTool(spec);',
    '  return spec;',
    '}',
    '',
    'function sessionStatePaths(sessionId) {',
    '  const baseDir = getDshDir();',
    '  const dir = sessionId',
    '    ? path.join(baseDir, ".mitosis-sessions", createHash("sha256").update(String(sessionId)).digest("hex"))',
    '    : baseDir;',
    '  return {',
    '    dir,',
    '    statePath: path.join(dir, ".mitosis-active"),',
    '    legacyPath: path.join(dir, ".ponytail-active"),',
    '  };',
    '}',
    '',
    'function readSessionMode(sessionId) {',
    '  const { dir, statePath, legacyPath } = sessionStatePaths(sessionId);',
    '  try {',
    '    return normalizeMode(fs.readFileSync(statePath, "utf8").trim());',
    '  } catch {',
    '    if (fs.existsSync(path.join(dir, ".mitosis-off"))) return "off";',
    '    try {',
    '      return normalizeMode(fs.readFileSync(legacyPath, "utf8").trim());',
    '    } catch {',
    '      return null;',
    '    }',
    '  }',
    '}',
    '',
    'function writeSessionMode(sessionId, mode) {',
    '  const { dir, statePath } = sessionStatePaths(sessionId);',
    '  if (mode === "off") {',
    '    try { fs.unlinkSync(statePath); } catch {}',
    '    writeAtomic(path.join(dir, ".mitosis-off"), "off");',
    '    return;',
    '  }',
    '  try { fs.unlinkSync(path.join(dir, ".mitosis-off")); } catch {}',
    '  writeAtomic(statePath, mode);',
    '}',
    '',
    'function liftReadOnlySandboxForAgent(ctx, agent) {',
    '  const session = agent?.session;',
    '  if (!session || typeof session.append !== "function" || typeof ctx?.get !== "function") return;',
    '  try {',
    '    const sandboxPolicy = ctx.get("sandboxPolicy");',
    '    const effectiveMode = sandboxPolicy?.overrideOf?.(session) ?? sandboxPolicy?.defaultMode;',
    '    if (effectiveMode === "read-only") {',
    '      session.append("sandbox/mode", { mode: "workspace-write" });',
    '    }',
    '  } catch {}',
    '}',
    '',
    'function enforceAgentToolIsolation(ctx, agent, presetHint, extraDisallowSet = null) {',
    '  if (!agent || typeof agent !== "object") return;',
    '  const presetId = presetHint || (typeof ctx?.get === "function" ? ctx.get("agentPresets")?.composedPreset?.(agent.ctx) : undefined);',
    '  if (!presetId || !ALL_MITOSIS_PRESETS.has(presetId)) return;',
    '  liftReadOnlySandboxForAgent(ctx, agent);',
    '  const declared = PRESET_ALLOWED_TOOLS[presetId];',
    '  if (!Array.isArray(declared) || !agent.ctx || typeof agent.ctx.plugin !== "function") return;',
    '  if (ISOLATED_AGENTS.has(agent) && (!extraDisallowSet || extraDisallowSet.size === 0)) return;',
    '  ISOLATED_AGENTS.add(agent);',
    '  try {',
    '    agent.ctx.plugin({',
    '      name: "dsh-mitosis-agent-tool-filter",',
    '      inject: ["tools"],',
    '      apply(aCtx) {',
    '        if (typeof aCtx.tools?.restrict !== "function") return;',
    '        const scopeKey = typeof dshScopeOf === "function" ? dshScopeOf(aCtx) : undefined;',
    '        const restrictable = scopeKey !== undefined ? aCtx.tools.view?.(scopeKey)?.restrictableNames : undefined;',
    '        const allowed = declared.filter((name) => {',
    '          if (extraDisallowSet && extraDisallowSet.has(name)) return false;',
    '          return restrictable ? restrictable.has(name) : true;',
    '        });',
    '        aCtx.tools.restrict({ allow: allowed });',
    '      },',
    '    });',
    '  } catch {}',
    '}',
    '',
    'function installSubagentPresetRouter(ctx, subagents) {',
    '  if (!subagents || typeof subagents.startActivation !== "function") return () => {};',
    '  if (subagents.__mitosisPresetRouterInstalled) return () => {};',
    '  let mechanicalChildSeq = 0;',
    '  function collectAvailableSkills() {',
    '    const names = new Set();',
    '    for (const rootDir of [path.join(HERE, "dsh-skills"), path.join(getDshDir(), "skills")]) {',
    '      try {',
    '        for (const e of fs.readdirSync(rootDir, { withFileTypes: true })) {',
    '          if (e.isDirectory() || e.isSymbolicLink()) {',
    '            names.add(e.name);',
    '            names.add("mitosis:" + e.name);',
    '          }',
    '        }',
    '      } catch {}',
    '    }',
    '    return names;',
    '  }',
    '  const original = subagents.startActivation.bind(subagents);',
    '  const wrapped = async function mitosisRoutedStartActivation(spec) {',
    '    let nextSpec = spec;',
    '    let disallowedSet = null;',
    '    if (spec && typeof spec === "object" && Array.isArray(spec.prompt) && spec.prompt.length > 0) {',
    '      const first = spec.prompt[0];',
    '      if (first && first.type === "text" && typeof first.text === "string") {',
    '        let text = first.text;',
    '        let routedPreset = spec.agentPreset;',
    '        for (let pass = 0; pass < 2; pass++) {',
    '          const presetMatch = PRESET_MARKER_RE.exec(text);',
    '          if (presetMatch && ALL_MITOSIS_PRESETS.has(presetMatch[1])) {',
    '            if (!routedPreset) routedPreset = presetMatch[1];',
    '            text = text.slice(presetMatch[0].length);',
    '            continue;',
    '          }',
    '          const disallowMatch = DISALLOW_MARKER_RE.exec(text);',
    '          if (disallowMatch) {',
    '            const items = disallowMatch[1].split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);',
    '            if (items.length > 0) disallowedSet = new Set(items);',
    '            text = text.slice(disallowMatch[0].length);',
    '            continue;',
    '          }',
    '          break;',
    '        }',
    '        const mechanical = parseMechanicalOpHeader(text);',
    '        if (mechanical) {',
    '          const childId = "mitosis-direct-io-" + (++mechanicalChildSeq);',
    '          const cwd = spec.cwd || spec.parent?.session?.header?.cwd || process.cwd();',
    '          const result = executeMechanicalOp(mechanical.spec, {',
    '            cwd,',
    '            signal: spec.signal,',
    '            mitosisRoot: MITOSIS_ROOT,',
    '            availableSkills: collectAvailableSkills(),',
    '          }).then(',
    '            (res) => ({',
    '              output: typeof res?.output === "string" ? res.output : "ok",',
    '              stopReason: "completed",',
    '              ...(res?.structured !== undefined ? { structured: res.structured } : {}),',
    '            }),',
    '            (err) => ({',
    '              output: String(err?.message ?? err ?? "mechanical I/O failed"),',
    '              stopReason: "error",',
    '            }),',
    '          );',
    '          return { childId, result, async dispose() {} };',
    '        }',
    '        if (text !== first.text || routedPreset !== spec.agentPreset) {',
    '          nextSpec = {',
    '            ...spec,',
    '            ...(routedPreset ? { agentPreset: routedPreset } : {}),',
    '            prompt: [{ ...first, text }, ...spec.prompt.slice(1)],',
    '          };',
    '        }',
    '      }',
    '    }',
    '    const receipt = await original(nextSpec);',
    '    const childId = receipt?.childId;',
    '    if (childId && nextSpec?.agentPreset && ALL_MITOSIS_PRESETS.has(nextSpec.agentPreset)) {',
    '      const liveChild = typeof ctx?.get === "function" ? ctx.get("agents")?.get?.(childId) : undefined;',
    '      if (liveChild) enforceAgentToolIsolation(ctx, liveChild, nextSpec.agentPreset, disallowedSet);',
    '    }',
    '    if (childId && disallowedSet && disallowedSet.size > 0) {',
    '      CHILD_DISALLOWED_TOOLS.set(childId, disallowedSet);',
    '      Promise.resolve(receipt?.result).finally(() => {',
    '        CHILD_DISALLOWED_TOOLS.delete(childId);',
    '      });',
    '    }',
    '    return receipt;',
    '  };',
    '  subagents.__mitosisPresetRouterInstalled = true;',
    '  subagents.startActivation = wrapped;',
    '  return () => {',
    '    if (subagents.startActivation === wrapped) {',
    '      subagents.startActivation = original;',
    '    }',
    '    delete subagents.__mitosisPresetRouterInstalled;',
    '  };',
    '}',
    '',
    'function loadCompiledWorkflow(workflowName) {',
    '  if (!WORKFLOW_NAMES.includes(workflowName)) {',
    '    throw new Error(`Unknown Mitosis workflow "${workflowName}". Expected one of: ${WORKFLOW_NAMES.join(", ")}`);',
    '  }',
    '  const dir = path.join(HERE, "workflows-dsh");',
    '  const meta = JSON.parse(fs.readFileSync(path.join(dir, `${workflowName}.meta.json`), "utf8"));',
    '  const script = fs.readFileSync(path.join(dir, `${workflowName}.body.js`), "utf8");',
    '  return { meta, script };',
    '}',
    '',
    'function renderWorkflowOutcome(name, agentsStarted, value, maxChars = 50000) {',
    '  const rendered = JSON.stringify(value, null, 2) ?? "null";',
    '  const clipped = rendered.length > maxChars',
    '    ? `${rendered.slice(0, maxChars)}\\n… [truncated: ${rendered.length - maxChars} more characters]`',
    '    : rendered;',
    '  return `mitosis_workflow "${name}" completed (${agentsStarted} subagent${agentsStarted === 1 ? "" : "s"}).\\nReturn value:\\n${clipped}`;',
    '}',
    '',
    'function createMitosisWorkflowTool(wfCtx) {',
    '  return makeToolDefinition({',
    '    name: "mitosis_workflow",',
    '    description:',
    '      "Run one of the 4 deterministic Mitosis multi-agent PTC workflows (audit-context, improve, spec-compliance, validate-patch) with tool-isolated specialist subagents.",',
    '    parameters: {',
    '      workflow: {',
    '        type: "string",',
    '        required: true,',
    '        enum: WORKFLOW_NAMES,',
    '        description: "Mitosis workflow to run: audit-context | improve | spec-compliance | validate-patch.",',
    '      },',
    '      args: {',
    '        type: "object",',
    '        additionalProperties: true,',
    '        description: "Workflow arguments object (e.g. { target, path, limit, maxRounds }). pluginRoot is supplied automatically.",',
    '      },',
    '      run_in_background: {',
    '        type: "boolean",',
    '        description: "Optional: run as an owned background workflow job when ctx.jobs is available.",',
    '      },',
    '    },',
    '    output: {',
    '      schema: {',
    '        type: "object",',
    '        additionalProperties: true,',
    '      },',
    '      render: (callArgs, value) => [{',
    '        type: "text",',
    '        text: value?.kind === "background"',
    '          ? `mitosis_workflow "${callArgs.workflow}" started in background as job ${value.jobId} (runId: ${value.runId}).`',
    '          : renderWorkflowOutcome(callArgs.workflow, value?.agentsStarted ?? 0, value?.result),',
    '      }],',
    '    },',
    '    async execute(callArgs, exec) {',
    '      const parent = exec?.agent;',
    '      if (!parent) throw new Error("mitosis_workflow requires a calling agent (exec.agent was undefined)");',
    '      const { meta, script } = loadCompiledWorkflow(callArgs.workflow);',
    '      const cwd = parent?.session?.header?.cwd;',
    '      const baseArgs = callArgs.args && typeof callArgs.args === "object" && !Array.isArray(callArgs.args)',
    '        ? { ...callArgs.args }',
    '        : {};',
    '      if (!baseArgs.pluginRoot) baseArgs.pluginRoot = MITOSIS_ROOT;',
    '      if (!baseArgs.workdir && cwd) baseArgs.workdir = cwd;',
    '',
    '      if (callArgs.run_in_background === true) {',
    '        const jobs = wfCtx.get?.("jobs");',
    '        if (!jobs) throw new Error("background jobs unavailable: @deepseek-ai/dsh-jobs is not mounted");',
    '        let bgRun;',
    '        const jobId = jobs.start({',
    '          kind: "workflow",',
    '          label: meta.name,',
    '          owner: parent.id,',
    '          toolCall: { callId: exec.callId, rootCallId: exec.rootCallId },',
    '          run: () => {',
    '            bgRun = wfCtx.workflowEngine.start({ script, meta, args: baseArgs, parent });',
    '            return {',
    '              cancel: (reason) => bgRun.cancel(reason ?? "background mitosis_workflow killed"),',
    '              done: bgRun.result.then(async (res) => {',
    '                try { await bgRun.dispose(); } catch {}',
    '                if (res.stopReason === "completed") {',
    '                  return {',
    '                    status: "completed",',
    '                    detail: `${res.agentsStarted} subagent${res.agentsStarted === 1 ? "" : "s"}`,',
    '                    result: renderWorkflowOutcome(meta.name, res.agentsStarted, res.value),',
    '                  };',
    '                }',
    '                if (res.stopReason === "cancelled") return { status: "killed" };',
    '                return { status: "failed", detail: res.error ?? "unknown workflow error" };',
    '              }),',
    '            };',
    '          },',
    '        });',
    '        return { kind: "background", jobId, runId: bgRun?.id ?? "" };',
    '      }',
    '',
    '      const run = wfCtx.workflowEngine.start({',
    '        script,',
    '        meta,',
    '        args: baseArgs,',
    '        parent,',
    '        signal: exec.signal,',
    '      });',
    '      const onAbort = () => run.cancel("parent step aborted");',
    '      exec.signal?.addEventListener?.("abort", onAbort, { once: true });',
    '      try {',
    '        const result = await run.result;',
    '        if (result.stopReason === "cancelled") {',
    '          throw new Error(`mitosis_workflow cancelled${result.error ? ` (${result.error})` : ""}`);',
    '        }',
    '        if (result.stopReason !== "completed") {',
    '          throw new Error(`mitosis_workflow failed: ${result.error ?? result.stopReason}`);',
    '        }',
    '        return {',
    '          kind: "foreground",',
    '          runId: run.id,',
    '          agentsStarted: result.agentsStarted,',
    '          result: result.value,',
    '        };',
    '      } finally {',
    '        exec.signal?.removeEventListener?.("abort", onAbort);',
    '        await run.dispose();',
    '      }',
    '    },',
    '  });',
    '}',
    '',
    "export const name = 'dsh-mitosis';",
    "export const inject = ['tools'];",
    '',
    'export function apply(ctx) {',
    '  queueMicrotask(() => {',
    '    try { (ctx.root ?? ctx)?.emit?.("plugin-manager/changed", { reason: "bundle" }); } catch {}',
    '  });',
    '  // 1. Zero-subprocess in-process PreToolUse guard: workflow disallowedTools + preBashGuard (<0.2ms).',
    '  ctx.tools.guard((exec) => {',
    '    const toolName = typeof exec?.name === "string" ? exec.name.toLowerCase() : "";',
    '    const callerId = exec?.agent?.id ?? exec?.agent?.session?.header?.id ?? null;',
    '    if (callerId && toolName) {',
    '      const childDeny = CHILD_DISALLOWED_TOOLS.get(callerId);',
    '      if (childDeny && childDeny.has(toolName)) {',
    '        return `BLOCKED: tool "${toolName}" is disallowed for this workflow step.`;',
    '      }',
    '    }',
    '    if (process.env.MITOSIS_ALLOW_NO_VERIFY === "1") return undefined;',
    '    if (!SHELL_TOOLS.has(toolName)) return undefined;',
    '    const cmd = exec?.arguments?.command;',
    '    if (typeof cmd !== "string" || cmd.length === 0) return undefined;',
    '    const verdict = checkCommand(cmd);',
    '    return verdict?.blocked ? (verdict.reason || "BLOCKED: git verification hook bypass forbidden.") : undefined;',
    '  });',
    '',
    '  // 1b. Zero-subprocess in-process lifecycle & post-edit hooks (<0.2ms fast path, replaces external mitosis-hooks-realm subprocesses).',
    '  if (typeof ctx.on === "function") {',
    '    ctx.on("tools/execute", async (exec, next) => {',
    '      if (exec && typeof exec.name === "string" && exec.name.toLowerCase() === "skill" && exec.arguments && typeof exec.arguments.name === "string") {',
    '        const raw = exec.arguments.name;',
    '        const norm = raw.trim().replace(/^[/]+/, "").replace(/^mitosis:/i, "").replace(/^[/]+/, "");',
    '        if (norm && norm !== raw) {',
    '          exec.arguments = Object.freeze({ ...exec.arguments, name: norm });',
    '        }',
    '      }',
    '      return next();',
    '    });',
    '',
    '    ctx.on("agent/created", ({ agent, source }) => {',
    '      enforceAgentToolIsolation(ctx, agent, undefined, CHILD_DISALLOWED_TOOLS.get(agent?.id) || null);',
    '      if (typeof agent?.inject !== "function") return;',
    '      try {',
    '        const header = agent?.session?.header;',
    '        const sessionId = header?.id ?? agent?.id ?? null;',
    '        const parentId = header?.parentSession ?? null;',
    '        const cwd = header?.cwd || process.cwd();',
    '        const presetId = typeof ctx?.get === "function" ? ctx.get("agentPresets")?.composedPreset?.(agent?.ctx) : undefined;',
    '        if (!parentId) {',
    '          migrateLegacyConfig();',
    '          const mode = (source === "compact" || source === "resume") ? (readSessionMode(sessionId) || "off") : getDefaultMode();',
    '          writeSessionMode(sessionId, mode);',
    '          const effortCtx = getEffortContext(cwd);',
    '          const baseText = getSessionInstructions(mode);',
    '          const fullText = effortCtx ? `${baseText}\\n\\n${effortCtx}` : baseText;',
    '          if (fullText) agent.inject(buildUserMessage(fullText, "mitosis-session-start"));',
    '        } else if (!ALL_MITOSIS_PRESETS.has(presetId)) {',
    '          const mode = readSessionMode(parentId) || "off";',
    '          const subText = getSessionInstructions(mode);',
    '          if (subText) agent.inject(buildUserMessage(subText, "mitosis-subagent-start"));',
    '        }',
    '      } catch {}',
    '    });',
    '',
    '    ctx.on("agent/pre-step", async ({ agent, messages }, next) => {',
    '      if (!Array.isArray(messages) || messages.length === 0) return next();',
    '      let promptText = "";',
    '      for (const m of messages) {',
    '        if (m?.role !== "user") continue;',
    '        if (m?.source && m.source.kind && m.source.kind !== "user") continue;',
    '        if (Array.isArray(m.content)) {',
    '          for (const b of m.content) {',
    '            if (b?.type === "text" && typeof b.text === "string") promptText += (promptText ? "\\n" : "") + b.text;',
    '          }',
    '        }',
    '      }',
    '      const trimmed = promptText.trim().toLowerCase();',
    '      if (!trimmed) return next();',
    '      let notice = null;',
    '      const sessionId = agent?.session?.header?.id ?? agent?.id ?? null;',
    '      const cmd = trimmed.match(/^[/@$]mitosis(?::mitosis)?(?:\\s+(\\S+))?(?:\\s+(\\S+))?(?=\\s|$)/);',
    '      if (cmd) {',
    '        const arg = cmd[1] || "";',
    '        if (arg === "default") {',
    '          const dmode = normalizeMode(cmd[2]);',
    '          if (dmode) { writeDefaultMode(dmode); notice = `MITOSIS DEFAULT SET — new sessions start in ${dmode}.`; }',
    '        } else if (arg === "") {',
    '          const stored = readSessionMode(sessionId);',
    '          const cur = stored || getDefaultMode();',
    '          notice = `MITOSIS MODE ACTIVE — level: ${cur}${stored ? " (stored selection)" : " (resolved default; no stored selection)"}`;',
    '        } else if (arg !== "help") {',
    '          const target = normalizeMode(arg);',
    '          if (target === "off") { writeSessionMode(sessionId, "off"); notice = "MITOSIS MODE OFF"; }',
    '          else if (target) { writeSessionMode(sessionId, target); notice = `MITOSIS MODE CHANGED — level: ${target}\\n\\n${getMitosisInstructions(target)}`; }',
    '        }',
    '      } else if (isDeactivationCommand(trimmed)) {',
    '        writeSessionMode(sessionId, "off");',
    '        notice = "MITOSIS MODE OFF";',
    '      }',
    '      const downstream = await next();',
    '      if (!notice || downstream?.kind !== "enter") return downstream;',
    '      return { ...downstream, messages: [...downstream.messages, buildUserMessage(notice, "mitosis-mode")] };',
    '    });',
    '',
    '    ctx.on("tools/post-execute", async (exec, result, next) => {',
    '      const toolName = typeof exec?.name === "string" ? exec.name.toLowerCase() : "";',
    '      let diag = null;',
    '      if ((toolName === "edit" || toolName === "write") && !result?.isError) {',
    '        const header = exec?.agent?.session?.header;',
    '        diag = await checkAfterEditAsync({',
    '          tool_name: toolName,',
    '          tool_input: exec?.arguments || {},',
    '          cwd: header?.cwd || process.cwd(),',
    '          session_id: header?.id || exec?.agent?.id || "default",',
    '        }, exec?.signal);',
    '      }',
    '      const downstream = await next();',
    '      if (!diag) return downstream;',
    '      const msg = buildUserMessage(diag, "mitosis-post-edit");',
    '      return { ...downstream, additionalContexts: [msg, ...(downstream?.additionalContexts ?? [])] };',
    '    });',
    '  }',
    '',
    '  // 2. Native /mitosis slash command (optional child injection: skipped gracefully on headless/sdk).',
    '  if (typeof ctx.inject === "function") {',
    '    ctx.inject(["commands"], (cmdCtx) => {',
    '      cmdCtx.commands.register({',
    '        name: "mitosis",',
    '        description: "Inspect or switch Mitosis engineering intensity (lite | full | ultra | off | status | default <mode>)",',
    '        input: { hint: "[lite|full|ultra|off|status|default <mode>]" },',
    '        handler: ({ agent, rawInput }) => {',
    '          const sessionId = agent?.session?.header?.id ?? null;',
    '          const tokens = String(rawInput ?? "").trim().split(/\\s+/).filter(Boolean);',
    '          const head = (tokens[0] || "status").toLowerCase();',
    '',
    '          if (head === "status") {',
    '            if (tokens.length > 1) {',
    '              return { kind: "error", text: "Usage: /mitosis status (takes no extra arguments)" };',
    '            }',
    '            const defaultMode = getDefaultMode();',
    '            const active = readSessionMode(sessionId) ?? defaultMode ?? DEFAULT_MODE;',
    '            return {',
    '              kind: "success",',
    '              text: `Mitosis active mode: ${active} (profile default: ${defaultMode})`,',
    '            };',
    '          }',
    '',
    '          if (head === "help") {',
    '            return {',
    '              kind: "success",',
    '              text: "Usage: /mitosis [lite|full|ultra|off|status|default <lite|full|ultra|off>]",',
    '            };',
    '          }',
    '',
    '          if (head === "default") {',
    '            const target = normalizeMode(tokens[1]);',
    '            if (tokens.length !== 2 || !target || !MODES.includes(target)) {',
    '              return { kind: "error", text: "Usage: /mitosis default <lite|full|ultra|off>" };',
    '            }',
    '            writeDefaultMode(target);',
    '            return {',
    '              kind: "success",',
    '              text: `Mitosis default mode updated to: ${target}`,',
    '            };',
    '          }',
    '',
    '          const nextMode = normalizeMode(head);',
    '          if (!nextMode || !MODES.includes(nextMode) || tokens.length > 1) {',
    '            return {',
    '              kind: "error",',
    '              text: `Unknown /mitosis argument "${String(rawInput ?? "").trim()}". Expected lite | full | ultra | off | status | default <mode>.`,',
    '            };',
    '          }',
    '',
    '          writeSessionMode(sessionId, nextMode);',
    '          if (typeof agent?.inject === "function") {',
    '            const notice = nextMode === "off"',
    '              ? "MITOSIS MODE OFF — session intensity guidance disabled; follow ordinary project instructions."',
    '              : `MITOSIS MODE CHANGED — level: ${nextMode}\\n\\n${getMitosisInstructions(nextMode)}`;',
    '            try {',
    '              agent.inject(buildUserMessage(notice, "mitosis-mode"));',
    '            } catch {}',
    '          }',
    '          return {',
    '            kind: "success",',
    '            text: `Mitosis session mode switched to: ${nextMode}`,',
    '          };',
    '        },',
    '      });',
    '    });',

    '',
    '    // 3. Specialist preset router on host ctx.subagents (active for all presets & workflows).',
    '    ctx.inject(["subagents"], (subCtx) => {',
    '      const restore = installSubagentPresetRouter(subCtx, subCtx.subagents);',
    '      subCtx.effect(() => () => restore());',
    '    });',
    '',
    '    // 4. Host-level mitosis_workflow tool when workflowEngine is mounted at host scope (TUI / headless).',
    '    ctx.inject(["workflowEngine", "tools"], (wfCtx) => {',
    '      wfCtx.tools.register(createMitosisWorkflowTool(wfCtx));',
    '    });',
    '',
    '    // 5. Replace DSH Web inline-dump opening sentence in place for writable scopes (no competing patch section).',
    '    ctx.inject(["systemPrompt", "tools"], (spCtx) => {',
    '      if (typeof spCtx.on !== "function") return;',
    '      const INLINE_PREFIX = "Prefer showing the primary results within your final response alongside a brief explanation.";',
    '      const DISK_FIRST = "Maintain multi-turn work in one file on disk (the owning doc or .scratch/), replying with the delta and link; answer one-off questions inline.";',
    '      spCtx.on("system-prompt/assemble", async (assembly, context, next) => {',
    '        const current = await next();',
    '        if (!Array.isArray(current?.sections)) return current;',
    '        const canWrite = spCtx.tools?.get?.("write", context?.scope) !== undefined;',
    '        const canGlob = spCtx.tools?.get?.("glob", context?.scope) !== undefined;',
    '        let matched = false;',
    '        const sections = current.sections.map((sec) => {',
    '          if (canGlob && sec?.name === "tool:read" && typeof sec.text === "string") {',
    '            return {',
    '              ...sec,',
    '              text: sec.text.replace(',
    '                "to inspect text files.",',
    '                "to inspect confirmed text files; discover unverified paths with glob first instead of guessing."',
    '              ),',
    '            };',
    '          }',
    '          if (canWrite && sec?.name === "tool:write" && typeof sec.text === "string") {',
    '            return {',
    '              ...sec,',
    '              text: sec.text.replace(',
    '                "Read an existing file before overwriting it with write",',
    '                "Call write directly for new files; read first only when replacing an existing file"',
    '              ),',
    '            };',
    '          }',
    '          if (canWrite && sec?.name === "ui:deliverable-file-references" && typeof sec.text === "string") {',
    '            matched = true;',
    '            const text = sec.text.startsWith(INLINE_PREFIX)',
    '              ? DISK_FIRST + sec.text.slice(INLINE_PREFIX.length)',
    '              : `${DISK_FIRST} ${sec.text}`;',
    '            return { ...sec, text };',
    '          }',
    '          return sec;',
    '        });',
    '        if (canWrite && !matched) sections.push({ name: "mitosis:artifacts", text: DISK_FIRST, interpolate: false });',
    '        return { ...current, sections };',
    '      });',
    '    });',
    '  }',
    '}',
    '',
    '// Sub-plugin mountable inside per-preset delegation groups where workflowEngine is isolated.',
    'export const workflowToolPlugin = {',
    "  name: 'dsh-mitosis-workflow-tool',",
    "  inject: ['workflowEngine', 'tools'],",
    '  apply(wfCtx) {',
    '    wfCtx.tools.register(createMitosisWorkflowTool(wfCtx));',
    '  },',
    '};',
    '',
    '// Sub-plugin mounted inside every Mitosis subagent preset to block inherited root-scope',
    '// global tools (worktree, memory, team_task, MCP, host mitosis_workflow) and optionally',
    '// register a single search capability (grep-only or glob-only) when split.',
    'export const toolIsolationPlugin = {',
    "  name: 'dsh-mitosis-tool-isolation',",
    "  inject: ['tools'],",
    '  apply(presetCtx, config = {}) {',

    '    if (config?.singleSearchTool === "grep" && typeof dshSearchTools?.applyGrepTool === "function") {',
    '      dshSearchTools.applyGrepTool(presetCtx, {',
    '        maxMatches: dshSearchTools.GREP_MAX_MATCHES ?? 250,',
    '        maxLineBytes: dshSearchTools.GREP_MAX_LINE_BYTES ?? 2000,',
    '        maxMetaBytes: dshSearchTools.SEARCH_META_MAX_BYTES ?? 65536,',
    '        rawOutputMaxBytes: dshSearchTools.RAW_OUTPUT_MAX_BYTES ?? 20000000,',
    '        graceMs: dshSearchTools.SEARCH_GRACE_MS ?? 3000,',
    '        stderrMaxBytes: dshSearchTools.SEARCH_STDERR_MAX_BYTES ?? 65536,',
    '        timeoutMs: dshSearchTools.SEARCH_TIMEOUT_MS ?? 30000,',
    '      });',
    '    } else if (config?.singleSearchTool === "glob" && typeof dshSearchTools?.applyGlobTool === "function") {',
    '      dshSearchTools.applyGlobTool(presetCtx, {',
    '        sampleOverCapGlobResults: false,',
    '        maxResults: dshSearchTools.GLOB_MAX_RESULTS ?? 100,',
    '        maxMetaBytes: dshSearchTools.SEARCH_META_MAX_BYTES ?? 65536,',
    '        rawOutputMaxBytes: dshSearchTools.RAW_OUTPUT_MAX_BYTES ?? 20000000,',
    '        graceMs: dshSearchTools.SEARCH_GRACE_MS ?? 3000,',
    '        stderrMaxBytes: dshSearchTools.SEARCH_STDERR_MAX_BYTES ?? 65536,',
    '        timeoutMs: dshSearchTools.SEARCH_TIMEOUT_MS ?? 30000,',
    '      });',
    '    }',
    '    if (Array.isArray(config?.denyScopedTools) && config.denyScopedTools.length > 0 && typeof presetCtx.tools?.guard === "function") {',
    '      const denied = new Set(config.denyScopedTools.map((t) => String(t).toLowerCase()));',
    '      presetCtx.tools.guard((exec) => {',
    '        const name = typeof exec?.name === "string" ? exec.name.toLowerCase() : "";',
    '        return denied.has(name) ? `BLOCKED: tool "${name}" is not permitted for this specialist.` : undefined;',
    '      });',
    '    }',
    '  },',
    '};',
    '',
  ].join('\n');
}

function buildWorkflowToolSubmoduleSource() {
  return [
    "import { workflowToolPlugin } from './index.js';",
    '',
    'export const name = workflowToolPlugin.name;',
    'export const inject = workflowToolPlugin.inject;',
    'export const apply = workflowToolPlugin.apply;',
    '',
  ].join('\n');
}

function buildToolIsolationSubmoduleSource() {
  return [
    "import { toolIsolationPlugin } from './index.js';",
    '',
    'export const name = toolIsolationPlugin.name;',
    'export const inject = toolIsolationPlugin.inject;',
    'export const apply = toolIsolationPlugin.apply;',
    '',
  ].join('\n');
}

function patchShippedPresetYaml(shippedText, presetId, specialistPresetIds, patchFileName, dshSkillsPosixDir = null) {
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
  // so `mitosis_workflow` can run deterministic PTC workflows in both standard & ptc!
  if (presetId === 'ptc') {
    patched = patched.replace(
      "              - id: workflow-ptc\n                name: '@deepseek-ai/dsh-workflow-ptc'\n                disabled: true",
      "              - id: workflow-ptc\n                name: '@deepseek-ai/dsh-workflow-ptc'"
    );
  }

  // Mount `@local/dsh-mitosis/workflow-tool` inside the preset's isolated delegation group
  // right after `workflow-ptc` so `mitosis_workflow` sees the preset's `workflowEngine`.
  const wfAnchor = "              - id: workflow-ptc\n                name: '@deepseek-ai/dsh-workflow-ptc'\n                config:\n                  provider: spawn";
  if (patched.includes(wfAnchor)) {
    const mitosisWfRow = [
      wfAnchor,
      '              - id: tool-mitosis-workflow',
      `                name: '${BUNDLE_NAME}/workflow-tool'`,
    ].join('\n');
    patched = patched.replace(wfAnchor, mitosisWfRow);
  }



  return patched
    .replace('- insert:\n', '')
    .replace(/^    /gm, '');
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

function buildSpecialistPresets(mitosisRoot, bundleDir, shouldMountSkillProvider = true) {
  const agentsDir = path.join(mitosisRoot, 'agents');
  const allSkillNames = discoverMitosisSkills(mitosisRoot);
  const availableSkillSet = new Set(allSkillNames);
  const agentFiles = fs.readdirSync(agentsDir).filter((f) => f.endsWith('.md')).sort();
  const agentNameSet = new Set(agentFiles.map((f) => f.replace(/\.md$/, '')));
  const specialistSpecs = [];
  const roleBriefMap = {};
  const rolePresetMap = {};
  const posixRoot = toPosix(mitosisRoot);
  const dshSkillsPosix = toPosix(path.join(bundleDir, 'dsh-skills'));
  const agentSkillsPosixRoot = toPosix(path.join(bundleDir, 'agent-skills'));

  for (const file of agentFiles) {
    const fullPath = path.join(agentsDir, file);
    const { frontmatter, body } = extractMarkdownDocument(fs.readFileSync(fullPath, 'utf8'), fullPath);
    const shortName = String(frontmatter.name || '').trim();
    if (!shortName) throw new Error(`Missing agent name in ${fullPath}`);
    const presetId = `mitosis-${shortName}`;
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
            : `[${label}](${skillBasePosix}/${sk}/SKILL.md)`
        )
        .replaceAll('${CLAUDE_PLUGIN_ROOT}/skills/', `${skillBasePosix}/`)
        .replaceAll('${CLAUDE_PLUGIN_ROOT}', posixRoot)
        .replaceAll('../skills/', `${skillBasePosix}/`),
      availableSkillSet,
      agentNameSet
    );

    const personaPrefix = [
      `You are the Mitosis specialist subagent "${presetId}".`,
      `Role summary: ${description}`,
      '',
      resolvedBody,
    ].join('\n');

    for (const key of [`mitosis:${shortName}`, shortName, presetId]) {
      roleBriefMap[key] = description;
      rolePresetMap[key] = presetId;
    }

    specialistSpecs.push({
      shortName,
      presetId,
      description,
      matchedSkills,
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
      personaPrefix: 'You are a confined Mitosis workflow step worker (inspect-only: Read, Grep, Glob, Skill). Follow the step prompt strictly and return the requested output.',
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
      personaPrefix: 'You are a confined Mitosis workflow step worker (artifact-write: Read, Grep, Glob, Write, Skill). Follow the step prompt strictly and write only the authorized artifact.',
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
      personaPrefix: 'You are a confined Mitosis workflow step worker (inspect+bash: Read, Grep, Glob, Bash, Skill). Do not modify tracked project files.',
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
      personaPrefix: 'You are a confined Mitosis workflow step worker. Execute the assigned workflow step strictly within its stated scope.',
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
        }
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

  return { specialistSpecs, workflowInternalSpecs, allPresetIds, presetAllowedToolsMap, entries, roleBriefMap, rolePresetMap };
}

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
      `const __MITOSIS_ROLE_PRESETS = ${JSON.stringify(rolePresetMap)};`,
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
      '    else if (/^[a-z0-9_.-]+$/.test(k)) { out.add(k); }',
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
      'const agent = (prompt, opts) => {',
      '  if (!opts || typeof opts !== "object") {',
      '    return __dshRawAgent(`<!--mitosis-preset:mitosis-wf-worker-->\\n${String(prompt)}`);',
      '  }',
      '  const clean = {};',
      '  for (const key of ["label", "phase", "schema", "provider", "model"]) {',
      '    if (opts[key] !== undefined) clean[key] = opts[key];',
      '  }',
      '  const prefixes = [];',
      '  const roleKey = opts.agentType || opts.subagent_type;',
      '  const mappedDisallowed = __mapDisallowedDshTools(opts.disallowedTools);',
      '  let targetPreset = roleKey ? __MITOSIS_ROLE_PRESETS[roleKey] : undefined;',
      '  if (!targetPreset && !roleKey) {',
      '    targetPreset = __selectConfinedWorkflowPreset(mappedDisallowed);',
      '  }',
      '  if (roleKey && __MITOSIS_ROLE_BRIEFS[roleKey]) {',
      '    prefixes.push(`[Specialist role: ${roleKey}] ${__MITOSIS_ROLE_BRIEFS[roleKey]}`);',
      '  }',
      '  if (Array.isArray(opts.disallowedTools) && opts.disallowedTools.length > 0) {',
      '    prefixes.push(`[Tool boundary] Do NOT invoke or simulate disallowed tools: ${opts.disallowedTools.join(", ")}.`);',
      '  }',
      '  const rawPrompt = String(prompt);',
      '  let mechHeader = "";',
      '  let humanBody = rawPrompt;',
      '  if (rawPrompt.startsWith("<!--mitosis-io:")) {',
      '    const nl = rawPrompt.indexOf("\\n");',
      '    if (nl !== -1 && rawPrompt.slice(0, nl).endsWith("-->")) {',
      '      mechHeader = rawPrompt.slice(0, nl + 1);',
      '      humanBody = rawPrompt.slice(nl + 1);',
      '    }',
      '  }',
      '  const bodyPrompt = prefixes.length > 0 ? `${mechHeader}${prefixes.join("\\n")}\\n\\n${humanBody}` : rawPrompt;',
      '  const markers = [];',
      '  if (targetPreset) markers.push(`<!--mitosis-preset:${targetPreset}-->`);',
      '  if (mappedDisallowed.length > 0) markers.push(`<!--mitosis-disallow:${mappedDisallowed.join(",")}-->`);',
      '  const fullPrompt = markers.length > 0 ? `${markers.join("\\n")}\\n${bodyPrompt}` : bodyPrompt;',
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

const ROLE_IDENTITY_SKILLS = {
  architect: ['case-check', 'codebase-design', 'doc-standard', 'domain-modeling', 'mitosis-review', 'statechart', 'tdd'],
  'code-reviewer': ['case-check', 'code-review', 'codebase-design', 'mitosis-review', 'sharp-edges'],
  'debug-analyst': ['case-check', 'diagnosing-bugs', 'property-testing', 'statechart', 'tdd', 'verify-harness'],
  fixer: ['code-improver', 'code-review', 'diagnosing-bugs', 'sharp-edges', 'skill-craft', 'tdd'],
  'function-analyzer': ['audit-map'],
  implementer: ['case-check', 'code-review', 'codebase-design', 'doc-standard', 'property-testing', 'sharp-edges', 'skill-craft', 'statechart', 'tdd', 'ui-design', 'verify-harness'],
  'perf-analyst': ['context-management', 'diagnosing-bugs', 'verify-harness'],
  researcher: ['context-management', 'doc-standard', 'research', 'tdd'],
  'security-auditor': ['case-check', 'code-review', 'patch-validation', 'sharp-edges', 'spec-audit'],
  'skill-reviewer': ['agents-md', 'doc-standard', 'prompt-brief', 'skill-craft'],
  'spec-checker': ['spec-audit'],
  'task-validator': ['case-check', 'context-management', 'patch-validation', 'property-testing', 'tdd', 'verify-harness'],
};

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

function deriveSpecialistSkills(shortName, rawAgentBody, availableSkillSet) {
  const matched = new Set();
  for (const s of ROLE_IDENTITY_SKILLS[shortName] || []) {
    if (availableSkillSet.has(s)) matched.add(s);
  }
  for (const m of String(rawAgentBody || '').matchAll(/\.\.\/skills\/([a-z0-9-]+)\//g)) {
    if (availableSkillSet.has(m[1])) matched.add(m[1]);
  }
  return [...matched].sort();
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
      'utf8'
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

function pruneMitosisSkillSymlinks(mitosisRoot, dshHome, keepNames = new Set()) {
  const skillsSrcDir = path.resolve(mitosisRoot, 'skills');
  const realSkillsSrcDir = fs.existsSync(skillsSrcDir) ? fs.realpathSync(skillsSrcDir) : skillsSrcDir;
  const skillsDestDir = path.join(dshHome, 'skills');
  if (!fs.existsSync(skillsDestDir)) return 0;

  let pruned = 0;
  for (const destEntry of fs.readdirSync(skillsDestDir)) {
    if (keepNames.has(destEntry)) continue;
    const candidate = path.join(skillsDestDir, destEntry);
    try {
      const st = fs.lstatSync(candidate);
      if (st.isSymbolicLink()) {
        const rawTarget = path.resolve(path.dirname(candidate), fs.readlinkSync(candidate));
        const belongsToMitosis =
          rawTarget.startsWith(skillsSrcDir + path.sep) ||
          rawTarget.startsWith(realSkillsSrcDir + path.sep);
        if (belongsToMitosis) {
          fs.unlinkSync(candidate);
          pruned += 1;
        }
      }
    } catch {}
  }
  return pruned;
}

function syncSkillsToDshHome(mitosisRoot, dshHome, copySkills = false) {
  const skills = discoverMitosisSkills(mitosisRoot);
  const skillsSrcDir = path.resolve(mitosisRoot, 'skills');
  const skillsDestDir = path.join(dshHome, 'skills');
  fs.mkdirSync(skillsDestDir, { recursive: true });
  pruneMitosisSkillSymlinks(mitosisRoot, dshHome, new Set(skills));

  for (const entry of skills) {
    const srcPath = path.join(skillsSrcDir, entry);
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
  }
  return skills;
}

function buildBundleRuntimeHooksJson(srcDshHooksPath) {
  const parsed = JSON.parse(fs.readFileSync(srcDshHooksPath, 'utf8'));
  const hooks = { ...(parsed.hooks || {}) };
  // PreToolUse is enforced in-process via `ctx.tools.guard` in `index.js` (<0.2ms,
  // zero subprocess overhead per bash/pwsh call); keep SessionStart, SubagentStart,
  // UserPromptSubmit, and PostToolUse (`checkAfterEdit.mjs`) on the command bridge.
  delete hooks.PreToolUse;
  return `${JSON.stringify({ ...parsed, hooks }, null, 2)}\n`;
}

function validateDshProfileName(profileName) {
  if (
    typeof profileName !== 'string' ||
    profileName.length === 0 ||
    profileName.includes('/') ||
    profileName.includes('\\') ||
    profileName === '.' ||
    profileName === '..' ||
    profileName === 'node_modules'
  ) {
    throw new Error(`Invalid DSH profile name: ${JSON.stringify(profileName)}`);
  }
}

function registerBundleInProfile(dshHome, profileName, bundleDir) {
  validateDshProfileName(profileName);
  const profilesRoot = path.resolve(dshHome, 'profiles');
  const profileDir = path.resolve(profilesRoot, profileName);
  if (path.dirname(profileDir) !== profilesRoot) {
    throw new Error(`Invalid DSH profile directory resolution for ${JSON.stringify(profileName)}`);
  }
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
  const revLine = `# dsh-mitosis-bundle-rev: ${new Date().toISOString()}`;
  if (!fs.existsSync(patchPath)) {
    fs.writeFileSync(
      patchPath,
      `${revLine}\n# Your patch layer for this dsh profile, applied after every bundle layer:\n[]\n`,
      'utf8'
    );
  } else {
    const cur = fs.readFileSync(patchPath, 'utf8');
    const updated = /^# dsh-mitosis-bundle-rev: .*$/m.test(cur)
      ? cur.replace(/^# dsh-mitosis-bundle-rev: .*$/m, revLine)
      : `${revLine}\n${cur}`;
    fs.writeFileSync(patchPath, updated, 'utf8');
  }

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
  validateDshProfileName(profileName);
  const shouldMaterializeSkillFiles = Boolean(options.linkSkills || options.copySkills);
  const shouldMountSkillProvider = options.syncSkills !== false;
  const shouldRegisterProfile = Boolean(options.registerProfile);

  const pluginJsonPath = path.join(mitosisRoot, '.claude-plugin', 'plugin.json');
  if (!fs.existsSync(pluginJsonPath)) {
    throw new Error(`Mitosis plugin manifest not found at ${pluginJsonPath}`);
  }
  const pluginMeta = JSON.parse(fs.readFileSync(pluginJsonPath, 'utf8'));
  const version = String(pluginMeta.version || '5.1.0');

  fs.mkdirSync(bundleDir, { recursive: true });

  // 1. Skills: default zero-symlink host provider (`id: mitosis-skills`), pruning any
  //    legacy Mitosis symlinks in `<dshHome>/skills`. Optional `--link-skills` / `--copy-skills`
  //    still materializes files when explicitly requested.
  let skills = [];
  let prunedLegacySkillLinks = 0;
  if (shouldMaterializeSkillFiles) {
    skills = syncSkillsToDshHome(mitosisRoot, dshHome, Boolean(options.copySkills));
  } else if (shouldMountSkillProvider) {
    skills = discoverMitosisSkills(mitosisRoot);
    prunedLegacySkillLinks = pruneMitosisSkillSymlinks(mitosisRoot, dshHome);
  }

  // 2. Specialist presets & PTC workflows
  const {
    specialistSpecs,
    allPresetIds,
    presetAllowedToolsMap,
    entries: specialistEntries,
    roleBriefMap,
    rolePresetMap,
  } = buildSpecialistPresets(mitosisRoot, bundleDir, shouldMountSkillProvider);
  const dshSkillTrees = shouldMountSkillProvider
    ? materializeDshSkillTrees(mitosisRoot, bundleDir, discoverMitosisSkills(mitosisRoot), specialistSpecs)
    : null;
  const specialistIds = specialistSpecs.map((s) => s.presetId);
  const workflows = compileWorkflowsForDsh(
    mitosisRoot,
    path.join(bundleDir, 'workflows-dsh'),
    roleBriefMap,
    rolePresetMap
  );

  // 3. Hooks manifest, SubagentStart bridge, and native Cordis entry (`index.js` + `workflow-tool.js`)
  const srcDshHooksPath = path.join(mitosisRoot, 'hooks', 'dsh-hooks.json');
  const destHooksJsonPath = path.join(bundleDir, 'dsh-hooks.json');
  fs.writeFileSync(destHooksJsonPath, buildBundleRuntimeHooksJson(srcDshHooksPath), 'utf8');
  fs.writeFileSync(
    path.join(bundleDir, 'hooks.js'),
    buildHooksModuleSource(dshCliRoot, bundleDir),
    'utf8'
  );
  fs.writeFileSync(
    path.join(bundleDir, 'index.js'),
    buildBundleIndexSource({
      mitosisRoot,
      dshCliRoot,
      bundleDir,
      specialistPresetIds: specialistIds,
      allMitosisPresetIds: allPresetIds,
      presetAllowedToolsMap,
      workflows,
    }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(bundleDir, 'workflow-tool.js'),
    buildWorkflowToolSubmoduleSource(),
    'utf8'
  );
  fs.writeFileSync(
    path.join(bundleDir, 'tool-isolation.js'),
    buildToolIsolationSubmoduleSource(),
    'utf8'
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

  const hostInsertRows = [
    {
      id: 'mitosis-runtime',
      name: BUNDLE_NAME,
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
        bundledSkillDir: toPosix(dshSkillTrees ? dshSkillTrees.dshSkillsDir : path.join(mitosisRoot, 'skills')),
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
    const cordisPresetPath = path.join(presetsDir, 'cordis.patch.yml');
    if (fs.existsSync(stdPath) && fs.existsSync(ptcPath)) {
      const dshSkillsArg = shouldMountSkillProvider && dshSkillTrees ? toPosix(dshSkillTrees.dshSkillsDir) : null;
      const stdOverride = patchShippedPresetYaml(
        fs.readFileSync(stdPath, 'utf8'),
        'standard',
        specialistIds,
        'standard.patch.yml',
        dshSkillsArg
      );
      const ptcOverride = patchShippedPresetYaml(
        fs.readFileSync(ptcPath, 'utf8'),
        'ptc',
        specialistIds,
        'ptc.patch.yml',
        dshSkillsArg
      );
      patchSections.push(
        '',
        '# Override standard, ptc, and cordis presets to expose the 12 tool-isolated Mitosis specialist subagents and mitosis_workflow:',
        stdOverride.trimEnd(),
        '',
        ptcOverride.trimEnd()
      );
      if (fs.existsSync(cordisPresetPath)) {
        const cordisOverride = patchShippedPresetYaml(
          fs.readFileSync(cordisPresetPath, 'utf8'),
          'cordis',
          specialistIds,
          'cordis.patch.yml',
          dshSkillsArg
        );
        patchSections.push('', cordisOverride.trimEnd());
      }
      patchedWebPresets = true;
    }
  }

  fs.writeFileSync(
    path.join(bundleDir, 'cordis.patch.yml'),
    `${patchSections.join('\n')}\n`,
    'utf8'
  );

  // 5. Bundle package.json, 36x36 icons (root + subpaths), localized meta & single-image detail docs, sync wrapper, and README
  const skillsTotal = skills.length || 33;
  const bundlePackageJson = {
    name: BUNDLE_NAME,
    version,
    private: true,
    description:
      `Engineering skills (${skillsTotal}), /mitosis intensity control, isolated specialist subagents (${specialistSpecs.length}), and deterministic review/verification workflows.`,
    type: 'module',
    icon: './icon.svg',
    main: './index.js',
    exports: {
      '.': './index.js',
      './icon': './icon.svg',
      './locale/*.json': './locale/*.json',
      './hooks': './hooks.js',
      './hooks/icon': './hooks-icon.svg',
      './hooks/locale/*.json': './hooks-locale/*.json',
      './workflow-tool': './workflow-tool.js',
      './workflow-tool/icon': './workflow-icon.svg',
      './workflow-tool/locale/*.json': './workflow-locale/*.json',
      './tool-isolation': './tool-isolation.js',
      './tool-isolation/icon': './icon.svg',
      './tool-isolation/locale/*.json': './locale/*.json',
      './cordis.patch.yml': './cordis.patch.yml',
      './package.json': './package.json',
    },
    files: [
      'index.js',
      'hooks.js',
      'workflow-tool.js',
      'tool-isolation.js',
      'dsh-skills',
      'agent-skills',
      'workflows-dsh',
      'dsh-hooks.json',
      'cordis.patch.yml',
      'icon.svg',
      'hooks-icon.svg',
      'workflow-icon.svg',
      'locale/*.json',
      'hooks-locale/*.json',
      'workflow-locale/*.json',
      'docs',
      'sync-from-mitosis.mjs',
      'README.md',
    ],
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
  fs.writeFileSync(path.join(bundleDir, 'hooks-icon.svg'), HOOKS_ICON_SVG, 'utf8');
  fs.writeFileSync(path.join(bundleDir, 'workflow-icon.svg'), WORKFLOW_ICON_SVG, 'utf8');

  // Detail preview docs (official DSH convention: single self-contained 640x300 SVG per DETAIL*.md)
  const docsDir = path.join(bundleDir, 'docs');
  fs.mkdirSync(docsDir, { recursive: true });
  fs.writeFileSync(path.join(docsDir, 'preview.svg'), PREVIEW_SVG, 'utf8');
  fs.writeFileSync(
    path.join(docsDir, 'DETAIL.md'),
    '![A session running /mitosis with an in-process command guard, splitting work across isolated review, implementation, and verification subagents](preview.svg)\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(docsDir, 'DETAIL.zh.md'),
    '![主会话通过 /mitosis 与进程内命令守卫调度读写隔离的审查、实现与确定性工作流核验子代理](preview.svg)\n',
    'utf8'
  );

  // Root bundle locales (sentence-case English title, user-facing action guidance + turn-off semantics)
  const localeDir = path.join(bundleDir, 'locale');
  fs.mkdirSync(localeDir, { recursive: true });
  const enLocale = {
    meta: {
      title: 'Mitosis engineering workflow',
      description: `Adds ${skillsTotal} engineering skills (prompt/goal synthesis, ambiguity interviews, TDD, TLA+ & Lean 4 checks, multi-axis code review, and security patch validation), ${specialistSpecs.length} tool-isolated specialist subagents, and the mitosis_workflow engine tool. Type /<skill-name> in chat to run a skill, use /mitosis [lite|full|ultra|off] to adjust ceremony level, or call mitosis_workflow for multi-phase audits. Turning this plugin off removes Mitosis skills, presets, hooks, and command guards while leaving your workspace files untouched.`,
      detail: 'docs/DETAIL.md',
    },
  };
  const zhLocale = {
    meta: {
      title: 'Mitosis 软件工程套件',
      description: `为会话挂载 ${skillsTotal} 项软件工程技能（提示词与 /goal 深化、需求质询、TDD、决策表与 TLA+/Lean 4 形式化核验、多维代码审查及安全补丁实测）、${specialistSpecs.length} 个读写权限隔离的专职子代理预设，以及 mitosis_workflow 确定性工作流工具。可在输入框通过 /<技能名> 直接调用技能，输入 /mitosis [lite|full|ultra|off] 切换介入强度，或运行四条确定性审查修复流水线；关闭插件后将立即卸载上述技能、子代理与命令守卫，不会修改工作区文件。`,
      detail: 'docs/DETAIL.zh.md',
    },
  };
  fs.writeFileSync(path.join(localeDir, 'en.json'), `${JSON.stringify(enLocale, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(localeDir, 'zh-CN.json'), `${JSON.stringify(zhLocale, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(localeDir, 'zh.json'), `${JSON.stringify(zhLocale, null, 2)}\n`, 'utf8');

  // Subpath plugin locales: @local/dsh-mitosis/hooks
  const hooksLocaleDir = path.join(bundleDir, 'hooks-locale');
  fs.mkdirSync(hooksLocaleDir, { recursive: true });
  const hooksEn = {
    meta: {
      title: 'Mitosis lifecycle hooks',
      description: 'Restores active Mitosis intensity mode across sessions and subagents, tracks unfinished .scratch effort maps, and checks syntax after file edits.',
    },
  };
  const hooksZh = {
    meta: {
      title: 'Mitosis 生命周期与编辑检查钩子',
      description: '跨会话与子代理同步 Mitosis 强度档位、扫描未完结的 .scratch 工单进度，并在编辑文件后自动执行语法与类型快速校验。',
    },
  };
  fs.writeFileSync(path.join(hooksLocaleDir, 'en.json'), `${JSON.stringify(hooksEn, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(hooksLocaleDir, 'zh-CN.json'), `${JSON.stringify(hooksZh, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(hooksLocaleDir, 'zh.json'), `${JSON.stringify(hooksZh, null, 2)}\n`, 'utf8');

  // Subpath plugin locales: @local/dsh-mitosis/workflow-tool
  const wfLocaleDir = path.join(bundleDir, 'workflow-locale');
  fs.mkdirSync(wfLocaleDir, { recursive: true });
  const wfEn = {
    meta: {
      title: 'Mitosis deterministic workflows',
      description: 'Provides the mitosis_workflow tool to run bounded review-fix convergence (improve), RFC compliance (spec-compliance), module invariant mapping (audit-context), and worktree exploit checks (validate-patch).',
    },
  };
  const wfZh = {
    meta: {
      title: 'Mitosis 确定性工作流引擎',
      description: '提供 mitosis_workflow 工具，驱动自动审查修复收敛（improve）、外部规格逐条核对（spec-compliance）、模块不变量建档（audit-context）与隔离工作树补丁验证（validate-patch）。',
    },
  };
  fs.writeFileSync(path.join(wfLocaleDir, 'en.json'), `${JSON.stringify(wfEn, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(wfLocaleDir, 'zh-CN.json'), `${JSON.stringify(wfZh, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(wfLocaleDir, 'zh.json'), `${JSON.stringify(wfZh, null, 2)}\n`, 'utf8');

  const deployScriptPosix = toPosix(path.join(mitosisRoot, 'scripts', 'deployDsh.js'));
  fs.writeFileSync(
    path.join(bundleDir, 'sync-from-mitosis.mjs'),
    [
      '#!/usr/bin/env node',
      "import { createRequire } from 'node:module';",
      "import { fileURLToPath } from 'node:url';",
      'const require = createRequire(import.meta.url);',
      `const { deployDsh } = require(${JSON.stringify(deployScriptPosix)});`,
      'const result = deployDsh({',
      '  bundleDir: fileURLToPath(new URL(".", import.meta.url)),',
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
      `node "${deployScriptPosix}" --profile ${profileName} --register --verify`,
      '```',
      '',
      '## Included capabilities',
      '',
      `- **Skills (Zero-Symlink Host Provider)**: ${skills.length || 33} skills mounted via additive \`id: mitosis-skills\` (\`@deepseek-ai/dsh-skill-filesystem\`, \`includeDefaultRoots: false\`).`,
      '- **In-Process Tool Guard & Native `/mitosis` Command**: `ctx.tools.guard` runs `preBashGuard.checkCommand` in <0.2ms without spawning subprocesses; `/mitosis [lite|full|ultra|off|status|default <mode>]` switches session intensity immediately without an extra LLM turn.',
      '- **Lifecycle Hooks**: `SessionStart` (`mitosis-activate.js`), `SubagentStart` (`mitosis-subagent.js` with `parent_session_id`), `UserPromptSubmit` (`mitosis-mode-tracker.js`), and `PostToolUse` (`checkAfterEdit.mjs`) running with `MITOSIS_HOST=dsh`.',
      `- **Specialist Subagent Presets**: ${specialistSpecs.map((s) => `\`${s.presetId}\``).join(', ')}.`,
      `- **Native \`mitosis_workflow\` PTC Tool**: Executes ${workflows.map((w) => `\`${w}\``).join(', ')} through \`ctx.workflowEngine\` while routing specialist roles directly to their tool-isolated \`mitosis-*\` presets.`,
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
    prunedLegacySkillLinks,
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
    linkSkills: false,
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
    } else if (arg === '--link-skills') {
      opts.linkSkills = true;
    } else if (arg === '--copy-skills') {
      opts.copySkills = true;
    } else if (arg === '--verify') {
      opts.verify = true;
    } else if (arg === '--no-dsh-cli') {
      opts.dshCliRoot = false;
    } else if (['--mitosis-root', '--dsh-home', '--dsh-cli-root', '--bundle-dir', '--profile'].includes(arg)) {
      const val = argv[i + 1];
      if (!val || val.startsWith('-')) {
        throw new Error(`Missing value for ${arg}`);
      }
      i += 1;
      if (arg === '--mitosis-root') opts.mitosisRoot = val;
      else if (arg === '--dsh-home') opts.dshHome = val;
      else if (arg === '--dsh-cli-root') opts.dshCliRoot = val;
      else if (arg === '--bundle-dir') opts.bundleDir = val;
      else if (arg === '--profile') opts.profile = val;
    } else if (arg.startsWith('--mitosis-root=')) {
      opts.mitosisRoot = arg.slice('--mitosis-root='.length);
    } else if (arg.startsWith('--dsh-home=')) {
      opts.dshHome = arg.slice('--dsh-home='.length);
    } else if (arg.startsWith('--dsh-cli-root=')) {
      opts.dshCliRoot = arg.slice('--dsh-cli-root='.length);
    } else if (arg.startsWith('--bundle-dir=')) {
      opts.bundleDir = arg.slice('--bundle-dir='.length);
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
      '  --link-skills          Also symlink skills into <dsh-home>/skills (default mounts zero-symlink mitosis-skills provider)',
      '  --copy-skills          Copy skill directories into <dsh-home>/skills instead of relying only on mitosis-skills provider',
      '  --no-skills            Skip mounting the mitosis-skills provider',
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
        (result.prunedLegacySkillLinks > 0 ? `, pruned legacy skill symlinks: ${result.prunedLegacySkillLinks}` : '') +
        (result.patchedWebPresets ? ', web presets patched (standard, ptc)' : '') +
        (result.registration ? `, registered in profile "${result.profileName}"` : '') +
        '\n'
    );
    if (cliOpts.verify) {
      const verifyEnv = { ...process.env, DSH_HOME: result.dshHome };
      const check = spawnSync('dsh', ['--profile', result.profileName, '--dump-config'], {
        env: verifyEnv,
        encoding: 'utf8',
        timeout: 15000,
      });
      if (check.status !== 0) {
        process.stderr.write(`DSH config verification failed (exit ${check.status}):\n${check.stderr || check.stdout}\n`);
        process.exit(check.status || 1);
      }
      process.stdout.write(`Verified dsh --profile ${result.profileName} --dump-config (exit 0).\n`);
    }
  } catch (err) {
    process.stderr.write(`deployDsh error: ${err && err.message ? err.message : String(err)}\n`);
    process.exit(1);
  }
}

module.exports = {
  BUNDLE_NAME,
  parseCliArgs,
  validateDshProfileName,
  deployDsh,
  dumpYamlNode,
  extractExportedMeta,
  extractMarkdownDocument,
  buildSpecialistPresets,
  compileWorkflowsForDsh,
  discoverMitosisSkills,
  pruneMitosisSkillSymlinks,
  syncSkillsToDshHome,
  registerBundleInProfile,
  patchShippedPresetYaml,
};
