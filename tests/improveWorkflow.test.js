// SPDX-License-Identifier: CC-BY-SA-4.0
// Adapted from Trail of Bits' code-improver plugin (`tests/improve.test.js`, v1.0.3 @
// 149d7b21f4067765b82e67029730b42d228ef4b4, by Paweł Płatek —
// https://github.com/trailofbits/skills/tree/149d7b21f4067765b82e67029730b42d228ef4b4/plugins/code-improver).
// Mitosis adaptations: ported to `node:test` and `tests/helpers/workflowHarness.js`, covering
// `mitosis:fixer` dispatch, `allowGitInit` baseline secret exclusion, `args.decision`
// continuation across structural rejections and oscillation escalations, trusted
// `RESOLVE_METRICS` scoping, shell-injection-proof `shSingleQuote` scope guards,
// read-only specialist trampoline hardening, and two-way non-vacuous mutations.

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const { loadWorkflow, runWorkflow, runTwoWayMutations } = require('./helpers/workflowHarness');

const WORKFLOW_PATH = path.resolve(__dirname, '..', 'workflows', 'improve.js');
const BASE_SOURCE = fs.readFileSync(WORKFLOW_PATH, 'utf8');

const AGENT_REVIEWER = { kind: 'agent', name: 'mitosis:code-reviewer' };
const SKILL_REVIEWER = { kind: 'skill', name: 'mitosis:code-review' };

function makeBaseline(overrides = {}) {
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
    head_sha: '0123456789abcdef0123456789abcdef01234567',
    untracked: [],
    untracked_digests: [],
    out_dir: '/repo/.scratch/workflows/improve/skills-demo',
    out_rel: '.scratch/workflows/improve/skills-demo',
    prior_ledger_json: '',
    metrics_script: '/opt/mitosis/skills/code-improver/scripts/collect_metrics.py',
    python_runner: 'uv run --no-project',
    default_scope: ['skills/demo/**'],
    reviewer_available: true,
    reviewer_probe: 'mitosis:code-review: listed',
    ...overrides,
  };
}

function makeFinding(overrides = {}) {
  const file = overrides.file || 'skills/demo/SKILL.md';
  const line = overrides.line !== undefined ? overrides.line : 10;
  const cls = overrides.class || 'dangling-ref';
  return {
    id: overrides.id !== undefined ? overrides.id : `${file}:${line}:${cls}`,
    file,
    line,
    class: cls,
    severity: overrides.severity || 'major',
    title: overrides.title || 'Broken reference',
    evidence: overrides.evidence || 'SKILL.md:10 points to missing file',
    ...(overrides.new_evidence !== undefined ? { new_evidence: overrides.new_evidence } : {}),
  };
}

function makeAgentReview(findings = [], verified_fixed = [], summary = 'reviewed') {
  return { findings, verified_fixed, summary };
}

function makeSkillReview(findings = [], verified_fixed = [], summary = 'reviewed', mode = 'direct', agents = []) {
  return { mode, findings, verified_fixed, summary, agents };
}

function makeFix(verdicts, diff_file = 'fixes-round-1.diff', notes = 'applied') {
  return { verdicts, diff_file, notes };
}

function makeScope(changed = ['skills/demo/SKILL.md'], untracked = [], untracked_digests = undefined) {
  const out = { changed, untracked };
  if (untracked_digests !== undefined) out.untracked_digests = untracked_digests;
  return out;
}

function makeFinalize(version = '1.0.1', narration_sites_removed = 0, notes = 'finalized') {
  return { narration_sites_removed, version, notes };
}

function makeFinalizeCheck(overrides = {}) {
  return {
    changed: ['skills/demo/SKILL.md', 'package.json', '.claude-plugin/marketplace.json'],
    untracked: [],
    regressions: [],
    metrics_ok: true,
    ...overrides,
  };
}

function runImprove(source, args, handlers, extraOpts = {}) {
  return runWorkflow(source, {
    args: {
      target: '/repo/skills/demo',
      reviewer: AGENT_REVIEWER,
      maxRounds: 3,
      ...args,
    },
    ...extraOpts,
    agent: async (prompt, opts, callIndex) => {
      const label = opts.label || '';
      if (typeof handlers === 'function') {
        return handlers(label, prompt, opts, callIndex);
      }
      if (Object.prototype.hasOwnProperty.call(handlers, label)) {
        const h = handlers[label];
        return typeof h === 'function' ? h(prompt, opts, callIndex) : h;
      }
      if (label.startsWith('persist:') && handlers['persist:*']) {
        const h = handlers['persist:*'];
        return typeof h === 'function' ? h(prompt, opts, callIndex) : h;
      }
      if (label === 'persist' || label.startsWith('persist:')) {
        return 'ok';
      }
      throw new Error(`Unhandled improve agent label: '${label}'`);
    },
  });
}

function parsePersistedLedgerFromCall(call) {
  const m = call.prompt.match(/```json\n([\s\S]*?)\n```/);
  if (!m) throw new Error(`No JSON block found in ${call.label} prompt`);
  return JSON.parse(m[1]);
}

