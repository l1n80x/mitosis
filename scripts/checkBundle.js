#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 l1n80x
// Validate the shipped Mitosis workflow bundle without traversing reference repositories.

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const DEFAULT_SURFACE_CATALOG = require('./surfaceCatalog');
const ALLOWED_PLUGIN_KEYS = new Set([
  'name',
  'version',
  'description',
  'author',
  'license',
  'repository',
  'homepage',
  'skills',
  'hooks',
]);

const CLAUDE_HOOK_EVENTS = new Set([
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PermissionRequest',
  'PostToolUse',
  'PostToolUseFailure',
  'Notification',
  'SubagentStart',
  'Stop',
  'SubagentStop',
  'PreCompact',
  'InstructionsLoaded',
  'TeammateIdle',
  'TaskCompleted',
  'ConfigChange',
  'WorktreeCreate',
  'WorktreeRemove',
  'SessionEnd',
]);
const EVENTS_WITHOUT_MATCHER = new Set(['UserPromptSubmit', 'Notification', 'Stop', 'SubagentStop']);
const EVENTS_REQUIRING_MATCHER = new Set(['PreToolUse', 'PermissionRequest', 'PostToolUse', 'PostToolUseFailure']);
const CLAUDE_CODEX_ROOT_KEYS = new Set(['hooks']);
const QODER_ROOT_KEYS = new Set(['_comment', 'hooks']);
const HOOK_GROUP_KEYS = new Set(['matcher', 'hooks']);
const CLAUDE_QODER_HANDLER_KEYS = new Set(['type', 'command', 'timeout', 'statusMessage', 'async']);

const COPILOT_ROOT_KEYS = new Set(['version', 'hooks']);
const COPILOT_HOOK_EVENTS = new Set([
  'sessionStart',
  'sessionEnd',
  'userPromptSubmitted',
  'preToolUse',
  'postToolUse',
  'agentStop',
  'subagentStop',
  'errorOccurred',
]);
const COPILOT_HANDLER_KEYS = new Set(['type', 'bash', 'powershell', 'timeoutSec', 'cwd', 'env', 'comment']);

const DANGEROUS_UNICODE_RE = new RegExp(
  '[\\u115F\\u1160\\u180E\\u202A-\\u202E\\u2061-\\u2064\\u2066-\\u2069\\u3164\\u{E0000}-\\u{E007F}]',
  'u'
);
const UNICODE_SCAN_SKIP_DIRS = new Set([
  '.git',
  'ref',
  'node_modules',
  '__pycache__',
  '.pytest_cache',
  '.ruff_cache',
  '.scratch',
  '.code-improver',
  '.skill-improver',
  '.venv',
  'venv',
]);
const UNICODE_SCAN_BINARY_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.pdf',
  '.zip',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.pyc',
]);
const ALLOWED_SKILL_KEYS = new Set([
  'name',
  'description',
  'argument-hint',
  'disable-model-invocation',
  'user-invocable',
  'metadata',
  'license',
]);
const ALLOWED_AGENT_KEYS = new Set(['name', 'description', 'tools', 'color', 'skills']);

const RETIRED_SKILL_DIRS = new Set([
  'workflow',
  'grill-me',
  'grill-with-docs',
  'context-compression',
  'strategic-compact',
  'note',
  'mitosis-help',
  'mitosis-debt',
  'mitosis-gain',
  'plan',
  'implement',
  'to-spec',
  'to-tickets',
  'wayfinder',
  'architecture',
  'deep-code-review',
  'perf-analysis',
  'security-audit',
  'security-review',
  'differential-review',
  'handoff',
  'prototype',
  'ask-questions-if-underspecified',
  'ask-matt',
  'setup-matt-pocock-skills',
  'batch-grill-me',
  'pr-improver',
  'skill-improver',
  'design-taste-frontend',
  'ui-ux-pro-max',
  'resolving-merge-conflicts',
  'learner',
  'improve-codebase-architecture',
  'gio-orchestration',
  'deepinit',
  'setup',
  'spec-to-code-compliance',
  'audit-context-building',
  'post-patch-validation',
  'project-session-manager',
  'property-based-testing',
  'writing-great-skills',
]);

const RETIRED_MITOSIS_RE =
  /\/?mitosis:(?:workflow|grill-me|grill-with-docs|context-compression|strategic-compact|note|mitosis-help|mitosis-debt|mitosis-gain|plan|implement|to-spec|to-tickets|wayfinder|architecture|deep-code-review|perf-analysis|security-audit|security-review|differential-review|handoff|prototype|ask-questions-if-underspecified|ask-matt|setup-matt-pocock-skills|batch-grill-me|pr-improver|skill-improver|design-taste-frontend|ui-ux-pro-max|resolving-merge-conflicts|learner|improve-codebase-architecture|gio-orchestration|deepinit|setup|spec-to-code-compliance|audit-context-building|post-patch-validation|project-session-manager|property-based-testing|writing-great-skills|spec-compliance-checker|task-completion-validator)\b/;

const REQUIRED_RESOURCE_EDGES = {
  'skills/tdd/candidateComparison.md': [
    'skills/tdd/SKILL.md',
    'skills/tdd/LOGIC.md',
    'skills/tdd/UI.md',
    'skills/codebase-design/SKILL.md',
    'skills/codebase-design/DESIGN-TWICE.md',
    'skills/deliberate/SKILL.md',
    'skills/grilling/SKILL.md',
    'agents/architect.md',
    'agents/task-validator.md',
  ],
  'skills/tdd/LOGIC.md': [
    'skills/tdd/SKILL.md',
    'skills/tdd/candidateComparison.md',
    'skills/tdd/UI.md',
  ],
  'skills/tdd/UI.md': [
    'skills/tdd/SKILL.md',
    'skills/tdd/candidateComparison.md',
    'skills/tdd/LOGIC.md',
  ],
  'skills/tdd/mocking.md': [
    'skills/tdd/SKILL.md',
  ],
  'skills/codebase-design/DEEPENING.md': [
    'skills/codebase-design/SKILL.md',
    'skills/tdd/mocking.md',
  ],
  'skills/codebase-design/DESIGN-TWICE.md': [
    'skills/codebase-design/SKILL.md',
    'skills/tdd/candidateComparison.md',
    'agents/architect.md',
  ],
  'skills/codebase-design/HTML-REPORT.md': [
    'skills/codebase-design/SKILL.md',
  ],
  'skills/context-management/sessionState.md': [
    'skills/context-management/SKILL.md',
    'skills/work/SKILL.md',
    'skills/doc-standard/SKILL.md',
    'skills/deliberate/SKILL.md',
    'agents/task-validator.md',
  ],
  'skills/domain-modeling/ADR-FORMAT.md': [
    'skills/domain-modeling/SKILL.md',
    'agents/architect.md',
  ],
  'skills/domain-modeling/CONTEXT-FORMAT.md': [
    'skills/domain-modeling/SKILL.md',
  ],
  'skills/teach/GLOSSARY-FORMAT.md': [
    'skills/teach/SKILL.md',
    'skills/teach/RECORD-FORMAT.md',
  ],
  'skills/mitosis/stateLocation.md': [
    'skills/mitosis/SKILL.md',
  ],
  'skills/code-review/security/methodology.md': [
    'skills/code-review/SKILL.md',
    'agents/security-auditor.md',
  ],
  'skills/code-review/security/adversarial.md': [
    'skills/code-review/SKILL.md',
  ],
  'skills/code-review/security/patterns.md': [
    'skills/code-review/SKILL.md',
  ],
  'skills/code-review/security/reporting.md': [
    'skills/code-review/SKILL.md',
  ],
  'skills/code-review/security/boundaryTraps.md': [
    'skills/code-review/SKILL.md',
    'agents/security-auditor.md',
  ],
  'skills/deliberate/references/deltaVerification.md': [
    'skills/deliberate/SKILL.md',
  ],
  'skills/property-testing/references/stateInvariants.md': [
    'skills/property-testing/SKILL.md',
  ],
  'skills/code-review/references/emergencyReview.md': [
    'skills/code-review/SKILL.md',
    'skills/code-review/references/reviewPushback.md',
  ],
  'skills/code-review/references/reviewPushback.md': [
    'skills/code-review/SKILL.md',
    'skills/work/SKILL.md',
    'skills/ship/SKILL.md',
    'skills/mitosis-review/SKILL.md',
    'agents/code-reviewer.md',
    'agents/implementer.md',
    'agents/fixer.md',
  ],
  'skills/skill-craft/SKILL.md': [
    'agents/skill-reviewer.md',
  ],
  'skills/skill-craft/references/skillAuthoring.md': [
    'skills/skill-craft/SKILL.md',
  ],
  'skills/skill-craft/references/skillDistillation.md': [
    'skills/skill-craft/SKILL.md',
  ],
  'skills/skill-craft/references/skillMigration.md': [
    'skills/skill-craft/SKILL.md',
  ],
  'skills/skill-craft/references/skillRelease.md': [
    'skills/skill-craft/SKILL.md',
  ],
  'skills/skill-craft/references/skillBenchmarks.md': [
    'skills/skill-craft/SKILL.md',
  ],
  'skills/skill-craft/references/triggerTuning.md': [
    'skills/skill-craft/SKILL.md',
  ],
  'skills/skill-craft/references/reviewRubric.md': [
    'skills/skill-craft/SKILL.md',
    'agents/skill-reviewer.md',
  ],
  'skills/skill-craft/references/externalPr.md': [
    'skills/skill-craft/SKILL.md',
  ],
  'skills/skill-craft/references/skillDiscovery.md': [
    'skills/skill-craft/SKILL.md',
  ],
  'skills/skill-craft/references/surfaceGovernance.md': [
    'skills/skill-craft/SKILL.md',
  ],
  'skills/skill-craft/references/qualitySources.md': [
    'skills/skill-craft/references/reviewRubric.md',
  ],
  'skills/code-improver/references/loopContract.md': [
    'skills/code-improver/SKILL.md',
  ],
  'skills/audit-map/references/domainNotes.md': [
    'skills/audit-map/SKILL.md',
    'agents/function-analyzer.md',
  ],
  'skills/audit-map/references/microExample.md': [
    'agents/function-analyzer.md',
  ],
  'skills/spec-audit/references/domainNotes.md': [
    'skills/spec-audit/SKILL.md',
    'agents/spec-checker.md',
  ],
  'skills/spec-audit/references/workedExample.md': [
    'agents/spec-checker.md',
  ],
  'skills/patch-validation/references/evidenceModel.md': [
    'skills/patch-validation/SKILL.md',
  ],
  'skills/ui-design/references/marketingTaste.md': [
    'skills/ui-design/SKILL.md',
  ],
  'skills/ui-design/references/quick-reference.md': [
    'skills/ui-design/SKILL.md',
  ],
  'skills/ui-design/references/pro-rules.md': [
    'skills/ui-design/SKILL.md',
  ],
  'skills/chart/references/changeSplitting.md': [
    'skills/chart/SKILL.md',
    'skills/work/SKILL.md',
    'skills/code-review/SKILL.md',
  ],
  'skills/chart/references/codeMap.md': [
    'skills/chart/SKILL.md',
    'skills/work/SKILL.md',
    'skills/spec-audit/SKILL.md',
    'skills/audit-map/SKILL.md',
  ],
  'skills/tracker-setup/tracker-local.md': [
    'skills/chart/SKILL.md',
    'skills/work/SKILL.md',
  ],
  'skills/git-master/references/changeDescriptions.md': [
    'skills/git-master/SKILL.md',
    'skills/work/SKILL.md',
    'skills/ship/SKILL.md',
  ],
  'skills/statechart/references/render.md': [
    'skills/statechart/SKILL.md',
  ],
  'skills/case-check/references/specSchema.md': [
    'skills/case-check/SKILL.md',
  ],
  'skills/verify-harness/references/liveHarness.md': [
    'skills/verify-harness/SKILL.md',
  ],
  'skills/verify-harness/references/featureMap.md': [
    'skills/verify-harness/SKILL.md',
    'skills/verify-harness/references/liveHarness.md',
  ],
  'skills/verify-harness/references/formalHarness.md': [
    'skills/verify-harness/SKILL.md',
  ],
};

