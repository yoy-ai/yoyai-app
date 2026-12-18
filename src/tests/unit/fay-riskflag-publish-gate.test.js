/**
 * fay-riskflag-publish-gate.test.js
 *
 * Fay — 2026-12-13
 *
 * DEFECT (measured on origin/main 2a9e97f8d, not guessed):
 *   validateRegistry() decides validity with `valid: errors.length === 0`
 *   (src/ai/registry-schema/validator.js). But validateRiskFlags() reported an
 *   undeclared riskFlag with ctx.warn (validator-sections.js L183). A warning is not
 *   an error, so a feed carrying a riskFlag the schema never declared returned PASS
 *   and could be published.
 *
 *   Probe on pristine main: baseline valid=true/errors=0. Injecting
 *   "totally-undeclared-flag" into openai/gpt-5.4 gave valid=TRUE, errors=0,
 *   warnings=1. The gate passed a feed that would have shipped a flag outside the
 *   contract — which is precisely how the four billing flags reached users undeclared
 *   before #5158 completed the vocabulary.
 *
 * WHY THIS MATTERS MORE THAN THE UNIT GUARD:
 *   #5158 added fay-riskflag-vocabulary-drift.test.js, which pins the CURRENT data.
 *   That test protects PRs. The weekly cloud publish does NOT go through a PR — it
 *   goes through validate-registry.js, this validator. So the data guard and the
 *   publish gate must both fail closed, otherwise the next undeclared flag ships on a
 *   green build with nobody in the loop.
 *
 * THE FIX: promote that ctx.warn to ctx.err. Behaviour-neutral for correct data
 * (declared flags are untouched; TERMINAL_RISK_FLAGS hiding is a separate, unchanged
 * rule), and fail-closed for drift.
 *
 * This test fails on origin/main (injected flag still returns valid=true) and passes
 * once the gate fails closed.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import schema from "../../ai/registry-schema.js";

const REPO = path.resolve(__dirname, "../../..");
const REGISTRIES = ["src/ai-model-registry.json", "src/ai/ai-model-registry.json"];

function loadRegistry(rel) {
  return JSON.parse(fs.readFileSync(path.join(REPO, rel), "utf8"));
}

/** Deep clone so each case starts from a pristine copy of the shipped feed. */
function cloneRegistry(rel) {
  return JSON.parse(JSON.stringify(loadRegistry(rel)));
}

/** First provider/model pair in the feed — used as a real, not synthetic, carrier. */
function firstModel(reg) {
  const pid = Object.keys(reg.providers)[0];
  const mid = Object.keys(reg.providers[pid].models)[0];
  return { pid, mid, model: reg.providers[pid].models[mid] };
}

describe("riskFlag publish gate fails closed", () => {
  it("passes the shipped registry copies (gate stays green on correct data)", () => {
    for (const rel of REGISTRIES) {
      const res = schema.validateRegistry(loadRegistry(rel));
      expect(res.errors, `${rel} must have no errors: ${JSON.stringify(res.errors.slice(0, 3))}`).toEqual([]);
      expect(res.valid).toBe(true);
    }
  });

  it("rejects a riskFlag missing from the declared vocabulary", () => {
    const rel = REGISTRIES[0];
    const reg = cloneRegistry(rel);
    const { pid, mid, model } = firstModel(reg);
    model.riskFlags = [...(model.riskFlags || []), "totally-undeclared-flag"];

    const res = schema.validateRegistry(reg);

    // The whole point: this used to be a warning, so valid stayed true.
    expect(res.valid, `${pid}/${mid} with an undeclared flag must NOT be publishable`).toBe(false);

    const hits = res.errors.filter((e) => /riskFlags/.test(e.path) && /totally-undeclared-flag/.test(e.msg));
    expect(hits.length, `expected an error naming the flag, got: ${JSON.stringify(res.errors.slice(0, 5))}`).toBe(1);

    // The error must be actionable: it names the offending model and says publishing is blocked.
    expect(hits[0].path).toContain(pid);
    expect(hits[0].path).toContain(mid);
    expect(hits[0].msg).toMatch(/publish blocked/i);
  });

  it("does not silently downgrade the block to a warning", () => {
    const reg = cloneRegistry(REGISTRIES[0]);
    const { model } = firstModel(reg);
    model.riskFlags = [...(model.riskFlags || []), "another-undeclared-flag"];

    const res = schema.validateRegistry(reg);

    // If this ever regresses to ctx.warn, the errors array empties and valid flips
    // back to true — which is exactly the shipped defect. Pin both sides.
    expect(res.errors.some((e) => /another-undeclared-flag/.test(e.msg))).toBe(true);
    expect(res.warnings.some((e) => /another-undeclared-flag/.test(e.msg))).toBe(false);
  });

  it("still accepts a declared, non-terminal billing flag without hiding the model", () => {
    const reg = cloneRegistry(REGISTRIES[0]);
    const { model } = firstModel(reg);
    // "per-call-billing" is declared in RISK_FLAGS and is NOT terminal, so adding it
    // must not error and must not hide the model.
    model.riskFlags = [...(model.riskFlags || []), "per-call-billing"];

    const res = schema.validateRegistry(reg);
    const flagErrors = res.errors.filter((e) => /per-call-billing/.test(e.msg));
    expect(flagErrors, "a declared flag must never be blocked").toEqual([]);
  });
});
