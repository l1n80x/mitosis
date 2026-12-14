'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawnSync } = require('node:child_process');
const { realpathNearestExisting, writeAtomic } = require('./mitosis-config.js');
const { handleRepowikiPreflight, handleRepowikiFinalize } = require('./repowikiEngine.js');

const MECHANICAL_HEADER_PREFIX = '<!--mitosis-io:';
const MECHANICAL_HEADER_SUFFIX = '-->';
const ALLOWED_OPS = new Set([
  'write_ledger',
  'git_scope_report',
  'improve_baseline',
  'improve_exit',
  'patch_run_runner',
  'repowiki_preflight',
  'repowiki_finalize',
]);

const NULL_HOOKS_PATH = process.platform === 'win32' ? 'NUL' : '/dev/null';
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HEX_SHA_RE = /^[0-9a-f]{40,64}$/;

const SECRET_RESET_PATTERNS = [
  ':(glob)**/.env',
  ':(glob)**/.env.*',
  ':(glob)**/*.pem',
  ':(glob)**/*.key',
  ':(glob)**/*.p12',
  ':(glob)**/*.pfx',
  ':(glob)**/*credentials*',
  ':(glob)**/*secret*',
  ':(glob)**/id_rsa*',
  ':(glob)**/id_ed25519*',
  ':(glob)**/id_ecdsa*',
  ':(glob)**/.npmrc',
  ':(glob)**/.pypirc',
  ':(glob)**/.netrc',
];

function withMechanicalOp(spec, fallbackPrompt) {
  const encoded = JSON.stringify(spec).replace(/-->/g, "--\\u003e");
  return `${MECHANICAL_HEADER_PREFIX}${encoded}${MECHANICAL_HEADER_SUFFIX}\n${fallbackPrompt}`;
}

function parseMechanicalOpHeader(promptText) {
  if (typeof promptText !== 'string' || !promptText.startsWith(MECHANICAL_HEADER_PREFIX)) {
    return null;
  }
  const nlIdx = promptText.indexOf('\n');
  const headerLine = nlIdx === -1 ? promptText : promptText.slice(0, nlIdx);
  if (!headerLine.endsWith(MECHANICAL_HEADER_SUFFIX)) return null;
  const jsonSlice = headerLine.slice(
    MECHANICAL_HEADER_PREFIX.length,
    headerLine.length - MECHANICAL_HEADER_SUFFIX.length,
  );
  let spec;
  try {
    spec = JSON.parse(jsonSlice);
  } catch {
    return null;
  }
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  if (typeof spec.op !== 'string' || !ALLOWED_OPS.has(spec.op)) return null;
  const fallbackPrompt = nlIdx === -1 ? '' : promptText.slice(nlIdx + 1);
  return { spec, fallbackPrompt };
}

function toPosix(p) {
  return String(p || '').split(path.sep).join('/');
}

function assertNoSymlinkPath(rawPath, baseCwd = process.cwd()) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new Error('Refusing empty mechanical I/O path');
  }
  // 1. Walk raw segments before '..' lexical collapse so `symlink_dir/../leaf` is caught.
  let curRaw = path.isAbsolute(rawPath) ? path.parse(rawPath).root : path.resolve(baseCwd);
  const rawTail = path.isAbsolute(rawPath) ? rawPath.slice(curRaw.length) : rawPath;
  for (const seg of rawTail.split(/[\\/]+/).filter(Boolean)) {
    if (seg === '.') continue;
    if (seg === '..') {
      curRaw = path.dirname(curRaw);
      continue;
    }
    if (seg === '.git') {
      throw new Error(`Refusing .git path segment in mechanical I/O target: ${rawPath}`);
    }
    curRaw = path.join(curRaw, seg);
    try {
      if (fs.lstatSync(curRaw).isSymbolicLink()) {
        throw new Error(`Refusing symlinked mechanical I/O path component: ${curRaw}`);
      }
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) break;
      throw err;
    }
  }

  // 2. Walk resolved absolute path segments and verify canonical nearest-existing ancestor matches.
  const abs = path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(baseCwd, rawPath);
  const root = path.parse(abs).root;
  let curAbs = root;
  for (const seg of abs.slice(root.length).split(path.sep).filter(Boolean)) {
    if (seg === '.git') {
      throw new Error(`Refusing .git path segment in mechanical I/O target: ${abs}`);
    }
    curAbs = path.join(curAbs, seg);
    try {
      if (fs.lstatSync(curAbs).isSymbolicLink()) {
        throw new Error(`Refusing symlinked mechanical I/O path component: ${curAbs}`);
      }
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) break;
      throw err;
    }
  }

  const canonical = realpathNearestExisting(abs);
  if (canonical !== abs) {
    throw new Error(`Refusing symlinked ancestor in mechanical I/O path: ${abs} -> ${canonical}`);
  }
  return abs;
}