const FORBIDDEN_RESOURCE_EDGES = {
  'skills/audit-map/SKILL.md': [
    'skills/audit-map/references/microExample.md',
  ],
  'skills/spec-audit/SKILL.md': [
    'skills/spec-audit/references/workedExample.md',
  ],
};

const TEMPLATE_LINKS = {
  'skills/domain-modeling/CONTEXT-FORMAT.md': new Set([
    './src/ordering/CONTEXT.md',
    './src/billing/CONTEXT.md',
    './src/fulfillment/CONTEXT.md',
  ]),
  'skills/doc-standard/SKILL.md': new Set(['../designNotes.md', 'docs/designNotes.md']),
};

// --- Formatting & Set Helpers ---

function pyReprString(str) {
  const s = String(str)
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t');
  if (str.includes("'") && !str.includes('"')) {
    return '"' + s.replace(/"/g, '\\"') + '"';
  }
  return "'" + s.replace(/'/g, "\\'") + "'";
}

function isTruthyYamlValue(val) {
  if (!val) return false;
  if (Array.isArray(val)) return val.length > 0;
  if (typeof val === 'object') return Object.keys(val).length > 0;
  return true;
}

function formatPyList(items) {
  return '[' + items.map((item) => pyReprString(item)).join(', ') + ']';
}

function formatPySorted(iterable) {
  return formatPyList([...iterable].map(String).sort());
}

function formatPyValue(val) {
  if (val === null || val === undefined) return 'None';
  if (val === true) return 'True';
  if (val === false) return 'False';
  if (typeof val === 'number') return String(val);
  if (typeof val === 'string') return pyReprString(val);
  if (Array.isArray(val)) return '[' + val.map(formatPyValue).join(', ') + ']';
  if (typeof val === 'object') {
    const parts = Object.entries(val).map(([k, v]) => `${pyReprString(k)}: ${formatPyValue(v)}`);
    return '{' + parts.join(', ') + '}';
  }
  return String(val);
}

function formatPyBool(b) {
  return b ? 'True' : 'False';
}

function setDiff(lhs, rhs) {
  const out = new Set();
  for (const item of lhs) {
    if (!rhs.has(item)) out.add(item);
  }
  return out;
}

function setIntersect(lhs, rhs) {
  const out = new Set();
  for (const item of lhs) {
    if (rhs.has(item)) out.add(item);
  }
  return out;
}

function setsEqual(lhs, rhs) {
  if (lhs.size !== rhs.size) return false;
  for (const item of lhs) {
    if (!rhs.has(item)) return false;
  }
  return true;
}

function toPosix(relPath) {
  return relPath.split(path.sep).join('/');
}

// --- Zero-Dependency Strict YAML Frontmatter Parser ---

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

function parseDoubleQuoted(src, startIdx, lineNo) {
  if (src[startIdx] !== '"') {
    throw new Error(`YAML syntax error at line ${lineNo}: expected opening '"'`);
  }
  let i = startIdx + 1;
  let out = '';
  while (i < src.length) {
    const ch = src[i];
    if (ch === '"') {
      return { value: out, nextIndex: i + 1 };
    }
    if (ch === '\\') {
      i++;
      if (i >= src.length) {
        throw new Error(`YAML syntax error at line ${lineNo}: unterminated escape in double-quoted string`);
      }
      const esc = src[i];
      if (esc === '"') out += '"';
      else if (esc === '\\') out += '\\';
      else if (esc === '/') out += '/';
      else if (esc === 'n') out += '\n';
      else if (esc === 'r') out += '\r';
      else if (esc === 't') out += '\t';
      else if (esc === '0') out += '\0';
      else if (esc === 'a') out += '\x07';
      else if (esc === 'b') out += '\b';
      else if (esc === 'f') out += '\f';
      else if (esc === 'v') out += '\v';
      else if (esc === 'e') out += '\x1b';
      else if (esc === ' ') out += ' ';
      else if (esc === 'x') {
        const hex = src.slice(i + 1, i + 3);
        if (!/^[0-9a-fA-F]{2}$/.test(hex)) {
          throw new Error(`YAML syntax error at line ${lineNo}: invalid \\x escape`);
        }
        out += String.fromCharCode(parseInt(hex, 16));
        i += 2;
      } else if (esc === 'u') {
        const hex = src.slice(i + 1, i + 5);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
          throw new Error(`YAML syntax error at line ${lineNo}: invalid \\u escape`);
        }
        out += String.fromCharCode(parseInt(hex, 16));
        i += 4;
      } else if (esc === 'U') {
        const hex = src.slice(i + 1, i + 9);
        if (!/^[0-9a-fA-F]{8}$/.test(hex)) {
          throw new Error(`YAML syntax error at line ${lineNo}: invalid \\U escape`);
        }
        out += String.fromCodePoint(parseInt(hex, 16));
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
      out = out.replace(/[ \t]+$/, '');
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
      out += blankNewlines > 0 ? '\n'.repeat(blankNewlines) : ' ';
      continue;
    }
    out += ch;
    i++;
  }
  throw new Error(`YAML syntax error at line ${lineNo}: unterminated double-quoted string`);
}

function parseSingleQuoted(src, startIdx, lineNo) {
  if (src[startIdx] !== "'") {
    throw new Error(`YAML syntax error at line ${lineNo}: expected opening "'"`);
  }
  let i = startIdx + 1;
  let out = '';
  while (i < src.length) {
    const ch = src[i];
    if (ch === "'") {
      if (src[i + 1] === "'") {
        out += "'";
        i += 2;
        continue;
      }
      return { value: out, nextIndex: i + 1 };
    }
    if (ch === '\n') {
      out = out.replace(/[ \t]+$/, '');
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
      out += blankNewlines > 0 ? '\n'.repeat(blankNewlines) : ' ';
      continue;
    }
    out += ch;
    i++;
  }
  throw new Error(`YAML syntax error at line ${lineNo}: unterminated single-quoted string`);
}

function coercePlainScalar(raw, lineNo, inFlow = false) {
  const trimmed = raw.trim();
  if (trimmed === '') return null;

  if (!inFlow && /:(?:[ \t]|$)/.test(trimmed)) {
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
      if (/:(?:[ \t]|$)/.test(rawTok)) {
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

  throw new Error(`YAML syntax error at line ${lineNo}: unclosed flow sequence '['`);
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
      const kStart = i;
      while (i < src.length && src[i] !== ':' && src[i] !== '}' && src[i] !== ',') i++;
      key = src.slice(kStart, i).trim();
      if (!key) throw new Error(`YAML syntax error at line ${lineNo}: empty key in flow mapping`);
    }
    skipWsAndComments();
    if (src[i] !== ':') {
      throw new Error(`YAML syntax error at line ${lineNo}: expected ':' in flow mapping`);
    }
    i++;
    skipWsAndComments();
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      throw new Error(`YAML syntax error at line ${lineNo}: duplicate key '${key}'`);
    }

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
      const vStart = i;
      while (i < src.length && src[i] !== ',' && src[i] !== '}') i++;
      const rawVal = stripInlineYamlComment(src.slice(vStart, i)).trim();
      val = coercePlainScalar(rawVal, lineNo, true);
    }
    obj[key] = val;

    skipWsAndComments();
    if (src[i] === ',') {
      i++;
      skipWsAndComments();
      if (src[i] === '}') {
        throw new Error(`YAML syntax error at line ${lineNo}: trailing comma in flow mapping is forbidden`);
      }
      continue;
    }
    if (src[i] === '}') {
      return { value: { ...obj }, nextIndex: i + 1 };
    }
    throw new Error(`YAML syntax error at line ${lineNo}: expected ',' or '}' in flow mapping`);
  }
  throw new Error(`YAML syntax error at line ${lineNo}: unclosed flow mapping '{'`);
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
      // Check leading spaces/tabs before content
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

    // Once blockIndent is known (or explicit):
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

  // Split trailing empty lines from content lines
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
  let core = style === '|' ? bodyLines.join('\n') : foldBlockLines(bodyLines);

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
    // Allow trailing whitespace-only or comment line? PyYAML rejects tab indentation if followed by non-comment,
    // and strict YAML rule says reject tab indentation. Rejecting tabs at start of line is clean and strict.
    throw new Error(`YAML syntax error at line ${lineNo}: tab indentation is forbidden`);
  }
  if (line[i] === '#') return true;
  return false;
}

