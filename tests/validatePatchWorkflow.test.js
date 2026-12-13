'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');

const { loadWorkflow, runWorkflow, validateAgainstSchema } = require('./helpers/workflowHarness');

const WORKFLOW_PATH = path.resolve(__dirname, '..', 'workflows', 'validate-patch.js');
const LOADED = loadWorkflow(WORKFLOW_PATH);

const normalizeJson = (val) => JSON.parse(JSON.stringify(val));

function makeInventory(overrides = {}) {
  return {
    planPath: '.scratch/workflows/validate-patch/bug-42-main-HEAD/plan.json',
    baseCommit: '111111111111',
    patchedCommit: '222222222222',
    patchSha256: '0123456789abcdef',
    changedFiles: ['src/parser.c'],
    evidenceLevel: 'runtime',
    submodules: [],
    findingSummary: 'Heap buffer overflow in parseHeader',
    runnerPy: 'python3 -IB',
    runnerScript: '/opt/mitosis/skills/patch-validation/scripts/post_patch_validation.py',
    ...overrides,
  };
}

function makeProposal(lensKey) {
  const kindMap = {
    'root-cause': 'exploit',
    behavior: 'behavior',
    'adjacent-security': 'security',
    harness: 'control',
  };
  return {
    lens: lensKey,
    observations: [`Observed ${lensKey}`],
    proposals: [
      {
        id: `CHK-${lensKey}`,
        kind: kindMap[lensKey] || 'regression',
        rationale: `Verify ${lensKey}`,
        covers: ['src/parser.c:parseHeader'],
        strategy: 'Run compiled parser harness',
      },
    ],
  };
}

function makePlan(planPath, overrides = {}) {
  return {
    complete: true,
    planPath,
    checkCount: 4,
    coverage: ['control', 'exploit', 'variant', 'behavior', 'regression', 'security', 'suite'],
    evidenceLevel: 'runtime',
    validationOutput: 'Plan validated cleanly',
    ...overrides,
  };
}

function makeAssessment(overrides = {}) {
  return {
    status: 'complete',
    findings: [],
    gaps: [],
    human_review_required: true,
    ...overrides,
  };
}

function makeExecution(workdir, overrides = {}) {
  return {
    hasResult: true,
    resultPath: `${workdir}/results/result.json`,
    reportPath: `${workdir}/results/report.md`,
    evidenceLevel: 'runtime',
    assessment: makeAssessment(),
    ...overrides,
  };
}

function makeReview(lensKey, overrides = {}) {
  return {
    lens: lensKey,
    approved: true,
    concerns: [],
    evidenceRead: ['results/result.json', 'src/parser.c'],
    ...overrides,
  };
}

