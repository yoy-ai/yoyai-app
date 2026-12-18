"use strict";

/**
 * T2-BW - a "done" needs evidence, and a "blocked" needs a reason.
 *
 * Measured in this fleet on 2026-11-16: worker results ranged from "counts quoted" to "state=done with no
 * numbers" to "blocked with no reason". Nothing rejected the weak ones, so every reader re-judged by hand.
 * Verification gaps are 21.30% of multi-agent failures (MAST), and MCP/A2A do not help - they standardise
 * transport, not whether the handoff content is semantically correct.
 *
 * These pins are the contract: evidence required for done, reason required for blocked, confidence
 * mandatory, read-only audits held to numbers rather than diffs, and no path that "repairs" a result into
 * passing.
 */

const assert = require("assert");
const path = require("path");

const c = require(path.join(__dirname, "../../runtime/sdk/result-contract.js"));

const okDone = (over = {}) => ({
  task_key: "t-1",
  state: "done",
  summary: "eslint warnings 19 -> 0 in speech-tools.js",
  confidence: 0.9,
  ...over,
});

describe("t2bw result contract", () => {
  it("accepts a done that carries numbers and confidence", () => {
    const v = c.validate(okDone());
    assert.strictEqual(v.ok, true, JSON.stringify(v));
    assert.strictEqual(v.state, "done");
    assert.strictEqual(v.confidence, 0.9);
  });

  it("accepts a done that cites an evidence file instead of numbers", () => {
    const v = c.validate(okDone({ summary: "see evidence at docs/audits/t2aw.json", confidence: 0.8 }));
    assert.strictEqual(v.ok, true, JSON.stringify(v));
  });

  it("refuses a done with no measurement at all", () => {
    const v = c.validate(okDone({ summary: "refactored the module, looks good" }));
    assert.strictEqual(v.ok, false);
    assert.strictEqual(v.reason, c.REASON.DONE_WITHOUT_EVIDENCE);
  });

  it("refuses a done with numbers but no confidence", () => {
    const v = c.validate(okDone({ confidence: undefined }));
    assert.strictEqual(v.ok, false);
    assert.strictEqual(v.reason, c.REASON.DONE_WITHOUT_CONFIDENCE);
  });

  it("accepts 'ok' / 'completed' as aliases for done", () => {
    assert.strictEqual(c.validate(okDone({ state: "ok" })).ok, true);
    assert.strictEqual(c.validate(okDone({ state: "completed" })).ok, true);
  });

  it("refuses a blocked with no usable reason", () => {
    const v = c.validate({ task_key: "t-1", state: "blocked", summary: "blocked" });
    assert.strictEqual(v.ok, false);
    assert.strictEqual(v.reason, c.REASON.BLOCKED_WITHOUT_REASON);
  });

  it("accepts a blocked that explains itself", () => {
    const v = c.validate({
      task_key: "t-1",
      state: "blocked",
      blocked_reason: "premise refuted: the file has zero fs call sites, so there is nothing to enumerate",
    });
    assert.strictEqual(v.ok, true, JSON.stringify(v));
    assert.strictEqual(v.state, "blocked");
  });

  it("refuses results without a task key or a state", () => {
    assert.strictEqual(c.validate({ state: "done" }).reason, c.REASON.NO_TASK_KEY);
    assert.strictEqual(c.validate({ task_key: "t-1" }).reason, c.REASON.NO_STATE);
    assert.strictEqual(c.validate(null).reason, c.REASON.NOT_OBJECT);
    assert.strictEqual(c.validate([]).reason, c.REASON.NOT_OBJECT);
  });

  it("refuses an unknown state rather than guessing", () => {
    assert.strictEqual(c.validate({ task_key: "t", state: "probably-fine" }).reason, c.REASON.UNKNOWN_STATE);
  });

  it("recognises the real measurement shapes the fleet produces", () => {
    for (const s of [
      "before=7 after=7 TOTAL=7",
      "warnings 19 -> 0",
      "complexity 33 → 30",
      "14 sites consolidated",
      "5 tests passed",
    ]) {
      assert.ok(c.NUMBER_RE.test(s), `should accept: ${s}`);
    }
    for (const s of ["looks clean now", "refactored nicely", "should be fine"]) {
      assert.ok(!c.NUMBER_RE.test(s), `should not accept prose: ${s}`);
    }
  });

  it("the contract text tells a worker exactly what to return", () => {
    const text = c.describeContract();
    assert.ok(/task_key/.test(text));
    assert.ok(/confidence/.test(text));
    assert.ok(/before\/after/.test(text));
    assert.ok(/unverified/.test(text), "must say what happens to a done without numbers");
  });

  it("never repairs a result into passing", () => {
    const weak = { task_key: "t", state: "done", summary: "done" };
    const v1 = c.validate(weak);
    const v2 = c.validate(weak);
    assert.strictEqual(v1.ok, false);
    assert.strictEqual(v2.ok, false, "validation must be a pure judgement, not a mutation");
    assert.strictEqual(weak.confidence, undefined, "the input must not be modified");
  });
});
