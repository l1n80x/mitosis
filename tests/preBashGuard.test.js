'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { spawn, spawnSync } = require('node:child_process');
const { PassThrough } = require('node:stream');

const ROOT = path.resolve(__dirname, '..');
const GUARD_PATH = path.join(ROOT, 'hooks', 'preBashGuard.js');
const SHELL_SCAN_PATH = path.join(ROOT, 'hooks', 'lib', 'shellScan.js');
const CHECK_AFTER_EDIT = path.join(ROOT, 'hooks', 'checkAfterEdit.mjs');
const IMPROVE_PATH = path.join(ROOT, 'workflows', 'improve.js');

const { readStdinRaw, stripBom, isCompleteJsonObject } = require(path.join(ROOT, 'hooks', 'hookInput.js'));
const { realpathNearestExisting, writeAtomic } = require(path.join(ROOT, 'hooks', 'mitosis-config.js'));
const { FAST_RE, checkCommand, run } = require(GUARD_PATH);

function runGuardCli(payload, envOverrides = {}) {
  const input = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return spawnSync(process.execPath, [GUARD_PATH], {
    input,
    encoding: 'utf8',
    env: { ...process.env, ...envOverrides },
  });
}

test('preBashGuard + shellScan stay within <= 250 combined lines', () => {
  const countLines = (filePath) => {
    const content = fs.readFileSync(filePath, 'utf8');
    return content.endsWith('\n') ? content.split('\n').length - 1 : content.split('\n').length;
  };
  const totalLines = countLines(GUARD_PATH) + countLines(SHELL_SCAN_PATH);
  assert.ok(totalLines <= 250, `Expected <= 250 combined lines, got ${totalLines}`);
});

test('preBashGuard fast-exit checkCommand runs in <0.2ms on unaffected commands', () => {
  const samples = [
    'npm test',
    'node --test tests/hooks.test.js',
    'rg -n "validateWorkflows" scripts/',
    'python3 -m pytest -q',
    'ls -la /tmp && echo "done"',
  ];
  // Warm up JIT before measuring hot-path latency
  for (let i = 0; i < 200; i++) {
    for (const cmd of samples) checkCommand(cmd);
  }
  const iterations = 2000;
  const start = performance.now();
  for (let i = 0; i < iterations; i++) {
    const res = checkCommand(samples[i % samples.length]);
    assert.equal(res.blocked, false);
  }
  const avgMs = (performance.now() - start) / iterations;
  assert.ok(avgMs < 0.2, `Expected fast-exit <0.2ms per call, got ${avgMs.toFixed(4)}ms`);
  assert.equal(FAST_RE.test('npm run build && echo ok'), false);
});

test('preBashGuard CLI contract: empty stdout + exit 0 on allow, exit 2 + BLOCKED stderr on block, and MITOSIS_ALLOW_NO_VERIFY=1 escape hatch', () => {
  const allowed = runGuardCli(
    { tool_name: 'Bash', tool_input: { command: 'git commit -m "feat: add tests"' } },
    { MITOSIS_ALLOW_NO_VERIFY: '' }
  );
  assert.equal(allowed.status, 0);
  assert.equal(allowed.stdout, '');
  assert.equal(allowed.stderr, '');

  const blocked = runGuardCli(
    { tool_name: 'Bash', tool_input: { command: 'git commit --no-verify -m "wip"' } },
    { MITOSIS_ALLOW_NO_VERIFY: '' }
  );
  assert.equal(blocked.status, 2);
  assert.equal(blocked.stdout, '');
  assert.match(blocked.stderr, /BLOCKED:/);

  const escaped = runGuardCli(
    { tool_name: 'Bash', tool_input: { command: 'git commit --no-verify -m "emergency"' } },
    { MITOSIS_ALLOW_NO_VERIFY: '1' }
  );
  assert.equal(escaped.status, 0);
  assert.equal(escaped.stdout, '');
  assert.equal(escaped.stderr, '');
});

