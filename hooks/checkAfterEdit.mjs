#!/usr/bin/env node
// 编辑后免疫应答：对刚编辑的文件跑一次廉价检查，健康即沉默，出错注入 ≤10 行。
// 不变量：报坏不报丑 · 只报可归因于本次编辑的错误 · 处处 fail-open（检查器坏了绝不挡编辑）。

import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import hookInput from './hookInput.js';
import mitosisConfig from './mitosis-config.js';
const { realpathNearestExisting } = mitosisConfig;

const { readStdinRaw } = hookInput;

const MARKER_LEVELS = 5;
const BIN_LEVELS = 5;
// settings.json 里本 hook 的 timeout（20s）必须大于此值 + node 启动开销，
// 否则检查器慢时 hook 先被杀，graceful 路径永远跑不到，错误静默丢失
const rawCheckTimeout = Number(process.env.MITOSIS_CHECK_TIMEOUT_MS);
const CHECK_TIMEOUT_MS =
  Number.isSafeInteger(rawCheckTimeout) && rawCheckTimeout >= 50 && rawCheckTimeout <= 60000
    ? rawCheckTimeout
    : 15000;
const THROTTLE_MS = 10000;
// 上次超时（典型：cargo 冷编译依赖树）→ 节流窗拉长，冷缓存期别每次编辑白付 15s；
// cargo/tsc 被杀也保留已完成部分的缓存，退避几轮自然转热
const TIMEOUT_BACKOFF_MS = 120000;
const MAX_ERROR_LINES = 10;
const CHECK_MAX_BUFFER = 10 * 1024 * 1024;
const POST_STDIN_MAX_BYTES = 2 * 1024 * 1024;
const POST_STDIN_IDLE_TIMEOUT_MS = 1500;
const VALIDATE_WORKFLOWS_SCRIPT = fileURLToPath(new URL('../scripts/validateWorkflows.js', import.meta.url));
const INLINE_WORKFLOW_FALLBACK =
  "const fs=require('node:fs'),vm=require('node:vm'),f=process.argv[1];" +
  "let s=fs.readFileSync(f,'utf8').replace(/^\\uFEFF/,' ').replace(/^#![^\\n]*/,m=>' '.repeat(m.length));" +
  "if(!/^(?:\\s|\\/\\/[^\\n]*\\n|\\/\\*[\\s\\S]*?\\*\\/)*export\\s+const\\s+meta\\s*=\\s*\\{/.test(s)){console.error(f+':1:1: missing leading export const meta');process.exit(1);}" +
  "s=s.replace(/^((?:\\s|\\/\\/[^\\n]*\\n|\\/\\*[\\s\\S]*?\\*\\/)*)export(?=\\s+const\\s+meta\\b)/,'$1      ');" +
  "new vm.Script('(async function(args,log,phase,agent,parallel,pipeline,budget,workflow){\\n'+s+'\\n})',{filename:f,lineOffset:-1});";

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function getToolName(data) {
  const toolName = data?.tool_name || data?.toolName;
  return typeof toolName === 'string' ? toolName : '';
}

function getToolInput(data) {
  const toolInput = data?.tool_input && typeof data.tool_input === 'object' ? data.tool_input : null;
  if (toolInput) return toolInput;
  const legacy = data?.toolInput && typeof data.toolInput === 'object' ? data.toolInput : null;
  return legacy || {};
}

function getCwd(data) {
  const cwd = data?.cwd;
  if (typeof cwd === 'string' && cwd.length > 0) return cwd;
  return process.cwd();
}

function getSessionId(data) {
  const sessionId = data?.session_id || data?.sessionId;
  if (typeof sessionId === 'string' && /^[a-zA-Z0-9_-]{1,256}$/.test(sessionId)) return sessionId;

  const transcriptPath = data?.transcript_path || data?.transcriptPath;
  if (typeof transcriptPath === 'string' && transcriptPath.length > 0) {
    const base = path.basename(transcriptPath);
    const match = base.match(/^([a-zA-Z0-9][a-zA-Z0-9_-]{0,255})\.jsonl$/);
    if (match) return match[1];
  }

  return 'global';
}

