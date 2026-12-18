/**
 * fay-category-asserts-capability.test.js — a model may not be *categorised*
 * as an image/video generator while its own capabilities block says it cannot
 * generate anything.
 *
 * WHY THIS EXISTS (measured 2026-12-13 on origin/main adecb5591)
 *   7 VISIBLE models were offered in the image/video pickers while their own
 *   capabilities said the exact opposite:
 *
 *     provider/model                      picker flag          capabilities
 *     google/gemini-3.1-flash-image       imageGenSelectable   imageGeneration:false
 *     google/gemini-3.1-flash-lite-image  imageGenSelectable   imageGeneration:false
 *     google/gemini-3-pro-image           imageGenSelectable   imageGeneration:false
 *     google/gemini-2.5-flash-image       imageGenSelectable   imageGeneration:false
 *     xai/grok-imagine-image-2.0          imageGenSelectable   imageGeneration:false
 *     google/gemini-omni-1.1-flash        videoGenSelectable   videoGeneration:false
 *     xai/grok-imagine-video-1.5          videoGenSelectable   videoGeneration:false
 *
 *   Both halves of that contradiction are live in shipped code:
 *
 *   • The picker offers them — filterModelsForCapability('imggen'|'videogen')
 *     (src/renderer/js/enhanced-capabilities.js:26-36) filters on
 *     uiPlacement.imageGenSelectable / videoGenSelectable ONLY; it never
 *     consults capabilities.
 *   • The prompt tells the model it cannot — instruction-sections.js:278
 *     renders "Image Generation: OFF", self-awareness-block.js:26 omits the
 *     "Image generation" tool, capabilities-skills.js:377 omits the badge.
 *
 *   The runtime's own derivation (model-capability-registry.js:322/333) sets
 *   imageGeneration/videoGeneration = TRUE for ids matching
 *   /image|dall-e|flux|imagen|grok-imagine/, so the derived registry disagrees
 *   with the shipped static registry for the same model. Data and runtime
 *   cannot both be right.
 *
 *   validateRegistry() returned 0 errors on this registry: it checks that
 *   capability KEYS are in the vocabulary and that values are boolean, but
 *   never that `categories` agrees with `capabilities`. Same gap class as the
 *   uiPlacement / riskFlags / capability-vocabulary gates already fixed.
 *
 * INVARIANTS PINNED
 *   I1 categories contains "image_generation"  => capabilities.imageGeneration === true
 *   I2 categories contains "video_generation"  => capabilities.videoGeneration === true
 *   I3 the rule holds for hidden models too (a hidden record is still data we
 *      publish to yoy-ai/registry and the China mirror)
 *   I4 the shipped registry satisfies I1/I2 (data repaired, not just gated)
 *   I5 the shipped registry still validates with 0 errors
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateRegistry } from "../../ai/registry-schema";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REGISTRY_PATH = path.resolve(__dirname, "../../ai/ai-model-registry.json");

const loadRegistry = () => JSON.parse(fs.readFileSync(REGISTRY_PATH, "utf8"));

/** Deep clone so a mutation in one test can never leak into another. */
const clone = (o) => JSON.parse(JSON.stringify(o));

/** Walk a raw registry JSON into flat rows. */
function rows(registry) {
  const out = [];
  for (const [pid, p] of Object.entries(registry.providers || {})) {
    for (const [mid, m] of Object.entries(p.models || {})) out.push({ pid, mid, ...m });
  }
  return out;
}

/** Write a mutated model back into a cloned registry. */
function withModel(registry, pid, mid, patch) {
  registry.providers[pid].models[mid] = {
    ...registry.providers[pid].models[mid],
    ...patch,
  };
  return registry;
}

/** Errors that are specifically the category↔capability contradiction. */
function categoryCapabilityErrors(result) {
  return result.errors.filter(
    (e) => /\.capabilities\.(imageGeneration|videoGeneration)$/.test(e.path) && /category/i.test(e.msg),
  );
}

