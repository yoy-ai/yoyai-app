/**
 * Model registry — legacy alias provider blocks must not serve stale pricing.
 *
 * THE DEFECT (registry audit 2026-12-13, Fay — main 2d90ddd59):
 *   `ai-model-registry.json` ships a `zai` block (canonical, priced, verified
 *   2026-12-01) AND a legacy `zai-coding` block for the same models on a
 *   different endpoint baseUrl. normalizeProvider() keeps them as distinct keys
 *   (unlike the zhipu/z.ai fold), so asking for the alias block BY NAME —
 *   getModelsByProvider("zai-coding"), getModel("zai-coding", id) — returned the
 *   legacy copy with data that contradicts canonical:
 *
 *     zai-coding/glm-5.3-flash    costIn/costOut MISSING  (canonical 0.15 / 0.5)
 *     zai-coding/glm-5.3-flashx   costIn/costOut MISSING  (canonical 0.37 / 1.25)
 *     zai-coding/glm-5.3           contextWindow 1048576  (canonical 1000000)
 *     zai-coding/glm-5.3-flash     contextWindow 1048576  (canonical 1000000)
 *     zai-coding/*                 costUnit "unknown"     (canonical per_1m_tokens)
 *
 * WHY IT MATTERS: cost display, ACO context budgeting and the model picker read
 * these records. An "unknown" unit with no costIn renders as unpriced, and a
 * 1048576 window budgets ~48k more tokens than the endpoint actually accepts —
 * a launched user on the coding plan gets a wrong price and a possible 400.
 *
 * THE FIX: reconcileAliasBlocks() runs once at load — the canonical block wins
 * every field it DEFINES (pricing + window fields outright), the alias block
 * only fills gaps, and nothing is deleted (alias-only fields survive).
 */
import { describe, expect, it } from "vitest";
import {
  getModel,
  getModelsByProvider,
  invalidateCache,
  loadRegistry,
  reconcileAliasBlocks,
} from "../../ai/registry-loader.js";

const canon = () => {
  invalidateCache();
  return loadRegistry();
};

describe("model registry: legacy alias block staleness (zai-coding -> zai)", () => {
  it("zai-coding/glm-5.3-flash carries canonical pricing (regression: costIn/costOut undefined)", () => {
    const reg = canon();
    const alias = reg.providers["zai-coding"].models["glm-5.3-flash"];
    const canonical = reg.providers["zai"].models["glm-5.3-flash"];
    expect(canonical.costIn).toBe(0.15);
    expect(alias.costIn).toBe(0.15);
    expect(alias.costOut).toBe(0.5);
  });

  it("zai-coding/glm-5.3-flashx carries canonical pricing (regression: costIn/costOut undefined)", () => {
    const reg = canon();
    const alias = reg.providers["zai-coding"].models["glm-5.3-flashx"];
    expect(alias.costIn).toBe(0.37);
    expect(alias.costOut).toBe(1.25);
  });

  it("every zai-coding costUnit matches canonical — no 'unknown' where canonical is real", () => {
    const reg = canon();
    for (const [id, alias] of Object.entries(reg.providers["zai-coding"].models)) {
      const canonical = reg.providers["zai"].models[id];
      if (!canonical) continue;
      if (canonical.costUnit) expect(alias.costUnit, id).toBe(canonical.costUnit);
    }
  });

  it("zai-coding contextWindow equals canonical (regression: 1048576 vs 1000000)", () => {
    const reg = canon();
    for (const [id, alias] of Object.entries(reg.providers["zai-coding"].models)) {
      const canonical = reg.providers["zai"].models[id];
      if (!canonical?.contextWindow) continue;
      expect(alias.contextWindow, id).toBe(canonical.contextWindow);
    }
  });

  it("public read paths serve reconciled data, not the raw stale block", () => {
    const viaProvider = getModelsByProvider("zai-coding").find((m) => m.modelId === "glm-5.3-flash");
    expect(viaProvider).toBeTruthy();
    expect(viaProvider.costIn).toBe(0.15);
    const viaGet = getModel("zai-coding", "glm-5.3-flash");
    expect(viaGet.costIn).toBe(0.15);
  });

  it("is lossless: alias-only fields survive reconciliation", () => {
    const reg = canon();
    const legal = reg.providers["zai-coding"].models["glm-5.3-flashx-legal"];
    expect(legal.maxOutput).toBe(131072);
  });

  it("does not invent fields on models absent from canonical", () => {
    const providers = {
      zai: { models: { "m-1": { costIn: 1, costOut: 2 } } },
      "zai-coding": { models: { "only-here": { label: "X" } } },
    };
    reconcileAliasBlocks(providers);
    expect(providers["zai-coding"].models["only-here"]).toEqual({ label: "X" });
  });

  it("is safe on missing/odd provider shapes (no throw)", () => {
    expect(() => reconcileAliasBlocks(undefined)).not.toThrow();
    expect(() => reconcileAliasBlocks({})).not.toThrow();
    expect(() => reconcileAliasBlocks({ zai: { models: {} }, "zai-coding": { models: {} } })).not.toThrow();
  });
});
