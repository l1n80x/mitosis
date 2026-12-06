#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_EXCLUDED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.next',
  'target',
  'vendor',
  '__pycache__',
  '.pytest_cache',
  '.ruff_cache',
  'ref',
  '.scratch',
  '.code-improver',
  '.skill-improver',
]);

const SKIPPED_EXTENSIONS = new Set([
  '.md',
  '.markdown',
  '.txt',
  '.rst',
  '.adoc',
  '.json',
  '.csv',
  '.html',
  '.svg',
  '.lock',
]);

const CONDITION_RE =
  /\b(?:if|when|once|until|unless|whenever|after|breach(?:es)?|exceeds?|outgrows?|measured|need appears|needed)\b|>=?|<=?/i;

const UPGRADE_CLAUSE_RE =
  /^(?:upgrade\s*:\s*|trigger\s*:\s*)?(?:use|switch|replace|move|migrate|split|extract|add|introduce|adopt|revisit|upgrade|drop|remove|build|implement|fall\s+back|shard|partition|cache|persist|serialize|full\s+\S+|per-\S+)\b/i;

const STANDALONE_TRIGGER_RE =
  /\b(?:only\s+if|if\s+measured|if\s+a\s+real\s+need\s+appears|when\s+[^\n.;]+?\b(?:breach(?:es)?|exceeds?|outgrows?)|until\s+\S+|unless\s+\S+|once\s+[^\n.;]+?\b(?:breach(?:es)?|exceeds?|outgrows?))\b/i;

function normalizePosix(filePath) {
  return filePath.split(path.sep).join('/');
}

function stripTrailingPunctuation(text) {
  return String(text || '').trim().replace(/[.;,\s]+$/, '').trim();
}

function splitTopLevelSemicolons(text) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(' || ch === '[') depth++;
    else if ((ch === ')' || ch === ']') && depth > 0) depth--;
    else if (ch === ';' && depth === 0) {
      const slice = text.slice(start, i).trim();
      if (slice) parts.push(slice);
      start = i + 1;
    }
  }
  const tail = text.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function scanLineWithState(line, startIndex, lexState, inlineMarkerRe = /^mitosis:/i) {
  const len = line.length;
  let inSingle = false;
  let inDouble = false;
  let firstNonSpace = -1;
  let prevNonSpaceChar = '';

  for (let k = 0; k < Math.min(startIndex, len); k++) {
    if (line[k] !== ' ' && line[k] !== '\t') {
      firstNonSpace = k;
      break;
    }
  }

  for (let i = startIndex; i < len; i++) {
    const ch = line[i];
    const next = i + 1 < len ? line[i + 1] : '';

    if (firstNonSpace === -1 && ch !== ' ' && ch !== '\t') {
      firstNonSpace = i;
    }

    if (lexState.inTemplate) {
      if (ch === '\\') {
        i++;
      } else if (ch === '`') {
        lexState.inTemplate = false;
        prevNonSpaceChar = '`';
      } else if (ch === '$' && next === '{') {
        lexState.templateBraces.push(0);
        lexState.inTemplate = false;
        prevNonSpaceChar = '{';
        i++;
      }
      continue;
    }

    if (inSingle) {
      if (ch === '\\') {
        i++;
      } else if (ch === "'") {
        inSingle = false;
        prevNonSpaceChar = "'";
      }
      continue;
    }

    if (inDouble) {
      if (ch === '\\') {
        i++;
      } else if (ch === '"') {
        inDouble = false;
        prevNonSpaceChar = '"';
      }
      continue;
    }

    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === '`') {
      lexState.inTemplate = true;
      continue;
    }

    if (lexState.templateBraces.length > 0) {
      if (ch === '{') {
        lexState.templateBraces[lexState.templateBraces.length - 1] += 1;
        prevNonSpaceChar = '{';
        continue;
      }
      if (ch === '}') {
        const depth = lexState.templateBraces[lexState.templateBraces.length - 1];
        if (depth === 0) {
          lexState.templateBraces.pop();
          lexState.inTemplate = true;
          continue;
        }
        lexState.templateBraces[lexState.templateBraces.length - 1] = depth - 1;
        prevNonSpaceChar = '}';
        continue;
      }
    }

    if (ch === '/' && next === '/') {
      return { index: i, prefix: '//' };
    }
    if (ch === '/' && next === '*') {
      const closeIdx = line.indexOf('*/', i + 2);
      if (closeIdx !== -1) {
        const interior = line.slice(i + 2, closeIdx).replace(/^\*+\s?/, '').trim();
        if (inlineMarkerRe.test(interior)) {
          return { index: i, prefix: '/*', closeEnd: closeIdx + 2 };
        }
        i = closeIdx + 1;
        prevNonSpaceChar = '/';
        continue;
      }
      return { index: i, prefix: '/*', closeEnd: -1 };
    }

    // Skip single-line regex literals `/.../` when preceded by an operator or start of line.
    if (
      ch === '/' &&
      next !== '/' &&
      next !== '*' &&
      next !== ' ' &&
      (prevNonSpaceChar === '' || '=(,:[!&|?{};+-*~^%<>'.includes(prevNonSpaceChar))
    ) {
      let j = i + 1;
      let inCharClass = false;
      let closed = false;
      while (j < len) {
        const rc = line[j];
        if (rc === '\\') {
          j += 2;
          continue;
        }
        if (rc === '[') {
          inCharClass = true;
        } else if (rc === ']') {
          inCharClass = false;
        } else if (rc === '/' && !inCharClass) {
          closed = true;
          j++;
          while (j < len && /[a-z]/i.test(line[j])) j++;
          break;
        }
        j++;
      }
      if (closed) {
        i = j - 1;
        prevNonSpaceChar = '/';
        continue;
      }
    }

    if (ch === '#' && (i === firstNonSpace || /\s/.test(line[i - 1]))) {
      return { index: i, prefix: '#' };
    }

    if (
      ch === '-' &&
      next === '-' &&
      (i === firstNonSpace || /\s/.test(line[i - 1])) &&
      line[i + 2] !== '-'
    ) {
      return { index: i, prefix: '--' };
    }

    if (ch !== ' ' && ch !== '\t') {
      prevNonSpaceChar = ch;
    }
  }

  return null;
}

