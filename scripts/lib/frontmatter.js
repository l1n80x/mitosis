// SPDX-License-Identifier: MIT
// Copyright (c) 2026 l1n80x
// Zero-dependency strict YAML frontmatter parser, Markdown document splitter/stripper,
// and deterministic YAML serializer shared across bundle validation and host compilers.

'use strict';

// --- Strict YAML Frontmatter Parser ---

function countLeadingSpaces(line, lineNo) {
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === ' ') {
      i++;
    } else if (ch === '\t') {
      throw new Error(`YAML syntax error at line ${lineNo}: tab indentation is forbidden`);
    } else {
      break;
    }
  }
  return i;
}

function stripInlineYamlComment(text) {
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '#' && (i === 0 || text[i - 1] === ' ' || text[i - 1] === '\t')) {
      return text.slice(0, i).trimEnd();
    }
  }
  return text;
}

// Mark errors thrown exclusively because a scalar or flow collection reached
// end-of-fragment before its closing delimiter, so `collectMultiLineSpan` never
// relies on in-band substring matching on `err.message`.
function incompleteYamlError(message) {
  const err = new Error(message);
  err.incomplete = true;
  return err;
}

// Pop or slice trailing inline spaces/tabs across chunked string segments so
// multi-line quoted scalar folding runs in amortized O(N) without regex backtracking
// or repeated V8 ConsString flattening.
function trimTrailingInlineSpaceFromParts(parts) {
  while (parts.length > 0) {
    const last = parts[parts.length - 1];
    let end = last.length;
    while (end > 0 && (last[end - 1] === ' ' || last[end - 1] === '\t')) {
      end--;
    }
    if (end === 0) {
      parts.pop();
    } else {
      if (end < last.length) {
        parts[parts.length - 1] = last.slice(0, end);
      }
      break;
    }
  }
}

function parseDoubleQuoted(src, startIdx, lineNo) {
  if (src[startIdx] !== '"') {
    throw new Error(`YAML syntax error at line ${lineNo}: expected opening '"'`);
  }
  let i = startIdx + 1;
  const parts = [];
  while (i < src.length) {
    const ch = src[i];
    if (ch === '"') {
      return { value: parts.join(''), nextIndex: i + 1 };
    }
    if (ch === '\\') {
      i++;
      if (i >= src.length) {
        throw incompleteYamlError(`YAML syntax error at line ${lineNo}: unterminated escape in double-quoted string`);
      }
      const esc = src[i];
      if (esc === '"') parts.push('"');
      else if (esc === '\\') parts.push('\\');
      else if (esc === '/') parts.push('/');
      else if (esc === 'n') parts.push('\n');
      else if (esc === 'r') parts.push('\r');
      else if (esc === 't') parts.push('\t');
      else if (esc === '0') parts.push('\0');
      else if (esc === 'a') parts.push('\x07');
      else if (esc === 'b') parts.push('\b');
      else if (esc === 'f') parts.push('\f');
      else if (esc === 'v') parts.push('\v');
      else if (esc === 'e') parts.push('\x1b');
      else if (esc === ' ') parts.push(' ');
      else if (esc === 'x') {
        const hex = src.slice(i + 1, i + 3);
        if (!/^[0-9a-fA-F]{2}$/.test(hex)) {
          throw new Error(`YAML syntax error at line ${lineNo}: invalid \\x escape`);
        }
        parts.push(String.fromCharCode(parseInt(hex, 16)));
        i += 2;
      } else if (esc === 'u') {
        const hex = src.slice(i + 1, i + 5);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
          throw new Error(`YAML syntax error at line ${lineNo}: invalid \\u escape`);
        }
        parts.push(String.fromCharCode(parseInt(hex, 16)));
        i += 4;
      } else if (esc === 'U') {
        const hex = src.slice(i + 1, i + 9);
        if (!/^[0-9a-fA-F]{8}$/.test(hex)) {
          throw new Error(`YAML syntax error at line ${lineNo}: invalid \\U escape`);
        }
        parts.push(String.fromCodePoint(parseInt(hex, 16)));
        i += 8;
      } else if (esc === '\n') {
        // Escaped newline folds leading whitespace on next line without inserting space
        i++;
        while (i < src.length && (src[i] === ' ' || src[i] === '\t')) i++;
        continue;
      } else {
        throw new Error(`YAML syntax error at line ${lineNo}: unknown escape \\${esc}`);
      }
      i++;
      continue;
    }
    if (ch === '\n') {
      // Multi-line double-quoted string folding per YAML spec
      trimTrailingInlineSpaceFromParts(parts);
      let blankNewlines = 0;
      i++;
      while (i < src.length) {
        while (i < src.length && (src[i] === ' ' || src[i] === '\t')) i++;
        if (i < src.length && src[i] === '\n') {
          blankNewlines++;
          i++;
        } else {
          break;
        }
      }
      parts.push(blankNewlines > 0 ? '\n'.repeat(blankNewlines) : ' ');
      continue;
    }
    const runStart = i;
    i++;
    while (i < src.length) {
      const c = src[i];
      if (c === '"' || c === '\\' || c === '\n') break;
      i++;
    }
    parts.push(src.slice(runStart, i));
  }
  throw incompleteYamlError(`YAML syntax error at line ${lineNo}: unterminated double-quoted string`);
}

function parseSingleQuoted(src, startIdx, lineNo) {
  if (src[startIdx] !== "'") {
    throw new Error(`YAML syntax error at line ${lineNo}: expected opening "'"`);
  }
  let i = startIdx + 1;
  const parts = [];
  while (i < src.length) {
    const ch = src[i];
    if (ch === "'") {
      if (src[i + 1] === "'") {
        parts.push("'");
        i += 2;
        continue;
      }
      return { value: parts.join(''), nextIndex: i + 1 };
    }
    if (ch === '\n') {
      trimTrailingInlineSpaceFromParts(parts);
      let blankNewlines = 0;
      i++;
      while (i < src.length) {
        while (i < src.length && (src[i] === ' ' || src[i] === '\t')) i++;
        if (i < src.length && src[i] === '\n') {
          blankNewlines++;
          i++;
        } else {
          break;
        }
      }
      parts.push(blankNewlines > 0 ? '\n'.repeat(blankNewlines) : ' ');
      continue;
    }
    const runStart = i;
    i++;
    while (i < src.length) {
      const c = src[i];
      if (c === "'" || c === '\n') break;
      i++;
    }
    parts.push(src.slice(runStart, i));
  }
  throw incompleteYamlError(`YAML syntax error at line ${lineNo}: unterminated single-quoted string`);
}

