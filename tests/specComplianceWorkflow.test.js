'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');

const { loadWorkflow, runWorkflow } = require('./helpers/workflowHarness');

const WORKFLOW_PATH = path.resolve(__dirname, '..', 'workflows', 'spec-compliance.js');
const LOADED = loadWorkflow(WORKFLOW_PATH);

const normalizeJson = (val) => JSON.parse(JSON.stringify(val));

function makeReq(id, overrides = {}) {
  return {
    id,
    quote: `System MUST satisfy ${id}.`,
    location: '§1',
    kind: 'invariant',
    force: 'mandatory',
    checkable: `${id} holds in code`,
    ...overrides,
  };
}

function makeAlignment(requirementId, verdict = 'implemented', overrides = {}) {
  return {
    requirementId,
    analysisFile: `.scratch/workflows/spec-compliance/repo/requirements/${requirementId}.md`,
    verdict,
    confidence: 'high',
    evidence: [{ file: 'src/pool.js', lines: 'L10-L20', quote: 'require(ok)' }],
    searched: [{ where: 'src/pool.js', result: '1 hit' }],
    reasoning: `Evaluated ${requirementId} as ${verdict}`,
    ...overrides,
  };
}

test('parseSpecArgs, pathSlug, and sanitizeOutDir handle CLI flags, JSON strings, NaN limits, and traversal', async () => {
  const tokenizeCli = LOADED.extractFunction('tokenizeCli');
  const parseSpecArgs = (raw) => {
    // Run via workflow or evaluate both tokenizeCli + parseSpecArgs together
    void tokenizeCli;
    return raw;
  };
  void parseSpecArgs;

  const pathSlug = LOADED.extractFunction('pathSlug');
  const sanitizeOutDir = LOADED.extractFunction('sanitizeOutDir');

  // pathSlug traversal resistance and length hashing
  assert.equal(pathSlug('..', 'repo'), 'repo');
  assert.equal(pathSlug('./', 'repo'), 'repo');
  assert.equal(pathSlug('../../../etc/passwd', 'repo'), 'etc-passwd');
  assert.match(pathSlug('../../../very/deep/directory/chain/exceeding/forty/characters/passwd', 'repo'), /^passwd-[0-9a-f]{8}$/);
  const longSlug = pathSlug('packages/extremely-long-package-directory-name-over-forty-chars', 'repo');
  assert.match(longSlug, /^[A-Za-z0-9_-]+-[0-9a-f]{8}$/);
  assert.ok(!longSlug.includes('..') && !longSlug.includes('/'));

  // sanitizeOutDir traversal resistance
  const fallbackOut = '.scratch/workflows/spec-compliance/repo';
  assert.equal(sanitizeOutDir('../escape', fallbackOut), fallbackOut);
  assert.equal(sanitizeOutDir('a/../../escape', fallbackOut), fallbackOut);
  assert.equal(sanitizeOutDir('   ', fallbackOut), fallbackOut);
  assert.equal(sanitizeOutDir('.scratch/custom/out/', fallbackOut), '.scratch/custom/out');

  // End-to-end CLI string, JSON string, object args, and NaN --limit safety via runWorkflow
  const cliRun = await runWorkflow(LOADED, {
    args: `'src/my pool' --spec docs/whitepaper.md --limit not-a-number --out ../unsafe/escape`,
    budget: { total: 210_000, initialSpent: 0 }, // budgeted = max(4, floor(210k/70k)) = 4 when limit is NaN
    agent: async (prompt, opts) => {
      if (opts.label === 'discover') {
        assert.ok(prompt.includes('src/my pool'));
        assert.ok(prompt.includes('docs/whitepaper.md'));
        return {
          documents: [{ path: 'docs/whitepaper.md', describes: 'Pool math', kind: 'whitepaper' }],
          codePaths: ['src/my pool'],
        };
      }
      if (opts.label === 'docs/whitepaper.md') {
        return {
          requirements: [makeReq('R1'), makeReq('R2'), makeReq('R3'), makeReq('R4'), makeReq('R5')],
        };
      }
      if (opts.label === 'undocumented-behavior') {
        return { behaviors: [] };
      }
      if (opts.label.startsWith('R')) {
        // Verify unsafe `--out ../unsafe/escape` fell back to defaultOutDir `.scratch/workflows/spec-compliance/my-pool`
        assert.ok(prompt.includes('.scratch/workflows/spec-compliance/src-my-pool/requirements/'));
        return makeAlignment(opts.label, 'implemented');
      }
      if (opts.label === 'report') {
        return {
          reportFile: '.scratch/workflows/spec-compliance/src-my-pool/REPORT.md',
          divergences: [],
          documentProblems: [],
        };
      }
      throw new Error(`Unexpected label: ${opts.label}`);
    },
  });

  // NaN --limit fell back to budget-derived limit = 4 (R1..R4 checked, R5 deferred)
  assert.equal(cliRun.result.root, 'src/my pool');
  assert.equal(cliRun.result.requirementsExtracted, 5);
  assert.equal(cliRun.result.requirementsChecked, 4);
  assert.deepEqual(normalizeJson(cliRun.result.notChecked), ['R5']);

  // JSON string input
  const jsonRun = await runWorkflow(LOADED, {
    args: JSON.stringify({ path: 'contracts', spec: 'SPEC.md', limit: 1, outDir: '.scratch/spec-json' }),
    budget: { total: 10_000, initialSpent: 0 }, // stops before Extract cleanly, proving parsed root
    agent: async () => {
      throw new Error('should not dispatch');
    },
  });
  assert.equal(jsonRun.result.budgetStopped, true);
  assert.equal(jsonRun.result.root, 'contracts');
});

