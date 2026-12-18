/**
 * fay-generation-capability-explicit.test.js — a model that is *categorised* as
 * an image/video generator must declare that capability EXPLICITLY. "Not
 * mentioned" is not good enough, because every consumer treats a missing key as
 * "cannot".
 *
 * WHY THIS EXISTS (measured 2026-12-13 on origin/main 79316e375)
 *   My own PR #5172 added the category->capability gate to validateRegistry, but
 *   it only fired on an EXPLICIT `false`:
 *
 *       if (m.capabilities[_cap] === false) ctx.err(...)
 *
 *   It logged that gap itself: "24 image_generation + 24 video_generation
 *   records leave the capability key undefined rather than false; gate is strict
 *   only on explicit false so those cannot become new publish blocks". Measured
 *   on the shipped registry at 79316e375:
 *
 *     category             records   true   false   UNDEFINED
 *     image_generation        37      13      0        24   (18 of them VISIBLE)
 *     video_generation        29       5      0        24   (15 of them VISIBLE)
 *
 *   33 VISIBLE models are therefore offered in the image/video pickers — the
 *   picker reads uiPlacement ONLY (enhanced-capabilities.js:26-36) and 33 of
 *   these records carry imageGenSelectable/videoGenSelectable:true — while the
 *   prompt layer reads capabilities and treats `undefined` as OFF:
 *
 *     instruction-sections.js:278   "Image Generation: OFF"   (undefined is falsy)
 *     self-awareness-block.js:26    "Image generation" tool omitted
 *     capabilities-skills.js:377    capability badge omitted
 *
 *   Example, straight off the picker: openai/gpt-image-2 and
 *   fal/fal-ai/flux-pro/v1.1 are visible with genSelectable:true, and neither
 *   record declares imageGeneration at all. Ask the agent to generate and it
 *   will tell Boss it has no image tool — on launch day, with the model sitting
 *   in the dropdown.
 *
 *   This is the same contradiction class #5172 fixed, expressed as an absent key
 *   instead of an explicit `false`, and it is 33 visible models instead of 7.
 *   Fail-closed means: the category is a promise, so the capability must be
 *   stated. `undefined` fails closed only if the gate demands `=== true`.
 *
 * INVARIANTS PINNED
 *   I1 image_generation + imageGeneration UNDECLARED  => ERROR (was silently accepted)
 *   I2 video_generation + videoGeneration UNDECLARED  => ERROR (was silently accepted)
 *   I3 image_generation + imageGeneration:false      => still ERROR (no regression)
 *   I4 shipped registry: every image_generation record declares imageGeneration === true
 *   I5 shipped registry: every video_generation record declares videoGeneration === true
 *   I6 shipped registry still validates with 0 errors
 *   I7 the two shipped copies (src/ai/ai-model-registry.json and
 *      src/ai-model-registry.json) declare identical generation capabilities —
 *      a repair applied to one copy only would re-open the drift on the copy the
 *      China mirror / registry package actually ships
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateRegistry } from "../../ai/registry-schema";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PRIMARY = path.resolve(__dirname, "../../ai/ai-model-registry.json");
const MIRROR = path.resolve(__dirname, "../../ai-model-registry.json");

const load = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const loadRegistry = () => load(PRIMARY);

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

/** Errors that are specifically the category<->capability contradiction. */
function categoryCapabilityErrors(result) {
  return result.errors.filter(
    (e) => /\.capabilities\.(imageGeneration|videoGeneration)$/.test(e.path) && /category/i.test(e.msg),
  );
}

/** A model that legitimately declares image_generation + the capability. */
function imageControl(registry) {
  return rows(registry).find(
    (r) => (r.categories || []).includes("image_generation") && (r.capabilities || {}).imageGeneration === true,
  );
}

/** A model that legitimately declares video_generation + the capability. */
function videoControl(registry) {
  return rows(registry).find(
    (r) => (r.categories || []).includes("video_generation") && (r.capabilities || {}).videoGeneration === true,
  );
}

/** Remove a capability key entirely (the "undefined" state under test). */
function undeclare(registry, pid, mid, cap) {
  const caps = registry.providers[pid].models[mid].capabilities;
  const copy = { ...caps };
  delete copy[cap];
  registry.providers[pid].models[mid] = { ...registry.providers[pid].models[mid], capabilities: copy };
  return registry;
}

