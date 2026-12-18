/**
 * fay-registry-capability-vocabulary.test.js — the SHIPPED registry must not
 * carry capability keys outside the declared vocabulary.
 *
 * WHY THIS EXISTS (measured 2026-12-13 on origin/main a55134643)
 *   qwen/qwen4-max shipped with capabilities {chat, vision, visionChat,
 *   reasoning, webSearch, tools, structuredOutput}. Three of those keys are not
 *   in CAPABILITY_KEYS (src/ai/registry-schema.js):
 *
 *     chat   — no canonical equivalent; chat availability is carried by the
 *              separate chatRole / chatSelectable fields.
 *     tools  — canonical spelling is toolCalling.
 *     vision — a DECLARED ALIAS (CAPABILITY_ALIASES.vision -> visionChat) and
 *              visionChat was already true, so it is a pure duplicate.
 *
 *   normalizeCapabilities() passes any key it does not recognise straight
 *   through (`out[k] = !!caps[k]; continue;`), so `chat` and `tools` survive
 *   normalization and are PUBLISHED to yoy-ai/registry and the China mirror.
 *   Nothing consumes them (no `caps.chat` / `caps.tools` reader exists outside
 *   the coverage counter in registry-data-plane.js), so they are dead weight in
 *   a machine-readable artefact that clients diff.
 *
 *   The validator only WARNs ("unknown capability key"), and
 *   registry-fatal-warnings.js deliberately classifies that warning as advisory
 *   (see registry-sync-fails-closed-uiplacement.test.js G4) — so this drift can
 *   never fail a gate. This test closes the loophole WITHOUT changing severity:
 *   it pins the shipped DATA to the vocabulary instead.
 *
 * INVARIANTS
 *   C1 every copy of the registry the app can load declares only CAPABILITY_KEYS.
 *   C2 validateRegistry() emits zero "unknown capability key" warnings, so a
 *      genuine future drift is not buried under pre-existing noise.
 *   C3 the alias-duplicate is gone but its canonical meaning SURVIVES
 *      (visionChat stays true; tools becomes toolCalling) — this is a spelling
 *      fix, not a capability downgrade.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const readJSON = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8"));

// Both on-disk copies the runtime can read (truth file + legacy duplicate).
const COPIES = ["src/ai/ai-model-registry.json", "src/ai-model-registry.json"];

const { CAPABILITY_KEYS, validateRegistry } = require("../../ai/registry-schema.js");

function eachModel(reg) {
  const out = [];
  for (const [pid, p] of Object.entries(reg.providers || {})) {
    for (const [mid, m] of Object.entries((p && p.models) || {})) {
      out.push({ id: pid + "/" + mid, m });
    }
  }
  return out;
}

describe("shipped registry capability vocabulary", () => {
  it.each(COPIES)("C1: %s declares only canonical capability keys", (rel) => {
    const reg = readJSON(rel);
    const offenders = [];
    for (const { id, m } of eachModel(reg)) {
      for (const k of Object.keys((m && m.capabilities) || {})) {
        if (CAPABILITY_KEYS.indexOf(k) === -1) offenders.push(id + ".capabilities." + k);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("C2: validateRegistry reports no 'unknown capability key' warnings", () => {
    const reg = readJSON(COPIES[0]);
    const r = validateRegistry(reg);
    const caps = (r.warnings || []).filter((w) => /unknown capability key/i.test(w.msg || ""));
    expect(caps.map((w) => w.path)).toEqual([]);
  });

  it("C3: qwen4-max keeps every capability it really has, just spelled canonically", () => {
    for (const rel of COPIES) {
      const m = readJSON(rel).providers.qwen.models["qwen4-max"];
      const caps = m.capabilities;
      // the alias-duplicate must be gone
      expect(caps).not.toHaveProperty("vision");
      expect(caps).not.toHaveProperty("tools");
      expect(caps).not.toHaveProperty("chat");
      // ...but nothing it actually supports may be lost
      expect(caps.visionChat).toBe(true);
      expect(caps.toolCalling).toBe(true);
      expect(caps.reasoning).toBe(true);
      expect(caps.webSearch).toBe(true);
      expect(caps.structuredOutput).toBe(true);
    }
  });
});
