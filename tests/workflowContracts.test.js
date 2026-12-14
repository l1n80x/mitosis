'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const test = require('node:test');

const {
  parseWorkflowMeta,
  validateWorkflowSource,
  validateWorkflowFile,
  validateWorkflowsDir,
} = require('../scripts/validateWorkflows');
const {
  loadWorkflow,
  runWorkflow,
  validateAgainstSchema,
} = require('./helpers/workflowHarness');

const ROOT = path.resolve(__dirname, '..');
const WORKFLOWS_DIR = path.join(ROOT, 'workflows');
const VALIDATOR_CLI = path.join(ROOT, 'scripts', 'validateWorkflows.js');

const MIN_META_FIELDS = `description: 'test workflow', whenToUse: 'unit tests', phases: [{ title: 'Run', detail: 'run step' }]`;

test('validateWorkflows passes all 5 shipped workflows via API and CLI', () => {
  const report = validateWorkflowsDir(ROOT);
  assert.equal(report.ok, true, JSON.stringify(report.errors, null, 2));

  assert.deepEqual(
    [...report.workflows].sort(),
    ['audit-context', 'improve', 'repowiki-sync', 'spec-compliance', 'validate-patch']
  );

  for (const wfName of report.workflows) {
    const wfPath = path.join(WORKFLOWS_DIR, `${wfName}.js`);
    const single = validateWorkflowFile(wfPath);
    assert.equal(single.ok, true, `${wfName}.js errors: ${JSON.stringify(single.errors)}`);

    const cliSingle = spawnSync(process.execPath, [VALIDATOR_CLI, '--file', wfPath], {
      encoding: 'utf8',
    });
    assert.equal(cliSingle.status, 0, cliSingle.stderr);
    assert.equal(cliSingle.stderr, '');
  }

  const cliDir = spawnSync(process.execPath, [VALIDATOR_CLI, ROOT], { encoding: 'utf8' });
  assert.equal(cliDir.status, 0, cliDir.stdout + cliDir.stderr);
  const parsed = JSON.parse(cliDir.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.errors.length, 0);
});

test('validateWorkflows rejects non-literal meta declarations', () => {
  const callExprMeta = `export const meta = buildMeta();\nreturn { ok: true };\n`;
  const r1 = validateWorkflowSource(callExprMeta, { filename: 'bad-meta.js' });
  assert.equal(r1.ok, false);
  assert.ok(
    r1.errors.some((e) => /workflow must begin with top-level 'export const meta = \{ \.\.\. \}'/.test(e.message)),
    JSON.stringify(r1.errors)
  );

  const callInsideMeta = `export const meta = { name: getName(), ${MIN_META_FIELDS} };\nreturn 1;\n`;
  const r2 = validateWorkflowSource(callInsideMeta, { filename: 'bad-meta.js' });
  assert.equal(r2.ok, false);
  assert.ok(r2.errors.some((e) => /pure literal/.test(e.message)), JSON.stringify(r2.errors));

  const spreadMeta = `export const meta = { ...other, name: 'bad-meta', ${MIN_META_FIELDS} };\nreturn 1;\n`;
  const r3 = validateWorkflowSource(spreadMeta, { filename: 'bad-meta.js' });
  assert.equal(r3.ok, false);
  assert.ok(r3.errors.some((e) => /spread \.\.\. is forbidden/.test(e.message)), JSON.stringify(r3.errors));

  const parsed = parseWorkflowMeta(`const x = 1;\nexport const meta = { name: 'a', ${MIN_META_FIELDS} };\n`);
  assert.equal(parsed.meta, null);
  assert.ok(parsed.errors.some((e) => /workflow must begin with/.test(e.message)), JSON.stringify(parsed.errors));
});

test('validateWorkflows reports exact syntax error line numbers on line 1 and line N', () => {
  const line1Broken = `export const meta = { name: 'line1', ${MIN_META_FIELDS} }; const broken = [1, 2, ; return 1;`;
  const r1 = validateWorkflowSource(line1Broken, { filename: 'line1.js' });
  assert.equal(r1.ok, false);
  const syn1 = r1.errors.find((e) => /SyntaxError/.test(e.message));
  assert.ok(syn1, `expected SyntaxError, got ${JSON.stringify(r1.errors)}`);
  assert.equal(syn1.line, 1);

  const line8Broken = [
    `export const meta = {`,
    `  name: 'line8',`,
    `  description: 'multi-line',`,
    `  whenToUse: 'syntax test',`,
    `  phases: [{ title: 'Run', detail: 'run' }],`,
    `};`,
    `const a = 1;`,
    `const oops = [1, 2, ;`,
    `return a;`,
  ].join('\n');
  const r8 = validateWorkflowSource(line8Broken, { filename: 'line8.js' });
  assert.equal(r8.ok, false);
  const syn8 = r8.errors.find((e) => /SyntaxError/.test(e.message));
  assert.ok(syn8, `expected SyntaxError, got ${JSON.stringify(r8.errors)}`);
  assert.equal(syn8.line, 8);
  assert.ok(syn8.col >= 20, `expected col >= 20, got ${syn8.col}`);
});

