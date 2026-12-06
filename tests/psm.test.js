const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

const root = path.join(__dirname, '..');
const psmDir = path.join(root, 'skills', 'session-manager');
const psmScript = path.join(psmDir, 'psm.sh');

test('psm.sh and all lib/*.sh pass bash -n syntax check', () => {
  const libDir = path.join(psmDir, 'lib');
  const libFiles = fs.readdirSync(libDir)
    .filter((f) => f.endsWith('.sh'))
    .map((f) => path.join(libDir, f));
  const scripts = [psmScript, ...libFiles];
  for (const script of scripts) {
    const res = spawnSync('bash', ['-n', script], { encoding: 'utf8' });
    assert.equal(res.status, 0, `${script}: ${res.stderr}`);
  }
});

test('psm workflow: feature, status outside tmux, dirty kill protection, and multi-session cleanup', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-psm-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const homeDir = path.join(tmpDir, 'home');
  const binDir = path.join(tmpDir, 'bin');
  const remoteRepo = path.join(tmpDir, 'remote.git');
  const localRepo = path.join(tmpDir, 'repo');

  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });

  // Stub gh CLI
  const ghStub = path.join(binDir, 'gh');
  fs.writeFileSync(ghStub, `#!/bin/bash
if [[ "$1" == "issue" && "$2" == "view" ]]; then
  num="$3"
  if [[ "$*" == *"closed"* ]]; then
    echo '{"closed":true}'
  else
    jq -n --argjson n "$num" '{number:$n,title:("Issue " + ($n|tostring)),body:"desc",labels:[],url:("https://github.com/acme/demo/issues/" + ($n|tostring))}'
  fi
  exit 0
fi
if [[ "$1" == "pr" && "$2" == "view" ]]; then
  num="$3"
  if [[ "$*" == *"merged"* ]]; then
    echo "Unknown JSON field: \"merged\"" >&2
    exit 1
  elif [[ "$*" == *"--json state"* ]]; then
    echo '{"state":"MERGED"}'
  else
    jq -n --argjson n "$num" '{number:$n,title:("PR " + ($n|tostring)),author:{login:"dev"},headRefName:("pr-" + ($n|tostring)),baseRefName:"main",body:"pr",url:("https://github.com/owner/unaliased-repo/pull/" + ($n|tostring))}'
  fi
  exit 0
fi
exit 1
`, { mode: 0o755 });

  // Create bare remote and local clone with main branch and PR ref
  assert.equal(spawnSync('git', ['init', '--bare', '-b', 'main', remoteRepo]).status, 0);
  assert.equal(spawnSync('git', ['init', '-b', 'main', localRepo]).status, 0);
  assert.equal(spawnSync('git', ['-C', localRepo, 'config', 'user.email', 'test@example.com']).status, 0);
  assert.equal(spawnSync('git', ['-C', localRepo, 'config', 'user.name', 'Test User']).status, 0);
  fs.writeFileSync(path.join(localRepo, 'README.md'), '# Demo\n');
  assert.equal(spawnSync('git', ['-C', localRepo, 'add', 'README.md']).status, 0);
  assert.equal(spawnSync('git', ['-C', localRepo, 'commit', '-m', 'init']).status, 0);
  assert.equal(spawnSync('git', ['-C', localRepo, 'remote', 'add', 'origin', remoteRepo]).status, 0);
  assert.equal(spawnSync('git', ['-C', localRepo, 'push', '-u', 'origin', 'main']).status, 0);
  assert.equal(spawnSync('git', ['-C', localRepo, 'push', 'origin', 'HEAD:refs/pull/20/head']).status, 0);

  // Also prepare ~/Workspace/unaliased-repo for unaliased owner/unaliased-repo#20 resolution
  const unaliasedLocal = path.join(homeDir, 'Workspace', 'unaliased-repo');
  fs.mkdirSync(path.dirname(unaliasedLocal), { recursive: true });
  assert.equal(spawnSync('git', ['clone', remoteRepo, unaliasedLocal]).status, 0);

  // Configure ~/.psm/projects.json
  const psmConfigDir = path.join(homeDir, '.psm');
  fs.mkdirSync(psmConfigDir, { recursive: true });
  fs.writeFileSync(path.join(psmConfigDir, 'projects.json'), JSON.stringify({
    aliases: {
      demo: {
        repo: 'acme/demo',
        local: localRepo,
        default_base: 'main',
      },
    },
    defaults: {
      worktree_root: path.join(psmConfigDir, 'worktrees'),
      cleanup_after_days: 14,
      auto_cleanup_merged: true,
    },
  }, null, 2));

  const env = {
    ...process.env,
    HOME: homeDir,
    PATH: `${binDir}:${process.env.PATH}`,
    TMUX: '',
  };

  const runPsm = (args, cwd = localRepo) => spawnSync('bash', [psmScript, ...args], {
    cwd,
    env,
    encoding: 'utf8',
  });

  // 1. Unknown project alias in `psm.sh fix unknown#1` exits cleanly with error message
  const unknownRes = runPsm(['fix', 'unknown#1', 'true', 'true']);
  assert.notEqual(unknownRes.status, 0);
  assert.match(unknownRes.stderr, /Failed to parse reference: unknown#1/);

  // 2. `psm.sh feature` creates a worktree and registers the session, keeping git status clean
  const featRes = runPsm(['feature', 'demo', 'auth-flow', 'true', 'true']);
  assert.equal(featRes.status, 0, featRes.stderr);

  const sessionsPath = path.join(psmConfigDir, 'sessions.json');
  const sessionsAfterFeat = JSON.parse(fs.readFileSync(sessionsPath, 'utf8'));
  const featSession = sessionsAfterFeat.sessions['demo:feat-auth-flow'];
  assert.ok(featSession, 'feature session registered in sessions.json');
  assert.ok(fs.existsSync(featSession.worktree), 'feature worktree created on disk');

  const porcelain = spawnSync('git', ['-C', featSession.worktree, 'status', '--porcelain'], { encoding: 'utf8' });
  assert.equal(porcelain.status, 0);
  assert.equal(porcelain.stdout.trim(), '', 'worktree git status --porcelain is completely clean');

  // 3. `psm.sh status` run from inside that worktree, a subdirectory, outside any worktree, and with multiple active sessions
  const secondFeatRes = runPsm(['feature', 'demo', '../second-flow', 'true', 'true']);
  assert.equal(secondFeatRes.status, 0, secondFeatRes.stderr);
  const secondFeatSession = JSON.parse(fs.readFileSync(sessionsPath, 'utf8')).sessions['demo:feat-second-flow'];
  assert.ok(secondFeatSession, 'sanitized ../second-flow feature session registered without leading dash');

  const statusRes = runPsm(['status'], featSession.worktree);
  assert.equal(statusRes.status, 0, statusRes.stderr);
  assert.equal(statusRes.stderr.trim(), '');
  assert.match(statusRes.stdout, /Current Session: demo:feat-auth-flow/);
  assert.match(statusRes.stdout, /Type:\s+feature/);
  assert.match(statusRes.stdout, /Branch:\s+feature\/auth-flow/);
  assert.match(statusRes.stdout, /Working:\s+clean/);

  const nestedSubdir = path.join(featSession.worktree, 'nested', 'dir');
  fs.mkdirSync(nestedSubdir, { recursive: true });
  const subdirStatusRes = runPsm(['status'], nestedSubdir);
  assert.equal(subdirStatusRes.status, 0, subdirStatusRes.stderr);
  assert.match(subdirStatusRes.stdout, /Current Session: demo:feat-auth-flow/);

  const outsideStatusRes = runPsm(['status'], tmpDir);
  assert.equal(outsideStatusRes.status, 0, outsideStatusRes.stderr);
  assert.match(outsideStatusRes.stdout, /Not in a PSM session/);

  const killSecondFeat = runPsm(['kill', 'demo:feat-second-flow']);
  assert.equal(killSecondFeat.status, 0, killSecondFeat.stderr);

  // 3b. `psm_sanitize` and `psm_slugify` strip newlines and boundary hyphens after truncation
  const slugRes = spawnSync('bash', [
    '-c',
    `source "${path.join(psmDir, 'lib', 'parse.sh')}" && printf '%s|%s\\n' "$(psm_sanitize '../feature\nname---')" "$(psm_slugify $'First line\\nSecond line' 11)"`,
  ], { encoding: 'utf8' });
  assert.equal(slugRes.status, 0, slugRes.stderr);
  assert.equal(slugRes.stdout.trim(), 'feature-name|first-line');

  // 4. `psm.sh kill <session_id>` refuses to delete a dirty worktree, supports --dry-run, then succeeds with --force
  fs.writeFileSync(path.join(featSession.worktree, 'dirty.txt'), 'uncommitted\n');
  const dirtyStatusRes = runPsm(['status'], featSession.worktree);
  assert.equal(dirtyStatusRes.status, 0, dirtyStatusRes.stderr);
  assert.equal(dirtyStatusRes.stderr.trim(), '');
  assert.match(dirtyStatusRes.stdout, /Working:\s+dirty \(uncommitted changes\)/);

  const dirtyDryRun = runPsm(['kill', 'demo:feat-auth-flow', '--dry-run']);
  assert.notEqual(dirtyDryRun.status, 0, 'dry-run kill must still fail on dirty worktree without --force');
  assert.match(dirtyDryRun.stderr, /Worktree has uncommitted changes/);

  const forceDryRun = runPsm(['kill', 'demo:feat-auth-flow', '--force', '--dry-run']);
  assert.equal(forceDryRun.status, 0, forceDryRun.stderr);
  assert.match(forceDryRun.stdout, /\[DRY-RUN\] Would remove worktree:/);
  assert.ok(fs.existsSync(featSession.worktree), 'worktree remains after --dry-run');
  assert.ok(
    JSON.parse(fs.readFileSync(sessionsPath, 'utf8')).sessions['demo:feat-auth-flow'],
    'session remains registered after --dry-run',
  );

  const dirtyKill = runPsm(['kill', 'demo:feat-auth-flow']);
  assert.notEqual(dirtyKill.status, 0, 'kill must fail on dirty worktree');
  assert.match(dirtyKill.stderr, /Worktree has uncommitted changes/);
  assert.ok(fs.existsSync(featSession.worktree), 'dirty worktree remains intact');
  assert.ok(
    JSON.parse(fs.readFileSync(sessionsPath, 'utf8')).sessions['demo:feat-auth-flow'],
    'dirty session remains registered',
  );

  const forceKill = runPsm(['kill', 'demo:feat-auth-flow', '--force']);
  assert.equal(forceKill.status, 0, forceKill.stderr);
  assert.ok(!fs.existsSync(featSession.worktree), 'worktree removed with --force');
  assert.equal(
    JSON.parse(fs.readFileSync(sessionsPath, 'utf8')).sessions['demo:feat-auth-flow'],
    undefined,
    'session removed from registry after force kill',
  );

  // Also verify kill succeeds once clean (without --force)
  const featClean = runPsm(['feature', 'demo', 'clean-flow', 'true', 'true']);
  assert.equal(featClean.status, 0, featClean.stderr);
  const cleanKill = runPsm(['kill', 'demo:feat-clean-flow']);
  assert.equal(cleanKill.status, 0, cleanKill.stderr);

  // 4b. `--no-claude` and `--no-tmux` CLI flags work across feature, fix, and review
  const featFlags = runPsm(['feature', 'demo', 'flag-flow', '--no-claude', '--no-tmux']);
  assert.equal(featFlags.status, 0, featFlags.stderr);
  assert.ok(
    JSON.parse(fs.readFileSync(sessionsPath, 'utf8')).sessions['demo:feat-flag-flow'],
    'feature session created with --no-claude --no-tmux flags',
  );
  assert.equal(runPsm(['kill', 'demo:feat-flag-flow']).status, 0);

  const fixFlags = runPsm(['fix', '--no-claude', '--no-tmux', 'demo#11']);
  assert.equal(fixFlags.status, 0, fixFlags.stderr);
  assert.ok(
    JSON.parse(fs.readFileSync(sessionsPath, 'utf8')).sessions['demo:issue-11'],
    'fix session created with --no-claude --no-tmux flags',
  );
  assert.equal(runPsm(['kill', 'demo:issue-11']).status, 0);

  const revFlags = runPsm(['review', 'owner/unaliased-repo#20', '--no-claude', '--no-tmux']);
  assert.equal(revFlags.status, 0, revFlags.stderr);
  assert.ok(
    JSON.parse(fs.readFileSync(sessionsPath, 'utf8')).sessions['owner-unaliased-repo:pr-20'],
    'review session created with --no-claude --no-tmux flags',
  );
  assert.equal(runPsm(['kill', 'owner-unaliased-repo:pr-20']).status, 0);

  // 5. `psm.sh cleanup` cleans both aliased fix session and unaliased review session, and supports --dry-run
  const fix1 = runPsm(['fix', 'demo#10', 'true', 'true']);
  assert.equal(fix1.status, 0, fix1.stderr);
  const revUnaliased = runPsm(['review', 'owner/unaliased-repo#20', 'true', 'true']);
  assert.equal(revUnaliased.status, 0, revUnaliased.stderr);

  const cleanupDryRun = runPsm(['cleanup', '--dry-run']);
  assert.equal(cleanupDryRun.status, 0, cleanupDryRun.stderr);
  assert.match(cleanupDryRun.stdout, /\[DRY-RUN\] Would remove worktree:/);
  assert.equal(
    Object.keys(JSON.parse(fs.readFileSync(sessionsPath, 'utf8')).sessions).length,
    2,
    'both sessions remain registered after cleanup --dry-run',
  );

  const cleanupRes = runPsm(['cleanup']);
  assert.equal(cleanupRes.status, 0, cleanupRes.stderr);
  assert.match(cleanupRes.stdout, /Cleanup complete - removed 2 session\(s\)/);

  const sessionsAfterCleanup = JSON.parse(fs.readFileSync(sessionsPath, 'utf8'));
  assert.deepEqual(sessionsAfterCleanup.sessions, {});

  // 6. jq parameterization prevents filter injection in session/config/parse helpers
  const injectionPayload = 'demo"]); system("touch /tmp/pwned"); //';
  const jqInjRes = spawnSync('bash', [
    '-c',
    `source "${path.join(psmDir, 'lib', 'config.sh')}" && source "${path.join(psmDir, 'lib', 'session.sh')}" && source "${path.join(psmDir, 'lib', 'parse.sh')}" && psm_get_session "$1" && psm_list_sessions "$1" && psm_get_sessions_by_state "$1" && (psm_get_project "$1" || true) && (psm_find_alias_for_repo "$1" || true)`,
    '--',
    injectionPayload,
  ], { env, encoding: 'utf8' });
  assert.equal(jqInjRes.status, 0, jqInjRes.stderr);
  assert.equal(jqInjRes.stdout.trim(), '');

  // 7. lib/tmux.sh handles colon-containing session names against a real isolated tmux server
  const whichTmux = spawnSync('bash', ['-c', 'command -v tmux'], { encoding: 'utf8' });
  if (whichTmux.status === 0) {
    const realTmux = whichTmux.stdout.trim();
    const sockName = `psm-test-sock-${process.pid}`;
    const tmuxWrapper = path.join(binDir, 'tmux');
    fs.writeFileSync(tmuxWrapper, `#!/bin/bash\nexec "${realTmux}" -L "${sockName}" -f /dev/null "$@"\n`, { mode: 0o755 });
    t.after(() => {
      spawnSync(realTmux, ['-L', sockName, 'kill-server'], { encoding: 'utf8' });
    });

    const tmuxTestRes = spawnSync('bash', [
      '-c',
      `source "${path.join(psmDir, 'lib', 'tmux.sh')}"
       s="psm:demo:pr-20"
       c=$(psm_create_tmux_session "$s" "${tmpDir}")
       [[ "$c" == "created|$s" ]] || { echo "create failed: $c" >&2; exit 1; }
       psm_tmux_session_exists "$s" || { echo "exists check failed" >&2; exit 1; }
       dup=$(psm_create_tmux_session "$s" "${tmpDir}" || true)
       [[ "$dup" == "exists|$s" ]] || { echo "dup check failed: $dup" >&2; exit 1; }
       l=$(psm_launch_claude "$s")
       [[ "$l" == "launched|$s" ]] || { echo "launch failed: $l" >&2; exit 1; }
       k=$(psm_kill_tmux_session "$s")
       [[ "$k" == "killed|$s" ]] || { echo "kill failed: $k" >&2; exit 1; }
       ! psm_tmux_session_exists "$s" || { echo "still exists after kill" >&2; exit 1; }
      `,
    ], { env, encoding: 'utf8' });
    assert.equal(tmuxTestRes.status, 0, tmuxTestRes.stderr);
  }
});

