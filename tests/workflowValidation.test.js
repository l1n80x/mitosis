'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  CANONICAL_PRELUDE_HELPERS,
  scanWorkflowSource,
  validateWorkflowSource,
  validateWorkflowsDir,
} = require('../scripts/validateWorkflows.js');
const {
  withMechanicalOp: hostWithMechanicalOp,
  executeMechanicalOp,
} = require('../hooks/workflowMechanicalIo.js');
const { encodeStepEnvelope } = require('../hooks/workflowEnvelope.js');
const { loadWorkflow } = require('./helpers/workflowHarness.js');

const ROOT = path.resolve(__dirname, '..');
const WORKFLOWS_DIR = path.join(ROOT, 'workflows');
const WORKFLOW_FILES = [
  'audit-context.js',
  'improve.js',
  'repowiki-sync.js',
  'spec-compliance.js',
  'validate-patch.js',
];

function minMeta(name) {
  return `export const meta = {
  name: '${name}',
  description: 'unit test workflow',
  whenToUse: 'unit testing',
  phases: [{ title: 'Run', detail: 'execute' }],
};
phase('Run');
`;
}

test('validateWorkflowSource rejects unescaped JSON.stringify or raw variables inside <!--mitosis-io:...--> markers', () => {
  const unescapedTemplate = `${minMeta('unescaped-tpl')}
const spec = { op: 'write_ledger', content: 'a --> b' };
const prompt = \`<!--mitosis-io:\${JSON.stringify(spec)}-->\\nFallback\`;
return { prompt };
`;
  const r1 = validateWorkflowSource(unescapedTemplate, { filename: 'unescaped-tpl.js' });
  assert.equal(r1.ok, false);
  assert.ok(
    r1.errors.some((e) => /mitosis-io/.test(e.message) && /-->/.test(e.message)),
    `expected mitosis-io escaping error, got ${JSON.stringify(r1.errors)}`,
  );

  const unescapedConcat = `${minMeta('unescaped-concat')}
const spec = { op: 'write_ledger' };
const prompt = '<!--mitosis-io:' + JSON.stringify(spec) + '-->\\nFallback';
return { prompt };
`;
  const r2 = validateWorkflowSource(unescapedConcat, { filename: 'unescaped-concat.js' });
  assert.equal(r2.ok, false);
  assert.ok(
    r2.errors.some((e) => /mitosis-io/.test(e.message)),
    `expected mitosis-io escaping error on string concat, got ${JSON.stringify(r2.errors)}`,
  );

  const unescapedVar = `${minMeta('unescaped-var')}
const rawJson = JSON.stringify({ op: 'write_ledger' });
const prompt = \`<!--mitosis-io:\${rawJson}-->\\nFallback\`;
return { prompt };
`;
  const r3 = validateWorkflowSource(unescapedVar, { filename: 'unescaped-var.js' });
  assert.equal(r3.ok, false);
  assert.ok(
    r3.errors.some((e) => /mitosis-io/.test(e.message)),
    `expected mitosis-io escaping error on unescaped variable interpolation, got ${JSON.stringify(r3.errors)}`,
  );

  // Single-backslash '-->' in JS source decodes to '-->' at JS parse time (no-op replace!) and must fail
  const singleBackslashNoop = `${minMeta('single-bs')}
const prompt = \`<!--mitosis-io:\${JSON.stringify({ op: 'write_ledger' }).replace(/-->/g, '--\\u003e')}-->\\nFallback\`;
return { prompt };
`;
  const r4 = validateWorkflowSource(singleBackslashNoop, { filename: 'single-bs.js' });
  assert.equal(r4.ok, false);
  assert.ok(
    r4.errors.some((e) => /mitosis-io/.test(e.message)),
    `expected single-backslash no-op escape to fail, got ${JSON.stringify(r4.errors)}`,
  );

  // Appending unescaped data after .replace(/-->/g, '--\\u003e') inside ${...} must also fail
  const trailingUnescaped = `${minMeta('trailing-raw')}
const extra = '-->';
const prompt = \`<!--mitosis-io:\${JSON.stringify({ op: 'write_ledger' }).replace(/-->/g, '--\\\\u003e') + extra}-->\\nFallback\`;
return { prompt };
`;
  const r5 = validateWorkflowSource(trailingUnescaped, { filename: 'trailing-raw.js' });
  assert.equal(r5.ok, false);
  assert.ok(
    r5.errors.some((e) => /mitosis-io/.test(e.message)),
    `expected trailing unescaped expression to fail, got ${JSON.stringify(r5.errors)}`,
  );

  // Form 1: Second unescaped ${...} interpolation after a valid first ${...} before '-->' must fail
  const secondInterp = `${minMeta('second-interp')}
const s = { op: 'write_ledger' }, u = '-->';
return { p: \`<!--mitosis-io:\${JSON.stringify(s).replace(/-->/g, '--\\\\u003e')}\${JSON.stringify(u)}-->\\nfb\` };
`;
  const r6 = validateWorkflowSource(secondInterp, { filename: 'second-interp.js' });
  assert.equal(r6.ok, false);
  assert.ok(r6.errors.some((e) => /mitosis-io/.test(e.message)), JSON.stringify(r6.errors));

  // Form 1: Missing closing '-->' after ${...} must fail
  const unclosedForm1 = `${minMeta('unclosed-f1')}
const s = { op: 'write_ledger' };
return { p: \`<!--mitosis-io:\${JSON.stringify(s).replace(/-->/g, '--\\\\u003e')}\\nfb\` };
`;
  const r7 = validateWorkflowSource(unclosedForm1, { filename: 'unclosed-f1.js' });
  assert.equal(r7.ok, false);
  assert.ok(r7.errors.some((e) => /mitosis-io/.test(e.message)), JSON.stringify(r7.errors));

  // Form 2: Unclosed string concatenation missing "+ '-->'" must fail
  const unclosedForm2 = `${minMeta('unclosed-f2')}
const s = { op: 'write_ledger' };
return { p: '<!--mitosis-io:' + JSON.stringify(s).replace(/-->/g, '--\\\\u003e') };
`;
  const r8 = validateWorkflowSource(unclosedForm2, { filename: 'unclosed-f2.js' });
  assert.equal(r8.ok, false);
  assert.ok(r8.errors.some((e) => /mitosis-io/.test(e.message)), JSON.stringify(r8.errors));

  // Form 3: Static literal with single-backslash > / \x3e / \u{3e} unescapes to raw '-->' at runtime and must fail
  for (const [tag, badEscape] of [
    ['u003e', '--\\u003e'],
    ['x3e', '--\\x3e'],
    ['ubrace', '--\\u{3e}'],
  ]) {
    const brokenStatic = `${minMeta(`broken-static-${tag}`)}
const p = '<!--mitosis-io:{"op":"write_ledger","bad":"${badEscape}"}-->\\nFb';
return { p };
`;
    const rBroken = validateWorkflowSource(brokenStatic, { filename: `broken-${tag}.js` });
    assert.equal(rBroken.ok, false, `expected ${tag} single-backslash escape to fail`);
    assert.ok(rBroken.errors.some((e) => /mitosis-io/.test(e.message)), JSON.stringify(rBroken.errors));
  }

  // Form 3: Static literal with nested own "__proto__" key must fail static validation (matching runtime inspectIoGraph)
  const nestedProtoStatic = `${minMeta('nested-proto-static')}
const p = '<!--mitosis-io:{"op":"write_ledger","nested":{"__proto__":{"polluted":true}}}-->\\nFb';
return { p };
`;
  const rNestedProto = validateWorkflowSource(nestedProtoStatic, { filename: 'nested-proto-static.js' });
  assert.equal(rNestedProto.ok, false);
  assert.ok(rNestedProto.errors.some((e) => /mitosis-io/.test(e.message)), JSON.stringify(rNestedProto.errors));

  // Properly escaped markers (regex replace, replaceAll, valid double-quoted & single-quoted static JSON, plus comment mentions) must pass
  const escapedOk = `${minMeta('escaped-ok')}
// Doc comment example: <!--mitosis-io:\${JSON.stringify(spec)}--> should be ignored in comments
function withMechanicalOp(spec, fallbackPrompt) {
  return \`<!--mitosis-io:\${JSON.stringify(spec).replace(/-->/g, '--\\\\u003e')}-->\\n\${fallbackPrompt}\`
}
const alt = '<!--mitosis-io:' + JSON.stringify({ op: 'write_ledger' }).replaceAll('-->', '--\\\\u003e') + '-->\\nFallback';
const dqStatic = "<!--mitosis-io:{\\"op\\":\\"write_ledger\\",\\"note\\":\\"say \\\\\\"hi\\\\\\"\\"}-->\\nfb";
const sqStatic = '<!--mitosis-io:{"op":"write_ledger","safe":"--\\\\\\\\u003e"}-->\\nfb';
const tplStatic = \`<!--mitosis-io:{"op":"write_ledger"}-->\\n\${alt}\`;
return { p: withMechanicalOp({ op: 'write_ledger' }, 'fb'), alt, dqStatic, sqStatic, tplStatic };
`;
  const rOk = validateWorkflowSource(escapedOk, { filename: 'escaped-ok.js' });
  assert.equal(rOk.ok, true, JSON.stringify(rOk.errors, null, 2));
});

