// Effort awareness for SessionStart: the map is the effort's only state, so a
// new session learns where each local effort stands before its first prompt —
// the same role GSD's STATE.md plays, without asking the model to go looking.
//
// Read-only. Scans the bundled local-markdown layout only; a real tracker's
// frontier is queried by /mitosis:work itself. Anything unreadable is skipped.

const fs = require('fs');
const path = require('path');

const MAX_EFFORTS = 5;
const MAX_LINES = 60;
const MAX_READ_BYTES = 65536;
const VALID_STATUSES = new Set(['open', 'claimed', 'resolved', 'superseded', 'out-of-scope']);

function readHead(file, maxLines = MAX_LINES) {
  let fd;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return null;
    fd = fs.openSync(file, 'r');
    const buf = Buffer.allocUnsafe(MAX_READ_BYTES);
    const bytesRead = fs.readSync(fd, buf, 0, MAX_READ_BYTES, 0);
    return buf.subarray(0, bytesRead).toString('utf8').split('\n').slice(0, maxLines);
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }
}

function field(lines, name) {
  const re = new RegExp('^\\**' + name + ':?\\**\\s*:?\\s*(.+)$', 'i');
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^##\s/.test(trimmed)) break;
    const match = trimmed.match(re);
    if (match) return match[1].trim().replace(/^`|`$/g, '');
  }
  return null;
}

function normalizeStatus(raw) {
  if (!raw) return 'malformed';
  const cleaned = String(raw).trim().toLowerCase().replace(/^out\s+of\s+scope\b/, 'out-of-scope');
  const token = cleaned.match(/^[a-z]+(?:-[a-z]+)*/)?.[0];
  if (!token) return 'malformed';
  const mapped = token === 'ready-for-agent' ? 'open' : token;
  return VALID_STATUSES.has(mapped) ? mapped : 'malformed';
}

