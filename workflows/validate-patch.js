// SPDX-License-Identifier: CC-BY-SA-4.0
// Source: Scott Arciszewski / Trail of Bits, post-patch-validation v0.2.2
//   https://github.com/trailofbits/skills (commit 149d7b21f4067765b82e67029730b42d228ef4b4)
// Mitosis adaptation: Ships as /mitosis:validate-patch; adds JSON-string & pluginRoot argument
// normalization, deterministic FNV-1a .scratch/workflows/validate-patch/<slug> workdir with
// re-run collision suffixing, trusted pipe-free Node runner resolution, and read-only tool
// restrictions on Coverage and Review subagents.
export const meta = {
  name: 'validate-patch',
  description:
    'Executes the 5-phase differential security patch validator in isolated Git worktrees',
  whenToUse:
    'Dispatched by /mitosis:patch-validation after local-execution authorization and pluginRoot resolution; invoke that skill first. Accepts CLI flags or JSON {finding, baseRef, patchRef or patchFile, pluginRoot, workdir?}.',
  phases: [
    { title: 'Inventory', detail: 'Pin the finding, baseline, patch, diff hash, and changed files' },
    { title: 'Coverage', detail: 'Map variants, behavior, adjacent security, and test infrastructure' },
    { title: 'Plan', detail: 'Create executable checks and pass the machine plan validator' },
    { title: 'Execute', detail: 'Run checks in isolated worktrees and record findings and gaps' },
    { title: 'Review', detail: 'Flag omitted paths or evidence that did not exercise real code' },
  ],
}

const INVENTORY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'planPath',
    'baseCommit',
    'patchSha256',
    'changedFiles',
    'evidenceLevel',
    'submodules',
    'findingSummary',
    'runnerPy',
    'runnerScript',
  ],
  properties: {
    planPath: { type: 'string' },
    baseCommit: { type: 'string' },
    patchedCommit: { oneOf: [{ type: 'string' }, { type: 'null' }] },
    patchSha256: { type: 'string' },
    changedFiles: { type: 'array', items: { type: 'string' } },
    evidenceLevel: { type: 'string', enum: ['source', 'build', 'runtime'] },
    submodules: { type: 'array', items: { type: 'string' } },
    findingSummary: { type: 'string' },
    runnerPy: { type: 'string', enum: ['uv run --no-project', 'python3 -IB'] },
    runnerScript: { type: 'string' },
  },
}

const PROPOSAL_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['lens', 'observations', 'proposals'],
  properties: {
    lens: { type: 'string' },
    observations: { type: 'array', items: { type: 'string' } },
    proposals: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'kind', 'rationale', 'covers', 'strategy'],
        properties: {
          id: { type: 'string' },
          kind: {
            type: 'string',
            enum: ['control', 'exploit', 'variant', 'behavior', 'regression', 'security', 'suite'],
          },
          rationale: { type: 'string' },
          covers: { type: 'array', items: { type: 'string' } },
          strategy: { type: 'string' },
        },
      },
    },
  },
}

const PLAN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'complete',
    'planPath',
    'checkCount',
    'coverage',
    'evidenceLevel',
    'validationOutput',
  ],
  properties: {
    complete: { type: 'boolean' },
    planPath: { type: 'string' },
    checkCount: { type: 'integer' },
    coverage: {
      type: 'array',
      items: { type: 'string', enum: ['control', 'exploit', 'variant', 'behavior', 'regression', 'security', 'suite'] },
    },
    evidenceLevel: { type: 'string', enum: ['source', 'build', 'runtime'] },
    validationOutput: { type: 'string' },
    blocker: { type: 'string' },
    allowEnv: { type: 'array', items: { type: 'string' } },
  },
}

const ASSESSMENT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['status', 'findings', 'gaps', 'human_review_required'],
  properties: {
    status: { type: 'string', enum: ['complete', 'incomplete'] },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['check_id', 'kind', 'message'],
        properties: {
          check_id: { type: 'string' },
          kind: { type: 'string', enum: ['exploit', 'variant', 'behavior', 'regression', 'security', 'suite'] },
          message: { type: 'string' },
        },
      },
    },
    gaps: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['check_id', 'reason'],
        properties: {
          check_id: { oneOf: [{ type: 'string' }, { type: 'null' }] },
          reason: { type: 'string' },
        },
      },
    },
    human_review_required: { type: 'boolean', const: true },
  },
}

