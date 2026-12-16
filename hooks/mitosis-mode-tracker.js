#!/usr/bin/env node
// mitosis — UserPromptSubmit CLI hook & compatibility facade over lifecycleEngine.js

'use strict';

const { evaluateUserPrompt, writeHookOutput } = require('./lifecycleEngine');
const { readStdinRaw } = require('./hookInput');

function handleInput(raw, options = {}) {
  try {
    const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const verdict = evaluateUserPrompt(data, options);
    if (verdict && verdict.additionalContext) {
      writeHookOutput('UserPromptSubmit', verdict.mode, verdict.additionalContext, options);
    }
  } catch {}
}

if (require.main === module) {
  readStdinRaw(process.stdin, { idleTimeoutMs: 500 }).then(({ raw }) => {
    handleInput(raw);
  });
}

module.exports = { handleInput, evaluateUserPrompt };