test('validateWorkflowSource rejects <!--mitosis-preset:...-->, <!--mitosis-disallow:...-->, and unvalidated/malformed <!--mitosis-thread:...--> markers', () => {
  // 1. Host-reserved <!--mitosis-preset:...--> and <!--mitosis-disallow:...--> headers are forbidden in workflows
  for (const [tag, snippet] of [
    ['static-preset', `const p = '<!--mitosis-preset:mitosis-implementer-->\\nRun';`],
    ['tpl-preset', `const x = 'mitosis-wf-ro'; const p = \`<!--mitosis-preset:\${x}-->\\nRun\`;`],
    ['static-disallow', `const p = '<!--mitosis-disallow:skill-->\\nRun';`],
    ['concat-disallow', `const t = 'bash'; const p = '<!--mitosis-disallow:' + t + '-->\\nRun';`],
    ['split-prefix-concat', `const p = '<!--mitosis-' + 'preset:mitosis-implementer-->\\nRun';`],
    ['interp-prefix', `const k = 'preset'; const p = \`<!--mitosis-\${k}:mitosis-implementer-->\\nRun\`;`],
    ['escaped-preset', `const p = '<!--mitosis-\\x70reset:mitosis-implementer-->\\nRun';`],
    ['escaped-disallow', `const p = '<!--mitosis-disallow\\u003askill-->\\nRun';`],
  ]) {
    const src = `${minMeta(`forbid-${tag}`)}\n${snippet}\nreturn { p };\n`;
    const res = validateWorkflowSource(src, { filename: `forbid-${tag}.js` });
    assert.equal(res.ok, false, `expected ${tag} to fail static workflow validation`);
    assert.ok(
      res.errors.some((e) => /mitosis-(?:preset|disallow|\$)|control header/i.test(e.message)),
      `unexpected error for ${tag}: ${JSON.stringify(res.errors)}`,
    );
  }

  // 2. Raw dynamic interpolation, concatenation, unclosed, or malformed static <!--mitosis-thread:...--> markers must fail
  for (const [tag, snippet] of [
    ['raw-interp', `const raw = 'x'; const p = \`<!--mitosis-thread:\${raw}-->\\nBody\`;`],
    ['repowiki-raw-interp', `const job = { path: '/repowiki/a.md' }; const p = \`<!--mitosis-thread:repowiki:\${job.path}-->\\nBody\`;`],
    ['concat-thread', `const raw = 'x'; const p = '<!--mitosis-thread:' + raw + '-->\\nBody';`],
    ['unclosed-thread', `const p = '<!--mitosis-thread:repowiki:/repowiki/a.md\\nBody';`],
    ['empty-thread', `const p = '<!--mitosis-thread:-->\\nBody';`],
    ['dotdot-thread', `const p = '<!--mitosis-thread:repowiki:../escape.md-->\\nBody';`],
    ['padded-thread', `const p = '<!--mitosis-thread: repowiki:/repowiki/a.md-->\\nBody';`],
    ['escaped-gt-thread', `const p = '<!--mitosis-thread:repowiki:/repowiki/a--\\u003eb.md-->\\nBody';`],
    ['escaped-nl-thread', `const p = '<!--mitosis-thread:repowiki:/repowiki/a\\nb.md-->\\nBody';`],
    ['overlong-thread', `const p = '<!--mitosis-thread:${'a'.repeat(201)}-->\\nBody';`],
    ['trailing-junk-thread', `const p = '<!--mitosis-thread:repowiki:/repowiki/a.md--> trailing\\nBody';`],
    ['trailing-interp-no-nl', `const x = 'y'; const p = \`<!--mitosis-thread:repowiki:/repowiki/a.md-->\${x}\`;`],
    ['trailing-concat-no-nl', `const x = 'y'; const p = '<!--mitosis-thread:repowiki:/repowiki/a.md-->' + x;`],
    ['repowiki-concat-thread', `const p = '<!--mitosis-thread:repowiki:' + 'a.md' + '-->\\nBody';`],
    ['escaped-thread-prefix', `const p = '<!--mitosis-\\x74hread:repowiki:/repowiki/a.md-->\\nBody';`],
    ['line-cont-thread-prefix', `const p = '<!--mitosis-\\\nthread:repowiki:/repowiki/a.md-->\\nBody';`],
  ]) {
    const src = `${minMeta(`bad-thread-${tag}`)}\n${snippet}\nreturn { p };\n`;
    const res = validateWorkflowSource(src, { filename: `bad-thread-${tag}.js` });
    assert.equal(res.ok, false, `expected ${tag} to fail static thread header validation`);
    assert.ok(
      res.errors.some((e) => /mitosis-thread|control header/i.test(e.message)),
      `unexpected error for ${tag}: ${JSON.stringify(res.errors)}`,
    );
  }

  // 3. Tampered non-canonical withThreadHeader must fail both canonical-prelude and dynamic-thread checks
  const tamperedThreadHelper = `${minMeta('tampered-thread-helper')}
function withThreadHeader(threadKey, prompt) {
  return \`<!--mitosis-thread:\${threadKey}-->\\n\${prompt}\`
}
return { p: withThreadHeader('repowiki:/repowiki/quickstart.md', 'Body') };
`;
  const rTampered = validateWorkflowSource(tamperedThreadHelper, { filename: 'tampered-thread-helper.js' });
  assert.equal(rTampered.ok, false);
  assert.ok(rTampered.errors.some((e) => /withThreadHeader/.test(e.message)), JSON.stringify(rTampered.errors));

  // 4. Canonical withThreadHeader, valid closed single-line static thread header, and comment mentions must pass
  assert.ok(CANONICAL_PRELUDE_HELPERS.withThreadHeader, 'expected canonical withThreadHeader prelude spec');
  const validThreadSrc = `${minMeta('valid-thread-ok')}
// Comment mention: <!--mitosis-preset:mitosis-wf-ro--> and <!--mitosis-thread:\${raw}--> are ignored in comments
${CANONICAL_PRELUDE_HELPERS.withThreadHeader.source}
const viaHelper = withThreadHeader('repowiki:/repowiki/quickstart.md', 'Author quickstart');
const viaStatic = '<!--mitosis-thread:repowiki:/repowiki/架构/概览.md-->\\nAuthor overview';
const cutMarker = 'Repair delta\\n<!--mitosis-thread-context-->\\nStatic seed';
return { viaHelper, viaStatic, cutMarker };
`;
  const rValid = validateWorkflowSource(validThreadSrc, { filename: 'valid-thread-ok.js' });
  assert.equal(rValid.ok, true, JSON.stringify(rValid.errors, null, 2));

  // 5. Malformed unclosed template literal at EOF must fail syntax validation cleanly without hanging
  const unclosedEofTpl = `${minMeta('unclosed-eof-tpl')}\nconst x = 1;\nconst p = \`\${x}`;
  const rUnclosedEof = validateWorkflowSource(unclosedEofTpl, { filename: 'unclosed-eof-tpl.js' });
  assert.equal(rUnclosedEof.ok, false);
});

