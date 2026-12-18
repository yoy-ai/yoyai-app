/**
 * P3-42 — plan-cap quota must classify as terminal, not RATE_LIMITED
 *
 * Fleet measurement (2026-10-28 21:05, Boss-reported "no response"):
 *   Brian  send -> reply 63.7 s   model call 2.2 s
 *   David  send -> reply 37.0 s   model call 5.6 s
 * Log: "Failed after 4 attempts. Last error: You have reached the 7-day usage
 * limit. You can continue using it after 2026-10-28 21:50:00."
 *
 * The message matched RATE_LIMIT_PATTERNS ("limit") → ERROR_CLASS.RATE_LIMITED
 * → "wait, then retry the SAME key" → 4 in-SDK retries with exponential
 * backoff (~15 s) per cascade attempt, then the next attempt hit the next
 * capped sibling key and burned the same again. A plan cap is a plan-state
 * fact with a published reset time: no retry can ever succeed.
 */
const { classifyError, ERROR_CLASS } = require("../../ai/failover");
const {
  buildCascadeSkipSet,
  isProviderTerminalDead,
  isEntryTerminalDead,
  clearAllEntryTerminal,
  clearProviderTerminal,
} = require("../../runtime/sdk/agent-helpers");

const AI_SDK_WRAPPED =
  "Failed after 4 attempts. Last error: You have reached the 7-day usage limit. " +
  "You can continue using it after 2026-10-28 21:50:00. If you need overage " +
  "pay-as-you-go access, please contact your admin to enable it.";

const withStatus = (msg, status = 429) => Object.assign(new Error(msg), { status });

describe("P3-43 plan-cap classification", () => {
  it("real fleet message (AI SDK wrapped 7-day limit) is terminal quota", () => {
    expect(classifyError(withStatus(AI_SDK_WRAPPED))).toBe(ERROR_CLASS.NON_RETRYABLE_QUOTA);
  });

  it("raw provider body with code 1310 is terminal quota", () => {
    const body = '{"error":{"code":"1310","message":"You have reached the 7-day usage limit."}}';
    expect(classifyError(withStatus(body))).toBe(ERROR_CLASS.NON_RETRYABLE_QUOTA);
  });

  it("weekly / monthly / generic usage-limit prose is terminal quota", () => {
    const cases = [
      "Weekly Limit Exhausted — resets Monday",
      "Monthly Limit Exhausted",
      "30-day usage limit reached",
      "You have reached the 7 day usage limit",
      "Usage limit exceeded for this billing period",
      "Your quota resets at 2026-10-29 00:00",
    ];
    for (const msg of cases) {
      expect(classifyError(withStatus(msg)), msg).toBe(ERROR_CLASS.NON_RETRYABLE_QUOTA);
    }
  });

  it("transient rate limiting is NOT reclassified (no regression)", () => {
    expect(classifyError(withStatus("429 rate limit exceeded, retry shortly"))).toBe(ERROR_CLASS.RATE_LIMITED);
    expect(classifyError(withStatus("Too many requests"))).toBe(ERROR_CLASS.RATE_LIMITED);
    expect(classifyError(withStatus("Resource exhausted"))).toBe(ERROR_CLASS.RATE_LIMITED);
  });
});

describe("P3-43 plan-cap parks the provider (0 retries next turn)", () => {
  const keys = [
    { provider: "zai-coding", key: "k0", model: "glm-5.3" },
    { provider: "zai-coding", key: "k1", model: "glm-5.3" },
    { provider: "deepseek", key: "sk-x", model: "deepseek-flash" },
  ];

  afterEach(() => clearProviderTerminal("zai-coding"));

  it("plan-cap error parks the account, not its healthy siblings (2026-11-04)", () => {
    clearProviderTerminal("zai-coding");
    const skip = buildCascadeSkipSet({
      prevSkip: null,
      failedEntry: keys[0],
      apiKeys: keys,
      error: withStatus(AI_SDK_WRAPPED),
    });
    expect(skip.has(keys[0])).toBe(true);
    // [P0 2026-11-04] Boss: "openai 係最底嘅 fallback, 有排都未輪到佢" — one
    // capped account used to silence the whole family for the rest of the turn,
    // which pushed the cascade onto the last-resort provider and killed the turn.
    // A healthy sibling now keeps its turn (bounded, see p3-95).
    expect(skip.has(keys[1])).toBe(false);
    expect(skip.has(keys[2])).toBe(false);
    // P3-49 (Boss 2026-10-28): the park is per ACCOUNT (entry), not per provider —
    // one capped GLM key must not remove the healthy siblings from selection on
    // the next turn.
    expect(isEntryTerminalDead(keys[0])).toBe(true);
    expect(isEntryTerminalDead(keys[1])).toBe(false);
    clearAllEntryTerminal();
  });

  it("a plain 429 does NOT park the provider (sibling key may have its own pool)", () => {
    clearProviderTerminal("zai-coding");
    const skip = buildCascadeSkipSet({
      prevSkip: null,
      failedEntry: keys[0],
      apiKeys: keys,
      error: withStatus("429 rate limit exceeded, retry shortly"),
    });
    expect(skip.has(keys[0])).toBe(true);
    expect(skip.has(keys[1])).toBe(false);
    expect(isProviderTerminalDead("zai-coding")).toBe(false);
  });
});
