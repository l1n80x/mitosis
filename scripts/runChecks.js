#!/usr/bin/env node
'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

const SUITES = [
  { name: 'bundle', cmd: process.execPath, args: ['scripts/checkBundle.js'] },
  { name: 'ui-design:data', cmd: 'python3', args: ['-IB', 'skills/ui-design/scripts/validate_data.py'] },
  { name: 'ui-design:tests', cmd: 'python3', args: ['-B', '-m', 'unittest', 'discover', '-s', 'skills/ui-design/scripts/tests', '-q'] },
  ...(fs.existsSync(path.join(ROOT, 'evals', 'promptQuality', 'fixtureTests.py'))
    ? [{ name: 'promptQuality', cmd: 'python3', args: ['-B', '-m', 'unittest', 'discover', '-s', 'evals/promptQuality', '-p', 'fixtureTests.py', '-q'] }]
    : []),
  { name: 'code-improver', cmd: 'python3', args: ['-IB', '-m', 'unittest', 'discover', '-s', 'skills/code-improver/scripts/tests', '-q'] },
  { name: 'patch-validation', cmd: 'python3', args: ['-IB', '-m', 'unittest', 'discover', '-s', 'skills/patch-validation/scripts/tests', '-q'] },
  { name: 'skill-craft', cmd: 'python3', args: ['-IB', '-m', 'unittest', 'discover', '-s', 'skills/skill-craft/scripts/tests', '-q'] },
  { name: 'case-check', cmd: 'python3', args: ['-IB', '-m', 'unittest', 'discover', '-s', 'skills/case-check/scripts/tests', '-q'] },
  {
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
  let failed = 0;

  for (const r of results) {
    const ok = r.code === 0 && !r.signal;
    if (!ok) failed++;
    const tag = ok ? 'PASS' : 'FAIL';
    process.stdout.write(`[${tag}] ${r.suite.name} (${r.ms}ms)\n`);
    if (!ok || r.suite.name === 'bundle') {
      if (r.stdout.trim()) process.stdout.write(r.stdout.trimEnd() + '\n');
      if (r.stderr.trim()) process.stderr.write(r.stderr.trimEnd() + '\n');
    }
  }

  const totalMs = Math.round(performance.now() - t0);
  if (failed > 0) {
    process.stderr.write(`check failed: ${failed}/${results.length} suites failed in ${totalMs}ms\n`);
    process.exit(1);
  }
  process.stdout.write(`All ${results.length} check suites passed in ${totalMs}ms.\n`);
}

main();