function collectMultiLineSpan(lines, startIdx, initialValueText, minContIndent, openChar) {
  let combined = initialValueText;
  let idx = startIdx + 1;
  const startLineNo = startIdx + 2;

  const isBalanced = (src) => {
    try {
      let res;
      if (openChar === '"') res = parseDoubleQuoted(src, 0, startLineNo);
      else if (openChar === "'") res = parseSingleQuoted(src, 0, startLineNo);
      else if (openChar === '[') res = parseFlowSequence(src, 0, startLineNo);
      else res = parseFlowMapping(src, 0, startLineNo);
      const trailing = stripInlineYamlComment(src.slice(res.nextIndex)).trim();
      if (trailing !== '') {
        throw new Error(`YAML syntax error at line ${startLineNo}: unexpected trailing tokens '${trailing}'`);
      }
      return res.value;
    } catch (err) {
      if (
        err.message.includes('unterminated') ||
        err.message.includes('unclosed')
      ) {
        return undefined;
      }
      throw err;
    }
  };

  let parsed = isBalanced(combined);
  const minFlowOrQuotedIndent = Math.max(0, minContIndent - 1);
  while (parsed === undefined && idx < lines.length) {
    const ln = lines[idx];
    const lineNo = idx + 2;
    if (ln.trim() !== '') {
      if (/^(?:---|\.\.\.)(?:[ \t]|$)/.test(ln)) {
        throw new Error(`YAML syntax error at line ${lineNo}: unexpected document marker inside multi-line scalar/flow`);
      }
      const ind = countLeadingSpaces(ln, lineNo);
      const allowedMin = (openChar === '[' || openChar === '{' || openChar === '"' || openChar === "'")
        ? minFlowOrQuotedIndent
        : minContIndent;
      if (ind < allowedMin) {
        throw new Error(`YAML syntax error at line ${lineNo}: insufficient indentation in multi-line scalar/flow`);
      }
    }
    combined += '\n' + ln;
    idx++;
    parsed = isBalanced(combined);
  }

  if (parsed === undefined) {
    throw new Error(`YAML syntax error at line ${startLineNo}: unclosed '${openChar}'`);
  }
  return { value: parsed, nextIdx: idx };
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

  // Plain scalar with possible multi-line indented continuation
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
  // Indented scalar value (e.g. `plain:\n  line one\n  line two`)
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

    // Inline mapping inside sequence item (`- name: foo\n    val: 1`)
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

function parseFrontmatterYaml(markdownText) {
  if (typeof markdownText !== 'string') {
    throw new Error('frontmatter input must be a string');
  }
  const normalized = markdownText.replace(/\r\n/g, '\n');
  if (!/^---[ \t]*\n/.test(normalized)) {
    throw new Error('missing opening --- frontmatter fence on line 1');
  }
  const fenceMatch = normalized.match(/^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/);
  let yamlBody = null;
  if (fenceMatch) {
    yamlBody = fenceMatch[1];
  } else if (/^---[ \t]*\n---[ \t]*(?:\n|$)/.test(normalized)) {
    yamlBody = '';
  } else {
    throw new Error('unclosed --- frontmatter fence');
  }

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

// --- Markdown & Link Helpers ---

function stripFencedCode(markdownText) {
  return markdownText.replace(/^```[\s\S]*?^```/gm, '');
}

function stripCode(markdownText) {
  return stripFencedCode(markdownText).replace(/`[^`\n]+`/g, '');
}

function headingSlugs(markdownText) {
  const slugs = new Set();
  const stripped = stripFencedCode(markdownText);
  for (const match of stripped.matchAll(/^#{1,6}\s+(.+)$/gm)) {
    let s = match[1].trim().replace(/[`*~]/g, '').toLowerCase();
    s = s.replace(/[^\p{L}\p{N}_\s-]/gu, '');
    slugs.add(s.replace(/\s/g, '-'));
  }
  return slugs;
}

function extractResolvedDocLinks(srcPath, text) {
  const resolved = new Set();
  const srcDir = path.dirname(srcPath);
  for (const m of text.matchAll(/\]\(([^)#\s]+)(?:#[^)\s]*)?\)/g)) {
    const rawTarget = m[1];
    if (
      rawTarget.startsWith('http:') ||
      rawTarget.startsWith('https:') ||
      rawTarget.startsWith('#') ||
      rawTarget.startsWith('mailto:') ||
      rawTarget.startsWith('/') ||
      rawTarget.includes('$') ||
      rawTarget.includes('<')
    ) {
      continue;
    }
    const strippedTarget = rawTarget.startsWith('{baseDir}/')
      ? rawTarget.slice('{baseDir}/'.length)
      : rawTarget;
    resolved.add(path.resolve(srcDir, strippedTarget));
  }
  return resolved;
}

// --- Filesystem Traversal Helpers ---

function collectFilesRecursive(dirPath, predicate) {
  if (!fs.existsSync(dirPath)) return [];
  const results = [];
  const walk = (currentDir) => {
    let entries;
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && predicate(entry.name, fullPath)) {
        results.push(fullPath);
      }
    }
  };
  walk(dirPath);
  return results.sort();
}

// --- Workflow Validator Resolution ---

function loadSurfaceCatalog(rootDir) {
  const candidate = path.join(rootDir, 'scripts', 'surfaceCatalog.js');
  if (fs.existsSync(candidate)) {
    delete require.cache[require.resolve(candidate)];
    return require(candidate);
  }
  return DEFAULT_SURFACE_CATALOG;
}

function loadValidateWorkflows(rootDir) {
  const candidates = [
    path.join(__dirname, 'validateWorkflows.js'),
    path.join(rootDir, 'scripts', 'validateWorkflows.js'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return require(candidate);
    }
  }
  return null;
}

// --- Batched Script Syntax Checks ---

