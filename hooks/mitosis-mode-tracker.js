#!/usr/bin/env node
// mitosis — UserPromptSubmit mode tracker engine & CLI hook

const { getDefaultMode, isDeactivationCommand, normalizeMode, writeDefaultMode } = require('./mitosis-config');
const { createModeStore, resolveHost, writeHookOutput } = require('./mitosis-runtime');
const { getMitosisInstructions } = require('./mitosis-instructions');
const { readStdinRaw } = require('./hookInput');

function evaluateUserPrompt(data = {}, options = {}) {
  if (!data || typeof data !== 'object') return null;
  const prompt = String(data.prompt || '').trim().toLowerCase();
  const { isCodex, isQoder, isDsh } = resolveHost(options);
  const { clearMode, readMode, setMode } = createModeStore(data, options);

  let modeSwitched = false;
  let deactivated = false;
  let outMode = null;
  let additionalContext = null;

  const command = prompt.match(/^[/@$]mitosis(?::mitosis)?(?:\s+(\S+))?(?:\s+(\S+))?(?=\s|$)/);
  if (command) {
    const arg = command[1] || '';
    if (arg === 'help') return null;
    if (arg === 'default') {
      const dmode = normalizeMode(command[2]);
      if (dmode) {
        writeDefaultMode(dmode);
        return {
          mode: dmode,
          additionalContext: 'MITOSIS DEFAULT SET — new sessions start in ' + dmode + '.',
        };
      }
      return null;
    }

    let mode = null;
    let isReportOnly = false;
    let storedMode = null;
    if (arg === '') {
      isReportOnly = true;
      storedMode = readMode();
      mode = storedMode || getDefaultMode();
    } else {
      mode = normalizeMode(arg);
      if (!mode) return null;
    }

    if (isReportOnly) {
      return {
        mode,
        additionalContext:
          'MITOSIS MODE ACTIVE — level: ' + mode +
          (storedMode ? ' (stored selection)' : ' (resolved default; no stored selection)'),
      };
    }
    if (mode && mode !== 'off') {
      setMode(mode);
      modeSwitched = true;
      outMode = mode;
      if (!isQoder) {
        const header = 'MITOSIS MODE CHANGED — level: ' + mode;
        additionalContext = (isCodex || isDsh) ? header + '\n\n' + getMitosisInstructions(mode) : header;
      }
    } else if (mode === 'off') {
      clearMode();
      deactivated = true;
      outMode = 'off';
      additionalContext = 'MITOSIS MODE OFF';
    }
  }

  if (!modeSwitched && !deactivated && isDeactivationCommand(prompt)) {
    clearMode();
    deactivated = true;
    outMode = 'off';
    additionalContext = 'MITOSIS MODE OFF';
  }

  if (isQoder && !deactivated) {
    let currentMode = readMode();
    if (!currentMode) {
      currentMode = getDefaultMode();
      try { setMode(currentMode); } catch (_) {}
    }
    if (currentMode && currentMode !== 'off') {
      const header = modeSwitched ? 'MITOSIS MODE CHANGED — level: ' + currentMode + '\n\n' : '';
      outMode = currentMode;
      additionalContext = header + getMitosisInstructions(currentMode);
    }
  }

  return additionalContext ? { mode: outMode || 'off', additionalContext } : null;
}

function handleInput(raw, options = {}) {
  try {
    const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const verdict = evaluateUserPrompt(data, options);
    if (verdict && verdict.additionalContext) {
      writeHookOutput('UserPromptSubmit', verdict.mode, verdict.additionalContext);
    }
  } catch (_) {}
}

if (require.main === module) {
  readStdinRaw(process.stdin, { idleTimeoutMs: 500 }).then(({ raw }) => {
    handleInput(raw);
  });
}

module.exports = { handleInput, evaluateUserPrompt };
