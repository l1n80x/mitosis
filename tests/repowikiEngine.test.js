'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const {
  withMechanicalOp,
  parseMechanicalOpHeader,
  executeMechanicalOp,
} = require('../hooks/workflowMechanicalIo.js');

function makeRepo(prefix = 'mitosis-repowiki-eng-') {
  const raw = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const dir = fs.realpathSync(raw);
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });

  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  const authLines = [
    '// line 1',
    '// line 2',
    'export function verifyToken(token) {',
    '  if (!token) throw new Error("missing token");',
    '  return token.startsWith("tok_");',
    '}',
    '// tail 1',
    '// tail 2',
  ];
  fs.writeFileSync(path.join(dir, 'src', 'auth.js'), authLines.join('\n') + '\n', 'utf8');
  fs.writeFileSync(path.join(dir, '.env'), 'SECRET_KEY=live-secret\n', 'utf8');
  fs.writeFileSync(path.join(dir, '.env.example'), 'SECRET_KEY=placeholder\n', 'utf8');
  fs.writeFileSync(path.join(dir, '.repowikiignore'), 'ignored/**\n', 'utf8');
  fs.mkdirSync(path.join(dir, 'ignored'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'ignored', 'skip.js'), 'export const x = 1;\n', 'utf8');

  execFileSync('git', ['add', 'src/auth.js', '.env.example', '.repowikiignore', 'ignored/skip.js'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '-m', 'initial commit'], { cwd: dir });
  const headSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
  return { dir, headSha };
}

test('parseMechanicalOpHeader recognizes repowiki_preflight and repowiki_finalize', () => {
  const pre = parseMechanicalOpHeader(
    withMechanicalOp({ op: 'repowiki_preflight', targetDir: '/tmp/x', mode: 'init' }, 'fallback'),
  );
  assert.ok(pre);
  assert.equal(pre.spec.op, 'repowiki_preflight');

  const fin = parseMechanicalOpHeader(
    withMechanicalOp({ op: 'repowiki_finalize', targetDir: '/tmp/x', mode: 'init' }, 'fallback'),
  );
  assert.ok(fin);
  assert.equal(fin.spec.op, 'repowiki_finalize');
});

