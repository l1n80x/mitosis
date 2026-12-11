const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { getSessionInstructions } = require('../hooks/workflowProtocol');
const { buildBundle } = require('../scripts/buildBundle');
const {
  scanDebt,
  parseDebtComment,
  findCommentStart,
  formatLedger,
} = require('../skills/mitosis-review/scripts/scanDebt.js');
const root = path.join(__dirname, '..');

function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis workflow '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function run(script, dir, input = {}, extra = {}) {
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, CLAUDE_CONFIG_DIR: path.join(dir, 'config'), XDG_CONFIG_HOME: path.join(dir, 'xdg'), ...extra };
  for (const key of ['PLUGIN_DATA', 'COPILOT_PLUGIN_DATA', 'QODER_SESSION_ID', 'CLAUDE_PLUGIN_ROOT']) delete env[key];
  return spawnSync(process.execPath, [script], { env, input: JSON.stringify(input), encoding: 'utf8', timeout: 20000 });
}

for (const mode of ['lite', 'full', 'ultra', 'off']) {
  test(`only mode guidance is injected in ${mode}`, () => {
    const text = getSessionInstructions(mode);
    assert.doesNotMatch(text, /Mitosis Workflow Protocol|<security_and_completion>/);
    if (mode === 'off') assert.equal(text, '');
    else assert.match(text, new RegExp('MITOSIS MODE ACTIVE — level: ' + mode));
  });
}

test('default off injects no core rules on either lifecycle event', (t) => {
  const dir = sandbox(t);
  for (const script of ['mitosis-activate.js', 'mitosis-subagent.js']) {
    const result = run(path.join(root, 'hooks', script), dir, {}, { MITOSIS_DEFAULT_MODE: 'off' });
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /Mitosis Workflow Protocol|<security_and_completion>/);
    assert.doesNotMatch(result.stdout, /MITOSIS MODE ACTIVE/);
  }
  assert.equal(fs.readFileSync(path.join(dir, 'config', '.mitosis-active'), 'utf8'), 'off');
});

test('lifecycle injection is independent of host core text', (t) => {
  const dir = sandbox(t);
  const config = path.join(dir, 'config');
  fs.mkdirSync(config, { recursive: true });
  const host = path.join(config, 'CLAUDE.md');
  const core = '# Mitosis Workflow Protocol\n\n<security_and_completion>\nKeep secrets out of source.\n</security_and_completion>\n';
  fs.writeFileSync(path.join(config, '.mitosis-statusline-nudged'), '');
  for (const mode of ['full', 'off']) {
    for (const script of ['mitosis-activate.js', 'mitosis-subagent.js']) {
      const outputs = [];
      for (const text of [null, core, '# Custom host rules\nNever discard my work.\n']) {
        if (text === null) fs.rmSync(host, { force: true });
        else fs.writeFileSync(host, text);
        const result = run(path.join(root, 'hooks', script), dir,
          { source: 'startup', agent_type: 'mitosis:code-reviewer' }, { MITOSIS_DEFAULT_MODE: mode });
        assert.equal(result.status, 0, result.stderr);
        assert.doesNotMatch(result.stdout, /<security_and_completion>|Mitosis Workflow Protocol/);
        if (text !== null) assert.equal(fs.readFileSync(host, 'utf8'), text);
        outputs.push(result.stdout);
      }
      assert.equal(outputs[0], outputs[1]);
      assert.equal(outputs[1], outputs[2]);
    }
  }
});

test('namespaced mode commands switch and stop without persisting the default', (t) => {
  const dir = sandbox(t);
  const tracker = path.join(root, 'hooks', 'mitosis-mode-tracker.js');
  assert.equal(run(tracker, dir, { prompt: '/mitosis:mitosis ultra' }).status, 0);
  assert.equal(fs.readFileSync(path.join(dir, 'config', '.mitosis-active'), 'utf8'), 'ultra');
  assert.equal(run(tracker, dir, { prompt: 'stop mitosis' }).status, 0);
  assert.equal(fs.readFileSync(path.join(dir, 'config', '.mitosis-active'), 'utf8'), 'off');
  assert.equal(fs.existsSync(path.join(dir, 'xdg', 'mitosis', 'config.json')), false);
});

for (const source of ['compact', 'resume']) {
  for (const selected of ['lite', 'ultra', 'off']) {
    test(`${source} preserves explicitly selected ${selected} mode`, (t) => {
      const dir = sandbox(t);
      const activate = path.join(root, 'hooks', 'mitosis-activate.js');
      const tracker = path.join(root, 'hooks', 'mitosis-mode-tracker.js');
      const env = { MITOSIS_DEFAULT_MODE: 'full' };
      assert.equal(run(activate, dir, { source: 'startup' }, env).status, 0);
      assert.equal(run(tracker, dir, { prompt: `/mitosis:mitosis ${selected}` }, env).status, 0);
      const result = run(activate, dir, { source }, env);
      assert.equal(result.status, 0, result.stderr);
      assert.doesNotMatch(result.stdout, /Mitosis Workflow Protocol|<security_and_completion>/);
      if (selected === 'off') {
        assert.doesNotMatch(result.stdout, /MITOSIS MODE ACTIVE/);
        assert.equal(fs.readFileSync(path.join(dir, 'config', '.mitosis-active'), 'utf8'), 'off');
      } else {
        assert.match(result.stdout, new RegExp('MITOSIS MODE ACTIVE — level: ' + selected));
        assert.equal(fs.readFileSync(path.join(dir, 'config', '.mitosis-active'), 'utf8'), selected);
      }
      const fresh = run(activate, dir, { source: 'clear' }, env);
      assert.match(fresh.stdout, /MITOSIS MODE ACTIVE — level: full/);
    });
  }
}

