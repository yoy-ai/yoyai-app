/**
 * pin-changed-runner-routing.test.js — [hook-route-1218 2026-12-18, port of window #1257] the pre-commit pin guard must
 * hand every selected pin test to the runner that can EXECUTE it.
 *
 * WHY (measured on the Windows lineage, origin/main 5f5415095, which carried this tree's hook code verbatim):
 * scripts/guards/pin-changed.js selected a staged file's pin tests and ran them all with `npx vitest run <files>`.
 * But src/tests/unit holds files the vitest glob excludes on purpose - node:test-only files (the marker scan in
 * vitest.node-test-excludes.js) and the older script-style files (literal entries in vitest.config.js) - and
 * vitest does not run those. Two failures followed from that one line:
 *   - every selected guard on the other runner: "No test files found, exiting with code 1" -> "⛔ BLOCKED … the
 *     pin does not match" with nothing wrong, so every author escaped with --no-verify.
 *   - a mixed selection: vitest ran its own files and silently DROPPED the rest (7 selected, 5 ran).
 *
 * On this tree the other runner is node itself (`node --test <file>` / `node <file>`): there is no
 * scripts/run-node-tests.js and no red ledger here, so unlike the Windows test this one drives the REAL node
 * runner, not a JSON report.
 *
 * NOTE: this header names no pinned SOURCE file on purpose. The guard selects a test by "mentions the staged
 * file + carries a pin idiom", and this file carries the idiom ("sha256") in its fixture comments - a bare
 * mention of such a source would make this suite run on every commit that stages it.
 *
 * WHAT IS PINNED:
 *   - the routing logic (pure): the config's exclude list plus the detector decide; and the real tree classifies
 *     exactly the way vitest.config.js does.
 *   - the verdict logic (pure): only exit 0 lets the hook through. Red is red; killed at the limit or never
 *     started is UNVERIFIED.
 *   - the real guard end to end, in a throwaway git repo: green node:test-only and script-style pins pass while
 *     vitest is handed nothing it cannot run; a red one blocks and names the runner; an unreadable classifier
 *     blocks instead of passing silently; the GIT_* scrub reaches the node leg; the documented bypass and the
 *     "nothing selected" path keep their old exit codes.
 *
 * HOW IT STAYS HERMETIC: a PATH shim answers for `npx` and records its arguments, so no vitest is ever started
 * from the fixture repo (it has no node_modules) and the test can assert exactly what vitest WAS asked to run.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const GUARD = path.join(REPO, "scripts", "guards", "pin-changed.js");
const DETECTOR = path.join(REPO, "vitest.node-test-excludes.js");
const CONFIG = path.join(REPO, "vitest.config.js");
const REAL_UNIT_DIR = path.join(REPO, "src", "tests", "unit");
const SELF = "src/tests/unit/pin-changed-runner-routing.test.js";
const { VITEST, NODE, globToRegExp, loadRunnerContext, partitionByRunner, nodeRunnerArgs, judgeNodeRunnerRun } =
  require(GUARD);

const toPosix = (p) => String(p).split(path.sep).join("/");

/**
 * Fixture-owned, with the same data contract as the real vitest.config.js: `default.test.exclude` = the literal
 * file entries + the marker scan. The real one wraps the object in defineConfig() from "vitest/config", which a
 * throwaway repo (no node_modules) cannot resolve - the hook reads the resolved array, not the wrapper.
 */
const fixtureConfig = (scriptStyle) =>
  [
    'import { nodeTestExcludes } from "./vitest.node-test-excludes.js";',
    `const SCRIPT_STYLE = ${JSON.stringify(scriptStyle.map((f) => `**/src/tests/unit/${f}`))};`,
    'export default { test: { exclude: ["**/node_modules/**", "**/dist/**", ...SCRIPT_STYLE, ...nodeTestExcludes()] } };',
    "",
  ].join("\n");

