/**
 * U1 (2026-11-08): expandQuery heal parity — regression test (vitest).
 *
 * Bug (David's live instance, 2026-11-07/08): expandQuery() hit HTTP 429
 * "Insufficient balance" on a dead zai-coding key and only warned + returned
 * []. The dead key was retried on EVERY memory retrieval forever — the DCI
 * internal chain sat OUTSIDE the cascade while the main chat cascaded fine.
 *
 * Contract under test (src/memory-dci-pure/summarizer.js expandQuery):
 *   1. A 429 quota-shaped body triggers the auth-heal path (budget -1,
 *      _onAuthError invoked, one retry after a heal).
 *   2. When heal succeeds and the retry hits a good key → queries returned.
 *   3. When the heal budget is exhausted → degrade to [] quietly (no throw).
 *   4. Plain rate-limit 429 with a heal that FAILS (no sibling) → [] once.
 *   5. Non-quota errors (e.g. 500) never consume heal budget.
 */
const path = require("node:path");

const SRC = process.env.YOY_TEST_SRC || path.resolve(__dirname, "../../..");
const MOD = path.join(SRC, "src/memory-dci-pure/summarizer.js");

function makeSummarizer(fetchImpl) {
  const { SessionSummarizer } = require(MOD);
  const s = new SessionSummarizer({
    dataDir: path.join(os.tmpdir(), "u1-" + Date.now()),
    apiKey: "DEAD_KEY",
    model: "glm-5.3-flash",
    baseUrl: "https://api.z.ai/api/paas/v4",
  });
  global.fetch = fetchImpl;
  s._log = { warn: () => {}, info: () => {} };
  return s;
}
const os = require("node:os");

const QUOTA_BODY = JSON.stringify({
  error: { code: "1113", message: "Insufficient balance or no resource package. Please recharge." },
});

function okRes(body) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ choices: [{ message: { content: "concert dates\nband tours\npottery class" } }] }),
  };
}
function res(status, body) {
  return { ok: false, status, text: async () => body };
}

describe("U1 expandQuery heal parity (2026-11-08)", () => {
  it("1. heals on 429 quota: skips dead key, re-resolves, retry succeeds", async () => {
    let calls = 0;
    let healed = false;
    const s = makeSummarizer(async () => {
      calls++;
      if (calls === 1) return res(429, QUOTA_BODY);
      return okRes();
    });
    s.setAuthErrorHandler(() => {
      healed = true;
      s._apiKey = "GOOD_KEY"; // refreshProviders equivalent
      return true;
    });
    const out = await s.expandQuery("what concerts did I go to this year");
    expect(healed).toBe(true);
    expect(calls).toBe(2);
    expect(out.length).toBeGreaterThan(0);
  });

  it("2. budget exhausted degrades to [] quietly", async () => {
    const s = makeSummarizer(async () => res(429, QUOTA_BODY));
    s._authHealBudget = 0; // spent elsewhere
    const out = await s.expandQuery("what concerts did I go to this year");
    expect(out).toEqual([]);
  });

  it("3. heal handler fails (no sibling key) → [] exactly once, budget consumed", async () => {
    let calls = 0;
    const s = makeSummarizer(async () => {
      calls++;
      return res(429, QUOTA_BODY);
    });
    s.setAuthErrorHandler(() => false);
    const out = await s.expandQuery("what concerts did I go to this year");
    expect(out).toEqual([]);
    expect(calls).toBe(1);
    expect(s._authHealBudget).toBe(4);
  });

  it("4. plain 500 never consumes heal budget", async () => {
    const s = makeSummarizer(async () => res(500, "boom"));
    s.setAuthErrorHandler(() => {
      throw new Error("should not be called");
    });
    const out = await s.expandQuery("what concerts did I go to this year");
    expect(out).toEqual([]);
    expect(s._authHealBudget).toBe(5);
  });

  it("5. source keeps the heal parity block (guards against silent revert)", () => {
    const src = require("node:fs").readFileSync(MOD, "utf8");
    expect(src).toMatch(/_QUOTA_RE[\s\S]{0,80}insufficient balance/);
    expect(src).toMatch(/expandQuery[\s\S]{0,4000}retrying once/);
  });
});