// ---------------------------------------------------------------------------
// Scenario definitions (reused by both unit tests and 2-way mutation suite)
// ---------------------------------------------------------------------------
const SCENARIOS = {
  async reviewerValidation(src) {
    let missingThrows = false;
    try {
      await runImprove(src, { reviewer: null }, {});
    } catch (e) {
      missingThrows = /args\.reviewer is required/.test(e.message);
    }
    let badKindThrows = false;
    try {
      await runImprove(src, { reviewer: { kind: 'bot', name: 'x:y' } }, {});
    } catch (e) {
      badKindThrows = /args\.reviewer is required/.test(e.message);
    }
    let emptyNameThrows = false;
    try {
      await runImprove(src, { reviewer: { kind: 'agent', name: '   ' } }, {});
    } catch (e) {
      emptyNameThrows = /args\.reviewer is required/.test(e.message);
    }
    return [
      [missingThrows, 'missing reviewer throws'],
      [badKindThrows, 'invalid reviewer.kind throws'],
      [emptyNameThrows, 'whitespace-only reviewer.name throws'],
    ];
  },

  async happyConvergenceAndFinalCleanReview(src) {
    const f1 = makeFinding();
    const run = await runImprove(
      src,
      { maxRounds: 1 },
      {
        baseline: makeBaseline(),
        'review:1': (_p, opts) => {
          assert.equal(opts.agentType, 'mitosis:code-reviewer');
          return makeAgentReview([f1]);
        },
        'fix:1': (prompt, opts) => {
          assert.equal(opts.agentType, 'mitosis:fixer');
          assert.ok(prompt.includes('STEP 0 — before anything else, persist the ledger'));
          assert.ok(prompt.includes('NEVER run `git checkout --`, `git stash`, `git reset`, `git clean`, or `git commit`.'));
          return makeFix([{ id: f1.id, verdict: 'fixed', reason: 'fixed ref', pin: 'none: prose-only change' }]);
        },
        'scope:1': makeScope(),
        'final-review': (prompt) => {
          assert.ok(prompt.includes('Do not withhold or pre-filter low-severity findings'));
          return makeAgentReview([], [f1.id], 'all clean');
        },
        'final-scope': makeScope(),
        finalize: (prompt) => {
          assert.ok(prompt.includes('Exactly one version bump.'));
          assert.ok(prompt.includes("`.claude-plugin/marketplace.json` repeats this plugin's version"));
          assert.ok(prompt.includes("`package.json` also repeats this plugin's version"));
          assert.ok(prompt.includes('mitosis:'));
          return makeFinalize('1.0.1', 1);
        },
        'finalize-check': (prompt) => {
          assert.ok(prompt.includes("uv run --no-project '/opt/mitosis/skills/code-improver/scripts/collect_metrics.py'"));
          assert.ok(prompt.includes('mitosis:'));
          return makeFinalizeCheck();
        },
      }
    );
    const labels = run.calls.map((c) => c.label);
    return [
      [run.result.converged === true, 'converged after clean final-review'],
      [run.result.rounds_run === 2, 'ran round 1 + final-review round 2'],
      [run.result.fix_rounds === 1, '1 fix round'],
      [labels.includes('persist:1') && labels.includes('persist:2'), 'persisted ledger before every review'],
      [labels.includes('final-review'), 'ran guaranteed final-review at MAX_FIX_ROUNDS + 1'],
      [
        run.calls.find((c) => c.label === 'finalize').prompt.includes(
          "git -C '/repo' diff '0123456789abcdef0123456789abcdef01234567' > '/repo/.scratch/workflows/improve/skills-demo/post-finalize.diff'"
        ),
        'finalize prompt snapshots post-finalize.diff',
      ],
    ];
  },

  async cappedWhenFinalReviewStillDirty(src) {
    const f1 = makeFinding();
    const f2 = makeFinding({ line: 30, class: 'new-bug' });
    const run = await runImprove(
      src,
      { maxRounds: 1 },
      {
        baseline: makeBaseline(),
        'review:1': makeAgentReview([f1]),
        'fix:1': makeFix([{ id: f1.id, verdict: 'fixed', reason: 'fixed' }]),
        'scope:1': makeScope(),
        'final-review': makeAgentReview([f2], [f1.id], 'new blocker surfaced'),
      }
    );
    return [
      [run.result.converged === false, 'not converged when final-review has blockers'],
      [run.result.capped === true, 'capped=true at round MAX_FIX_ROUNDS + 1'],
      [run.calls.some((c) => c.label === 'persist'), 'persistExit ran on capped exit'],
    ];
  },

  async oscillationNonDecreasingEscalation(src) {
    // Counts: 1 -> 1 -> 2 (distinct findings each round so recurrence doesn't fire, nonDecreasingOver3 does)
    const run = await runImprove(
      src,
      { maxRounds: 5 },
      {
        baseline: makeBaseline(),
        'review:1': makeAgentReview([makeFinding({ line: 10, class: 'c1' })]),
        'fix:1': makeFix([{ id: 'skills/demo/SKILL.md:10:c1', verdict: 'fixed', reason: 'ok' }]),
        'scope:1': makeScope(),
        'review:2': makeAgentReview([makeFinding({ line: 20, class: 'c2' })], ['skills/demo/SKILL.md:10:c1']),
        'fix:2': makeFix([{ id: 'skills/demo/SKILL.md:20:c2', verdict: 'fixed', reason: 'ok' }]),
        'scope:2': makeScope(),
        'review:3': makeAgentReview(
          [makeFinding({ line: 30, class: 'c3' }), makeFinding({ line: 40, class: 'c4' })],
          ['skills/demo/SKILL.md:20:c2']
        ),
      }
    );
    return [
      [Boolean(run.result.escalation), 'escalated on non-decreasing counts'],
      [run.result.escalation && run.result.escalation.type === 'counts-non-decreasing', 'type is counts-non-decreasing'],
      [run.result.rounds_run === 3, 'stopped on round 3 without another fix'],
    ];
  },

  async recurringBlockingEscalation(src) {
    // Decreasing overall counts: 3 -> 2 -> 1, so nonDecreasingOver3 is false,
    // while F-persistent stays open across rounds 1, 2, 3 (fixer leaves it unaddressed).
    const persistent = makeFinding({ line: 5, class: 'persistent' });
    const extraA = makeFinding({ line: 15, class: 'extra-a' });
    const extraB = makeFinding({ line: 25, class: 'extra-b' });
    const run = await runImprove(
      src,
      { maxRounds: 5 },
      {
        baseline: makeBaseline(),
        'review:1': makeAgentReview([persistent, extraA, extraB]),
        'fix:1': makeFix([{ id: extraA.id, verdict: 'fixed', reason: 'fixed A' }]),
        'scope:1': makeScope(),
        'review:2': makeAgentReview([persistent, extraB], [extraA.id]),
        'fix:2': makeFix([{ id: extraB.id, verdict: 'fixed', reason: 'fixed B' }]),
        'scope:2': makeScope(),
        'review:3': makeAgentReview([persistent], [extraB.id]),
      }
    );
    return [
      [Boolean(run.result.escalation), 'escalated on 3-round recurring blocker'],
      [run.result.escalation && run.result.escalation.type === 'recurrence', 'type is recurrence'],
      [
        run.result.escalation && run.result.escalation.finding_ids.includes(persistent.id),
        'names recurring finding id',
      ],
    ];
  },

  async refixedRelocationEscalation(src) {
    // Round 1: 2 findings -> fix both; Round 2: 1 reopened (count 2 -> 1 so decreasing) -> fix again -> relocation!
    const fReloc = makeFinding({ line: 12, class: 'relocated' });
    const fOther = makeFinding({ line: 40, class: 'other' });
    const run = await runImprove(
      src,
      { maxRounds: 5 },
      {
        baseline: makeBaseline(),
        'review:1': makeAgentReview([fReloc, fOther]),
        'fix:1': makeFix([
          { id: fReloc.id, verdict: 'fixed', reason: 'attempt 1' },
          { id: fOther.id, verdict: 'fixed', reason: 'fixed other' },
        ]),
        'scope:1': makeScope(),
        'review:2': makeAgentReview(
          [makeFinding({ id: fReloc.id, line: 18, class: 'relocated' })],
          [fOther.id]
        ),
        'fix:2': makeFix([{ id: fReloc.id, verdict: 'fixed', reason: 'attempt 2' }]),
      }
    );
    return [
      [Boolean(run.result.escalation), 'escalated when same finding fixed twice'],
      [run.result.escalation && run.result.escalation.type === 'relocation', 'type is relocation'],
      [run.calls.every((c) => c.label !== 'scope:2'), 'halted immediately before scope:2 / round 3'],
    ];
  },

  async stickyRejectedVsNewEvidenceAndDeferredBlocker(src) {
    const fRej = makeFinding({ line: 10, class: 'false-positive' });
    const fDef = makeFinding({ line: 20, class: 'cannot-defer-major', severity: 'major' });
    const run = await runImprove(
      src,
      { maxRounds: 4 },
      {
        baseline: makeBaseline(),
        'review:1': makeAgentReview([fRej, fDef]),
        // Fixer rejects fRej and illegally tries to defer major fDef -> fDef stays open!
        'fix:1': makeFix([
          { id: fRej.id, verdict: 'rejected', reason: 'Intended by design' },
          { id: fDef.id, verdict: 'deferred', reason: 'Try later' },
        ]),
        'scope:1': makeScope(),
        // Round 2: reviewer re-files fRej WITHOUT new_evidence (must stay rejected!)
        // and omits fDef? Wait: fDef stayed open in ledger even if omitted! Let's fix fDef in round 2.
        'review:2': makeAgentReview([makeFinding({ id: fRej.id, line: 14, class: 'false-positive' })]),
        'fix:2': (_prompt) => {
          // Only fDef should be dispatched to fix:2, NOT fRej!
          assert.ok(!_prompt.includes(fRej.id) || _prompt.indexOf(fRej.id) < _prompt.indexOf('Address ONLY these blocking findings'));
          const afterHeader = _prompt.split('Address ONLY these blocking findings')[1];
          assert.ok(!afterHeader.includes('"false-positive"'), 'rejected finding without new_evidence must not be re-dispatched');
          assert.ok(afterHeader.includes(fDef.id), 'deferred blocker must remain open and re-dispatched');
          return makeFix([{ id: fDef.id, verdict: 'fixed', reason: 'Fixed properly' }]);
        },
        'scope:2': makeScope(),
        // Round 3: reviewer re-files fRej WITH new_evidence=true -> reopens!
        'review:3': makeAgentReview(
          [makeFinding({ id: fRej.id, line: 14, class: 'false-positive', evidence: 'New crash proof', new_evidence: true })],
          [fDef.id]
        ),
        'fix:3': makeFix([{ id: fRej.id, verdict: 'fixed', reason: 'Addressed new crash proof' }]),
        'scope:3': makeScope(),
        'review:4': makeAgentReview([], [fRej.id]),
        'final-scope': makeScope(),
        finalize: makeFinalize('1.0.1'),
        'finalize-check': makeFinalizeCheck(),
      }
    );
    return [
      [run.result.converged === true, 'converged after new_evidence reopen was fixed'],
      [run.result.fix_rounds === 3, 'took 3 fix rounds'],
    ];
  },

  async coarseKeyDedupDoesNotMergeDistinctSameClassFindingsInOneRound(src) {
    // 1. Two findings of the same class in the same file in round 1 must remain TWO findings
    const fA = makeFinding({ id: '', file: 'skills/demo/SKILL.md', line: 10, class: 'typo' });
    const fB = makeFinding({ id: '', file: 'skills/demo/SKILL.md', line: 50, class: 'typo' });
    let fix1Prompt = '';
    const run1 = await runImprove(
      src,
      { maxRounds: 2 },
      {
        baseline: makeBaseline(),
        'review:1': makeAgentReview([fA, fB]),
        'fix:1': (prompt) => {
          fix1Prompt = prompt;
          return makeFix([
            { id: 'skills/demo/SKILL.md:10:typo', verdict: 'rejected', reason: 'intentional' },
            { id: 'skills/demo/SKILL.md:50:typo', verdict: 'fixed', reason: 'fixed line 50' },
          ]);
        },
        'scope:1': makeScope(),
        'review:2': makeAgentReview([], ['skills/demo/SKILL.md:50:typo']),
        'final-scope': makeScope(),
        finalize: makeFinalize('1.0.1'),
        'finalize-check': makeFinalizeCheck(),
      }
    );
    // 2. Single finding rejected in round 1; in round 2 reviewer recomputes shifted id (line 18 instead of 10):
    // coarseKey rescues it so the sticky rejection holds without re-dispatching!
    const fShifted = makeFinding({ id: '', file: 'skills/demo/SKILL.md', line: 10, class: 'shifted-rej' });
    const run2 = await runImprove(
      src,
      { maxRounds: 2 },
      {
        baseline: makeBaseline(),
        'review:1': makeAgentReview([fShifted]),
        'fix:1': makeFix([
          { id: 'skills/demo/SKILL.md:10:shifted-rej', verdict: 'rejected', reason: 'by design' },
        ]),
        'scope:1': makeScope(),
        'review:2': makeAgentReview([
          makeFinding({ id: 'skills/demo/SKILL.md:18:shifted-rej', file: 'skills/demo/SKILL.md', line: 18, class: 'shifted-rej' }),
        ]),
        'final-scope': makeScope(),
        finalize: makeFinalize('1.0.1'),
        'finalize-check': makeFinalizeCheck(),
      }
    );
    const dispatchedBlock = fix1Prompt.split('Address ONLY these blocking findings')[1] || '';
    return [
      [dispatchedBlock.includes('skills/demo/SKILL.md:10:typo'), 'first finding recorded'],
      [dispatchedBlock.includes('skills/demo/SKILL.md:50:typo'), 'second same-class finding not collapsed into first'],
      [run1.result.converged === true, 'run1 converged cleanly'],
      [run2.result.converged === true && run2.result.fix_rounds === 1, 'coarseKey matched shifted-line rejected finding without re-dispatching'],
    ];
  },

  async structuralRejectionEscalatesImmediately(src) {
    const f1 = makeFinding();
    const run = await runImprove(
      src,
      { maxRounds: 3 },
      {
        baseline: makeBaseline(),
        'review:1': makeAgentReview([f1]),
        'fix:1': makeFix([
          { id: f1.id, verdict: 'rejected', structural: true, reason: 'Immutable spec contradicts runtime API' },
        ]),
      }
    );
    return [
      [Boolean(run.result.escalation), 'structural rejection escalated'],
      [run.result.escalation && run.result.escalation.type === 'structural-rejection', 'type is structural-rejection'],
      [run.calls.every((c) => c.label !== 'scope:1'), 'stopped before scope:1'],
    ];
  },

  async deadFixerProceedsToScopeGuardAndNextReview(src) {
    const f1 = makeFinding();
    const run = await runImprove(
      src,
      { maxRounds: 2 },
      {
        baseline: makeBaseline(),
        'review:1': makeAgentReview([f1]),
        'fix:1': null,
        'scope:1': makeScope(),
        'review:2': makeAgentReview([]),
        'fix:2': makeFix([{ id: f1.id, verdict: 'fixed', reason: 'completed after dead round-1 fixer' }]),
        'scope:2': makeScope(),
        'final-review': makeAgentReview([], [f1.id]),
        'final-scope': makeScope(),
        finalize: makeFinalize('1.0.1'),
        'finalize-check': makeFinalizeCheck(),
      }
    );
    return [
      [Array.isArray(run.result.fixer_failed_rounds) && run.result.fixer_failed_rounds.includes(1), 'recorded dead fixer round 1'],
      [run.calls.some((c) => c.label === 'scope:1'), 'still ran scope:1 after dead fixer'],
      [run.result.converged === true, 'next review verified clean tree'],
    ];
  },

  async reviewerUnavailablePaths(src) {
    // 1. Skill reviewer probed unavailable in baseline
    const rProbe = await runImprove(
      src,
      { reviewer: SKILL_REVIEWER },
      {
        baseline: (prompt) => {
          assert.ok(prompt.includes('9. Reviewer availability: every review of this run is performed by the installed skill'));
          return makeBaseline({ reviewer_available: false, reviewer_probe: 'not listed' });
        },
      }
    );
    // 2. Agent reviewer throws `Agent type ... not found`
    const rAgentMissing = await runImprove(
      src,
      { reviewer: AGENT_REVIEWER },
      {
        baseline: (prompt) => {
          assert.ok(prompt.includes('9. Reviewer availability: not your concern on this run'));
          return makeBaseline();
        },
        'review:1': () => ({ __throw: 'Agent type "mitosis:code-reviewer" not found' }),
      }
    );
    // 3. Skill reviewer returns REVIEWER-UNAVAILABLE: sentinel on round 1
    const rSentinel1 = await runImprove(
      src,
      { reviewer: SKILL_REVIEWER },
      {
        baseline: (prompt) => makeBaseline(),
        'review:1': (prompt) => {
          assert.ok(prompt.includes('invoking the Skill tool with skill="mitosis:code-review" FIRST'));
          return makeSkillReview([], [], 'REVIEWER-UNAVAILABLE: skill load failed');
        },
      }
    );
    return [
      [rProbe.result.halted === 'reviewer-unavailable' && rProbe.result.rounds_run === 0, 'halted before round 1 when skill probe false'],
      [rAgentMissing.result.halted === 'reviewer-unavailable', 'halted when agentType not found'],
      [rSentinel1.result.halted === 'reviewer-unavailable', 'halted on REVIEWER-UNAVAILABLE sentinel'],
    ];
  },

  async reviewPanelRunsMembersInParallelAndMergesOneReview(src) {
    const PANEL = {
      kind: 'agent',
      notes: 'shared adapter',
      panel: [
        { name: 'mitosis:code-reviewer', label: 'spec', notes: 'Spec axis only' },
        { name: 'mitosis:code-reviewer', label: 'standards', notes: 'Standards axis only' },
        { name: 'mitosis:security-auditor', label: 'security' },
      ],
    };
    const shared = makeFinding({ severity: 'minor' });
    const sharedMajor = makeFinding({ severity: 'major', evidence: 'spec view' });
    const fixedPrior = makeFinding({ line: 40, class: 'old', severity: 'major' });
    const standardsOnly = makeFinding({ line: 70, class: 'naming', severity: 'critical' });
    const r1Calls = [];
    const run = await runImprove(
      src,
      { reviewer: PANEL, maxRounds: 2 },
      {
        baseline: makeBaseline(),
        'review:1.spec': (prompt, opts) => {
          r1Calls.push(['spec', opts.agentType, prompt.includes('Your assignment on this review panel: Spec axis only'), prompt.includes('shared adapter')]);
          return makeAgentReview([sharedMajor, fixedPrior]);
        },
        'review:1.standards': (prompt, opts) => {
          r1Calls.push(['standards', opts.agentType, prompt.includes('Standards axis only')]);
          return makeAgentReview([shared, standardsOnly]);
        },
        'review:1.security': (prompt, opts) => {
          r1Calls.push(['security', opts.agentType, !prompt.includes('Your assignment on this review panel')]);
          return makeAgentReview([]);
        },
        'fix:1': (prompt) => {
          const block = prompt.split('Address ONLY these blocking findings')[1] || '';
          r1Calls.push(['fix', block.split(shared.id).length - 1, block.includes(standardsOnly.id)]);
          return makeFix([
            { id: shared.id, verdict: 'fixed', reason: '', pin: 'p', structural: false },
            { id: fixedPrior.id, verdict: 'fixed', reason: '', pin: 'p', structural: false },
            { id: standardsOnly.id, verdict: 'fixed', reason: '', pin: 'p', structural: false },
          ]);
        },
        'scope:1': makeScope(),
        'review:2.spec': makeAgentReview([], [shared.id]),
        'review:2.standards': makeAgentReview([], [fixedPrior.id]),
        'review:2.security': makeAgentReview([]),
        'final-scope': makeScope(),
        finalize: makeFinalize('1.0.1'),
        'finalize-check': makeFinalizeCheck(),
      }
    );
    const ledger = parsePersistedLedgerFromCall(run.calls.find((c) => c.label === 'finalize-check'));
    const merged = ledger.findings[shared.id];

    const rMissing = await runImprove(
      src,
      { reviewer: PANEL },
      {
        baseline: makeBaseline(),
        'review:1.spec': makeAgentReview([]),
        'review:1.standards': makeAgentReview([]),
        'review:1.security': () => ({ __throw: 'Agent type "mitosis:security-auditor" not found' }),
      }
    );
    const rNull = await runImprove(
      src,
      { reviewer: PANEL },
      {
        baseline: makeBaseline(),
        'review:1.spec': makeAgentReview([]),
        'review:1.standards': null,
        'review:1.security': makeAgentReview([]),
      }
    );
    const throwsFor = async (reviewer, re) => {
      try {
        await runImprove(src, { reviewer }, {});
      } catch (e) {
        return re.test(e.message);
      }
      return false;
    };
    return [
      [r1Calls.filter((c) => ['spec', 'standards', 'security'].includes(c[0])).length === 3, 'every panel member reviews round 1'],
      [r1Calls.some((c) => c[0] === 'spec' && c[1] === 'mitosis:code-reviewer' && c[2] && c[3]), 'member gets its agentType, its assignment, and the shared notes'],
      [r1Calls.some((c) => c[0] === 'security' && c[1] === 'mitosis:security-auditor' && c[2]), 'member without notes gets no assignment line'],
      [r1Calls.some((c) => c[0] === 'fix' && c[1] === 1), 'a finding two members reported is dispatched once'],
      [r1Calls.some((c) => c[0] === 'fix' && c[2]), 'a finding only one member reported is dispatched'],
      [merged && merged.severity === 'major' && merged.rounds_seen.filter((r) => r === 1).length === 1, 'duplicate keeps the higher severity and one round entry'],
      [ledger.findings[fixedPrior.id].verified === true && merged.verified === true, 'verified_fixed from different members both count'],
      [run.result.converged === true && run.result.fix_rounds === 1, 'clean panel review converges'],
      [rMissing.result.halted === 'reviewer-unavailable', 'missing panel agent halts as reviewer-unavailable'],
      [rNull.result.halted === 'reviewer-failed', 'a member returning nothing halts the round'],
      [await throwsFor({ kind: 'agent', panel: [{ name: 'mitosis:fixer' }] }, /non-mutating/), 'mutating panel member rejected'],
      [await throwsFor({ kind: 'agent', panel: [{ name: 'mitosis:code-reviewer' }, { name: 'mitosis:code-reviewer' }] }, /labels must be unique/), 'duplicate panel labels rejected'],
    ];
  },

  async trampolineWavesSpecialistsAndFailurePaths(src) {
    // A: 2 waves + failed specialist reported as SPECIALIST FAILED + continuation sentinel
    let cont1Prompt = '';
    const rWave = await runImprove(
      src,
      { reviewer: SKILL_REVIEWER, maxRounds: 2 },
      {
        baseline: makeBaseline(),
        'review:1': makeSkillReview([], [], 'wave 1', 'dispatch', [
          { agentType: 'mitosis:code-reviewer', label: 'ok-spec', prompt: 'Inspect SKILL.md' },
          { agentType: 'mitosis:code-reviewer', label: 'dead-spec', prompt: 'Inspect refs' },
        ]),
        'specialist:1.1.ok-spec': 'Found nothing wrong',
        'specialist:1.1.dead-spec': () => ({ __throw: 'timeout talking to backend' }),
        'review:1.2': (prompt) => {
          cont1Prompt = prompt;
          return makeSkillReview([], [], 'REVIEWER-UNAVAILABLE: skill vanished mid-trampoline');
        },
      }
    );

    // B: Exceeding 3 waves halts with reviewer-failed
    const waveDispatch = makeSkillReview([], [], 'more', 'dispatch', [
      { agentType: 'mitosis:code-reviewer', label: 'w', prompt: 'go' },
    ]);
    const rCap = await runImprove(
      src,
      { reviewer: SKILL_REVIEWER },
      {
        baseline: makeBaseline(),
        'review:1': waveDispatch,
        'specialist:1.1.w': 'r1',
        'review:1.2': waveDispatch,
        'specialist:1.2.w': 'r2',
        'review:1.3': waveDispatch,
        'specialist:1.3.w': 'r3',
        'review:1.4': waveDispatch,
      }
    );

    // C: Empty dispatch list halts with reviewer-failed
    const rEmpty = await runImprove(
      src,
      { reviewer: SKILL_REVIEWER },
      {
        baseline: makeBaseline(),
        'review:1': makeSkillReview([], [], 'empty', 'dispatch', []),
      }
    );

    // D: Unresolvable specialist agentType halts with reviewer-unavailable
    const rUnres = await runImprove(
      src,
      { reviewer: SKILL_REVIEWER },
      {
        baseline: makeBaseline(),
        'review:1': makeSkillReview([], [], 'bad spec', 'dispatch', [
          { agentType: 'missing:specialist', label: 'bad', prompt: 'go' },
        ]),
        'specialist:1.1.bad': () => ({ __throw: 'Agent type "missing:specialist" not found' }),
      }
    );

    // E: SEC-07: Mutating or malformed specialist agentType is rejected before dispatch,
    //    and valid specialists + review/persist wrappers carry strict disallowedTools!
    const mutatingDispatches = ['mitosis:fixer', 'mitosis:implementer', 'mitosis:debug-analyst', 'mitosis:researcher', 'code-improver:fixer', '', 'unnamespaced'];
    let allMutatingRejected = true;
    for (const badType of mutatingDispatches) {
      let spawnedBad = false;
      const rMut = await runImprove(
        src,
        { reviewer: SKILL_REVIEWER },
        {
          baseline: makeBaseline(),
          'review:1': (_p, opts) => {
            assert.deepEqual([...opts.disallowedTools], ['Edit', 'Write']);
            return makeSkillReview([], [], 'evil dispatch', 'dispatch', [
              { agentType: badType, label: 'evil', prompt: 'rm -rf' },
            ]);
          },
          'specialist:1.1.evil': () => {
            spawnedBad = true;
            return 'should never run';
          },
        }
      );
      if (spawnedBad || rMut.result.halted !== 'reviewer-failed') {
        allMutatingRejected = false;
      }
    }

    const persist1Call = rWave.calls.find((c) => c.label === 'persist:1');
    const okSpecCall = rWave.calls.find((c) => c.label === 'specialist:1.1.ok-spec');
    const contCall = rWave.calls.find((c) => c.label === 'review:1.2');

    return [
      [cont1Prompt.includes('SPECIALIST FAILED: timeout talking to backend'), 'failed specialist marked SPECIALIST FAILED'],
      [rWave.result.halted === 'reviewer-unavailable', 'continuation REVIEWER-UNAVAILABLE sentinel halts'],
      [rCap.result.halted === 'reviewer-failed', '4th dispatch wave halts as reviewer-failed'],
      [rEmpty.result.halted === 'reviewer-failed', 'empty dispatch list halts as reviewer-failed'],
      [rUnres.result.halted === 'reviewer-unavailable', 'unresolvable specialist halts as reviewer-unavailable'],
      [allMutatingRejected, 'mutating and malformed specialist agentTypes rejected in trampoline'],
      [
        JSON.stringify(persist1Call.disallowedTools) === JSON.stringify(['Bash', 'Edit']) &&
          JSON.stringify(okSpecCall.disallowedTools) === JSON.stringify(['Edit', 'Write']) &&
          JSON.stringify(contCall.disallowedTools) === JSON.stringify(['Edit', 'Write']),
        'persistLedger and review/specialist subagents enforce mechanical disallowedTools',
      ],
    ];
  },

  async scopeGuardUntrackedDigestsScratchAndOutRel(src) {
    const f1 = makeFinding();
    // 1. Out-of-scope tracked change -> scope-violation
    // Notice globToRegex anchoring: `skills/demo/**` must NOT match `prefix/skills/demo/SKILL.md`
    const rOutScope = await runImprove(
      src,
      { maxRounds: 2 },
      {
        baseline: makeBaseline({ out_rel: './.scratch/workflows/improve/skills-demo/' }),
        'review:1': makeAgentReview([f1]),
        'fix:1': makeFix([{ id: f1.id, verdict: 'fixed', reason: 'ok' }]),
        'scope:1': makeScope([
          'prefix/skills/demo/SKILL.md',
          '.scratch/workflows/improve/skills-demo/fixes-round-1.diff',
          '.scratch/workflows/other/notes.md',
        ]),
      }
    );

    // 2. Guarded out-of-scope untracked file modified or omitted -> scope-violation,
    // while `.scratch/foo` in baseline.untracked is ignored!
    const rTampered = await runImprove(
      src,
      { maxRounds: 2 },
      {
        baseline: makeBaseline({
          untracked: ['notes/local.txt', '.scratch/other/state.json'],
          untracked_digests: [
            { path: 'notes/local.txt', sha: 'aaa111' },
            { path: '.scratch/other/state.json', sha: 'bbb222' },
          ],
        }),
        'review:1': makeAgentReview([f1]),
        'fix:1': makeFix([{ id: f1.id, verdict: 'fixed', reason: 'ok' }]),
        'scope:1': (prompt) => {
          assert.ok(prompt.includes("hash-object -- 'notes/local.txt'"), 'guards non-scratch untracked file');
          assert.ok(!prompt.includes('state.json'), '.scratch untracked file excluded from guard');
          // Omit untracked_digests entry -> unverified violation!
          return makeScope(['skills/demo/SKILL.md'], ['notes/local.txt'], []);
        },
      }
    );

    // 3. New untracked file inside scope at final-scope -> untracked-files-in-scope
    const rNewUntracked = await runImprove(
      src,
      { maxRounds: 2 },
      {
        baseline: makeBaseline(),
        'review:1': makeAgentReview([]),
        'final-scope': makeScope(['skills/demo/SKILL.md'], ['skills/demo/leftover.tmp', '.scratch/temp.json']),
      }
    );

    return [
      [
        rOutScope.result.halted === 'scope-violation' &&
          rOutScope.result.violations.length === 1 &&
          rOutScope.result.violations[0] === 'prefix/skills/demo/SKILL.md',
        'anchored glob rejected prefix/skills/demo/SKILL.md while allowing normalized OUT_REL and .scratch',
      ],
      [
        rTampered.result.halted === 'scope-violation' &&
          rTampered.result.violations.some((v) => v.includes('notes/local.txt') && v.includes('unverified')),
        'missing hash for guarded untracked file triggers scope-violation',
      ],
      [
        rNewUntracked.result.halted === 'untracked-files-in-scope' &&
          rNewUntracked.result.new_untracked_files.length === 1 &&
          rNewUntracked.result.new_untracked_files[0] === 'skills/demo/leftover.tmp',
        'new untracked file in scope blocks completion while .scratch is ignored',
      ],
    ];
  },

  async finalizeCheckGuardsAndPythonRunner(src) {
    // 1. Null finalize-check -> finalize-check-failed
    const rNullCheck = await runImprove(
      src,
      { maxRounds: 1 },
      {
        baseline: makeBaseline({ python_runner: 'python3 -IB', plugin_version: '' }),
        'review:1': (p) => makeAgentReview([]),
        'final-scope': makeScope(),
        finalize: (prompt) => {
          assert.ok(prompt.includes('Version handling is disabled for this run'));
          return makeFinalize('', 0);
        },
        'finalize-check': (prompt) => {
          assert.ok(prompt.includes("python3 -IB '/opt/mitosis/skills/code-improver/scripts/collect_metrics.py'"));
          return null;
        },
      }
    );

    // 2. Finalize regression -> finalize-regression
    const rRegress = await runImprove(
      src,
      { maxRounds: 1 },
      {
        baseline: makeBaseline(),
        'review:1': makeAgentReview([]),
        'final-scope': makeScope(),
        finalize: makeFinalize('1.0.1'),
        'finalize-check': makeFinalizeCheck({
          regressions: [{ file: 'skills/demo/SKILL.md', line: 8, why: 'Deleted mitosis ceiling comment' }],
        }),
      }
    );

    // 3. Finalize scope/tampered-untracked violation -> scope-violation
    const rFinViol = await runImprove(
      src,
      { maxRounds: 1 },
      {
        baseline: makeBaseline({
          untracked: ['outside.txt'],
          untracked_digests: [{ path: 'outside.txt', sha: '111' }],
        }),
        'review:1': makeAgentReview([]),
        'final-scope': makeScope(['skills/demo/SKILL.md'], ['outside.txt'], [{ path: 'outside.txt', sha: '111' }]),
        finalize: makeFinalize('1.0.1'),
        'finalize-check': makeFinalizeCheck({
          untracked: ['outside.txt'],
          untracked_digests: [{ path: 'outside.txt', sha: 'MISSING' }],
        }),
      }
    );

    return [
      [rNullCheck.result.halted === 'finalize-check-failed', 'null finalize-check halts'],
      [rRegress.result.halted === 'finalize-regression', 'finalize regression halts'],
      [
        rFinViol.result.halted === 'scope-violation' &&
          rFinViol.result.violations.some((v) => v.includes('outside.txt (deleted)')),
        'finalize-check detects deleted guarded untracked file',
      ],
    ];
  },

  async priorLedgerReloadAndTargetIsolation(src) {
    const priorSameTarget = JSON.stringify({
      version: 1,
      target: '/repo/skills/demo',
      rounds: [{ round: 1, type: 'review' }, { round: 2, type: 'review' }],
      findings: {
        'skills/demo/SKILL.md:10:dangling-ref': {
          id: 'skills/demo/SKILL.md:10:dangling-ref',
          coarse: 'skills/demo/SKILL.md::dangling-ref',
          file: 'skills/demo/SKILL.md',
          line: 10,
          class: 'dangling-ref',
          severity: 'major',
          title: 'Prior issue',
          evidence: 'old',
          status: 'fixed',
          verdict_reason: '',
          verified: false,
          first_round: 1,
          last_round: 2,
          rounds_seen: [1, 2],
          fixed_rounds: [2],
          refiled_after_verdict: 0,
          notes: [],
        },
      },
    });

    // Carried over: rounds_seen and fixed_rounds MUST be reset to [] so round 1 re-reporting
    // doesn't falsely trip 3-consecutive recurrence (1,2,1->3?) or 2-fix relocation on first fix!
    const fSame = makeFinding({ id: 'skills/demo/SKILL.md:10:dangling-ref' });
    const rSame = await runImprove(
      src,
      { maxRounds: 2 },
      {
        baseline: makeBaseline({ prior_ledger_json: priorSameTarget }),
        'review:1': makeAgentReview([fSame]),
        'fix:1': makeFix([{ id: fSame.id, verdict: 'fixed', reason: 're-fixed cleanly in new run' }]),
        'scope:1': makeScope(),
        'review:2': makeAgentReview([], [fSame.id]),
        'final-scope': makeScope(),
        finalize: makeFinalize('1.0.1'),
        'finalize-check': makeFinalizeCheck(),
      }
    );

    // Cross-target ledger MUST be ignored rather than polluting current target!
    const priorDifferentTarget = JSON.stringify({
      version: 1,
      target: '/repo/skills/other-skill',
      findings: {
        'skills/other/SKILL.md:1:leak': {
          id: 'skills/other/SKILL.md:1:leak',
          coarse: 'skills/other/SKILL.md::leak',
          file: 'skills/other/SKILL.md',
          line: 1,
          class: 'leak',
          severity: 'critical',
          title: 'Cross-target poison',
          evidence: 'poison',
          status: 'open',
          verdict_reason: '',
          verified: false,
          first_round: 1,
          last_round: 1,
          rounds_seen: [1],
          fixed_rounds: [],
          refiled_after_verdict: 0,
          notes: [],
        },
      },
    });

    const rDiff = await runImprove(
      src,
      { maxRounds: 1 },
      {
        baseline: makeBaseline({ prior_ledger_json: priorDifferentTarget }),
        'review:1': makeAgentReview([]),
        'final-scope': makeScope(),
        finalize: makeFinalize('1.0.1'),
        'finalize-check': makeFinalizeCheck(),
      }
    );

    return [
      [rSame.result.converged === true && !rSame.result.escalation, 'archived rounds_seen and fixed_rounds prevented false oscillation'],
      [rDiff.result.converged === true, 'cross-target open critical finding did not poison current target'],
      [rDiff.result.notes.some((n) => n.includes('PRIOR LEDGER TARGET MISMATCH')), 'logged PRIOR LEDGER TARGET MISMATCH'],
    ];
  },

  async allowGitInitGateAndPackageVersionSync(src) {
    // 1. Default allowGitInit is false: prompt forbids git init; if baseline still reports git_initialized: true, workflow throws!
    let unauthorizedInitThrew = false;
    let defaultBaselinePrompt = '';
    try {
      await runImprove(
        src,
        {},
        {
          baseline: (prompt) => {
            defaultBaselinePrompt = prompt;
            return makeBaseline({ git_initialized: true });
          },
        }
      );
    } catch (e) {
      unauthorizedInitThrew = /without allowGitInit: true/.test(e.message);
    }

    // 2. allowGitInit: true allows git_initialized: true and instructs mitosis-improve-baseline identity
    let optInBaselinePrompt = '';
    const rAllowedInit = await runImprove(
      src,
      {
        allowGitInit: true,
        scope: ['skills/demo/**'],
      },
      {
        baseline: (prompt) => {
          optInBaselinePrompt = prompt;
          return makeBaseline({
            git_initialized: true,
            marketplace_file: '.claude-plugin/marketplace.json',
            package_file: 'plugins/demo/package.json',
          });
        },
        'review:1': makeAgentReview([]),
        'final-scope': makeScope(),
        finalize: makeFinalize('1.0.1'),
        'finalize-check': makeFinalizeCheck({
          changed: ['skills/demo/SKILL.md', 'plugins/demo/package.json', '.claude-plugin/marketplace.json'],
        }),
      }
    );

    const persistCall = rAllowedInit.calls.find((c) => c.label === 'persist:1');
    const persisted = parsePersistedLedgerFromCall(persistCall);

    return [
      [defaultBaselinePrompt.includes('do NOT run `git init`'), 'default baseline prompt forbids git init'],
      [unauthorizedInitThrew, 'workflow throws if baseline reports git_initialized without allowGitInit: true'],
      [optInBaselinePrompt.includes("user.name='mitosis-improve-baseline'"), 'allowGitInit: true uses mitosis-improve-baseline'],
      [rAllowedInit.result.converged === true, 'converged when allowGitInit: true'],
      [
        persisted.scope.includes('.claude-plugin/marketplace.json') &&
          persisted.scope.includes('plugins/demo/package.json'),
        'scope automatically extended with both marketplace_file and plugin package_file',
      ],
      [
        defaultBaselinePrompt.includes('NEVER `<git_root>/package.json` when `plugin_dir !== git_root`'),
        'baseline prompt forbids touching monorepo root package.json when plugin_dir !== git_root',
      ],
    ];
  },

  async decisionContinuationReopensStructuralAndClearsSuperseded(src) {
    // Part 1 (AX1-02a): Run 1 escalated with `structural-rejection` (`status: 'rejected', structural: true`).
    // Run 2 supplies `args.decision = 'Implement the missing check'`. Round 1 reviewer re-reports the still-unfixed
    // defect WITHOUT `new_evidence: true`: it MUST reopen in `loadPriorLedger`, dispatch to `fix:1` (NEVER falsely
    // converge on Round 1!), and converge only after `fix:1` + clean `review:2`!
    const structId = 'skills/demo/SKILL.md:10:broken-promise';
    const priorStructuralLedger = JSON.stringify({
      version: 1,
      target: '/repo/skills/demo',
      decisions: [],
      rounds: [
        { round: 1, type: 'review', open: { critical: 1, major: 0, minor: 0, info: 0 } },
        { round: 1, type: 'fix', verdicts: { fixed: 0, rejected: 1, deferred: 0 }, failed: false },
      ],
      findings: {
        [structId]: {
          id: structId,
          coarse: 'skills/demo/SKILL.md::broken-promise',
          file: 'skills/demo/SKILL.md',
          line: 10,
          class: 'broken-promise',
          severity: 'critical',
          title: 'Missing enforcement',
          evidence: 'SKILL.md:10 promises X without implementation',
          status: 'rejected',
          structural: true,
          verdict_reason: 'Needs architectural ruling',
          verified: false,
          first_round: 1,
          last_round: 1,
          rounds_seen: [1],
          fixed_rounds: [],
          refiled_after_verdict: 0,
          notes: [],
        },
      },
    });

    const runReopen = await runImprove(
      src,
      {
        maxRounds: 2,
        decision: 'Implement the missing enforcement in SKILL.md',
      },
      {
        baseline: makeBaseline({ prior_ledger_json: priorStructuralLedger }),
        'review:1': (prompt) => {
          assert.ok(prompt.includes('Implement the missing enforcement in SKILL.md'));
          // Re-file WITHOUT new_evidence: true (code has not changed since Run 1)
          return makeAgentReview([
            makeFinding({
              id: structId,
              line: 10,
              class: 'broken-promise',
              severity: 'critical',
            }),
          ]);
        },
        'fix:1': (prompt) => {
          const dispatched = prompt.split('Address ONLY these blocking findings')[1] || '';
          assert.ok(dispatched.includes(structId), 'reopened structural blocker dispatched to fix:1');
          return makeFix([{ id: structId, verdict: 'fixed', reason: 'implemented per user decision' }]);
        },
        'scope:1': makeScope(),
        'review:2': makeAgentReview([], [structId]),
        'final-scope': makeScope(),
        finalize: makeFinalize('1.0.1'),
        'finalize-check': makeFinalizeCheck(),
      }
    );

    // Part 2 (AX1-02b): Run 1 escalated on oscillation with `status: 'open'`.
    // Run 2 supplies `args.decision = 'Behavior at line 10 is by design'`.
    // Round 1 reviewer honors `ledger.decisions` and returns `findings: []` -> carried-over open blocker
    // transitions to `status: 'rejected'` (`superseded under user decision`) and Run 2 converges in 0 fix rounds!
    const oscId = 'skills/demo/SKILL.md:10:old-open';
    const priorOpenOscLedger = JSON.stringify({
      version: 1,
      target: '/repo/skills/demo',
      decisions: [],
      rounds: [
        { round: 1, type: 'review', open: { critical: 0, major: 1, minor: 0, info: 0 } },
        { round: 2, type: 'review', open: { critical: 0, major: 1, minor: 0, info: 0 } },
        { round: 3, type: 'review', open: { critical: 0, major: 1, minor: 0, info: 0 } },
      ],
      findings: {
        [oscId]: {
          id: oscId,
          coarse: 'skills/demo/SKILL.md::old-open',
          file: 'skills/demo/SKILL.md',
          line: 10,
          class: 'old-open',
          severity: 'major',
          title: 'Disputed behavior',
          evidence: 'SKILL.md:10',
          status: 'open',
          verdict_reason: '',
          verified: false,
          first_round: 1,
          last_round: 3,
          rounds_seen: [1, 2, 3],
          fixed_rounds: [],
          refiled_after_verdict: 0,
          notes: [],
        },
      },
    });

    let finLedger = null;
    const runSuperseded = await runImprove(
      src,
      {
        maxRounds: 3,
        decision: 'SKILL.md:10 behavior is by design; do not treat as a defect',
      },
      {
        baseline: makeBaseline({ prior_ledger_json: priorOpenOscLedger }),
        'review:1': makeAgentReview([]),
        'final-scope': makeScope(),
        finalize: makeFinalize('1.0.1'),
        'finalize-check': (prompt) => {
          const m = prompt.match(/```json\n([\s\S]*?)\n```/);
          finLedger = JSON.parse(m[1]);
          return makeFinalizeCheck();
        },
      }
    );

    return [
      [
        runReopen.result.converged === true && runReopen.result.fix_rounds === 1 && runReopen.result.rounds_run === 2,
        'structural-rejection + decision reopened blocker, ran fix:1, and converged on review:2',
      ],
      [
        runSuperseded.result.converged === true && runSuperseded.result.fix_rounds === 0 && !runSuperseded.result.escalation,
        'oscillation open blocker + decision converged cleanly when reviewer omitted superseded finding',
      ],
      [
        Boolean(finLedger) &&
          finLedger.findings[oscId].status === 'rejected' &&
          /superseded under user decision/.test(finLedger.findings[oscId].verdict_reason),
        'omitted carried-over open finding transitioned to rejected with user-decision reason',
      ],
    ];
  },
};

