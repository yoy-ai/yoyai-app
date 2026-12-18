/**
 * P3-95 — the last-resort key must never kill the turn (Boss 2026-11-04)
 *
 * Boss, forwarded Jason message:
 *   "⚠️ I had trouble processing that. Error: Function tools with
 *    reasoning_effort are not supported for gpt-5.6-luna in
 *    /v1/chat/completions ..."
 *   "呢個問題唔係淨係 Jason, 其他 agent 有時都會彈出嚟話 gpt-5.6;
 *    明明 openai 係擺喺最低嘅 fallback, 有排都未輪到佢… mac 同 window 都有"
 *
 * Two defects, both in `buildCascadeSkipSet`:
 *   A) Same-turn terminal-quota handling skipped the WHOLE provider family, so a
 *      single capped GLM account pushed the cascade past DeepSeek onto the
 *      gpt tail inside the same turn ("有排都未輪到佢").
 *   B) The gpt tail answers our own tools+reasoning_effort body with a 400. That
 *      400 was classified unknown → fatal → the turn died with a provider message
 *      the user never asked for (he does not use a gpt model at all).
 *
 * Contract now:
 *   A) a capped account skips only itself; healthy siblings still get their turn,
 *      bounded to FAMILY_PROBE_LIMIT (2) entries per family per turn so the
 *      providers behind the family stay reachable;
 *   B) the model-incompatibility 400 parks that one entry for 30 min and lets the
 *      cascade walk on — it never removes the turn and never touches siblings.
 */
const { buildCascadeSkipSet, isEntryTerminalDead, clearAllEntryTerminal } = require("../../runtime/sdk/agent-helpers");

const LUNA_400 = () =>
  Object.assign(
    new Error(
      "Failed after 4 attempts. Last error: Function tools with reasoning_effort are not supported for gpt-5.6-luna in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'.",
    ),
    { status: 400 },
  );

const CAP_1113 = () =>
  Object.assign(
    new Error("Failed after 4 attempts. Last error: Insufficient balance or no resource package. Please recharge."),
    { status: 429 },
  );

const zai = (i) => ({
  provider: "zai-coding",
  key: `sk-zai-${i}-${String(i).repeat(8)}`,
  model: "glm-5.3-flash",
});
const deepseek = { provider: "deepseek", key: "sk-test-deepseek-000000000000", model: "deepseek-flash" };
const luna = { provider: "openai", key: "sk-test-openai-0000000000000", model: "gpt-5.6-luna" };

beforeEach(() => clearAllEntryTerminal());

describe("P3-95 B) gpt tail 400 is never turn-fatal", () => {
  it("parks only that entry and leaves every other provider selectable", () => {
    const keys = [zai(0), zai(1), deepseek, luna];
    const skip = buildCascadeSkipSet({ prevSkip: null, failedEntry: luna, apiKeys: keys, error: LUNA_400() });
    expect(skip.has(luna)).toBe(true);
    expect(skip.has(zai(0))).toBe(false);
    expect(skip.has(zai(1))).toBe(false);
    expect(skip.has(deepseek)).toBe(false);
    expect(isEntryTerminalDead(luna)).toBe(true);
  });

  it("is not treated as a plain provider error (no sibling collateral)", () => {
    const other = { provider: "openai", key: "sk-test-openai-2222222222222", model: "gpt-6-astra" };
    const keys = [luna, other, deepseek];
    const skip = buildCascadeSkipSet({ prevSkip: null, failedEntry: luna, apiKeys: keys, error: LUNA_400() });
    expect(skip.has(other)).toBe(false);
  });
});

describe("P3-95 A) one capped account cannot skip its family in the same turn", () => {
  it("skips only the capped key, healthy sibling stays in play", () => {
    const keys = [zai(0), zai(1), deepseek];
    const skip = buildCascadeSkipSet({ prevSkip: null, failedEntry: keys[0], apiKeys: keys, error: CAP_1113() });
    expect(skip.has(keys[0])).toBe(true);
    expect(skip.has(keys[1])).toBe(false);
    expect(skip.has(deepseek)).toBe(false);
  });

  it("W1116: a spent family budget never pre-skips an untried healthy sibling", () => {
    const keys = [zai(0), zai(1), zai(2), zai(3), zai(4), deepseek];
    // Two capped accounts already tried this turn.
    const prevSkip = new Set([keys[0], keys[1]]);
    const skip = buildCascadeSkipSet({ prevSkip, failedEntry: keys[2], apiKeys: keys, error: CAP_1113() });
    expect(skip.has(keys[2])).toBe(true);
    // Root-cause change 2026-11-16 (Boss: "一條 key 唔 work 就將整個 profile 都當唔 work"):
    // keys[3] and keys[4] have never been tried, so nothing is known about them. Skipping them silently
    // downgraded a healthy GLM fleet to DeepSeek. They stay selectable.
    expect(skip.has(keys[3])).toBe(false);
    expect(skip.has(keys[4])).toBe(false);
    expect(skip.has(deepseek)).toBe(false);
  });

  it("W1116: only genuinely failed entries are skipped, however many siblings failed", () => {
    const keys = [zai(0), zai(1), zai(2), zai(3)];
    let skip = null;
    for (const failed of [keys[0], keys[1], keys[2]]) {
      skip = buildCascadeSkipSet({ prevSkip: skip, failedEntry: failed, apiKeys: keys, error: CAP_1113() });
    }
    expect(skip.has(keys[0])).toBe(true);
    expect(skip.has(keys[1])).toBe(true);
    expect(skip.has(keys[2])).toBe(true);
    expect(skip.has(keys[3])).toBe(false); // the only key never tried is the only one still in play
  });
});
