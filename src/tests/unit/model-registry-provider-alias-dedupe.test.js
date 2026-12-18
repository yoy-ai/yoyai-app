/**
 * Model registry — provider-alias collisions must not produce duplicate models.
 *
 * THE DEFECT (found by registry audit 2026-12-13, Fay):
 *   `ai-model-registry.json` ships BOTH a `zai` block (34 models, priced, lastVerified 2026-12-01)
 *   and a legacy `zai-coding` block (5 of the same models, lastVerified 2026-08-23, most costs
 *   undefined). `normalizeProvider()` deliberately folds `zai-coding` -> `zai` because it is the same
 *   endpoint/models, billed under a coding plan.
 *
 *   But `_loadJsonRegistry()` pushed one flat record per JSON entry, so every model present in both
 *   blocks became TWO records with the SAME `provider/providerModelId`. Observed on main de2ed1738:
 *   378 records, 5 duplicate ids —
 *     zai/glm-5.3, zai/glm-5.3-flash, zai/glm-5.3-flashx, zai/glm-5.4, zai/glm-5.3-flashx-legal
 *
 * WHY IT MATTERS (not cosmetic):
 *   The duplicates disagreed on real fields, so which copy a user saw depended on object iteration
 *   order — e.g. glm-5.3 contextWindow 1,000,000 (zai) vs 1,048,576 (zai-coding);
 *   glm-5.3-flashx costIn 0.37 / costOut 1.25 (zai) vs undefined (zai-coding);
 *   glm-5.3-flash uiPlacement.mainApiSelectable true (zai) vs false (zai-coding).
 *   Any `models.find(...)` by id was also ambiguous.
 *
 * THE FIX (this branch): collapse alias collisions at load time into ONE record.
 *   Precedence is deterministic — the CANONICAL block (the one whose key already equals the
 *   normalized provider, i.e. `zai`) wins every field it defines; the alias block only FILLS GAPS.
 *   This preserves the newer, priced, more-verified data and loses nothing.
 *   The JSON itself is NOT rewritten (Boss update rules: never mass-overwrite a provider block).
 *
 * NOTE ON THE RECORD SCHEMA: `_loadJsonRegistry()` intentionally projects each JSON entry onto a
 * fixed flat schema (provider, label, family, categories, chatRole, capabilities, uiPlacement,
 * strengths, advice, riskFlags, limits{contextWindow,maxOutput,costIn,costOut,costTier},
 * discoveredAt, discoverySource). Fields outside that schema (apiName, costUnit, source, ...) are
 * dropped by design, so this test asserts only schema-visible behaviour.
 *
 * Fails before / passes after: the uniqueness + losslessness assertions fail on main (5 dupes);
 * after the merge they pass, and the price/precedence pins prove the richer record wins.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const REGISTRY_MODULE = "../../ai/model-capability-registry.js";
const REGISTRY_JSON = path.join(__dirname, "../../ai/ai-model-registry.json");

function loadRegistry() {
  const { ModelCapabilityRegistry } = require(REGISTRY_MODULE);
  return new ModelCapabilityRegistry();
}

// Mirrors normalizeProvider() — used to map every raw JSON entry to its registry key.
function normalizeProvider(provider) {
  const p = String(provider || "").toLowerCase();
  if (p === "x-ai") return "xai";
  if (p === "anthropic-claude") return "anthropic";
  if (p === "zai-coding") return "zai";
  return p;
}

function rawVisibleRecords() {
  const data = JSON.parse(fs.readFileSync(REGISTRY_JSON, "utf8"));
  const out = [];
  for (const [provId, provData] of Object.entries(data.providers || {})) {
    for (const [modelId, modelData] of Object.entries(provData.models || {})) {
      if (modelData.visible === false) continue;
      out.push(`${normalizeProvider(provId)}/${modelId}`);
    }
  }
  return out;
}

describe("model registry: provider alias collisions (zai / zai-coding)", () => {
  it("exposes no duplicate provider+providerModelId (regression: 5 duplicate zai records on main)", () => {
    const models = loadRegistry().getAllModels();
    const counts = new Map();
    for (const m of models) {
      const key = `${m.provider}/${m.providerModelId}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    const dupes = [...counts.entries()].filter(([, n]) => n > 1).map(([k, n]) => `${k} x${n}`);
    expect(dupes, `duplicate model ids in registry: ${dupes.join(", ")}`).toEqual([]);
  });

  it("collapses the 5 zai/zai-coding aliases without dropping any model", () => {
    const zai = loadRegistry()
      .getAllModels()
      .filter((m) => m.provider === "zai");
    const ids = zai.map((m) => m.providerModelId);

    expect(new Set(ids).size).toBe(ids.length);
    expect(zai).toHaveLength(34);

    for (const id of ["glm-5.3", "glm-5.3-flash", "glm-5.3-flashx", "glm-5.4", "glm-5.3-flashx-legal"]) {
      expect(
        ids.filter((x) => x === id),
        `${id} should appear exactly once`,
      ).toHaveLength(1);
    }
  });

  it("is lossless: every visible raw JSON entry still resolves, exactly 5 aliases folded", () => {
    const raw = rawVisibleRecords(); // 378 on the current registry
    const models = loadRegistry().getAllModels();
    const regKeys = new Set(models.map((m) => `${m.provider}/${m.providerModelId}`));

    // no raw entry disappeared after the collapse
    const missing = raw.filter((k) => !regKeys.has(k));
    expect(missing, `raw registry entries missing after merge: ${missing.join(", ")}`).toEqual([]);

    // and the only shrinkage is the 5 alias duplicates
    expect(raw.length - models.length).toBe(5);
    expect(models.length).toBe(regKeys.size);
  });

  it("canonical zai block wins on fields it defines (contextWindow, pricing, uiPlacement)", () => {
    const byId = new Map(
      loadRegistry()
        .getAllModels()
        .filter((m) => m.provider === "zai")
        .map((m) => [m.providerModelId, m]),
    );

    // zai says 1,000,000; legacy zai-coding said 1,048,576 -> canonical wins
    expect(byId.get("glm-5.3").limits.contextWindow).toBe(1000000);

    // legacy alias had costIn/costOut undefined; canonical prices must survive the merge
    const flashx = byId.get("glm-5.3-flashx");
    expect(flashx.limits.costIn).toBeCloseTo(0.37, 5);
    expect(flashx.limits.costOut).toBeCloseTo(1.25, 5);

    // legacy alias marked this unselectable; the verified canonical record says selectable
    const flash = byId.get("glm-5.3-flash");
    expect(flash.uiPlacement.mainApiSelectable).toBe(true);
    expect(flash.limits.costIn).toBeCloseTo(0.15, 5);
  });

  it("merged capabilities are a union, not whichever block happened to load last", () => {
    const glm53 = loadRegistry()
      .getAllModels()
      .find((m) => m.provider === "zai" && m.providerModelId === "glm-5.3");

    // `streaming`/`webSearch`/`structuredOutput` only exist on the canonical zai record
    expect(glm53.capabilities.streaming).toBe(true);
    expect(glm53.capabilities.webSearch).toBe(true);
    expect(glm53.capabilities.structuredOutput).toBe(true);
    // ...while toolCalling/reasoning/coding come from both blocks
    expect(glm53.capabilities.toolCalling).toBe(true);
    expect(glm53.capabilities.reasoning).toBe(true);
    expect(glm53.capabilities.coding).toBe(true);
  });

  it("keeps the canonical provider identity (alias must not surface as its own provider)", () => {
    const models = loadRegistry().getAllModels();
    expect(models.some((m) => m.provider === "zai-coding")).toBe(false);
    expect(models.some((m) => m.provider === "zai")).toBe(true);
  });

  it("registry JSON still contains both blocks (fix is in the loader, data untouched)", () => {
    const data = JSON.parse(fs.readFileSync(REGISTRY_JSON, "utf8"));
    expect(Object.keys(data.providers)).toContain("zai");
    expect(Object.keys(data.providers)).toContain("zai-coding");
  });
});
