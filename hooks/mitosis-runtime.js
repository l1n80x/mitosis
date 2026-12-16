// mitosis — runtime compatibility facade & statusline entrypoint over lifecycleEngine.js

'use strict';

const {
  createModeStore,
  renderStatuslineBadge,
  resolveHost,
  setOutputSink,
  writeHookOutput,
} = require('./lifecycleEngine');
const { readStdinRaw } = require('./hookInput');

if (require.main === module && process.argv[2] === '--statusline') {
  readStdinRaw(process.stdin, { idleTimeoutMs: 500 }).then(({ raw }) => {
    let payload = {};
    try { payload = JSON.parse(raw) || {}; } catch {}
    const badge = renderStatuslineBadge(payload);
    if (badge) {
      try { process.stdout.write(badge); } catch {}
    }
  });
}

module.exports = {
  createModeStore,
  resolveHost,
  setOutputSink,
  get isCodex() { return resolveHost().isCodex; },
  get isCopilot() { return resolveHost().isCopilot; },
  get isQoder() { return resolveHost().isQoder; },
  get isDsh() { return resolveHost().isDsh; },
  writeHookOutput,
};