function coercePlainScalar(raw, lineNo, inFlow = false) {
  const trimmed = raw.trim();
  if (trimmed === '') return null;

  if (!inFlow && /:(?:[ \t\r\n]|$)/.test(trimmed)) {
    throw new Error(`YAML syntax error at line ${lineNo}: unquoted mapping colon in plain scalar`);
  }
  if (/^(?:[&*!|>%@`])/.test(trimmed)) {
    throw new Error(`YAML syntax error at line ${lineNo}: unsupported YAML indicator '${trimmed[0]}'`);
  }
  if ((trimmed.startsWith('"') && !trimmed.endsWith('"')) || (trimmed.startsWith("'") && !trimmed.endsWith("'"))) {
    throw new Error(`YAML syntax error at line ${lineNo}: unclosed quote`);
  }

  if (trimmed === 'true' || trimmed === 'True' || trimmed === 'TRUE') return true;
  if (trimmed === 'false' || trimmed === 'False' || trimmed === 'FALSE') return false;
  if (trimmed === 'null' || trimmed === 'Null' || trimmed === 'NULL' || trimmed === '~') return null;

  // Pure YAML 1.2 integer / float literals ONLY (e.g. 7.0.0 stays string '7.0.0'!)
  if (/^[+-]?(?:0|[1-9][0-9]*)$/.test(trimmed)) {
    const n = Number(trimmed);
    if (Number.isSafeInteger(n)) return Object.is(n, -0) ? 0 : n;
  }
  if (/^0x[0-9a-fA-F]+$/.test(trimmed)) {
    const n = parseInt(trimmed.slice(2), 16);
    if (Number.isSafeInteger(n)) return n;
  }
  if (/^[+-]?(?:(?:0|[1-9][0-9]*)\.[0-9]+(?:[eE][+-]?[0-9]+)?|\.[0-9]+(?:[eE][+-]?[0-9]+)?|(?:0|[1-9][0-9]*)[eE][+-]?[0-9]+)$/.test(trimmed)) {
    const n = Number(trimmed);
    if (Number.isFinite(n)) return Object.is(n, -0) ? 0 : n;
  }

  return trimmed;
}

function parseFlowSequence(src, startIdx, lineNo) {
  if (src[startIdx] !== '[') {
    throw new Error(`YAML syntax error at line ${lineNo}: expected '['`);
  }
  let i = startIdx + 1;
  const items = [];
  const skipWsAndComments = () => {
    while (i < src.length) {
      const ch = src[i];
      if (ch === '\t') {
        throw new Error(`YAML syntax error at line ${lineNo}: tab characters are forbidden in flow collection whitespace`);
      }
      if (ch === ' ' || ch === '\n') {
        i++;
      } else if (ch === '#' && (i === 0 || src[i - 1] === ' ' || src[i - 1] === '\n')) {
        while (i < src.length && src[i] !== '\n') i++;
      } else {
        break;
      }
    }
  };

  skipWsAndComments();
  if (i < src.length && src[i] === ']') {
    return { value: items, nextIndex: i + 1 };
  }

  while (i < src.length) {
    skipWsAndComments();
    if (i >= src.length) break;

    if (src[i] === ',' || src[i] === ']') {
      throw new Error(`YAML syntax error at line ${lineNo}: unexpected '${src[i]}' in flow sequence`);
    }

    let elem;
    if (src[i] === '"') {
      const parsed = parseDoubleQuoted(src, i, lineNo);
      elem = parsed.value;
      i = parsed.nextIndex;
    } else if (src[i] === "'") {
      const parsed = parseSingleQuoted(src, i, lineNo);
      elem = parsed.value;
      i = parsed.nextIndex;
    } else if (src[i] === '[') {
      const parsed = parseFlowSequence(src, i, lineNo);
      elem = parsed.value;
      i = parsed.nextIndex;
    } else if (src[i] === '{') {
      const parsed = parseFlowMapping(src, i, lineNo);
      elem = parsed.value;
      i = parsed.nextIndex;
    } else {
      const tokStart = i;
      while (i < src.length && src[i] !== ',' && src[i] !== ']') {
        if (src[i] === '#' && (src[i - 1] === ' ' || src[i - 1] === '\t')) {
          while (i < src.length && src[i] !== '\n' && src[i] !== ']') i++;
          break;
        }
        if (src[i] === '[' || src[i] === '{' || src[i] === '"') {
          throw new Error(`YAML syntax error at line ${lineNo}: unexpected '${src[i]}' in plain flow item`);
        }
        i++;
      }
      const rawTok = src.slice(tokStart, i).trim();
      if (!rawTok) {
        throw new Error(`YAML syntax error at line ${lineNo}: empty item in flow sequence`);
      }
      if (/:(?:[ \t\r\n]|$)/.test(rawTok)) {
        throw new Error(`YAML syntax error at line ${lineNo}: unexpected mapping colon in flow sequence item`);
      }
      elem = coercePlainScalar(rawTok, lineNo, true);
    }

    items.push(elem);
    skipWsAndComments();
    if (i >= src.length) break;

    if (src[i] === ',') {
      i++;
      skipWsAndComments();
      if (i < src.length && src[i] === ']') {
        throw new Error(`YAML syntax error at line ${lineNo}: trailing comma in flow sequence is forbidden`);
      }
      continue;
    }
    if (src[i] === ']') {
      return { value: items, nextIndex: i + 1 };
    }
    throw new Error(`YAML syntax error at line ${lineNo}: expected ',' or ']' in flow sequence`);
  }

  throw incompleteYamlError(`YAML syntax error at line ${lineNo}: unclosed flow sequence '['`);
}

function parseFlowMapping(src, startIdx, lineNo) {
  if (src[startIdx] !== '{') {
    throw new Error(`YAML syntax error at line ${lineNo}: expected '{'`);
  }
  let i = startIdx + 1;
  const obj = Object.create(null);
  const skipWsAndComments = () => {
    while (i < src.length) {
      const ch = src[i];
      if (ch === '\t') {
        throw new Error(`YAML syntax error at line ${lineNo}: tab characters are forbidden in flow collection whitespace`);
      }
      if (ch === ' ' || ch === '\n') i++;
      else if (ch === '#' && (i === 0 || src[i - 1] === ' ' || src[i - 1] === '\n')) {
        while (i < src.length && src[i] !== '\n') i++;
      } else break;
    }
  };

  skipWsAndComments();
  if (i < src.length && src[i] === '}') {
    return { value: { ...obj }, nextIndex: i + 1 };
  }

  while (i < src.length) {
    skipWsAndComments();
    if (i >= src.length) break;
    let key;
    if (src[i] === '"') {
      const p = parseDoubleQuoted(src, i, lineNo);
      key = p.value;
      i = p.nextIndex;
    } else if (src[i] === "'") {
      const p = parseSingleQuoted(src, i, lineNo);
      key = p.value;
      i = p.nextIndex;
    } else {
      // YAML 1.2 implicit (unquoted) flow mapping keys are restricted to a single
      // line; trailing whitespace or full-line comments before ':' are consumed by
      // skipWsAndComments() below.
      const kStart = i;
      while (i < src.length && src[i] !== ':' && src[i] !== '}' && src[i] !== ',' && src[i] !== '\n') i++;
      key = src.slice(kStart, i).trim();
      if (!key) throw new Error(`YAML syntax error at line ${lineNo}: empty key in flow mapping`);
    }
    skipWsAndComments();
    if (i >= src.length) break;
    if (src[i] !== ':') {
      throw new Error(`YAML syntax error at line ${lineNo}: expected ':' in flow mapping`);
    }
    i++;
    const colonEnd = i;
    skipWsAndComments();
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      throw new Error(`YAML syntax error at line ${lineNo}: duplicate key '${key}'`);
    }
    if (i >= src.length) break;

    let val;
    if (src[i] === '"') {
      const p = parseDoubleQuoted(src, i, lineNo);
      val = p.value;
      i = p.nextIndex;
    } else if (src[i] === "'") {
      const p = parseSingleQuoted(src, i, lineNo);
      val = p.value;
      i = p.nextIndex;
    } else if (src[i] === '[') {
      const p = parseFlowSequence(src, i, lineNo);
      val = p.value;
      i = p.nextIndex;
    } else if (src[i] === '{') {
      const p = parseFlowMapping(src, i, lineNo);
      val = p.value;
      i = p.nextIndex;
    } else {
      // Cap plain values before inline '#' comments and advance only to the end
      // of that line ('\n', ',', or '}') so an inline comment never truncates
      // across '\n' onto subsequent mapping entries; reject unquoted mapping
      // colons whenever the entry crosses a line break after ':'.
      const vStart = i;
      let valEnd = -1;
      while (i < src.length && src[i] !== ',' && src[i] !== '}') {
        if (src[i] === '#' && (i === vStart || src[i - 1] === ' ' || src[i - 1] === '\t')) {
          valEnd = i;
          while (i < src.length && src[i] !== '\n' && src[i] !== ',' && src[i] !== '}') i++;
          break;
        }
        i++;
      }
      let trimmedEnd = valEnd === -1 ? i : valEnd;
      while (
        trimmedEnd > colonEnd &&
        (src[trimmedEnd - 1] === ' ' ||
          src[trimmedEnd - 1] === '\t' ||
          src[trimmedEnd - 1] === '\n' ||
          src[trimmedEnd - 1] === '\r')
      ) {
        trimmedEnd--;
      }
      const rawVal = trimmedEnd > vStart ? src.slice(vStart, trimmedEnd).trim() : '';
      const nlIdx = src.indexOf('\n', colonEnd);
      if (nlIdx !== -1 && nlIdx < trimmedEnd && /:(?:[ \t\r\n]|$)/.test(rawVal)) {
        throw new Error(`YAML syntax error at line ${lineNo}: unquoted mapping colon in flow mapping value`);
      }
      val = coercePlainScalar(rawVal, lineNo, true);
    }
    obj[key] = val;

    skipWsAndComments();
    if (i >= src.length) break;
    if (src[i] === ',') {
      i++;
      skipWsAndComments();
      if (i < src.length && src[i] === '}') {
        throw new Error(`YAML syntax error at line ${lineNo}: trailing comma in flow mapping is forbidden`);
      }
      continue;
    }
    if (src[i] === '}') {
      return { value: { ...obj }, nextIndex: i + 1 };
    }
    throw new Error(`YAML syntax error at line ${lineNo}: expected ',' or '}' in flow mapping`);
  }
  throw incompleteYamlError(`YAML syntax error at line ${lineNo}: unclosed flow mapping '{'`);
}

function findMappingKeySplit(trimmed, lineNo) {
  if (trimmed.startsWith('"')) {
    const p = parseDoubleQuoted(trimmed, 0, lineNo);
    const rest = trimmed.slice(p.nextIndex);
    if (rest === ':' || rest.startsWith(': ')) {
      return { key: p.value, rawRest: rest.slice(1) };
    }
    if (rest.startsWith(':\t')) {
      throw new Error(`YAML syntax error at line ${lineNo}: tab character cannot start value after ':'`);
    }
    return null;
  }
  if (trimmed.startsWith("'")) {
    const p = parseSingleQuoted(trimmed, 0, lineNo);
    const rest = trimmed.slice(p.nextIndex);
    if (rest === ':' || rest.startsWith(': ')) {
      return { key: p.value, rawRest: rest.slice(1) };
    }
    if (rest.startsWith(':\t')) {
      throw new Error(`YAML syntax error at line ${lineNo}: tab character cannot start value after ':'`);
    }
    return null;
  }

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '[' || ch === '{' || ch === '"' || ch === "'") break;
    if (ch === ':') {
      const next = trimmed[i + 1];
      if (next === '\t') {
        throw new Error(`YAML syntax error at line ${lineNo}: tab character cannot start value after ':'`);
      }
      if (next === undefined || next === ' ') {
        const key = trimmed.slice(0, i).trim();
        if (!key || key.includes('\t')) {
          throw new Error(`YAML syntax error at line ${lineNo}: invalid mapping key`);
        }
        return { key, rawRest: trimmed.slice(i + 1) };
      }
    }
  }
  return null;
}

function foldBlockLines(contentLines) {
  let out = '';
  const n = contentLines.length;
  for (let i = 0; i < n; i++) {
    const ln = contentLines[i];
    if (ln === '') {
      let k = i;
      while (k < n && contentLines[k] === '') k++;
      out += '\n'.repeat(k - i);
      i = k - 1;
      continue;
    }
    out += ln;
    if (i + 1 < n) {
      const next = contentLines[i + 1];
      if (next === '') {
        if (ln.startsWith(' ')) {
          out += '\n';
        } else {
          let k = i + 1;
          while (k < n && contentLines[k] === '') k++;
          if (k < n && contentLines[k].startsWith(' ')) {
            out += '\n';
          }
        }
      } else {
        out += ln.startsWith(' ') || next.startsWith(' ') ? '\n' : ' ';
      }
    }
  }
  return out;
}

function parseBlockScalar(lines, headerIdx, parentIndent, headerSpec) {
  const headerLineNo = headerIdx + 2;
  const cleanedHeader = stripInlineYamlComment(headerSpec).trim();
  const m = cleanedHeader.match(/^([|>])(?:([+-])([1-9])?|([1-9])([+-])?)?$/);
  if (!m) {
    throw new Error(`YAML syntax error at line ${headerLineNo}: invalid block scalar header '${headerSpec}'`);
  }
  const style = m[1];
  const chomp = m[2] || m[5] || 'clip';
  const explicitIndent = m[3] || m[4] ? parseInt(m[3] || m[4], 10) : null;

  const rawBlockLines = [];
  let idx = headerIdx + 1;
  let blockIndent = explicitIndent !== null ? parentIndent + explicitIndent : null;
  let maxLeadingEmptySpaces = 0;

  while (idx < lines.length) {
    const line = lines[idx];
    const lineNo = idx + 2;

    if (blockIndent === null) {
      let sp = 0;
      while (sp < line.length && line[sp] === ' ') sp++;
      if (sp === line.length) {
        maxLeadingEmptySpaces = Math.max(maxLeadingEmptySpaces, sp);
        rawBlockLines.push({ empty: true, spaces: sp, raw: line, lineNo });
        idx++;
        continue;
      }
      if (line[sp] === '\t' && sp <= parentIndent) {
        throw new Error(`YAML syntax error at line ${lineNo}: tab indentation in block scalar`);
      }
      if (sp <= parentIndent) {
        break;
      }
      if (maxLeadingEmptySpaces > sp) {
        throw new Error(`YAML syntax error at line ${lineNo}: leading all-space line has more spaces than first content line`);
      }
      blockIndent = sp;
    }

    let sp = 0;
    while (sp < line.length && line[sp] === ' ') sp++;
    if (sp < blockIndent) {
      if (sp === line.length) {
        rawBlockLines.push({ empty: true, spaces: sp, raw: line, lineNo });
        idx++;
        continue;
      }
      if (line[sp] === '\t') {
        throw new Error(`YAML syntax error at line ${lineNo}: tab indentation in block scalar`);
      }
      break;
    }
    rawBlockLines.push({ empty: false, content: line.slice(blockIndent), lineNo });
    idx++;
  }

  let lastContent = rawBlockLines.length - 1;
  while (lastContent >= 0) {
    const entry = rawBlockLines[lastContent];
    const text = entry.empty ? '' : entry.content;
    if (text === '') {
      lastContent--;
    } else {
      break;
    }
  }

  const trailingEmptyCount = rawBlockLines.length - 1 - lastContent;
  if (lastContent === -1) {
    if (chomp === '+') return { value: '\n'.repeat(trailingEmptyCount), nextIdx: idx };
    return { value: '', nextIdx: idx };
  }

  const bodyLines = rawBlockLines.slice(0, lastContent + 1).map((entry) => (entry.empty ? '' : entry.content));
  const core = style === '|' ? bodyLines.join('\n') : foldBlockLines(bodyLines);

  if (chomp === '-') {
    return { value: core, nextIdx: idx };
  }
  if (chomp === '+') {
    return { value: core + '\n' + '\n'.repeat(trailingEmptyCount), nextIdx: idx };
  }
  return { value: core + '\n', nextIdx: idx };
}

function isBlankOrCommentLine(line, lineNo) {
  let i = 0;
  while (i < line.length && line[i] === ' ') i++;
  if (i === line.length) return true;
  if (line[i] === '\t') {
    throw new Error(`YAML syntax error at line ${lineNo}: tab indentation is forbidden`);
  }
  if (line[i] === '#') return true;
  return false;
}

function isInlineWhitespaceOnly(line) {
  for (let i = 0; i < line.length; i++) {
    const code = line.charCodeAt(i);
    if (code !== 32 && code !== 9) return false;
  }
  return true;
}

// Parse a quoted scalar or flow collection directly with the authoritative
// parser (`parseDoubleQuoted`, `parseSingleQuoted`, `parseFlowSequence`, or
// `parseFlowMapping`) rather than maintaining a parallel shadow lexer:
// 1. Single-line fast path: parse `initialValueText` in O(|line 0|) and check
//    trailing inline comments on line 0 only.
// 2. Multi-line path (`err.incomplete === true`): accumulate continuation lines
//    using geometric byte-budget doubling (total copied/scanned bytes < 4 * B_span = O(N)),
//    stopping each batch before any document marker (`---`/`...`) or indentation
//    violation so valid spans closing right before an unindented sibling never fail
//    prematurely, while genuinely unclosed spans raise that exact boundary error as
//    soon as the preceding window still throws `err.incomplete === true`.
// 3. On completion, binary-search `res.nextIndex` in `lineEndOffsets` to locate the
//    exact closing line `m` and run `stripInlineYamlComment` ONLY on
//    `windowText.slice(res.nextIndex, lineEndOffsets[m])` so a closing-line
//    `# comment` can never truncate across `\n` onto subsequent frontmatter keys.
function collectMultiLineSpan(lines, startIdx, initialValueText, minContIndent, openChar) {
  const startLineNo = startIdx + 2;

  const parseOpenNode = (src) => {
    if (openChar === '"') return parseDoubleQuoted(src, 0, startLineNo);
    if (openChar === "'") return parseSingleQuoted(src, 0, startLineNo);
    if (openChar === '[') return parseFlowSequence(src, 0, startLineNo);
    return parseFlowMapping(src, 0, startLineNo);
  };

  const assertNoTrailingTokensOnLine = (lineRemainder) => {
    const trailing = stripInlineYamlComment(lineRemainder).trim();
    if (trailing !== '') {
      throw new Error(`YAML syntax error at line ${startLineNo}: unexpected trailing tokens '${trailing}'`);
    }
  };

  try {
    const singleLineRes = parseOpenNode(initialValueText);
    assertNoTrailingTokensOnLine(initialValueText.slice(singleLineRes.nextIndex));
    return { value: singleLineRes.value, nextIdx: startIdx + 1 };
  } catch (err) {
    if (!err || err.incomplete !== true) {
      throw err;
    }
  }

  const minFlowOrQuotedIndent = Math.max(0, minContIndent - 1);
  const windowLines = [initialValueText];
  const lineEndOffsets = [initialValueText.length];
  let currentBytes = initialValueText.length;
  let budgetBytes = Math.max(256, initialValueText.length * 2);
  let idx = startIdx + 1;

  while (idx < lines.length) {
    let addedInBatch = 0;
    let pendingBoundaryError = null;

    while (idx < lines.length) {
      const ln = lines[idx];
      const nextBytes = currentBytes + 1 + ln.length;
      if (addedInBatch > 0 && nextBytes > budgetBytes) {
        break;
      }
      const lineNo = idx + 2;
      if (!isInlineWhitespaceOnly(ln)) {
        if ((ln[0] === '-' || ln[0] === '.') && /^(?:---|\.\.\.)(?:[ \t]|$)/.test(ln)) {
          pendingBoundaryError = new Error(
            `YAML syntax error at line ${lineNo}: unexpected document marker inside multi-line scalar/flow`
          );
          break;
        }
        try {
          const ind = countLeadingSpaces(ln, lineNo);
          if (ind < minFlowOrQuotedIndent) {
            pendingBoundaryError = new Error(
              `YAML syntax error at line ${lineNo}: insufficient indentation in multi-line scalar/flow`
            );
            break;
          }
        } catch (indentErr) {
          pendingBoundaryError = indentErr;
          break;
        }
      }
      windowLines.push(ln);
      lineEndOffsets.push(nextBytes);
      currentBytes = nextBytes;
      addedInBatch++;
      idx++;
    }

    if (addedInBatch === 0) {
      throw pendingBoundaryError;
    }

    const windowText = windowLines.join('\n');
    let res;
    try {
      res = parseOpenNode(windowText);
    } catch (err) {
      if (!err || err.incomplete !== true) {
        throw err;
      }
      if (pendingBoundaryError !== null) {
        throw pendingBoundaryError;
      }
      budgetBytes = Math.max(budgetBytes * 2, currentBytes * 2);
      continue;
    }

    let lo = 0;
    let hi = lineEndOffsets.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (lineEndOffsets[mid] < res.nextIndex) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    assertNoTrailingTokensOnLine(windowText.slice(res.nextIndex, lineEndOffsets[lo]));
    return { value: res.value, nextIdx: startIdx + lo + 1 };
  }

  throw new Error(`YAML syntax error at line ${startLineNo}: unclosed '${openChar}'`);
}

function parseInlineOrContinuationValue(lines, lineIdx, rawValueAfterColon, minContIndent) {
  const lineNo = lineIdx + 2;
  if (/^[ ]*\t/.test(rawValueAfterColon)) {
    throw new Error(`YAML syntax error at line ${lineNo}: tab character cannot start YAML token`);
  }
  const trimmedStart = rawValueAfterColon.replace(/^[ ]+/, '');

  if (trimmedStart.startsWith('|') || trimmedStart.startsWith('>')) {
    return parseBlockScalar(lines, lineIdx, minContIndent - 1, trimmedStart);
  }
  if (trimmedStart.startsWith('"')) {
    return collectMultiLineSpan(lines, lineIdx, trimmedStart, minContIndent, '"');
  }
  if (trimmedStart.startsWith("'")) {
    return collectMultiLineSpan(lines, lineIdx, trimmedStart, minContIndent, "'");
  }
  if (trimmedStart.startsWith('[')) {
    return collectMultiLineSpan(lines, lineIdx, trimmedStart, minContIndent, '[');
  }
  if (trimmedStart.startsWith('{')) {
    return collectMultiLineSpan(lines, lineIdx, trimmedStart, minContIndent, '{');
  }

  if (rawValueAfterColon.includes('\t')) {
    throw new Error(`YAML syntax error at line ${lineNo}: tab character in plain scalar`);
  }
  const firstSegment = stripInlineYamlComment(trimmedStart).trim();
  const segments = [firstSegment];
  let idx = lineIdx + 1;
  let pendingBlankLines = 0;

  while (idx < lines.length) {
    const nextLine = lines[idx];
    const nextLineNo = idx + 2;
    if (nextLine.trim() === '') {
      if (nextLine.includes('\t')) {
        throw new Error(`YAML syntax error at line ${nextLineNo}: tab indentation is forbidden`);
      }
      pendingBlankLines++;
      idx++;
      continue;
    }
    const ind = countLeadingSpaces(nextLine, nextLineNo);
    if (ind < minContIndent) {
      idx -= pendingBlankLines;
      break;
    }
    const nextTrim = nextLine.slice(ind);
    if (nextTrim.startsWith('#')) {
      idx++;
      continue;
    }
    if (
      nextTrim === '-' ||
      nextTrim.startsWith('- ') ||
      findMappingKeySplit(nextTrim, nextLineNo) !== null
    ) {
      throw new Error(`YAML syntax error at line ${nextLineNo}: unexpected nested structure inside plain scalar`);
    }
    if (nextTrim.includes('\t')) {
      throw new Error(`YAML syntax error at line ${nextLineNo}: tab character in plain scalar`);
    }
    const seg = stripInlineYamlComment(nextTrim).trim();
    if (pendingBlankLines > 0) {
      segments.push('\n'.repeat(pendingBlankLines) + seg);
      pendingBlankLines = 0;
    } else {
      segments.push(seg);
    }
    idx++;
  }

  let joined = '';
  for (let i = 0; i < segments.length; i++) {
    if (i === 0) joined = segments[i];
    else if (segments[i].startsWith('\n')) joined += segments[i];
    else joined += ' ' + segments[i];
  }

  return { value: coercePlainScalar(joined, lineNo, false), nextIdx: idx };
}

function skipIgnorableLines(lines, startIdx) {
  let idx = startIdx;
  while (idx < lines.length && isBlankOrCommentLine(lines[idx], idx + 2)) {
    idx++;
  }
  return idx;
}

function parseBlockNode(lines, startIdx, expectedIndent) {
  const idx = skipIgnorableLines(lines, startIdx);
  if (idx >= lines.length) {
    return { value: null, nextIdx: idx };
  }
  const line = lines[idx];
  const lineNo = idx + 2;
  const ind = countLeadingSpaces(line, lineNo);
  if (ind < expectedIndent) {
    return { value: null, nextIdx: idx };
  }
  const trimmed = line.slice(ind);
  if (trimmed === '-' || trimmed.startsWith('- ') || trimmed.startsWith('-\t')) {
    if (trimmed.startsWith('-\t')) {
      throw new Error(`YAML syntax error at line ${lineNo}: tab after '-' is forbidden`);
    }
    return parseBlockSequence(lines, idx, ind);
  }
  if (findMappingKeySplit(trimmed, lineNo) !== null) {
    return parseBlockMapping(lines, idx, ind);
  }
  return parseInlineOrContinuationValue(lines, idx, trimmed, expectedIndent);
}

function parseBlockSequence(lines, startIdx, seqIndent) {
  const arr = [];
  let idx = startIdx;

  while (idx < lines.length) {
    idx = skipIgnorableLines(lines, idx);
    if (idx >= lines.length) break;

    const line = lines[idx];
    const lineNo = idx + 2;
    const ind = countLeadingSpaces(line, lineNo);
    if (ind < seqIndent) break;
    if (ind > seqIndent) {
      throw new Error(`YAML syntax error at line ${lineNo}: unexpected indentation in block sequence`);
    }

    const trimmed = line.slice(ind);
    if (trimmed.startsWith('-\t')) {
      throw new Error(`YAML syntax error at line ${lineNo}: tab after '-' is forbidden`);
    }
    if (trimmed !== '-' && !trimmed.startsWith('- ')) {
      break;
    }

    const afterDash = trimmed === '-' ? '' : trimmed.slice(2);
    const cleanedAfterDash = stripInlineYamlComment(afterDash).trim();

    if (cleanedAfterDash === '') {
      const nextNonBlank = skipIgnorableLines(lines, idx + 1);
      if (nextNonBlank >= lines.length) {
        arr.push(null);
        idx = nextNonBlank;
        continue;
      }
      const nextInd = countLeadingSpaces(lines[nextNonBlank], nextNonBlank + 2);
      if (nextInd <= seqIndent) {
        arr.push(null);
        idx = nextNonBlank;
        continue;
      }
      const child = parseBlockNode(lines, nextNonBlank, seqIndent + 1);
      arr.push(child.value);
      idx = child.nextIdx;
      continue;
    }

    const inlineSplit = findMappingKeySplit(afterDash.replace(/^[ ]+/, ''), lineNo);
    if (inlineSplit !== null) {
      const leadSpacesAfterDash = afterDash.length - afterDash.replace(/^[ ]+/, '').length;
      const itemMapIndent = seqIndent + 2 + leadSpacesAfterDash;
      const virtualFirstLine = ' '.repeat(itemMapIndent) + afterDash.replace(/^[ ]+/, '');
      const virtualLines = lines.slice();
      virtualLines[idx] = virtualFirstLine;
      const childMap = parseBlockMapping(virtualLines, idx, itemMapIndent);
      arr.push(childMap.value);
      idx = childMap.nextIdx;
      continue;
    }

    const valRes = parseInlineOrContinuationValue(lines, idx, afterDash, seqIndent + 1);
    arr.push(valRes.value);
    idx = valRes.nextIdx;
  }

  return { value: arr, nextIdx: idx };
}

function parseBlockMapping(lines, startIdx, mapIndent) {
  const map = Object.create(null);
  let idx = startIdx;

  while (idx < lines.length) {
    idx = skipIgnorableLines(lines, idx);
    if (idx >= lines.length) break;

    const line = lines[idx];
    const lineNo = idx + 2;
    const ind = countLeadingSpaces(line, lineNo);
    if (ind < mapIndent) break;
    if (ind > mapIndent) {
      throw new Error(`YAML syntax error at line ${lineNo}: unexpected indentation (${ind} > ${mapIndent})`);
    }

    const trimmed = line.slice(ind);
    const split = findMappingKeySplit(trimmed, lineNo);
    if (!split) {
      throw new Error(`YAML syntax error at line ${lineNo}: expected mapping 'key: value'`);
    }

    const { key, rawRest } = split;
    if (Object.prototype.hasOwnProperty.call(map, key)) {
      throw new Error(`YAML syntax error at line ${lineNo}: duplicate mapping key '${key}'`);
    }

    const restNoComment = stripInlineYamlComment(rawRest);
    if (restNoComment.trim() === '') {
      if (rawRest.includes('\t')) {
        throw new Error(`YAML syntax error at line ${lineNo}: tab character after ':' is forbidden`);
      }
      const nextIdx = skipIgnorableLines(lines, idx + 1);
      if (nextIdx >= lines.length) {
        map[key] = null;
        idx = nextIdx;
        continue;
      }
      const nextLineNo = nextIdx + 2;
      const nextInd = countLeadingSpaces(lines[nextIdx], nextLineNo);
      if (nextInd < mapIndent) {
        map[key] = null;
        idx = nextIdx;
        continue;
      }
      if (nextInd === mapIndent) {
        const nextTrim = lines[nextIdx].slice(nextInd);
        if (nextTrim === '-' || nextTrim.startsWith('- ') || nextTrim.startsWith('-\t')) {
          const seqRes = parseBlockSequence(lines, nextIdx, mapIndent);
          map[key] = seqRes.value;
          idx = seqRes.nextIdx;
          continue;
        }
        map[key] = null;
        idx = nextIdx;
        continue;
      }
      const childRes = parseBlockNode(lines, nextIdx, mapIndent + 1);
      map[key] = childRes.value;
      idx = childRes.nextIdx;
      continue;
    }

    const valRes = parseInlineOrContinuationValue(lines, idx, rawRest, mapIndent + 1);
    map[key] = valRes.value;
    idx = valRes.nextIdx;
  }

  return { value: { ...map }, nextIdx: idx };
}

// --- Markdown Frontmatter Fence & Document Helpers ---

function extractFrontmatterFence(markdownText) {
  if (typeof markdownText !== 'string') {
    throw new Error('frontmatter input must be a string');
  }
  const normalized = markdownText.replace(/\r\n/g, '\n');
  if (!/^---[ \t]*\n/.test(normalized)) {
    return {
      found: false,
      unclosed: false,
      reason: 'missing opening --- frontmatter fence on line 1',
      normalized,
    };
  }
  const emptyMatch = /^---[ \t]*\n---[ \t]*(?:\n([\s\S]*)|$)/.exec(normalized);
  if (emptyMatch) {
    return {
      found: true,
      rawFrontmatter: '',
      body: emptyMatch[1] || '',
      normalized,
    };
  }
  const fenceMatch = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n([\s\S]*)|$)/.exec(normalized);
  if (fenceMatch) {
    return {
      found: true,
      rawFrontmatter: fenceMatch[1],
      body: fenceMatch[2] || '',
      normalized,
    };
  }
  return {
    found: false,
    unclosed: true,
    reason: 'unclosed --- frontmatter fence',
    normalized,
  };
}

function parseYamlMappingBody(yamlBody) {
  const lines = yamlBody === '' ? [] : yamlBody.split('\n');
  const firstIdx = skipIgnorableLines(lines, 0);
  if (firstIdx >= lines.length) {
    throw new Error('frontmatter must be a non-empty YAML mapping');
  }

  const firstIndent = countLeadingSpaces(lines[firstIdx], firstIdx + 2);
  const firstTrim = lines[firstIdx].slice(firstIndent);
  if (
    firstTrim === '-' ||
    firstTrim.startsWith('- ') ||
    firstTrim.startsWith('[') ||
    findMappingKeySplit(firstTrim, firstIdx + 2) === null
  ) {
    throw new Error('frontmatter must be a YAML mapping at root');
  }

  const parsed = parseBlockMapping(lines, firstIdx, firstIndent);
  const trailingIdx = skipIgnorableLines(lines, parsed.nextIdx);
  if (trailingIdx < lines.length) {
    throw new Error(`YAML syntax error at line ${trailingIdx + 2}: unexpected trailing content`);
  }

  return parsed.value;
}

function parseFrontmatterYaml(markdownText) {
  const fence = extractFrontmatterFence(markdownText);
  if (!fence.found) {
    throw new Error(fence.reason);
  }
  return parseYamlMappingBody(fence.rawFrontmatter);
}

function splitFrontmatterDocument(markdownText, fileLabel = 'document', options = {}) {
  let label = fileLabel;
  let opts = options;
  if (typeof fileLabel === 'object' && fileLabel !== null) {
    opts = fileLabel;
    label = 'document';
  }
  if (label === null || label === undefined) {
    label = 'document';
  }
  const normalizedOpts = opts && typeof opts === 'object' ? opts : {};
  const strict = normalizedOpts.strict !== false;
  const fence = extractFrontmatterFence(markdownText);

  if (!fence.found) {
    if (!strict) {
      return {
        frontmatter: null,
        body: fence.normalized.trim(),
        rawFrontmatter: '',
      };
    }
    if (fence.unclosed) {
      throw new Error(`Invalid YAML frontmatter in ${label}: ${fence.reason}`);
    }
    throw new Error(`Missing YAML frontmatter in ${label}`);
  }

  try {
    const frontmatter = parseYamlMappingBody(fence.rawFrontmatter);
    return {
      frontmatter,
      body: fence.body.trim(),
      rawFrontmatter: fence.rawFrontmatter,
    };
  } catch (err) {
    if (!strict) {
      return {
        frontmatter: null,
        body: fence.body.trim(),
        rawFrontmatter: fence.rawFrontmatter,
      };
    }
    const detail = err && err.message ? err.message : String(err);
    throw new Error(`Invalid YAML frontmatter in ${label}: ${detail}`);
  }
}

function stripFrontmatter(markdownText) {
  const fence = extractFrontmatterFence(markdownText);
  if (!fence.found) {
    return fence.normalized.trim();
  }
  return fence.body.trim();
}

// --- Deterministic YAML Serializer ---

const YAML_UNSAFE_DOUBLE_QUOTED_RE = /[\x7f-\x9f\u2028\u2029\ufffe\uffff]/g;
const YAML_DISALLOWED_BLOCK_SCALAR_CHAR_RE = /[\r\t\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029\ufffe\uffff]/;
const YAML_DISALLOWED_PASSTHROUGH_CHAR_RE = /[\r\n\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029\ufffe\uffff]/;
const YAML_RESERVED_KEY_RE = /^(?:true|false|null|yes|no|on|off|y|n)$/i;

// JSON.stringify escapes '"', '\\', C0 controls (U+0000..U+001F), and lone surrogates,
// but leaves DEL (U+007F), C1 controls including NEL (U+0080..U+009F), YAML 1.1 line
// breaks LS/PS (U+2028/U+2029), and YAML 1.2 noncharacters (U+FFFE/U+FFFF) raw.
// Escape those as \uXXXX so double-quoted scalars are safe across YAML 1.1 and 1.2 loaders.
function quoteYamlString(str) {
  return JSON.stringify(str).replace(
    YAML_UNSAFE_DOUBLE_QUOTED_RE,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
}

function formatYamlKey(key) {
  return /^[A-Za-z_][A-Za-z0-9_-]*$/.test(key) && !YAML_RESERVED_KEY_RE.test(key)
    ? key
    : quoteYamlString(key);
}

// NOTE: `{ __rawYaml }` and `{ __jsExpr }` are trusted compiler AST markers (e.g. for
// Cordis `!!js` configuration expressions). Callers serializing untrusted external objects
// toward tag-evaluating YAML loaders must schema-filter inputs before calling `dumpYaml`.
function isRawYamlPassthrough(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const keys = Object.keys(val);
  if (keys.length !== 1) return false;
  return (
    (keys[0] === '__rawYaml' && typeof val.__rawYaml === 'string') ||
    (keys[0] === '__jsExpr' && typeof val.__jsExpr === 'string')
  );
}

function renderPassthrough(val) {
  const isRaw = typeof val.__rawYaml === 'string';
  const field = isRaw ? '__rawYaml' : '__jsExpr';
  const expr = isRaw ? val.__rawYaml : val.__jsExpr;
  if (expr.trim().length === 0) {
    throw new RangeError(`Invalid ${field} passthrough: expression must not be empty or whitespace-only`);
  }
  if (YAML_DISALLOWED_PASSTHROUGH_CHAR_RE.test(expr)) {
    throw new RangeError(
      `Invalid ${field} passthrough: embedded line breaks and non-printable characters are forbidden`
    );
  }
  return isRaw ? expr : `!!js ${expr}`;
}

function yamlScalar(val) {
  if (val === null || val === undefined) return 'null';
  if (typeof val === 'boolean') return String(val);
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) {
      throw new TypeError(`Unsupported non-finite YAML number: ${val}`);
    }
    return Object.is(val, -0) ? '0' : String(val);
  }
  if (typeof val === 'string') return quoteYamlString(val);
  throw new TypeError(`Unsupported YAML scalar: ${typeof val}`);
}

// Only emit literal block scalars (`|-` / `|`) when round-trip fidelity is guaranteed
// without explicit indentation indicators or escape sequences.
function canUseLiteralBlockScalar(str) {
  if (!str.includes('\n')) return false;
  if (YAML_DISALLOWED_BLOCK_SCALAR_CHAR_RE.test(str)) return false;
  if (str.endsWith('\n\n')) return false;
  const trimmedTrailing = str.endsWith('\n') ? str.slice(0, -1) : str;
  if (trimmedTrailing.length === 0 || /^\n+$/.test(trimmedTrailing)) return false;
  const firstNonEmpty = trimmedTrailing.split('\n').find((line) => line.length > 0);
  if (!firstNonEmpty || firstNonEmpty.startsWith(' ')) return false;
  return true;
}

function dumpYamlNode(val, indent = 0) {
  const pad = ' '.repeat(indent);
  if (isRawYamlPassthrough(val)) {
    return renderPassthrough(val);
  }
  if (val === null || typeof val !== 'object') {
    return yamlScalar(val);
  }
  if (Array.isArray(val)) {
    if (val.length === 0) return '[]';
    const lines = [];
    for (const item of val) {
      if (item !== null && typeof item === 'object' && !isRawYamlPassthrough(item)) {
        if (Array.isArray(item)) {
          if (item.length === 0) {
            lines.push(`${pad}- []`);
          } else {
            // Place non-empty nested sequences on the next indented line so strict
            // block sequence parsers round-trip them without `- -` ambiguity.
            lines.push(`${pad}-\n${dumpYamlNode(item, indent + 2)}`);
          }
        } else {
          const entries = Object.entries(item).filter(([, v]) => v !== undefined);
          if (entries.length === 0) {
            lines.push(`${pad}- {}`);
          } else {
            const [firstKey, firstVal] = entries[0];
            const firstRendered = renderKeyValue(firstKey, firstVal, indent + 2);
            lines.push(`${pad}- ${firstRendered.trimStart()}`);
            for (let i = 1; i < entries.length; i += 1) {
              const [k, v] = entries[i];
              lines.push(renderKeyValue(k, v, indent + 2));
            }
          }
        }
      } else {
        lines.push(`${pad}- ${dumpYamlNode(item, indent + 2)}`);
      }
    }
    return lines.join('\n');
  }

  const entries = Object.entries(val).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return '{}';
  return entries.map(([k, v]) => renderKeyValue(k, v, indent)).join('\n');
}

function renderKeyValue(key, val, indent) {
  const pad = ' '.repeat(indent);
  const safeKey = formatYamlKey(key);
  if (typeof val === 'string' && canUseLiteralBlockScalar(val)) {
    const hasTrailingNewline = val.endsWith('\n');
    const clean = hasTrailingNewline ? val.slice(0, -1) : val;
    const header = hasTrailingNewline ? '|' : '|-';
    const body = clean
      .split('\n')
      .map((line) => (line.length > 0 ? `${' '.repeat(indent + 2)}${line}` : ''))
      .join('\n');
    return `${pad}${safeKey}: ${header}\n${body}`;
  }
  if (val !== null && typeof val === 'object' && !isRawYamlPassthrough(val)) {
    if (Array.isArray(val)) {
      if (val.length === 0) return `${pad}${safeKey}: []`;
      return `${pad}${safeKey}:\n${dumpYamlNode(val, indent + 2)}`;
    }
    const entries = Object.entries(val).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return `${pad}${safeKey}: {}`;
    return `${pad}${safeKey}:\n${dumpYamlNode(val, indent + 2)}`;
  }
  return `${pad}${safeKey}: ${dumpYamlNode(val, indent + 2)}`;
}

function dumpYaml(value) {
  return dumpYamlNode(value, 0);
}

module.exports = {
  parseFrontmatterYaml,
  splitFrontmatterDocument,
  stripFrontmatter,
  dumpYaml,
  dumpYamlNode,
};
