const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { summarizeEffort, renderEfforts, findOpenEfforts } = require('../hooks/effortMap');

const root = path.join(__dirname, '..');

function effort(dir, slug, mapBody, tickets) {
  const effortDir = path.join(dir, '.scratch', slug);
  if (tickets !== null) fs.mkdirSync(path.join(effortDir, 'tickets'), { recursive: true });
  else fs.mkdirSync(effortDir, { recursive: true });
  fs.writeFileSync(path.join(effortDir, 'map.md'), mapBody);
  for (const [name, body] of Object.entries(tickets || {})) {
    fs.writeFileSync(path.join(effortDir, 'tickets', name), body);
  }
  return effortDir;
}

const ticket = (id, title, status, blockedBy = 'None', type = 'implement') =>
  `# ${id} ${title}\n\n**Type:** ${type}\n**Status:** ${status}\n**Blocked by:** ${blockedBy}\n`;

const mapDoc = (status = 'working') => `# Map\n\n**Status:** ${status}\n\n## Destination\ntext\n`;

test('frontier excludes tickets blocked by unresolved or cross-effort prerequisites', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-effort-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const e = effort(dir, 'x', mapDoc('working'), {
    '01-a.md': ticket('01', 'A', 'resolved'),
    '02-b.md': ticket('02', 'B', 'open', '01 A'),
    '03-c.md': ticket('03', 'C', 'open', '02 B'),
    '04-d.md': ticket('04', 'D', 'open', '../other/tickets/07-z.md'),
  });
  const s = summarizeEffort(e);
  assert.deepEqual(s.frontier, ['02 B (implement)']);
  assert.equal(s.counts.total, 4);
  assert.match(renderEfforts([s], dir), /Resume with \/mitosis:work \.scratch\/x\/map\.md/);
});

test('an unreadable tickets directory is reported, never treated as all resolved', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-effort-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const e = effort(dir, 'y', mapDoc('working'), null);
  const s = summarizeEffort(e);
  assert.equal(s.unreadable, true);
  assert.match(renderEfforts([s], dir), /tickets\/ unreadable/);
  assert.doesNotMatch(renderEfforts([s], dir), /ship/);
});

test('resolved efforts recommend ship and shipped efforts disappear from SessionStart', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-effort-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const done = { '01-a.md': ticket('01', 'A', 'resolved') };
  const ready = summarizeEffort(effort(dir, 'a-ready', mapDoc('working'), done));
  assert.match(renderEfforts([ready], dir), /all tickets resolved\. Close with \/mitosis:ship/);
  assert.equal(summarizeEffort(effort(dir, 'b-shipped', mapDoc('shipped'), done)), null);
  assert.deepEqual(findOpenEfforts(dir).map((e) => e.slug), ['a-ready']);
});

test('SessionStart emits efforts and the code map in every mode without writing to the project', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-effort-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  effort(dir, 'x', mapDoc('working'), { '01-a.md': ticket('01', 'A', 'open') });
  fs.mkdirSync(path.join(dir, '.scratch', 'codemap'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.scratch', 'codemap', 'index.md'), '**Commit:** `abc1234`\n\n## src/a.js\n\nA.\n');
  const snapshot = () => ['x', 'codemap'].map((d) => fs.readdirSync(path.join(dir, '.scratch', d)).sort());
  const before = snapshot();
  for (const mode of ['off', 'full']) {
    const run = spawnSync('node', [path.join(root, 'hooks/mitosis-activate.js')], {
      input: JSON.stringify({ source: 'startup', cwd: dir, session_id: `t-${mode}` }),
      env: { ...process.env, HOME: dir, XDG_CONFIG_HOME: path.join(dir, '.config'), MITOSIS_DEFAULT_MODE: mode },
      encoding: 'utf8',
    });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /MITOSIS EFFORTS in this project/, mode);
    assert.match(run.stdout, /01 A \(implement\)/, mode);
    assert.match(run.stdout, /MITOSIS CODE MAP: \.scratch\/codemap\/index\.md \(entries reflect commit abc1234\)/, mode);
    assert.doesNotMatch(run.stdout, /- codemap/, `${mode}: the code map is not an effort`);
  }
  assert.deepEqual(snapshot(), before);
});

