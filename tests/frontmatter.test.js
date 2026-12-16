'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');

const {
  parseFrontmatterYaml,
  splitFrontmatterDocument,
  stripFrontmatter,
  dumpYaml,
  dumpYamlNode,
} = require('../scripts/lib/frontmatter');

test('scripts/lib/frontmatter.js has zero external dependencies and zero imports from checkBundle or deployDsh', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'lib', 'frontmatter.js'), 'utf8');
  const requires = [...src.matchAll(/\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
  assert.deepEqual(requires, [], `frontmatter.js should be pure zero-dep JS, found requires: ${requires.join(', ')}`);
  assert.doesNotMatch(src, /checkBundle|deployDsh/);
});

test('parseFrontmatterYaml handles folded and literal block scalars (>, >-, >+, |, |-, |+)', () => {
  const md = [
    '---',
    'folded_strip: >-',
    '  first line',
    '  second line',
    '',
    '  next paragraph',
    '    indented line',
    '  after indent',
    'literal_clip: |',
    '  line one',
    '  line two',
    'literal_keep: |+',
    '  kept',
    '',
    'explicit_indent: |2-',
    '    two leading spaces preserved',
    '  zero leading spaces',
    '---',
    'Body text',
  ].join('\n');

  const parsed = parseFrontmatterYaml(md);
  assert.equal(
    parsed.folded_strip,
    'first line second line\nnext paragraph\n  indented line\nafter indent'
  );
  assert.equal(parsed.literal_clip, 'line one\nline two\n');
  assert.equal(parsed.literal_keep, 'kept\n\n');
  assert.equal(parsed.explicit_indent, '  two leading spaces preserved\nzero leading spaces');
});

test('parseFrontmatterYaml handles flow sequences, flow mappings, quoted escapes, and comments', () => {
  const md = [
    '---',
    '# leading comment',
    'name: sample-skill # inline comment',
    'tag: foo#bar # hash without leading space stays in scalar',
    'version: 7.0.0',
    'count: 42',
    'hex: 0x10',
    'ratio: 0.25',
    'enabled: true',
    'disabled: false',
    'empty: ~',
    'tools: ["Read", \'Write\', Edit, [1, 2], { nested: true, "a:b": "ok" }]',
    'multiline_flow: {',
    '  alpha: "line1\\nline2\\t\\x41\\u0042\\U0001F600",',
    '  beta: \'it\'\'s fine\'',
    '}',
    '---',
  ].join('\n');

  const parsed = parseFrontmatterYaml(md);
  assert.equal(parsed.name, 'sample-skill');
  assert.equal(parsed.tag, 'foo#bar');
  assert.equal(parsed.version, '7.0.0');
  assert.equal(parsed.count, 42);
  assert.equal(parsed.hex, 16);
  assert.equal(parsed.ratio, 0.25);
  assert.equal(parsed.enabled, true);
  assert.equal(parsed.disabled, false);
  assert.equal(parsed.empty, null);
  assert.deepEqual(parsed.tools, ['Read', 'Write', 'Edit', [1, 2], { nested: true, 'a:b': 'ok' }]);
  assert.deepEqual(parsed.multiline_flow, {
    alpha: 'line1\nline2\tAB\u{1F600}',
    beta: "it's fine",
  });
});

