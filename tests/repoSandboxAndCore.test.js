'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('repowikiCore is pure (zero fs/child_process imports) and disambiguates duplicate spans via 3-line context, CJK anchors, and fenced links in memory', () => {
  const corePath = path.resolve(__dirname, '..', 'hooks', 'repowikiCore.js');
  const coreSource = fs.readFileSync(corePath, 'utf8');
  assert.doesNotMatch(coreSource, /require\(['"](?:node:)?(?:fs|child_process)['"]\)/);

  const core = require(corePath);

  // 1. Duplicate span disambiguation via 3-line surrounding context
  const origLines = [
    '// module A',
    'function a() {',
    '  return 42;',
    '}',
    '// module B',
    'function b() {',
    '  return 42;',
    '}',
  ];
  const vB = core.computeSpanVersion(origLines, 7, 7); // '  return 42;' inside function b()

  // Insert 5 lines at top -> both '  return 42;' occurrences shift, context picks function b() at line 12!
  const shiftedLines = ['// p1', '// p2', '// p3', '// p4', '// p5', ...origLines];
  const reloc = core.relocateSpanInLines(shiftedLines, 'src/demo.js', { startLine: 7, endLine: 7 }, vB.version);
  assert.equal(reloc.status, 'current');
  assert.equal(reloc.relocated, true);
  assert.equal(reloc.resource, 'repo://src/demo.js#L12-L12');

  // 2. CJK + duplicate GitHub heading anchors + fenced link stripping
  const md = [
    '# 架构总览',
    '## Token Contract',
    '```markdown',
    '## Fake Heading Inside Fence',
    '[bad](/repowiki/fence.md)',
    '```',
    '## Token Contract',
    'Real link [ok](sibling.md#token-contract-1) and inline `[skip](/abs.md)`.',
  ].join('\n');

  const anchors = core.collectMarkdownAnchors(md);
  assert.equal(anchors.has('架构总览'), true);
  assert.equal(anchors.has('token-contract'), true);
  assert.equal(anchors.has('token-contract-1'), true);
  assert.equal(anchors.has('fake-heading-inside-fence'), false);
  assert.deepEqual(core.extractMarkdownLinks(md), ['sibling.md#token-contract-1']);
});

test('repoSandbox blocks symlink/../leaf traversal, .git segments, and secret paths while supporting AbortSignal on async runGit, and repowikiEngine has zero sync child_process calls', async (t) => {
  const sandbox = require('../hooks/repoSandbox.js');
  const engineSource = fs.readFileSync(path.resolve(__dirname, '..', 'hooks', 'repowikiEngine.js'), 'utf8');
  assert.doesNotMatch(engineSource, /execFileSync|spawnSync/);

  assert.equal(sandbox.isSecretRepoPath('.env'), true);
  assert.equal(sandbox.isSecretRepoPath('.env.production'), true);
  assert.equal(sandbox.isSecretRepoPath('.env.example'), false);
  assert.equal(sandbox.isSecretRepoPath('config/my_secret.ts'), true);

  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-sandbox-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-outside-')));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));

  fs.mkdirSync(path.join(tmp, 'real'), { recursive: true });
  fs.symlinkSync(outside, path.join(tmp, 'sym'));

  // Raw `sym/../real/file.txt` must be rejected even though lexical collapse lands inside `tmp/real`!
  assert.throws(() => sandbox.assertNoSymlinkPath(path.join(tmp, 'sym') + '/../real/file.txt', tmp), /symlink/i);
  assert.throws(() => sandbox.assertNoSymlinkPath(path.join(tmp, '.git', 'config'), tmp), /\.git/i);

  // Pre-aborted AbortSignal cancels async runGit cleanly without throwing unhandled rejection
  const ac = new AbortController();
  ac.abort();
  const abortedRes = await sandbox.runGit(tmp, ['status'], { signal: ac.signal });
  assert.equal(abortedRes.ok, false);
});
