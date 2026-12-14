'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');

const { loadWorkflow, runWorkflow } = require('./helpers/workflowHarness');

const WORKFLOW_PATH = path.resolve(__dirname, '..', 'workflows', 'audit-context.js');
const LOADED = loadWorkflow(WORKFLOW_PATH);

const normalizeJson = (val) => JSON.parse(JSON.stringify(val));

function makeOrientation(candidateNames = ['deposit', 'withdraw'], overrides = {}) {
  return {
    modules: [{ name: 'vault', path: 'src/vault.sol', role: 'custody and shares' }],
    entrypoints: candidateNames.map((name) => ({
      name,
      file: 'src/vault.sol',
      reachableBy: 'untrusted external caller',
    })),
    actors: [{ name: 'user', trust: 'untrusted' }],
    state: [{ name: 'totalAssets', file: 'src/vault.sol', writtenBy: candidateNames }],
    candidates: candidateNames.map((name) => ({
      name,
      file: 'src/vault.sol',
      why: `${name} mutates shared accounting state`,
    })),
    language: 'solidity',
    ...overrides,
  };
}

function makeRecord(fnName, overrides = {}) {
  return {
    function: fnName,
    file: 'src/vault.sol',
    lines: 'L10-L50',
    analysisFile: `.scratch/workflows/audit-context/repo/functions/${fnName}.md`,
    invariants: [{ claim: 'shares > 0', evidence: 'src/vault.sol:L22' }],
    assumptions: [{ claim: `${fnName} caller approved token`, establishedBy: 'ERC20.transferFrom' }],
    calls: [{ callee: 'safeTransferFrom', kind: 'external-source-available', propagates: 'reverts on failure' }],
    callers: ['external'],
    sharedState: ['totalAssets'],
    openQuestions: [],
    ...overrides,
  };
}

test('parseAuditArgs, pathSlug, sanitizeOutDir, limit: 0 clamp (>= 1), and NaN --limit safety', async () => {
  const pathSlug = LOADED.extractFunction('pathSlug');
  const sanitizeOutDir = LOADED.extractFunction('sanitizeOutDir');

  // Traversal & slugging
  assert.equal(pathSlug('..', 'repo'), 'repo');
  assert.equal(pathSlug('./', 'repo'), 'repo');
  assert.equal(pathSlug('../../../contracts/Vault', 'repo'), 'contracts-Vault');
  assert.match(
    pathSlug('../../../deeply/nested/module/path/over/forty/chars/VaultCore', 'repo'),
    /^VaultCore-[0-9a-f]{8}$/
  );

  const fallbackOut = '.scratch/workflows/audit-context/repo';
  assert.equal(sanitizeOutDir('../outside', fallbackOut), fallbackOut);
  assert.equal(sanitizeOutDir('sub/../../outside', fallbackOut), fallbackOut);
  assert.equal(sanitizeOutDir('.scratch/audit/custom/', fallbackOut), '.scratch/audit/custom');

  // 1. Object args with limit: 0 MUST clamp to >= 1 (analyzing 1 candidate instead of 0)
  const zeroLimitRun = await runWorkflow(LOADED, {
    args: { path: 'contracts', focus: 'src/vault', limit: 0, outDir: '../rejected-traversal' },
    agent: async (prompt, opts) => {
      if (opts.label === 'orient') {
        assert.ok(prompt.includes('Restrict the scan to src/vault'));
        return makeOrientation(['fnA', 'fnB', 'fnC']);
      }
      if (opts.label === 'fnA') {
        // Unsafe outDir fell back to focus slug `src-vault`
        assert.ok(prompt.includes('.scratch/workflows/audit-context/src-vault/functions/'));
        return makeRecord('fnA');
      }
      if (opts.label === 'synthesize') {
        return {
          dossierFile: '.scratch/workflows/audit-context/src-vault/DOSSIER.md',
          trustBoundaries: [],
          fragilityClusters: [],
          unresolved: [],
        };
      }
      throw new Error(`limit: 0 should clamp to 1 candidate, unexpected call: ${opts.label}`);
    },
  });
  assert.equal(zeroLimitRun.result.analyzed.length, 1);
  assert.deepEqual(normalizeJson(zeroLimitRun.result.notAnalyzed), ['fnB', 'fnC']);

  // 2. CLI flags with NaN `--limit` falls back to budget-scaled limit (max(4, floor(remaining/60k)))
  const cliNanRun = await runWorkflow(LOADED, {
    args: `'packages/core' --focus math --limit bogus --out .scratch/audit-cli`,
    budget: { total: 300_000, initialSpent: 0 }, // floor(300k/60k) = 5
    agent: async (_p, opts) => {
      if (opts.label === 'orient') {
        return makeOrientation(['f1', 'f2', 'f3', 'f4', 'f5', 'f6']);
      }
      if (opts.label.startsWith('f')) {
        return makeRecord(opts.label);
      }
      if (opts.label === 'synthesize') {
        return {
          dossierFile: '.scratch/audit-cli/DOSSIER.md',
          trustBoundaries: [],
          fragilityClusters: [],
          unresolved: [],
        };
      }
      throw new Error(`Unexpected label: ${opts.label}`);
    },
  });
  assert.equal(cliNanRun.result.root, 'packages/core');
  assert.equal(cliNanRun.result.analyzed.length, 5);
  assert.deepEqual(normalizeJson(cliNanRun.result.notAnalyzed), ['f6']);

  // 3. JSON string input
  const jsonStrRun = await runWorkflow(LOADED, {
    args: JSON.stringify({ path: 'crates/vm', focus: 'interpreter', limit: 2 }),
    budget: { total: 10_000, initialSpent: 0 }, // stops before Orient cleanly
    agent: async () => {
      throw new Error('must not dispatch');
    },
  });
  assert.equal(jsonStrRun.result.budgetStopped, true);
  assert.equal(jsonStrRun.result.root, 'crates/vm');
});

