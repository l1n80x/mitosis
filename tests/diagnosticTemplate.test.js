const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const script = path.join(__dirname, '../skills/diagnosing-bugs/scripts/hitl-loop.template.sh');
const bashAvailable = spawnSync('bash', ['--version']).status === 0;

test('human reproduction template rejects disconnected stdin without claiming observations', { skip: !bashAvailable }, () => {
  const syntax = spawnSync('bash', ['-n', script], { encoding: 'utf8' });
  assert.equal(syntax.status, 0, syntax.stderr);
  const result = spawnSync('bash', [script], { input: '', encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Interactive input required/);
  assert.match(result.stderr, /return redacted output/);
  assert.doesNotMatch(result.stdout, /Captured|ERRORED=|ERROR_MSG=/);
});