test('header-only field scoping ignores Status lines inside body sections', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-effort-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mapWithoutTopStatus = `# Map\n\n## Decisions so far\nStatus: shipped\n`;
  const e = effort(dir, 'body-status', mapWithoutTopStatus, {
    '01-a.md': `# 01 A\n\n**Type:** implement\n\n## Notes\nStatus: resolved\n`,
  });
  const s = summarizeEffort(e);
  assert.ok(s, 'map with Status: shipped only in body must remain open');
  assert.equal(s.status, 'working');
  assert.equal(s.counts.open, 1);
  assert.equal(s.counts.resolved, 0);
  assert.deepEqual(s.frontier, ['01 A (implement)']);
});

test('inline claim metadata and terminal/malformed statuses avoid false ship recommendations', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-effort-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const claimedEffort = summarizeEffort(effort(dir, 'claimed-meta', mapDoc('working'), {
    '01-a.md': ticket('01', 'A', 'claimed (session s1, 2026-11-05)'),
  }));
  assert.equal(claimedEffort.counts.claimed, 1);
  assert.equal(claimedEffort.frontier.length, 0);
  const claimedRendered = renderEfforts([claimedEffort], dir);
  assert.match(claimedRendered, /0 open, 1 claimed, 0 resolved/);
  assert.match(claimedRendered, /tickets remain blocked or claimed/);
  assert.doesNotMatch(claimedRendered, /\/mitosis:ship/);

  const resolvedPlusSuperseded = summarizeEffort(effort(dir, 'superseded-ok', mapDoc('working'), {
    '01-old.md': ticket('01', 'Old', 'superseded by 02-new.md'),
    '02-new.md': ticket('02', 'New', 'resolved'),
    '03-drop.md': ticket('03', 'Drop', 'out-of-scope (deferred)'),
  }));
  assert.match(renderEfforts([resolvedPlusSuperseded], dir), /all tickets resolved\. Close with \/mitosis:ship/);

  const onlySuperseded = summarizeEffort(effort(dir, 'only-superseded', mapDoc('working'), {
    '01-old.md': ticket('01', 'Old', 'superseded by 02-new.md'),
  }));
  assert.doesNotMatch(renderEfforts([onlySuperseded], dir), /\/mitosis:ship/);
  assert.match(renderEfforts([onlySuperseded], dir), /unresolved or malformed state/);

  const malformedEffort = summarizeEffort(effort(dir, 'bad-status', mapDoc('working'), {
    '01-a.md': ticket('01', 'A', 'resolved'),
    '02-b.md': ticket('02', 'B', 'bogus-state'),
  }));
  assert.equal(malformedEffort.counts.malformed, 1);
  assert.doesNotMatch(renderEfforts([malformedEffort], dir), /\/mitosis:ship/);
  assert.match(renderEfforts([malformedEffort], dir), /unresolved or malformed state/);
});

test('non-numeric blockers hold frontier and cross-effort path blockers resolve from disk', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-effort-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  effort(dir, 'other', mapDoc('working'), {
    '07-z.md': ticket('07', 'Z', 'open'),
  });
  const e = effort(dir, 'main', mapDoc('working'), {
    '01-tbd.md': ticket('01', 'TBD Blocker', 'open', 'TBD'),
    '02-short.md': ticket('02', 'Single Digit', 'open', '#7'),
    '03-sup.md': ticket('03', 'Superseded Prereq', 'superseded by 05'),
    '04-needs-sup.md': ticket('04', 'Needs Sup', 'open', '03'),
    '05-cross.md': ticket('05', 'Cross Effort', 'open', '../other/tickets/07-z.md'),
  });

  const before = summarizeEffort(e);
  assert.deepEqual(before.frontier, []);
  assert.doesNotMatch(renderEfforts([before], dir), /\/mitosis:ship/);

  fs.writeFileSync(path.join(dir, '.scratch', 'other', 'tickets', '07-z.md'), ticket('07', 'Z', 'resolved'));
  const after = summarizeEffort(e);
  assert.deepEqual(after.frontier, ['05 Cross Effort (implement)']);
});