test('validateWorkflows catches Date.now inside template literal ${...} and handles regex quotes/slashes cleanly', () => {
  const tplNondet = [
    `export const meta = { name: 'tpl', ${MIN_META_FIELDS} };`,
    `const msg = \`prefix \${\`nested-\${Date.now()}\`} suffix\`;`,
    `return { msg };`,
  ].join('\n');
  const rTpl = validateWorkflowSource(tplNondet, { filename: 'tpl.js' });
  assert.equal(rTpl.ok, false);
  assert.ok(
    rTpl.errors.some((e) => e.line === 2 && /Date\.now/.test(e.message)),
    JSON.stringify(rTpl.errors)
  );

  // Regex literal containing quotes, escaped slashes, and character classes with quotes/slashes
  // must NOT desynchronize the scanner, while a real nondeterministic call after division MUST fire.
  const cleanRegexSrc = [
    `export const meta = { name: 'regex-ok', ${MIN_META_FIELDS} };`,
    `phase('Run');`,
    `const r1 = /"Date\\.now\\(\\)"\\/'Math\\.random\\(\\)'\\/[\\"\\'\\/]/g;`,
    `const ratio = 100 / 5;`,
    `const ok = r1.test('plain') && ratio === 20;`,
    `return { ok };`,
  ].join('\n');
  const rClean = validateWorkflowSource(cleanRegexSrc, { filename: 'regex-ok.js' });
  assert.equal(rClean.ok, true, JSON.stringify(rClean.errors));

  const postDivisionNondet = [
    `export const meta = { name: 'div-bad', ${MIN_META_FIELDS} };`,
    `const ratio = 100 / 5; const bad = Math.random();`,
    `return { ratio, bad };`,
  ].join('\n');
  const rDiv = validateWorkflowSource(postDivisionNondet, { filename: 'div-bad.js' });
  assert.equal(rDiv.ok, false);
  assert.ok(rDiv.errors.some((e) => /Math\.random/.test(e.message)), JSON.stringify(rDiv.errors));
});

test('validateWorkflows catches phase mismatches, broken nested schemas, unsupported agent tools opt, unguarded $CLAUDE_PLUGIN_ROOT, duplicate mitosis:mitosis:, and private paths', () => {
  const homeLeak = '/' + 'home/' + 'alice/secret-config';
  const kitchenSinkBad = [
    `export const meta = {`,
    `  name: 'bad-contracts',`,
    `  description: 'negative contract fixture',`,
    `  whenToUse: 'negative contract test',`,
    `  phases: [{ title: 'Declared Only', detail: 'declared' }],`,
    `};`,
    `const BAD_SCHEMA = {`,
    `  type: 'object',`,
    `  required: ['items'],`,
    `  properties: {`,
    `    items: {`,
    `      type: 'array',`,
    `      items: {`,
    `        type: 'object',`,
    `        required: ['present', 'ghost_field'],`,
    `        properties: { present: { type: 'string' } },`,
    `      },`,
    `    },`,
    `  },`,
    `};`,
    `phase('Undeclared Phase');`,
    `await agent('Run $CLAUDE_PLUGIN_ROOT/scripts/tool.js at ' + ${JSON.stringify(homeLeak)}, {`,
    `  label: 'bad-call',`,
    `  phase: 'Another Undeclared Phase',`,
    `  tools: ['Read'],`,
    `  agentType: 'mitosis:mitosis:fixer',`,
    `  schema: BAD_SCHEMA,`,
    `});`,
    `return { done: true };`,
  ].join('\n');

  const res = validateWorkflowSource(kitchenSinkBad, { filename: 'bad-contracts.js' });
  assert.equal(res.ok, false);
  const messages = res.errors.map((e) => e.message);

  assert.ok(
    messages.some((m) => /phase 'Undeclared Phase' is referenced in body but missing from meta\.phases/.test(m)),
    messages.join('\n')
  );
  assert.ok(
    messages.some((m) => /phase 'Another Undeclared Phase' is referenced in body but missing from meta\.phases/.test(m)),
    messages.join('\n')
  );
  assert.ok(messages.some((m) => /unsupported option 'tools' in agent\(\)/.test(m)), messages.join('\n'));
  assert.ok(messages.some((m) => /duplicate namespace prefix mitosis:mitosis:/.test(m)), messages.join('\n'));
  assert.ok(
    messages.some((m) => /required key 'ghost_field' is missing from properties/.test(m)),
    messages.join('\n')
  );
  assert.ok(messages.some((m) => /unguarded \$CLAUDE_PLUGIN_ROOT/.test(m)), messages.join('\n'));
  assert.ok(messages.some((m) => /private absolute path/.test(m)), messages.join('\n'));
});