test('init preflight + finalize persists OKF pages, .claims, index.md, .page-manifest.json, .last-update.json and preserves INSTRUCTIONS.md', async (t) => {
  const { dir, headSha } = makeRepo();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.mkdirSync(path.join(dir, 'repowiki'), { recursive: true });
  const instructionsText = '# Wiki Brief\n\nLanguage: zh-CN\nFocus on public contracts.\n';
  fs.writeFileSync(path.join(dir, 'repowiki', 'INSTRUCTIONS.md'), instructionsText, 'utf8');

  const pre = await executeMechanicalOp({
    op: 'repowiki_preflight',
    targetDir: dir,
    mode: 'init',
  }, { cwd: dir });

  assert.equal(pre.structured.status, 'ready');
  assert.equal(pre.structured.mode, 'init');
  assert.equal(pre.structured.gitHead, headSha);
  assert.equal(pre.structured.language, 'zh-CN');
  assert.equal(pre.structured.instructions, instructionsText);

  // Author two pages on disk (quickstart + architecture/auth.md)
  fs.mkdirSync(path.join(dir, 'repowiki', 'architecture'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'repowiki', 'quickstart.md'),
    [
      '---',
      'type: Quickstart',
      'title: 快速导航',
      'description: 仓库架构与鉴权入口导航。',
      'tags: [quickstart, auth]',
      '---',
      '',
      '# 快速导航',
      '',
      '详见 [鉴权契约](architecture/auth.md#token-contract) 与环境变量模板 [`.env.example`](../.env.example)。',
      '',
    ].join('\n'),
    'utf8',
  );
  fs.writeFileSync(
    path.join(dir, 'repowiki', 'architecture', 'auth.md'),
    [
      '---',
      'type: Architecture',
      'title: 鉴权契约',
      'description: 令牌校验边界与环境变量配置。',
      'tags: [auth, security]',
      'custom_owner: platform-team',
      '---',
      '',
      '# 鉴权契约',
      '',
      '## Token Contract',
      '',
      '`verifyToken` 校验 `tok_` 前缀并在空值时抛错。返回 [快速导航](../quickstart.md)。',
      '',
    ].join('\n'),
    'utf8',
  );

  const plan = {
    pages: [
      { path: '/repowiki/quickstart.md', title: '快速导航', purpose: 'Task routing' },
      { path: '/repowiki/architecture/auth.md', title: '鉴权契约', purpose: 'Auth contract' },
    ],
  };

  const fin = await executeMechanicalOp({
    op: 'repowiki_finalize',
    targetDir: dir,
    mode: 'init',
    gitHead: headSha,
    language: pre.structured.language,
    instructionsSha256: pre.structured.instructionsSha256,
    plan,
    submissions: [
      {
        path: '/repowiki/quickstart.md',
        claims: [
          {
            statement: 'Environment variable placeholders are declared in .env.example.',
            evidence: [{ resource: 'repo://.env.example#L1-L1' }],
          },
        ],
      },
      {
        path: '/repowiki/architecture/auth.md',
        claims: [
          {
            statement: 'verifyToken rejects empty tokens and requires the tok_ prefix.',
            evidence: [{ resource: 'repo://src/auth.js#L3-L6' }],
          },
        ],
      },
    ],
  }, { cwd: dir });

  assert.equal(fin.structured.ok, true);
  assert.equal(fin.structured.pageCount, 2);
  assert.equal(fin.structured.claimCount, 2);

  // Verify deterministic index.md files, manifest, claims sidecars, frontmatter preservation, and INSTRUCTIONS untouched
  assert.equal(fs.readFileSync(path.join(dir, 'repowiki', 'INSTRUCTIONS.md'), 'utf8'), instructionsText);
  const rootIndex = fs.readFileSync(path.join(dir, 'repowiki', 'index.md'), 'utf8');
  assert.match(rootIndex, /okf_version:\s*"0\.2"/);
  assert.match(rootIndex, /quickstart\.md/);
  assert.ok(fs.existsSync(path.join(dir, 'repowiki', 'architecture', 'index.md')));

  const authMd = fs.readFileSync(path.join(dir, 'repowiki', 'architecture', 'auth.md'), 'utf8');
  assert.match(authMd, /custom_owner:\s*platform-team/);
  assert.match(authMd, /generated:/);

  const authClaims = JSON.parse(
    fs.readFileSync(path.join(dir, 'repowiki', '.claims', 'architecture', 'auth.json'), 'utf8'),
  );
  assert.equal(authClaims.schemaVersion, 1);
  assert.equal(authClaims.claims.length, 1);
  assert.equal(authClaims.claims[0].evidence[0].resource, 'repo://src/auth.js#L3-L6');

  const manifest = JSON.parse(
    fs.readFileSync(path.join(dir, 'repowiki', '.page-manifest.json'), 'utf8'),
  );
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.pages['/repowiki/architecture/auth.md'].gitHead, headSha);

  // Commit repowiki so working tree is clean, then verify update preflight short-circuits to noop
  execFileSync('git', ['add', 'repowiki'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '-m', 'docs: add repowiki'], { cwd: dir });

  const noopPre = await executeMechanicalOp({
    op: 'repowiki_preflight',
    targetDir: dir,
    mode: 'update',
  }, { cwd: dir });
  assert.equal(noopPre.structured.status, 'noop');
});

