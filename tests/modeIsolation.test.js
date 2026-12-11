const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const hooks = path.join(__dirname, '..', 'hooks');
function fixture(t, host = 'claude') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis sessions '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const state = path.join(dir, host === 'qoder' ? '.qoder' : host === 'dsh' ? '.dsh' : 'state');
  const env = {
    ...process.env, HOME: dir, USERPROFILE: dir, CLAUDE_CONFIG_DIR: state,
    XDG_CONFIG_HOME: path.join(dir, 'config'), APPDATA: path.join(dir, 'appdata'),
    MITOSIS_DEFAULT_MODE: '', PONYTAIL_DEFAULT_MODE: '', MITOSIS_SUBAGENT_MATCHER: '',
    PLUGIN_DATA: host === 'codex' ? state : '', COPILOT_PLUGIN_DATA: host === 'copilot' ? state : '',
    QODER_SESSION_ID: host === 'qoder' ? 'environment-session' : '', CLAUDE_PLUGIN_ROOT: '',
    MITOSIS_HOST: host === 'dsh' ? 'dsh' : '', DSH_HOME: host === 'dsh' ? state : '', DSH_CONFIG_DIR: '',
  };
  function run(script, payload, extra = {}) {
    const result = spawnSync(process.execPath, [path.join(hooks, script)], {
      env: { ...env, ...extra }, input: JSON.stringify(payload), encoding: 'utf8', timeout: 5000,
    });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    return result.stdout;
  }
  function runAsync(script, payload, extra = {}) {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(hooks, script)], {
        env: { ...env, ...extra }, stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', c => { stdout += c; });
      child.stderr.on('data', c => { stderr += c; });
      const guard = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(script + ' timed out')); }, 15000);
      child.on('error', err => { clearTimeout(guard); reject(err); });
      child.on('close', code => {
        clearTimeout(guard);
        try {
          assert.equal(code, 0, stderr);
          resolve(stdout);
        } catch (err) {
          reject(err);
        }
      });
      child.stdin.end(JSON.stringify(payload));
    });
  }
  const prompt = (id, text, extra) => run('mitosis-mode-tracker.js', { session_id: id, prompt: text }, extra);
  const promptAsync = (id, text, extra) => runAsync('mitosis-mode-tracker.js', { session_id: id, prompt: text }, extra);
  const start = (id, source = 'startup') => run('mitosis-activate.js', { session_id: id, source });
  const startAsync = (id, source = 'startup') => runAsync('mitosis-activate.js', { session_id: id, source });
  const sub = (id, extra) => run('mitosis-subagent.js', { session_id: id, agent_id: 'child', agent_type: 'Explore' }, extra);
  const subAsync = (id, extra) => runAsync('mitosis-subagent.js', { session_id: id, agent_id: 'child', agent_type: 'Explore' }, extra);
  return { dir, state, env, run, runAsync, prompt, promptAsync, start, startAsync, sub, subAsync };
}
function snapshot(dir) {
  if (!fs.existsSync(dir)) return null;
  return fs.readdirSync(dir).sort().map(name => {
    const file = path.join(dir, name);
    const stat = fs.statSync(file, { bigint: true });
    return stat.isDirectory() ? [name, snapshot(file)] : [name, fs.readFileSync(file).toString('hex'), String(stat.mtimeNs)];
  });
}
function level(output, expected) {
  assert.match(output, new RegExp(`level: ${expected}`));
}

// Public seam: actual lifecycle processes sharing a host config root. No test
// knows the session filename; outputs must agree across independent processes.
test('A and B keep independent modes through startup, clear, resume, compact and subagents', t => {
  const f = fixture(t);
  f.start('A');
  f.prompt('A', '/mitosis ultra');
  f.start('B');
  level(f.prompt('A', '/mitosis'), 'ultra');
  level(f.prompt('B', '/mitosis'), 'full');
  f.prompt('B', '/mitosis lite');
  f.prompt('B', '/mitosis-review repo'); // an ordinary skill: B stays lite
  for (const source of ['resume', 'compact']) {
    level(f.start('A', source), 'ultra');
    level(f.start('B', source), 'lite');
  }
  level(f.sub('A'), 'ultra');
  level(f.sub('B'), 'lite');
  f.start('A', 'clear');
  level(f.prompt('A', '/mitosis'), 'full');
  level(f.prompt('B', '/mitosis'), 'lite');
});

test('concurrent writers in one host root preserve each session selection', async t => {
  const f = fixture(t);
  await Promise.all([['A', 'ultra'], ['B', 'lite']].map(([session_id, mode]) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(hooks, 'mitosis-mode-tracker.js')], { env: f.env, stdio: ['pipe', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    const guard = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('mode writer hung')); }, 4000);
    child.on('error', error => { clearTimeout(guard); reject(error); });
    child.on('close', code => {
      clearTimeout(guard);
      if (code === 0) resolve();
      else reject(new Error(stderr || `writer exited ${code}`));
    });
    child.stdin.end(JSON.stringify({ session_id, prompt: `/mitosis ${mode}` }));
  })));
  level(f.prompt('A', '/mitosis'), 'ultra');
  level(f.prompt('B', '/mitosis'), 'lite');
});