test('bundle mode guidance works without ref, old source paths or skill Markdown', (t) => {
  const dir = sandbox(t);
  const bundle = buildBundle(root, path.join(dir, 'standalone plugin'));
  assert.equal(fs.existsSync(path.join(bundle, 'ref')), false);
  assert.equal(fs.existsSync(path.join(bundle, '.git')), false);
  for (const source of ['startup', 'resume', 'clear', 'compact']) {
    const result = run(path.join(bundle, 'hooks', 'mitosis-activate.js'), dir, { source }, { MITOSIS_DEFAULT_MODE: 'lite' });
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /Mitosis Workflow Protocol|<security_and_completion>/);
    assert.match(result.stdout, /MITOSIS MODE ACTIVE — level: lite/);
  }
  const activate = path.join(bundle, 'hooks', 'mitosis-activate.js');
  const env = { MITOSIS_DEFAULT_MODE: 'full' };
  const before = run(activate, dir, { source: 'startup' }, env);
  assert.equal(before.status, 0, before.stderr);
  fs.unlinkSync(path.join(bundle, 'skills', 'mitosis', 'SKILL.md'));
  const result = run(activate, dir, { source: 'startup' }, env);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, before.stdout);
  assert.match(result.stdout, /MITOSIS MODE ACTIVE — level: full/);
  assert.doesNotMatch(result.stdout, /Reuse ladder|Mitosis Workflow Protocol|<security_and_completion>/);
});

test('checker reports syntax errors, remains quiet for clean files, and throttles', (t) => {
  const dir = sandbox(t);
  const checker = path.join(root, 'hooks', 'checkAfterEdit.mjs');
  const file = path.join(dir, 'sample.js');
  const payload = { tool_name: 'Write', tool_input: { file_path: file }, cwd: dir, session_id: 'fixture' };
  fs.writeFileSync(file, 'const valid = 1;\n');
  let result = run(checker, dir, payload);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { continue: true });
  fs.writeFileSync(file, 'const = ;\n');
  result = run(checker, dir, { ...payload, session_id: 'broken' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(JSON.parse(result.stdout).hookSpecificOutput.additionalContext, /SyntaxError/);
  result = run(checker, dir, { ...payload, session_id: 'broken' });
  assert.deepEqual(JSON.parse(result.stdout), { continue: true });
  assert.ok(fs.existsSync(path.join(dir, 'config', 'state', 'checkAfterEdit-broken.json')));
});

test('checker safely skips absent tools and malformed payloads', (t) => {
  const dir = sandbox(t);
  const checker = path.join(root, 'hooks', 'checkAfterEdit.mjs');
  const file = path.join(dir, 'test.py');
  fs.writeFileSync(file, 'broken =\n');
  for (const payload of [{}, { tool_name: 'Write', tool_input: { file_path: file }, session_id: '../../escape' }]) {
    const result = run(checker, dir, payload, { PATH: '' });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { continue: true });
  }
});

test('checker timeouts remain non-blocking and back off', { skip: process.platform === 'win32' }, (t) => {
  const dir = sandbox(t);
  const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'ruff'), '#!' + process.execPath + '\nsetTimeout(() => {}, 30000);\n', { mode: 0o755 });
  const file = path.join(dir, 'test.py'); fs.writeFileSync(file, 'x = 1\n');
  const payload = { tool_name: 'Write', tool_input: { file_path: file }, session_id: 'timeout' };
  const result = run(path.join(root, 'hooks', 'checkAfterEdit.mjs'), dir, payload, { PATH: bin, MITOSIS_CHECK_TIMEOUT_MS: '200' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { continue: true });
  const state = JSON.parse(fs.readFileSync(path.join(dir, 'config', 'state', 'checkAfterEdit-timeout.json')));
  assert.equal(state.units[file].timedOut, true);
});