test('line-range relocation survives earlier line insertions without false stale issues, while real span edits mark stale', async (t) => {
  const { dir, headSha } = makeRepo();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.mkdirSync(path.join(dir, 'repowiki'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'repowiki', 'quickstart.md'),
    '---\ntype: Quickstart\ntitle: Quickstart\ndescription: Entry.\ntags: [core]\n---\n\n# Quickstart\n\nAuth in `src/auth.js`.\n',
    'utf8',
  );

  await executeMechanicalOp({
    op: 'repowiki_finalize',
    targetDir: dir,
    mode: 'init',
    gitHead: headSha,
    language: 'en',
    plan: { pages: [{ path: '/repowiki/quickstart.md', title: 'Quickstart', purpose: 'Entry' }] },
    submissions: [
      {
        path: '/repowiki/quickstart.md',
        claims: [
          {
            statement: 'verifyToken requires tok_ prefix.',
            evidence: [{ resource: 'repo://src/auth.js#L3-L6' }],
          },
        ],
      },
    ],
  }, { cwd: dir });

  // Insert 4 lines above verifyToken without changing verifyToken itself
  const orig = fs.readFileSync(path.join(dir, 'src', 'auth.js'), 'utf8');
  fs.writeFileSync(
    path.join(dir, 'src', 'auth.js'),
    '// banner A\n// banner B\n// banner C\n// banner D\n' + orig,
    'utf8',
  );
  execFileSync('git', ['add', 'src/auth.js', 'repowiki'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '-m', 'chore: add header comments'], { cwd: dir });

  const shiftedPre = await executeMechanicalOp({
    op: 'repowiki_preflight',
    targetDir: dir,
    mode: 'update',
  }, { cwd: dir });

  // File changed so status is ready, but the Claim itself relocated cleanly to #L7-L10 with 0 claimIssues!
  assert.equal(shiftedPre.structured.status, 'ready');
  assert.deepEqual(shiftedPre.structured.claimIssues, []);
  const qsClaims = shiftedPre.structured.claimsByPage['/repowiki/quickstart.md'].allClaims;
  assert.equal(qsClaims[0].evidence[0], 'repo://src/auth.js#L7-L10');

  // Now actually mutate verifyToken's body so the span goes stale
  const updated = fs.readFileSync(path.join(dir, 'src', 'auth.js'), 'utf8').replace('tok_', 'bearer_');
  fs.writeFileSync(path.join(dir, 'src', 'auth.js'), updated, 'utf8');

  const stalePre = await executeMechanicalOp({
    op: 'repowiki_preflight',
    targetDir: dir,
    mode: 'update',
  }, { cwd: dir });
  assert.equal(stalePre.structured.claimIssues.length, 1);
  assert.equal(stalePre.structured.claimIssues[0].kind, 'stale');
  assert.equal(stalePre.structured.claimIssues[0].page, '/repowiki/quickstart.md');
});