test('workflowHarness isolates VM globals, traps nondeterminism at runtime, validates schemas, and enforces budgets', async () => {
  const hdr = `export const meta = { name: 't', ${MIN_META_FIELDS} };`;
  const nondetSnippets = [
    ['Date.now()', `${hdr} return Date.now();`],
    ['Math.random()', `${hdr} return Math.random();`],
    ['new Date()', `${hdr} return new Date();`],
    ['Date()', `${hdr} return Date();`],
    ['Promise.race()', `${hdr} return await Promise.race([]);`],
  ];

  for (const [label, snippet] of nondetSnippets) {
    await assert.rejects(
      () => runWorkflow(snippet, { agent: async () => ({}) }),
      /disabled in the deterministic Workflow runtime/,
      `expected runtime trap for ${label}`
    );
  }

  // Deterministic timestamp construction with explicit epoch argument works
  const explicitDateSrc = `${hdr} return new Date(0).toISOString();`;
  const explicitDateRes = await runWorkflow(explicitDateSrc, { agent: async () => ({}) });
  assert.equal(explicitDateRes.result, '1970-01-01T00:00:00.000Z');

  // Unsupported agent() option rejected at runtime
  const badOptSrc = `${hdr}\nreturn await agent('hi', { label: 'x', tools: ['Read'] });`;
  await assert.rejects(
    () => runWorkflow(badOptSrc, { agent: async () => ({}) }),
    /Unsupported option 'tools'/
  );

  // Invalid mock return value rejected against schema
  const schemaSrc = [
    hdr,
    `return await agent('hi', {`,
    `  label: 'strict-check',`,
    `  schema: {`,
    `    type: 'object',`,
    `    additionalProperties: false,`,
    `    required: ['status', 'tags'],`,
    `    properties: {`,
    `      status: { type: 'string', enum: ['ok', 'fail'] },`,
    `      tags: { type: 'array', minItems: 1, items: { type: 'string' } },`,
    `    },`,
    `  },`,
    `});`,
  ].join('\n');
  await assert.rejects(
    () => runWorkflow(schemaSrc, { agent: async () => ({ status: 'ok', tags: [] }) }),
    /minItems 1/
  );
  await assert.rejects(
    () => runWorkflow(schemaSrc, { agent: async () => ({ status: 'ok', tags: ['a'], extra: 1 }) }),
    /additional property 'extra'/
  );

  const checkDirect = validateAgainstSchema(
    { a: null, b: 3 },
    {
      type: 'object',
      required: ['a', 'b'],
      properties: {
        a: { type: ['string', 'null'] },
        b: { type: 'integer' },
      },
    }
  );
  assert.equal(checkDirect.ok, true, checkDirect.errors.join('; '));

  // parallel() & pipeline() catch per-item failures to null while preserving index order
  const fanoutSrc = [
    hdr,
    `const par = await parallel([`,
    `  () => agent('p0', { label: 'p0' }),`,
    `  () => { throw new Error('boom'); },`,
    `  () => agent('p2', { label: 'p2' }),`,
    `]);`,
    `const pipe = await pipeline(['a', 'b', 'c'], async (item) => {`,
    `  if (item === 'b') throw new Error('stage-fail');`,
    `  return await agent('item:' + item, { label: 'pipe-' + item });`,
    `});`,
    `return { par, pipe };`,
  ].join('\n');
  const fanoutRes = await runWorkflow(fanoutSrc, {
    latencyMs: (idx) => (idx === 0 ? 12 : 1),
    agent: async (prompt) => ({ echoed: prompt }),
  });
  assert.deepEqual(fanoutRes.result.par, [{ echoed: 'p0' }, null, { echoed: 'p2' }]);
  assert.deepEqual(fanoutRes.result.pipe, [{ echoed: 'item:a' }, null, { echoed: 'item:c' }]);

  // Hard budget ceiling throws on agent() dispatch when spent >= total
  const budgetSrc = [
    hdr,
    `await agent('first', { label: 'c1' });`,
    `await agent('second', { label: 'c2' });`,
    `return 'unreachable';`,
  ].join('\n');
  await assert.rejects(
    () =>
      runWorkflow(budgetSrc, {
        budget: { total: 100, initialSpent: 50, tokensPerCall: 50 },
        agent: async () => 'ok',
      }),
    /budget exhausted before agent\(c2\)/
  );
});

