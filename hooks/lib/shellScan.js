'use strict';
const createBudget = (len, rem = 24 * (len + 1) + 4096) => ({ spend(n = 1) { if ((rem -= n) < 0) throw new RangeError('Shell scan work budget exceeded'); } });
const contEnd = (s, i) => (s[i] === '\\' ? (s[i + 1] === '\n' ? i + 2 : s[i + 1] === '\r' && s[i + 2] === '\n' ? i + 3 : i) : i);
function readDelim(s, i, b) {
  for (; i < s.length; i++) { b.spend(); if (' \t\r'.includes(s[i])) continue; const ce = contEnd(s, i); if (ce === i) break; i = ce - 1; }
  let val = '', q = null, began = false, quoted = false;
  for (; i < s.length; i++) {
    b.spend(); const c = s[i];
    if (q === "'") { if (c === "'") q = null; else val += c; continue; }
    if (c === '\\') { const ce = contEnd(s, i); if (ce !== i) { i = ce - 1; continue; } began = quoted = true; if (s[i + 1] === undefined) { val += '\\'; break; } if (q === '"' && !'"$`\\'.includes(s[i + 1])) val += '\\'; val += s[++i]; continue; }
    if (q === '"') { if (c === '"') q = null; else val += c; continue; }
    if (c === "'" || c === '"') { q = c; began = quoted = true; continue; }
    if (/[\s;|&()<>]/.test(c) || (!began && c === '#')) break;
    began = true; val += c;
  }
  return began ? { value: val, quoted, end: i } : null;
}
function readHeredoc(s, i, op, delim, b) {
  const lines = [];
  while (i < s.length) {
    let j = i, frag = i, line = '';
    while (j < s.length && s[j] !== '\n') { b.spend(); if (!delim.quoted && s[j] === '\\') { const ce = contEnd(s, j); if (ce !== j) { line += s.slice(frag, j); j = frag = ce; continue; } if (j + 1 < s.length) { j += 2; continue; } } j++; }
    line += s.slice(frag, j); const nl = j < s.length; i = nl ? j + 1 : j;
    const text = op === '<<-' ? line.replace(/^\t+/, '') : line;
    if (text.replace(/\r$/, '') === delim.value) break;
    lines.push(text + (nl ? '\n' : ''));
  }
  return { body: lines.join(''), end: i };
}
const readBacktick = (s, i, b, out = '') => { for (i++; i < s.length && s[i] !== '`'; i++) { b.spend(); if (s[i] === '\\' && '$`\\\n'.includes(s[i + 1] || '\0')) { const nx = s[++i]; if (nx !== '\n') out += nx; } else out += s[i]; } return { text: out, end: i < s.length ? i + 1 : i }; };
function scanRegion(s, start, subshell, b) {
  const commands = [], pendingHds = [], cases = [];
  let cur = { words: [], redirects: [], pipeFrom: null, nested: [], subshell: null }, w = null, q = null, redir = null, depth = 1, i = start;
  const beg = () => { if (!w) w = { value: '', start: i, quoted: false, dynamic: false }; };
  const flushW = () => {
    if (!w) return;
    w.raw = s.slice(w.start, i); const ph = cases[cases.length - 1];
    if (!w.quoted && w.value === 'esac' && (!cur.words.length || ph === 'pat')) cases.pop();
    else if (!w.quoted && w.value === 'case' && !cur.words.length) cases.push('subj');
    else if (ph === 'subj') cases[cases.length - 1] = 'in';
    else if (!w.quoted && w.value === 'in' && ph === 'in') cases[cases.length - 1] = 'pat';
    if (redir) cur.redirects.push({ operator: redir, word: w, body: '' }), (redir = null); else cur.words.push(w);
    w = null;
  };
  const flushC = (pipe = false) => { flushW(); cur.pipeTo = pipe; if (cur.words.length || cur.redirects.length || cur.nested.length || cur.subshell) commands.push(cur); cur = { words: [], redirects: [], pipeFrom: pipe ? cur : null, nested: [], subshell: null }; redir = null; };
  while (i < s.length) {
    b.spend(); const c = s[i];
    if (q === "'" || q === "$'") { if (q === "$'" && c === '\\' && i + 1 < s.length) { const nx = s[i + 1]; w.value += nx === "'" || nx === '\\' ? nx : c + nx; i += 2; } else { if (c === "'") q = null; else w.value += c; i++; } continue; }
    const ce = contEnd(s, i); if (ce !== i) { i = ce; continue; }
    if (c === '\\') { beg(); w.quoted = true; if (s[i + 1] === undefined) w.value += '\\', i++; else { if (q === '"' && !'"$`\\'.includes(s[i + 1])) w.value += '\\'; w.value += s[i + 1]; i += 2; } continue; }
    if ((c === '$' && s[i + 1] === '(') || (q === null && (c === '<' || c === '>') && s[i + 1] === '(')) { beg(); w.dynamic = true; const r = scanRegion(s, i + 2, true, b); cur.nested.push(s.slice(i + 2, r.closed ? r.end - 1 : r.end)); w.value += '\0'; i = r.end; continue; }
    if (c === '`') { beg(); w.dynamic = true; const r = readBacktick(s, i, b); cur.nested.push(r.text); w.value += '\0'; i = r.end; continue; }
    if (c === '$' && /[A-Za-z0-9_@*#?$!{-]/.test(s[i + 1] || '')) beg(), (w.dynamic = true);
    if (q === '"') { if (c === '"') q = null; else w.value += c; i++; continue; }
    if (c === '$' && s[i + 1] === "'") { beg(); w.quoted = true; q = "$'"; i += 2; continue; }
    if (c === '"' || c === "'") { beg(); w.quoted = true; q = c; i++; continue; }
    if (c === '#' && !w) { while (i < s.length && s[i] !== '\n') { b.spend(); i++; } continue; }
    if (((c === '{' || c === '}') && !w && !cur.words.length && /[\s;&|]/.test(s[i + 1] || ' ')) || '\n;&|()'.includes(c)) {
      flushW(); const ph = cases[cases.length - 1];
      if (c === ';' && s[i + 1] === ';' && ph === 'body') { cases[cases.length - 1] = 'pat'; flushC(false); i += 2; continue; }
      if (c === '(' && ph === 'pat') { i++; continue; }
      if (c === ')' && ph === 'pat') { cases[cases.length - 1] = 'body'; flushC(false); i++; continue; }
      if (c === '(') { if (cur.words.length) flushC(false); const r = scanRegion(s, i + 1, true, b); const inner = s.slice(i + 1, r.closed ? r.end - 1 : r.end); if (inner.trim()) { cur.nested.push(inner); cur.subshell = r.commands; } i = r.end; continue; }
      if (subshell && c === ')' && --depth === 0) { flushC(false); return { commands, end: i + 1, closed: true }; }
      const dbl = (c === '&' || c === '|') && s[i + 1] === c; flushC(c === '|' && !dbl); i += dbl ? 2 : 1;
      if (c === '\n' && pendingHds.length) {
        for (const h of pendingHds) {
          const r = readHeredoc(s, i, h.op, h.delim, b); h.redirect.body = r.body; i = r.end;
          if (!h.delim.quoted) for (let k = 0; k < r.body.length;) {
            b.spend();
            if (r.body[k] === '\\' && /[$`\\\r\n]/.test(r.body[k + 1] || '')) { const hc = contEnd(r.body, k); k = hc !== k ? hc : k + 2; }
            else if (r.body[k] === '$' && r.body[k + 1] === '(') { const sr = scanRegion(r.body, k + 2, true, b); h.owner.nested.push(r.body.slice(k + 2, sr.closed ? sr.end - 1 : sr.end)); k = sr.end; }
            else if (r.body[k] === '`') { const br = readBacktick(r.body, k, b); h.owner.nested.push(br.text); k = br.end; } else k++;
          }
        }
        pendingHds.length = 0;
      }
      continue;
    }
    if (c === '<' || c === '>') {
      if (w && /^\d+$/.test(w.value)) w = null;
      flushW();
      if (c === '<' && s[i + 1] === '<' && s[i + 2] !== '<') { const op = s[i + 2] === '-' ? '<<-' : '<<', delim = readDelim(s, i + op.length, b); if (delim) { const redirect = { operator: op, word: delim, body: '' }; cur.redirects.push(redirect); pendingHds.push({ op, delim, redirect, owner: cur }); i = delim.end; continue; } }
      redir = s[i + 1] === c ? (c === '<' && s[i + 2] === '<' ? '<<<' : c + c) : s[i + 1] === '&' ? c + '&' : c;
      i += redir.length; continue;
    }
    if (/\s/.test(c)) { flushW(); i++; continue; }
    beg(); w.value += c; i++;
  }
  flushC(false); return { commands, end: i, closed: false };
}
module.exports = { createBudget, scanShell: (s, b = createBudget(s.length)) => scanRegion(s, 0, false, b) };