/**
 * Find the start of a real code comment on a single line, ignoring comment
 * sequences that appear inside single quotes, double quotes, template literals,
 * or single-line regex literals.
 */
function findCommentStart(line, startIndex = 0, options = {}) {
  const inlineMarkerRe = new RegExp('^' + buildMarkerPattern(options.marker) + ':', 'i');
  const hit = scanLineWithState(line, startIndex, { inTemplate: false, templateBraces: [] }, inlineMarkerRe);
  if (!hit) return null;
  return { index: hit.index, prefix: hit.prefix };
}

function extractCommentBody(line, comment) {
  const raw = line.slice(comment.index);
  if (comment.prefix === '//') {
    return raw.replace(/^\/\/+\s?/, '');
  }
  if (comment.prefix === '#') {
    return raw.replace(/^#+\s?/, '');
  }
  if (comment.prefix === '--') {
    return raw.replace(/^--+\s?/, '');
  }
  if (comment.prefix === '/*') {
    return raw.replace(/^\/\*+\s?/, '').replace(/\*\/.*$/, '');
  }
  return raw;
}

/**
 * Parse a `mitosis:` ceiling comment into structured fields:
 * `{ summary, ceiling, upgrade, tag, tags, hasTrigger, hasCondition, raw }`.
 */
function normalizeMarkers(markerOption) {
  const rawList = Array.isArray(markerOption)
    ? markerOption
    : typeof markerOption === 'string' && markerOption.trim()
      ? [markerOption]
      : ['mitosis'];
  const out = [];
  for (const entry of rawList) {
    for (const part of String(entry).split(',')) {
      const cleaned = part.trim().replace(/:+$/, '');
      if (cleaned && !out.includes(cleaned)) out.push(cleaned);
    }
  }
  return out.length > 0 ? out : ['mitosis'];
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildMarkerPattern(markers) {
  return '(?:' + normalizeMarkers(markers).map(escapeRegExp).join('|') + ')';
}

function parseDebtComment(rawText, options = {}) {
  const markerGroup = buildMarkerPattern(options.marker);
  const markerPrefixRe = new RegExp('^' + markerGroup + ':\\s*', 'i');
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^(?:\/\/+|#+|--+|\/\*+)\s*/, '')
    .replace(/\*\/.*$/, '')
    .replace(markerPrefixRe, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) {
    return {
      raw: '',
      summary: 'unspecified simplification',
      ceiling: 'unspecified ceiling',
      upgrade: null,
      tag: 'no-trigger',
      tags: ['no-trigger'],
      hasTrigger: false,
      hasCondition: false,
    };
  }

  let summary = '';
  let ceiling = '';
  let upgrade = null;

  // 1. Check for explicit `upgrade:` or `trigger:` label.
  const explicitUpgradeMatch = cleaned.match(
    /^(.*?)(?:[;,.—-]\s*|\s+)\b(?:upgrade|trigger)\s*:\s*(.+)$/i
  );

  if (explicitUpgradeMatch) {
    const head = stripTrailingPunctuation(explicitUpgradeMatch[1]);
    upgrade = stripTrailingPunctuation(explicitUpgradeMatch[2]);
    const explicitCeilingMatch = head.match(
      /^(.*?)(?:[;,.—-]\s*|\s+)\bceiling\s*:\s*(.+)$/i
    );
    if (explicitCeilingMatch) {
      summary = stripTrailingPunctuation(explicitCeilingMatch[1]);
      ceiling = stripTrailingPunctuation(explicitCeilingMatch[2]);
    } else if (/^ceiling\s*:\s*/i.test(head)) {
      summary = stripTrailingPunctuation(head.replace(/^ceiling\s*:\s*/i, ''));
      ceiling = summary;
    } else {
      summary = head;
      ceiling = head;
    }
  } else {
    // 2. Check for explicit `ceiling:` without explicit `upgrade:`.
    const explicitCeilingOnly = cleaned.match(
      /^(.*?)(?:[;,.—-]\s*|\s+)\bceiling\s*:\s*(.+)$/i
    );
    if (explicitCeilingOnly) {
      summary = stripTrailingPunctuation(explicitCeilingOnly[1]);
      const rest = stripTrailingPunctuation(explicitCeilingOnly[2]);
      const semiSplit = splitTopLevelSemicolons(rest);
      if (semiSplit.length > 1 && (UPGRADE_CLAUSE_RE.test(semiSplit[1]) || CONDITION_RE.test(semiSplit[1]))) {
        ceiling = stripTrailingPunctuation(semiSplit[0]);
        upgrade = stripTrailingPunctuation(semiSplit.slice(1).join('; '));
      } else {
        ceiling = rest;
      }
    } else {
      // 3. Natural Mitosis comment: check semicolon, sentence, or em-dash boundaries.
      const sentences = cleaned
        .split(/(?<=[.!?])\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (sentences.length >= 2) {
        const lastSentence = sentences[sentences.length - 1];
        if (UPGRADE_CLAUSE_RE.test(lastSentence) || STANDALONE_TRIGGER_RE.test(lastSentence)) {
          summary = stripTrailingPunctuation(sentences[0]);
          ceiling = sentences.length > 2 ? stripTrailingPunctuation(sentences.slice(1, -1).join(' ')) : summary;
          upgrade = stripTrailingPunctuation(lastSentence);
        }
      }

      if (!upgrade) {
        const semiParts = splitTopLevelSemicolons(cleaned);
        if (semiParts.length >= 2) {
          const lastPart = semiParts[semiParts.length - 1];
          if (UPGRADE_CLAUSE_RE.test(lastPart) || STANDALONE_TRIGGER_RE.test(lastPart)) {
            summary = stripTrailingPunctuation(semiParts[0]);
            ceiling = semiParts.length > 2 ? stripTrailingPunctuation(semiParts.slice(1, -1).join('; ')) : summary;
            upgrade = stripTrailingPunctuation(lastPart);
          }
        }
      }

      if (!upgrade) {
        const dashParts = cleaned.split(/\s+—\s+|\s+--\s+/);
        if (dashParts.length >= 2) {
          const lastDash = dashParts[dashParts.length - 1];
          if (
            (UPGRADE_CLAUSE_RE.test(lastDash) && CONDITION_RE.test(lastDash)) ||
            STANDALONE_TRIGGER_RE.test(lastDash)
          ) {
            summary = stripTrailingPunctuation(dashParts[0]);
            ceiling = dashParts.length > 2 ? stripTrailingPunctuation(dashParts.slice(1, -1).join(' — ')) : summary;
            upgrade = stripTrailingPunctuation(lastDash);
          }
        }
      }

      if (!upgrade) {
        const commaMatch = cleaned.match(/^([^,;]+),\s*((?:use|switch|replace|move|migrate|revisit|upgrade)\b.+)$/i);
        if (commaMatch) {
          summary = stripTrailingPunctuation(commaMatch[1]);
          ceiling = summary;
          upgrade = stripTrailingPunctuation(commaMatch[2]);
        }
      }

      if (!summary) {
        summary = stripTrailingPunctuation(cleaned);
        ceiling = summary;
      }
    }
  }

  const hasTrigger = Boolean(upgrade && upgrade.length > 0);
  const hasCondition = Boolean(hasTrigger && CONDITION_RE.test(upgrade));

  let tag = 'ok';
  if (!hasTrigger) {
    tag = 'no-trigger';
  } else if (!hasCondition) {
    tag = 'no-condition';
  }

  return {
    raw: cleaned,
    summary: summary || ceiling || cleaned,
    ceiling: ceiling || summary || cleaned,
    upgrade: hasTrigger ? upgrade : null,
    tag,
    tags: tag === 'ok' ? [] : [tag],
    hasTrigger,
    hasCondition,
  };
}

function scanSourceText(content, relFile, options = {}) {
  const markerGroup = buildMarkerPattern(options.marker);
  const inlineMarkerRe = new RegExp('^' + markerGroup + ':', 'i');
  const lineMarkerRe = new RegExp('^\\s*' + markerGroup + ':\\s*(.*)$', 'i');
  const blockMarkerRe = new RegExp('^' + markerGroup + ':\\s*(.*)$', 'i');
  const contMarkerRe = new RegExp('^\\s*(?:' + markerGroup + '|mitosis|shortcut|ponytail|todo|fixme|hack|note|xxx):\\s*', 'i');
  const lines = content.split(/\r?\n/);
  const markers = [];
  const lexState = { inTemplate: false, templateBraces: [] };
  let startCol = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const col = startCol;
    startCol = 0;

    const comment = scanLineWithState(line, col, lexState, inlineMarkerRe);
    if (!comment) continue;

    const body = extractCommentBody(line, comment);
    const match = body.match(lineMarkerRe);
    if (!match) {
      if (comment.prefix === '/*' && comment.closeEnd === -1) {
        while (i + 1 < lines.length) {
          i++;
          const blockLine = lines[i];
          let closePos = blockLine.indexOf('*/');
          let closes = closePos !== -1;
          const cleaned = blockLine
            .replace(/\*\/.*$/, '')
            .replace(/^\s*\*?\s?/, '')
            .trim();
          const innerMatch = cleaned.match(blockMarkerRe);
          if (innerMatch) {
            const innerStartLine = i + 1;
            const innerParts = [];
            if (innerMatch[1].trim()) {
              innerParts.push(innerMatch[1].trim());
            }
            while (!closes && i + 1 < lines.length) {
              const peekLine = lines[i + 1];
              const peekClosePos = peekLine.indexOf('*/');
              const peekCloses = peekClosePos !== -1;
              const peekCleaned = peekLine
                .replace(/\*\/.*$/, '')
                .replace(/^\s*\*?\s?/, '')
                .trim();
              if (contMarkerRe.test(peekCleaned)) {
                break;
              }
              i++;
              closePos = peekClosePos;
              closes = peekCloses;
              if (!peekCleaned) {
                break;
              }
              innerParts.push(peekCleaned);
            }
            const joined = innerParts.join(' ').replace(/\s+/g, ' ').trim();
            const parsed = parseDebtComment(joined, options);
            markers.push({
              file: relFile,
              line: innerStartLine,
              ...parsed,
            });
          }
          if (closes) {
            if (closePos + 2 < lines[i].length) {
              startCol = closePos + 2;
              i--;
            }
            break;
          }
        }
      }
      continue;
    }

    const startLine = i + 1;
    const parts = [];
    if (match[1].trim()) {
      parts.push(match[1].trim());
    }

    const prefixBeforeComment = line.slice(0, comment.index);
    const isFullLineComment = prefixBeforeComment.trim() === '';
    let resumeCol = 0;

    if (comment.prefix === '/*' && comment.closeEnd === -1) {
      while (i + 1 < lines.length) {
        i++;
        const nextLine = lines[i];
        const closePos = nextLine.indexOf('*/');
        const closes = closePos !== -1;
        const cleanedNext = nextLine
          .replace(/\*\/.*$/, '')
          .replace(/^\s*\*?\s?/, '')
          .trim();
        if (cleanedNext) parts.push(cleanedNext);
        if (closes) {
          if (closePos + 2 < nextLine.length) {
            resumeCol = closePos + 2;
          }
          break;
        }
      }
    } else if (comment.prefix === '/*' && comment.closeEnd > 0 && comment.closeEnd < line.length) {
      resumeCol = comment.closeEnd;
    } else if (isFullLineComment && comment.prefix !== '/*') {
      const baseIndent = prefixBeforeComment;
      while (i + 1 < lines.length) {
        const nextLine = lines[i + 1];
        const probeState = {
          inTemplate: lexState.inTemplate,
          templateBraces: [...lexState.templateBraces],
        };
        const nextComment = scanLineWithState(nextLine, 0, probeState, inlineMarkerRe);
        if (!nextComment) break;
        if (nextComment.prefix !== comment.prefix) break;
        if (nextLine.slice(0, nextComment.index) !== baseIndent) break;

        const nextBody = extractCommentBody(nextLine, nextComment);
        if (!nextBody.trim()) break;
        if (contMarkerRe.test(nextBody)) break;

        lexState.inTemplate = probeState.inTemplate;
        lexState.templateBraces = probeState.templateBraces;
        parts.push(nextBody.trim());
        i++;
      }
    }

    const joined = parts.join(' ').replace(/\s+/g, ' ').trim();
    const parsed = parseDebtComment(joined, options);
    markers.push({
      file: relFile,
      line: startLine,
      ...parsed,
    });

    if (resumeCol > 0) {
      startCol = resumeCol;
      i--;
    }
  }

  return markers;
}

function isBinaryBuffer(buffer) {
  const checkLen = Math.min(buffer.length, 8192);
  for (let i = 0; i < checkLen; i++) {
    if (buffer[i] === 0) return true;
  }
  return false;
}

/**
 * Scan a repository or path for `mitosis:` ceiling comments.
 */
function scanDebt(target = 'repo', options = {}) {
  let resolvedOptions = options;
  let targetArg = target;
  if (typeof target === 'object' && target !== null) {
    resolvedOptions = target;
    targetArg = resolvedOptions.target || 'repo';
  }

  const rootDir = path.resolve(
    resolvedOptions.rootDir || resolvedOptions.root || process.cwd()
  );
  const markersList = normalizeMarkers(resolvedOptions.marker);
  const excludedDirs = new Set(DEFAULT_EXCLUDED_DIRS);
  const rawExclude = Array.isArray(resolvedOptions.exclude)
    ? resolvedOptions.exclude
    : typeof resolvedOptions.exclude === 'string'
      ? [resolvedOptions.exclude]
      : [];
  for (const entry of rawExclude) {
    for (const item of String(entry).split(',')) {
      if (item.trim()) excludedDirs.add(item.trim());
    }
  }

  const effectiveTarget =
    !targetArg || targetArg === 'repo' || targetArg === '.'
      ? rootDir
      : path.resolve(rootDir, targetArg);

  const unreadable = [];
  const filesToScan = [];

  function recordUnreadable(absPath, err) {
    const rel = normalizePosix(path.relative(rootDir, absPath) || path.basename(absPath));
    unreadable.push({
      path: rel,
      code: err && err.code ? err.code : 'ERROR',
      message: err && err.message ? err.message : String(err),
    });
  }

  function walk(currentPath) {
    let stat;
    try {
      stat = fs.statSync(currentPath);
    } catch (err) {
      recordUnreadable(currentPath, err);
      return;
    }

    if (stat.isFile()) {
      const ext = path.extname(currentPath).toLowerCase();
      if (SKIPPED_EXTENSIONS.has(ext)) return;
      filesToScan.push(currentPath);
      return;
    }

    if (!stat.isDirectory()) return;

    let entries;
    try {
      entries = fs.readdirSync(currentPath, { withFileTypes: true });
    } catch (err) {
      recordUnreadable(currentPath, err);
      return;
    }

    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    for (const entry of entries) {
      const fullPath = path.join(currentPath, entry.name);
      if (entry.isDirectory()) {
        if (excludedDirs.has(entry.name)) continue;
        walk(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (SKIPPED_EXTENSIONS.has(ext)) continue;
        filesToScan.push(fullPath);
      } else if (entry.isSymbolicLink()) {
        let linkStat;
        try {
          linkStat = fs.statSync(fullPath);
        } catch (err) {
          recordUnreadable(fullPath, err);
          continue;
        }
        if (linkStat.isFile()) {
          const ext = path.extname(entry.name).toLowerCase();
          if (!SKIPPED_EXTENSIONS.has(ext)) filesToScan.push(fullPath);
        }
      }
    }
  }

  walk(effectiveTarget);

  filesToScan.sort((a, b) => {
    const relA = normalizePosix(path.relative(rootDir, a) || path.basename(a));
    const relB = normalizePosix(path.relative(rootDir, b) || path.basename(b));
    return relA < relB ? -1 : relA > relB ? 1 : 0;
  });

  const markers = [];
  const groups = {};

  for (const filePath of filesToScan) {
    let buffer;
    try {
      buffer = fs.readFileSync(filePath);
    } catch (err) {
      recordUnreadable(filePath, err);
      continue;
    }

    if (isBinaryBuffer(buffer)) continue;

    const relFile = normalizePosix(
      path.relative(rootDir, filePath) || path.basename(filePath)
    );
    const fileMarkers = scanSourceText(buffer.toString('utf8'), relFile, { marker: markersList });
    if (fileMarkers.length > 0) {
      groups[relFile] = fileMarkers;
      markers.push(...fileMarkers);
    }
  }

  const totalMarkers = markers.length;
  const noTriggerCount = markers.filter((m) => m.tag === 'no-trigger').length;
  const noConditionCount = markers.filter((m) => m.tag === 'no-condition').length;

  return {
    root: rootDir,
    target: targetArg || 'repo',
    marker: markersList.join(','),
    markers,
    groups,
    unreadable,
    totalMarkers,
    noTriggerCount,
    noConditionCount,
  };
}

/**
 * Format the scan result into the deterministic Mitosis debt ledger text.
 */
function formatLedger(result) {
  const markers = Array.isArray(result && result.markers) ? result.markers : [];
  const unreadable = Array.isArray(result && result.unreadable) ? result.unreadable : [];
  const totalMarkers =
    typeof (result && result.totalMarkers) === 'number'
      ? result.totalMarkers
      : markers.length;
  const noTriggerCount =
    typeof (result && result.noTriggerCount) === 'number'
      ? result.noTriggerCount
      : markers.filter((m) => m.tag === 'no-trigger').length;

  if (totalMarkers === 0 && unreadable.length === 0) {
    const markerLabel = result && result.marker ? `${result.marker}:` : 'mitosis:';
    return `0 markers, 0 with no trigger. No ${markerLabel} debt. Clean ledger.`;
  }

  const grouped = new Map();
  for (const marker of markers) {
    if (!grouped.has(marker.file)) grouped.set(marker.file, []);
    grouped.get(marker.file).push(marker);
  }

  const sections = [];
  const sortedFiles = [...grouped.keys()].sort();

  for (const file of sortedFiles) {
    const fileRows = grouped.get(file).map((marker) => {
      const upgradeText = marker.upgrade ? marker.upgrade : 'none stated';
      const suffix =
        marker.tag === 'no-trigger'
          ? ' [no-trigger]'
          : marker.tag === 'no-condition'
            ? ' [no-condition]'
            : '';
      const ceilingClause =
        marker.ceiling && marker.ceiling.toLowerCase() !== String(marker.summary || '').toLowerCase()
          ? ` ceiling: ${marker.ceiling}.`
          : '';
      return `${marker.file}:${marker.line}, ${marker.summary}.${ceilingClause} upgrade: ${upgradeText}.${suffix}`;
    });
    sections.push(fileRows.join('\n'));
  }

  if (unreadable.length > 0) {
    const unreadableLines = [
      'Unscanned / unreadable scope:',
      ...unreadable.map((item) => `- ${item.path} (${item.code})`),
    ];
    sections.push(unreadableLines.join('\n'));
  }

  sections.push(`${totalMarkers} markers, ${noTriggerCount} with no trigger.`);
  return sections.join('\n\n');
}

class CliUsageError extends Error {}

function parseMarkerArg(rawValue) {
  const text = String(rawValue ?? '').trim();
  if (!text || text.startsWith('-')) {
    throw new CliUsageError(`Invalid --marker value: ${JSON.stringify(rawValue)}`);
  }
  const cleaned = text
    .split(',')
    .map((part) => part.trim().replace(/:+$/, ''))
    .filter(Boolean);
  if (cleaned.length === 0 || cleaned.some((part) => part.startsWith('-'))) {
    throw new CliUsageError(`Invalid --marker value: ${JSON.stringify(rawValue)}`);
  }
  return cleaned;
}

function parseCliArgs(argv) {
  let target = 'repo';
  let rootDir = process.cwd();
  let json = false;
  const exclude = [];
  const marker = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') {
      json = true;
    } else if (arg === '--root') {
      if (i + 1 >= argv.length || !argv[i + 1] || argv[i + 1].startsWith('-')) {
        throw new CliUsageError('--root requires a directory path');
      }
      rootDir = argv[++i];
    } else if (arg.startsWith('--root=')) {
      const val = arg.slice('--root='.length);
      if (!val) throw new CliUsageError('--root requires a directory path');
      rootDir = val;
    } else if (arg === '--exclude') {
      if (i + 1 >= argv.length || !argv[i + 1] || argv[i + 1].startsWith('-')) {
        throw new CliUsageError('--exclude requires a directory name');
      }
      exclude.push(argv[++i]);
    } else if (arg.startsWith('--exclude=')) {
      const val = arg.slice('--exclude='.length);
      if (!val) throw new CliUsageError('--exclude requires a directory name');
      exclude.push(val);
    } else if (arg === '--marker') {
      if (i + 1 >= argv.length) {
        throw new CliUsageError('--marker requires a prefix word');
      }
      marker.push(...parseMarkerArg(argv[++i]));
    } else if (arg.startsWith('--marker=')) {
      marker.push(...parseMarkerArg(arg.slice('--marker='.length)));
    } else if (arg.startsWith('-')) {
      throw new CliUsageError(`Unknown option: ${arg}`);
    } else {
      target = arg;
    }
  }

  return { target, rootDir, json, exclude, marker: marker.length > 0 ? marker : undefined };
}

if (require.main === module) {
  let parsedArgs;
  try {
    parsedArgs = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    if (err instanceof CliUsageError) {
      process.stderr.write(`Error: ${err.message}\n`);
      process.exit(2);
    }
    throw err;
  }
  const { target, rootDir, json, exclude, marker } = parsedArgs;
  const result = scanDebt(target, { rootDir, exclude, marker });
  if (json) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } else {
    process.stdout.write(formatLedger(result) + '\n');
  }
  if (result.unreadable.length > 0) {
    process.exitCode = 1;
  }
}

module.exports = {
  scanDebt,
  parseDebtComment,
  parseCeilingComment: parseDebtComment,
  findCommentStart,
  formatLedger,
};