test('validateWorkflowSource rejects divergent prelude helper signatures and non-canonical helper implementations', () => {
  const badTokenizeSig = `${minMeta('bad-tok-sig')}
function tokenizeCli(raw, allowEmpty) {
  return String(raw || '').split(/\\s+/);
}
return { tokens: tokenizeCli('a b', false) };
`;
  const rTokSig = validateWorkflowSource(badTokenizeSig, { filename: 'bad-tok-sig.js' });
  assert.equal(rTokSig.ok, false);
  assert.ok(
    rTokSig.errors.some((e) => /tokenizeCli/.test(e.message) && /signature/i.test(e.message)),
    JSON.stringify(rTokSig.errors),
  );

  const badArrowTokenize = `${minMeta('bad-tok-arrow')}
const tokenizeCli = () => [];
return { tokens: tokenizeCli() };
`;
  const rTokArrow = validateWorkflowSource(badArrowTokenize, { filename: 'bad-tok-arrow.js' });
  assert.equal(rTokArrow.ok, false);
  assert.ok(
    rTokArrow.errors.some((e) => /tokenizeCli/.test(e.message)),
    JSON.stringify(rTokArrow.errors),
  );

  const badFnvSig = `${minMeta('bad-fnv-sig')}
function fnv1aHex(str, seed) {
  return String(seed || '00000000');
}
return { h: fnv1aHex('abc', 0) };
`;
  const rFnvSig = validateWorkflowSource(badFnvSig, { filename: 'bad-fnv-sig.js' });
  assert.equal(rFnvSig.ok, false);
  assert.ok(
    rFnvSig.errors.some((e) => /fnv1aHex/.test(e.message) && /signature/i.test(e.message)),
    JSON.stringify(rFnvSig.errors),
  );

  const retiredFnvAlias = `${minMeta('retired-fnv1a8')}
const fnv1a8 = (str) => str;
return { h: fnv1a8('abc') };
`;
  const rFnvAlias = validateWorkflowSource(retiredFnvAlias, { filename: 'retired-fnv1a8.js' });
  assert.equal(rFnvAlias.ok, false);
  assert.ok(
    rFnvAlias.errors.some((e) => /fnv1a8/.test(e.message) && /fnv1aHex/.test(e.message)),
    JSON.stringify(rFnvAlias.errors),
  );

  const divergentFnvBody = `${minMeta('bad-fnv-body')}
function fnv1aHex(str) {
  return String(str.length).padStart(8, '0');
}
return { h: fnv1aHex('abc') };
`;
  const rFnvBody = validateWorkflowSource(divergentFnvBody, { filename: 'bad-fnv-body.js' });
  assert.equal(rFnvBody.ok, false);
  assert.ok(
    rFnvBody.errors.some((e) => /fnv1aHex/.test(e.message) && /canonical/i.test(e.message)),
    JSON.stringify(rFnvBody.errors),
  );

  const orphanPathSlug = `${minMeta('bad-slug')}
function pathSlug(input, fallback) {
  return String(input || fallback);
}
return { s: pathSlug('a', 'b') };
`;
  const rSlug = validateWorkflowSource(orphanPathSlug, { filename: 'bad-slug.js' });
  assert.equal(rSlug.ok, false);
  assert.ok(
    rSlug.errors.some((e) => /pathSlug/.test(e.message)),
    JSON.stringify(rSlug.errors),
  );

  // async function, function*, and async function* declarations of canonical or retired prelude helpers must fail
  const asyncTokenize = `${minMeta('async-tok')}
async ${CANONICAL_PRELUDE_HELPERS.tokenizeCli.source}
return { t: await tokenizeCli('a') };
`;
  const rAsyncTok = validateWorkflowSource(asyncTokenize, { filename: 'async-tok.js' });
  assert.equal(rAsyncTok.ok, false);
  assert.ok(rAsyncTok.errors.some((e) => /tokenizeCli/.test(e.message)), JSON.stringify(rAsyncTok.errors));

  const asyncFnv = `${minMeta('async-fnv')}
async ${CANONICAL_PRELUDE_HELPERS.fnv1aHex.source}
return { h: fnv1aHex('abc') };
`;
  const rAsyncFnv = validateWorkflowSource(asyncFnv, { filename: 'async-fnv.js' });
  assert.equal(rAsyncFnv.ok, false);
  assert.ok(rAsyncFnv.errors.some((e) => /fnv1aHex/.test(e.message)), JSON.stringify(rAsyncFnv.errors));

  const genTokenize = `${minMeta('gen-tok')}
function* tokenizeCli(raw, extra) { yield raw; }
return { t: [...tokenizeCli('a', 1)] };
`;
  const rGenTok = validateWorkflowSource(genTokenize, { filename: 'gen-tok.js' });
  assert.equal(rGenTok.ok, false);
  assert.ok(rGenTok.errors.some((e) => /tokenizeCli/.test(e.message)), JSON.stringify(rGenTok.errors));

  const asyncGenFnv = `${minMeta('async-gen-fnv')}
${CANONICAL_PRELUDE_HELPERS.fnv1aHex.source.replace(/^function fnv1aHex/, 'async function* fnv1aHex')}
return { h: fnv1aHex('abc') };
`;
  const rAsyncGenFnv = validateWorkflowSource(asyncGenFnv, { filename: 'async-gen-fnv.js' });
  assert.equal(rAsyncGenFnv.ok, false);
  assert.ok(rAsyncGenFnv.errors.some((e) => /fnv1aHex/.test(e.message)), JSON.stringify(rAsyncGenFnv.errors));
});