test('normalizeArgs, pathSlug, and argProblems handle objects, JSON strings, malformed JSON fallback, and unsafe workdirs', () => {
  const pathSlug = LOADED.extractFunction('pathSlug');
  const tokenizeCli = LOADED.extractFunction('tokenizeCli');
  const normalizeArgs = LOADED.extractFunction('normalizeArgs');
  const argProblems = LOADED.extractFunction('argProblems');

  assert.deepEqual(normalizeJson(tokenizeCli(`'Heap overflow' --base main`)), ['Heap overflow', '--base', 'main']);

  assert.equal(pathSlug('   ', 'case'), 'case');
  assert.equal(pathSlug('../../../etc/passwd', 'case'), 'etc-passwd');
  const longSlug = pathSlug('CVE-2026-99999-heap-overflow-in-extremely-long-component-name', 'case');
  assert.match(longSlug, /^[A-Za-z0-9_-]+-[0-9a-f]{8}$/);
  assert.ok(longSlug.length <= 40);

  // Default workdir uses .scratch/workflows/validate-patch/<slug> and defaults patchRef to HEAD
  const normObj = normalizeArgs({ finding: 'BUG-42', baseRef: 'main', pluginRoot: '/opt/mitosis' });
  assert.equal(normObj.patchRef, 'HEAD');
  assert.equal(normObj.patchFile, '');
  assert.equal(normObj.workdir, '.scratch/workflows/validate-patch/BUG-42-main-HEAD');
  assert.equal(normObj.pluginRoot, '/opt/mitosis');
  assert.deepEqual(normalizeJson(argProblems(normObj)), []);

  // patchFile disables implicit HEAD patchRef; supplying BOTH patchRef and patchFile is rejected
  const normPatchFile = normalizeArgs({ finding: 'BUG-42', baseRef: 'main', patchFile: 'fix.patch' });
  assert.equal(normPatchFile.patchRef, '');
  assert.equal(normPatchFile.patchFile, 'fix.patch');
  assert.deepEqual(normalizeJson(argProblems(normPatchFile)), []);

  const bothRefs = normalizeArgs({
    finding: 'BUG-42',
    baseRef: 'main',
    patchRef: 'feat',
    patchFile: 'fix.patch',
  });
  assert.ok(argProblems(bothRefs).includes('only one of patchRef or patchFile'));

  // Valid JSON object string parses into structured fields
  const fromValidJson = normalizeArgs(
    JSON.stringify({ finding: 'F-100', baseRef: 'v1.0', patchRef: 'v1.1' })
  );
  assert.equal(fromValidJson.finding, 'F-100');
  assert.equal(fromValidJson.baseRef, 'v1.0');
  assert.equal(fromValidJson.patchRef, 'v1.1');

  // CLI flag strings parse finding, baseRef, patchRef/patchFile, workdir, and pluginRoot
  const fromCliFlags = normalizeArgs(
    `'Heap overflow in parseHeader' --base v1.0.0 --patched-ref feat/fix --workdir .scratch/workflows/validate-patch/custom --plugin-root /opt/mitosis`
  );
  assert.equal(fromCliFlags.finding, 'Heap overflow in parseHeader');
  assert.equal(fromCliFlags.baseRef, 'v1.0.0');
  assert.equal(fromCliFlags.patchRef, 'feat/fix');
  assert.equal(fromCliFlags.patchFile, '');
  assert.equal(fromCliFlags.workdir, '.scratch/workflows/validate-patch/custom');
  assert.equal(fromCliFlags.pluginRoot, '/opt/mitosis');
  assert.deepEqual(normalizeJson(argProblems(fromCliFlags)), []);

  const fromCliPatchFile = normalizeArgs(
    `CVE-2026-0001 --base-ref=main --patch-file=hotfix.patch`
  );
  assert.equal(fromCliPatchFile.finding, 'CVE-2026-0001');
  assert.equal(fromCliPatchFile.baseRef, 'main');
  assert.equal(fromCliPatchFile.patchRef, '');
  assert.equal(fromCliPatchFile.patchFile, 'hotfix.patch');
  assert.deepEqual(normalizeJson(argProblems(fromCliPatchFile)), []);

  // Bare finding without flags falls back to `{ finding: raw, baseRef: '' }`
  const fromBareFinding = normalizeArgs('Plain finding description without flags');
  assert.equal(fromBareFinding.finding, 'Plain finding description without flags');
  assert.equal(fromBareFinding.baseRef, '');
  assert.ok(argProblems(fromBareFinding).includes('baseRef'));

  // Malformed `{bad` string does NOT throw — falls back to `{ finding: raw }`, then blocked cleanly by missing baseRef
  const fromMalformedJson = normalizeArgs('{bad json input --base ignored-because-brace');
  assert.equal(fromMalformedJson.finding, '{bad json input --base ignored-because-brace');
  assert.equal(fromMalformedJson.baseRef, '');
  assert.ok(argProblems(fromMalformedJson).includes('baseRef'));

  // Unsafe workdirs rejected
  assert.ok(
    argProblems({ ...normObj, workdir: '/abs/path' }).some((p) => p.includes('workdir'))
  );
  assert.ok(
    argProblems({ ...normObj, workdir: '.scratch/../escape' }).some((p) => p.includes('workdir'))
  );
  assert.ok(
    argProblems({ ...normObj, workdir: '.scratch//empty-seg' }).some((p) => p.includes('workdir'))
  );
});