describe("registry: a generation category must be EXPLICITLY backed by its capability", () => {
  it("has usable control models in the shipped registry", () => {
    const registry = loadRegistry();
    expect(imageControl(registry), "no image_generation model declares imageGeneration:true").toBeTruthy();
    expect(videoControl(registry), "no video_generation model declares videoGeneration:true").toBeTruthy();
  });

  it("I1: image_generation + UNDECLARED imageGeneration is an ERROR", () => {
    const registry = clone(loadRegistry());
    const ctl = imageControl(registry);
    undeclare(registry, ctl.pid, ctl.mid, "imageGeneration");

    const result = validateRegistry(registry);
    const hits = categoryCapabilityErrors(result);

    expect(
      hits.length,
      `${ctl.pid}/${ctl.mid} declares image_generation but omits imageGeneration:true and the validator accepted it ` +
        `(fail-open: the prompt layer reads undefined as OFF while the picker still offers the model)`,
    ).toBeGreaterThan(0);
    expect(hits[0].msg).toContain("image_generation");
    expect(result.valid).toBe(false);
  });

  it("I2: video_generation + UNDECLARED videoGeneration is an ERROR", () => {
    const registry = clone(loadRegistry());
    const ctl = videoControl(registry);
    undeclare(registry, ctl.pid, ctl.mid, "videoGeneration");

    const result = validateRegistry(registry);
    const hits = categoryCapabilityErrors(result);

    expect(
      hits.length,
      `${ctl.pid}/${ctl.mid} declares video_generation but omits videoGeneration:true and the validator accepted it`,
    ).toBeGreaterThan(0);
    expect(hits[0].msg).toContain("video_generation");
    expect(result.valid).toBe(false);
  });

  it("I3: image_generation + imageGeneration:false is still an ERROR (no regression)", () => {
    const registry = clone(loadRegistry());
    const ctl = imageControl(registry);
    registry.providers[ctl.pid].models[ctl.mid] = {
      ...registry.providers[ctl.pid].models[ctl.mid],
      capabilities: { ...registry.providers[ctl.pid].models[ctl.mid].capabilities, imageGeneration: false },
    };

    const result = validateRegistry(registry);
    expect(categoryCapabilityErrors(result).length).toBeGreaterThan(0);
    expect(result.valid).toBe(false);
  });

  it("I4: every shipped image_generation record declares imageGeneration === true", () => {
    const offenders = rows(loadRegistry())
      .filter((r) => (r.categories || []).includes("image_generation"))
      .filter((r) => (r.capabilities || {}).imageGeneration !== true)
      .map(
        (r) =>
          `${r.pid}/${r.mid} (imageGeneration=${JSON.stringify((r.capabilities || {}).imageGeneration)}, hidden=${r.hidden === true})`,
      );

    expect(
      offenders,
      `records offered/listed as image generators without an explicit capability:\n${offenders.join("\n")}`,
    ).toEqual([]);
  });

  it("I5: every shipped video_generation record declares videoGeneration === true", () => {
    const offenders = rows(loadRegistry())
      .filter((r) => (r.categories || []).includes("video_generation"))
      .filter((r) => (r.capabilities || {}).videoGeneration !== true)
      .map(
        (r) =>
          `${r.pid}/${r.mid} (videoGeneration=${JSON.stringify((r.capabilities || {}).videoGeneration)}, hidden=${r.hidden === true})`,
      );

    expect(
      offenders,
      `records offered/listed as video generators without an explicit capability:\n${offenders.join("\n")}`,
    ).toEqual([]);
  });

  it("I6: the shipped registry still validates with 0 errors", () => {
    const result = validateRegistry(loadRegistry());
    expect(result.errors.slice(0, 5).map((e) => `${e.path} :: ${e.msg}`)).toEqual([]);
    expect(result.valid).toBe(true);
  });

  it("I7: both shipped copies agree on every generation capability", () => {
    const a = new Map(rows(load(PRIMARY)).map((r) => [`${r.pid}/${r.mid}`, r]));
    const b = new Map(rows(load(MIRROR)).map((r) => [`${r.pid}/${r.mid}`, r]));

    const drift = [];
    for (const [key, r] of a) {
      const other = b.get(key);
      if (!other) {
        drift.push(`${key}: present in src/ai/ai-model-registry.json, missing from src/ai-model-registry.json`);
        continue;
      }
      for (const cap of ["imageGeneration", "videoGeneration"]) {
        const x = (r.capabilities || {})[cap];
        const y = (other.capabilities || {})[cap];
        if (x !== y) drift.push(`${key}.${cap}: ${JSON.stringify(x)} vs ${JSON.stringify(y)}`);
      }
    }

    expect(drift, `registry copies disagree:\n${drift.slice(0, 20).join("\n")}`).toEqual([]);
  });
});