test('spec-compliance budget exhaustion guards return clean partial results at all 5 boundaries', async () => {
  // 1. Before Extract (< 15k remaining)
  const b1 = await runWorkflow(LOADED, {
    args: { path: 'src' },
    budget: { total: 20_000, initialSpent: 10_000 },
    agent: async () => {
      throw new Error('must not dispatch');
    },
  });
  assert.equal(b1.calls.length, 0);
  assert.equal(b1.result.budgetStopped, true);
  assert.match(b1.result.error, /start spec-compliance/);

  // 2. Before requirement extraction (Discovery spends tokens leaving < 15k)
  const b2 = await runWorkflow(LOADED, {
    args: { path: 'src' },
    budget: { total: 30_000, initialSpent: 0, tokensPerCall: 20_000 },
    agent: async (_p, opts) => {
      assert.equal(opts.label, 'discover');
      return {
        documents: [
          { path: 'docs/spec.md', describes: 'Core', kind: 'design-doc' },
          { path: 'docs/legacy.docx', describes: 'Old binary', unreadable: 'binary docx' },
        ],
        codePaths: ['src'],
      };
    },
  });
  assert.equal(b2.calls.length, 1);
  assert.equal(b2.result.budgetStopped, true);
  assert.deepEqual(normalizeJson(b2.result.documents), ['docs/spec.md']);
  assert.deepEqual(normalizeJson(b2.result.unreadableDocuments), [{ path: 'docs/legacy.docx', why: 'binary docx' }]);

  // 3. Before Align (discover + doc extraction leave < 15k)
  const b3 = await runWorkflow(LOADED, {
    args: { path: 'src' },
    budget: { total: 50_000, initialSpent: 0, tokensPerCall: 20_000 },
    agent: async (_p, opts) => {
      if (opts.label === 'discover') {
        return { documents: [{ path: 'docs/spec.md', describes: 'Core' }], codePaths: ['src'] };
      }
      if (opts.label === 'docs/spec.md') {
        return { requirements: [makeReq('REQ-01'), makeReq('REQ-02')] };
      }
      throw new Error(`Unexpected call: ${opts.label}`);
    },
  });
  assert.equal(b3.result.budgetStopped, true);
  assert.equal(b3.result.report, null);
  assert.equal(b3.result.requirementsExtracted, 2);
  assert.equal(b3.result.requirementsChecked, 0);
  assert.deepEqual(normalizeJson(b3.result.notChecked), ['REQ-01', 'REQ-02']);

  // 4. Before Verify (remaining < 15k before Verify AND stays < 15k before Report -> unverified + budgetStopped)
  let b4Spent = 0;
  const b4 = await runWorkflow(LOADED, {
    args: { path: 'src' },
    budget: {
      total: 100_000,
      spent: () => b4Spent,
      remaining: () => 100_000 - b4Spent,
    },
    agent: async (_p, opts) => {
      if (opts.label === 'discover') {
        return { documents: [{ path: 'docs/spec.md', describes: 'Core' }], codePaths: ['src'] };
      }
      if (opts.label === 'docs/spec.md') {
        return { requirements: [makeReq('REQ-01')] };
      }
      if (opts.label === 'REQ-01') {
        return makeAlignment('REQ-01', 'absent');
      }
      if (opts.label === 'undocumented-behavior') {
        b4Spent = 90_000; // Leaves 10,000 (< 15,000) right before Verify!
        return { behaviors: [] };
      }
      throw new Error(`Verify/Report must be skipped when budget < 15k, got ${opts.label}`);
    },
  });
  assert.equal(b4.result.budgetStopped, true);
  assert.deepEqual(normalizeJson(b4.result.unverified), ['REQ-01']);
  assert.equal(b4.result.divergences.length, 1);
  assert.equal(b4.result.divergences[0].requirementId, 'REQ-01');

  // 5. Before Report (Verify runs cleanly, then budget drops < 15k before Report)
  let b5Spent = 0;
  const b5 = await runWorkflow(LOADED, {
    args: { path: 'src' },
    budget: {
      total: 100_000,
      spent: () => b5Spent,
      remaining: () => 100_000 - b5Spent,
    },
    agent: async (_p, opts) => {
      if (opts.label === 'discover') {
        return { documents: [{ path: 'docs/spec.md', describes: 'Core' }], codePaths: ['src'] };
      }
      if (opts.label === 'docs/spec.md') {
        return { requirements: [makeReq('REQ-01')] };
      }
      if (opts.label === 'REQ-01') {
        return makeAlignment('REQ-01', 'contradicted');
      }
      if (opts.label === 'undocumented-behavior') {
        return { behaviors: [] };
      }
      if (opts.label === 'refute:REQ-01') {
        b5Spent = 92_000; // Leaves 8,000 (< 15,000) before Report
        return { refuted: false, reasoning: 'Confirmed bug', citing: '' };
      }
      throw new Error(`Report must not run, got ${opts.label}`);
    },
  });
  assert.equal(b5.result.budgetStopped, true);
  assert.equal(b5.result.report, null);
  assert.match(b5.result.reportWarning, /Budget exhausted before Report/);
  assert.equal(b5.result.unverified.length, 0);
  assert.equal(b5.result.divergences[0].verdict, 'contradicted');
});

