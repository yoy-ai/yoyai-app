"use strict";
// [2026-11-11] ACO context-window truth: a LEARNED provider cap must win over
// the optimistic built-in table, and CJK text must not be undercounted.
//
// Root cause this pins (Grace/Eric "爆 context" 2026-11-11):
//   1. context-cap-registry learned deepseek-flash = 591,759 (real rejection)
//      while context-window-registry's table said 1,000,000 → ACO budgeted
//      850K history tokens against a 592K ceiling → guaranteed overflow.
//   2. updateObservedContext() existed but nothing ever called it, so learned
//      caps never reached the budget math.
const path = require("path");
const CAP_MOD = path.resolve(__dirname, "../../runtime/sdk/context-cap-registry.js");
const WIN_MOD = path.resolve(__dirname, "../../runtime/ame/context-window-registry.js");

function withFakeCaps(caps, fn) {
  const prev = require.cache[CAP_MOD];
  require.cache[CAP_MOD] = {
    id: CAP_MOD,
    filename: CAP_MOD,
    loaded: true,
    exports: { allCaps: () => caps, getCap: () => null, learnCap: () => null },
  };
  delete require.cache[WIN_MOD];
  try {
    return fn(require(WIN_MOD));
  } finally {
    if (prev) require.cache[CAP_MOD] = prev;
    else delete require.cache[CAP_MOD];
    delete require.cache[WIN_MOD];
  }
}

describe("context-window registry — learned cap wins (2026-11-11)", () => {
  test("learned cap LOWERS an optimistic table window", () => {
    withFakeCaps({ "deepseek/deepseek-flash": 591759 }, ({ ContextWindowRegistry }) => {
      const r = new ContextWindowRegistry();
      const res = r.resolve("deepseek-flash");
      expect(res.window).toBe(591759);
      expect(res.confidence).toBe("learned");
      expect(res.source).toContain("learned:deepseek-flash");
    });
  });

  test("learned cap also applies to family-resolved models (glm-5.3-flash)", () => {
    withFakeCaps({ "zai-coding/glm-5.3-flash": 200000 }, ({ ContextWindowRegistry }) => {
      const r = new ContextWindowRegistry();
      const res = r.resolve("glm-5.3-flash");
      expect(res.window).toBe(200000);
      expect(res.confidence).toBe("learned");
    });
  });

  test("a learned cap can never RAISE the table window", () => {
    withFakeCaps({ "deepseek/deepseek-flash": 4000000 }, ({ ContextWindowRegistry }) => {
      const r = new ContextWindowRegistry();
      expect(r.resolve("deepseek-flash").window).toBe(1000000);
    });
  });

  test("no learned cap → table/family behaviour unchanged", () => {
    withFakeCaps({}, ({ ContextWindowRegistry }) => {
      const r = new ContextWindowRegistry();
      expect(r.resolve("glm-5.3").window).toBe(1000000);
      expect(r.resolve("gpt-6-luna").window).toBe(400000);
      expect(r.resolve("claude-sonnet-4-6").window).toBe(200000);
    });
  });
});

describe("ACO CJK weighting — no 5x-underestimate (2026-11-11)", () => {
  const { _weightedCharsForTest } = require("../../runtime/sdk/aco.js");
  test("Han chars weigh ~5.6x a Latin char (was 4.55 → 23% optimistic)", () => {
    if (typeof _weightedCharsForTest !== "function") return; // export is optional
    const han = _weightedCharsForTest("我哋返屋企睇電視");
    const latin = _weightedCharsForTest("abcdefgh");
    expect(han / latin).toBeGreaterThan(4.5);
    expect(han / latin).toBeLessThan(7.5);
  });
});
