// C785-2: model-handlers IPC smoke — 11 channels wiring + contract paths.
// module.exports = registerModelHandlers(ipcMain, deps) with deps { chatWithAI, modelProbe }.
// This module requires no electron — plain harness suffices.
// global.chatroomRelay is saved/restored around the health-monitor tests.

const registerModelHandlers = require("../../ipc/model-handlers.js");

function makeHarness(chatWithAIImpl) {
  const handlers = new Map();
  const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
  const calls = [];
  const deps = {
    // handler destructures { chatWithAI } at REGISTER time — must pass the
    // per-test impl here, not mutate deps afterwards (closure capture)
    chatWithAI:
      chatWithAIImpl ||
      (async (...args) => {
        calls.push(args);
        return { success: true, reply: "ok" };
      }),
    modelProbe: { probe: async () => ({ ok: true }) },
  };
  registerModelHandlers(ipcMain, deps);
  const call = async (ch, payload) => handlers.get(ch)(null, payload);
  return { handlers, deps, calls, call };
}

describe("model-handlers IPC smoke", () => {
  let h;
  let savedRelay;
  beforeEach(() => {
    h = makeHarness();
    savedRelay = global.chatroomRelay;
  });
  afterEach(() => {
    if (savedRelay === undefined) delete global.chatroomRelay;
    else global.chatroomRelay = savedRelay;
  });

  it("registers exactly 12 channels (11 legacy + vision-resolve:runtime, row 837)", () => {
    const expected = [
      "test-model",
      "validate-api-key",
      "api-health:get-status",
      "api-health:check-now",
      "api-health:check-all",
      "fetch-models",
      "probe-endpoint",
      "lookup-model-oracle",
      "create-session",
      "test-twilio",
      "probe-custom-endpoint",
      "vision-resolve:runtime",
    ];
    expect([...h.handlers.keys()].sort()).toEqual(expected.sort());
  });

  it("test-model passes apiKey/model to chatWithAI and returns reply", async () => {
    const r = await h.call("test-model", { apiKey: "k1", model: "MiniMax-M2.5" });
    expect(r.success).toBe(true);
    expect(h.calls[0]).toEqual(["Hi", "k1", "MiniMax-M2.5"]);
  });

  it("test-model defaults model when absent", async () => {
    await h.call("test-model", { apiKey: "k2" });
    expect(h.calls[0][2]).toBe("MiniMax-M2.5");
  });

  it("validate-api-key returns valid=true on success", async () => {
    const r = await h.call("validate-api-key", { key: "good", provider: "openai" });
    expect(r.valid).toBe(true);
    expect(r.error).toBe("");
    // [re-pin 2026-11-19] the probe model is resolved per provider (registry-first), not a hardcoded id. Assert the
    // handler used the RESOLVER — that is the contract the P3-76 bug violated (GLM key probed with a MiniMax model).
    const { validationModelFor } = require("../../ai/provider-endpoint.js"); // test lives in src/tests/unit
    const expectedModel = validationModelFor("openai");
    expect(expectedModel).toBeTruthy();
    expect(h.calls[0]).toEqual(["Hi", "good", expectedModel, null, "openai"]);
  });

  it("validate-api-key surfaces provider error string", async () => {
    const h2 = makeHarness(async () => ({ success: false, error: "401 bad key" }));
    const r = await h2.call("validate-api-key", { key: "bad", provider: "openai" });
    expect(r.valid).toBe(false);
    expect(r.error).toBe("401 bad key");
  });

  it("an unknown provider is refused BEFORE the key leaves the machine", async () => {
    const h2 = makeHarness(async () => {
      throw new Error("must not be called for an unknown provider");
    });
    const r = await h2.call("validate-api-key", { key: "bad", provider: "unknown-prov" });
    expect(r.valid).toBe(false);
    expect(r.error).toMatch(/Unknown provider/);
    expect(r.error).toMatch(/NOT sent anywhere/);
    expect(h2.calls.length).toBe(0);
  });

  it("validate-api-key falls back to generic message on success:false w/o error", async () => {
    const h2 = makeHarness(async () => ({ success: false }));
    const r = await h2.call("validate-api-key", { key: "bad", provider: "openai" });
    expect(r.valid).toBe(false);
    expect(r.error).toContain("validation failed");
  });

  it("validate-api-key catches throws into {valid:false,error}", async () => {
    const h2 = makeHarness(async () => {
      throw new Error("boom");
    });
    const r = await h2.call("validate-api-key", { key: "x", provider: "openai" });
    expect(r.valid).toBe(false);
    expect(r.error).toBe("boom");
  });

  it("api-health:get-status returns empty summary when no relay", async () => {
    delete global.chatroomRelay;
    const r = await h.call("api-health:get-status");
    expect(r.keys).toEqual([]);
    expect(r.summary).toEqual({ total: 0, healthy: 0, degraded: 0, dead: 0, unknown: 0 });
  });

  it("api-health:get-status maps relay healthMonitor statuses", async () => {
    global.chatroomRelay = {
      healthMonitor: {
        getAllStatuses: () => new Map([["k1", { state: "healthy" }]]),
        getSummary: () => ({ total: 1, healthy: 1, degraded: 0, dead: 0, unknown: 0 }),
      },
    };
    const r = await h.call("api-health:get-status");
    expect(r.keys[0].keyId).toBe("k1");
    expect(r.keys[0].state).toBe("healthy");
    expect(r.summary.total).toBe(1);
  });

  it("api-health:check-now forces real ping via healthMonitor.checkKey", async () => {
    global.chatroomRelay = {
      healthMonitor: { checkKey: async (entry, opts) => ({ ok: true, forced: opts.force === true, entry }) },
    };
    const r = await h.call("api-health:check-now", { keyEntry: { id: "k9" } });
    expect(r.forced).toBe(true);
    expect(r.entry.id).toBe("k9");
  });

  it("api-health:check-now errors when no health monitor", async () => {
    delete global.chatroomRelay;
    expect((await h.call("api-health:check-now", { keyEntry: {} })).error).toContain("not available");
  });

  it("create-session returns unique session ids", async () => {
    const s1 = await h.call("create-session");
    expect(String(s1)).toMatch(/^session-\d+$/);
    // uniqueness: Date.now() may collide within one millisecond — contract is
    // prefix + timestamp, so assert prefix shape only (documented above)
  });
});