test('backtick-wrapped cross-effort blocker resolves and traversal outside .scratch is rejected', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-effort-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(path.join(dir, 'README.md'), '# Outside\n\n**Status:** resolved\n');
  effort(dir, 'other', mapDoc('working'), {
    '01-a.md': ticket('01', 'A', 'open'),
  });
  const e = effort(dir, 'main', mapDoc('working'), {
    '01-backtick.md': ticket('01', 'Backtick Cross', 'open', '`../other/tickets/01-a.md`'),
    '02-escape.md': ticket('02', 'Escape Scratch', 'open', '../../README.md'),
    '03-nonmd.md': ticket('03', 'Non Markdown', 'open', '../other/tickets/fifo'),
  });

  const before = summarizeEffort(e);
  assert.deepEqual(before.frontier, []);

  fs.writeFileSync(path.join(dir, '.scratch', 'other', 'tickets', '01-a.md'), ticket('01', 'A', 'resolved'));
  const after = summarizeEffort(e);
  assert.deepEqual(after.frontier, ['01 Backtick Cross (implement)']);
});

test('legacy decisions/ and issues/ layout is readable and orders decisions before implement', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-effort-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const effortDir = path.join(dir, '.scratch', 'legacy');
  fs.mkdirSync(path.join(effortDir, 'decisions'), { recursive: true });
  fs.mkdirSync(path.join(effortDir, 'issues'), { recursive: true });
  fs.writeFileSync(path.join(effortDir, 'map.md'), mapDoc('working'));
  fs.writeFileSync(
    path.join(effortDir, 'issues', '01-slice.md'),
    '# 01 Slice\n\n**Status:** ready-for-agent\n**Blocked by:** None\n'
  );
  fs.writeFileSync(
    path.join(effortDir, 'decisions', '02-choice.md'),
    '# 02 Choice\n\n**Status:** open\n**Blocked by:** None\n'
  );

  const s = summarizeEffort(effortDir);
  assert.ok(!s.unreadable);
  assert.equal(s.counts.open, 2);
  assert.deepEqual(s.frontier, ['02 Choice (grilling)', '01 Slice (implement)']);
});

test('empty tickets/ directory falls back to populated legacy decisions/ and issues/ directories', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-effort-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const effortDir = path.join(dir, '.scratch', 'legacy-with-empty-tickets');
  fs.mkdirSync(path.join(effortDir, 'tickets'), { recursive: true });
  fs.mkdirSync(path.join(effortDir, 'decisions'), { recursive: true });
  fs.mkdirSync(path.join(effortDir, 'issues'), { recursive: true });
  fs.writeFileSync(path.join(effortDir, 'map.md'), mapDoc('working'));
  fs.writeFileSync(
    path.join(effortDir, 'decisions', '01-choice.md'),
    '# 01 Choice\n\n**Status:** open\n**Blocked by:** None\n',
  );
  fs.writeFileSync(
    path.join(effortDir, 'issues', '02-slice.md'),
    '# 02 Slice\n\n**Status:** open\n**Blocked by:** 01 Choice\n',
  );

  const s = summarizeEffort(effortDir);
  assert.ok(!s.unreadable);
  assert.equal(s.counts.total, 2);
  assert.equal(s.counts.open, 2);
  assert.deepEqual(s.frontier, ['01 Choice (grilling)']);
});

