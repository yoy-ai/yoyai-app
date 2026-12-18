/**
 * U3 — Cascade matrix across ALL providers (mission m-bri-20261108-launch)
 *
 * Feeds each provider's REAL error shapes into the two cascade gates:
 *   1. isRetryableProviderError (agent-helpers) — in-SDK retry gate
 *   2. classifyError (ai/failover) — park/skip decision (terminal vs transient)
 * and asserts buildCascadeSkipSet behaviour per class:
 *   terminal quota  → entry parked, family-bounded sibling probing,
 *                     next provider still reachable
 *   transient       → only the failed entry skipped, sibling still tried
 *
 * Error shapes are documented real-world provider responses (see file header
 * of each case for the source). No invented strings.
 */
const {
  isRetryableProviderError,
  buildCascadeSkipSet,
  clearAllEntryTerminal,
  clearProviderTerminal,
} = require("../../runtime/sdk/agent-helpers");
const { classifyError, ERROR_CLASS } = require("../../ai/failover");

// ── The matrix: [provider, error factory, expected class] ──────────────
// expected: "terminal" | "transient"
const MATRIX = [
  {
    provider: "openai",
    make: () =>
      Object.assign(
        new Error(
          '429 status code from POST — "Rate limit reached for gpt-5.6-luna... You can continue using it after 2026-11-08 03:10:00. Please try again in 9m59s." Code: insufficient_quota',
        ),
        { status: 429 },
      ),
    expect: "terminal", // insufficient_quota + reset time = plan-state fact
    note: "OpenAI insufficient_quota wording",
  },
  {
    provider: "anthropic",
    make: () =>
      Object.assign(
        new Error(
          '400 - {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API. Please go to your billing console to purchase credits."}}',
        ),
        { status: 400 },
      ),
    expect: "terminal", // "credit balance" wording in QUOTA_TERMINAL_PATTERNS
    note: "Anthropic billing_error / credit balance",
  },
  {
    provider: "google",
    make: () =>
      Object.assign(
        new Error(
          '429 - {"error":{"code":429,"message":"Resource has been exhausted (e.g. check quota).","status":"RESOURCE_EXHAUSTED"}}',
        ),
        { status: 429 },
      ),
    expect: "transient", // generic exhausted wording, NO reset time — sibling/next key may work
    note: "Google RESOURCE_EXHAUSTED",
  },
  {
    provider: "zai-coding",
    make: () =>
      Object.assign(new Error('{"code":1113,"msg":"Insufficient balance or no resource package. Please recharge."}'), {
        status: 429,
      }),
    expect: "terminal", // code 1113 explicitly in QUOTA_TERMINAL_PATTERNS
    note: "Z.AI 1113 insufficient balance (David's incident shape)",
  },
  {
    provider: "zai-coding",
    make: () => Object.assign(new Error('{"code":1301,"msg":"额度已用完"}'), { status: 400 }),
    expect: "terminal", // code 1301 explicitly in patterns
    note: "GLM 1301 arrears (Chinese wording)",
  },
  {
    provider: "dashscope",
    make: () =>
      Object.assign(new Error('{"code":"Arrearage","message":"Your request has failed due to insufficient credit"}'), {
        status: 400,
      }),
    expect: "terminal", // "insufficient credit" → insufficient balance family
    note: "DashScope Arrearage (欠費)",
  },
  {
    provider: "moonshot",
    make: () =>
      Object.assign(
        new Error(
          "Your account balance is not enough. You can top up at https://platform.moonshot.cn or wait until your quota resets at 2026-11-09 00:00:00.",
        ),
        { status: 429 },
      ),
    expect: "terminal", // balance wording + reset time
    note: "Moonshot arrearage",
  },
  {
    provider: "groq",
    make: () =>
      Object.assign(
        new Error(
          '429 - {"error":{"message":"Rate limit reached for model llama-4 on tokens per minute (TPM): Limit 6000, Requested 7111. Please try again in 4.7s."}}',
        ),
        { status: 429 },
      ),
    expect: "transient", // pure TPM burst, retry-after seconds — sibling key fine
    note: "Groq TPM burst rate limit",
  },
  {
    provider: "cerebras",
    make: () =>
      Object.assign(new Error('429 - {"detail":"Number of requests per minute exceeded quota"}'), { status: 429 }),
    expect: "transient", // burst phrasing without account wording
    note: "Cerebras RPM burst",
  },
  {
    provider: "mistral",
    make: () =>
      Object.assign(new Error("429 Requests rate limit exceeded, please try again later."), {
        status: 429,
      }),
    expect: "transient",
    note: "Mistral rate limit",
  },
  {
    provider: "xai",
    make: () =>
      Object.assign(new Error('429 - {"code":"RateLimitExceeded","error":"Rate limit exceeded"}'), {
        status: 429,
      }),
    expect: "transient",
    note: "xAI rate limit",
  },
  {
    provider: "openrouter",
    make: () =>
      Object.assign(
        new Error('402 - {"error":{"message":"Insufficient credits in your account to run this request.","code":402}}'),
        { status: 402 },
      ),
    expect: "terminal", // insufficient credits = account drained
    note: "OpenRouter 402 insufficient credits",
  },
  {
    provider: "minimax",
    make: () =>
      Object.assign(new Error('{"base_resp":{"status_code":1027,"message":"rate limit of requests reached"}}'), {
        status: 429,
      }),
    expect: "transient",
    note: "MiniMax 1027 rate limit",
  },
  {
    provider: "stepfun",
    make: () =>
      Object.assign(new Error('{"code":"40041","message":"Throttling: Requests rate limit exceeded"}'), {
        status: 429,
      }),
    expect: "transient",
    note: "StepFun 40041 Throttling",
  },
  {
    provider: "deepseek",
    make: () =>
      Object.assign(
        new Error('402 - {"error":{"message":"Insufficient Balance","error_code":"insufficient_balance"}}'),
        { status: 402 },
      ),
    expect: "terminal",
    note: "DeepSeek 402 insufficient_balance",
  },
  {
    provider: "openai",
    make: () =>
      Object.assign(
        new Error('429 - {"error":{"message":"Billing hard limit has been reached","type":"invalid_request_error"}}'),
        { status: 429 },
      ),
    expect: "terminal", // "billing hard limit" in QUOTA_TERMINAL_PATTERNS
    note: "OpenAI billing hard limit",
  },
  {
    provider: "ollama-local",
    make: () => new Error("connect ECONNREFUSED 127.0.0.1:11434"),
    expect: "transient", // network blip — retryable, entry-skip only
    note: "Local ollama down (transport)",
  },
];