test('preBashGuard blocks protected git subcommands with --no-verify, abbreviations, and short -n combinations', () => {
  const blockedCommands = [
    'git commit --no-verify -m "wip"',
    'git commit --no-v -m "abbrev"',
    'git commit --no-ver -m "abbrev"',
    'git commit -n -m "short flag"',
    'git commit -an -m "combined -an"',
    'git commit -sn -m "combined -sn"',
    'git commit -vn -m "combined -vn"',
    'git commit -nam "combined -n before -m"',
    'git push origin main --no-verify',
    'git push --no-ve origin feature',
    'git merge feature --no-verify',
    'git cherry-pick abc1234 --no-verify',
    'git rebase main --no-verify',
    'git am patch.mbox --no-verify',
    '/usr/bin/git commit --no-verify -m "full path"',
    'git -C /tmp/repo commit -n -m "global -C"',
    '"git" commit --no-verify -m "quoted git"',
    "g'i't commit --no-verify -m 'split quoted git'",
    'g\\it push --no-verify',
  ];
  for (const cmd of blockedCommands) {
    const res = checkCommand(cmd);
    assert.equal(res.blocked, true, `Expected blocked for: ${cmd}`);
  }
});

test('preBashGuard avoids false positives on commit messages, heredocs, comments, and non-hook -n flags', () => {
  const safeCommands = [
    'git commit -m "--no-verify"',
    'git commit -am "--no-verify is mentioned in message"',
    'git commit --message="--no-verify"',
    'git commit -m "-n should not trigger"',
    'git commit -mn',
    'git commit -Fno-verify.txt',
    'git commit -tno-verify-template',
    'git commit -uno -m "untracked files mode no"',
    'git commit -Sn -m "GPG key id n"',
    'git status -uno',
    'git log -n 5',
    'git clean -n -fd',
    'git diff --no-verify',
    'git push origin -- --no-verify',
    'echo "git commit --no-verify"',
    'git status # git commit --no-verify',
    [
      'cat <<\'EOF\' > notes.md',
      'Never run git commit --no-verify or HUSKY=0 git push',
      'EOF',
    ].join('\n'),
    [
      'git commit -m "$(cat <<\'EOF\'',
      'Document why git commit --no-verify and -c core.hooksPath=/dev/null are blocked',
      'EOF',
      ')"',
    ].join('\n'),
    'case "$x" in foo) git status ;; esac',
    'command -v git',
  ];
  for (const cmd of safeCommands) {
    const res = checkCommand(cmd);
    assert.equal(res.blocked, false, `Expected allowed for: ${cmd}`);
  }
});

test('preBashGuard blocks config/env hook redirects, HUSKY=0/LEFTHOOK=0, and shell/wrapper indirections', () => {
  const bypassCommands = [
    'git -c core.hooksPath=/dev/null commit -m "bypass"',
    'git -ccore.hooksPath=/tmp/empty push',
    'git -c include.path=/tmp/evil.cfg commit -m "include"',
    'git -c includeIf.gitdir:/tmp/.path=/tmp/evil.cfg commit -m "includeIf"',
    'FOO=/dev/null git --config-env=core.hooksPath=FOO commit -m "config-env"',
    'FOO=/dev/null git --config-env core.hooksPath=FOO push',
    'HUSKY=0 git commit -m "husky disabled"',
    'LEFTHOOK=0 git push',
    'LEFTHOOK=false git commit -m "lefthook false"',
    'export HUSKY=0 && git commit -m "exported husky"',
    'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/dev/null git commit -m "env cfg"',
    "GIT_CONFIG_PARAMETERS=\"'core.hooksPath=/dev/null'\" git commit -m 'params'",
    'env HUSKY=0 git commit -m "env wrapper"',
    'env -S "git commit --no-verify -m x"',
    'sudo git commit --no-verify -m "sudo wrapper"',
    'bash -c "git commit --no-verify -m subshell"',
    'sh -lc "HUSKY=0 git push"',
    'eval "git commit -n -m evaled"',
    'echo "--no-verify" | xargs git push origin main',
    'echo "git commit --no-verify -m piped" | bash',
    [
      'bash <<EOF',
      'git commit --no-verify -m "heredoc to shell"',
      'EOF',
    ].join('\n'),
    'echo $(git commit --no-verify -m "command substitution")',
    'echo `git push --no-verify`',
  ];
  for (const cmd of bypassCommands) {
    const res = checkCommand(cmd);
    assert.equal(res.blocked, true, `Expected blocked for bypass: ${cmd}`);
  }

  // Unset or env -i clears prior HUSKY=0 before git commit
  assert.equal(checkCommand('export HUSKY=0; unset HUSKY; git commit -m "clean"').blocked, false);
  assert.equal(checkCommand('export HUSKY=0; env -i git commit -m "clean"').blocked, false);
});