function isWithinCanonicalRoot(candidateAbs, rootAbs) {
  const rel = path.relative(rootAbs, candidateAbs);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function assertConfinedWriteTarget(targetPath, allowedRoots, baseCwd) {
  const absTarget = assertNoSymlinkPath(targetPath, baseCwd);
  const cleanRoots = allowedRoots
    .filter((r) => typeof r === 'string' && r.trim())
    .map((r) => assertNoSymlinkPath(r, baseCwd));
  if (cleanRoots.length === 0 || !cleanRoots.some((root) => isWithinCanonicalRoot(absTarget, root))) {
    throw new Error(
      `Mechanical I/O target ${absTarget} is outside allowed root confinement (${cleanRoots.join(', ')})`,
    );
  }
  return absTarget;
}

function isVerifiedMitosisPluginDir(dir) {
  if (typeof dir !== 'string' || !dir.trim()) return false;
  try {
    const manifestPath = path.join(path.resolve(dir), '.claude-plugin', 'plugin.json');
    if (!fs.existsSync(manifestPath)) return false;
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    return parsed && parsed.name === 'mitosis';
  } catch {
    return false;
  }
}

function collectTrustedMitosisRoots(mitosisRoot, pluginRootHint) {
  const roots = [];
  const addIfTrusted = (candidate, requireManifest) => {
    if (typeof candidate !== 'string' || !candidate.trim()) return;
    try {
      const real = fs.realpathSync(path.resolve(candidate));
      if (!requireManifest || isVerifiedMitosisPluginDir(real)) {
        if (!roots.includes(real)) roots.push(real);
      }
    } catch {
      // ignore missing candidates
    }
  };

  addIfTrusted(mitosisRoot, false);
  addIfTrusted(pluginRootHint, true);
  addIfTrusted(process.env.CLAUDE_PLUGIN_ROOT, true);

  const claudeCfg = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const cacheBase = path.join(claudeCfg, 'plugins', 'cache');
  try {
    for (const org of fs.readdirSync(cacheBase, { withFileTypes: true })) {
      if (!org.isDirectory()) continue;
      const mDir = path.join(cacheBase, org.name, 'mitosis');
      try {
        for (const ver of fs.readdirSync(mDir, { withFileTypes: true })) {
          if (ver.isDirectory()) addIfTrusted(path.join(mDir, ver.name), true);
        }
      } catch {}
    }
  } catch {}
  addIfTrusted(path.join(claudeCfg, 'plugins', 'marketplaces', 'mitosis'), true);
  return roots;
}

function assertTrustedMitosisScript(scriptPath, allowedRelSuffixes, mitosisRoot, pluginRootHint) {
  if (typeof scriptPath !== 'string' || !scriptPath.trim()) {
    throw new Error('Missing trusted script path');
  }
  let realScript;
  try {
    realScript = fs.realpathSync(path.resolve(scriptPath));
  } catch {
    throw new Error(`Trusted script does not exist: ${scriptPath}`);
  }
  const roots = collectTrustedMitosisRoots(mitosisRoot, pluginRootHint);
  for (const root of roots) {
    if (!isWithinCanonicalRoot(realScript, root)) continue;
    const relPosix = toPosix(path.relative(root, realScript));
    if (allowedRelSuffixes.includes(relPosix)) {
      return realScript;
    }
  }
  throw new Error(`Refusing script outside trusted plugin root: ${scriptPath}`);
}

function detectPythonRunner() {
  try {
    const uv = spawnSync('uv', ['--version'], { stdio: 'ignore' });
    if (uv && uv.status === 0) return 'uv run --no-project';
  } catch {}
  return 'python3 -IB';
}

function resolveTrustedMetricsScript(mitosisRoot, pluginRootHint) {
  const roots = collectTrustedMitosisRoots(mitosisRoot, pluginRootHint);
  const relCandidates = [
    path.join('skills', 'code-improver', 'scripts', 'collect_metrics.py'),
    path.join('scripts', 'collect_metrics.py'),
  ];
  for (const root of roots) {
    for (const rel of relCandidates) {
      const full = path.join(root, rel);
      if (fs.existsSync(full)) return full;
    }
  }
  return '';
}

function execFileAsync(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      {
        cwd: opts.cwd,
        encoding: opts.encoding ?? 'utf8',
        maxBuffer: opts.maxBuffer ?? 64 * 1024 * 1024,
        signal: opts.signal,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        resolve({
          ok: !error,
          code: error && typeof error.code === 'number' ? error.code : error ? 1 : 0,
          error,
          stdout: stdout ?? '',
          stderr: stderr ?? '',
        });
      },
    );
  });
}