describe("pin-changed: routing logic (pure)", () => {
  let tmp;

  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pin-changed-route-"));
    const unit = path.join(tmp, "src", "tests", "unit");
    fs.mkdirSync(unit, { recursive: true });
    fs.copyFileSync(DETECTOR, path.join(tmp, "vitest.node-test-excludes.js"));
    fs.writeFileSync(path.join(tmp, "vitest.config.js"), fixtureConfig(["ccc-script.test.js"]), "utf8");
    const w = (name, body) => fs.writeFileSync(path.join(unit, name), body, "utf8");
    w("aaa-vitest.test.js", 'import { test } from "vitest";\ntest("v", () => {});\n');
    w("bbb-nodetest.test.js", 'const test = require("node:test");\ntest("n", () => {});\n');
    w("ccc-script.test.js", 'console.log("ccc: 1 passed, 0 failed");\nprocess.exit(0);\n');
    w(
      "ddd-dual.test.js",
      'const test = typeof globalThis.test === "function" ? globalThis.test : require("node:test");\ntest("d", () => {});\n',
    );
  });
  afterAll(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("routes by the SAME mechanism vitest.config.js uses: node:test-only + script-style -> node runner, rest -> vitest", async () => {
    const ctx = await loadRunnerContext(tmp);
    const files = ["aaa-vitest", "bbb-nodetest", "ccc-script", "ddd-dual"].map((n) => `src/tests/unit/${n}.test.js`);
    expect(partitionByRunner(files, ctx)).toEqual({
      [VITEST]: [
        "src/tests/unit/aaa-vitest.test.js",
        "src/tests/unit/ddd-dual.test.js", // dual-runner shim: vitest collects it
      ],
      [NODE]: ["src/tests/unit/bbb-nodetest.test.js", "src/tests/unit/ccc-script.test.js"],
    });
    // ...and the command follows the class: node --test for a node:test file, plain node for a script-style one
    expect(nodeRunnerArgs("src/tests/unit/bbb-nodetest.test.js", ctx)).toEqual([
      "--test",
      "src/tests/unit/bbb-nodetest.test.js",
    ]);
    expect(nodeRunnerArgs("src/tests/unit/ccc-script.test.js", ctx)).toEqual(["src/tests/unit/ccc-script.test.js"]);
    expect(nodeRunnerArgs("src/tests/unit/aaa-vitest.test.js", ctx)).toEqual(["src/tests/unit/aaa-vitest.test.js"]);
  });

  it("the REAL tree classifies the way vitest.config.js does - and no vitest file is misrouted", async () => {
    const real = await loadRunnerContext(REPO);
    const detector = await import(pathToFileURL(DETECTOR).href);
    const every = fs
      .readdirSync(REAL_UNIT_DIR)
      .filter((n) => n.endsWith(".test.js"))
      .map((n) => `src/tests/unit/${n}`);
    // Independently: the detector's own set, plus the literal file entries of the config text.
    const nodeTestOnly = every.filter((rel) => detector.isNodeTestOnly(path.join(REPO, rel)));
    const literals = [...fs.readFileSync(CONFIG, "utf8").matchAll(/"\*\*\/src\/tests\/unit\/([^"]+\.test\.js)"/g)].map(
      (m) => `src/tests/unit/${m[1]}`,
    );
    const scriptStyle = [...new Set(literals.filter((rel) => !nodeTestOnly.includes(rel)))];
    expect(nodeTestOnly.length).toBeGreaterThan(10);
    expect(scriptStyle.length).toBeGreaterThan(0);
    expect(every.length).toBeGreaterThan(nodeTestOnly.length);
    const groups = partitionByRunner(every, real);
    // exactly the detector's set + the literal file entries goes to the node runner; every other file (this one
    // included) stays with vitest. A file sent the wrong way is a false BLOCK on the next commit that pins it.
    expect([...groups[NODE]].sort()).toEqual([...new Set([...nodeTestOnly, ...scriptStyle])].sort());
    expect(groups[VITEST]).toContain(SELF);
    expect(groups[VITEST].length).toBe(every.length - groups[NODE].length);
    expect(nodeRunnerArgs(nodeTestOnly[0], real)).toEqual(["--test", nodeTestOnly[0]]);
    expect(nodeRunnerArgs(scriptStyle[0], real)).toEqual([scriptStyle[0]]);
    expect(nodeRunnerArgs(SELF, real)).toEqual([SELF]);
  });

  it("an unreadable classifier THROWS: the split is UNVERIFIED, never 'everything is vitest'", async () => {
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), "pin-changed-bare-"));
    try {
      await expect(loadRunnerContext(bare)).rejects.toThrow(/cannot load vitest\.config\.js.*UNVERIFIED/);
      // a config that no longer carries the exclude array is just as unverified
      fs.copyFileSync(DETECTOR, path.join(bare, "vitest.node-test-excludes.js"));
      fs.writeFileSync(path.join(bare, "vitest.config.js"), "export default { test: { include: [] } };\n", "utf8");
      await expect(loadRunnerContext(bare)).rejects.toThrow(/no longer exports test\.exclude\[\].*UNVERIFIED/);
    } finally {
      fs.rmSync(bare, { recursive: true, force: true });
    }
  });

  it("the glob reader matches the three shapes vitest.config.js writes, and nothing else", () => {
    const m = (glob, rel) => globToRegExp(glob).test(rel);
    expect(m("**/node_modules/**", "node_modules/a/b.js")).toBe(true);
    expect(m("**/node_modules/**", "src/a.js")).toBe(false);
    expect(m("**/dist/**", "dist/x.js")).toBe(true);
    expect(m("**/src/tests/unit/r203.test.js", "src/tests/unit/r203.test.js")).toBe(true);
    // a sibling or a nested namesake is NOT the named file
    expect(m("**/src/tests/unit/r203.test.js", "src/tests/unit/sub/r203.test.js")).toBe(false);
    expect(m("**/src/tests/unit/r203.test.js", "src/tests/unit/r203Xtest.js")).toBe(false);
  });

  it("only exit 0 is green; red stays red; killed at the limit and never-started are UNVERIFIED", () => {
    expect(judgeNodeRunnerRun({ status: 0, signal: null, error: undefined })).toMatchObject({ ok: true, red: false });
    expect(judgeNodeRunnerRun({ status: 1, signal: null, error: undefined })).toMatchObject({ ok: false, red: true });
    const killed = judgeNodeRunnerRun({ status: null, signal: "SIGTERM", error: undefined });
    expect(killed).toMatchObject({ ok: false, red: false, kind: "no-exit" });
    // the shape spawnSync reports when the 300 s limit kills the file
    const timedOut = judgeNodeRunnerRun({
      status: null,
      signal: "SIGTERM",
      error: Object.assign(new Error("spawnSync ETIMEDOUT"), { code: "ETIMEDOUT" }),
    });
    expect(timedOut).toMatchObject({ ok: false, red: false, kind: "no-exit" });
    expect(timedOut.detail).toMatch(/300000ms/);
    const notStarted = judgeNodeRunnerRun({
      status: null,
      signal: null,
      error: Object.assign(new Error("spawn x ENOENT"), { code: "ENOENT" }),
    });
    expect(notStarted).toMatchObject({ ok: false, red: false, kind: "not-run" });
  });
});