const PYTHON_BATCH_AST_SCRIPT = [
  'import ast, json, pathlib, sys',
  'errors = []',
  'for f in json.loads(sys.stdin.read()):',
  '    try:',
  '        ast.parse(pathlib.Path(f).read_text(encoding="utf-8"), filename=f)',
  '    except SyntaxError as exc:',
  '        errors.append([f, str(exc)])',
  '    except Exception as exc:',
  '        errors.append([f, f"{type(exc).__name__}: {exc}"])',
  'sys.stdout.write(json.dumps(errors))',
].join('\n');

const NODE_BATCH_CHECK_SCRIPT = [
  "'use strict';",
  "const fs = require('node:fs');",
  "const { spawn } = require('node:child_process');",
  "const files = JSON.parse(fs.readFileSync(0, 'utf8'));",
  'const concurrency = 8;',
  'let cursor = 0;',
  'const failures = [];',
  'function next() {',
  '  if (cursor >= files.length) return Promise.resolve();',
  '  const file = files[cursor++];',
  '  return new Promise((resolve) => {',
  "    const proc = spawn(process.execPath, ['--check', file], { stdio: ['ignore', 'pipe', 'pipe'] });",
  "    let out = '', err = '';",
  "    proc.stdout.on('data', (c) => { out += c; });",
  "    proc.stderr.on('data', (c) => { err += c; });",
  "    proc.on('error', (e) => { failures.push([file, String(e.message || e)]); resolve(); });",
  "    proc.on('close', (code) => {",
  '      if (code !== 0) failures.push([file, (err || out).trim()]);',
  '      resolve();',
  '    });',
  '  }).then(next);',
  '}',
  'Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, () => next())).then(() => {',
  '  process.stdout.write(JSON.stringify(failures));',
  '});',
].join('\n');

const BASH_BATCH_CHECK_SCRIPT = [
  'for f in "$@"; do',
  '  err=$(bash -n "$f" 2>&1)',
  '  rc=$?',
  '  if [ $rc -ne 0 ]; then',
  '    printf "%s\\t%s\\0" "$f" "$err"',
  '  fi',
  'done',
].join('\n');

function runBatchedSyntaxChecks(rootDir, errors) {
  const pyFiles = [];
  const jsFiles = [];
  const shFiles = [];

  for (const scriptDir of ['skills', 'scripts', 'hooks', 'tests']) {
    const baseDir = path.join(rootDir, scriptDir);
    if (!fs.existsSync(baseDir)) continue;
    pyFiles.push(...collectFilesRecursive(baseDir, (name) => name.endsWith('.py')));
    jsFiles.push(...collectFilesRecursive(baseDir, (name) => name.endsWith('.js') || name.endsWith('.mjs')));
    shFiles.push(...collectFilesRecursive(baseDir, (name) => name.endsWith('.sh')));
  }

  if (pyFiles.length > 0) {
    const pyProc = spawnSync('python3', ['-IB', '-c', PYTHON_BATCH_AST_SCRIPT], {
      input: JSON.stringify(pyFiles),
      encoding: 'utf8',
    });
    if (pyProc.error) {
      errors.push(
        `python3 unavailable for syntax check (${pyProc.error.code || 'error'}): ${pyProc.error.message}`
      );
    } else if (pyProc.status !== 0) {
      errors.push(
        `python3 batch syntax runner failed (exit ${pyProc.status}): ${(pyProc.stderr || pyProc.stdout || '').trim()}`
      );
    } else {
      try {
        const pyFailures = JSON.parse(pyProc.stdout || '[]');
        for (const [absFile, errMsg] of pyFailures) {
          const rel = toPosix(path.relative(rootDir, absFile));
          errors.push(`${rel}: Python syntax error: ${errMsg}`);
        }
      } catch (parseErr) {
        errors.push(`python3 batch syntax runner returned invalid JSON: ${parseErr.message}`);
      }
    }
  }

  if (jsFiles.length > 0) {
    // Fast in-process CJS syntax compilation via V8 vm.compileFunction (same engine
    // primitive as node --check for CommonJS). ESM candidates (.mjs, type:module
    // subtrees, files mentioning import/export/await, or any compileFunction throw)
    // delegate to node --check so ESM semantics and exact error messages match 100%.
    const dirModuleTypeCache = new Map();
    const isEsmDir = (dir) => {
      const resolved = path.resolve(dir);
      if (dirModuleTypeCache.has(resolved)) return dirModuleTypeCache.get(resolved);
      let esm = false;
      const pkgPath = path.join(resolved, 'package.json');
      if (fs.existsSync(pkgPath)) {
        try {
          esm = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))?.type === 'module';
        } catch {
          esm = true;
        }
      } else {
        const parent = path.dirname(resolved);
        if (parent !== resolved && resolved.startsWith(path.resolve(rootDir))) {
          esm = isEsmDir(parent);
        }
      }
      dirModuleTypeCache.set(resolved, esm);
      return esm;
    };

    const needsSubprocessCheck = [];
    for (const jsFile of jsFiles) {
      if (jsFile.endsWith('.mjs') || isEsmDir(path.dirname(jsFile))) {
        needsSubprocessCheck.push(jsFile);
        continue;
      }
      try {
        let code = fs.readFileSync(jsFile, 'utf8');
        if (code.charCodeAt(0) === 0xfeff) code = code.slice(1);
        if (code.startsWith('#!')) {
          const nl = code.indexOf('\n');
          code = nl === -1 ? '' : code.slice(nl);
        }
        if (/\b(?:import|export|await)\b/.test(code)) {
          needsSubprocessCheck.push(jsFile);
          continue;
        }
        vm.compileFunction(
          code,
          ['exports', 'require', 'module', '__filename', '__dirname'],
          { filename: jsFile }
        );
      } catch {
        needsSubprocessCheck.push(jsFile);
      }
    }

    if (needsSubprocessCheck.length > 0) {
      const jsProc = spawnSync(process.execPath, ['-e', NODE_BATCH_CHECK_SCRIPT], {
        input: JSON.stringify(needsSubprocessCheck),
        encoding: 'utf8',
      });
      if (jsProc.error || jsProc.status !== 0) {
        for (const jsFile of needsSubprocessCheck) {
          const proc = spawnSync(process.execPath, ['--check', jsFile], { encoding: 'utf8' });
          if (proc.error || proc.status !== 0) {
            const rel = toPosix(path.relative(rootDir, jsFile));
            const detail = proc.error ? proc.error.message : (proc.stderr || proc.stdout || '').trim();
            errors.push(`${rel}: Node syntax check failed: ${detail}`);
          }
        }
      } else {
        const failures = JSON.parse(jsProc.stdout || '[]');
        const failureMap = new Map(failures);
        for (const jsFile of needsSubprocessCheck) {
          if (failureMap.has(jsFile)) {
            const rel = toPosix(path.relative(rootDir, jsFile));
            errors.push(`${rel}: Node syntax check failed: ${failureMap.get(jsFile)}`);
          }
        }
      }
    }
  }

  if (shFiles.length > 0) {
    const shProc = spawnSync('bash', ['-c', BASH_BATCH_CHECK_SCRIPT, '_', ...shFiles], {
      encoding: 'utf8',
    });
    if (shProc.error) {
      errors.push(
        `bash unavailable for syntax check (${shProc.error.code || 'error'}): ${shProc.error.message}`
      );
    } else if (shProc.stdout) {
      const records = shProc.stdout.split('\0').filter(Boolean);
      for (const rec of records) {
        const tabIdx = rec.indexOf('\t');
        const absFile = tabIdx === -1 ? rec : rec.slice(0, tabIdx);
        const detail = tabIdx === -1 ? '' : rec.slice(tabIdx + 1).trim();
        const rel = toPosix(path.relative(rootDir, absFile));
        errors.push(`${rel}: Bash syntax check failed: ${detail}`);
      }
    }
  }
}

// --- Multi-Host Hook Manifest Validation & Dangerous Unicode Scan ---

function describeDangerousCodePoint(cp) {
  const hex = 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
  if ((cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069)) {
    return `${hex} (Trojan-Source Bidi control)`;
  }
  if (cp >= 0xe0000 && cp <= 0xe007f) {
    return `${hex} (Unicode Tag smuggling)`;
  }
  if (cp === 0x115f || cp === 0x1160 || cp === 0x180e || cp === 0x3164) {
    return `${hex} (invisible filler)`;
  }
  if (cp >= 0x2061 && cp <= 0x2064) {
    return `${hex} (invisible math operator)`;
  }
  return hex;
}