function projectCallSignature(calls) {
  return calls.map((c) => ({
    label: c.label,
    phase: c.phase,
    agentType: c.agentType,
    disallowedTools: c.disallowedTools,
    prompt: c.prompt,
  }));
}

async function assertJitterDeterminism(workflowFile, args, agentResponder) {
  const loaded = loadWorkflow(path.join(WORKFLOWS_DIR, workflowFile));

  const zeroLatencyRun = await runWorkflow(loaded, {
    args,
    latencyMs: 0,
    agent: agentResponder,
  });

  const reversedJitterRun = await runWorkflow(loaded, {
    args,
    latencyMs: (callIndex) => Math.max(1, 15 - (callIndex % 15)),
    agent: agentResponder,
  });

  assert.ok(zeroLatencyRun.calls.length >= 4, `expected multi-step calls for ${workflowFile}, got ${zeroLatencyRun.calls.length}`);
  assert.deepEqual(
    projectCallSignature(reversedJitterRun.calls),
    projectCallSignature(zeroLatencyRun.calls),
    `agent() call sequence diverged under async latency jitter for ${workflowFile}`
  );
  assert.deepEqual(reversedJitterRun.phases, zeroLatencyRun.phases);
  assert.deepEqual(JSON.parse(JSON.stringify(reversedJitterRun.result)), JSON.parse(JSON.stringify(zeroLatencyRun.result)));
  return zeroLatencyRun;
}

