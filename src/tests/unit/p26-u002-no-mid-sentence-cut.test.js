// p26-u002 — mid-sentence cut-off regression tests
// (a) non-streaming agentic turns (toolCount>0) escape the flat 60s abort cap
//     that used to kill autoloop/refine-loop/onStream:null turns mid-sentence;
// (b) a TEXT reply truncated by the provider's output limit (finish_reason=
//     "length") is no longer handed to the user silently — it is logged with
//     real numbers and marked so the user knows to say "continue".
const path = require("path");

const ENGINE_PATH = path.join(__dirname, "..", "..", "ai", "engine.js");
const HELPERS_PATH = path.join(__dirname, "..", "..", "ai", "engine-helpers.js");

function freshRequire(p) {
  delete require.cache[require.resolve(p)];
  return require(p);
}

function stubEngine() {
  const { AIEngine } = freshRequire(ENGINE_PATH);
  const engine = new AIEngine({ dataDir: "/tmp/p26-u002-test" });
  engine.failover = { on() {}, getNextKey: async () => null, getAllKeys: () => [] };
  engine.telemetry = { logEvent() {} };
  return engine;
}

const TRUNCATED_ROUND = {
  response: { ok: true },
  data: {
    choices: [
      {
        finish_reason: "length",
        message: { content: "The fix works because the relay now buffers each chunk and" },
      },
    ],
    usage: { prompt_tokens: 100, completion_tokens: 500, total_tokens: 600 },
  },
};

const COMPLETE_ROUND = {
  response: { ok: true },
  data: { choices: [{ finish_reason: "stop", message: { content: "All done." } }], usage: { prompt_tokens: 1 } },
};

describe("p26-u002 — no mid-sentence cut-off", () => {
  it("resolveProviderTimeout: non-streaming TOOL turns get the 300s agentic ceiling", () => {
    const { resolveProviderTimeout } = freshRequire(HELPERS_PATH);
    // existing streaming path still honoured
    expect(resolveProviderTimeout("glm-5.3", 60000, { streaming: true })).toBe(300000);
    // NEW: tool-carrying non-streaming turns escape the 60s abort cap
    expect(resolveProviderTimeout("glm-5.3", 60000, { streaming: false, toolCount: 5 })).toBe(300000);
    expect(resolveProviderTimeout("glm-5.3", 45000, { toolCount: 1 })).toBe(300000);
    // plain non-streaming single-shot calls keep their tight cap
    expect(resolveProviderTimeout("glm-5.3", 60000, { streaming: false, toolCount: 0 })).toBe(60000);
    expect(resolveProviderTimeout("glm-5.3", 60000, {})).toBe(60000);
    expect(resolveProviderTimeout("glm-5.3", undefined, { toolCount: 2 })).toBe(300000);
  });

  it("a reply truncated by the output limit is marked for the user, not handed over silently", async () => {
    const engine = stubEngine();
    engine._callOpenAICompatible = async () => TRUNCATED_ROUND;
    const out = await engine._callProvider(
      { provider: "zai-coding", model: "glm-5.3-flash", key: "k" },
      [],
      [],
      [],
      60000,
    );
    expect(out.response).toContain("The fix works because the relay now buffers");
    expect(out.response).toMatch(/hit the model's output limit/);
    expect(out.response).toMatch(/continue/i);
  });

  it("a complete reply (finish_reason=stop) is returned untouched — no false warning", async () => {
    const engine = stubEngine();
    engine._callOpenAICompatible = async () => COMPLETE_ROUND;
    const out = await engine._callProvider(
      { provider: "zai-coding", model: "glm-5.3-flash", key: "k" },
      [],
      [],
      [],
      60000,
    );
    expect(out.response).toBe("All done.");
    expect(out.response).not.toMatch(/output limit/);
  });
});
