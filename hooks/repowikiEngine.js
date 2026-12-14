'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { writeAtomic } = require('./mitosis-config.js');

const WIKI_DIR_NAME = 'repowiki';
const CLAIMS_DIR_NAME = '.claims';
const PAGE_MANIFEST_FILE = '.page-manifest.json';
const LAST_UPDATE_FILE = '.last-update.json';
const INSTRUCTIONS_FILE = 'INSTRUCTIONS.md';
const IGNORE_FILE = '.repowikiignore';
const PRODUCER_ACTOR = 'mitosis-repowiki';
const SCHEMA_VERSION = 1;
const CONTEXT_LINES = 3;
const RESERVED_WIKI_BASENAMES = new Set(['INSTRUCTIONS.md', 'log.md', 'index.md']);
const ALLOWED_ENV_PLACEHOLDER_RE = /^\.env\.(?:example|sample|template|dist)$/i;

function sha256Hex(content) {
  return crypto.createHash('sha256').update(String(content), 'utf8').digest('hex');
}

function toPosix(p) {
  return String(p || '').split(path.sep).join('/');
}

function normalizeLf(text) {
  return String(text || '').replace(/\r\n/g, '\n');
}

function splitLines1Based(text) {
  const lf = normalizeLf(text);
  if (!lf.length) return [];
  return lf.endsWith('\n') ? lf.slice(0, -1).split('\n') : lf.split('\n');
}

function runGitSync(cwd, args) {
  try {
    const stdout = execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 16 * 1024 * 1024,
    });
    return { ok: true, stdout };
  } catch (err) {
    return { ok: false, stdout: '', stderr: err && err.stderr ? String(err.stderr) : String(err) };
  }
}

function resolveCanonicalRepoRoot(targetDir, fallbackCwd) {
  const start = path.resolve(targetDir || fallbackCwd || process.cwd());
  const top = runGitSync(start, ['rev-parse', '--show-toplevel']);
  const rawRoot = top.ok && top.stdout.trim() ? top.stdout.trim() : start;
  return fs.realpathSync(rawRoot);
}

function isWithinRoot(candidateAbs, rootAbs) {
  const rel = path.relative(rootAbs, candidateAbs);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function hasSymlinkAlongRelative(rootReal, relPosix) {
  const segments = relPosix.split('/').filter(Boolean);
  let cur = rootReal;
  for (const seg of segments) {
    if (seg === '.' || seg === '..') return true;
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

function isSecretRepoPath(relPosix) {
  const clean = relPosix.replace(/^\/+/, '');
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
  if (/(?:credentials|secret)/i.test(base)) {
    return true;
  }
  return false;
}

function globToRegExp(pattern) {
  let pat = pattern.trim();
  const anchored = pat.startsWith('/');
  if (anchored) pat = pat.slice(1);
  const dirOnly = pat.endsWith('/');
  if (dirOnly) pat = pat.slice(0, -1);
  if (!pat) return null;

  const hasSlash = pat.includes('/');
  let rx = '';
  for (let i = 0; i < pat.length; i += 1) {
    const ch = pat[i];
    if (ch === '*') {
      if (pat[i + 1] === '*') {
        if (pat[i + 2] === '/') {
          rx += '(?:.*/)?';
          i += 2;
        } else {
          rx += '.*';
          i += 1;
        }
      } else {
        rx += '[^/]*';
      }
    } else if (ch === '?') {
      rx += '[^/]';
    } else if ('+^$()[]{}|\\'.includes(ch) || ch === '.') {
      rx += '\\' + ch;
    } else {
      rx += ch;
    }
  }
  const prefix = anchored || hasSlash ? '^' : '(?:^|/)';
  const suffix = dirOnly ? '(?:/.*)?$' : '(?:/.*)?$';
  return new RegExp(prefix + rx + suffix);
}

function loadIgnoreMatcher(rootReal) {
  const ignorePath = path.join(rootReal, IGNORE_FILE);
  const rules = [];
  if (fs.existsSync(ignorePath)) {
    try {
      const st = fs.lstatSync(ignorePath);
      if (st.isFile() && !st.isSymbolicLink()) {
        const raw = fs.readFileSync(ignorePath, 'utf8');
        for (const rawLine of raw.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line || line.startsWith('#')) continue;
          const negated = line.startsWith('!');
          const expr = negated ? line.slice(1).trim() : line;
          const regex = globToRegExp(expr);
          if (regex) rules.push({ negated, regex });
        }
      }
    } catch {}
  }
  return function isIgnored(relPosix) {
    const clean = relPosix.replace(/^\/+/, '');
    let ignored = false;
    for (const rule of rules) {
      if (rule.regex.test(clean)) ignored = !rule.negated;
    }
    return ignored;
  };
}

function normalizeFactualWikiPagePath(rawPage) {
  if (typeof rawPage !== 'string' || !rawPage.trim()) {
    throw new Error(`Invalid empty wiki page path`);
  }
  const posix = rawPage.trim().replace(/\\/g, '/');
  if (posix.includes('..')) {
    throw new Error(`Wiki page path must not traverse '..': ${rawPage}`);
  }
  let rel = posix.replace(/^\/+/, '');
  if (rel.startsWith(`${WIKI_DIR_NAME}/`)) {
    rel = rel.slice(WIKI_DIR_NAME.length + 1);
  }
  const parts = rel.split('/').filter(Boolean);
  if (parts.length === 0) {
    throw new Error(`Wiki page path resolves to empty relative path: ${rawPage}`);
  }
  for (const seg of parts) {
    if (seg === '.' || seg === '..' || seg.startsWith('.')) {
      throw new Error(`Wiki page path cannot target dotfile or hidden segment: ${rawPage}`);
    }
  }
  const base = parts[parts.length - 1];
  if (!base.endsWith('.md')) {
    throw new Error(`Wiki page path must end with .md: ${rawPage}`);
  }
  if (RESERVED_WIKI_BASENAMES.has(base)) {
    throw new Error(`Reserved wiki file cannot be scheduled as a factual page: ${rawPage}`);
  }
  return `/${WIKI_DIR_NAME}/${parts.join('/')}`;
}

function canonicalToRepoRel(canonicalPage) {
  return canonicalPage.replace(/^\/+/, '');
}

function canonicalToClaimsSidecarAbs(rootReal, canonicalPage) {
  const sub = canonicalPage.slice(`/${WIKI_DIR_NAME}/`.length).replace(/\.md$/, '.json');
  return path.join(rootReal, WIKI_DIR_NAME, CLAIMS_DIR_NAME, ...sub.split('/'));
}

function parseRepoEvidenceUri(resource) {
  if (typeof resource !== 'string' || !resource.startsWith('repo://')) {
    throw new Error(`Evidence resource must start with repo:// (got ${JSON.stringify(resource)})`);
  }
  const rest = resource.slice('repo://'.length);
  const hashIdx = rest.indexOf('#');
  const rawPath = hashIdx === -1 ? rest : rest.slice(0, hashIdx);
  const rawFrag = hashIdx === -1 ? '' : rest.slice(hashIdx + 1);
  if (!rawPath || rawPath.startsWith('/') || rawPath.includes('\\')) {
    throw new Error(`Evidence resource must use a repository-relative POSIX path: ${resource}`);
  }
  const parts = rawPath.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..')) {
    throw new Error(`Evidence resource contains invalid path segments: ${resource}`);
  }
  const relPath = parts.join('/');
  if (relPath === WIKI_DIR_NAME || relPath.startsWith(`${WIKI_DIR_NAME}/`)) {
    throw new Error(`Evidence resource must cite repository source outside ${WIKI_DIR_NAME}/: ${resource}`);
  }
  let range = null;
  if (rawFrag) {
    const m = rawFrag.match(/^L(\d+)(?:-L?(\d+))?$/);
    if (!m) {
      throw new Error(`Invalid line-range fragment in ${resource} (expected #L<start>-L<end>)`);
    }
    const startLine = Number(m[1]);
    const endLine = m[2] != null ? Number(m[2]) : startLine;
    if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine < 1 || endLine < startLine) {
      throw new Error(`Invalid 1-based inclusive line range in ${resource}`);
    }
    range = { startLine, endLine };
  }
  const canonical = range ? `repo://${relPath}#L${range.startLine}-L${range.endLine}` : `repo://${relPath}`;
  return { path: relPath, range, canonical };
}