function runGit(gitRoot, gitArgs, opts = {}) {
  return execFileAsync(
    'git',
    ['-c', `core.hooksPath=${NULL_HOOKS_PATH}`, '-C', gitRoot, ...gitArgs],
    opts,
  );
}

function splitNul(text) {
  if (!text) return [];
  return text.split('\0').filter(Boolean);
}

async function computeGitDigests(gitRoot, paths, signal) {
  if (!Array.isArray(paths) || paths.length === 0) return [];
  const existing = [];
  const statusByPath = new Map();
  for (const relPath of paths) {
    const abs = path.resolve(gitRoot, relPath);
    if (!isWithinCanonicalRoot(abs, gitRoot)) {
      statusByPath.set(relPath, 'MISSING');
      continue;
    }
    try {
      fs.lstatSync(abs);
      existing.push(relPath);
    } catch {
      statusByPath.set(relPath, 'MISSING');
    }
  }

  const CHUNK = 128;
  for (let i = 0; i < existing.length; i += CHUNK) {
    const slice = existing.slice(i, i + CHUNK);
    const res = await runGit(gitRoot, ['hash-object', '--', ...slice], { signal });
    if (!res.ok) {
      throw new Error(`git hash-object failed in ${gitRoot}: ${res.stderr || res.error?.message}`);
    }
    const shas = res.stdout.trim().split(/\r?\n/).filter(Boolean);
    for (let j = 0; j < slice.length; j += 1) {
      statusByPath.set(slice[j], shas[j] || 'MISSING');
    }
  }

  return paths.map((p) => ({ path: p, sha: statusByPath.get(p) || 'MISSING' }));
}