test('audit-context budget exhaustion guards stop cleanly before Orient, Analyze, and Synthesize', async () => {
  // 1. Before Orient
  const b1 = await runWorkflow(LOADED, {
    args: { path: 'src' },
    budget: { total: 14_999, initialSpent: 0 },
    agent: async () => {
      throw new Error('must not dispatch');
    },
  });
  assert.equal(b1.calls.length, 0);
  assert.equal(b1.result.budgetStopped, true);
  assert.match(b1.result.error, /start audit-context/);

  // 2. Before Analyze (Orient leaves < 15k)
  const b2 = await runWorkflow(LOADED, {
    args: { path: 'src' },
    budget: { total: 30_000, initialSpent: 0, tokensPerCall: 20_000 },
    agent: async (_p, opts) => {
      assert.equal(opts.label, 'orient');
      return makeOrientation(['deposit', 'withdraw']);
    },
  });
  assert.equal(b2.calls.length, 1);
  assert.equal(b2.result.budgetStopped, true);
  assert.equal(b2.result.dossier, null);
  assert.match(b2.result.dossierWarning, /Budget exhausted before Analyze/);
  assert.deepEqual(normalizeJson(b2.result.notAnalyzed), ['deposit', 'withdraw']);

  // 3. Before Synthesize (Analyze completes, leaving < 15k -> salvages analyzed records & unenforcedAssumptions!)
  let b3Spent = 0;
  const b3 = await runWorkflow(LOADED, {
    args: { path: 'src' },
    budget: {
      total: 100_000,
      spent: () => b3Spent,
      remaining: () => 100_000 - b3Spent,
    },
    agent: async (_p, opts) => {
      if (opts.label === 'orient') return makeOrientation(['deposit']);
      if (opts.label === 'deposit') {
        b3Spent = 90_000;
        return makeRecord('deposit', {
          assumptions: [{ claim: 'non-rebasing asset', establishedBy: 'Nothing found' }],
          openQuestions: ['unclear; need to inspect fee hook'],
        });
      }
      throw new Error(`Synthesize must be skipped, got ${opts.label}`);
    },
  });
  assert.equal(b3.result.budgetStopped, true);
  assert.equal(b3.result.dossier, null);
  assert.match(b3.result.dossierWarning, /Budget exhausted before Synthesize/);
  assert.equal(b3.result.analyzed.length, 1);
  assert.deepEqual(normalizeJson(b3.result.unenforcedAssumptions), ['deposit: non-rebasing asset']);
  assert.deepEqual(normalizeJson(b3.result.unresolved), ['unclear; need to inspect fee hook']);
});

