const fs = require('fs');
const os = require('os');
const path = require('path');

// An explicit allowlist keeps reference repositories and personal state out.
const CONTENTS = ['.claude-plugin', 'assets', 'skills', 'agents', 'workflows', 'hooks', 'scripts', 'tests', 'licenses', 'README.md', 'README_zh.md', 'LICENSE', 'NOTICE', 'package.json'];

const EXCLUDED_REL_PATHS = new Set([
  'skills/ui-design/scripts/tests',
  'skills/statechart/scripts/test',
  'skills/case-check/scripts/tests',
  'skills/ui-design/scripts/validate_data.py',
  'skills/ui-design/data/phosphor-icons-upstream.json',
  'skills/ui-design/data/google-font-licenses.json',
  'skills/ui-design/data/data-provenance.json',
  'skills/ui-design/data/catalog-summary.json',
]);

function buildBundle(source, destination) {
  if (fs.existsSync(destination)) throw new Error('Bundle destination already exists: ' + destination);
  fs.mkdirSync(destination, { recursive: true });
  const absSource = path.resolve(source);
  for (const entry of CONTENTS) {
    fs.cpSync(path.join(absSource, entry), path.join(destination, entry), {
      recursive: true,
      filter: (file) => {
        const rel = path.relative(absSource, file).split(path.sep).join('/');
        if (EXCLUDED_REL_PATHS.has(rel)) return false;
        return (
          ![
            '__pycache__',
            'node_modules',
            '.pytest_cache',
            '.ruff_cache',
            '.scratch',
            '.code-improver',
            '.skill-improver',
            '.enrich',
            '.in_use',
            '.authorization',
            '.security-scan-passed',
            '.skill-regression-reviewed',
            '.skill-regression-baseline.json',
          ].includes(path.basename(file)) && !file.endsWith('.pyc')
        );
      },
    });
  }
  return destination;
}

if (require.main === module) {
  const source = path.join(__dirname, '..');
  const destination = process.argv[2] || path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mitosis-bundle-')), 'plugin');
  console.log(buildBundle(source, path.resolve(destination)));
}

module.exports = { buildBundle };
