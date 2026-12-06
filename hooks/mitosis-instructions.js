#!/usr/bin/env node
// Shared mode guidance for hooks and host integrations. Skill documentation is
// independent: edits to help tables or examples must not change injected rules.
//
// The host's core rules (Complete implementation · grounded abstraction · bold design) load from
// the protocol; each level adds only the behavior that differs from the others.

const { DEFAULT_MODE, normalizeMode } = require('./mitosis-config');

const SCOPE_FRAME = 'Intensity applies to unnecessary complexity within the full requested scope.';

const MODE_GUIDANCE = {
  lite: 'Point out a simpler alternative at the decision in hand and state what it saves; build the requested design when the user keeps it.',
  full: 'Compare unsettled designs by domain fit and maintenance cost; reshape an abstraction when it accumulates special cases.',
  ultra: 'Challenge costly production commitments: before adding a layer, service, dependency or schema, test whether a different model or boundary removes the need, and exercise that alternative before choosing.',
};

function getMitosisInstructions(mode) {
  const effectiveMode = normalizeMode(mode) || DEFAULT_MODE;
  if (effectiveMode === 'off') return '';
  return `MITOSIS MODE ACTIVE — level: ${effectiveMode}\n\n${SCOPE_FRAME} ${MODE_GUIDANCE[effectiveMode]}`;
}

module.exports = { getMitosisInstructions };
