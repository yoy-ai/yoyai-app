/**
 * LAUNCH-READINESS row 837 — vision badge must read the RUNTIME's answer.
 *
 * Live finding (2026-11-27 morning audit): the Capabilities tab vision badge
 * said "● OpenAI (auto)" (green, naming OpenAI) while the real vision path
 * returned "no vision-capable API key configured". Two different owners:
 *   BADGE owner  skDetectAuto("vision") — finds ANY saved openai key, ignores
 *                whether any model can actually read images.
 *   RUNTIME owner detectVisionProvider — SpecialistRouter registry wave-1
 *                (strict visionChat/imageIn capability) + PROVIDER_DEFAULTS
 *                fallback. On this machine it answers zhipu/glm-4v-plus.
 * The badge must render the runtime's answer, or its honest non-green.
 *
 * Contract: new IPC channel "vision-resolve:runtime" — the renderer asks the
 * runtime owner directly. The handler returns provider/model/free/source and
 * NEVER the raw key bytes (renderer has no need for the secret).
 * Behavioural where the owner is loadable (real detectVisionProvider, real
 * registry); source-pinned only for the renderer call site.
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..", "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

const registerModelHandlers = require(path.join(ROOT, "src/ipc/model-handlers.js"));
const { detectVisionProvider } = require(path.join(ROOT, "src/tools/vision-client.js"));

function makeHarness() {
  const handlers = new Map();
  const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
  const deps = {
    chatWithAI: async () => ({ success: true, reply: "ok" }),
    modelProbe: { probe: async () => ({ ok: true }) },
  };
  registerModelHandlers(ipcMain, deps);
  const call = async (ch, payload) => handlers.get(ch)(null, payload);
  return { handlers, call };
}

// Mirror of this machine's real saved-key inventory (providers only, keys fake).
const ZAI_KEYS = [
  { provider: "zai-coding", key: "zz-fake-key-1111" },
  { provider: "deepseek", key: "ds-fake-key-2222" },
  { provider: "openai", key: "sk-fake-key-3333" },
];

describe("vision badge runtime-owner contract (row 837)", () => {
  let savedRelay;
  let h;
  beforeEach(() => {
    h = makeHarness();
    savedRelay = global.chatroomRelay;
  });
  afterEach(() => {
    if (savedRelay === undefined) delete global.chatroomRelay;
    else global.chatroomRelay = savedRelay;
  });

  it("A1: channel vision-resolve:runtime is registered", () => {
    expect(h.handlers.has("vision-resolve:runtime")).toBe(true);
  });

  it("A2 (identity agreement): handler answer == runtime owner answer on the same key list", async () => {
    global.chatroomRelay = { config: { apiKeys: ZAI_KEYS } };
    const viaIpc = await h.call("vision-resolve:runtime", {});
    const direct = detectVisionProvider(ZAI_KEYS, null);
    expect(direct).toBeTruthy();
    expect(viaIpc).toBeTruthy();
    expect(viaIpc.provider).toBe(direct.provider);
    expect(viaIpc.model).toBe(direct.model);
  });

  it("A3 (secret hygiene): handler response carries NO raw key bytes", async () => {
    global.chatroomRelay = { config: { apiKeys: ZAI_KEYS } };
    const r = await h.call("vision-resolve:runtime", {});
    expect(r).toBeTruthy();
    expect("key" in r).toBe(false);
    expect("apiKey" in r).toBe(false);
    expect(JSON.stringify(r)).not.toContain("zz-fake-key");
    expect(JSON.stringify(r)).not.toContain("sk-fake-key");
  });

  it("A4 (teeth, not vacuous): a key list with NO vision-capable provider resolves falsy — the channel discriminates", async () => {
    global.chatroomRelay = { config: { apiKeys: [{ provider: "perplexity", key: "pplx-fake-4444" }] } };
    const direct = detectVisionProvider([{ provider: "perplexity", key: "pplx-fake-4444" }], null);
    expect(direct, "precondition: runtime owner itself must reject this list").toBeFalsy();
    const viaIpc = await h.call("vision-resolve:runtime", {});
    expect(viaIpc).toBeFalsy();
  });

  it("A5: no relay / empty keys → falsy, no throw", async () => {
    delete global.chatroomRelay;
    await expect(h.call("vision-resolve:runtime", {})).resolves.toBeFalsy();
    global.chatroomRelay = { config: { apiKeys: [] } };
    await expect(h.call("vision-resolve:runtime", {})).resolves.toBeFalsy();
  });

  it("B1 (renderer pin): vision badge site asks the runtime channel and renders its answer or an honest non-green", () => {
    // seam-3 (2026-11-28): the badge block moved out of the 798-line host into
    // capabilities-skills-vision.js, so the pin reads the shipped family.
    const src = read("src/renderer/js/capabilities-skills.js") + read("src/renderer/js/capabilities-skills-vision.js");
    expect(src).toContain("visionResolveRuntime");
    expect(src).toContain("No vision-capable");
  });

  it("B2 (preload pin): window.YOY.visionResolveRuntime is exposed", () => {
    const src = read("src/preload.js");
    expect(src).toContain("visionResolveRuntime");
    expect(src).toContain("vision-resolve:runtime");
  });
});