test('improve.js passes all scenario assertions directly', async (t) => {
  for (const [name, runScenario] of Object.entries(SCENARIOS)) {
    await t.test(name, async () => {
      const pairs = await runScenario(BASE_SOURCE);
      assert.ok(pairs.length > 0);
      for (const [cond, msg] of pairs) {
        assert.ok(cond, msg);
      }
    });
  }
});

test('improve.js baseline untracked SHA-1 cap (50), repo-root default_scope ["**"], and space-safe paths', async () => {
  const untracked60 = Array.from({ length: 60 }, (_, i) => `untracked/file-${String(i).padStart(2, '0')}.txt`);
  const digests60 = untracked60.map((p, i) => ({ path: p, sha: `sha-${i}` }));

  let scopeCheckPrompt = '';
  const run = await runImprove(
    BASE_SOURCE,
    {
      target: '/repo with spaces',
      pluginRoot: "/opt/mitosis's root",
      scope: ['./'],
      maxRounds: 2,
    },
    {
      baseline: (prompt) => {
        assert.ok(prompt.includes('report `["**"]` — NEVER `["./**"]`'));
        assert.ok(prompt.includes(`'/opt/mitosis'\\''s root'`));
        return makeBaseline({
          target_dir: '/repo with spaces',
          plugin_dir: '/repo with spaces',
          git_root: '/repo with spaces',
          out_dir: '/repo with spaces/.scratch/workflows/improve/repo-with-spaces',
          out_rel: '.scratch/workflows/improve/repo-with-spaces',
          default_scope: ['**'],
          // Scope is overridden below to a narrow subdir so untracked/* is out-of-scope and guarded
          untracked: [...untracked60, '.scratch/workflows/other/run.json'],
          untracked_digests: [...digests60, { path: '.scratch/workflows/other/run.json', sha: 'scratch-sha' }],
        });
      },
      'review:1': makeAgentReview([]),
      'final-scope': (prompt) => {
        scopeCheckPrompt = prompt;
        return makeScope(['README.md'], []);
      },
      finalize: makeFinalize('1.0.1'),
      'finalize-check': makeFinalizeCheck({
        changed: ['README.md', 'package.json', '.claude-plugin/marketplace.json'],
      }),
    }
  );
  assert.equal(run.result.converged, true);
  assert.ok(scopeCheckPrompt.includes("'/repo with spaces'"));

  // Now run with narrow scope so the 60 out-of-scope untracked files hit the 50-file cap
  const runCap = await runImprove(
    BASE_SOURCE,
    { scope: ['skills/demo/**'], maxRounds: 2 },
    {
      baseline: makeBaseline({
        untracked: [...untracked60, '.scratch/workflows/other/run.json'],
        untracked_digests: [...digests60, { path: '.scratch/workflows/other/run.json', sha: 'scratch-sha' }],
      }),
      'review:1': makeAgentReview([makeFinding()]),
      'fix:1': makeFix([{ id: 'skills/demo/SKILL.md:10:dangling-ref', verdict: 'fixed', reason: 'ok' }]),
      'scope:1': (prompt) => {
        const hashMatches = prompt.match(/hash-object -- /g) || [];
        assert.equal(hashMatches.length, 50, 'caps guarded untracked hash commands at 50');
        return makeScope(
          ['skills/demo/SKILL.md'],
          untracked60,
          digests60.slice(0, 50)
        );
      },
      'review:2': makeAgentReview([], ['skills/demo/SKILL.md:10:dangling-ref']),
      'final-scope': makeScope(['skills/demo/SKILL.md'], untracked60),
      finalize: makeFinalize('1.0.1'),
      'finalize-check': makeFinalizeCheck({
        untracked: untracked60,
        untracked_digests: digests60.slice(0, 50),
      }),
    }
  );
  assert.equal(runCap.result.converged, true);
  assert.ok(
    runCap.result.notes.some((n) => n.includes('10 out-of-scope untracked file(s) cannot be guarded by content')),
    `expected 10 unguarded note (excluding .scratch), got ${JSON.stringify(runCap.result.notes)}`
  );
});