test('preBashGuard fails closed on truncated git input and fails open on empty held-open input', async (t) => {
  const prevAllowNoVerify = process.env.MITOSIS_ALLOW_NO_VERIFY;
  delete process.env.MITOSIS_ALLOW_NO_VERIFY;
  t.after(() => {
    if (prevAllowNoVerify === undefined) delete process.env.MITOSIS_ALLOW_NO_VERIFY;
    else process.env.MITOSIS_ALLOW_NO_VERIFY = prevAllowNoVerify;
  });

  assert.equal(
    run('{"tool_name":"Bash","tool_input":{"command":"git commit -m x', { truncated: true }).exitCode,
    2
  );
  assert.equal(run('', { truncated: true }).exitCode, 0);

  // Spawn with held-open stdin and complete JSON object -> recovers cleanly via isCompleteJsonObject
  const child = spawn(process.execPath, [GUARD_PATH], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, MITOSIS_ALLOW_NO_VERIFY: '' },
  });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d; });
  child.stdin.write(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git commit --no-verify -m "held"' } }));
  const code = await new Promise((resolve, reject) => {
    const t = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('preBashGuard hung on held-open stdin')); }, 4000);
    child.on('close', (c) => { clearTimeout(t); resolve(c); });
  });
  child.stdin.destroy();
  assert.equal(code, 2);
  assert.match(stderr, /BLOCKED:/);
});

test('hookInput.js preserves split UTF-8 multi-byte codepoints, strips BOM, caps bytes without U+FFFD, and recovers non-EOF JSON', async () => {
  // 4-byte emoji (🚀 = F0 9F 9A 80) + 3-byte CJK (中 = E4 B8 AD) split 1 byte at a time after UTF-8 BOM (EF BB BF)
  const payloadObj = { prompt: '🚀中test', ok: true };
  const fullBuf = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from(JSON.stringify(payloadObj), 'utf8'),
  ]);

  const splitStream = new PassThrough();
  const splitPromise = readStdinRaw(splitStream, { maxBytes: 1024, idleTimeoutMs: 100 });
  for (let i = 0; i < fullBuf.length; i++) {
    splitStream.write(fullBuf.subarray(i, i + 1));
  }
  splitStream.end();
  const splitRes = await splitPromise;
  assert.equal(splitRes.truncated, false);
  assert.equal(splitRes.raw.includes('�'), false);
  assert.deepEqual(JSON.parse(splitRes.raw), payloadObj);
  assert.equal(stripBom('\uFEFFhello'), 'hello');
  assert.equal(isCompleteJsonObject('{"a":1}'), true);
  assert.equal(isCompleteJsonObject('[1,2]'), false);

  // Byte cap slices mid-character cleanly without emitting U+FFFD
  const capStream = new PassThrough();
  const capBuf = Buffer.from('{"emoji":"🚀🚀🚀🚀"}', 'utf8');
  const capPromise = readStdinRaw(capStream, { maxBytes: 12, idleTimeoutMs: 50 });
  capStream.end(capBuf);
  const capRes = await capPromise;
  assert.equal(capRes.truncated, true);
  assert.equal(capRes.raw.includes('�'), false);
  assert.ok(Buffer.byteLength(capRes.raw, 'utf8') <= 12);

  // Non-EOF held-open stream with complete JSON object settles as truncated: false
  const heldComplete = new PassThrough();
  const heldCompletePromise = readStdinRaw(heldComplete, { maxBytes: 1024, idleTimeoutMs: 40 });
  heldComplete.write('\uFEFF{"mode":"lite"}');
  const heldCompleteRes = await heldCompletePromise;
  heldComplete.destroy();
  assert.deepEqual(heldCompleteRes, { raw: '{"mode":"lite"}', truncated: false });

  // Non-EOF held-open stream with incomplete JSON settles as truncated: true
  const heldPartial = new PassThrough();
  const heldPartialPromise = readStdinRaw(heldPartial, { maxBytes: 1024, idleTimeoutMs: 40 });
  heldPartial.write('{"mode":');
  const heldPartialRes = await heldPartialPromise;
  heldPartial.destroy();
  assert.deepEqual(heldPartialRes, { raw: '{"mode":', truncated: true });
});

