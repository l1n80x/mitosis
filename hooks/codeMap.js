// Code-map awareness for SessionStart: the repository's code map is a locator
// every agent can start from, so a new session learns it exists and which
// commit it reflects before its first search. Read-only; the map is written by
// the agent that dispatches work (skills/chart/references/codeMap.md).

const path = require('path');
const { readHead, field } = require('./effortMap');

const CODE_MAP = path.join('.scratch', 'codemap', 'index.md');

function getCodeMapContext(cwd = process.cwd()) {
  try {
    const lines = readHead(path.join(cwd, CODE_MAP), 10);
    if (!lines) return '';
    const commit = (field(lines, 'Commit') || '').replace(/`/g, '').trim();
    const reflects = commit ? `entries reflect commit ${commit}` : 'no recorded commit';
    return `MITOSIS CODE MAP: ${CODE_MAP} (${reflects}). Locate code from it before searching the codebase. ` +
      'It is a locator, not evidence, and covers only what has been mapped; files changed since that commit may have moved.';
  } catch {
    return '';
  }
}

module.exports = { getCodeMapContext };
