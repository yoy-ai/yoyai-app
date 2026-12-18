/**
 * r142 — BOOT SMOKE (P1-5 boot-zombie regression prevention)
 * ====================================================================
 * 7 boot-zombies in 3 days (import / TPM / closure / TDZ + committed-red
 * tests). scripts/boot-smoke.js is the countermeasure: Phase A syntax gate
 * + Phase B real require() of the main.js boot closure under an electron
 * deep-stub. These tests pin its core units AND the end-to-end behaviour:
 * a TDZ module-scope throw FAILS the smoke naming the file; a hang FAILS
 * naming the module; the allowlist is loud, never silent.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const run = promisify(execFile);
const REPO = path.resolve(import.meta.dirname, "..", "..", "..");
const SMOKE = path.join(REPO, "scripts", "boot-smoke.js");
const UNITS = await import(path.join(REPO, "scripts", "boot-smoke.js")).then((m) => m.default || m);

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "r142-smoke-"));
}
function write(root, rel, content) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  return abs;
}

describe("r142 boot-smoke units", () => {
  it("U1: extractRequires is AST-based — require() in comments and strings is ignored", () => {
    const root = tmpRoot();
    const f = write(
      root,
      "src/main.js",
      [
        "// const a = require('./comment-nope');",
        "/* const b = require('./block-nope'); */",
        "const marker = \"require('./string-nope')\";",
        "const real = require('./real-dep');",
        "module.exports = { marker, real };",
      ].join("\n"),
    );
    const specs = UNITS.extractRequires(f);
    expect(specs).toEqual(["./real-dep"]);
  });

  it("U2: computeBootClosure walks relative requires, flags missing, collects externals, deepest-first", () => {
    const root = tmpRoot();
    write(root, "src/main.js", "require('./a'); require('lodash'); module.exports=1;");
    write(root, "src/a.js", "require('./lib/b'); module.exports=1;");
    write(root, "src/lib/b.js", "module.exports=1;");
    write(root, "src/a.js.bad", ""); // decoy extension — must be ignored
    const { order, missing, externals } = UNITS.computeBootClosure(root, ["src/main.js"]);
    expect(order[0]).toBe("src/lib/b.js"); // deepest first
    expect(order.slice().sort()).toEqual(["src/a.js", "src/lib/b.js", "src/main.js"].sort());
    expect(missing).toEqual([]);
    expect([...externals]).toContain("lodash");

    write(root, "src/main.js", "require('./ghost'); module.exports=1;");
    const m2 = UNITS.computeBootClosure(root, ["src/main.js"]);
    expect(m2.missing).toEqual([{ from: "src/main.js", spec: "./ghost" }]);
  });

  it("U3: isTestFile classifies vitest ESM files out of the production syntax gate", () => {
    expect(UNITS.isTestFile("/x/src/tests/unit/foo.test.js")).toBe(true);
    expect(UNITS.isTestFile("/x/src/foo.spec.js")).toBe(true);
    expect(UNITS.isTestFile("/x/src/main.js")).toBe(false);
    expect(UNITS.isTestFile("/x/src/runtime/ame/user-report.test.js")).toBe(true);
  });

  it("U4: phaseA fails on a syntax error and names the file", () => {
    const root = tmpRoot();
    write(root, "src/good.js", "module.exports = 1;");
    write(root, "src/broken.js", "function f( {"); // parse error
    const res = UNITS.phaseA(path.join(root, "src"));
    expect(res.checked).toBe(2);
    expect(res.fails).toHaveLength(1);
    expect(res.fails[0].file).toContain("broken.js");
  });
});

