// w1110-census-cache-integrity.test.js — the census cache must never change the audit's verdict.
//
// WHY (2026-12-11, OPS :: w1110-census-contention, Fay row 161 + Eric row 168):
// scripts/audit-silent-catch.cjs caches its stdout in os.tmpdir() so ~28 census
// tests stop re-parsing 1,500 files each (P7, #4701). The cache block was written
// ABOVE the `require.main` gate and keyed ONLY on the tree signature, so:
//
//   D1  the cache key ignores --baseline=N: a warm cache answers a different
//       question than the caller asked (PASS exit 0 where the truth is FAIL exit 1).
//   D2  a warm `require()` of the audit prints the 14KB report and process.exit()s
//       instead of returning the exported vocabulary.
//   D4  a COLD `require()` still installs the exit handler, so the requiring
//       process writes ITS OWN console output into the cache slot; the next CLI
//       run replays that instead of auditing (measured: exit 0, 15 bytes, no verdict).
//
// This audit is a merge gate (.husky/pre-push:70 and the catch-ratchet CI job), so
// a replayed or wrong-keyed entry is a gate that silently stops gating.
//
// Every case runs the REAL script in a PRIVATE TMPDIR: the shared cache on the
// developer machine is never read or written by this file.
//
// Red on main 32857c9c1: D1-2, D2-1, D2-2, D4-1, D4-2. Green after the fix.
// P1 (row 170, after PR #5081): the key did not cover the audit program itself.
// Red on main ac4e0a6c5: P1-1, P1-2. P1-3 is the control.

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const SCRIPT = path.join(ROOT, "scripts", "audit-silent-catch.cjs");

const privateDirs = [];
function privateTmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "w1110-census-integrity-"));
  privateDirs.push(d);
  return d;
}

function cacheEntries(dir) {
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.startsWith("yoy-silent-catch-")) : [];
}

/** Run the audit CLI with argv `args`; the cache can only live in `dir`. */
function cli(dir, args = []) {
  const r = spawnSync("node", [SCRIPT, ...args], {
    encoding: "utf8",
    env: { ...process.env, TMPDIR: dir },
    timeout: 180000,
  });
  return { code: r.status, out: String(r.stdout || ""), err: String(r.stderr || "") };
}

/** Run `js` in a child whose only cache location is `dir`. */
function nodeIn(dir, js) {
  const r = spawnSync("node", ["-e", js], {
    encoding: "utf8",
    cwd: ROOT,
    env: { ...process.env, TMPDIR: dir },
    timeout: 180000,
  });
  return { code: r.status, out: String(r.stdout || ""), err: String(r.stderr || "") };
}

const REQUIRE_JS =
  'const m = require("./scripts/audit-silent-catch.cjs"); console.log("EXPORTS_KEYS=" + Object.keys(m).length);';

beforeAll(() => {
  const probe = cli(privateTmp(), ["--no-cache"]);
  expect(probe.code, "the real audit must run before these pins mean anything").toBe(0);
  expect(probe.out).toMatch(/PASS: \d+ site\(s\) <= baseline \d+/);
});

afterAll(() => {
  for (const d of privateDirs) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
});

