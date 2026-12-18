/**
 * fay-capabilities-fail-closed-in-validator.test.js — the undeclared-capability gate
 * is advisory-only, so the validator itself declares a drifting registry publishable.
 *
 * WHY THIS EXISTS (measured 2026-12-13 on origin/main 5a1e652b9):
 *   The defect class was fixed for riskFlags (ctx.err) and for uiPlacement (PR #5165),
 *   but validateCapabilities() still reports an undeclared capability key with
 *   ctx.warn() ONLY.
 *
 *   validateRegistry() computes:  valid === (errors.length === 0)
 *   so a warning cannot block a publish.
 *
 *   MEASURED on unmodified origin/main:
 *     injecting {"totallyUndeclaredCapability": true} into a shipped visible model
 *       -> valid = true, errors = 0, warnings = 78 (exactly 1 of them is the
 *          undeclared capability key)
 *   i.e. the single source of truth said "publishable".
 *
 *   The caller that makes this dangerous is the weekly cloud push:
 *     src/ai/registry-auto-updater.js:245
 *       if (!_schemaReport.valid) { report.summary.published = false; ... }
 *   It gates purely on `valid`, and it never consults partitionWarnings().
 *   So vocabulary drift in `capabilities` ships to users.
 *
 *   This is not hypothetical: the comment in validatePlacement() (PR #5165) records that
 *   the retired pair {"capabilities": true, "chat": false} reached 15 shipped models and
 *   silently widened the model picker. The `capabilities` half of that pair was allowed
 *   through by this warn-only check.
 *
 *   A gate that a caller bypasses by not knowing about it is not a gate.
 *
 * INVARIANTS LOCKED HERE
 *   G1 an undeclared capability key is an ERROR returned by validateRegistry() itself,
 *      so every caller inherits the gate without opting in.
 *   G2 `valid` is false for such a registry — the exact flag registry-auto-updater.js
 *      already gates on.
 *   G3 no over-blocking: the shipped truth registry still has errors===0 / valid===true.
 *   G4 no over-blocking: every DECLARED capability key is accepted without an error.
 *
 * FIX WHEN THIS FAILS: mirror validateRiskFlags() — report the undeclared key via
 * ctx.err() in validateCapabilities() (src/ai/registry-schema/validator-sections.js),
 * keeping the warning so registry-fatal-warnings.js consumers keep working unchanged.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const req = createRequire(import.meta.url);
const { validateRegistry, CAPABILITY_KEYS } = req("../../ai/registry-schema.js");

const TRUTH = path.join(HERE, "..", "..", "ai", "ai-model-registry.json");

const loadTruth = () => JSON.parse(fs.readFileSync(TRUTH, "utf8"));
const clone = (o) => JSON.parse(JSON.stringify(o));

/** First VISIBLE model that already declares a capabilities object, plus its path. */
function firstModelWithCapabilities(reg) {
  for (const [pid, prov] of Object.entries(reg.providers || {})) {
    for (const [mid, model] of Object.entries(prov.models || {})) {
      if (model.hidden !== true && model.capabilities && typeof model.capabilities === "object") {
        return { model, target: `providers.${pid}.models.${mid}` };
      }
    }
  }
  return { model: null, target: null };
}

/** Does any error entry mention this model path and the given capability key? */
function errorsMention(report, modelPath, key) {
  return (report.errors || []).some((e) => {
    const p = String(e.path || "");
    return p.includes(modelPath) && p.includes(".capabilities." + key);
  });
}

describe("undeclared capability keys fail closed inside validateRegistry()", () => {
  it("G1: the validator itself reports an undeclared capability key as an ERROR", () => {
    const reg = clone(loadTruth());
    const { model, target } = firstModelWithCapabilities(reg);
    expect(target, "truth registry must contain a visible model with capabilities").toBeTruthy();

    const KEY = "totallyUndeclaredCapability";
    expect(CAPABILITY_KEYS.indexOf(KEY), "fixture key must NOT be in the vocabulary").toBe(-1);

    model.capabilities = { ...model.capabilities, [KEY]: true };

    const report = validateRegistry(reg);
    expect(
      errorsMention(report, target, KEY),
      `undeclared capability key "${KEY}" must be an error at ${target} (was warn-only)`,
    ).toBe(true);
  });

  it("G2: `valid` is false for a registry with an undeclared capability key", () => {
    const reg = clone(loadTruth());
    const { model } = firstModelWithCapabilities(reg);
    model.capabilities = { ...model.capabilities, totallyUndeclaredCapability: true };

    const report = validateRegistry(reg);
    // registry-auto-updater.js:245 gates publication on exactly this flag.
    expect(report.valid, "valid must be false or the weekly cloud push ships the drift").toBe(false);
  });

  it("G3: the shipped truth registry stays publishable (no over-blocking)", () => {
    const report = validateRegistry(clone(loadTruth()));
    const capErrors = (report.errors || []).filter((e) => String(e.path || "").includes(".capabilities."));
    expect(capErrors, "shipped registry must not gain capability errors").toEqual([]);
    expect(report.errors, "shipped truth registry must stay error-free").toEqual([]);
    expect(report.valid, "shipped truth registry must stay valid").toBe(true);
  });

  it("G4: every DECLARED capability key is accepted (no over-blocking)", () => {
    expect(Array.isArray(CAPABILITY_KEYS)).toBe(true);
    expect(CAPABILITY_KEYS.length).toBeGreaterThan(0);

    const reg = clone(loadTruth());
    const { model, target } = firstModelWithCapabilities(reg);
    expect(target).toBeTruthy();

    const declared = {};
    for (const k of CAPABILITY_KEYS) declared[k] = true;
    model.capabilities = declared;

    const report = validateRegistry(reg);
    for (const k of CAPABILITY_KEYS) {
      expect(errorsMention(report, target, k), `declared capability key "${k}" must never be an error`).toBe(false);
    }
  });
});
