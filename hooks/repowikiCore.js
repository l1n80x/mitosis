'use strict';

const crypto = require('node:crypto');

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

function sha256Hex(content) {
  return crypto.createHash('sha256').update(String(content), 'utf8').digest('hex');
}

function normalizeLf(text) {
  return String(text || '').replace(/\r\n/g, '\n');
}

function splitLines1Based(text) {
  const lf = normalizeLf(text);
  if (!lf.length) return [];
  return lf.endsWith('\n') ? lf.slice(0, -1).split('\n') : lf.split('\n');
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

function compileIgnoreMatcher(rawIgnoreText) {
  const rules = [];
  if (typeof rawIgnoreText === 'string' && rawIgnoreText.length > 0) {
    for (const rawLine of rawIgnoreText.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const negated = line.startsWith('!');
      const expr = negated ? line.slice(1).trim() : line;
      const regex = globToRegExp(expr);
      if (regex) rules.push({ negated, regex });
    }
  }
  return function isIgnored(relPosix) {
    const clean = String(relPosix || '').replace(/^\/+/, '');
    let ignored = false;
    for (const rule of rules) {
      if (rule.regex.test(clean)) ignored = !rule.negated;
    }
    return ignored;
  };
}

function normalizeFactualWikiPagePath(rawPage) {
  if (typeof rawPage !== 'string' || !rawPage.trim()) {
    throw new Error('Invalid empty wiki page path');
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
  const spanHash = sha256Hex(lines.slice(startLine - 1, endLine).join('\n'));
  const beforeHash = sha256Hex(lines.slice(Math.max(0, startLine - 1 - CONTEXT_LINES), startLine - 1).join('\n'));
  const afterHash = sha256Hex(lines.slice(endLine, Math.min(lines.length, endLine + CONTEXT_LINES)).join('\n'));
  return {
    spanHash,
    beforeHash,
    afterHash,
    version: `repo-lines-v1:${startLine}:${endLine}:sha256:${spanHash}:ctx:${beforeHash}:${afterHash}`,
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

function relocateSpanInLines(lines, relPath, range, previousVersion = null) {
  const { startLine, endLine } = range;
  const canonical = `repo://${relPath}#L${startLine}-L${endLine}`;

  if (!previousVersion) {
    if (endLine > lines.length) {
      return {
        status: 'unresolved',
        reason: `Evidence range #L${startLine}-L${endLine} exceeds file length (${lines.length} lines) in ${relPath}`,
        resource: canonical,
      };
    }
    const cur = computeSpanVersion(lines, startLine, endLine);
    return { status: 'current', resource: canonical, version: cur.version, relocated: false };
  }

  const prev = parseSpanVersion(previousVersion);
  const spanLen = prev ? prev.endLine - prev.startLine + 1 : endLine - startLine + 1;
  if (prev && startLine >= 1 && endLine <= lines.length && endLine - startLine + 1 === spanLen) {
    const cur = computeSpanVersion(lines, startLine, endLine);
    if (cur.spanHash === prev.spanHash) {
      return { status: 'current', resource: canonical, version: cur.version, relocated: false };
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
      return {
        status: 'current',
        resource: `repo://${relPath}#L${hit.startLine}-L${hit.endLine}`,
        version: hit.version,
        relocated: hit.startLine !== startLine || hit.endLine !== endLine,
      };
    }
    if (candidates.length > 1) {
      candidates.sort((a, b) => b.ctxScore - a.ctxScore);
      if (candidates[0].ctxScore > 0 && candidates[0].ctxScore > candidates[1].ctxScore) {
        const hit = candidates[0];
        return {
          status: 'current',
          resource: `repo://${relPath}#L${hit.startLine}-L${hit.endLine}`,
          version: hit.version,
          relocated: hit.startLine !== startLine || hit.endLine !== endLine,
        };
      }
    }
  }

  if (endLine > lines.length) {
    return {
      status: 'unresolved',
      reason: `Evidence range #L${startLine}-L${endLine} exceeds current file length (${lines.length} lines) in ${relPath}`,
      resource: canonical,
    };
  }
  const cur = computeSpanVersion(lines, startLine, endLine);
  return { status: 'stale', resource: canonical, currentVersion: cur.version };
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
        try {
          return JSON.parse(t);
        } catch {}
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
  return text.trim().replace(/\s+/g, '-');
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

function detectLanguageFromInstructions(instructionsText) {
  if (!instructionsText) return null;
  const explicit = instructionsText.match(/(?:^|\n)\s*(?:[-*]\s*)?(?:language|locale|output\s+language|语言)\s*[:：]\s*([A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,4})?)/i);
  if (explicit) return explicit[1];
  if (/(?:^|\n)\s*[-*]\s*中文\s*(?:$|\n)/.test(instructionsText)) return 'zh-CN';
  if (/(?:^|\n)\s*[-*]\s*English\.?\s*(?:$|\n)/i.test(instructionsText)) return 'en';
  return null;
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

module.exports = {
  WIKI_DIR_NAME,
  CLAIMS_DIR_NAME,
  PAGE_MANIFEST_FILE,
  LAST_UPDATE_FILE,
  INSTRUCTIONS_FILE,
  IGNORE_FILE,
  PRODUCER_ACTOR,
  SCHEMA_VERSION,
  CONTEXT_LINES,
  RESERVED_WIKI_BASENAMES,
  sha256Hex,
  normalizeLf,
  splitLines1Based,
  globToRegExp,
  compileIgnoreMatcher,
  normalizeFactualWikiPagePath,
  canonicalToRepoRel,
  parseRepoEvidenceUri,
  computeSpanVersion,
  parseSpanVersion,
  relocateSpanInLines,
  parseOkfFrontmatter,
  serializeOkfPage,
  stripCodeFromMarkdown,
  slugifyHeading,
  collectMarkdownAnchors,
  extractMarkdownLinks,
  detectLanguageFromInstructions,
  allocateClaimId,
  buildDirectoryIndexes,
};