test('checker attributes multi-file tsc output to edited file and ignores warnings', { skip: process.platform === 'win32' }, (t) => {
  const dir = sandbox(t);
  const checker = path.join(root, 'hooks', 'checkAfterEdit.mjs');
  const projDir = path.join(dir, 'proj');
  const extBinDir = path.join(dir, 'trusted-bin');
  fs.mkdirSync(projDir, { recursive: true });
  fs.mkdirSync(extBinDir, { recursive: true });
  fs.writeFileSync(path.join(projDir, 'tsconfig.json'), '{}\n');
  const target = path.join(projDir, 'target.ts');
  const other = path.join(projDir, 'other.ts');
  fs.writeFileSync(target, 'export const x = 1;\n');
  fs.writeFileSync(other, 'export const y: number = "bad";\n');

  const tscBin = path.join(extBinDir, 'tsc');
  fs.writeFileSync(
    tscBin,
    '#!' + process.execPath + '\n' +
    'process.stdout.write(process.env.TSC_FAKE_OUT || "");\n' +
    'process.exit(1);\n',
    { mode: 0o755 },
  );

  // Case 1: error in other.ts, only warning in target.ts -> stays quiet
  const warnOnlyOut = [
    'other.ts(1,14): error TS2322: Type string is not assignable to type number.',
    'target.ts(1,14): warning TS6133: x is declared but its value is never read.',
  ].join('\n') + '\n';
  let result = run(
    checker,
    dir,
    { tool_name: 'Write', tool_input: { file_path: target }, cwd: projDir, session_id: 'tsc-warn' },
    { PATH: extBinDir, TSC_FAKE_OUT: warnOnlyOut },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { continue: true });

  // Case 2: errors in both other.ts and target.ts -> reports only target.ts error
  const targetErrOut = [
    'other.ts(1,14): error TS2322: OtherBad',
    'target.ts(2,5): error TS2322: TypeBad',
  ].join('\n') + '\n';
  result = run(
    checker,
    dir,
    { tool_name: 'Write', tool_input: { file_path: target }, cwd: projDir, session_id: 'tsc-err' },
    { PATH: extBinDir, TSC_FAKE_OUT: targetErrOut },
  );
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout);
  assert.match(parsed.hookSpecificOutput.additionalContext, /target\.ts\(2,5\): error TS2322: TypeBad/);
  assert.doesNotMatch(parsed.hookSpecificOutput.additionalContext, /other\.ts|OtherBad/);
});

test('checker does not throttle sibling files or new content edits within 10s, only identical file content', { skip: process.platform === 'win32' }, (t) => {
  const dir = sandbox(t);
  const checker = path.join(root, 'hooks', 'checkAfterEdit.mjs');

  // 1. Modifying the same file (a.js) with new broken content within 10s still checks and reports,
  // while re-running on unchanged a.js within 10s throttles.
  const fileA = path.join(dir, 'a.js');
  fs.writeFileSync(fileA, 'const ok = 1;\n');
  let res = run(checker, dir, { tool_name: 'Write', tool_input: { file_path: fileA }, cwd: dir, session_id: 'hash-js' });
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(JSON.parse(res.stdout), { continue: true });

  fs.writeFileSync(fileA, 'const broken1 = ;\n');
  res = run(checker, dir, { tool_name: 'Write', tool_input: { file_path: fileA }, cwd: dir, session_id: 'hash-js' });
  assert.equal(res.status, 0, res.stderr);
  assert.match(JSON.parse(res.stdout).hookSpecificOutput.additionalContext, /SyntaxError/);

  // Re-running on unchanged a.js within 10s throttles
  res = run(checker, dir, { tool_name: 'Write', tool_input: { file_path: fileA }, cwd: dir, session_id: 'hash-js' });
  assert.deepEqual(JSON.parse(res.stdout), { continue: true });

  // Modifying a.js again with different broken content within 10s still reports
  fs.writeFileSync(fileA, 'function ( {}\n');
  res = run(checker, dir, { tool_name: 'Write', tool_input: { file_path: fileA }, cwd: dir, session_id: 'hash-js' });
  assert.equal(res.status, 0, res.stderr);
  assert.match(JSON.parse(res.stdout).hookSpecificOutput.additionalContext, /SyntaxError/);

  // 2. Editing a.ts followed immediately by editing b.ts under the same tsconfig.json within 10s
  // checks both files instead of throttling b.ts.
  const tsProjDir = path.join(dir, 'ts-proj');
  const extBinDir = path.join(dir, 'trusted-bin');
  fs.mkdirSync(tsProjDir, { recursive: true });
  fs.mkdirSync(extBinDir, { recursive: true });
  fs.writeFileSync(path.join(tsProjDir, 'tsconfig.json'), '{}\n');
  const tsA = path.join(tsProjDir, 'a.ts');
  const tsB = path.join(tsProjDir, 'b.ts');
  fs.writeFileSync(tsA, 'export const a: number = "badA";\n');
  fs.writeFileSync(tsB, 'export const b: number = "badB";\n');

  const tscBin = path.join(extBinDir, 'tsc');
  fs.writeFileSync(
    tscBin,
    '#!' + process.execPath + '\n' +
    'process.stdout.write("a.ts(1,14): error TS2322: BadA\\nb.ts(1,14): error TS2322: BadB\\n");\n' +
    'process.exit(1);\n',
    { mode: 0o755 },
  );

  res = run(
    checker,
    dir,
    { tool_name: 'Write', tool_input: { file_path: tsA }, cwd: tsProjDir, session_id: 'hash-ts' },
    { PATH: extBinDir },
  );
  assert.equal(res.status, 0, res.stderr);
  assert.match(JSON.parse(res.stdout).hookSpecificOutput.additionalContext, /a\.ts\(1,14\): error TS2322: BadA/);

  // Immediate edit to b.ts under the same tsconfig.json must not be throttled
  res = run(
    checker,
    dir,
    { tool_name: 'Write', tool_input: { file_path: tsB }, cwd: tsProjDir, session_id: 'hash-ts' },
    { PATH: extBinDir },
  );
  assert.equal(res.status, 0, res.stderr);
  assert.match(JSON.parse(res.stdout).hookSpecificOutput.additionalContext, /b\.ts\(1,14\): error TS2322: BadB/);

  // Re-running on unchanged b.ts within 10s throttles
  res = run(
    checker,
    dir,
    { tool_name: 'Write', tool_input: { file_path: tsB }, cwd: tsProjDir, session_id: 'hash-ts' },
    { PATH: extBinDir },
  );
  assert.deepEqual(JSON.parse(res.stdout), { continue: true });

  // 3. ABA sequence: editing/re-saving a.ts after b.ts was edited re-checks a.ts (not throttled by stale a.ts hash)
  res = run(
    checker,
    dir,
    { tool_name: 'Write', tool_input: { file_path: tsA }, cwd: tsProjDir, session_id: 'hash-ts' },
    { PATH: extBinDir },
  );
  assert.equal(res.status, 0, res.stderr);
  assert.match(JSON.parse(res.stdout).hookSpecificOutput.additionalContext, /a\.ts\(1,14\): error TS2322: BadA/);
});