// "01 Storage decision, 03 Export" or "01, 03" or "None" -> { ids: ["01", "03"], external: 0 }.
function blockers(value, effortDir) {
  if (!value || /^none\b/i.test(value.replace(/`/g, '').trim())) return { ids: [], external: 0 };
  const parts = value.split(/[,;]/).map((part) => part.trim()).filter(Boolean);
  const ids = [];
  let external = 0;
  for (const part of parts) {
    const cleanPart = part.replace(/`/g, '').trim();
    if (!cleanPart) continue;
    if (/[\/\\]/.test(cleanPart)) {
      const mdMatch = cleanPart.match(/([^\s()]+\.md)\b/i);
      if (!mdMatch || !effortDir) {
        external += 1;
        continue;
      }
      const targetPath = path.resolve(effortDir, mdMatch[1]);
      const scratchRoot = path.dirname(path.resolve(effortDir));
      if (!targetPath.startsWith(scratchRoot + path.sep)) {
        external += 1;
        continue;
      }
      let realTarget;
      try {
        const realScratch = fs.realpathSync(scratchRoot);
        realTarget = fs.realpathSync(targetPath);
        if (!realTarget.startsWith(realScratch + path.sep)) {
          external += 1;
          continue;
        }
      } catch {
        external += 1;
        continue;
      }
      const targetLines = readHead(realTarget);
      if (!targetLines || normalizeStatus(field(targetLines, 'Status') || 'open') !== 'resolved') {
        external += 1;
      }
      continue;
    }
    const match = cleanPart.match(/\b(\d{2,})\b/);
    if (match) ids.push(match[1]);
    else external += 1;
  }
  return { ids, external };
}

function readTickets(dir, effortDir = path.dirname(dir), defaultType = 'grilling') {
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((name) => /^\d{2,}-.*\.md$/.test(name)).sort();
  } catch {
    return null;
  }
  return names.map((name) => {
    const lines = readHead(path.join(dir, name)) || [];
    const id = name.match(/^(\d+)/)[1];
    const heading = (lines.find((line) => line.startsWith('# ')) || '').replace(/^#\s*/, '').trim();
    const title = heading.replace(new RegExp('^' + id + '\\s+'), '');
    return {
      id,
      name,
      title: title || name.replace(/\.md$/, ''),
      type: (field(lines, 'Type') || defaultType).toLowerCase(),
      status: normalizeStatus(field(lines, 'Status') || 'open'),
      blockedBy: blockers(field(lines, 'Blocked by'), effortDir),
    };
  });
}

function summarizeEffort(effortDir) {
  const mapLines = readHead(path.join(effortDir, 'map.md'));
  if (!mapLines) return null;
  const status = (field(mapLines, 'Status') || 'working').toLowerCase();
  if (status === 'shipped') return null;
  const ticketsDir = path.join(effortDir, 'tickets');
  let tickets = readTickets(ticketsDir, effortDir, 'grilling');
  if (tickets === null || tickets.length === 0) {
    const decisions = readTickets(path.join(effortDir, 'decisions'), effortDir, 'grilling');
    const issues = readTickets(path.join(effortDir, 'issues'), effortDir, 'implement');
    if (decisions !== null || issues !== null) {
      const legacy = [...(decisions || []), ...(issues || [])]
        .sort((a, b) => a.id.localeCompare(b.id) || a.name.localeCompare(b.name));
      if (legacy.length > 0 || (tickets === null && !fs.existsSync(ticketsDir))) {
        tickets = legacy;
      }
    }
  }
  if (tickets === null) {
    return { slug: path.basename(effortDir), map: path.join(effortDir, 'map.md'), status, unreadable: true };
  }
  const byId = new Map();
  for (const ticket of tickets) {
    const list = byId.get(ticket.id) || [];
    list.push(ticket);
    byId.set(ticket.id, list);
  }
  const resolved = (id) => {
    const list = byId.get(id);
    return Boolean(list && list.length > 0 && list.every((t) => t.status === 'resolved'));
  };
  const open = tickets.filter((ticket) => ticket.status === 'open');
  const claimed = tickets.filter((ticket) => ticket.status === 'claimed');
  const resolvedTickets = tickets.filter((ticket) => ticket.status === 'resolved');
  const malformed = tickets.filter((ticket) => ticket.status === 'malformed');
  const terminal = tickets.filter((ticket) =>
    ticket.status === 'resolved' || ticket.status === 'superseded' || ticket.status === 'out-of-scope');
  const activeIds = new Set(
    tickets
      .filter((ticket) => ticket.status === 'open' || ticket.status === 'claimed')
      .map((ticket) => ticket.id),
  );
  let nextIndex = 0;
  const indices = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const stack = [];
  const cyclicIds = new Set();
  function strongConnect(id) {
    indices.set(id, nextIndex);
    lowlink.set(id, nextIndex);
    nextIndex += 1;
    stack.push(id);
    onStack.add(id);
    const activeGroup = (byId.get(id) || []).filter(
      (t) => t.status === 'open' || t.status === 'claimed',
    );
    const deps = new Set();
    for (const t of activeGroup) {
      for (const depId of t.blockedBy.ids) deps.add(depId);
    }
    for (const depId of deps) {
      if (!activeIds.has(depId)) continue;
      if (!indices.has(depId)) {
        strongConnect(depId);
        lowlink.set(id, Math.min(lowlink.get(id), lowlink.get(depId)));
      } else if (onStack.has(depId)) {
        lowlink.set(id, Math.min(lowlink.get(id), indices.get(depId)));
      }
    }
    if (lowlink.get(id) === indices.get(id)) {
      const scc = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        scc.push(w);
      } while (w !== id);
      const hasSelfLoop = deps.has(id);
      if (scc.length > 1 || hasSelfLoop) {
        for (const member of scc) cyclicIds.add(member);
      }
    }
  }
  for (const id of activeIds) {
    if (!indices.has(id)) strongConnect(id);
  }
  const seenCycleIds = new Set();
  const cycles = [];
  for (const ticket of tickets) {
    if (cyclicIds.has(ticket.id) && !seenCycleIds.has(ticket.id)) {
      seenCycleIds.add(ticket.id);
      cycles.push(ticket.id);
    }
  }
  const frontier = open
    .filter((ticket) => ticket.blockedBy.external === 0 && ticket.blockedBy.ids.every(resolved))
    .sort((a, b) => (a.type === 'implement') - (b.type === 'implement'));
  return {
    slug: path.basename(effortDir),
    map: path.join(effortDir, 'map.md'),
    status,
    counts: {
      open: open.length,
      claimed: claimed.length,
      resolved: resolvedTickets.length,
      malformed: malformed.length,
      terminal: terminal.length,
      total: tickets.length,
    },
    cycles,
    frontier: frontier.map((ticket) => `${ticket.id} ${ticket.title} (${ticket.type})`),
  };
}

