/**
 * registry-sync-fails-closed-uiplacement.test.js — `npm run registry:sync` must
 * refuse to PROPAGATE a registry carrying an undeclared uiPlacement key.
 *
 * WHY THIS EXISTS (measured 2026-12-13 on origin/main 2d38973d9, i.e. AFTER
 * PR #5162 made the publish gate fatal):
 *   PR #5162 promoted `unknown uiPlacement key` to fatal — but only inside
 *   scripts/validate-registry.js. `validateRegistry()` in registry-schema.js
 *   still reports it as a WARNING, so scripts/sync-registry.js gated on
 *   `check.valid` (errors only) and passed:
 *
 *       grep -c 'uiPlacement' scripts/sync-registry.js   ->  0
 *
 *   sync-registry.js copies the truth file to every runtime copy the app reads
 *   (src/ai-model-registry.json legacy duplicate, ~/YOY/workspace/,
 *   ~/YOY/<Agent>/workspace/ for every HQ agent, the runtime cache) and then
 *   prints RESULT: OK / exit 0. So the CLI refused the drift, told the operator
 *   "map it ... then npm run registry:sync" — and that command shipped it.
 *
 * INVARIANTS LOCKED HERE
 *   G1 one shared policy: the fatal predicate lives in
 *      src/ai/registry-fatal-warnings.js and is not re-implemented per script,
 *      so the publish gate and the propagation step cannot disagree again.
 *   G2 sync-registry.js consults it.
 *   G3 it consults it BEFORE the write loop — a gate placed after the writes
 *      would still propagate the drift and only fail afterwards.
 *   G4 advisory warnings (emoji/pricing/capability) are NOT fatal, so a clean
 *      registry with ordinary warnings still syncs.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const policy = require("../../ai/registry-fatal-warnings.js");

const fatalEntry = {
  path: "providers.openai.models.gpt-5.4.uiPlacement.capabilities",
  msg: "unknown uiPlacement key",
};
const advisoryEmoji = { path: "providers.qwen.models.qwen4-max.emoji", msg: "emoji must be derived" };
const advisoryPricing = { path: "providers.qwen.models.wan2.5-t2v.costUnit", msg: "pricing not verified" };
const advisoryCapability = {
  path: "providers.qwen.models.qwen4-max.capabilities.tools",
  msg: "unknown capability key",
};

describe("registry sync — undeclared uiPlacement keys are refused before propagation", () => {
  it("G1: one shared fatal-warning policy exists and classifies only the uiPlacement class as fatal", () => {
    expect(typeof policy.fatalPlacementWarnings).toBe("function");
    expect(typeof policy.partitionWarnings).toBe("function");

    expect(policy.fatalPlacementWarnings([fatalEntry, advisoryEmoji, advisoryPricing])).toEqual([fatalEntry]);

    const { fatal, advisory } = policy.partitionWarnings([
      fatalEntry,
      advisoryEmoji,
      advisoryPricing,
      advisoryCapability,
    ]);
    expect(fatal).toEqual([fatalEntry]);
    expect(advisory).toHaveLength(3);
  });

  it("G2: sync-registry.js consults the shared policy (no silent second definition)", () => {
    const sync = read("scripts/sync-registry.js");
    expect(sync).toContain("registry-fatal-warnings");
    expect(sync).toContain("fatalPlacementWarnings(check.warnings)");
  });

  it("G3: the gate runs BEFORE the write loop — otherwise sync writes then fails", () => {
    const sync = read("scripts/sync-registry.js");
    const gateAt = sync.indexOf("fatalPlacementWarnings(check.warnings)");
    const writeLoopAt = sync.indexOf("const results = [];");
    expect(gateAt).toBeGreaterThan(-1);
    expect(writeLoopAt).toBeGreaterThan(-1);
    expect(gateAt).toBeLessThan(writeLoopAt);
  });

  it("G4: the publish gate and the sync gate share one definition, not two", () => {
    const validate = read("scripts/validate-registry.js");
    expect(validate).toContain("registry-fatal-warnings");
    expect(validate).toContain("partitionWarnings(r.warnings)");
    // the retired inline duplicate must be gone
    expect(validate).not.toContain("const UNKNOWN_UI_KEY");
  });
});
