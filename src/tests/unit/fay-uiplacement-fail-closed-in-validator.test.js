/**
 * fay-uiplacement-fail-closed-in-validator.test.js — the undeclared-uiPlacement gate
 * lives OUTSIDE the single source of truth, so callers that were never taught about it
 * publish vocabulary drift.
 *
 * WHY THIS EXISTS (measured 2026-12-13 on origin/main 5a1e652b9):
 *   The same defect class was fixed twice, two different ways:
 *     riskFlag    -> ctx.err() inside validateRegistry()      (validateRiskFlags, "publish blocked")
 *     uiPlacement -> ctx.warn() inside validateRegistry(), promoted to fatal only by
 *                    src/ai/registry-fatal-warnings.js, which the CALLER must consult.
 *
 *   Measured on main: validateRegistry() on a registry carrying {"chat": false} returns
 *     errors = 0, warnings = 1, valid = true
 *   i.e. the validator itself says the registry is publishable.
 *
 *   Only 2 of the 7 callers consult partitionWarnings() (scripts/validate-registry.js,
 *   scripts/sync-registry.js). The one that matters most does NOT:
 *
 *     src/ai/registry-auto-updater.js:245
 *       if (!_schemaReport.valid) { report.summary.published = false; ... }
 *
 *   That is the weekly cloud job that pushes the registry to users, and it gates purely
 *   on `valid` === (errors.length === 0). So an undeclared uiPlacement key sails through
 *   the auto-updater and ships. That is precisely how the retired pair
 *   {"capabilities": true, "chat": false} reached 15 shipped models and silently widened
 *   the model picker (api-keys-models.js reads `uiPlacement?.mainApiSelectable !== false`).
 *
 *   A gate that any new caller can bypass by not knowing about it is not a gate.
 *
 * INVARIANTS LOCKED HERE
 *   G1 an undeclared uiPlacement key is an ERROR returned by validateRegistry() itself,
 *      so every caller inherits the gate without opting in.
 *   G2 `valid` is false for such a registry — the exact flag registry-auto-updater.js
 *      and every other consumer already gates on.
 *   G3 G4 no over-blocking: the shipped truth registry still has errors===0/valid===true,
 *      and the 8 DECLARED uiPlacement keys are never errors.
 *
 * FIX WHEN THIS FAILS: mirror validateRiskFlags() — report the undeclared key via ctx.err()
 * in validatePlacement() (src/ai/registry-schema/validator-sections.js), keeping the
 * warning so registry-fatal-warnings.js and its consumers keep working unchanged.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const req = createRequire(import.meta.url);
const { validateRegistry, UI_PLACEMENT_KEYS } = req("../../ai/registry-schema.js");

const TRUTH = path.join(HERE, "..", "..", "ai", "ai-model-registry.json");

const loadTruth = () => JSON.parse(fs.readFileSync(TRUTH, "utf8"));
const clone = (o) => JSON.parse(JSON.stringify(o));

/** First provider/model pair in the registry, with a callback to mutate that model. */
function withFirstModel(mutate) {
  const reg = clone(loadTruth());
  let target = null;
  for (const [pid, prov] of Object.entries(reg.providers || {})) {
    for (const [mid, model] of Object.entries(prov.models || {})) {
      mutate(model, `providers.${pid}.models.${mid}`);
      target = `providers.${pid}.models.${mid}`;
      break;
    }
    if (target) break;
  }
  expect(target, "truth registry must contain at least one provider+model").toBeTruthy();
  return { reg, target };
}

/** Does any error entry mention this model path + the undeclared key? */
function errorsMention(report, modelPath, key) {
  return (report.errors || []).some((e) => {
    const p = String(e.path || "");
    return p.includes(modelPath) && p.includes(".uiPlacement." + key);
  });
}

describe("undeclared uiPlacement keys fail closed inside validateRegistry()", () => {
  it("G1: the validator itself reports an undeclared uiPlacement key as an ERROR", () => {
    const { reg, target } = withFirstModel((m) => {
      m.uiPlacement = Object.assign({}, m.uiPlacement, { chat: false });
    });
    const report = validateRegistry(reg);
    expect(
      errorsMention(report, target, "chat"),
      "an undeclared uiPlacement key must be an ERROR, not only a warning — " +
        "otherwise every caller that gates on .valid (registry-auto-updater.js) publishes it.\n" +
        "errors=" +
        JSON.stringify((report.errors || []).map((e) => e.path)) +
        "\n" +
        "warnings=" +
        JSON.stringify((report.warnings || []).map((w) => w.path)),
    ).toBe(true);
  });

  it("G2: `valid` is false for a registry with an undeclared uiPlacement key", () => {
    const { reg } = withFirstModel((m) => {
      m.uiPlacement = Object.assign({}, m.uiPlacement, { capabilities: true });
    });
    const report = validateRegistry(reg);
    expect(
      report.valid,
      "`valid` is the exact flag registry-auto-updater.js gates publication on; " +
        "it must be false when the uiPlacement vocabulary drifts",
    ).toBe(false);
  });

  it("G3: the shipped truth registry stays publishable (no over-blocking)", () => {
    const report = validateRegistry(loadTruth());
    expect(report.errors, "truth registry must have 0 errors").toHaveLength(0);
    expect(report.valid).toBe(true);
  });

  it("G4: every DECLARED uiPlacement key is accepted (no over-blocking)", () => {
    expect(UI_PLACEMENT_KEYS.length).toBeGreaterThan(0);
    const { reg, target } = withFirstModel((m) => {
      const decl = {};
      for (const k of UI_PLACEMENT_KEYS) decl[k] = false;
      // keep categories/chat contract satisfied: no selectable flags are true.
      m.uiPlacement = decl;
      m.hidden = true; // declared key set is false, so this is only about vocabulary
    });
    const report = validateRegistry(reg);
    const vocabErrors = (report.errors || []).filter((e) => String(e.msg || "").includes("unknown uiPlacement key"));
    expect(vocabErrors, "declared uiPlacement keys must never be vocabulary errors (" + target + ")").toHaveLength(0);
  });
});
