/**
 * Cost-aware tier ranking in SmartRouter (Gap B).
 *
 * requirementsFor() has always declared a per-tier `prefer`
 * (cheapest | balanced | capable | strongest) — but nothing consumed it, so the
 * router never looked at price. These tests pin the new contract:
 *   1. SIMPLE + priority puts a PRICED model first → a materiality-cheaper CAPABLE
 *      model is promoted and the reason says +cost (observable, not silent),
 *   2. autoTier.costAware === false → the declared order is untouched (kill switch),
 *   3. COMPLEX → capability wins; price never trades away a required capability,
 *   4. a trivial saving does not displace the user's pick (materiality gate),
 *   5. no key is ever dropped — the reorder is a permutation.
 *
 * Every price below is the REAL registry value (guarded by the last test).
 */
import { describe, it, expect } from "vitest";
import { SmartRouter } from "../../chatroom/smart-router.js";
import RegistryLoader from "../../ai/registry-loader.js";

const free = { provider: "zai", model: "glm-4.7-flash", key: "sk-test-free-000000000001", name: "free" };
const flash = { provider: "deepseek", model: "deepseek-flash", key: "sk-test-flash-000000000002", name: "flash" };
const mid = { provider: "zai", model: "glm-4.7", key: "sk-test-mid-000000000003", name: "mid" };

const hardTask = "幫我分析呢個架構嘅問題，點解會慢？";

describe("SmartRouter cost-aware ranking", () => {
  it("promotes a free capable model on a SIMPLE task and reports +cost", () => {
    // priority says deepseek-flash first (0.3/1.2), but the greeting needs no reasoning
    // and zai/glm-4.7-flash is free → the free key takes the turn.
    const r = new SmartRouter().resolve([flash, free], { priorityList: ["deepseek:0", "zai:0"] }, "hi");
    expect(r.tier).toBe("SIMPLE");
    expect(r.orderedKeys[0].provider).toBe("zai");
    expect(r.reason).toContain("+cost");
    expect(r.orderedKeys.length).toBe(2); // permutation, never a filter
  });

  it("honours autoTier.costAware=false — the declared order stays", () => {
    const r = new SmartRouter().resolve(
      [flash, free],
      { priorityList: ["deepseek:0", "zai:0"], autoTier: { enabled: true, costAware: false } },
      "hi",
    );
    expect(r.orderedKeys[0].provider).toBe("deepseek");
    expect(r.reason).not.toContain("+cost");
  });

  it("never trades a required capability for price (COMPLEX keeps the reasoning key)", () => {
    const r = new SmartRouter().resolve([free, flash], { priorityList: ["zai:0", "deepseek:0"] }, hardTask);
    expect(r.tier).toBe("COMPLEX");
    expect(r.orderedKeys[0].provider).toBe("deepseek");
    expect(r.reason).not.toContain("+cost");
  });

  it("does not displace the user's pick for a saving that is not material", () => {
    // zai/glm-4.7 blended = 0.6 + 2.2/3 = 1.3333 ; deepseek-flash = 0.7
    // 0.7 > 1.3333 * 0.5 (0.667) → the gap is not >= 2x, so the declared order stands.
    const r = new SmartRouter().resolve([mid, flash], { priorityList: ["zai:0", "deepseek:0"] }, "hi");
    expect(r.orderedKeys[0].provider).toBe("zai");
    expect(r.reason).not.toContain("+cost");
  });

  it("fixture prices are the real registry values (guards a stale fixture)", () => {
    const f = RegistryLoader.getModel("zai", "glm-4.7-flash");
    const fl = RegistryLoader.getModel("deepseek", "deepseek-flash");
    const m = RegistryLoader.getModel("zai", "glm-4.7");
    expect(f).toBeTruthy();
    expect(fl).toBeTruthy();
    expect(m).toBeTruthy();
    expect(f.costIn).toBe(0); // free, and still a real price
    expect(f.capabilities.reasoning).toBe(false);
    expect(fl.capabilities.reasoning).toBe(true);
    const blended = (x) => x.costIn + x.costOut / 3;
    expect(blended(fl)).toBeGreaterThan(0);
    // 0.7 > 1.3333 * 0.5 (0.667): the gap is NOT >= 2x, which is exactly why the
    // "not material" test above must leave the declared order alone.
    expect(blended(fl)).toBeGreaterThan(blended(m) * 0.5);
    expect(blended(f)).toBe(0); // free is a real price, not a missing one
  });
});
