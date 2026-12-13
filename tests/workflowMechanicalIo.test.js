'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const {
  MECHANICAL_HEADER_PREFIX,
  withMechanicalOp,
  parseMechanicalOpHeader,
  executeMechanicalOp,
} = require('../hooks/workflowMechanicalIo.js');

const ROOT = path.resolve(__dirname, '..');

function makeTempGitRepo(prefix = 'mitosis-mech-io-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const realDir = fs.realpathSync(dir);
  execFileSync('git', ['init', '-q'], { cwd: realDir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: realDir });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: realDir });
  fs.mkdirSync(path.join(realDir, 'skills', 'demo'), { recursive: true });
  fs.writeFileSync(path.join(realDir, 'skills', 'demo', 'SKILL.md'), '# Demo\n', 'utf8');
  execFileSync('git', ['add', '-A'], { cwd: realDir });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: realDir });
  const headSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: realDir, encoding: 'utf8' }).trim();
  return { dir: realDir, headSha };
}

test('parseMechanicalOpHeader parses only closed MechanicalOp variants and falls through on plain or unknown prompts', () => {
  assert.equal(parseMechanicalOpHeader('Review round 1 of target'), null);
  assert.equal(parseMechanicalOpHeader(`${MECHANICAL_HEADER_PREFIX}{bad json}-->\nfallback`), null);
  assert.equal(
    parseMechanicalOpHeader(withMechanicalOp({ op: 'unknown_future_op', foo: 1 }, 'fallback prompt')),
    null,
  );

  const prompt = withMechanicalOp(
    { op: 'write_ledger', root: '/repo', outDir: '/repo/.scratch/out', ledgerPath: '/repo/.scratch/out/ledger.json', content: '{}' },
    'Human fallback prompt',
  );
  const parsed = parseMechanicalOpHeader(prompt);
  assert.ok(parsed);
  assert.equal(parsed.spec.op, 'write_ledger');
  assert.equal(parsed.fallbackPrompt, 'Human fallback prompt');

  // Embedded '-->' and newlines inside JSON payload round-trip losslessly without breaking HTML comment framing
  const nested = withMechanicalOp(
    { op: 'write_ledger', root: '/repo', outDir: '/repo/.scratch', ledgerPath: '/repo/.scratch/l.json', content: '<!-- inner -->\nline2' },
    'Fallback',
  );
  assert.equal((nested.split('\n')[0].match(/-->/g) || []).length, 1);
  assert.equal(parseMechanicalOpHeader(nested).spec.content, '<!-- inner -->\nline2');
});