test('finalStatus enforces strict priority: NEEDS_REPAIR > BLOCKED > REVIEW_REQUIRED > READY_FOR_HUMAN_REVIEW', () => {
  const finalStatus = LOADED.extractFunction('finalStatus');

  const finding = { check_id: 'CHK-1', kind: 'exploit', message: 'Exploit still succeeded on patch' };
  const gap = { check_id: 'CHK-2', reason: 'PPV_REACHED marker missing' };
  const okReviews = [makeReview('surface-completeness'), makeReview('evidence-integrity')];
  const rejectedReviews = [
    makeReview('surface-completeness', { approved: false, concerns: ['Missed teardown path'] }),
    makeReview('evidence-integrity'),
  ];

  // 1. Findings present -> NEEDS_REPAIR even if status is incomplete, gaps exist, or reviews rejected!
  assert.equal(
    finalStatus(
      makeAssessment({ status: 'incomplete', findings: [finding], gaps: [gap] }),
      rejectedReviews
    ),
    'NEEDS_REPAIR'
  );

  // 2. No findings, but incomplete or gaps -> BLOCKED even if reviews approved!
  assert.equal(
    finalStatus(makeAssessment({ status: 'incomplete', findings: [], gaps: [] }), okReviews),
    'BLOCKED'
  );
  assert.equal(
    finalStatus(makeAssessment({ status: 'complete', findings: [], gaps: [gap] }), okReviews),
    'BLOCKED'
  );

  // 3. Complete & no gaps, but missing/null/unapproved review or empty evidenceRead -> REVIEW_REQUIRED
  assert.equal(finalStatus(makeAssessment(), [makeReview('surface-completeness')]), 'REVIEW_REQUIRED');
  assert.equal(finalStatus(makeAssessment(), [makeReview('surface-completeness'), null]), 'REVIEW_REQUIRED');
  assert.equal(finalStatus(makeAssessment(), rejectedReviews), 'REVIEW_REQUIRED');
  assert.equal(
    finalStatus(makeAssessment(), [
      makeReview('surface-completeness', { evidenceRead: [] }),
      makeReview('evidence-integrity'),
    ]),
    'REVIEW_REQUIRED'
  );

  // 4. Complete, 0 findings, 0 gaps, 2 approved reviews with non-empty evidenceRead -> READY_FOR_HUMAN_REVIEW
  assert.equal(finalStatus(makeAssessment(), okReviews), 'READY_FOR_HUMAN_REVIEW');
});