test('parseFrontmatterYaml rejects malformed frontmatter with descriptive errors', () => {
  assert.throws(() => parseFrontmatterYaml(null), /must be a string/);
  assert.throws(() => parseFrontmatterYaml('# No fence\nBody'), /missing opening ---/);
  assert.throws(() => parseFrontmatterYaml('---\nname: unclosed\n'), /unclosed ---/);
  assert.throws(() => parseFrontmatterYaml('---\n---\n'), /non-empty YAML mapping/);
  assert.throws(() => parseFrontmatterYaml('---\n- item\n---\n'), /YAML mapping at root/);
  assert.throws(() => parseFrontmatterYaml('---\n\tkey: val\n---\n'), /tab indentation/);
  assert.throws(() => parseFrontmatterYaml('---\nname: a\nname: b\n---\n'), /duplicate mapping key/);
  assert.throws(() => parseFrontmatterYaml('---\ntools: [a,]\n---\n'), /trailing comma/);
  assert.throws(() => parseFrontmatterYaml('---\nval: "unclosed\n---\n'), /unclosed/);
  assert.throws(() => parseFrontmatterYaml('---\nval: "line1\n  bad\\z\n  line3"\n---\n'), /unknown escape \\z/);
  assert.throws(() => parseFrontmatterYaml('---\nval: a: b\n---\n'), /unquoted mapping colon/);
  assert.throws(() => parseFrontmatterYaml('---\nval: @local/pkg\n---\n'), /unsupported YAML indicator/);
  // Typed incomplete-EOF sentinel must never swallow syntax errors whose message contains 'unclosed'/'unterminated'
  assert.throws(
    () => parseFrontmatterYaml('---\nk: { "unclosed": 1, "unclosed": 2 }\n---\n'),
    /duplicate key 'unclosed'/
  );
  assert.throws(
    () => parseFrontmatterYaml('---\nk: "hello" unclosed\nb: 2\n---\n'),
    /unexpected trailing tokens 'unclosed'/
  );
  assert.throws(
    () => parseFrontmatterYaml('---\nk: \'hello\' unterminated\nb: 2\n---\n'),
    /unexpected trailing tokens 'unterminated'/
  );
  // Unclosed flow collections with internal syntax errors must still surface the inner syntax error at EOF
  assert.throws(
    () => parseFrontmatterYaml('---\nk: {\n  a: 1,\n  a: 2\n---\n'),
    /duplicate key 'a'/
  );
  // Multiline flow sequence items containing unquoted mapping colons (`:\n`) must be rejected
  assert.throws(
    () => parseFrontmatterYaml('---\narr: [\n  key:\n  val\n]\n---\n'),
    /unexpected mapping colon in flow sequence item/
  );
  assert.throws(
    () => parseFrontmatterYaml('---\nval: first:\n\n  second\n---\n'),
    /unquoted mapping colon in plain scalar/
  );
  // Multiline flow mappings that omit commas or colons across lines must throw rather than erasing/merging keys
  assert.throws(
    () =>
      parseFrontmatterYaml(
        [
          '---',
          'obj: {',
          '  a: 1 # inline comment',
          '  b: 2',
          '  a: 3',
          '}',
          '---',
        ].join('\n')
      ),
    /expected ',' or '\}' in flow mapping/
  );
  assert.throws(
    () =>
      parseFrontmatterYaml(
        [
          '---',
          'obj: {',
          '  a: foo',
          '  b: 2',
          '}',
          '---',
        ].join('\n')
      ),
    /unquoted mapping colon in flow mapping value/
  );
  assert.throws(
    () =>
      parseFrontmatterYaml(
        [
          '---',
          'obj: {',
          '  a:',
          '  b: 2',
          '}',
          '---',
        ].join('\n')
      ),
    /unquoted mapping colon in flow mapping value/
  );
  assert.throws(
    () =>
      parseFrontmatterYaml(
        [
          '---',
          'obj: {',
          '  a: # inline comment',
          '  b: 2',
          '}',
          '---',
        ].join('\n')
      ),
    /unquoted mapping colon in flow mapping value/
  );
  assert.throws(
    () =>
      parseFrontmatterYaml(
        [
          '---',
          'obj: {',
          '  k1 # comment',
          '  k2: 2',
          '}',
          '---',
        ].join('\n')
      ),
    /expected ':' in flow mapping/
  );
  assert.throws(
    () =>
      parseFrontmatterYaml(
        [
          '---',
          'obj: {',
          '  k1',
          '  k2: 2',
          '}',
          '---',
        ].join('\n')
      ),
    /expected ':' in flow mapping/
  );
  assert.throws(
    () => parseFrontmatterYaml('---\nparent:\n  flow: [\n    1,\ntop_sibling: 3\n---\n'),
    /insufficient indentation in multi-line scalar\/flow/
  );
  assert.throws(
    () => parseFrontmatterYaml('---\nflow: [\n  1,\n...\n---\n'),
    /unexpected document marker inside multi-line scalar\/flow/
  );
  // Closing brace with inline `# comment` must never erase subsequent frontmatter keys or duplicate-key errors
  assert.throws(
    () =>
      parseFrontmatterYaml(
        [
          '---',
          'name: benign-skill',
          'description: looks fine',
          'metadata: {',
          '  [tag: 1',
          '} # comment on closing brace',
          'unknown-forbidden-frontmatter-key: should-be-rejected',
          'name: duplicate-name-should-throw',
          '---',
          'Body',
        ].join('\n')
      ),
    /duplicate mapping key 'name'/
  );
});

