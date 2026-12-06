#!/usr/bin/env node
'use strict';
const { readStdinRaw } = require('./hookInput');
const { createBudget, scanShell } = require('./lib/shellScan');
const FAST_RE = /\bgit\b|g['"\\]+i['"\\]*t|g['"\\]*i['"\\]+t|GIT_CONFIG|\b(?:HUSKY|LEFTHOOK)\b/i;
const PROTECTED = new Set(['commit', 'push', 'merge', 'cherry-pick', 'rebase', 'am']);
const GIT_GLOBAL_VAL = /^-(?:[cC]|-(?:config-env|work-tree|git-dir|namespace|super-prefix))$/;
const VAL_OPT_RE = /^-(?:[mFCc]|-(?:message|file|reuse-message|reedit-message|author|date|template|fixup|squash|pathspec-from-file))$/;
const INLINE_OPT_RE = /^--(?:message|file|reuse-message|reedit-message|author|date|template|fixup|squash|pathspec-from-file)=/;
const TRACKED_ENV = /^(?:GIT_CONFIG_(?:COUNT|PARAMETERS|(?:KEY|VALUE)_\d+)|HUSKY|LEFTHOOK)$/;
const base = (v) => v.replace(/\\/g, '/').split('/').pop();
const isHookSetting = (s) => /^(?:core\.hookspath|include\.path|includeif\..*\.path)$/.test(s.split('=', 1)[0].trim().toLowerCase());
const aliasVal = (s) => { const eq = s.indexOf('='); return eq > 0 && /^alias\./i.test(s.slice(0, eq).trim()) ? s.slice(eq + 1) : ''; };
function shortCommitOpt(v) {
  if (!v.startsWith('-') || v.startsWith('--') || v === '-') return 0;
  for (let i = 1; i < v.length; i++) { if (v[i] === 'n') return 1; if ('mFCct'.includes(v[i])) return i === v.length - 1 ? 2 : 3; if ('uS'.includes(v[i])) return 3; }
  return 0;
}
function checkGit(words, env, b, queue) {
  let i = 1, cfgOverride = false; const aliases = [];
  for (; i < words.length && words[i].value.startsWith('-'); i++) {
    const v = words[i].value; b.spend(v.length + 1); if (v === '--') { i++; break; }
    if (v === '-c' || v === '--config-env') { const nxt = words[i + 1]?.value || ''; cfgOverride ||= isHookSetting(nxt); if (v === '-c' && aliasVal(nxt)) aliases.push(aliasVal(nxt)); }
    else if (v.startsWith('-c')) { const inline = v.slice(2); cfgOverride ||= isHookSetting(inline); if (aliasVal(inline)) aliases.push(aliasVal(inline)); }
    else if (v.startsWith('--config-env=')) cfgOverride ||= isHookSetting(v.slice(13));
    if (GIT_GLOBAL_VAL.test(v)) i++;
  }
  for (const av of aliases) queue.push({ text: av.startsWith('!') ? av.slice(1) : `git ${av}`, env });
  const sub = words[i]?.value; if (!PROTECTED.has(sub)) return null;
  if (cfgOverride) return `BLOCKED: Overriding core.hooksPath or include.path is not allowed with git ${sub}.`;
  if (env.get('HUSKY') === '0' || env.get('LEFTHOOK') === '0' || (env.get('LEFTHOOK') || '').toLowerCase() === 'false') return `BLOCKED: Disabling git hooks via HUSKY=0 or LEFTHOOK=0 is not allowed with git ${sub}.`;
  const cnt = /^\s*\+?\d+$/.test(env.get('GIT_CONFIG_COUNT') || '') ? Number(env.get('GIT_CONFIG_COUNT')) : 0;
  for (let k = 0; k < cnt && k <= env.size; k++) { b.spend(); const key = env.get(`GIT_CONFIG_KEY_${k}`); if (key !== undefined && env.has(`GIT_CONFIG_VALUE_${k}`) && isHookSetting(key)) return `BLOCKED: Overriding git hook config via GIT_CONFIG_* is not allowed with git ${sub}.`; }
  const params = env.get('GIT_CONFIG_PARAMETERS');
  if (params) for (const c of scanShell(params, b).commands) for (const w of c.words) if (isHookSetting(w.value)) return `BLOCKED: Overriding git hook config via GIT_CONFIG_PARAMETERS is not allowed with git ${sub}.`;
  for (let j = i + 1, skip = false; j < words.length; j++) {
    const v = words[j].value; b.spend(v.length + 1); if (skip) { skip = false; continue; } if (v === '--') break;
    if (sub === 'commit' || sub === 'merge') {
      const sc = shortCommitOpt(v);
      if (sub === 'commit' && sc === 1) return `BLOCKED: -n / --no-verify flag is not allowed with git ${sub}.`;
      if (VAL_OPT_RE.test(v) || sc === 2) { skip = true; continue; }
      if (INLINE_OPT_RE.test(v) || sc === 3) continue;
    } else if (sub === 'rebase' && (v === '-x' || v === '--exec' || v.startsWith('--exec=') || (v.startsWith('-x') && v.length > 2))) {
      queue.push({ text: v === '-x' || v === '--exec' ? words[++j]?.value || '' : v.slice(v.startsWith('--') ? 7 : 2), env }); continue;
    }
    if (v.length >= 6 && '--no-verify'.startsWith(v)) return `BLOCKED: --no-verify flag is not allowed with git ${sub}.`;
  }
  return null;
}
function pipeText(cmd, parts = []) {
  for (let p = cmd; p; p = p.pipeFrom) {
    const ws = p.words, nm = base(ws[0]?.value || '');
    if (nm === 'echo') parts.push(ws.slice(1).filter((w) => !/^-[neE]+$/.test(w.value)).map((w) => w.value).join(' '));
    else if (nm === 'printf' && ws[1]?.value !== '-v') parts.push(ws.slice(ws[1]?.value?.startsWith('%') ? 2 : 1).map((w) => w.value).join('\n'));
    if (p.subshell) for (const sc of p.subshell) pipeText(sc, parts);
    for (const r of p.redirects) if (r.operator === '<<<') parts.push(r.word.value); else if (r.operator === '<<' || r.operator === '<<-') parts.push(r.body);
  }
  return parts;
}
function unwrapCommand(words, exportedEnv, vars, b) {
  const env = new Map(exportedEnv), assigns = new Map();
  let i = 0, allowAssign = true, inEnv = false;
  while (i < words.length) {
    const t = words[i]; b.spend(t.value.length + 1);
    if (allowAssign && /^[A-Za-z_]\w*\+?=/.test(inEnv ? t.value : t.raw)) {
      const eq = t.value.indexOf('='), app = !inEnv && t.value[eq - 1] === '+', k = t.value.slice(0, app ? eq - 1 : eq);
      if (TRACKED_ENV.test(k)) { const nx = (app ? (assigns.get(k) ?? vars.get(k) ?? '') : '') + t.value.slice(eq + 1); env.set(k, nx); assigns.set(k, nx); }
      i++; continue;
    }
    if (!t.quoted && /^(?:!|if|then|elif|while|until|do|else|time|nohup)$/.test(t.value)) { i++; continue; }
    const nm = base(t.value);
    if (nm === 'timeout' || nm === 'nice' || nm === 'stdbuf') {
      for (i++; words[i]?.value.startsWith('-');) { const f = words[i++].value; if (f === '--') break; if ((nm === 'timeout' && /^-(?:[ks]|-(?:kill-after|signal))$/.test(f)) || (nm === 'nice' && (f === '-n' || f === '--adjustment')) || (nm === 'stdbuf' && /^-[ioe]$/.test(f))) i++; }
      if (nm === 'timeout' && words[i]) i++; allowAssign = false; continue;
    }
    if (nm === 'command' || nm === 'exec') {
      for (i++; words[i]?.value.startsWith('-');) { const f = words[i++].value; if (f === '--') break; if (nm === 'command' && /^-[pvV]+$/.test(f) && /[vV]/.test(f)) return { words: [], env, assigns, assignOnly: false }; if (nm === 'exec') { if (f.includes('c')) env.clear(); if (/^-[cl]*a$/.test(f)) i++; } }
      allowAssign = false; continue;
    }
    if (nm === 'env' || nm === 'sudo' || nm === 'doas') {
      for (inEnv = nm === 'env', i++; words[i]?.value.startsWith('-');) {
        const f = words[i].value; if (f === '--') { i++; break; }
        if (inEnv && /^-(?:S|-split-string(?:=|$))/.test(f)) {
          const sep = f === '-S' || f === '--split-string', pay = sep ? words[i + 1]?.value || '' : f.slice(f.startsWith('--') ? 15 : 2);
          for (let q = null, k = 0; k < pay.length; k++) { if (pay[k] === '\\' && (q !== "'" || pay[k + 1] === '\\' || pay[k + 1] === "'")) throw new RangeError('Unsupported env split-string escape'); if (pay[k] === "'" && q !== '"') q = q ? null : "'"; else if (pay[k] === '"' && q !== "'") q = q ? null : '"'; }
          const sub = scanShell(pay, b); if (sub.commands.length === 1) { b.spend(2 * words.length + sub.commands[0].words.length); words = [...words.slice(0, i), ...sub.commands[0].words, ...words.slice(i + (sep ? 2 : 1))]; continue; }
        }
        if (inEnv && (f === '-i' || f === '--ignore-environment')) env.clear();
        if (inEnv && (f === '-u' || f === '--unset')) { env.delete(words[i + 1]?.value || ''); i += 2; continue; }
        if (inEnv && (f.startsWith('-u') || f.startsWith('--unset='))) { env.delete(f.slice(f.startsWith('--') ? 8 : 2)); i++; continue; }
        i += (inEnv ? /^-(?:C|-chdir)$/ : /^-(?:[ughpCTRD]|-user|-group|-host|-prompt)$/).test(f) ? 2 : 1;
      }
      allowAssign = true; continue;
    }
    return { words: words.slice(i), env, assigns, assignOnly: false };
  }
  return { words: [], env, assigns, assignOnly: i > 0 && !inEnv };
}
function checkCommand(command) {
  if (!FAST_RE.test(command)) return { blocked: false };
  try {
    const b = createBudget(command.length), queue = [{ text: command, env: new Map() }];
    while (queue.length) {
      const task = queue.pop(), vars = new Map(task.env), exp = new Set(task.env.keys());
      const curExp = () => new Map([...exp].filter((k) => vars.has(k)).map((k) => [k, vars.get(k)]));
      for (const cmd of scanShell(task.text, b).commands) {
        for (const sub of cmd.nested) queue.push({ text: sub, env: curExp() });
        const { words, env, assigns, assignOnly } = unwrapCommand(cmd.words, curExp(), vars, b);
        if (assignOnly) { for (const [k, v] of assigns) vars.set(k, v); continue; }
        const head = words[0]?.value || '', nm = base(head);
        if (/^(?:export|declare|typeset|unset)$/.test(head)) {
          for (let unexp = false, doExp = head === 'export', wi = 1; wi < words.length; wi++) {
            const w = words[wi].value; if (/^[+-]/.test(w)) { if (head === 'export' && w.includes('n')) unexp = true; if (w.includes('x')) doExp = w[0] === '-'; continue; }
            const eq = w.indexOf('='), k = eq < 0 ? w : w.slice(0, w[eq - 1] === '+' ? eq - 1 : eq);
            if (TRACKED_ENV.test(k)) { if (head === 'unset') vars.delete(k), exp.delete(k); else { if (eq >= 0) vars.set(k, w.slice(eq + 1)); if (unexp) exp.delete(k); else if (doExp) exp.add(k); } }
          }
          continue;
        }
        if (/^(?:git|git\.exe)$/i.test(nm)) { const r = checkGit(words, env, b, queue); if (r) return { blocked: true, reason: r }; continue; }
        if (nm === 'eval') { queue.push({ text: words.slice(words[1]?.value === '--' ? 2 : 1).map((w) => w.value).join(' '), env }); continue; }
        if (nm === 'xargs') {
          let xi = 1; while (words[xi]?.value.startsWith('-')) { const f = words[xi++].value; if (f === '--') break; if (/^-[nLPIdsE]$/.test(f)) xi++; }
          const target = words.slice(xi).map((w) => w.value).join(' ');
          for (const p of pipeText(cmd.pipeFrom)) queue.push({ text: target ? `${target} ${p}` : p, env });
          if (target) queue.push({ text: target, env }); continue;
        }
        if (/^(?:sh|bash|dash|zsh|ksh)$/.test(nm)) {
          let si = 1, hasC = false, hasS = false;
          while (words[si]?.value && /^[+-]/.test(words[si].value)) { const f = words[si++].value; if (f === '--' || f === '-') break; if (f === '--rcfile' || f === '--init-file') { si++; continue; } if (!f.startsWith('--')) for (let k = 1; k < f.length; k++) if (f[k] === 'c') hasC = true; else if (f[k] === 's') hasS = true; else if ((f[k] === 'o' || f[k] === 'O') && si < words.length) si++; }
          if (hasC && words[si]) queue.push({ text: words[si].value, env });
          else if (hasS || si >= words.length) { for (const r of cmd.redirects) if (r.operator === '<<<') queue.push({ text: r.word.value, env }); else if (r.operator === '<<' || r.operator === '<<-') queue.push({ text: r.body, env }); for (const p of pipeText(cmd.pipeFrom)) queue.push({ text: p, env }); }
        }
      }
    }
    return { blocked: false };
  } catch (err) { if (err instanceof RangeError) return { blocked: true, reason: `BLOCKED: ${err.message}; hook-bypass safety could not be established.` }; throw err; }
}
function extractCommand(raw) {
  const t = String(raw || '').trim(); if (!t.startsWith('{')) return t;
  try { const p = JSON.parse(t); return !p || typeof p !== 'object' || Array.isArray(p) ? '' : String(p.tool_input?.command ?? p.toolInput?.command ?? p.command ?? p.cmd ?? p.input ?? p.shell ?? p.script ?? ''); } catch { return t; }
}
function run(raw, opts = {}) {
  if (process.env.MITOSIS_ALLOW_NO_VERIFY === '1' || opts.allowNoVerify) return { exitCode: 0 };
  if (opts.truncated && FAST_RE.test(String(raw || ''))) return { exitCode: 2, stderr: 'BLOCKED: Hook input was truncated or incomplete while inspecting a git command.' };
  const res = checkCommand(extractCommand(raw)); return res.blocked ? { exitCode: 2, stderr: res.reason } : { exitCode: 0 };
}
if (require.main === module) {
  if (process.env.MITOSIS_ALLOW_NO_VERIFY === '1') process.exit(0);
  readStdinRaw(process.stdin, { maxBytes: 2 * 1024 * 1024, idleTimeoutMs: 1500 }).then(({ raw, truncated }) => { const res = run(raw, { truncated }); if (res.exitCode !== 0) { process.stderr.write(`${res.stderr}\n`); process.exit(res.exitCode); } });
}
module.exports = { FAST_RE, checkCommand, extractCommand, run };