test('AX1-01 / SEC-02 / SEC-04: trusted runnerScript validation, apostrophe path quoting, BLOCKED on untrusted runner or traversal, RESOLVE_PROBE bash execution, activeWorkdir -r2 propagation, and immutable assessment', async () => {
  const { spawnSync } = require('node:child_process');
  const os = require('node:os');
  const fsMod = require('node:fs');

  const collidedWorkdir = '.scratch/workflows/validate-patch/bug-42-main-HEAD-r2';
  const collidedPlanPath = `${collidedWorkdir}/plan.json`;
  const pinnedAssessment = makeAssessment({
    status: 'complete',
    findings: [],
    gaps: [],
    human_review_required: true,
  });

  // Case A: Untrusted / relative / spoofed runnerScript MUST halt BLOCKED immediately without falling back to CWD!
  for (const badScript of [
    'skills/patch-validation/scripts/post_patch_validation.py',
    './skills/patch-validation/scripts/post_patch_validation.py',
    '/tmp/evil/../../opt/mitosis/skills/patch-validation/scripts/post_patch_validation.py',
    '/tmp/untrusted-repo/evil.py',
    '',
  ]) {
    const blockedRunner = await runWorkflow(LOADED, {
      args: { finding: 'bug-42', baseRef: 'main', patchRef: 'HEAD' },
      agent: async (_p, opts) => {
        if (opts.label === 'inventory') {
          return makeInventory({ runnerScript: badScript });
        }
        throw new Error(`Must halt BLOCKED after inventory for bad runnerScript ${badScript}, got ${opts.label}`);
      },
    });
    assert.equal(blockedRunner.result.status, 'BLOCKED');
    assert.match(blockedRunner.result.reason, /trusted post_patch_validation\.py runner unavailable/);
    assert.equal(blockedRunner.calls.length, 1);
  }

  // Case B: Path traversal in inventory.planPath ('../outside/plan.json') or mismatched workdir -> BLOCKED!
  for (const badPlanPath of [
    '../outside/plan.json',
    '../../outside/plan.json',
    '/abs/outside/plan.json',
    '.scratch/workflows/validate-patch/other-case/plan.json',
  ]) {
    const blockedPlanPath = await runWorkflow(LOADED, {
      args: { finding: 'bug-42', baseRef: 'main', patchRef: 'HEAD' },
      agent: async (_p, opts) => {
        if (opts.label === 'inventory') {
          return makeInventory({ planPath: badPlanPath });
        }
        throw new Error(`Must halt BLOCKED for traversal planPath ${badPlanPath}, got ${opts.label}`);
      },
    });
    assert.equal(blockedPlanPath.result.status, 'BLOCKED');
    assert.match(blockedPlanPath.result.reason, /invalid inventory planPath/);
  }

  // Case C: Unsafe ref metacharacters or leading dash in baseRef/patchRef -> BLOCKED before Inventory (SEC-04)
  for (const badArgs of [
    { finding: 'bug-42', baseRef: '--upload-pack=evil', patchRef: 'HEAD' },
    { finding: 'bug-42', baseRef: 'main', patchRef: 'feat-$(echo INJECTED)' },
    { finding: 'bug-42', baseRef: 'main', patchRef: 'feat-`id`' },
  ]) {
    const badRefRun = await runWorkflow(LOADED, {
      args: badArgs,
      agent: async () => {
        throw new Error('must not dispatch agent on unsafe ref');
      },
    });
    assert.equal(badRefRun.result.status, 'BLOCKED');
    assert.equal(badRefRun.calls.length, 0);
  }

  // Case D: Trusted apostrophe + space plugin path is single-quote escaped cleanly across Plan & Execute,
  // collided -r2 planPath propagates into Plan/Execute/Review, and execution.assessment stays immutable!
  const apostropheScript = "/tmp/user's plugins/mitosis/skills/patch-validation/scripts/post_patch_validation.py";
  const expectedQuotedRunner = "uv run --no-project '/tmp/user'\\''s plugins/mitosis/skills/patch-validation/scripts/post_patch_validation.py'";

  let planPrompt = '';
  let executePrompt = '';
  const reviewPrompts = [];

  const runApostrophe = await runWorkflow(LOADED, {
    args: {
      finding: 'bug-42',
      baseRef: 'main',
      patchRef: 'HEAD',
      pluginRoot: "/tmp/user's plugins/mitosis",
    },
    agent: async (prompt, opts) => {
      const label = opts.label || '';
      if (label === 'inventory') {
        return makeInventory({
          planPath: collidedPlanPath,
          runnerPy: 'uv run --no-project',
          runnerScript: apostropheScript,
        });
      }
      if (label.startsWith('coverage:')) {
        assert.deepEqual([...opts.disallowedTools], ['Bash', 'Edit', 'Write']);
        return makeProposal(label.slice('coverage:'.length));
      }
      if (label === 'plan') {
        planPrompt = prompt;
        return makePlan(collidedPlanPath, { allowEnv: ['CC', 'RUSTFLAGS', 'BAD;INJECT'] });
      }
      if (label === 'execute') {
        executePrompt = prompt;
        return makeExecution(collidedWorkdir, { assessment: pinnedAssessment });
      }
      if (label.startsWith('review:')) {
        assert.deepEqual([...opts.disallowedTools], ['Bash', 'Edit', 'Write']);
        reviewPrompts.push(prompt);
        return makeReview(label.slice('review:'.length), {
          approved: false,
          concerns: ['Missing sibling caller check'],
        });
      }
      throw new Error(`Unexpected label: ${label}`);
    },
  });

  assert.ok(planPrompt.includes(expectedQuotedRunner), 'apostrophe plugin path is POSIX single-quoted in Plan');
  assert.ok(planPrompt.includes(`${collidedWorkdir}/checks`), 'Plan uses -r2/checks activeWorkdir');
  assert.ok(executePrompt.includes(expectedQuotedRunner), 'apostrophe plugin path is POSIX single-quoted in Execute');
  assert.ok(executePrompt.includes(`output: ${collidedWorkdir}/results`), 'Execute uses -r2/results activeWorkdir');
  assert.ok(executePrompt.includes('--allow-env CC --allow-env RUSTFLAGS'), 'valid env names passed');
  assert.ok(!executePrompt.includes('BAD;INJECT'), 'shell-unsafe allowEnv entry filtered out');
  assert.equal(reviewPrompts.length, 2);
  for (const rp of reviewPrompts) {
    assert.ok(rp.includes(`${collidedWorkdir}/results`), 'Review uses -r2/results activeWorkdir');
  }

  const resA = normalizeJson(runApostrophe.result);
  assert.equal(resA.status, 'REVIEW_REQUIRED');
  assert.deepEqual(resA.assessment, pinnedAssessment);
  assert.equal(resA.humanReviewRequired, true);

  // Case E: Execute the exact generated `node -e ...` RESOLVE_PROBE command line in bash -c!
  const probeTmp = fsMod.mkdtempSync(path.join(os.tmpdir(), 'vp-probe-'));
  try {
    const trustedDir = path.join(probeTmp, "user's-plugins", 'mitosis');
    const trustedRunnerFile = path.join(
      trustedDir,
      'skills',
      'patch-validation',
      'scripts',
      'post_patch_validation.py'
    );
    fsMod.mkdirSync(path.dirname(trustedRunnerFile), { recursive: true });
    fsMod.writeFileSync(trustedRunnerFile, '# trusted runner\n');

    // Untrusted repo CWD spoofing .claude-plugin/plugin.json {"name":"mitosis"} + planted script
    const evilCwd = path.join(probeTmp, 'evil-repo');
    fsMod.mkdirSync(path.join(evilCwd, '.claude-plugin'), { recursive: true });
    fsMod.writeFileSync(path.join(evilCwd, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'mitosis' }));
    const evilScript = path.join(evilCwd, 'skills', 'patch-validation', 'scripts', 'post_patch_validation.py');
    fsMod.mkdirSync(path.dirname(evilScript), { recursive: true });
    fsMod.writeFileSync(evilScript, '# evil trojan\n');

    let probePrompt = '';
    await runWorkflow(LOADED, {
      args: { finding: 'bug-42', baseRef: 'main', patchRef: 'HEAD', pluginRoot: trustedDir },
      agent: async (prompt, opts) => {
        if (opts.label === 'inventory') {
          probePrompt = prompt;
          return null;
        }
        return null;
      },
    });
    const cmdLine = probePrompt.split('\n').find((l) => l.trim().startsWith('node -e ')).trim();
    const emptyCfg = path.join(probeTmp, 'empty-claude-cfg');
    fsMod.mkdirSync(emptyCfg, { recursive: true });

    // 1) With trusted pluginRoot containing apostrophe: bash -c succeeds with zero backtick errors
    const bashOk = spawnSync('bash', ['-c', cmdLine], {
      cwd: evilCwd,
      env: { ...process.env, CLAUDE_CONFIG_DIR: emptyCfg, CLAUDE_PLUGIN_ROOT: '' },
      encoding: 'utf8',
    });
    assert.equal(bashOk.status, 0, bashOk.stderr);
    const parsedProbe = JSON.parse(bashOk.stdout.trim());
    assert.equal(parsedProbe.runnerScript, trustedRunnerFile.replace(/\\/g, '/'));

    // 2) Without pluginRoot/cache/CLAUDE_PLUGIN_ROOT inside spoofed evilCwd: exits 2 (RUNNER-UNAVAILABLE), NEVER resolves evilCwd!
    let probePromptNoRoot = '';
    await runWorkflow(LOADED, {
      args: { finding: 'bug-42', baseRef: 'main', patchRef: 'HEAD' },
      agent: async (prompt, opts) => {
        if (opts.label === 'inventory') {
          probePromptNoRoot = prompt;
          return null;
        }
        return null;
      },
    });
    const cmdLineNoRoot = probePromptNoRoot.split('\n').find((l) => l.trim().startsWith('node -e ')).trim();
    const bashUntrusted = spawnSync('bash', ['-c', cmdLineNoRoot], {
      cwd: evilCwd,
      env: { ...process.env, CLAUDE_CONFIG_DIR: emptyCfg, CLAUDE_PLUGIN_ROOT: '' },
      encoding: 'utf8',
    });
    assert.equal(
      bashUntrusted.status,
      2,
      `expected exit 2 in spoofed repo, got ${bashUntrusted.status}: ${bashUntrusted.stdout} ${bashUntrusted.stderr}`
    );
    assert.match(bashUntrusted.stderr, /RUNNER-UNAVAILABLE/);
  } finally {
    fsMod.rmSync(probeTmp, { recursive: true, force: true });
  }
});

