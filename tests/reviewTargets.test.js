const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const skill = fs.readFileSync(path.join(__dirname, '../skills/code-review/SKILL.md'), 'utf8');

test('documented review commands capture each WIP layer without modifying Git state', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis review '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  fs.writeFileSync(path.join(dir, 'tracked.txt'), 'base\n');
  git('add', 'tracked.txt');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD').trim();
  fs.writeFileSync(path.join(dir, 'tracked.txt'), 'committed\n');
  git('commit', '-qam', 'change');
  const head = git('rev-parse', 'HEAD').trim();
  const merge = git('merge-base', base, head).trim();
  assert.match(git('diff', merge, head, '--'), /\+committed/);

  assert.ok(skill.includes('git diff --cached --'));
  assert.ok(skill.includes('git diff --'));
  assert.ok(skill.includes('git diff HEAD --'));
  assert.ok(skill.includes('git ls-files --others --exclude-standard -z'));
  const status = () => git('status', '--porcelain=v1', '-z');
  const capture = () => {
    const before = status();
    const index = fs.readFileSync(path.join(dir, '.git/index'));
    const result = {
      staged: git('diff', '--cached', '--'),
      unstaged: git('diff', '--'),
      combined: git('diff', 'HEAD', '--'),
      untracked: git('ls-files', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean),
    };
    assert.equal(status(), before);
    assert.deepEqual(fs.readFileSync(path.join(dir, '.git/index')), index);
    assert.equal(git('rev-parse', 'HEAD').trim(), head);
    return result;
  };

  fs.writeFileSync(path.join(dir, 'tracked.txt'), 'staged\n');
  git('add', 'tracked.txt');
  let result = capture();
  assert.match(result.staged, /\+staged/);
  assert.equal(result.unstaged, '');
  fs.writeFileSync(path.join(dir, 'tracked.txt'), 'working\n');
  fs.writeFileSync(path.join(dir, 'new file.txt'), 'new contents\n');
  result = capture();
  assert.match(result.staged, /\+staged/);
  assert.match(result.unstaged, /\+working/);
  assert.match(result.combined, /\+working/);
  assert.deepEqual(result.untracked, ['new file.txt']);
  assert.equal(fs.readFileSync(path.join(dir, result.untracked[0]), 'utf8'), 'new contents\n');

  // Opposing staged and unstaged edits disappear from the final-tree diff.
  fs.writeFileSync(path.join(dir, 'tracked.txt'), 'committed\n');
  result = capture();
  assert.equal(result.combined, '');
  assert.notEqual(result.staged, '');
  assert.notEqual(result.unstaged, '');

  git('reset', '-q', 'HEAD', '--', 'tracked.txt'); // fixture setup only
  result = capture();
  assert.equal(result.staged, '');
  assert.equal(result.unstaged, '');
  assert.deepEqual(result.untracked, ['new file.txt']);
  fs.writeFileSync(path.join(dir, 'tracked.txt'), 'unstaged only\n');
  result = capture();
  assert.equal(result.staged, '');
  assert.match(result.unstaged, /\+unstaged only/);
});

test('staged review command also handles a repository without HEAD', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis unborn '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  git('init', '-q');
  fs.writeFileSync(path.join(dir, 'first.txt'), 'first\n');
  git('add', 'first.txt');
  assert.match(git('diff', '--cached', '--'), /\+first/);
});
