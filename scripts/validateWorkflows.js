#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 l1n80x
// Static compiler and contract validator for Claude Code dynamic workflow scripts.

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ALLOWED_META_KEYS = new Set(['name', 'description', 'whenToUse', 'phases']);
const ALLOWED_PHASE_KEYS = new Set(['title', 'detail', 'model']);
const ALLOWED_AGENT_OPTS = new Set([
  'label',
  'phase',
  'schema',
  'model',
  'effort',
  'isolation',
  'agentType',
  'disallowedTools',
  'bashCommandClamp',
]);
const AGENT_REF_RE = /^[a-z][a-z0-9-]*:[a-z][a-z0-9-]*$/;
const VALID_SCHEMA_TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);
const FORBIDDEN_PROTO_RE = /(?:\?\.\s*|\.\s*)(?:constructor|__proto__|prototype)\b|(?<![.\w$])__proto__\b/;

function hasForbiddenProtoAccess(codeSlice, litSlice) {
  if (FORBIDDEN_PROTO_RE.test(codeSlice)) return true;
  if (/\[\s*['"`](?:constructor|__proto__|prototype)['"`]\s*\]/.test(litSlice)) return true;
  return false;
}

function recordAgentTypeFromValue(prop, evaluatedConsts, agentTypes) {
  if (/^\s*\{/.test(prop.valueCode)) return;
  const lits = extractStringLiteralsFromExpr(prop.valueCode, prop.valueLit, prop.valueOffset);
  for (const lit of lits) {
    if (AGENT_REF_RE.test(lit.value)) agentTypes.add(lit.value);
  }
  const identRe = /(?<![.\w$])([A-Za-z_$][A-Za-z0-9_$]*)\b/g;
  let idMatch;
  while ((idMatch = identRe.exec(prop.valueCode)) !== null) {
    const bound = evaluatedConsts.get(idMatch[1]);
    if (bound && typeof bound.value === 'string' && AGENT_REF_RE.test(bound.value)) {
      agentTypes.add(bound.value);
    }
  }
}

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'typeof',
  'instanceof',
  'in',
  'of',
  'void',
  'delete',
  'throw',
  'case',
  'yield',
  'await',
  'new',
  'else',
  'do',
]);

const BANNED_CODE_PATTERNS = [
  { re: /(?<![.\w$])Date\s*\.\s*now\b/g, message: 'banned non-deterministic API Date.now' },
  { re: /(?<![.\w$])Math\s*\.\s*random\b/g, message: 'banned non-deterministic API Math.random' },
  { re: /(?<![.\w$])new\s+Date\b/g, message: 'banned non-deterministic API new Date' },
  { re: /(?<![.\w$])Date\s*\(/g, message: 'banned non-deterministic API Date(' },
  { re: /(?<![.\w$])performance\s*\.\s*now\b/g, message: 'banned non-deterministic API performance.now' },
  { re: /(?<![.\w$])crypto\s*\.\s*randomUUID\b/g, message: 'banned non-deterministic API crypto.randomUUID' },
  { re: /(?<![.\w$])Promise\s*\.\s*race\b/g, message: 'banned non-deterministic API Promise.race' },
  { re: /(?<![.\w$])require\s*\(/g, message: 'banned host API require(' },
  { re: /(?<![.\w$])process\b(?!\s*:)/g, message: 'banned host global process' },
  { re: /(?<![.\w$])__dirname\b(?!\s*:)/g, message: 'banned host global __dirname' },
  { re: /(?<![.\w$])__filename\b(?!\s*:)/g, message: 'banned host global __filename' },
  { re: /(?<![.\w$])setTimeout\b(?!\s*:)/g, message: 'banned timer API setTimeout' },
  { re: /(?<![.\w$])setInterval\b(?!\s*:)/g, message: 'banned timer API setInterval' },
  { re: /(?<![.\w$])setImmediate\b(?!\s*:)/g, message: 'banned timer API setImmediate' },
  { re: /(?<![.\w$])fetch\s*\(/g, message: 'banned network API fetch(' },
  { re: /(?<![.\w$])import\b(?!\s*:)/g, message: 'banned body import statement or expression' },
  { re: /(?<![.\w$])export\b(?!\s*:)/g, message: 'banned body export statement (only leading export const meta is allowed)' },
];

function isIdentStart(ch) {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$';
}

function isIdentPart(ch) {
  return isIdentStart(ch) || (ch >= '0' && ch <= '9');
}

function buildLineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') starts.push(i + 1);
  }
  return starts;
}

function offsetToLineCol(lineStarts, offset) {
  const clamped = Math.max(0, offset);
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineStarts[mid] <= clamped) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo + 1, col: clamped - lineStarts[lo] + 1 };
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  if (Object.prototype.toString.call(value) !== '[object Object]') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
}

/**
 * Single-pass multi-line character-level JS scanner producing two line/column-preserving views:
 * - codeOnly: BOM, leading #! shebang, comments, static string/template text, and regex bodies
 *   blanked to spaces while preserving newlines and `${...}` template interpolation code.
 * - codeWithLiterals: BOM, leading #! shebang, comments, and regex bodies blanked to spaces
 *   while preserving string/template literals and `${...}` expressions.
 */
function scanWorkflowSource(source) {
  const raw = String(source || '');
  const len = raw.length;
  const codeChars = new Array(len);
  const litChars = new Array(len);
  const lineStarts = buildLineStarts(raw);

  const setBoth = (idx, ch) => {
    codeChars[idx] = ch;
    litChars[idx] = ch;
  };
  const blankChar = (ch) => (ch === '\n' || ch === '\r' ? ch : ' ');

  let i = 0;
  let shebangEnd = 0;

  if (len > 0 && raw.charCodeAt(0) === 0xfeff) {
    setBoth(0, ' ');
    i = 1;
  }

  if (raw.startsWith('#!', i)) {
    while (i < len && raw[i] !== '\n') {
      setBoth(i, raw[i] === '\r' ? '\r' : ' ');
      i++;
    }
    shebangEnd = i;
  } else {
    shebangEnd = i;
  }

  let state = 'CODE';
  const templateBraceStack = [];
  let regexInClass = false;
  let prevSigType = 'START';
  let prevSigValue = '';

  const canStartRegex = () => {
    if (prevSigType === 'START' || prevSigType === 'PUNCT_REGEX') return true;
    if (prevSigType === 'IDENT' && REGEX_PRECEDING_KEYWORDS.has(prevSigValue)) return true;
    return false;
  };

  while (i < len) {
    const ch = raw[i];
    const next = i + 1 < len ? raw[i + 1] : '';

    if (state === 'LINE_COMMENT') {
      if (ch === '\n') {
        setBoth(i, '\n');
        state = 'CODE';
      } else {
        setBoth(i, ch === '\r' ? '\r' : ' ');
      }
      i++;
      continue;
    }

    if (state === 'BLOCK_COMMENT') {
      if (ch === '*' && next === '/') {
        setBoth(i, ' ');
        setBoth(i + 1, ' ');
        i += 2;
        state = 'CODE';
        continue;
      }
      setBoth(i, blankChar(ch));
      i++;
      continue;
    }

    if (state === 'SINGLE_STRING') {
      if (ch === '\\' && i + 1 < len) {
        codeChars[i] = blankChar(ch);
        codeChars[i + 1] = blankChar(next);
        litChars[i] = ch;
        litChars[i + 1] = next;
        i += 2;
        continue;
      }
      if (ch === "'") {
        setBoth(i, "'");
        state = 'CODE';
        prevSigType = 'LITERAL';
        prevSigValue = "'";
        i++;
        continue;
      }
      codeChars[i] = blankChar(ch);
      litChars[i] = ch;
      i++;
      continue;
    }

    if (state === 'DOUBLE_STRING') {
      if (ch === '\\' && i + 1 < len) {
        codeChars[i] = blankChar(ch);
        codeChars[i + 1] = blankChar(next);
        litChars[i] = ch;
        litChars[i + 1] = next;
        i += 2;
        continue;
      }
      if (ch === '"') {
        setBoth(i, '"');
        state = 'CODE';
        prevSigType = 'LITERAL';
        prevSigValue = '"';
        i++;
        continue;
      }
      codeChars[i] = blankChar(ch);
      litChars[i] = ch;
      i++;
      continue;
    }

    if (state === 'REGEX_LITERAL') {
      if (ch === '\\' && i + 1 < len) {
        setBoth(i, blankChar(ch));
        setBoth(i + 1, blankChar(next));
        i += 2;
        continue;
      }
      if (ch === '\n' || ch === '\r') {
        setBoth(i, ch);
        state = 'CODE';
        regexInClass = false;
        i++;
        continue;
      }
      if (ch === '[') {
        regexInClass = true;
        setBoth(i, ' ');
        i++;
        continue;
      }
      if (ch === ']' && regexInClass) {
        regexInClass = false;
        setBoth(i, ' ');
        i++;
        continue;
      }
      if (ch === '/' && !regexInClass) {
        setBoth(i, '/');
        i++;
        while (i < len && /[a-z]/i.test(raw[i])) {
          setBoth(i, raw[i]);
          i++;
        }
        state = 'CODE';
        prevSigType = 'LITERAL';
        prevSigValue = '/';
        continue;
      }
      setBoth(i, ' ');
      i++;
      continue;
    }

    if (state === 'TEMPLATE_LITERAL') {
      if (ch === '\\' && i + 1 < len) {
        codeChars[i] = blankChar(ch);
        codeChars[i + 1] = blankChar(next);
        litChars[i] = ch;
        litChars[i + 1] = next;
        i += 2;
        continue;
      }
      if (ch === '$' && next === '{') {
        setBoth(i, '$');
        setBoth(i + 1, '{');
        templateBraceStack.push(0);
        state = 'CODE';
        prevSigType = 'PUNCT_REGEX';
        prevSigValue = '${';
        i += 2;
        continue;
      }
      if (ch === '`') {
        setBoth(i, '`');
        state = 'CODE';
        prevSigType = 'LITERAL';
        prevSigValue = '`';
        i++;
        continue;
      }
      codeChars[i] = blankChar(ch);
      litChars[i] = ch;
      i++;
      continue;
    }

    // CODE state
    if (ch === '/' && next === '/') {
      setBoth(i, ' ');
      setBoth(i + 1, ' ');
      state = 'LINE_COMMENT';
      i += 2;
      continue;
    }

    if (ch === '/' && next === '*') {
      setBoth(i, ' ');
      setBoth(i + 1, ' ');
      state = 'BLOCK_COMMENT';
      i += 2;
      continue;
    }

    if (ch === "'") {
      setBoth(i, "'");
      state = 'SINGLE_STRING';
      i++;
      continue;
    }

    if (ch === '"') {
      setBoth(i, '"');
      state = 'DOUBLE_STRING';
      i++;
      continue;
    }

    if (ch === '`') {
      setBoth(i, '`');
      state = 'TEMPLATE_LITERAL';
      i++;
      continue;
    }

    if (ch === '/' && next !== '/' && next !== '*' && canStartRegex()) {
      setBoth(i, '/');
      state = 'REGEX_LITERAL';
      regexInClass = false;
      i++;
      continue;
    }

    if (ch === '{' && templateBraceStack.length > 0) {
      templateBraceStack[templateBraceStack.length - 1] += 1;
      setBoth(i, '{');
      prevSigType = 'PUNCT_REGEX';
      prevSigValue = '{';
      i++;
      continue;
    }

    if (ch === '}' && templateBraceStack.length > 0) {
      const depth = templateBraceStack[templateBraceStack.length - 1];
      if (depth === 0) {
        templateBraceStack.pop();
        setBoth(i, '}');
        state = 'TEMPLATE_LITERAL';
        i++;
        continue;
      }
      templateBraceStack[templateBraceStack.length - 1] = depth - 1;
      setBoth(i, '}');
      prevSigType = 'PUNCT_NO_REGEX';
      prevSigValue = '}';
      i++;
      continue;
    }

    if (isIdentStart(ch)) {
      const start = i;
      while (i < len && isIdentPart(raw[i])) {
        setBoth(i, raw[i]);
        i++;
      }
      const isProp = prevSigType === 'PUNCT_NO_REGEX' && (prevSigValue === '.' || prevSigValue === '#');
      prevSigType = isProp ? 'PROP_IDENT' : 'IDENT';
      prevSigValue = raw.slice(start, i);
      continue;
    }

    if (ch >= '0' && ch <= '9') {
      while (i < len && /[0-9a-zA-Z_.]/.test(raw[i])) {
        setBoth(i, raw[i]);
        i++;
      }
      prevSigType = 'NUMBER';
      prevSigValue = '0';
      continue;
    }

    setBoth(i, ch);
    if (!/\s/.test(ch)) {
      if ((ch === '+' && next === '+') || (ch === '-' && next === '-')) {
        setBoth(i + 1, next);
        prevSigType = 'PUNCT_NO_REGEX';
        prevSigValue = ch + next;
        i += 2;
        continue;
      }
      if (')]}'.includes(ch)) {
        prevSigType = 'PUNCT_NO_REGEX';
        prevSigValue = ch;
      } else if ('=(,:[!&|?{};+-*~^%<>'.includes(ch)) {
        prevSigType = 'PUNCT_REGEX';
        prevSigValue = ch;
      } else {
        prevSigType = 'PUNCT_NO_REGEX';
        prevSigValue = ch;
      }
    }
    i++;
  }

  return {
    raw,
    codeOnly: codeChars.join(''),
    codeWithLiterals: litChars.join(''),
    lineStarts,
    shebangEnd,
  };
}

function findBalancedClose(codeOnly, openIndex, openChar, closeChar) {
  let depth = 0;
  for (let i = openIndex; i < codeOnly.length; i++) {
    const ch = codeOnly[i];
    if (ch === openChar) depth++;
    else if (ch === closeChar) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitTopLevelArgs(codeSlice, litSlice) {
  const parts = [];
  let depthParen = 0;
  let depthBrace = 0;
  let depthBracket = 0;
  let start = 0;

  for (let i = 0; i < codeSlice.length; i++) {
    const ch = codeSlice[i];
    if (ch === '(') depthParen++;
    else if (ch === ')' && depthParen > 0) depthParen--;
    else if (ch === '{') depthBrace++;
    else if (ch === '}' && depthBrace > 0) depthBrace--;
    else if (ch === '[') depthBracket++;
    else if (ch === ']' && depthBracket > 0) depthBracket--;
    else if (ch === ',' && depthParen === 0 && depthBrace === 0 && depthBracket === 0) {
      parts.push({
        startOffset: start,
        endOffset: i,
        code: codeSlice.slice(start, i),
        lit: litSlice.slice(start, i),
      });
      start = i + 1;
    }
  }

  parts.push({
    startOffset: start,
    endOffset: codeSlice.length,
    code: codeSlice.slice(start),
    lit: litSlice.slice(start),
  });
  return parts;
}

function extractObjectProperties(codeOnly, codeWithLiterals, openBraceIdx, closeBraceIdx) {
  const innerCode = codeOnly.slice(openBraceIdx + 1, closeBraceIdx);
  const innerLit = codeWithLiterals.slice(openBraceIdx + 1, closeBraceIdx);
  const entries = splitTopLevelArgs(innerCode, innerLit);
  const props = [];

  for (const entry of entries) {
    const baseOffset = openBraceIdx + 1 + entry.startOffset;
    const trimmedMatch = entry.code.match(/^\s*/);
    const lead = trimmedMatch ? trimmedMatch[0].length : 0;
    const restCode = entry.code.slice(lead);
    const restLit = entry.lit.slice(lead);
    if (!restCode.trim()) continue;

    if (restCode.startsWith('...')) {
      props.push({
        kind: 'spread',
        key: '...',
        keyOffset: baseOffset + lead,
        valueOffset: baseOffset + lead + 3,
        valueCode: restCode.slice(3),
        valueLit: restLit.slice(3),
      });
      continue;
    }

    let colonIdx = -1;
    let depthP = 0;
    let depthB = 0;
    let depthK = 0;
    for (let i = 0; i < restCode.length; i++) {
      const ch = restCode[i];
      if (ch === '(') depthP++;
      else if (ch === ')' && depthP > 0) depthP--;
      else if (ch === '{') depthB++;
      else if (ch === '}' && depthB > 0) depthB--;
      else if (ch === '[') depthK++;
      else if (ch === ']' && depthK > 0) depthK--;
      else if (ch === ':' && depthP === 0 && depthB === 0 && depthK === 0) {
        colonIdx = i;
        break;
      }
    }

    if (colonIdx === -1) {
      const identMatch = restCode.match(/^([A-Za-z_$][A-Za-z0-9_$]*)\s*$/);
      if (identMatch) {
        props.push({
          kind: 'shorthand',
          key: identMatch[1],
          keyOffset: baseOffset + lead,
          valueOffset: baseOffset + lead,
          valueCode: identMatch[1],
          valueLit: identMatch[1],
        });
      }
      continue;
    }

    const rawKeyLit = restLit.slice(0, colonIdx).trim();
    let key = rawKeyLit;
    if (
      (rawKeyLit.startsWith("'") && rawKeyLit.endsWith("'")) ||
      (rawKeyLit.startsWith('"') && rawKeyLit.endsWith('"'))
    ) {
      key = rawKeyLit.slice(1, -1);
    }

    const valLeadMatch = restCode.slice(colonIdx + 1).match(/^\s*/);
    const valLead = valLeadMatch ? valLeadMatch[0].length : 0;
    const valStart = colonIdx + 1 + valLead;

    props.push({
      kind: 'property',
      key,
      keyOffset: baseOffset + lead,
      valueOffset: baseOffset + lead + valStart,
      valueCode: restCode.slice(valStart),
      valueLit: restLit.slice(valStart),
    });
  }

  return props;
}

function unescapeJsString(rawLiteral) {
  const quote = rawLiteral[0];
  const body = rawLiteral.slice(1, -1);
  if (quote === '`' && body.includes('${')) return null;
  let out = '';
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    i++;
    if (i >= body.length) break;
    const esc = body[i];
    if (esc === '\n' || esc === ' ' || esc === ' ') {
      // JS line continuation: backslash + line terminator produces empty string
      continue;
    } else if (esc === '\r') {
      if (body[i + 1] === '\n') i++;
      continue;
    } else if (esc === 'n') out += '\n';
    else if (esc === 'r') out += '\r';
    else if (esc === 't') out += '\t';
    else if (esc === 'b') out += '\b';
    else if (esc === 'f') out += '\f';
    else if (esc === 'v') out += '\v';
    else if (esc === '0' && !/[0-9]/.test(body[i + 1] || '')) out += '\0';
    else if (esc === '\\' || esc === "'" || esc === '"' || esc === '`') out += esc;
    else if (esc === 'x' && /^[0-9a-fA-F]{2}/.test(body.slice(i + 1, i + 3))) {
      out += String.fromCharCode(parseInt(body.slice(i + 1, i + 3), 16));
      i += 2;
    } else if (esc === 'u' && body[i + 1] === '{') {
      const close = body.indexOf('}', i + 2);
      if (close !== -1) {
        out += String.fromCodePoint(parseInt(body.slice(i + 2, close), 16));
        i = close;
      }
    } else if (esc === 'u' && /^[0-9a-fA-F]{4}/.test(body.slice(i + 1, i + 5))) {
      out += String.fromCharCode(parseInt(body.slice(i + 1, i + 5), 16));
      i += 4;
    } else {
      out += esc;
    }
  }
  return out;
}

function extractStringLiteralsFromExpr(codeExpr, litExpr, baseOffset) {
  const results = [];
  let i = 0;
  while (i < litExpr.length) {
    const ch = litExpr[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      if (codeExpr[i] !== ch) {
        i++;
        continue;
      }
      const quote = ch;
      let j = i + 1;
      let hasInterpolation = false;
      while (j < litExpr.length) {
        const c = litExpr[j];
        if (c === '\\') {
          j += 2;
          continue;
        }
        if (quote === '`' && c === '$' && litExpr[j + 1] === '{') {
          hasInterpolation = true;
          break;
        }
        if (c === quote && codeExpr[j] === quote) {
          j++;
          break;
        }
        j++;
      }
      if (!hasInterpolation && j <= litExpr.length && litExpr[j - 1] === quote) {
        const val = unescapeJsString(litExpr.slice(i, j));
        if (val !== null) {
          results.push({ value: val, offset: baseOffset + i });
        }
        i = j;
        continue;
      }
    }
    i++;
  }
  return results;
}

const IO_SAFE_ESCAPE_SUFFIX_RE =
  /^\s*\.(?:replace\s*\(\s*\/-->\/g\s*,\s*(['"`])--\\\\u003e\1\s*\)|replaceAll\s*\(\s*(['"`])-->\2\s*,\s*(['"`])--\\\\u003e\3\s*\))\s*$/;

function isSafeIoSerializationSlice(rawSlice, codeSlice) {
  const leadMatch = codeSlice.match(/^\s*JSON\.stringify\s*\(/);
  if (!leadMatch) return false;
  const openParen = codeSlice.indexOf('(', leadMatch[0].length - 1);
  if (openParen === -1) return false;
  const closeParen = findBalancedClose(codeSlice, openParen, '(', ')');
  if (closeParen === -1) return false;
  const innerArgsCode = codeSlice.slice(openParen + 1, closeParen);
  const topArgs = splitTopLevelArgs(innerArgsCode, innerArgsCode);
  // Reject 0-arg `JSON.stringify()` (returns undefined) and 3-arg `JSON.stringify(x, replacer, space)` (emits multi-line JSON).
  if (topArgs.length === 0 || topArgs.length > 2 || !topArgs[0].code.trim()) return false;
  const suffixRaw = rawSlice.slice(closeParen + 1);
  return IO_SAFE_ESCAPE_SUFFIX_RE.test(suffixRaw);
}

function normalizePreludeSource(snippet) {
  return String(snippet)
    .replace(/\r\n/g, '\n')
    .replace(/;[ \t]*(?=\n|\})/g, '')
    .replace(/\(\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\)\s*=>/g, '$1 =>')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

const CANONICAL_PRELUDE_SOURCES = Object.freeze({
  tokenizeCli: `function tokenizeCli(raw) {
  const tokens = []
  let current = ''
  let quote = null
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]
    if (quote) {
      if (ch === '\\\\' && i + 1 < raw.length && (raw[i + 1] === quote || raw[i + 1] === '\\\\')) {
        current += raw[i + 1]
        i += 1
      } else if (ch === quote) {
        quote = null
      } else {
        current += ch
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (/\\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current)
        current = ''
      }
    } else {
      current += ch
    }
  }
  if (current.length > 0) tokens.push(current)
  return tokens
}`,
  fnv1aHex: `function fnv1aHex(str) {
  let hash = 0x811c9dc5
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}`,
  pathSlug: `function pathSlug(input, fallback) {
  const raw = typeof input === 'string' ? input.trim() : ''
  if (!raw) return fallback
  const parts = raw.replace(/\\\\/g, '/').split('/').filter(p => p && p !== '.' && p !== '..')
  const tail = parts.length > 0 ? parts[parts.length - 1] : raw
  const cleanFull = raw.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
  const cleanTail = tail.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
  if (!cleanFull) return fallback
  if (raw.length > 40 || cleanFull.length > 40) {
    const prefix = (cleanTail || cleanFull).slice(0, 31).replace(/-+$/g, '') || fallback
    return \`\${prefix}-\${fnv1aHex(raw)}\`
  }
  return cleanFull
}`,
  sanitizeOutDir: `function sanitizeOutDir(customOutDir, defaultDir) {
  if (typeof customOutDir !== 'string') return defaultDir
  const raw = customOutDir.trim()
  if (!raw || raw.startsWith('/') || raw.startsWith('\\\\') || /^[A-Za-z]:/.test(raw)) return defaultDir
  const normalized = raw.replace(/\\\\/g, '/').replace(/\\/+$/g, '')
  if (!normalized) return defaultDir
  const segments = normalized.split('/')
  if (segments.some(seg => !seg || seg === '.' || seg === '..' || seg.toLowerCase() === '.git')) return defaultDir
  return normalized
}`,
  withMechanicalOp: `function withMechanicalOp(spec, fallbackPrompt) {
  return \`<!--mitosis-io:\${JSON.stringify(spec).replace(/-->/g, '--\\\\u003e')}-->\\n\${fallbackPrompt}\`
}`,
  withThreadHeader: `function withThreadHeader(threadKey, prompt) {
  if (
    typeof threadKey !== 'string' ||
    threadKey.length < 1 ||
    threadKey.length > 200 ||
    threadKey !== threadKey.trim() ||
    threadKey.includes('..') ||
    /[\\x00-\\x1f\\x7f-\\x9f<>\\\\\\u{2028}\\u{2029}]/u.test(threadKey)
  ) {
    throw new TypeError(\`Invalid mitosis thread header token: \${JSON.stringify(threadKey)}\`)
  }
  const body = prompt === undefined || prompt === null ? '' : String(prompt)
  const sep = body.startsWith('<!--mitosis-') ? '\\n\\n' : '\\n'
  return \`<!--mitosis-thread:\${threadKey}-->\${sep}\${body}\`
}`,
});

const CANONICAL_PRELUDE_HELPERS = Object.freeze(
  Object.fromEntries(
    Object.entries(CANONICAL_PRELUDE_SOURCES).map(([name, src]) => {
      const openParen = src.indexOf('(');
      const closeParen = src.indexOf(')', openParen + 1);
      const signature = src.slice(openParen + 1, closeParen).trim();
      return [
        name,
        Object.freeze({
          name,
          signature,
          source: src,
          normalized: normalizePreludeSource(src),
          requires: name === 'pathSlug' ? ['fnv1aHex'] : [],
        }),
      ];
    })
  )
);

const RETIRED_PRELUDE_ALIASES = Object.freeze({
  fnv1a8: 'fnv1aHex',
});

function findEnclosingLiteralQuote(codeOnly, markerIdx) {
  for (let p = markerIdx - 1; p >= 0; p--) {
    const ch = codeOnly[p];
    if (ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t') continue;
    if (ch === "'" || ch === '"' || ch === '`') return ch;
    // Inside a template literal after an earlier `${...}` expression, the nearest non-blank
    // delimiter in `codeOnly` is that interpolation's closing `}`.
    if (ch === '}') return '`';
    return null;
  }
  return null;
}

function hasOwnProtoDeep(root) {
  const stack = [root];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || typeof cur !== 'object') continue;
    if (Object.prototype.hasOwnProperty.call(cur, '__proto__')) return true;
    if (Array.isArray(cur)) {
      for (let i = 0; i < cur.length; i++) {
        if (cur[i] && typeof cur[i] === 'object') stack.push(cur[i]);
      }
    } else {
      for (const key of Object.keys(cur)) {
        if (cur[key] && typeof cur[key] === 'object') stack.push(cur[key]);
      }
    }
  }
  return false;
}

function validateMechanicalIoEscaping(scanned, bodyStart, addErr) {
  const { raw, codeOnly, codeWithLiterals } = scanned;
  const marker = '<!--mitosis-io:';
  let searchFrom = bodyStart;

  while (searchFrom < codeWithLiterals.length) {
    const idx = codeWithLiterals.indexOf(marker, searchFrom);
    if (idx === -1) break;
    const afterMarker = idx + marker.length;
    searchFrom = afterMarker;

    if (codeOnly[idx] !== ' ') {
      addErr(idx, '<!--mitosis-io:...--> marker must appear inside a string or template literal');
      continue;
    }

    // Form 1: Template literal interpolation `<!--mitosis-io:${...}-->`
    if (codeOnly[afterMarker] === '$' && codeOnly[afterMarker + 1] === '{') {
      const braceOpen = afterMarker + 1;
      const braceClose = findBalancedClose(codeOnly, braceOpen, '{', '}');
      if (braceClose === -1) {
        addErr(idx, "unclosed '${...}' interpolation inside <!--mitosis-io:...--> marker");
        searchFrom = afterMarker + 2;
        continue;
      }
      const exprRaw = raw.slice(braceOpen + 1, braceClose);
      const exprCode = codeOnly.slice(braceOpen + 1, braceClose);
      if (!isSafeIoSerializationSlice(exprRaw, exprCode)) {
        addErr(
          idx,
          "<!--mitosis-io:...--> interpolation must serialize with JSON.stringify(...) and escape '-->' as '--\\\\u003e'"
        );
      }
      if (
        !codeWithLiterals.startsWith('-->', braceClose + 1) ||
        codeOnly.slice(braceClose + 1, braceClose + 4) !== '   '
      ) {
        addErr(
          idx,
          "<!--mitosis-io:...--> template marker must close immediately with static '-->' after '${...}'"
        );
        searchFrom = braceClose + 1;
        continue;
      }
      searchFrom = braceClose + 4;
      continue;
    }

    // Form 2: String concatenation `'<!--mitosis-io:' + expr + '-->...'`
    const quoteCh = codeOnly[afterMarker];
    if (quoteCh === "'" || quoteCh === '"' || quoteCh === '`') {
      let k = afterMarker + 1;
      while (k < codeOnly.length && /\s/.test(codeOnly[k])) k++;
      if (codeOnly[k] !== '+') {
        addErr(
          idx,
          "unterminated <!--mitosis-io:...--> string literal (expected '+ JSON.stringify(...).replace(...) + \"-->\"')"
        );
        searchFrom = afterMarker + 1;
        continue;
      }

      let endIdx = k + 1;
      let pDepth = 0;
      let bDepth = 0;
      let kDepth = 0;
      let closeConcatStart = -1;
      let closeMarkerEnd = -1;
      while (endIdx < codeOnly.length) {
        const c = codeOnly[endIdx];
        if (c === '(') pDepth++;
        else if (c === ')') {
          if (pDepth === 0) break;
          pDepth--;
        } else if (c === '{') bDepth++;
        else if (c === '}') {
          if (bDepth === 0) break;
          bDepth--;
        } else if (c === '[') kDepth++;
        else if (c === ']') {
          if (kDepth === 0) break;
          kDepth--;
        } else if ((c === ';' || c === ',') && pDepth === 0 && bDepth === 0 && kDepth === 0) {
          break;
        }
        if (pDepth === 0 && bDepth === 0 && kDepth === 0 && c === '+') {
          let qIdx = endIdx + 1;
          while (qIdx < codeOnly.length && /\s/.test(codeOnly[qIdx])) qIdx++;
          const closeQuote = codeOnly[qIdx];
          if (
            (closeQuote === "'" || closeQuote === '"' || closeQuote === '`') &&
            codeWithLiterals.startsWith('-->', qIdx + 1) &&
            codeOnly.slice(qIdx + 1, qIdx + 4) === '   '
          ) {
            closeConcatStart = endIdx;
            closeMarkerEnd = qIdx + 4;
            break;
          }
        }
        endIdx++;
      }

      if (closeConcatStart === -1) {
        addErr(
          idx,
          "unterminated <!--mitosis-io:...--> string concatenation (missing closing '+ \"-->\"')"
        );
        searchFrom = endIdx;
        continue;
      }

      const concatRaw = raw.slice(k + 1, closeConcatStart);
      const concatCode = codeOnly.slice(k + 1, closeConcatStart);
      if (!isSafeIoSerializationSlice(concatRaw, concatCode)) {
        addErr(
          idx,
          "<!--mitosis-io:...--> string concatenation must serialize with JSON.stringify(...) and escape '-->' as '--\\\\u003e'"
        );
      }
      searchFrom = closeMarkerEnd;
      continue;
    }

    // Form 3: Static literal `<!--mitosis-io:{"op":...}-->` (single, double, or template quote)
    const enclosingQuote = findEnclosingLiteralQuote(codeOnly, idx);
    if (!enclosingQuote) {
      addErr(idx, 'unable to determine enclosing literal quote for <!--mitosis-io:...--> marker');
      continue;
    }

    let closeIdx = -1;
    let sawInterpolation = false;
    for (let p = afterMarker; p < codeWithLiterals.length; p++) {
      const rawCh = raw[p];
      const codeCh = codeOnly[p];
      if (rawCh === '\n' || rawCh === '\r') break;
      if (codeCh === '$' && codeOnly[p + 1] === '{') {
        sawInterpolation = true;
        break;
      }
      if (codeCh === "'" || codeCh === '"' || codeCh === '`') break;
      if (codeWithLiterals.startsWith('-->', p) && codeOnly.slice(p, p + 3) === '   ') {
        closeIdx = p;
        break;
      }
    }

    if (sawInterpolation) {
      addErr(
        idx,
        "<!--mitosis-io:...--> interpolation must serialize with JSON.stringify(...) and escape '-->' as '--\\\\u003e'"
      );
      continue;
    }
    if (closeIdx === -1) {
      addErr(idx, 'unterminated <!--mitosis-io:...--> marker header line');
      continue;
    }

    const staticSlice = raw.slice(afterMarker, closeIdx);
    const unescaped = unescapeJsString(`${enclosingQuote}${staticSlice}${enclosingQuote}`);
    if (unescaped === null || unescaped.includes('-->') || /[\r\n]/.test(unescaped)) {
      addErr(
        idx,
        "<!--mitosis-io:...--> static payload unescapes to contain raw '-->' or newline at runtime; escape '-->' as '--\\\\u003e'"
      );
      searchFrom = closeIdx + 3;
      continue;
    }

    try {
      const parsed = JSON.parse(unescaped);
      if (!isPlainObject(parsed) || hasOwnProtoDeep(parsed)) {
        addErr(idx, '<!--mitosis-io:...--> static payload must be a JSON object');
      }
    } catch {
      addErr(idx, '<!--mitosis-io:...--> static payload is not valid JSON');
    }
    searchFrom = closeIdx + 3;
  }
}

const STATIC_THREAD_FORBIDDEN_CHAR_RE = /[\x00-\x1f\x7f-\x9f<>\\\u{2028}\u{2029}]/u;

function isValidStaticThreadToken(token) {
  return (
    typeof token === 'string' &&
    token.length >= 1 &&
    token.length <= 200 &&
    token === token.trim() &&
    !token.includes('..') &&
    !STATIC_THREAD_FORBIDDEN_CHAR_RE.test(token)
  );
}

function countSubstring(haystack, needle) {
  let count = 0;
  let pos = 0;
  while (pos <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) break;
    count++;
    pos = idx + needle.length;
  }
  return count;
}

function forEachStaticLiteralChunk(scanned, startOffset, endOffset, visitor) {
  const { raw, codeOnly } = scanned;
  let i = startOffset;
  while (i < endOffset) {
    const ch = codeOnly[i];
    if (ch === "'" || ch === '"') {
      const closeIdx = codeOnly.indexOf(ch, i + 1);
      if (closeIdx === -1 || closeIdx >= endOffset) break;
      visitor(ch, raw.slice(i + 1, closeIdx), i);
      i = closeIdx + 1;
      continue;
    }
    if (ch === '`') {
      let cur = i + 1;
      while (cur < endOffset) {
        let p = cur;
        while (p < endOffset) {
          if (codeOnly[p] === '`') break;
          if (codeOnly[p] === '$' && codeOnly[p + 1] === '{') break;
          p++;
        }
        if (p >= endOffset) {
          i = endOffset;
          break;
        }
        visitor('`', raw.slice(cur, p), cur > i + 1 ? cur : i);
        if (codeOnly[p] === '`') {
          i = p + 1;
          break;
        }
        const braceClose = findBalancedClose(codeOnly, p + 1, '{', '}');
        if (braceClose === -1 || braceClose >= endOffset) {
          i = endOffset;
          break;
        }
        forEachStaticLiteralChunk(scanned, p + 2, braceClose, visitor);
        cur = braceClose + 1;
      }
      i = Math.max(i + 1, cur);
      continue;
    }
    i++;
  }
}

function validateEnvelopeHeaderMarkers(scanned, bodyStart, verifiedHelperSpans, addErr) {
  const { raw, codeOnly, codeWithLiterals } = scanned;
  const controlledPrefixes = [
    '<!--mitosis-preset:',
    '<!--mitosis-disallow:',
    '<!--mitosis-thread:',
    '<!--mitosis-io:',
  ];

  // 1. Reject escape-obfuscated `<!--mitosis-(preset|disallow|thread|io):` prefixes inside literals
  forEachStaticLiteralChunk(scanned, bodyStart, codeOnly.length, (quote, chunkRaw, offset) => {
    if (!chunkRaw.includes('\\')) return;
    const unescaped = unescapeJsString(`${quote}${chunkRaw}${quote}`);
    if (unescaped === null) return;
    for (const prefix of controlledPrefixes) {
      if (countSubstring(unescaped, prefix) > countSubstring(chunkRaw, prefix)) {
        addErr(
          offset,
          `obfuscated ${prefix}...--> control header prefix is forbidden in workflow scripts`
        );
      }
    }
  });

  // 2. Reject split/interpolated `'<!--mitosis-' + ...` or `` `<!--mitosis-${...}` `` control header construction
  const basePrefix = '<!--mitosis-';
  let baseFrom = bodyStart;
  while (baseFrom < codeWithLiterals.length) {
    const idx = codeWithLiterals.indexOf(basePrefix, baseFrom);
    if (idx === -1) break;
    const afterBase = idx + basePrefix.length;
    baseFrom = afterBase;
    if (codeOnly[idx] !== ' ') continue;
    if (codeOnly[afterBase] === '$' && codeOnly[afterBase + 1] === '{') {
      addErr(
        idx,
        'dynamic <!--mitosis-${...} control header prefix interpolation is forbidden in workflow scripts'
      );
      continue;
    }
    if (codeOnly[afterBase] === "'" || codeOnly[afterBase] === '"' || codeOnly[afterBase] === '`') {
      let k = afterBase + 1;
      while (k < codeOnly.length && /\s/.test(codeOnly[k])) k++;
      if (codeOnly[k] === '+') {
        addErr(
          idx,
          "concatenating onto '<!--mitosis-' control header prefix is forbidden in workflow scripts"
        );
      }
    }
  }

  // 3. Forbid host-exclusive `<!--mitosis-preset:` and `<!--mitosis-disallow:` control headers in workflows
  for (const hostMarker of ['<!--mitosis-preset:', '<!--mitosis-disallow:']) {
    let from = bodyStart;
    while (from < codeWithLiterals.length) {
      const idx = codeWithLiterals.indexOf(hostMarker, from);
      if (idx === -1) break;
      from = idx + hostMarker.length;
      addErr(
        idx,
        `${hostMarker}...--> control header is reserved for host compilers/routers and forbidden in workflow scripts`
      );
    }
  }

  // 4. Validate `<!--mitosis-thread:...-->` markers: must come from verified canonical `withThreadHeader`
  //    or be a closed single-line static literal whose unescaped token satisfies `isValidStaticThreadToken`.
  const verifiedThreadSpans = verifiedHelperSpans.get('withThreadHeader') || [];
  const isInsideVerifiedThreadHelper = (offset) =>
    verifiedThreadSpans.some(([start, end]) => offset >= start && offset <= end);

  const threadMarker = '<!--mitosis-thread:';
  let threadFrom = bodyStart;
  while (threadFrom < codeWithLiterals.length) {
    const idx = codeWithLiterals.indexOf(threadMarker, threadFrom);
    if (idx === -1) break;
    const afterMarker = idx + threadMarker.length;
    threadFrom = afterMarker;

    if (isInsideVerifiedThreadHelper(idx)) {
      continue;
    }

    if (codeOnly[idx] !== ' ') {
      addErr(idx, '<!--mitosis-thread:...--> marker must appear inside a string or template literal');
      continue;
    }

    if (codeOnly[afterMarker] === '$' && codeOnly[afterMarker + 1] === '{') {
      addErr(
        idx,
        "dynamic <!--mitosis-thread:...--> interpolation is forbidden; use canonical prelude helper 'function withThreadHeader(threadKey, prompt)'"
      );
      continue;
    }

    if (codeOnly[afterMarker] === "'" || codeOnly[afterMarker] === '"' || codeOnly[afterMarker] === '`') {
      addErr(
        idx,
        "dynamic or unterminated <!--mitosis-thread:...--> marker is forbidden; use canonical prelude helper 'function withThreadHeader(threadKey, prompt)'"
      );
      continue;
    }

    const enclosingQuote = findEnclosingLiteralQuote(codeOnly, idx);
    if (!enclosingQuote) {
      addErr(idx, 'unable to determine enclosing literal quote for <!--mitosis-thread:...--> marker');
      continue;
    }

    let closeIdx = -1;
    let sawInterpolation = false;
    for (let p = afterMarker; p < codeWithLiterals.length; p++) {
      const rawCh = raw[p];
      const codeCh = codeOnly[p];
      if (rawCh === '\n' || rawCh === '\r') break;
      if (codeCh === '$' && codeOnly[p + 1] === '{') {
        sawInterpolation = true;
        break;
      }
      if (codeCh === "'" || codeCh === '"' || codeCh === '`') break;
      if (codeWithLiterals.startsWith('-->', p) && codeOnly.slice(p, p + 3) === '   ') {
        closeIdx = p;
        break;
      }
    }

    if (sawInterpolation) {
      addErr(
        idx,
        "dynamic <!--mitosis-thread:...--> interpolation is forbidden; use canonical prelude helper 'function withThreadHeader(threadKey, prompt)'"
      );
      continue;
    }

    if (closeIdx === -1) {
      addErr(idx, 'unterminated <!--mitosis-thread:...--> marker header line');
      continue;
    }

    const staticSlice = raw.slice(afterMarker, closeIdx);
    const unescaped = unescapeJsString(`${enclosingQuote}${staticSlice}${enclosingQuote}`);
    if (unescaped === null || !isValidStaticThreadToken(unescaped)) {
      addErr(
        idx,
        'invalid <!--mitosis-thread:...--> static token (must be 1..200 trimmed chars without "..", control/newline chars, "<", ">", or "\\\\")'
      );
      threadFrom = closeIdx + 3;
      continue;
    }

    const afterClose = closeIdx + 3;
    let tailEnd = afterClose;
    while (tailEnd < codeWithLiterals.length) {
      const rawCh = raw[tailEnd];
      const codeCh = codeOnly[tailEnd];
      if (rawCh === '\n' || rawCh === '\r') break;
      if (codeCh === '$' && codeOnly[tailEnd + 1] === '{') break;
      if (codeCh === "'" || codeCh === '"' || codeCh === '`') break;
      tailEnd++;
    }
    const hasRawNewlineAfterClose =
      raw[afterClose] === '\n' || (raw[afterClose] === '\r' && raw[afterClose + 1] === '\n');
    if (tailEnd > afterClose) {
      const tailRaw = raw.slice(afterClose, tailEnd);
      const tailUnescaped = unescapeJsString(`${enclosingQuote}${tailRaw}${enclosingQuote}`);
      if (
        tailUnescaped === null ||
        (!tailUnescaped.startsWith('\n') && !tailUnescaped.startsWith('\r\n'))
      ) {
        addErr(
          idx,
          '<!--mitosis-thread:...--> header must be followed immediately by a newline (no trailing text on header line)'
        );
      }
    } else if (!hasRawNewlineAfterClose) {
      const nextCodeCh = codeOnly[afterClose];
      if (nextCodeCh === '$' && codeOnly[afterClose + 1] === '{') {
        addErr(
          idx,
          '<!--mitosis-thread:...--> header must be followed immediately by a newline before any template interpolation'
        );
      } else if (nextCodeCh === "'" || nextCodeCh === '"' || nextCodeCh === '`') {
        let k = afterClose + 1;
        while (k < codeOnly.length && /\s/.test(codeOnly[k])) k++;
        if (codeOnly[k] === '+') {
          addErr(
            idx,
            '<!--mitosis-thread:...--> header literal must include a trailing newline before string concatenation'
          );
        }
      }
    }
    threadFrom = afterClose;
  }
}

function validateCanonicalPreludeHelpers(scanned, bodyStart, addErr) {
  const { raw, codeOnly } = scanned;
  const seenCanonicalHelpers = new Set();
  const verifiedHelperSpans = new Map();
  const pendingRequires = [];

  let depthBrace = 0;
  let depthParen = 0;
  let depthBracket = 0;
  let scanPos = bodyStart;

  const advanceDepth = (targetIdx) => {
    while (scanPos < targetIdx) {
      const c = codeOnly[scanPos];
      if (c === '{') depthBrace++;
      else if (c === '}' && depthBrace > 0) depthBrace--;
      else if (c === '(') depthParen++;
      else if (c === ')' && depthParen > 0) depthParen--;
      else if (c === '[') depthBracket++;
      else if (c === ']' && depthBracket > 0) depthBracket--;
      scanPos++;
    }
  };

  const declRe =
    /(?<![.\w$])(?:(?:(async)\s+)?(function)\s*(\*)?\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\(|(const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:=|;)|class\s+([A-Za-z_$][A-Za-z0-9_$]*)\b)/g;
  declRe.lastIndex = bodyStart;
  let m;
  while ((m = declRe.exec(codeOnly)) !== null) {
    advanceDepth(m.index);
    if (depthBrace !== 0 || depthParen !== 0 || depthBracket !== 0) continue;

    const hasAsync = Boolean(m[1]);
    const isFnKeyword = Boolean(m[2]);
    const hasGeneratorStar = Boolean(m[3]);
    const isPlainSyncFnDecl = isFnKeyword && !hasAsync && !hasGeneratorStar;
    const name = isFnKeyword ? m[4] : m[6] || m[7];

    if (Object.prototype.hasOwnProperty.call(RETIRED_PRELUDE_ALIASES, name)) {
      const replacement = RETIRED_PRELUDE_ALIASES[name];
      const spec = CANONICAL_PRELUDE_HELPERS[replacement];
      addErr(
        m.index,
        `prelude helper '${name}' is retired; use canonical 'function ${replacement}(${spec.signature})'`
      );
      continue;
    }

    if (!Object.prototype.hasOwnProperty.call(CANONICAL_PRELUDE_HELPERS, name)) {
      continue;
    }

    const spec = CANONICAL_PRELUDE_HELPERS[name];
    seenCanonicalHelpers.add(name);
    for (const dep of spec.requires) {
      pendingRequires.push({ offset: m.index, name, dep });
    }

    if (!isPlainSyncFnDecl) {
      addErr(
        m.index,
        `prelude helper '${name}' has non-canonical declaration or signature; expected canonical 'function ${name}(${spec.signature})'`
      );
      continue;
    }

    const openParen = codeOnly.indexOf('(', m.index);
    const closeParen = openParen !== -1 ? findBalancedClose(codeOnly, openParen, '(', ')') : -1;
    if (closeParen === -1) continue;

    const actualSig = raw
      .slice(openParen + 1, closeParen)
      .replace(/\s+/g, ' ')
      .trim();
    if (actualSig !== spec.signature) {
      addErr(
        m.index,
        `prelude helper '${name}' has divergent signature '(${actualSig})'; expected canonical 'function ${name}(${spec.signature})'`
      );
      continue;
    }

    let bodyOpen = closeParen + 1;
    while (bodyOpen < codeOnly.length && /\s/.test(codeOnly[bodyOpen])) bodyOpen++;
    if (codeOnly[bodyOpen] !== '{') continue;
    const bodyClose = findBalancedClose(codeOnly, bodyOpen, '{', '}');
    if (bodyClose === -1) continue;

    const fnSnippet = raw.slice(m.index, bodyClose + 1);
    if (normalizePreludeSource(fnSnippet) !== spec.normalized) {
      addErr(
        m.index,
        `prelude helper '${name}' diverges from canonical prelude implementation`
      );
      continue;
    }
    if (!verifiedHelperSpans.has(name)) verifiedHelperSpans.set(name, []);
    verifiedHelperSpans.get(name).push([m.index, bodyClose + 1]);
  }

  for (const req of pendingRequires) {
    if (!seenCanonicalHelpers.has(req.dep)) {
      addErr(
        req.offset,
        `prelude helper '${req.name}' requires canonical 'function ${req.dep}(${CANONICAL_PRELUDE_HELPERS[req.dep].signature})' in the same workflow`
      );
    }
  }

  return { verifiedHelperSpans };
}

function parseWorkflowMeta(source, options = {}) {
  const scanned = options._scanned || scanWorkflowSource(source);
  const { raw, codeOnly, lineStarts } = scanned;
  const errors = [];
  const addErr = (offset, message) => {
    const pos = offsetToLineCol(lineStarts, offset);
    errors.push({ line: pos.line, col: pos.col, message });
  };

  let firstTokenIdx = 0;
  while (firstTokenIdx < codeOnly.length && /\s/.test(codeOnly[firstTokenIdx])) {
    firstTokenIdx++;
  }

  const headerSlice = codeOnly.slice(firstTokenIdx);
  const headerMatch = headerSlice.match(/^export\s+const\s+meta\s*=\s*\{/);
  if (!headerMatch) {
    addErr(firstTokenIdx, "workflow must begin with top-level 'export const meta = { ... }'");
    return { ok: false, meta: null, errors, exportOffset: -1, metaEndOffset: -1 };
  }

  const exportOffset = firstTokenIdx;
  const openBraceIdx = firstTokenIdx + headerMatch[0].length - 1;
  const closeBraceIdx = findBalancedClose(codeOnly, openBraceIdx, '{', '}');
  if (closeBraceIdx === -1) {
    addErr(openBraceIdx, "unterminated 'export const meta = {' object literal");
    return { ok: false, meta: null, errors, exportOffset, metaEndOffset: -1 };
  }

  const metaCode = codeOnly.slice(openBraceIdx, closeBraceIdx + 1);
  const metaLit = scanned.codeWithLiterals.slice(openBraceIdx, closeBraceIdx + 1);
  const metaRaw = raw.slice(openBraceIdx, closeBraceIdx + 1);

  const purityChecks = [
    { re: /\$\{/, message: 'meta must be a pure literal (template interpolation ${...} is forbidden)' },
    { re: /\.\.\./, message: 'meta must be a pure literal (spread ... is forbidden)' },
    { re: /=>/, message: 'meta must be a pure literal (arrow functions are forbidden)' },
    { re: /(?<![.\w$])function\b/, message: 'meta must be a pure literal (function expressions are forbidden)' },
    { re: /(?<![.\w$])new\s+/, message: 'meta must be a pure literal (new expressions are forbidden)' },
    { re: /\(/, message: 'meta must be a pure literal (calls or parenthesized expressions are forbidden)' },
  ];

  for (const rule of purityChecks) {
    const m = rule.re.exec(metaCode);
    if (m) {
      addErr(openBraceIdx + m.index, rule.message);
    }
  }
  if (!isPureInitializer(metaCode, new Set())) {
    addErr(openBraceIdx, 'meta must be a pure literal initializer');
  }
  if (hasForbiddenProtoAccess(metaCode, metaLit)) {
    addErr(openBraceIdx, 'meta must be a pure literal (constructor/__proto__/prototype access is forbidden)');
  }

  let metaEndOffset = closeBraceIdx + 1;
  while (metaEndOffset < codeOnly.length && (codeOnly[metaEndOffset] === ' ' || codeOnly[metaEndOffset] === '\t')) {
    metaEndOffset++;
  }
  if (codeOnly[metaEndOffset] === ';') {
    metaEndOffset++;
  }

  if (errors.length > 0) {
    return { ok: false, meta: null, errors, exportOffset, metaEndOffset };
  }

  let metaValue;
  try {
    metaValue = vm.runInNewContext(
      '(' + metaRaw + ')',
      Object.freeze(Object.create(null)),
      { timeout: 500 }
    );
  } catch (err) {
    addErr(openBraceIdx, `failed to evaluate pure meta literal: ${err && err.message ? err.message : String(err)}`);
    return { ok: false, meta: null, errors, exportOffset, metaEndOffset };
  }

  if (!isPlainObject(metaValue)) {
    addErr(openBraceIdx, 'meta must evaluate to a plain object');
    return { ok: false, meta: null, errors, exportOffset, metaEndOffset };
  }

  for (const key of Object.keys(metaValue)) {
    if (!ALLOWED_META_KEYS.has(key)) {
      addErr(openBraceIdx, `unknown meta field '${key}'`);
    }
  }

  if (typeof metaValue.name !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(metaValue.name)) {
    addErr(openBraceIdx, 'meta.name must match /^[a-z][a-z0-9-]{0,63}$/');
  } else if (options.filename) {
    const stem = path.basename(options.filename, path.extname(options.filename));
    if (stem && metaValue.name !== stem) {
      addErr(openBraceIdx, `meta.name '${metaValue.name}' must match file stem '${stem}'`);
    }
  }

  if (typeof metaValue.description !== 'string' || !metaValue.description.trim()) {
    addErr(openBraceIdx, 'meta.description must be a non-empty string');
  }

  if (typeof metaValue.whenToUse !== 'string' || !metaValue.whenToUse.trim()) {
    addErr(openBraceIdx, 'meta.whenToUse must be a non-empty string');
  }

  if (!Array.isArray(metaValue.phases) || metaValue.phases.length === 0) {
    addErr(openBraceIdx, 'meta.phases must be a non-empty array');
  } else {
    const seenTitles = new Set();
    for (let idx = 0; idx < metaValue.phases.length; idx++) {
      const p = metaValue.phases[idx];
      if (!isPlainObject(p)) {
        addErr(openBraceIdx, `meta.phases[${idx}] must be a plain object`);
        continue;
      }
      for (const pKey of Object.keys(p)) {
        if (!ALLOWED_PHASE_KEYS.has(pKey)) {
          addErr(openBraceIdx, `meta.phases[${idx}] has unsupported key '${pKey}'`);
        }
      }
      if (typeof p.title !== 'string' || !p.title.trim()) {
        addErr(openBraceIdx, `meta.phases[${idx}].title must be a non-empty string`);
      } else if (seenTitles.has(p.title)) {
        addErr(openBraceIdx, `duplicate phase title '${p.title}' in meta.phases`);
      } else {
        seenTitles.add(p.title);
      }
      if (typeof p.detail !== 'string' || !p.detail.trim()) {
        addErr(openBraceIdx, `meta.phases[${idx}].detail must be a non-empty string`);
      }
      if (p.model !== undefined && (typeof p.model !== 'string' || !p.model.trim())) {
        addErr(openBraceIdx, `meta.phases[${idx}].model must be a non-empty string when provided`);
      }
    }
  }

  return {
    ok: errors.length === 0,
    meta: metaValue,
    errors,
    exportOffset,
    metaEndOffset,
  };
}

function parseVmSyntaxError(err, filename, lineStarts) {
  const stack = String((err && err.stack) || '');
  const lines = stack.split('\n');
  let line = 1;
  let col = 1;

  if (lines.length > 0) {
    const first = lines[0];
    const lineMatch = first.match(/:(\d+)\s*$/);
    if (lineMatch) {
      const parsedLine = parseInt(lineMatch[1], 10);
      const totalLines = lineStarts.length;
      line = Math.max(1, Math.min(parsedLine, totalLines));
    }
  }

  for (let i = 1; i < Math.min(lines.length, 5); i++) {
    if (/^\s*\^+\s*$/.test(lines[i])) {
      col = lines[i].indexOf('^') + 1;
      break;
    }
  }

  const msg = err && err.message ? `${err.name || 'SyntaxError'}: ${err.message}` : String(err);
  return { line, col, message: msg };
}

const ALLOWED_SCHEMA_KEYWORDS = new Set([
  'type',
  'oneOf',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'enum',
  'const',
  'description',
  'title',
  'default',
  'examples',
]);

function validateSchemaNode(node, pathLabel, offset, lineStarts, addErr, seen) {
  if (!isPlainObject(node)) {
    addErr(offset, `${pathLabel} must be a plain schema object`);
    return;
  }
  if (seen.has(node)) return;
  seen.add(node);

  for (const key of Object.keys(node)) {
    if (!ALLOWED_SCHEMA_KEYWORDS.has(key)) {
      addErr(
        offset,
        `${pathLabel}.${key} is outside the portable Claude Code + DSH workflow-ptc JSON Schema subset (${[...ALLOWED_SCHEMA_KEYWORDS].join(', ')})`
      );
    }
  }

  if (node.type !== undefined) {
    if (Array.isArray(node.type)) {
      addErr(
        offset,
        `${pathLabel}.type must be a single type string; use oneOf: [{ type: '...' }, { type: 'null' }] instead of a type array`
      );
    } else if (typeof node.type !== 'string' || !VALID_SCHEMA_TYPES.has(node.type)) {
      addErr(offset, `${pathLabel}.type must be one of ${[...VALID_SCHEMA_TYPES].join(', ')}`);
    }
  }

  if (node.type !== undefined && node.oneOf !== undefined) {
    addErr(offset, `${pathLabel} cannot combine type and oneOf on the same schema node`);
  }

  if (node.required !== undefined) {
    if (!Array.isArray(node.required)) {
      addErr(offset, `${pathLabel}.required must be an array`);
    } else {
      if (node.type !== 'object') {
        addErr(offset, `${pathLabel} defines required keys but type is not 'object'`);
      }
      if (!isPlainObject(node.properties)) {
        addErr(offset, `${pathLabel} defines required keys without plain-object properties`);
      } else {
        const seenReq = new Set();
        for (const reqKey of node.required) {
          if (typeof reqKey !== 'string' || !reqKey) {
            addErr(offset, `${pathLabel}.required entries must be non-empty strings`);
            continue;
          }
          if (seenReq.has(reqKey)) {
            addErr(offset, `${pathLabel}.required contains duplicate key '${reqKey}'`);
          }
          seenReq.add(reqKey);
          if (!Object.prototype.hasOwnProperty.call(node.properties, reqKey)) {
            addErr(offset, `${pathLabel}.required key '${reqKey}' is missing from properties`);
          }
        }
      }
    }
  }

  if (node.enum !== undefined) {
    if (!Array.isArray(node.enum) || node.enum.length === 0) {
      addErr(offset, `${pathLabel}.enum must be a non-empty array`);
    }
    if (node.type === undefined && node.oneOf === undefined) {
      addErr(offset, `${pathLabel}.enum requires an explicit type (e.g. type: 'string') or oneOf`);
    }
  }

  if (node.const !== undefined && node.type === undefined && node.oneOf === undefined) {
    addErr(offset, `${pathLabel}.const requires an explicit type or oneOf`);
  }

  if (node.additionalProperties !== undefined && typeof node.additionalProperties !== 'boolean') {
    addErr(offset, `${pathLabel}.additionalProperties must be a boolean in the portable workflow schema subset`);
  }

  if (node.properties !== undefined) {
    if (!isPlainObject(node.properties)) {
      addErr(offset, `${pathLabel}.properties must be a plain object`);
    } else {
      for (const [propKey, propSchema] of Object.entries(node.properties)) {
        validateSchemaNode(propSchema, `${pathLabel}.properties.${propKey}`, offset, lineStarts, addErr, seen);
      }
    }
  }

  if (node.items !== undefined) {
    if (Array.isArray(node.items)) {
      addErr(offset, `${pathLabel}.items must be a single schema object (tuple arrays are unsupported in DSH workflow-ptc)`);
    } else {
      validateSchemaNode(node.items, `${pathLabel}.items`, offset, lineStarts, addErr, seen);
    }
  }

  if (node.oneOf !== undefined) {
    if (!Array.isArray(node.oneOf) || node.oneOf.length === 0) {
      addErr(offset, `${pathLabel}.oneOf must be a non-empty array`);
    } else {
      node.oneOf.forEach((sub, idx) => {
        validateSchemaNode(sub, `${pathLabel}.oneOf[${idx}]`, offset, lineStarts, addErr, seen);
      });
    }
  }
}

function findTopLevelConstDeclarations(scanned, startOffset) {
  const { raw, codeOnly } = scanned;
  const decls = [];
  let depthParen = 0;
  let depthBrace = 0;
  let depthBracket = 0;
  let i = Math.max(0, startOffset);

  while (i < codeOnly.length) {
    const ch = codeOnly[i];
    if (ch === '(') {
      depthParen++;
      i++;
      continue;
    }
    if (ch === ')' && depthParen > 0) {
      depthParen--;
      i++;
      continue;
    }
    if (ch === '{') {
      depthBrace++;
      i++;
      continue;
    }
    if (ch === '}' && depthBrace > 0) {
      depthBrace--;
      i++;
      continue;
    }
    if (ch === '[') {
      depthBracket++;
      i++;
      continue;
    }
    if (ch === ']' && depthBracket > 0) {
      depthBracket--;
      i++;
      continue;
    }

    if (depthParen === 0 && depthBrace === 0 && depthBracket === 0) {
      const slice = codeOnly.slice(i);
      const constMatch = slice.match(/^const\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*/);
      if (constMatch && (i === 0 || !isIdentPart(codeOnly[i - 1]))) {
        const ident = constMatch[1];
        const constOffset = i;
        const initStart = i + constMatch[0].length;
        let j = initStart;
        let p = 0;
        let b = 0;
        let k = 0;
        while (j < codeOnly.length) {
          const c = codeOnly[j];
          if (c === '(') p++;
          else if (c === ')' && p > 0) p--;
          else if (c === '{') b++;
          else if (c === '}' && b > 0) b--;
          else if (c === '[') k++;
          else if (c === ']' && k > 0) k--;
          else if (p === 0 && b === 0 && k === 0) {
            if (c === ';') break;
            if (c === '\n') {
              const prevTrim = codeOnly.slice(initStart, j).trimEnd();
              const nextTrimMatch = codeOnly.slice(j + 1).match(/^\s*(\S)/);
              const nextCh = nextTrimMatch ? nextTrimMatch[1] : '';
              const prevEnd = prevTrim ? prevTrim[prevTrim.length - 1] : '';
              const continuesPrev = prevEnd && '=+-*/%&|^!?:,.('.includes(prevEnd);
              const continuesNext = nextCh && '+-*/%&|^?:.,['.includes(nextCh);
              if (prevTrim && !continuesPrev && !continuesNext) {
                break;
              }
            }
          }
          j++;
        }
        decls.push({
          name: ident,
          offset: constOffset,
          initOffset: initStart,
          endOffset: j,
          initCode: codeOnly.slice(initStart, j).trim(),
          initLit: scanned.codeWithLiterals.slice(initStart, j).trim(),
          initRaw: raw.slice(initStart, j).trim(),
        });
        i = j + 1;
        continue;
      }
    }
    i++;
  }

  return decls;
}

function isPureInitializer(initCode, evaluatedNames) {
  if (!initCode) return false;
  if (/=>/.test(initCode)) return false;
  if (FORBIDDEN_PROTO_RE.test(initCode)) return false;
  if (
    /(?<![.\w$])(?:async\b|await\b|function\s*[\w$(*]|agent\s*\(|parallel\s*\(|pipeline\s*\(|phase\s*\(|log\s*\(|workflow\s*\(|args\b(?!\s*:)|budget\b(?!\s*:))/.test(
      initCode
    )
  ) {
    return false;
  }
  const identRe = /(?<![.\w$])([A-Za-z_$][A-Za-z0-9_$]*)\b(?!\s*:)/g;
  const allowedBuiltins = new Set([
    'true',
    'false',
    'null',
    'undefined',
    'Infinity',
    'NaN',
    'Object',
    'Array',
    'Set',
    'Map',
    'String',
    'Number',
    'Boolean',
    'Math',
    'JSON',
    'RegExp',
    'new',
  ]);
  let m;
  while ((m = identRe.exec(initCode)) !== null) {
    const id = m[1];
    if (!allowedBuiltins.has(id) && !evaluatedNames.has(id)) {
      return false;
    }
  }
  return true;
}

function isDestructuringBrace(codeOnly, openBrace, closeBrace) {
  let j = closeBrace + 1;
  while (j < codeOnly.length && /\s/.test(codeOnly[j])) j++;
  if (codeOnly[j] === '=' && codeOnly[j + 1] !== '=' && codeOnly[j + 1] !== '>') {
    return true;
  }

  let k = openBrace - 1;
  while (k >= 0 && /\s/.test(codeOnly[k])) k--;
  if (k >= 0) {
    let wEnd = k + 1;
    let wStart = k;
    while (wStart >= 0 && isIdentPart(codeOnly[wStart])) wStart--;
    const prevWord = codeOnly.slice(wStart + 1, wEnd);
    if (prevWord === 'const' || prevWord === 'let' || prevWord === 'var' || prevWord === 'catch') {
      return true;
    }
  }

  let pDepth = 0;
  let bDepth = 0;
  let kDepth = 0;
  let pOpen = -1;
  for (let idx = openBrace - 1; idx >= 0; idx--) {
    const ch = codeOnly[idx];
    if (ch === ')') pDepth++;
    else if (ch === '(') {
      if (pDepth === 0 && bDepth === 0 && kDepth === 0) {
        pOpen = idx;
        break;
      }
      if (pDepth > 0) pDepth--;
    } else if (ch === '}') bDepth++;
    else if (ch === '{') {
      if (bDepth === 0) break;
      bDepth--;
    } else if (ch === ']') kDepth++;
    else if (ch === '[') {
      if (kDepth === 0) break;
      kDepth--;
    }
  }

  if (pOpen !== -1) {
    const pClose = findBalancedClose(codeOnly, pOpen, '(', ')');
    if (pClose !== -1 && pClose > closeBrace) {
      let afterP = pClose + 1;
      while (afterP < codeOnly.length && /\s/.test(codeOnly[afterP])) afterP++;
      if (codeOnly.slice(afterP, afterP + 2) === '=>') return true;

      const beforeParen = codeOnly.slice(Math.max(0, pOpen - 80), pOpen);
      if (/(?<![.\w$])function(?:\s*\*)?(?:\s+[A-Za-z_$][A-Za-z0-9_$]*)?\s*$/.test(beforeParen)) {
        return true;
      }
      if (codeOnly[afterP] === '{') {
        const mMatch = beforeParen.match(/(?<![.\w$])([A-Za-z_$][A-Za-z0-9_$]*)\s*$/);
        if (mMatch && !['if', 'for', 'while', 'switch', 'with', 'catch'].includes(mMatch[1])) {
          return true;
        }
      }
    }
  }

  return false;
}

function validateWorkflowSource(source, options = {}) {
  const filename = options.filename || '<workflow>';
  const scanned = scanWorkflowSource(source);
  const { raw, codeOnly, codeWithLiterals, lineStarts, shebangEnd } = scanned;
  const errors = [];

  const addErr = (offset, message) => {
    const pos = offsetToLineCol(lineStarts, offset);
    errors.push({ file: filename, line: pos.line, col: pos.col, message });
  };

  const metaRes = parseWorkflowMeta(raw, { filename: options.filename, _scanned: scanned });
  for (const err of metaRes.errors) {
    errors.push({ file: filename, line: err.line, col: err.col, message: err.message });
  }

  // Transform leading BOM/shebang and `export ` on `export const meta` to spaces, preserving line & col!
  if (metaRes.exportOffset !== -1) {
    const chars = raw.split('');
    if (chars.length > 0 && raw.charCodeAt(0) === 0xfeff) {
      chars[0] = ' ';
    }
    for (let k = 0; k < shebangEnd; k++) {
      if (chars[k] !== '\n' && chars[k] !== '\r') chars[k] = ' ';
    }
    for (let k = 0; k < 6; k++) {
      const idx = metaRes.exportOffset + k;
      if (idx < chars.length && chars[idx] !== '\n' && chars[idx] !== '\r') {
        chars[idx] = ' ';
      }
    }
    const transformed = chars.join('');
    try {
      new vm.Script(
        '(async function(args,log,phase,agent,parallel,pipeline,budget,workflow){\n' + transformed + '\n})',
        { filename, lineOffset: -1 }
      );
    } catch (syntaxErr) {
      const parsed = parseVmSyntaxError(syntaxErr, filename, lineStarts);
      errors.push({ file: filename, line: parsed.line, col: parsed.col, message: parsed.message });
    }
  }

  // Scan codeOnly (after `export const meta = { ... };?`) for banned non-deterministic/host tokens.
  const bodyStart = metaRes.metaEndOffset > 0 ? metaRes.metaEndOffset : 0;
  const bodyCode = ' '.repeat(bodyStart) + codeOnly.slice(bodyStart);
  for (const rule of BANNED_CODE_PATTERNS) {
    rule.re.lastIndex = 0;
    let m;
    while ((m = rule.re.exec(bodyCode)) !== null) {
      addErr(m.index, rule.message);
    }
  }

  // Scan raw source for forbidden private paths, duplicate namespaces, and unguarded CLAUDE_PLUGIN_ROOT.
  const privatePathRe =
    /(?<!\w)(?:\/home\/|\/Users\/|C:\\Users\\)(?!(?:example|example-user|name|user|username|your-name|yourname|u)\b)[A-Za-z][A-Za-z0-9._-]*[\/\\]/g;
  let rawMatch;
  while ((rawMatch = privatePathRe.exec(raw)) !== null) {
    addErr(rawMatch.index, `private absolute path ${rawMatch[0]} is forbidden`);
  }

  const dupNsRe = /mitosis:mitosis:/g;
  while ((rawMatch = dupNsRe.exec(raw)) !== null) {
    addErr(rawMatch.index, 'duplicate namespace prefix mitosis:mitosis: is forbidden');
  }

  const pluginRootRe = /\$(?:\{CLAUDE_PLUGIN_ROOT(?::-[^}]*)?\}|CLAUDE_PLUGIN_ROOT\b)/g;
  while ((rawMatch = pluginRootRe.exec(raw)) !== null) {
    const token = rawMatch[0];
    if (!token.startsWith('${CLAUDE_PLUGIN_ROOT:-')) {
      addErr(
        rawMatch.index,
        `unguarded ${token} is forbidden in workflows; pass pluginRoot via args or use \${CLAUDE_PLUGIN_ROOT:-} fallback`
      );
    }
  }

  const { verifiedHelperSpans } = validateCanonicalPreludeHelpers(scanned, bodyStart, addErr);
  validateMechanicalIoEscaping(scanned, bodyStart, addErr);
  validateEnvelopeHeaderMarkers(scanned, bodyStart, verifiedHelperSpans, addErr);

  // Evaluate pure top-level const declarations in source order inside one frozen null-prototype VM context.
  const constDecls = findTopLevelConstDeclarations(scanned, bodyStart);
  const vmContext = vm.createContext(Object.freeze(Object.create(null)));
  const evaluatedConsts = new Map();
  const evaluatedNames = new Set();
  const schemaSpanRanges = [];

  for (const decl of constDecls) {
    const isSchemaConst = decl.name.endsWith('_SCHEMA');
    const isPure =
      isPureInitializer(decl.initCode, evaluatedNames) && !hasForbiddenProtoAccess(decl.initCode, decl.initLit);
    if (!isPure) {
      if (isSchemaConst) {
        schemaSpanRanges.push([decl.initOffset, decl.endOffset]);
        addErr(
          decl.offset,
          `schema constant '${decl.name}' must be a pure literal initializer (arbitrary expressions and constructor/__proto__/prototype access are forbidden)`
        );
      }
      continue;
    }
    try {
      vm.runInContext(`const ${decl.name} = (\n${decl.initRaw}\n);`, vmContext, { timeout: 500 });
      const val = vm.runInContext(decl.name, vmContext, { timeout: 500 });
      evaluatedConsts.set(decl.name, { value: val, offset: decl.offset });
      evaluatedNames.add(decl.name);
      if (
        isSchemaConst ||
        (isPlainObject(val) &&
          (val.type === 'object' || (Array.isArray(val.type) && val.type.includes('object'))) &&
          isPlainObject(val.properties))
      ) {
        schemaSpanRanges.push([decl.initOffset, decl.endOffset]);
      }
    } catch (err) {
      if (isSchemaConst) {
        schemaSpanRanges.push([decl.initOffset, decl.endOffset]);
        addErr(
          decl.offset,
          `failed to evaluate schema constant '${decl.name}': ${err && err.message ? err.message : String(err)}`
        );
      }
    }
  }

  for (const [constName, info] of evaluatedConsts.entries()) {
    if (constName.endsWith('_SCHEMA')) {
      if (!isPlainObject(info.value)) {
        addErr(info.offset, `schema constant '${constName}' must evaluate to a plain object`);
      } else {
        validateSchemaNode(info.value, constName, info.offset, lineStarts, addErr, new Set());
      }
    }
  }

  // Inspect phase(...) calls, agent(...) calls, and workflow(...) calls.
  const referencedPhases = new Map();
  const recordPhaseRef = (title, offset) => {
    if (!referencedPhases.has(title)) referencedPhases.set(title, offset);
  };

  const phaseCallRe = /(?<![.\w$])phase\s*\(/g;
  let callMatch;
  while ((callMatch = phaseCallRe.exec(bodyCode)) !== null) {
    const openParen = bodyCode.indexOf('(', callMatch.index);
    const closeParen = findBalancedClose(codeOnly, openParen, '(', ')');
    if (closeParen === -1) continue;
    const argsList = splitTopLevelArgs(
      codeOnly.slice(openParen + 1, closeParen),
      codeWithLiterals.slice(openParen + 1, closeParen)
    );
    if (argsList.length > 0) {
      const firstArg = argsList[0];
      const lits = extractStringLiteralsFromExpr(firstArg.code, firstArg.lit, openParen + 1 + firstArg.startOffset);
      for (const lit of lits) {
        recordPhaseRef(lit.value, lit.offset);
      }
    }
  }

  const agentTypes = new Set();
  const schemaOptionRefs = [];

  const inspectOptionsObject = (openBrace, closeBrace, isAgentCall) => {
    const props = extractObjectProperties(codeOnly, codeWithLiterals, openBrace, closeBrace);
    for (const prop of props) {
      if (prop.kind === 'spread') {
        const helperCall = prop.valueCode.trim().match(/^[A-Za-z_$][A-Za-z0-9_$]*\s*\(/);
        if (helperCall) continue;
        const spreadObjIdx = prop.valueCode.indexOf('{');
        if (spreadObjIdx !== -1) {
          const absOpen = prop.valueOffset + spreadObjIdx;
          const absClose = findBalancedClose(codeOnly, absOpen, '{', '}');
          if (absClose !== -1 && absClose <= closeBrace) {
            inspectOptionsObject(absOpen, absClose, isAgentCall);
          }
        }
        continue;
      }

      if (isAgentCall && !ALLOWED_AGENT_OPTS.has(prop.key)) {
        addErr(
          prop.keyOffset,
          `unsupported option '${prop.key}' in agent() options (allowed: ${[...ALLOWED_AGENT_OPTS].join(', ')})`
        );
      }

      if (prop.key === 'phase') {
        const lits = extractStringLiteralsFromExpr(prop.valueCode, prop.valueLit, prop.valueOffset);
        for (const lit of lits) {
          recordPhaseRef(lit.value, lit.offset);
        }
      }

      if (prop.key === 'agentType') {
        recordAgentTypeFromValue(prop, evaluatedConsts, agentTypes);
      }

      if (prop.key === 'schema') {
        const valCodeTrim = prop.valueCode.trim();
        const valLitTrim = prop.valueLit.trim();
        if (valCodeTrim.startsWith('{')) {
          const inlineOpen = prop.valueOffset + prop.valueCode.indexOf('{');
          const inlineClose = findBalancedClose(codeOnly, inlineOpen, '{', '}');
          if (inlineClose !== -1) {
            schemaSpanRanges.push([inlineOpen, inlineClose]);
            schemaOptionRefs.push({
              kind: 'inline',
              codeText: codeOnly.slice(inlineOpen, inlineClose + 1),
              litText: codeWithLiterals.slice(inlineOpen, inlineClose + 1),
              rawText: raw.slice(inlineOpen, inlineClose + 1),
              offset: inlineOpen,
            });
          }
        } else {
          const identRe = /(?<![.\w$])([A-Za-z_$][A-Za-z0-9_$]*)\b/g;
          const parts = valCodeTrim.split(/[?:]/);
          if (parts.length > 1) {
            for (let pIdx = 1; pIdx < parts.length; pIdx++) {
              const arm = parts[pIdx].trim();
              if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(arm)) {
                schemaOptionRefs.push({ kind: 'ident', name: arm, offset: prop.valueOffset });
              }
            }
          } else if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(valLitTrim)) {
            schemaOptionRefs.push({ kind: 'ident', name: valLitTrim, offset: prop.valueOffset });
          } else {
            let idMatch;
            while ((idMatch = identRe.exec(valCodeTrim)) !== null) {
              if (idMatch[1].endsWith('_SCHEMA')) {
                schemaOptionRefs.push({ kind: 'ident', name: idMatch[1], offset: prop.valueOffset });
              }
            }
          }
        }
      }
    }
  };

  const agentCallRe = /(?<![.\w$])agent\s*\(/g;
  while ((callMatch = agentCallRe.exec(bodyCode)) !== null) {
    const openParen = bodyCode.indexOf('(', callMatch.index);
    const closeParen = findBalancedClose(codeOnly, openParen, '(', ')');
    if (closeParen === -1) continue;
    const argsList = splitTopLevelArgs(
      codeOnly.slice(openParen + 1, closeParen),
      codeWithLiterals.slice(openParen + 1, closeParen)
    );
    if (argsList.length >= 2) {
      const secondArg = argsList[1];
      const braceRel = secondArg.code.indexOf('{');
      if (braceRel !== -1) {
        const absOpen = openParen + 1 + secondArg.startOffset + braceRel;
        const absClose = findBalancedClose(codeOnly, absOpen, '{', '}');
        if (absClose !== -1 && absClose <= closeParen) {
          inspectOptionsObject(absOpen, absClose, true);
        }
      }
    }
  }

  // Also scan helper option objects (e.g. workerOpts({ label, phase, schema }) or { agentType: X, phase: 'Y' })
  const isInsideSchemaSpan = (offset) =>
    schemaSpanRanges.some(([start, end]) => offset >= start && offset <= end);

  const genericBraceRe = /\{/g;
  genericBraceRe.lastIndex = bodyStart;
  let braceMatch;
  while ((braceMatch = genericBraceRe.exec(bodyCode)) !== null) {
    const openB = braceMatch.index;
    if (isInsideSchemaSpan(openB)) continue;
    const closeB = findBalancedClose(codeOnly, openB, '{', '}');
    if (closeB === -1) continue;
    if (isDestructuringBrace(codeOnly, openB, closeB)) continue;

    const props = extractObjectProperties(codeOnly, codeWithLiterals, openB, closeB);
    for (const prop of props) {
      if (prop.kind !== 'spread' && prop.key === 'schema' && /^\s*\{/.test(prop.valueCode)) {
        const inlineOpen = prop.valueOffset + prop.valueCode.indexOf('{');
        const inlineClose = findBalancedClose(codeOnly, inlineOpen, '{', '}');
        if (inlineClose !== -1) {
          schemaSpanRanges.push([inlineOpen, inlineClose]);
        }
      }
    }

    const hasWorkflowOptKey = props.some(
      (p) => p.kind !== 'spread' && (p.key === 'agentType' || p.key === 'phase' || p.key === 'schema' || p.key === 'tools')
    );
    if (!hasWorkflowOptKey) continue;
    const looksLikeAgentOpts = props.some(
      (p) =>
        p.kind !== 'spread' &&
        (p.key === 'agentType' ||
          p.key === 'disallowedTools' ||
          (p.key === 'schema' && (p.kind !== 'shorthand' || evaluatedConsts.has(p.valueLit.trim()))))
    );
    for (const prop of props) {
      if (prop.kind === 'spread') continue;
      if (looksLikeAgentOpts && prop.key === 'tools' && !/^\s*\{/.test(prop.valueCode)) {
        addErr(
          prop.keyOffset,
          `unsupported option 'tools' in agent() options (allowed: ${[...ALLOWED_AGENT_OPTS].join(', ')})`
        );
      }
      if (
        prop.key === 'phase' &&
        !/^\s*\{/.test(prop.valueCode) &&
        props.some((p) => p.key === 'label' || p.key === 'schema' || p.key === 'agentType')
      ) {
        const lits = extractStringLiteralsFromExpr(prop.valueCode, prop.valueLit, prop.valueOffset);
        for (const lit of lits) {
          recordPhaseRef(lit.value, lit.offset);
        }
      }
      if (prop.key === 'agentType') {
        recordAgentTypeFromValue(prop, evaluatedConsts, agentTypes);
      }
      if (
        prop.key === 'schema' &&
        !/^\s*\{/.test(prop.valueCode) &&
        props.some((p) => p.key === 'label' || p.key === 'phase' || p.key === 'agentType')
      ) {
        const valTrim = prop.valueLit.trim();
        if (
          /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(valTrim) &&
          (prop.kind !== 'shorthand' || evaluatedConsts.has(valTrim) || valTrim.endsWith('_SCHEMA'))
        ) {
          schemaOptionRefs.push({ kind: 'ident', name: valTrim, offset: prop.valueOffset });
        }
      }
    }
  }

  // Validate every schema referenced in `{ schema: ... }`
  const checkedSchemaRefs = new Set();
  for (const ref of schemaOptionRefs) {
    if (ref.kind === 'ident') {
      const key = `ident:${ref.name}:${ref.offset}`;
      if (checkedSchemaRefs.has(key)) continue;
      checkedSchemaRefs.add(key);

      const bound = evaluatedConsts.get(ref.name);
      if (!bound) {
        addErr(ref.offset, `schema identifier '${ref.name}' must be a pure top-level const plain object`);
        continue;
      }
      if (!isPlainObject(bound.value)) {
        addErr(ref.offset, `schema '${ref.name}' passed to agent() must be a plain object`);
        continue;
      }
      if (bound.value.type !== 'object' || !isPlainObject(bound.value.properties)) {
        addErr(
          ref.offset,
          `root schema '${ref.name}' passed to agent() must have type === 'object' and plain-object properties`
        );
      }
      validateSchemaNode(bound.value, ref.name, ref.offset, lineStarts, addErr, new Set());
    } else if (ref.kind === 'inline') {
      if (
        !isPureInitializer(ref.codeText, evaluatedNames) ||
        hasForbiddenProtoAccess(ref.codeText, ref.litText)
      ) {
        addErr(
          ref.offset,
          'inline schema passed to agent() must be a pure literal initializer (arbitrary expressions and constructor/__proto__/prototype access are forbidden)'
        );
        continue;
      }
      try {
        const inlineVal = vm.runInContext('(\n' + ref.rawText + '\n)', vmContext, { timeout: 500 });
        if (!isPlainObject(inlineVal) || inlineVal.type !== 'object' || !isPlainObject(inlineVal.properties)) {
          addErr(
            ref.offset,
            "inline root schema passed to agent() must be a plain object with type === 'object' and plain-object properties"
          );
        } else {
          validateSchemaNode(inlineVal, '<inline schema>', ref.offset, lineStarts, addErr, new Set());
        }
      } catch (err) {
        addErr(
          ref.offset,
          `failed to evaluate inline schema in agent(): ${err && err.message ? err.message : String(err)}`
        );
      }
    }
  }

  // Phase parity check
  if (metaRes.meta && Array.isArray(metaRes.meta.phases)) {
    const declaredTitles = new Set(
      metaRes.meta.phases
        .filter((p) => isPlainObject(p) && typeof p.title === 'string' && p.title.trim())
        .map((p) => p.title)
    );

    for (const [refTitle, refOffset] of referencedPhases.entries()) {
      if (!declaredTitles.has(refTitle)) {
        addErr(refOffset, `phase '${refTitle}' is referenced in body but missing from meta.phases`);
      }
    }

    for (const title of declaredTitles) {
      if (!referencedPhases.has(title)) {
        addErr(metaRes.exportOffset, `declared meta.phases title '${title}' is never referenced in workflow body`);
      }
    }
  }

  // Extract workflow('...') refs
  const workflowRefs = new Set();
  const wfCallRe = /(?<![.\w$])workflow\s*\(/g;
  while ((callMatch = wfCallRe.exec(bodyCode)) !== null) {
    const openParen = bodyCode.indexOf('(', callMatch.index);
    const closeParen = findBalancedClose(codeOnly, openParen, '(', ')');
    if (closeParen === -1) continue;
    const argsList = splitTopLevelArgs(
      codeOnly.slice(openParen + 1, closeParen),
      codeWithLiterals.slice(openParen + 1, closeParen)
    );
    if (argsList.length > 0) {
      const firstArg = argsList[0];
      const lits = extractStringLiteralsFromExpr(firstArg.code, firstArg.lit, openParen + 1 + firstArg.startOffset);
      if (lits.length === 1 && !firstArg.code.trim().startsWith('{')) {
        workflowRefs.add(lits[0].value);
      }
    }
  }

  // Extract all `mitosis:<name>` references across the source
  const mitosisRefs = new Set();
  const mitosisRefRe = /mitosis:([a-z0-9-]+)/g;
  while ((rawMatch = mitosisRefRe.exec(raw)) !== null) {
    mitosisRefs.add(rawMatch[1]);
  }

  // Deduplicate identical errors and sort by (line, col)
  const dedupedErrors = [];
  const seenErrKeys = new Set();
  for (const e of errors) {
    const k = `${e.line}:${e.col}:${e.message}`;
    if (!seenErrKeys.has(k)) {
      seenErrKeys.add(k);
      dedupedErrors.push(e);
    }
  }
  dedupedErrors.sort((a, b) => a.line - b.line || a.col - b.col);

  return {
    ok: dedupedErrors.length === 0,
    meta: metaRes.meta,
    name: metaRes.meta && typeof metaRes.meta.name === 'string' ? metaRes.meta.name : null,
    agentTypes: [...agentTypes].sort(),
    workflowRefs: [...workflowRefs].sort(),
    mitosisRefs: [...mitosisRefs].sort(),
    errors: dedupedErrors,
  };
}

function validateWorkflowFile(filePath) {
  const absPath = path.resolve(filePath);
  let source;
  try {
    source = fs.readFileSync(absPath, 'utf8');
  } catch (err) {
    return {
      ok: false,
      meta: null,
      name: null,
      agentTypes: [],
      workflowRefs: [],
      mitosisRefs: [],
      errors: [
        {
          file: absPath,
          line: 1,
          col: 1,
          message: `unable to read workflow file: ${err && err.message ? err.message : String(err)}`,
        },
      ],
    };
  }
  return validateWorkflowSource(source, { filename: absPath });
}

function validateWorkflowsDir(rootDir = path.resolve(__dirname, '..')) {
  const resolvedRoot = path.resolve(rootDir);
  const workflowsDir = path.join(resolvedRoot, 'workflows');
  const workflows = [];
  const allAgentTypes = new Set();
  const allWorkflowRefs = new Set();
  const allMitosisRefs = new Set();
  const errors = [];

  if (!fs.existsSync(workflowsDir)) {
    errors.push({
      file: workflowsDir,
      line: 1,
      col: 1,
      message: `workflows directory does not exist: ${workflowsDir}`,
    });
    return {
      ok: false,
      workflows: [],
      agentTypes: [],
      workflowRefs: [],
      mitosisRefs: [],
      errors,
    };
  }

  let entries = [];
  try {
    entries = fs
      .readdirSync(workflowsDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
      .map((entry) => entry.name)
      .sort();
  } catch (err) {
    errors.push({
      file: workflowsDir,
      line: 1,
      col: 1,
      message: `unable to read workflows directory: ${err && err.message ? err.message : String(err)}`,
    });
  }

  if (entries.length === 0 && errors.length === 0) {
    errors.push({
      file: workflowsDir,
      line: 1,
      col: 1,
      message: `no workflow .js files found in ${workflowsDir}`,
    });
  }

  const seenWorkflowNames = new Map();
  for (const entryName of entries) {
    const absFile = path.join(workflowsDir, entryName);
    const res = validateWorkflowFile(absFile);
    if (res.name) {
      if (seenWorkflowNames.has(res.name)) {
        errors.push({
          file: absFile,
          line: 1,
          col: 1,
          message: `duplicate workflow meta.name '${res.name}' (already defined in ${seenWorkflowNames.get(res.name)})`,
        });
      } else {
        seenWorkflowNames.set(res.name, absFile);
        workflows.push(res.name);
      }
    }
    for (const a of res.agentTypes) allAgentTypes.add(a);
    for (const w of res.workflowRefs) allWorkflowRefs.add(w);
    for (const m of res.mitosisRefs) allMitosisRefs.add(m);
    for (const e of res.errors) errors.push(e);
  }

  return {
    ok: errors.length === 0,
    workflows: workflows.sort(),
    agentTypes: [...allAgentTypes].sort(),
    workflowRefs: [...allWorkflowRefs].sort(),
    mitosisRefs: [...allMitosisRefs].sort(),
    errors,
  };
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  if (argv[0] === '--file') {
    const targetFile = argv[1];
    if (!targetFile) {
      process.stderr.write('validateWorkflows.js: missing path after --file\n');
      process.exit(1);
    }
    const res = validateWorkflowFile(targetFile);
    if (!res.ok) {
      for (const err of res.errors) {
        process.stderr.write(`${err.file}:${err.line}:${err.col}: ${err.message}\n`);
      }
      process.exit(1);
    }
    process.exit(0);
  }

  const rootArg = argv[0] ? path.resolve(argv[0]) : path.resolve(__dirname, '..');
  const report = validateWorkflowsDir(rootArg);
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  process.exit(report.ok ? 0 : 1);
}

module.exports = {
  CANONICAL_PRELUDE_HELPERS,
  parseWorkflowMeta,
  validateWorkflowSource,
  validateWorkflowFile,
  validateWorkflowsDir,
  scanWorkflowSource,
};
