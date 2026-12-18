"use strict";

/**
 * T2-BX - the panel must distinguish a verified result from a claim.
 *
 * A worker's `done` with no numbers used to look identical to a verified one - and one of them had changed
 * nothing in the tree at all. Now the view runs each result through the contract (T2-BW) and exposes a
 * verdict, plus a top-level count so a UI can warn without walking every row.
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const view = require(path.join(__dirname, "../../runtime/sdk/support-agents-view.js"));

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "t2bx-verdict-"));
const W1 = path.join(ROOT, "W1");

function mk() {
  fs.rmSync(W1, { recursive: true, force: true });
  fs.mkdirSync(path.join(W1, "support", "tasks"), { recursive: true });
  fs.mkdirSync(path.join(W1, "support", "results"), { recursive: true });
}

function registry() {
  const f = path.join(ROOT, "registry.json");
  fs.writeFileSync(f, JSON.stringify({ agents: { w1: { datadir: W1 } } }, null, 2));
  return f;
}

function writeResult(obj) {
  fs.writeFileSync(path.join(W1, "support", "results", "t1.result.json"), JSON.stringify(obj));
}

describe("t2bx result verdict in the team view", () => {
  beforeEach(mk);

  it("a done with numbers and confidence is verified", () => {
    writeResult({ task_key: "t1", state: "done", summary: "warnings 19 -> 0", confidence: 0.9 });
    const res = view.buildTeamView({ registryPath: registry() });
    assert.strictEqual(res.agents[0].lastResult.verdict, "verified");
    assert.strictEqual(res.agents[0].lastResult.confidence, 0.9);
    assert.strictEqual(res.counts.unverifiedResults, 0);
  });

  it("a done with no numbers is unverified, and counted", () => {
    writeResult({ task_key: "t1", state: "done", summary: "refactored nicely" });
    const res = view.buildTeamView({ registryPath: registry() });
    assert.strictEqual(res.agents[0].lastResult.verdict, "unverified");
    assert.strictEqual(res.agents[0].lastResult.verdictReason, "DONE_WITHOUT_EVIDENCE");
    assert.strictEqual(res.counts.unverifiedResults, 1, "the UI needs a count to warn on");
  });

  it("a done with numbers but no confidence is unverified (not silently green)", () => {
    writeResult({ task_key: "t1", state: "done", summary: "warnings 19 -> 0" });
    const res = view.buildTeamView({ registryPath: registry() });
    assert.strictEqual(res.agents[0].lastResult.verdict, "unverified");
    assert.strictEqual(res.agents[0].lastResult.verdictReason, "DONE_WITHOUT_CONFIDENCE");
  });

  it("a blocked that explains itself keeps its own verdict", () => {
    writeResult({
      task_key: "t1",
      state: "blocked",
      blocked_reason: "premise refuted: the file has zero fs call sites, nothing to enumerate",
    });
    const res = view.buildTeamView({ registryPath: registry() });
    assert.strictEqual(res.agents[0].lastResult.verdict, "blocked");
    assert.strictEqual(res.counts.unverifiedResults, 0, "an explained block is not a verification failure");
  });

  it("a malformed result is unverified rather than crashing the panel", () => {
    writeResult({ summary: "no state, no key" });
    const res = view.buildTeamView({ registryPath: registry() });
    assert.strictEqual(res.agents[0].lastResult.verdict, "unverified");
    assert.ok(res.agents[0].lastResult.verdictReason);
  });
});
