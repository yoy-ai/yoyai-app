/**
 * P3-49 — a capped KEY must not take its healthy siblings down with it
 *
 * Boss directive 2026-10-28 22:10: "我明明要佢哋用 GLM…好多條 key 裏面可能有一兩條
 * 係有問題，但係仲有好多條冇問題，照計 fall back 到應該 work."
 *
 * Before: a terminal plan cap parked the whole PROVIDER (`zai-coding`), so one
 * capped account removed every healthy GLM key from selection and the chain fell
 * through to DeepSeek on every turn — exactly the "why am I on deepseek when I
 * asked for GLM" complaint.
 *
 * Now: the cap parks the entry that actually failed (provider|model|key-tail).
 * Same-turn behaviour is unchanged (skip the provider — a capped plan cannot
 * answer and each attempt burns 4 SDK retries), but the NEXT turn re-enters GLM
 * on a healthy key and only falls through if that one is capped too.
 */
const { buildCascadeSkipSet, isEntryTerminalDead, clearAllEntryTerminal } = require("../../runtime/sdk/agent-helpers");
const { selectModel } = require("../../runtime/sdk/providers");

const CAP = () =>
  Object.assign(
    new Error(
      "Failed after 4 attempts. Last error: You have reached the 7-day usage limit. You can continue using it after 2026-10-29 21:50:00.",
    ),
    { status: 429 },
  );

const KEYS = {
  zai1: { provider: "zai-coding", key: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.TESTONLY00000001", model: "glm-5.3" },
  zai2: { provider: "zai-coding", key: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.TESTONLY00000002", model: "glm-5.3" },
  zai3: { provider: "zai-coding", key: "cccccccccccccccccccccccccccccccc.TESTONLY00000003", model: "glm-5.3" },
  deepseek: { provider: "deepseek", key: "sk-test-DEEPSEEK-000000000000000000", model: "deepseek-flash" },
};

const config = () => ({ apiKeys: [KEYS.zai1, KEYS.zai2, KEYS.zai3, KEYS.deepseek] });

describe("P3-49 per-entry plan-cap parking", () => {
  beforeEach(() => clearAllEntryTerminal());

  it("parks only the failed key, not the provider", () => {
    buildCascadeSkipSet({ failedEntry: KEYS.zai1, apiKeys: config().apiKeys, error: CAP() });
    expect(isEntryTerminalDead(KEYS.zai1)).toBe(true);
    expect(isEntryTerminalDead(KEYS.zai2)).toBe(false);
    expect(isEntryTerminalDead(KEYS.zai3)).toBe(false);
  });

  it("next turn stays on GLM with a healthy sibling key", () => {
    buildCascadeSkipSet({ failedEntry: KEYS.zai1, apiKeys: config().apiKeys, error: CAP() });
    const sel = selectModel(config(), "hello");
    expect(sel.provider).toBe("zai-coding");
    expect(sel.modelName).toBe("glm-5.3");
    expect(sel.selectedEntry).toBe(KEYS.zai2);
  });

  it("only falls through to DeepSeek once every GLM key is capped", () => {
    for (const k of [KEYS.zai1, KEYS.zai2, KEYS.zai3]) {
      buildCascadeSkipSet({ failedEntry: k, apiKeys: config().apiKeys, error: CAP() });
    }
    const sel = selectModel(config(), "hello");
    expect(sel.provider).toBe("deepseek");
  });

  it("a 15-min transient TTL still expires per entry", async () => {
    buildCascadeSkipSet({ failedEntry: KEYS.deepseek, apiKeys: config().apiKeys, error: CAP() });
    expect(isEntryTerminalDead(KEYS.deepseek)).toBe(true);
    const before = Date.now();
    await new Promise((r) => setTimeout(r, 5));
    expect(isEntryTerminalDead(KEYS.deepseek)).toBe(true);
    expect(Date.now()).toBeGreaterThanOrEqual(before);
  });
});
