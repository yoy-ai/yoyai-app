/**
 * fay-uiplacement-vocabulary-drift.test.js — the registry ships uiPlacement keys
 * that the schema does not declare, and nothing failed when it did.
 *
 * WHY THIS EXISTS (measured 2026-12-13 on origin/main c47a505c7):
 *   scripts/validate-registry.js reported 10x "unknown uiPlacement key" as WARN
 *   only (warnings do not fail a run — RESULT: PASS, exit 0). The offenders are
 *   15 models, each carrying the SAME retired pair:
 *       "uiPlacement": { "capabilities": true, "chat": false }
 *   (11 web_search/grounding, cogview-4, qwen-image, cogvideox-3, wan2.5-t2v)
 *
 *   The declared vocabulary (src/ai/registry-schema.js UI_PLACEMENT_KEYS) has
 *   NEVER contained `chat` or `capabilities`. The declared equivalents are
 *   `mainApiSelectable` and `capabilitiesSelectable`.
 *
 * WHY IT MATTERS (not cosmetic):
 *   • Zero runtime readers exist for uiPlacement.chat / uiPlacement.capabilities
 *     (grep-verified). The intent those 15 models recorded was therefore inert:
 *     nothing reads it, so nothing honoured it.
 *   • Because the pair was inert, those 15 models also omitted the DECLARED
 *     flag. api-keys-models.js:381 gates with `uiPlacement?.mainApiSelectable
 *     !== false` — an ABSENT flag passes that gate, i.e. "unspecified" is
 *     treated as "allowed". The only thing still stopping these non-chat models
 *     from reaching the chat picker is the separate `categories.includes("chat")`
 *     check in api-keys.js:38. Two gates were documented as the safety net; one
 *     of them was silently absent on 15 models. That is the defect: a documented
 *     double-gate that is single on 15 entries.
 *
 * INVARIANTS LOCKED HERE
 *   G1 vocabulary sanity — the allowlist must not carry the retired names.
 *   G2/G3 every uiPlacement key in BOTH git-tracked copies is declared.
 *   G4    no non-chat specialised model may leave mainApiSelectable UNSPECIFIED
 *         (explicit false is required; absent is what the `!== false` gate reads
 *         as permitted).
 *   G5    control — the checker is not vacuous: it flags a synthetic offender
 *         and clears a declared-only model.
 *
 * FIX WHEN THIS FAILS: map the retired key onto its declared equivalent in
 * src/ai/ai-model-registry.json (TRUTH), then `npm run registry:sync` to
 * propagate. Never hand-edit the legacy copy.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { createRequire } from "module";

const ROOT = process.cwd();
const req = createRequire(import.meta.url);
const schema = req(path.join(ROOT, "src/ai/registry-schema.js"));
const UI_PLACEMENT_KEYS = schema.UI_PLACEMENT_KEYS;

const TRUTH_REL = "src/ai/ai-model-registry.json";
const LEGACY_REL = "src/ai-model-registry.json";

// The pair that shipped undeclared in 15 models. Named explicitly so the failure
// message states the fix, not just "unknown key".
const RETIRED_UI_KEYS = ["chat", "capabilities"];

const load = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8"));

/** Yield [modelId, modelObject] across every provider. */
function* eachModel(reg) {
  for (const [pid, prov] of Object.entries(reg.providers || {})) {
    for (const [mid, model] of Object.entries(prov.models || {})) {
      yield [pid + "/" + mid, model];
    }
  }
}

/** Every undeclared uiPlacement key in a registry object. */
function undeclaredPlacementKeys(reg) {
  const out = [];
  for (const [id, model] of eachModel(reg)) {
    const up = model.uiPlacement;
    if (!up || typeof up !== "object" || Array.isArray(up)) continue;
    for (const key of Object.keys(up)) {
      if (!UI_PLACEMENT_KEYS.includes(key)) {
        out.push({ model: id, key, value: up[key] });
      }
    }
  }
  return out;
}

