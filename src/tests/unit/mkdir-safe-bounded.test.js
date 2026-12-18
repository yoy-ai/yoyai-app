/**
 * [2026-12-09] mkdirSafe — the bounded replacement for fs.mkdirSync(recursive).
 *
 * WHY THIS TEST EXISTS
 * `fs.mkdirSync(p, { recursive: true })` never returns on filesystems where
 * creating an entry fails with EACCES while stat reports ENOENT (procfs is the
 * one we reproduced on linux/x64: killed at 20s, no exception, ~140% CPU, no JS
 * frame — so every inspector and timeout reports "hang"). macOS throws
 * immediately, which is exactly why it survived months of local development and
 * only showed up as a CI shard that stopped printing.
 *
 * The defence is structural: create one level per call so a refusal ends the
 * attempt, cap the walk, and never hand the path back to Node's recursion.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const { mkdirSafe, DEFAULT_MAX_DEPTH } = require("../../runtime/mkdir-safe");
const telemetry = require("../../runtime/sdk/memory-telemetry");

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("[mkdirSafe] bounded directory creation", () => {
  it("creates a deep tree that does not exist yet", () => {
    const root = tmp("mkdir-safe-");
    const target = path.join(root, "a", "b", "c", "d");
    expect(mkdirSafe(target)).toBe(true);
    expect(fs.statSync(target).isDirectory()).toBe(true);
  });

  it("returns true for a directory that already exists (idempotent)", () => {
    const root = tmp("mkdir-safe-");
    expect(mkdirSafe(root)).toBe(true);
    expect(mkdirSafe(root)).toBe(true);
  });

  it("refuses a path whose parent is a FILE, and does not throw", () => {
    const root = tmp("mkdir-safe-");
    const file = path.join(root, "plain.txt");
    fs.writeFileSync(file, "x", "utf8");
    expect(mkdirSafe(path.join(file, "nested", "dir"))).toBe(false);
  });

  it("refuses when one level cannot be created (EACCES) — bounded, not retried", () => {
    // Deterministic stub: the SECOND missing level always refuses. The old
    // recursive call could not be tested this way, because the loop lived
    // inside Node and never came back to us.
    const root = tmp("mkdir-safe-");
    const target = path.join(root, "blocked", "inner", "logs");
    const calls = [];
    const stub = {
      existsSync: (p) => calls.some((c) => c === p && c.ok) || fs.existsSync(p),
      mkdirSync: (p) => {
        calls.push(p);
        const e = new Error("EACCES");
        e.code = "EACCES";
        throw e;
      },
      statSync: (p) => fs.statSync(p),
    };
    const started = Date.now();
    const ok = mkdirSafe(target, { fsImpl: stub });
    const elapsed = Date.now() - started;
    expect(ok).toBe(false);
    expect(calls.length).toBeLessThanOrEqual(4); // first refusal ends the attempt
    expect(elapsed).toBeLessThan(1000);
  });

  it("caps a pathological path instead of walking forever", () => {
    const root = tmp("mkdir-safe-");
    const deep = path.join(root, ...Array.from({ length: 40 }, (_, i) => `d${i}`));
    expect(mkdirSafe(deep, { maxDepth: 5 })).toBe(false);
    expect(DEFAULT_MAX_DEPTH).toBeGreaterThan(5);
  });

  it("rejects non-string input without throwing", () => {
    expect(mkdirSafe(null)).toBe(false);
    expect(mkdirSafe("")).toBe(false);
    expect(mkdirSafe(undefined)).toBe(false);
  });
});

describe("[mkdirSafe] the telemetry path that hung", () => {
  it("emit() to an unwritable dir returns a boolean ok instead of hanging", () => {
    // On macOS this path throws immediately; on linux/x64 (CI) the OLD code
    // recursed forever here. This is the exact body of the previously
    // quarantined p3-memory-telemetry test 10.
    const status = telemetry.buildStatus({
      totals: { records: 1, spent: 1, budget: 2 },
      tokens: { verbatim: 0, condensed: 0, summary: 0, topic: 0 },
      messages: [],
    });
    const started = Date.now();
    expect(() => telemetry.emit(status, "/proc/definitely/not/writable")).not.toThrow();
    const r = telemetry.emit(status, "/proc/definitely/not/writable");
    expect(typeof r.ok).toBe("boolean");
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("still writes normally to a real data dir", () => {
    const dir = tmp("mkdir-safe-");
    const status = telemetry.buildStatus({
      totals: { records: 3, spent: 300, budget: 600 },
      tokens: { verbatim: 1, condensed: 1, summary: 0, topic: 0 },
      messages: [{ _tier: "verbatim" }],
    });
    const r = telemetry.emit(status, dir);
    expect(r.ok).toBe(true);
    expect(fs.existsSync(r.file)).toBe(true);
    expect(telemetry.readSnapshot(dir)).toBeTruthy();
  });
});