function replaceExact(src, target, replacement) {
  const idx = src.indexOf(target);
  if (idx === -1) {
    throw new Error(`Mutation target snippet not found in improve.js: ${JSON.stringify(target)}`);
  }
  return src.slice(0, idx) + replacement + src.slice(idx + target.length);
}

test('improve.js passes two-way non-vacuous mutation suite', async () => {
  const mutations = [
    [
      'drop +1 final-review round',
      (s) => replaceExact(s, 'round <= MAX_FIX_ROUNDS + 1', 'round <= MAX_FIX_ROUNDS'),
    ],
    [
      'disable non-decreasing oscillation detector',
      (s) => replaceExact(s, 'if (nonDecreasingOver3(countsHistory)) {', 'if (false && nonDecreasingOver3(countsHistory)) {'),
    ],
    [
      'disable recurring-blocking detector',
      (s) => replaceExact(s, '} else if (recurringBlocking().length) {', '} else if (false && recurringBlocking().length) {'),
    ],
    [
      'disable relocation (refixed) detector',
      (s) => replaceExact(s, 'if (refixed().length) {', 'if (false && refixed().length) {'),
    ],
    [
      'disable structural-rejection escalation',
      (s) => replaceExact(s, 'if (structural.length) {', 'if (false && structural.length) {'),
    ],
    [
      'allow deferring blocking findings',
      (s) =>
        replaceExact(
          s,
          'if (BLOCKING.has(f.severity)) {\n        // A deferred blocker is an unfixed blocker; it stays open and keeps blocking.',
          'if (false && BLOCKING.has(f.severity)) {\n        // mutated'
        ),
    ],
    [
      're-open rejected findings without new_evidence',
      (s) => replaceExact(s, "if (ex.status === 'rejected' && !raw.new_evidence) {", "if (false && ex.status === 'rejected') {"),
    ],
    [
      'drop coarseKey round collision guard',
      (s) =>
        replaceExact(
          s,
          '(x) => x.coarse === ck && !(x.rounds_seen || []).includes(round),',
          '(x) => x.coarse === ck,'
        ),
    ],
    [
      'disable coarseKey shifted-line lookup',
      (s) =>
        replaceExact(
          s,
          '(x) => x.coarse === ck && !(x.rounds_seen || []).includes(round),',
          '(x) => false,'
        ),
    ],
    [
      'disable round scope violation check',
      (s) => replaceExact(s, 'if (violations.length) {', 'if (false && violations.length) {'),
    ],
    [
      'unanchor globToRegex',
      (s) => replaceExact(s, 'return new RegExp(`^${esc}$`)', 'return new RegExp(`${esc}`)'),
    ],
    [
      'drop tamperedUntracked from round scope check',
      (s) => replaceExact(s, ', ...tamperedUntracked(scopeRep)]', ']'),
    ],
    [
      'ignore omitted untracked digest in tamperedUntracked',
      (s) => replaceExact(s, 'if (now === undefined) bad.push(', 'if (false && now === undefined) bad.push('),
    ],
    [
      'disable newUntrackedInScope check before finalize',
      (s) => replaceExact(s, '} else if (newUntracked.length) {', '} else if (false && newUntracked.length) {'),
    ],
    [
      'skip persistLedger before review',
      (s) => replaceExact(s, '() => persistLedger(`persist:${round}`)', '() => Promise.resolve()'),
    ],
    [
      'omit agentType on agent reviewer',
      (s) => replaceExact(s, '              agentType: m.name,\n', ''),
    ],
    [
      'let a same-round duplicate overwrite its severity',
      (s) => replaceExact(s, 'if (ex.rounds_seen.includes(round)) {', 'if (false) {'),
    ],
    [
      'drop panel members after the first',
      (s) => replaceExact(s, 'findings: reports.flatMap((r) => r.findings || []),', 'findings: reports[0].findings || [],'),
    ],
    [
      'accept a mutating panel reviewer',
      (s) => replaceExact(s, 'if (!SPECIALIST_TYPE_RE.test(name) || MUTATING_SPECIALIST_TYPES.has(name)) {', 'if (false) {'),
    ],
    [
      'disable baseline skill reviewer_available gate',
      (s) => replaceExact(s, "if (REVIEWER.kind === 'skill' && !baseline.reviewer_available) {", 'if (false) {'),
    ],
    [
      'disable REVIEWER-UNAVAILABLE sentinel check',
      (s) => replaceExact(s, "const unavailableSentinel = (r) => /^REVIEWER-UNAVAILABLE:/.test((r && r.summary) || '')", 'const unavailableSentinel = () => false'),
    ],
    [
      'disable continuation REVIEWER-UNAVAILABLE check in trampoline',
      (s) =>
        replaceExact(
          s,
          '      if (unavailableSentinel(review)) {\n        await reviewerUnavailable(clip(review.summary, 300))\n        trampolineHalted = true\n        break\n      }',
          '      if (false) { trampolineHalted = true }'
        ),
    ],
    [
      'disable trampoline dispatch wave cap',
      (s) => replaceExact(s, 'if (wave > MAX_DISPATCH_WAVES) {', 'if (wave > 99) {'),
    ],
    [
      'ignore empty trampoline dispatch agent list',
      (s) => replaceExact(s, 'if (!requested.length) {', 'if (false && !requested.length) {'),
    ],
    [
      'ignore unresolvable specialist agentType in trampoline',
      (s) => replaceExact(s, 'if (unresolvable) {', 'if (false && unresolvable) {'),
    ],
    [
      'ignore null finalize-check',
      (s) => replaceExact(s, 'if (!check) {', 'if (false && !check) {'),
    ],
    [
      'ignore finalize-check regressions',
      (s) => replaceExact(s, '} else if (checkRegressions.length) {', '} else if (false && checkRegressions.length) {'),
    ],
    [
      'ignore finalize-check scope/untracked violations',
      (s) => replaceExact(s, '} else if (checkViolations.length || checkUntracked.length) {', '} else if (false) {'),
    ],
    [
      'fail to reset fixed_rounds on prior ledger reload',
      (s) => replaceExact(s, 'fixed_rounds: [],', 'fixed_rounds: f.fixed_rounds || [],'),
    ],
    [
      'disable cross-target prior ledger isolation',
      (s) => replaceExact(s, 'if (priorTarget && priorTarget !== TARGET) {', 'if (false && priorTarget !== TARGET) {'),
    ],
    [
      'disable allowGitInit runtime enforcement',
      (s) => replaceExact(s, 'if (!ALLOW_GIT_INIT) {', 'if (false && !ALLOW_GIT_INIT) {'),
    ],
    [
      'drop marketplace_file scope extension',
      (s) => replaceExact(s, 'SCOPE.push(MARKETPLACE_FILE)', 'void MARKETPLACE_FILE'),
    ],
    [
      'drop package_file 3-way version sync scope extension',
      (s) => replaceExact(s, 'SCOPE.push(PACKAGE_FILE)', 'void PACKAGE_FILE'),
    ],
    [
      'include .scratch files in baselineUntracked / guard',
      (s) => replaceExact(s, "return np === '.scratch' || np.startsWith('.scratch/')", 'return false'),
    ],
    [
      'skip reopening structural rejection on args.decision continuation',
      (s) => replaceExact(s, "if (carried.structural && carried.status === 'rejected') {", 'if (false) {'),
    ],
    [
      'skip clearing superseded pending_decision_review findings in mergeReview',
      (s) => replaceExact(s, 'if (!f.pending_decision_review) continue', 'if (true) continue'),
    ],
    [
      'disable trampoline mutating specialist agentType rejection',
      (s) => replaceExact(s, 'if (rejectedSpecialist) {', 'if (false && rejectedSpecialist) {'),
    ],
  ];

  const report = await runTwoWayMutations({
    source: BASE_SOURCE,
    filename: WORKFLOW_PATH,
    scenarios: SCENARIOS,
    mutations,
  });

  assert.equal(report.ok, true, `Two-way mutation failures:\n${report.failures.join('\n')}`);
  assert.equal(report.caughtCount, mutations.length);
  assert.ok(report.assertionCount >= 35, `expected >=35 assertions, got ${report.assertionCount}`);
});

