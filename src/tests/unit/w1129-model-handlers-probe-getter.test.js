/**
 * [PORT win#911 → mac 2026-11-29] MODEL-HANDLERS probe getter + lookupRegistry.
 *
 * Two live mechanisms Windows fixed (QA-verified):
 *   G1 — qa-nerve-zone-registration passes `modelProbe: () => modelProbe` (a
 *        getter). model-handlers destructured it once, so `modelProbe.probeEndpoint`
 *        on the getter answered "is not a function" at runtime and silently
 *        disabled endpoint probing + probed-limit writes.
 *   G2 — "lookup-model-oracle" called modelProbe.lookupOracle(); Mac's
 *        ai/model-probe.js exports lookupRegistry() — lookupOracle never
 *        existed, so the channel always answered "…is not a function"
 *        (renderer api-keys-mgmt.js:104 is the only caller).
 *
 * Contract: deps.modelProbe may be the module OR a getter; the oracle lookup
 * prefers lookupRegistry and stays honest when neither exists.
 * Harness mirrors model-handlers-ipc-smoke.test.js (C785-2): plain require,
 * no electron, handler map stub for ipcMain.
 */

const registerModelHandlers = require("../../ipc/model-handlers.js");

function makeHarness(modelProbeDep) {
  const handlers = new Map();
  const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
  registerModelHandlers(ipcMain, {
    chatWithAI: async () => ({ success: true }),
    modelProbe: modelProbeDep,
  });
  const call = async (ch, payload) => handlers.get(ch)(null, payload);
  return { call };
}

const GETTER_PROBE = () => ({
  probeEndpoint: async () => ({ contextWindow: 200000 }),
  lookupRegistry: async (modelId) => ({ contextWindow: 200000, modelId }),
  setProbedLimits: () => {},
});

describe("model-handlers: probe getter + oracle lookup (win#911)", () => {
  it("G1: probe-endpoint works when deps.modelProbe is a GETTER function", async () => {
    const { call } = makeHarness(GETTER_PROBE);
    const r = await call("probe-endpoint", { endpoint: "https://x/v1", apiKey: "k", modelId: "m" });
    expect(r.success).toBe(true);
    expect(r.contextWindow).toBe(200000);
  });

  it("G1-regression: probe-endpoint still works when deps.modelProbe IS the module", async () => {
    const { call } = makeHarness(GETTER_PROBE());
    const r = await call("probe-endpoint", { endpoint: "https://x/v1", apiKey: "k", modelId: "m" });
    expect(r.success).toBe(true);
  });

  it("G2: lookup-model-oracle uses lookupRegistry (lookupOracle never existed)", async () => {
    const { call } = makeHarness(GETTER_PROBE);
    const r = await call("lookup-model-oracle", { modelId: "glm-5.3" });
    expect(r.success).toBe(true);
    expect(r.contextWindow).toBe(200000);
  });
});
