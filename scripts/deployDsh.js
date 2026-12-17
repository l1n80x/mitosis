#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 l1n80x
// Deployment orchestrator and CLI for DeepSeek Harness (dsh).
//
// Compiles and optionally registers the `@local/dsh-mitosis` root Cordis bundle
// from a Mitosis checkout without external npm dependencies:
//   1. Mounts Mitosis skills via an additive `@deepseek-ai/dsh-skill-filesystem`
//      row (`id: mitosis-skills`, `includeDefaultRoots: false`, `watch: false`) and
//      prunes legacy Mitosis skill symlinks from `<dsh-home>/skills`.
//   2. Emits a single root in-process Cordis entry (`index.js` -> `index.mjs`)
//      handling `ctx.tools.guard`, `/mitosis` intensity transitions, in-process
//      lifecycle/post-edit hooks, `mitosis_workflow`, Direct-IO short-circuiting,
//      and `mitosis-resume` thread-seed continuity.
//   3. Compiles tool-isolated `@deepseek-ai/dsh-agent-preset` entries from
//      `agents/*.md` frontmatter and patches `preset-standard` / `preset-ptc`.

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { extractExportedMeta } = require('./surfaceCatalog');
const { writeBundleAssets } = require('./dsh/assets');
const {
  toPosix,
  dumpYaml,
  dumpYamlNode,
  extractMarkdownDocument,
  discoverMitosisSkills,
  buildSpecialistPresets,
  materializeDshSkillTrees,
  compileWorkflowsForDsh,
  patchShippedPresetYaml,
  compileCordisPatchYaml,
  pruneRetiredBundleArtifacts,
  materializeDshRuntimeFiles,
} = require('./dsh/compileBundle');

const BUNDLE_NAME = '@local/dsh-mitosis';

