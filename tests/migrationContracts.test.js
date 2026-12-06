const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { buildBundle } = require('../scripts/buildBundle');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('all documented UI commands resolve inside a ref-free package', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis paths '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bundle = buildBundle(root, path.join(dir, 'plugin'));
  const text = read('skills/ui-design/SKILL.md');
  const paths = [...text.matchAll(/"(\$\{CLAUDE_PLUGIN_ROOT\}[^"\n]+search\.py)"/g)];
  assert.equal(paths.length, 11);
  for (const [, template] of paths) {
    assert.ok(fs.existsSync(template.replace('${CLAUDE_PLUGIN_ROOT}', bundle)), template);
  }
  const script = paths[0][1].replace('${CLAUDE_PLUGIN_ROOT}', bundle);
  for (const args of [['--help'], ['accessibility', '--domain', 'ux'],
    ['dashboard', '--design-system'], ['render', '--stack', 'nextjs']]) {
    const result = spawnSync('python3', [script, ...args], {
      cwd: dir, encoding: 'utf8', timeout: 20000,
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.trim());
  }
  // Persistence: creating a page override when MASTER.md already exists must
  // create the page file without overwriting MASTER.md, and MASTER.md must point
  // to design-system/<project-slug>/pages/[page-name].md.
  const outDir = path.join(dir, 'persist-proj');
  const first = spawnSync('python3', [script, 'analytics dashboard', '--design-system',
    '--persist', '-p', 'Ops Console', '--output-dir', outDir], {
    cwd: dir, encoding: 'utf8', timeout: 20000,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  });
  assert.equal(first.status, 0, first.stderr);
  const masterPath = path.join(outDir, 'design-system', 'ops-console', 'MASTER.md');
  assert.ok(fs.existsSync(masterPath), 'MASTER.md created');
  const masterBefore = fs.readFileSync(masterPath, 'utf8');
  assert.match(masterBefore, /design-system\/ops-console\/pages\/\[page-name\]\.md/);
  fs.writeFileSync(masterPath, masterBefore + '\n<!-- sentinel -->\n');
  const second = spawnSync('python3', [script, 'billing table', '--design-system',
    '--persist', '-p', 'Ops Console', '--page', 'billing', '--output-dir', outDir], {
    cwd: dir, encoding: 'utf8', timeout: 20000,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  });
  assert.equal(second.status, 0, second.stderr);
  const pagePath = path.join(outDir, 'design-system', 'ops-console', 'pages', 'billing.md');
  assert.ok(fs.existsSync(pagePath), 'page override created alongside existing MASTER.md');
  assert.match(
    fs.readFileSync(pagePath, 'utf8'),
    /design-system\/ops-console\/MASTER\.md/,
    'page override references project-scoped MASTER.md path',
  );
  assert.match(fs.readFileSync(masterPath, 'utf8'), /<!-- sentinel -->/, 'existing MASTER.md preserved without --force');

  // Source-checkout data validator works under isolated python3 -IB (excluded from shipped bundles)
  const validatorPath = path.join(root, 'skills', 'ui-design', 'scripts', 'validate_data.py');
  if (fs.existsSync(validatorPath)) {
    const valRes = spawnSync('python3', ['-IB', validatorPath], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 30000,
    });
    assert.equal(valRes.status, 0, valRes.stdout + valRes.stderr);
  }

  // Runtime bundle excludes maintainer-only validation fixtures and test suites (~1.5 MB)
  for (const excluded of [
    ['skills', 'ui-design', 'scripts', 'tests'],
    ['skills', 'ui-design', 'scripts', 'validate_data.py'],
    ['skills', 'ui-design', 'data', 'phosphor-icons-upstream.json'],
    ['skills', 'ui-design', 'data', 'google-font-licenses.json'],
    ['skills', 'ui-design', 'data', 'data-provenance.json'],
    ['skills', 'ui-design', 'data', 'catalog-summary.json'],
  ]) {
    assert.equal(
      fs.existsSync(path.join(bundle, ...excluded)),
      false,
      `expected bundle to exclude ${excluded.join('/')}`,
    );
  }
});

