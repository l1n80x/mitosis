// SPDX-License-Identifier: MIT
// Copyright (c) 2026 l1n80x
// Shared Mitosis surface catalog and metadata extractors for checkBundle.js and deployDsh.js.

'use strict';

const vm = require('node:vm');

const EXPECTED_WORKFLOWS = new Set([
  'improve',
  'spec-compliance',
  'audit-context',
  'validate-patch',
  'repowiki-sync',
]);

const WORKFLOW_REF_ALLOWED_DOCS = new Set([
  'skills/code-improver/SKILL.md',
  'skills/code-improver/references/loopContract.md',
  'skills/spec-audit/SKILL.md',
  'skills/audit-map/SKILL.md',
  'skills/repowiki/SKILL.md',
  'skills/patch-validation/SKILL.md',
  'skills/deliberate/SKILL.md',
  'skills/deliberate/reference.md',
  'README.md',
  'README_zh.md',
  'NOTICE',
]);

const USER_ONLY_SKILLS = new Set(['mitosis', 'tracker-setup']);
const MODEL_ONLY_SKILLS = new Set(['doc-standard']);

const EXPECTED_AGENTS = new Set([
  'architect',
  'code-reviewer',
  'debug-analyst',
  'fixer',
  'function-analyzer',
  'implementer',
  'perf-analyst',
  'researcher',
  'security-auditor',
  'skill-reviewer',
  'spec-checker',
  'task-validator',
  'wiki-writer',
]);

const ARTIFACT_ONLY_NO_BASH_AGENTS = new Set([
  'architect',
  'function-analyzer',
  'spec-checker',
  'wiki-writer',
]);

const ARTIFACT_ONLY_NO_BASH_TOOLS = new Set(['Read', 'Write', 'Edit', 'Grep', 'Glob']);
const REQUIRED_INCREMENTAL_AGENT_TOOLS = ['Read', 'Write', 'Edit', 'Grep', 'Glob'];
const DELEGATION_TOOLS = new Set(['Agent', 'Task', 'SendMessage', 'TeamCreate']);

// Per-specialist DSH method-skill catalog. Contains only method skills a worker
// loads mid-execution; never upstream user-facing dispatcher skills.
const ROLE_IDENTITY_SKILLS = {
  architect: ['case-check', 'codebase-design', 'doc-standard', 'domain-modeling', 'mitosis-review', 'statechart', 'tdd'],
  'code-reviewer': ['case-check', 'codebase-design', 'mitosis-review', 'sharp-edges'],
  'debug-analyst': ['case-check', 'diagnosing-bugs', 'property-testing', 'statechart', 'tdd', 'verify-harness'],
  fixer: ['diagnosing-bugs', 'sharp-edges', 'skill-craft', 'tdd'],
  'function-analyzer': [],
  implementer: ['case-check', 'codebase-design', 'doc-standard', 'property-testing', 'sharp-edges', 'skill-craft', 'statechart', 'tdd', 'ui-design', 'verify-harness'],
  'perf-analyst': ['context-management', 'diagnosing-bugs', 'verify-harness'],
  researcher: ['context-management', 'doc-standard', 'research', 'tdd'],
  'security-auditor': ['case-check', 'sharp-edges'],
  'skill-reviewer': ['agents-md', 'doc-standard', 'prompt-brief', 'skill-craft'],
  'spec-checker': [],
  'task-validator': ['case-check', 'context-management', 'property-testing', 'tdd', 'verify-harness'],
  'wiki-writer': [],
};

function validateRoleIdentitySkills(
  skillsSet,
  expectedAgents = EXPECTED_AGENTS,
  roleIdentitySkills = ROLE_IDENTITY_SKILLS,
  userOnlySkills = USER_ONLY_SKILLS,
) {
  const errors = [];
  const roleKeys = new Set(Object.keys(roleIdentitySkills || {}));
  const missing = [...expectedAgents].filter((a) => !roleKeys.has(a)).sort();
  const extra = [...roleKeys].filter((a) => !expectedAgents.has(a)).sort();
  if (missing.length > 0) {
    errors.push(`ROLE_IDENTITY_SKILLS missing agent entry for: ${missing.join(', ')}`);
  }
  if (extra.length > 0) {
    errors.push(`ROLE_IDENTITY_SKILLS has extra entry for unknown agent(s): ${extra.join(', ')}`);
  }
  for (const [agent, skillList] of Object.entries(roleIdentitySkills || {})) {
    if (!Array.isArray(skillList)) {
      errors.push(`ROLE_IDENTITY_SKILLS[${agent}] must be an array`);
      continue;
    }
    for (const sk of skillList) {
      if (!skillsSet.has(sk)) {
        errors.push(`ROLE_IDENTITY_SKILLS[${agent}] references unknown skill "${sk}"`);
      } else if (userOnlySkills.has(sk)) {
        errors.push(`ROLE_IDENTITY_SKILLS[${agent}] cannot mount user-only skill "${sk}"`);
      }
    }
  }
  return errors;
}

function extractExportedMeta(source, fileLabel) {
  const match = /\bexport\s+const\s+meta\s*=\s*\{/.exec(source);
  if (!match) throw new Error(`Could not locate "export const meta = {" in ${fileLabel}`);
  const braceStart = source.indexOf('{', match.index);
  let depth = 0;
  let quote = null;
  let inLineComment = false;
  let inBlockComment = false;
  let endIdx = -1;
  for (let i = braceStart; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (quote) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        endIdx = i;
        break;
      }
    }
  }
  if (endIdx === -1) throw new Error(`Unclosed meta literal in ${fileLabel}`);
  const literal = source.slice(braceStart, endIdx + 1);
  return vm.runInNewContext(`(${literal})`, Object.create(null), { filename: fileLabel });
}

function buildWorkflowToolSummary(workflowNames) {
  const names = (workflowNames || [])
    .map((item) => (typeof item === 'string' ? item : item && item.name))
    .filter(Boolean);
  const sorted = [...new Set(names)].sort();
  return {
    toolDescription: `Run one of the ${sorted.length} deterministic Mitosis multi-agent PTC workflows (${sorted.join(', ')}) with tool-isolated specialist subagents.`,
    workflowParamDescription: `Mitosis workflow to run: ${sorted.join(' | ')}.`,
  };
}

module.exports = {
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
  extractExportedMeta,
  buildWorkflowToolSummary,
};