test('legacy duplicate ticket IDs do not mask open decisions and unreadable tickets/ is not masked by empty legacy dirs', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-effort-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // 1. Duplicate ID '01' in decisions/ (open) and issues/ (resolved) must not treat '01' as resolved
  const dupDir = path.join(dir, '.scratch', 'legacy-dup-id');
  fs.mkdirSync(path.join(dupDir, 'decisions'), { recursive: true });
  fs.mkdirSync(path.join(dupDir, 'issues'), { recursive: true });
  fs.writeFileSync(path.join(dupDir, 'map.md'), mapDoc('working'));
  fs.writeFileSync(
    path.join(dupDir, 'decisions', '01-choice.md'),
    '# 01 Choice\n\n**Status:** open\n**Blocked by:** None\n',
  );
  fs.writeFileSync(
    path.join(dupDir, 'issues', '01-slice.md'),
    '# 01 Slice\n\n**Status:** resolved\n**Blocked by:** None\n',
  );
  fs.writeFileSync(
    path.join(dupDir, 'issues', '02-downstream.md'),
    '# 02 Downstream\n\n**Status:** open\n**Blocked by:** 01 Choice\n',
  );

  const dupSummary = summarizeEffort(dupDir);
  assert.ok(!dupSummary.unreadable);
  assert.deepEqual(dupSummary.frontier, ['01 Choice (grilling)']);

  // 2. Unreadable tickets/ (e.g., regular file at tickets path) is not masked by an empty legacy directory
  const unreadableWithEmptyLegacy = path.join(dir, '.scratch', 'unreadable-tickets-empty-legacy');
  fs.mkdirSync(path.join(unreadableWithEmptyLegacy, 'decisions'), { recursive: true });
  fs.writeFileSync(path.join(unreadableWithEmptyLegacy, 'tickets'), 'not a directory\n');
  fs.writeFileSync(path.join(unreadableWithEmptyLegacy, 'map.md'), mapDoc('working'));

  const unreadableSummary = summarizeEffort(unreadableWithEmptyLegacy);
  assert.equal(unreadableSummary.unreadable, true);
});

test('2-node and 3-node open ticket dependency cycles are detected and rendered as blocked (cycle)', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-effort-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const cycle2 = summarizeEffort(effort(dir, 'cycle-2', mapDoc('working'), {
    '01-a.md': ticket('01', 'Alpha', 'open', '02 Beta'),
    '02-b.md': ticket('02', 'Beta', 'open', '01 Alpha'),
  }));
  assert.deepEqual(cycle2.frontier, []);
  assert.deepEqual(cycle2.cycles, ['01', '02']);
  assert.match(renderEfforts([cycle2], dir), /blocked \(cycle: 01, 02\)/);

  const cycle3 = summarizeEffort(effort(dir, 'cycle-3', mapDoc('working'), {
    '01-a.md': ticket('01', 'Alpha', 'open', '02 Beta'),
    '02-b.md': ticket('02', 'Beta', 'open', '03 Gamma'),
    '03-c.md': ticket('03', 'Gamma', 'open', '01 Alpha'),
    '04-d.md': ticket('04', 'Delta', 'open', '01 Alpha'),
  }));
  assert.deepEqual(cycle3.frontier, []);
  assert.deepEqual(cycle3.cycles, ['01', '02', '03']);
  assert.match(renderEfforts([cycle3], dir), /blocked \(cycle: 01, 02, 03\)/);
  assert.doesNotMatch(renderEfforts([cycle3], dir), /04/);

  const cycleWithFrontier = summarizeEffort(effort(dir, 'cycle-plus-frontier', mapDoc('working'), {
    '01-a.md': ticket('01', 'Alpha', 'open', '02 Beta'),
    '02-b.md': ticket('02', 'Beta', 'open', '01 Alpha'),
    '03-c.md': ticket('03', 'Gamma', 'open', 'None'),
  }));
  assert.deepEqual(cycleWithFrontier.frontier, ['03 Gamma (implement)']);
  assert.deepEqual(cycleWithFrontier.cycles, ['01', '02']);
  const renderedWithFrontier = renderEfforts([cycleWithFrontier], dir);
  assert.match(renderedWithFrontier, /frontier: 03 Gamma \(implement\)/);
  assert.match(renderedWithFrontier, /blocked \(cycle: 01, 02\)/);
});

test('exclusive wx ticket creation prevents duplicate ticket files from overwriting existing state', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-tickets-wx-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const decision = path.join(dir, '.scratch/example/tickets/01-storage.md');
  const slice = path.join(dir, '.scratch/example/tickets/02-export.md');
  for (const file of [decision, slice]) fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(decision, 'Type: research\nStatus: open\n', { flag: 'wx' });
  fs.writeFileSync(slice, 'Type: implement\nStatus: open\nBlocked by: 01\n', { flag: 'wx' });
  assert.throws(() => fs.writeFileSync(decision, 'replacement', { flag: 'wx' }), { code: 'EEXIST' });
  assert.equal(fs.readFileSync(slice, 'utf8'), 'Type: implement\nStatus: open\nBlocked by: 01\n');
});


