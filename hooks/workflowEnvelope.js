'use strict';

/**
 * Order-independent codec for PTC workflow step prompt envelopes:
 *   <!--mitosis-preset:<preset>-->
 *   <!--mitosis-disallow:<tool1,tool2>-->
 *   <!--mitosis-thread:<threadKey>-->
 *   <!--mitosis-io:<escapedJson>-->
 *   [Specialist role: <role>] <brief>
 *   [Tool boundary] <note>
 *
 *   <dynamic prompt>
 *   <!--mitosis-thread-context-->
 *   <static thread context>
 *
 * Zero external dependencies. Shared by Node host mechanical-IO handlers,
 * the DSH bundle compiler, and the DSH subagent preset/resume router.
 */

const PRESET_HEADER_PREFIX = '<!--mitosis-preset:';
const DISALLOW_HEADER_PREFIX = '<!--mitosis-disallow:';
const THREAD_HEADER_PREFIX = '<!--mitosis-thread:';
const IO_HEADER_PREFIX = '<!--mitosis-io:';
const HEADER_SUFFIX = '-->';
const THREAD_CONTEXT_MARKER = '<!--mitosis-thread-context-->';
const THREAD_CONTEXT_CUT = '\n<!--mitosis-thread-context-->\n';

const PRESET_TOKEN_RE = /^mitosis-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DISALLOW_TOKEN_RE = /^[a-z0-9][a-z0-9_.-]*$/;
// Thread keys carry in-memory session-seed identifiers such as `repowiki:${job.path}` where
// normalized wiki page paths legitimately contain `--`, `+`, spaces, and Unicode/CJK segments.
// Forbid control/line-break characters, `<`/`>`/`\` (making `-->` or nested `<!--` impossible),
// leading/trailing whitespace, and `..` traversal tokens.
const THREAD_FORBIDDEN_CHAR_RE = /[\x00-\x1f\x7f-\x9f<>\\\u{2028}\u{2029}]/u;
const ROLE_LINE_RE = /^\[Specialist role:[^\r\n\]]*\][^\r\n]*$/;
const BOUNDARY_LINE_RE = /^\[Tool boundary\][^\r\n]*$/;
const BLANK_LINE_PREFIX_RE = /^(?:[ \t]*\r?\n)+/;
const CONTEXT_CUT_LINE_RE = /(^|\r?\n)<!--mitosis-thread-context-->(\r?\n|$)/;

function isValidPresetToken(token) {
  return typeof token === 'string' && token.length <= 80 && PRESET_TOKEN_RE.test(token);
}

function isValidDisallowToken(token) {
  return (
    typeof token === 'string' &&
    token.length >= 1 &&
    token.length <= 64 &&
    !token.includes('--') &&
    DISALLOW_TOKEN_RE.test(token)
  );
}

function isValidThreadToken(token) {
  return (
    typeof token === 'string' &&
    token.length >= 1 &&
    token.length <= 200 &&
    token === token.trim() &&
    !token.includes('..') &&
    !THREAD_FORBIDDEN_CHAR_RE.test(token)
  );
}

/**
 * Iterative 3-color DFS over an `io` payload graph:
 * - state 1 (active ancestor): detects circular references in O(V + E) time even when `toJSON` is present.
 * - state 2 (completed node): memoizes shared-reference DAG subgraphs so diamond DAGs stay linear.
 * - rejects own `__proto__` properties on any reachable object.
 */
function inspectIoGraph(root) {
  const color = new Map();
  const stack = [{ node: root, exit: false }];
  while (stack.length > 0) {
    const frame = stack.pop();
    const cur = frame.node;
    if (!cur || typeof cur !== 'object') continue;
    if (frame.exit) {
      color.set(cur, 2);
      continue;
    }
    const state = color.get(cur);
    if (state === 1) return 'cycle';
    if (state === 2) continue;
    if (Object.prototype.hasOwnProperty.call(cur, '__proto__')) return 'proto';
    color.set(cur, 1);
    stack.push({ node: cur, exit: true });
    if (Array.isArray(cur)) {
      for (let i = 0; i < cur.length; i += 1) {
        const child = cur[i];
        if (child && typeof child === 'object') {
          const childState = color.get(child);
          if (childState === 1) return 'cycle';
          if (childState !== 2) stack.push({ node: child, exit: false });
        }
      }
    } else {
      for (const key of Object.keys(cur)) {
        const child = cur[key];
        if (child && typeof child === 'object') {
          const childState = color.get(child);
          if (childState === 1) return 'cycle';
          if (childState !== 2) stack.push({ node: child, exit: false });
        }
      }
    }
  }
  return 'ok';
}

