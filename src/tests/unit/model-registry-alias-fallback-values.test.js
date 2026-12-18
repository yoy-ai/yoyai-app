/**
 * Model registry — the alias block must still be able to FILL a gap, even when the
 * canonical block exists but leaves that field unset.
 *
 * THE DEFECT (found by registry audit 2026-12-13, Fay — follow-up to W5135 / PR #5134):
 *   W5135 collapsed `zai` + legacy `zai-coding` into ONE record and made the canonical
 *   block win "every field it defines", with the alias only FILLING GAPS.
 *
 *   But `_pushModel()` builds composite values with `||` defaults BEFORE the merge:
 *       contextWindow: modelData.contextWindow || 0
 *       maxOutput:     modelData.maxOutput     || 0
 *       costIn:        modelData.costIn        || 0   (etc.)
 *   By the time `_mergeAlias()` runs, a field the canonical block never set is no longer
 *   `undefined` — it is the placeholder `0`. `_mergeAlias()` treats any non-empty value as
 *   real data and refuses to take the alias value, so the alias can no longer fill a
 *   genuine gap.
 *
 *   Observed on origin/main 52fe0b24b, model `zai/glm-5.3-flashx-legal`:
 *       raw canonical `zai`        : maxOutput undefined, contextWindow 1048576
 *       raw alias     `zai-coding` : maxOutput 131072,    contextWindow 1000000
 *       merged loader output       : maxOutput 0          <-- 131072 silently LOST
 *
 * WHY IT MATTERS: 131072 max-output tokens is real product data. Reporting 0 tells the UI
 * and any budget/truncation logic that this model cannot emit anything. The merge was
 * supposed to be lossless; W5135's test asserted losslessness of *models*, not of *field
 * values*, so this slipped through.
 *
 * THE CONTRACT ASSERTED HERE:
 *   For each field, merged value === first defined value walking canonical -> alias,
 *   and only if BOTH are unset does the documented placeholder (0 / "") apply.
 *
 * Fails before / passes after: on origin/main 52fe0b24b these assertions fail on
 * `zai/glm-5.3-flashx-legal` (maxOutput merged as 0 instead of 131072); after the fix
 * they pass and canonical precedence is proven unchanged.
 */

import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";

const REGISTRY_MODULE = "../../ai/model-capability-registry.js";
const REGISTRY_JSON = path.join(__dirname, "../../ai/ai-model-registry.json");

const rawData = JSON.parse(fs.readFileSync(REGISTRY_JSON, "utf8"));

const isUnset = (v) => v === undefined || v === null || v === "";

// Mirrors normalizeProvider() — used to map every raw JSON entry to its registry key.
function normalizeProvider(provider) {
  const p = String(provider || "").toLowerCase();
  if (p === "x-ai") return "xai";
  if (p === "anthropic-claude") return "anthropic";
  if (p === "zai-coding") return "zai";
  return p;
}

function loadRegistry() {
  const { ModelCapabilityRegistry } = require(REGISTRY_MODULE);
  return new ModelCapabilityRegistry();
}

function mergedById() {
  const registry = loadRegistry();
  const map = new Map();
  for (const m of registry.getAllModels()) {
    map.set(`${m.provider}/${m.providerModelId}`, m);
  }
  return { registry, map };
}

/** Every (normalizedProvider, modelId) that appears in more than one JSON block. */
function aliasPairs() {
  const seen = new Map(); // key -> [{ block, isCanonical, model }]
  for (const [blockId, block] of Object.entries(rawData.providers || {})) {
    const normalized = normalizeProvider(blockId);
    for (const [modelId, model] of Object.entries(block.models || {})) {
      if (model.visible === false) continue;
      const key = `${normalized}/${modelId}`;
      if (!seen.has(key)) seen.set(key, []);
      seen.get(key).push({ block: blockId, isCanonical: blockId === normalized, model });
    }
  }
  return [...seen.entries()].filter(([, list]) => list.length > 1);
}

