/**
 * G3 tests — Context Window Registry + Working-Set Compiler (+ token estimator)
 *
 * Proves the core design intent:
 *   - Context window resolved DYNAMICALLY per model (not a hardcoded constant)
 *   - A bigger real window packs MORE units automatically
 *   - Dependency chains are respected
 *   - Live observation overrides the static table
 */
const { ContextWindowRegistry, CONSERVATIVE_DEFAULT } = require("../../runtime/ame/context-window-registry");
const { WorkingSetCompiler } = require("../../runtime/ame/working-set-compiler");
const { estimateTokens } = require("../../runtime/ame/token-estimator");

describe("G3 — token-estimator", () => {
  it("returns 0 for empty input", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens(null)).toBe(0);
    expect(estimateTokens(undefined)).toBe(0);
  });

  it("counts CJK densely (~1 token/char)", () => {
    const t = estimateTokens("你好世界");
    expect(t).toBeGreaterThanOrEqual(4);
    expect(t).toBeLessThanOrEqual(8);
  });

  it("counts English words reasonably", () => {
    const t = estimateTokens("the quick brown fox jumps over the lazy dog");
    expect(t).toBeGreaterThanOrEqual(9);
    expect(t).toBeLessThanOrEqual(30);
  });

  it("is monotonic — longer text never estimates fewer tokens", () => {
    const a = estimateTokens("hello world");
    const b = estimateTokens("hello world this is a much longer sentence");
    expect(b).toBeGreaterThan(a);
  });
});

describe("G3 — ContextWindowRegistry resolution", () => {
  it("resolves an exact model id", () => {
    const r = new ContextWindowRegistry();
    const res = r.resolve("gemini-2.5-pro");
    expect(res.window).toBe(1000000);
    expect(res.confidence).toBe("exact");
  });

  it("resolves by provider family when id is not exact", () => {
    const r = new ContextWindowRegistry();
    const res = r.resolve("claude-sonnet-9-unknown");
    expect(res.window).toBe(200000);
    expect(res.confidence).toBe("family");
  });

  it("falls back conservatively for unknown models (never guesses high)", () => {
    const r = new ContextWindowRegistry();
    const res = r.resolve("totally-made-up-model-xyz");
    expect(res.window).toBe(CONSERVATIVE_DEFAULT);
    expect(res.confidence).toBe("conservative");
  });

  it("handles empty / missing model id conservatively", () => {
    const r = new ContextWindowRegistry();
    expect(r.resolve("").confidence).toBe("conservative");
    expect(r.resolve(undefined).confidence).toBe("conservative");
  });

  it("live observation overrides the static table", () => {
    const r = new ContextWindowRegistry();
    expect(r.resolve("glm-5.3").window).toBe(1000000);
    r.updateObservedContext("glm-5.3", 256000);
    const res = r.resolve("glm-5.3");
    expect(res.window).toBe(256000);
    expect(res.confidence).toBe("observed");
  });

  it("rejects garbage observations (0 / negative / tiny)", () => {
    const r = new ContextWindowRegistry();
    expect(r.updateObservedContext("glm-5.3", 0)).toBeNull();
    expect(r.updateObservedContext("glm-5.3", -5)).toBeNull();
    expect(r.updateObservedContext("glm-5.3", 500)).toBeNull();
    // table value untarnished
    expect(r.resolve("glm-5.3").window).toBe(1000000);
  });

  it("usableInputBudget = window − reserve − margin", () => {
    const r = new ContextWindowRegistry();
    const usable = r.usableInputBudget("gemini-2.5-pro", { outputReserve: 8192, safetyMargin: 8000 });
    expect(usable).toBe(1000000 - 8192 - 8000);
  });
});

describe("G3 — WorkingSetCompiler dynamic packing", () => {
  function mission(n, opts = {}) {
    const units = [];
    for (let i = 1; i <= n; i++) {
      units.push({
        id: `u${String(i).padStart(3, "0")}`,
        title: opts.title || `unit ${i}`,
        status: "pending",
        dependsOn: [],
      });
    }
    return { objective: "Ship the thing", units };
  }

  it("a bigger real window packs MORE units (the core intent)", () => {
    const c = new WorkingSetCompiler();
    // 4000 units so the smaller window genuinely cannot fit them all
    // (glm-5.3 raised to 1M on 2026-11-09 per Boss directive, so the
    //  small-window control is now gpt-4o, a true 128K model)
    const small = c.compile(mission(4000), { modelId: "gpt-4o" }); // 128k
    const large = c.compile(mission(4000), { modelId: "gemini-2.5-pro" }); // 1M
    expect(large.unitIds.length).toBeGreaterThan(small.unitIds.length);
    // the ~8x window should pack dramatically more (well over 3x)
    expect(large.unitIds.length).toBeGreaterThan(small.unitIds.length * 3);
    expect(large.unitIds.length).toBeLessThanOrEqual(4000);
  });

  it("never exceeds the usable budget", () => {
    const c = new WorkingSetCompiler();
    const r = c.compile(mission(500, { title: "x".repeat(50) }), { modelId: "glm-5.3" });
    expect(r.estimatedTokens).toBeLessThanOrEqual(r.usable);
    expect(r.overflow).toBe(false);
  });

  it("respects dependency chains (skips units whose deps are not DONE)", () => {
    const c = new WorkingSetCompiler();
    const m = {
      objective: "chain",
      units: [
        { id: "a", title: "a", status: "done", dependsOn: [] },
        { id: "b", title: "b", status: "pending", dependsOn: ["a"] }, // runnable
        { id: "c", title: "c", status: "pending", dependsOn: ["d"] }, // NOT runnable (d pending)
        { id: "d", title: "d", status: "pending", dependsOn: [] }, // runnable
      ],
    };
    const r = c.compile(m, { modelId: "gemini-2.5-pro" });
    expect(r.unitIds).toContain("b");
    expect(r.unitIds).toContain("d");
    expect(r.unitIds).not.toContain("c"); // dep d not done → not runnable as a chain tail
  });

  it("skips done/review/parked/blocked units", () => {
    const c = new WorkingSetCompiler();
    const m = {
      objective: "o",
      units: [
        { id: "a", title: "a", status: "done" },
        { id: "b", title: "b", status: "review" },
        { id: "c", title: "c", status: "parked" },
        { id: "d", title: "d", status: "blocked" },
        { id: "e", title: "e", status: "pending" },
      ],
    };
    const r = c.compile(m, { modelId: "gemini-2.5-pro" });
    expect(r.unitIds).toEqual(["e"]);
  });

  it("returns no runnable units when all are terminal", () => {
    const c = new WorkingSetCompiler();
    const m = { objective: "o", units: [{ id: "a", title: "a", status: "done" }] };
    const r = c.compile(m, { modelId: "glm-5.3" });
    expect(r.unitIds.length).toBe(0);
    expect(r.overflow).toBe(false);
  });

  it("includes a single oversized unit alone (so the session still progresses)", () => {
    const c = new WorkingSetCompiler({ fixedOverhead: 100, safetyMargin: 100 });
    const huge = "字".repeat(5000); // alone exceeds a tiny budget
    const m = { objective: "o", units: [{ id: "a", title: huge, status: "pending" }] };
    const r = c.compile(m, { modelId: "totally-unknown" });
    expect(r.unitIds).toEqual(["a"]);
  });
});
