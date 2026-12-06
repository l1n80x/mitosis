const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
function example(file, marker, language = 'python') {
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  const blocks = [...source.matchAll(new RegExp('```' + language + '\\n([\\s\\S]*?)\\n```', 'g'))];
  const matches = blocks.filter(([, code]) => code.includes(marker));
  assert.equal(matches.length, 1, `one executable example for ${marker}`);
  return matches[0][1];
}
function runPython(code, checks, args = []) {
  const result = spawnSync('python3', ['-I', ...args, '-c', `${code}\n${checks}`], { encoding: 'utf8', timeout: 15000 });
  assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
  return result;
}
function runNode(code, checks) {
  const result = spawnSync(process.execPath, ['-e', `${code}\n${checks}`], { encoding: 'utf8', timeout: 15000 });
  assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
  return result;
}

test('bcrypt input policy counts encoded bytes and never silently truncates', () => {
  runPython(example('skills/sharp-edges/references/auth-patterns.md', 'def encode_bcrypt_password('), `
assert encode_bcrypt_password('a' * 72) == b'a' * 72
assert encode_bcrypt_password('界' * 24) == ('界' * 24).encode('utf-8')
for password in ['a' * 73, '界' * 25, 'a' * 71 + 'é']:
    try:
        encode_bcrypt_password(password)
    except ValueError:
        pass
    else:
        raise AssertionError('over-limit encoded password accepted')
`);
});