function computeSpanVersion(lines, startLine, endLine) {
  const span = lines.slice(startLine - 1, endLine).join('\n');
  const before = lines.slice(Math.max(0, startLine - 1 - CONTEXT_LINES), startLine - 1).join('\n');
  const after = lines.slice(endLine, Math.min(lines.length, endLine + CONTEXT_LINES)).join('\n');
  return {
    spanHash: sha256Hex(span),
    beforeHash: sha256Hex(before),
    afterHash: sha256Hex(after),
    version: `repo-lines-v1:${startLine}:${endLine}:sha256:${sha256Hex(span)}:ctx:${sha256Hex(before)}:${sha256Hex(after)}`,
  };
}

function parseSpanVersion(version) {
  if (typeof version !== 'string' || !version.startsWith('repo-lines-v1:')) return null;
  const m = version.match(/^repo-lines-v1:(\d+):(\d+):sha256:([0-9a-f]{64}):ctx:([0-9a-f]{64}):([0-9a-f]{64})$/);
  if (!m) return null;
  return {
    startLine: Number(m[1]),
    endLine: Number(m[2]),
    spanHash: m[3],
    beforeHash: m[4],
    afterHash: m[5],
  };
}

function resolveRepoEvidence(rootReal, ignoreMatcher, resource, previousVersion = null) {
  let parsed;
  try {
    parsed = parseRepoEvidenceUri(resource);
  } catch (err) {
    return { status: 'invalid', error: err.message, resource: String(resource) };
  }
  if (isSecretRepoPath(parsed.path)) {
    return { status: 'unresolved', reason: `Evidence cites excluded secret file: ${parsed.path}`, resource: parsed.canonical };
  }
  if (ignoreMatcher(parsed.path)) {
    return { status: 'unresolved', reason: `Evidence cites path excluded by ${IGNORE_FILE}: ${parsed.path}`, resource: parsed.canonical };
  }
  if (hasSymlinkAlongRelative(rootReal, parsed.path)) {
    return { status: 'unresolved', reason: `Evidence cites a symbolic link: ${parsed.path}`, resource: parsed.canonical };
  }
  const abs = path.resolve(rootReal, parsed.path);
  if (!isWithinRoot(abs, rootReal)) {
    return { status: 'unresolved', reason: `Evidence escapes repository root: ${parsed.path}`, resource: parsed.canonical };
  }
  let st;
  try {
    st = fs.lstatSync(abs);
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
      return { status: 'unresolved', reason: `Evidence file does not exist: ${parsed.path}`, resource: parsed.canonical };
    }
    return { status: 'unresolved', reason: `Unable to stat evidence ${parsed.path}: ${err.message}`, resource: parsed.canonical };
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    return { status: 'unresolved', reason: `Evidence target is not a regular file: ${parsed.path}`, resource: parsed.canonical };
  }
  const realFile = fs.realpathSync(abs);
  if (realFile !== abs || !isWithinRoot(realFile, rootReal)) {
    return { status: 'unresolved', reason: `Evidence traverses symlink alias: ${parsed.path}`, resource: parsed.canonical };
  }

  const rawBuf = fs.readFileSync(realFile);
  if (rawBuf.includes(0)) {
    return { status: 'unresolved', reason: `Evidence cites binary file: ${parsed.path}`, resource: parsed.canonical };
  }
  const rawText = rawBuf.toString('utf8');

  if (!parsed.range) {
    const version = `repo-file-v1:sha256:${sha256Hex(normalizeLf(rawText))}`;
    if (previousVersion && previousVersion !== version) {
      return { status: 'stale', resource: parsed.canonical, currentVersion: version };
    }
    return { status: 'current', resource: parsed.canonical, version, relocated: false };
  }

  const lines = splitLines1Based(rawText);
  const { startLine, endLine } = parsed.range;

  if (!previousVersion) {
    if (endLine > lines.length) {
      return {
        status: 'unresolved',
        reason: `Evidence range #L${startLine}-L${endLine} exceeds file length (${lines.length} lines) in ${parsed.path}`,
        resource: parsed.canonical,
      };
    }
    const cur = computeSpanVersion(lines, startLine, endLine);
    return { status: 'current', resource: parsed.canonical, version: cur.version, relocated: false };
  }

  const prev = parseSpanVersion(previousVersion);
  const spanLen = prev ? prev.endLine - prev.startLine + 1 : endLine - startLine + 1;
  if (prev && startLine >= 1 && endLine <= lines.length && endLine - startLine + 1 === spanLen) {
    const cur = computeSpanVersion(lines, startLine, endLine);
    if (cur.spanHash === prev.spanHash) {
      return { status: 'current', resource: parsed.canonical, version: cur.version, relocated: false };
    }
  }

  if (prev && spanLen >= 1 && spanLen <= lines.length) {
    const candidates = [];
    for (let s = 1; s <= lines.length - spanLen + 1; s += 1) {
      const e = s + spanLen - 1;
      const cand = computeSpanVersion(lines, s, e);
      if (cand.spanHash === prev.spanHash) {
        const ctxScore = (cand.beforeHash === prev.beforeHash ? 2 : 0) + (cand.afterHash === prev.afterHash ? 2 : 0);
        candidates.push({ startLine: s, endLine: e, version: cand.version, ctxScore });
      }
    }
    if (candidates.length === 1) {
      const hit = candidates[0];
      const nextRes = `repo://${parsed.path}#L${hit.startLine}-L${hit.endLine}`;
      return {
        status: 'current',
        resource: nextRes,
        version: hit.version,
        relocated: hit.startLine !== startLine || hit.endLine !== endLine,
      };
    }
    if (candidates.length > 1) {
      candidates.sort((a, b) => b.ctxScore - a.ctxScore);
      if (candidates[0].ctxScore > 0 && candidates[0].ctxScore > candidates[1].ctxScore) {
        const hit = candidates[0];
        const nextRes = `repo://${parsed.path}#L${hit.startLine}-L${hit.endLine}`;
        return {
          status: 'current',
          resource: nextRes,
          version: hit.version,
          relocated: hit.startLine !== startLine || hit.endLine !== endLine,
        };
      }
    }
  }

  if (endLine > lines.length) {
    return {
      status: 'unresolved',
      reason: `Evidence range #L${startLine}-L${endLine} exceeds current file length (${lines.length} lines) in ${parsed.path}`,
      resource: parsed.canonical,
    };
  }
  const cur = computeSpanVersion(lines, startLine, endLine);
  return { status: 'stale', resource: parsed.canonical, currentVersion: cur.version };
}