/** Non-chat specialised models that leave mainApiSelectable unspecified. */
function unspecifiedMainApi(reg) {
  const out = [];
  for (const [id, model] of eachModel(reg)) {
    const cats = Array.isArray(model.categories) ? model.categories : [];
    if (cats.includes("chat")) continue;
    if (!cats.includes("specialized")) continue;
    const up = model.uiPlacement || {};
    if (up.mainApiSelectable === undefined || up.mainApiSelectable === null) {
      out.push(id);
    }
  }
  return out.sort();
}

const fmt = (rows) =>
  rows.map((r) => "  " + r.model + " → uiPlacement." + r.key + " = " + JSON.stringify(r.value)).join("\n");

describe("registry uiPlacement vocabulary", () => {
  it("G1: the declared vocabulary does not contain the retired key names", () => {
    // If someone "fixes" the drift by adding `chat`/`capabilities` to the
    // allowlist, the real bug survives: the declared flags stay absent on those
    // models and the `!== false` gate keeps treating them as permitted.
    for (const retired of RETIRED_UI_KEYS) {
      expect(
        UI_PLACEMENT_KEYS,
        "'" +
          retired +
          "' must not be added to UI_PLACEMENT_KEYS — map it to its declared " +
          "equivalent (mainApiSelectable / capabilitiesSelectable) in the data instead",
      ).not.toContain(retired);
    }
    // The two declared equivalents this drift maps onto must actually exist.
    expect(UI_PLACEMENT_KEYS).toContain("mainApiSelectable");
    expect(UI_PLACEMENT_KEYS).toContain("capabilitiesSelectable");
  });

  it("G2: every uiPlacement key in the truth registry is declared", () => {
    const bad = undeclaredPlacementKeys(load(TRUTH_REL));
    expect(
      bad.length,
      "undeclared uiPlacement keys in " +
        TRUTH_REL +
        " (" +
        bad.length +
        "):\n" +
        fmt(bad) +
        "\n  FIX: rewrite those keys as mainApiSelectable / capabilitiesSelectable",
    ).toBe(0);
  });

  it("G3: every uiPlacement key in the shipped legacy copy is declared", () => {
    // package.json build.files ships src/**/*, so this copy is packaged too.
    const bad = undeclaredPlacementKeys(load(LEGACY_REL));
    expect(
      bad.length,
      "undeclared uiPlacement keys in " +
        LEGACY_REL +
        " (" +
        bad.length +
        "):\n" +
        fmt(bad) +
        "\n  FIX: fix " +
        TRUTH_REL +
        " then run `npm run registry:sync`",
    ).toBe(0);
  });

  it("G4: no non-chat specialised model leaves mainApiSelectable unspecified", () => {
    const bad = unspecifiedMainApi(load(TRUTH_REL));
    expect(
      bad,
      "these non-chat specialised models omit uiPlacement.mainApiSelectable (" +
        bad.length +
        "). api-keys-models.js gates with `mainApiSelectable !== false`, so " +
        "UNSPECIFIED reads as PERMITTED — they were protected only by the " +
        "chat-category check, not the documented double-gate. Declare false explicitly:\n  " +
        bad.join("\n  "),
    ).toEqual([]);
  });

  it("G5 control: the checker flags a synthetic offender and clears a clean model", () => {
    const synthetic = {
      providers: {
        p: {
          models: {
            "dirty-model": { categories: ["chat"], uiPlacement: { chat: false, mainApiSelectable: true } },
            "clean-model": { categories: ["chat"], uiPlacement: { mainApiSelectable: true } },
          },
        },
      },
    };
    const flagged = undeclaredPlacementKeys(synthetic);
    expect(flagged).toHaveLength(1);
    expect(flagged[0]).toMatchObject({ model: "p/dirty-model", key: "chat", value: false });

    const cleanOnly = {
      providers: { p: { models: { m: { categories: ["chat"], uiPlacement: { mainApiSelectable: false } } } } },
    };
    expect(undeclaredPlacementKeys(cleanOnly)).toHaveLength(0);
  });
});