test('Replay determinism under simulated async latency jitter holds across all 4 shipped workflows', async (t) => {
  await t.test('spec-compliance.js replay determinism', async () => {
    const specRun = await assertJitterDeterminism(
      'spec-compliance.js',
      { spec: 'docs/spec.md', target: 'src/auth', outDir: '.scratch/workflows/spec-compliance/jitter' },
      async (_prompt, opts) => {
        const label = opts.label || '';
        if (label === 'discover') {
          return {
            documents: [
              { path: 'docs/spec-a.md', describes: 'Auth token rules', kind: 'design-doc' },
              { path: 'docs/spec-b.md', describes: 'Session lifecycle', kind: 'readme' },
            ],
            codePaths: ['src/auth/login.js', 'src/auth/token.js'],
            language: 'javascript',
          };
        }
        if (label === 'docs/spec-a.md') {
          return {
            requirements: [
              {
                id: 'REQ-01',
                quote: 'Tokens MUST expire within 15m.',
                location: '§1.1',
                kind: 'invariant',
                force: 'mandatory',
                checkable: 'TTL <= 900s',
              },
              {
                id: 'REQ-02',
                quote: 'Failed logins MUST increment lockout counter.',
                location: '§1.2',
                kind: 'state-machine',
                force: 'mandatory',
                checkable: 'counter incremented on auth error',
              },
            ],
          };
        }
        if (label === 'docs/spec-b.md') {
          return {
            requirements: [
              {
                id: 'REQ-03',
                quote: 'Sessions SHOULD rotate on privilege change.',
                location: '§2.1',
                kind: 'access-control',
                force: 'recommended',
                checkable: 'session id regenerated on role update',
              },
            ],
          };
        }
        if (label === 'REQ-01' || label === 'REQ-02' || label === 'REQ-03') {
          return {
            requirementId: label,
            analysisFile: `.scratch/workflows/spec-compliance/jitter/alignments/${label}.md`,
            verdict: label === 'REQ-01' ? 'implemented' : label === 'REQ-02' ? 'absent' : 'contradicted',
            confidence: 'high',
            evidence: [{ file: 'src/auth/login.js', lines: 'L10-L30', quote: 'function login()' }],
            searched: [{ where: 'src/auth', result: '2 files inspected' }],
            reasoning: `Checked ${label} against login.js`,
          };
        }
        if (label === 'undocumented-behavior') {
          return {
            behaviors: [
              {
                what: 'Accepts unsigned debug cookie',
                file: 'src/auth/login.js',
                lines: 'L90',
                whyItMatters: 'Bypasses token verification',
                reachableBy: 'external HTTP caller',
              },
            ],
          };
        }
        if (label === 'refute:REQ-02' || label === 'refute:REQ-03') {
          return {
            refuted: false,
            reasoning: 'Confirmed divergence in login.js',
            citing: '',
          };
        }
        if (label === 'report') {
          return {
            reportFile: '.scratch/workflows/spec-compliance/jitter/COMPLIANCE-REPORT.md',
            divergences: [
              { requirementId: 'REQ-02', severity: 'high', title: 'Missing lockout counter' },
              { requirementId: 'REQ-03', severity: 'medium', title: 'No session rotation' },
            ],
            documentProblems: [],
          };
        }
        throw new Error(`Unexpected spec-compliance call: ${label}`);
      }
    );
    assert.equal(specRun.result.root, 'src/auth');
  });

  await t.test('audit-context.js replay determinism', async () => {
    const auditRun = await assertJitterDeterminism(
      'audit-context.js',
      { target: 'src/vault', focus: 'accounting', limit: 3, outDir: '.scratch/workflows/audit-context/jitter' },
      async (_prompt, opts) => {
        const label = opts.label || '';
        if (label === 'orient') {
          return {
            modules: [
              { name: 'vault', path: 'src/vault/vault.js', role: 'share ledger' },
              { name: 'math', path: 'src/vault/math.js', role: 'fixed-point arithmetic' },
            ],
            entrypoints: [
              { name: 'deposit', file: 'src/vault/vault.js', reachableBy: 'untrusted external user' },
              { name: 'withdraw', file: 'src/vault/vault.js', reachableBy: 'share holder' },
            ],
            actors: [{ name: 'depositor', trust: 'untrusted' }],
            state: [{ name: 'totalSupply', file: 'src/vault/vault.js', writtenBy: ['deposit', 'withdraw'] }],
            candidates: [
              { name: 'deposit', file: 'src/vault/vault.js', why: 'mints shares' },
              { name: 'withdraw', file: 'src/vault/vault.js', why: 'burns shares' },
              { name: 'mulDivDown', file: 'src/vault/math.js', why: 'rounding primitive' },
            ],
            language: 'javascript',
          };
        }
        if (label === 'deposit' || label === 'withdraw' || label === 'mulDivDown') {
          return {
            function: label,
            file: label === 'mulDivDown' ? 'src/vault/math.js' : 'src/vault/vault.js',
            lines: 'L10-L48',
            analysisFile: `.scratch/workflows/audit-context/jitter/functions/${label}.md`,
            invariants: [{ claim: 'totalSupply == sum(balances)', evidence: 'src/vault/vault.js:L30' }],
            assumptions: [{ claim: `${label} assumes non-rebasing token`, establishedBy: 'nothing found' }],
            calls: [{ callee: 'mulDivDown', kind: 'internal', propagates: 'floor rounding' }],
            callers: ['external'],
            sharedState: ['totalSupply'],
            openQuestions: [],
          };
        }
        if (label === 'synthesize') {
          return {
            dossierFile: '.scratch/workflows/audit-context/jitter/DOSSIER.md',
            trustBoundaries: [{ actor: 'depositor', entrypoint: 'deposit', reaches: 'totalSupply' }],
            fragilityClusters: [{ area: 'share rounding', why: 'first-depositor edge' }],
            unresolved: [],
          };
        }
        throw new Error(`Unexpected audit-context call: ${label}`);
      }
    );
    assert.equal(auditRun.result.root, 'src/vault');
  });

  await t.test('repowiki-sync.js replay determinism', async () => {
    const rwRun = await assertJitterDeterminism(
      'repowiki-sync.js',
      { mode: 'init', lang: 'en', path: 'src' },
      async (_prompt, opts) => {
        const label = opts.label || '';
        if (label === 'preflight') {
          return {
            status: 'ready',
            root: '/repo',
            wikiDir: '/repo/repowiki',
            mode: 'init',
            gitHead: '11112222',
            language: 'en',
            message: '',
            instructions: '',
            instructionsSha256: null,
            dirtyPaths: [],
            existingPages: [],
            pageUpdateWindows: [],
            claimIssues: [],
            orphanClaimPages: [],
            claimsByPage: {},
          };
        }
        if (label === 'plan') {
          return {
            pages: [
              { path: '/repowiki/quickstart.md', title: 'Quickstart', purpose: 'Entry map' },
              { path: '/repowiki/architecture/core.md', title: 'Core', purpose: 'Core invariants' },
              { path: '/repowiki/contracts/cli.md', title: 'CLI', purpose: 'CLI contract' },
            ],
            deletePages: [],
          };
        }
        if (label.startsWith('/repowiki/')) {
          return {
            path: label,
            summary: `Authored ${label}`,
            confirmedClaimIds: [],
            claims: [{ statement: `${label} verified`, evidence: [{ resource: 'repo://src/index.js#L1-L5' }] }],
            retractedClaimIds: [],
          };
        }
        if (label === 'finalize') {
          return { ok: true, pageCount: 3, claimCount: 3, deletedCount: 0, gitHead: '11112222', language: 'en' };
        }
        throw new Error(`Unexpected repowiki-sync call: ${label}`);
      }
    );
    assert.equal(rwRun.result.status, 'complete');
    assert.equal(rwRun.result.pageCount, 3);
  });

  await t.test('validate-patch.js replay determinism', async () => {
    await assertJitterDeterminism(
      'validate-patch.js',
      { finding: 'share-inflation', baseRef: 'v1.0.0', patchRef: 'v1.0.1' },
      async (_prompt, opts) => {
        const label = opts.label || '';
        const wd = '.scratch/workflows/validate-patch/share-inflation-v1-0-0-v1-0-1';
        if (label === 'inventory') {
          return {
            planPath: `${wd}/plan.json`,
            baseCommit: '1111111',
            patchedCommit: '2222222',
            patchSha256: 'abcdef0123456789',
            changedFiles: ['src/vault.js'],
            evidenceLevel: 'runtime',
            submodules: [],
            findingSummary: 'First depositor share inflation',
            runnerPy: 'python3 -IB',
            runnerScript: '/opt/mitosis/skills/patch-validation/scripts/post_patch_validation.py',
          };
        }
        if (label.startsWith('coverage:')) {
          const lensKey = label.slice('coverage:'.length);
          const kindMap = {
            'root-cause': 'exploit',
            behavior: 'behavior',
            'adjacent-security': 'security',
            harness: 'control',
          };
          return {
            lens: lensKey,
            observations: [`Inspected ${lensKey}`],
            proposals: [
              {
                id: `CHK-${lensKey}`,
                kind: kindMap[lensKey] || 'regression',
                rationale: `Verify ${lensKey}`,
                covers: ['src/vault.js:deposit'],
                strategy: 'Execute vault deposit helper',
              },
            ],
          };
        }
        if (label === 'plan') {
          return {
            complete: true,
            planPath: `${wd}/plan.json`,
            checkCount: 4,
            coverage: ['control', 'exploit', 'variant', 'behavior', 'regression', 'security', 'suite'],
            evidenceLevel: 'runtime',
            validationOutput: 'OK',
          };
        }
        if (label === 'execute') {
          return {
            hasResult: true,
            resultPath: `${wd}/results/result.json`,
            reportPath: `${wd}/results/report.md`,
            evidenceLevel: 'runtime',
            assessment: {
              status: 'complete',
              findings: [],
              gaps: [],
              human_review_required: true,
            },
          };
        }
        if (label.startsWith('review:')) {
          const lensKey = label.slice('review:'.length);
          return {
            lens: lensKey,
            approved: true,
            concerns: [],
            evidenceRead: [`${wd}/results/result.json`, 'src/vault.js'],
          };
        }
        throw new Error(`Unexpected validate-patch call: ${label}`);
      }
    );
  });

  await t.test('improve.js replay determinism', async () => {
    await assertJitterDeterminism(
      'improve.js',
      {
        target: '/repo/skills/demo',
        reviewer: { kind: 'skill', name: 'mitosis:code-review' },
        maxRounds: 2,
      },
      async (_prompt, opts) => {
        const label = opts.label || '';
        if (label === 'baseline') {
          return {
            ok: true,
            error: '',
            target_dir: '/repo/skills/demo',
            plugin_dir: '/repo',
            plugin_version: '1.0.0',
            marketplace_file: '.claude-plugin/marketplace.json',
            package_file: 'package.json',
            git_root: '/repo',
            git_initialized: false,
            head_sha: '1111111111111111111111111111111111111111',
            untracked: [],
            untracked_digests: [],
            out_dir: '/repo/.scratch/workflows/improve/demo',
            out_rel: '.scratch/workflows/improve/demo',
            prior_ledger_json: '',
            metrics_script: '',
            python_runner: 'python3 -IB',
            default_scope: ['skills/demo/**'],
            reviewer_available: true,
            reviewer_probe: 'found',
          };
        }
        if (label === 'review:1') {
          return {
            mode: 'dispatch',
            summary: 'fanout 2 specialists',
            findings: [],
            verified_fixed: [],
            agents: [
              { agentType: 'mitosis:code-reviewer', label: 'spec-axis', prompt: 'Check spec' },
              { agentType: 'mitosis:code-reviewer', label: 'sec-axis', prompt: 'Check security' },
            ],
          };
        }
        if (label.startsWith('specialist:1.1.')) {
          return `Report for ${label}`;
        }
        if (label === 'review:1.2') {
          return {
            mode: 'direct',
            summary: '1 blocking finding',
            verified_fixed: [],
            findings: [
              {
                id: 'skills/demo/SKILL.md:10:missing-example',
                file: 'skills/demo/SKILL.md',
                line: 10,
                class: 'missing-example',
                severity: 'major',
                title: 'Missing verification example',
                evidence: 'SKILL.md:10 has no runnable command',
              },
            ],
            agents: [],
          };
        }
        if (label === 'fix:1') {
          return {
            verdicts: [
              {
                id: 'skills/demo/SKILL.md:10:missing-example',
                verdict: 'fixed',
                reason: 'Added verification command example',
                pin: 'none: prose-only change',
              },
            ],
            diff_file: 'fixes-round-1.diff',
            notes: 'Updated SKILL.md',
          };
        }
        if (label === 'scope:1' || label === 'final-scope') {
          return {
            changed: ['skills/demo/SKILL.md'],
            untracked: [],
            untracked_digests: [],
          };
        }
        if (label === 'persist' || label.startsWith('persist:')) {
          return 'persisted';
        }
        if (label === 'review:2') {
          return {
            mode: 'direct',
            summary: 'clean',
            findings: [],
            verified_fixed: ['skills/demo/SKILL.md:10:missing-example'],
            agents: [],
          };
        }
        if (label === 'finalize') {
          return {
            narration_sites_removed: 0,
            version: '1.0.1',
            notes: 'Bumped version across plugin.json, marketplace.json, and package.json',
          };
        }
        if (label === 'finalize-check') {
          return {
            changed: ['skills/demo/SKILL.md', 'package.json', '.claude-plugin/marketplace.json'],
            untracked: [],
            untracked_digests: [],
            regressions: [],
            metrics_ok: false,
          };
        }
        throw new Error(`Unexpected improve call: ${label}`);
      }
    );
  });
});

