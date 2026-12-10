#!/usr/bin/env node
// Cross-platform DSH command-hook launcher: sets MITOSIS_HOST=dsh before loading
// the target Mitosis hook script inside hooks/ so DSH hooks work identically under
// bash and pwsh without shell-specific env assignment syntax, while keeping
// require.main === module intact for CommonJS hooks like preBashGuard.js.

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

process.env.MITOSIS_HOST = 'dsh';

const target = process.argv[2];
if (!target) {
  process.exit(0);
}

const hooksRoot = fs.realpathSync(__dirname);
let resolved;
try {
  resolved = fs.realpathSync(path.resolve(target));
} catch {
  process.exit(0);
}

// Confine execution strictly to files inside this hooks/ directory.
if (resolved !== hooksRoot && !resolved.startsWith(hooksRoot + path.sep)) {
  process.stderr.write('BLOCKED: dshHookRunner target must reside inside Mitosis hooks/.\n');
  process.exit(2);
}

// Shift argv so the target script sees [node, resolvedTarget, ...extraArgs]
process.argv.splice(1, 1);

if (resolved.endsWith('.mjs')) {
  import(pathToFileURL(resolved).href).catch(() => {
    process.exit(0);
  });
} else {
  const Module = require('node:module');
  // Delegate through Module._load(..., null, true) so require.main === module holds.
  Module._load(resolved, null, true);
}