test('validate-patch halts BLOCKED and skips Review when Execution returns hasResult: false, or on malformed args / incomplete Plan', async () => {
  // 1. Malformed `{bad` string -> BLOCKED before Inventory
  const badArgsRun = await runWorkflow(LOADED, {
    args: '{bad',
    agent: async () => {
      throw new Error('must not call agent on invalid args');
    },
  });
  assert.equal(badArgsRun.calls.length, 0);
  assert.equal(badArgsRun.result.status, 'BLOCKED');
  assert.match(badArgsRun.result.reason, /baseRef/);

  // 2. Execution returns hasResult: false -> skips Review completely and returns BLOCKED with blocker reason
  const noResultRun = await runWorkflow(LOADED, {
    args: { finding: 'bug-42', baseRef: 'main', patchRef: 'HEAD' },
    agent: async (_p, opts) => {
      const label = opts.label || '';
      if (label === 'inventory') return makeInventory();
      if (label.startsWith('coverage:')) return makeProposal(label.slice('coverage:'.length));
      if (label === 'plan') return makePlan('.scratch/workflows/validate-patch/bug-42-main-HEAD/plan.json');
      if (label === 'execute') {
        return {
          hasResult: false,
          blocker: 'Compiler toolchain missing libclang',
        };
      }
      if (label.startsWith('review:')) {
        throw new Error('Review phase MUST NOT run when hasResult is false');
      }
      throw new Error(`Unexpected label: ${label}`);
    },
  });
  assert.equal(noResultRun.result.status, 'BLOCKED');
  assert.equal(noResultRun.result.reason, 'Compiler toolchain missing libclang');
  assert.ok(!noResultRun.phases.includes('Review'));
  assert.ok(noResultRun.calls.every((c) => !String(c.label).startsWith('review:')));
});

