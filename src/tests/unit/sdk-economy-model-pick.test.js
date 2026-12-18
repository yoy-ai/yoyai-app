// sdk-economy-model-pick.test.js — node:test lane (vitest auto-excludes via runner marker
// in vitest.node-test-excludes.js: imports node:test, no vitest import, no dual-runner shim).
//
// PIN (Charles, 2026-11-29 fleet check): _pickEconomyModelId in
// src/runtime/sdk/providers-internal.js called registryLoader.getRegistryClient()
// — an API that has never existed in src/ai/registry-loader.js (it exports
// getModelsByProvider directly). The TypeError was swallowed by the local
// try/catch and only left a debug line, so the economy-model override silently
// NEVER applied: internal tasks (memory, summaries, lessons, titles,
// quality-gate) always ran on the primary model.
//
// Live evidence: Mini1 keep-alive log 2026-11-29 23:23 —
// "[SDK:Providers] economy-model lookup failed: registryLoader.getRegistryClient is not a function".
//
// RED on main (cf4210dae): economy override never fires → primary kept,
// isEconomyModel never set. GREEN after fix: real registry API is used →
// economy/cheapest same-provider model applied.

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

const REPO = path.join(__dirname, "..", "..", "..");
const pi = require(path.join(REPO, "src", "runtime", "sdk", "providers-internal.js"));
const rl = require(path.join(REPO, "src", "ai", "registry-loader.js"));

function pickEligibleProvider() {
  const providers = Object.keys(rl.loadRegistry().providers || {});
  for (const p of providers) {
    const models = rl.getModelsByProvider(p);
    if (!models.length) continue;
    if (models.some((m) => m.chatRole === "economy")) return p;
    const eligible = models.filter((m) => m.chatRole !== "not-chat" && m.chatRole !== "specialized");
    if (eligible.length > 1) return p;
  }
  return null;
}

test("registry-loader API contract: getModelsByProvider exists; getRegistryClient never did (phantom pin)", () => {
  assert.strictEqual(typeof rl.getModelsByProvider, "function");
  // Documents the phantom that caused the silent failure. If a real
  // getRegistryClient is ever added, revisit the call shape deliberately.
  assert.strictEqual(typeof rl.getRegistryClient, "undefined");
});

test("selectInternalModel applies economy override (was silent null via phantom getRegistryClient)", () => {
  const provider = pickEligibleProvider();
  assert.ok(provider, "registry must contain at least one provider with an economy pick");
  pi._wire({
    selectModel: function () {
      return {
        modelName: "primary-stub",
        provider: provider,
        selectedEntry: { provider: provider, key: "stub-key" },
      };
    },
    createProviderInstance: function (prov, key) {
      return function (modelId) {
        return { provider: prov, modelId: modelId, stub: true };
      };
    },
  });
  const result = pi.selectInternalModel({});
  assert.ok(result, "selection returned");
  assert.strictEqual(result.isEconomyModel, true, "economy override must apply for provider " + provider);
  assert.notStrictEqual(result.modelName, "primary-stub");
  assert.ok(result.model && result.model.modelId === result.modelName, "wrapped model must match economy pick");
});