test('PHP password case study uses a password verifier rather than a raw hash comparison', () => {
  const code = example('skills/sharp-edges/references/case-studies.md', 'password_verify(', 'php');
  assert.match(code, /is_string\(\$password\)/);
  assert.doesNotMatch(code, /hash_equals\(|hash\(/);
});

test('PHP password case study rejects missing, array and wrong passwords', (t) => {
  const probe = spawnSync('php', ['--version'], { encoding: 'utf8', timeout: 15000 });
  if (probe.error?.code === 'ENOENT') {
    t.skip('PHP CLI unavailable; verifier example not runtime-validated');
    return;
  }
  assert.equal(probe.status, 0, probe.error?.message || probe.stderr);
  const code = example('skills/sharp-edges/references/case-studies.md', 'password_verify(', 'php');
  const result = spawnSync('php', ['-r', `
function authenticate() { $GLOBALS['accepted'] = true; }
$stored_hash = password_hash('correct-password', PASSWORD_DEFAULT);
foreach ([[], ['password' => ['anything']], ['password' => 'wrong'], ['password' => 'correct-password']] as $post) {
    $_POST = $post;
    $GLOBALS['accepted'] = false;
    ${code}
    $expected = isset($post['password']) && $post['password'] === 'correct-password';
    if ($GLOBALS['accepted'] !== $expected) { throw new Exception('unexpected authentication result'); }
}
`], { encoding: 'utf8', timeout: 15000 });
  assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
});

test('single-use token consume rejects expiry, wrong binding and replay, including concurrent claims', () => {
  runPython(example('skills/sharp-edges/references/auth-patterns.md', 'def consume_reset_token('), `
import sqlite3
import tempfile
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from pathlib import Path

with tempfile.TemporaryDirectory() as directory:
    db_path = str(Path(directory) / 'tokens.sqlite')
    with sqlite3.connect(db_path) as db:
        db.execute('CREATE TABLE reset_tokens (token_digest TEXT PRIMARY KEY, account_id TEXT NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER)')
        db.executemany('INSERT INTO reset_tokens VALUES (?, ?, ?, NULL)', [
            ('valid', 'account', 101), ('expired', 'account', 100),
            ('concurrent', 'account', 101), ('rollback', 'account', 101),
        ])
    def claim(digest, account='account', now=100):
        db = sqlite3.connect(db_path, timeout=5)
        try:
            with db:
                return consume_reset_token(db, digest, account, now)
        finally:
            db.close()
    assert not claim('missing')
    assert not claim('expired')
    assert not claim('valid', 'wrong-account')
    assert claim('valid')
    assert not claim('valid')
    barrier = Barrier(2)
    def race(_):
        barrier.wait()
        return claim('concurrent')
    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(race, range(2))) == [False, True]
    db = sqlite3.connect(db_path)
    try:
        try:
            with db:
                assert consume_reset_token(db, 'rollback', 'account', 100)
                raise RuntimeError('password change failed')
        except RuntimeError:
            pass
    finally:
        db.close()
    assert claim('rollback')
`);
});

test('permission parser in the auth reference rejects malformed representations without authorizing a valid ADMIN claim', () => {
  runPython(example('skills/sharp-edges/references/auth-patterns.md', 'def parse_permissions('), `
assert parse_permissions([]) == frozenset()
permissions = parse_permissions(['read', 'write', 'read'])
assert permissions == frozenset({Permission.READ, Permission.WRITE})
assert Permission.ADMIN not in permissions
assert 'read' not in permissions
for value in ['read,admin', ['readonly_admin_viewer'], ['READ'], [''], [1], [True], [None], {}, None]:
    try:
        parse_permissions(value)
    except (TypeError, ValueError):
        pass
    else:
        raise AssertionError(f'accepted invalid representation: {value!r}')
assert parse_permissions(['admin']) == frozenset({Permission.ADMIN})
try:
    permissions.add(Permission.ADMIN)
except AttributeError:
    pass
else:
    raise AssertionError('parsed permission set is mutable')
`);
});

test('sharp-edges entry no longer duplicates the permission parser', () => {
  const source = fs.readFileSync(path.join(root, 'skills/sharp-edges/SKILL.md'), 'utf8');
  assert.doesNotMatch(source, /def parse_permissions\(/);
  assert.match(source, /references\/auth-patterns\.md#permissions-as-strings/);
});

test('Python mutable default example shares one list across calls', () => {
  runPython(example('skills/sharp-edges/references/lang-python.md', 'def append_to(item, target=[])'), `
assert append_to(3) == [1, 2, 3]
assert register('a') is register('b')
`);
});

test('Python identity claims: literal "is" warns, cached small ints are identical, separately built ints need ==', () => {
  const warning = spawnSync('python3', ['-I', '-W', 'error', '-c', 'x = 7\nprint(x is 7)'], { encoding: 'utf8', timeout: 15000 });
  assert.notEqual(warning.status, 0, 'literal identity comparison should be rejected under -W error');
  assert.match(warning.stderr, /"is" with (a literal|'int' literal)/);
  runPython('', `
a = 256; b = 256
assert a is b
assert int("1000") == 1000
`);
});

test('PyYAML 6 yaml.load without a Loader raises TypeError as the Python reference states', (t) => {
  const probe = spawnSync('python3', ['-c', 'import yaml; print(yaml.__version__)'], { encoding: 'utf8', timeout: 15000 });
  if (probe.status !== 0) {
    t.skip('PyYAML unavailable; loader contract not runtime-validated');
    return;
  }
  const major = Number(probe.stdout.trim().split('.')[0]);
  if (major < 6) {
    t.skip(`PyYAML ${probe.stdout.trim()} predates the Loader requirement`);
    return;
  }
  runPython('import yaml', `
try:
    yaml.load("a: 1")
except TypeError:
    pass
else:
    raise AssertionError('yaml.load accepted a call without Loader')
assert yaml.safe_load("a: 1") == {"a": 1}
assert yaml.load("a: 1", Loader=yaml.SafeLoader) == {"a": 1}
`);
});

test('JavaScript prototype pollution example pollutes at the copy, not at JSON.parse', () => {
  runNode(example('skills/sharp-edges/references/lang-javascript.md', 'function merge(target, source)', 'javascript'), `
const assert = require('node:assert/strict');
assert.equal(user.isAdmin, true);
assert.equal(({}).isAdmin, undefined);
assert.equal(Object.assign({}, JSON.parse('{"__proto__": {"isAdmin": true}}')).isAdmin, true);
const parsed = JSON.parse('{"__proto__": {"isAdmin": true}}');
assert.equal(parsed.isAdmin, undefined);
assert.ok(Object.prototype.hasOwnProperty.call(parsed, '__proto__'));
`);
});

test('JavaScript parseInt and JSON number claims hold in Node', () => {
  runNode(example('skills/sharp-edges/references/lang-javascript.md', 'parseInt("10", 0)', 'javascript'), `
const assert = require('node:assert/strict');
assert.equal(parseInt("08"), 8);
assert.equal(parseInt("0x10"), 16);
assert.equal(parseInt("10", 0), 10);
assert.ok(Number.isNaN(parseInt("10", 1)));
assert.equal(parseInt("123abc"), 123);
assert.equal(parseInt("1e3"), 1);
assert.equal(Number("1e3"), 1000);
assert.equal(JSON.parse('{"id": 9007199254740993}').id, 9007199254740992);
assert.equal([] == ![], true);
assert.equal("0" == false, true);
`);
});


test('JavaScript Unicode NFC/grapheme claims and NIST sha3-256 vs Ethereum keccak256 selector mismatch hold in Node', () => {
  const crypto = require('node:crypto');
  const assert = require('node:assert/strict');
  runNode(example('skills/sharp-edges/references/lang-javascript.md', 'Intl.Segmenter', 'javascript'), String.raw`
const assert = require('node:assert/strict');
assert.equal("é" === "é", false);
assert.equal("é".normalize("NFC") === "é".normalize("NFC"), true);
assert.equal(cluster.slice(0, 2), "\u{1F468}");
const firstGrapheme = Array.from(new Intl.Segmenter("en", { granularity: "grapheme" }).segment(cluster), s => s.segment)[0];
assert.equal(firstGrapheme, cluster);
assert.deepEqual(Array.from("é".match(/\w+/u)), ["e"]);
assert.deepEqual("é".match(/[\p{L}\p{M}\p{N}_]+/gu), ["é"]);
`);
  const sha3Selector = crypto.createHash('sha3-256').update('transfer(address,uint256)').digest('hex').slice(0, 8);
  assert.equal(sha3Selector, '4b40e901');
  assert.notEqual(sha3Selector, 'a9059cbb');
});
