'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { writeAtomic } = require('./mitosis-config.js');
const {
  toPosix,
  isSecretRepoPath,
  isWithinCanonicalRoot,
  hasSymlinkAlongRelative,
  runGit,
  resolveCanonicalRepoRoot,
} = require('./repoSandbox.js');
const {
  WIKI_DIR_NAME,
  CLAIMS_DIR_NAME,
  PAGE_MANIFEST_FILE,
  LAST_UPDATE_FILE,
  INSTRUCTIONS_FILE,
  IGNORE_FILE,
  PRODUCER_ACTOR,
  SCHEMA_VERSION,
  RESERVED_WIKI_BASENAMES,
  sha256Hex,
  normalizeLf,
  splitLines1Based,
  compileIgnoreMatcher,
  normalizeFactualWikiPagePath,
  canonicalToRepoRel,
  parseRepoEvidenceUri,
  relocateSpanInLines,
  parseOkfFrontmatter,
  serializeOkfPage,
  slugifyHeading,
  collectMarkdownAnchors,
  extractMarkdownLinks,
  detectLanguageFromInstructions,
  allocateClaimId,
  buildDirectoryIndexes,
} = require('./repowikiCore.js');

function canonicalToClaimsSidecarAbs(rootReal, canonicalPage) {
  const sub = canonicalPage.slice(`/${WIKI_DIR_NAME}/`.length).replace(/\.md$/, '.json');
  return path.join(rootReal, WIKI_DIR_NAME, CLAIMS_DIR_NAME, ...sub.split('/'));
}

function loadIgnoreMatcher(rootReal) {
  const ignorePath = path.join(rootReal, IGNORE_FILE);
  let raw = '';
  if (fs.existsSync(ignorePath)) {
    try {
      const st = fs.lstatSync(ignorePath);
      if (st.isFile() && !st.isSymbolicLink()) {
        raw = fs.readFileSync(ignorePath, 'utf8');
      }
    } catch {}
  }
  return compileIgnoreMatcher(raw);
}

function resolveRepoEvidence(rootReal, ignoreMatcher, resource, previousVersion = null) {
  let parsed;
  try {
    parsed = parseRepoEvidenceUri(resource);
  } catch (err) {
    return { status: 'invalid', error: err.message, resource: String(resource) };
  }
  if (isSecretRepoPath(parsed.path)) {
    return { status: 'unresolved', reason: `Evidence cites excluded secret file: ${parsed.path}`, resource: parsed.canonical };
  }
  if (ignoreMatcher(parsed.path)) {
    return { status: 'unresolved', reason: `Evidence cites path excluded by ${IGNORE_FILE}: ${parsed.path}`, resource: parsed.canonical };
  }
  if (hasSymlinkAlongRelative(rootReal, parsed.path)) {
    return { status: 'unresolved', reason: `Evidence cites a symbolic link: ${parsed.path}`, resource: parsed.canonical };
  }
  const abs = path.resolve(rootReal, parsed.path);
  if (!isWithinCanonicalRoot(abs, rootReal)) {
    return { status: 'unresolved', reason: `Evidence escapes repository root: ${parsed.path}`, resource: parsed.canonical };
  }
  let st;
  try {
    st = fs.lstatSync(abs);
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
      return { status: 'unresolved', reason: `Evidence file does not exist: ${parsed.path}`, resource: parsed.canonical };
    }
    return { status: 'unresolved', reason: `Unable to stat evidence ${parsed.path}: ${err.message}`, resource: parsed.canonical };
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    return { status: 'unresolved', reason: `Evidence target is not a regular file: ${parsed.path}`, resource: parsed.canonical };
  }
  const realFile = fs.realpathSync(abs);
  if (realFile !== abs || !isWithinCanonicalRoot(realFile, rootReal)) {
    return { status: 'unresolved', reason: `Evidence traverses symlink alias: ${parsed.path}`, resource: parsed.canonical };
  }

  const rawBuf = fs.readFileSync(realFile);
  if (rawBuf.includes(0)) {
    return { status: 'unresolved', reason: `Evidence cites binary file: ${parsed.path}`, resource: parsed.canonical };
  }
  const rawText = rawBuf.toString('utf8');

  if (!parsed.range) {
    const version = `repo-file-v1:sha256:${sha256Hex(normalizeLf(rawText))}`;
    if (previousVersion && previousVersion !== version) {
      return { status: 'stale', resource: parsed.canonical, currentVersion: version };
    }
    return { status: 'current', resource: parsed.canonical, version, relocated: false };
  }

  return relocateSpanInLines(splitLines1Based(rawText), parsed.path, parsed.range, previousVersion);
}

function walkFactualWikiPages(rootReal) {
  const wikiRoot = path.join(rootReal, WIKI_DIR_NAME);
  if (!fs.existsSync(wikiRoot)) return [];
  const found = [];
  function walk(dir) {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name.startsWith('.') || ent.isSymbolicLink()) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (ent.isFile() && ent.name.endsWith('.md') && !RESERVED_WIKI_BASENAMES.has(ent.name)) {
        found.push(`/${WIKI_DIR_NAME}/${toPosix(path.relative(wikiRoot, full))}`);
      }
    }
  }
  walk(wikiRoot);
  return found.sort();
}

