const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { buildBundle } = require('../scripts/buildBundle');
const { checkBundle } = require('../scripts/checkBundle');
const root = path.join(__dirname, '..');

function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis bundle '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function checkBundleFast(dir) {
  const r = checkBundle(dir, { skipSyntaxChecks: true });
  return { status: r.ok ? 0 : 1, stdout: r.ok ? r.summary + '\n' : r.errors.join('\n') + '\n', stderr: '' };
}

test('checkBundle.js rejects missing tools list, missing Write/Edit incremental tools, and delegation tools in agents', (t) => {
  const dir = sandbox(t);
  const bundle = buildBundle(root, path.join(dir, 'bad-bundle'));

  // Remove tools list from architect.md
  const architectPath = path.join(bundle, 'agents', 'architect.md');
  const architectText = fs.readFileSync(architectPath, 'utf8').replace(/^tools:.*\n/m, '');
  fs.writeFileSync(architectPath, architectText);

  // Strip Write & Edit from code-reviewer.md (regression guard against read-only chat-dumping subagents!)
  const reviewerPath = path.join(bundle, 'agents', 'code-reviewer.md');
  const reviewerText = fs.readFileSync(reviewerPath, 'utf8').replace(
    'tools: ["Read", "Write", "Edit", "Grep", "Glob", "Bash"]',
    'tools: ["Read", "Grep", "Glob", "Bash"]',
  );
  fs.writeFileSync(reviewerPath, reviewerText);

  const checkResult = checkBundleFast(bundle);
  assert.notEqual(checkResult.status, 0, 'checkBundle.js must exit non-zero on invalid agent frontmatter');
  assert.match(checkResult.stdout, /architect\.md: missing tools list/);
  assert.match(checkResult.stdout, /code-reviewer\.md: agent must include Read, Write, Edit, Grep, Glob for incremental artifact persistence/);
});