function scanDangerousUnicodeInText(text, relPosix, errors) {
  if (!DANGEROUS_UNICODE_RE.test(text)) return;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!DANGEROUS_UNICODE_RE.test(line)) continue;
    let col = 1;
    for (const ch of line) {
      const cp = ch.codePointAt(0);
      if (
        (cp >= 0x202a && cp <= 0x202e) ||
        (cp >= 0x2066 && cp <= 0x2069) ||
        (cp >= 0xe0000 && cp <= 0xe007f) ||
        cp === 0x115f ||
        cp === 0x1160 ||
        cp === 0x180e ||
        cp === 0x3164 ||
        (cp >= 0x2061 && cp <= 0x2064)
      ) {
        errors.push(`${relPosix}:${i + 1}:${col}: dangerous invisible Unicode ${describeDangerousCodePoint(cp)}`);
      }
      col += 1;
    }
  }
}

function scanBundleDangerousUnicode(rootDir, errors) {
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (UNICODE_SCAN_SKIP_DIRS.has(entry.name)) continue;
        walk(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (UNICODE_SCAN_BINARY_EXTS.has(ext)) continue;
        let buf;
        try {
          buf = fs.readFileSync(fullPath);
        } catch {
          continue;
        }
        if (buf.includes(0)) continue;
        let text;
        try {
          text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
        } catch {
          continue;
        }
        const relPosix = toPosix(path.relative(rootDir, fullPath));
        scanDangerousUnicodeInText(text, relPosix, errors);
      }
    }
  };
  walk(rootDir);
}

