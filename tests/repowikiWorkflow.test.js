'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');

const { loadWorkflow, runWorkflow } = require('./helpers/workflowHarness');
const { parseMechanicalOpHeader } = require('../hooks/workflowMechanicalIo');

const WORKFLOW_PATH = path.resolve(__dirname, '..', 'workflows', 'repowiki-sync.js');

function makePreflight(overrides = {}) {
  return {
    status: 'ready',
    root: '/repo',
    wikiDir: '/repo/repowiki',
    mode: 'init',
    gitHead: 'aaaa1111bbbb2222cccc3333dddd4444eeee5555',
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
    ...overrides,
  };
}

function makePlan(pages = null, deletePages = []) {
  return {
    pages: pages || [
      {
        path: '/repowiki/quickstart.md',
        title: 'Quickstart',
        purpose: 'Task-routing entry map.',
        seedPaths: ['package.json', 'src/index.js'],
        relatedPages: ['/repowiki/architecture/runtime.md'],
        instructions: 'Route readers by task.',
      },
      {
        path: '/repowiki/architecture/runtime.md',
        title: 'Runtime Architecture',
        purpose: 'End-to-end request lifecycle and invariants.',
        seedPaths: ['src/index.js'],
        relatedPages: ['/repowiki/quickstart.md'],
        instructions: 'Synthesize lifecycle and contract surface.',
      },
    ],
    deletePages,
  };
}

function makeWorkerSub(pagePath) {
  return {
    path: pagePath,
    summary: `Wrote ${pagePath}`,
    confirmedClaimIds: [],
    claims: [
      {
        statement: `${pagePath} contract holds.`,
        evidence: [{ resource: 'repo://src/index.js#L1-L10' }],
      },
    ],
    retractedClaimIds: [],
  };
}

test('parseRepowikiArgs handles CLI flags (--init, --update, --lang, --path, --code-map, positional message) and JSON/object forms', async () => {
  const loaded = loadWorkflow(WORKFLOW_PATH);
  const parseRepowikiArgs = loaded.extractFunction('parseRepowikiArgs');

  const cli = parseRepowikiArgs('--update "refresh auth flow" --lang zh-CN --path packages/core --code-map .scratch/codemap/index.md');
  assert.equal(cli.mode, 'update');
  assert.equal(cli.message, 'refresh auth flow');
  assert.equal(cli.lang, 'zh-CN');
  assert.equal(cli.path, 'packages/core');
  assert.equal(cli.codeMap, '.scratch/codemap/index.md');

  const initCli = parseRepowikiArgs('--init');
  assert.equal(initCli.mode, 'init');

  const obj = parseRepowikiArgs({ mode: 'init', lang: 'en', target: 'srv', codeMap: '../escape.md' });
  assert.equal(obj.path, 'srv');

  // Verify --code-map traversal is scrubbed while valid codeMap reaches Plan and Author prompts
  const seenPrompts = [];
  const run = await runWorkflow(WORKFLOW_PATH, {
    args: { mode: 'init', codeMap: '.scratch/codemap/index.md' },
    agent: async (prompt, opts) => {
      seenPrompts.push({ label: opts.label, prompt });
      const mech = parseMechanicalOpHeader(prompt);
      if (mech && mech.spec.op === 'repowiki_preflight') return makePreflight();
      if (opts.label === 'plan') return makePlan();
      if (opts.phase === 'Author') return makeWorkerSub(opts.label);
      if (mech && mech.spec.op === 'repowiki_finalize') {
        return { ok: true, pageCount: 2, claimCount: 2, deletedCount: 0, gitHead: 'aaaa', language: 'en' };
      }
      throw new Error(`Unexpected call ${opts.label}`);
    },
  });

  assert.equal(run.result.status, 'complete');
  assert.equal(run.result.pageCount, 2);
  const planPrompt = seenPrompts.find((p) => p.label === 'plan').prompt;
  const authorPrompt = seenPrompts.find((p) => p.label === '/repowiki/architecture/runtime.md').prompt;
  assert.match(planPrompt, /\.scratch\/codemap\/index\.md/);
  assert.match(authorPrompt, /\.scratch\/codemap\/index\.md/);
});

test('noop preflight short-circuits with zero Plan or Author dispatches', async () => {
  const calls = [];
  const run = await runWorkflow(WORKFLOW_PATH, {
    args: '--update',
    agent: async (prompt, opts) => {
      calls.push(opts.label);
      const mech = parseMechanicalOpHeader(prompt);
      assert.equal(mech.spec.op, 'repowiki_preflight');
      return makePreflight({
        status: 'noop',
        mode: 'update',
        existingPages: ['/repowiki/quickstart.md'],
      });
    },
  });

  assert.equal(run.result.status, 'noop');
  assert.deepEqual(calls, ['preflight']);
});

