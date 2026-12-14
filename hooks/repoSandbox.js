'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { realpathNearestExisting } = require('./mitosis-config.js');

const NULL_HOOKS_PATH = process.platform === 'win32' ? 'NUL' : '/dev/null';
const ALLOWED_ENV_PLACEHOLDER_RE = /^\.env\.(?:example|sample|template|dist)$/i;

const SECRET_RESET_PATTERNS = [
  ':(glob)**/.env',
  ':(glob)**/.env.*',
  ':(glob)**/*.pem',
  ':(glob)**/*.key',
  ':(glob)**/*.p12',
  ':(glob)**/*.pfx',
  ':(glob)**/*credentials*',
  ':(glob)**/*secret*',
  ':(glob)**/id_rsa*',
  ':(glob)**/id_ed25519*',
  ':(glob)**/id_ecdsa*',
  ':(glob)**/.npmrc',
  ':(glob)**/.pypirc',
  ':(glob)**/.netrc',
];

function toPosix(p) {
  return String(p || '').split(path.sep).join('/');
}

function splitNul(text) {
  if (!text) return [];
  return text.split('\0').filter(Boolean);
}

function isSecretRepoPath(relPosix) {
  const clean = String(relPosix || '').replace(/^\/+/, '');
  const parts = clean.split('/').filter(Boolean);
  if (parts.length === 0) return false;
  if (parts[0] === '.git') return true;
  const base = parts[parts.length - 1];
  const lower = base.toLowerCase();
  if (lower === '.env' || lower.startsWith('.env.')) {
    return !ALLOWED_ENV_PLACEHOLDER_RE.test(base);
  }
  if (/\.(?:pem|key|p12|pfx)$/i.test(base)) return true;
  if (/^id_(?:rsa|ed25519|ecdsa)/i.test(base)) return true;
  if (lower === '.npmrc' || lower === '.pypirc' || lower === '.netrc') return true;
  if (/(?:credentials|secret)/i.test(base)) return true;
  return false;
}

function assertNoSymlinkPath(rawPath, baseCwd = process.cwd()) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new Error('Refusing empty mechanical I/O path');
  }
  // 1. Walk raw segments before '..' lexical collapse so `symlink_dir/../leaf` is caught.
  let curRaw = path.isAbsolute(rawPath) ? path.parse(rawPath).root : path.resolve(baseCwd);
  const rawTail = path.isAbsolute(rawPath) ? rawPath.slice(curRaw.length) : rawPath;
  for (const seg of rawTail.split(/[\\/]+/).filter(Boolean)) {
    if (seg === '.') continue;
    if (seg === '..') {
      curRaw = path.dirname(curRaw);
      continue;
    }
    if (seg === '.git') {
      throw new Error(`Refusing .git path segment in mechanical I/O target: ${rawPath}`);
    }
    curRaw = path.join(curRaw, seg);
    try {
      if (fs.lstatSync(curRaw).isSymbolicLink()) {
        throw new Error(`Refusing symlinked mechanical I/O path component: ${curRaw}`);
      }
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) break;
      throw err;
    }
  }

  // 2. Walk resolved absolute path segments and verify canonical nearest-existing ancestor matches.
  const abs = path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(baseCwd, rawPath);
  const root = path.parse(abs).root;
  let curAbs = root;
  for (const seg of abs.slice(root.length).split(path.sep).filter(Boolean)) {
    if (seg === '.git') {
      throw new Error(`Refusing .git path segment in mechanical I/O target: ${abs}`);
    }
    curAbs = path.join(curAbs, seg);
    try {
      if (fs.lstatSync(curAbs).isSymbolicLink()) {
        throw new Error(`Refusing symlinked mechanical I/O path component: ${curAbs}`);
      }
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) break;
      throw err;
    }
  }

  const canonical = realpathNearestExisting(abs);
  if (canonical !== abs) {
    throw new Error(`Refusing symlinked ancestor in mechanical I/O path: ${abs} -> ${canonical}`);
  }
  return abs;
}

function isWithinCanonicalRoot(candidateAbs, rootAbs) {
  const rel = path.relative(rootAbs, candidateAbs);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function assertConfinedWriteTarget(targetPath, allowedRoots, baseCwd) {
  const absTarget = assertNoSymlinkPath(targetPath, baseCwd);
  const cleanRoots = allowedRoots
    .filter((r) => typeof r === 'string' && r.trim())
    .map((r) => assertNoSymlinkPath(r, baseCwd));
  if (cleanRoots.length === 0 || !cleanRoots.some((root) => isWithinCanonicalRoot(absTarget, root))) {
    throw new Error(
      `Mechanical I/O target ${absTarget} is outside allowed root confinement (${cleanRoots.join(', ')})`,
    );
  }
  return absTarget;
}

function hasSymlinkAlongRelative(rootReal, relPosix) {
  const segments = String(relPosix || '').split('/').filter(Boolean);
  let cur = rootReal;
  for (const seg of segments) {
    if (seg === '.' || seg === '..' || seg === '.git') return true;
    cur = path.join(cur, seg);
    try {
      const st = fs.lstatSync(cur);
      if (st.isSymbolicLink()) return true;
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return false;
      return true;
    }
  }
  return false;
}

function execFileAsync(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    try {
      execFile(
        cmd,
        args,
        {
          cwd: opts.cwd,
          encoding: opts.encoding ?? 'utf8',
          maxBuffer: opts.maxBuffer ?? 64 * 1024 * 1024,
          signal: opts.signal,
          windowsHide: true,
        },
        (error, stdout, stderr) => {
          resolve({
            ok: !error,
            code: error && typeof error.code === 'number' ? error.code : error ? 1 : 0,
            error,
            stdout: stdout ?? '',
            stderr: stderr ?? '',
          });
        },
      );
    } catch (syncErr) {
      resolve({
        ok: false,
        code: 1,
        error: syncErr,
        stdout: '',
        stderr: String(syncErr && syncErr.message ? syncErr.message : syncErr),
      });
    }
  });
}

function runGit(gitRoot, gitArgs, opts = {}) {
  return execFileAsync(
    'git',
    ['-c', `core.hooksPath=${NULL_HOOKS_PATH}`, '-C', gitRoot, ...gitArgs],
    opts,
  );
}

async function resolveCanonicalRepoRoot(targetDir, fallbackCwd, opts = {}) {
  const start = path.resolve(targetDir || fallbackCwd || process.cwd());
  const top = await runGit(start, ['rev-parse', '--show-toplevel'], { signal: opts.signal });
  const rawRoot = top.ok && top.stdout.trim() ? top.stdout.trim() : start;
  return fs.realpathSync(rawRoot);
}

module.exports = {
  NULL_HOOKS_PATH,
  SECRET_RESET_PATTERNS,
  ALLOWED_ENV_PLACEHOLDER_RE,
  toPosix,
  splitNul,
  isSecretRepoPath,
  assertNoSymlinkPath,
  isWithinCanonicalRoot,
  assertConfinedWriteTarget,
  hasSymlinkAlongRelative,
  execFileAsync,
  runGit,
  resolveCanonicalRepoRoot,
};