test('checkBundle.js rejects skill frontmatter, agent boundary, retired entry, anchor, and resource graph violations', (t) => {
  const dir = sandbox(t);
  const bundle = buildBundle(root, path.join(dir, 'structural-violations-bundle'));

  // 1. Skill frontmatter violations: unknown key + forbidden disable-model-invocation on chart,
  // missing disable-model-invocation on tracker-setup, missing user-invocable: false on doc-standard, and context: fork wrapper on ship.
  const chartPath = path.join(bundle, 'skills', 'chart', 'SKILL.md');
  fs.writeFileSync(
    chartPath,
    fs.readFileSync(chartPath, 'utf8')
      .replace(/^name: chart\n/m, 'name: chart\ndisable-model-invocation: true\nunexpected-key: true\n'),
  );
  const trackerSetupPath = path.join(bundle, 'skills', 'tracker-setup', 'SKILL.md');
  fs.writeFileSync(
    trackerSetupPath,
    fs.readFileSync(trackerSetupPath, 'utf8')
      .replace(/^disable-model-invocation: true\n/m, ''),
  );
  const docStandardPath = path.join(bundle, 'skills', 'doc-standard', 'SKILL.md');
  fs.writeFileSync(
    docStandardPath,
    fs.readFileSync(docStandardPath, 'utf8').replace(/^user-invocable: false\n/m, ''),
  );
  const shipPath = path.join(bundle, 'skills', 'ship', 'SKILL.md');
  fs.writeFileSync(
    shipPath,
    fs.readFileSync(shipPath, 'utf8').replace(/^name: ship\n/m, 'name: ship\ncontext: fork\n'),
  );

  // 2. Agent frontmatter violations: hardcoded model on implementer, delegation tool on researcher,
  // and an extra unapproved agent file.
  const implementerPath = path.join(bundle, 'agents', 'implementer.md');
  fs.writeFileSync(
    implementerPath,
    fs.readFileSync(implementerPath, 'utf8').replace(/^name: implementer\n/m, 'name: implementer\nmodel: sonnet\n'),
  );
  const researcherPath = path.join(bundle, 'agents', 'researcher.md');
  fs.writeFileSync(
    researcherPath,
    fs.readFileSync(researcherPath, 'utf8').replace('tools: [', 'tools: ["Agent", '),
  );
  fs.writeFileSync(
    path.join(bundle, 'agents', 'extra-agent.md'),
    '---\nname: extra-agent\ndescription: extra\ntools: ["Read"]\n---\nBody\n',
  );

  // 3. Retired entry & alias violations: retired skill directory, retired mitosis:wayfinder reference, and /psm slash alias.
  fs.mkdirSync(path.join(bundle, 'skills', 'prototype'), { recursive: true });
  const psmPath = path.join(bundle, 'skills', 'session-manager', 'SKILL.md');
  fs.writeFileSync(
    psmPath,
    fs.readFileSync(psmPath, 'utf8') + '\nRun `/psm status` or `/mitosis:wayfinder`.\n',
  );

  // 4. Shared resource & #anchor link violations: remove candidateComparison.md link from tdd/SKILL.md
  // and add a broken #non-existent-heading-anchor link.
  const tddPath = path.join(bundle, 'skills', 'tdd', 'SKILL.md');
  fs.writeFileSync(
    tddPath,
    fs.readFileSync(tddPath, 'utf8').replace(/candidateComparison\.md/g, 'LOGIC.md') +
      '\nSee [broken anchor](SKILL.md#non-existent-heading-anchor).\n',
  );

  const checkResult = spawnSync(process.execPath, [path.join(root, 'scripts', 'checkBundle.js'), bundle], {
    encoding: 'utf8',
  });
  assert.notEqual(checkResult.status, 0, 'checkBundle.js must exit non-zero on structural violations');
  assert.match(checkResult.stdout, /chart: unknown skill frontmatter keys \['unexpected-key'\]/);
  assert.match(checkResult.stdout, /chart: disable-model-invocation mismatch \(expected False\)/);
  assert.match(checkResult.stdout, /tracker-setup: disable-model-invocation mismatch \(expected True\)/);
  assert.match(checkResult.stdout, /doc-standard: user-invocable mismatch/);
  assert.match(checkResult.stdout, /ship: context: fork wrapper is retired/);
  assert.match(checkResult.stdout, /implementer\.md: must not hardcode model field/);
  assert.match(checkResult.stdout, /researcher\.md: agent must not have delegation tools/);
  assert.match(checkResult.stdout, /agents inventory mismatch/);
  assert.match(checkResult.stdout, /skills\/prototype: retired skill directory must not exist/);
  assert.match(checkResult.stdout, /skills\/session-manager\/SKILL\.md: retired \/psm slash alias is forbidden/);
  assert.match(checkResult.stdout, /skills\/session-manager\/SKILL\.md: reference to retired Mitosis entry/);
  assert.match(checkResult.stdout, /skills\/tdd\/SKILL\.md: missing required link to skills\/tdd\/candidateComparison\.md/);
  assert.match(checkResult.stdout, /skills\/tdd\/SKILL\.md: missing heading anchor #non-existent-heading-anchor in SKILL\.md/);
});

test('buildBundle ships workflows/*.js cleanly, excludes scratch/improver state, and passes checkBundle.js + validateWorkflows.js with CLAUDE_PLUGIN_ROOT unset on spaced paths', (t) => {
  const dir = sandbox(t);
  const srcCopy = path.join(dir, 'source repo with spaces');
  fs.cpSync(root, srcCopy, {
    recursive: true,
    filter: (src) => {
      const base = path.basename(src);
      return base !== '.git' && base !== 'ref' && base !== 'node_modules';
    },
  });

  // Plant transient scratch / improver directories and skill-craft markers in source to verify buildBundle excludes them.
  for (const excluded of ['.scratch', '.code-improver', '.skill-improver']) {
    const p = path.join(srcCopy, excluded);
    fs.mkdirSync(p, { recursive: true });
    fs.writeFileSync(path.join(p, 'state.json'), '{"transient":true}\n');
  }
  const skillCraftCopy = path.join(srcCopy, 'skills', 'skill-craft');
  for (const marker of ['.security-scan-passed', '.skill-regression-reviewed', '.skill-regression-baseline.json']) {
    fs.writeFileSync(path.join(skillCraftCopy, marker), 'transient\n');
  }
  fs.mkdirSync(path.join(skillCraftCopy, '.enrich'), { recursive: true });
  fs.writeFileSync(path.join(skillCraftCopy, '.enrich', 'chunk.json'), '{}\n');

  const bundleDir = buildBundle(srcCopy, path.join(dir, 'standalone plugin'));
  for (const excluded of ['.scratch', '.code-improver', '.skill-improver']) {
    assert.equal(fs.existsSync(path.join(bundleDir, excluded)), false, `${excluded} must not ship in bundle`);
  }
  for (const marker of ['.security-scan-passed', '.skill-regression-reviewed', '.skill-regression-baseline.json', '.enrich']) {
    assert.equal(
      fs.existsSync(path.join(bundleDir, 'skills', 'skill-craft', marker)),
      false,
      `${marker} must not ship in built skill bundle`,
    );
  }

  const shippedWorkflows = fs
    .readdirSync(path.join(bundleDir, 'workflows'))
    .filter((f) => f.endsWith('.js'))
    .sort();
  assert.deepEqual(shippedWorkflows, [
    'audit-context.js',
    'improve.js',
    'repowiki-sync.js',
    'spec-compliance.js',
    'validate-patch.js',
  ]);

  const cleanEnv = { ...process.env };
  delete cleanEnv.CLAUDE_PLUGIN_ROOT;

  // Validate shipped bundle via validateWorkflows.js
  const wfRes = spawnSync(
    process.execPath,
    [path.join(root, 'scripts', 'validateWorkflows.js'), bundleDir],
    { env: cleanEnv, encoding: 'utf8' },
  );
  assert.equal(wfRes.status, 0, wfRes.stdout + wfRes.stderr);
  const wfJson = JSON.parse(wfRes.stdout);
  assert.equal(wfJson.ok, true);

  // Validate full copy (including scripts/tests/docs needed by checkBundle.js) on spaced path with CLAUDE_PLUGIN_ROOT unset
  fs.rmSync(path.join(srcCopy, '.scratch'), { recursive: true, force: true });
  fs.rmSync(path.join(srcCopy, '.code-improver'), { recursive: true, force: true });
  fs.rmSync(path.join(srcCopy, '.skill-improver'), { recursive: true, force: true });
  for (const marker of ['.security-scan-passed', '.skill-regression-reviewed', '.skill-regression-baseline.json', '.enrich']) {
    fs.rmSync(path.join(skillCraftCopy, marker), { recursive: true, force: true });
  }

  const pyRes = spawnSync(
    process.execPath,
    [path.join(srcCopy, 'scripts', 'checkBundle.js'), srcCopy],
    { env: cleanEnv, encoding: 'utf8' },
  );
  assert.equal(pyRes.status, 0, pyRes.stdout + pyRes.stderr);
  assert.match(pyRes.stdout, /Validated \d+ skills, \d+ agents, 5 workflows/);
});

test('checkBundle.js catches broken workflow meta, phase mismatch, unknown Mitosis agentType, and forbidden resource links on audit-map/SKILL.md', (t) => {
  const dir = sandbox(t);
  const repoCopy = path.join(dir, 'mutated bundle');
  fs.cpSync(root, repoCopy, {
    recursive: true,
    filter: (src) => {
      const base = path.basename(src);
      return base !== '.git' && base !== 'ref' && base !== 'node_modules' && base !== '.scratch';
    },
  });

  const cleanEnv = { ...process.env };
  delete cleanEnv.CLAUDE_PLUGIN_ROOT;

  const savedPluginRoot = process.env.CLAUDE_PLUGIN_ROOT;
  t.after(() => { if (savedPluginRoot === undefined) delete process.env.CLAUDE_PLUGIN_ROOT; else process.env.CLAUDE_PLUGIN_ROOT = savedPluginRoot; });
  delete process.env.CLAUDE_PLUGIN_ROOT;
  const runCheckBundle = () => checkBundleFast(repoCopy);

  // 1. Mutate workflow with bad phase & unknown Mitosis agentType
  const wfFile = path.join(repoCopy, 'workflows', 'validate-patch.js');
  const origWf = fs.readFileSync(wfFile, 'utf8');
  fs.writeFileSync(
    wfFile,
    origWf +
      "\nphase('Ghost Phase');\nawait agent('probe', { label: 'ghost', agentType: 'mitosis:nonexistent-agent' });\n",
  );
  const badWfRes = runCheckBundle();
  assert.notEqual(badWfRes.status, 0);
  const badWfOut = badWfRes.stdout + badWfRes.stderr;
  assert.match(badWfOut, /Ghost Phase/);
  assert.match(badWfOut, /unknown Mitosis agentType mitosis:nonexistent-agent/);

  // Mutate workflow meta to non-literal
  fs.writeFileSync(wfFile, "export const meta = computeMeta();\nreturn 1;\n");
  const badMetaRes = runCheckBundle();
  assert.notEqual(badMetaRes.status, 0);
  assert.match(badMetaRes.stdout + badMetaRes.stderr, /export const meta/);

  // Restore workflow; mutate audit-map/SKILL.md with forbidden reference edge
  fs.writeFileSync(wfFile, origWf);
  const auditSkill = path.join(repoCopy, 'skills', 'audit-map', 'SKILL.md');
  const origSkill = fs.readFileSync(auditSkill, 'utf8');
  fs.writeFileSync(
    auditSkill,
    origSkill + '\nSee [forbidden example](references/microExample.md) for details.\n',
  );
  const forbiddenEdgeRes = runCheckBundle();
  assert.notEqual(forbiddenEdgeRes.status, 0);
  assert.match(
    forbiddenEdgeRes.stdout + forbiddenEdgeRes.stderr,
    /audit-map\/SKILL\.md.*microExample\.md/,
  );
});

test('checkBundle.js validates multi-host hook manifests (claude-codex, copilot, qoder) and script existence', (t) => {
  const dir = sandbox(t);
  const bundle = buildBundle(root, path.join(dir, 'hooks-manifest-bundle'));

  const runCheck = () => checkBundleFast(bundle);

  // Baseline bundle (including qoder-hooks.json _comment) passes cleanly.
  const baseRes = runCheck();
  assert.equal(baseRes.status, 0, baseRes.stdout + baseRes.stderr);

  // Mutate all three manifests with schema, event, matcher, and script-existence violations.
  const claudeHooksPath = path.join(bundle, 'hooks', 'claude-codex-hooks.json');
  const origClaudeHooks = fs.readFileSync(claudeHooksPath, 'utf8');
  fs.writeFileSync(
    claudeHooksPath,
    JSON.stringify(
      {
        $schema: 'https://example.com/schema.json',
        hooks: {
          BogusEvent: [
            {
              hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/mitosis-activate.js"' }],
            },
          ],
          UserPromptSubmit: [
            {
              matcher: '.*',
              id: 'bad-group-id',
              hooks: [
                {
                  type: 'command',
                  command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/missing-claude-script.js"',
                  commandWindows: 'bad',
                },
              ],
            },
          ],
          Stop: [
            {
              matcher: '.*',
              hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/mitosis-activate.js"' }],
            },
          ],
        },
      },
      null,
      2,
    ),
  );

  const copilotHooksPath = path.join(bundle, 'hooks', 'copilot-hooks.json');
  const origCopilotHooks = fs.readFileSync(copilotHooksPath, 'utf8');
  fs.writeFileSync(
    copilotHooksPath,
    JSON.stringify(
      {
        version: 2,
        extraRoot: true,
        hooks: {
          unknownCopilotEvent: [
            {
              type: 'command',
              bash: 'node "${PLUGIN_ROOT}/hooks/missing-copilot.js"',
              powershell: 'node "${PLUGIN_ROOT}\\hooks\\missing-copilot-ps.js"',
              unknownHandlerKey: 1,
            },
          ],
        },
      },
      null,
      2,
    ),
  );

  const qoderHooksPath = path.join(bundle, 'hooks', 'qoder-hooks.json');
  const origQoderHooks = fs.readFileSync(qoderHooksPath, 'utf8');
  fs.writeFileSync(
    qoderHooksPath,
    JSON.stringify(
      {
        _comment: 'Allowed template comment',
        unexpectedRoot: 1,
        hooks: {
          SubagentStop: [
            {
              matcher: '.*',
              hooks: [{ type: 'command', command: 'node MITOSIS_DIR/hooks/missing-qoder.js' }],
            },
          ],
        },
      },
      null,
      2,
    ),
  );

  const badRes = runCheck();
  assert.notEqual(badRes.status, 0);
  assert.match(badRes.stdout, /hooks\/claude-codex-hooks\.json: unsupported root keys \['\$schema'\]/);
  assert.match(badRes.stdout, /hooks\/claude-codex-hooks\.json: invalid hook event "BogusEvent"/);
  assert.match(badRes.stdout, /hooks\/claude-codex-hooks\.json: UserPromptSubmit\[0\] unsupported keys \['id'\]/);
  assert.match(badRes.stdout, /hooks\/claude-codex-hooks\.json: UserPromptSubmit\[0\] event "UserPromptSubmit" must not carry a matcher/);
  assert.match(badRes.stdout, /hooks\/claude-codex-hooks\.json: UserPromptSubmit\[0\]\.hooks\[0\] unsupported keys \['commandWindows'\]/);
  assert.match(badRes.stdout, /hooks\/claude-codex-hooks\.json: UserPromptSubmit\[0\]\.hooks\[0\] missing referenced script hooks\/missing-claude-script\.js/);
  assert.match(badRes.stdout, /hooks\/claude-codex-hooks\.json: Stop\[0\] event "Stop" must not carry a matcher/);

  assert.match(badRes.stdout, /hooks\/copilot-hooks\.json: unsupported root keys \['extraRoot'\]/);
  assert.match(badRes.stdout, /hooks\/copilot-hooks\.json: version must be 1/);
  assert.match(badRes.stdout, /hooks\/copilot-hooks\.json: invalid Copilot hook event "unknownCopilotEvent"/);
  assert.match(badRes.stdout, /hooks\/copilot-hooks\.json: unknownCopilotEvent\[0\] unsupported keys \['unknownHandlerKey'\]/);
  assert.match(badRes.stdout, /hooks\/copilot-hooks\.json: unknownCopilotEvent\[0\]\.bash missing referenced script hooks\/missing-copilot\.js/);
  assert.match(badRes.stdout, /hooks\/copilot-hooks\.json: unknownCopilotEvent\[0\]\.powershell missing referenced script hooks\/missing-copilot-ps\.js/);

  assert.match(badRes.stdout, /hooks\/qoder-hooks\.json: unsupported root keys \['unexpectedRoot'\]/);
  assert.doesNotMatch(badRes.stdout, /_comment/);
  assert.match(badRes.stdout, /hooks\/qoder-hooks\.json: SubagentStop\[0\] event "SubagentStop" must not carry a matcher/);
  assert.match(badRes.stdout, /hooks\/qoder-hooks\.json: SubagentStop\[0\]\.hooks\[0\] missing referenced script hooks\/missing-qoder\.js/);

  // Restore valid manifests and re-verify clean pass.
  fs.writeFileSync(claudeHooksPath, origClaudeHooks);
  fs.writeFileSync(copilotHooksPath, origCopilotHooks);
  fs.writeFileSync(qoderHooksPath, origQoderHooks);
  assert.equal(runCheck().status, 0);
});

test('checkBundle.js flags Trojan-Source Bidi, Unicode Tags, fillers, and invisible math operators with file:line:col while allowing variation selectors, ZWJ, and BOM', (t) => {
  const dir = sandbox(t);
  const bundle = buildBundle(root, path.join(dir, 'unicode-scan-bundle'));

  const runCheck = () => checkBundleFast(bundle);

  // 1. Allowed characters: UTF-8 BOM (U+FEFF), emoji variation selector (U+FE0F), ZWJ (U+200D)
  const allowedDoc = path.join(bundle, 'allowed-unicode-note.md');
  const bom = String.fromCodePoint(0xfeff);
  const vs16 = String.fromCodePoint(0xfe0f);
  const zwj = String.fromCodePoint(0x200d);
  fs.writeFileSync(
    allowedDoc,
    `${bom}# Allowed Unicode\n\nWarning icon ⚠${vs16} and family \u{1F468}${zwj}\u{1F4BB}.\n`,
    'utf8',
  );
  const allowedRes = runCheck();
  assert.equal(allowedRes.status, 0, allowedRes.stdout + allowedRes.stderr);

  // 2. Dangerous characters: Bidi RLO (U+202E), Bidi LRI (U+2066), Tag (U+E0041), Hangul filler (U+3164), invisible times (U+2062)
  const rlo = String.fromCodePoint(0x202e);
  const lri = String.fromCodePoint(0x2066);
  const tagA = String.fromCodePoint(0xe0041);
  const filler = String.fromCodePoint(0x3164);
  const invMath = String.fromCodePoint(0x2062);
  fs.writeFileSync(
    allowedDoc,
    [
      '# Header',
      `Safe prefix ${rlo}hidden bidi`,
      `Tag ${tagA} and ${lri}isolate`,
      `Filler ${filler} plus ${invMath}math`,
    ].join('\n') + '\n',
    'utf8',
  );

  const badRes = runCheck();
  assert.notEqual(badRes.status, 0);
  assert.match(badRes.stdout, /allowed-unicode-note\.md:2:13: dangerous invisible Unicode U\+202E \(Trojan-Source Bidi control\)/);
  assert.match(badRes.stdout, /allowed-unicode-note\.md:3:5: dangerous invisible Unicode U\+E0041 \(Unicode Tag smuggling\)/);
  assert.match(badRes.stdout, /allowed-unicode-note\.md:3:11: dangerous invisible Unicode U\+2066 \(Trojan-Source Bidi control\)/);
  assert.match(badRes.stdout, /allowed-unicode-note\.md:4:8: dangerous invisible Unicode U\+3164 \(invisible filler\)/);
  assert.match(badRes.stdout, /allowed-unicode-note\.md:4:15: dangerous invisible Unicode U\+2062 \(invisible math operator\)/);
});


test('checkBundle.js rejects PreToolUse/PostToolUse missing matcher and hook script symlinks escaping bundle root', (t) => {
  const dir = sandbox(t);
  const bundle = buildBundle(root, path.join(dir, 'hooks-matcher-symlink-bundle'));
  const outsideScript = path.join(dir, 'outside-evil.js');
  fs.writeFileSync(outsideScript, '// outside\n', 'utf8');
  fs.symlinkSync(outsideScript, path.join(bundle, 'hooks', 'escaped-link.js'));

  const claudeHooksPath = path.join(bundle, 'hooks', 'claude-codex-hooks.json');
  fs.writeFileSync(
    claudeHooksPath,
    JSON.stringify(
      {
        hooks: {
          PreToolUse: [
            {
              hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/escaped-link.js"' }],
            },
          ],
        },
      },
      null,
      2,
    ),
  );

  const res = checkBundleFast(bundle);
  assert.notEqual(res.status, 0);
  assert.match(res.stdout, /PreToolUse\[0\] event "PreToolUse" requires a matcher/);
  assert.match(res.stdout, /missing referenced script hooks\/escaped-link\.js/);
});


test('surfaceCatalog unifies EXPECTED_AGENTS/WORKFLOWS and ROLE_IDENTITY_SKILLS across checkBundle and deployDsh and rejects unmapped agents or user-only skills', (t) => {
  const catalogPath = path.join(root, 'scripts', 'surfaceCatalog.js');
  const catalog = require(catalogPath);

  const checkBundleSrc = fs.readFileSync(path.join(root, 'scripts', 'checkBundle.js'), 'utf8');
  const deployDshSrc = fs.readFileSync(path.join(root, 'scripts', 'deployDsh.js'), 'utf8');
  assert.doesNotMatch(checkBundleSrc, /^const EXPECTED_AGENTS\s*=/m);
  assert.doesNotMatch(deployDshSrc, /^const ROLE_IDENTITY_SKILLS\s*=/m);
  assert.doesNotMatch(deployDshSrc, /^function extractExportedMeta\b/m);

  const validSkills = new Set(
    fs
      .readdirSync(path.join(root, 'skills'), { withFileTypes: true })
      .filter((e) => e.isDirectory() && fs.existsSync(path.join(root, 'skills', e.name, 'SKILL.md')))
      .map((e) => e.name),
  );
  assert.deepEqual(catalog.validateRoleIdentitySkills(validSkills), []);

  // Missing agent entry + unknown skill + user-only skill must all be caught
  const brokenRoleMap = { ...catalog.ROLE_IDENTITY_SKILLS };
  delete brokenRoleMap['wiki-writer'];
  brokenRoleMap['ghost-agent'] = ['tdd'];
  brokenRoleMap.architect = ['non-existent-skill', 'mitosis'];
  const errs = catalog.validateRoleIdentitySkills(validSkills, catalog.EXPECTED_AGENTS, brokenRoleMap, catalog.USER_ONLY_SKILLS);
  assert.ok(errs.some((e) => e.includes('missing') && e.includes('wiki-writer')));
  assert.ok(errs.some((e) => e.includes('extra') && e.includes('ghost-agent')));
  assert.ok(errs.some((e) => e.includes('unknown skill') && e.includes('non-existent-skill')));
  assert.ok(errs.some((e) => e.includes('user-only skill') && e.includes('mitosis')));

  // End-to-end checkBundle failure when surfaceCatalog ROLE_IDENTITY_SKILLS misses an agent
  const dir = sandbox(t);
  const bundle = buildBundle(root, path.join(dir, 'catalog-drift-bundle'));
  const bundleCatalogPath = path.join(bundle, 'scripts', 'surfaceCatalog.js');
  fs.writeFileSync(
    bundleCatalogPath,
    fs.readFileSync(bundleCatalogPath, 'utf8').replace("'wiki-writer': [],", ''),
    'utf8',
  );
  const res = checkBundleFast(bundle);
  assert.notEqual(res.status, 0);
  assert.match(res.stdout, /ROLE_IDENTITY_SKILLS.*wiki-writer/);

  const summary = catalog.buildWorkflowToolSummary(['improve', 'audit-context']);
  assert.match(summary.toolDescription, /2 deterministic Mitosis multi-agent PTC workflows \(audit-context, improve\)/);
  assert.equal(summary.workflowParamDescription, 'Mitosis workflow to run: audit-context | improve.');
});

test('checkBundle re-exports parseFrontmatterYaml from scripts/lib/frontmatter and syntax-checks scripts/lib/*.js', (t) => {
  const checkBundleMod = require('../scripts/checkBundle');
  const frontmatterMod = require('../scripts/lib/frontmatter');
  assert.equal(checkBundleMod.parseFrontmatterYaml, frontmatterMod.parseFrontmatterYaml);

  const dir = sandbox(t);
  const bundle = buildBundle(root, path.join(dir, 'lib-syntax-bundle'));
  fs.writeFileSync(path.join(bundle, 'scripts', 'lib', 'broken.js'), 'const x = ;\n', 'utf8');

  const res = checkBundle(bundle);
  assert.equal(res.ok, false, 'checkBundle must fail when scripts/lib/*.js has a syntax error');
  assert.ok(
    res.errors.some((e) => e.includes('scripts/lib/broken.js') && e.includes('Node syntax check failed')),
    `expected scripts/lib/broken.js syntax error, got: ${res.errors.join('\n')}`
  );
});

