// W235 PROVIDER MATRIX — LAUNCH READINESS (debt row 10.0 src::launch::src/ipc/model-handlers.js::160).
// fetchModels() used a HAND-COPIED endpoints map; `zai-coding` (YOY's own primary
// provider) returned "Unsupported provider: zai-coding". Contract locked here:
//   1. EVERY cloud id in the COMPAT_PROVIDERS registry must reach model discovery —
//      never resolve to "Unsupported provider" (adding a registry provider without
//      discovery now fails this suite automatically — the enumeration is live).
//   2. EVERY PROVIDER_ID_ALIASES alias must route to its canonical endpoint.
//   3. lmstudio / ollama keep their local discovery branches (stable user copy).
//   4. zai-coding must hit the CODING endpoint (api.z.ai/api/coding/paas/v4/models),
//      NOT the pay-as-you-go one — that is the entire point of the id.
// Zero-network guard: global fetch is replaced by a bounded probe BEFORE any
// handler call, so a resolved provider throws NOOP-FETCH-EDGE and an unresolved
// one returns the Unsupported envelope. The probe records the URL so we can
// assert the exact endpoint used. On the UNFIXED tree this file runs RED
// (zai-coding / zai / z.ai resolve to Unsupported provider).

const registerModelHandlers = require("../../ipc/model-handlers.js");
const { COMPAT_PROVIDERS, PROVIDER_ID_ALIASES } = require("../../runtime/sdk/providers-data");

const g = global;
const LOCAL_BRANCH_IDS = new Set(["lmstudio", "ollama"]);

// NULL-SAFE base extraction: COMPAT_PROVIDERS entries for openai/anthropic/
// google/together carry baseURL === null (bespoke-map ids) and missing ids
// yield undefined. String(null)==="null" / String(undefined)==="undefined" are
// TRUTHY garbage — never feed them to regex filters.
const baseOf = (id) => {
  const b = COMPAT_PROVIDERS[id] && COMPAT_PROVIDERS[id].baseURL;
  return typeof b === "string" ? b : "";
};

// Cloud matrix under test = every registry id that is not localhost-bound and not
// one of the three bespoke native branches (openai/anthropic/google handled above
// the endpoints map with their own key guards).
const CLOUD_IDS = Object.keys(COMPAT_PROVIDERS).filter((id) => {
  const base = baseOf(id);
  if (LOCAL_BRANCH_IDS.has(id)) return false;
  return base && !/^https?:\/\/(localhost|127\.)/.test(base);
});

function makeHarness() {
  const handlers = new Map();
  const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
  registerModelHandlers(ipcMain, {
    chatWithAI: async () => ({ success: true }),
    modelProbe: { probe: async () => ({ ok: true }) },
  });
  return async (payload) => handlers.get("fetch-models")(null, payload);
}

let callFetchModels;
let savedFetch;

beforeAll(() => {
  savedFetch = g.fetch;
  g.__pmProbe = { lastUrl: null };
  g.fetch = (url) => {
    g.__pmProbe.lastUrl = String(url);
    throw new TypeError("NOOP-FETCH-EDGE");
  };
  callFetchModels = makeHarness();
});

afterAll(() => {
  g.fetch = savedFetch;
  delete g.__pmProbe;
});

describe("w235 provider matrix — every provider id is launch-discoverable", () => {
  it("prints the full provider matrix under test", () => {
    console.log(
      `[w235] COMPAT_PROVIDERS(${Object.keys(COMPAT_PROVIDERS).length}):`,
      Object.keys(COMPAT_PROVIDERS).join(" "),
    );
    console.log(
      `[w235] PROVIDER_ID_ALIASES(${Object.keys(PROVIDER_ID_ALIASES).length}):`,
      Object.keys(PROVIDER_ID_ALIASES).join(" "),
    );
    console.log(`[w235] cloud matrix ids(${CLOUD_IDS.length}):`, CLOUD_IDS.join(" "));
    expect(CLOUD_IDS.length).toBeGreaterThan(15);
  });

  it.each(CLOUD_IDS)("registry id %s never resolves to Unsupported provider", async (provider) => {
    const r = await callFetchModels({ provider, apiKey: "w235-test-key" });
    expect(r.error).not.toMatch(/^Unsupported provider/);
    expect(r.error).toBe("NOOP-FETCH-EDGE");
  });

  it.each(Object.keys(PROVIDER_ID_ALIASES))("alias %s routes to its canonical endpoint", async (alias) => {
    const r = await callFetchModels({ provider: alias, apiKey: "w235-test-key" });
    const canonical = PROVIDER_ID_ALIASES[alias];
    // A direct registry id ALWAYS wins over its canonical mapping (e.g.
    // "zai-coding" is itself a registry id pointing at the CODING endpoint —
    // more specific than canonical "zai"). google/openai/anthropic/together
    // have NO registry baseURL — they are bespoke-map ids on this channel.
    const cloudBases = [alias, canonical].map(baseOf).filter((b) => b && !/^https?:\/\/(localhost|127\.)/.test(b));
    const canonBase = baseOf(canonical);
    if (cloudBases.length > 0) {
      expect(r.error).not.toMatch(/^Unsupported provider/);
      expect(r.error).toBe("NOOP-FETCH-EDGE");
      const url = String(g.__pmProbe.lastUrl);
      const hit = cloudBases.some((b) => {
        const t = b.replace(/\/$/, "");
        return url.startsWith(t) && (url.length === t.length || "/?#".includes(url[t.length]));
      });
      expect(hit).toBe(true);
    } else if (/^https?:\/\/(localhost|127\.)/.test(canonBase)) {
      // localhost-canonical alias (lm-studio / llama* family): discovery is
      // owned by the local lanes' own channels, not the cloud endpoints map.
      expect(r.error).toMatch(/^Unsupported provider/);
    } else {
      // canonical is a bespoke-map id without a registry baseURL (google
      // family) -> the alias must still be discoverable on THIS channel.
      expect(r.error).toBe("NOOP-FETCH-EDGE");
    }
  });

  it("zai-coding hits the CODING endpoint, never pay-as-you-go", async () => {
    const r = await callFetchModels({ provider: "zai-coding", apiKey: "w235-test-key" });
    expect(r.error).not.toMatch(/^Unsupported provider/);
    expect(String(g.__pmProbe.lastUrl)).toMatch(/^https:\/\/api\.z\.ai\/api\/coding\/paas\/v4\/models/);
    expect(String(g.__pmProbe.lastUrl)).not.toMatch(/api\.z\.ai\/api\/paas\/v4/);
  });

  it.each([
    "openai",
    "anthropic",
    "google",
    "together",
  ])("bespoke id %s still routes (derivation must not clobber it)", async (provider) => {
    const r = await callFetchModels({ provider, apiKey: "w235-test-key" });
    expect(r.error).toBe("NOOP-FETCH-EDGE");
  });

  it.each([...LOCAL_BRANCH_IDS])("local id %s keeps its local discovery branch", async (provider) => {
    const r = await callFetchModels({ provider });
    const expected =
      provider === "lmstudio"
        ? "LM Studio not running or server not started — enable the server in LM Studio and try again"
        : "Ollama not running or not reachable — start Ollama and try again";
    expect(r.error).toBe(expected);
  });
});
