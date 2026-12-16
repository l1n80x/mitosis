// SPDX-License-Identifier: MIT
// Copyright (c) 2026 l1n80x
// Visual SVG assets, detail previews, README/sync script templates, and en/zh-CN
// locale metadata builders for the @local/dsh-mitosis DeepSeek Harness bundle.

'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Official DSH 36x36 transparent-canvas icon (Plugin Manager draws the outer 48px/40px hairline card frame;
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

const DETAIL_EN_MD =
  '![A session running /mitosis with an in-process command guard, splitting work across isolated review, implementation, and verification subagents](preview.svg)\n';

const DETAIL_ZH_MD =
  '![主会话通过 /mitosis 与进程内命令守卫调度读写隔离的审查、实现与确定性工作流核验子代理](preview.svg)\n';

function buildBundleLocales({ skillsTotal, specialistsCount }) {
  const en = {
    meta: {
      title: 'Mitosis engineering workflow',
      description: `Adds ${skillsTotal} engineering skills (prompt/goal synthesis, ambiguity interviews, TDD, TLA+ & Lean 4 checks, multi-axis code review, and security patch validation), ${specialistsCount} tool-isolated specialist subagents, and the mitosis_workflow engine tool. Type /<skill-name> in chat to run a skill, use /mitosis [lite|full|ultra|off] to adjust ceremony level, or call mitosis_workflow for multi-phase audits. Turning this plugin off removes Mitosis skills, presets, hooks, and command guards while leaving your workspace files untouched.`,
      detail: 'docs/DETAIL.md',
    },
  };
  const zh = {
    meta: {
      title: 'Mitosis 软件工程套件',
      description: `为会话挂载 ${skillsTotal} 项软件工程技能（提示词与 /goal 深化、需求质询、TDD、决策表与 TLA+/Lean 4 形式化核验、多维代码审查及安全补丁实测）、${specialistsCount} 个读写权限隔离的专职子代理预设，以及 mitosis_workflow 确定性工作流工具。可在输入框通过 /<技能名> 直接调用技能，输入 /mitosis [lite|full|ultra|off] 切换介入强度，或运行确定性审查修复流水线；关闭插件后将立即卸载上述技能、子代理与命令守卫，不会修改工作区文件。`,
      detail: 'docs/DETAIL.zh.md',
    },
  };
  return { en, zh };
}

function buildSyncScript({ deployScriptPosix, mitosisRootPosix }) {
  return [
    '#!/usr/bin/env node',
    "import { createRequire } from 'node:module';",
    "import { fileURLToPath } from 'node:url';",
    'const require = createRequire(import.meta.url);',
    `const { deployDsh } = require(${JSON.stringify(deployScriptPosix)});`,
    'const result = deployDsh({',
    '  bundleDir: fileURLToPath(new URL(".", import.meta.url)),',
    `  mitosisRoot: process.env.MITOSIS_ROOT || ${JSON.stringify(mitosisRootPosix)},`,
    '  dshHome: process.env.DSH_HOME,',
    '  dshCliRoot: process.env.DSH_CLI_ROOT,',
    '});',
    'console.log(`Synced ${result.skillsCount} skills, ${result.specialistsCount} specialist presets, ${result.workflowsCount} workflows -> ${result.bundleDir}`);',
    '',
  ].join('\n');
}