test('budget exhaustion stops cleanly before Plan', async () => {
  const run = await runWorkflow(WORKFLOW_PATH, {
    args: '--init',
    budget: { total: 5000, spent: 4000 },
    agent: async (prompt) => {
      const mech = parseMechanicalOpHeader(prompt);
      if (mech && mech.spec.op === 'repowiki_preflight') return makePreflight();
      throw new Error('Should not dispatch LLM phases when budget is exhausted');
    },
  });
  assert.ok(run.result.error);
  assert.match(run.result.error, /budget/i);
});

test('unregistered mitosis:wiki-writer falls back deterministically in Wave 2, and Verify runs 1 targeted repair wave on pageErrors before succeeding or failing closed', async () => {
  // Case A: unregistered agent fallback + 1 repair wave succeeds
  let finalizeCalls = 0;
  const repairPrompts = [];
  const runOk = await runWorkflow(WORKFLOW_PATH, {
    args: { mode: 'init', lang: 'en' },
    agent: async (prompt, opts) => {
      const mech = parseMechanicalOpHeader(prompt);
      if (mech && mech.spec.op === 'repowiki_preflight') return makePreflight();
      if (opts.label === 'plan') return makePlan();
      if (opts.agentType === 'mitosis:wiki-writer') {
        return { __throw: 'Unknown agent type: mitosis:wiki-writer' };
      }
      if (opts.phase === 'Author') {
        assert.ok(Array.isArray(opts.disallowedTools));
        assert.ok(opts.disallowedTools.includes('Bash'));
        return makeWorkerSub(opts.label);
      }
      if (mech && mech.spec.op === 'repowiki_finalize') {
        finalizeCalls += 1;
        if (finalizeCalls === 1) {
          return {
            ok: false,
            errors: [],
            pageErrors: [
              {
                path: '/repowiki/architecture/runtime.md',
                errors: ['Broken wiki link "missing.md"'],
              },
            ],
          };
        }
        return { ok: true, pageCount: 2, claimCount: 2, deletedCount: 0, gitHead: 'aaaa', language: 'en' };
      }
      if (opts.phase === 'Verify') {
        repairPrompts.push({ label: opts.label, prompt });
        return makeWorkerSub('/repowiki/architecture/runtime.md');
      }
      throw new Error(`Unexpected call: ${opts.phase}/${opts.label}`);
    },
  });

  assert.equal(runOk.result.status, 'complete');
  assert.equal(runOk.result.writerAgentResolved, false);
  assert.equal(finalizeCalls, 2);
  assert.equal(repairPrompts.length, 1);
  assert.match(repairPrompts[0].prompt, /Broken wiki link "missing\.md"/);

  // Case B: persistent validation failure after 1 repair wave fails closed
  const runFail = await runWorkflow(WORKFLOW_PATH, {
    args: { mode: 'init' },
    agent: async (prompt, opts) => {
      const mech = parseMechanicalOpHeader(prompt);
      if (mech && mech.spec.op === 'repowiki_preflight') return makePreflight();
      if (opts.label === 'plan') return makePlan();
      if (mech && mech.spec.op === 'repowiki_finalize') {
        return {
          ok: false,
          errors: [],
          pageErrors: [{ path: '/repowiki/quickstart.md', errors: ['Still missing OKF type'] }],
        };
      }
      if (opts.phase === 'Author' || opts.phase === 'Verify') return makeWorkerSub(opts.label.replace(/^repair:/, ''));
      throw new Error(`Unexpected call ${opts.label}`);
    },
  });

  assert.equal(runFail.result.status, 'failed');
  assert.ok(runFail.result.error);
  assert.equal(runFail.result.pageErrors.length, 1);
});