test('psm CLI argument validation, flag precedence, --no-tmux output, and empty-slug handling', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-psm-val-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const homeDir = path.join(tmpDir, 'home');
  const binDir = path.join(tmpDir, 'bin');
  const remoteRepo = path.join(tmpDir, 'remote.git');
  const localRepo = path.join(tmpDir, 'repo');

  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });

  const claudeLog = path.join(tmpDir, 'claude.log');

  // Stub gh CLI that supports empty-slug non-ASCII issue titles
  const ghStub = path.join(binDir, 'gh');
  fs.writeFileSync(ghStub, `#!/bin/bash
if [[ "$1" == "issue" && "$2" == "view" ]]; then
  num="$3"
  if [[ "$num" == "99" ]]; then
    jq -n --argjson n "$num" '{number:$n,title:"修复！！！",body:"desc",labels:[],url:"https://github.com/acme/demo/issues/99"}'
  else
    jq -n --argjson n "$num" '{number:$n,title:("Issue " + ($n|tostring)),body:"desc",labels:[],url:("https://github.com/acme/demo/issues/" + ($n|tostring))}'
  fi
  exit 0
fi
if [[ "$1" == "pr" && "$2" == "view" ]]; then
  num="$3"
  jq -n --argjson n "$num" '{number:$n,title:("PR " + ($n|tostring)),author:{login:"dev"},headRefName:("pr-" + ($n|tostring)),baseRefName:"main",body:"pr",url:("https://github.com/acme/demo/pull/" + ($n|tostring))}'
  exit 0
fi
exit 1
`, { mode: 0o755 });

  // Stub tmux to observe session creation and send-keys (claude launch)
  const tmuxSessionsFile = path.join(tmpDir, 'tmux-sessions.txt');
  fs.writeFileSync(tmuxSessionsFile, '');
  const tmuxStub = path.join(binDir, 'tmux');
  fs.writeFileSync(tmuxStub, `#!/bin/bash
if [[ "$1" == "list-sessions" ]]; then
  cat "${tmuxSessionsFile}"
  exit 0
fi
if [[ "$1" == "new-session" ]]; then
  shift
  name=""
  while [[ $# -gt 0 ]]; do
    if [[ "$1" == "-s" ]]; then
      name="$2"
      shift 2
    else
      shift
    fi
  done
  echo "\\$1|\${name}" >> "${tmuxSessionsFile}"
  exit 0
fi
if [[ "$1" == "send-keys" ]]; then
  echo "$*" >> "${claudeLog}"
  exit 0
fi
if [[ "$1" == "kill-session" ]]; then
  : > "${tmuxSessionsFile}"
  exit 0
fi
exit 0
`, { mode: 0o755 });

  assert.equal(spawnSync('git', ['init', '--bare', '-b', 'main', remoteRepo]).status, 0);
  assert.equal(spawnSync('git', ['init', '-b', 'main', localRepo]).status, 0);
  assert.equal(spawnSync('git', ['-C', localRepo, 'config', 'user.email', 'test@example.com']).status, 0);
  assert.equal(spawnSync('git', ['-C', localRepo, 'config', 'user.name', 'Test User']).status, 0);
  fs.writeFileSync(path.join(localRepo, 'README.md'), '# Demo\n');
  assert.equal(spawnSync('git', ['-C', localRepo, 'add', 'README.md']).status, 0);
  assert.equal(spawnSync('git', ['-C', localRepo, 'commit', '-m', 'init']).status, 0);
  assert.equal(spawnSync('git', ['-C', localRepo, 'remote', 'add', 'origin', remoteRepo]).status, 0);
  assert.equal(spawnSync('git', ['-C', localRepo, 'push', '-u', 'origin', 'main']).status, 0);
  assert.equal(spawnSync('git', ['-C', localRepo, 'push', 'origin', 'HEAD:refs/pull/25/head']).status, 0);

  const psmConfigDir = path.join(homeDir, '.psm');
  fs.mkdirSync(psmConfigDir, { recursive: true });
  fs.writeFileSync(path.join(psmConfigDir, 'projects.json'), JSON.stringify({
    aliases: {
      demo: {
        repo: 'acme/demo',
        local: localRepo,
        default_base: 'main',
      },
    },
    defaults: {
      worktree_root: path.join(psmConfigDir, 'worktrees'),
      cleanup_after_days: 14,
      auto_cleanup_merged: true,
    },
  }, null, 2));

  const env = {
    ...process.env,
    HOME: homeDir,
    PATH: `${binDir}:${process.env.PATH}`,
    TMUX: '',
  };

  const runPsm = (args) => spawnSync('bash', [psmScript, ...args], {
    cwd: localRepo,
    env,
    encoding: 'utf8',
  });

  // 1. Unknown flag rejection (--dry-run on feature/review/fix, unknown flags on kill/cleanup, missing session on kill --force)
  const featDryRun = runPsm(['feature', 'demo', 'my-feat', '--dry-run']);
  assert.notEqual(featDryRun.status, 0);
  assert.match(featDryRun.stderr, /Unknown option: --dry-run/);

  const revDryRun = runPsm(['review', '--dry-run', 'demo#25']);
  assert.notEqual(revDryRun.status, 0);
  assert.match(revDryRun.stderr, /Unknown option: --dry-run/);

  const fixInvalid = runPsm(['fix', 'demo#10', '--invalid']);
  assert.notEqual(fixInvalid.status, 0);
  assert.match(fixInvalid.stderr, /Unknown option: --invalid/);

  const killUnknown = runPsm(['kill', 'demo:feat-x', '--unknown']);
  assert.notEqual(killUnknown.status, 0);
  assert.match(killUnknown.stderr, /Unknown option: --unknown/);

  const killMissingId = runPsm(['kill', '--force']);
  assert.notEqual(killMissingId.status, 0);
  assert.match(killMissingId.stderr, /Usage: psm kill <session> \[--force\] \[--dry-run\]/);

  const cleanupUnknown = runPsm(['cleanup', '--unknown']);
  assert.notEqual(cleanupUnknown.status, 0);
  assert.match(cleanupUnknown.stderr, /Unknown option: --unknown/);

  // Positional boolean validation and extra positional arguments rejection
  const badBool = runPsm(['review', 'demo#25', 'maybe']);
  assert.notEqual(badBool.status, 0);
  assert.match(badBool.stderr, /Invalid boolean argument/);

  const extraPos = runPsm(['feature', 'demo', 'my-feat', 'true', 'true', 'extra']);
  assert.notEqual(extraPos.status, 0);
  assert.match(extraPos.stderr, /Unexpected argument: extra/);

  // 2. --no-claude precedence over positional `false`
  const precRes = runPsm(['feature', 'demo', 'prec-feat', '--no-claude', 'false']);
  assert.equal(precRes.status, 0, precRes.stderr);
  assert.ok(!fs.existsSync(claudeLog), '--no-claude must not be overwritten by positional false');
  assert.match(precRes.stdout, /Tmux:\s+psm:demo:feat-prec-feat/);
  assert.match(precRes.stdout, /Attach:\s+psm attach demo:feat-prec-feat/);
  assert.doesNotMatch(precRes.stdout, /tmux attach -t psm:/);
  assert.equal(runPsm(['kill', 'demo:feat-prec-feat']).status, 0);

  // 3. --no-tmux output (`Tmux:     none` without broken `tmux attach` or `Attach:` line)
  const noTmuxRev = runPsm(['review', 'demo#25', '--no-tmux']);
  assert.equal(noTmuxRev.status, 0, noTmuxRev.stderr);
  assert.match(noTmuxRev.stdout, /Tmux:\s+none/);
  assert.doesNotMatch(noTmuxRev.stdout, /Attach:/);
  assert.doesNotMatch(noTmuxRev.stdout, /tmux attach -t/);

  // Re-running review when worktree exists with --no-tmux must omit attach hint
  const dupNoTmuxRev = runPsm(['review', 'demo#25', '--no-tmux']);
  assert.equal(dupNoTmuxRev.status, 0, dupNoTmuxRev.stderr);
  assert.match(dupNoTmuxRev.stdout, /Worktree already exists/);
  assert.doesNotMatch(dupNoTmuxRev.stdout, /psm attach/);
  assert.equal(runPsm(['kill', 'demo:pr-25']).status, 0);

  // 4. Empty-slug issue/feature handling
  const emptyFeat = runPsm(['feature', 'demo', '...', '--no-tmux']);
  assert.notEqual(emptyFeat.status, 0);
  assert.match(emptyFeat.stderr, /Feature name must contain at least one ASCII alphanumeric character/);

  const emptySlugFix = runPsm(['fix', 'demo#99', '--no-tmux']);
  assert.equal(emptySlugFix.status, 0, emptySlugFix.stderr);
  assert.match(emptySlugFix.stdout, /Branch:\s+fix\/99\b/);
  assert.doesNotMatch(emptySlugFix.stdout, /fix\/99-/);
  assert.match(emptySlugFix.stdout, /Tmux:\s+none/);
  assert.equal(runPsm(['kill', 'demo:issue-99']).status, 0);
});