test('selected[0] deterministic checkerAvailable probe: transient retry keeps agentType, unresolvable falls back with disallowedTools', async () => {
  // Case A: selected[0] fails transiently (timeout) -> retries WITH mitosis:spec-checker,
  // and selected[1] ALSO uses mitosis:spec-checker!
  let req1Attempts = 0;
  const transientRun = await runWorkflow(LOADED, {
    args: { path: 'src' },
    agent: async (_p, opts) => {
      if (opts.label === 'discover') {
        return { documents: [{ path: 'docs/spec.md', describes: 'Core' }], codePaths: ['src'] };
      }
      if (opts.label === 'docs/spec.md') {
        return { requirements: [makeReq('REQ-01'), makeReq('REQ-02')] };
      }
      if (opts.label === 'REQ-01') {
        req1Attempts += 1;
        assert.equal(opts.agentType, 'mitosis:spec-checker');
        if (req1Attempts === 1) return { __throw: '503 upstream network timeout' };
        return makeAlignment('REQ-01', 'implemented');
      }
      if (opts.label === 'REQ-02') {
        assert.equal(opts.agentType, 'mitosis:spec-checker');
        return makeAlignment('REQ-02', 'implemented');
      }
      if (opts.label === 'undocumented-behavior') return { behaviors: [] };
      if (opts.label === 'report') {
        return { reportFile: '.scratch/REPORT.md', divergences: [], documentProblems: [] };
      }
      throw new Error(`Unexpected call: ${opts.label}`);
    },
  });
  assert.equal(req1Attempts, 2);
  assert.deepEqual(normalizeJson(transientRun.result.holds), ['REQ-01', 'REQ-02']);

  // Case B: Wave 1 throws unresolvable `Agent type ... not found` -> Wave 2 falls back with
  // disallowedTools: ['Bash', 'Edit'] and inlined FALLBACK_RULES for ALL selected requirements!
  const fallbackRun = await runWorkflow(LOADED, {
    args: { path: 'src' },
    agent: async (prompt, opts) => {
      if (opts.label === 'discover') {
        return { documents: [{ path: 'docs/spec.md', describes: 'Core' }], codePaths: ['src'] };
      }
      if (opts.label === 'docs/spec.md') {
        return { requirements: [makeReq('REQ-01'), makeReq('REQ-02')] };
      }
      if (opts.agentType === 'mitosis:spec-checker') {
        return { __throw: 'Agent type "mitosis:spec-checker" not found' };
      }
      if (opts.label === 'REQ-01' || opts.label === 'REQ-02') {
        assert.equal(opts.agentType, undefined);
        assert.deepEqual([...opts.disallowedTools], ['Bash', 'Edit']);
        assert.ok(prompt.includes('Write the analysis ONLY to the single assigned file path'));
        return makeAlignment(opts.label, 'implemented');
      }
      if (opts.label === 'undocumented-behavior') return { behaviors: [] };
      if (opts.label === 'report') {
        return { reportFile: '.scratch/REPORT.md', divergences: [], documentProblems: [] };
      }
      throw new Error(`Unexpected call: ${opts.label}`);
    },
  });
  assert.deepEqual(normalizeJson(fallbackRun.result.holds), ['REQ-01', 'REQ-02']);

  // Case C: Wave-1 concurrent dispatch (REQ-01, REQ-02, undocumented-behavior all start together)
  // AND multi-failure jittered latency produces identical journal call sequence
  const runJitteredAlign = async (req1Ms, req2Ms) => {
    const attempts = { 'REQ-01': 0, 'REQ-02': 0 };
    let inFlightAlign = 0;
    let peakInFlightAlign = 0;
    return runWorkflow(LOADED, {
      args: { path: 'src' },
      latencyMs: (_idx, _p, opts) => {
        if (opts.label === 'REQ-01') return req1Ms;
        if (opts.label === 'REQ-02') return req2Ms;
        if (opts.label === 'undocumented-behavior') return 10;
        return 1;
      },
      agent: async (_p, opts) => {
        if (opts.label === 'discover') {
          return { documents: [{ path: 'docs/spec.md', describes: 'Core' }], codePaths: ['src'] };
        }
        if (opts.label === 'docs/spec.md') {
          return { requirements: [makeReq('REQ-01'), makeReq('REQ-02')] };
        }
        if (opts.label === 'REQ-01' || opts.label === 'REQ-02' || opts.label === 'undocumented-behavior') {
          inFlightAlign += 1;
          peakInFlightAlign = Math.max(peakInFlightAlign, inFlightAlign);
          await new Promise((r) => setTimeout(r, 50));
          inFlightAlign -= 1;
          if (opts.label === 'undocumented-behavior') return { behaviors: [] };
          attempts[opts.label] += 1;
          if (attempts[opts.label] === 1) return { __throw: '503 upstream network timeout' };
          return makeAlignment(opts.label, 'implemented');
        }
        if (opts.label === 'report') {
          return { reportFile: '.scratch/REPORT.md', divergences: [], documentProblems: [] };
        }
        throw new Error(`Unexpected call: ${opts.label}`);
      },
    }).then((res) => ({ res, peakInFlightAlign }));
  };

  const alignSlowFirst = await runJitteredAlign(35, 2);
  const alignFastFirst = await runJitteredAlign(2, 35);
  assert.equal(alignSlowFirst.peakInFlightAlign, 3, 'undocumented-behavior + REQ-01 + REQ-02 must all run concurrently in Wave 1');
  assert.deepEqual(
    alignSlowFirst.res.calls.map((c) => c.label),
    ['discover', 'docs/spec.md', 'undocumented-behavior', 'REQ-01', 'REQ-02', 'REQ-01', 'REQ-02', 'report'],
  );
  assert.deepEqual(
    alignSlowFirst.res.calls.map((c) => c.label),
    alignFastFirst.res.calls.map((c) => c.label),
    'journal call slot sequence must be identical regardless of concurrent failure jitter',
  );
});

