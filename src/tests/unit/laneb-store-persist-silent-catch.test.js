/**
 * [LaneB b37 2026-11-10] Pin tests — learning/session store silent-catch fixes.
 *
 * Pins two fixes against regression (someone re-silencing a catch):
 *   1. failure-patterns._load(): corrupt pattern store counted + warned once;
 *      ENOENT (first run, no store yet) stays silent BY DESIGN; fresh-store
 *      fail-open semantics unchanged (search/stats never throw).
 *   2. cdp-session-store._atomicWrite(): persist failures counted + warned once
 *      (login/session markers must not silently stop surviving restarts);
 *      .bak rotation failure counted separately, best-effort semantics unchanged;
 *      recordAttach/recordOrigin still return normally (fail-open pinned).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function tmpDir(name) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "laneb-b37-" + name + "-"));
  return d;
}

// ── cdp-session-store (single module instance; tests run in order) ─────────
const store = await import("../../tools/cdp-session-store.js");
// logger.warn ultimately sinks to process.stderr.write (see runtime/logger.js
// warn branch) — spy there to observe warn-once behavior regardless of module
// instance boundaries (same technique rationale as laneb-money-path pins).
let warnSpy;
beforeAll(() => {
  warnSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});
afterAll(() => {
  warnSpy.mockRestore();
});

function warns(fragment) {
  return warnSpy.mock.calls.filter((a) => String(a[0]).includes(fragment)).length;
}

describe("[LaneB b37] cdp-session-store persistence visibility", () => {
  it("happy path: zero visibility tax (no counters, no warns, disk state valid)", () => {
    const dir = tmpDir("css-happy");
    const p = path.join(dir, "c.json");
    store._setStorePathForTests(p);
    const last = store.recordAttach({ ok: true }, { profileMode: "real", tabs: 2 });
    expect(last.ok).toBe(true);
    store.recordOrigin("https://a.example.com/x", true);
    const st = store.__laneBStats();
    expect(st.persistFailCount).toBe(0);
    expect(st.rotationFailCount).toBe(0);
    expect(warns("[cdp-session-store]")).toBe(0);
    const onDisk = JSON.parse(fs.readFileSync(p, "utf8"));
    expect(onDisk.origins["https://a.example.com"].loginOk).toBe(true);
  });

  it(".bak rotation failure: counted + warned once, primary write still lands", () => {
    const dir = tmpDir("css-rot");
    const p = path.join(dir, "b.json");
    store._setStorePathForTests(p);
    store.recordAttach({ ok: true }); // p missing → no rotation attempt yet
    fs.mkdirSync(p + ".bak"); // directory → copyFileSync will throw EISDIR
    store.recordAttach({ ok: true });
    const st = store.__laneBStats();
    expect(st.rotationFailCount).toBe(1);
    expect(st.persistFailCount).toBe(0); // rotation stayed best-effort
    expect(warns(".bak rotation failed")).toBe(1);
    // fail-open pinned: the new session state still persisted
    const onDisk = JSON.parse(fs.readFileSync(p, "utf8"));
    expect(onDisk.version).toBe(1);
  });

  it("persist failure: counted + warned once, recordAttach never throws", () => {
    const dir = tmpDir("css-persist");
    const p = path.join(dir, "d.json");
    fs.mkdirSync(p); // store path is a DIRECTORY → rename fails
    store._setStorePathForTests(p);
    let last = null;
    expect(() => {
      last = store.recordAttach({ ok: false, error: "x" });
    }).not.toThrow(); // fail-open pinned
    expect(last.ok).toBe(false);
    store.recordAttach({ ok: true });
    const st = store.__laneBStats();
    expect(st.persistFailCount).toBe(2); // counted every failure...
    expect(warns("persist failed")).toBe(1); // ...but warned exactly once
  });
});

// ── failure-patterns (fresh module per scenario; _load caches _store) ──────
async function freshPatternsMod(envDir) {
  vi.resetModules();
  process.env.YOY_DATA_DIR = envDir;
  return await import("../../tools/failure-patterns.js");
}
afterAll(() => {
  delete process.env.YOY_DATA_DIR;
});

describe("[LaneB b37] failure-patterns corrupt-store visibility", () => {
  it("corrupt pattern store: counted once, fresh-store fail-open (stats/search never throw)", async () => {
    const dir = tmpDir("fp-corrupt");
    fs.mkdirSync(path.join(dir, "system"), { recursive: true });
    fs.writeFileSync(path.join(dir, "system", "failure-patterns.json"), "{corrupt json!!");
    const mod = await freshPatternsMod(dir);
    expect(() => mod.getStats()).not.toThrow();
    expect(mod.__laneBStats().corruptLoadCount).toBe(1);
    mod.getStats(); // cached store — counter must not inflate on repeat reads
    expect(mod.__laneBStats().corruptLoadCount).toBe(1);
    const res = mod.search("anything"); // fresh store is empty
    expect(res.matchCount).toBe(0);
    expect(res.patterns.length).toBe(0);
  });

  it("ENOENT (first run, no store yet): silent BY DESIGN — no counter", async () => {
    const dir = tmpDir("fp-enoent"); // empty dir, no store file
    const mod = await freshPatternsMod(dir);
    expect(() => mod.getStats()).not.toThrow();
    expect(mod.__laneBStats().corruptLoadCount).toBe(0);
  });

  it("happy path: valid store loads real data — zero visibility tax", async () => {
    const dir = tmpDir("fp-happy");
    fs.mkdirSync(path.join(dir, "system"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "system", "failure-patterns.json"),
      JSON.stringify({ patterns: [], stats: { totalIngested: 42, totalRecovered: 7 } }),
    );
    const mod = await freshPatternsMod(dir);
    expect(mod.getStats().totalIngested).toBe(42); // file actually read
    expect(mod.__laneBStats().corruptLoadCount).toBe(0);
  });
});