function extractManifestScriptRefs(commandStr, prefixPatterns) {
  const refs = [];
  for (const re of prefixPatterns) {
    re.lastIndex = 0;
    for (const match of commandStr.matchAll(re)) {
      const rawRel = match[1].replace(/\\/g, '/').replace(/[)"'`;,]+$/, '');
      if (rawRel) refs.push(rawRel);
    }
  }
  return refs;
}

function validateGroupedHookManifest(rootDir, relPath, rootKeyAllowlist, prefixPatterns, errors) {
  const fullPath = path.join(rootDir, relPath);
  if (!fs.existsSync(fullPath)) {
    errors.push(`${relPath}: missing hook manifest`);
    return;
  }
  let data;
  try {
    data = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
  } catch (err) {
    errors.push(`${relPath}: invalid JSON (${err && err.message ? err.message : String(err)})`);
    return;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    errors.push(`${relPath}: root must be a JSON object`);
    return;
  }

  const unknownRoot = Object.keys(data).filter((k) => !rootKeyAllowlist.has(k));
  if (unknownRoot.length > 0) {
    errors.push(`${relPath}: unsupported root keys ${formatPySorted(unknownRoot)}`);
  }
  if (Object.prototype.hasOwnProperty.call(data, '_comment') && typeof data._comment !== 'string') {
    errors.push(`${relPath}: _comment must be a string`);
  }

  const hooksObj = data.hooks;
  if (!hooksObj || typeof hooksObj !== 'object' || Array.isArray(hooksObj)) {
    errors.push(`${relPath}: "hooks" must be a JSON object`);
    return;
  }

  for (const [eventName, groups] of Object.entries(hooksObj)) {
    if (!CLAUDE_HOOK_EVENTS.has(eventName)) {
      errors.push(`${relPath}: invalid hook event "${eventName}"`);
    }
    if (!Array.isArray(groups)) {
      errors.push(`${relPath}: ${eventName} must be an array of hook groups`);
      continue;
    }
    groups.forEach((group, gIdx) => {
      const gLoc = `${relPath}: ${eventName}[${gIdx}]`;
      if (!group || typeof group !== 'object' || Array.isArray(group)) {
        errors.push(`${gLoc} must be an object`);
        return;
      }
      const unknownGroup = Object.keys(group).filter((k) => !HOOK_GROUP_KEYS.has(k));
      if (unknownGroup.length > 0) {
        errors.push(`${gLoc} unsupported keys ${formatPySorted(unknownGroup)}`);
      }
      if (Object.prototype.hasOwnProperty.call(group, 'matcher')) {
        if (EVENTS_WITHOUT_MATCHER.has(eventName)) {
          errors.push(`${gLoc} event "${eventName}" must not carry a matcher`);
        } else if (typeof group.matcher !== 'string' || group.matcher.trim().length === 0) {
          errors.push(`${gLoc} matcher must be a non-empty string`);
        }
      } else if (EVENTS_REQUIRING_MATCHER.has(eventName)) {
        errors.push(`${gLoc} event "${eventName}" requires a matcher`);
      }
      if (!Array.isArray(group.hooks) || group.hooks.length === 0) {
        errors.push(`${gLoc}.hooks must be a non-empty array`);
        return;
      }
      group.hooks.forEach((handler, hIdx) => {
        const hLoc = `${gLoc}.hooks[${hIdx}]`;
        if (!handler || typeof handler !== 'object' || Array.isArray(handler)) {
          errors.push(`${hLoc} must be an object`);
          return;
        }
        const unknownHandler = Object.keys(handler).filter((k) => !CLAUDE_QODER_HANDLER_KEYS.has(k));
        if (unknownHandler.length > 0) {
          errors.push(`${hLoc} unsupported keys ${formatPySorted(unknownHandler)}`);
        }
        if (handler.type !== 'command') {
          errors.push(`${hLoc} type must be "command"`);
        }
        if (typeof handler.command !== 'string' || handler.command.trim().length === 0) {
          errors.push(`${hLoc} command must be a non-empty string`);
          return;
        }
        if (
          Object.prototype.hasOwnProperty.call(handler, 'timeout') &&
          (typeof handler.timeout !== 'number' || !Number.isFinite(handler.timeout) || handler.timeout <= 0)
        ) {
          errors.push(`${hLoc} timeout must be a positive number`);
        }
        if (
          Object.prototype.hasOwnProperty.call(handler, 'statusMessage') &&
          typeof handler.statusMessage !== 'string'
        ) {
          errors.push(`${hLoc} statusMessage must be a string`);
        }
        if (
          Object.prototype.hasOwnProperty.call(handler, 'async') &&
          typeof handler.async !== 'boolean'
        ) {
          errors.push(`${hLoc} async must be a boolean`);
        }
        const refs = extractManifestScriptRefs(handler.command, prefixPatterns);
        if (refs.length === 0) {
          errors.push(`${hLoc} command does not reference a plugin script path`);
        }
        const realRoot = fs.realpathSync(rootDir);
        for (const relRef of refs) {
          const resolved = path.resolve(rootDir, relRef);
          const insideRoot = resolved === rootDir || resolved.startsWith(rootDir + path.sep);
          let insideRealRoot = false;
          if (insideRoot && fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
            try {
              const realTarget = fs.realpathSync(resolved);
              insideRealRoot = realTarget === realRoot || realTarget.startsWith(realRoot + path.sep);
            } catch {
              insideRealRoot = false;
            }
          }
          if (!insideRealRoot) {
            errors.push(`${hLoc} missing referenced script ${relRef}`);
          }
        }
      });
    });
  }
}

function validateCopilotHookManifest(rootDir, relPath, errors) {
  const fullPath = path.join(rootDir, relPath);
  if (!fs.existsSync(fullPath)) {
    errors.push(`${relPath}: missing hook manifest`);
    return;
  }
  let data;
  try {
    data = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
  } catch (err) {
    errors.push(`${relPath}: invalid JSON (${err && err.message ? err.message : String(err)})`);
    return;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    errors.push(`${relPath}: root must be a JSON object`);
    return;
  }

  const unknownRoot = Object.keys(data).filter((k) => !COPILOT_ROOT_KEYS.has(k));
  if (unknownRoot.length > 0) {
    errors.push(`${relPath}: unsupported root keys ${formatPySorted(unknownRoot)}`);
  }
  if (data.version !== 1) {
    errors.push(`${relPath}: version must be 1`);
  }

  const hooksObj = data.hooks;
  if (!hooksObj || typeof hooksObj !== 'object' || Array.isArray(hooksObj)) {
    errors.push(`${relPath}: "hooks" must be a JSON object`);
    return;
  }

  const copilotPatterns = [/\$\{PLUGIN_ROOT\}[/\\]([^\s"'`<>),;]+)/g];
  for (const [eventName, handlers] of Object.entries(hooksObj)) {
    if (!COPILOT_HOOK_EVENTS.has(eventName)) {
      errors.push(`${relPath}: invalid Copilot hook event "${eventName}"`);
    }
    if (!Array.isArray(handlers)) {
      errors.push(`${relPath}: ${eventName} must be an array of hook handlers`);
      continue;
    }
    handlers.forEach((handler, hIdx) => {
      const hLoc = `${relPath}: ${eventName}[${hIdx}]`;
      if (!handler || typeof handler !== 'object' || Array.isArray(handler)) {
        errors.push(`${hLoc} must be an object`);
        return;
      }
      const unknownHandler = Object.keys(handler).filter((k) => !COPILOT_HANDLER_KEYS.has(k));
      if (unknownHandler.length > 0) {
        errors.push(`${hLoc} unsupported keys ${formatPySorted(unknownHandler)}`);
      }
      if (handler.type !== 'command') {
        errors.push(`${hLoc} type must be "command"`);
      }
      const hasBash = typeof handler.bash === 'string' && handler.bash.trim().length > 0;
      const hasPs = typeof handler.powershell === 'string' && handler.powershell.trim().length > 0;
      if (!hasBash && !hasPs) {
        errors.push(`${hLoc} must specify a non-empty bash or powershell command`);
      }
      if (
        Object.prototype.hasOwnProperty.call(handler, 'timeoutSec') &&
        (typeof handler.timeoutSec !== 'number' || !Number.isFinite(handler.timeoutSec) || handler.timeoutSec <= 0)
      ) {
        errors.push(`${hLoc} timeoutSec must be a positive number`);
      }
      for (const field of ['bash', 'powershell']) {
        if (typeof handler[field] !== 'string') continue;
        const refs = extractManifestScriptRefs(handler[field], copilotPatterns);
        if (refs.length === 0) {
          errors.push(`${hLoc}.${field} does not reference a \${PLUGIN_ROOT} script path`);
        }
        const realRoot = fs.realpathSync(rootDir);
        for (const relRef of refs) {
          const resolved = path.resolve(rootDir, relRef);
          const insideRoot = resolved === rootDir || resolved.startsWith(rootDir + path.sep);
          let insideRealRoot = false;
          if (insideRoot && fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
            try {
              const realTarget = fs.realpathSync(resolved);
              insideRealRoot = realTarget === realRoot || realTarget.startsWith(realRoot + path.sep);
            } catch {
              insideRealRoot = false;
            }
          }
          if (!insideRealRoot) {
            errors.push(`${hLoc}.${field} missing referenced script ${relRef}`);
          }
        }
      }
    });
  }
}

function validateHookManifests(rootDir, errors) {
  validateGroupedHookManifest(
    rootDir,
    'hooks/claude-codex-hooks.json',
    CLAUDE_CODEX_ROOT_KEYS,
    [/\$\{CLAUDE_PLUGIN_ROOT\}\/([^\s"'`<>),;]+)/g],
    errors
  );
  validateCopilotHookManifest(rootDir, 'hooks/copilot-hooks.json', errors);
  validateGroupedHookManifest(
    rootDir,
    'hooks/qoder-hooks.json',
    QODER_ROOT_KEYS,
    [/\$\{QODER_PLUGIN_ROOT\}\/([^\s"'`<>),;]+)/g, /MITOSIS_DIR\/([^\s"'`<>),;]+)/g],
    errors
  );
  validateGroupedHookManifest(
    rootDir,
    'hooks/dsh-hooks.json',
    QODER_ROOT_KEYS,
    [/\$\{CLAUDE_PLUGIN_ROOT\}\/([^\s"'`<>),;]+)/g],
    errors
  );
}

// --- Main Bundle Check ---

function checkBundle(rootDir = path.resolve(__dirname, '..'), options = {}) {
  const ROOT = path.resolve(rootDir);
  const {
    EXPECTED_WORKFLOWS,
    WORKFLOW_REF_ALLOWED_DOCS,
    USER_ONLY_SKILLS,
    MODEL_ONLY_SKILLS,
    EXPECTED_AGENTS,
    ARTIFACT_ONLY_NO_BASH_AGENTS,
    ARTIFACT_ONLY_NO_BASH_TOOLS,
    REQUIRED_INCREMENTAL_AGENT_TOOLS,
    DELEGATION_TOOLS,
    ROLE_IDENTITY_SKILLS,
    validateRoleIdentitySkills,
  } = loadSurfaceCatalog(ROOT);
  const errors = [];
  const check = (condition, message) => {
    if (!condition) errors.push(message);
  };

  // Discover skills/*/SKILL.md
  const skillsMap = new Map();
  const skillsDir = path.join(ROOT, 'skills');
  if (fs.existsSync(skillsDir)) {
    const skillEntries = fs
      .readdirSync(skillsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
    for (const dirName of skillEntries) {
      const skillFile = path.join(skillsDir, dirName, 'SKILL.md');
      if (fs.existsSync(skillFile) && fs.statSync(skillFile).isFile()) {
        skillsMap.set(dirName, skillFile);
      }
    }
  }

  // Discover agents/*.md
  const agentsDir = path.join(ROOT, 'agents');
  const agentFiles = fs.existsSync(agentsDir)
    ? fs
        .readdirSync(agentsDir, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith('.md'))
        .map((e) => path.join(agentsDir, e.name))
        .sort()
    : [];
  const AGENTS = new Set(agentFiles.map((f) => path.basename(f, '.md')));

  // Discover workflows/*.js
  const workflowsDir = path.join(ROOT, 'workflows');
  const workflowFiles = fs.existsSync(workflowsDir)
    ? fs
        .readdirSync(workflowsDir, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith('.js'))
        .map((e) => path.join(workflowsDir, e.name))
        .sort()
    : [];
  const WORKFLOWS = new Set(workflowFiles.map((f) => path.basename(f, '.js')));

  // 1. Retired skill directories
  for (const retiredDir of [...RETIRED_SKILL_DIRS].sort()) {
    check(
      !fs.existsSync(path.join(ROOT, 'skills', retiredDir)),
      `skills/${retiredDir}: retired skill directory must not exist`
    );
  }

  // 2. Skills frontmatter checks
  for (const [name, skillPath] of skillsMap.entries()) {
    const text = fs.readFileSync(skillPath, 'utf8');
    let meta;
    try {
      meta = parseFrontmatterYaml(text);
    } catch (err) {
      const rel = toPosix(path.relative(ROOT, skillPath));
      errors.push(`${rel}: ${err && err.message ? err.message : String(err)}`);
      continue;
    }
    const isMapping = meta !== null && typeof meta === 'object' && !Array.isArray(meta);
    check(isMapping, `${name}: frontmatter must be a mapping`);
    if (!isMapping) continue;

    check(meta.name === name, `${name}: directory/name mismatch`);
    check(isTruthyYamlValue(meta.description), `${name}: missing description`);
    check(!isTruthyYamlValue(meta.context), `${name}: context: fork wrapper is retired`);
    check(!isTruthyYamlValue(meta.agent), `${name}: skill agent wrapper is retired`);

    const unknown = Object.keys(meta).filter((k) => !ALLOWED_SKILL_KEYS.has(k));
    check(unknown.length === 0, `${name}: unknown skill frontmatter keys ${formatPySorted(unknown)}`);

    const expectedDisableModel = USER_ONLY_SKILLS.has(name);
    check(
      (meta['disable-model-invocation'] === true) === expectedDisableModel,
      `${name}: disable-model-invocation mismatch (expected ${formatPyBool(expectedDisableModel)})`
    );

    const expectedModelOnly = MODEL_ONLY_SKILLS.has(name);
    check(
      (meta['user-invocable'] === false) === expectedModelOnly,
      `${name}: user-invocable mismatch (expected False=${formatPyBool(expectedModelOnly)})`
    );

    check(!RETIRED_SKILL_DIRS.has(name), `${name}: retired alias`);
  }

  // 3. Inventories & namespace collision checks
  check(
    setsEqual(AGENTS, EXPECTED_AGENTS),
    `agents inventory mismatch: missing=${formatPySorted(setDiff(EXPECTED_AGENTS, AGENTS))} extra=${formatPySorted(setDiff(AGENTS, EXPECTED_AGENTS))}`
  );
  check(
    setsEqual(WORKFLOWS, EXPECTED_WORKFLOWS),
    `workflows inventory mismatch: missing=${formatPySorted(setDiff(EXPECTED_WORKFLOWS, WORKFLOWS))} extra=${formatPySorted(setDiff(WORKFLOWS, EXPECTED_WORKFLOWS))}`
  );

  const SKILLS_SET = new Set(skillsMap.keys());
  for (const roleErr of validateRoleIdentitySkills(SKILLS_SET, EXPECTED_AGENTS, ROLE_IDENTITY_SKILLS, USER_ONLY_SKILLS)) {
    errors.push(roleErr);
  }
  const NAMED_SURFACES = [
    ['skills', SKILLS_SET],
    ['agents', AGENTS],
    ['workflows', WORKFLOWS],
    ['retired_skills', RETIRED_SKILL_DIRS],
  ];
  for (let i = 0; i < NAMED_SURFACES.length; i++) {
    const [lhsLabel, lhsSet] = NAMED_SURFACES[i];
    for (let j = i + 1; j < NAMED_SURFACES.length; j++) {
      const [rhsLabel, rhsSet] = NAMED_SURFACES[j];
      const overlap = [...setIntersect(lhsSet, rhsSet)].sort();
      check(
        overlap.length === 0,
        `namespace collision between ${lhsLabel} and ${rhsLabel}: ${formatPyList(overlap)}`
      );
    }
  }

  // 4. Workflow static validation (direct in-process require)
  const wfValidator = loadValidateWorkflows(ROOT);
  let wfReport = {};
  let wfValidationOk = false;
  if (!wfValidator || typeof wfValidator.validateWorkflowsDir !== 'function') {
    errors.push('validateWorkflows.js module could not be loaded');
  } else {
    try {
      wfReport = wfValidator.validateWorkflowsDir(ROOT) || {};
      wfValidationOk = wfReport.ok === true;
    } catch (err) {
      errors.push(`validateWorkflows.js threw error: ${err && err.message ? err.message : String(err)}`);
      wfReport = {};
    }
  }

  for (const wfErr of wfReport.errors || []) {
    const file = wfErr && wfErr.file ? wfErr.file : 'workflows';
    const line = wfErr && wfErr.line !== undefined ? wfErr.line : 1;
    const col = wfErr && wfErr.col !== undefined ? wfErr.col : 1;
    const msg = wfErr && wfErr.message !== undefined ? wfErr.message : String(wfErr);
    errors.push(`${file}:${line}:${col}: ${msg}`);
  }
  check(wfValidationOk, 'workflow static validation failed: see workflow errors above');

  const allMitosisEntries = new Set([...SKILLS_SET, ...AGENTS, ...WORKFLOWS]);
  for (const agentRef of wfReport.agentTypes || []) {
    if (typeof agentRef === 'string' && agentRef.startsWith('mitosis:')) {
      const targetAgent = agentRef.slice('mitosis:'.length);
      check(AGENTS.has(targetAgent), `workflows: unknown Mitosis agentType ${agentRef}`);
    }
  }
  for (const wfRef of wfReport.workflowRefs || []) {
    if (typeof wfRef === 'string' && wfRef.startsWith('mitosis:')) {
      const targetWf = wfRef.slice('mitosis:'.length);
      check(WORKFLOWS.has(targetWf), `workflows: unknown Mitosis workflow reference ${wfRef}`);
    }
  }
  for (const mRef of wfReport.mitosisRefs || []) {
    if (typeof mRef === 'string') {
      const targetEntry = mRef.startsWith('mitosis:') ? mRef.slice('mitosis:'.length) : mRef;
      check(
        allMitosisEntries.has(targetEntry),
        `workflows: unknown Mitosis reference mitosis:${targetEntry}`
      );
    }
  }

  // 5. Agent frontmatter checks
  for (const agentPath of agentFiles) {
    const fileName = path.basename(agentPath);
    const stem = path.basename(agentPath, '.md');
    try {
      const meta = parseFrontmatterYaml(fs.readFileSync(agentPath, 'utf8'));
      const isMapping = meta !== null && typeof meta === 'object' && !Array.isArray(meta);
      check(isMapping, `${fileName}: frontmatter must be a mapping`);
      if (!isMapping) continue;

      check(meta.name === stem, `${fileName}: agent name mismatch`);
      check(isTruthyYamlValue(meta.description), `${fileName}: missing description`);

      const hasUnsupportedPluginFields = ['permissionMode', 'hooks', 'mcpServers'].some((k) =>
        Object.prototype.hasOwnProperty.call(meta, k)
      );
      check(!hasUnsupportedPluginFields, `${fileName}: unsupported plugin agent fields`);

      const unknownAgentKeys = Object.keys(meta).filter((k) => !ALLOWED_AGENT_KEYS.has(k));
      check(
        unknownAgentKeys.length === 0,
        `${fileName}: unknown agent frontmatter keys ${formatPySorted(unknownAgentKeys)}`
      );

      if (Object.prototype.hasOwnProperty.call(meta, 'skills')) {
        const held = meta.skills;
        check(
          Array.isArray(held) && held.length > 0 && held.every((x) => typeof x === 'string'),
          `${fileName}: skills must be a non-empty list of mitosis:<skill> names`
        );
        for (const name of Array.isArray(held) ? held : []) {
          const m = /^mitosis:([a-z0-9-]+)$/.exec(String(name));
          check(
            m && fs.existsSync(path.join(ROOT, 'skills', m[1], 'SKILL.md')),
            `${fileName}: skills entry "${name}" must name an existing mitosis:<skill>`
          );
          check(!m || !USER_ONLY_SKILLS.has(m[1]), `${fileName}: skills entry "${name}" is user-only`);
        }
      }

      const tools = meta.tools;
      const validToolsList =
        Array.isArray(tools) &&
        tools.length > 0 &&
        tools.every((t) => typeof t === 'string' && t.length > 0);
      check(validToolsList, `${fileName}: missing tools list`);

      const toolSet = Array.isArray(tools) ? new Set(tools) : new Set();
      check(
        setIntersect(DELEGATION_TOOLS, toolSet).size === 0,
        `${fileName}: agent must not have delegation tools`
      );
      const missingIncrementalTools = REQUIRED_INCREMENTAL_AGENT_TOOLS.filter((t) => !toolSet.has(t));
      check(
        missingIncrementalTools.length === 0,
        `${fileName}: agent must include Read, Write, Edit, Grep, Glob for incremental artifact persistence (missing ${formatPySorted(missingIncrementalTools)})`
      );
      if (ARTIFACT_ONLY_NO_BASH_AGENTS.has(stem)) {
        check(
          setsEqual(toolSet, ARTIFACT_ONLY_NO_BASH_TOOLS),
          `${fileName}: static/artifact agent must have exact tools Read, Write, Edit, Grep, Glob (got ${formatPySorted(toolSet)})`
        );
      }
      check(
        !Object.prototype.hasOwnProperty.call(meta, 'memory'),
        `${fileName}: agent must not enable persistent memory`
      );
      check(
        !Object.prototype.hasOwnProperty.call(meta, 'model'),
        `${fileName}: must not hardcode model field`
      );
    } catch (err) {
      errors.push(`${fileName}: ${err && err.message ? err.message : String(err)}`);
    }
  }

  // 6. Inbound agent edges
  const skillReferenceFiles = [];
  if (fs.existsSync(skillsDir)) {
    for (const skillEntry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
      if (!skillEntry.isDirectory()) continue;
      const skillRoot = path.join(skillsDir, skillEntry.name);
      for (const rootEntry of fs.readdirSync(skillRoot, { withFileTypes: true })) {
        if (rootEntry.isFile() && rootEntry.name.endsWith('.md') && rootEntry.name !== 'SKILL.md') {
          skillReferenceFiles.push(path.join(skillRoot, rootEntry.name));
        }
      }
      const refsDir = path.join(skillRoot, 'references');
      if (fs.existsSync(refsDir)) {
        skillReferenceFiles.push(...collectFilesRecursive(refsDir, (name) => name.endsWith('.md')));
      }
    }
  }
  skillReferenceFiles.sort();

  const inboundFiles = [
    ...skillsMap.values(),
    ...workflowFiles,
    ...skillReferenceFiles,
  ];
  const inboundSources = inboundFiles
    .filter((f) => fs.existsSync(f))
    .map((f) => fs.readFileSync(f, 'utf8'))
    .join('\n');

  for (const agent of [...AGENTS].sort()) {
    const escaped = agent.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`mitosis:${escaped}\\b`);
    check(re.test(inboundSources), `${agent}: orphan agent with no inbound edge`);
  }

  // 7. Retired /psm slash alias check
  const psmSkill = path.join(ROOT, 'skills', 'session-manager', 'SKILL.md');
  if (fs.existsSync(psmSkill)) {
    check(
      !/(^|[\s`(])\/psm\b/m.test(fs.readFileSync(psmSkill, 'utf8')),
      'skills/session-manager/SKILL.md: retired /psm slash alias is forbidden'
    );
  }

  // 8. Required & forbidden resource edges
  for (const [resource, sources] of Object.entries(REQUIRED_RESOURCE_EDGES)) {
    const resPath = path.resolve(ROOT, resource);
    check(fs.existsSync(resPath), `missing required shared resource ${resource}`);
    for (const src of sources) {
      const srcPath = path.join(ROOT, src);
      const exists = fs.existsSync(srcPath);
      check(exists, `missing resource consumer ${src}`);
      if (!exists) continue;
      const resolvedLinks = extractResolvedDocLinks(srcPath, fs.readFileSync(srcPath, 'utf8'));
      // An agent that preloads a skill reaches every resource that skill links.
      if (src.startsWith('agents/')) {
        const held = parseFrontmatterYaml(fs.readFileSync(srcPath, 'utf8')).skills;
        for (const name of Array.isArray(held) ? held : []) {
          const m = /^mitosis:([a-z0-9-]+)$/.exec(String(name));
          const skillPath = m && path.join(ROOT, 'skills', m[1], 'SKILL.md');
          if (!skillPath || !fs.existsSync(skillPath)) continue;
          resolvedLinks.add(path.resolve(skillPath));
          for (const l of extractResolvedDocLinks(skillPath, fs.readFileSync(skillPath, 'utf8'))) resolvedLinks.add(l);
        }
      }
      check(resolvedLinks.has(resPath), `${src}: missing required link to ${resource}`);
    }
  }

  for (const [src, forbiddenResources] of Object.entries(FORBIDDEN_RESOURCE_EDGES)) {
    const srcPath = path.join(ROOT, src);
    const exists = fs.existsSync(srcPath);
    check(exists, `missing forbidden-edge source ${src}`);
    if (!exists) continue;
    const resolvedLinks = extractResolvedDocLinks(srcPath, fs.readFileSync(srcPath, 'utf8'));
    for (const forbidden of [...forbiddenResources].sort()) {
      const forbPath = path.resolve(ROOT, forbidden);
      check(!resolvedLinks.has(forbPath), `${src}: forbidden link to subagent-only resource ${forbidden}`);
    }
  }

  // 9. Document scan across skills/**/*.md, agents/**/*.md, README.md, README_zh.md, LICENSE, NOTICE
  const documents = [];
  for (const directory of ['skills', 'agents']) {
    documents.push(...collectFilesRecursive(path.join(ROOT, directory), (name) => name.endsWith('.md')));
  }
  documents.push(
    path.join(ROOT, 'README.md'),
    path.join(ROOT, 'README_zh.md'),
    path.join(ROOT, 'LICENSE'),
    path.join(ROOT, 'NOTICE')
  );

  const headingSlugCache = new Map();
  const getCachedSlugs = (absFile) => {
    let cached = headingSlugCache.get(absFile);
    if (!cached) {
      cached = headingSlugs(fs.readFileSync(absFile, 'utf8'));
      headingSlugCache.set(absFile, cached);
    }
    return cached;
  };

  const staleEntryRe =
    /ask-matt|setup-matt-pocock-skills|batch-grill-me|\/codex:|gemini_bridge|\/(?:ralph|swarm|pipeline)\b/;

  for (const docPath of documents) {
    if (!fs.existsSync(docPath)) continue;
    const text = fs.readFileSync(docPath, 'utf8');
    const relPosix = toPosix(path.relative(ROOT, docPath));
    const topSegment = relPosix.split('/')[0];

    const privateHomeRe = /(?<!\w)(?:\/home\/|\/Users\/|C:\\Users\\)(?!(?:example|example-user|name|user|username|your-name|yourname|u)\b)[A-Za-z][A-Za-z0-9._-]*[\/\\]/;
    check(!privateHomeRe.test(text), `${relPosix}: private absolute path`);
    check(!text.includes('mitosis:mitosis:'), `${relPosix}: duplicate namespace`);
    check(!RETIRED_MITOSIS_RE.test(text), `${relPosix}: reference to retired Mitosis entry`);

    if (topSegment === 'skills' || topSegment === 'agents') {
      check(!staleEntryRe.test(text), `${relPosix}: stale entry name`);
    }

    for (const m of text.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([^\s"'`<>),;]+)/g)) {
      const resource = m[1];
      check(fs.existsSync(path.join(ROOT, resource)), `${relPosix}: missing plugin resource ${resource}`);
    }

    for (const m of text.matchAll(/(?:^|[\s`'"(])\/?mitosis:([a-z][a-z0-9-]*)\b/g)) {
      const entryName = m[1];
      if (WORKFLOW_REF_ALLOWED_DOCS.has(relPosix)) {
        check(
          SKILLS_SET.has(entryName) || AGENTS.has(entryName) || WORKFLOWS.has(entryName),
          `${relPosix}: unknown Mitosis entry ${entryName}`
        );
      } else {
        check(
          SKILLS_SET.has(entryName) || AGENTS.has(entryName),
          `${relPosix}: unknown or out-of-scope workflow Mitosis entry ${entryName}`
        );
      }
    }

    const codeStripped = stripCode(text);
    const exemptSet = TEMPLATE_LINKS[relPosix];
    for (const m of codeStripped.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
      const link = m[1];
      if (
        link.startsWith('http:') ||
        link.startsWith('https:') ||
        link.startsWith('mailto:') ||
        link.startsWith('/') ||
        link.includes('$') ||
        link.includes('<')
      ) {
        continue;
      }
      const hashIdx = link.indexOf('#');
      let pathPart = hashIdx === -1 ? link : link.slice(0, hashIdx);
      const fragment = hashIdx === -1 ? '' : link.slice(hashIdx + 1);
      if (pathPart.startsWith('{baseDir}/')) {
        pathPart = pathPart.slice('{baseDir}/'.length);
      }
      if (exemptSet && exemptSet.has(pathPart)) {
        continue;
      }
      const targetFile = pathPart ? path.resolve(path.dirname(docPath), pathPart) : docPath;
      const targetDisplay = pathPart || path.basename(docPath);
      const targetExists = fs.existsSync(targetFile);
      check(targetExists, `${relPosix}: missing linked resource ${targetDisplay}`);
      if (fragment && targetExists && path.extname(targetFile) === '.md') {
        check(
          getCachedSlugs(targetFile).has(fragment),
          `${relPosix}: missing heading anchor #${fragment} in ${targetDisplay}`
        );
      }
    }
  }

  // 9b. Private-path leak scan across code and config files (.py, .js, .mjs, .ts, .sh, .json)
  const privateCodeExts = new Set(['.py', '.js', '.mjs', '.ts', '.sh', '.json']);
  const privateHomeCodeRe = /(?<!\w)(?:\/home\/|\/Users\/|C:\\Users\\)(?!(?:example|example-user|name|user|username|your-name|yourname|u)\b)[A-Za-z][A-Za-z0-9._-]*[\/\\]/;
  const walkPrivateScan = (dir) => {
    if (!fs.existsSync(dir)) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (UNICODE_SCAN_SKIP_DIRS.has(entry.name)) continue;
        walkPrivateScan(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!privateCodeExts.has(ext)) continue;
        const relPosix = toPosix(path.relative(ROOT, fullPath));
        const fileText = fs.readFileSync(fullPath, 'utf8');
        check(!privateHomeCodeRe.test(fileText), `${relPosix}: private absolute path`);
      }
    }
  };
  walkPrivateScan(ROOT);

  // 10. Manifest checks (.claude-plugin/plugin.json, .claude-plugin/marketplace.json, package.json)
  const pluginJsonPath = path.join(ROOT, '.claude-plugin', 'plugin.json');
  const marketJsonPath = path.join(ROOT, '.claude-plugin', 'marketplace.json');
  const packageJsonPath = path.join(ROOT, 'package.json');

  try {
    const plugin = JSON.parse(fs.readFileSync(pluginJsonPath, 'utf8'));
    const market = JSON.parse(fs.readFileSync(marketJsonPath, 'utf8'));
    const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));

    const unknownPluginKeys = Object.keys(plugin).filter((k) => !ALLOWED_PLUGIN_KEYS.has(k));
    check(
      unknownPluginKeys.length === 0,
      `plugin.json: unsupported keys ${formatPySorted(unknownPluginKeys)}`
    );
    const marketPlugin0 = Array.isArray(market.plugins) && market.plugins[0] ? market.plugins[0] : {};
    check(
      plugin.name === 'mitosis' && marketPlugin0.name === 'mitosis',
      'plugin identity drift'
    );
    check(
      plugin.version === marketPlugin0.version && marketPlugin0.version === pkg.version,
      'version drift'
    );
    check(plugin.skills === './skills/', 'skills discovery must stay inside owned skills');
    check(!JSON.stringify(plugin).includes('ref/'), 'reference repositories must not be plugin entrypoints');
  } catch (err) {
    errors.push(`manifest check failed: ${err && err.message ? err.message : String(err)}`);
  }

  // 11. Multi-host hook manifests and Trojan-Source Bidi / Unicode Tag scan
  validateHookManifests(ROOT, errors);
  scanBundleDangerousUnicode(ROOT, errors);

  // 12. Script syntax checks (skills, scripts, hooks, tests)
  if (!options.skipSyntaxChecks) {
    runBatchedSyntaxChecks(ROOT, errors);
  }

  const summary = `Validated ${skillsMap.size} skills, ${AGENTS.size} agents, ${WORKFLOWS.size} workflows, references and manifests.`;
  return {
    ok: errors.length === 0,
    errors,
    skillsCount: skillsMap.size,
    agentsCount: AGENTS.size,
    workflowsCount: WORKFLOWS.size,
    summary,
  };
}

if (require.main === module) {
  const rootArg = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(__dirname, '..');
  const result = checkBundle(rootArg);
  if (!result.ok) {
    process.stdout.write(result.errors.join('\n') + '\n');
    process.exit(1);
  }
  process.stdout.write(result.summary + '\n');
}

module.exports = {
  checkBundle,
  parseFrontmatterYaml,
  headingSlugs,
};
