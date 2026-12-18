/**
 * Boss directive 2026-12-07: the key list is a preference order. Fail over downward, but come
 * back up — regularly re-prove earlier keys with a REAL chat call, and never let the cache-warmth
 * "sticky" record promote a lower-preference key above an available higher one.
 */
const { probeQuotaRevival, revivalDue } = require("../../runtime/sdk/api-health-quota-revival");

function fakeFetch(status, body = "") {
  return vi.fn(async () => ({
    status,
    ok: status >= 200 && status < 300,
    text: async () => body,
    headers: { get: () => null },
  }));
}

describe("probeQuotaRevival — real chat evidence, never speculation", () => {
  it("a 200 answers → the lock may be lifted", async () => {
    const f = fakeFetch(200, '{"choices":[]}');
    const r = await probeQuotaRevival({ provider: "zai-coding-2", apiKey: "k", model: "glm-5.4", fetchImpl: f });
    expect(r.ok).toBe(true);
    expect(r.latencyMs).toBeGreaterThanOrEqual(0);
    // one token, chat surface, preference-safe body
    const [url, init] = f.mock.calls[0];
    expect(url).toBe("https://api.z.ai/api/coding/paas/v4/chat/completions");
    expect(JSON.parse(init.body).max_tokens).toBe(1);
  });

  it("429 still blocks → stillLocked (do not revive)", async () => {
    const f = fakeFetch(429, "daily limit");
    const r = await probeQuotaRevival({ provider: "zai-coding", apiKey: "k", model: "glm-5.4", fetchImpl: f });
    expect(r.ok).toBe(false);
    expect(r.stillLocked).toBe(true);
  });

  it("401 is an identity lock, not a recovery", async () => {
    const f = fakeFetch(401, "invalid key");
    const r = await probeQuotaRevival({ provider: "openai", apiKey: "k", model: "gpt-4.1", fetchImpl: f });
    expect(r.stillLocked).toBe(true);
  });

  it("a network failure changes NOTHING (unknown, not revived and not re-locked)", async () => {
    const f = vi.fn(async () => {
      throw new Error("ECONNRESET");
    });
    const r = await probeQuotaRevival({ provider: "deepseek", apiKey: "k", model: "deepseek-flash", fetchImpl: f });
    expect(r.ok).toBe(false);
    expect(r.unknown).toBe(true);
    expect(r.stillLocked).toBeUndefined();
  });

  it("an unsupported provider never costs a request", async () => {
    const f = fakeFetch(200);
    const r = await probeQuotaRevival({ provider: "mystery", apiKey: "k", model: "m", fetchImpl: f });
    expect(r.unknown).toBe(true);
    expect(f).not.toHaveBeenCalled();
  });

  it("anthropic speaks its own surface with max_tokens 1", async () => {
    const f = fakeFetch(200, "{}");
    await probeQuotaRevival({ provider: "anthropic", apiKey: "k", model: "claude-sonnet-4-6", fetchImpl: f });
    const [url, init] = f.mock.calls[0];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(JSON.parse(init.body).max_tokens).toBe(1);
  });
});

describe("revivalDue — probe on a cadence, never in a hot loop", () => {
  const MIN = 60 * 1000;

  it("waits for the provider's own reset time", () => {
    const now = Date.now();
    const h = { status: "dead", quotaResetAt: now + 5 * MIN, cooldownUntil: now + 300 * MIN };
    expect(revivalDue(h, now).due).toBe(false);
  });

  it("probes once the reset time has passed", () => {
    const now = Date.now();
    const h = { status: "dead", quotaResetAt: now - MIN, cooldownUntil: now + 300 * MIN, lastRevivalProbe: 0 };
    expect(revivalDue(h, now).due).toBe(true);
  });

  it("then backs off: 10 → 20 → 40 → 60 minutes", () => {
    const now = Date.now();
    const base = { status: "dead", quotaResetAt: now - MIN, lastRevivalProbe: now - 11 * MIN };
    expect(revivalDue({ ...base, revivalProbeFails: 0 }, now).due).toBe(true);
    expect(revivalDue({ ...base, revivalProbeFails: 1 }, now).due).toBe(false); // needs 20m
    expect(revivalDue({ ...base, revivalProbeFails: 3 }, now).due).toBe(false); // needs 60m
  });
});