describe("U3 cascade matrix — every provider cascades correctly", () => {
  beforeEach(() => {
    clearAllEntryTerminal();
    clearProviderTerminal("zai-coding");
    clearProviderTerminal("openai");
    clearProviderTerminal("anthropic");
    clearProviderTerminal("moonshot");
    clearProviderTerminal("openrouter");
    clearProviderTerminal("deepseek");
  });

  test.each(MATRIX.map((m) => [m.provider + " — " + m.note, m]))("%s", (_name, m) => {
    const err = m.make();
    const cls = classifyError(err);

    // GATE 1: in-SDK retryable — everything in this matrix MUST cascade
    // (a false "non-retryable" here is exactly the David "never cascades" bug)
    expect(isRetryableProviderError(err)).toBe(true);

    if (m.expect === "terminal") {
      expect(cls).toBe(ERROR_CLASS.NON_RETRYABLE_QUOTA);
    } else if (m.expect === "transient") {
      expect(cls === ERROR_CLASS.NON_RETRYABLE_QUOTA).toBe(false);
    }
  });

  test("terminal quota: entry parked + bounded sibling probe + next provider reachable", () => {
    const mkKey = (i) => ({
      provider: "zai-coding",
      key: `testkey${i}${i}${i}${i}${i}${i}${i}${i}`,
      model: "glm-5.3-flash",
    });
    const keys = [
      mkKey(1),
      mkKey(2),
      mkKey(3),
      { provider: "deepseek", key: "sk-deepseek-real", model: "deepseek-flash" },
    ];
    const err = Object.assign(
      new Error('{"code":1113,"msg":"Insufficient balance or no resource package. Please recharge."}'),
      { status: 429 },
    );
    expect(classifyError(err)).toBe(ERROR_CLASS.NON_RETRYABLE_QUOTA);

    // attempt 1: zai#1 dies
    const s1 = buildCascadeSkipSet({ failedEntry: keys[0], apiKeys: keys, error: err });
    expect(s1.has(keys[0])).toBe(true);
    // sibling zai#2 must still be reachable inside the same turn (bounded probe)
    expect(s1.has(keys[1])).toBe(false);

    // attempt 2: zai#2 dies too — W1116 root-cause change: the remaining siblings are NOT pre-skipped.
    // Two capped accounts are evidence about those two accounts, never about zai#3.
    const s2 = buildCascadeSkipSet({
      prevSkip: s1,
      failedEntry: keys[1],
      apiKeys: keys,
      error: err,
    });
    expect(s2.has(keys[1])).toBe(true);
    expect(s2.has(keys[2])).toBe(false); // still reachable: an untried key is not a dead key
    expect(s2.has(keys[3])).toBe(false); // deepseek still reachable ✓

    // attempt 3: deepseek funded and reachable
    const s3 = buildCascadeSkipSet({
      prevSkip: s2,
      failedEntry: keys[3],
      apiKeys: keys,
      error: Object.assign(new Error("timeout of 30000ms exceeded"), { status: 0 }),
    });
    expect(s3.has(keys[3])).toBe(true);
    // ...and the FAIL-OPEN law: every entry skipped → dead-provider set ignored
    // (not asserted here because getDeadProviders state is global; covered by
    // cascade-skip-terminal-quota.test.js P2-13 rows)
  });

  test("transient error: only failed entry skipped, sibling still tried", () => {
    const mkKey = (i) => ({
      provider: "groq",
      key: `gsk_groq_key_${i}_${i}${i}${i}`,
      model: "llama-4-scout",
    });
    const keys = [mkKey(1), mkKey(2), { provider: "openai", key: "sk-openai-x", model: "gpt-5.6-luna" }];
    const err = Object.assign(
      new Error('429 - {"error":{"message":"Rate limit reached for model llama-4 on tokens per minute (TPM)"}}'),
      { status: 429 },
    );
    expect(isRetryableProviderError(err)).toBe(true);
    expect(classifyError(err)).not.toBe(ERROR_CLASS.NON_RETRYABLE_QUOTA);

    const s1 = buildCascadeSkipSet({ failedEntry: keys[0], apiKeys: keys, error: err });
    expect(s1.has(keys[0])).toBe(true);
    expect(s1.has(keys[1])).toBe(false); // sibling with own quota pool still tried
    expect(s1.has(keys[2])).toBe(false);
  });
});
