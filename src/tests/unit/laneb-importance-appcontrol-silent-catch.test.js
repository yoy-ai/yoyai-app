/**
 * [LaneB b17 2026-11-09] Pin tests — importance-scorer + app-control-inject
 * silent-catch fixes (Bible §5).
 *
 * Pins two fixes against regression (someone re-silencing a catch):
 *   1. ImportanceScorer.scoreMessage(): AI scoring throw → regex fallback
 *      (fail-open unchanged) + counter increments + warn exactly once.
 *   2. makeInjectAppControl(): dynamic-registry throw → no use_app injected
 *      (fail-open unchanged) + counter increments + warn exactly once.
 *
 * Zero visibility tax: healthy paths must not warn and must not count.
 * Fail-open values are pinned — a "fix" that changes them is a bug.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const sdkDir = path.resolve(process.cwd(), "src/runtime/sdk");

// Fresh module state per group so the warn-once latch is deterministic.
function freshImport(rel) {
  const resolved = require_.resolve(path.join(sdkDir, rel));
  delete require_.cache[resolved];
  return require_(resolved);
}

describe("[LaneB b17] importance-scorer AI-downgrade visibility", () => {
  let mod, warns;
  beforeEach(() => {
    mod = freshImport("importance-scorer.js");
    warns = [];
    vi.spyOn(console, "warn").mockImplementation((...a) => warns.push(a.join(" ")));
  });
  afterEach(() => vi.restoreAllMocks());

  it("T1 fail-open pin: AI throw still yields a regex-based numeric score", async () => {
    const s = new mod.ImportanceScorer();
    s.setGenerativeService({
      scoreImportance: async () => {
        throw new Error("model down");
      },
    });
    const r = await s.scoreMessage({ content: "決定咗：用方案 B，即刻做", turnIndex: 0, totalTurns: 2 });
    expect(typeof r.score).toBe("number");
    expect(r.score).toBeGreaterThan(0);
    expect(r.score).toBeLessThanOrEqual(1);
  });

  it("T2 counter counts every failure, warn fires exactly once", async () => {
    const s = new mod.ImportanceScorer();
    s.setGenerativeService({
      scoreImportance: async () => {
        throw new Error("boom");
      },
    });
    await s.scoreMessage({ content: "hello", turnIndex: 0, totalTurns: 1 });
    await s.scoreMessage({ content: "again", turnIndex: 0, totalTurns: 1 });
    expect(mod.__laneBCounters.count).toBe(2);
    expect(warns.filter((w) => w.includes("[ImportanceScorer]"))).toHaveLength(1);
  });

  it("T3 zero visibility tax: healthy AI scoring never counts nor warns", async () => {
    const s = new mod.ImportanceScorer();
    s.setGenerativeService({ scoreImportance: async () => 8 });
    await s.scoreMessage({ content: "important decision", turnIndex: 0, totalTurns: 2 });
    expect(mod.__laneBCounters.count).toBe(0);
    expect(warns).toHaveLength(0);
  });
});

describe("[LaneB b17] app-control-inject registry-failure visibility", () => {
  let mod, warns;
  beforeEach(() => {
    mod = freshImport("app-control-inject.js");
    warns = [];
    // logger.warn writes straight to process.stderr (logger.js:111),
    // so console.warn spies never see it — intercept the real sink.
    const realWrite = process.stderr.write.bind(process.stderr);
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      warns.push(String(chunk));
      return true;
    });
    void realWrite;
    // Route the lazy require("./dynamic-registry") to a throwing stub.
    const resolved = require_.resolve(path.join(sdkDir, "dynamic-registry.js"));
    const real = require_.cache[resolved];
    delete require_.cache[resolved];
    require_.cache[resolved] = { id: resolved, loaded: true, exports: null };
    return () => {
      if (real) require_.cache[resolved] = real;
    };
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("T4 fail-open pin: registry throw injects nothing, injected log stays empty", () => {
    const tools = {};
    const injected = [];
    expect(() => mod.makeInjectAppControl(tools, injected)()).not.toThrow();
    expect(tools.use_app).toBeUndefined();
    expect(injected).toHaveLength(0);
  });

  it("T5 counter counts, warn fires exactly once across repeated failures", () => {
    const cleanup = void 0;
    try {
      mod.makeInjectAppControl({}, [])();
      mod.makeInjectAppControl({}, [])();
      expect(mod.__laneBCounters.count).toBe(2);
      expect(warns.filter((w) => w.includes("app-control injection failed"))).toHaveLength(1);
    } finally {
      void cleanup;
    }
  });

  it("T6 zero visibility tax: healthy registry path never counts nor warns", () => {
    vi.resetModules();
    // Rebuild module graph with the REAL dynamic-registry restored.
    for (const k of Object.keys(require_.cache)) delete require_.cache[k];
    const fresh = freshImport("app-control-inject.js");
    const tools = {};
    const injected = [];
    fresh.makeInjectAppControl(tools, injected)();
    expect(fresh.__laneBCounters.count).toBe(0);
    expect(warns).toHaveLength(0);
  });
});