describe("r142 boot-smoke end-to-end (child process, real fork)", () => {
  it("E1: clean graph with electron usage PASSES — app.setName/getPath stubs behave", async () => {
    const root = tmpRoot();
    write(
      root,
      "src/main.js",
      [
        "const { app, BrowserWindow } = require('electron');",
        "app.setName('smoke-test'); // must exist on stub (main.js:95 incident class)",
        "if (!app.getPath('userData').includes('userData')) throw new Error('getPath primitive broken');",
        "const w = new BrowserWindow({}); w.loadURL('about:blank');",
        "require('./dep');",
        "module.exports = 1;",
      ].join("\n"),
    );
    write(root, "src/dep.js", "module.exports = 2;");
    const { stdout } = await run("node", [SMOKE, "--root", root, "--seeds", "src/main.js", "--browser-seeds", ""], {
      timeout: 60000,
    });
    expect(stdout).toContain("BOOT SMOKE PASS");
  }, 90000);

  it("E2: TDZ module-scope throw FAILS naming the exact file — the 7-zombie class", async () => {
    const root = tmpRoot();
    write(root, "src/main.js", "require('./zombie'); module.exports = 1;");
    write(root, "src/zombie.js", "const a = b + 1; const b = 2; module.exports = a;"); // TDZ
    let failed = false;
    try {
      await run("node", [SMOKE, "--root", root, "--seeds", "src/main.js", "--browser-seeds", ""], { timeout: 60000 });
    } catch (e) {
      failed = true;
      expect(e.code).toBe(1);
      expect(e.stdout).toContain("BOOT SMOKE FAIL");
      expect(e.stdout).toContain("zombie.js");
      expect(e.stdout).toMatch(/Cannot access 'b' before initialization|ReferenceError/);
    }
    expect(failed).toBe(true);
  }, 90000);

  it("E3: hang at module scope FAILS and attributes the hanging module via SMOKE-MARK", async () => {
    const root = tmpRoot();
    write(root, "src/main.js", "require('./spinner'); module.exports = 1;");
    write(root, "src/spinner.js", "while (true) {} "); // blocks forever
    let failed = false;
    try {
      await run(
        "node",
        [SMOKE, "--root", root, "--seeds", "src/main.js", "--browser-seeds", "", "--child-timeout-ms", "2500"],
        { timeout: 60000 },
      );
    } catch (e) {
      failed = true;
      expect(e.code).toBe(1);
      expect(e.stdout).toContain("HANG at: src/spinner.js");
    }
    expect(failed).toBe(true);
  }, 90000);

  it("E4: allowlist turns a known throw into a LOUD pass — never silent, stale entries flagged", async () => {
    const root = tmpRoot();
    write(root, "src/main.js", "require('./known'); require('./stale-ok'); module.exports = 1;");
    write(root, "src/known.js", "throw new Error('known env limitation');"); // allowlisted
    write(root, "src/stale-ok.js", "module.exports = 1;"); // healthy — allowlist entry for it must be flagged stale
    const allowlist = path.join(root, "allowlist.json");
    fs.writeFileSync(
      allowlist,
      JSON.stringify([
        { file: "src/known.js", reason: "r142 fixture: documented env limitation", added: "2026-10-24" },
        { file: "src/stale-ok.js", reason: "r142 fixture: should be flagged stale", added: "2026-10-24" },
      ]),
    );
    const { stdout } = await run(
      "node",
      [SMOKE, "--root", root, "--seeds", "src/main.js", "--browser-seeds", "", "--allowlist", allowlist],
      { timeout: 60000 },
    );
    expect(stdout).toContain("BOOT SMOKE PASS");
    expect(stdout).toContain("allowed (allowlist) throws — LOUD");
    expect(stdout).toContain("known.js");
    expect(stdout).toContain("ALLOWLIST STALE");
    expect(stdout).toContain("stale-ok.js");
  }, 90000);

  it("E5: preload browser-pass — window is undefined for main files, defined for preload seeds", async () => {
    const root = tmpRoot();
    // main file must NOT see window (branch correctness)
    write(
      root,
      "src/main.js",
      "if (typeof window !== 'undefined') throw new Error('window leaked into main pass'); module.exports = 1;",
    );
    // preload file REQUIRES window at module scope (preload-billing incident class)
    write(root, "src/preload.js", "window.__smoke = 1; if (!window.__smoke) throw new Error('no window');");
    const { stdout } = await run("node", [SMOKE, "--root", root, "--seeds", "src/main.js"], { timeout: 60000 });
    expect(stdout).toContain("BOOT SMOKE PASS");
    expect(stdout).toContain("then preloads w/ browser globals");
  }, 90000);
});

describe("r142 boot-smoke pins the REAL repo baseline", () => {
  it("B1: the real boot closure contains the known core modules", () => {
    const { order } = UNITS.computeBootClosure(REPO, ["src/main.js"]);
    const set = new Set(order);
    // window-init = BrowserWindow bootstrap (the only wired preload owner);
    // logger = logging backbone; kb-handlers = IPC surface sample.
    for (const core of ["src/main.js", "src/window-init.js", "src/runtime/logger.js", "src/ipc/kb-handlers.js"]) {
      expect(set.has(core), `closure must contain ${core}`).toBe(true);
    }
    expect(order.length).toBeGreaterThan(500); // baseline 610 (2026-10-24)
  });

  it("B2: repo allowlist is exactly the one documented unwired file (or empty if it got wired)", () => {
    const p = path.join(REPO, "scripts", "boot-smoke.allowlist.json");
    const entries = JSON.parse(fs.readFileSync(p, "utf8"));
    for (const e of entries) {
      expect(e.reason).toBeTruthy(); // reasons are mandatory
      expect(e.added).toBeTruthy();
    }
    const files = entries.map((e) => e.file);
    // If present, must be files that genuinely cannot load anywhere — never
    // a file on the real boot path (that would be masking a zombie).
    const realClosure = new Set(UNITS.computeBootClosure(REPO, ["src/main.js"]).order);
    for (const f of files) expect(realClosure.has(f)).toBe(false);
  });
});