function walkWikiIndexFiles(rootReal) {
  const wikiRoot = path.join(rootReal, WIKI_DIR_NAME);
  if (!fs.existsSync(wikiRoot)) return [];
  const found = [];
  function walk(dir) {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name.startsWith('.') || ent.isSymbolicLink()) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (ent.isFile() && ent.name === 'index.md') {
        found.push(toPosix(path.relative(wikiRoot, full)));
      }
    }
  }
  walk(wikiRoot);
  return found.sort();
}

function pruneEmptyWikiSubdirs(wikiRoot) {
  if (!fs.existsSync(wikiRoot)) return;
  function walk(dir) {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (!ent.isSymbolicLink() && ent.isDirectory()) walk(path.join(dir, ent.name));
    }
    if (dir !== wikiRoot) {
      try {
        if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
      } catch {}
    }
  }
  walk(wikiRoot);
}

function walkClaimsSidecars(rootReal) {
  const claimsRoot = path.join(rootReal, WIKI_DIR_NAME, CLAIMS_DIR_NAME);
  const map = new Map();
  if (!fs.existsSync(claimsRoot)) return map;
  function walk(dir) {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name.startsWith('.') || ent.isSymbolicLink()) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (ent.isFile() && ent.name.endsWith('.json')) {
        const rel = toPosix(path.relative(claimsRoot, full)).replace(/\.json$/, '.md');
        const canonicalPage = `/${WIKI_DIR_NAME}/${rel}`;
        try {
          const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
          if (parsed && typeof parsed === 'object' && Array.isArray(parsed.claims)) {
            map.set(canonicalPage, parsed);
          }
        } catch {}
      }
    }
  }
  walk(claimsRoot);
  return map;
}

function readJsonIfExists(absPath, fallback) {
  try {
    if (!fs.existsSync(absPath)) return fallback;
    const st = fs.lstatSync(absPath);
    if (!st.isFile() || st.isSymbolicLink()) return fallback;
    return JSON.parse(fs.readFileSync(absPath, 'utf8'));
  } catch {
    return fallback;
  }
}

async function collectDirtySourcePaths(rootReal, ignoreMatcher, signal) {
  const status = await runGit(rootReal, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], { signal });
  if (!status.ok || !status.stdout) return [];
  const entries = status.stdout.split('\0').filter(Boolean);
  const dirty = new Set();
  for (let i = 0; i < entries.length; i += 1) {
    const rec = entries[i];
    if (rec.length < 4) continue;
    const xy = rec.slice(0, 2);
    const paths = [toPosix(rec.slice(3))];
    if ((xy.includes('R') || xy.includes('C')) && i + 1 < entries.length) {
      paths.push(toPosix(entries[++i]));
    }
    for (const p of paths) {
      if (!p || p === WIKI_DIR_NAME || p.startsWith(`${WIKI_DIR_NAME}/`) || p === IGNORE_FILE) continue;
      if (isSecretRepoPath(p) || ignoreMatcher(p)) continue;
      dirty.add(p);
    }
  }
  return [...dirty].sort();
}

async function computePageUpdateWindows(rootReal, ignoreMatcher, existingPages, manifestPages, lastUpdateGitHead, currentHead, dirtyPaths, signal) {
  if (existingPages.length === 0) return [];
  const byBase = new Map();
  for (const page of existingPages) {
    const entry = manifestPages && manifestPages[page];
    const base = (entry && entry.gitHead) || lastUpdateGitHead || '__unknown__';
    if (!byBase.has(base)) byBase.set(base, []);
    byBase.get(base).push(page);
  }
  const windows = [];
  for (const [base, pages] of byBase.entries()) {
    if (base === '__unknown__' || !currentHead) {
      windows.push({ baseGitHead: null, fullReview: true, pages: pages.sort(), changedPaths: dirtyPaths, commits: [] });
      continue;
    }
    if (base === currentHead) {
      windows.push({ baseGitHead: base, fullReview: false, pages: pages.sort(), changedPaths: dirtyPaths, commits: [] });
      continue;
    }
    const verify = await runGit(rootReal, ['cat-file', '-e', `${base}^{commit}`], { signal });
    if (!verify.ok) {
      windows.push({ baseGitHead: base, fullReview: true, pages: pages.sort(), changedPaths: dirtyPaths, commits: [] });
      continue;
    }
    const [diffRes, logRes] = await Promise.all([
      runGit(rootReal, ['diff', '--name-only', '-z', `${base}..${currentHead}`], { signal }),
      runGit(rootReal, ['log', '--max-count=20', '--format=%H%x1f%s', `${base}..${currentHead}`], { signal }),
    ]);
    const changedSet = new Set(dirtyPaths);
    if (diffRes.ok && diffRes.stdout) {
      for (const p of diffRes.stdout.split('\0').filter(Boolean)) {
        const clean = toPosix(p);
        if (clean === WIKI_DIR_NAME || clean.startsWith(`${WIKI_DIR_NAME}/`) || clean === IGNORE_FILE) continue;
        if (isSecretRepoPath(clean) || ignoreMatcher(clean)) continue;
        changedSet.add(clean);
      }
    }
    const commits = [];
    if (logRes.ok && logRes.stdout) {
      for (const line of logRes.stdout.split('\n').filter(Boolean)) {
        const [sha, subject] = line.split('\x1f');
        if (sha) commits.push({ sha, subject: subject || '' });
      }
    }
    windows.push({
      baseGitHead: base,
      fullReview: false,
      pages: pages.sort(),
      changedPaths: [...changedSet].sort(),
      commits,
    });
  }
  return windows;
}