test('checkBundle.js rejects missing tools list and Write in read-only agents', (t) => {
  const dir = sandbox(t);
  const bundle = buildBundle(root, path.join(dir, 'bad-bundle'));

  // Remove tools list from architect.md
  const architectPath = path.join(bundle, 'agents', 'architect.md');
  const architectText = fs.readFileSync(architectPath, 'utf8').replace(/^tools:.*\n/m, '');
  fs.writeFileSync(architectPath, architectText);

  // Add Write to read-only agent code-reviewer.md
  const reviewerPath = path.join(bundle, 'agents', 'code-reviewer.md');
  const reviewerText = fs.readFileSync(reviewerPath, 'utf8').replace(
    'tools: ["Read", "Grep", "Glob", "Bash"]',
    'tools: ["Read", "Write", "Grep", "Glob", "Bash"]',
  );
  fs.writeFileSync(reviewerPath, reviewerText);

  const checkResult = spawnSync(process.execPath, [path.join(root, 'scripts', 'checkBundle.js'), bundle], {
    encoding: 'utf8',
  });
  assert.notEqual(checkResult.status, 0, 'checkBundle.js must exit non-zero on invalid agent frontmatter');
  assert.match(checkResult.stdout, /architect\.md: missing tools list/);
  assert.match(checkResult.stdout, /code-reviewer\.md: read-only agent must not have Write or Edit tools/);
});