/** The first model that legitimately declares image_generation + the capability. */
function imageControl(registry) {
  return rows(registry).find(
    (r) => (r.categories || []).includes("image_generation") && (r.capabilities || {}).imageGeneration === true,
  );
}

/** The first model that legitimately declares video_generation + the capability. */
function videoControl(registry) {
  return rows(registry).find(
    (r) => (r.categories || []).includes("video_generation") && (r.capabilities || {}).videoGeneration === true,
  );
}

describe("registry: a generation category must be backed by its capability", () => {
  it("has usable control models in the shipped registry", () => {
    const registry = loadRegistry();
    expect(imageControl(registry), "no image_generation model declares imageGeneration:true").toBeTruthy();
    expect(videoControl(registry), "no video_generation model declares videoGeneration:true").toBeTruthy();
  });

  it("I1: image_generation + imageGeneration:false is an ERROR", () => {
    const registry = clone(loadRegistry());
    const ctl = imageControl(registry);
    withModel(registry, ctl.pid, ctl.mid, {
      capabilities: { ...registry.providers[ctl.pid].models[ctl.mid].capabilities, imageGeneration: false },
    });

    const result = validateRegistry(registry);
    const hits = categoryCapabilityErrors(result);

    expect(hits.length, `${ctl.pid}/${ctl.mid} should be rejected but the validator accepted it`).toBeGreaterThan(0);
    expect(hits[0].msg).toContain("image_generation");
    expect(result.valid).toBe(false);
  });

  it("I2: video_generation + videoGeneration:false is an ERROR", () => {
    const registry = clone(loadRegistry());
    const ctl = videoControl(registry);
    withModel(registry, ctl.pid, ctl.mid, {
      capabilities: { ...registry.providers[ctl.pid].models[ctl.mid].capabilities, videoGeneration: false },
    });

    const result = validateRegistry(registry);
    const hits = categoryCapabilityErrors(result);

    expect(hits.length, `${ctl.pid}/${ctl.mid} should be rejected but the validator accepted it`).toBeGreaterThan(0);
    expect(hits[0].msg).toContain("video_generation");
    expect(result.valid).toBe(false);
  });

  it("I3: a hidden model is held to the same rule", () => {
    const registry = clone(loadRegistry());
    const ctl = imageControl(registry);
    withModel(registry, ctl.pid, ctl.mid, {
      hidden: true,
      capabilities: { ...registry.providers[ctl.pid].models[ctl.mid].capabilities, imageGeneration: false },
    });

    const result = validateRegistry(registry);
    expect(categoryCapabilityErrors(result).length).toBeGreaterThan(0);
  });

  it("I1/I2 control: leaving the capability true raises no contradiction", () => {
    const registry = loadRegistry();
    const result = validateRegistry(registry);
    const realOffenders = categoryCapabilityErrors(result).map((e) => e.path);
    // Nothing in a correctly-declared registry trips this rule.
    const ctl = imageControl(registry);
    expect(realOffenders.some((p) => p.includes(ctl.mid))).toBe(false);
  });

  it("I4: the SHIPPED registry declares no generation category with its capability off", () => {
    const offenders = rows(loadRegistry())
      .filter((r) => {
        const caps = r.capabilities || {};
        const cats = r.categories || [];
        if (cats.includes("image_generation") && caps.imageGeneration === false) return true;
        if (cats.includes("video_generation") && caps.videoGeneration === false) return true;
        return false;
      })
      .map((r) => `${r.pid}/${r.mid} [${(r.categories || []).join(",")}] hidden=${!!r.hidden}`);

    expect(offenders, `contradictory shipped records:\n  ${offenders.join("\n  ")}`).toEqual([]);
  });

  it("I5: the shipped registry still validates with 0 errors", () => {
    const result = validateRegistry(loadRegistry());
    expect(result.errors.map((e) => `${e.path}: ${e.msg}`)).toEqual([]);
    expect(result.valid).toBe(true);
  });
});