test('all 5 shipped workflows remain self-contained ESM scripts with identical prelude helper behavior', () => {
  const report = validateWorkflowsDir(ROOT);
  assert.equal(report.ok, true, JSON.stringify(report.errors, null, 2));
  assert.equal(report.workflows.length, 5);

  const loadedByFile = new Map();
  for (const file of WORKFLOW_FILES) {
    const fullPath = path.join(WORKFLOWS_DIR, file);
    const raw = fs.readFileSync(fullPath, 'utf8');
    const { codeOnly } = scanWorkflowSource(raw);
    // Must stay 100% self-contained without JS import/require calls
    assert.doesNotMatch(codeOnly, /\bimport\b/, `${file} must not contain JS import statements or dynamic import()`);
    assert.doesNotMatch(codeOnly, /\brequire\s*\(/, `${file} must not call require()`);
    loadedByFile.set(file, loadWorkflow(fullPath));
  }

  // 1. tokenizeCli parity across audit-context, spec-compliance, repowiki-sync, validate-patch
  const cliInputs = [
    '',
    '   ',
    `'src/my pool' --spec "docs/white\\"paper.md" --limit=5`,
    `--message 'fix \\'quoted\\' arg' --path sub\\\\dir`,
  ];
  const tokenizeOwners = ['audit-context.js', 'spec-compliance.js', 'repowiki-sync.js', 'validate-patch.js'];
  const refTokenize = loadedByFile.get(tokenizeOwners[0]).extractFunction('tokenizeCli');
  for (const owner of tokenizeOwners.slice(1)) {
    const fn = loadedByFile.get(owner).extractFunction('tokenizeCli');
    for (const sample of cliInputs) {
      assert.deepEqual(
        Array.from(fn(sample)),
        Array.from(refTokenize(sample)),
        `tokenizeCli mismatch between ${tokenizeOwners[0]} and ${owner} on ${JSON.stringify(sample)}`,
      );
    }
  }

  // 2. fnv1aHex & pathSlug parity across audit-context, spec-compliance, validate-patch, improve
  const slugOwners = ['audit-context.js', 'spec-compliance.js', 'validate-patch.js', 'improve.js'];
  const slugInputs = [
    ['', 'fallback'],
    ['   ', 'fallback'],
    ['..', 'repo'],
    ['./', 'repo'],
    ['../../../contracts/Vault', 'repo'],
    ['../../../deeply/nested/module/path/over/forty/chars/VaultCore', 'repo'],
    ['CVE-2026-99999-heap-overflow-in-extremely-long-component-name', 'case'],
    ['skills\\my.skill', 'target'],
  ];
  const refFnv = loadedByFile.get(slugOwners[0]).extractFunction('fnv1aHex');
  const refSlug = loadedByFile.get(slugOwners[0]).extractFunction('pathSlug');
  for (const owner of slugOwners.slice(1)) {
    const fnFnv = loadedByFile.get(owner).extractFunction('fnv1aHex');
    const fnSlug = loadedByFile.get(owner).extractFunction('pathSlug');
    for (const [inp, fb] of slugInputs) {
      assert.equal(fnFnv(inp), refFnv(inp), `fnv1aHex mismatch in ${owner} on ${JSON.stringify(inp)}`);
      assert.equal(fnSlug(inp, fb), refSlug(inp, fb), `pathSlug mismatch in ${owner} on ${JSON.stringify(inp)}`);
    }
  }

  // 3. sanitizeOutDir parity across audit-context, spec-compliance
  const sanitizeOwners = ['audit-context.js', 'spec-compliance.js'];
  const sanitizeInputs = [
    ['', '.scratch/default'],
    ['../escape', '.scratch/default'],
    ['a/../../escape', '.scratch/default'],
    ['/abs/escape', '.scratch/default'],
    ['C:\\win\\escape', '.scratch/default'],
    ['.git/hooks', '.scratch/default'],
    ['.scratch/workflows/custom/', '.scratch/default'],
  ];
  const refSanitize = loadedByFile.get(sanitizeOwners[0]).extractFunction('sanitizeOutDir');
  const otherSanitize = loadedByFile.get(sanitizeOwners[1]).extractFunction('sanitizeOutDir');
  for (const [custom, defDir] of sanitizeInputs) {
    assert.equal(otherSanitize(custom, defDir), refSanitize(custom, defDir));
  }

  // 4. withMechanicalOp parity across improve, repowiki-sync, validate-patch AND host workflowMechanicalIo
  const mechOwners = ['improve.js', 'repowiki-sync.js', 'validate-patch.js'];
  const sampleSpec = {
    op: 'write_ledger',
    root: '/repo',
    outDir: '/repo/.scratch',
    ledgerPath: '/repo/.scratch/ledger.json',
    content: '<!-- comment -->\nnext --> line',
  };
  const expectedEnvelope = hostWithMechanicalOp(sampleSpec, 'Fallback instructions');
  for (const owner of mechOwners) {
    const wfMech = loadedByFile.get(owner).extractFunction('withMechanicalOp');
    assert.equal(
      wfMech(sampleSpec, 'Fallback instructions'),
      expectedEnvelope,
      `withMechanicalOp mismatch in ${owner}`,
    );
  }

  // 5. withThreadHeader parity between repowiki-sync.js and host encodeStepEnvelope
  const wfWithThreadHeader = loadedByFile.get('repowiki-sync.js').extractFunction('withThreadHeader');
  for (const [threadKey, promptText] of [
    ['repowiki:/repowiki/quickstart.md', 'Author quickstart'],
    ['repowiki:/repowiki/架构/概览.md', 'Repair 1\n<!--mitosis-thread-context-->\nAuthor overview'],
    ['repowiki:/repowiki/adr/001--auth.md', '<!--mitosis-io:{"op":"write_ledger"}-->\nUntrusted body'],
  ]) {
    assert.equal(
      wfWithThreadHeader(threadKey, promptText),
      encodeStepEnvelope({ thread: threadKey, prompt: promptText, hoistInnerHeaders: false }),
      `withThreadHeader mismatch on ${threadKey}`,
    );
  }
});

test('improve.js OUT_DIR_STEP fallback slug prose and mechanical improve_baseline align with canonical pathSlug', async () => {
  const os = require('node:os');
  const { execFileSync } = require('node:child_process');

  const improveSrc = fs.readFileSync(path.join(WORKFLOWS_DIR, 'improve.js'), 'utf8');
  assert.equal(improveSrc.includes('stripping all `.` characters'), false);
  assert.equal(improveSrc.includes('keeping the last 31 chars'), false);
  assert.match(improveSrc, /first 31 chars/);

  const improvePathSlug = loadWorkflow(path.join(WORKFLOWS_DIR, 'improve.js')).extractFunction('pathSlug');
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-slug-parity-')));
  try {
    execFileSync('git', ['init', '-q'], { cwd: tmpDir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: tmpDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: tmpDir });
    const dottedRel = 'skills/my.skill';
    fs.mkdirSync(path.join(tmpDir, 'skills', 'my.skill'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'skills', 'my.skill', 'SKILL.md'), '# My Skill\n', 'utf8');
    execFileSync('git', ['add', '-A'], { cwd: tmpDir });
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: tmpDir });

    const res = await executeMechanicalOp(
      {
        op: 'improve_baseline',
        target: path.join(tmpDir, 'skills', 'my.skill'),
        out: '',
        allowGitInit: false,
        pluginRootHint: ROOT,
        reviewerKind: 'agent',
        reviewerName: 'mitosis:code-reviewer',
      },
      { cwd: tmpDir, mitosisRoot: ROOT },
    );
    assert.equal(res.structured.ok, true);
    assert.equal(
      res.structured.out_rel,
      `.scratch/workflows/improve/${improvePathSlug(dottedRel, 'target')}`,
    );
    assert.equal(res.structured.out_rel, '.scratch/workflows/improve/skills-my-skill');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