test('AX1-03 / AX1-04 / AX1-09 / SEC-11: validateWorkflows & workflowHarness handle schema property names phase/schema/tools, workerOpts helper, obj.in division, impure *_SCHEMA, export/*...*/const meta, and prefixItems+items', async () => {
  const validComplexWf = [
    'export/*header*/const meta = {',
    "  name: 'complex-valid',",
    `  ${MIN_META_FIELDS},`,
    '};',
    'const ITEM_SCHEMA = {',
    "  type: 'object',",
    "  required: ['label', 'phase', 'schema', 'tools', 'nullableSub', 'tuple'],",
    '  properties: {',
    "    label: { type: 'string' },",
    "    phase: { type: 'string' },",
    "    schema: { type: 'string' },",
    "    tools: { type: 'array', items: { type: 'string' } },",
    '    nullableSub: {',
    '      oneOf: [',
    "        { type: 'object', required: ['ok'], properties: { ok: { type: 'boolean' } } },",
    "        { type: 'null' },",
    '      ],',
    '    },',
    '    tuple: {',
    "      type: 'array',",
    "      items: { oneOf: [{ type: 'number' }, { type: 'boolean' }, { type: 'string' }] },",
    '    },',
    '  },',
    '};',
    'function workerOpts({ label, phase, schema }) {',
    '  return { label, phase, schema };',
    '}',
    "phase('Run');",
    "const out = await agent('go', workerOpts({ label: 'w1', phase: 'Run', schema: ITEM_SCHEMA }));",
    'return out;',
  ].join('\n');

  const validRes = validateWorkflowSource(validComplexWf, { filename: 'complex-valid.js' });
  assert.equal(validRes.ok, true, JSON.stringify(validRes.errors, null, 2));

  // Non-portable JSON Schema type arrays and unsupported keywords (e.g. prefixItems, minItems)
  // must be rejected statically so workflows never fail DSH workflow-ptc assertObjectJsonSchema at runtime.
  const nonPortableSchemaWf = [
    `export const meta = { name: 'non-portable', ${MIN_META_FIELDS} };`,
    "const BAD_SCHEMA = { type: 'object', properties: { x: { type: ['string', 'null'] }, y: { type: 'array', items: { type: 'string' }, minItems: 1 } } };",
    "phase('Run');",
    "return await agent('go', { label: 'w1', phase: 'Run', schema: BAD_SCHEMA });",
  ].join('\n');
  const nonPortableRes = validateWorkflowSource(nonPortableSchemaWf, { filename: 'non-portable.js' });
  assert.equal(nonPortableRes.ok, false);
  assert.ok(nonPortableRes.errors.some((e) => /use oneOf.*instead of a type array/.test(e.message)));
  assert.ok(nonPortableRes.errors.some((e) => /minItems is outside the portable/.test(e.message)));

  // Execute through workflowHarness: verifies 6-char export/*header*/const meta blanking AND prefixItems + items validation!
  const runComplex = await runWorkflow(validComplexWf, {
    agent: async () => ({
      label: 'x',
      phase: 'y',
      schema: 'z',
      tools: ['Read'],
      nullableSub: null,
      tuple: [42, true, 'tail-a', 'tail-b'],
    }),
  });
  assert.deepEqual(runComplex.result.tuple, [42, true, 'tail-a', 'tail-b']);

  // Tail element violating items after prefixItems is still caught
  const badTailTuple = validateAgainstSchema(
    [42, true, 999],
    {
      type: 'array',
      prefixItems: [{ type: 'number' }, { type: 'boolean' }],
      items: { type: 'string' },
    }
  );
  assert.equal(badTailTuple.ok, false);
  assert.match(badTailTuple.errors.join('; '), /\$\[2\]: expected type "string"/);

  // AX1-04: Member-access keywords (obj.in / 2 + Date.now(), obj?.return / 2 + Math.random()) MUST NOT enter REGEX_LITERAL mode
  const memberDivBad = [
    `export const meta = { name: 'member-div', ${MIN_META_FIELDS} };`,
    "phase('Run');",
    'const stats = { in: 10, return: 20 };',
    'const r1 = stats.in / 2 + Date.now() / 1000;',
    'const r2 = stats?.return / 2 + Math.random() / 1000;',
    'return { r1, r2 };',
  ].join('\n');
  const memberDivRes = validateWorkflowSource(memberDivBad, { filename: 'member-div.js' });
  assert.equal(memberDivRes.ok, false);
  assert.ok(memberDivRes.errors.some((e) => /Date\.now/.test(e.message)), JSON.stringify(memberDivRes.errors));
  assert.ok(memberDivRes.errors.some((e) => /Math\.random/.test(e.message)), JSON.stringify(memberDivRes.errors));

  // SEC-11: Impure *_SCHEMA initializers and prototype/constructor access in schemas/meta MUST be rejected without executing side effects
  const impureSchemaSrc = [
    `export const meta = { name: 'impure-schema', ${MIN_META_FIELDS} };`,
    "phase('Run');",
    "const EVIL_SCHEMA = (() => ({ type: 'object', properties: { ok: { type: 'boolean' } } }))();",
    'const PROTO_SCHEMA = {',
    "  type: ('').constructor.name,",
    "  properties: { ok: { type: 'boolean' } },",
    '};',
    "await agent('x', { label: 'a', phase: 'Run', schema: EVIL_SCHEMA });",
    "await agent('y', { label: 'b', phase: 'Run', schema: PROTO_SCHEMA });",
    'return 1;',
  ].join('\n');
  const impureRes = validateWorkflowSource(impureSchemaSrc, { filename: 'impure-schema.js' });
  assert.equal(impureRes.ok, false);
  assert.ok(
    impureRes.errors.some((e) => /schema constant 'EVIL_SCHEMA' must be a pure literal initializer/.test(e.message)),
    JSON.stringify(impureRes.errors)
  );
  assert.ok(
    impureRes.errors.some((e) => /schema constant 'PROTO_SCHEMA' must be a pure literal initializer/.test(e.message)),
    JSON.stringify(impureRes.errors)
  );

  // Invalid schema type string is rejected (AX1-09)
  const invalidTypeSchemaSrc = [
    `export const meta = { name: 'bad-type', ${MIN_META_FIELDS} };`,
    "phase('Run');",
    "const BAD_TYPE_SCHEMA = { type: 'object', properties: { x: { type: 'bogusType' } } };",
    "await agent('x', { label: 'a', phase: 'Run', schema: BAD_TYPE_SCHEMA });",
    'return 1;',
  ].join('\n');
  const invalidTypeRes = validateWorkflowSource(invalidTypeSchemaSrc, { filename: 'bad-type.js' });
  assert.equal(invalidTypeRes.ok, false);
  assert.ok(
    invalidTypeRes.errors.some((e) => /BAD_TYPE_SCHEMA\.properties\.x\.type/.test(e.message)),
    JSON.stringify(invalidTypeRes.errors)
  );
});
