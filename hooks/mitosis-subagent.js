#!/usr/bin/env node
// mitosis — SubagentStart CLI hook & compatibility facade over lifecycleEngine.js

'use strict';

const { evaluateSubagentStart, matchesSubagentFilter, writeHookOutput } = require('./lifecycleEngine');
const { readStdinRaw } = require('./hookInput');

function handleSubagent(raw, options = {}) {
  let payload = {};
  try {
    payload = (typeof raw === 'string' ? JSON.parse(raw) : raw) || {};
  } catch {}
  const { mode, additionalContext } = evaluateSubagentStart(payload, options);
  try {
    writeHookOutput('SubagentStart', mode, additionalContext, options);
  } catch {}
}

if (require.main === module) {
  readStdinRaw(process.stdin, { idleTimeoutMs: 500 }).then(({ raw }) => {
    handleSubagent(raw);
  });
}

module.exports = { handleSubagent, evaluateSubagentStart, matchesSubagentFilter };