test('statechart skill ships executable launcher in a ref-free package and excludes test corpus', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis statechart '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bundle = buildBundle(root, path.join(dir, 'plugin'));

  for (const rel of [
    ['skills', 'statechart', 'SKILL.md'],
    ['skills', 'statechart', 'references', 'render.md'],
    ['skills', 'statechart', 'scripts', 'statechart'],
    ['skills', 'statechart', 'scripts', 'statechart.ts'],
    ['skills', 'statechart', 'scripts', 'package.json'],
  ]) {
    assert.equal(fs.existsSync(path.join(bundle, ...rel)), true, `expected ${rel.join('/')} in bundle`);
  }
  assert.equal(
    fs.existsSync(path.join(bundle, 'skills', 'statechart', 'scripts', 'test')),
    false,
    'expected bundle to exclude skills/statechart/scripts/test',
  );

  const launcher = path.join(bundle, 'skills', 'statechart', 'scripts', 'statechart');
  const usageRes = spawnSync(launcher, [], { cwd: dir, encoding: 'utf8', timeout: 15000 });
  assert.equal(usageRes.status, 2, usageRes.stderr);
  assert.match(usageRes.stderr, /Usage: statechart SPEC\.tla/);

  const leanFile = path.join(dir, 'Clean.lean');
  fs.writeFileSync(leanFile, '');
  const outDir = path.join(dir, 'clean-out');
  let cleanFixture = path.join(root, 'skills', 'statechart', 'scripts', 'test', 'lean-corpus', 'Clean');
  if (!fs.existsSync(cleanFixture)) {
    cleanFixture = path.join(dir, 'replay-fixture');
    fs.mkdirSync(cleanFixture, { recursive: true });
    fs.writeFileSync(
      path.join(cleanFixture, 'facts.json'),
      JSON.stringify({
        format: 1,
        lean: 'v4.34.1',
        file: 'Clean.lean',
        module: 'Clean',
        target: 'Clean.main',
        targetSpan: { line: 1, column: 0, endLine: 2, endColumn: 9 },
        axioms: [],
        decls: [
          {
            name: 'Clean.main',
            userName: 'Clean.main',
            kind: 'theorem',
            visible: true,
            isUserDef: false,
            module: 'Clean',
            line: 1,
            doc: 'Trivial theorem.',
            statement: 'True',
            group: ['Clean.main'],
            uses: [],
            sorries: [],
          },
        ],
        outside: [],
        script: {
          bodyText: ':= by\n  trivial',
          roots: [{ goal: 0, where: 'body' }],
          goals: [{ id: 0, hyps: [], target: 'True', final: 'assigned', closedBy: 'proof' }],
          hyps: [],
          steps: [{ id: 0, kind: 'Lean.Parser.Tactic.trivial', text: 'trivial', span: { line: 2, column: 2, endLine: 2, endColumn: 9 }, names: [] }],
          events: [{ step: 0, before: [0], after: [], assigned: [0], declared: [], reach: [[0, []]], children: [] }],
          partial: false,
        },
        messages: [],
      }),
    );
  }
  const replayRes = spawnSync(launcher, [leanFile, 'Clean.main', '--out', outDir], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 20000,
    env: { ...process.env, STATECHART_LEAN_REPLAY: cleanFixture },
  });
  assert.equal(replayRes.status, 0, replayRes.stderr);
  assert.deepEqual(fs.readdirSync(outDir).sort(), [
    'facts.json',
    'lemmas.mmd',
    'proof.mmd',
    'report.md',
  ]);
});

test('case-check skill verifies tabular completeness in a ref-free package and excludes unit tests', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis case-check '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bundle = buildBundle(root, path.join(dir, 'plugin'));

  const runner = path.join(bundle, 'skills', 'case-check', 'scripts', 'caseCheck.py');
  assert.equal(fs.existsSync(runner), true, 'expected caseCheck.py in bundle');
  assert.equal(
    fs.existsSync(path.join(bundle, 'skills', 'case-check', 'references', 'specSchema.md')),
    true,
    'expected specSchema.md in bundle',
  );
  assert.equal(
    fs.existsSync(path.join(bundle, 'skills', 'case-check', 'scripts', 'tests')),
    false,
    'expected bundle to exclude skills/case-check/scripts/tests',
  );

  const holeRes = spawnSync('python3', ['-IB', runner, '-', '--backend', 'python'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 15000,
    input: JSON.stringify({
      name: 'threshold-gap',
      axes: { amount: { type: 'int', min: 0, max: 200 } },
      rules: [
        { id: 'small', when: 'amount < 100', outcome: 'auto' },
        { id: 'large', when: 'amount > 100', outcome: 'review' },
      ],
    }),
  });
  assert.equal(holeRes.status, 1, holeRes.stderr);
  const holeJson = JSON.parse(holeRes.stdout);
  assert.equal(holeJson.defects[0].kind, 'UNCOVERED_CASE');
  assert.deepEqual(holeJson.defects[0].witness, { amount: 100 });

  const passRes = spawnSync('python3', ['-IB', runner, '-', '--backend', 'python'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 15000,
    input: JSON.stringify({
      name: 'threshold-closed',
      axes: { amount: { type: 'int', min: 0, max: 200 } },
      rules: [
        { id: 'small', when: 'amount <= 100', outcome: 'auto' },
        { id: 'large', when: 'amount > 100', outcome: 'review' },
      ],
    }),
  });
  assert.equal(passRes.status, 0, passRes.stderr);
  assert.equal(JSON.parse(passRes.stdout).status, 'pass');
});