describe("model registry: alias block must fill gaps the canonical block leaves unset", () => {
  it("keeps glm-5.3-flashx-legal maxOutput = 131072 (only the alias defines it)", () => {
    const { map } = mergedById();
    const rec = map.get("zai/glm-5.3-flashx-legal");
    expect(rec, "zai/glm-5.3-flashx-legal must exist exactly once").toBeTruthy();

    // Prove the premise from raw JSON so this test cannot rot silently if the data changes.
    const canonical = rawData.providers.zai.models["glm-5.3-flashx-legal"];
    const alias = rawData.providers["zai-coding"].models["glm-5.3-flashx-legal"];
    expect(isUnset(canonical.maxOutput), "canonical must still not define maxOutput").toBe(true);
    expect(alias.maxOutput, "alias must still define maxOutput").toBe(131072);

    expect(rec.limits.maxOutput).toBe(131072);
  });

  it("merged limit fields always equal the first defined value canonical -> alias", () => {
    const { map } = mergedById();
    const offenders = [];
    const limitFields = ["contextWindow", "maxOutput", "costIn", "costOut"];

    for (const [key, list] of aliasPairs()) {
      const rec = map.get(key);
      if (!rec) {
        offenders.push(`${key}: missing from merged registry`);
        continue;
      }
      const canonical = list.find((e) => e.isCanonical);
      const alias = list.find((e) => !e.isCanonical);
      if (!canonical || !alias) continue;

      for (const f of limitFields) {
        const cv = canonical.model[f];
        const av = alias.model[f];
        const expected = !isUnset(cv) ? cv : !isUnset(av) ? av : 0;
        if (rec.limits[f] !== expected) {
          offenders.push(
            `${key}.${f}: expected ${expected} (canonical=${cv}, alias=${av}) but merged=${rec.limits[f]}`,
          );
        }
      }

      const ctExpected = !isUnset(canonical.model.costTier)
        ? canonical.model.costTier
        : !isUnset(alias.model.costTier)
          ? alias.model.costTier
          : "";
      if (rec.limits.costTier !== ctExpected) {
        offenders.push(`${key}.costTier: expected '${ctExpected}' but merged='${rec.limits.costTier}'`);
      }
    }

    expect(offenders, `alias values dropped despite a real gap:\n  ${offenders.join("\n  ")}`).toEqual([]);
  });

  it("label also falls back to the alias when the canonical block leaves it unset", () => {
    const { map } = mergedById();
    const offenders = [];
    for (const [key, list] of aliasPairs()) {
      const rec = map.get(key);
      const canonical = list.find((e) => e.isCanonical);
      const alias = list.find((e) => !e.isCanonical);
      if (!rec || !canonical || !alias) continue;

      const expectedLabel = !isUnset(canonical.model.label)
        ? canonical.model.label
        : !isUnset(alias.model.label)
          ? alias.model.label
          : rec.providerModelId;
      if (rec.label !== expectedLabel) {
        offenders.push(`${key}.label: expected '${expectedLabel}' but merged='${rec.label}'`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("still collapses to one record per provider/modelId, losing no visible entry", () => {
    const { registry } = mergedById();
    const models = registry.getAllModels();
    const ids = models.map((m) => `${m.provider}/${m.providerModelId}`);
    expect(new Set(ids).size, "duplicate provider/modelId ids returned").toBe(ids.length);

    const distinctRaw = new Set();
    for (const [blockId, block] of Object.entries(rawData.providers || {})) {
      for (const [modelId, model] of Object.entries(block.models || {})) {
        if (model.visible === false) continue;
        distinctRaw.add(`${normalizeProvider(blockId)}/${modelId}`);
      }
    }
    // Lossless: merged ids are exactly the distinct raw ids.
    expect(ids.slice().sort()).toEqual([...distinctRaw].sort());
  });

  it("applies documented placeholders when NEITHER block defines the field", () => {
    const { registry } = mergedById();
    for (const m of registry.getAllModels()) {
      const tag = `${m.provider}/${m.providerModelId}`;
      expect(typeof m.limits.contextWindow, `${tag} contextWindow`).toBe("number");
      expect(typeof m.limits.maxOutput, `${tag} maxOutput`).toBe("number");
      expect(typeof m.limits.costIn, `${tag} costIn`).toBe("number");
      expect(typeof m.limits.costOut, `${tag} costOut`).toBe("number");
      expect(Array.isArray(m.categories), `${tag} categories`).toBe(true);
      expect(m.categories.length, `${tag} categories non-empty`).toBeGreaterThan(0);
      expect(typeof m.uiPlacement, `${tag} uiPlacement`).toBe("object");
      expect(m.uiPlacement, `${tag} uiPlacement`).not.toBeNull();
      expect(typeof m.chatRole === "string" && m.chatRole.length > 0).toBe(true);
    }
  });

  it("canonical precedence is unchanged: canonical values still beat the alias", () => {
    const { map } = mergedById();
    const flashx = map.get("zai/glm-5.3-flashx");
    expect(flashx.limits.costIn, "canonical costIn must win over the alias").toBe(0.37);
    expect(flashx.limits.costOut).toBe(1.25);

    const glm53 = map.get("zai/glm-5.3");
    expect(glm53.limits.contextWindow, "canonical contextWindow must win").toBe(1000000);
  });
});