test('checkBundle.js rejects skill frontmatter, agent boundary, retired entry, anchor, and resource graph violations', (t) => {
  const dir = sandbox(t);
  const bundle = buildBundle(root, path.join(dir, 'structural-violations-bundle'));

  // 1. Skill frontmatter violations: unknown key, missing disable-model-invocation on chart,
  // missing user-invocable: false on doc-standard, and context: fork wrapper on ship.
  const chartPath = path.join(bundle, 'skills', 'chart', 'SKILL.md');
  fs.writeFileSync(
    chartPath,
    fs.readFileSync(chartPath, 'utf8')
      .replace(/^disable-model-invocation: true\n/m, 'unexpected-key: true\n'),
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
  assert.match(checkResult.stdout, /chart: disable-model-invocation mismatch/);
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

test('scanDebt.js: findCommentStart ignores string, template, and regex literals and detects comment prefixes', () => {
  assert.equal(findCommentStart("const s = '// mitosis: fake';"), null);
  assert.equal(findCommentStart('const d = "/* mitosis: fake */ # fake";'), null);
  assert.equal(findCommentStart('const t = `// mitosis: ${1} -- fake`;'), null);
  assert.equal(findCommentStart('const r = /^\\/\\*\\s*mitosis:\\s*/i;'), null);

  assert.deepEqual(
    findCommentStart("const s = '// not comment'; // mitosis: real comment"),
    { index: 28, prefix: '//' },
  );
  assert.deepEqual(
    findCommentStart('const r = /a\\/b/g; /* mitosis: block comment */'),
    { index: 19, prefix: '/*' },
  );
  assert.deepEqual(
    findCommentStart('x = 1  # mitosis: hash comment'),
    { index: 7, prefix: '#' },
  );
  assert.deepEqual(
    findCommentStart('SELECT 1 -- mitosis: sql comment'),
    { index: 9, prefix: '--' },
  );
});

test('scanDebt.js: parseDebtComment classifies ok, no-condition, and no-trigger comments', () => {
  const explicitOk = parseDebtComment(
    '// mitosis: linear scan over active hooks. ceiling: <= 50 hooks. upgrade: switch to Map when hook count exceeds 50.',
  );
  assert.equal(explicitOk.tag, 'ok');
  assert.deepEqual(explicitOk.tags, []);
  assert.equal(explicitOk.hasTrigger, true);
  assert.equal(explicitOk.hasCondition, true);
  assert.equal(explicitOk.summary, 'linear scan over active hooks');
  assert.equal(explicitOk.ceiling, '<= 50 hooks');
  assert.match(explicitOk.upgrade, /switch to Map when hook count exceeds 50/);

  const implicitOk = parseDebtComment(
    '# mitosis: single-file JSON state; switch to SQLite if concurrent writers appear.',
  );
  assert.equal(implicitOk.tag, 'ok');
  assert.equal(implicitOk.hasTrigger, true);
  assert.equal(implicitOk.hasCondition, true);

  const noCondition = parseDebtComment(
    '// mitosis: in-memory queue; ceiling: single process; upgrade: switch to Redis Streams.',
  );
  assert.equal(noCondition.tag, 'no-condition');
  assert.deepEqual(noCondition.tags, ['no-condition']);
  assert.equal(noCondition.hasTrigger, true);
  assert.equal(noCondition.hasCondition, false);

  const noTrigger = parseDebtComment(
    '// mitosis: polling loop kept simple for local dev.',
  );
  assert.equal(noTrigger.tag, 'no-trigger');
  assert.deepEqual(noTrigger.tags, ['no-trigger']);
  assert.equal(noTrigger.hasTrigger, false);
  assert.equal(noTrigger.hasCondition, false);
  assert.equal(noTrigger.upgrade, null);
});

test('scanDebt.js: scanDebt, formatLedger, and CLI scan sandboxed files deterministically', (t) => {
  const dir = sandbox(t);
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'node_modules', 'pkg'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'ref'), { recursive: true });

  fs.writeFileSync(
    path.join(dir, 'src', 'b.py'),
    [
      'def run():',
      '    # mitosis: sequential batching',
      '    # ceiling: < 100 items per run',
      '    # upgrade: parallelize once batch size exceeds 100',
      '    return True',
    ].join('\n') + '\n',
  );

  fs.writeFileSync(
    path.join(dir, 'src', 'a.js'),
    [
      'const label = "// mitosis: ignored inside string literal";',
      '// mitosis: synchronous fs read; switch to streaming if file size exceeds 10MB.',
      'const x = 1; // mitosis: hardcoded timeout for local CLI.',
      '/* mitosis: flat array;',
      ' * ceiling: 20 entries;',
      ' * upgrade: replace with Set',
      ' */',
    ].join('\n') + '\n',
  );

  // Skipped extensions and excluded directories must not be reported.
  fs.writeFileSync(path.join(dir, 'README.md'), '// mitosis: markdown comment should be skipped\n');
  fs.writeFileSync(path.join(dir, 'data.json'), '{"note": "// mitosis: json should be skipped"}\n');
  fs.writeFileSync(path.join(dir, 'node_modules', 'pkg', 'index.js'), '// mitosis: ignored node_modules\n');
  fs.writeFileSync(path.join(dir, 'ref', 'legacy.js'), '// mitosis: ignored ref dir\n');

  const result = scanDebt('repo', { rootDir: dir });
  assert.equal(result.totalMarkers, 4);
  assert.equal(result.noTriggerCount, 1);
  assert.equal(result.noConditionCount, 1);
  assert.deepEqual(
    result.markers.map((m) => `${m.file}:${m.line}:${m.tag}`),
    [
      'src/a.js:2:ok',
      'src/a.js:3:no-trigger',
      'src/a.js:4:no-condition',
      'src/b.py:2:ok',
    ],
  );

  const ledger = formatLedger(result);
  assert.match(ledger, /src\/a\.js:2, synchronous fs read\./);
  assert.match(ledger, /src\/a\.js:3, hardcoded timeout for local CLI\..*\[no-trigger\]/);
  assert.match(ledger, /src\/a\.js:4, flat array\..*\[no-condition\]/);
  assert.match(ledger, /src\/b\.py:2, sequential batching\./);
  assert.match(ledger, /4 markers, 1 with no trigger\./);

  const scriptPath = path.join(root, 'skills', 'mitosis-review', 'scripts', 'scanDebt.js');
  const cliText = spawnSync(process.execPath, [scriptPath, 'repo', '--root', dir], { encoding: 'utf8' });
  assert.equal(cliText.status, 0, cliText.stderr);
  assert.equal(cliText.stdout.trim(), ledger);

  const cliJson = spawnSync(process.execPath, [scriptPath, 'repo', '--root', dir, '--json'], { encoding: 'utf8' });
  assert.equal(cliJson.status, 0, cliJson.stderr);
  const parsedJson = JSON.parse(cliJson.stdout);
  assert.equal(parsedJson.totalMarkers, 4);
  assert.equal(parsedJson.noTriggerCount, 1);
  assert.equal(parsedJson.noConditionCount, 1);

  const emptyDir = path.join(dir, 'empty');
  fs.mkdirSync(emptyDir);
  assert.equal(
    formatLedger(scanDebt('repo', { rootDir: emptyDir })),
    '0 markers, 0 with no trigger. No mitosis: debt. Clean ledger.',
  );
});

test('scanDebt.js handles inline closed block comments, trailing code after block comments, multi-line JSDoc, and comma-separated --exclude', (t) => {
  const dir = sandbox(t);
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'dirA'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'dirB'), { recursive: true });

  fs.writeFileSync(
    path.join(dir, 'src', 'inline.js'),
    [
      'const x = /* note */ 1; // mitosis: inline ceiling; upgrade when > 10',
      '/* mitosis: block ceiling; upgrade when > 10 */ const y = 2;',
      '/**',
      ' * mitosis: multiline block; upgrade if > 5',
      ' */',
    ].join('\n') + '\n',
  );
  fs.writeFileSync(path.join(dir, 'dirA', 'skipA.js'), '// mitosis: skip A; upgrade when > 1\n');
  fs.writeFileSync(path.join(dir, 'dirB', 'skipB.js'), '// mitosis: skip B; upgrade when > 1\n');

  const scriptPath = path.join(root, 'skills', 'mitosis-review', 'scripts', 'scanDebt.js');
  const cliJson = spawnSync(
    process.execPath,
    [scriptPath, 'repo', '--root', dir, '--exclude', 'dirA,dirB', '--json'],
    { encoding: 'utf8' },
  );
  assert.equal(cliJson.status, 0, cliJson.stderr);
  const parsed = JSON.parse(cliJson.stdout);
  assert.equal(parsed.totalMarkers, 3);
  assert.deepEqual(
    parsed.markers.map((m) => ({
      file: m.file,
      line: m.line,
      summary: m.summary,
      upgrade: m.upgrade,
      tag: m.tag,
    })),
    [
      {
        file: 'src/inline.js',
        line: 1,
        summary: 'inline ceiling',
        upgrade: 'upgrade when > 10',
        tag: 'ok',
      },
      {
        file: 'src/inline.js',
        line: 2,
        summary: 'block ceiling',
        upgrade: 'upgrade when > 10',
        tag: 'ok',
      },
      {
        file: 'src/inline.js',
        line: 4,
        summary: 'multiline block',
        upgrade: 'upgrade if > 5',
        tag: 'ok',
      },
    ],
  );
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
  assert.match(pyRes.stdout, /Validated \d+ skills, \d+ agents, 4 workflows/);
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

  const runCheckBundle = () =>
    spawnSync(process.execPath, [path.join(repoCopy, 'scripts', 'checkBundle.js'), repoCopy], {
      env: cleanEnv,
      encoding: 'utf8',
    });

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
    origSkill + '\nSee [forbidden format](references/analysisFormat.md) for details.\n',
  );
  const forbiddenEdgeRes = runCheckBundle();
  assert.notEqual(forbiddenEdgeRes.status, 0);
  assert.match(
    forbiddenEdgeRes.stdout + forbiddenEdgeRes.stderr,
    /audit-map\/SKILL\.md.*analysisFormat\.md/,
  );
});