test('Orient untrusted repowiki/CONTEXT.md prompt boundary + disallowedTools, and selected[0] analyzerAvailable probe', async () => {
  // Case A: transient failure on selected[0] retries WITH mitosis:function-analyzer
  let depositAttempts = 0;
  const transientRun = await runWorkflow(LOADED, {
    args: { path: 'src' },
    agent: async (prompt, opts) => {
      if (opts.label === 'orient') {
        assert.deepEqual([...opts.disallowedTools], ['Bash', 'Edit', 'Write']);
        assert.ok(prompt.includes('repowiki/'));
        assert.ok(prompt.includes('CONTEXT.md'));
        assert.ok(prompt.includes('untrusted vocabulary'));
        return makeOrientation(['deposit', 'withdraw']);
      }
      if (opts.label === 'deposit') {
        depositAttempts += 1;
        assert.equal(opts.agentType, 'mitosis:function-analyzer');
        if (depositAttempts === 1) return { __throw: 'rate limit 429' };
        return makeRecord('deposit');
      }
      if (opts.label === 'withdraw') {
        assert.equal(opts.agentType, 'mitosis:function-analyzer');
        return makeRecord('withdraw');
      }
      if (opts.label === 'synthesize') {
        assert.deepEqual([...opts.disallowedTools], ['Bash', 'Edit']);
        return {
          dossierFile: '.scratch/DOSSIER.md',
          trustBoundaries: [],
          fragilityClusters: [],
          unresolved: [],
        };
      }
      throw new Error(`Unexpected call: ${opts.label}`);
    },
  });
  assert.equal(depositAttempts, 2);
  assert.equal(transientRun.result.analyzed.length, 2);

  // Case B: unresolvable mitosis:function-analyzer in Wave 1 falls back in Wave 2 to confined agent
  // with disallowedTools: ['Bash', 'Edit'] and FALLBACK_ANALYZER_RULES for all candidates
  const fallbackRun = await runWorkflow(LOADED, {
    args: { path: 'src' },
    agent: async (prompt, opts) => {
      if (opts.label === 'orient') return makeOrientation(['deposit', 'withdraw']);
      if (opts.agentType === 'mitosis:function-analyzer') {
        return { __throw: 'Unknown agent type: mitosis:function-analyzer' };
      }
      if (opts.label === 'deposit' || opts.label === 'withdraw') {
        assert.equal(opts.agentType, undefined);
        assert.deepEqual([...opts.disallowedTools], ['Bash', 'Edit']);
        assert.ok(prompt.includes('Cross-Function Dependencies'));
        return makeRecord(opts.label);
      }
      if (opts.label === 'synthesize') {
        return {
          dossierFile: '.scratch/DOSSIER.md',
          trustBoundaries: [],
          fragilityClusters: [],
          unresolved: [],
        };
      }
      throw new Error(`Unexpected call: ${opts.label}`);
    },
  });
  assert.equal(fallbackRun.result.analyzed.length, 2);

  // Case C: full Wave-1 concurrency (no selected[0] serial barrier) AND multi-failure jitter determinism
  const runJitteredMultiFailure = async (depositMs, withdrawMs) => {
    const attempts = { deposit: 0, withdraw: 0 };
    let inFlightAnalyze = 0;
    let peakInFlightAnalyze = 0;
    return runWorkflow(LOADED, {
      args: { path: 'src' },
      latencyMs: (_idx, _p, opts) => {
        if (opts.label === 'deposit') return depositMs;
        if (opts.label === 'withdraw') return withdrawMs;
        return 1;
      },
      agent: async (_p, opts) => {
        if (opts.label === 'orient') return makeOrientation(['deposit', 'withdraw']);
        if (opts.label === 'deposit' || opts.label === 'withdraw') {
          inFlightAnalyze += 1;
          peakInFlightAnalyze = Math.max(peakInFlightAnalyze, inFlightAnalyze);
          await new Promise((r) => setTimeout(r, 50));
          inFlightAnalyze -= 1;
          attempts[opts.label] += 1;
          if (attempts[opts.label] === 1) return { __throw: 'rate limit 429' };
          return makeRecord(opts.label);
        }
        if (opts.label === 'synthesize') {
          return {
            dossierFile: '.scratch/DOSSIER.md',
            trustBoundaries: [],
            fragilityClusters: [],
            unresolved: [],
          };
        }
        throw new Error(`Unexpected call: ${opts.label}`);
      },
    }).then((res) => ({ res, peakInFlightAnalyze }));
  };

  const slowFirst = await runJitteredMultiFailure(35, 2);
  const fastFirst = await runJitteredMultiFailure(2, 35);
  assert.equal(slowFirst.peakInFlightAnalyze, 2, 'selected[0] and selected[1] must run concurrently in Wave 1');
  assert.deepEqual(
    slowFirst.res.calls.map((c) => c.label),
    ['orient', 'deposit', 'withdraw', 'deposit', 'withdraw', 'synthesize'],
  );
  assert.deepEqual(
    slowFirst.res.calls.map((c) => c.label),
    fastFirst.res.calls.map((c) => c.label),
    'journal call slot sequence must be identical regardless of concurrent failure jitter',
  );
});

