#!/usr/bin/env node
'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

const PY_SHARD_SCRIPT = "import sys, unittest\nstart_dir, pattern, shard_idx, num_shards = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])\nsuite = unittest.defaultTestLoader.discover(start_dir=start_dir, pattern=pattern)\ncases = []\ndef collect(s):\n    for item in s:\n        if isinstance(item, unittest.TestSuite): collect(item)\n        else: cases.append(item)\ncollect(suite)\nif not cases:\n    sys.stderr.write(f\"No tests discovered in {start_dir} ({pattern})\\n\")\n    sys.exit(2)\nselected = cases[shard_idx::num_shards]\nsub = unittest.TestSuite(selected)\nres = unittest.TextTestRunner(verbosity=0).run(sub)\nsys.exit(0 if res.wasSuccessful() else 1)";

function pyShards(name, flags, dir, pattern, shards) {
  const out = [];
  for (let i = 0; i < shards; i++) {
    out.push({
      group: name,
      name: `${name}[${i + 1}/${shards}]`,
      cmd: 'python3',
      args: [...flags, '-c', PY_SHARD_SCRIPT, dir, pattern, String(i), String(shards)],
    });
  }
  return out;
}

const SUITES = [
  { group: 'bundle', name: 'bundle', cmd: process.execPath, args: ['scripts/checkBundle.js'] },
  { group: 'ui-design:data', name: 'ui-design:data', cmd: 'python3', args: ['-IB', 'skills/ui-design/scripts/validate_data.py'] },
  ...pyShards('ui-design:tests', ['-B'], 'skills/ui-design/scripts/tests', 'test*.py', 3),
  ...(fs.existsSync(path.join(ROOT, 'evals', 'promptQuality', 'fixtureTests.py'))
    ? pyShards('promptQuality', ['-B'], 'evals/promptQuality', 'fixtureTests.py', 3)
    : []),
  { group: 'code-improver', name: 'code-improver', cmd: 'python3', args: ['-IB', '-m', 'unittest', 'discover', '-s', 'skills/code-improver/scripts/tests', '-q'] },
  ...pyShards('patch-validation', ['-IB'], 'skills/patch-validation/scripts/tests', 'test*.py', 4),
  ...pyShards('skill-craft', ['-IB'], 'skills/skill-craft/scripts/tests', 'test*.py', 3),
  ...pyShards('case-check', ['-IB'], 'skills/case-check/scripts/tests', 'test*.py', 2),
  {
    group: 'statechart',
    name: 'statechart',
    cmd: process.execPath,
    args: [
      '--disable-warning=ExperimentalWarning',
      '--test',
      'skills/statechart/scripts/test/chart.test.ts',
      'skills/statechart/scripts/test/lean-cli.test.ts',
      'skills/statechart/scripts/test/lean-deps.test.ts',
      'skills/statechart/scripts/test/lean-steps.test.ts',
      'skills/statechart/scripts/test/lean-view.test.ts',
      'skills/statechart/scripts/test/messages.test.ts',
      'skills/statechart/scripts/test/pipeline.test.ts',
    ],
  },
];

function runSuite(suite) {
  const t0 = performance.now();
  return new Promise((resolve) => {
    const child = spawn(suite.cmd, suite.args, {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out = [];
    const err = [];
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => err.push(c));
    child.on('error', (e) => {
      resolve({
        suite,
        code: 1,
        signal: null,
        ms: Math.round(performance.now() - t0),
        stdout: '',
        stderr: String(e && e.message ? e.message : e),
      });
    });
    child.on('close', (code, signal) => {
      resolve({
        suite,
        code: code ?? 1,
        signal,
        ms: Math.round(performance.now() - t0),
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
      });
    });
  });
}

async function main() {
  const t0 = performance.now();
  const results = await Promise.all(SUITES.map(runSuite));

  const groups = new Map();
  for (const r of results) {
    const g = groups.get(r.suite.group) || { ok: true, maxMs: 0, items: [] };
    const itemOk = r.code === 0 && !r.signal;
    if (!itemOk) g.ok = false;
    if (r.ms > g.maxMs) g.maxMs = r.ms;
    g.items.push({ ...r, itemOk });
    groups.set(r.suite.group, g);
  }

  let failedGroups = 0;
  for (const [groupName, g] of groups) {
    if (!g.ok) failedGroups++;
    const tag = g.ok ? 'PASS' : 'FAIL';
    process.stdout.write(`[${tag}] ${groupName} (${g.maxMs}ms)\n`);
    for (const r of g.items) {
      if (!r.itemOk || groupName === 'bundle') {
        if (r.stdout.trim()) process.stdout.write(r.stdout.trimEnd() + '\n');
        if (r.stderr.trim()) process.stderr.write(r.stderr.trimEnd() + '\n');
      }
    }
  }

  const totalMs = Math.round(performance.now() - t0);
  if (failedGroups > 0) {
    process.stderr.write(`check failed: ${failedGroups}/${groups.size} suites failed in ${totalMs}ms\n`);
    process.exit(1);
  }
  process.stdout.write(`All ${groups.size} check suites passed in ${totalMs}ms.\n`);
}

main();