function findOpenEfforts(cwd) {
  const scratch = path.join(cwd, '.scratch');
  let entries = [];
  try {
    entries = fs.readdirSync(scratch, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name !== 'workflows').map((entry) => entry.name).sort();
  } catch {
    return [];
  }
  const efforts = [];
  for (const name of entries) {
    const summary = summarizeEffort(path.join(scratch, name));
    if (summary) efforts.push(summary);
    if (efforts.length >= MAX_EFFORTS) break;
  }
  return efforts;
}

function renderEfforts(efforts, cwd) {
  if (!efforts.length) return '';
  const lines = efforts.map((effort) => {
    const map = path.relative(cwd, effort.map);
    if (effort.unreadable) {
      return `- ${effort.slug}: map present, tickets/ unreadable. Inspect with /mitosis:work ${map}`;
    }
    const { open, claimed, resolved, malformed = 0, terminal = resolved, total } = effort.counts;
    const state = `${open} open, ${claimed} claimed, ${resolved} resolved`;
    const cycleNote = effort.cycles && effort.cycles.length
      ? `; blocked (cycle: ${effort.cycles.join(', ')})`
      : '';
    if (effort.frontier.length) {
      return `- ${effort.slug} (${state}); frontier: ${effort.frontier.slice(0, 3).join('; ')}` +
        `${effort.frontier.length > 3 ? '; …' : ''}${cycleNote}. Resume with /mitosis:work ${map}`;
    }
    if (open || claimed) {
      const detail = cycleNote
        ? cycleNote.slice(2)
        : 'frontier empty while tickets remain blocked or claimed';
      return `- ${effort.slug} (${state}); ${detail}. ` +
        `Inspect with /mitosis:work ${map}`;
    }
    if (total === 0) {
      return `- ${effort.slug} (no tickets yet); map without tickets. Continue with /mitosis:chart ${map}`;
    }
    if (malformed === 0 && terminal === total && resolved > 0) {
      return `- ${effort.slug} (${state}); all tickets resolved. Close with /mitosis:ship ${map}`;
    }
    return `- ${effort.slug} (${state}); frontier empty while tickets have unresolved or malformed state. ` +
      `Inspect with /mitosis:work ${map}`;
  });
  return (
    'MITOSIS EFFORTS in this project (map is the state; do not rebuild it from memory; load the `mitosis:work` skill — `work` on DSH — before advancing any open or claimed ticket, including under `/goal` or after context compaction, and route subagents to `mitosis:*` / `mitosis-*` presets rather than generic default subagents):\n' +
    lines.join('\n')
  );
}

function getEffortContext(cwd = process.cwd()) {
  try {
    return renderEfforts(findOpenEfforts(cwd), cwd);
  } catch {
    return '';
  }
}

module.exports = { field, findOpenEfforts, getEffortContext, readHead, renderEfforts, summarizeEffort };
