#!/usr/bin/env node
// mitosis — UserPromptSubmit hook to track which mitosis mode is active
// Inspects user input for /mitosis commands and writes mode to flag file

const { getDefaultMode, isDeactivationCommand, normalizeMode, writeDefaultMode } = require('./mitosis-config');
const { createModeStore, resolveHost, writeHookOutput } = require('./mitosis-runtime');
const { getMitosisInstructions } = require('./mitosis-instructions');
const { readStdinRaw } = require('./hookInput');

function handleInput(raw) {
  try {
    const data = JSON.parse(raw);
    const prompt = (data.prompt || '').trim().toLowerCase();
    const { isCodex, isQoder, isDsh } = resolveHost();
    const { clearMode, readMode, setMode } = createModeStore(data);

    // Only the mode command touches state. `/mitosis:mitosis-review` and other
    // skills are ordinary invocations the hook leaves alone.
    let modeSwitched = false;
    let deactivated = false;
    const command = prompt.match(/^[/@$]mitosis(?::mitosis)?(?:\s+(\S+))?(?:\s+(\S+))?(?=\s|$)/);
    if (command) {
      const arg = command[1] || '';
      let mode = null;
      let isReportOnly = false;
      let storedMode = null;

      if (arg === 'help') return;
      // `/mitosis default <mode>` persists the default (survives restarts).
      // Plain switches are session-scoped, so this is the only path that writes config.
      if (arg === 'default') {
        const dmode = normalizeMode(command[2]);
        if (dmode) {
          writeDefaultMode(dmode);
          writeHookOutput('UserPromptSubmit', dmode, 'MITOSIS DEFAULT SET — new sessions start in ' + dmode + '.');
        }
        return;
      }
      if (arg === '') {
        isReportOnly = true;
        storedMode = readMode();
        mode = storedMode || getDefaultMode();
      } else {
        mode = normalizeMode(arg);
        if (!mode) return;
      }

      if (isReportOnly) {
        writeHookOutput(
          'UserPromptSubmit',
          mode,
          'MITOSIS MODE ACTIVE — level: ' + mode +
            (storedMode ? ' (stored selection)' : ' (resolved default; no stored selection)'),
        );
        return; // A query must not initialize Qoder or emit a second response.
      } else if (mode && mode !== 'off') {
        setMode(mode);
        modeSwitched = true;
        // mitosis: Qoder needs the full ruleset every turn, so when a mode
        // switch happens we fold the confirmation into the ruleset output
        // below (one JSON on stdout) instead of emitting two separate writes.
        if (!isQoder) {
          // Codex prompts such as `$mitosis lite` do not expand a Claude slash
          // skill body, and SessionStart filtered the ruleset to the initial
          // level, so deliver the new level's ruleset with the confirmation (#932).
          const header = 'MITOSIS MODE CHANGED — level: ' + mode;
          writeHookOutput(
            'UserPromptSubmit',
            mode,
            (isCodex || isDsh) ? header + '\n\n' + getMitosisInstructions(mode) : header,
          );
        }
      } else if (mode === 'off') {
        clearMode();
        deactivated = true;
        writeHookOutput('UserPromptSubmit', 'off', 'MITOSIS MODE OFF');
      }
    }

    // Detect deactivation
    if (!modeSwitched && !deactivated && isDeactivationCommand(prompt)) {
      clearMode();
      deactivated = true;
      writeHookOutput('UserPromptSubmit', 'off', 'MITOSIS MODE OFF');
    }

    // Qoder has no SessionStart event, so UserPromptSubmit does double duty:
    // activate the default mode on first prompt (if no flag exists yet), then
    // inject the ruleset on every prompt. Claude Code/Codex do this in
    // SessionStart via mitosis-activate.js; Qoder can't, so we do it here.
    // Skip when deactivated — user just turned mitosis off.
    if (isQoder && !deactivated) {
      let currentMode = readMode();
      if (!currentMode) {
        // First prompt in session — initialize from config/env default
        currentMode = getDefaultMode();
        try { setMode(currentMode); } catch (e) {}
      }
      if (currentMode && currentMode !== 'off') {
        // mitosis: one JSON per invocation — mode-switch confirmation is
        // folded into the ruleset header so Qoder gets both in one write.
        const header = modeSwitched
          ? 'MITOSIS MODE CHANGED — level: ' + currentMode + '\n\n'
          : '';
        writeHookOutput('UserPromptSubmit', currentMode, header + getMitosisInstructions(currentMode));
      }
    }
  } catch (e) {
    // Silent fail
  }
}

if (require.main === module) {
  readStdinRaw(process.stdin, { idleTimeoutMs: 500 }).then(({ raw }) => {
    handleInput(raw);
  });
}

module.exports = { handleInput };
