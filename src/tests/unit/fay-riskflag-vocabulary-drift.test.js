/**
 * fay-riskflag-vocabulary-drift.test.js
 *
 * Fay — 2026-12-13
 *
 * DEFECT (measured on origin/main e4f393ec5):
 *   RISK_FLAGS in src/ai/registry-schema.js is the declared vocabulary for a model's
 *   riskFlags array. The registry data uses FOUR flags that are NOT in that vocabulary:
 *
 *     per-call-billing, reseller-only, per-image-billing, per-second-billing
 *
 *   All four are carried by LIVE (hidden !== true) models — e.g.
 *   openai/gpt-5.1-web-search, brave/brave-web-search, tavily/tavily-search.
 *
 * WHY IT MATTERS (mechanism proven, not guessed):
 *   normalizeRiskFlags() (registry-schema.js L176-185) only applies RISK_ALIASES and
 *   de-duplicates — it does NOT filter against RISK_FLAGS. So these four flags are
 *   normalised, published and delivered to the client while the schema that is
 *   supposed to define the allowed set does not name them. The validator's only
 *   reaction is a warning ("not in [...]"), which is why 4 undeclared flags can ship
 *   on a PASS build.
 *
 *   That is vocabulary drift of exactly the shape that produced the earlier
 *   alias/stray-key defects: one side of a two-sided contract is edited and the other
 *   silently disagrees. A consumer written against RISK_FLAGS (a badge whitelist, a
 *   publish gate, an auto-hide rule keyed on flag membership) cannot see a flag the
 *   schema never declared.
 *
 *   NOTE (honest scope): no code path currently treats mere membership of riskFlags as
 *   a hide/downgrade signal — only the private TERMINAL_RISK_FLAGS
 *   ['non-existent','deprecated'] does (registry-schema.js L320), and that constant is
 *   not exported. So declaring these four flags is behaviour-neutral: it cannot hide,
 *   grey out or re-order any model. This test proves that neutrality through the public
 *   normalizeModel() rather than reaching into the private constant.
 *
 * This test locks the contract: every riskFlag used in EITHER registry copy must be
 * declared in RISK_FLAGS. It fails on origin/main (4 undeclared) and passes once the
 * vocabulary is completed.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import schema from "../../ai/registry-schema.js";

const REPO = path.resolve(__dirname, "../../..");
const REGISTRIES = ["src/ai-model-registry.json", "src/ai/ai-model-registry.json"];
const NEWLY_DECLARED = ["per-call-billing", "reseller-only", "per-image-billing", "per-second-billing"];

function loadRegistry(rel) {
  return JSON.parse(fs.readFileSync(path.join(REPO, rel), "utf8"));
}

/** Every riskFlag string used anywhere in a registry copy. */
function usedRiskFlags(rel) {
  const reg = loadRegistry(rel);
  const used = new Set();
  for (const provider of Object.values(reg.providers || {})) {
    for (const model of Object.values(provider.models || {})) {
      const flags = Array.isArray(model.riskFlags) ? model.riskFlags : [];
      for (const f of flags) used.add(f);
      // A normaliser may also accept a scalar; guard it as drift too.
      if (model.riskFlags !== undefined && !Array.isArray(model.riskFlags)) {
        used.add("<<non-array riskFlags>>");
      }
    }
  }
  return used;
}

describe("riskFlag vocabulary drift", () => {
  it("exports a non-empty RISK_FLAGS vocabulary", () => {
    expect(Array.isArray(schema.RISK_FLAGS)).toBe(true);
    expect(schema.RISK_FLAGS.length).toBeGreaterThan(0);
    expect(schema.RISK_FLAGS).toContain("deprecated");
  });

  it("declares every riskFlag that ships in the registry data", () => {
    const vocab = schema.RISK_FLAGS;

    for (const rel of REGISTRIES) {
      const used = [...usedRiskFlags(rel)].sort();
      const undeclared = used.filter((f) => !vocab.includes(f));
      expect(undeclared, `${rel} uses riskFlags absent from RISK_FLAGS: ${undeclared.join(", ")}`).toEqual([]);
    }
  });

  it("keeps both registry copies in agreement on the flag set", () => {
    const a = [...usedRiskFlags(REGISTRIES[0])].sort();
    const b = [...usedRiskFlags(REGISTRIES[1])].sort();
    expect(a).toEqual(b);
  });

  it("keeps the billing/access descriptors behaviour-neutral (never forces hidden)", () => {
    // Declaring a flag must not hide a model. Proven through the PUBLIC normaliser
    // (normalizeModel), not the private TERMINAL_RISK_FLAGS constant.
    const probe = schema.normalizeModel("probe/riskflag-neutrality", {
      label: "Risk Flag Neutrality Probe",
      categories: ["chat"],
      chatRole: "primary",
      uiPlacement: { mainApiSelectable: true },
      riskFlags: NEWLY_DECLARED.slice(),
    });

    expect(probe.hidden).not.toBe(true);
    // The flags survive normalisation verbatim (no silent stripping, no aliasing).
    for (const f of NEWLY_DECLARED) expect(probe.riskFlags).toContain(f);
  });

  it("keeps RISK_FLAGS free of duplicates and non-strings", () => {
    expect(new Set(schema.RISK_FLAGS).size).toBe(schema.RISK_FLAGS.length);
    for (const f of schema.RISK_FLAGS) expect(typeof f).toBe("string");
  });
});