function deriveImproveSlug(rawValue, fallback = 'target') {
  const raw = String(rawValue || '').replace(/\./g, '');
  const clean = raw.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!clean) return fallback;
  if (clean.length <= 40) return clean;
  let hash = 0x811c9dc5;
  for (let i = 0; i < raw.length; i += 1) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${clean.slice(-31)}-${hash.toString(16).padStart(8, '0')}`;
}

function emptyBaselineFailure(error) {
  return {
    ok: false,
    error: String(error || 'baseline failed'),
    target_dir: '',
    plugin_dir: '',
    plugin_version: '',
    marketplace_file: '',
    package_file: '',
    git_root: '',
    git_initialized: false,
    head_sha: '',
    untracked: [],
    untracked_digests: [],
    out_dir: '',
    out_rel: '',
    prior_ledger_json: '',
    metrics_script: '',
    python_runner: detectPythonRunner(),
    default_scope: [],
    reviewer_available: true,
    reviewer_probe: '',
  };
}

async function handleWriteLedger(spec, ctx) {
  const baseCwd = ctx.cwd || process.cwd();
  const target = assertConfinedWriteTarget(
    spec.ledgerPath,
    [spec.root, spec.outDir],
    baseCwd,
  );
  writeAtomic(target, String(spec.content ?? ''));
  return { output: 'ok' };
}

async function handleGitScopeReport(spec, ctx) {
  const baseCwd = ctx.cwd || process.cwd();
  const gitRoot = assertNoSymlinkPath(spec.gitRoot, baseCwd);
  const baseSha = String(spec.baseSha || '').trim();
  if (!HEX_SHA_RE.test(baseSha)) {
    throw new Error(`Invalid baseSha in git_scope_report: ${baseSha}`);
  }

  const [diffRes, untrackedRes] = await Promise.all([
    runGit(gitRoot, ['diff', '-z', '--name-only', baseSha], { signal: ctx.signal }),
    runGit(gitRoot, ['ls-files', '-z', '--others', '--exclude-standard'], { signal: ctx.signal }),
  ]);
  if (!diffRes.ok) {
    throw new Error(`git diff --name-only failed: ${diffRes.stderr || diffRes.error?.message}`);
  }
  if (!untrackedRes.ok) {
    throw new Error(`git ls-files --others failed: ${untrackedRes.stderr || untrackedRes.error?.message}`);
  }

  const changed = splitNul(diffRes.stdout);
  const untracked = splitNul(untrackedRes.stdout);
  const guardedPaths = Array.isArray(spec.guardedPaths) ? spec.guardedPaths.map(String) : [];
  const untracked_digests =
    guardedPaths.length > 0 ? await computeGitDigests(gitRoot, guardedPaths, ctx.signal) : undefined;

  if (spec.snapshotDiffTo) {
    const snapTarget = assertConfinedWriteTarget(
      spec.snapshotDiffTo,
      [gitRoot, spec.allowedOutDir],
      baseCwd,
    );
    const snapRes = await runGit(gitRoot, ['diff', baseSha], { signal: ctx.signal });
    if (!snapRes.ok) {
      throw new Error(`git diff snapshot failed: ${snapRes.stderr || snapRes.error?.message}`);
    }
    writeAtomic(snapTarget, snapRes.stdout);
  }

  const structured = {
    changed,
    untracked,
    ...(untracked_digests !== undefined ? { untracked_digests } : {}),
  };
  return { output: JSON.stringify(structured), structured };
}

async function handleImproveBaseline(spec, ctx) {
  const baseCwd = ctx.cwd || process.cwd();
  const targetDir = path.resolve(baseCwd, String(spec.target || ''));
  let targetStat;
  try {
    targetStat = fs.statSync(targetDir);
  } catch {
    return {
      output: 'target missing',
      structured: emptyBaselineFailure(`target directory does not exist: ${targetDir}`),
    };
  }
  if (!targetStat.isDirectory()) {
    return {
      output: 'target not directory',
      structured: emptyBaselineFailure(`target path is not a directory: ${targetDir}`),
    };
  }
  const entries = fs.readdirSync(targetDir);
  if (entries.length === 0) {
    return {
      output: 'target empty',
      structured: emptyBaselineFailure(`target directory is empty: ${targetDir}`),
    };
  }

  // Step 2: Walk up from targetDir looking for .claude-plugin/plugin.json
  let pluginDir = '';
  let pluginVersion = '';
  let walkCur = targetDir;
  for (;;) {
    const pJson = path.join(walkCur, '.claude-plugin', 'plugin.json');
    if (fs.existsSync(pJson)) {
      pluginDir = walkCur;
      try {
        const parsed = JSON.parse(fs.readFileSync(pJson, 'utf8'));
        pluginVersion = typeof parsed?.version === 'string' ? parsed.version : '';
      } catch {}
      break;
    }
    const parent = path.dirname(walkCur);
    if (parent === walkCur) break;
    walkCur = parent;
  }

  // Step 3: Resolve git root (or initialize when allowGitInit === true)
  let gitInitialized = false;
  let topRes = await runGit(targetDir, ['rev-parse', '--show-toplevel'], { signal: ctx.signal });
  if (!topRes.ok) {
    if (!spec.allowGitInit) {
      return {
        output: 'not a git repository',
        structured: emptyBaselineFailure(
          'target is not inside a git repository; confirm with user and pass allowGitInit: true',
        ),
      };
    }
    const absCwd = path.resolve(baseCwd);
    const initRoot = isWithinCanonicalRoot(targetDir, absCwd)
      ? absCwd
      : pluginDir || path.dirname(targetDir);
    const initRes = await runGit(initRoot, ['init'], { signal: ctx.signal });
    if (!initRes.ok) {
      return {
        output: 'git init failed',
        structured: emptyBaselineFailure(`git init failed: ${initRes.stderr}`),
      };
    }
    await runGit(initRoot, ['add', '-A'], { signal: ctx.signal });
    await runGit(initRoot, ['reset', '-q', '--', ...SECRET_RESET_PATTERNS], { signal: ctx.signal });
    const commitRes = await runGit(
      initRoot,
      [
        '-c',
        'user.name=mitosis-improve-baseline',
        '-c',
        'user.email=improve@mitosis.local',
        'commit',
        '--allow-empty',
        '-m',
        'chore: improve baseline snapshot',
      ],
      { signal: ctx.signal },
    );
    if (!commitRes.ok) {
      return {
        output: 'git commit failed',
        structured: emptyBaselineFailure(`baseline git commit failed: ${commitRes.stderr}`),
      };
    }
    gitInitialized = true;
    topRes = await runGit(targetDir, ['rev-parse', '--show-toplevel'], { signal: ctx.signal });
    if (!topRes.ok) {
      return {
        output: 'git rev-parse failed',
        structured: emptyBaselineFailure(`git rev-parse failed: ${topRes.stderr}`),
      };
    }
  }

  const gitRoot = fs.realpathSync(topRes.stdout.trim());
  const canonTargetDir = realpathNearestExisting(targetDir);
  const canonPluginDir = pluginDir && isWithinCanonicalRoot(realpathNearestExisting(pluginDir), gitRoot)
    ? realpathNearestExisting(pluginDir)
    : '';
  if (!canonPluginDir) {
    pluginVersion = '';
  }

  // Marketplace & plugin package.json checks
  let marketplaceFile = '';
  let packageFile = '';
  if (canonPluginDir) {
    const mpPath = path.join(gitRoot, '.claude-plugin', 'marketplace.json');
    if (fs.existsSync(mpPath)) {
      try {
        const mp = JSON.parse(fs.readFileSync(mpPath, 'utf8'));
        const plugins = Array.isArray(mp?.plugins) ? mp.plugins : [];
        for (const entry of plugins) {
          const src = typeof entry?.source === 'string'
            ? entry.source
            : typeof entry?.source?.path === 'string'
              ? entry.source.path
              : '';
          if (!src) continue;
          const resolvedSrc = path.resolve(gitRoot, src);
          if (resolvedSrc === canonPluginDir) {
            marketplaceFile = '.claude-plugin/marketplace.json';
            break;
          }
        }
      } catch {}
    }

    const pkgPath = path.join(canonPluginDir, 'package.json');
    if (pluginVersion && fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        if (pkg && typeof pkg.version === 'string' && pkg.version === pluginVersion) {
          packageFile = toPosix(path.relative(gitRoot, pkgPath));
        }
      } catch {}
    }
  }

  // Step 4: HEAD sha & non-.scratch untracked files + digests
  const [headRes, untrackedRes] = await Promise.all([
    runGit(gitRoot, ['rev-parse', 'HEAD'], { signal: ctx.signal }),
    runGit(gitRoot, ['ls-files', '-z', '--others', '--exclude-standard'], { signal: ctx.signal }),
  ]);
  if (!headRes.ok) {
    return {
      output: 'HEAD missing',
      structured: emptyBaselineFailure(`git rev-parse HEAD failed: ${headRes.stderr}`),
    };
  }
  const headSha = headRes.stdout.trim();
  const untracked = splitNul(untrackedRes.stdout)
    .filter((p) => p !== '.scratch' && !p.startsWith('.scratch/'))
    .sort();
  const untrackedDigests = await computeGitDigests(gitRoot, untracked, ctx.signal);

  // Step 5: Symlink-safe artifact directory creation
  let outDir;
  try {
    assertNoSymlinkPath(path.join(gitRoot, '.scratch'), baseCwd);
    if (spec.out) {
      outDir = assertNoSymlinkPath(spec.out, baseCwd);
    } else {
      const relTarget = isWithinCanonicalRoot(canonTargetDir, gitRoot)
        ? toPosix(path.relative(gitRoot, canonTargetDir))
        : '';
      const slug =
        spec.outSlug ||
        deriveImproveSlug(relTarget || path.basename(canonTargetDir), 'target');
      outDir = assertNoSymlinkPath(
        path.join(gitRoot, '.scratch', 'workflows', 'improve', slug),
        baseCwd,
      );
    }
    fs.mkdirSync(outDir, { recursive: true });
    assertNoSymlinkPath(outDir, baseCwd);
    assertNoSymlinkPath(path.join(outDir, 'ledger.json'), baseCwd);
  } catch (err) {
    return {
      output: 'symlink refused',
      structured: emptyBaselineFailure(
        `refusing symlinked artifact or .scratch path: ${err?.message ?? String(err)}`,
      ),
    };
  }

  const outRel = isWithinCanonicalRoot(outDir, gitRoot) && outDir !== gitRoot
    ? toPosix(path.relative(gitRoot, outDir))
    : '';

  // Step 6: Prior ledger
  let priorLedgerJson = '';
  const ledgerFile = path.join(outDir, 'ledger.json');
  if (fs.existsSync(ledgerFile)) {
    priorLedgerJson = fs.readFileSync(ledgerFile, 'utf8');
  }

  // Step 7: Trusted metrics collector + Python runner
  const metricsScript = resolveTrustedMetricsScript(ctx.mitosisRoot, spec.pluginRootHint);
  const pythonRunner = detectPythonRunner();

  // Step 8: default_scope
  const scopeBase = canonPluginDir || canonTargetDir;
  let defaultScope;
  if (!isWithinCanonicalRoot(scopeBase, gitRoot) || scopeBase === gitRoot) {
    defaultScope = ['**'];
  } else {
    defaultScope = [`${toPosix(path.relative(gitRoot, scopeBase))}/**`];
  }

  // Step 9: Skill reviewer probe
  let reviewerAvailable = true;
  let reviewerProbe = '';
  if (spec.reviewerKind === 'skill' && spec.reviewerName) {
    const requested = String(spec.reviewerName).trim();
    const shortRequested = requested.replace(/^\/?mitosis:/, '');
    if (ctx.availableSkills instanceof Set) {
      reviewerAvailable =
        ctx.availableSkills.has(requested) || ctx.availableSkills.has(shortRequested);
      reviewerProbe = reviewerAvailable
        ? `verified installed skill "${requested}" in host skill registry`
        : `skill "${requested}" not found in host skill registry`;
    }
  }

  const structured = {
    ok: true,
    error: '',
    target_dir: canonTargetDir,
    plugin_dir: canonPluginDir,
    plugin_version: pluginVersion,
    marketplace_file: marketplaceFile,
    package_file: packageFile,
    git_root: gitRoot,
    git_initialized: gitInitialized,
    head_sha: headSha,
    untracked,
    untracked_digests: untrackedDigests,
    out_dir: outDir,
    out_rel: outRel,
    prior_ledger_json: priorLedgerJson,
    metrics_script: metricsScript,
    python_runner: pythonRunner,
    default_scope: defaultScope,
    reviewer_available: reviewerAvailable,
    reviewer_probe: reviewerProbe,
  };
  return { output: JSON.stringify(structured), structured };
}

async function handleImproveExit(spec, ctx) {
  const baseCwd = ctx.cwd || process.cwd();
  const allowedRoots = [spec.gitRoot, spec.outDir];
  const ledgerTarget = assertConfinedWriteTarget(spec.ledgerPath, allowedRoots, baseCwd);
  const statusTarget = assertConfinedWriteTarget(spec.statusPath, allowedRoots, baseCwd);

  if (spec.metricsScript) {
    const verifiedMetrics = assertTrustedMitosisScript(
      spec.metricsScript,
      ['skills/code-improver/scripts/collect_metrics.py', 'scripts/collect_metrics.py'],
      ctx.mitosisRoot,
      spec.pluginRootHint,
    );
    writeAtomic(ledgerTarget, String(spec.ledgerJson ?? ''));
    writeAtomic(statusTarget, String(spec.statusMd ?? ''));
    const extraArgs = Array.isArray(spec.metricsArgs) ? spec.metricsArgs.map(String) : [];
    const useUv = spec.pythonRunner === 'uv run --no-project';
    const cmd = useUv ? 'uv' : 'python3';
    const argv = useUv
      ? ['run', '--no-project', verifiedMetrics, ...extraArgs]
      : ['-IB', verifiedMetrics, ...extraArgs];
    const mRes = await execFileAsync(cmd, argv, { cwd: baseCwd, signal: ctx.signal });
    return {
      output: mRes.ok
        ? 'persisted ledger, status.md, and collected metrics.json'
        : `persisted ledger and status.md (metrics exited ${mRes.code}: ${mRes.stderr.trim()})`,
    };
  }

  writeAtomic(ledgerTarget, String(spec.ledgerJson ?? ''));
  writeAtomic(statusTarget, String(spec.statusMd ?? ''));
  return { output: 'persisted ledger and status.md' };
}

async function handlePatchRunRunner(spec, ctx) {
  const baseCwd = ctx.cwd || process.cwd();
  const verifiedRunner = assertTrustedMitosisScript(
    spec.runnerScript,
    [
      'skills/patch-validation/scripts/post_patch_validation.py',
      'scripts/post_patch_validation.py',
    ],
    ctx.mitosisRoot,
    spec.pluginRootHint,
  );
  const planPath = assertNoSymlinkPath(spec.planPath, baseCwd);
  const outputDir = assertConfinedWriteTarget(spec.outputDir, [baseCwd], baseCwd);
  const allowEnv = (Array.isArray(spec.allowEnv) ? spec.allowEnv : [])
    .map(String)
    .filter((name) => ENV_NAME_RE.test(name));
  const envFlags = allowEnv.flatMap((name) => ['--allow-env', name]);

  const useUv = spec.runnerPy === 'uv run --no-project';
  const cmd = useUv ? 'uv' : 'python3';
  const argv = useUv
    ? ['run', '--no-project', verifiedRunner, 'run', '--plan', planPath, '--output', outputDir, ...envFlags]
    : ['-IB', verifiedRunner, 'run', '--plan', planPath, '--output', outputDir, ...envFlags];

  const runRes = await execFileAsync(cmd, argv, { cwd: baseCwd, signal: ctx.signal });
  const resultJsonPath = path.join(outputDir, 'result.json');
  const reportMdPath = path.join(outputDir, 'report.md');

  if (!fs.existsSync(resultJsonPath)) {
    const blocker =
      (runRes.stderr || runRes.stdout || runRes.error?.message || '').trim() ||
      `runner exited ${runRes.code} without producing result.json`;
    const structured = { hasResult: false, blocker };
    return { output: JSON.stringify(structured), structured };
  }

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(resultJsonPath, 'utf8'));
  } catch (err) {
    const structured = {
      hasResult: false,
      blocker: `failed to parse result.json: ${err?.message ?? String(err)}`,
    };
    return { output: JSON.stringify(structured), structured };
  }

  const evidenceLevel = parsed?.inputs?.evidence_level;
  if (!parsed?.assessment || !['source', 'build', 'runtime'].includes(evidenceLevel)) {
    const structured = {
      hasResult: false,
      blocker: 'result.json is missing assessment or valid inputs.evidence_level',
    };
    return { output: JSON.stringify(structured), structured };
  }

  const structured = {
    hasResult: true,
    resultPath: toPosix(path.relative(baseCwd, resultJsonPath)) || resultJsonPath,
    reportPath: toPosix(path.relative(baseCwd, reportMdPath)) || reportMdPath,
    assessment: parsed.assessment,
    evidenceLevel,
  };
  return { output: JSON.stringify(structured), structured };
}

async function executeMechanicalOp(spec, ctx = {}) {
  if (!spec || typeof spec !== 'object') {
    throw new Error('MechanicalOp spec must be an object');
  }
  switch (spec.op) {
    case 'write_ledger':
      return handleWriteLedger(spec, ctx);
    case 'git_scope_report':
      return handleGitScopeReport(spec, ctx);
    case 'improve_baseline':
      return handleImproveBaseline(spec, ctx);
    case 'improve_exit':
      return handleImproveExit(spec, ctx);
    case 'patch_run_runner':
      return handlePatchRunRunner(spec, ctx);
    case 'repowiki_preflight':
      return handleRepowikiPreflight(spec, ctx);
    case 'repowiki_finalize':
      return handleRepowikiFinalize(spec, ctx);
    default:
      throw new Error(`Unsupported MechanicalOp: ${String(spec.op)}`);
  }
}

module.exports = {
  MECHANICAL_HEADER_PREFIX,
  MECHANICAL_HEADER_SUFFIX,
  ALLOWED_OPS,
  withMechanicalOp,
  parseMechanicalOpHeader,
  assertNoSymlinkPath,
  assertConfinedWriteTarget,
  executeMechanicalOp,
};