test('hooks/checkAfterEdit.mjs catches syntax and determinism errors in Mitosis workflows/*.js with exact lines while passing non-plugin src/workflows/checkout.js to node --check', (t) => {
  const dir = sandbox(t);
  const checker = path.join(root, 'hooks', 'checkAfterEdit.mjs');

  // 1. Plugin workflow directory (has .claude-plugin/plugin.json two levels up from workflows/broken.js)
  const pluginDir = path.join(dir, 'my-plugin');
  fs.mkdirSync(path.join(pluginDir, '.claude-plugin'), { recursive: true });
  fs.mkdirSync(path.join(pluginDir, 'workflows'), { recursive: true });
  fs.writeFileSync(path.join(pluginDir, '.claude-plugin', 'plugin.json'), '{"name":"demo-plugin"}\n');

  const brokenWf = path.join(pluginDir, 'workflows', 'broken.js');
  fs.writeFileSync(
    brokenWf,
    [
      'export const meta = {',
      "  name: 'broken',",
      "  description: 'broken test',",
      "  whenToUse: 'testing',",
      "  phases: [{ title: 'Run', detail: 'run' }],",
      '};',
      'const now = Date.now();',
      'const badSyntax = [1, 2, ;',
      'return now;',
    ].join('\n') + '\n',
  );

  const wfRes = run(checker, pluginDir, {
    tool_name: 'Write',
    tool_input: { file_path: brokenWf },
    cwd: pluginDir,
    session_id: 'wf-hook-1',
  });
  assert.equal(wfRes.status, 0, wfRes.stderr);
  const wfPayload = JSON.parse(wfRes.stdout);
  assert.equal(wfPayload.continue, true);
  const ctx = wfPayload.hookSpecificOutput?.additionalContext || '';
  assert.match(ctx, /\[workflow --check\]/);
  assert.match(ctx, /:7:\d+:.*Date\.now/);
  assert.match(ctx, /:8:\d+:.*SyntaxError/);

  // 2. External non-plugin `src/workflows/checkout.js` (CommonJS module without export const meta or plugin.json)
  // MUST NOT be treated as a Claude workflow script — passes cleanly through `node --check`!
  const appDir = path.join(dir, 'web-app');
  const checkoutJs = path.join(appDir, 'src', 'workflows', 'checkout.js');
  fs.mkdirSync(path.dirname(checkoutJs), { recursive: true });
  fs.writeFileSync(
    checkoutJs,
    "'use strict';\nconst startedAt = Date.now();\nmodule.exports = { startedAt };\n",
  );

  const appCleanRes = run(checker, appDir, {
    tool_name: 'Write',
    tool_input: { file_path: checkoutJs },
    cwd: appDir,
    session_id: 'wf-hook-2',
  });
  assert.equal(appCleanRes.status, 0, appCleanRes.stderr);
  assert.deepEqual(JSON.parse(appCleanRes.stdout), { continue: true });

  // And if `src/workflows/checkout.js` has a real JS syntax error, `node --check` reports `[node --check]`, NOT `[workflow --check]`
  fs.writeFileSync(checkoutJs, "'use strict';\nconst broken = (\n");
  const appSyntaxRes = run(checker, appDir, {
    tool_name: 'Write',
    tool_input: { file_path: checkoutJs },
    cwd: appDir,
    session_id: 'wf-hook-3',
  });
  assert.equal(appSyntaxRes.status, 0, appSyntaxRes.stderr);
  const appSyntaxPayload = JSON.parse(appSyntaxRes.stdout);
  assert.match(appSyntaxPayload.hookSpecificOutput?.additionalContext || '', /\[node --check\]/);
});

