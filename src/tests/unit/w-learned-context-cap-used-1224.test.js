"use strict";
/**
 * w-learned-context-cap-used-1224 — [2026-12-24 ROOT FIX]
 *
 * B2 learned the real ceiling when a provider rejected context_length_exceeded
 * (contextCapRegistry.learnCap ≈ 0.9 × sent tokens) — but nothing consumed it.
 * The registry window (1M) kept winning, so the next turn re-sent the same
 * oversized history: Brian had 27 context-overflow stops, each "learned" line
 * followed by the same 780k-token payload again.
 *
 * cacheContextWindow now takes min(registry window, learned cap).
 */
const capReg = require("../../runtime/sdk/context-cap-registry");
const { cacheContextWindow } = require("../../runtime/sdk/context-window-cache");

describe("learned context cap is actually used", () => {
  beforeEach(() => capReg._reset());
  afterEach(() => capReg._reset());

  it("clamps the resolved window to the learned cap", () => {
    capReg.learnCap("deepseek", "deepseek-flash", 700_000); // → 630,000
    const agent = {};
    cacheContextWindow(agent, "deepseek-flash", "deepseek-flash", "deepseek");
    expect(agent._contextWindow).toBe(630_000);
    expect(agent._contextWindowSource).toBe("registry-loader+learned-cap");
  });

  it("never raises the window above the registry value", () => {
    capReg.learnCap("deepseek", "deepseek-flash", 5_000_000); // 4.5M > registry
    const agent = {};
    cacheContextWindow(agent, "deepseek-flash", "deepseek-flash", "deepseek");
    expect(agent._contextWindow).toBeLessThanOrEqual(1_048_576);
    expect(String(agent._contextWindowSource)).not.toContain("learned-cap");
  });

  it("no learned cap → unchanged registry behaviour", () => {
    const agent = {};
    cacheContextWindow(agent, "deepseek-flash", "deepseek-flash", "deepseek");
    expect(agent._contextWindow).toBeGreaterThan(0);
    expect(String(agent._contextWindowSource)).not.toContain("learned-cap");
  });

  it("run-inner passes the provider so the cap lookup can match the key", () => {
    const fs = require("fs");
    const path = require("path");
    const src = fs.readFileSync(path.join(__dirname, "..", "..", "..", "src/runtime/sdk/agent-run-inner.js"), "utf8");
    expect(src).toMatch(/cacheContextWindow\(this, model, modelName, provider\)/);
  });
});