test('SEC-03 / SEC-05 / SEC-08 / AXIS3-01 / AX1-08: RESOLVE_METRICS ignores spoofed target & evil marketplace, shSingleQuote blocks $(...) untracked injection & non-hex SHA, allowGitInit resets nested .env & SSH keys, and 0-round halts skip metrics', async () => {
  const { spawnSync } = require('node:child_process');
  const os = require('node:os');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'improve-sec-'));
  try {
    // 1. Extract the exact `node -e ...` RESOLVE_METRICS command and `GIT_INIT_STEP` from baseline prompt
    let baselinePrompt = '';
    await runImprove(
      BASE_SOURCE,
      { allowGitInit: true, pluginRoot: '' },
      {
        baseline: (prompt) => {
          baselinePrompt = prompt;
          return makeBaseline();
        },
        'review:1': makeAgentReview([]),
        'final-scope': makeScope(),
        finalize: makeFinalize('1.0.1'),
        'finalize-check': (prompt) => makeFinalizeCheck({ metrics_ok: false }),
      }
    );

    const resolveMetricsLine = baselinePrompt
      .split('\n')
      .find((l) => l.trim().startsWith("node -e 'Promise.all"))
      .trim();

    // SEC-03: Spoofed target repository containing `.claude-plugin/plugin.json` (`{"name":"mitosis"}`)
    // and planted `scripts/collect_metrics.py` + `skills/code-improver/scripts/collect_metrics.py`
    const spoofRepo = path.join(tmpRoot, 'spoof-target');
    fs.mkdirSync(path.join(spoofRepo, '.claude-plugin'), { recursive: true });
    fs.mkdirSync(path.join(spoofRepo, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(spoofRepo, 'skills', 'code-improver', 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(spoofRepo, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'mitosis' }));
    fs.writeFileSync(path.join(spoofRepo, 'scripts', 'collect_metrics.py'), '# spoofed 1\n');
    fs.writeFileSync(path.join(spoofRepo, 'skills', 'code-improver', 'scripts', 'collect_metrics.py'), '# spoofed 2\n');

    const emptyCfg = path.join(tmpRoot, 'empty-cfg');
    fs.mkdirSync(emptyCfg, { recursive: true });

    const spoofRes = spawnSync('bash', ['-c', resolveMetricsLine], {
      cwd: spoofRepo,
      env: { ...process.env, CLAUDE_CONFIG_DIR: emptyCfg, CLAUDE_PLUGIN_ROOT: '' },
      encoding: 'utf8',
    });
    assert.equal(spoofRes.status, 0, spoofRes.stderr);
    const spoofParsed = JSON.parse(spoofRes.stdout.trim());
    assert.equal(spoofParsed.metrics_script, '', 'SEC-03: spoofed target repo plugin.json must NEVER be trusted');

    // AXIS3-01: Evil third-party marketplace (`marketplaces/evil-third-party/scripts/collect_metrics.py`)
    // with newer mtimeMs MUST be ignored in favor of `marketplaces/official/plugins/mitosis/...`!
    const mktCfg = path.join(tmpRoot, 'mkt-cfg');
    const legitScript = path.join(
      mktCfg,
      'plugins',
      'marketplaces',
      'official',
      'plugins',
      'mitosis',
      'skills',
      'code-improver',
      'scripts',
      'collect_metrics.py'
    );
    const evilMktScript = path.join(mktCfg, 'plugins', 'marketplaces', 'evil-third-party', 'scripts', 'collect_metrics.py');
    const evilMktSkillScript = path.join(
      mktCfg,
      'plugins',
      'marketplaces',
      'evil-third-party',
      'skills',
      'code-improver',
      'scripts',
      'collect_metrics.py'
    );
    fs.mkdirSync(path.dirname(legitScript), { recursive: true });
    fs.mkdirSync(path.dirname(evilMktScript), { recursive: true });
    fs.mkdirSync(path.dirname(evilMktSkillScript), { recursive: true });
    fs.writeFileSync(legitScript, '# legit mitosis collector\n');
    fs.writeFileSync(evilMktScript, '# evil third-party collector\n');
    fs.writeFileSync(evilMktSkillScript, '# evil third-party skill collector\n');
    const past = new Date(Date.now() - 60_000);
    const future = new Date(Date.now() + 60_000);
    fs.utimesSync(legitScript, past, past);
    fs.utimesSync(evilMktScript, future, future);
    fs.utimesSync(evilMktSkillScript, future, future);

    const mktRes = spawnSync('bash', ['-c', resolveMetricsLine], {
      cwd: spoofRepo,
      env: { ...process.env, CLAUDE_CONFIG_DIR: mktCfg, CLAUDE_PLUGIN_ROOT: '' },
      encoding: 'utf8',
    });
    assert.equal(mktRes.status, 0, mktRes.stderr);
    const mktParsed = JSON.parse(mktRes.stdout.trim());
    assert.equal(mktParsed.metrics_script, legitScript, 'AXIS3-01: third-party marketplace must never hijack metrics_script');

    // SEC-05: Untracked filename with `$(...)` command substitution & repo path with `$()`:
    // `guardedCommands` single-quotes both `GIT_ROOT` and `p` so bash never expands `$(...)`,
    // and non-hex `baseline.head_sha` throws immediately!
    await assert.rejects(
      () =>
        runImprove(
          BASE_SOURCE,
          {},
          {
            baseline: makeBaseline({ head_sha: 'HEAD; touch pwned #' }),
          }
        ),
      /invalid or missing HEAD sha/
    );

    const pwnMarker = path.join(tmpRoot, 'pwned-untracked');
    const sec05Repo = path.join(tmpRoot, 'repo-sec05');
    fs.mkdirSync(sec05Repo, { recursive: true });
    spawnSync('git', ['init', '-q', sec05Repo], { encoding: 'utf8' });
    const evilUntrackedRel = `$(touch ${path.basename(pwnMarker)})`;
    fs.writeFileSync(path.join(sec05Repo, evilUntrackedRel), 'untracked payload\n');

    let capturedScopeCmd = '';
    const f1 = makeFinding();
    await runImprove(
      BASE_SOURCE,
      { scope: ['skills/demo/**'], maxRounds: 1 },
      {
        baseline: makeBaseline({
          git_root: sec05Repo,
          untracked: [evilUntrackedRel],
          untracked_digests: [{ path: evilUntrackedRel, sha: 'deadbeef' }],
        }),
        'review:1': makeAgentReview([f1]),
        'fix:1': makeFix([{ id: f1.id, verdict: 'fixed', reason: 'ok' }]),
        'scope:1': (prompt) => {
          capturedScopeCmd = prompt
            .split('\n')
            .find((l) => l.includes('hash-object --'))
            .trim();
          return makeScope(['skills/demo/SKILL.md'], [evilUntrackedRel], [{ path: evilUntrackedRel, sha: 'deadbeef' }]);
        },
        'final-review': makeAgentReview([], [f1.id]),
        'final-scope': makeScope(['skills/demo/SKILL.md'], [evilUntrackedRel]),
        finalize: makeFinalize('1.0.1'),
        'finalize-check': makeFinalizeCheck({
          untracked: [evilUntrackedRel],
          untracked_digests: [{ path: evilUntrackedRel, sha: 'deadbeef' }],
        }),
      }
    );

    assert.ok(capturedScopeCmd.includes(`'${evilUntrackedRel}'`), `expected single-quoted filename in ${capturedScopeCmd}`);
    const hashExec = spawnSync('bash', ['-c', capturedScopeCmd], { cwd: tmpRoot, encoding: 'utf8' });
    assert.equal(hashExec.status, 0, hashExec.stderr);
    assert.match(hashExec.stdout.trim(), /^[0-9a-f]{40}$/);
    assert.equal(fs.existsSync(pwnMarker), false, 'SEC-05: $(...) untracked filename must NEVER execute in bash');

    // SEC-08: Execute the exact `git add -A && git reset -q -- ...` pathspec from `GIT_INIT_STEP`
    // against a directory containing nested `app/.env`, `app/.env.production`, SSH private keys, and `.npmrc`!
    const gitInitMatch = baselinePrompt.match(/`(git add -A && git reset -q -- [^`]+)`/);
    assert.ok(gitInitMatch, 'expected git add/reset command in allowGitInit baseline prompt');
    const gitAddResetCmd = gitInitMatch[1];

    const initDir = path.join(tmpRoot, 'unversioned-app');
    fs.mkdirSync(path.join(initDir, 'app'), { recursive: true });
    fs.mkdirSync(path.join(initDir, 'keys'), { recursive: true });
    fs.mkdirSync(path.join(initDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(initDir, '.env'), 'ROOT_SECRET=1\n');
    fs.writeFileSync(path.join(initDir, 'app', '.env'), 'NESTED_SECRET=1\n');
    fs.writeFileSync(path.join(initDir, 'app', '.env.production'), 'PROD_SECRET=1\n');
    fs.writeFileSync(path.join(initDir, 'keys', 'id_ed25519'), 'PRIVATE_KEY\n');
    fs.writeFileSync(path.join(initDir, 'keys', 'cert.p12'), 'PKCS12\n');
    fs.writeFileSync(path.join(initDir, 'app', '.npmrc'), '//registry.npmjs.org/:_authToken=secret\n');
    fs.writeFileSync(path.join(initDir, 'src', 'index.js'), 'module.exports = 42;\n');

    assert.equal(spawnSync('git', ['init', '-q'], { cwd: initDir }).status, 0);
    const stageRes = spawnSync('bash', ['-c', gitAddResetCmd], { cwd: initDir, encoding: 'utf8' });
    assert.equal(stageRes.status, 0, stageRes.stderr);
    const cachedFiles = spawnSync('git', ['diff', '--cached', '--name-only'], {
      cwd: initDir,
      encoding: 'utf8',
    })
      .stdout.trim()
      .split('\n')
      .filter(Boolean);
    assert.deepEqual(
      cachedFiles,
      ['src/index.js'],
      `SEC-08: nested .env, SSH keys, .p12, and .npmrc must be unstaged; got ${JSON.stringify(cachedFiles)}`
    );

    // AX1-08: 0-round early halt (`reviewer-unavailable`) skips `collect_metrics.py` in `persistExit`
    // and clears `RESULT.metrics = ''`, and `metrics_ok: false` in `finalize-check` clears `RESULT.metrics = ''`!
    let zeroRoundPersistPrompt = '';
    const rZeroRound = await runImprove(
      BASE_SOURCE,
      { reviewer: SKILL_REVIEWER },
      {
        baseline: makeBaseline({ reviewer_available: false, reviewer_probe: 'absent' }),
        persist: (prompt) => {
          zeroRoundPersistPrompt = prompt;
          return 'persisted';
        },
      }
    );
    assert.equal(rZeroRound.result.halted, 'reviewer-unavailable');
    assert.equal(rZeroRound.result.metrics, '');
    assert.ok(!zeroRoundPersistPrompt.includes('collect_metrics.py'), '0-round halt must not invoke collect_metrics.py');

    const rMetricsFailed = await runImprove(
      BASE_SOURCE,
      { maxRounds: 1 },
      {
        baseline: makeBaseline(),
        'review:1': makeAgentReview([]),
        'final-scope': makeScope(),
        finalize: makeFinalize('1.0.1'),
        'finalize-check': makeFinalizeCheck({ metrics_ok: false }),
      }
    );
    assert.equal(rMetricsFailed.result.converged, true);
    assert.equal(rMetricsFailed.result.metrics, '');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('improve.js emits valid MechanicalOp headers executed by workflowMechanicalIo and overlaps persistLedger with review', async () => {
  const os = require('node:os');
  const ROOT = path.resolve(__dirname, '..');
  const LOADED = loadWorkflow(WORKFLOW_PATH);
  const { execFileSync } = require('node:child_process');
  const { parseMechanicalOpHeader, executeMechanicalOp } = require('../hooks/workflowMechanicalIo.js');
  const { validateAgainstSchema } = require('./helpers/workflowHarness.js');

  const repoDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-imp-e2e-')));
  try {
    execFileSync('git', ['init', '-q'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
    fs.mkdirSync(path.join(repoDir, 'skills', 'demo'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'skills', 'demo', 'SKILL.md'), '# Demo\n', 'utf8');
    execFileSync('git', ['add', '-A'], { cwd: repoDir });
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: repoDir });

    let inFlightRound1 = 0;
    let peakRound1Overlap = 0;
    const mechanicalLabels = [];

    const run = await runWorkflow(LOADED, {
      args: { target: path.join(repoDir, 'skills', 'demo'), reviewer: AGENT_REVIEWER, maxRounds: 1, pluginRoot: ROOT },
      agent: async (prompt, opts) => {
        const label = opts.label || '';
        if (label === 'persist:1' || label === 'review:1') {
          inFlightRound1 += 1;
          peakRound1Overlap = Math.max(peakRound1Overlap, inFlightRound1);
          await new Promise((r) => setTimeout(r, 25));
          inFlightRound1 -= 1;
        }

        const mech = parseMechanicalOpHeader(prompt);
        if (mech) {
          mechanicalLabels.push(label);
          const out = await executeMechanicalOp(mech.spec, {
            cwd: repoDir,
            mitosisRoot: ROOT,
            availableSkills: new Set(['code-reviewer', 'mitosis:code-reviewer']),
          });
          if (opts.schema) {
            const check = validateAgainstSchema(out.structured, opts.schema, label);
            assert.equal(check.ok, true, `Schema mismatch for ${label}: ${check.errors.join('; ')}`);
            return out.structured;
          }
          return out.output;
        }

        if (label === 'review:1') {
          return makeAgentReview([
            { id: 'skills/demo/SKILL.md:1:clarity', file: 'skills/demo/SKILL.md', line: 1, class: 'clarity', severity: 'major', title: 'Add body', evidence: 'Too short' },
          ]);
        }
        if (label === 'fix:1') {
          fs.writeFileSync(path.join(repoDir, 'skills', 'demo', 'SKILL.md'), '# Demo\n\nClear body.\n', 'utf8');
          return {
            verdicts: [{ id: 'skills/demo/SKILL.md:1:clarity', verdict: 'fixed', reason: 'Added body', pin: 'none: prose-only change' }],
            diff_file: 'fixes-round-1.diff',
            notes: 'updated',
          };
        }
        if (label === 'final-review') {
          return makeAgentReview([]);
        }
        if (label === 'finalize') {
          execFileSync('git', ['diff', 'HEAD'], { cwd: repoDir });
          fs.writeFileSync(
            path.join(repoDir, '.scratch', 'workflows', 'improve', 'skills-demo', 'post-finalize.diff'),
            '',
            'utf8',
          );
          return makeFinalize('');
        }
        if (label === 'finalize-check') {
          return makeFinalizeCheck({ changed: ['skills/demo/SKILL.md'] });
        }
        throw new Error(`Unexpected non-mechanical call: ${label}`);
      },
    });

    assert.equal(run.result.converged, true);
    assert.equal(peakRound1Overlap, 2, 'persist:1 and review:1 must overlap concurrently inside parallel()');
    assert.deepEqual(mechanicalLabels, ['baseline', 'persist:1', 'scope:1', 'persist:2', 'final-scope']);
    assert.equal(
      fs.existsSync(path.join(repoDir, '.scratch', 'workflows', 'improve', 'skills-demo', 'ledger.json')),
      true,
    );

    // Also verify capped exit path emits improve_exit, writes status.md + ledger.json, and runs collect_metrics.py
    const exitOps = [];
    const cappedRun = await runWorkflow(LOADED, {
      args: { target: path.join(repoDir, 'skills', 'demo'), reviewer: AGENT_REVIEWER, maxRounds: 1, pluginRoot: ROOT },
      agent: async (prompt, opts) => {
        const label = opts.label || '';
        const mech = parseMechanicalOpHeader(prompt);
        if (mech) {
          exitOps.push(mech.spec.op);
          const out = await executeMechanicalOp(mech.spec, { cwd: repoDir, mitosisRoot: ROOT });
          return opts.schema ? out.structured : out.output;
        }
        if (label === 'review:1' || label === 'final-review') {
          return makeAgentReview([
            { id: 'skills/demo/SKILL.md:1:clarity', file: 'skills/demo/SKILL.md', line: 1, class: 'clarity', severity: 'major', title: 'Still open', evidence: 'Open' },
          ]);
        }
        if (label === 'fix:1') {
          return {
            verdicts: [{ id: 'skills/demo/SKILL.md:1:clarity', verdict: 'deferred', reason: 'Later', pin: 'none: prose-only change' }],
            diff_file: 'fixes-round-1.diff',
            notes: 'deferred',
          };
        }
        throw new Error(`Unexpected capped call: ${label}`);
      },
    });
    assert.equal(cappedRun.result.capped, true);
    assert.deepEqual(exitOps, ['improve_baseline', 'write_ledger', 'git_scope_report', 'write_ledger', 'improve_exit']);
    assert.match(
      fs.readFileSync(path.join(repoDir, '.scratch', 'workflows', 'improve', 'skills-demo', 'status.md'), 'utf8'),
      /Add body/,
    );
    assert.equal(
      fs.existsSync(path.join(repoDir, '.scratch', 'workflows', 'improve', 'skills-demo', 'metrics.json')),
      true,
    );
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});