test('realpathNearestExisting and writeAtomic prevent leaf-ENOENT parent-symlink escapes and clobbering', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-stage-a-'));
  try {
    const trustedRoot = path.join(tmp, 'trusted');
    const outsideDir = path.join(tmp, 'outside');
    fs.mkdirSync(trustedRoot, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    // Parent symlink inside trustedRoot pointing to outsideDir, with non-existent leaf
    const escapeLink = path.join(trustedRoot, 'escape-dir');
    fs.symlinkSync(outsideDir, escapeLink, 'dir');
    const leafUnderSymlink = path.join(escapeLink, 'nested', 'missing-leaf.js');
    const resolvedLeaf = realpathNearestExisting(leafUnderSymlink);
    assert.equal(
      resolvedLeaf,
      path.join(fs.realpathSync(outsideDir), 'nested', 'missing-leaf.js')
    );

    // Dangling intermediate symlink pointing outside trustedRoot
    const danglingLink = path.join(trustedRoot, 'dangling-dir');
    fs.symlinkSync(path.join(outsideDir, 'not-created-yet'), danglingLink, 'dir');
    const resolvedDangling = realpathNearestExisting(path.join(danglingLink, 'sub', 'file.json'));
    assert.equal(
      resolvedDangling,
      path.join(fs.realpathSync(outsideDir), 'not-created-yet', 'sub', 'file.json')
    );

    // writeAtomic writes atomically with preserved file mode and leaves zero .tmp artifacts
    const targetFile = path.join(trustedRoot, 'config', 'state.json');
    writeAtomic(targetFile, '{"v":1}\n');
    assert.equal(fs.readFileSync(targetFile, 'utf8'), '{"v":1}\n');
    fs.chmodSync(targetFile, 0o640);
    writeAtomic(targetFile, '{"v":2}\n');
    assert.equal(fs.readFileSync(targetFile, 'utf8'), '{"v":2}\n');
    assert.equal(fs.statSync(targetFile).mode & 0o777, 0o640);
    const leftovers = fs.readdirSync(path.dirname(targetFile)).filter((f) => f.endsWith('.tmp'));
    assert.deepEqual(leftovers, []);

    // checkAfterEdit.mjs refuses a PATH tool directory symlinked into unitRoot even when the binary leaf doesn't exist
    const unitDir = path.join(tmp, 'unit');
    const fakePathBin = path.join(tmp, 'fake-bin');
    fs.mkdirSync(unitDir, { recursive: true });
    fs.symlinkSync(unitDir, fakePathBin, 'dir');
    const editedJs = path.join(unitDir, 'index.js');
    fs.writeFileSync(editedJs, 'const ok = 1;\n');
    const hookRes = spawnSync(
      process.execPath,
      [CHECK_AFTER_EDIT],
      {
        input: JSON.stringify({ tool_name: 'Write', tool_input: { file_path: editedJs } }),
        encoding: 'utf8',
        env: { ...process.env, PATH: `${fakePathBin}${path.delimiter}${process.env.PATH}` },
      }
    );
    assert.equal(hookRes.status, 0);

    // Extract SYMLINK_CHECK_SCRIPT from workflows/improve.js and verify leaf-ENOENT + symlink/../leaf detection
    const improveSrc = fs.readFileSync(IMPROVE_PATH, 'utf8');
    const match = improveSrc.match(/const SYMLINK_CHECK_SCRIPT = shSingleQuote\(\s*('[^\n]+'),?\s*\)/);
    assert.ok(match, 'Expected SYMLINK_CHECK_SCRIPT in workflows/improve.js');
    const inlineJs = Function(`"use strict"; return ${match[1]};`)();

    // 1. Clean non-existent leaf inside trustedRoot -> exits 0
    const cleanProbe = spawnSync(process.execPath, ['-e', inlineJs, 'clean-sub/new-file.js'], {
      cwd: trustedRoot,
      encoding: 'utf8',
    });
    assert.equal(cleanProbe.status, 0);

    // 2. Non-existent leaf under symlinked parent escaping trustedRoot -> exits 2 with SYMLINK:
    const leafEscapeProbe = spawnSync(process.execPath, ['-e', inlineJs, 'escape-dir/new-file.js'], {
      cwd: trustedRoot,
      encoding: 'utf8',
    });
    assert.equal(leafEscapeProbe.status, 2);
    assert.match(leafEscapeProbe.stderr, /SYMLINK:/);

    // 3. Lexical collapse traversal through symlink (`escape-dir/../secret.js`) -> exits 2 with SYMLINK:
    const dotdotEscapeProbe = spawnSync(process.execPath, ['-e', inlineJs, 'escape-dir/../secret.js'], {
      cwd: trustedRoot,
      encoding: 'utf8',
    });
    assert.equal(dotdotEscapeProbe.status, 2);
    assert.match(dotdotEscapeProbe.stderr, /SYMLINK:/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});


test('subshell scope isolation and subshell pipes are handled accurately', () => {
  const { checkCommand } = require('../hooks/preBashGuard');
  assert.equal(checkCommand('(export HUSKY=0; echo subshell); git commit -m "outside"').blocked, false);
  assert.equal(checkCommand('(export HUSKY=0; (unset HUSKY; git commit -m ok); git commit -m bypass)').blocked, true);
  assert.equal(checkCommand('(echo "git commit --no-verify") | bash').blocked, true);
});

test('non-passive CLI data arguments mentioning --no-verify are allowed while wrappers and git -c alias/rebase -x are blocked', () => {
  const { checkCommand } = require('../hooks/preBashGuard');
  assert.equal(checkCommand('gh pr create --title "guard" --body "Prevent git commit --no-verify"').blocked, false);
  assert.equal(checkCommand('node -e "console.log(\'git commit --no-verify\')"').blocked, false);
  assert.equal(checkCommand('python3 -c "print(\'git commit --no-verify\')"').blocked, false);
  assert.equal(checkCommand('curl -d "cmd=git commit --no-verify" https://example.com').blocked, false);

  assert.equal(checkCommand('timeout 10 git commit --no-verify -m x').blocked, true);
  assert.equal(checkCommand('nice -n 5 git commit -an -m x').blocked, true);
  assert.equal(checkCommand('stdbuf -oL git push --no-verify').blocked, true);
  assert.equal(checkCommand('git rebase -x "git commit --no-verify -m x" main').blocked, true);
  assert.equal(checkCommand('git -c alias.ci="commit --no-verify" ci -m x').blocked, true);
});

test('readStdinRaw settles deterministically via totalTimeoutMs under trickle-stdin without EOF', async () => {
  const { PassThrough } = require('node:stream');
  const { readStdinRaw } = require('../hooks/hookInput');
  const stream = new PassThrough();
  const interval = setInterval(() => {
    if (!stream.destroyed) stream.write(' ');
  }, 30);
  try {
    const result = await readStdinRaw(stream, { idleTimeoutMs: 80, totalTimeoutMs: 180 });
    assert.equal(result.truncated, true);
  } finally {
    clearInterval(interval);
    stream.destroy();
  }
});
