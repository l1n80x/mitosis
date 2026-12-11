#!/usr/bin/env node
// SessionStart context is parent-thread only. SubagentStart receives the parent
// session_id, so each child inherits that selection rather than a global mode.
const vm = require('vm');
const { getSessionInstructions } = require('./workflowProtocol');
const { createModeStore, writeHookOutput } = require('./mitosis-runtime');
const { readStdinRaw } = require('./hookInput');

function handleSubagent(raw) {
  // Optional, unanchored and case-insensitive. Invalid regex or unknown agent
  // type fails open; a definite mismatch omits intensity guidance (#506).
  let matcherRe = null;
  try {
    if (process.env.MITOSIS_SUBAGENT_MATCHER) {
      matcherRe = new RegExp(process.env.MITOSIS_SUBAGENT_MATCHER, 'i');
    }
  } catch {}

  let payload = {};
  try { payload = JSON.parse(raw) || {}; } catch {}
  const agentType = String(payload.agent_type || '').trim();
  // Time-box user-supplied regex execution (#658): catastrophic backtracking
  // would otherwise block the event loop; timeouts fail open like invalid regexes.
  let matches = true;
  if (agentType && matcherRe) {
    try {
      matches = Boolean(
        vm.runInNewContext('re.test(s)', { re: matcherRe, s: agentType }, { timeout: 100 }),
      );
    } catch {
      matches = true;
    }
  }
  const storePayload = payload.parent_session_id
    ? { ...payload, session_id: payload.parent_session_id }
    : payload;
  const mode = !matches ? 'off' : createModeStore(storePayload).readMode() || 'off';
  try {
    writeHookOutput('SubagentStart', mode, getSessionInstructions(mode));
  } catch {
    // A stdout error must not block a subagent spawn.
  }
}

// Always consume the payload, even without a matcher: agent_id is not the
// parent's session_id. A bounded fallback handles hosts that swallow stdin.
if (require.main === module) {
  readStdinRaw(process.stdin, { idleTimeoutMs: 500 }).then(({ raw }) => {
    handleSubagent(raw);
  });
}

module.exports = { handleSubagent };