function buildBundleReadme({
  mitosisRootPosix,
  version,
  deployScriptPosix,
  profileName,
  skillsTotal,
  specialistPresetIds,
  workflows,
}) {
  return [
    '# Mitosis Bundle for DeepSeek Harness (`@local/dsh-mitosis`)',
    '',
    `Generated from \`${mitosisRootPosix}\` (\`v${version}\`) by \`scripts/deployDsh.js\`.`,
    '',
    '## Refresh after updating Mitosis',
    '',
    '```bash',
    `node "${deployScriptPosix}" --profile ${profileName} --register --verify`,
    '```',
    '',
    '## Included capabilities',
    '',
    `- **Skills (Zero-Symlink Host Provider)**: ${skillsTotal} skills mounted via additive \`id: mitosis-skills\` (\`@deepseek-ai/dsh-skill-filesystem\`, \`includeDefaultRoots: false\`).`,
    '- **In-Process Tool Guard & Native `/mitosis` Command**: `ctx.tools.guard` runs `preBashGuard.checkCommand` in <0.2ms without spawning subprocesses; `/mitosis [lite|full|ultra|off|status|default <mode>]` switches session intensity immediately via `hooks/lifecycleEngine.js`.',
    '- **In-Process Lifecycle & Post-Edit Hooks**: `agent/created`, `agent/pre-step`, and `tools/post-execute` inject `SessionStart` / `SubagentStart` / held-skill guidance and `checkAfterEdit.mjs` diagnostics directly in-process with `host: "dsh"`.',
    `- **Specialist Subagent Presets**: ${specialistPresetIds.map((id) => `\`${id}\``).join(', ')}.`,
    `- **Native \`mitosis_workflow\` PTC Tool**: Executes ${workflows.map((w) => `\`${w}\``).join(', ')} through \`ctx.workflowEngine\` while routing specialist roles directly to their tool-isolated \`mitosis-*\` presets.`,
    '',
  ].join('\n');
}

function writeBundleAssets({
  bundleDir,
  bundleName,
  version,
  mitosisRootPosix,
  deployScriptPosix,
  profileName,
  skillsTotal,
  specialistPresetIds,
  workflows,
}) {
  const specialistsCount = specialistPresetIds.length;
  const bundlePackageJson = {
    name: bundleName,
    version,
    private: true,
    description: `Engineering skills (${skillsTotal}), /mitosis intensity control, isolated specialist subagents (${specialistsCount}), and deterministic review/verification workflows.`,
    type: 'module',
    icon: './icon.svg',
    main: './index.js',
    exports: {
      '.': './index.js',
      './icon': './icon.svg',
      './locale/*.json': './locale/*.json',
      './cordis.patch.yml': './cordis.patch.yml',
      './package.json': './package.json',
    },
    files: [
      'index.js',
      'index.mjs',
      'bundle-config.json',
      'dsh-skills',
      'agent-skills',
      'workflows-dsh',
      'cordis.patch.yml',
      'icon.svg',
      'locale/*.json',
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
    'utf8',
  );
  fs.writeFileSync(path.join(bundleDir, 'icon.svg'), ICON_SVG, 'utf8');

  const docsDir = path.join(bundleDir, 'docs');
  fs.mkdirSync(docsDir, { recursive: true });
  fs.writeFileSync(path.join(docsDir, 'preview.svg'), PREVIEW_SVG, 'utf8');
  fs.writeFileSync(path.join(docsDir, 'DETAIL.md'), DETAIL_EN_MD, 'utf8');
  fs.writeFileSync(path.join(docsDir, 'DETAIL.zh.md'), DETAIL_ZH_MD, 'utf8');

  const localeDir = path.join(bundleDir, 'locale');
  fs.mkdirSync(localeDir, { recursive: true });
  const { en, zh } = buildBundleLocales({ skillsTotal, specialistsCount });
  fs.writeFileSync(path.join(localeDir, 'en.json'), `${JSON.stringify(en, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(localeDir, 'zh-CN.json'), `${JSON.stringify(zh, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(localeDir, 'zh.json'), `${JSON.stringify(zh, null, 2)}\n`, 'utf8');

  fs.writeFileSync(
    path.join(bundleDir, 'sync-from-mitosis.mjs'),
    buildSyncScript({ deployScriptPosix, mitosisRootPosix }),
    'utf8',
  );
  fs.writeFileSync(
    path.join(bundleDir, 'README.md'),
    buildBundleReadme({
      mitosisRootPosix,
      version,
      deployScriptPosix,
      profileName,
      skillsTotal,
      specialistPresetIds,
      workflows,
    }),
    'utf8',
  );
}

module.exports = {
  ICON_SVG,
  PREVIEW_SVG,
  DETAIL_EN_MD,
  DETAIL_ZH_MD,
  buildBundleLocales,
  buildSyncScript,
  buildBundleReadme,
  writeBundleAssets,
};