const REVIEW_OUTCOME_SCHEMA = ASSESSMENT_SCHEMA

const EXECUTION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['hasResult'],
  properties: {
    hasResult: { type: 'boolean' },
    blocker: { type: 'string' },
    resultPath: { type: 'string' },
    reportPath: { type: 'string' },
    assessment: REVIEW_OUTCOME_SCHEMA,
    evidenceLevel: { type: 'string', enum: ['source', 'build', 'runtime'] },
  },
}

const REVIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['lens', 'approved', 'concerns', 'evidenceRead'],
  properties: {
    lens: { type: 'string' },
    approved: { type: 'boolean' },
    concerns: { type: 'array', items: { type: 'string' } },
    // Empty evidenceRead is rejected deterministically by finalStatus() below; keep schema within DSH portable subset.
    evidenceRead: { type: 'array', items: { type: 'string' } },
  },
}

function fnv1aHex(str) {
  let hash = 0x811c9dc5
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

function pathSlug(input, fallback) {
  const raw = typeof input === 'string' ? input.trim() : ''
  if (!raw) return fallback
  const parts = raw.replace(/\\/g, '/').split('/').filter(p => p && p !== '.' && p !== '..')
  const tail = parts.length > 0 ? parts[parts.length - 1] : raw
  const cleanFull = raw.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
  const cleanTail = tail.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
  if (!cleanFull) return fallback
  if (raw.length > 40 || cleanFull.length > 40) {
    const prefix = (cleanTail || cleanFull).slice(0, 31).replace(/-+$/g, '') || fallback
    return `${prefix}-${fnv1aHex(raw)}`
  }
  return cleanFull
}

function tokenizeCli(raw) {
  const tokens = []
  let current = ''
  let quote = null
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]
    if (quote) {
      if (ch === '\\' && i + 1 < raw.length && (raw[i + 1] === quote || raw[i + 1] === '\\')) {
        current += raw[i + 1]
        i += 1
      } else if (ch === quote) {
        quote = null
      } else {
        current += ch
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (/\s/.test(ch)) {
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
}

function parseValidatePatchCli(text) {
  const tokens = tokenizeCli(text)
  const out = {}
  const positionals = []
  let sawFlag = false
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i]
    if ((tok === '--base' || tok === '--base-ref' || tok === '--baseRef') && i + 1 < tokens.length) {
      out.baseRef = tokens[++i]
      sawFlag = true
    } else if (tok.startsWith('--base=')) {
      out.baseRef = tok.slice('--base='.length)
      sawFlag = true
    } else if (tok.startsWith('--base-ref=')) {
      out.baseRef = tok.slice('--base-ref='.length)
      sawFlag = true
    } else if (tok.startsWith('--baseRef=')) {
      out.baseRef = tok.slice('--baseRef='.length)
      sawFlag = true
    } else if ((tok === '--patch' || tok === '--patched-ref' || tok === '--patch-ref' || tok === '--patchRef') && i + 1 < tokens.length) {
      out.patchRef = tokens[++i]
      sawFlag = true
    } else if (tok.startsWith('--patch=')) {
      out.patchRef = tok.slice('--patch='.length)
      sawFlag = true
    } else if (tok.startsWith('--patched-ref=')) {
      out.patchRef = tok.slice('--patched-ref='.length)
      sawFlag = true
    } else if (tok.startsWith('--patch-ref=')) {
      out.patchRef = tok.slice('--patch-ref='.length)
      sawFlag = true
    } else if (tok.startsWith('--patchRef=')) {
      out.patchRef = tok.slice('--patchRef='.length)
      sawFlag = true
    } else if ((tok === '--patch-file' || tok === '--patchFile') && i + 1 < tokens.length) {
      out.patchFile = tokens[++i]
      sawFlag = true
    } else if (tok.startsWith('--patch-file=')) {
      out.patchFile = tok.slice('--patch-file='.length)
      sawFlag = true
    } else if (tok.startsWith('--patchFile=')) {
      out.patchFile = tok.slice('--patchFile='.length)
      sawFlag = true
    } else if (tok === '--workdir' && i + 1 < tokens.length) {
      out.workdir = tokens[++i]
      sawFlag = true
    } else if (tok.startsWith('--workdir=')) {
      out.workdir = tok.slice('--workdir='.length)
      sawFlag = true
    } else if ((tok === '--plugin-root' || tok === '--pluginRoot') && i + 1 < tokens.length) {
      out.pluginRoot = tokens[++i]
      sawFlag = true
    } else if (tok.startsWith('--plugin-root=')) {
      out.pluginRoot = tok.slice('--plugin-root='.length)
      sawFlag = true
    } else if (tok.startsWith('--pluginRoot=')) {
      out.pluginRoot = tok.slice('--pluginRoot='.length)
      sawFlag = true
    } else if (tok === '--finding' && i + 1 < tokens.length) {
      out.finding = tokens[++i]
      sawFlag = true
    } else if (tok.startsWith('--finding=')) {
      out.finding = tok.slice('--finding='.length)
      sawFlag = true
    } else {
      positionals.push(tok)
    }
  }
  if (!sawFlag) return null
  if (out.finding == null && positionals.length > 0) {
    out.finding = positionals.join(' ')
  }
  return out
}

function normalizeArgs(raw) {
  const trim = value => (typeof value === 'string' ? value.trim() : '')
  let source = {}
  if (typeof raw === 'string') {
    const text = raw.trim()
    if (text.startsWith('{')) {
      try {
        const parsed = JSON.parse(text)
        source = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : { finding: raw }
      } catch {
        source = { finding: raw }
      }
    } else {
      const cliParsed = parseValidatePatchCli(text)
      source = cliParsed || { finding: raw }
    }
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    source = raw
  }
  const finding = trim(source.finding)
  const baseRef = trim(source.baseRef)
  const patchFile = trim(source.patchFile)
  const explicitPatchRef = trim(source.patchRef)
  const patchRef = explicitPatchRef || (patchFile ? '' : 'HEAD')
  const pluginRoot = trim(source.pluginRoot)
  const caseSlug = pathSlug(`${finding}-${baseRef}-${patchRef || patchFile}`, 'case')
  const workdir = trim(source.workdir) || `.scratch/workflows/validate-patch/${caseSlug}`
  const out = {
    finding,
    baseRef,
    patchRef,
    patchFile,
    workdir,
  }
  if (pluginRoot) out.pluginRoot = pluginRoot
  return out
}

const shQuote = s => "'" + String(s ?? '').replace(/'/g, "'\\''") + "'"

function isSafeWorkdir(dir) {
  if (typeof dir !== 'string' || !dir) return false
  if (dir.startsWith('/') || dir.startsWith('\\') || /^[A-Za-z]:/.test(dir)) return false
  if (/[\x00-\x1f\x7f\\]/.test(dir)) return false
  return !dir.split('/').some(part => part === '..' || part === '.' || part === '' || part === '.git')
}

function isUnsafeRef(ref) {
  return typeof ref !== 'string' || !ref || /^-|[\x00-\x20\x7f`$\\;|&<>()'"*?!#{}]/.test(ref)
}

function isTrustedRunnerScript(script) {
  if (typeof script !== 'string' || !script) return false
  if (/[\x00\r\n]/.test(script)) return false
  if (!(script.startsWith('/') || /^[A-Za-z]:[/\\]/.test(script))) return false
  const norm = script.replace(/\\/g, '/')
  if (norm.split('/').includes('..')) return false
  return norm.endsWith('/skills/patch-validation/scripts/post_patch_validation.py')
}

function resolveActiveWorkdir(planPath, baseWorkdir) {
  if (typeof planPath !== 'string' || !planPath.endsWith('/plan.json')) return ''
  const dir = planPath.slice(0, -'/plan.json'.length)
  if (!isSafeWorkdir(dir)) return ''
  if (dir !== baseWorkdir) {
    if (!dir.startsWith(baseWorkdir + '-r')) return ''
    const suffix = dir.slice((baseWorkdir + '-r').length)
    if (!/^[1-9]\d*$/.test(suffix)) return ''
  }
  return planPath === dir + '/plan.json' ? dir : ''
}

function argProblems(value) {
  const problems = []
  if (!value.finding) problems.push('finding')
  else if (value.finding.includes('\0')) problems.push('finding (contains NUL)')
  if (!value.baseRef) problems.push('baseRef')
  else if (isUnsafeRef(value.baseRef)) problems.push('baseRef (unsafe ref characters or leading -)')
  if (!value.patchRef && !value.patchFile) problems.push('patchRef or patchFile')
  if (value.patchRef && value.patchFile) problems.push('only one of patchRef or patchFile')
  if (value.patchRef && isUnsafeRef(value.patchRef)) {
    problems.push('patchRef (unsafe ref characters or leading -)')
  }
  if (value.patchFile && (value.patchFile.startsWith('-') || /[\x00\r\n]/.test(value.patchFile))) {
    problems.push('patchFile (unsafe path)')
  }
  if (!isSafeWorkdir(value.workdir)) {
    problems.push('workdir (must be a non-empty relative path without ..)')
  }
  if (value.pluginRoot && /[\x00\r\n]/.test(value.pluginRoot)) {
    problems.push('pluginRoot (unsafe path)')
  }
  return problems
}

function finalStatus(assessment, reviews) {
  if (assessment.findings.length) return 'NEEDS_REPAIR'
  if (assessment.status !== 'complete' || assessment.gaps.length) return 'BLOCKED'
  if (!Array.isArray(reviews) || reviews.length !== 2) return 'REVIEW_REQUIRED'
  if (reviews.some(review => !review || !review.approved)) return 'REVIEW_REQUIRED'
  // Approval only counts when the reviewer names what it read. An empty evidenceRead is a
  // reviewer that rubber-stamped, which is indistinguishable from no review at all.
  if (reviews.some(review => !Array.isArray(review.evidenceRead) || !review.evidenceRead.length)) {
    return 'REVIEW_REQUIRED'
  }
  return 'READY_FOR_HUMAN_REVIEW'
}

const input = normalizeArgs(args)
const problems = argProblems(input)
if (problems.length) {
  log(`BLOCKED: missing or unsafe workflow input: ${problems.join(', ')}`)
  return {
    status: 'BLOCKED',
    humanReviewRequired: true,
    reason: `Supply structured args before launch: ${problems.join(', ')}`,
  }
}

phase('Inventory')

const patchOption = input.patchFile
  ? `--patch-file ${shQuote(input.patchFile)}`
  : `--patched-ref ${shQuote(input.patchRef)}`

const RESOLVE_PROBE = [
  'const fs = require("node:fs"), path = require("node:path"), os = require("node:os"), cp = require("node:child_process");',
  'const [argRoot = "", baseWorkdir = ""] = process.argv.slice(1);',
  'const rel = "skills/patch-validation/scripts/post_patch_validation.py";',
  'const candidates = [];',
  'if (argRoot) candidates.push(path.resolve(argRoot, rel));',
  'if (process.env.CLAUDE_PLUGIN_ROOT) candidates.push(path.resolve(process.env.CLAUDE_PLUGIN_ROOT, rel));',
  'const cfg = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");',
  'const listDirs = d => { try { return fs.readdirSync(d, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name); } catch { return []; } };',
  'const desc = (a, b) => b.localeCompare(a, undefined, { numeric: true });',
  'const cacheDir = path.join(cfg, "plugins", "cache");',
  'for (const org of listDirs(cacheDir).sort(desc)) { const mDir = path.join(cacheDir, org, "mitosis"); for (const ver of listDirs(mDir).sort(desc)) candidates.push(path.join(mDir, ver, rel)); }',
  'const mktDir = path.join(cfg, "plugins", "marketplaces");',
  'candidates.push(path.join(mktDir, "mitosis", rel));',
  'for (const org of listDirs(mktDir).sort(desc)) { candidates.push(path.join(mktDir, org, "plugins", "mitosis", rel)); const mDir = path.join(mktDir, org, "mitosis"); for (const ver of listDirs(mDir).sort(desc)) candidates.push(path.join(mDir, ver, rel)); }',
  'const script = candidates.find(p => { try { return fs.statSync(p).isFile(); } catch { return false; } });',
  'if (!script) { console.error("RUNNER-UNAVAILABLE: post_patch_validation.py not found in trusted roots"); process.exit(2); }',
  'const hasUv = cp.spawnSync("uv", ["--version"], { stdio: "ignore" }).status === 0;',
  'const py = hasUv ? "uv run --no-project" : "python3 -IB";',
  'const norm = path.resolve(script).replace(/\\\\/g, "/");',
  'let workdir = baseWorkdir, n = 1;',
  'while (fs.existsSync(path.join(workdir, "plan.json")) || fs.existsSync(path.join(workdir, "results"))) { workdir = baseWorkdir + "-r" + (n++); }',
  'console.log(JSON.stringify({ runnerPy: py, runnerScript: norm, workdir: workdir, planPath: workdir + "/plan.json" }));',
].join(' ')

const inventory = await agent(
  `Perform only the post-patch-validation scaffold step in the current Git repository. This is a
local validation; do not use the network and do not modify tracked project files.

First, resolve the trusted post_patch_validation.py runner and select a collision-free workdir
(if ${input.workdir}/plan.json or ${input.workdir}/results already exists on disk, choose the next
unused ${input.workdir}-r<N> directory before running scaffold) by running this exact pipe-free
Node command:

  node -e ${shQuote(RESOLVE_PROBE)} ${shQuote(input.pluginRoot || '')} ${shQuote(input.workdir)}

Then read the finding if it is a path, reduce it to one root-cause-and-impact sentence, and run
the resolved runner (<runnerPy> '<runnerScript>') scaffold subcommand with these inputs (pass each
value single-quoted in shell):

  finding: ${shQuote(input.finding)}
  base ref: ${shQuote(input.baseRef)}
  patch option: ${patchOption}
  scaffold flag: --evidence-level source
  plan path: <single-quoted resolved planPath from the probe, default ${shQuote(input.workdir + '/plan.json')}>

Use the finding's stable ID when one exists; otherwise use 'patch-finding'. Run one command at a
time with no pipes or chained shell operators. Return runnerPy and runnerScript from the probe
alongside the values printed by scaffold (if the probe exits 2, return runnerScript="" so the
workflow halts BLOCKED without executing untrusted scripts).`,
  { schema: INVENTORY_SCHEMA, label: 'inventory', phase: 'Inventory' },
)

if (!inventory) {
  return {
    status: 'BLOCKED',
    humanReviewRequired: true,
    reason: 'inventory agent returned no pinned plan',
  }
}

const validRunnerPy =
  inventory.runnerPy === 'uv run --no-project' || inventory.runnerPy === 'python3 -IB'
if (!validRunnerPy || !isTrustedRunnerScript(inventory.runnerScript)) {
  return {
    status: 'BLOCKED',
    humanReviewRequired: true,
    reason: 'trusted post_patch_validation.py runner unavailable',
  }
}
const trustedRunner = inventory.runnerPy + ' ' + shQuote(inventory.runnerScript)

const activeWorkdir = resolveActiveWorkdir(inventory.planPath, input.workdir)
if (!activeWorkdir) {
  return {
    status: 'BLOCKED',
    humanReviewRequired: true,
    reason: 'invalid inventory planPath',
  }
}

phase('Coverage')

const LENSES = [
  {
    key: 'root-cause',
    brief:
      'Trace the vulnerable invariant through every sibling caller and alternate entry/output path. Propose the original exploit assertion plus at least one meaningfully distinct root-cause variant. Include error and teardown paths when ownership or lifetime is involved.',
  },
  {
    key: 'behavior',
    brief:
      'Identify stable benign behavior that must remain byte-identical, plus targeted non-security regressions at the boundaries changed by the patch. Avoid outputs containing time, randomness, addresses, or unordered collections.',
  },
  {
    key: 'adjacent-security',
    brief:
      'Look specifically for a new vulnerability introduced by the patch: ownership, cleanup, authorization, bounds, concurrency, error handling, and state-transition regressions. Propose checks that should pass on both base and patch.',
  },
  {
    key: 'harness',
    brief:
      'Find the smallest deterministic project-native build/test command, sanitizer, or bounded fixed-seed fuzz corpus. Also propose a benign harness control that proves both worktrees can execute the relevant component.',
  },
]

const proposals = await parallel(
  LENSES.map(lens => () =>
    agent(
      `Read the finding, the pinned plan at ${inventory.planPath}, the changed files, and both Git
revisions without checking either revision out over the user's working tree. Work read-only.

Your coverage lens is ${lens.key}: ${lens.brief}

Return concrete check proposals for the post-patch-validation plan. Each proposal needs a stable
ID, one supported kind, a falsifiable rationale, the exact code path/invariant it covers, and an
implementation strategy. Do not claim a path is covered merely because the diff mentions it.
Do not write tests yet; the Plan phase owns all artifacts.`,
      { schema: PROPOSAL_SCHEMA, label: `coverage:${lens.key}`, phase: 'Coverage', disallowedTools: ['Bash', 'Edit', 'Write'] },
    ),
  ),
)

if (proposals.length !== LENSES.length || proposals.some(value => !value)) {
  return {
    status: 'BLOCKED',
    humanReviewRequired: true,
    reason: 'one or more fixed coverage lenses returned no result',
  }
}

phase('Plan')

const planned = await agent(
  `Load the mitosis:patch-validation skill. Turn the fixed-lens proposals below into a complete,
executable validation plan at ${inventory.planPath}. You may write helper test artifacts only
under ${activeWorkdir}/checks; do not edit tracked project files or the patch.

PROPOSALS
${JSON.stringify(proposals, null, 2)}

Run \`${trustedRunner} print-schema\` before editing the plan. Use argv arrays and the
{checkout}, {plan_dir}, {scratch}, and {side} placeholders; never use shell command strings, pipes,
redirections, or chained commands, and write only under {scratch}. The {side} placeholder and
PPV_SIDE are unavailable to exploit and variant checks. Every helper must invoke real project code.
Sort checks by ID and supply every required kind. Exploit and variant safety
assertions must fail on the vulnerable base and pass on the patch, and each must print PPV_REACHED
flushed immediately before its assertion or that check leaves a validation gap. Security checks
must pass on both revisions. Behavior checks cover only contracts that should remain unchanged,
and their output must be stable enough for exact comparison. Suite checks run on the patch first.
If a suite completes and fails, the runner also runs it on baseline to assess attribution.

Replace the scaffolded source evidence_level with the highest level the completed checks honestly
support: keep source when only source or patch invariants run, use build when target code is
compiled or analyzed without executing the reported behavior, and use runtime only when the
exploit and variant checks execute the affected component. Return that value as evidenceLevel.
Exploit and variant assertions must
test only the security invariant; put liveness, exact error type, timing, and compatibility in
behavior or regression checks. Preserve the scaffolded submodules list unless another pinned
submodule is demonstrably required.

Checks run under a fixed minimal environment. If the project's toolchain needs host variables
beyond PATH and HOME, list their names in allowEnv rather than hardcoding host paths into the
plan. Never list a credential; the values are recorded in result.json.

Run \`${trustedRunner} validate-plan --plan ${shQuote(inventory.planPath)}\` when done. If the evidence cannot honestly cover every required kind, do not
invent a check: return complete=false with the blocker and preserve the incomplete plan.`,
  { schema: PLAN_SCHEMA, label: 'plan', phase: 'Plan' },
)

if (!planned || !planned.complete) {
  return {
    status: 'BLOCKED',
    humanReviewRequired: true,
    reason: planned ? planned.blocker || planned.validationOutput : 'plan agent returned nothing',
    planPath: planned && planned.planPath === activeWorkdir + '/plan.json' ? planned.planPath : inventory.planPath,
  }
}

if (planned.planPath !== activeWorkdir + '/plan.json') {
  return {
    status: 'BLOCKED',
    humanReviewRequired: true,
    reason: 'invalid planned planPath',
    planPath: inventory.planPath,
  }
}

phase('Execute')

function withMechanicalOp(spec, fallbackPrompt) {
  return `<!--mitosis-io:${JSON.stringify(spec).replace(/-->/g, '--\\u003e')}-->\n${fallbackPrompt}`
}

const allowedEnvNames = (Array.isArray(planned.allowEnv) ? planned.allowEnv : []).filter(name =>
  /^[A-Za-z_][A-Za-z0-9_]*$/.test(name),
)
const allowEnvFlags = allowedEnvNames.map(name => `--allow-env ${name}`).join(' ')

const execution = await agent(
  withMechanicalOp(
    {
      op: 'patch_run_runner',
      runnerPy: inventory.runnerPy,
      runnerScript: inventory.runnerScript,
      planPath: planned.planPath,
      outputDir: `${activeWorkdir}/results`,
      allowEnv: allowedEnvNames,
      pluginRootHint: input.pluginRoot || '',
    },
    `Execute the post-patch-validation Python runner (\`${trustedRunner}\`) exactly once:

  runner: ${trustedRunner}
  plan: ${shQuote(planned.planPath)}
  output: ${activeWorkdir}/results
  extra flags: ${allowEnvFlags || '(none)'}

The runner exits 0 for complete checks without findings, 1 for complete checks with findings,
10 for incomplete validation, and 64 for invalid inputs. An incomplete result can still contain
supported findings. A nonzero Bash result is not a reason to rerun it. Read result.json and return
hasResult=true with its exact assessment object, evidence level, and artifact paths. Preserve
every finding and gap. If the runner produced no result artifact, return hasResult=false with
its error as blocker. Do not invent an assessment for a run that did not produce one.
Do not edit the plan, patch, checks, or result.`,
  ),
  { schema: EXECUTION_SCHEMA, label: 'execute', phase: 'Execute' },
)

if (
  !execution || !execution.hasResult || !execution.assessment ||
  !execution.resultPath || !execution.reportPath || !execution.evidenceLevel
) {
  return {
    status: 'BLOCKED',
    humanReviewRequired: true,
    reason: execution?.blocker || 'execution agent returned no machine result',
    planPath: planned.planPath,
  }
}

phase('Review')

const REVIEW_LENSES = [
  {
    key: 'surface-completeness',
    brief:
      'Try to find a root-cause sibling, alternate entry/output path, error path, boundary, or teardown path omitted from the declared covers fields. Read the relevant source rather than trusting the plan summary.',
  },
  {
    key: 'evidence-integrity',
    brief:
      'Read result.json, patch.diff, plan.snapshot.json, the raw logs, and every content-addressed helper artifact referenced by each run\'s argv_files (including scripts passed to interpreters, not only argv[0]). Verify the recorded hashes, and reject a relevant helper whose argv_files record has no artifact. Reject mocks, reimplemented vulnerable logic, a test that never invokes real project code, empty output, a harness that prints the marker without exercising the vulnerable path, or commands whose observations do not support their declared kind.',
  },
]

const reviews = await parallel(
  REVIEW_LENSES.map(lens => () =>
    agent(
      `Review the completed post-patch evidence read-only under ${activeWorkdir}/results.

Your lens is ${lens.key}: ${lens.brief}

The runner assessment is ${JSON.stringify(execution.assessment)}. Preserve this recorded result.
Keep reviewer concerns separate from its findings and gaps. Set approved=false when the supplied
evidence is incomplete or invalid under your lens, list concrete
concerns with file/function/check IDs, and list every artifact you actually read. Missing evidence
is a concern, not consent. Do not run the validation again and do not edit artifacts.`,
      { schema: REVIEW_SCHEMA, label: `review:${lens.key}`, phase: 'Review', disallowedTools: ['Bash', 'Edit', 'Write'] },
    ),
  ),
)

const status = finalStatus(execution.assessment, reviews)
return {
  status,
  assessment: execution.assessment,
  evidenceLevel: execution.evidenceLevel,
  humanReviewRequired: true,
  planPath: planned.planPath,
  resultPath: execution.resultPath,
  reportPath: execution.reportPath,
  reviews: reviews.filter(Boolean),
}
