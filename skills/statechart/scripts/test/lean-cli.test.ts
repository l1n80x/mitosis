import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { extractFacts } from "../lean/run.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const corpus = path.join(here, "lean-corpus");
const entryTs = path.join(here, "../statechart.ts");
const launcher = path.join(here, "../statechart");
const read = (file: string) => fs.readFileSync(file, "utf8");

function runCli(input: {
  args: string[];
  env?: NodeJS.ProcessEnv;
  command?: string[];
  cwd?: string;
}): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const [file, ...prefix] = input.command ?? [process.execPath, entryTs];
  return new Promise((resolve, reject) => {
    const child = spawn(file, [...prefix, ...input.args], {
      stdio: ["ignore", "pipe", "pipe"],
      cwd: input.cwd,
      env: { ...process.env, ...input.env },
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (c: Buffer) => out.push(c));
    child.stderr.on("data", (c: Buffer) => err.push(c));
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({
        status: code,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });
}

test.describe("lean and TLA+ CLI subprocess suite", { concurrency: 6 }, () => {
for (const name of fs.readdirSync(corpus).sort()) {
  const dir = path.join(corpus, name);
  if (!fs.statSync(dir).isDirectory()) continue;

  test(`lean corpus replay: ${name} matches golden report, charts, and exit code`, async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "statechart-lean-cli-"));
    try {
      const out = path.join(tmp, "out");
      const r = await runCli({
        args: [path.join(dir, `${name}.lean`), "main", "--out", out],
        env: { STATECHART_LEAN_REPLAY: dir },
      });
      const expectedExit = Number(read(path.join(dir, "expected.exit")).trim());
      assert.equal(r.stderr, "");
      assert.equal(r.status, expectedExit);
      assert.equal(read(path.join(out, "report.md")), read(path.join(dir, "report.md")));
      assert.equal(read(path.join(out, "lemmas.mmd")), read(path.join(dir, "lemmas.mmd")));
      assert.equal(read(path.join(out, "facts.json")), read(path.join(dir, "facts.json")));
      const expectedProof = path.join(dir, "proof.mmd");
      if (fs.existsSync(expectedProof)) {
        const proofText = read(path.join(out, "proof.mmd"));
        assert.equal(proofText, read(expectedProof));
        if (expectedExit === 1) {
          assert.match(
            proofText,
            /^ {2}class b\d+ (?:sorry|error|open|restsOn)$/m,
            `${name}: exit 1 proof.mmd must carry at least one marked block`,
          );
        }
      } else {
        assert.equal(fs.existsSync(path.join(out, "proof.mmd")), false);
      }
      assert.ok(r.stdout.includes(`Wrote ${out}`));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}

test("POSIX launcher dispatches .lean files and writes default <short-name>-proof folder", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "statechart-lean-launcher-"));
  try {
    const leanPath = path.join(tmp, "Clean.lean");
    fs.writeFileSync(leanPath, "");
    const r = await runCli({
      command: [launcher],
      args: [leanPath, "Clean.main"],
      env: { STATECHART_LEAN_REPLAY: path.join(corpus, "Clean") },
    });
    assert.equal(r.stderr, "");
    assert.equal(r.status, 0);
    const defaultOut = path.join(tmp, "main-proof");
    assert.deepEqual(fs.readdirSync(defaultOut).sort(), [
      "facts.json",
      "lemmas.mmd",
      "proof.mmd",
      "report.md",
    ]);

    const mismatch = await runCli({
      args: [path.join(tmp, "Other.lean"), "wrong_thm", "--out", path.join(tmp, "bad-replay")],
      env: { STATECHART_LEAN_REPLAY: path.join(corpus, "Clean") },
    });
    assert.equal(mismatch.status, 2);
    assert.match(mismatch.stderr, /do not match requested/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("lean CLI rejects bad arguments, TLA-only flags, and unsupported lean-toolchain pins with exit 2", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "statechart-lean-err-"));
  try {
    const leanPath = path.join(tmp, "Bad.lean");
    fs.writeFileSync(leanPath, "theorem t : True := trivial\n");

    const noThm = await runCli({ args: [leanPath] });
    assert.equal(noThm.status, 2);
    assert.match(noThm.stderr, /Give FILE\.lean and THEOREM\.[\s\S]*Usage:/);

    const extraArg = await runCli({ args: [leanPath, "a", "b"] });
    assert.equal(extraArg.status, 2);
    assert.match(extraArg.stderr, /Give FILE\.lean and THEOREM\./);

    const withConfig = await runCli({ args: [leanPath, "t", "--config", "x.cfg"] });
    assert.equal(withConfig.status, 2);
    assert.match(withConfig.stderr, /--config applies only to TLA\+ specs\./);

    const missingView = await runCli({ args: [leanPath, "t", "--view", path.join(tmp, "missing.mjs")] });
    assert.equal(missingView.status, 2);
    assert.match(missingView.stderr, /Cannot find the view file/);

    const tlaWithTactics = await runCli({ args: [path.join(tmp, "Spec.tla"), "--tactics"] });
    assert.equal(tlaWithTactics.status, 2);
    assert.match(tlaWithTactics.stderr, /--tactics applies only to Lean files\./);

    const missing = await runCli({ args: [path.join(tmp, "Nope.lean"), "t"] });
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /Cannot find Lean file/);

    fs.writeFileSync(path.join(tmp, "lean-toolchain"), "leanprover/lean4:v4.32.2\n");
    const badPin = await runCli({ args: [leanPath, "t", "--out", path.join(tmp, "out")] });
    assert.equal(badPin.status, 2);
    assert.match(badPin.stderr, /Unsupported Lean toolchain v4\.32\.2/);
    assert.equal(fs.existsSync(path.join(tmp, "out")), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("lean CLI enforces --out safety for non-empty dir, existing file, broken link, and empty dir", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "statechart-lean-out-"));
  try {
    const leanPath = path.join(tmp, "Clean.lean");
    fs.writeFileSync(leanPath, "");
    const replay = { STATECHART_LEAN_REPLAY: path.join(corpus, "Clean") };

    const nonEmpty = path.join(tmp, "nonempty");
    fs.mkdirSync(nonEmpty);
    fs.writeFileSync(path.join(nonEmpty, "keep.txt"), "safe");
    const rNonEmpty = await runCli({ args: [leanPath, "main", "--out", nonEmpty], env: replay });
    assert.equal(rNonEmpty.status, 2);
    assert.match(rNonEmpty.stderr, /is not empty\. It has keep\.txt\./);
    assert.equal(read(path.join(nonEmpty, "keep.txt")), "safe");

    const fileOut = path.join(tmp, "fileout");
    fs.writeFileSync(fileOut, "keep");
    const rFile = await runCli({ args: [leanPath, "main", "--out", fileOut], env: replay });
    assert.equal(rFile.status, 2);
    assert.match(rFile.stderr, /cannot be the output folder/);

    const brokenLink = path.join(tmp, "broken");
    fs.symlinkSync(path.join(tmp, "missing-target"), brokenLink);
    const rLink = await runCli({ args: [leanPath, "main", "--out", brokenLink], env: replay });
    assert.equal(rLink.status, 2);
    assert.match(rLink.stderr, /broken link/);

    const emptyDir = path.join(tmp, "empty");
    fs.mkdirSync(emptyDir);
    const rEmpty = await runCli({ args: [leanPath, "main", "--out", emptyDir], env: replay });
    assert.equal(rEmpty.status, 0);
    assert.ok(fs.existsSync(path.join(emptyDir, "lemmas.mmd")));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

for (const [sig, expectedCode] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
] as const) {
  test(`lean CLI cleans up child group and writes nothing on ${sig} (exit ${expectedCode})`, async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "statechart-lean-sig-"));
    try {
      const leanPath = path.join(tmp, "Slow.lean");
      fs.writeFileSync(leanPath, "theorem t : True := trivial\n");
      const marker = path.join(tmp, "started.pid");
      const fakeExtractor = path.join(tmp, "slow-extract.mjs");
      fs.writeFileSync(
        fakeExtractor,
        `import fs from "node:fs";\nfs.writeFileSync(${JSON.stringify(marker)}, String(process.pid));\nsetInterval(() => {}, 1000);\n`,
      );
      const out = path.join(tmp, "out");
      const child = spawn(process.execPath, [entryTs, leanPath, "t", "--out", out], {
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, STATECHART_LEAN_EXTRACT_CMD: fakeExtractor },
      });

      const stderrChunks: string[] = [];
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => stderrChunks.push(chunk));

      for (let i = 0; i < 100 && !fs.existsSync(marker); i++) await sleep(50);
      assert.ok(fs.existsSync(marker), "extractor did not start in time");
      const childPid = Number(read(marker).trim());

      child.kill(sig);
      const [code] = await once(child, "exit");
      assert.equal(code, expectedCode);
      assert.match(stderrChunks.join(""), new RegExp(`${sig} stopped the check`));
      assert.equal(fs.existsSync(out), false);
      const leftovers = fs.readdirSync(tmp).filter((f) => f.includes(".statechart-"));
      assert.deepEqual(leftovers, []);

      let alive = true;
      try {
        process.kill(childPid, 0);
      } catch {
        alive = false;
      }
      assert.equal(alive, false, "extractor process survived signal cleanup");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}

test("LEAN_SYSROOT rejects mismatched Lean versions before running Extract.lean", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "statechart-lean-sysroot-"));
  try {
    const binDir = path.join(tmp, "fake-sysroot", "bin");
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(
      path.join(binDir, "lean"),
      "#!/bin/sh\necho 'Lean (version 4.32.2, x86_64-unknown-linux-gnu, Release)'\n",
      { mode: 0o755 },
    );
    fs.writeFileSync(path.join(binDir, "lake"), "#!/bin/sh\necho 'Lake version 5.0.0'\n", {
      mode: 0o755,
    });
    const leanFile = path.join(tmp, "T.lean");
    fs.writeFileSync(leanFile, "theorem t : True := trivial\n");
    const r = await runCli({
      args: [leanFile, "t", "--out", path.join(tmp, "out")],
      env: { LEAN_SYSROOT: path.join(tmp, "fake-sysroot") },
    });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /is Lean v4\.32\.2, but statechart requires v4\.34\.1/);
    assert.equal(fs.existsSync(path.join(tmp, "out")), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("lean CLI supports --tactics and --view and exits 2 when a view tries to hide sorry", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "statechart-lean-view-cli-"));
  try {
    const cleanLean = path.join(corpus, "Clean", "Clean.lean");
    const tacticsOut = path.join(tmp, "tactics");
    const rTactics = await runCli({
      args: [cleanLean, "main", "--tactics", "--out", tacticsOut],
      env: { STATECHART_LEAN_REPLAY: path.join(corpus, "Clean") },
    });
    assert.equal(rTactics.stderr, "");
    assert.equal(rTactics.status, 0);
    assert.match(read(path.join(tacticsOut, "proof.mmd")), /induction n with/);

    const viewFile = path.join(tmp, "view.mjs");
    fs.writeFileSync(
      viewFile,
      [
        'export const title = { lemmas: "Doubling is always even", proof: "Proof by induction" };',
        'export const lemma = (info) => (info.shortName === "double_zero" ? null : { label: `Plain ${info.shortName}`, group: "Core facts" });',
        'export const branch = (info) => (info.isRoot ? "Every double is even" : { label: `Branch ${info.caseTag ?? info.id}` });',
        'export const caseLabel = (tag) => (tag === "zero" ? "Start at zero" : undefined);',
      ].join("\n"),
    );
    const viewOut = path.join(tmp, "viewed");
    const rView = await runCli({
      args: [cleanLean, "main", "--view", viewFile, "--out", viewOut],
      env: { STATECHART_LEAN_REPLAY: path.join(corpus, "Clean") },
    });
    assert.equal(rView.stderr, "");
    assert.equal(rView.status, 0);
    const lemmasMmd = read(path.join(viewOut, "lemmas.mmd"));
    const proofMmd = read(path.join(viewOut, "proof.mmd"));
    assert.match(lemmasMmd, /title: "Doubling is always even"/);
    assert.match(lemmasMmd, /Core facts/);
    assert.match(lemmasMmd, /Plain main/);
    assert.doesNotMatch(lemmasMmd, /double_zero/);
    assert.match(proofMmd, /title: "Proof by induction"/);
    assert.match(proofMmd, /Every double is even/);
    assert.match(proofMmd, /Start at zero/);

    const badView = path.join(tmp, "bad-view.mjs");
    fs.writeFileSync(
      badView,
      'export const lemma = (info) => (info.shortName === "bad_helper" ? null : undefined);\n',
    );
    const badOut = path.join(tmp, "bad-out");
    const rBad = await runCli({
      args: [
        path.join(corpus, "WithSorry", "WithSorry.lean"),
        "main",
        "--view",
        badView,
        "--out",
        badOut,
      ],
      env: { STATECHART_LEAN_REPLAY: path.join(corpus, "WithSorry") },
    });
    assert.equal(rBad.status, 2);
    assert.match(rBad.stderr, /tried to hide .*bad_helper.*unproven gap \(sorry\)/);
    assert.equal(fs.existsSync(badOut), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("TLA+ CLI rejects non-.tla extension, missing .tla spec, and missing --view before spawning worker", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "statechart-tla-guard-"));
  try {
    const cfgOnly = path.join(tmp, "Spec.cfg");
    fs.writeFileSync(cfgOnly, "SPECIFICATION Spec\n");
    const nonTla = await runCli({ args: [cfgOnly] });
    assert.equal(nonTla.status, 2);
    assert.match(nonTla.stderr, /Give SPEC\.tla ending in \.tla[\s\S]*Usage:/);
    assert.equal(fs.existsSync(cfgOnly), true);
    assert.equal(read(cfgOnly), "SPECIFICATION Spec\n");

    const missingSpec = path.join(tmp, "Missing.tla");
    const orphanCfg = path.join(tmp, "Missing.cfg");
    fs.writeFileSync(orphanCfg, "SPECIFICATION Spec\n");
    const noSpec = await runCli({ args: [missingSpec, "--out", path.join(tmp, "out")] });
    assert.equal(noSpec.status, 2);
    assert.match(noSpec.stderr, /Cannot find TLA\+ spec/);

    const realSpec = path.join(tmp, "Present.tla");
    fs.writeFileSync(realSpec, "---- MODULE Present ----\n====\n");
    fs.writeFileSync(path.join(tmp, "Present.cfg"), "SPECIFICATION Spec\n");
    const noView = await runCli({
      args: [realSpec, "--view", path.join(tmp, "absent-view.mjs"), "--out", path.join(tmp, "out2")],
    });
    assert.equal(noView.status, 2);
    assert.match(noView.stderr, /Cannot find the view file/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("relative TLA2TOOLS, JAVA, and LEAN_SYSROOT paths resolve from caller cwd across worker temp dirs", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "statechart-rel-env-"));
  try {
    const callerCwd = path.join(tmp, "caller");
    fs.mkdirSync(callerCwd);
    const relJar = path.join(callerCwd, "rel-tla2tools.jar");
    fs.writeFileSync(relJar, "fake-jar");
    const realJavaStub = path.join(here, "java.ts");
    const wrapperJava = path.join(callerCwd, "rel-java.mjs");
    fs.writeFileSync(
      wrapperJava,
      [
        "#!/usr/bin/env node",
        'import fs from "node:fs";',
        'import { spawnSync } from "node:child_process";',
        "const args = process.argv.slice(2);",
        'const cpIdx = args.indexOf("-cp");',
        'if (cpIdx === -1 || !fs.existsSync(args[cpIdx + 1])) {',
        '  console.error("missing resolved jar: " + args[cpIdx + 1]);',
        "  process.exit(99);",
        "}",
        `const r = spawnSync(process.execPath, [${JSON.stringify(realJavaStub)}, ...args], { stdio: "inherit" });`,
        "process.exit(r.status ?? 1);",
      ].join("\n"),
      { mode: 0o755 },
    );
    const loginDir = path.join(here, "corpus", "Login");
    const tlaOut = path.join(tmp, "tla-out");
    const rTla = await runCli({
      cwd: callerCwd,
      args: [path.join(loginDir, "Login.tla"), "--view", path.join(loginDir, "view.mjs"), "--out", tlaOut],
      env: {
        TLA2TOOLS: "./rel-tla2tools.jar",
        JAVA: "./rel-java.mjs",
        STATECHART_REPLAY: loginDir,
      },
    });
    assert.equal(rTla.stderr, "");
    assert.equal(rTla.status, 0);

    const sysrootDir = path.join(callerCwd, "fake-sysroot", "bin");
    fs.mkdirSync(sysrootDir, { recursive: true });
    const factsLineFile = path.join(tmp, "clean-facts.ndjson");
    fs.writeFileSync(
      factsLineFile,
      `${JSON.stringify(JSON.parse(fs.readFileSync(path.join(corpus, "Clean", "facts.json"), "utf8")))}\n`,
    );
    fs.writeFileSync(
      path.join(sysrootDir, "lean"),
      [
        "#!/bin/sh",
        'if [ "$1" = "--version" ]; then',
        '  echo "Lean (version 4.34.1, commit abcdef, Release)"',
        "  exit 0",
        "fi",
        `cp ${JSON.stringify(factsLineFile)} "$4"`,
      ].join("\n"),
      { mode: 0o755 },
    );
    fs.writeFileSync(path.join(sysrootDir, "lake"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const pkgDir = path.join(tmp, "separate-pkg");
    fs.mkdirSync(pkgDir);
    const leanFile = path.join(pkgDir, "Clean.lean");
    fs.writeFileSync(leanFile, "theorem main : True := trivial\n");
    const leanOut = path.join(tmp, "lean-out");
    const rLean = await runCli({
      cwd: callerCwd,
      args: [leanFile, "main", "--out", leanOut],
      env: { LEAN_SYSROOT: "./fake-sysroot" },
    });
    assert.equal(rLean.stderr, "");
    assert.equal(rLean.status, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("--no-vacuous passes on live TLA+ checks and exits 2 on initial-only PROPERTY, zero rules, or zero states", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "statechart-vacuous-"));
  try {
    const leanFile = path.join(tmp, "Clean.lean");
    fs.writeFileSync(leanFile, "theorem main : True := trivial\n");
    const onLean = await runCli({ args: [leanFile, "main", "--no-vacuous"] });
    assert.equal(onLean.status, 2);
    assert.match(onLean.stderr, /--no-vacuous applies only to TLA\+ specs\./);

    const tlaCorpus = path.join(here, "corpus");
    const javaStub = path.join(here, "java.ts");
    const loginDir = path.join(tlaCorpus, "Login");
    const okOut = path.join(tmp, "ok-out");
    const rOk = await runCli({
      args: [path.join(loginDir, "Login.tla"), "--no-vacuous", "--out", okOut],
      env: { JAVA: javaStub, TLA2TOOLS: "tla2tools.jar", STATECHART_REPLAY: loginDir },
    });
    assert.equal(rOk.stderr, "");
    assert.equal(rOk.status, 0);

    const counterDir = path.join(tlaCorpus, "Counter");
    const initOnlyOut = path.join(tmp, "init-only-out");
    const rInitOnly = await runCli({
      args: [path.join(counterDir, "Counter.tla"), "--no-vacuous", "--out", initOnlyOut],
      env: { JAVA: javaStub, TLA2TOOLS: "tla2tools.jar", STATECHART_REPLAY: counterDir },
    });
    assert.equal(rInitOnly.status, 2);
    assert.match(rInitOnly.stderr, /Vacuous[\s\S]*Low[\s\S]*initial states only/);
    assert.equal(fs.existsSync(initOnlyOut), false);

    const zeroRulesDir = path.join(tmp, "ZeroRules");
    fs.cpSync(loginDir, zeroRulesDir, { recursive: true });
    fs.writeFileSync(path.join(zeroRulesDir, "Login.cfg"), "SPECIFICATION Spec\nCHECK_DEADLOCK FALSE\n");
    const zeroRulesOut = path.join(tmp, "zero-rules-out");
    const rZeroRules = await runCli({
      args: [path.join(zeroRulesDir, "Login.tla"), "--no-vacuous", "--out", zeroRulesOut],
      env: { JAVA: javaStub, TLA2TOOLS: "tla2tools.jar", STATECHART_REPLAY: zeroRulesDir },
    });
    assert.equal(rZeroRules.status, 2);
    assert.match(rZeroRules.stderr, /Vacuous[\s\S]*0 rules/);
    assert.equal(fs.existsSync(zeroRulesOut), false);

    const zeroStatesDir = path.join(tmp, "ZeroStates");
    fs.cpSync(loginDir, zeroStatesDir, { recursive: true });
    for (const outName of ["ChartRun.out", "verdict-1.out"]) {
      const outPath = path.join(zeroStatesDir, outName);
      fs.writeFileSync(
        outPath,
        read(outPath)
          .replace(/1 distinct state generated/g, "0 distinct states generated")
          .replace(/19 states generated[^\n]*9 distinct states found[^\n]*/g, "0 states generated, 0 distinct states found, 0 states left on queue."),
      );
    }
    fs.writeFileSync(path.join(zeroStatesDir, "graph.dot"), "strict digraph DiskGraph {\n}\n");
    const zeroStatesOut = path.join(tmp, "zero-states-out");
    const rZeroStates = await runCli({
      args: [path.join(zeroStatesDir, "Login.tla"), "--no-vacuous", "--out", zeroStatesOut],
      env: { JAVA: javaStub, TLA2TOOLS: "tla2tools.jar", STATECHART_REPLAY: zeroStatesDir },
    });
    assert.equal(rZeroStates.status, 2);
    assert.match(rZeroStates.stderr, /Vacuous[\s\S]*0 distinct states/);
    assert.equal(fs.existsSync(zeroStatesOut), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

});

test("extractFacts AbortSignal kills spawned child process", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "statechart-lean-abort-"));
  const prevCmd = process.env.STATECHART_LEAN_EXTRACT_CMD;
  const prevReplay = process.env.STATECHART_LEAN_REPLAY;
  try {
    const leanPath = path.join(tmp, "Slow.lean");
    fs.writeFileSync(leanPath, "theorem t : True := trivial\n");
    const marker = path.join(tmp, "pid");
    const fakeExtractor = path.join(tmp, "slow.mjs");
    fs.writeFileSync(
      fakeExtractor,
      `import fs from "node:fs";\nfs.writeFileSync(${JSON.stringify(marker)}, String(process.pid));\nsetInterval(() => {}, 1000);\n`,
    );
    process.env.STATECHART_LEAN_EXTRACT_CMD = fakeExtractor;
    delete process.env.STATECHART_LEAN_REPLAY;

    const ac = new AbortController();
    const pending = extractFacts({ file: leanPath, theorem: "t", signal: ac.signal });
    for (let i = 0; i < 100 && !fs.existsSync(marker); i++) await sleep(50);
    assert.ok(fs.existsSync(marker), "child did not start");
    const pid = Number(read(marker).trim());
    ac.abort();
    await assert.rejects(pending);

    let alive = true;
    try {
      process.kill(pid, 0);
    } catch {
      alive = false;
    }
    assert.equal(alive, false, "aborted child survived");
  } finally {
    if (prevCmd === undefined) delete process.env.STATECHART_LEAN_EXTRACT_CMD;
    else process.env.STATECHART_LEAN_EXTRACT_CMD = prevCmd;
    if (prevReplay === undefined) delete process.env.STATECHART_LEAN_REPLAY;
    else process.env.STATECHART_LEAN_REPLAY = prevReplay;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