test('finalize rejects broken links/anchors, root-absolute hrefs, secret/ignored/symlink evidence, missing stale decisions, and INSTRUCTIONS mutation without corrupting state', async (t) => {
  const { dir, headSha } = makeRepo();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // Create symlink inside src pointing outside
  fs.symlinkSync(path.join(dir, 'src', 'auth.js'), path.join(dir, 'src', 'link.js'));

  fs.mkdirSync(path.join(dir, 'repowiki'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'repowiki', 'quickstart.md'),
    [
      '---',
      'title: Missing Type Field',
      '---',
      '',
      '# Quickstart',
      '',
      'Bad root link [abs](/repowiki/other.md), missing file [dead](missing.md), and bad anchor [anc](quickstart.md#nope).',
      '',
    ].join('\n'),
    'utf8',
  );

  const badFin = await executeMechanicalOp({
    op: 'repowiki_finalize',
    targetDir: dir,
    mode: 'init',
    gitHead: headSha,
    language: 'en',
    plan: { pages: [{ path: '/repowiki/quickstart.md', title: 'Quickstart', purpose: 'Entry' }] },
    submissions: [
      {
        path: '/repowiki/quickstart.md',
        claims: [
          { statement: 'Reads secret', evidence: [{ resource: 'repo://.env#L1-L1' }] },
          { statement: 'Reads ignored', evidence: [{ resource: 'repo://ignored/skip.js#L1-L1' }] },
          { statement: 'Reads symlink', evidence: [{ resource: 'repo://src/link.js#L1-L1' }] },
          { statement: 'Out of bounds', evidence: [{ resource: 'repo://src/auth.js#L1-L999' }] },
        ],
      },
    ],
  }, { cwd: dir });

  assert.equal(badFin.structured.ok, false);
  assert.equal(badFin.structured.pageErrors.length, 1);
  const errs = badFin.structured.pageErrors[0].errors.join('\n');
  assert.match(errs, /type/i);
  assert.match(errs, /root-absolute|\/repowiki\/other\.md/i);
  assert.match(errs, /missing\.md/i);
  assert.match(errs, /#nope/i);
  assert.match(errs, /\.env/);
  assert.match(errs, /ignored\/skip\.js/);
  assert.match(errs, /link\.js/);
  assert.match(errs, /L1-L999|range|bounds/i);

  // Durable state files were NOT created on failed validation
  assert.equal(fs.existsSync(path.join(dir, 'repowiki', '.page-manifest.json')), false);
  assert.equal(fs.existsSync(path.join(dir, 'repowiki', '.claims')), false);
});

test('update reconciliation enforces explicit stale Claim decisions, protects INSTRUCTIONS.md and quickstart.md, and ignores code-fenced links', async (t) => {
  const { dir, headSha } = makeRepo();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.mkdirSync(path.join(dir, 'repowiki'), { recursive: true });
  const brief = '# Brief\nKeep concise.\n';
  fs.writeFileSync(path.join(dir, 'repowiki', 'INSTRUCTIONS.md'), brief, 'utf8');
  fs.writeFileSync(
    path.join(dir, 'repowiki', 'quickstart.md'),
    [
      '---',
      'type: Quickstart',
      'title: Quickstart',
      'description: Entry',
      'tags: [core]',
      '---',
      '',
      '# Quickstart',
      '',
      '```markdown',
      'Example fenced link [not real](/repowiki/does-not-exist.md)',
      '```',
      '',
      'Inline code `[also fake](/repowiki/fake.md)` is ignored.',
      '',
    ].join('\n'),
    'utf8',
  );

  const pre1 = await executeMechanicalOp({ op: 'repowiki_preflight', targetDir: dir, mode: 'init' }, { cwd: dir });
  const fin1 = await executeMechanicalOp({
    op: 'repowiki_finalize',
    targetDir: dir,
    mode: 'init',
    gitHead: headSha,
    language: 'en',
    instructionsSha256: pre1.structured.instructionsSha256,
    plan: { pages: [{ path: '/repowiki/quickstart.md', title: 'Quickstart', purpose: 'Entry' }] },
    submissions: [
      {
        path: '/repowiki/quickstart.md',
        claims: [
          {
            statement: 'verifyToken requires tok_ prefix.',
            evidence: [{ resource: 'repo://src/auth.js#L3-L6' }],
          },
        ],
      },
    ],
  }, { cwd: dir });
  assert.equal(fin1.structured.ok, true);

  // Mutate auth.js so the Claim goes stale
  const authPath = path.join(dir, 'src', 'auth.js');
  fs.writeFileSync(authPath, fs.readFileSync(authPath, 'utf8').replace('tok_', 'key_'), 'utf8');

  const pre2 = await executeMechanicalOp({ op: 'repowiki_preflight', targetDir: dir, mode: 'update' }, { cwd: dir });
  assert.equal(pre2.structured.claimIssues.length, 1);
  const staleId = pre2.structured.claimIssues[0].claimId;

  // 1. Omitting decision for stale Claim fails validation
  const missingDecision = await executeMechanicalOp({
    op: 'repowiki_finalize',
    targetDir: dir,
    mode: 'update',
    gitHead: headSha,
    language: 'en',
    instructionsSha256: pre2.structured.instructionsSha256,
    plan: { pages: [{ path: '/repowiki/quickstart.md', title: 'Quickstart', purpose: 'Entry' }] },
    submissions: [{ path: '/repowiki/quickstart.md', claims: [] }],
  }, { cwd: dir });
  assert.equal(missingDecision.structured.ok, false);
  assert.match(missingDecision.structured.pageErrors[0].errors.join('\n'), new RegExp(staleId));

  // 2. Attempting to delete quickstart.md fails validation
  const delQuickstart = await executeMechanicalOp({
    op: 'repowiki_finalize',
    targetDir: dir,
    mode: 'update',
    gitHead: headSha,
    language: 'en',
    instructionsSha256: pre2.structured.instructionsSha256,
    plan: { pages: [], deletePages: ['/repowiki/quickstart.md'] },
    submissions: [],
  }, { cwd: dir });
  assert.equal(delQuickstart.structured.ok, false);
  assert.match(delQuickstart.structured.errors.join('\n'), /quickstart\.md cannot be deleted/);

  // 3. Mutating INSTRUCTIONS.md mid-run fails validation
  fs.writeFileSync(path.join(dir, 'repowiki', 'INSTRUCTIONS.md'), '# Tampered\n', 'utf8');
  const tampered = await executeMechanicalOp({
    op: 'repowiki_finalize',
    targetDir: dir,
    mode: 'update',
    gitHead: headSha,
    language: 'en',
    instructionsSha256: pre2.structured.instructionsSha256,
    plan: { pages: [{ path: '/repowiki/quickstart.md', title: 'Quickstart', purpose: 'Entry' }] },
    submissions: [
      {
        path: '/repowiki/quickstart.md',
        claims: [
          {
            id: staleId,
            statement: 'verifyToken requires key_ prefix.',
            evidence: [{ resource: 'repo://src/auth.js#L3-L6' }],
          },
        ],
      },
    ],
  }, { cwd: dir });
  assert.equal(tampered.structured.ok, false);
  assert.match(tampered.structured.errors.join('\n'), /INSTRUCTIONS\.md/);

  // Restore INSTRUCTIONS.md and submit explicit Claim update -> succeeds!
  fs.writeFileSync(path.join(dir, 'repowiki', 'INSTRUCTIONS.md'), brief, 'utf8');
  const fin2 = await executeMechanicalOp({
    op: 'repowiki_finalize',
    targetDir: dir,
    mode: 'update',
    gitHead: headSha,
    language: 'en',
    instructionsSha256: pre2.structured.instructionsSha256,
    plan: { pages: [{ path: '/repowiki/quickstart.md', title: 'Quickstart', purpose: 'Entry' }] },
    submissions: [
      {
        path: '/repowiki/quickstart.md',
        claims: [
          {
            id: staleId,
            statement: 'verifyToken requires key_ prefix.',
            evidence: [{ resource: 'repo://src/auth.js#L3-L6' }],
          },
        ],
      },
    ],
  }, { cwd: dir });
  assert.equal(fin2.structured.ok, true);
  assert.equal(fin2.structured.claimCount, 1);
});

test('folded-01 regressions: blocks *secret*/*credentials* source names, guards metadata/.claims symlinks, and prunes stale subdirectory index.md on deletePages', async (t) => {
  const { dir, headSha } = makeRepo();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(path.join(dir, 'src', 'secrets.js'), 'export const k = "x";\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'src', 'credentials.ts'), 'export const c = "y";\n', 'utf8');

  fs.mkdirSync(path.join(dir, 'repowiki', 'legacy'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'repowiki', 'quickstart.md'),
    '---\ntype: Quickstart\ntitle: Quickstart\n---\n# Quickstart\nCore.\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(dir, 'repowiki', 'legacy', 'old.md'),
    '---\ntype: Reference\ntitle: Old\n---\n# Old\nLegacy.\n',
    'utf8',
  );

  // 1. Unconditional *secret* and *credentials* blocking
  const secretAttempt = await executeMechanicalOp({
    op: 'repowiki_finalize',
    targetDir: dir,
    mode: 'init',
    gitHead: headSha,
    language: 'en',
    plan: {
      pages: [
        { path: '/repowiki/quickstart.md' },
        { path: '/repowiki/legacy/old.md' },
      ],
    },
    submissions: [
      {
        path: '/repowiki/quickstart.md',
        claims: [{ statement: 'Secret code', evidence: [{ resource: 'repo://src/secrets.js#L1-L1' }] }],
      },
      {
        path: '/repowiki/legacy/old.md',
        claims: [{ statement: 'Creds code', evidence: [{ resource: 'repo://src/credentials.ts#L1-L1' }] }],
      },
    ],
  }, { cwd: dir });
  assert.equal(secretAttempt.structured.ok, false);
  assert.equal(secretAttempt.structured.pageErrors.length, 2);

  // 2. Symlinked .claims directory rejected before mutating disk
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'outside-claims-'));
  t.after(() => fs.rmSync(outsideDir, { recursive: true, force: true }));
  fs.symlinkSync(outsideDir, path.join(dir, 'repowiki', '.claims'));

  const symlinkClaimsAttempt = await executeMechanicalOp({
    op: 'repowiki_finalize',
    targetDir: dir,
    mode: 'init',
    gitHead: headSha,
    language: 'en',
    plan: {
      pages: [
        { path: '/repowiki/quickstart.md' },
        { path: '/repowiki/legacy/old.md' },
      ],
    },
    submissions: [
      {
        path: '/repowiki/quickstart.md',
        claims: [{ statement: 'Auth', evidence: [{ resource: 'repo://src/auth.js#L3-L6' }] }],
      },
      {
        path: '/repowiki/legacy/old.md',
        claims: [{ statement: 'Auth 2', evidence: [{ resource: 'repo://src/auth.js#L3-L6' }] }],
      },
    ],
  }, { cwd: dir });
  assert.equal(symlinkClaimsAttempt.structured.ok, false);
  assert.deepEqual(fs.readdirSync(outsideDir), []);
  fs.unlinkSync(path.join(dir, 'repowiki', '.claims'));

  // 3. Valid init creates repowiki/legacy/index.md, and deleting /repowiki/legacy/old.md on update prunes repowiki/legacy/index.md
  const okInit = await executeMechanicalOp({
    op: 'repowiki_finalize',
    targetDir: dir,
    mode: 'init',
    gitHead: headSha,
    language: 'en',
    plan: {
      pages: [
        { path: '/repowiki/quickstart.md' },
        { path: '/repowiki/legacy/old.md' },
      ],
    },
    submissions: [
      {
        path: '/repowiki/quickstart.md',
        claims: [{ statement: 'Auth', evidence: [{ resource: 'repo://src/auth.js#L3-L6' }] }],
      },
      {
        path: '/repowiki/legacy/old.md',
        claims: [{ statement: 'Auth 2', evidence: [{ resource: 'repo://src/auth.js#L3-L6' }] }],
      },
    ],
  }, { cwd: dir });
  assert.equal(okInit.structured.ok, true);
  assert.equal(fs.existsSync(path.join(dir, 'repowiki', 'legacy', 'index.md')), true);

  const okDel = await executeMechanicalOp({
    op: 'repowiki_finalize',
    targetDir: dir,
    mode: 'update',
    gitHead: headSha,
    language: 'en',
    plan: {
      pages: [],
      deletePages: ['/repowiki/legacy/old.md'],
    },
    submissions: [],
  }, { cwd: dir });
  assert.equal(okDel.structured.ok, true);
  assert.equal(fs.existsSync(path.join(dir, 'repowiki', 'legacy', 'old.md')), false);
  assert.equal(fs.existsSync(path.join(dir, 'repowiki', 'legacy', 'index.md')), false);
});