function parseOkfFrontmatter(rawMarkdown) {
  const lf = normalizeLf(rawMarkdown);
  if (!lf.startsWith('---\n')) {
    return { ok: false, error: 'Missing opening YAML frontmatter delimiter (---)', fields: {}, order: [], body: lf };
  }
  const closeIdx = lf.indexOf('\n---', 3);
  if (closeIdx === -1) {
    return { ok: false, error: 'Unclosed YAML frontmatter block', fields: {}, order: [], body: lf };
  }
  const afterClose = closeIdx + 4;
  if (afterClose < lf.length && lf[afterClose] !== '\n') {
    return { ok: false, error: 'Invalid closing YAML frontmatter delimiter', fields: {}, order: [], body: lf };
  }
  const yamlBlock = lf.slice(4, closeIdx);
  const body = afterClose < lf.length ? lf.slice(afterClose + 1) : '';
  const fields = {};
  const order = [];
  let currentKey = null;
  let currentKind = null;

  function unquoteScalar(raw) {
    const t = raw.trim();
    if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
      if (t.startsWith('"')) {
        try { return JSON.parse(t); } catch {}
      }
      return t.slice(1, -1);
    }
    return t;
  }

  for (const line of yamlBlock.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (/^\s+-\s+/.test(line) && currentKey && (currentKind === 'pending' || currentKind === 'list')) {
      if (currentKind === 'pending') {
        fields[currentKey] = [];
        currentKind = 'list';
      }
      fields[currentKey].push(unquoteScalar(line.replace(/^\s+-\s+/, '')));
      continue;
    }
    if (/^\s+[A-Za-z0-9_-]+:\s*/.test(line) && currentKey && (currentKind === 'pending' || currentKind === 'map')) {
      const m = line.match(/^\s+([A-Za-z0-9_-]+):\s*(.*)$/);
      if (m) {
        if (currentKind === 'pending') {
          fields[currentKey] = {};
          currentKind = 'map';
        }
        fields[currentKey][m[1]] = unquoteScalar(m[2]);
        continue;
      }
    }
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) {
      return { ok: false, error: `Malformed YAML frontmatter line: ${line}`, fields, order, body };
    }
    const [, key, rawVal] = kv;
    if (!Object.prototype.hasOwnProperty.call(fields, key)) order.push(key);
    const val = rawVal.trim();
    if (val === '') {
      fields[key] = '';
      currentKey = key;
      currentKind = 'pending';
    } else if (val.startsWith('[') && val.endsWith(']')) {
      const inner = val.slice(1, -1).trim();
      fields[key] = inner
        ? inner.split(',').map((item) => unquoteScalar(item)).filter(Boolean)
        : [];
      currentKey = key;
      currentKind = 'inline_list';
    } else {
      fields[key] = unquoteScalar(val);
      currentKey = key;
      currentKind = 'scalar';
    }
  }

  return { ok: true, fields, order, body };
}