describe("pin-changed: the real guard in a throwaway git repo", () => {
  let repo;
  let shimDir;
  let marker;
  let npxLog;

  const GIT_CFG = [
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "-c",
    "commit.gpgsign=false",
    "-c",
    "core.hooksPath=no-hooks",
  ];
  const scrub = (env) => Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith("GIT_")));
  const GREEN = "// PIN_OK SCRIPT_OK\nmodule.exports = 1;\n";
  const AAA_PIN = "src/tests/unit/aaa-nodetest-pin.test.js";
  const BBB_PIN = "src/tests/unit/bbb-script-pin.test.js";
  const CCC_PIN = "src/tests/unit/ccc-vitest-pin.test.js";

  function git(cwd, args) {
    const r = spawnSync("git", [...GIT_CFG, ...args], {
      cwd,
      encoding: "utf8",
      timeout: 120000,
      env: scrub(process.env),
    });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed:\n${r.stderr}`);
    return r.stdout;
  }

  function write(file, body) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body, "utf8");
  }

  /** Fixture = a minimal git repo holding the REAL guard and the REAL detector, plus the fixture config. */
  function makeRepo(markerPath) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pin-changed-e2e-"));
    write(path.join(dir, "package.json"), '{"name":"pin-changed-fixture","version":"1.0.0"}\n');
    for (const [src, dest] of [
      [GUARD, "scripts/guards/pin-changed.js"],
      [DETECTOR, "vitest.node-test-excludes.js"],
    ]) {
      write(path.join(dir, dest), fs.readFileSync(src, "utf8"));
    }
    write(path.join(dir, "vitest.config.js"), fixtureConfig(["bbb-script-pin.test.js"]), "utf8");
    write(path.join(dir, "src", "x", "pinned.js"), GREEN);
    write(path.join(dir, "src", "x", "other.js"), "module.exports = 2;\n");
    write(
      path.join(dir, AAA_PIN),
      [
        'const test = require("node:test");',
        'const assert = require("node:assert");',
        'const fs = require("fs");',
        'const path = require("path");',
        "// sha256-class content pin on src/x/pinned.js (node:test-only: vitest cannot collect this file)",
        'test("pinned.js keeps PIN_OK", () => {',
        // what the node leg's environment looked like: the hook must not leak git's own GIT_* into it
        `  fs.writeFileSync(${JSON.stringify(markerPath)}, JSON.stringify({ git: Object.keys(process.env).filter((k) => k.startsWith("GIT_")) }));`,
        '  const src = fs.readFileSync(path.join(__dirname, "..", "..", "x", "pinned.js"), "utf8");',
        '  assert.ok(src.includes("PIN_OK"), "PIN_OK token gone");',
        "});",
        "",
      ].join("\n"),
    );
    write(
      path.join(dir, BBB_PIN),
      [
        "// Script-style pin (the r203/r204 class): sha256-class content pin on src/x/pinned.js. Run: node <file>",
        'const fs = require("fs");',
        'const path = require("path");',
        'const src = fs.readFileSync(path.join(__dirname, "..", "..", "x", "pinned.js"), "utf8");',
        'const ok = src.includes("SCRIPT_OK");',
        "console.log('bbb: ' + (ok ? 1 : 0) + ' passed, ' + (ok ? 0 : 1) + ' failed');",
        "process.exit(ok ? 0 : 1);",
        "",
      ].join("\n"),
    );
    write(
      path.join(dir, CCC_PIN),
      [
        'import { test } from "vitest";',
        "// sha256-class content pin on src/x/pinned.js",
        'test("ccc", () => {});',
        "",
      ].join("\n"),
    );
    write(
      path.join(dir, "src/tests/unit/ddd-plain.test.js"),
      ['import { test } from "vitest";', 'test("mentions no staged file", () => {});', ""].join("\n"),
    );
    git(dir, ["init", "-q", "."]);
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-qm", "fixture"]);
    return dir;
  }

  /** `npx` shim: records its arguments and exits 0, so the fixture repo never starts a real vitest. */
  function makeNpxShim() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pin-changed-npx-"));
    if (process.platform === "win32") {
      // redirection first: `echo %*>>file` would eat a trailing digit as a handle number
      fs.writeFileSync(
        path.join(dir, "npx.cmd"),
        '@echo off\r\n>>"%PIN_CHANGED_TEST_NPX_LOG%" echo %*\r\nexit /b 0\r\n',
        "utf8",
      );
    } else {
      fs.writeFileSync(
        path.join(dir, "npx"),
        '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$PIN_CHANGED_TEST_NPX_LOG"\nexit 0\n',
        { encoding: "utf8", mode: 0o755 },
      );
    }
    return dir;
  }

  /** Replace the staged set: { repo-relative file: new working-tree content }. */
  function stage(files) {
    git(repo, ["reset", "-q", "HEAD"]);
    for (const [rel, body] of Object.entries(files)) write(path.join(repo, rel), body);
    git(repo, ["add", "-A"]);
  }

  function runGuard(extraEnv = {}) {
    fs.rmSync(npxLog, { force: true });
    const env = { ...scrub(process.env), ...extraEnv, PIN_CHANGED_TEST_NPX_LOG: npxLog };
    // One PATH key only (Windows spells it `Path`; a second `PATH` would race it in the env block).
    const pathKey = Object.keys(env).find((k) => k.toLowerCase() === "path") || "PATH";
    env[pathKey] = `${shimDir}${path.delimiter}${env[pathKey] || ""}`;
    const r = spawnSync(process.execPath, ["scripts/guards/pin-changed.js"], {
      cwd: repo,
      encoding: "utf8",
      timeout: 120000,
      env,
    });
    const vitestCalls = fs.existsSync(npxLog)
      ? fs
          .readFileSync(npxLog, "utf8")
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
      : [];
    return { status: r.status, out: `${r.stdout || ""}${r.stderr || ""}`, vitestCalls };
  }

  beforeAll(() => {
    const tag = `pin-changed-${process.pid}-${Date.now().toString(36)}`;
    repo = makeRepo(path.join(os.tmpdir(), `${tag}-aaa-ran.json`));
    shimDir = makeNpxShim();
    marker = path.join(os.tmpdir(), `${tag}-aaa-ran.json`);
    npxLog = path.join(os.tmpdir(), `${tag}-npx.log`);
  });
  afterAll(() => {
    for (const dir of [repo, shimDir]) {
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
    for (const file of [marker, npxLog]) {
      if (file) fs.rmSync(file, { force: true });
    }
  });
  beforeEach(() => {
    fs.rmSync(marker, { force: true });
  });

  it("a mixed selection: each runner gets ONLY what it can run, the guard exits 0, and nothing is dropped", () => {
    stage({ "src/x/pinned.js": `${GREEN}// staged edit\n` });
    const r = runGuard();
    expect(r.out).toContain("runner split — vitest 1, node-runner 2");
    expect(r.out).toContain("[node-runner] node --test src/tests/unit/aaa-nodetest-pin.test.js");
    expect(r.out).toContain("[node-runner] node src/tests/unit/bbb-script-pin.test.js");
    expect(r.out).toContain("[node-runner] PASS src/tests/unit/aaa-nodetest-pin.test.js");
    expect(r.out).toContain("[node-runner] PASS src/tests/unit/bbb-script-pin.test.js");
    // vitest is asked for the vitest file and for NOTHING the glob excludes
    expect(r.vitestCalls).toEqual([`vitest run ${CCC_PIN} --reporter=dot`]);
    expect(r.status).toBe(0);
    expect(r.out).not.toMatch(/BLOCKED|No test files found/);
    expect(fs.existsSync(marker)).toBe(true); // the node:test pin really ran
  });

  it("a selection that is ALL on the other runner: vitest is never started, the guard exits 0", () => {
    stage({ "src/x/pinned.js": `${GREEN}// staged edit\n` });
    git(repo, ["rm", "-q", "--cached", CCC_PIN]);
    fs.rmSync(path.join(repo, CCC_PIN));
    try {
      const r = runGuard();
      expect(r.out).toContain("runner split — vitest 0, node-runner 2");
      expect(r.vitestCalls).toEqual([]);
      expect(r.status).toBe(0);
    } finally {
      git(repo, ["checkout", "-q", "HEAD", "--", CCC_PIN]); // back in the index and on disk for the cases below
    }
  });

  it("a RED node:test-only pin BLOCKS (exit 1), names the runner and the file — the old message, a true verdict", () => {
    stage({ "src/x/pinned.js": "// SCRIPT_OK\nmodule.exports = 1;\n" });
    const r = runGuard();
    expect(r.status).toBe(1);
    expect(r.out).toContain("[node-runner] FAIL src/tests/unit/aaa-nodetest-pin.test.js — exit 1");
    expect(r.out).toContain("PIN_OK token gone");
    expect(r.out).toContain(
      "⛔ BLOCKED: a file you staged is guarded by the test(s) above, and the pin does not match.",
    );
  });

  it("a RED script-style pin (the r203/r204 class) BLOCKS the same way", () => {
    stage({ "src/x/pinned.js": "// PIN_OK\nmodule.exports = 1;\n" });
    const r = runGuard();
    expect(r.status).toBe(1);
    expect(r.out).toContain("[node-runner] FAIL src/tests/unit/bbb-script-pin.test.js — exit 1");
    expect(r.out).toContain("the pin does not match.");
  });

  it("a classifier that cannot be read BLOCKS as UNVERIFIED — never a silent pass", () => {
    stage({ "src/x/pinned.js": `${GREEN}// staged edit\n` });
    const cfg = fs.readFileSync(path.join(repo, "vitest.config.js"), "utf8");
    try {
      fs.writeFileSync(path.join(repo, "vitest.config.js"), "export default {\n", "utf8"); // truncated
      const r = runGuard();
      expect(r.status).toBe(1);
      expect(r.out).toMatch(/pin-changed: cannot load vitest\.config\.js .*UNVERIFIED/);
      expect(r.out).toContain("UNVERIFIED, not green.");
      expect(r.out).not.toContain("the pin does not match.");
      expect(fs.existsSync(marker)).toBe(false); // nothing ran on a guess
      expect(r.vitestCalls).toEqual([]);
    } finally {
      fs.writeFileSync(path.join(repo, "vitest.config.js"), cfg, "utf8");
    }
  });

  it("git's own GIT_DIR / GIT_INDEX_FILE / GIT_WORK_TREE never reach a test the hook spawns", () => {
    stage({ "src/x/pinned.js": `${GREEN}// staged edit\n` });
    // what a real pre-commit hook runs under (a linked worktree points GIT_DIR somewhere else again)
    const r = runGuard({
      GIT_DIR: path.join(repo, ".git"),
      GIT_INDEX_FILE: path.join(repo, ".git", "index"),
      GIT_WORK_TREE: repo,
    });
    expect(r.status).toBe(0);
    expect(JSON.parse(fs.readFileSync(marker, "utf8"))).toEqual({ git: [] });
  });

  it("YOY_PIN_CHANGED_BYPASS=1 still exits 0 on a proven pre-existing red, loudly", () => {
    stage({ "src/x/pinned.js": "// SCRIPT_OK\nmodule.exports = 1;\n" });
    const r = runGuard({ YOY_PIN_CHANGED_BYPASS: "1" });
    expect(r.status).toBe(0);
    expect(r.out).toContain("[node-runner] FAIL src/tests/unit/aaa-nodetest-pin.test.js");
    expect(r.out).toContain("pin-changed: BYPASSED via YOY_PIN_CHANGED_BYPASS=1 (author asserts a pre-existing red)");
  });

  it("no pin test names the staged file: exit 0, nothing runs (the message-free path this hook always had)", () => {
    // pinned.js back at its HEAD content, so only other.js is staged - and no test mentions other.js
    stage({ "src/x/pinned.js": GREEN, "src/x/other.js": "module.exports = 3;\n" });
    const r = runGuard();
    expect(r.status).toBe(0);
    expect(r.out).toBe("");
    expect(r.vitestCalls).toEqual([]);
    expect(fs.existsSync(marker)).toBe(false);
  });
});
