/**
 * Regression — cascade budget starvation on terminal quota (P0 2026-10-24)
 *
 * Fleet incident: David (Gate Keeper) was dead for 15 hours with
 *   "Stream error: Failed after 4 attempts. Last error: Insufficient balance
 *    or no resource package. Please recharge."
 * while his chain was:
 *   zai-coding:0..4 → deepseek:5 → qwen:6 → openai:7
 * and MAX_CASCADE_ATTEMPTS = 5.
 *
 * Every cascade attempt was spent on a sibling zai-coding key (same dead plan),
 * so deepseek — funded, $65.82 balance — was NEVER tried. Same for Jason/Ivan.
 *
 * Fix: terminal-quota errors skip the entire provider, so the next selectModel()
 * lands on the next provider. Transient errors keep the old sibling-key behaviour
 * (a sibling key may have its own quota pool).
 */
const {
  buildCascadeSkipSet,
  clearProviderTerminal,
  clearAllEntryTerminal,
} = require("../../runtime/sdk/agent-helpers");
const { selectModel } = require("../../runtime/sdk/providers");

const balanceError = () =>
  Object.assign(
    new Error("Failed after 4 attempts. Last error: Insufficient balance or no resource package. Please recharge."),
    { status: 429 },
  );

function buildConfig() {
  const zaiKeys = Array.from({ length: 5 }, (_, i) => ({
    provider: "zai-coding",
    // Distinct tails on purpose: the per-entry park id is provider|model|key-tail,
    // so identical tails would make every sibling look already-parked and hide the
    // same-turn behaviour this file exists to pin.
    key: `ffffffffffffffffffffffffffff${String(i).padStart(2, "0")}.TESTONLYnotARealSecret${i}${i}${i}`,
    model: "glm-5.3",
  }));
  return {
    apiKeys: [
      ...zaiKeys,
      { provider: "deepseek", key: "sk-test-DEEPSEEK-000000000000000000", model: "deepseek-v4-flash" },
      { provider: "qwen", key: "sk-sp-test", model: "qwen3.5-max" },
      { provider: "openai", key: "sk-proj-test", model: "gpt-6" },
    ],
  };
}

describe("buildCascadeSkipSet — terminal quota provider starvation", () => {
  let config;
  beforeEach(() => {
    config = buildConfig();
    // P3-47: the terminal-quota tests below park zai-coding in the module-level
    // circuit breaker. Each case must start from a clean park state, otherwise
    // "transient rate limit" inherits the previous case's parked provider and
    // selection correctly (but confusingly) skips straight to deepseek.
    clearProviderTerminal("zai-coding");
    clearProviderTerminal("deepseek");
    clearAllEntryTerminal();
  });

  it("a capped account skips only itself, healthy siblings keep their turn", () => {
    const failed = config.apiKeys[0];
    const skip = buildCascadeSkipSet({
      prevSkip: null,
      failedEntry: failed,
      apiKeys: config.apiKeys,
      error: balanceError(),
    });
    // [P0 2026-11-04] Boss: one capped GLM account used to silence the whole
    // family inside the same turn, which is how the chain reached the gpt tail
    // ("openai 係最底嘅 fallback, 有排都未輪到佢"). Only the failed key is spent.
    expect(skip.size).toBe(1);
    expect(skip.has(config.apiKeys[0])).toBe(true);
    expect(skip.has(config.apiKeys[5])).toBe(false);
  });

  it("W1116: two failed GLM keys never hand the turn to deepseek while healthy GLM keys remain", () => {
    // Turn semantics: two capped accounts have already been spent this turn.
    const prevSkip = new Set([config.apiKeys[0], config.apiKeys[1]]);
    const skip = buildCascadeSkipSet({
      prevSkip,
      failedEntry: config.apiKeys[1],
      apiKeys: config.apiKeys,
      error: balanceError(),
    });
    const next = selectModel(config, "hello", { skipEntries: skip });
    expect(next).toBeTruthy();
    // ROOT-CAUSE CHANGE 2026-11-16 (Boss: "一條 key 唔 work 就將整個 profile 都當唔 work"):
    // zai accounts 2..4 have never been tried, so they are still candidates. Jumping to deepseek here is the
    // silent GLM->DeepSeek downgrade the old FAMILY_PROBE_LIMIT branch produced.
    expect(next.provider).toBe("zai-coding");
    expect(skip.has(config.apiKeys[2])).toBe(false);
  });

  it("W1116: the funded fallback is reached once the family is genuinely exhausted (and then parked)", () => {
    // Spend every GLM account in one turn: each failure parks its own entry, so the NEXT turn starts clean of
    // them via filterParkedProviders instead of a blanket family skip.
    let prevSkip = null;
    for (let i = 0; i < 5; i++) {
      prevSkip = buildCascadeSkipSet({
        prevSkip,
        failedEntry: config.apiKeys[i],
        apiKeys: config.apiKeys,
        error: balanceError(),
      });
    }
    const next = selectModel(config, "hello", { skipEntries: prevSkip });
    expect(next).toBeTruthy();
    expect(next.provider).toBe("deepseek");
  });

  it("transient rate limit still tries a sibling key of the same provider", () => {
    const failed = config.apiKeys[0];
    const err = Object.assign(new Error("429 Too Many Requests: rate limit exceeded"), { status: 429 });
    const skip = buildCascadeSkipSet({
      failedEntry: failed,
      apiKeys: config.apiKeys,
      error: err,
    });
    expect(skip.size).toBe(1);
    const next = selectModel(config, "hello", { skipEntries: skip });
    expect(next.provider).toBe("zai-coding");
    expect(next.selectedEntry).toBe(config.apiKeys[1]);
  });

  it("network errors do not nuke the provider either", () => {
    const failed = config.apiKeys[0];
    const err = new Error("fetch failed: ECONNRESET");
    const skip = buildCascadeSkipSet({ failedEntry: failed, apiKeys: config.apiKeys, error: err });
    expect(skip.size).toBe(1);
  });

  it("carries the previous skip set forward (no infinite loop back to tried keys)", () => {
    const first = config.apiKeys[0];
    const prev = new Set([first]);
    const skip = buildCascadeSkipSet({
      prevSkip: prev,
      failedEntry: config.apiKeys[1],
      apiKeys: config.apiKeys,
      error: balanceError(),
    });
    // W1116: the skip set records the keys that were TRIED (2), not the whole family. Carrying forward is what
    // prevents a loop back to a tried key; skipping untried keys was the bug, not the safety property.
    expect(skip.size).toBe(2);
    expect(skip.has(first)).toBe(true);
    expect(skip.has(config.apiKeys[1])).toBe(true);
    expect(skip.has(config.apiKeys[2])).toBe(false);
  });

  it("survives a missing entry / missing error without throwing", () => {
    expect(buildCascadeSkipSet({}).size).toBe(0);
    expect(buildCascadeSkipSet({ failedEntry: config.apiKeys[0] }).size).toBe(1);
    expect(
      buildCascadeSkipSet({ failedEntry: { provider: undefined }, apiKeys: config.apiKeys, error: balanceError() })
        .size,
    ).toBe(1);
  });
});