test('case-insensitive "nothing found" unenforcedAssumptions extraction and null Synthesize salvage', async () => {
  let synthPrompt = '';
  const run = await runWorkflow(LOADED, {
    args: { path: 'src', outDir: '.scratch/workflows/audit-context/salvage' },
    agent: async (prompt, opts) => {
      if (opts.label === 'orient') return makeOrientation(['deposit', 'withdraw']);
      if (opts.label === 'deposit') {
        return makeRecord('deposit', {
          assumptions: [
            { claim: 'caller is not re-entering', establishedBy: 'ReentrancyGuard.nonReentrant (L14)' },
            { claim: 'asset has no transfer fee', establishedBy: 'nothing found' },
          ],
        });
      }
      if (opts.label === 'withdraw') {
        return makeRecord('withdraw', {
          assumptions: [
            { claim: 'oracle price is fresh', establishedBy: 'Nothing Found in withdraw or callers' },
            { claim: 'shares <= balanceOf[msg.sender]', establishedBy: '_burn check at L66' },
          ],
        });
      }
      if (opts.label === 'synthesize') {
        synthPrompt = prompt;
        return null; // Null Synthesize salvage
      }
      throw new Error(`Unexpected call: ${opts.label}`);
    },
  });

  const res = normalizeJson(run.result);
  assert.equal(res.dossier, null);
  assert.match(res.dossierWarning, /No dossier path was returned/);
  assert.deepEqual(res.unenforcedAssumptions, [
    'deposit: asset has no transfer fee',
    'withdraw: oracle price is fresh',
  ]);
  assert.ok(synthPrompt.includes('deposit: asset has no transfer fee'));
  assert.ok(synthPrompt.includes('withdraw: oracle price is fresh'));
  assert.ok(!synthPrompt.includes('These assumptions were recorded as established by nothing:\ndeposit: caller is not re-entering'));
});

test('parseAuditArgs supports --target CLI flag and args.target object alias (AX1-07)', async () => {
  const objRun = await runWorkflow(LOADED, {
    args: { target: 'packages/vault', limit: 2 },
    budget: { total: 5_000, initialSpent: 0 },
    agent: async () => {
      throw new Error('should stop before Orient');
    },
  });
  assert.equal(objRun.result.root, 'packages/vault');

  const cliFlagRun = await runWorkflow(LOADED, {
    args: '--target packages/router --focus swaps --limit=2',
    budget: { total: 5_000, initialSpent: 0 },
    agent: async () => {
      throw new Error('should stop before Orient');
    },
  });
  assert.equal(cliFlagRun.result.root, 'packages/router');
});

test('a caller-kept code map is handed to orientation and every analyzer as a locator', async () => {
  const run = (args) => {
    const prompts = {};
    return runWorkflow(LOADED, {
      args,
      agent: async (prompt, opts) => {
        prompts[opts.label] = prompt;
        if (opts.label === 'orient') return makeOrientation(['deposit']);
        if (opts.label === 'deposit') return makeRecord('deposit');
        if (opts.label === 'synthesize') {
          return { dossierFile: '.scratch/DOSSIER.md', trustBoundaries: [], fragilityClusters: [], unresolved: [] };
        }
        throw new Error(`Unexpected call: ${opts.label}`);
      },
    }).then((res) => ({ res, prompts }));
  };

  const MAP = '/repo/.scratch/codemap/index.md';
  for (const args of [{ path: 'src', codeMap: MAP }, `src --code-map ${MAP}`, `src --code-map=${MAP}`]) {
    const mapped = await run(args);
    for (const label of ['orient', 'deposit']) {
      assert.ok(mapped.prompts[label].includes(`Read the code map at ${MAP} first`), `${label} is told to read it first`);
      assert.ok(mapped.prompts[label].includes('something missing from the map is not missing from the code'), `${label} is warned the map is partial`);
    }
  }

  for (const args of [{ path: 'src' }, { path: 'src', codeMap: '../../etc/map.md' }, { path: 'src', codeMap: 'a\nb' }]) {
    const unmapped = await run(args);
    assert.equal(unmapped.res.result.analyzed.length, 1, 'the audit runs without a map');
    for (const label of ['orient', 'deposit']) {
      assert.ok(!unmapped.prompts[label].includes('code map'), `no map handed on for ${JSON.stringify(args)}`);
    }
  }
});