async function handleRepowikiPreflight(spec = {}, ctx = {}) {
  const rootReal = await resolveCanonicalRepoRoot(spec.targetDir || spec.root, ctx.cwd, { signal: ctx.signal });
  const ignoreMatcher = loadIgnoreMatcher(rootReal);

  const instructionsPath = path.join(rootReal, WIKI_DIR_NAME, INSTRUCTIONS_FILE);
  let instructions = '';
  let instructionsSha256 = null;
  if (fs.existsSync(instructionsPath)) {
    const st = fs.lstatSync(instructionsPath);
    if (st.isSymbolicLink()) {
      throw new Error(`Refusing symlinked ${WIKI_DIR_NAME}/${INSTRUCTIONS_FILE}`);
    }
    if (st.isFile()) {
      instructions = fs.readFileSync(instructionsPath, 'utf8');
      instructionsSha256 = sha256Hex(instructions);
    }
  }

  const [headRes, dirtyPaths] = await Promise.all([
    runGit(rootReal, ['rev-parse', 'HEAD'], { signal: ctx.signal }),
    collectDirtySourcePaths(rootReal, ignoreMatcher, ctx.signal),
  ]);
  const gitHead = headRes.ok && headRes.stdout.trim() ? headRes.stdout.trim() : null;

  const manifest = readJsonIfExists(path.join(rootReal, WIKI_DIR_NAME, PAGE_MANIFEST_FILE), {
    schemaVersion: SCHEMA_VERSION,
    pages: {},
  });
  const lastUpdate = readJsonIfExists(path.join(rootReal, WIKI_DIR_NAME, LAST_UPDATE_FILE), null);
  const existingPages = walkFactualWikiPages(rootReal);
  const sidecars = walkClaimsSidecars(rootReal);

  const requestedMode = spec.mode === 'init' || spec.mode === 'update' ? spec.mode : null;
  const mode = requestedMode || (existingPages.length > 0 || Object.keys(manifest.pages || {}).length > 0 ? 'update' : 'init');

  const language =
    (typeof spec.lang === 'string' && spec.lang.trim()) ||
    detectLanguageFromInstructions(instructions) ||
    (mode === 'update' && lastUpdate && typeof lastUpdate.language === 'string' && lastUpdate.language.trim()) ||
    'en';

  const existingPageSet = new Set(existingPages);
  const orphanClaimPages = [...sidecars.keys()].filter((p) => !existingPageSet.has(p)).sort();

  const claimIssues = [];
  const claimsByPage = {};

  if (mode === 'update') {
    for (const page of existingPages) {
      const sidecar = sidecars.get(page);
      const rawClaims = sidecar && Array.isArray(sidecar.claims) ? sidecar.claims : [];
      const inspectedAll = [];
      const requiringAttention = [];

      if (rawClaims.length === 0) {
        claimIssues.push({ page, claimId: '__missing_claims__', kind: 'unresolved', resources: [] });
      }

      for (const clm of rawClaims) {
        const evidenceResources = [];
        const issueResources = [];
        let worstKind = null;
        for (const ev of Array.isArray(clm.evidence) ? clm.evidence : []) {
          const res = resolveRepoEvidence(rootReal, ignoreMatcher, ev.resource, ev.version || null);
          if (res.status === 'current') {
            evidenceResources.push(res.resource);
          } else {
            const kind = res.status === 'stale' ? 'stale' : 'unresolved';
            if (worstKind !== 'unresolved') worstKind = kind;
            issueResources.push(ev.resource);
            evidenceResources.push(ev.resource);
          }
        }
        const entry = { id: clm.id, statement: clm.statement, evidence: evidenceResources };
        inspectedAll.push(entry);
        if (worstKind) {
          claimIssues.push({ page, claimId: clm.id, kind: worstKind, resources: issueResources });
          requiringAttention.push({ ...entry, kind: worstKind, issueResources });
        }
      }

      claimsByPage[page] = {
        existingClaimCount: rawClaims.length,
        claimsRequiringAttention: requiringAttention,
        allClaims: inspectedAll,
      };
    }
  }

  const pageUpdateWindows =
    mode === 'update'
      ? await computePageUpdateWindows(
          rootReal,
          ignoreMatcher,
          existingPages,
          manifest.pages || {},
          lastUpdate && lastUpdate.gitHead,
          gitHead,
          dirtyPaths,
          ctx.signal,
        )
      : [];

  const message = typeof spec.message === 'string' ? spec.message.trim() : '';
  const anyWindowChanged = pageUpdateWindows.some((w) => w.fullReview || w.changedPaths.length > 0);
  const isNoop =
    mode === 'update' &&
    existingPages.length > 0 &&
    existingPageSet.has(`/${WIKI_DIR_NAME}/quickstart.md`) &&
    !anyWindowChanged &&
    dirtyPaths.length === 0 &&
    claimIssues.length === 0 &&
    orphanClaimPages.length === 0 &&
    message.length === 0;

  const structured = {
    status: isNoop ? 'noop' : 'ready',
    root: rootReal,
    wikiDir: path.join(rootReal, WIKI_DIR_NAME),
    mode,
    gitHead,
    language,
    message,
    instructions,
    instructionsSha256,
    dirtyPaths,
    existingPages,
    pageUpdateWindows,
    claimIssues,
    orphanClaimPages,
    claimsByPage,
  };
  return { output: JSON.stringify(structured), structured };
}

