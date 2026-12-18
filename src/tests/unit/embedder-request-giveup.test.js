// [Mission C 2026-11-13] RETIREMENT PIN — request-failure give-up is gone.
//
// History: P1-7 (2026-10-25) added a hard give-up latch because a backfill loop
// hammering embed() with no delay produced 1,000 log lines in 4ms and a
// "3 consecutive failures = embedder OFF until restart" state. The latch then
// produced the opposite failure: a live ready child was declared OFF (HugoDay
// 250 give-ups), and semantic memory stayed dead for the session.
//
// Mission C answer: "no child right now" is a STATE, not a count. The lifecycle
// reports STOPPED / STARTING / READY / FAILED, and _ensureRunning() simply asks
// for start(). The log-storm guard (one line per minute + suppressed count)
// survives untouched — it was never the bug. This file pins that the latch and
// its trip stay deleted.
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..", "..");
const PARENT = fs.readFileSync(path.join(REPO, "src", "memory", "local-embedder.js"), "utf8");
const PARTS = fs.readFileSync(path.join(REPO, "src", "memory", "local-embedder-parts.js"), "utf8");
const SRC = `${PARENT}\n${PARTS}`;

describe("embedder request give-up — retired by Mission C", () => {
  it("the latch, its trip and its constant are deleted", () => {
    expect(SRC).not.toContain("_embedderGaveUp");
    expect(SRC).not.toContain("_tripRequestGiveUp");
    expect(SRC).not.toContain("REQUEST_FAILURE_GIVEUP");
  });

  it("getStats() no longer advertises a give-up latch", () => {
    expect(SRC).not.toMatch(/gaveUp:/);
  });

  it("the log-storm guard survives: one line per interval, with the suppressed count", () => {
    expect(SRC).toContain("NOT_RUNNING_LOG_INTERVAL_MS");
    expect(PARENT).toMatch(/_notRunningCount\+\+/);
    expect(PARENT).toMatch(/further calls suppressed/);
  });

  it("'no child' is answered by the owner's start(), not by a flag", () => {
    const ensure = PARTS.slice(PARTS.indexOf("async function _ensureRunning"));
    expect(ensure).toContain('_lifecycle.start("demand")');
    expect(ensure).not.toContain("return false; // tripped by");
  });
});
