/**
 * REGISTRY ↔ ROUTER AGREEMENT — a picker must never offer a model the router
 * cannot serve.
 *
 * WHY THIS EXISTS (2026-12-13, launch day)
 * ---------------------------------------
 * Three separate defects of ONE class shipped on the same day:
 *   #5144  39 vision-capable models hidden from the vision picker (flag false, data true)
 *   #5148  gpt-oss-20b/120b falsely claimed visionChat => false vision capability at runtime
 *   #5150  imagegen picker offered 4 models absent from the runtime registry
 * Every one is the same lie: `uiPlacement.<x>Selectable` promises a capability
 * that the router cannot actually honour. The user opens the picker, picks the
 * model, and the call fails — the worst possible moment to discover it.
 *
 * The runtime SPLITS this decision across two files:
 *   - renderer/js/enhanced-capabilities.js  gates the UI purely on uiPlacement flags
 *   - ai/specialist-router.js getModelsForService() gates selection on
 *       includeModel = catMatch || capMatch          (non-VISION surfaces)
 * so any model whose flag is true while BOTH its category and its capability
 * are absent is simultaneously offered and unservable.
 *
 * LOCKED INVARIANT
 *   For every non-hidden shipped model and every generative surface:
 *     uiPlacement[flag] === true  =>  categories include the surface's category
 *                                     OR capabilities declare its capability.
 *
 * Registry DATA is not changed by this test — it only refuses to let the two
 * halves drift apart again.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { normalizeModel } = require("../../ai/registry-schema");

const REGISTRY_PATH = path.join(__dirname, "..", "..", "ai", "ai-model-registry.json");
const ROUTER_PATH = path.join(__dirname, "..", "..", "ai", "specialist-router.js");

// Mirrors specialist-router.js SERVICE_CATEGORIES + SERVICE_CAPABILITIES.
// `caps` lists every capability the router accepts for that surface.
const SURFACES = {
  imageGenSelectable: { service: "IMAGE_GENERATION", cat: "image_generation", caps: ["imageGeneration"] },
  videoGenSelectable: {
    service: "VIDEO_GENERATION",
    cat: "video_generation",
    caps: ["textToVideo", "videoGeneration"],
  },
  musicGenSelectable: {
    service: "MUSIC_GENERATION",
    cat: "music_generation",
    caps: ["textToMusic", "musicGeneration"],
  },
  ttsSelectable: { service: "TTS", cat: "tts", caps: ["textToSpeech"] },
  sttSelectable: { service: "STT", cat: "stt", caps: ["speechToText"] },
};

function loadShippedModels() {
  const reg = JSON.parse(fs.readFileSync(REGISTRY_PATH, "utf8"));
  const out = [];
  for (const providerId of Object.keys(reg.providers || {})) {
    const models = reg.providers[providerId].models || {};
    for (const modelId of Object.keys(models)) {
      // Normalise exactly as the runtime does, so a derived flag counts too.
      out.push({ providerId, modelId, model: normalizeModel(modelId, models[modelId]) });
    }
  }
  return out;
}

/** True when specialist-router would actually return this model for the surface. */
function routerCanServe(model, surface) {
  const cats = Array.isArray(model.categories) ? model.categories : [];
  const caps = model.capabilities || {};
  const catMatch = cats.includes(surface.cat);
  const capMatch = surface.caps.some((k) => caps[k] === true);
  return catMatch || capMatch;
}

describe("registry ↔ router agreement: a picker never offers an unservable model", () => {
  const shipped = loadShippedModels();

  it("actually scanned the shipped registry (guards against a vacuous pass)", () => {
    expect(shipped.length).toBeGreaterThan(300);
  });

  it.each(Object.keys(SURFACES))("%s: every selectable model is servable by the router", (flag) => {
    const surface = SURFACES[flag];
    const lies = [];
    for (const { providerId, modelId, model } of shipped) {
      if (model.hidden === true) continue;
      const placement = model.uiPlacement || {};
      if (placement[flag] !== true) continue;
      if (!routerCanServe(model, surface)) {
        lies.push(
          `${providerId}/${modelId} offers ${flag} but has neither category "${surface.cat}" ` +
            `nor capability ${surface.caps.join("/")}`,
        );
      }
    }
    expect(lies, `unservable models offered to users:\n  ${lies.join("\n  ")}`).toEqual([]);
  });

  it("the predicate really does catch the ghost-model shape (fails-before proof)", () => {
    // Exactly the #5150 shape: offered in the picker, absent from the runtime set.
    const ghost = normalizeModel("ghost-image-model", {
      label: "Ghost",
      categories: ["chat"],
      uiPlacement: { mainApiSelectable: true, imageGenSelectable: true },
      capabilities: { textIn: true },
    });
    expect(ghost.uiPlacement.imageGenSelectable).toBe(true);
    expect(routerCanServe(ghost, SURFACES.imageGenSelectable)).toBe(false);

    // And a legitimate image model is NOT flagged.
    const real = normalizeModel("flux-pro", {
      label: "Flux Pro",
      categories: ["image_generation"],
      uiPlacement: { imageGenSelectable: true },
      capabilities: { textIn: true, imageGeneration: true },
    });
    expect(routerCanServe(real, SURFACES.imageGenSelectable)).toBe(true);
  });

  it("stays anchored to the router's own mapping (no silent staleness)", () => {
    // If specialist-router.js changes its surface wiring, this suite must be revisited
    // rather than quietly testing a mapping that no longer exists.
    const src = fs.readFileSync(ROUTER_PATH, "utf8");
    for (const surface of Object.values(SURFACES)) {
      expect(src, `SERVICE_CATEGORIES wiring for ${surface.service} changed`).toContain(
        `SERVICE_CATEGORIES[SERVICE_TYPES.${surface.service}] = ["${surface.cat}"]`,
      );
    }
    expect(src).toContain('SERVICE_CAPABILITIES[SERVICE_TYPES.TTS] = "textToSpeech"');
    expect(src).toContain('SERVICE_CAPABILITIES[SERVICE_TYPES.STT] = "speechToText"');
  });
});
