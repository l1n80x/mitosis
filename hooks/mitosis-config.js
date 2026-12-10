#!/usr/bin/env node
// mitosis — shared configuration resolver
//
// Resolution order for default mode:
//   1. MITOSIS_DEFAULT_MODE environment variable
//   2. Config file defaultMode field:
//      - $XDG_CONFIG_HOME/mitosis/config.json (any platform, if set)
//      - ~/.config/mitosis/config.json (macOS / Linux fallback)
//      - %APPDATA%\mitosis\config.json (Windows fallback)
//   3. 'full'

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');

const DEFAULT_MODE = 'full';
const MODES = ['off', 'lite', 'full', 'ultra'];

// Unknown values (including `review`, a session flag written by earlier
// releases) read as no selection.
function normalizeMode(mode) {
  if (typeof mode !== 'string') return null;
  const normalized = mode.trim().toLowerCase();
  return MODES.includes(normalized) ? normalized : null;
}

// "stop mitosis" / "normal mode" turn mitosis off, but only as a standalone
// command. Matching the phrase anywhere in the message turned it off mid-task
// for ordinary requests like "add a normal mode toggle" — so require the whole
// message to be the command, ignoring case and trailing punctuation.
function isDeactivationCommand(text) {
  const t = String(text || '').trim().toLowerCase().replace(/[.!?\s]+$/, '');
  return t === 'stop mitosis' || t === 'normal mode';
}

// mitosis: only embed the plugin install path in a statusline shell command when
// it's made of ordinary path characters. An allowlist beats escaping every shell's
// metacharacters; a hostile clone path (quotes, &, $, backtick, ;, etc.) falls back
// to manual setup instead. Allows : \ / for normal Windows and POSIX paths. Full
// per-shell escaper only if a real need appears.
function isShellSafe(p) {
  return typeof p === 'string' && /^[A-Za-z0-9 _.\-:/\\~]+$/.test(p);
}

function getConfigDir() {
  if (process.env.XDG_CONFIG_HOME) {
    return path.join(process.env.XDG_CONFIG_HOME, 'mitosis');
  }
  if (process.platform === 'win32') {
    return path.join(
      process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
      'mitosis'
    );
  }
  return path.join(os.homedir(), '.config', 'mitosis');
}

function getConfigPath() {
  return path.join(getConfigDir(), 'config.json');
}

function getLegacyConfigDir() {
  if (process.env.XDG_CONFIG_HOME) return path.join(process.env.XDG_CONFIG_HOME, 'ponytail');
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'ponytail');
  }
  return path.join(os.homedir(), '.config', 'ponytail');
}

function getLegacyConfigPath() {
  return path.join(getLegacyConfigDir(), 'config.json');
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
}

// Canonicalize a path whose leaf (or trailing directories) may not exist yet:
// walk up to the nearest existing directory entry, resolve symlinks via
// fs.realpathSync (following dangling intermediate symlinks via readlinkSync),
// and re-append the missing relative tail.
function realpathNearestExisting(targetPath, depth = 0) {
  if (depth > 40) {
    const err = new Error(`Too many symbolic links resolving ${targetPath}`);
    err.code = 'ELOOP';
    throw err;
  }
  let current = path.resolve(targetPath);
  const tail = [];
  let entryStat = null;
  for (;;) {
    try {
      entryStat = fs.lstatSync(current);
      break;
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
        const parent = path.dirname(current);
        if (parent === current) break;
        tail.unshift(path.basename(current));
        current = parent;
        continue;
      }
      throw err;
    }
  }
  let real;
  try {
    real = fs.realpathSync(current);
  } catch (err) {
    if (err && err.code === 'ENOENT' && entryStat && entryStat.isSymbolicLink()) {
      const linkTarget = path.resolve(path.dirname(current), fs.readlinkSync(current));
      real = realpathNearestExisting(linkTarget, depth + 1);
    } else {
      throw err;
    }
  }
  return tail.length > 0 ? path.join(real, ...tail) : real;
}