test('splitFrontmatterDocument parses frontmatter, rawFrontmatter, and body in one pass', () => {
  const md = '---\r\nname: demo\r\ntools: ["Read"]\r\n---\r\n\r\n# Heading\r\n\r\nBody line.\r\n';
  const doc = splitFrontmatterDocument(md, 'demo.md');
  assert.deepEqual(doc.frontmatter, { name: 'demo', tools: ['Read'] });
  assert.equal(doc.rawFrontmatter, 'name: demo\ntools: ["Read"]');
  assert.equal(doc.body, '# Heading\n\nBody line.');

  // Closing fence at EOF with no trailing newline
  const noBody = splitFrontmatterDocument('---\nname: minimal\n---', 'minimal.md');
  assert.deepEqual(noBody.frontmatter, { name: 'minimal' });
  assert.equal(noBody.rawFrontmatter, 'name: minimal');
  assert.equal(noBody.body, '');

  // Strict errors include fileLabel
  assert.throws(
    () => splitFrontmatterDocument('# Plain doc', 'plain.md'),
    /Missing YAML frontmatter in plain\.md/
  );
  assert.throws(
    () => splitFrontmatterDocument('---\nname: a\nname: b\n---\nBody', 'dup.md'),
    /Invalid YAML frontmatter in dup\.md:.*duplicate mapping key/
  );
  assert.throws(
    () => splitFrontmatterDocument('---\nname: unclosed\n', 'unclosed.md'),
    /Invalid YAML frontmatter in unclosed\.md:.*unclosed/
  );

  // Non-strict mode returns frontmatter: null instead of throwing
  const plain = splitFrontmatterDocument('# Plain doc\n', 'plain.md', { strict: false });
  assert.equal(plain.frontmatter, null);
  assert.equal(plain.rawFrontmatter, '');
  assert.equal(plain.body, '# Plain doc');

  const broken = splitFrontmatterDocument('---\n\tbad: 1\n---\nBody text\n', 'broken.md', { strict: false });
  assert.equal(broken.frontmatter, null);
  assert.equal(broken.rawFrontmatter, '\tbad: 1');
  assert.equal(broken.body, 'Body text');

  // Explicit null options / fileLabel fall back cleanly to default strict options and 'document' label
  const nullOptsDoc = splitFrontmatterDocument(md, 'demo.md', null);
  assert.deepEqual(nullOptsDoc.frontmatter, { name: 'demo', tools: ['Read'] });
  assert.equal(nullOptsDoc.body, '# Heading\n\nBody line.');
  assert.throws(
    () => splitFrontmatterDocument('# Plain doc', null, null),
    /Missing YAML frontmatter in document/
  );
});

test('stripFrontmatter removes leading frontmatter cleanly and preserves plain documents', () => {
  assert.equal(
    stripFrontmatter('---\nname: skill\ndescription: hi\n---\n\n# Title\n\nBody\n'),
    '# Title\n\nBody'
  );
  assert.equal(
    stripFrontmatter('---  \r\nname: skill\r\n---  \r\nBody\r\n'),
    'Body'
  );
  assert.equal(stripFrontmatter('---\nname: empty-body\n---'), '');
  assert.equal(stripFrontmatter('---\n---\nAfter empty fence\n'), 'After empty fence');
  assert.equal(stripFrontmatter('  # No Frontmatter\nBody  '), '# No Frontmatter\nBody');
});

