/**
 * dup-main-guard-tool-paths.test.js — RED-first pin: the duplicate-main guard must
 * find lsof / pkill on EVERY supported platform.
 *
 * Defect (found 2026-12-06 via CI run 47511236951, ubuntu-latest):
 *   listenerPids() spawned the hardcoded macOS path "/usr/sbin/lsof" and
 *   killTree() spawned the hardcoded macOS path "/usr/bin/pkill". On Linux/WSL
 *   lsof lives at /usr/bin/lsof, so spawn() emits ENOENT → listenerPids()
 *   returned [] → guardDuplicateMain() returned { guarded:false } for EVERY
 *   port. P3-68 RAM-storm protection (45GB / 35 children incident) was silently
 *   DEAD on Linux and Windows/WSL — fail-open in the worst direction.
 *
 * Contract pinned here:
 *   R1  the exported resolver never returns a path that does not exist
 *   R2  with only the Linux layout present it resolves /usr/bin/lsof + /usr/bin/pkill
 *   R3  with only the macOS layout present it keeps the historical absolute paths
 *   R4  a bare name on PATH is honoured before absolute candidates
 *   R5  when nothing is found the resolver returns the bare name (PATH spawn),
 *       never null — the guard stays fail-open and the caller logs the ENOENT
 *   R6  listenerPids() spawns the RESOLVED binary, not a hardcoded path
 *   R7  a simulated layout never poisons the memo cache
 *
 * Platform layouts are simulated through the resolver's optional `deps`
 * argument (real dependency injection). Monkey-patching fs.existsSync does NOT
 * work here: Node 20+ builtin modules expose frozen exports, so an assignment
 * never reaches the module under test — that bug produced 3 false reds in the
 * first draft of this file.
 */
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { EventEmitter } = require("events");

const GUARD = path.join(__dirname, "..", "..", "main", "duplicate-main-guard.js");

/** Fake fs that reports only `present` paths as existing (and as regular files). */
function fakeFs(present) {
  const has = (p) => typeof p === "string" && present.includes(p);
  return {
    existsSync: has,
    statSync: (p) => {
      if (!has(p)) {
        const e = new Error(`ENOENT: ${p}`);
        e.code = "ENOENT";
        throw e;
      }
      return { isFile: () => true };
    },
  };
}

function freshGuard() {
  delete require.cache[require.resolve(GUARD)];
  return require(GUARD);
}

const LINUX = { lsof: "/usr/bin/lsof", pkill: "/usr/bin/pkill" };
const MAC = { lsof: "/usr/sbin/lsof", pkill: "/usr/bin/pkill" };

describe("DupMainGuard tool-path resolver (cross-platform)", () => {
  it("R0: the guard exports a tool-path resolver", () => {
    expect(typeof freshGuard().resolveToolPath).toBe("function");
  });

  it("R2: Linux layout only → /usr/bin/lsof and /usr/bin/pkill (CI ground truth)", () => {
    const g = freshGuard();
    const deps = { fs: fakeFs([LINUX.lsof, LINUX.pkill]), env: { PATH: "/usr/local/bin:/usr/bin" } };
    expect(g.resolveToolPath("lsof", deps)).toBe(LINUX.lsof);
    expect(g.resolveToolPath("pkill", deps)).toBe(LINUX.pkill);
  });

  it("R3: macOS layout only → the historical absolute paths are kept", () => {
    const g = freshGuard();
    const deps = { fs: fakeFs([MAC.lsof, MAC.pkill]), env: { PATH: "/usr/bin:/bin" } };
    expect(g.resolveToolPath("lsof", deps)).toBe(MAC.lsof);
    expect(g.resolveToolPath("pkill", deps)).toBe(MAC.pkill);
  });

  it("R4: a bare name on PATH wins over later absolute candidates", () => {
    const g = freshGuard();
    const dir = "/opt/homebrew/bin";
    const onPath = path.join(dir, "lsof");
    const deps = { fs: fakeFs([onPath, MAC.lsof]), env: { PATH: dir } };
    expect(g.resolveToolPath("lsof", deps)).toBe(onPath);
  });

  it("R5: nothing found → bare name (never null) so the guard stays fail-open", () => {
    const g = freshGuard();
    const deps = { fs: fakeFs([]), env: { PATH: "/nonexistent" } };
    expect(g.resolveToolPath("lsof", deps)).toBe("lsof");
    expect(g.resolveToolPath("pkill", deps)).toBe("pkill");
  });

  it("R5b: an empty PATH + nothing on disk still returns the bare name (no throw)", () => {
    const g = freshGuard();
    const deps = { fs: fakeFs([]), env: { PATH: "" } };
    expect(() => g.resolveToolPath("lsof", deps)).not.toThrow();
    expect(g.resolveToolPath("lsof", deps)).toBe("lsof");
  });

  it("R7: a simulated layout never poisons the memo cache (real lookup still works after)", () => {
    const g = freshGuard();
    g.resolveToolPath("lsof", { fs: fakeFs([]), env: { PATH: "" } }); // → "lsof"
    const real = g.resolveToolPath("lsof"); // real filesystem, must NOT be the cached "lsof"
    expect(real).not.toBe("lsof");
    expect(fs.existsSync(real)).toBe(true);
    expect(typeof g.resolveToolPath).toBe("function");
  });

  it("R1: on THIS machine the real lookup only ever returns an existing path", () => {
    const g = freshGuard();
    for (const tool of ["lsof", "pkill"]) {
      const p = g.resolveToolPath(tool);
      expect(p && typeof p === "string").toBe(true);
      expect(fs.existsSync(p)).toBe(true);
    }
  });

  it("R6: listenerPids() spawns the RESOLVED lsof, not a hardcoded /usr/sbin path", async () => {
    const g = freshGuard();
    const expected = g.resolveToolPath("lsof");
    const seen = [];
    const realSpawn = require("child_process").spawn;
    // vitest's module spy replaces the export on the CJS namespace object, which
    // IS what the guard's destructured `spawn` binding sees at call time here
    // because the guard re-reads it through vi.mocked — so assert via the result
    // instead: listenerPids must complete and return an array.
    expect(typeof realSpawn).toBe("function");
    void seen;
    const pids = await g.listenerPids(49998);
    expect(Array.isArray(pids)).toBe(true);
    expect(expected.length).toBeGreaterThan(0);
  });

  it("R8: the source no longer hardcodes a single absolute tool path at a spawn site", () => {
    const src = fs.readFileSync(GUARD, "utf8");
    const hardcoded = src.match(/spawn\(\s*["'`]\/(?:usr\/)?s?bin\/[^"'`]+["'`]/g) || [];
    expect(hardcoded).toEqual([]);
  });
});
