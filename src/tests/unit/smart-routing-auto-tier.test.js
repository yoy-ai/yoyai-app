/**
 * Opt-in content-aware tier ranking in SmartRouter.resolve().
 *
 * The router used to be blind to the message: whatever the user asked, the
 * priorityList decided. These tests pin the contract of the new (opt-in) path:
 *   1. default — no flag → the order is EXACTLY the declared priority (no silent change),
 *   2. autoTier.enabled + a hard task → a reasoning-capable key is promoted,
 *   3. autoTier.enabled + a greeting → nothing is promoted (no cheap-model roulette),
 *   4. enabled but no task text → order untouched.
 */
import { describe, it, expect } from "vitest";
import { SmartRouter } from "../../chatroom/smart-router.js";
import RegistryLoader from "../../ai/registry-loader.js";

const keys = [
  { provider: "zai", model: "glm-4.7-flash", key: "sk-test-weak-000000000001", name: "weak" },
  { provider: "deepseek", model: "deepseek-flash", key: "sk-test-strong-000000000002", name: "strong" },
];
const routing = { priorityList: ["zai:0", "deepseek:0"] };
const hardTask = "幫我分析呢個架構嘅問題，點解會慢？";

describe("SmartRouter autoTier ranking", () => {
  it("does not reorder when the user explicitly disables it (autoTier.enabled=false)", () => {
    const r = new SmartRouter().resolve(keys, { ...routing, autoTier: { enabled: false } }, hardTask);
    expect(r.orderedKeys[0].provider).toBe("zai");
    expect(r.tier).toBeUndefined();
  });

  it("is ON by default — a complex task promotes a reasoning key with no flag set", () => {
    const r = new SmartRouter().resolve(keys, routing, hardTask);
    expect(r.orderedKeys[0].provider).toBe("deepseek");
    expect(r.tier).toBe("COMPLEX");
  });

  it("promotes a reasoning-capable key when enabled and the task is complex", () => {
    const r = new SmartRouter().resolve(keys, { ...routing, autoTier: { enabled: true } }, hardTask);
    expect(r.orderedKeys[0].provider).toBe("deepseek");
    expect(r.tier).toBe("COMPLEX");
    expect(r.reason).toContain("+tier:");
    // no key is ever dropped by the re-rank
    expect(r.orderedKeys.length).toBe(keys.length);
  });

  it("leaves the order alone for a greeting (nothing to promote)", () => {
    const r = new SmartRouter().resolve(keys, { ...routing, autoTier: { enabled: true } }, "hi");
    expect(r.orderedKeys[0].provider).toBe("zai");
  });

  it("leaves the order alone when enabled but no task text arrived", () => {
    const r = new SmartRouter().resolve(keys, { ...routing, autoTier: { enabled: true } }, "");
    expect(r.orderedKeys[0].provider).toBe("zai");
  });

  it("no task text at all → reason stays the plain 'priority' (non-relay callers unchanged)", () => {
    // TaskQueue / scheduler callers omit the 3rd arg entirely. With autoTier ON by
    // default they must still see the pre-autoTier contract: reason 'priority',
    // no tier key. (Regression: CI red on PR #5500 — chatroom-scheduler.test.js.)
    const r = new SmartRouter().resolve(keys, routing);
    expect(r.reason).toBe("priority");
    expect(r.tier).toBeUndefined();
    const blank = new SmartRouter().resolve(keys, routing, "   ");
    expect(blank.reason).toBe("priority");
    expect(blank.tier).toBeUndefined();
  });

  it("fixture models really are different in the registry (guards a stale fixture)", () => {
    const weak = RegistryLoader.getModel("zai", "glm-4.7-flash");
    const strong = RegistryLoader.getModel("deepseek", "deepseek-flash");
    expect(weak).toBeTruthy();
    expect(strong).toBeTruthy();
    expect(weak.capabilities.reasoning).toBe(false);
    expect(strong.capabilities.reasoning).toBe(true);
  });
});