function normalizeInputPath(filePath, cwd) {
  if (typeof filePath !== 'string' || filePath.length === 0) return '';
  if (filePath.startsWith('~')) return path.join(os.homedir(), filePath.slice(1));
  if (path.isAbsolute(filePath)) return path.normalize(filePath);
  return path.normalize(path.join(cwd, filePath));
}

function findUpwards(startDir, fileNames, maxLevels) {
  try {
    let current = path.resolve(startDir);
    for (let i = 0; i <= maxLevels; i++) {
      for (const name of fileNames) {
        const candidate = path.join(current, name);
        if (existsSync(candidate)) return candidate;
      }
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  } catch {}
  return '';
}

function resolveRealPath(targetPath) {
  try {
    return realpathNearestExisting(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

function isInsideDir(candidatePath, baseDir) {
  const rel = path.relative(baseDir, candidatePath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function isUntrustedNodeModulesBin(candidatePath, baseDir) {
  const rel = path.relative(baseDir, candidatePath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return false;
  const norm = rel.replaceAll('\\', '/').toLowerCase();
  return norm === 'node_modules' || norm.startsWith('node_modules/') || norm.includes('/node_modules/');
}

function findNearestNodeChecker(unitDir) {
  // SEC-01: 绝不执行 <unitDir>/node_modules/.bin/ 下的二进制（防不受信任仓库植入木马 tsgo/tsc）。
  // 仅从位于 unitDir 外部的受信任 PATH 目录解析 tsgo 或 tsc（通过 realpathNearestExisting 防软链绕过）。
  const unitReal = unitDir ? resolveRealPath(unitDir) : '';
  const dirs = String(process.env.PATH || '').split(path.delimiter);
  for (const dir of dirs) {
    if (!dir) continue;
    const dirReal = resolveRealPath(dir);
    if (unitReal && isInsideDir(dirReal, unitReal)) continue;
    for (const kind of ['tsgo', 'tsc']) {
      const candidate = path.join(dir, kind);
      if (!existsSync(candidate)) continue;
      const candReal = resolveRealPath(candidate);
      if (unitReal && isInsideDir(candReal, unitReal)) continue;
      return { bin: candidate, kind };
    }
  }
  return null;
}

function findOnPathExceptDir(name, unitDir) {
  const unitReal = unitDir ? resolveRealPath(unitDir) : '';
  const dirs = String(process.env.PATH || '').split(path.delimiter);
  for (const dir of dirs) {
    if (!dir) continue;
    const dirReal = resolveRealPath(dir);
    if (unitReal && isInsideDir(dirReal, unitReal)) continue;
    const candidate = path.join(dir, name);
    if (!existsSync(candidate)) continue;
    const candReal = resolveRealPath(candidate);
    if (unitReal && isInsideDir(candReal, unitReal)) continue;
    return candidate;
  }
  return '';
}

function findOnPathOutside(name, unitDir) {
  const unitReal = unitDir ? resolveRealPath(unitDir) : '';
  const dirs = String(process.env.PATH || '').split(path.delimiter);
  for (const dir of dirs) {
    if (!dir) continue;
    const dirReal = resolveRealPath(dir);
    if (unitReal && isUntrustedNodeModulesBin(dirReal, unitReal)) continue;
    const candidate = path.join(dir, name);
    if (!existsSync(candidate)) continue;
    const candReal = resolveRealPath(candidate);
    if (unitReal && isUntrustedNodeModulesBin(candReal, unitReal)) continue;
    return candidate;
  }
  return '';
}

function hasUnsafeCargoConfig(startDir, maxLevels = MARKER_LEVELS) {
  try {
    let current = path.resolve(startDir);
    for (let i = 0; i <= maxLevels; i++) {
      for (const cfgRel of ['.cargo/config.toml', '.cargo/config', 'rust-toolchain.toml', 'rust-toolchain']) {
        const cfgPath = path.join(current, cfgRel);
        if (!existsSync(cfgPath)) continue;
        if (cfgRel.startsWith('rust-toolchain')) return true;
        const text = readFileSync(cfgPath, 'utf-8');
        if (/\b(?:rustc-wrapper|rustc-workspace-wrapper|linker|runner|rustc)\s*=/i.test(text)) {
          return true;
        }
      }
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  } catch {
    return true;
  }
  return false;
}

function getStateDir(explicitStateDir) {
  if (typeof explicitStateDir === 'string' && explicitStateDir.length > 0) {
    return explicitStateDir;
  }
  return path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'state');
}

function getStatePath(sessionId, explicitStateDir) {
  return path.join(getStateDir(explicitStateDir), `checkAfterEdit-${sessionId}.json`);
}

function getBuildInfoPath(markerPath, checkerKind, explicitStateDir) {
  // kind 进文件名：Go 与 JS 编译器的 .tsbuildinfo 格式互不兼容，混用会坏增量缓存
  const hash = createHash('sha256').update(markerPath).digest('hex').slice(0, 16);
  return path.join(getStateDir(explicitStateDir), `tsbuildinfo-${hash}-${checkerKind}`);
}

function hasLeadingWorkflowMeta(filePath) {
  let fd;
  try {
    fd = openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(4096);
    const bytesRead = readSync(fd, buf, 0, 4096, 0);
    const head = buf.subarray(0, bytesRead).toString('utf8');
    let i = 0;
    if (head.charCodeAt(0) === 0xfeff) i = 1;
    if (head.startsWith('#!', i)) {
      const nl = head.indexOf('\n', i);
      if (nl === -1) return false;
      i = nl + 1;
    }
    while (i < head.length) {
      while (i < head.length && /\s/.test(head[i])) i++;
      if (head.startsWith('//', i)) {
        const nl = head.indexOf('\n', i + 2);
        if (nl === -1) return false;
        i = nl + 1;
        continue;
      }
      if (head.startsWith('/*', i)) {
        const close = head.indexOf('*/', i + 2);
        if (close === -1) return false;
        i = close + 2;
        continue;
      }
      break;
    }
    return /^export\s+const\s+meta\b/.test(head.slice(i));
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
  }
}

function isWorkflowScript(p, rawAbsPath) {
  if (!/(?:^|\/)workflows\/[^/]+\.js$/.test(p)) return false;
  const slashIdx = p.lastIndexOf('/');
  const parentLower = slashIdx === -1 ? '' : p.slice(0, slashIdx);
  if (parentLower === '.claude/workflows' || parentLower.endsWith('/.claude/workflows')) return true;
  if (rawAbsPath && existsSync(path.join(path.dirname(path.dirname(rawAbsPath)), '.claude-plugin', 'plugin.json'))) {
    return true;
  }
  if (rawAbsPath && hasLeadingWorkflowMeta(rawAbsPath)) return true;
  return false;
}

// ── 检查器表 ──────────────────────────────────────────────────────────────
// 准入三条：报坏不报丑（errorLine 掐掉 warning/hint 级）· 零配置秒级可用 · 缺席即静默跳过。
// markers=null 表示文件级检查器：文件即检查单元，不向上找项目标记，输出天然全部可归因。
// 加一行必须随行跑 /tmp 探针（故意错误 + 干净沉默）——没跑过的路径只是"看起来对"。
const CHECKERS = [
  {
    name: 'tsc',
    extensions: ['.ts', '.tsx'],
    exclude: ['/node_modules/'],
    markers: ['tsconfig.json'],
    resolveBin: (unitDir) => findNearestNodeChecker(unitDir),
    args: (ctx) => [
      '--noEmit', '--incremental', '--tsBuildInfoFile', getBuildInfoPath(ctx.markerPath, ctx.kind, ctx.stateDir),
      '--pretty', 'false', '-p', ctx.markerPath,
    ],
    errorLine: /\berror TS\d+:/,
  },
  {
    name: 'cargo check',
    extensions: ['.rs'],
    exclude: ['/target/'],
    markers: ['Cargo.toml'],
    resolveBin: (unitDir) => {
      if (hasUnsafeCargoConfig(unitDir)) return null;
      return { bin: findOnPathExceptDir('cargo', unitDir), kind: 'cargo' };
    },
    args: () => ['check', '--quiet', '--offline', '--message-format=short'],
    env: { CARGO_BUILD_RUSTC_WRAPPER: '', CARGO_BUILD_RUSTC_WORKSPACE_WRAPPER: '', RUSTC_WRAPPER: '', RUSTC_WORKSPACE_WRAPPER: '' },
    errorLine: /\berror(\[E\d+\])?:/,
  },
  {
    name: 'go vet',
    extensions: ['.go'],
    exclude: ['/vendor/'],
    markers: ['go.mod'],
    resolveBin: (unitDir) => ({ bin: findOnPathExceptDir('go', unitDir), kind: 'go' }),
    // 只查编辑文件所在的包：模块级 ./... 多查出的跨包破坏引用的是别人的文件，
    // 会被归因过滤丢掉——白付成本产不出幸存信号
    args: (ctx) => {
      const rel = path.relative(path.dirname(ctx.markerPath), path.dirname(ctx.editedAbs));
      return ['vet', '-mod=readonly', '-buildvcs=false', rel ? `./${rel}` : '.'];
    },
    env: { GOENV: 'off', GOTELEMETRY: 'off', GOTOOLCHAIN: 'local', CGO_ENABLED: '0' },
    errorLine: null,
  },
  {
    name: 'nim check',
    extensions: ['.nim'],
    exclude: [],
    markers: null,
    resolveBin: (unitDir) => ({ bin: findOnPathOutside('nim', unitDir), kind: 'nim' }),
    args: (ctx) => ['check', '--hints:off', ctx.editedAbs],
    errorLine: /\bError:/,
  },
  {
    name: 'fish -n',
    extensions: ['.fish'],
    exclude: [],
    markers: null,
    resolveBin: (unitDir) => ({ bin: findOnPathOutside('fish', unitDir), kind: 'fish' }),
    args: (ctx) => ['--no-execute', ctx.editedAbs],
    errorLine: null,
  },
  {
    name: 'shellcheck',
    extensions: ['.sh', '.bash'],
    exclude: [],
    markers: null,
    resolveBin: (unitDir) => ({ bin: findOnPathOutside('shellcheck', unitDir), kind: 'shellcheck' }),
    // severity=warning：error+warning 是 bug 级，info/style（SC2002 useless-cat 之流）是丑不是坏
    args: (ctx) => ['--format=gcc', '--severity=warning', ctx.editedAbs],
    errorLine: null,
  },
  {
    name: 'luacheck',
    extensions: ['.lua'],
    exclude: [],
    markers: null,
    resolveBin: (unitDir) => ({ bin: findOnPathOutside('luacheck', unitDir), kind: 'luacheck' }),
    // --no-unused 掐掉未用变量类（W2xx，丑级）；留下的未定义全局（W1xx）与语法错是坏级
    args: (ctx) => ['--formatter', 'plain', '--codes', '--no-unused', ctx.editedAbs],
    errorLine: null,
  },
  {
    name: 'workflow --check',
    extensions: ['.js'],
    exclude: ['/node_modules/'],
    matchPath: (p, rawAbsPath) => isWorkflowScript(p, rawAbsPath),
    markers: null,
    resolveBin: () => ({ bin: process.execPath, kind: 'node' }),
    args: (ctx) =>
      existsSync(VALIDATE_WORKFLOWS_SCRIPT)
        ? [VALIDATE_WORKFLOWS_SCRIPT, '--file', ctx.editedAbs]
        : ['-e', INLINE_WORKFLOW_FALLBACK, '--', ctx.editedAbs],
    errorLine: null,
  },
  {
    name: 'node --check',
    // .js 可入表：node ≥22 自动探测模块语法，type:module 与裸 .js 的 import 均实测无误报
    extensions: ['.mjs', '.cjs', '.js'],
    exclude: ['/node_modules/'],
    markers: null,
    resolveBin: () => ({ bin: process.execPath, kind: 'node' }),
    args: (ctx) => ['--check', ctx.editedAbs],
    errorLine: null,
  },
  {
    name: 'ruff',
    extensions: ['.py'],
    exclude: ['/.venv/', '/venv/', '/__pycache__/', '/site-packages/'],
    markers: null,
    resolveBin: (unitDir) => ({ bin: findOnPathOutside('ruff', unitDir), kind: 'ruff' }),
    args: (ctx) => ['check', '--isolated', '--quiet', '--output-format', 'concise', ctx.editedAbs],
    errorLine: null,
  },
];

const SCRATCH_SEGMENTS = ['/.scratch/', '/.code-improver/', '/.skill-improver/'];

function selectChecker(absPath) {
  const p = String(absPath || '').replaceAll('\\', '/').toLowerCase();
  if (!p) return null;
  const realP = String(resolveRealPath(absPath) || '').replaceAll('\\', '/').toLowerCase();
  if (SCRATCH_SEGMENTS.some((seg) => p.includes(seg) || (realP && realP.includes(seg)))) return null;
  for (const row of CHECKERS) {
    if (!row.extensions.some((ext) => p.endsWith(ext))) continue;
    if (row.exclude.some((seg) => p.includes(seg) || (realP && realP.includes(seg)))) continue;
    if (row.matchPath && !row.matchPath(p, absPath)) continue;
    return row;
  }
  return null;
}

function ensureDir(dirPath) {
  try {
    mkdirSync(dirPath, { recursive: true });
  } catch {}
}

function readJson(filePath) {
  try {
    if (!existsSync(filePath)) return null;
    return JSON.parse(readFileSync(filePath, 'utf-8'));
  } catch {
    return null;
  }
}

function writeJson(filePath, data) {
  const resolved = path.resolve(filePath);
  const dir = path.dirname(resolved);
  const base = path.basename(resolved);
  let mode;
  try { mode = statSync(resolved).mode & 0o777; } catch {}
  const tmpPath = path.join(dir, `.${base}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  let fd;
  try {
    mkdirSync(dir, { recursive: true });
    fd = mode !== undefined ? openSync(tmpPath, 'wx', mode) : openSync(tmpPath, 'wx');
    writeFileSync(fd, JSON.stringify(data, null, 2), 'utf8');
    closeSync(fd);
    fd = undefined;
    renameSync(tmpPath, resolved);
  } catch {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
    try { unlinkSync(tmpPath); } catch {}
  }
}

function hashFile(filePath) {
  try {
    const st = statSync(filePath);
    if (!st.isFile() || st.size > 10 * 1024 * 1024) return '';
    return createHash('sha256').update(readFileSync(filePath)).digest('hex');
  } catch {
    return '';
  }
}

function shouldThrottle(state, throttleKey, filePath, fileHash, nowMs) {
  const info = state?.units?.[throttleKey];
  if (!info) return false;
  const lastRunAtMs = typeof info.lastRunAtMs === 'number' ? info.lastRunAtMs : 0;
  if (info.timedOut) {
    return nowMs - lastRunAtMs < TIMEOUT_BACKOFF_MS;
  }
  if (nowMs - lastRunAtMs >= THROTTLE_MS) return false;
  if (!fileHash) return false;
  if (info.lastFilePath === filePath && info.lastFileHash === fileHash) return true;
  return false;
}

function recordRun(state, throttleKey, filePath, fileHash, nowMs) {
  if (!state.units || typeof state.units !== 'object') state.units = {};
  state.units[throttleKey] = {
    lastRunAtMs: nowMs,
    timedOut: false,
    lastFilePath: filePath,
    lastFileHash: fileHash,
  };
}

function runCheckAsync(bin, args, cwd, extraEnv, signal) {
  return new Promise((resolve) => {
    execFile(
      bin,
      args,
      {
        cwd,
        env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
        encoding: 'utf-8',
        timeout: CHECK_TIMEOUT_MS,
        maxBuffer: CHECK_MAX_BUFFER,
        ...(signal ? { signal } : {}),
      },
      (error, stdout, stderr) => {
        if (!error) return resolve({ ok: true, output: '', timedOut: false });
        if (error.name === 'AbortError' || signal?.aborted) {
          return resolve({ ok: true, output: '', timedOut: false });
        }
        const outStr = typeof stdout === 'string' ? stdout : (stdout ? String(stdout) : '');
        const errStr = typeof stderr === 'string' ? stderr : (stderr ? String(stderr) : '');
        resolve({
          ok: false,
          output: [outStr, errStr].filter(Boolean).join('\n'),
          timedOut: error?.code === 'ETIMEDOUT' || Boolean(error?.killed),
        });
      }
    );
  });
}

function runCheck(bin, args, cwd, extraEnv) {
  try {
    execFileSync(bin, args, {
      cwd,
      env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
      encoding: 'utf-8',
      timeout: CHECK_TIMEOUT_MS,
      maxBuffer: CHECK_MAX_BUFFER,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, output: '', timedOut: false };
  } catch (error) {
    const stdout = typeof error?.stdout === 'string' ? error.stdout : (error?.stdout ? String(error.stdout) : '');
    const stderr = typeof error?.stderr === 'string' ? error.stderr : (error?.stderr ? String(error.stderr) : '');
    return {
      ok: false,
      output: [stdout, stderr].filter(Boolean).join('\n'),
      timedOut: error?.code === 'ETIMEDOUT',
    };
  }
}

function extractRelevantLines(output, row, editedAbsPath, unitDir) {
  if (!output) return [];
  let lines = output.split('\n').map((l) => l.trimEnd()).filter((l) => l.length > 0);
  // 归因过滤只在检查单元 > 编辑文件时需要（项目级检查会带出其他文件的存量错误——噪声税）；
  // 文件级检查器输出天然全部可归因，路径过滤反而会丢掉不带路径的详情行（如 node --check 的代码帧）。
  // 只认路径匹配，不认 basename——同名 index.ts 跨目录会串项目误报
  if (row.markers) {
    const editedRel = path.relative(unitDir, editedAbsPath).replaceAll('\\', '/');
    const editedRelAlt = editedRel.startsWith('./') ? editedRel.slice(2) : editedRel;
    const matchers = [editedAbsPath.replaceAll('\\', '/'), editedRel, editedRelAlt].filter(Boolean);
    lines = lines.filter((line) => matchers.some((m) => line.includes(m)));
  }
  if (row.errorLine) lines = lines.filter((line) => row.errorLine.test(line));
  return lines.slice(0, MAX_ERROR_LINES);
}

function pass() {
  console.log(JSON.stringify({ continue: true }));
}

async function main() {
  const { raw, truncated } = await readStdinRaw(process.stdin, {
    maxBytes: POST_STDIN_MAX_BYTES,
    idleTimeoutMs: POST_STDIN_IDLE_TIMEOUT_MS,
  });
  // PostToolUse fails open on truncated oversized payloads (e.g. >2 MiB Write).
  if (truncated) return pass();
  const data = parseJson(raw);
  if (!data) return pass();

  const toolName = getToolName(data);
  if (!['Edit', 'Write', 'edit', 'write'].includes(toolName)) return pass();

  const toolInput = getToolInput(data);
  const filePath = toolInput.file_path || toolInput.filePath || '';
  const cwd = getCwd(data);
  const absolute = normalizeInputPath(filePath, cwd);
  const row = selectChecker(absolute);
  if (!row) return pass();

  let markerPath = '';
  let unitDir = path.dirname(absolute);
  if (row.markers) {
    markerPath = findUpwards(path.dirname(absolute), row.markers, MARKER_LEVELS);
    if (!markerPath) return pass();
    unitDir = path.dirname(markerPath);
  }

  const resolved = row.resolveBin(unitDir);
  if (!resolved || !resolved.bin) return pass();

  const throttleKey = markerPath || absolute;
  const fileHash = hashFile(absolute);
  const sessionId = getSessionId(data);
  ensureDir(getStateDir());
  const statePath = getStatePath(sessionId);
  const state = readJson(statePath) || { sessionId, units: {} };
  const nowMs = Date.now();

  if (shouldThrottle(state, throttleKey, absolute, fileHash, nowMs)) return pass();

  const ctx = { editedAbs: absolute, markerPath, kind: resolved.kind };
  const args = row.args(ctx);
  const result = runCheck(resolved.bin, args, unitDir, row.env);

  recordRun(state, throttleKey, absolute, fileHash, nowMs);
  state.updatedAt = new Date().toISOString();
  if (result.timedOut) {
    state.units[throttleKey].timedOut = true;
    writeJson(statePath, state);
    return pass();
  }
  writeJson(statePath, state);
  if (result.ok) return pass();

  const relevantLines = extractRelevantLines(result.output, row, absolute, unitDir);
  if (relevantLines.length === 0) return pass();

  const editedRel = path.relative(unitDir, absolute).replaceAll('\\', '/') || path.basename(absolute);
  const unitLabel = markerPath
    ? (path.relative(unitDir, markerPath).replaceAll('\\', '/') || path.basename(markerPath))
    : '文件本身';
  console.log(JSON.stringify({
    continue: true,
    hookSpecificOutput: {
      hookEventName: 'PostToolUse',
      additionalContext:
        `🔴 [${row.name}] 编辑后检查发现错误。\n` +
        `- 文件: ${editedRel}\n` +
        `- 检查单元: ${unitLabel}\n\n` +
        `错误摘要（最多 ${MAX_ERROR_LINES} 行）：\n` +
        `${relevantLines.join('\n')}\n\n` +
        `复现（于 ${unitDir}）：\n` +
        `- ${resolved.bin} ${args.join(' ')}\n`,
    },
  }));
}

export async function checkAfterEditAsync(data, signal) {
  try {
    if (!data || typeof data !== 'object') return null;
    const toolName = getToolName(data);
    if (!['Edit', 'Write', 'edit', 'write'].includes(toolName)) return null;

    const toolInput = getToolInput(data);
    const filePath = toolInput.file_path || toolInput.filePath || '';
    if (!filePath) return null;
    const cwd = getCwd(data);
    const absolute = normalizeInputPath(filePath, cwd);
    const row = selectChecker(absolute);
    if (!row) return null;

    let markerPath = '';
    let unitDir = path.dirname(absolute);
    if (row.markers) {
      markerPath = findUpwards(path.dirname(absolute), row.markers, MARKER_LEVELS);
      if (!markerPath) return null;
      unitDir = path.dirname(markerPath);
    }

    const resolved = row.resolveBin(unitDir);
    if (!resolved || !resolved.bin) return null;

    const throttleKey = markerPath || absolute;
    const fileHash = hashFile(absolute);
    const sessionId = getSessionId(data);
    const stateDir = getStateDir(data.stateDir);
    ensureDir(stateDir);
    const statePath = getStatePath(sessionId, stateDir);
    const state = readJson(statePath) || { sessionId, units: {} };
    const nowMs = Date.now();

    if (shouldThrottle(state, throttleKey, absolute, fileHash, nowMs)) return null;

    const ctx = { editedAbs: absolute, markerPath, kind: resolved.kind, stateDir };
    const args = row.args(ctx);
    const result = await runCheckAsync(resolved.bin, args, unitDir, row.env, signal);

    recordRun(state, throttleKey, absolute, fileHash, nowMs);
    state.updatedAt = new Date().toISOString();
    if (result.timedOut) {
      state.units[throttleKey].timedOut = true;
      writeJson(statePath, state);
      return null;
    }
    writeJson(statePath, state);
    if (result.ok) return null;

    const relevantLines = extractRelevantLines(result.output, row, absolute, unitDir);
    if (relevantLines.length === 0) return null;

    const editedRel = path.relative(unitDir, absolute).replaceAll('\\', '/') || path.basename(absolute);
    const unitLabel = markerPath
      ? (path.relative(unitDir, markerPath).replaceAll('\\', '/') || path.basename(markerPath))
      : '文件本身';
    return (
      `🔴 [${row.name}] 编辑后检查发现错误。\n` +
      `- 文件: ${editedRel}\n` +
      `- 检查单元: ${unitLabel}\n\n` +
      `错误摘要（最多 ${MAX_ERROR_LINES} 行）：\n` +
      `${relevantLines.join('\n')}\n\n` +
      `复现（于 ${unitDir}）：\n` +
      `- ${resolved.bin} ${args.join(' ')}\n`
    );
  } catch {
    return null;
  }
}

function isExecutedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return (
      realpathNearestExisting(path.resolve(process.argv[1])) ===
      realpathNearestExisting(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
}

if (isExecutedDirectly()) {
  main().catch(() => {
    pass();
  });
}