test('bare queries inspect legacy state and defaults without migration', t => {
  const f = fixture(t);
  fs.mkdirSync(f.state, { recursive: true });
  fs.writeFileSync(path.join(f.state, '.ponytail-active'), 'lite');
  const legacyConfig = path.join(f.dir, 'config', 'ponytail');
  fs.mkdirSync(legacyConfig, { recursive: true });
  fs.writeFileSync(path.join(legacyConfig, 'config.json'), '{"defaultMode":"ultra","keep":true}\n');
  const before = snapshot(f.dir);
  level(f.prompt(undefined, '/mitosis'), 'lite');
  assert.deepEqual(snapshot(f.dir), before, 'query must neither copy nor delete legacy files');
  level(f.prompt('new-session', '/mitosis'), 'ultra');
  assert.deepEqual(snapshot(f.dir), before, 'known new session must use default, not shared legacy selection');
});

test.describe('per-host session and read-only query isolation', { concurrency: 5 }, () => {
for (const host of ['claude', 'codex', 'copilot', 'qoder', 'dsh']) {
  test(`${host}: off persists and shared defaults affect only new selections`, async t => {
    const f = fixture(t, host);
    await f.promptAsync('A', '/mitosis ultra');
    await f.promptAsync('B', '/mitosis lite');
    await f.promptAsync('A', '/mitosis off');
    await f.promptAsync('A', 'ordinary task');
    await f.promptAsync('B', '/mitosis default full');
    const before = snapshot(f.dir);
    if (host !== 'copilot') {
      level(await f.promptAsync('A', '/mitosis'), 'off');
      level(await f.promptAsync('B', '/mitosis'), 'lite');
      level(await f.promptAsync('C', '/mitosis'), 'full');
    }
    assert.deepEqual(snapshot(f.dir), before);
    assert.doesNotMatch(await f.subAsync('A'), /MITOSIS MODE ACTIVE/);
    if (host !== 'copilot') level(await f.subAsync('B'), 'lite');
    await f.promptAsync('B', '/mitosis default review');
    assert.deepEqual(snapshot(f.dir), before, 'an unknown default value is a no-op');
    await f.startAsync('A', 'clear');
    if (host !== 'copilot') level(await f.promptAsync('A', '/mitosis'), 'full');
  });

  test(`${host}: help, debt and queries leave session and legacy trees byte-for-byte unchanged`, { concurrency: true }, async t => {
    const f = fixture(t, host);
    const legacyConfig = path.join(f.dir, 'config', 'ponytail');
    fs.mkdirSync(legacyConfig, { recursive: true });
    fs.writeFileSync(path.join(legacyConfig, 'config.json'), '﻿{"defaultMode":"lite","keep":42}\r\n');
    fs.mkdirSync(f.state, { recursive: true });
    fs.writeFileSync(path.join(f.state, '.ponytail-active'), 'ultra');
    fs.writeFileSync(path.join(f.state, '.mitosis-off'), 'host sentinel');
    await f.promptAsync('A', '/mitosis ultra');
    await f.promptAsync('B', '/mitosis off');
    await f.promptAsync('D', '/mitosis lite');
    // Any first prompt initializes a Qoder session; settle C and the env
    // session with an ordinary message so skill prompts below are steady-state.
    for (const id of ['C', undefined]) await f.promptAsync(id, 'ordinary message');
    const before = snapshot(f.dir);
    const readOnlyPrompts = [
      '/mitosis',
      '/mitosis:mitosis',
      '@mitosis help',
      '/mitosis:mitosis help',
      '/mitosis review',
      '/mitosis debt',
      '/mitosis bogus',
      '/mitosis:mitosis review',
      '/mitosis:mitosis debt',
      '/mitosis:mitosis bogus',
      '/mitosis-review repo',
      '/mitosis-review debt repo',
      '$mitosis:mitosis-review debt src',
    ];
    for (const id of ['A', 'B', 'C', 'D', undefined]) {
      for (let offset = 0; offset < readOnlyPrompts.length; offset += 5) {
        const batch = readOnlyPrompts.slice(offset, offset + 5);
        const outs = await Promise.all(batch.map(text => f.promptAsync(id, text)));
        assert.deepEqual(snapshot(f.dir), before, `${host}/${id} must leave state tree byte-for-byte unchanged`);
        batch.forEach((text, i) => {
          assert.doesNotMatch(outs[i], /MITOSIS MODE CHANGED/, `${id}/${text} must not emit mode changed`);
        });
      }
    }
  });
}
});