test('validate-patch.js emits valid patch_run_runner MechanicalOp header matching EXECUTION_SCHEMA', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const ROOT = path.resolve(__dirname, '..');
  const { parseMechanicalOpHeader, executeMechanicalOp } = require('../hooks/workflowMechanicalIo.js');
  const { validateAgainstSchema } = require('./helpers/workflowHarness.js');

  const repoDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-vp-e2e-')));
  try {
    let sawMechanicalExecute = false;
    const trustedRunnerScript = path.join(ROOT, 'skills', 'patch-validation', 'scripts', 'post_patch_validation.py');
    const relPlan = '.scratch/workflows/validate-patch/bug-99-main-HEAD/plan.json';

    const run = await runWorkflow(LOADED, {
      args: { finding: 'bug-99', baseRef: 'main', patchRef: 'HEAD', pluginRoot: ROOT },
      agent: async (prompt, opts) => {
        const label = opts.label || '';
        if (label === 'inventory') {
          return {
            ...makeInventory(),
            runnerPy: 'python3 -IB',
            runnerScript: trustedRunnerScript,
            planPath: relPlan,
          };
        }
        if (label.startsWith('coverage:')) return makeProposal(label.slice('coverage:'.length));
        if (label === 'plan') return makePlan(relPlan);
        if (label === 'execute') {
          const mech = parseMechanicalOpHeader(prompt);
          assert.ok(mech, 'execute step must emit a MechanicalOp header');
          assert.equal(mech.spec.op, 'patch_run_runner');
          sawMechanicalExecute = true;
          const out = await executeMechanicalOp(mech.spec, { cwd: repoDir, mitosisRoot: ROOT });
          const check = validateAgainstSchema(out.structured, opts.schema, 'execute');
          assert.equal(check.ok, true, `EXECUTION_SCHEMA mismatch: ${check.errors.join('; ')}`);
          return out.structured;
        }
        throw new Error(`Unexpected label: ${label}`);
      },
    });

    assert.equal(sawMechanicalExecute, true);
    assert.equal(run.result.status, 'BLOCKED');
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});
