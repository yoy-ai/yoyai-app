/**
 * P3-47 — selection must skip PARKED providers, not just lower maxRetries
 *
 * P2-13 parks a provider whose plan is exhausted (markProviderTerminal) and
 * agent.js:1075 drops maxRetries to 0 for it. That was not enough: selection
 * still walked the chain in priority order, so the parked provider was picked
 * again every turn. Measured on David 2026-10-28 (z.ai 7-day cap, parked):
 *
 *   10:47:03 send → 10:47:49 'Failed after 4 attempts' → cascade → 57 s
 *   10:52:55 send → 10:53:21 'Failed after 4 attempts' → cascade → 36 s
 *   10:57:17 send → 10:57:44 'Failed after 4 attempts' → cascade → 36 s
 *   11:00    send → 38 s  (same, parked the whole time)
 *
 * The cascade fix (e48f06c3) made turns succeed but every one still paid ~20 s
 * of doomed SDK retries on a provider everyone already knew was dead.
 * applyCircuitBreaker only fed the *next-label* preview, never the first pick.
 */
const { selectModel } = require("../../runtime/sdk/providers");
const { markProviderTerminal, clearProviderTerminal } = require("../../runtime/sdk/agent-helpers");

const CONFIG = {
  apiKeys: [
    { provider: "zai-coding", key: "k1", model: "glm-5.3" },
    { provider: "deepseek", key: "k2", model: "deepseek-flash" },
  ],
};

describe("P3-47 parked providers are skipped at selection", () => {
  afterEach(() => {
    clearProviderTerminal("zai-coding");
    clearProviderTerminal("deepseek");
  });

  it("picks the healthy provider when the first one is parked", () => {
    markProviderTerminal("zai-coding", 60_000);
    const sel = selectModel(CONFIG, "hello");
    expect(sel.provider).toBe("deepseek");
  });

  it("still prefers the first provider when nothing is parked", () => {
    const sel = selectModel(CONFIG, "hello");
    expect(sel.provider).toBe("zai-coding");
  });

  it("fail-open: a fully parked chain keeps the normal priority order", () => {
    markProviderTerminal("zai-coding", 60_000);
    markProviderTerminal("deepseek", 60_000);
    const sel = selectModel(CONFIG, "hello");
    expect(["zai-coding", "deepseek"]).toContain(sel.provider);
  });

  it("park expires — the provider is selectable again", () => {
    markProviderTerminal("zai-coding", 1);
    const wait = Date.now() + 15;
    while (Date.now() < wait) {
      /* let the 1 ms TTL lapse */
    }
    const sel = selectModel(CONFIG, "hello");
    expect(sel.provider).toBe("zai-coding");
  });
});