async function handleRepowikiFinalize(spec = {}, ctx = {}) {
  const rootReal = await resolveCanonicalRepoRoot(spec.targetDir || spec.root, ctx.cwd, { signal: ctx.signal });
  const ignoreMatcher = loadIgnoreMatcher(rootReal);
  const mode = spec.mode === 'update' ? 'update' : 'init';
  const nowIso = typeof spec.nowIso === 'string' && spec.nowIso ? spec.nowIso : new Date().toISOString();
  const topErrors = [];
  const pageErrorsMap = new Map();

  function addPageError(page, msg) {
    if (!pageErrorsMap.has(page)) pageErrorsMap.set(page, []);
    pageErrorsMap.get(page).push(msg);
  }

  // 0. Guard repowiki root, .claims, and metadata targets against symlinks before any disk write/delete
  for (const metaRel of [
    WIKI_DIR_NAME,
    `${WIKI_DIR_NAME}/${CLAIMS_DIR_NAME}`,
    `${WIKI_DIR_NAME}/${PAGE_MANIFEST_FILE}`,
    `${WIKI_DIR_NAME}/${LAST_UPDATE_FILE}`,
    `${WIKI_DIR_NAME}/index.md`,
  ]) {
    if (hasSymlinkAlongRelative(rootReal, metaRel)) {
      topErrors.push(`Refusing symlinked wiki path: ${metaRel}`);
    }
  }

  // 1. Check INSTRUCTIONS.md integrity
  const instructionsPath = path.join(rootReal, WIKI_DIR_NAME, INSTRUCTIONS_FILE);
  if (spec.instructionsSha256 != null) {
    if (!fs.existsSync(instructionsPath)) {
      topErrors.push(`${WIKI_DIR_NAME}/${INSTRUCTIONS_FILE} existed at preflight and must not be deleted`);
    } else {
      const st = fs.lstatSync(instructionsPath);
      if (st.isSymbolicLink() || !st.isFile()) {
        topErrors.push(`${WIKI_DIR_NAME}/${INSTRUCTIONS_FILE} is not a regular file`);
      } else if (sha256Hex(fs.readFileSync(instructionsPath, 'utf8')) !== spec.instructionsSha256) {
        topErrors.push(`${WIKI_DIR_NAME}/${INSTRUCTIONS_FILE} is user-authored and must not be modified during wiki runs`);
      }
    }
  }

  // 2. Validate plan structure & paths
  const plan = spec.plan && typeof spec.plan === 'object' ? spec.plan : {};
  const rawPlanPages = Array.isArray(plan.pages) ? plan.pages : [];
  const rawDeletePages = Array.isArray(plan.deletePages) ? plan.deletePages : [];

  const plannedPages = [];
  const plannedSet = new Set();
  for (const item of rawPlanPages) {
    const rawPath = typeof item === 'string' ? item : item && item.path;
    try {
      const canonical = normalizeFactualWikiPagePath(rawPath);
      if (plannedSet.has(canonical)) topErrors.push(`Duplicate planned page path: ${canonical}`);
      else {
        plannedSet.add(canonical);
        plannedPages.push(canonical);
      }
    } catch (err) {
      topErrors.push(err.message);
    }
  }

  const deleteSet = new Set();
  for (const rawDel of rawDeletePages) {
    try {
      const canonical = normalizeFactualWikiPagePath(rawDel);
      if (canonical === `/${WIKI_DIR_NAME}/quickstart.md`) {
        topErrors.push(`/${WIKI_DIR_NAME}/quickstart.md cannot be deleted`);
      } else if (plannedSet.has(canonical)) {
        topErrors.push(`Page cannot appear in both plan.pages and plan.deletePages: ${canonical}`);
      } else {
        deleteSet.add(canonical);
      }
    } catch (err) {
      topErrors.push(err.message);
    }
  }

  if (mode === 'init' && !plannedSet.has(`/${WIKI_DIR_NAME}/quickstart.md`)) {
    topErrors.push(`init plan must include /${WIKI_DIR_NAME}/quickstart.md`);
  }

  const existingPagesOnDisk = walkFactualWikiPages(rootReal);
  const sidecars = walkClaimsSidecars(rootReal);
  const survivingSet = new Set();
  if (mode === 'init') {
    for (const p of plannedPages) survivingSet.add(p);
  } else {
    for (const p of existingPagesOnDisk) {
      if (!deleteSet.has(p)) survivingSet.add(p);
    }
    for (const p of plannedPages) survivingSet.add(p);
  }
  const survivingPages = [...survivingSet].sort();

  const rawSubmissions = Array.isArray(spec.submissions) ? spec.submissions : [];
  const submissionsByPage = new Map();
  for (const sub of rawSubmissions) {
    if (!sub || typeof sub !== 'object') continue;
    try {
      const canonical = normalizeFactualWikiPagePath(sub.path);
      if (!plannedSet.has(canonical)) {
        topErrors.push(`Submission for unplanned page: ${canonical}`);
        continue;
      }
      submissionsByPage.set(canonical, sub);
    } catch (err) {
      topErrors.push(err.message);
    }
  }

  for (const planned of plannedPages) {
    if (!submissionsByPage.has(planned)) {
      addPageError(planned, `Missing worker submission for planned page ${planned}`);
    }
  }

  // 3. Read & parse surviving pages on disk
  const parsedPages = new Map();
  const anchorsByPage = new Map();

  for (const canonical of survivingPages) {
    const repoRel = canonicalToRepoRel(canonical);
    if (hasSymlinkAlongRelative(rootReal, repoRel)) {
      addPageError(canonical, `Refusing symlinked wiki page path: ${repoRel}`);
      continue;
    }
    const abs = path.join(rootReal, ...repoRel.split('/'));
    if (!fs.existsSync(abs)) {
      addPageError(canonical, `Expected Markdown file does not exist on disk: ${repoRel}`);
      continue;
    }
    const st = fs.lstatSync(abs);
    if (!st.isFile() || st.isSymbolicLink()) {
      addPageError(canonical, `Wiki page is not a regular file: ${repoRel}`);
      continue;
    }
    const rawMd = fs.readFileSync(abs, 'utf8');
    const parsed = parseOkfFrontmatter(rawMd);
    if (!parsed.ok) {
      addPageError(canonical, `Invalid OKF frontmatter: ${parsed.error}`);
      continue;
    }
    if (typeof parsed.fields.type !== 'string' || !parsed.fields.type.trim()) {
      addPageError(canonical, 'OKF frontmatter requires a non-empty string `type` field');
    }
    if (!parsed.body.trim()) {
      addPageError(canonical, 'Wiki page body must not be empty');
    }
    parsedPages.set(canonical, { abs, repoRel, rawMd, ...parsed });
    anchorsByPage.set(canonical, collectMarkdownAnchors(parsed.body));
  }

  const generatedIndexes = buildDirectoryIndexes(survivingPages, parsedPages);
  const validWikiRelTargets = new Set(survivingPages.map((p) => p.slice(`/${WIKI_DIR_NAME}/`.length)));
  for (const idxRel of generatedIndexes.keys()) validWikiRelTargets.add(idxRel);
  if (fs.existsSync(instructionsPath)) validWikiRelTargets.add(INSTRUCTIONS_FILE);

  // 4. Validate links & anchors across surviving pages
  const wikiRootAbs = path.join(rootReal, WIKI_DIR_NAME);
  for (const [canonical, info] of parsedPages.entries()) {
    const links = extractMarkdownLinks(info.body);
    const pageDirAbs = path.dirname(info.abs);
    for (const href of links) {
      if (/^(?:https?:|mailto:|tel:|data:)/i.test(href)) continue;
      if (href.startsWith('/')) {
        addPageError(canonical, `Root-absolute internal link "${href}" is forbidden; use a path relative to ${path.posix.dirname(canonical)}`);
        continue;
      }
      const qStripped = href.split('?')[0];
      const hashIdx = qStripped.indexOf('#');
      const linkPathPart = hashIdx === -1 ? qStripped : qStripped.slice(0, hashIdx);
      const anchorPart = hashIdx === -1 ? '' : decodeURIComponent(qStripped.slice(hashIdx + 1));

      if (!linkPathPart) {
        if (anchorPart) {
          const ownAnchors = anchorsByPage.get(canonical) || new Set();
          if (!ownAnchors.has(slugifyHeading(anchorPart)) && !ownAnchors.has(anchorPart.toLowerCase())) {
            addPageError(canonical, `Broken intra-page heading anchor "#${anchorPart}"`);
          }
        }
        continue;
      }

      const resolvedAbs = path.resolve(pageDirAbs, linkPathPart);
      if (!isWithinCanonicalRoot(resolvedAbs, rootReal)) {
        addPageError(canonical, `Relative link "${href}" escapes repository root`);
        continue;
      }

      if (isWithinCanonicalRoot(resolvedAbs, wikiRootAbs)) {
        const wikiRel = toPosix(path.relative(wikiRootAbs, resolvedAbs));
        if (!validWikiRelTargets.has(wikiRel)) {
          addPageError(canonical, `Broken wiki link "${href}" (resolved to repowiki/${wikiRel}, which does not exist in surviving pages)`);
          continue;
        }
        if (anchorPart && !wikiRel.endsWith('index.md') && wikiRel !== INSTRUCTIONS_FILE) {
          const targetCanonical = `/${WIKI_DIR_NAME}/${wikiRel}`;
          const targetAnchors = anchorsByPage.get(targetCanonical) || new Set();
          if (!targetAnchors.has(slugifyHeading(anchorPart)) && !targetAnchors.has(anchorPart.toLowerCase())) {
            addPageError(canonical, `Broken heading anchor "#${anchorPart}" on link "${href}"`);
          }
        }
      } else {
        const repoRel = toPosix(path.relative(rootReal, resolvedAbs));
        if (isSecretRepoPath(repoRel) || hasSymlinkAlongRelative(rootReal, repoRel) || !fs.existsSync(resolvedAbs)) {
          addPageError(canonical, `Broken or forbidden repository link "${href}" (resolved to ${repoRel})`);
        }
      }
    }
  }

  // 5. Reconcile Claims per page
  const reconciledClaimsByPage = new Map();
  for (const canonical of survivingPages) {
    const existingSidecar = mode === 'update' ? sidecars.get(canonical) : null;
    const priorClaims = existingSidecar && Array.isArray(existingSidecar.claims) ? existingSidecar.claims : [];
    const priorById = new Map(priorClaims.map((c) => [c.id, c]));

    const preflightIssueIds = new Set();
    const relocatedPriorClaims = new Map();
    for (const clm of priorClaims) {
      let hasIssue = false;
      const resolvedEv = [];
      for (const ev of Array.isArray(clm.evidence) ? clm.evidence : []) {
        const res = resolveRepoEvidence(rootReal, ignoreMatcher, ev.resource, ev.version || null);
        if (res.status === 'current') resolvedEv.push({ resource: res.resource, version: res.version });
        else hasIssue = true;
      }
      if (hasIssue) preflightIssueIds.add(clm.id);
      else relocatedPriorClaims.set(clm.id, { id: clm.id, statement: clm.statement, evidence: resolvedEv });
    }

    if (!plannedSet.has(canonical)) {
      if (preflightIssueIds.size > 0 && !spec.deferUnplannedClaimIssues) {
        addPageError(canonical, `Unscheduled page owns ${preflightIssueIds.size} stale/unresolved Claim(s): ${[...preflightIssueIds].join(', ')}`);
      } else if (relocatedPriorClaims.size > 0) {
        reconciledClaimsByPage.set(canonical, [...relocatedPriorClaims.values()]);
      } else {
        reconciledClaimsByPage.set(canonical, priorClaims);
      }
      continue;
    }

    const sub = submissionsByPage.get(canonical);
    if (!sub) continue;

    const confirmedIds = Array.isArray(sub.confirmedClaimIds) ? sub.confirmedClaimIds : [];
    const retractedIds = Array.isArray(sub.retractedClaimIds) ? sub.retractedClaimIds : [];
    const incomingClaims = Array.isArray(sub.claims) ? sub.claims : [];

    const handledIssueIds = new Set();
    const retractedSet = new Set();
    const updatedMap = new Map();
    const addedClaims = [];
    const usedIds = new Set(priorById.keys());

    for (const rid of retractedIds) {
      if (!priorById.has(rid)) {
        addPageError(canonical, `retractedClaimIds references unknown Claim id "${rid}"`);
        continue;
      }
      retractedSet.add(rid);
      handledIssueIds.add(rid);
    }

    for (const cid of confirmedIds) {
      if (!priorById.has(cid)) {
        addPageError(canonical, `confirmedClaimIds references unknown Claim id "${cid}"`);
        continue;
      }
      if (retractedSet.has(cid)) {
        addPageError(canonical, `Claim "${cid}" cannot be both confirmed and retracted`);
        continue;
      }
      const prior = priorById.get(cid);
      const refreshedEv = [];
      let confirmOk = true;
      for (const ev of prior.evidence) {
        const res = resolveRepoEvidence(rootReal, ignoreMatcher, ev.resource, null);
        if (res.status !== 'current') {
          addPageError(canonical, `Confirmed Claim "${cid}" cites unresolvable evidence ${ev.resource}: ${res.reason || res.error || res.status}`);
          confirmOk = false;
        } else {
          refreshedEv.push({ resource: res.resource, version: res.version });
        }
      }
      if (confirmOk) {
        updatedMap.set(cid, { id: cid, statement: prior.statement, evidence: refreshedEv });
        handledIssueIds.add(cid);
      }
    }

    for (const item of incomingClaims) {
      if (!item || typeof item !== 'object') {
        addPageError(canonical, 'Each entry in claims must be an object');
        continue;
      }
      const statement = typeof item.statement === 'string' ? item.statement.trim() : '';
      if (!statement) {
        addPageError(canonical, 'Claim statement must be a non-empty string');
        continue;
      }
      const rawEv = Array.isArray(item.evidence) ? item.evidence : [];
      if (rawEv.length === 0) {
        addPageError(canonical, `Claim "${statement.slice(0, 60)}" must cite at least one repo:// evidence resource`);
        continue;
      }
      const resolvedEv = [];
      let evOk = true;
      for (const ev of rawEv) {
        const resUri = typeof ev === 'string' ? ev : ev && ev.resource;
        const res = resolveRepoEvidence(rootReal, ignoreMatcher, resUri, null);
        if (res.status !== 'current') {
          addPageError(canonical, `Claim "${statement.slice(0, 50)}" invalid evidence ${JSON.stringify(resUri)}: ${res.reason || res.error || res.status}`);
          evOk = false;
        } else {
          resolvedEv.push({ resource: res.resource, version: res.version });
        }
      }
      if (!evOk) continue;

      if (item.id) {
        if (!priorById.has(item.id)) {
          addPageError(canonical, `Revised Claim specifies unknown id "${item.id}" (omit id for new Claims)`);
          continue;
        }
        if (retractedSet.has(item.id) || updatedMap.has(item.id)) {
          addPageError(canonical, `Duplicate Claim operation on id "${item.id}"`);
          continue;
        }
        updatedMap.set(item.id, { id: item.id, statement, evidence: resolvedEv });
        handledIssueIds.add(item.id);
      } else {
        addedClaims.push({ id: allocateClaimId(canonical, statement, usedIds), statement, evidence: resolvedEv });
      }
    }

    for (const issueId of preflightIssueIds) {
      if (!handledIssueIds.has(issueId)) {
        addPageError(canonical, `Stale/unresolved Claim "${issueId}" requires an explicit decision in confirmedClaimIds, claims (with id), or retractedClaimIds`);
      }
    }

    const finalClaims = [];
    for (const prior of priorClaims) {
      if (retractedSet.has(prior.id)) continue;
      if (updatedMap.has(prior.id)) finalClaims.push(updatedMap.get(prior.id));
      else if (relocatedPriorClaims.has(prior.id)) finalClaims.push(relocatedPriorClaims.get(prior.id));
      else finalClaims.push(prior);
    }
    finalClaims.push(...addedClaims);

    if (finalClaims.length === 0) {
      addPageError(canonical, 'Every factual wiki page must establish or retain at least one grounded Claim');
    }
    reconciledClaimsByPage.set(canonical, finalClaims);
  }

  const pagesToRemove =
    mode === 'init'
      ? existingPagesOnDisk.filter((p) => !survivingSet.has(p))
      : [...deleteSet];
  for (const delCanonical of pagesToRemove) {
    const delRel = canonicalToRepoRel(delCanonical);
    if (hasSymlinkAlongRelative(rootReal, delRel)) topErrors.push(`Refusing symlinked delete target: ${delRel}`);
  }
  for (const canonical of survivingPages) {
    const sidecarRel = `${WIKI_DIR_NAME}/${CLAIMS_DIR_NAME}/${canonical.slice(`/${WIKI_DIR_NAME}/`.length).replace(/\.md$/, '.json')}`;
    if (hasSymlinkAlongRelative(rootReal, sidecarRel)) addPageError(canonical, `Refusing symlinked Claims sidecar path: ${sidecarRel}`);
  }
  for (const idxRel of generatedIndexes.keys()) {
    const fullIdxRel = `${WIKI_DIR_NAME}/${idxRel}`;
    if (hasSymlinkAlongRelative(rootReal, fullIdxRel)) topErrors.push(`Refusing symlinked index path: ${fullIdxRel}`);
  }

  const pageErrors = [...pageErrorsMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([pagePath, errors]) => ({ path: pagePath, errors }));

  if (topErrors.length > 0 || pageErrors.length > 0) {
    const structured = { ok: false, errors: topErrors, pageErrors };
    return { output: JSON.stringify(structured), structured };
  }

  if (spec.dryRun) {
    let totalClaims = 0;
    for (const list of reconciledClaimsByPage.values()) totalClaims += list.length;
    const structured = {
      ok: true,
      dryRun: true,
      pageCount: survivingPages.length,
      claimCount: totalClaims,
      deletedCount: deleteSet.size,
      gitHead: spec.gitHead || null,
      language: spec.language || 'en',
    };
    return { output: JSON.stringify(structured), structured };
  }

  // 6. Commit durable state atomically
  const oldManifest = readJsonIfExists(path.join(rootReal, WIKI_DIR_NAME, PAGE_MANIFEST_FILE), {
    schemaVersion: SCHEMA_VERSION,
    pages: {},
  });
  const nextManifestPages = {};
  const finalPageHashes = new Map();

  for (const canonical of survivingPages) {
    const info = parsedPages.get(canonical);
    const nextFields = { ...info.fields };
    delete nextFields.repowiki_generated;
    delete nextFields.timestamp;

    if (plannedSet.has(canonical) || !nextFields.generated) {
      const prevGenerated = info.fields.generated;
      const oldEntry = oldManifest.pages && oldManifest.pages[canonical];
      const untouchedMdHash = `sha256:${sha256Hex(normalizeLf(info.rawMd))}`;
      if (!prevGenerated || !oldEntry || oldEntry.pageVersion !== untouchedMdHash) {
        nextFields.generated = { by: PRODUCER_ACTOR, at: nowIso };
      }
    }

    const serializedMd = serializeOkfPage(nextFields, info.order, info.body);
    if (serializedMd !== normalizeLf(info.rawMd)) {
      writeAtomic(info.abs, serializedMd);
    }
    const pageVersion = `sha256:${sha256Hex(serializedMd)}`;
    finalPageHashes.set(canonical, pageVersion);

    const oldEntry = oldManifest.pages && oldManifest.pages[canonical];
    const effectiveGitHead = plannedSet.has(canonical)
      ? (spec.gitHead || null)
      : ((oldEntry && oldEntry.gitHead) || spec.gitHead || null);

    nextManifestPages[canonical] = {
      ...(effectiveGitHead ? { gitHead: effectiveGitHead } : {}),
      pageVersion,
      completedBy: PRODUCER_ACTOR,
    };
  }

  let deletedCount = 0;
  for (const delCanonical of pagesToRemove) {
    const abs = path.join(rootReal, ...canonicalToRepoRel(delCanonical).split('/'));
    if (fs.existsSync(abs)) {
      fs.rmSync(abs, { force: true });
      deletedCount += 1;
    }
  }

  let totalClaims = 0;
  for (const [sidecarPage] of sidecars.entries()) {
    if (!survivingSet.has(sidecarPage)) {
      fs.rmSync(canonicalToClaimsSidecarAbs(rootReal, sidecarPage), { force: true });
    }
  }
  for (const canonical of survivingPages) {
    const claims = reconciledClaimsByPage.get(canonical) || [];
    totalClaims += claims.length;
    writeAtomic(
      canonicalToClaimsSidecarAbs(rootReal, canonical),
      JSON.stringify(
        {
          schemaVersion: SCHEMA_VERSION,
          pageVersion: finalPageHashes.get(canonical),
          claims,
          verification: { by: PRODUCER_ACTOR, at: nowIso },
        },
        null,
        2,
      ) + '\n',
    );
  }

  const freshIndexes = buildDirectoryIndexes(survivingPages, parsedPages);
  for (const existingIdxRel of walkWikiIndexFiles(rootReal)) {
    if (!freshIndexes.has(existingIdxRel)) {
      const staleIdxRel = `${WIKI_DIR_NAME}/${existingIdxRel}`;
      if (!hasSymlinkAlongRelative(rootReal, staleIdxRel)) {
        fs.rmSync(path.join(wikiRootAbs, ...existingIdxRel.split('/')), { force: true });
      }
    }
  }
  for (const [idxRel, content] of freshIndexes.entries()) {
    writeAtomic(path.join(wikiRootAbs, ...idxRel.split('/')), content);
  }
  pruneEmptyWikiSubdirs(wikiRootAbs);

  writeAtomic(
    path.join(wikiRootAbs, PAGE_MANIFEST_FILE),
    JSON.stringify({ schemaVersion: SCHEMA_VERSION, pages: nextManifestPages }, null, 2) + '\n',
  );
  let effectiveHeadRes = spec.gitHead || null;
  if (!effectiveHeadRes) {
    const h = await runGit(rootReal, ['rev-parse', 'HEAD'], { signal: ctx.signal });
    effectiveHeadRes = (h.ok && h.stdout.trim()) || null;
  }
  writeAtomic(
    path.join(wikiRootAbs, LAST_UPDATE_FILE),
    JSON.stringify(
      {
        updatedAt: nowIso,
        command: mode,
        gitHead: effectiveHeadRes,
        language: spec.language || 'en',
        status: 'complete',
      },
      null,
      2,
    ) + '\n',
  );

  const structured = {
    ok: true,
    pageCount: survivingPages.length,
    claimCount: totalClaims,
    deletedCount,
    gitHead: effectiveHeadRes,
    language: spec.language || 'en',
  };
  return { output: JSON.stringify(structured), structured };
}

module.exports = {
  WIKI_DIR_NAME,
  normalizeFactualWikiPagePath,
  parseRepoEvidenceUri,
  resolveRepoEvidence,
  parseOkfFrontmatter,
  serializeOkfPage,
  slugifyHeading,
  collectMarkdownAnchors,
  handleRepowikiPreflight,
  handleRepowikiFinalize,
};