function writeAtomic(targetPath, content) {
  const resolved = path.resolve(targetPath);
  const dir = path.dirname(resolved);
  const base = path.basename(resolved);
  fs.mkdirSync(dir, { recursive: true });
  let mode;
  try { mode = fs.statSync(resolved).mode & 0o777; } catch (_) {}
  const tmpPath = path.join(dir, `.${base}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  let fd;
  try {
    fd = mode !== undefined ? fs.openSync(tmpPath, 'wx', mode) : fs.openSync(tmpPath, 'wx');
    fs.writeFileSync(fd, content, 'utf8');
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmpPath, resolved);
  } catch (err) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch (_) {}
    }
    try { fs.unlinkSync(tmpPath); } catch (_) {}
    throw err;
  }
}

function migrateLegacyConfig() {
  const configPath = getConfigPath();
  if (fs.existsSync(configPath)) return null;
  try {
    const legacy = readJson(getLegacyConfigPath());
    if (!legacy || typeof legacy !== 'object' || Array.isArray(legacy)) return null;
    const migrated = { ...legacy };
    if (!normalizeMode(migrated.defaultMode)) delete migrated.defaultMode;
    writeAtomic(configPath, JSON.stringify(migrated, null, 2));
    return migrated;
  } catch (_) {
    return null;
  }
}

function getClaudeDir() {
  // mitosis: CLAUDE_CONFIG_DIR overrides ~/.claude, matching Claude Code.
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

function getQoderDir() {
  return process.env.QODER_CONFIG_DIR || path.join(os.homedir(), '.qoder');
}

function getDshDir() {
  return process.env.DSH_CONFIG_DIR || process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}

function getDefaultMode() {
  // 1. Environment variable (highest priority)
  const envMode = process.env.MITOSIS_DEFAULT_MODE ?? process.env.PONYTAIL_DEFAULT_MODE;
  const fromEnv = normalizeMode(envMode);
  if (fromEnv) return fromEnv;

  // 2. Config file
  try {
    const configPath = getConfigPath();
    // Reading a default must not initialize or migrate configuration. The new
    // config is authoritative when present, even if invalid.
    const config = readJson(fs.existsSync(configPath) ? configPath : getLegacyConfigPath());
    const mode = normalizeMode(config?.defaultMode);
    if (mode) return mode;
  } catch (e) {
    // Config file doesn't exist or is invalid — fall through
  }

  // 3. Default
  return DEFAULT_MODE;
}

// Silence the pi "Mitosis loaded" startup toast while keeping mitosis active.
// MITOSIS_QUIET_STARTUP=1 (or any truthy value; 0/false/empty mean "show it")
// takes precedence, else config.quietStartup === true. Mirrors getHideStatus.
function getQuietStartup() {
  const env = process.env.MITOSIS_QUIET_STARTUP ?? process.env.PONYTAIL_QUIET_STARTUP;
  if (env !== undefined) {
    const v = env.trim().toLowerCase();
    return v !== '' && v !== '0' && v !== 'false' && v !== 'no';
  }
  try {
    const config = readJson(fs.existsSync(getConfigPath()) ? getConfigPath() : getLegacyConfigPath());
    return config.quietStartup === true;
  } catch (_) {
    return false;
  }
}

// Hide the status-bar indicator while keeping mitosis active (#324).
// MITOSIS_HIDE_STATUS=1 (or any truthy value; 0/false/empty mean "don't hide")
// takes precedence, else config.hideStatus === true.
function getHideStatus() {
  const env = process.env.MITOSIS_HIDE_STATUS ?? process.env.PONYTAIL_HIDE_STATUS;
  if (env !== undefined) {
    const v = env.trim().toLowerCase();
    return v !== '' && v !== '0' && v !== 'false' && v !== 'no';
  }
  try {
    const config = readJson(fs.existsSync(getConfigPath()) ? getConfigPath() : getLegacyConfigPath());
    return config.hideStatus === true;
  } catch (_) {
    return false;
  }
}

function writeDefaultMode(mode) {
  const normalized = normalizeMode(mode);
  if (!normalized) return null;

  migrateLegacyConfig();
  const configPath = getConfigPath();
  let config = {};
  try {
    config = JSON.parse(fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
    if (!config || typeof config !== 'object' || Array.isArray(config)) config = {};
  } catch (_) {}
  config.defaultMode = normalized;
  try {
    writeAtomic(configPath, JSON.stringify(config, null, 2));
  } catch (_) {}
  return normalized;
}

module.exports = {
  DEFAULT_MODE,
  MODES,
  getDefaultMode,
  migrateLegacyConfig,
  getConfigDir,
  getConfigPath,
  getLegacyConfigDir,
  getLegacyConfigPath,
  getClaudeDir,
  getQoderDir,
  getDshDir,
  getHideStatus,
  getQuietStartup,
  isShellSafe,
  normalizeMode,
  isDeactivationCommand,
  realpathNearestExisting,
  writeAtomic,
  writeDefaultMode,
};
