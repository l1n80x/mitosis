#!/usr/bin/env node
// mitosis — SessionStart CLI hook & compatibility facade over lifecycleEngine.js

'use strict';

const { evaluateSessionStart, writeHookOutput } = require('./lifecycleEngine');
const { readStdinRaw } = require('./hookInput');

function activate(payload = {}, options = {}) {
  const { mode, additionalContext } = evaluateSessionStart(payload, options);
  try {
    writeHookOutput('SessionStart', mode, additionalContext, options);
  } catch {}
}

if (require.main === module) {
  readStdinRaw(process.stdin, { idleTimeoutMs: 500 }).then(({ raw }) => {
    let payload = {};
    try { payload = JSON.parse(raw) || {}; } catch {}
    activate(payload);
  });
}

module.exports = { activate, evaluateSessionStart };