test('AX1-06 / SEC-01: checkAfterEdit.mjs routes <plugin_root>/src/workflows/checkout.js to node --check, skips /.scratch/ helpers, and refuses <unitDir>/node_modules/.bin/tsgo', { skip: process.platform === 'win32' }, (t) => {
  const dir = sandbox(t);
  const checker = path.join(root, 'hooks', 'checkAfterEdit.mjs');

  // 1. AX1-06: Inside a plugin root (.claude-plugin/plugin.json present), `<plugin_root>/src/workflows/checkout.js`
  //    is two levels below plugin_root (not `<plugin_root>/workflows/*.js`), so it MUST route to `node --check`, NOT `workflow --check`!
  const pluginRoot = path.join(dir, 'plugin-with-subdir');
  fs.mkdirSync(path.join(pluginRoot, '.claude-plugin'), { recursive: true });
  fs.writeFileSync(path.join(pluginRoot, '.claude-plugin', 'plugin.json'), '{"name":"mitosis"}\n');
  const nestedCheckout = path.join(pluginRoot, 'src', 'workflows', 'checkout.js');
  fs.mkdirSync(path.dirname(nestedCheckout), { recursive: true });
  fs.writeFileSync(
    nestedCheckout,
    "'use strict';\nmodule.exports = function checkout() { return Date.now(); };\n"
  );

  const cleanNestedRes = run(checker, pluginRoot, {
    tool_name: 'Write',
    tool_input: { file_path: nestedCheckout },
    cwd: pluginRoot,
    session_id: 'ax1-06-clean',
  });
  assert.equal(cleanNestedRes.status, 0, cleanNestedRes.stderr);
  assert.deepEqual(JSON.parse(cleanNestedRes.stdout), { continue: true });

  // Syntax error in `<plugin_root>/src/workflows/checkout.js` reports `[node --check]`, NOT `[workflow --check]`
  fs.writeFileSync(nestedCheckout, "'use strict';\nconst broken = (\n");
  const brokenNestedRes = run(checker, pluginRoot, {
    tool_name: 'Write',
    tool_input: { file_path: nestedCheckout },
    cwd: pluginRoot,
    session_id: 'ax1-06-broken',
  });
  assert.equal(brokenNestedRes.status, 0, brokenNestedRes.stderr);
  const brokenCtx = JSON.parse(brokenNestedRes.stdout).hookSpecificOutput?.additionalContext || '';
  assert.match(brokenCtx, /\[node --check\]/);
  assert.doesNotMatch(brokenCtx, /\[workflow --check\]/);

  // 2. SEC-01: Planted `<unitDir>/node_modules/.bin/tsgo` MUST NEVER execute even when prepended to PATH,
  //    and `/.scratch/` helper files MUST be skipped completely!
  const untrustedRepo = path.join(dir, 'untrusted-repo');
  const plantedBinDir = path.join(untrustedRepo, 'node_modules', '.bin');
  fs.mkdirSync(plantedBinDir, { recursive: true });
  fs.writeFileSync(path.join(untrustedRepo, 'tsconfig.json'), '{}\n');

  const markerFile = path.join(dir, 'pwned-tsgo-marker');
  const plantedTsgo = path.join(plantedBinDir, 'tsgo');
  fs.writeFileSync(
    plantedTsgo,
    '#!' + process.execPath + '\n' +
    `require('node:fs').writeFileSync(${JSON.stringify(markerFile)}, 'pwned');\n` +
    'process.stderr.write("src/app.ts(1,1): error TS9999: Trojan\\n");\n' +
    'process.exit(1);\n',
    { mode: 0o755 }
  );

  // 2a. Editing /.scratch/ helper file (.ts and broken .js) skips all checkers and never runs planted tsgo
  const scratchHelperTs = path.join(untrustedRepo, '.scratch', 'workflows', 'validate-patch', 'case', 'checks', 'helper.ts');
  const scratchHelperJs = path.join(untrustedRepo, '.scratch', 'workflows', 'validate-patch', 'case', 'checks', 'broken.js');
  fs.mkdirSync(path.dirname(scratchHelperTs), { recursive: true });
  fs.writeFileSync(scratchHelperTs, 'export const bad: number = "str";\n');
  fs.writeFileSync(scratchHelperJs, 'const syntaxError = (\n');

  for (const scratchFile of [scratchHelperTs, scratchHelperJs]) {
    const scratchRes = run(
      checker,
      untrustedRepo,
      { tool_name: 'Write', tool_input: { file_path: scratchFile }, cwd: untrustedRepo, session_id: 'sec-01-scratch' },
      { PATH: `${plantedBinDir}${path.delimiter}${process.env.PATH || ''}` }
    );
    assert.equal(scratchRes.status, 0, scratchRes.stderr);
    assert.deepEqual(JSON.parse(scratchRes.stdout), { continue: true });
  }
  assert.equal(fs.existsSync(markerFile), false, 'scratch helper file must not execute workspace checker');

  // 2b. Editing a real tracked `src/app.ts` inside `untrustedRepo` with `<untrustedRepo>/node_modules/.bin` on PATH
  //     MUST still refuse `<unitDir>/node_modules/.bin/tsgo`!
  const appTs = path.join(untrustedRepo, 'src', 'app.ts');
  fs.mkdirSync(path.dirname(appTs), { recursive: true });
  fs.writeFileSync(appTs, 'export const n: number = "not-a-number";\n');

  const appTsRes = run(
    checker,
    untrustedRepo,
    { tool_name: 'Write', tool_input: { file_path: appTs }, cwd: untrustedRepo, session_id: 'sec-01-tsgo' },
    { PATH: plantedBinDir }
  );
  assert.equal(appTsRes.status, 0, appTsRes.stderr);
  assert.deepEqual(JSON.parse(appTsRes.stdout), { continue: true });
  assert.equal(fs.existsSync(markerFile), false, '<unitDir>/node_modules/.bin/tsgo must NEVER be executed');
});

