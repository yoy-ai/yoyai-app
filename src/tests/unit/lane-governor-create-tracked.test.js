"use strict";
/**
 * LaneGovernor.createTracked tests — P1-1 (2026-11-07)
 *
 * Boss pain this closes: Playwright `newPage()` was called in 5 places with no
 * lane tag — headless singleton, isolated-tier launch, price-monitor checks and
 * the governor fallback. When a window appeared on screen there was no audit
 * line answering "邊個 lane 開咗呢個 window", so the "agent keeps opening
 * windows / doesn't know what it's doing" symptom was unroot-causable.
 *
 * Contract under test:
 *  1. createTracked returns the page ctx.newPage() produced, calling it once
 *  2. every creation lands in the shared audit log tagged with its lane
 *  3. the reason says explicitly that there was no tab to arbitrate
 *  4. kill switch (YOY_DISABLE_LANE_GOVERNOR=1) → no audit line, page still made
 *  5. audit failure (unwritable log) never throws and never blocks the page
 *  6. repeated calls each produce their own page + their own audit line
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const SRC = path.resolve(__dirname, "../../tools/lane-governor.js");

function tmpLog(tag) {
  return path.join(os.tmpdir(), `yoy-lg-tracked-${tag}-${process.pid}-${Date.now()}.log`);
}

function freshWith(logPath, extraEnv) {
  const prevLog = process.env.YOY_TAB_GOVERNOR_LOG;
  const prevKill = process.env.YOY_DISABLE_LANE_GOVERNOR;
  process.env.YOY_TAB_GOVERNOR_LOG = logPath;
  if (extraEnv && extraEnv.kill) process.env.YOY_DISABLE_LANE_GOVERNOR = "1";
  else delete process.env.YOY_DISABLE_LANE_GOVERNOR;
  let mod;
  // vitest has NO jest global (r110 lesson) — fresh module load via native
  // require-cache eviction, framework-agnostic and identical in effect to
  // jest.isolateModules: the module re-reads env at load time.
  delete require.cache[require.resolve(SRC)];
  mod = require(SRC);
  if (prevLog === undefined) delete process.env.YOY_TAB_GOVERNOR_LOG;
  else process.env.YOY_TAB_GOVERNOR_LOG = prevLog;
  // NOTE: the kill switch is intentionally NOT restored here — _disabled() is
  // evaluated at call time, so a test that wants it must keep it set across the
  // assertion and restore it itself. Restoring it at require-time silently
  // invalidates the kill-switch test (the module IS loaded, the call is later).
  void prevKill;
  return mod;
}

function fakeCtx() {
  const made = [];
  return {
    made,
    newPage: () => {
      const page = { id: made.length + 1, closed: false, isClosed: () => false };
      made.push(page);
      return Promise.resolve(page);
    },
  };
}

function readLines(p) {
  try {
    return fs.readFileSync(p, "utf8").split("\n").filter(Boolean);
  } catch (_) {
    return [];
  }
}

describe("lane-governor createTracked (P1-1)", () => {
  test("returns the page ctx.newPage produced, exactly once", async () => {
    const log = tmpLog("basic");
    const gov = freshWith(log);
    const ctx = fakeCtx();
    const page = await gov.createTracked(ctx, {
      lane: "headless_read",
      why: "test",
    });
    expect(ctx.made).toHaveLength(1);
    expect(page).toBe(ctx.made[0]);
  });

  test("audit line carries the lane tag and the no-tab-to-arbitrate reason", async () => {
    const log = tmpLog("audit");
    const gov = freshWith(log);
    await gov.createTracked(fakeCtx(), {
      lane: "price_monitor",
      wantUrl: "https://example.com/p",
      why: "headless price check",
    });
    const lines = readLines(log);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("[lane-created]");
    expect(lines[0]).toContain(`"lane":"price_monitor"`);
    expect(lines[0]).toContain(`"why":"headless price check"`);
    expect(lines[0]).toContain(`"reason":"no-tab-to-arbitrate"`);
    expect(lines[0]).toContain(`"wantUrl":"https://example.com/p"`);
  });

  test("kill switch honours disable: page still created, no audit written", async () => {
    const log = tmpLog("kill");
    const gov = freshWith(log, { kill: true });
    const ctx = fakeCtx();
    try {
      expect(gov._disabled()).toBe(true);
      const page = await gov.createTracked(ctx, { lane: "web_agent_isolated", why: "test" });
      expect(page).toBe(ctx.made[0]);
      expect(readLines(log)).toHaveLength(0);
    } finally {
      delete process.env.YOY_DISABLE_LANE_GOVERNOR;
    }
  });

  test("unwritable audit log never throws and never blocks the page", async () => {
    // A directory path can never be opened for append.
    const dirLog = path.join(os.tmpdir(), `yoy-lg-unwritable-${Date.now()}`);
    fs.mkdirSync(dirLog, { recursive: true });
    const gov = freshWith(dirLog);
    const ctx = fakeCtx();
    await expect(gov.createTracked(ctx, { lane: "web_agent", why: "test" })).resolves.toBe(ctx.made[0]);
  });

  test("defaults are safe when no meta is passed", async () => {
    const log = tmpLog("defaults");
    const gov = freshWith(log);
    const page = await gov.createTracked(fakeCtx());
    expect(page).toBeTruthy();
    const lines = readLines(log);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(`"lane":"unknown"`);
  });

  test("repeated calls each yield their own page and audit line", async () => {
    const log = tmpLog("repeat");
    const gov = freshWith(log);
    const ctx = fakeCtx();
    const a = await gov.createTracked(ctx, { lane: "web_agent", why: "one" });
    const b = await gov.createTracked(ctx, { lane: "web_agent", why: "two" });
    expect(a).not.toBe(b);
    expect(ctx.made).toHaveLength(2);
    expect(readLines(log)).toHaveLength(2);
  });
});