test('a caller-kept code map is handed to every Align agent as a locator', async () => {
  const run = (args) => {
    const prompts = {};
    return runWorkflow(LOADED, {
      args,
      agent: async (prompt, opts) => {
        prompts[opts.label] = prompt;
        if (opts.label === 'discover') {
          return { documents: [{ path: 'docs/spec.md', describes: 'Core' }], codePaths: ['src'] };
        }
        if (opts.label === 'docs/spec.md') return { requirements: [makeReq('REQ-01')] };
        if (opts.label === 'REQ-01') return makeAlignment('REQ-01', 'implemented');
        if (opts.label === 'undocumented-behavior') return { behaviors: [] };
        if (opts.label === 'report') return { reportFile: '.scratch/REPORT.md', divergences: [], documentProblems: [] };
        throw new Error(`Unexpected call: ${opts.label}`);
      },
    }).then((res) => ({ res, prompts }));
  };

  const MAP = '/repo/.scratch/codemap/index.md';
  for (const args of [{ path: 'src', codeMap: MAP }, `src --code-map ${MAP}`, `src --code-map=${MAP}`]) {
    const mapped = await run(args);
    for (const label of ['REQ-01', 'undocumented-behavior']) {
      assert.ok(mapped.prompts[label].includes(`Read the code map at ${MAP} first`), `${label} is told to read it first`);
      assert.ok(mapped.prompts[label].includes('something missing from the map is not missing from the code'), `${label} is warned the map is partial`);
    }
  }

  for (const args of [{ path: 'src' }, { path: 'src', codeMap: '../../etc/map.md' }, { path: 'src', codeMap: 'a\nb' }]) {
    const unmapped = await run(args);
    assert.equal(unmapped.res.result.requirementsChecked, 1, 'the audit runs without a map');
    assert.ok(!unmapped.prompts['REQ-01'].includes('code map'), `no map handed on for ${JSON.stringify(args)}`);
  }
});