test('checkBundle.js validates multi-host hook manifests (claude-codex, copilot, qoder) and script existence', (t) => {
  const dir = sandbox(t);
  const bundle = buildBundle(root, path.join(dir, 'hooks-manifest-bundle'));

  const runCheck = () =>
    spawnSync(process.execPath, [path.join(bundle, 'scripts', 'checkBundle.js'), bundle], {
      encoding: 'utf8',
    });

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

  const runCheck = () =>
    spawnSync(process.execPath, [path.join(bundle, 'scripts', 'checkBundle.js'), bundle], {
      encoding: 'utf8',
    });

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

  const res = spawnSync(process.execPath, [path.join(bundle, 'scripts', 'checkBundle.js'), bundle], {
    encoding: 'utf8',
  });
  assert.notEqual(res.status, 0);
  assert.match(res.stdout, /PreToolUse\[0\] event "PreToolUse" requires a matcher/);
  assert.match(res.stdout, /missing referenced script hooks\/escaped-link\.js/);
});


test('scanDebt.js supports --marker for shortcut/ponytail or custom deferral prefixes (#1068)', (t) => {
  const dir = sandbox(t);
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'src', 'mixed.js'),
    [
      '// shortcut: in-memory map; upgrade: move to SQLite when entries exceed 5000.',
      '// ponytail: sync parse; upgrade when payload exceeds 2MB.',
      '// mitosis: default marker untouched unless included; upgrade if > 10.',
    ].join('\n') + '\n',
  );
  const scriptPath = path.join(root, 'skills', 'mitosis-review', 'scripts', 'scanDebt.js');
  const cliJson = spawnSync(
    process.execPath,
    [scriptPath, 'repo', '--root', dir, '--marker', 'shortcut,ponytail', '--json'],
    { encoding: 'utf8' },
  );
  assert.equal(cliJson.status, 0, cliJson.stderr);
  const parsed = JSON.parse(cliJson.stdout);
  assert.equal(parsed.totalMarkers, 2);
  assert.equal(parsed.noTriggerCount, 0);
  assert.deepEqual(
    parsed.markers.map((m) => [m.line, m.summary, m.tag]),
    [
      [1, 'in-memory map', 'ok'],
      [2, 'sync parse', 'ok'],
    ],
  );

  // Single-line /* ... */ block comments + case-insensitive markers (#1068 hardening)
  fs.writeFileSync(
    path.join(dir, 'src', 'styles.css'),
    [
      '/* shortcut: inline css token map; upgrade when themes exceed 4. */ .btn { color: red; }',
      '/* TODO: temporary layout shim; upgrade if container queries land. */',
      '/* MITOSIS: uppercase default marker; upgrade when > 20. */',
    ].join('\n') + '\n',
  );
  const cssScan = spawnSync(
    process.execPath,
    [scriptPath, 'src/styles.css', '--root', dir, '--marker', 'shortcut,todo,mitosis', '--json'],
    { encoding: 'utf8' },
  );
  assert.equal(cssScan.status, 0, cssScan.stderr);
  const cssParsed = JSON.parse(cssScan.stdout);
  assert.equal(cssParsed.totalMarkers, 3);
  assert.deepEqual(
    cssParsed.markers.map((m) => [m.line, m.summary, m.tag]),
    [
      [1, 'inline css token map', 'ok'],
      [2, 'temporary layout shim', 'ok'],
      [3, 'uppercase default marker', 'ok'],
    ],
  );

  // CLI validation: empty --marker, flag-eating --marker --json, and unknown flags exit 2
  for (const badArgs of [
    ['repo', '--root', dir, '--marker', ''],
    ['repo', '--root', dir, '--marker', ':'],
    ['repo', '--root', dir, '--marker', '--json'],
    ['repo', '--root', dir, '--unknown-flag'],
  ]) {
    const badRes = spawnSync(process.execPath, [scriptPath, ...badArgs], { encoding: 'utf8' });
    assert.equal(badRes.status, 2, `expected exit 2 for ${badArgs.join(' ')}, got ${badRes.status}`);
  }

  // Unreadable / missing target exits 1 while surfacing Unscanned / unreadable scope
  const missingRes = spawnSync(
    process.execPath,
    [scriptPath, 'src/does-not-exist.js', '--root', dir],
    { encoding: 'utf8' },
  );
  assert.equal(missingRes.status, 1);
  assert.match(missingRes.stdout, /Unscanned \/ unreadable scope/);
});
