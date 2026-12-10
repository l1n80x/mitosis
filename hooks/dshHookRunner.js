#!/usr/bin/env node
// Cross-platform DSH command-hook launcher: sets MITOSIS_HOST=dsh before loading
// the target Mitosis hook script so DSH hooks work identically under bash and pwsh
// without shell-specific env assignment syntax, while keeping require.main === module
// intact for CommonJS hooks like preBashGuard.js.

const path = require('node:path');
const { pathToFileURL } = require('node:url');

process.env.MITOSIS_HOST = 'dsh';

const target = process.argv[2];
if (!target) {
  process.exit(0);
}

const resolved = path.resolve(target);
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