function yamlQuoteScalar(val) {
  const s = String(val ?? '');
  if (!s.length || /[:#\[\]{}&*!|>'"%@`]/.test(s) || /^\s|\s$/.test(s)) {
    return JSON.stringify(s);
  }
  return s;
}

function serializeOkfPage(fields, order, body) {
  const priority = ['type', 'title', 'description', 'resource', 'tags'];
  const seen = new Set();
  const keys = [];
  for (const k of priority) {
    if (Object.prototype.hasOwnProperty.call(fields, k)) {
      keys.push(k);
      seen.add(k);
    }
  }
  for (const k of order) {
    if (!seen.has(k) && k !== 'generated' && k !== 'timestamp' && Object.prototype.hasOwnProperty.call(fields, k)) {
      keys.push(k);
      seen.add(k);
    }
  }
  for (const k of Object.keys(fields)) {
    if (!seen.has(k) && k !== 'generated' && k !== 'timestamp') {
      keys.push(k);
      seen.add(k);
    }
  }
  if (Object.prototype.hasOwnProperty.call(fields, 'generated')) keys.push('generated');

  const lines = ['---'];
  for (const key of keys) {
    const val = fields[key];
    if (val === undefined) continue;
    if (Array.isArray(val)) {
      lines.push(`${key}: [${val.map((item) => yamlQuoteScalar(item)).join(', ')}]`);
    } else if (val && typeof val === 'object') {
      lines.push(`${key}:`);
      for (const [subK, subV] of Object.entries(val)) {
        if (subV !== undefined) lines.push(`  ${subK}: ${yamlQuoteScalar(subV)}`);
      }
    } else {
      lines.push(`${key}: ${yamlQuoteScalar(val)}`);
    }
  }
  lines.push('---');
  const normalizedBody = normalizeLf(body);
  return lines.join('\n') + '\n' + (normalizedBody.endsWith('\n') ? normalizedBody : normalizedBody + '\n');
}

function stripCodeFromMarkdown(markdown) {
  const lines = normalizeLf(markdown).split('\n');
  const kept = [];
  let fence = null;
  for (const line of lines) {
    const m = line.match(/^\s*(`{3,}|~{3,})/);
    if (m) {
      const marker = m[1][0];
      if (!fence) {
        fence = { char: marker, len: m[1].length };
        kept.push('');
        continue;
      }
      if (fence.char === marker && m[1].length >= fence.len && /^\s*[`~]+\s*$/.test(line)) {
        fence = null;
        kept.push('');
        continue;
      }
    }
    if (fence) {
      kept.push('');
    } else {
      kept.push(line.replace(/`[^`]*`/g, ''));
    }
  }
  return kept.join('\n');
}

function slugifyHeading(rawHeading) {
  let text = String(rawHeading || '')
    .trim()
    .replace(/\s+#+\s*$/, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/[*_~]/g, '')
    .toLowerCase();
  text = text.replace(/[^\p{L}\p{N}\s_-]/gu, '');
  text = text.trim().replace(/\s+/g, '-');
  return text;
}

function collectMarkdownAnchors(rawMarkdown) {
  const anchors = new Set();
  const counts = new Map();
  const lines = normalizeLf(rawMarkdown).split('\n');
  let fence = null;
  for (const line of lines) {
    const fm = line.match(/^\s*(`{3,}|~{3,})/);
    if (fm) {
      const ch = fm[1][0];
      if (!fence) {
        fence = { char: ch, len: fm[1].length };
        continue;
      }
      if (fence.char === ch && fm[1].length >= fence.len && /^\s*[`~]+\s*$/.test(line)) {
        fence = null;
        continue;
      }
    }
    if (fence) continue;
    const hm = line.match(/^#{1,6}\s+(.+)$/);
    if (!hm) continue;
    const base = slugifyHeading(hm[1]);
    if (!base) continue;
    const n = counts.get(base) || 0;
    counts.set(base, n + 1);
    anchors.add(n === 0 ? base : `${base}-${n}`);
  }
  return anchors;
}

function extractMarkdownLinks(rawMarkdown) {
  const stripped = stripCodeFromMarkdown(rawMarkdown);
  const links = [];
  const re = /(!?)\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let m;
  while ((m = re.exec(stripped)) !== null) {
    if (m[1] === '!') continue;
    const href = m[2].trim().replace(/^<|>$/g, '');
    if (href) links.push(href);
  }
  return links;
}

function walkFactualWikiPages(rootReal) {
  const wikiRoot = path.join(rootReal, WIKI_DIR_NAME);
  if (!fs.existsSync(wikiRoot)) return [];
  const found = [];
  function walk(dir) {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue;
      if (ent.isSymbolicLink()) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (ent.isFile() && ent.name.endsWith('.md') && !RESERVED_WIKI_BASENAMES.has(ent.name)) {
        const rel = toPosix(path.relative(wikiRoot, full));
        found.push(`/${WIKI_DIR_NAME}/${rel}`);
      }
    }
  }
  walk(wikiRoot);
  return found.sort();
}

function walkWikiIndexFiles(rootReal) {
  const wikiRoot = path.join(rootReal, WIKI_DIR_NAME);
  if (!fs.existsSync(wikiRoot)) return [];
  const found = [];
  function walk(dir) {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue;
      if (ent.isSymbolicLink()) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (ent.isFile() && ent.name === 'index.md') {
        found.push(toPosix(path.relative(wikiRoot, full)));
      }
    }
  }
  walk(wikiRoot);
  return found.sort();
}

function pruneEmptyWikiSubdirs(wikiRoot) {
  if (!fs.existsSync(wikiRoot)) return;
  function walk(dir) {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) walk(path.join(dir, ent.name));
    }
    if (dir !== wikiRoot) {
      try {
        if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
      } catch {}
    }
  }
  walk(wikiRoot);
}

function walkClaimsSidecars(rootReal) {
  const claimsRoot = path.join(rootReal, WIKI_DIR_NAME, CLAIMS_DIR_NAME);
  const map = new Map();
  if (!fs.existsSync(claimsRoot)) return map;
  function walk(dir) {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue;
      if (ent.isSymbolicLink()) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (ent.isFile() && ent.name.endsWith('.json')) {
        const rel = toPosix(path.relative(claimsRoot, full)).replace(/\.json$/, '.md');
        const canonicalPage = `/${WIKI_DIR_NAME}/${rel}`;
        try {
          const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
          if (parsed && typeof parsed === 'object' && Array.isArray(parsed.claims)) {
            map.set(canonicalPage, parsed);
          }
        } catch {}
      }
    }
  }
  walk(claimsRoot);
  return map;
}

function readJsonIfExists(absPath, fallback) {
  try {
    if (!fs.existsSync(absPath)) return fallback;
    const st = fs.lstatSync(absPath);
    if (!st.isFile() || st.isSymbolicLink()) return fallback;
    return JSON.parse(fs.readFileSync(absPath, 'utf8'));
  } catch {
    return fallback;
  }
}

function detectLanguageFromInstructions(instructionsText) {
  if (!instructionsText) return null;
  const explicit = instructionsText.match(/(?:^|\n)\s*(?:[-*]\s*)?(?:language|locale|output\s+language|语言)\s*[:：]\s*([A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,4})?)/i);
  if (explicit) return explicit[1];
  if (/(?:^|\n)\s*[-*]\s*中文\s*(?:$|\n)/.test(instructionsText)) return 'zh-CN';
  if (/(?:^|\n)\s*[-*]\s*English\.?\s*(?:$|\n)/i.test(instructionsText)) return 'en';
  return null;
}

function collectDirtySourcePaths(rootReal, ignoreMatcher) {
  const status = runGitSync(rootReal, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  if (!status.ok || !status.stdout) return [];
  const entries = status.stdout.split('\0').filter(Boolean);
  const dirty = new Set();
  for (let i = 0; i < entries.length; i += 1) {
    const rec = entries[i];
    if (rec.length < 4) continue;
    const xy = rec.slice(0, 2);
    const p1 = toPosix(rec.slice(3));
    const paths = [p1];
    if (xy.includes('R') || xy.includes('C')) {
      if (i + 1 < entries.length) paths.push(toPosix(entries[++i]));
    }
    for (const p of paths) {
      if (!p || p === WIKI_DIR_NAME || p.startsWith(`${WIKI_DIR_NAME}/`) || p === IGNORE_FILE) continue;
      if (isSecretRepoPath(p) || ignoreMatcher(p)) continue;
      dirty.add(p);
    }
  }
  return [...dirty].sort();
}

function computePageUpdateWindows(rootReal, ignoreMatcher, existingPages, manifestPages, lastUpdateGitHead, currentHead, dirtyPaths) {
  if (existingPages.length === 0) return [];
  const byBase = new Map();
  for (const page of existingPages) {
    const entry = manifestPages && manifestPages[page];
    const base = (entry && entry.gitHead) || lastUpdateGitHead || '__unknown__';
    if (!byBase.has(base)) byBase.set(base, []);
    byBase.get(base).push(page);
  }
  const windows = [];
  for (const [base, pages] of byBase.entries()) {
    if (base === '__unknown__' || !currentHead) {
      windows.push({
        baseGitHead: null,
        fullReview: true,
        pages: pages.sort(),
        changedPaths: dirtyPaths,
        commits: [],
      });
      continue;
    }
    if (base === currentHead) {
      windows.push({
        baseGitHead: base,
        fullReview: false,
        pages: pages.sort(),
        changedPaths: dirtyPaths,
        commits: [],
      });
      continue;
    }
    const verify = runGitSync(rootReal, ['cat-file', '-e', `${base}^{commit}`]);
    if (!verify.ok) {
      windows.push({
        baseGitHead: base,
        fullReview: true,
        pages: pages.sort(),
        changedPaths: dirtyPaths,
        commits: [],
      });
      continue;
    }
    const diffRes = runGitSync(rootReal, ['diff', '--name-only', '-z', `${base}..${currentHead}`]);
    const changedSet = new Set(dirtyPaths);
    if (diffRes.ok && diffRes.stdout) {
      for (const p of diffRes.stdout.split('\0').filter(Boolean)) {
        const clean = toPosix(p);
        if (clean === WIKI_DIR_NAME || clean.startsWith(`${WIKI_DIR_NAME}/`) || clean === IGNORE_FILE) continue;
        if (isSecretRepoPath(clean) || ignoreMatcher(clean)) continue;
        changedSet.add(clean);
      }
    }
    const logRes = runGitSync(rootReal, ['log', '--max-count=20', '--format=%H%x1f%s', `${base}..${currentHead}`]);
    const commits = [];
    if (logRes.ok && logRes.stdout) {
      for (const line of logRes.stdout.split('\n').filter(Boolean)) {
        const [sha, subject] = line.split('\x1f');
        if (sha) commits.push({ sha, subject: subject || '' });
      }
    }
    windows.push({
      baseGitHead: base,
      fullReview: false,
      pages: pages.sort(),
      changedPaths: [...changedSet].sort(),
      commits,
    });
  }
  return windows;
}

async function handleRepowikiPreflight(spec = {}, ctx = {}) {
  const rootReal = resolveCanonicalRepoRoot(spec.targetDir || spec.root, ctx.cwd);
  const ignoreMatcher = loadIgnoreMatcher(rootReal);
  const headRes = runGitSync(rootReal, ['rev-parse', 'HEAD']);
  const gitHead = headRes.ok && headRes.stdout.trim() ? headRes.stdout.trim() : null;

  const instructionsPath = path.join(rootReal, WIKI_DIR_NAME, INSTRUCTIONS_FILE);
  let instructions = '';
  let instructionsSha256 = null;
  if (fs.existsSync(instructionsPath)) {
    const st = fs.lstatSync(instructionsPath);
    if (st.isSymbolicLink()) {
      throw new Error(`Refusing symlinked ${WIKI_DIR_NAME}/${INSTRUCTIONS_FILE}`);
    }
    if (st.isFile()) {
      instructions = fs.readFileSync(instructionsPath, 'utf8');
      instructionsSha256 = sha256Hex(instructions);
    }
  }

  const manifest = readJsonIfExists(path.join(rootReal, WIKI_DIR_NAME, PAGE_MANIFEST_FILE), {
    schemaVersion: SCHEMA_VERSION,
    pages: {},
  });
  const lastUpdate = readJsonIfExists(path.join(rootReal, WIKI_DIR_NAME, LAST_UPDATE_FILE), null);
  const existingPages = walkFactualWikiPages(rootReal);
  const sidecars = walkClaimsSidecars(rootReal);

  const requestedMode = spec.mode === 'init' || spec.mode === 'update' ? spec.mode : null;
  const mode = requestedMode || (existingPages.length > 0 || Object.keys(manifest.pages || {}).length > 0 ? 'update' : 'init');

  const language =
    (typeof spec.lang === 'string' && spec.lang.trim()) ||
    detectLanguageFromInstructions(instructions) ||
    (mode === 'update' && lastUpdate && typeof lastUpdate.language === 'string' && lastUpdate.language.trim()) ||
    'en';

  const dirtyPaths = collectDirtySourcePaths(rootReal, ignoreMatcher);
  const existingPageSet = new Set(existingPages);
  const orphanClaimPages = [...sidecars.keys()].filter((p) => !existingPageSet.has(p)).sort();

  const claimIssues = [];
  const claimsByPage = {};

  if (mode === 'update') {
    for (const page of existingPages) {
      const sidecar = sidecars.get(page);
      const rawClaims = sidecar && Array.isArray(sidecar.claims) ? sidecar.claims : [];
      const inspectedAll = [];
      const requiringAttention = [];

      if (rawClaims.length === 0) {
        claimIssues.push({
          page,
          claimId: '__missing_claims__',
          kind: 'unresolved',
          resources: [],
        });
      }

      for (const clm of rawClaims) {
        const evidenceResources = [];
        const issueResources = [];
        let worstKind = null;
        for (const ev of Array.isArray(clm.evidence) ? clm.evidence : []) {
          const res = resolveRepoEvidence(rootReal, ignoreMatcher, ev.resource, ev.version || null);
          if (res.status === 'current') {
            evidenceResources.push(res.resource);
          } else {
            const kind = res.status === 'stale' ? 'stale' : 'unresolved';
            if (worstKind !== 'unresolved') worstKind = kind;
            issueResources.push(ev.resource);
            evidenceResources.push(ev.resource);
          }
        }
        const entry = {
          id: clm.id,
          statement: clm.statement,
          evidence: evidenceResources,
        };
        inspectedAll.push(entry);
        if (worstKind) {
          claimIssues.push({
            page,
            claimId: clm.id,
            kind: worstKind,
            resources: issueResources,
          });
          requiringAttention.push({
            ...entry,
            kind: worstKind,
            issueResources,
          });
        }
      }

      claimsByPage[page] = {
        existingClaimCount: rawClaims.length,
        claimsRequiringAttention: requiringAttention,
        allClaims: inspectedAll,
      };
    }
  }

  const pageUpdateWindows =
    mode === 'update'
      ? computePageUpdateWindows(
          rootReal,
          ignoreMatcher,
          existingPages,
          manifest.pages || {},
          lastUpdate && lastUpdate.gitHead,
          gitHead,
          dirtyPaths,
        )
      : [];

  const message = typeof spec.message === 'string' ? spec.message.trim() : '';
  const anyWindowChanged = pageUpdateWindows.some((w) => w.fullReview || w.changedPaths.length > 0);
  const isNoop =
    mode === 'update' &&
    existingPages.length > 0 &&
    existingPageSet.has(`/${WIKI_DIR_NAME}/quickstart.md`) &&
    !anyWindowChanged &&
    dirtyPaths.length === 0 &&
    claimIssues.length === 0 &&
    orphanClaimPages.length === 0 &&
    message.length === 0;

  const structured = {
    status: isNoop ? 'noop' : 'ready',
    root: rootReal,
    wikiDir: path.join(rootReal, WIKI_DIR_NAME),
    mode,
    gitHead,
    language,
    message,
    instructions,
    instructionsSha256,
    dirtyPaths,
    existingPages,
    pageUpdateWindows,
    claimIssues,
    orphanClaimPages,
    claimsByPage,
  };
  return { output: JSON.stringify(structured), structured };
}

function allocateClaimId(page, statement, usedIds) {
  let salt = 0;
  while (true) {
    const digest = sha256Hex(`${page}\0${statement}\0${salt}`).slice(0, 16);
    const id = `clm_${digest}`;
    if (!usedIds.has(id)) {
      usedIds.add(id);
      return id;
    }
    salt += 1;
  }
}

function buildDirectoryIndexes(survivingPages, parsedPagesByCanonical) {
  const dirs = new Map();
  dirs.set('', { pages: [], subdirs: new Set() });

  for (const canonical of survivingPages) {
    const rel = canonical.slice(`/${WIKI_DIR_NAME}/`.length);
    const parts = rel.split('/');
    let cur = '';
    for (let i = 0; i < parts.length - 1; i += 1) {
      const next = cur ? `${cur}/${parts[i]}` : parts[i];
      if (!dirs.has(cur)) dirs.set(cur, { pages: [], subdirs: new Set() });
      dirs.get(cur).subdirs.add(parts[i]);
      if (!dirs.has(next)) dirs.set(next, { pages: [], subdirs: new Set() });
      cur = next;
    }
    dirs.get(cur).pages.push({
      fileName: parts[parts.length - 1],
      canonical,
    });
  }

  const indexContents = new Map();
  for (const [dirRel, info] of dirs.entries()) {
    const lines = [];
    if (dirRel === '') {
      lines.push('---', 'okf_version: "0.2"', '---', '');
      lines.push('# Repository Wiki Index', '');
    } else {
      const seg = dirRel.split('/').pop();
      const heading = seg.charAt(0).toUpperCase() + seg.slice(1);
      lines.push(`# ${heading}`, '');
    }

    const sortedPages = [...info.pages].sort((a, b) => {
      if (a.fileName === 'quickstart.md') return -1;
      if (b.fileName === 'quickstart.md') return 1;
      return a.fileName.localeCompare(b.fileName);
    });
    if (sortedPages.length > 0) {
      lines.push('## Pages', '');
      for (const p of sortedPages) {
        const meta = parsedPagesByCanonical.get(p.canonical);
        const title = (meta && meta.fields && meta.fields.title) || p.fileName.replace(/\.md$/, '');
        const desc = meta && meta.fields && meta.fields.description ? ` — ${meta.fields.description}` : '';
        lines.push(`- [${title}](${p.fileName})${desc}`);
      }
      lines.push('');
    }

    const sortedSubdirs = [...info.subdirs].sort();
    if (sortedSubdirs.length > 0) {
      lines.push('## Sections', '');
      for (const sub of sortedSubdirs) {
        lines.push(`- [${sub}](${sub}/index.md)`);
      }
      lines.push('');
    }

    const relIndex = dirRel ? `${dirRel}/index.md` : 'index.md';
    indexContents.set(relIndex, lines.join('\n'));
  }
  return indexContents;
}

async function handleRepowikiFinalize(spec = {}, ctx = {}) {
  const rootReal = resolveCanonicalRepoRoot(spec.targetDir || spec.root, ctx.cwd);
  const ignoreMatcher = loadIgnoreMatcher(rootReal);
  const mode = spec.mode === 'update' ? 'update' : 'init';
  const nowIso = typeof spec.nowIso === 'string' && spec.nowIso ? spec.nowIso : new Date().toISOString();
  const topErrors = [];
  const pageErrorsMap = new Map();

  function addPageError(page, msg) {
    if (!pageErrorsMap.has(page)) pageErrorsMap.set(page, []);
    pageErrorsMap.get(page).push(msg);
  }

  // 0. Guard repowiki root, .claims, and metadata targets against symlinks before any disk write/delete
  for (const metaRel of [
    WIKI_DIR_NAME,
    `${WIKI_DIR_NAME}/${CLAIMS_DIR_NAME}`,
    `${WIKI_DIR_NAME}/${PAGE_MANIFEST_FILE}`,
    `${WIKI_DIR_NAME}/${LAST_UPDATE_FILE}`,
    `${WIKI_DIR_NAME}/index.md`,
  ]) {
    if (hasSymlinkAlongRelative(rootReal, metaRel)) {
      topErrors.push(`Refusing symlinked wiki path: ${metaRel}`);
    }
  }

  // 1. Check INSTRUCTIONS.md integrity
  const instructionsPath = path.join(rootReal, WIKI_DIR_NAME, INSTRUCTIONS_FILE);
  if (spec.instructionsSha256 != null) {
    if (!fs.existsSync(instructionsPath)) {
      topErrors.push(`${WIKI_DIR_NAME}/${INSTRUCTIONS_FILE} existed at preflight and must not be deleted`);
    } else {
      const st = fs.lstatSync(instructionsPath);
      if (st.isSymbolicLink() || !st.isFile()) {
        topErrors.push(`${WIKI_DIR_NAME}/${INSTRUCTIONS_FILE} is not a regular file`);
      } else {
        const currentSha = sha256Hex(fs.readFileSync(instructionsPath, 'utf8'));
        if (currentSha !== spec.instructionsSha256) {
          topErrors.push(`${WIKI_DIR_NAME}/${INSTRUCTIONS_FILE} is user-authored and must not be modified during wiki runs`);
        }
      }
    }
  }

  // 2. Validate plan structure & paths
  const plan = spec.plan && typeof spec.plan === 'object' ? spec.plan : {};
  const rawPlanPages = Array.isArray(plan.pages) ? plan.pages : [];
  const rawDeletePages = Array.isArray(plan.deletePages) ? plan.deletePages : [];

  const plannedPages = [];
  const plannedSet = new Set();
  for (const item of rawPlanPages) {
    const rawPath = typeof item === 'string' ? item : item && item.path;
    try {
      const canonical = normalizeFactualWikiPagePath(rawPath);
      if (plannedSet.has(canonical)) {
        topErrors.push(`Duplicate planned page path: ${canonical}`);
      } else {
        plannedSet.add(canonical);
        plannedPages.push(canonical);
      }
    } catch (err) {
      topErrors.push(err.message);
    }
  }

  const deleteSet = new Set();
  for (const rawDel of rawDeletePages) {
    try {
      const canonical = normalizeFactualWikiPagePath(rawDel);
      if (canonical === `/${WIKI_DIR_NAME}/quickstart.md`) {
        topErrors.push(`/${WIKI_DIR_NAME}/quickstart.md cannot be deleted`);
      } else if (plannedSet.has(canonical)) {
        topErrors.push(`Page cannot appear in both plan.pages and plan.deletePages: ${canonical}`);
      } else {
        deleteSet.add(canonical);
      }
    } catch (err) {
      topErrors.push(err.message);
    }
  }

  if (mode === 'init' && !plannedSet.has(`/${WIKI_DIR_NAME}/quickstart.md`)) {
    topErrors.push(`init plan must include /${WIKI_DIR_NAME}/quickstart.md`);
  }

  const existingPagesOnDisk = walkFactualWikiPages(rootReal);
  const sidecars = walkClaimsSidecars(rootReal);
  const survivingSet = new Set();
  if (mode === 'init') {
    for (const p of plannedPages) survivingSet.add(p);
  } else {
    for (const p of existingPagesOnDisk) {
      if (!deleteSet.has(p)) survivingSet.add(p);
    }
    for (const p of plannedPages) survivingSet.add(p);
  }
  const survivingPages = [...survivingSet].sort();

  // Map submissions
  const rawSubmissions = Array.isArray(spec.submissions) ? spec.submissions : [];
  const submissionsByPage = new Map();
  for (const sub of rawSubmissions) {
    if (!sub || typeof sub !== 'object') continue;
    try {
      const canonical = normalizeFactualWikiPagePath(sub.path);
      if (!plannedSet.has(canonical)) {
        topErrors.push(`Submission for unplanned page: ${canonical}`);
        continue;
      }
      submissionsByPage.set(canonical, sub);
    } catch (err) {
      topErrors.push(err.message);
    }
  }

  for (const planned of plannedPages) {
    if (!submissionsByPage.has(planned)) {
      addPageError(planned, `Missing worker submission for planned page ${planned}`);
    }
  }

  // 3. Read & parse all surviving pages on disk, checking symlinks & OKF frontmatter
  const parsedPages = new Map();
  const anchorsByPage = new Map();

  for (const canonical of survivingPages) {
    const repoRel = canonicalToRepoRel(canonical);
    if (hasSymlinkAlongRelative(rootReal, repoRel)) {
      addPageError(canonical, `Refusing symlinked wiki page path: ${repoRel}`);
      continue;
    }
    const abs = path.join(rootReal, ...repoRel.split('/'));
    if (!fs.existsSync(abs)) {
      addPageError(canonical, `Expected Markdown file does not exist on disk: ${repoRel}`);
      continue;
    }
    const st = fs.lstatSync(abs);
    if (!st.isFile() || st.isSymbolicLink()) {
      addPageError(canonical, `Wiki page is not a regular file: ${repoRel}`);
      continue;
    }
    const rawMd = fs.readFileSync(abs, 'utf8');
    const parsed = parseOkfFrontmatter(rawMd);
    if (!parsed.ok) {
      addPageError(canonical, `Invalid OKF frontmatter: ${parsed.error}`);
      continue;
    }
    const typeVal = parsed.fields.type;
    if (typeof typeVal !== 'string' || !typeVal.trim()) {
      addPageError(canonical, 'OKF frontmatter requires a non-empty string `type` field');
    }
    if (!parsed.body.trim()) {
      addPageError(canonical, 'Wiki page body must not be empty');
    }
    parsedPages.set(canonical, { abs, repoRel, rawMd, ...parsed });
    anchorsByPage.set(canonical, collectMarkdownAnchors(parsed.body));
  }

  // Precompute which directory index.md paths will exist
  const generatedIndexes = buildDirectoryIndexes(survivingPages, parsedPages);
  const validWikiRelTargets = new Set(survivingPages.map((p) => p.slice(`/${WIKI_DIR_NAME}/`.length)));
  for (const idxRel of generatedIndexes.keys()) validWikiRelTargets.add(idxRel);
  if (fs.existsSync(instructionsPath)) validWikiRelTargets.add(INSTRUCTIONS_FILE);

  // 4. Validate links & anchors across surviving pages
  const wikiRootAbs = path.join(rootReal, WIKI_DIR_NAME);
  for (const [canonical, info] of parsedPages.entries()) {
    const links = extractMarkdownLinks(info.body);
    const pageDirAbs = path.dirname(info.abs);
    for (const href of links) {
      if (/^(?:https?:|mailto:|tel:|data:)/i.test(href)) continue;
      if (href.startsWith('/')) {
        addPageError(canonical, `Root-absolute internal link "${href}" is forbidden; use a path relative to ${path.posix.dirname(canonical)}`);
        continue;
      }
      const qStripped = href.split('?')[0];
      const hashIdx = qStripped.indexOf('#');
      const linkPathPart = hashIdx === -1 ? qStripped : qStripped.slice(0, hashIdx);
      const anchorPart = hashIdx === -1 ? '' : decodeURIComponent(qStripped.slice(hashIdx + 1));

      if (!linkPathPart) {
        if (anchorPart) {
          const ownAnchors = anchorsByPage.get(canonical) || new Set();
          if (!ownAnchors.has(slugifyHeading(anchorPart)) && !ownAnchors.has(anchorPart.toLowerCase())) {
            addPageError(canonical, `Broken intra-page heading anchor "#${anchorPart}"`);
          }
        }
        continue;
      }

      const resolvedAbs = path.resolve(pageDirAbs, linkPathPart);
      if (!isWithinRoot(resolvedAbs, rootReal)) {
        addPageError(canonical, `Relative link "${href}" escapes repository root`);
        continue;
      }

      if (isWithinRoot(resolvedAbs, wikiRootAbs)) {
        const wikiRel = toPosix(path.relative(wikiRootAbs, resolvedAbs));
        if (!validWikiRelTargets.has(wikiRel)) {
          addPageError(canonical, `Broken wiki link "${href}" (resolved to repowiki/${wikiRel}, which does not exist in surviving pages)`);
          continue;
        }
        if (anchorPart && !wikiRel.endsWith('index.md') && wikiRel !== INSTRUCTIONS_FILE) {
          const targetCanonical = `/${WIKI_DIR_NAME}/${wikiRel}`;
          const targetAnchors = anchorsByPage.get(targetCanonical) || new Set();
          if (!targetAnchors.has(slugifyHeading(anchorPart)) && !targetAnchors.has(anchorPart.toLowerCase())) {
            addPageError(canonical, `Broken heading anchor "#${anchorPart}" on link "${href}"`);
          }
        }
      } else {
        const repoRel = toPosix(path.relative(rootReal, resolvedAbs));
        if (isSecretRepoPath(repoRel) || hasSymlinkAlongRelative(rootReal, repoRel) || !fs.existsSync(resolvedAbs)) {
          addPageError(canonical, `Broken or forbidden repository link "${href}" (resolved to ${repoRel})`);
        }
      }
    }
  }

  // 5. Reconcile Claims per page
  const reconciledClaimsByPage = new Map();
  for (const canonical of survivingPages) {
    const existingSidecar = mode === 'update' ? sidecars.get(canonical) : null;
    const priorClaims = existingSidecar && Array.isArray(existingSidecar.claims) ? existingSidecar.claims : [];
    const priorById = new Map(priorClaims.map((c) => [c.id, c]));

    // Determine which prior claims had preflight issues (stale or unresolved) vs relocated-clean
    const preflightIssueIds = new Set();
    const relocatedPriorClaims = new Map();
    for (const clm of priorClaims) {
      let hasIssue = false;
      const resolvedEv = [];
      for (const ev of Array.isArray(clm.evidence) ? clm.evidence : []) {
        const res = resolveRepoEvidence(rootReal, ignoreMatcher, ev.resource, ev.version || null);
        if (res.status === 'current') {
          resolvedEv.push({ resource: res.resource, version: res.version });
        } else {
          hasIssue = true;
        }
      }
      if (hasIssue) {
        preflightIssueIds.add(clm.id);
      } else {
        relocatedPriorClaims.set(clm.id, {
          id: clm.id,
          statement: clm.statement,
          evidence: resolvedEv,
        });
      }
    }

    if (!plannedSet.has(canonical)) {
      if (preflightIssueIds.size > 0 && !spec.deferUnplannedClaimIssues) {
        addPageError(
          canonical,
          `Unscheduled page owns ${preflightIssueIds.size} stale/unresolved Claim(s): ${[...preflightIssueIds].join(', ')}`,
        );
      } else if (relocatedPriorClaims.size > 0) {
        reconciledClaimsByPage.set(canonical, [...relocatedPriorClaims.values()]);
      } else {
        reconciledClaimsByPage.set(canonical, priorClaims);
      }
      continue;
    }

    const sub = submissionsByPage.get(canonical);
    if (!sub) continue;

    const confirmedIds = Array.isArray(sub.confirmedClaimIds) ? sub.confirmedClaimIds : [];
    const retractedIds = Array.isArray(sub.retractedClaimIds) ? sub.retractedClaimIds : [];
    const incomingClaims = Array.isArray(sub.claims) ? sub.claims : [];

    const handledIssueIds = new Set();
    const retractedSet = new Set();
    const updatedMap = new Map();
    const addedClaims = [];
    const usedIds = new Set(priorById.keys());

    for (const rid of retractedIds) {
      if (!priorById.has(rid)) {
        addPageError(canonical, `retractedClaimIds references unknown Claim id "${rid}"`);
        continue;
      }
      retractedSet.add(rid);
      handledIssueIds.add(rid);
    }

    for (const cid of confirmedIds) {
      if (!priorById.has(cid)) {
        addPageError(canonical, `confirmedClaimIds references unknown Claim id "${cid}"`);
        continue;
      }
      if (retractedSet.has(cid)) {
        addPageError(canonical, `Claim "${cid}" cannot be both confirmed and retracted`);
        continue;
      }
      const prior = priorById.get(cid);
      const refreshedEv = [];
      let confirmOk = true;
      for (const ev of prior.evidence) {
        const res = resolveRepoEvidence(rootReal, ignoreMatcher, ev.resource, null);
        if (res.status !== 'current') {
          addPageError(canonical, `Confirmed Claim "${cid}" cites unresolvable evidence ${ev.resource}: ${res.reason || res.error || res.status}`);
          confirmOk = false;
        } else {
          refreshedEv.push({ resource: res.resource, version: res.version });
        }
      }
      if (confirmOk) {
        updatedMap.set(cid, { id: cid, statement: prior.statement, evidence: refreshedEv });
        handledIssueIds.add(cid);
      }
    }

    for (const item of incomingClaims) {
      if (!item || typeof item !== 'object') {
        addPageError(canonical, 'Each entry in claims must be an object');
        continue;
      }
      const statement = typeof item.statement === 'string' ? item.statement.trim() : '';
      if (!statement) {
        addPageError(canonical, 'Claim statement must be a non-empty string');
        continue;
      }
      const rawEv = Array.isArray(item.evidence) ? item.evidence : [];
      if (rawEv.length === 0) {
        addPageError(canonical, `Claim "${statement.slice(0, 60)}" must cite at least one repo:// evidence resource`);
        continue;
      }
      const resolvedEv = [];
      let evOk = true;
      for (const ev of rawEv) {
        const resUri = typeof ev === 'string' ? ev : ev && ev.resource;
        const res = resolveRepoEvidence(rootReal, ignoreMatcher, resUri, null);
        if (res.status !== 'current') {
          addPageError(
            canonical,
            `Claim "${statement.slice(0, 50)}" invalid evidence ${JSON.stringify(resUri)}: ${res.reason || res.error || res.status}`,
          );
          evOk = false;
        } else {
          resolvedEv.push({ resource: res.resource, version: res.version });
        }
      }
      if (!evOk) continue;

      if (item.id) {
        if (!priorById.has(item.id)) {
          addPageError(canonical, `Revised Claim specifies unknown id "${item.id}" (omit id for new Claims)`);
          continue;
        }
        if (retractedSet.has(item.id) || updatedMap.has(item.id)) {
          addPageError(canonical, `Duplicate Claim operation on id "${item.id}"`);
          continue;
        }
        updatedMap.set(item.id, { id: item.id, statement, evidence: resolvedEv });
        handledIssueIds.add(item.id);
      } else {
        const newId = allocateClaimId(canonical, statement, usedIds);
        addedClaims.push({ id: newId, statement, evidence: resolvedEv });
      }
    }

    for (const issueId of preflightIssueIds) {
      if (!handledIssueIds.has(issueId)) {
        addPageError(
          canonical,
          `Stale/unresolved Claim "${issueId}" requires an explicit decision in confirmedClaimIds, claims (with id), or retractedClaimIds`,
        );
      }
    }

    const finalClaims = [];
    for (const prior of priorClaims) {
      if (retractedSet.has(prior.id)) continue;
      if (updatedMap.has(prior.id)) {
        finalClaims.push(updatedMap.get(prior.id));
      } else if (relocatedPriorClaims.has(prior.id)) {
        finalClaims.push(relocatedPriorClaims.get(prior.id));
      } else {
        finalClaims.push(prior);
      }
    }
    finalClaims.push(...addedClaims);

    if (finalClaims.length === 0) {
      addPageError(canonical, 'Every factual wiki page must establish or retain at least one grounded Claim');
    }
    reconciledClaimsByPage.set(canonical, finalClaims);
  }

  const pagesToRemove =
    mode === 'init'
      ? existingPagesOnDisk.filter((p) => !survivingSet.has(p))
      : [...deleteSet];
  for (const delCanonical of pagesToRemove) {
    const delRel = canonicalToRepoRel(delCanonical);
    if (hasSymlinkAlongRelative(rootReal, delRel)) {
      topErrors.push(`Refusing symlinked delete target: ${delRel}`);
    }
  }
  for (const canonical of survivingPages) {
    const sidecarRel = `${WIKI_DIR_NAME}/${CLAIMS_DIR_NAME}/${canonical.slice(`/${WIKI_DIR_NAME}/`.length).replace(/\.md$/, '.json')}`;
    if (hasSymlinkAlongRelative(rootReal, sidecarRel)) {
      addPageError(canonical, `Refusing symlinked Claims sidecar path: ${sidecarRel}`);
    }
  }
  for (const idxRel of generatedIndexes.keys()) {
    const fullIdxRel = `${WIKI_DIR_NAME}/${idxRel}`;
    if (hasSymlinkAlongRelative(rootReal, fullIdxRel)) {
      topErrors.push(`Refusing symlinked index path: ${fullIdxRel}`);
    }
  }

  const pageErrors = [...pageErrorsMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([pagePath, errors]) => ({ path: pagePath, errors }));

  if (topErrors.length > 0 || pageErrors.length > 0) {
    const structured = {
      ok: false,
      errors: topErrors,
      pageErrors,
    };
    return { output: JSON.stringify(structured), structured };
  }

  if (spec.dryRun) {
    let totalClaims = 0;
    for (const list of reconciledClaimsByPage.values()) totalClaims += list.length;
    const structured = {
      ok: true,
      dryRun: true,
      pageCount: survivingPages.length,
      claimCount: totalClaims,
      deletedCount: deleteSet.size,
      gitHead: spec.gitHead || null,
      language: spec.language || 'en',
    };
    return { output: JSON.stringify(structured), structured };
  }

  // 6. Commit durable state atomically
  const oldManifest = readJsonIfExists(path.join(rootReal, WIKI_DIR_NAME, PAGE_MANIFEST_FILE), {
    schemaVersion: SCHEMA_VERSION,
    pages: {},
  });
  const nextManifestPages = {};
  const finalPageHashes = new Map();

  for (const canonical of survivingPages) {
    const info = parsedPages.get(canonical);
    const nextFields = { ...info.fields };
    delete nextFields.repowiki_generated;
    delete nextFields.timestamp;

    if (plannedSet.has(canonical) || !nextFields.generated) {
      // Only restamp `generated` when planned & body changed or no prior `generated` stamp exists
      const prevGenerated = info.fields.generated;
      const oldEntry = oldManifest.pages && oldManifest.pages[canonical];
      const untouchedMdHash = `sha256:${sha256Hex(normalizeLf(info.rawMd))}`;
      if (!prevGenerated || !oldEntry || oldEntry.pageVersion !== untouchedMdHash) {
        nextFields.generated = { by: PRODUCER_ACTOR, at: nowIso };
      }
    }

    const serializedMd = serializeOkfPage(nextFields, info.order, info.body);
    if (serializedMd !== normalizeLf(info.rawMd)) {
      writeAtomic(info.abs, serializedMd);
    }
    const pageVersion = `sha256:${sha256Hex(serializedMd)}`;
    finalPageHashes.set(canonical, pageVersion);

    const oldEntry = oldManifest.pages && oldManifest.pages[canonical];
    const effectiveGitHead = plannedSet.has(canonical)
      ? (spec.gitHead || null)
      : ((oldEntry && oldEntry.gitHead) || spec.gitHead || null);

    nextManifestPages[canonical] = {
      ...(effectiveGitHead ? { gitHead: effectiveGitHead } : {}),
      pageVersion,
      completedBy: PRODUCER_ACTOR,
    };
  }

  // Delete removed pages (explicit deletePages on update, or obsolete factual pages on init)
  let deletedCount = 0;
  for (const delCanonical of pagesToRemove) {
    const abs = path.join(rootReal, ...canonicalToRepoRel(delCanonical).split('/'));
    if (fs.existsSync(abs)) {
      fs.rmSync(abs, { force: true });
      deletedCount += 1;
    }
  }

  // Write .claims/**/*.json and prune orphan sidecars
  let totalClaims = 0;
  for (const [sidecarPage] of sidecars.entries()) {
    if (!survivingSet.has(sidecarPage)) {
      const staleSidecarAbs = canonicalToClaimsSidecarAbs(rootReal, sidecarPage);
      fs.rmSync(staleSidecarAbs, { force: true });
    }
  }
  for (const canonical of survivingPages) {
    const claims = reconciledClaimsByPage.get(canonical) || [];
    totalClaims += claims.length;
    const sidecarAbs = canonicalToClaimsSidecarAbs(rootReal, canonical);
    const payload = {
      schemaVersion: SCHEMA_VERSION,
      pageVersion: finalPageHashes.get(canonical),
      claims,
      verification: {
        by: PRODUCER_ACTOR,
        at: nowIso,
      },
    };
    writeAtomic(sidecarAbs, JSON.stringify(payload, null, 2) + '\n');
  }

  // Write deterministic directory index.md files and prune stale subdirectory index.md files
  const freshIndexes = buildDirectoryIndexes(survivingPages, parsedPages);
  for (const existingIdxRel of walkWikiIndexFiles(rootReal)) {
    if (!freshIndexes.has(existingIdxRel)) {
      const staleIdxRel = `${WIKI_DIR_NAME}/${existingIdxRel}`;
      if (!hasSymlinkAlongRelative(rootReal, staleIdxRel)) {
        fs.rmSync(path.join(wikiRootAbs, ...existingIdxRel.split('/')), { force: true });
      }
    }
  }
  for (const [idxRel, content] of freshIndexes.entries()) {
    writeAtomic(path.join(wikiRootAbs, ...idxRel.split('/')), content);
  }
  pruneEmptyWikiSubdirs(wikiRootAbs);

  // Write .page-manifest.json and .last-update.json
  writeAtomic(
    path.join(wikiRootAbs, PAGE_MANIFEST_FILE),
    JSON.stringify({ schemaVersion: SCHEMA_VERSION, pages: nextManifestPages }, null, 2) + '\n',
  );
  const effectiveHeadRes = spec.gitHead || (runGitSync(rootReal, ['rev-parse', 'HEAD']).stdout || '').trim() || null;
  writeAtomic(
    path.join(wikiRootAbs, LAST_UPDATE_FILE),
    JSON.stringify(
      {
        updatedAt: nowIso,
        command: mode,
        gitHead: effectiveHeadRes,
        language: spec.language || 'en',
        status: 'complete',
      },
      null,
      2,
    ) + '\n',
  );

  const structured = {
    ok: true,
    pageCount: survivingPages.length,
    claimCount: totalClaims,
    deletedCount,
    gitHead: effectiveHeadRes,
    language: spec.language || 'en',
  };
  return { output: JSON.stringify(structured), structured };
}

module.exports = {
  WIKI_DIR_NAME,
  normalizeFactualWikiPagePath,
  parseRepoEvidenceUri,
  resolveRepoEvidence,
  parseOkfFrontmatter,
  serializeOkfPage,
  slugifyHeading,
  collectMarkdownAnchors,
  handleRepowikiPreflight,
  handleRepowikiFinalize,
};
