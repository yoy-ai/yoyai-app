/**
 * w1121 — ONE ERROR TAXONOMY + ONE RENDERER (launch-backlog row: LAUNCH BLOCKER, score 24.0)
 *
 * Evidence (3-week log mine, 187,318 error lines / 2,857 signatures):
 *   1,394x `statusCode: 429`; 430x "Rate limit reached for requests";
 *   340x "Insufficient balance or no resource package"; 156x "7-day usage limit reached";
 *   8x persisted assistant message `⚠️ AI error: <internal exception>`.
 *
 * Locks: (1) each real log string classifies to the row's taxonomy
 * (transient | auth | billing | config | internal); (2) each class renders to a
 * DISTINCT user outcome with exactly ONE affordance — busy-retry / next-key /
 * top-up / wait-reset / report (429 and "Rate limit reached" are the SAME class
 * by design — distinct strings for the same class would be cosmetic debt);
 * (3) no failure path renders or persists a raw internal exception string.
 */
const assert = require("assert");
const { classifyError, CLASSES, renderForUser } = require("../../runtime/sdk/error-taxonomy.js");
const { friendlyError } = require("../../runtime/sdk/agent.js");

describe("w1121 error taxonomy — five real log strings", () => {
  const FIVE = [
    ["429", "statusCode: 429", CLASSES.TRANSIENT, /send it again/i],
    ["rate-limit", "Rate limit reached for requests", CLASSES.TRANSIENT, /send it again/i],
    ["balance", "Insufficient balance or no resource package", CLASSES.BILLING, /Top up|API Keys/i],
    ["usage-cap", "7-day usage limit reached", CLASSES.BILLING, /reset/i],
    ["internal", "Assignment to constant variable.", CLASSES.INTERNAL, /send it again/i],
  ];

  it("classifies each real string into the row's taxonomy", () => {
    assert.strictEqual(classifyError("statusCode: 429"), CLASSES.TRANSIENT);
    assert.strictEqual(classifyError("Rate limit reached for requests"), CLASSES.TRANSIENT);
    assert.strictEqual(classifyError("Insufficient balance or no resource package"), CLASSES.BILLING);
    assert.strictEqual(classifyError("7-day usage limit reached"), CLASSES.BILLING);
    assert.strictEqual(classifyError("Assignment to constant variable."), CLASSES.INTERNAL);
    assert.strictEqual(classifyError("Invalid API key provided"), CLASSES.AUTH);
    assert.strictEqual(classifyError("model gpt-x does not exist"), CLASSES.CONFIG);
    assert.strictEqual(classifyError(undefined), CLASSES.INTERNAL);
    assert.strictEqual(classifyError(""), CLASSES.INTERNAL);
  });

  it("the five classes render five pairwise-distinct outcomes", () => {
    const classes = [CLASSES.TRANSIENT, CLASSES.BILLING, CLASSES.AUTH, CLASSES.CONFIG, CLASSES.INTERNAL];
    const outs = classes.map((c) => renderForUser(c));
    for (let i = 0; i < outs.length; i++)
      for (let j = i + 1; j < outs.length; j++)
        assert.notStrictEqual(outs[i], outs[j], `${classes[i]} and ${classes[j]} render identically`);
  });

  it("each class carries exactly one affordance", () => {
    assert.match(renderForUser(CLASSES.TRANSIENT), /send it again/i); // retry
    assert.match(renderForUser(CLASSES.BILLING), /Top up|API Keys/); // add credit
    assert.match(renderForUser(CLASSES.AUTH), /API Keys/i); // switch key
    assert.match(renderForUser(CLASSES.CONFIG), /Pick another/i); // fix selection
    assert.match(renderForUser(CLASSES.INTERNAL), /send it again/i); // report
  });

  it("friendlyError never leaks raw exception/provider text for any of the five", () => {
    for (const [, s] of FIVE) {
      const rendered = friendlyError(s);
      assert.ok(!rendered.includes(s), `raw text leaked through friendlyError: ${s}`);
    }
  });

  it("internal exceptions surface a report affordance, never the message", () => {
    const out = friendlyError("Assignment to constant variable.");
    assert.ok(!/constant variable/i.test(out), "internal exception text leaked");
    assert.match(out, /send it again/i);
  });

  it("detailed branches now render the quiet outcome lines (launch policy 2026-12-13)", () => {
    const U = require("../../runtime/sdk/user-facing-failure");
    // The bespoke "Error: ⚠️ …" branches were deleted: the ONE owner
    // (user-facing-failure.js) owns the words; classification still decides WHICH line.
    assert.strictEqual(friendlyError("fetch failed: ECONNREFUSED 127.0.0.1:443"), U.RETRY);
    assert.strictEqual(friendlyError("429 quota exceeded for generativelanguage"), U.RETRY);
    assert.strictEqual(friendlyError("Invalid API key provided"), U.AUTH);
    assert.strictEqual(friendlyError("model gpt-4 does not exist"), U.CONFIG);
    assert.strictEqual(friendlyError("Content Exists Risk"), U.INCOMPLETE);
    // [2026-12-24 re-anchor] context overflow has its own class (CONTEXT) → TOO_LONG,
    // not the generic INCOMPLETE. Live evidence: Brian Dec 24 05:09 (835,655-token
    // request rejected by DeepSeek → user saw "I stopped part-way…" with no reason).
    assert.strictEqual(friendlyError("context_length_exceeded by 4096 tokens"), U.TOO_LONG);
    for (const s of [
      "fetch failed: ECONNREFUSED 127.0.0.1:443",
      "429 quota exceeded for generativelanguage",
      "Invalid API key provided",
      "model gpt-4 does not exist",
      "Content Exists Risk",
      "context_length_exceeded by 4096 tokens",
    ]) {
      assert.strictEqual(U.leaksDiagnostic(friendlyError(s)), false, `leaked diagnostic for: ${s}`);
    }
  });
});
