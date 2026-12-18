/**
 * workspace-fs-walk-bounded.test.js — a memory counter must never freeze the app
 *
 * MEASURED DEFECT (2026-11-25, twice in one night):
 *   YOY.getWorkspaceStats() -> _countMemFiles() -> workspace-fs.walk() recursed with NO
 *   depth limit and followed symlinks. A symlink cycle in the user's workspace made the
 *   Electron main process spin at 99.9% CPU indefinitely; every IPC channel and the CDP
 *   endpoint stopped answering, so the app looked dead for 63 minutes.
 *
 * This is app-level: it drives the SHIPPED walker against a real temporary directory that
 * contains a real symlink cycle.
 *
 * Contract:
 *   1. a symlink cycle terminates and does not multiply counts
 *   2. normal trees still count every file (no silent undercount)
 *   3. depth and entry caps exist as explicit bounds
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");

const SRC = path.resolve(__dirname, "../..");
const { walk } = require(path.join(SRC, "ipc/workspace-fs.js"));

function mkTmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "yoy-walk-"));
}

describe("workspace-fs walk is bounded and cycle-safe", () => {
  it("terminates on a symlink cycle instead of spinning forever", () => {
    const root = mkTmp();
    try {
      fs.mkdirSync(path.join(root, "a", "b"), { recursive: true });
      fs.writeFileSync(path.join(root, "a", "one.txt"), "1");
      fs.writeFileSync(path.join(root, "a", "b", "two.txt"), "22");
      // The cycle: a/b/loop -> root
      fs.symlinkSync(root, path.join(root, "a", "b", "loop"), "dir");

      const started = Date.now();
      const files = walk(root, { mode: "files", extensions: [".txt"] });
      const ms = Date.now() - started;

      assert.equal(files, 2, "the two real files must be counted exactly once");
      assert.ok(ms < 2000, `walk must return promptly, took ${ms}ms`);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("still counts a normal tree correctly (no undercount regression)", () => {
    const root = mkTmp();
    try {
      fs.mkdirSync(path.join(root, "x", "y"), { recursive: true });
      for (const p of ["x/1.txt", "x/2.md", "x/y/3.txt", "x/y/4.txt"]) {
        fs.writeFileSync(path.join(root, p), "z");
      }
      assert.equal(walk(root, { mode: "files", extensions: [".txt"] }), 3);
      assert.equal(walk(root, { mode: "files" }), 4);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("exposes explicit depth and entry bounds", () => {
    const src = fs.readFileSync(path.join(SRC, "ipc/workspace-fs.js"), "utf8");
    assert.match(src, /maxDepth = \d+/, "walk() must declare a depth cap");
    assert.match(src, /maxEntries = \d+/, "walk() must declare an entry cap");
    assert.match(src, /visitedReal/, "walk() must keep a visited-real-path set (cycle guard)");
  });
});