test('legacy defaults migrate on authorized activation and preserve custom settings on default writes', t => {
  const f = fixture(t);
  const legacy = path.join(f.dir, 'config', 'ponytail', 'config.json');
  fs.mkdirSync(path.dirname(legacy), { recursive: true });
  fs.writeFileSync(legacy, '{"defaultMode":"lite","keep":42}\n');
  f.prompt('A', '/mitosis default ultra');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.dir, 'config', 'mitosis', 'config.json'))), { defaultMode: 'ultra', keep: 42 });
  assert.equal(fs.readFileSync(legacy, 'utf8'), '{"defaultMode":"lite","keep":42}\n');
  f.start('B');
  level(f.prompt('B', '/mitosis'), 'ultra');
});

test('opaque hostile IDs cannot traverse directories or share a sanitized alias', t => {
  const f = fixture(t);
  for (const [id, mode] of [['../../escape', 'ultra'], ['..\\..\\escape', 'lite'], ['__proto__', 'full']]) {
    f.prompt(id, `/mitosis ${mode}`);
  }
  level(f.prompt('../../escape', '/mitosis'), 'ultra');
  level(f.prompt('..\\..\\escape', '/mitosis'), 'lite');
  level(f.prompt('__proto__', '/mitosis'), 'full');
  assert.deepEqual(fs.readdirSync(f.dir), ['state']);
  assert.equal(fs.existsSync(path.join(f.state, '.mitosis-active')), false);
});

test('Qoder uses its environment session ID when payload lacks one', t => {
  const f = fixture(t, 'qoder');
  f.prompt(undefined, '/mitosis ultra', { QODER_SESSION_ID: 'A' });
  f.prompt(undefined, '/mitosis lite', { QODER_SESSION_ID: 'B' });
  level(f.prompt(undefined, '/mitosis', { QODER_SESSION_ID: 'A' }), 'ultra');
  level(f.prompt(undefined, '/mitosis', { QODER_SESSION_ID: 'B' }), 'lite');
});

test('legacy resume remains best-effort in a read-only state directory', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, t => {
  const f = fixture(t);
  fs.mkdirSync(f.state, { recursive: true });
  fs.writeFileSync(path.join(f.state, '.ponytail-active'), 'lite');
  fs.chmodSync(f.state, 0o500);
  try {
    const before = snapshot(f.dir);
    level(f.start(undefined, 'resume'), 'lite');
    assert.deepEqual(snapshot(f.dir), before);
  } finally {
    fs.chmodSync(f.state, 0o700);
  }
});

test('Qoder default off is initialized once and survives a subsequent default change', t => {
  const f = fixture(t, 'qoder');
  f.prompt('A', '/mitosis default off');
  assert.equal(f.prompt('A', 'first ordinary task'), '');
  f.prompt('B', '/mitosis default ultra');
  assert.equal(f.prompt('A', 'second ordinary task'), '');
  level(f.prompt('A', '/mitosis'), 'off');
  level(f.prompt('B', 'first ordinary task'), 'ultra');
});

for (const shell of ['bash', 'pwsh']) {
  test(`${shell} statusline selects the stdin session without reading stale shared state`, { skip: shell === 'pwsh' && spawnSync('pwsh', ['-NoProfile', '-Command', 'exit 0']).error ? 'PowerShell unavailable' : false }, t => {
    const f = fixture(t);
    fs.mkdirSync(f.state, { recursive: true });
    // A stale shared flag holding the retired `review` value is no selection.
    fs.writeFileSync(path.join(f.state, '.mitosis-active'), 'review');
    f.prompt('A', '/mitosis ultra');
    f.prompt('B', '/mitosis lite');
    const before = snapshot(f.dir);
    function badge(id) {
      const args = shell === 'bash'
        ? [path.join(hooks, 'mitosis-statusline.sh')]
        : ['-NoProfile', '-File', path.join(hooks, 'mitosis-statusline.ps1')];
      const result = spawnSync(shell, args, { env: f.env, input: JSON.stringify({ session_id: id }), encoding: 'utf8', timeout: 3000 });
      assert.equal(result.status, 0, result.stderr || result.error?.message);
      return result.stdout;
    }
    assert.match(badge('A'), /\[MITOSIS:ULTRA\]/);
    assert.match(badge('B'), /\[MITOSIS:LITE\]/);
    assert.equal(badge('C'), '');
    assert.equal(badge(undefined), '');
    assert.deepEqual(snapshot(f.dir), before, 'statusline is strictly readonly');
    f.prompt('A', '/mitosis off');
    assert.equal(badge('A'), '');
    assert.match(badge('B'), /\[MITOSIS:LITE\]/);
  });
}
