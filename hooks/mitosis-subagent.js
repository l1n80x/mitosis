#!/usr/bin/env node
// SessionStart context is parent-thread only. SubagentStart receives the parent
// session_id, so each child inherits that selection rather than a global mode.
const vm = require('vm');
const { getSessionInstructions } = require('./workflowProtocol');
const { createModeStore, writeHookOutput } = require('./mitosis-runtime');
const { readStdinRaw } = require('./hookInput');

function matchesSubagentFilter(agentType, matcherPattern = process.env.MITOSIS_SUBAGENT_MATCHER) {
  const trimmedType = String(agentType || '').trim();
  if (!trimmedType || !matcherPattern) return true;
  let matcherRe = null;
  try {
    matcherRe = new RegExp(matcherPattern, 'i');
  } catch {
    return true;
  }
  try {
    return Boolean(
      vm.runInNewContext('re.test(s)', { re: matcherRe, s: trimmedType }, { timeout: 100 }),
    );
  } catch {
    return true;
  }
}

function evaluateSubagentStart(payload = {}, options = {}) {
  const safePayload = payload && typeof payload === 'object' ? payload : {};
  const matches = matchesSubagentFilter(safePayload.agent_type, options.subagentMatcher ?? process.env.MITOSIS_SUBAGENT_MATCHER);
  let inheritedMode = 'off';
  if (matches) {
    const candidateIds = Array.isArray(options.ancestorSessionIds) && options.ancestorSessionIds.length > 0
      ? options.ancestorSessionIds
      : [safePayload.parent_session_id || safePayload.session_id].filter(Boolean);
    for (const sid of candidateIds) {
      const found = createModeStore({ ...safePayload, session_id: sid }, options).readMode();
      if (found) {
        inheritedMode = found;
        break;
      }
    }
    if (candidateIds.length === 0) {
      inheritedMode = createModeStore(safePayload, options).readMode() || 'off';
    }
  }
  return {
    mode: inheritedMode,
    additionalContext: getSessionInstructions(inheritedMode),
  };
}

function handleSubagent(raw, options = {}) {
  let payload = {};
  try {
    payload = (typeof raw === 'string' ? JSON.parse(raw) : raw) || {};
  } catch {}
  const { mode, additionalContext } = evaluateSubagentStart(payload, options);
  try {
    writeHookOutput('SubagentStart', mode, additionalContext);
  } catch {}
}

if (require.main === module) {
  readStdinRaw(process.stdin, { idleTimeoutMs: 500 }).then(({ raw }) => {
    handleSubagent(raw);
  });
}

module.exports = { handleSubagent, evaluateSubagentStart, matchesSubagentFilter };