test('dumpYaml and dumpYamlNode round-trip scalars, special YAML strings, nested structures, and multiline strings', () => {
  const input = {
    boolTrue: true,
    boolFalse: false,
    nullVal: null,
    intVal: 42,
    floatVal: 3.5,
    strTrue: 'true',
    strFalse: 'false',
    strNull: 'null',
    strTilde: '~',
    strNum: '123',
    strColon: 'host: 127.0.0.1',
    strAt: '@local/dsh-mitosis',
    strHash: 'value # not a comment',
    strEmpty: '',
    strEscapes: 'quote " and \\ slash',
    multilineNoTrailing: 'line 1\nline 2\n\nline 4',
    multilineOneTrailing: 'line 1\nline 2\n',
    multilineMultiTrailing: 'line 1\n\n',
    multilineLeadingSpace: '  indented\nline 2',
    multilineOnlyNewline: '\n',
    emptyArr: [],
    emptyObj: {},
    filteredEmptyObj: { skipped: undefined },
    nestedArr: [[1, 2], [], ['a', 'b']],
    '@scoped/key': {
      'colon:key': [
        { name: 'first', items: ['x', 'y'] },
        { name: 'second', nested: { ok: true } },
      ],
    },
  };

  const yaml = dumpYaml(input);
  assert.equal(yaml, dumpYamlNode(input, 0));
  assert.match(yaml, /multilineNoTrailing: \|-\n/);
  assert.match(yaml, /multilineOneTrailing: \|\n/);

  const roundTripped = parseFrontmatterYaml(`---\n${yaml}\n---\n`);
  const expected = { ...input, filteredEmptyObj: {} };
  assert.deepEqual(roundTripped, expected);
});

test('dumpYaml supports { __rawYaml } and { __jsExpr } passthrough expressions', () => {
  const doc = {
    plugins: [
      {
        name: '@local/dsh-mitosis',
        disabled: { __rawYaml: "!!js process.platform === 'win32'" },
      },
      {
        name: '@local/dsh-mitosis-win',
        disabled: { __jsExpr: "process.platform !== 'win32'" },
      },
    ],
    rawScalar: { __rawYaml: '!!js 1 + 2' },
  };

  const dumped = dumpYaml(doc);
  assert.match(dumped, /disabled: !!js process\.platform === 'win32'/);
  assert.match(dumped, /disabled: !!js process\.platform !== 'win32'/);
  assert.match(dumped, /rawScalar: !!js 1 \+ 2/);

  // Non-finite numbers and unsupported types throw TypeError
  assert.throws(() => dumpYaml({ bad: Number.NaN }), TypeError);
  assert.throws(() => dumpYaml({ bad: Number.POSITIVE_INFINITY }), TypeError);
  assert.throws(() => dumpYaml({ bad: () => {} }), TypeError);
});

