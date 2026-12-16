const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { getMitosisInstructions, getSessionInstructions } = require('../hooks/lifecycleEngine');
const legacyInstructions = require('../hooks/mitosis-instructions');

const root = path.join(__dirname, '..');

const modeBehaviors = {
  lite: /simpler alternative/i,
  full: /unsettled designs/i,
  ultra: /costly production commitments/i,
};
for (const [mode, behavior] of Object.entries(modeBehaviors)) {
  test(`${mode}: injection carries only the current mode guidance`, () => {
    const text = getMitosisInstructions(mode);
    assert.match(text, new RegExp('MITOSIS MODE ACTIVE — level: ' + mode));
    assert.match(text, behavior);
    assert.match(text, /full requested scope/);
    for (const [other, otherBehavior] of Object.entries(modeBehaviors)) {
      if (other !== mode) assert.doesNotMatch(text, otherBehavior);
    }
    assert.doesNotMatch(text, /Reuse ladder|Standard library|mitosis:` comment|Mitosis Workflow Protocol|<security_and_completion>|materially different runnable candidates|##|\| \*\*/);
    assert.ok(text.length < 700, `mode guidance unexpectedly includes a method: ${text.length}`);
  });
}

test('mode injection frames scope once and gives each level a distinct focus', () => {
  const levels = ['lite', 'full', 'ultra'];
  const texts = Object.fromEntries(levels.map((level) => [level, getMitosisInstructions(level)]));
  for (const level of levels) {
    assert.equal((texts[level].match(/full requested scope/g) || []).length, 1, level);
    assert.doesNotMatch(texts[level], /Deliver the full requested scope\. Deliver/);
  }
  const focus = Object.fromEntries(levels.map((level) => [level, texts[level].split('\n\n')[1].split('. ').slice(1).join('. ')]));
  assert.equal(new Set(Object.values(focus)).size, levels.length, 'levels must differ in behavior');
  assert.match(focus.lite, /simpler alternative[^.]*what it saves/);
  assert.match(focus.full, /domain fit and maintenance cost/);
  assert.match(focus.ultra, /different model or boundary/);
});

test('mode builder normalizes input, defaults invalid input, and omits off guidance', () => {
  assert.equal(getMitosisInstructions(' ULTRA '), getMitosisInstructions('ultra'));
  // The retired `review` level is an unknown value like any other.
  assert.equal(getMitosisInstructions('review'), getMitosisInstructions('full'));
  assert.equal(getMitosisInstructions('unknown'), getMitosisInstructions('full'));
  assert.equal(getMitosisInstructions(), getMitosisInstructions('full'));
  assert.equal(getMitosisInstructions('off'), '');
  assert.equal(getSessionInstructions('off'), '');
  assert.equal(getSessionInstructions('ultra'), getMitosisInstructions('ultra'));
  assert.equal(legacyInstructions.getMitosisInstructions, getMitosisInstructions);
});

for (const skillState of ['missing', 'reformatted']) {
  test(`${skillState} skill Markdown cannot change startup or subagent mode guidance`, () => {
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-mode-source-'));
    try {
      fs.cpSync(path.join(root, 'hooks'), path.join(fixture, 'hooks'), { recursive: true });
      if (skillState === 'reformatted') {
        const skillDir = path.join(fixture, 'skills', 'mitosis');
        fs.mkdirSync(skillDir, { recursive: true });
        fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '# Arbitrary skill layout\nInjected-only-if-coupled sentinel\n- full: not a quoted example\n');
      }
      const stateDir = path.join(fixture, 'state');
      const env = {
        ...process.env,
        HOME: fixture, USERPROFILE: fixture, CLAUDE_CONFIG_DIR: stateDir,
        XDG_CONFIG_HOME: path.join(fixture, 'config'), PLUGIN_DATA: stateDir,
        COPILOT_PLUGIN_DATA: '', QODER_SESSION_ID: '', CLAUDE_PLUGIN_ROOT: '',
        MITOSIS_SUBAGENT_MATCHER: '',
      };
      // A stored flag from a retired release (`review`) is no selection: off.
      for (const mode of ['lite', 'full', 'ultra', 'review', 'off']) {
        fs.mkdirSync(stateDir, { recursive: true });
        fs.writeFileSync(path.join(stateDir, '.mitosis-active'), mode);
        const expected = mode === 'review' ? '' : getMitosisInstructions(mode);
        for (const script of ['mitosis-activate.js', 'mitosis-subagent.js']) {
          const result = spawnSync(process.execPath, [path.join(fixture, 'hooks', script)], {
            cwd: fixture,
            env: { ...env, MITOSIS_DEFAULT_MODE: mode },
            input: JSON.stringify({ source: 'resume' }), encoding: 'utf8',
          });
          assert.equal(result.status, 0, result.stderr);
          const output = JSON.parse(result.stdout);
          assert.equal(output.hookSpecificOutput?.additionalContext || '', expected);
          assert.doesNotMatch(result.stdout, /Injected-only-if-coupled/);
        }
      }
    } finally {
      fs.rmSync(fixture, { recursive: true, force: true });
    }
  });
}
