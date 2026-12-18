/**
 * W1116 — root cause: "one key fails => the whole provider profile is treated as dead".
 *
 * Boss has reported this shape repeatedly, and it kept coming back after each "fix" because every patch added a
 * gate on top of the same structure. The structure was, in buildCascadeSkipSet():
 *
 *     const FAMILY_PROBE_LIMIT = 2;
 *     const familySkipped = [failedEntry, ...siblings].filter((e) => nextSkip.has(e)).length;
 *     if (!liveSibling || familySkipped >= FAMILY_PROBE_LIMIT) for (const e of siblings) nextSkip.add(e);
 *
 * `familySkipped` counted entries already in the SKIP set, not entries actually ATTEMPTED, and the failed entry
 * is added to the skip set one line earlier — so the counter started at 1 and the second failure in a family
 * crossed the threshold. Every remaining sibling then entered the skip set untouched. With four GLM keys that
 * means: two capped accounts => selection sees no reachable GLM dialect => the turn lands on DeepSeek. Silent
 * quality and cost downgrade, and the user-visible symptom is "the whole profile went dead".
 *
 * These tests pin the corrected law:
 *   1. an untried key is never treated as a dead key;
 *   2. only entries that genuinely failed are skipped;
 *   3. the per-entry park still does the cost control the old branch was reaching for.
 */
const { buildCascadeSkipSet, isEntryTerminalDead, clearAllEntryTerminal } = require("../../runtime/sdk/agent-helpers");
const { filterParkedProviders } = require("../../runtime/sdk/parked-provider-filter");

const CAP_1113 = () =>
  Object.assign(
    new Error("Failed after 4 attempts. Last error: Insufficient balance or no resource package. Please recharge."),
    { status: 429 },
  );

const glm = (i) => ({ provider: "zai-coding", key: `sk-glm-account-${i}-${String(i).repeat(10)}`, model: "glm-5.3" });
const DEEPSEEK = { provider: "deepseek", key: "sk-deepseek-fallback-0000000", model: "deepseek-flash" };

beforeEach(() => clearAllEntryTerminal());

describe("W1116 one bad key never condemns its siblings", () => {
  it("two capped accounts out of four leave the third and fourth selectable", () => {
    const keys = [glm(0), glm(1), glm(2), glm(3), DEEPSEEK];

    const afterFirst = buildCascadeSkipSet({ prevSkip: null, failedEntry: keys[0], apiKeys: keys, error: CAP_1113() });
    expect(afterFirst.has(keys[0])).toBe(true);
    expect(afterFirst.has(keys[1])).toBe(false);

    const afterSecond = buildCascadeSkipSet({
      prevSkip: afterFirst,
      failedEntry: keys[1],
      apiKeys: keys,
      error: CAP_1113(),
    });
    expect(afterSecond.has(keys[2])).toBe(false); // never tried => not skipped
    expect(afterSecond.has(keys[3])).toBe(false);
    expect(afterSecond.has(DEEPSEEK)).toBe(false);
  });

  it("a healthy sibling is still reachable after the whole family has been retried", () => {
    const keys = [glm(0), glm(1), glm(2), DEEPSEEK];
    let skip = null;
    for (const failed of [keys[0], keys[1]]) {
      skip = buildCascadeSkipSet({ prevSkip: skip, failedEntry: failed, apiKeys: keys, error: CAP_1113() });
    }
    // The exact selection question the router asks: is there any GLM entry left to try?
    const selectable = keys.filter((k) => !skip.has(k));
    expect(selectable).toContain(keys[2]);
    expect(selectable[0].provider).toBe("zai-coding"); // GLM is tried before the fallback provider
  });

  it("the park layer still bounds the cost: a capped entry is parked, not re-probed", () => {
    const keys = [glm(0), glm(1), DEEPSEEK];
    buildCascadeSkipSet({ prevSkip: null, failedEntry: keys[0], apiKeys: keys, error: CAP_1113() });
    expect(isEntryTerminalDead(keys[0])).toBe(true);
    expect(isEntryTerminalDead(keys[1])).toBe(false); // a different account is a different judgement

    // Next turn: the parked entry is filtered out of selection, its healthy sibling survives.
    const forNextTurn = filterParkedProviders(keys);
    expect(forNextTurn).toContain(keys[1]);
    expect(forNextTurn).not.toContain(keys[0]);
  });

  it("the removed budget cannot come back by accident: three failures never skip the fourth", () => {
    const keys = [glm(0), glm(1), glm(2), glm(3)];
    let skip = null;
    for (const failed of [keys[0], keys[1], keys[2]]) {
      skip = buildCascadeSkipSet({ prevSkip: skip, failedEntry: failed, apiKeys: keys, error: CAP_1113() });
    }
    expect(skip.has(keys[3])).toBe(false);
  });

  it("transient (non-quota) errors never park anything", () => {
    const keys = [glm(0), glm(1)];
    const err = Object.assign(new Error("socket hang up"), { status: 0 });
    const skip = buildCascadeSkipSet({ prevSkip: null, failedEntry: keys[0], apiKeys: keys, error: err });
    expect(skip.has(keys[0])).toBe(true);
    expect(skip.has(keys[1])).toBe(false);
    expect(isEntryTerminalDead(keys[0])).toBe(false); // transient is not terminal
  });
});