test('write_ledger and improve_exit write atomically and block symlink / traversal escapes', async () => {
  const { dir } = makeTempGitRepo();
  try {
    const outDir = path.join(dir, '.scratch', 'workflows', 'improve', 'demo');
    const ledgerPath = path.join(outDir, 'ledger.json');
    const res = await executeMechanicalOp(
      {
        op: 'write_ledger',
        root: dir,
        outDir,
        ledgerPath,
        content: '{"version":1,"ok":true}\n',
      },
      { cwd: dir, mitosisRoot: ROOT },
    );
    assert.equal(res.output, 'ok');
    assert.equal(fs.readFileSync(ledgerPath, 'utf8'), '{"version":1,"ok":true}\n');

    // Escape 1: path outside root & outDir
    const outsideFile = path.join(os.tmpdir(), `mitosis-escape-${process.pid}.json`);
    await assert.rejects(
      () =>
        executeMechanicalOp(
          {
            op: 'write_ledger',
            root: dir,
            outDir,
            ledgerPath: outsideFile,
            content: '{}',
          },
          { cwd: dir, mitosisRoot: ROOT },
        ),
      /outside allowed root|confinement/i,
    );

    // Escape 2: parent directory is a symlink pointing outside repo (leaf-ENOENT parent-symlink escape)
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-sym-target-'));
    try {
      const symOut = path.join(dir, '.scratch', 'sym-out');
      fs.symlinkSync(outsideDir, symOut);
      await assert.rejects(
        () =>
          executeMechanicalOp(
            {
              op: 'write_ledger',
              root: dir,
              outDir: symOut,
              ledgerPath: path.join(symOut, 'ledger.json'),
              content: '{}',
            },
            { cwd: dir, mitosisRoot: ROOT },
          ),
        /symlink/i,
      );
      assert.equal(fs.existsSync(path.join(outsideDir, 'ledger.json')), false);
    } finally {
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }

    // improve_exit writes ledger.json + status.md and rejects untrusted metricsScript outside Mitosis root
    const statusPath = path.join(outDir, 'status.md');
    await executeMechanicalOp(
      {
        op: 'improve_exit',
        gitRoot: dir,
        outDir,
        ledgerPath,
        ledgerJson: '{"version":1,"done":true}\n',
        statusPath,
        statusMd: '# Status\nConverged.\n',
        metricsScript: '',
        pythonRunner: 'python3 -IB',
        metricsArgs: [],
      },
      { cwd: dir, mitosisRoot: ROOT },
    );
    assert.equal(fs.readFileSync(statusPath, 'utf8'), '# Status\nConverged.\n');

    const untrustedScript = path.join(dir, 'evil_metrics.py');
    fs.writeFileSync(untrustedScript, 'import sys; sys.exit(0)\n', 'utf8');
    await assert.rejects(
      () =>
        executeMechanicalOp(
          {
            op: 'improve_exit',
            gitRoot: dir,
            outDir,
            ledgerPath,
            ledgerJson: '{}',
            statusPath,
            statusMd: 'ok',
            metricsScript: untrustedScript,
            pythonRunner: 'python3 -IB',
            metricsArgs: [],
          },
          { cwd: dir, mitosisRoot: ROOT },
        ),
      /untrusted|trusted plugin root/i,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('improve_baseline and git_scope_report match improve.js schemas, untracked digests, and symlink refusal', async () => {
  const { dir, headSha } = makeTempGitRepo();
  try {
    // Add an untracked non-.scratch file + a .scratch file (which must be excluded from untracked)
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'hello world\n', 'utf8');
    fs.mkdirSync(path.join(dir, '.scratch', 'other'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.scratch', 'other', 'ignore.txt'), 'scratch\n', 'utf8');

    const baseRes = await executeMechanicalOp(
      {
        op: 'improve_baseline',
        target: path.join(dir, 'skills', 'demo'),
        out: '',
        outSlug: 'skills-demo',
        allowGitInit: false,
        pluginRootHint: ROOT,
        reviewerKind: 'skill',
        reviewerName: 'mitosis:skill-craft',
      },
      {
        cwd: dir,
        mitosisRoot: ROOT,
        availableSkills: new Set(['skill-craft', 'mitosis:skill-craft']),
      },
    );

    const b = baseRes.structured;
    assert.equal(b.ok, true);
    assert.equal(b.git_root, dir);
    assert.equal(b.head_sha, headSha);
    assert.deepEqual(b.untracked, ['notes.txt']);
    assert.equal(b.untracked_digests.length, 1);
    assert.equal(b.untracked_digests[0].path, 'notes.txt');
    assert.match(b.untracked_digests[0].sha, /^[0-9a-f]{40}$/);
    assert.deepEqual(b.default_scope, ['skills/demo/**']);
    assert.equal(b.reviewer_available, true);
    assert.ok(b.metrics_script.endsWith(path.join('skills', 'code-improver', 'scripts', 'collect_metrics.py')));

    // Modify tracked file, delete guarded untracked file, and run git_scope_report + diff snapshot
    fs.writeFileSync(path.join(dir, 'skills', 'demo', 'SKILL.md'), '# Demo Updated\n', 'utf8');
    fs.unlinkSync(path.join(dir, 'notes.txt'));
    const diffSnap = path.join(b.out_dir, 'pre-finalize.diff');

    const scopeRes = await executeMechanicalOp(
      {
        op: 'git_scope_report',
        gitRoot: dir,
        baseSha: headSha,
        guardedPaths: ['notes.txt'],
        snapshotDiffTo: diffSnap,
        allowedOutDir: b.out_dir,
      },
      { cwd: dir, mitosisRoot: ROOT },
    );
    assert.deepEqual(scopeRes.structured.changed, ['skills/demo/SKILL.md']);
    assert.deepEqual(scopeRes.structured.untracked_digests, [{ path: 'notes.txt', sha: 'MISSING' }]);
    assert.match(fs.readFileSync(diffSnap, 'utf8'), /Demo Updated/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('patch_run_runner rejects untrusted scripts and returns structured EXECUTION_SCHEMA result', async () => {
  const { dir } = makeTempGitRepo();
  try {
    const untrusted = path.join(dir, 'fake_runner.py');
    fs.writeFileSync(untrusted, 'print("nope")\n', 'utf8');
    await assert.rejects(
      () =>
        executeMechanicalOp(
          {
            op: 'patch_run_runner',
            runnerPy: 'python3 -IB',
            runnerScript: untrusted,
            planPath: path.join(dir, 'plan.json'),
            outputDir: path.join(dir, 'results'),
            allowEnv: [],
          },
          { cwd: dir, mitosisRoot: ROOT },
        ),
      /trusted plugin root/i,
    );

    // Trusted runner invoked on a missing plan exits 64 without writing result.json -> returns hasResult: false + blocker
    const trustedRunner = path.join(ROOT, 'skills', 'patch-validation', 'scripts', 'post_patch_validation.py');
    const missingPlanRes = await executeMechanicalOp(
      {
        op: 'patch_run_runner',
        runnerPy: 'python3 -IB',
        runnerScript: trustedRunner,
        planPath: path.join(dir, 'nonexistent-plan.json'),
        outputDir: path.join(dir, 'results'),
        allowEnv: [],
      },
      { cwd: dir, mitosisRoot: ROOT },
    );
    assert.equal(missingPlanRes.structured.hasResult, false);
    assert.match(missingPlanRes.structured.blocker, /post-patch-validation|No such file|not found/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
