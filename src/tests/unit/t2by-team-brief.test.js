"use strict";

/**
 * T2-BY - the lead must know it has a team, cheaply and honestly.
 *
 * Mature frameworks have the lead pick a worker by reading its description, and cap the total description
 * budget (Claude Code warns above 15k tokens) because descriptions occupy context on every turn. Our main
 * agents had no such summary at all - delegation only happened after a human hand-wrote a prompt block.
 *
 * Pins: budget respected and truncation stated, no-team is said plainly, load is shown (so the lead knows
 * whether delegating now is useful), capability never invented, and an over-tight budget still returns
 * something usable instead of an empty string.
 */

const assert = require("assert");
const path = require("path");

const b = require(path.join(__dirname, "../../runtime/sdk/team-brief.js"));

const agent = (id, over = {}) => ({ id, state: "idle", openTasks: [], lastResult: null, ...over });

describe("t2by team brief", () => {
  it("says plainly when there is no team", () => {
    const r = b.renderTeamBrief({ agents: [] });
    assert.ok(/冇支援 agent|沒有|暫時冇/.test(r.text), r.text);
    assert.strictEqual(r.included, 0);
  });

  it("lists each worker with its load", () => {
    const r = b.renderTeamBrief({
      agents: [agent("eric1", { state: "working", openTasks: [{ key: "a" }, { key: "b" }] }), agent("fay2")],
    });
    assert.ok(/eric1/.test(r.text) && /工作中（2 張）/.test(r.text), r.text);
    assert.ok(/fay2/.test(r.text) && /閒置/.test(r.text), r.text);
    assert.strictEqual(r.included, 2);
  });

  it("shows the last verdict when one exists (so a claim and a result look different)", () => {
    const r = b.renderTeamBrief({ agents: [agent("g1", { lastResult: { verdict: "unverified" } })] });
    assert.ok(/上次：unverified/.test(r.text), r.text);
  });

  it("never invents a specialty", () => {
    const r = b.renderTeamBrief({ agents: [agent("h1")] });
    assert.ok(!/專長/.test(r.text), "no specialty in the registry means no specialty in the brief");
    const r2 = b.renderTeamBrief({ agents: [agent("h1", { specialty: "eslint / fs boundaries" })] });
    assert.ok(/專長：eslint \/ fs boundaries/.test(r2.text));
  });

  it("respects the token budget and says what it dropped", () => {
    const many = Array.from({ length: 40 }, (_, i) => agent(`worker-${i}`, { state: "idle" }));
    const r = b.renderTeamBrief({ agents: many }, { budgetTokens: 60 });
    assert.ok(r.tokensEstimate <= 60 * 3 + 200, `estimate ${r.tokensEstimate} must be near budget`);
    assert.strictEqual(r.truncated, true);
    assert.ok(r.omitted > 0);
    assert.ok(/另有 \d+ 隻未列出/.test(r.text), "must state the omission, not hide it");
  });

  it("still returns something usable when the budget cannot fit a single row", () => {
    const r = b.renderTeamBrief({ agents: [agent("x1")] }, { budgetTokens: 5 });
    assert.ok(r.text.length > 0, "an empty string would look like 'no team'");
    assert.strictEqual(r.included, 0);
    assert.ok(r.truncated);
  });

  it("names the reader when given, so a shared fleet is unambiguous", () => {
    const r = b.renderTeamBrief({ agents: [agent("e1")] }, { agentName: "Eric" });
    assert.ok(/Eric 嘅支援團隊/.test(r.text), r.text);
  });

  it("tells the lead HOW to delegate, not just that a team exists", () => {
    const r = b.renderTeamBrief({ agents: [agent("e1")] });
    assert.ok(/delegate_task/.test(r.text), "the brief must name the mechanism");
    assert.ok(/done_criteria/.test(r.text), "and the required fields");
  });

  it("survives a malformed team object without throwing", () => {
    assert.doesNotThrow(() => b.renderTeamBrief(null));
    assert.doesNotThrow(() => b.renderTeamBrief({ agents: "nope" }));
    assert.doesNotThrow(() => b.renderTeamBrief({ agents: [null, { id: "" }] }));
  });
});