function hasDshCliPackages(candidateDir) {
  const scopeDir = path.join(candidateDir, 'node_modules', '@deepseek-ai');
  return ['dsh-tools', 'dsh-web-app', 'dsh-app-boot', 'dsh-hooks-claude-code'].some((pkg) =>
    fs.existsSync(path.join(scopeDir, pkg)),
  );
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
        if (hasDshCliPackages(cur)) return cur;
        const parent = path.dirname(cur);
        if (parent === cur) break;
        cur = parent;
      }
    }
  }

  const defaultCandidate = path.join(os.homedir(), '.local', 'share', 'dsh-cli');
  if (hasDshCliPackages(defaultCandidate)) return defaultCandidate;
  return null;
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
  manifest.dependencies =
    manifest.dependencies && typeof manifest.dependencies === 'object' ? manifest.dependencies : {};
  manifest.dependencies[BUNDLE_NAME] = `link:${toPosix(bundleDir)}`;

  manifest.dsh = manifest.dsh && typeof manifest.dsh === 'object' ? manifest.dsh : {};
  manifest.dsh.profile =
    manifest.dsh.profile && typeof manifest.dsh.profile === 'object' ? manifest.dsh.profile : {};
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
      'utf8',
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
  const dshHome = path.resolve(options.dshHome || process.env.DSH_HOME || path.join(home, '.dsh'));
  const bundleDir = path.resolve(
    options.bundleDir || path.join(home, '.local', 'share', 'dsh-mitosis-bundle'),
  );
  const dshCliRoot = options.dshCliRoot === false ? null : detectDshCliRoot(options.dshCliRoot);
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

  let skills = [];
  let prunedLegacySkillLinks = 0;
  if (shouldMaterializeSkillFiles) {
    skills = syncSkillsToDshHome(mitosisRoot, dshHome, Boolean(options.copySkills));
  } else if (shouldMountSkillProvider) {
    skills = discoverMitosisSkills(mitosisRoot);
    prunedLegacySkillLinks = pruneMitosisSkillSymlinks(mitosisRoot, dshHome);
  }

  const {
    specialistSpecs,
    allPresetIds,
    presetAllowedToolsMap,
    entries: specialistEntries,
    roleBriefMap,
    rolePresetMap,
  } = buildSpecialistPresets(mitosisRoot, bundleDir, shouldMountSkillProvider);
  const dshSkillTrees = shouldMountSkillProvider
    ? materializeDshSkillTrees(mitosisRoot, bundleDir, skills.length > 0 ? skills : discoverMitosisSkills(mitosisRoot), specialistSpecs)
    : null;
  const specialistIds = specialistSpecs.map((s) => s.presetId);
  const workflows = compileWorkflowsForDsh(
    mitosisRoot,
    path.join(bundleDir, 'workflows-dsh'),
    roleBriefMap,
    rolePresetMap,
  );

  materializeDshRuntimeFiles({
    mitosisRoot,
    dshCliRoot,
    bundleDir,
    specialistPresetIds: specialistIds,
    allMitosisPresetIds: allPresetIds,
    presetAllowedToolsMap,
    presetHeldSkills: Object.fromEntries(
      specialistSpecs.filter((s) => s.heldSkills.length > 0).map((s) => [s.presetId, s.heldSkills]),
    ),
    heldSkillsDir: dshSkillTrees ? dshSkillTrees.dshSkillsDir : path.join(mitosisRoot, 'skills'),
    workflows,
  });

  const profilePatchPath = path.join(dshHome, 'profiles', profileName, 'cordis.patch.yml');
  const { yamlText, patchedWebPresets } = compileCordisPatchYaml({
    mitosisRoot,
    dshCliRoot,
    profileName,
    profilePatchPath,
    bundleName: BUNDLE_NAME,
    shouldMountSkillProvider,
    dshSkillsDir: dshSkillTrees ? dshSkillTrees.dshSkillsDir : null,
    specialistEntries,
    specialistIds,
    hasMitosisWorkflow: workflows.length > 0,
  });
  fs.writeFileSync(path.join(bundleDir, 'cordis.patch.yml'), yamlText, 'utf8');

  writeBundleAssets({
    bundleDir,
    bundleName: BUNDLE_NAME,
    version,
    mitosisRootPosix: toPosix(mitosisRoot),
    deployScriptPosix: toPosix(path.join(mitosisRoot, 'scripts', 'deployDsh.js')),
    profileName,
    skillsTotal: skills.length || 34,
    specialistPresetIds: specialistIds,
    workflows,
  });

  const registration = shouldRegisterProfile
    ? registerBundleInProfile(dshHome, profileName, bundleDir)
    : null;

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
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--register') opts.registerProfile = true;
    else if (arg === '--no-skills') opts.syncSkills = false;
    else if (arg === '--link-skills') opts.linkSkills = true;
    else if (arg === '--copy-skills') opts.copySkills = true;
    else if (arg === '--verify') opts.verify = true;
    else if (arg === '--no-dsh-cli') opts.dshCliRoot = false;
    else if (['--mitosis-root', '--dsh-home', '--dsh-cli-root', '--bundle-dir', '--profile'].includes(arg)) {
      const val = argv[i + 1];
      if (!val || val.startsWith('-')) throw new Error(`Missing value for ${arg}`);
      i += 1;
      if (arg === '--mitosis-root') opts.mitosisRoot = val;
      else if (arg === '--dsh-home') opts.dshHome = val;
      else if (arg === '--dsh-cli-root') opts.dshCliRoot = val;
      else if (arg === '--bundle-dir') opts.bundleDir = val;
      else if (arg === '--profile') opts.profile = val;
    } else if (arg.startsWith('--mitosis-root=')) opts.mitosisRoot = arg.slice('--mitosis-root='.length);
    else if (arg.startsWith('--dsh-home=')) opts.dshHome = arg.slice('--dsh-home='.length);
    else if (arg.startsWith('--dsh-cli-root=')) opts.dshCliRoot = arg.slice('--dsh-cli-root='.length);
    else if (arg.startsWith('--bundle-dir=')) opts.bundleDir = arg.slice('--bundle-dir='.length);
    else if (arg.startsWith('--profile=')) opts.profile = arg.slice('--profile='.length);
    else throw new Error(`Unknown option: ${arg}`);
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
    ].join('\n'),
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
        '\n',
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
  detectDshCliRoot,
  parseCliArgs,
  validateDshProfileName,
  deployDsh,
  dumpYaml,
  dumpYamlNode,
  extractExportedMeta,
  extractMarkdownDocument,
  buildSpecialistPresets,
  compileWorkflowsForDsh,
  discoverMitosisSkills,
  materializeDshSkillTrees,
  pruneRetiredBundleArtifacts,
  pruneMitosisSkillSymlinks,
  syncSkillsToDshHome,
  registerBundleInProfile,
  patchShippedPresetYaml,
};