describe("w1110 census cache integrity — the cache cannot change a verdict", () => {
  // ── D1: the cache key must include every input the verdict depends on ──────
  it("D1-1 default run and --baseline=1 run on the SAME tree do not share a cache entry", () => {
    const dir = privateTmp();
    const def = cli(dir);
    expect(def.code).toBe(0);
    expect(cacheEntries(dir).length).toBe(1);
    const b1 = cli(dir, ["--baseline=1"]);
    // A distinct cache entry for a distinct baseline proves the key carries it.
    expect(cacheEntries(dir).length).toBe(2);
    expect(b1.out).not.toBe(def.out);
  });

  it("D1-2 with a default-verdict entry already warm, --baseline=1 still FAILs (truth: 204 > 1)", () => {
    const dir = privateTmp();
    expect(cli(dir).code).toBe(0); // writes the default-verdict entry
    const b1 = cli(dir, ["--baseline=1"]);
    expect(b1.code).toBe(1);
    expect(b1.out).toMatch(/FAIL: swallowed catch count grew 1 -> \d+/);
  });

  it("D1-3 the reverse: an entry written by --baseline=1 must not make a default run FAIL", () => {
    const dir = privateTmp();
    expect(cli(dir, ["--baseline=1"]).code).toBe(1); // writes the baseline=1 entry
    const def = cli(dir);
    expect(def.code).toBe(0);
    expect(def.out).toMatch(/PASS: \d+ site\(s\) <= baseline \d+/);
  });

  it("D1-4 --no-cache never reads or writes a cache entry", () => {
    const dir = privateTmp();
    const a = cli(dir, ["--no-cache"]);
    expect(cacheEntries(dir).length).toBe(0);
    expect(a.code).toBe(0);
    expect(cli(dir, ["--no-cache", "--baseline=1"]).code).toBe(1);
    expect(cacheEntries(dir).length).toBe(0);
  });

  it("D1-5 the verdict a warm run replays equals the verdict of a fresh parse", () => {
    const dir = privateTmp();
    const cold = cli(dir, ["--no-cache"]);
    const warm = cli(dir);
    expect(warm.code).toBe(cold.code);
    expect(warm.out).toBe(cold.out);
  });

  // ── D2 + D4: requiring the audit must never touch stdout, exit code or the cache ──
  it("D2-1 a warm require() returns the exported vocabulary and prints nothing", () => {
    const dir = privateTmp();
    expect(cli(dir).code).toBe(0); // warm the cache
    const r = nodeIn(dir, REQUIRE_JS);
    expect(r.code).toBe(0);
    expect(r.out).toBe("EXPORTS_KEYS=6\n");
    expect(r.out).not.toContain("=== audit-silent-catch");
  });

  it("D2-2 a require() against a RED cache entry still returns exports with exit 0", () => {
    const dir = privateTmp();
    expect(cli(dir, ["--baseline=1"]).code).toBe(1); // a FAIL-verdict entry now exists
    const r = nodeIn(dir, REQUIRE_JS);
    expect(r.code).toBe(0);
    expect(r.out).toBe("EXPORTS_KEYS=6\n");
  });

  it("D4-1 a cold require() leaves no cache entry behind", () => {
    const dir = privateTmp();
    expect(cacheEntries(dir).length).toBe(0);
    const r = nodeIn(dir, REQUIRE_JS);
    expect(r.out).toBe("EXPORTS_KEYS=6\n");
    expect(cacheEntries(dir).length).toBe(0);
  });

  it("D4-2 after a cold require(), the next CLI run still audits (full report + verdict, not a replay)", () => {
    const dir = privateTmp();
    nodeIn(dir, REQUIRE_JS);
    const after = cli(dir);
    expect(after.code).toBe(0);
    expect(after.out).toMatch(/=== audit-silent-catch/);
    expect(after.out).toMatch(/PASS: \d+ site\(s\) <= baseline \d+/);
    expect(after.out).not.toContain("EXPORTS_KEYS");
  });

  it("D4-3 the exports are identical cold and warm (the gate order changes nothing else)", () => {
    const coldDir = privateTmp();
    const warmDir = privateTmp();
    expect(cli(warmDir).code).toBe(0);
    const keys = (r) => r.out.replace("EXPORTS_KEYS=", "").trim();
    const cold = nodeIn(
      coldDir,
      'const m = require("./scripts/audit-silent-catch.cjs"); console.log("EXPORTS_KEYS=" + Object.keys(m).sort().join(","));',
    );
    const warm = nodeIn(
      warmDir,
      'const m = require("./scripts/audit-silent-catch.cjs"); console.log("EXPORTS_KEYS=" + Object.keys(m).sort().join(","));',
    );
    expect(cold.code).toBe(0);
    expect(warm.code).toBe(0);
    expect(keys(warm)).toBe(keys(cold));
    expect(keys(cold)).toContain("SENTINEL_RE");
  });

  // ── P1: the cache key must include the audit PROGRAM itself, not only the tree it reads ──
  // Found in ledger row 170 (Fay): a comment-only append to scripts/audit-silent-catch.cjs
  // did not invalidate a warm entry, so the next default run answered in 41 ms from the
  // OLD program's verdict. The key covered (tree, baseline, report shape) but not the code
  // that turns the tree into a verdict: a change to the classifier replayed the verdict of
  // the classifier it replaced. This audit is a merge gate.
  //
  // Each case gets its own miniature repo: the UNMODIFIED script byte for byte, a private
  // TMPDIR, the repo's node_modules, 425 files x 8 handled catches (clear of the script's
  // own floors: files > 400, catches > 300) and a baseline file. Only the PROGRAM is edited.
  const P1_FILES = 425;
  const P1_CATCHES = 8;
  const BASELINE = path.join("docs", "audits", "silent-catch-baseline.json");

  function sandbox(name) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "w1110-census-p1-" + name + "-"));
    privateDirs.push(dir);
    const root = path.join(dir, "repo");
    fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(root, "docs", "audits"), { recursive: true });
    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(root, "node_modules"));
    const script = path.join(root, "scripts", "audit-silent-catch.cjs");
    fs.copyFileSync(SCRIPT, script);
    for (let i = 0; i < P1_FILES; i++) {
      const body = [];
      for (let j = 0; j < P1_CATCHES; j++) {
        body.push(`function f${i}_${j}() { try { return ${j}; } catch (e) { return e; } }`);
      }
      fs.writeFileSync(path.join(root, "src", `m${i}.js`), body.join("\n") + "\n");
    }
    fs.writeFileSync(path.join(root, BASELINE), JSON.stringify({ total: 0 }) + "\n");
    return { dir, root, script };
  }

  function cliAt(dir, script, args = []) {
    const r = spawnSync("node", [script, ...args], {
      encoding: "utf8",
      env: { ...process.env, TMPDIR: dir },
      timeout: 180000,
    });
    return { code: r.status, out: String(r.stdout || ""), err: String(r.stderr || "") };
  }

  function editProgram(script, from, to) {
    const prog = fs.readFileSync(script, "utf8");
    expect(prog.split(from).length, `program anchor not found: ${from}`).toBeGreaterThan(1);
    fs.writeFileSync(script, prog.replace(from, to));
  }

  it("P1-1 a comment-only change to the audit script invalidates the warm entry (new key, real parse)", () => {
    const { dir, script } = sandbox("p1-1");
    const cold = cliAt(dir, script);
    expect(cold.code).toBe(0);
    expect(cacheEntries(dir).length).toBe(1);
    expect(cliAt(dir, script).code).toBe(0); // warm on the unchanged program: one entry
    expect(cacheEntries(dir).length).toBe(1);
    // The program changes; the tree it audits does not.
    editProgram(script, "function cacheKeyInputs() {", "// P1 comment-only edit\nfunction cacheKeyInputs() {");
    const after = cliAt(dir, script);
    expect(after.code).toBe(0);
    expect(cacheEntries(dir).length).toBe(2); // the old program's entry was NOT reused
  });

  it("P1-2 a classifier change in the audit script changes the VERDICT a warm run reports", () => {
    const { dir, script } = sandbox("p1-2");
    expect(cliAt(dir, script).code).toBe(0); // warm entry: PASS (0 findings <= 0)
    // Edit ONLY the program: a `return` inside a catch is no longer credited as handling
    // (a stricter classifier, hasHandler). The tree is byte-identical; the true verdict
    // is now FAIL (3400 findings > baseline 0).
    editProgram(
      script,
      "n.type === 'ThrowStatement' || n.type === 'ReturnStatement' ||",
      "n.type === 'ThrowStatement' ||",
    );
    const truth = cliAt(dir, script, ["--no-cache"]);
    expect(truth.code).toBe(1);
    expect(truth.out).toMatch(/FAIL: swallowed catch count grew 0 -> 3400/);
    const warm = cliAt(dir, script);
    expect(warm.code).toBe(1); // a cached run must report the NEW program's verdict
    expect(warm.out).toMatch(/FAIL: swallowed catch count grew 0 -> 3400/);
  });

  it("P1-3 control: rewriting the script with IDENTICAL content keeps one entry", () => {
    const { dir, script } = sandbox("p1-3");
    expect(cliAt(dir, script).code).toBe(0);
    const same = fs.readFileSync(script, "utf8");
    fs.writeFileSync(script, same); // same bytes, new mtime
    expect(cliAt(dir, script).code).toBe(0);
    expect(cacheEntries(dir).length).toBe(1); // the key is the content, not the mtime
  });

  // ── the gate this file protects still works: a real regression must still go red ──
  it("G1 --baseline=1 fails cold AND warm: the ratchet keeps its teeth", () => {
    const dir = privateTmp();
    const cold = cli(dir, ["--no-cache", "--baseline=1"]);
    const warm = cli(dir, ["--baseline=1"]);
    expect(cold.code).toBe(1);
    expect(warm.code).toBe(1);
  });
});