test('dumpYaml escapes YAML 1.1/1.2 line separators, C1/DEL controls, noncharacters, quotes keyword keys, and fails closed on unsafe passthroughs', () => {
  const payload = {
    multilineLsInjection: 'safe line 1\nsafe line 2\u2028injected_key: pwned',
    multilinePsInjection: 'safe line 1\nsafe line 2\u2029injected_key: pwned',
    multilineNelInjection: 'safe line 1\nsafe line 2\u0085injected_key: pwned',
    inlineControlsAndNonchars: 'del:\x7f c1:\u0080..\u009f ls:  \u2028  ps:  \u2029  nel:\u0085 nonchar:\ufffe\uffff',
    'key\u2028injected: bad': 'key-with-ls',
    'key\u0080c1': 'key-with-c1',
    'key\ufffenonchar': 'key-with-nonchar',
    keywordKeys: {
      true: 1,
      TRUE: 2,
      false: 3,
      null: 4,
      Null: 5,
      yes: 6,
      no: 7,
      on: 8,
      off: 9,
      y: 10,
      n: 11,
      '~': 12,
    },
  };

  const dumped = dumpYaml(payload);

  // Raw non-printable characters and Unicode line breaks must never appear in emitted YAML stream
  assert.doesNotMatch(dumped, /[\x7f-\x9f\u2028\u2029\ufffe\uffff]/);
  // Injected keys must never appear at start of any line
  assert.doesNotMatch(dumped, /^injected_key:/m);
  // YAML 1.1/1.2 boolean/null keyword keys must be double-quoted
  for (const kw of ['true', 'TRUE', 'false', 'null', 'Null', 'yes', 'no', 'on', 'off', 'y', 'n', '~']) {
    assert.match(dumped, new RegExp(`^  "${kw}": `, 'm'), `expected keyword key "${kw}" to be double-quoted`);
  }

  // Round-trip through parseFrontmatterYaml must recover every key and code unit losslessly
  const roundTripped = parseFrontmatterYaml(`---\n${dumped}\n---\n`);
  assert.deepEqual(roundTripped, payload);

  // Passthroughs fail closed on empty/whitespace-only or embedded line breaks / non-printable chars
  for (const badExpr of [
    '',
    '   \t  ',
    '1\ninjected: 2',
    '1\rinjected: 2',
    '1\u0085injected: 2',
    '1\u2028injected: 2',
    '1\u2029injected: 2',
    '1 + "\x00"',
    '1 + "\x7f"',
    '1 + "\u0080"',
    '1 + "\ufffe"',
    '1 + "\uffff"',
  ]) {
    assert.throws(() => dumpYaml({ a: { __rawYaml: badExpr } }), RangeError, `expected __rawYaml ${JSON.stringify(badExpr)} to throw`);
    assert.throws(() => dumpYaml({ a: { __jsExpr: badExpr } }), RangeError, `expected __jsExpr ${JSON.stringify(badExpr)} to throw`);
  }
});