test('end-to-end repowiki-sync.js wired to real executeMechanicalOp initializes repowiki/ and short-circuits subsequent update to noop', async (t) => {
  const fs = require('node:fs');
  const os = require('node:os');
  const { execFileSync } = require('node:child_process');
  const { executeMechanicalOp } = require('../hooks/workflowMechanicalIo');

  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-rw-e2e-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'index.js'), 'export const VERSION = "1.0.0";\nexport function boot() { return VERSION; }\n', 'utf8');
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir });

  const initRun = await runWorkflow(WORKFLOW_PATH, {
    args: { mode: 'init', path: dir, lang: 'en' },
    agent: async (prompt, opts) => {
      const mech = parseMechanicalOpHeader(prompt);
      if (mech) {
        const res = await executeMechanicalOp(mech.spec, { cwd: dir });
        return res.structured;
      }
      if (opts.label === 'plan') {
        return makePlan();
      }
      if (opts.phase === 'Author') {
        const rel = opts.label.replace(/^\//, '');
        const abs = path.join(dir, rel);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        if (opts.label === '/repowiki/quickstart.md') {
          fs.writeFileSync(
            abs,
            '---\ntype: Quickstart\ntitle: Quickstart\ndescription: Entry map.\ntags: [core]\n---\n\n# Quickstart\n\nSee [Runtime Architecture](architecture/runtime.md).\n',
            'utf8',
          );
        } else {
          fs.writeFileSync(
            abs,
            '---\ntype: Architecture\ntitle: Runtime Architecture\ndescription: Lifecycle.\ntags: [runtime]\n---\n\n# Runtime Architecture\n\nBack to [Quickstart](../quickstart.md).\n',
            'utf8',
          );
        }
        return {
          path: opts.label,
          summary: `Authored ${opts.label}`,
          confirmedClaimIds: [],
          claims: [
            {
              statement: 'boot returns VERSION 1.0.0.',
              evidence: [{ resource: 'repo://src/index.js#L1-L2' }],
            },
          ],
          retractedClaimIds: [],
        };
      }
      throw new Error(`Unexpected call ${opts.label}`);
    },
  });

  assert.equal(initRun.result.status, 'complete');
  assert.equal(initRun.result.pageCount, 2);
  assert.equal(initRun.result.claimCount, 2);
  assert.ok(fs.existsSync(path.join(dir, 'repowiki', 'index.md')));
  assert.ok(fs.existsSync(path.join(dir, 'repowiki', '.page-manifest.json')));

  execFileSync('git', ['add', 'repowiki'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '-m', 'docs: add repowiki'], { cwd: dir });

  const updateRun = await runWorkflow(WORKFLOW_PATH, {
    args: { path: dir },
    agent: async (prompt) => {
      const mech = parseMechanicalOpHeader(prompt);
      if (mech) {
        const res = await executeMechanicalOp(mech.spec, { cwd: dir });
        return res.structured;
      }
      throw new Error('Expected zero LLM dispatches on clean update');
    },
  });
  assert.equal(updateRun.result.status, 'noop');
  assert.equal(updateRun.result.pageCount, 2);
});

test('folded-02 regressions: normalizeWikiPageKey drops reserved/dotfile/non-.md planner paths before Author and init auto-prepends quickstart.md', async () => {
  const seenAuthorLabels = [];
  const run = await runWorkflow(WORKFLOW_PATH, {
    args: { mode: 'init', lang: 'en' },
    agent: async (prompt, opts) => {
      const mech = parseMechanicalOpHeader(prompt);
      if (mech && mech.spec.op === 'repowiki_preflight') return makePreflight();
      if (opts.label === 'plan') {
        return {
          pages: [
            { path: '/repowiki/INSTRUCTIONS.md', title: 'Bad1', purpose: 'Reserved' },
            { path: '/repowiki/index.md', title: 'Bad2', purpose: 'Reserved' },
            { path: '/repowiki/architecture/index.md', title: 'Bad3', purpose: 'Reserved' },
            { path: '/repowiki/log.md', title: 'Bad4', purpose: 'Reserved' },
            { path: '/repowiki/.claims/secret.md', title: 'Bad5', purpose: 'Dotdir' },
            { path: '/repowiki/architecture/noext', title: 'Bad6', purpose: 'No .md' },
            { path: '/repowiki/architecture/runtime.md', title: 'Runtime', purpose: 'Valid domain page' },
          ],
          deletePages: ['/repowiki/INSTRUCTIONS.md', '/repowiki/index.md'],
        };
      }
      if (opts.phase === 'Author') {
        seenAuthorLabels.push(opts.label);
        return makeWorkerSub(opts.label);
      }
      if (mech && mech.spec.op === 'repowiki_finalize') {
        assert.deepEqual(
          mech.spec.plan.pages.map((p) => p.path),
          ['/repowiki/quickstart.md', '/repowiki/architecture/runtime.md'],
        );
        assert.deepEqual(mech.spec.plan.deletePages, []);
        return { ok: true, pageCount: 2, claimCount: 2, deletedCount: 0, gitHead: 'aaaa', language: 'en' };
      }
      throw new Error(`Unexpected call ${opts.label}`);
    },
  });

  assert.equal(run.result.status, 'complete');
  assert.deepEqual(seenAuthorLabels, ['/repowiki/quickstart.md', '/repowiki/architecture/runtime.md']);
});