test('grounded citing refutation gate, cross-doc REQ ID dedup, undocumented salvage, and null Report salvage', async () => {
  // 5 requirements across 2 docs with colliding IDs:
  // Doc A: REQ-01 (absent -> grounded refutation drops it), REQ-02 (absent -> placeholder 'N/A' refutation stays survived!)
  // Doc B: REQ-01 -> deduped to REQ-01-2 (contradicted -> revisedVerdict='partial' stays survived with effectiveVerdict='partial'),
  //        REQ-02 -> deduped to REQ-02-2 (partial -> revisedVerdict='implemented' moves to holds!),
  //        REQ-03 (absent -> both refuters throw -> 0 refutations -> unverified!)
  let refute2Lens = 0;
  let refute1_2Lens = 0;
  let refute2_2Lens = 0;
  let reportPrompt = '';

  const run = await runWorkflow(LOADED, {
    args: { path: 'src', outDir: '.scratch/workflows/spec-compliance/full' },
    agent: async (prompt, opts) => {
      if (opts.label === 'discover') {
        return {
          documents: [
            { path: 'docs/a.md', describes: 'Spec A' },
            { path: 'docs/b.md', describes: 'Spec B' },
          ],
          codePaths: ['src'],
        };
      }
      if (opts.label === 'docs/a.md') {
        return { requirements: [makeReq('REQ-01'), makeReq('REQ-02')] };
      }
      if (opts.label === 'docs/b.md') {
        return { requirements: [makeReq('REQ-01'), makeReq('REQ-02'), makeReq('REQ-03')] };
      }
      if (opts.label === 'undocumented-behavior') {
        // Test undocumented-behavior failure salvage -> workflow continues with undocumentedBehavior: []
        return { __throw: 'sweep worker crashed' };
      }
      if (opts.label === 'REQ-01') return makeAlignment('REQ-01', 'absent');
      if (opts.label === 'REQ-02') return makeAlignment('REQ-02', 'absent');
      if (opts.label === 'REQ-01-2') return makeAlignment('REQ-01-2', 'contradicted');
      if (opts.label === 'REQ-02-2') return makeAlignment('REQ-02-2', 'partial');
      if (opts.label === 'REQ-03') return makeAlignment('REQ-03', 'absent');

      if (opts.label === 'refute:REQ-01') {
        // Grounded citation -> vetoes REQ-01 into dropped/refuted!
        return {
          refuted: true,
          reasoning: 'Modifier onlyOwner enforces this in BasePool.sol',
          citing: 'src/BasePool.sol:L42',
        };
      }
      if (opts.label === 'refute:REQ-02') {
        refute2Lens += 1;
        // Ungrounded refutations: lens 1 uses 'N/A', lens 2 uses '' -> MUST stay in survived!
        return {
          refuted: true,
          reasoning: 'Probably fine',
          citing: refute2Lens === 1 ? 'N/A' : 'none',
        };
      }
      if (opts.label === 'refute:REQ-01-2') {
        refute1_2Lens += 1;
        if (refute1_2Lens === 1) {
          return {
            refuted: true,
            reasoning: 'Holds on normal swaps, fails on flash swaps',
            citing: 'src/Pool.sol:L88',
            revisedVerdict: 'partial',
            correction: 'Only flash swap path skips fee check',
          };
        }
        return { refuted: false, reasoning: 'Real gap', citing: '' };
      }
      if (opts.label === 'refute:REQ-02-2') {
        refute2_2Lens += 1;
        if (refute2_2Lens === 1) {
          return {
            refuted: false,
            reasoning: 'Actually fully implemented in Router wrapper',
            citing: 'src/Router.sol:L19',
            revisedVerdict: 'implemented',
          };
        }
        return { refuted: false, reasoning: 'Agreed', citing: '' };
      }
      if (opts.label === 'refute:REQ-03') {
        // Both verification lenses fail -> 0 refutations -> marked unverified!
        return { __throw: 'verifier crashed' };
      }
      if (opts.label === 'report') {
        reportPrompt = prompt;
        // Test null Report salvage: return null so workflow salvages structured divergences + reportWarning
        return null;
      }
      throw new Error(`Unexpected call: ${opts.label}`);
    },
  });

  const res = normalizeJson(run.result);
  assert.equal(res.report, null);
  assert.match(res.reportWarning, /No report path was returned/);
  assert.deepEqual(res.undocumentedBehavior, []);

  // REQ-01 (grounded refuted) and REQ-02-2 (grounded revisedVerdict='implemented') -> in refuted / Considered and Dropped!
  assert.deepEqual(
    res.refuted.map((r) => r.requirementId),
    ['REQ-01', 'REQ-02-2']
  );
  assert.equal(res.refuted[0].whyRefuted[0].citing, 'src/BasePool.sol:L42');
  assert.equal(res.refuted[1].whyRefuted[0].citing, 'src/Router.sol:L19');
  assert.deepEqual(res.holds, []);
  assert.ok(reportPrompt.includes('Reclassified partial -> implemented: Actually fully implemented in Router wrapper (citing: src/Router.sol:L19)'));

  // REQ-03 had 0 completed refutation votes -> in unverified AND survived
  assert.deepEqual(res.unverified, ['REQ-03']);

  // Survived divergences: REQ-02 (ungrounded 'N/A'/'none' ignored), REQ-01-2 (effectiveVerdict adjusted to 'partial'), REQ-03
  assert.deepEqual(
    res.divergences.map((d) => ({ id: d.requirementId, verdict: d.verdict })),
    [
      { id: 'REQ-02', verdict: 'absent' },
      { id: 'REQ-01-2', verdict: 'partial' },
      { id: 'REQ-03', verdict: 'absent' },
    ]
  );
  assert.ok(
    res.divergences[1].notes.some((n) => n.includes('Only flash swap path skips fee check')),
    'preserved correction note on reclassified REQ-01-2'
  );
  assert.ok(reportPrompt.includes('REQ-01-2'), 'cross-doc deduped ID REQ-01-2 passed to Report');
});