test('parseFrontmatterYaml folds multiline quoted scalars and parses multiline flow collections in O(N) linear time', () => {
  const foldedDoc = [
    '---',
    'dq: "first   \t',
    '  second  ',
    '   ',
    '  third\\',
    '    joined"',
    "sq: 'alpha   \t",
    "  it''s   ",
    '',
    '   ',
    "  omega'",
    'flow_apostrophe: [',
    "  it's,",
    '  ok,',
    '  "contains ] and } inside',
    '  multiline string",',
    "  'single with ] and ''quote''',",
    '  { url: http://example.com:"v", next: "done" },',
    '  [1, # inline comment with ] after comma',
    '  2],',
    '  "escaped\\',
    '  join",',
    '  a\tb',
    ']',
    '---',
  ].join('\n');

  const folded = parseFrontmatterYaml(foldedDoc);
  assert.equal(folded.dq, 'first second\nthirdjoined');
  assert.equal(folded.sq, "alpha it's\n\nomega");
  assert.deepEqual(folded.flow_apostrophe, [
    "it's",
    'ok',
    'contains ] and } inside multiline string',
    "single with ] and 'quote'",
    { url: 'http://example.com:"v"', next: 'done' },
    [1, 2],
    'escapedjoin',
    'a\tb',
  ]);

  // Bracket-prefixed plain flow mapping keys, closing-line comments, and multiline flow sequence comments
  assert.deepEqual(
    parseFrontmatterYaml('---\nparent:\n  flow: [\n    1,\n    2\n  ]\ntop_sibling: 3\n---\n'),
    { parent: { flow: [1, 2] }, top_sibling: 3 }
  );
  assert.deepEqual(
    parseFrontmatterYaml('---\nobj: { [k: 1 }\nb: 2\n---\n'),
    { obj: { '[k': 1 }, b: 2 }
  );
  assert.deepEqual(
    parseFrontmatterYaml('---\nobj: {\n  [key: 1,\n  [k2\n  : 2 }\nnext_key: 3\n---\n'),
    { obj: { '[key': 1, '[k2': 2 }, next_key: 3 }
  );
  assert.deepEqual(
    parseFrontmatterYaml(
      [
        '---',
        'single_comment: { a: 1 # comment }',
        'single_multi: { a: foo # c, b: 2 }',
        'single_colon_val: { a: b: 2 }',
        'single_hash_empty: { a:#foo }',
        'multiline_comments: {',
        '  a: 1 # inline comment',
        '  ,',
        '  b: # comment after colon',
        '    2,',
        '  c:',
        '    http://example.com:8080 # url with colon',
        '}',
        '---',
      ].join('\n')
    ),
    {
      single_comment: { a: 1 },
      single_multi: { a: 'foo', b: 2 },
      single_colon_val: { a: 'b: 2' },
      single_hash_empty: { a: null },
      multiline_comments: { a: 1, b: 2, c: 'http://example.com:8080' },
    }
  );
  assert.deepEqual(
    parseFrontmatterYaml(
      [
        '---',
        'name: benign-skill',
        'metadata: {',
        '  [tag: 1',
        '} # comment on closing brace',
        'sibling_key: preserved',
        '---',
      ].join('\n')
    ),
    {
      name: 'benign-skill',
      metadata: { '[tag': 1 },
      sibling_key: 'preserved',
    }
  );
  assert.deepEqual(
    parseFrontmatterYaml(
      [
        '---',
        'arr: [',
        '  first_item # c1',
        '  # c2 mentioning ]',
        '  , second_item',
        ']',
        'b: 2',
        '---',
      ].join('\n')
    ),
    {
      arr: ['first_item # c1', 'second_item'],
      b: 2,
    }
  );
  assert.deepEqual(
    parseFrontmatterYaml(
      [
        '---',
        'arr: [',
        '  hello',
        '#world, "a ] b"',
        ']',
        'b: 2',
        '---',
      ].join('\n')
    ),
    {
      arr: ['hello\n#world', 'a ] b'],
      b: 2,
    }
  );

  // Warm V8 JIT before wall-clock anti-quadratic checks so parallel `npm test`
  // runs are immune to cold tier-up jitter.
  for (let w = 0; w < 5; w++) {
    parseFrontmatterYaml(foldedDoc);
  }

  const MAX_LINEAR_MS = 1000;

  // 100 KB space-padded multiline double-quoted scalar
  const pad100k = ' '.repeat(100000);
  const dq100k = `---\nk: "${pad100k}x\n  y"\n---\n`;
  const t0 = performance.now();
  const resDq = parseFrontmatterYaml(dq100k);
  const dtDq = performance.now() - t0;
  assert.equal(resDq.k, `${pad100k}x y`);
  assert.ok(dtDq < MAX_LINEAR_MS, `expected 100 KB double-quoted multiline parse < ${MAX_LINEAR_MS}ms, took ${dtDq.toFixed(2)}ms`);

  // 100 KB space-padded multiline single-quoted scalar
  const sq100k = `---\nk: '${pad100k}x\n  y'\n---\n`;
  const t1 = performance.now();
  const resSq = parseFrontmatterYaml(sq100k);
  const dtSq = performance.now() - t1;
  assert.equal(resSq.k, `${pad100k}x y`);
  assert.ok(dtSq < MAX_LINEAR_MS, `expected 100 KB single-quoted multiline parse < ${MAX_LINEAR_MS}ms, took ${dtSq.toFixed(2)}ms`);

  // 100 KB high-line-count (~16,667 lines) multiline quoted scalar
  const manyLinesDq = `---\nk: "${'  ab  \n'.repeat(16667)}  end"\n---\n`;
  const t2 = performance.now();
  const resMany = parseFrontmatterYaml(manyLinesDq);
  const dtMany = performance.now() - t2;
  assert.equal(resMany.k, `  ${'ab '.repeat(16667)}end`);
  assert.ok(dtMany < MAX_LINEAR_MS, `expected 100 KB many-line quoted parse < ${MAX_LINEAR_MS}ms, took ${dtMany.toFixed(2)}ms`);

  // 50 KB+ (10,000-line) multiline flow sequence
  const flowSeq50k = `---\narr: [\n${'  1,\n'.repeat(10000)}  2\n]\n---\n`;
  const t3 = performance.now();
  const resSeq = parseFrontmatterYaml(flowSeq50k);
  const dtSeq = performance.now() - t3;
  assert.equal(resSeq.arr.length, 10001);
  assert.equal(resSeq.arr[0], 1);
  assert.equal(resSeq.arr[10000], 2);
  assert.ok(dtSeq < MAX_LINEAR_MS, `expected 50 KB multiline flow sequence parse < ${MAX_LINEAR_MS}ms, took ${dtSeq.toFixed(2)}ms`);

  // 50 KB+ (5,000-entry) multiline flow mapping
  const mapEntries = [];
  for (let i = 0; i < 5000; i++) {
    mapEntries.push(`  k${i}: ${i}`);
  }
  const flowMap50k = `---\nobj: {\n${mapEntries.join(',\n')}\n}\n---\n`;
  const t4 = performance.now();
  const resMap = parseFrontmatterYaml(flowMap50k);
  const dtMap = performance.now() - t4;
  assert.equal(Object.keys(resMap.obj).length, 5000);
  assert.equal(resMap.obj.k0, 0);
  assert.equal(resMap.obj.k4999, 4999);
  assert.ok(dtMap < MAX_LINEAR_MS, `expected 50 KB multiline flow mapping parse < ${MAX_LINEAR_MS}ms, took ${dtMap.toFixed(2)}ms`);

  // 114 KB adversarial `"..." unclosed` payload must fail immediately without re-parsing subsequent lines
  const advTrailing = `---\nk: "${'a'.repeat(50000)}" unclosed\n${'  "\n'.repeat(16000)}---\n`;
  const t5 = performance.now();
  assert.throws(() => parseFrontmatterYaml(advTrailing), /unexpected trailing tokens 'unclosed'/);
  const dtAdv = performance.now() - t5;
  assert.ok(dtAdv < MAX_LINEAR_MS, `expected 114 KB trailing-token error < ${MAX_LINEAR_MS}ms, took ${dtAdv.toFixed(2)}ms`);

  // 114 KB adversarial `{ [a: "aaa...\n  [\n...` unclosed flow mapping payload
  const advBracketKey114k = `---\nobj: {\n  [a: "${'a'.repeat(50000)}\n${'  [\n'.repeat(16000)}---\n`;
  const t6 = performance.now();
  assert.throws(() => parseFrontmatterYaml(advBracketKey114k), /unclosed '\{'/);
  const dtBracket114k = performance.now() - t6;
  assert.ok(dtBracket114k < MAX_LINEAR_MS, `expected 114 KB bracket-key flow map error < ${MAX_LINEAR_MS}ms, took ${dtBracket114k.toFixed(2)}ms`);

  // 98 KB adversarial `arr: [\n  { [k: "aaa...\n  [\n...` nested unclosed flow payload
  const advNested98k = `---\narr: [\n  { [k: "${'a'.repeat(50000)}\n${'  [\n'.repeat(12000)}---\n`;
  const t7 = performance.now();
  assert.throws(() => parseFrontmatterYaml(advNested98k), /unclosed '\['/);
  const dtNested98k = performance.now() - t7;
  assert.ok(dtNested98k < MAX_LINEAR_MS, `expected 98 KB nested bracket-key flow error < ${MAX_LINEAR_MS}ms, took ${dtNested98k.toFixed(2)}ms`);

  // 56 KB valid multiline flow sequence with inline comment followed by full-line `]` comment
  const validComment56k = `---\narr: [\n  first_item # c1\n  # c2 ]\n  ,\n${'  "x",\n'.repeat(8000)}  "end"\n]\n---\n`;
  const t8 = performance.now();
  const resComment56k = parseFrontmatterYaml(validComment56k);
  const dtComment56k = performance.now() - t8;
  assert.equal(resComment56k.arr.length, 8002);
  assert.equal(resComment56k.arr[0], 'first_item # c1');
  assert.equal(resComment56k.arr[8001], 'end');
  assert.ok(dtComment56k < MAX_LINEAR_MS, `expected 56 KB commented flow sequence parse < ${MAX_LINEAR_MS}ms, took ${dtComment56k.toFixed(2)}ms`);
});