function isPlainObjectRoot(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

function isPlainIoObject(value) {
  return isPlainObjectRoot(value) && inspectIoGraph(value) === 'ok';
}

function escapeEnvelopeJson(jsonText) {
  return String(jsonText).replace(/-->/g, '--\\u003e');
}

function parseDisallowCsvStrict(csv) {
  if (typeof csv !== 'string' || csv.length === 0 || csv.length > 512) return null;
  const parts = csv.split(',');
  const out = [];
  const seen = new Set();
  for (const part of parts) {
    if (!isValidDisallowToken(part)) return null;
    if (!seen.has(part)) {
      seen.add(part);
      out.push(part);
    }
  }
  return out.length > 0 ? out : null;
}

function normalizeDisallowInput(disallow) {
  if (disallow === undefined || disallow === null || disallow === '') return [];
  let rawItems;
  if (typeof disallow === 'string') {
    rawItems = disallow
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  } else if (Array.isArray(disallow)) {
    rawItems = disallow;
  } else {
    throw new TypeError('Invalid mitosis disallow option: expected string or string[]');
  }
  const out = [];
  const seen = new Set();
  for (const item of rawItems) {
    if (typeof item !== 'string') {
      throw new TypeError('Invalid mitosis disallow token: expected string');
    }
    const normalized = item.trim().toLowerCase();
    if (!normalized) continue;
    if (!isValidDisallowToken(normalized)) {
      throw new Error(`Invalid mitosis disallow token: ${item}`);
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out;
}

function formatRoleBrief(roleBrief) {
  if (roleBrief === undefined || roleBrief === null || roleBrief === '') return null;
  if (typeof roleBrief === 'object' && !Array.isArray(roleBrief)) {
    const role = typeof roleBrief.role === 'string' ? roleBrief.role.trim() : '';
    const brief = typeof roleBrief.brief === 'string' ? roleBrief.brief.trim() : '';
    if (!role || !brief) return null;
    if (/[\r\n\]]/.test(role) || /[\r\n]/.test(brief)) {
      throw new Error('Invalid roleBrief: newlines and closing brackets in role key are forbidden');
    }
    return `[Specialist role: ${role}] ${brief}`;
  }
  if (typeof roleBrief === 'string') {
    const trimmed = roleBrief.trim();
    if (!trimmed) return null;
    if (/[\r\n]/.test(trimmed)) {
      throw new Error('Invalid roleBrief: single-line prefix required');
    }
    return trimmed.startsWith('[Specialist role:') ? trimmed : `[Specialist role: ${trimmed}]`;
  }
  throw new TypeError('Invalid roleBrief option');
}

function formatToolBoundaryNote(toolBoundaryNote) {
  if (toolBoundaryNote === undefined || toolBoundaryNote === null || toolBoundaryNote === '') {
    return null;
  }
  if (Array.isArray(toolBoundaryNote)) {
    const items = toolBoundaryNote
      .map((t) => (typeof t === 'string' ? t.trim() : ''))
      .filter(Boolean);
    if (items.length === 0) return null;
    if (items.some((t) => /[\r\n]/.test(t))) {
      throw new Error('Invalid toolBoundaryNote: newlines in tool names are forbidden');
    }
    return `[Tool boundary] Do NOT invoke or simulate disallowed tools: ${items.join(', ')}.`;
  }
  if (typeof toolBoundaryNote === 'string') {
    const trimmed = toolBoundaryNote.trim();
    if (!trimmed) return null;
    if (/[\r\n]/.test(trimmed)) {
      throw new Error('Invalid toolBoundaryNote: single-line prefix required');
    }
    return trimmed.startsWith('[Tool boundary]') ? trimmed : `[Tool boundary] ${trimmed}`;
  }
  throw new TypeError('Invalid toolBoundaryNote option');
}

function parseIoPayloadStrict(jsonSlice) {
  if (typeof jsonSlice !== 'string' || jsonSlice.length === 0 || jsonSlice.includes(HEADER_SUFFIX)) {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(jsonSlice);
  } catch {
    return null;
  }
  return isPlainIoObject(parsed) ? parsed : null;
}

/**
 * Splits leading `[Specialist role: ...]` and `[Tool boundary] ...` preamble lines from `text`
 * whether or not a trailing newline follows the final preamble line (for example when `before`
 * immediately precedes an adjacent `\n<!--mitosis-thread-context-->` cut with no blank line).
 */
function splitLeadingRoleAndBoundaryLines(text) {
  const roleLines = [];
  const boundaryLines = [];
  let pos = 0;

  while (pos < text.length) {
    const nlIdx = text.indexOf('\n', pos);
    const lineEnd =
      nlIdx === -1 ? text.length : nlIdx > pos && text[nlIdx - 1] === '\r' ? nlIdx - 1 : nlIdx;
    const line = text.slice(pos, lineEnd);
    if (ROLE_LINE_RE.test(line)) {
      roleLines.push(line);
    } else if (BOUNDARY_LINE_RE.test(line)) {
      boundaryLines.push(line);
    } else {
      break;
    }
    pos = nlIdx === -1 ? text.length : nlIdx + 1;
  }

  if (roleLines.length === 0 && boundaryLines.length === 0) {
    return { hasPreamble: false, roleLines, boundaryLines, rest: text };
  }

  const rest = text.slice(pos).replace(BLANK_LINE_PREFIX_RE, '');
  return { hasPreamble: true, roleLines, boundaryLines, rest };
}

function locateContextCut(body) {
  const match = CONTEXT_CUT_LINE_RE.exec(body);
  if (!match) return null;
  const leadBreak = match[1];
  const trailBreak = match[2];
  const before = body.slice(0, match.index);
  const after = body.slice(match.index + match[0].length);
  let withoutMarker;
  if (leadBreak && trailBreak) {
    // Replace `\n<!--mitosis-thread-context-->\n` with `\n` so blank-line paragraph
    // boundaries (`\n\n<!--mitosis-thread-context-->\n`) and single-line breaks both stay intact.
    withoutMarker = before + leadBreak + after;
  } else {
    withoutMarker = before + after;
  }
  const dynamicDelta = splitLeadingRoleAndBoundaryLines(before).rest.trim();
  return {
    before,
    after,
    withoutMarker,
    dynamicDelta,
  };
}

/**
 * Decodes leading `<!--mitosis-(preset|disallow|thread|io):...-->` envelope headers in any order.
 *
 * Security & framing invariant: the header block is the maximal contiguous prefix of distinct,
 * syntactically valid `<!--mitosis-*-->` lines at offset 0. Scanning stops at the first non-header,
 * malformed token, or duplicate header kind so untrusted body lines can neither throw exceptions
 * nor override outer compiler headers.
 */
function decodeStepEnvelope(rawPrompt) {
  if (typeof rawPrompt !== 'string') {
    return {
      preset: null,
      disallow: [],
      threadKey: null,
      ioPayload: null,
      body: '',
      dynamicPromptBeforeCut: null,
      hasContextCut: false,
    };
  }

  let preset = null;
  let disallow = [];
  let threadKey = null;
  let ioPayload = null;
  const seenKinds = new Set();
  let pos = 0;

  while (pos < rawPrompt.length && seenKinds.size < 4) {
    if (!rawPrompt.startsWith('<!--mitosis-', pos)) break;
    const nlIdx = rawPrompt.indexOf('\n', pos);
    const lineEnd =
      nlIdx === -1 ? rawPrompt.length : nlIdx > pos && rawPrompt[nlIdx - 1] === '\r' ? nlIdx - 1 : nlIdx;
    const line = rawPrompt.slice(pos, lineEnd);
    const nextPos = nlIdx === -1 ? rawPrompt.length : nlIdx + 1;
    if (!line.endsWith(HEADER_SUFFIX)) break;

    if (line.startsWith(PRESET_HEADER_PREFIX)) {
      if (seenKinds.has('preset')) break;
      const token = line.slice(PRESET_HEADER_PREFIX.length, line.length - HEADER_SUFFIX.length);
      if (!isValidPresetToken(token)) break;
      preset = token;
      seenKinds.add('preset');
      pos = nextPos;
      continue;
    }

    if (line.startsWith(DISALLOW_HEADER_PREFIX)) {
      if (seenKinds.has('disallow')) break;
      const csv = line.slice(DISALLOW_HEADER_PREFIX.length, line.length - HEADER_SUFFIX.length);
      const parsedDisallow = parseDisallowCsvStrict(csv);
      if (!parsedDisallow) break;
      disallow = parsedDisallow;
      seenKinds.add('disallow');
      pos = nextPos;
      continue;
    }

    if (line.startsWith(THREAD_HEADER_PREFIX)) {
      if (seenKinds.has('thread')) break;
      const token = line.slice(THREAD_HEADER_PREFIX.length, line.length - HEADER_SUFFIX.length);
      if (!isValidThreadToken(token)) break;
      threadKey = token;
      seenKinds.add('thread');
      pos = nextPos;
      continue;
    }

    if (line.startsWith(IO_HEADER_PREFIX)) {
      if (seenKinds.has('io')) break;
      const jsonSlice = line.slice(IO_HEADER_PREFIX.length, line.length - HEADER_SUFFIX.length);
      const parsedIo = parseIoPayloadStrict(jsonSlice);
      if (!parsedIo) break;
      ioPayload = parsedIo;
      seenKinds.add('io');
      pos = nextPos;
      continue;
    }

    break;
  }

  const body = rawPrompt.slice(pos);
  const cut = locateContextCut(body);

  return {
    preset,
    disallow,
    threadKey,
    ioPayload,
    body,
    dynamicPromptBeforeCut: cut ? cut.dynamicDelta : null,
    hasContextCut: Boolean(cut),
  };
}

/**
 * Deterministically serializes workflow step headers, optional specialist/tool-boundary prefixes,
 * and prompt body.
 *
 * Trust & framing invariants:
 * - Trusted two-stage compiler wrapping (`hoistInnerHeaders !== false`, default `true`) hoists any
 *   valid leading `<!--mitosis-*-->` headers already present on `prompt` into the canonical top
 *   header block above `[Specialist role: ...]` / `[Tool boundary]` lines, unless a field is
 *   explicitly suppressed with `null` (`io: null`, `thread: null`, `preset: null`, `disallow: null`).
 * - Untrusted prompt wrapping (`hoistInnerHeaders: false`) never inspects or hoists inner headers.
 * - Whenever the resulting `promptBody` still starts with `<!--mitosis-` (with no role/boundary
 *   preamble separating it from the header block), a blank-line separator is emitted so
 *   `decodeStepEnvelope` / `parseMechanicalOpHeader` never parse unhoisted body lines as headers.
 */
function encodeStepEnvelope(spec = {}) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new TypeError('encodeStepEnvelope requires an options object');
  }
  if (spec.hoistInnerHeaders !== undefined && typeof spec.hoistInnerHeaders !== 'boolean') {
    throw new TypeError('Invalid hoistInnerHeaders option: expected boolean');
  }

  const hoistInner = spec.hoistInnerHeaders !== false;
  const rawPrompt = spec.prompt === undefined || spec.prompt === null ? '' : String(spec.prompt);
  const inner =
    hoistInner && rawPrompt.startsWith('<!--mitosis-') ? decodeStepEnvelope(rawPrompt) : null;

  let finalPreset = null;
  if (spec.preset !== undefined && spec.preset !== null && spec.preset !== '') {
    if (!isValidPresetToken(spec.preset)) {
      throw new Error(`Invalid mitosis preset token: ${String(spec.preset)}`);
    }
    finalPreset = spec.preset;
  } else if (spec.preset !== null && inner && inner.preset) {
    finalPreset = inner.preset;
  }

  const explicitDisallow = normalizeDisallowInput(spec.disallow);
  const finalDisallow =
    explicitDisallow.length > 0
      ? explicitDisallow
      : spec.disallow !== null && inner && inner.disallow.length > 0
        ? inner.disallow
        : [];

  let finalThread = null;
  if (spec.thread !== undefined && spec.thread !== null && spec.thread !== '') {
    if (!isValidThreadToken(spec.thread)) {
      throw new Error(`Invalid mitosis thread token: ${String(spec.thread)}`);
    }
    finalThread = spec.thread;
  } else if (spec.thread !== null && inner && inner.threadKey) {
    finalThread = inner.threadKey;
  }

  let finalIo = null;
  if (spec.io !== undefined && spec.io !== null) {
    if (!isPlainObjectRoot(spec.io)) {
      throw new TypeError('Invalid mitosis io payload: expected plain JSON object');
    }
    const graphStatus = inspectIoGraph(spec.io);
    if (graphStatus === 'cycle') {
      throw new TypeError('Invalid mitosis io payload: circular reference in io object');
    }
    if (graphStatus !== 'ok') {
      throw new TypeError('Invalid mitosis io payload: forbidden __proto__ property');
    }
    finalIo = spec.io;
  } else if (spec.io !== null && inner && inner.ioPayload) {
    finalIo = inner.ioPayload;
  }

  const rolePrefix = formatRoleBrief(spec.roleBrief);
  const boundaryPrefix = formatToolBoundaryNote(spec.toolBoundaryNote);
  let promptBody = inner ? inner.body : rawPrompt;

  if (rolePrefix || boundaryPrefix) {
    const split = splitLeadingRoleAndBoundaryLines(promptBody);
    const addRole = Boolean(rolePrefix && !split.roleLines.includes(rolePrefix));
    const addBoundary = Boolean(boundaryPrefix && !split.boundaryLines.includes(boundaryPrefix));
    if (addRole || addBoundary) {
      const finalRoles = addRole ? [rolePrefix, ...split.roleLines] : split.roleLines;
      const finalBoundaries = addBoundary
        ? [...split.boundaryLines, boundaryPrefix]
        : split.boundaryLines;
      const prefixes = [...finalRoles, ...finalBoundaries];
      promptBody =
        split.rest.length > 0 ? `${prefixes.join('\n')}\n\n${split.rest}` : prefixes.join('\n');
    }
  }

  const headers = [];
  if (finalPreset) headers.push(`${PRESET_HEADER_PREFIX}${finalPreset}${HEADER_SUFFIX}`);
  if (finalDisallow.length > 0) {
    headers.push(`${DISALLOW_HEADER_PREFIX}${finalDisallow.join(',')}${HEADER_SUFFIX}`);
  }
  if (finalThread) headers.push(`${THREAD_HEADER_PREFIX}${finalThread}${HEADER_SUFFIX}`);
  if (finalIo) {
    headers.push(`${IO_HEADER_PREFIX}${escapeEnvelopeJson(JSON.stringify(finalIo))}${HEADER_SUFFIX}`);
  }

  if (promptBody.startsWith('<!--mitosis-')) {
    return headers.length > 0 ? `${headers.join('\n')}\n\n${promptBody}` : `\n${promptBody}`;
  }

  return headers.length > 0 ? `${headers.join('\n')}\n${promptBody}` : promptBody;
}