test('AX1-05 / AX1-07 / AXIS3-04: ungrounded revisedVerdict implemented is rejected, DEFAULT_LIMIT=10, --target/args.target parsed, and documentProblem salvaged', async () => {
  // 1. Unbudgeted DEFAULT_LIMIT = 10 (extract 12 -> 10 checked, 2 deferred) + --target CLI flag
  const reqs12 = Array.from({ length: 12 }, (_, idx) => makeReq(`REQ-${idx + 1}`));
  const defaultLimitRun = await runWorkflow(LOADED, {
    args: '--target packages/amm --spec docs/spec.md',
    agent: async (_prompt, opts) => {
      if (opts.label === 'discover') {
        return {
          documents: [{ path: 'docs/spec.md', describes: 'AMM spec' }],
          codePaths: ['packages/amm'],
        };
      }
      if (opts.label === 'docs/spec.md') return { requirements: reqs12 };
      if (opts.label === 'undocumented-behavior') return { behaviors: [] };
      if (opts.label.startsWith('REQ-')) return makeAlignment(opts.label, 'implemented');
      if (opts.label === 'report') {
        return {
          reportFile: '.scratch/workflows/spec-compliance/amm/REPORT.md',
          divergences: [],
          documentProblems: [],
        };
      }
      throw new Error(`Unexpected label: ${opts.label}`);
    },
  });
  assert.equal(defaultLimitRun.result.root, 'packages/amm');
  assert.equal(defaultLimitRun.result.requirementsExtracted, 12);
  assert.equal(defaultLimitRun.result.requirementsChecked, 10);
  assert.deepEqual(normalizeJson(defaultLimitRun.result.notChecked), ['REQ-11', 'REQ-12']);

  // 2. Ungrounded revisedVerdict: 'implemented' (empty citing or 'N/A') is rejected and stays in divergences,
  //    args.target object alias sets root, and alignment.documentProblem survives into Report prompt & null salvage
  let capturedReportPrompt = '';
  let ungroundedVoteIdx = 0;
  const ungroundedRun = await runWorkflow(LOADED, {
    args: { target: 'contracts/pool' },
    agent: async (prompt, opts) => {
      if (opts.label === 'discover') {
        return {
          documents: [{ path: 'SPEC.md', describes: 'Pool spec' }],
          codePaths: ['contracts/pool'],
        };
      }
      if (opts.label === 'SPEC.md') {
        return { requirements: [makeReq('R-HOLD'), makeReq('R-UNGROUNDED'), makeReq('R-DROPPED')] };
      }
      if (opts.label === 'undocumented-behavior') return { behaviors: [] };
      if (opts.label === 'R-HOLD') {
        return makeAlignment('R-HOLD', 'implemented', {
          documentProblem: 'Section 2.1 contradicts Section 4.3 on rounding',
        });
      }
      if (opts.label === 'R-UNGROUNDED') {
        return makeAlignment('R-UNGROUNDED', 'absent');
      }
      if (opts.label === 'R-DROPPED') {
        return makeAlignment('R-DROPPED', 'partial', {
          documentProblem: 'Ambiguous fee denominator in table',
        });
      }
      if (opts.label === 'refute:R-UNGROUNDED') {
        ungroundedVoteIdx += 1;
        return {
          refuted: false,
          reasoning: 'Looks fine to me',
          citing: ungroundedVoteIdx === 1 ? '' : 'N/A',
          revisedVerdict: 'implemented',
        };
      }
      if (opts.label === 'refute:R-DROPPED') {
        return {
          refuted: true,
          reasoning: 'Checked in FeeMath.sol',
          citing: 'contracts/pool/FeeMath.sol:L31',
        };
      }
      if (opts.label === 'report') {
        capturedReportPrompt = prompt;
        return null;
      }
      throw new Error(`Unexpected label: ${opts.label}`);
    },
  });

  const ugRes = normalizeJson(ungroundedRun.result);
  assert.equal(ugRes.root, 'contracts/pool');
  assert.deepEqual(ugRes.holds, ['R-HOLD']);
  assert.deepEqual(
    ugRes.divergences.map((d) => ({ id: d.requirementId, verdict: d.verdict })),
    [{ id: 'R-UNGROUNDED', verdict: 'absent' }]
  );
  assert.deepEqual(
    ugRes.refuted.map((r) => r.requirementId),
    ['R-DROPPED']
  );
  assert.deepEqual(ugRes.documentProblems, [
    'Section 2.1 contradicts Section 4.3 on rounding',
    'Ambiguous fee denominator in table',
  ]);
  assert.ok(capturedReportPrompt.includes('Section 2.1 contradicts Section 4.3 on rounding'));
  assert.ok(capturedReportPrompt.includes('Ambiguous fee denominator in table'));
  assert.ok(
    ungroundedRun.logs.some((l) => l.includes('R-UNGROUNDED (ignored ungrounded revisedVerdict=implemented')),
    `expected ungrounded revisedVerdict log, got ${JSON.stringify(ungroundedRun.logs)}`
  );
});
