const { getMitosisInstructions } = require('./mitosis-instructions');

// Core rules load natively from CLAUDE.md, not from lifecycle hooks.
function getSessionInstructions(mode) {
  return mode && mode !== 'off' ? getMitosisInstructions(mode) : '';
}

module.exports = { getSessionInstructions };