function resolveResumedFlag(options) {
  if (options === undefined) return true;
  if (typeof options === 'boolean') return options;
  if (options && typeof options === 'object') {
    if (typeof options.resumed === 'boolean') return options.resumed;
    if (typeof options.hasSeed === 'boolean') return options.hasSeed;
    if (typeof options.initialTurn === 'boolean') return !options.initialTurn;
  }
  return true;
}

/**
 * Strips the repeated static suffix after `\n<!--mitosis-thread-context-->\n` (plus repeated
 * leading `[Specialist role: ...]` / `[Tool boundary] ...` lines) when resuming from a cached
 * thread seed (`resumed = true`, default), or removes only the cut marker line on an initial
 * turn / seed miss (`resumed = false`).
 */
function stripThreadContextSection(body, options) {
  if (typeof body !== 'string') return '';
  const cut = locateContextCut(body);
  if (!cut) return body;
  const resumed = resolveResumedFlag(options);
  if (resumed && cut.dynamicDelta.length > 0) {
    return cut.dynamicDelta;
  }
  return cut.withoutMarker;
}

module.exports = {
  PRESET_HEADER_PREFIX,
  DISALLOW_HEADER_PREFIX,
  THREAD_HEADER_PREFIX,
  IO_HEADER_PREFIX,
  HEADER_SUFFIX,
  THREAD_CONTEXT_MARKER,
  THREAD_CONTEXT_CUT,
  isValidPresetToken,
  isValidDisallowToken,
  isValidThreadToken,
  escapeEnvelopeJson,
  encodeStepEnvelope,
  decodeStepEnvelope,
  stripThreadContextSection,
};