test('psm ahead > 0 guard blocks non-force kill/cleanup with salvage state, status previews merge-tree --write-tree conflicts, and falls back gracefully on Git < 2.38', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-psm-ahead-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const homeDir = path.join(tmpDir, 'home');
  const binDir = path.join(tmpDir, 'bin');
  const remoteRepo = path.join(tmpDir, 'remote.git');
  const localRepo = path.join(tmpDir, 'repo');

  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });

  const ghStub = path.join(binDir, 'gh');
  fs.writeFileSync(ghStub, `#!/bin/bash
if [[ "$1" == "issue" && "$2" == "view" ]]; then
  num="$3"
  if [[ "$*" == *"closed"* ]]; then
    echo '{"closed":true}'
  else
    jq -n --argjson n "$num" '{number:$n,title:("Issue " + ($n|tostring)),body:"desc",labels:[],url:("https://github.com/acme/demo/issues/" + ($n|tostring))}'
  fi
  exit 0
fi
exit 1
`, { mode: 0o755 });

  assert.equal(spawnSync('git', ['init', '--bare', '-b', 'main', remoteRepo]).status, 0);
  assert.equal(spawnSync('git', ['init', '-b', 'main', localRepo]).status, 0);
  assert.equal(spawnSync('git', ['-C', localRepo, 'config', 'user.email', 'test@example.com']).status, 0);
  assert.equal(spawnSync('git', ['-C', localRepo, 'config', 'user.name', 'Test User']).status, 0);
  fs.writeFileSync(path.join(localRepo, 'shared.txt'), 'line 1\nline 2\n');
  assert.equal(spawnSync('git', ['-C', localRepo, 'add', 'shared.txt']).status, 0);
  assert.equal(spawnSync('git', ['-C', localRepo, 'commit', '-m', 'base commit']).status, 0);
  assert.equal(spawnSync('git', ['-C', localRepo, 'remote', 'add', 'origin', remoteRepo]).status, 0);
  assert.equal(spawnSync('git', ['-C', localRepo, 'push', '-u', 'origin', 'main']).status, 0);

  // Plant node_modules and .venv in source repo to verify PSM never symlinks them into worktrees.
  fs.mkdirSync(path.join(localRepo, 'node_modules', 'dummy'), { recursive: true });
  fs.mkdirSync(path.join(localRepo, '.venv'), { recursive: true });

  const psmConfigDir = path.join(homeDir, '.psm');
  fs.mkdirSync(psmConfigDir, { recursive: true });
  fs.writeFileSync(path.join(psmConfigDir, 'projects.json'), JSON.stringify({
    aliases: {
      demo: {
        repo: 'acme/demo',
        local: localRepo,
        default_base: 'main',
      },
    },
    defaults: {
      worktree_root: path.join(psmConfigDir, 'worktrees'),
      cleanup_after_days: 14,
      auto_cleanup_merged: true,
    },
  }, null, 2));

  const env = {
    ...process.env,
    HOME: homeDir,
    PATH: `${binDir}:${process.env.PATH}`,
    TMUX: '',
  };

  const runPsm = (args, cwd = localRepo, customEnv = env) => spawnSync('bash', [psmScript, ...args], {
    cwd,
    env: customEnv,
    encoding: 'utf8',
  });

  // 1. Create issue fix session (`demo#42`) and verify zero shared dependency symlinks.
  const fixRes = runPsm(['fix', 'demo#42', '--no-claude', '--no-tmux']);
  assert.equal(fixRes.status, 0, fixRes.stderr);

  const sessionsPath = path.join(psmConfigDir, 'sessions.json');
  const fixSession = JSON.parse(fs.readFileSync(sessionsPath, 'utf8')).sessions['demo:issue-42'];
  assert.ok(fixSession);
  assert.equal(fs.existsSync(path.join(fixSession.worktree, 'node_modules')), false);
  assert.equal(fs.existsSync(path.join(fixSession.worktree, '.venv')), false);

  // 2. Commit unpublished local work (clean working tree, ahead = 1).
  fs.writeFileSync(path.join(fixSession.worktree, 'shared.txt'), 'fix branch line 1\nline 2\n');
  assert.equal(spawnSync('git', ['-C', fixSession.worktree, 'add', 'shared.txt']).status, 0);
  assert.equal(spawnSync('git', ['-C', fixSession.worktree, 'commit', '-m', 'local unpublished fix']).status, 0);

  // Status reports 1 ahead, 0 behind, and clean merge preview.
  const cleanStatus = runPsm(['status'], fixSession.worktree);
  assert.equal(cleanStatus.status, 0, cleanStatus.stderr);
  assert.match(cleanStatus.stdout, /Commits:\s+1 ahead, 0 behind/);
  assert.match(cleanStatus.stdout, /Merge:\s+clean against/);

  // 3. Non-force `psm kill` (and `--dry-run`) refuses deletion when ahead > 0 even though working tree is clean.
  const aheadDryKill = runPsm(['kill', 'demo:issue-42', '--dry-run']);
  assert.notEqual(aheadDryKill.status, 0);
  assert.match(aheadDryKill.stderr, /unmerged commit\(s\) ahead of/);

  const aheadKill = runPsm(['kill', 'demo:issue-42']);
  assert.notEqual(aheadKill.status, 0);
  assert.match(aheadKill.stderr, /1 unmerged commit\(s\) ahead of/);
  assert.ok(fs.existsSync(fixSession.worktree), 'worktree preserved when ahead > 0');

  // 4. Non-force `psm cleanup` (issue #42 is closed in gh stub) refuses deletion and marks session `salvage`.
  const cleanupDry = runPsm(['cleanup', '--dry-run']);
  assert.equal(cleanupDry.status, 0, cleanupDry.stderr);
  assert.equal(
    JSON.parse(fs.readFileSync(sessionsPath, 'utf8')).sessions['demo:issue-42'].state,
    'active',
    'dry-run cleanup must not mutate session state',
  );

  const cleanupSalvage = runPsm(['cleanup']);
  assert.equal(cleanupSalvage.status, 0, cleanupSalvage.stderr);
  assert.match(cleanupSalvage.stdout + cleanupSalvage.stderr, /salvage/);
  assert.ok(fs.existsSync(fixSession.worktree), 'worktree preserved during non-force cleanup');
  assert.equal(
    JSON.parse(fs.readFileSync(sessionsPath, 'utf8')).sessions['demo:issue-42'].state,
    'salvage',
    'blocked cleanup marks session state as salvage',
  );

  const listOut = runPsm(['list']);
  assert.equal(listOut.status, 0, listOut.stderr);
  assert.match(listOut.stdout, /demo:issue-42\s+\|\s+fix\s+\|\s+salvage\s+\|/);

  // 5. Advance main with a conflicting edit and push to origin; verify read-only conflict preview in `psm status`.
  fs.writeFileSync(path.join(localRepo, 'shared.txt'), 'main branch conflicting line 1\nline 2\n');
  assert.equal(spawnSync('git', ['-C', localRepo, 'add', 'shared.txt']).status, 0);
  assert.equal(spawnSync('git', ['-C', localRepo, 'commit', '-m', 'main conflicting update']).status, 0);
  assert.equal(spawnSync('git', ['-C', localRepo, 'push', 'origin', 'main']).status, 0);
  assert.equal(spawnSync('git', ['-C', fixSession.worktree, 'fetch', 'origin', 'main']).status, 0);

  const conflictStatus = runPsm(['status'], fixSession.worktree);
  assert.equal(conflictStatus.status, 0, conflictStatus.stderr);
  assert.match(conflictStatus.stdout, /State:\s+salvage/);
  assert.match(conflictStatus.stdout, /Commits:\s+1 ahead, 1 behind/);
  assert.match(conflictStatus.stdout, /Merge:\s+CONFLICT with .*shared\.txt/);

  // Working tree and index inside fixSession.worktree remain untouched after conflict preview.
  assert.equal(
    spawnSync('git', ['-C', fixSession.worktree, 'status', '--porcelain'], { encoding: 'utf8' }).stdout.trim(),
    '',
  );

  // 6. Simulate Git < 2.38 rejecting `merge-tree --write-tree`: `psm status` degrades gracefully instead of failing.
  const realGit = spawnSync('bash', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  const legacyBinDir = path.join(tmpDir, 'legacy-bin');
  fs.mkdirSync(legacyBinDir, { recursive: true });
  fs.writeFileSync(
    path.join(legacyBinDir, 'git'),
    `#!/bin/bash
for arg in "$@"; do
  if [[ "$arg" == "--write-tree" ]]; then
    echo "error: unknown option 'write-tree'" >&2
    exit 129
  fi
done
exec "${realGit}" "$@"
`,
    { mode: 0o755 },
  );
  const legacyStatus = runPsm(['status'], fixSession.worktree, {
    ...env,
    PATH: `${legacyBinDir}:${binDir}:${process.env.PATH}`,
  });
  assert.equal(legacyStatus.status, 0, legacyStatus.stderr);
  assert.match(legacyStatus.stdout, /Merge:\s+git merge-tree --write-tree unavailable \(Git < 2\.38\)/);

  // 7. `psm cleanup --force` removes the salvage session when explicitly authorized.
  const forceCleanup = runPsm(['cleanup', '--force']);
  assert.equal(forceCleanup.status, 0, forceCleanup.stderr);
  assert.match(forceCleanup.stdout, /Cleanup complete - removed 1 session\(s\)/);
  assert.equal(fs.existsSync(fixSession.worktree), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(sessionsPath, 'utf8')).sessions, {});
});
