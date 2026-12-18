// w350 — syntax gate: one owner, one scope (js/cjs/mjs), fail-closed.
//
// WHY (2026-11-09 03:28 tick): three syntax gates each carried their own
// hand-written glob, so the same bug class could ship through the narrowest one.
// Measured, not assumed:
//   sync-check.yml   find src scripts tests -name "*.js"  -> 29 .cjs/.mjs blind
//   release.yml      git ls-files 'src/**/*.js' 'scripts/*.js'
//                    -> 2680 of 2804 tracked JS-family files in scope
//                       ('scripts/*.js' is not recursive: 58 missed)
//   lint-staged      "src/**/*.js"                        -> no .cjs/.mjs at all
// PROVEN false green: `function broken({` injected into scripts/zz-*.cjs made
// `node --check <file>` exit 1 while sync-check's step still printed
// "PASS: full-repo syntax check" and exited 0.
//
// These tests pin the behaviour that makes the fix real:
//   1. a broken .cjs / .mjs is caught (the exact case all three gates missed)
//   2. the git scope and the no-git fallback agree on the extension set
//   3. an empty scope fails closed (exit 2) instead of printing a green "0 files"
//   4. every caller delegates — no gate may reintroduce its own glob

import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../..");
const GATE = path.join(REPO, "scripts", "syntax-gate.js");

const tmpDirs = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
});

function mkTmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "w350-syntax-gate-"));
  tmpDirs.push(d);
  return d;
}

function write(dir, rel, body) {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body);
  return abs;
}

function gitInit(dir) {
  const init = spawnSync("git", ["init", "-q"], { timeout: 120000, cwd: dir, encoding: "utf8" });
  if (init.status !== 0) throw new Error("git init failed: " + (init.stderr || ""));
  const add = spawnSync("git", ["add", "-A", "-f"], { timeout: 120000, cwd: dir, encoding: "utf8" });
  if (add.status !== 0) throw new Error("git add failed: " + (add.stderr || ""));
}

function runGate(args, cwd) {
  const res = spawnSync(process.execPath, [GATE, ...args], { timeout: 120000, cwd, encoding: "utf8" });
  return { status: res.status, out: (res.stdout || "") + (res.stderr || "") };
}

const GOOD_JS = "const a = 1;\nmodule.exports = a;\n";
const BROKEN_CJS = "const a = 1;\nfunction broken({\n";
const BROKEN_MJS = "export const x = ;\n";

describe("w350 syntax gate — single owner covers js/cjs/mjs", () => {
  it("catches a broken .cjs that all three prior gates missed (git scope)", () => {
    const dir = mkTmp();
    write(dir, "src/ok.js", GOOD_JS);
    write(dir, "scripts/broken.cjs", BROKEN_CJS);
    gitInit(dir);

    const r = runGate([], dir);
    expect(r.status).toBe(1);
    expect(r.out).toContain("SYNTAX FAIL: scripts/broken.cjs");
    expect(r.out).not.toContain("SYNTAX FAIL: src/ok.js");
  });

  it("catches a broken .mjs (ESM) in the no-git fallback walk", () => {
    const dir = mkTmp(); // deliberately NOT a git repo -> fs walk
    write(dir, "src/ok.js", GOOD_JS);
    write(dir, "src/runtime/ame/broken.mjs", BROKEN_MJS);

    const r = runGate([], dir);
    expect(r.status).toBe(1);
    expect(r.out).toContain("SYNTAX FAIL: src/runtime/ame/broken.mjs");
  });

  it("passes a clean tree and reports the scope it actually used", () => {
    const dir = mkTmp();
    write(dir, "src/ok.js", GOOD_JS);
    write(dir, "scripts/ok.cjs", GOOD_JS);
    write(dir, "src/ok.mjs", "export const x = 1;\n");
    gitInit(dir);

    const r = runGate([], dir);
    expect(r.status).toBe(0);
    expect(r.out).toContain("3 files parsed");
    expect(r.out).toContain("js/cjs/mjs");
    expect(r.out).toContain("single owner: scripts/syntax-gate.js");
  });

  it("fails closed (exit 2) when nothing is in scope instead of a green zero", () => {
    const dir = mkTmp();
    write(dir, "README.md", "# nothing to parse\n");

    const r = runGate([], dir);
    expect(r.status).toBe(2);
    expect(r.out).toContain("refusing to pass");
    expect(r.out).not.toContain("PASS:");
  });

  it("checks explicit file args (the lint-staged path) one file at a time", () => {
    const dir = mkTmp();
    write(dir, "a.cjs", GOOD_JS);
    write(dir, "b.cjs", BROKEN_CJS);

    // node --check a.js b.js checks ONLY a.js -> per-file spawning is required.
    const r = runGate(["a.cjs", "b.cjs"], dir);
    expect(r.status).toBe(1);
    expect(r.out).toContain("SYNTAX FAIL: b.cjs");
  });

  it("--json reports machine-readable failures", () => {
    const dir = mkTmp();
    write(dir, "x.mjs", BROKEN_MJS);
    gitInit(dir);

    const r = runGate(["--json"], dir);
    expect(r.status).toBe(1);
    const parsed = JSON.parse(r.out.slice(r.out.indexOf("{")));
    expect(parsed.ok).toBe(false);
    expect(parsed.failed).toBe(1);
    expect(parsed.failures[0].file).toBe("x.mjs");
  });
});

describe("w350 — no gate may reintroduce its own scope (owner drift guard)", () => {
  const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");
  // The history comments above each step quote the OLD hand-written glob on
  // purpose (that is how a future reader learns why it is gone). Only the
  // executable YAML matters here, so comment-only lines are stripped first —
  // otherwise the drift guard fires on its own documentation.
  const executable = (rel) =>
    read(rel)
      .split("\n")
      .filter((l) => !l.trim().startsWith("#"))
      .join("\n");

  it("sync-check.yml delegates instead of hand-rolling find", () => {
    const src = executable(".github/workflows/sync-check.yml");
    expect(src).toContain("node scripts/syntax-gate.js");
    expect(src).not.toContain("find src scripts tests -name");
  });

  it("release.yml delegates instead of hand-rolling git ls-files globs", () => {
    const src = executable(".github/workflows/release.yml");
    expect(src).toContain("node scripts/syntax-gate.js");
    expect(src).not.toContain("git ls-files 'src/**/*.js'");
  });

  it("lint-staged covers .cjs/.mjs through the same gate", () => {
    const cfg = require(path.join(REPO, "lint-staged.config.js"));
    const key = Object.keys(cfg).find((k) => k.includes("{cjs,mjs}"));
    expect(key).toBeTruthy();
    const tasks = cfg[key](["scripts/a.cjs"]);
    expect(tasks.join(" ")).toContain("scripts/syntax-gate.js");
  });

  it("the gate keeps the extension set in one place", () => {
    const src = fs.readFileSync(GATE, "utf8");
    expect(src).toMatch(/\\\.\(\?:js\|cjs\|mjs\)\$\/i/);
  });
});
