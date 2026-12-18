/**
 * LaneB §5 pin — ame warn-once trio (continuation-driver / continuation-host / live-activity).
 *
 * WHY: three catches in the AME runtime swallowed real degradation signals:
 *   1. continuation-driver _finish(): markComplete failing silently left the
 *      ledger ACTIVE → resumeActiveMissions would re-drive a finished mission.
 *   2. continuation-host resolveContextWindow(): a registry fault silently
 *      degraded EVERY session to window=0 "unresolved".
 *   3. live-activity _sinkErr(): if the onSinkError observer itself threw, the
 *      fault was invisible — the outer warn-once lives inside that observer.
 *
 * The fix is counter + warn-once per Bible §5. This pin runs the audit's OWN
 * predicate over the three files so a future edit that reintroduces a bare
 * catch fails here first (vocabulary single-owned by silent-catch-common.js).
 *
 * STYLE: CommonJS like sibling w1109 pins — vitest globals (describe/it/expect)
 * come from the repo vitest config; do NOT require("vitest") from a CJS test.
 */
const fs = require("fs");
const path = require("path");
const { catchBodies, SENTINEL, HANDLES } = require("./helpers/silent-catch-common.js");

const FILES = {
  driver: path.join(__dirname, "../../runtime/ame/continuation-driver.js"),
  host: path.join(__dirname, "../../runtime/ame/continuation-host.js"),
  live: path.join(__dirname, "../../runtime/ame/live-activity.js"),
};

describe("LaneB §5 — ame warn-once trio sentinel pin", () => {
  it("trio-1: the three warn-once handlers live inside catch bodies", () => {
    // Content markers, not line numbers — lines drift. (driver:156 remains a
    // pre-existing SILENT classification, out of this PR's scope.)
    const marks = {
      driver: "markComplete failed",
      host: "ContextWindowRegistry resolve failed",
      live: "observer fault",
    };
    for (const [name, mark] of Object.entries(marks)) {
      const src = fs.readFileSync(FILES[name], "utf8");
      const hits = catchBodies(src).filter((b) => b.body.includes(mark));
      expect(hits.length, `${name}: warn-once handler missing from catch body`).toBe(1);
      expect(SENTINEL.test(hits[0].body) || HANDLES.test(hits[0].body), `${name}: handler not audit-recognised`).toBe(
        true,
      );
    }
  });

  it("trio-2: driver markComplete failure path counts + warns once", () => {
    const { ContinuationDriver, DRIVE_RESULT } = require("../../runtime/ame/continuation-driver.js");
    const warns = [];
    const origWarn = console.warn;
    console.warn = (...a) => warns.push(a.join(" "));
    try {
      let calls = 0;
      const store = {
        id: "pin-mission",
        nextRunnable: () => null,
        load: () => ({ units: [] }),
        markComplete: () => {
          calls++;
          throw new Error("disk full");
        },
        buildReentryBrief: () => ({ counts: {} }),
      };
      const d = new ContinuationDriver({ store, executeUnit: async () => ({}) });
      d._finish(DRIVE_RESULT.COMPLETED, 1, false);
      d._finish(DRIVE_RESULT.COMPLETED, 2, false); // second failure must NOT warn again
      expect(calls).toBe(2);
      expect(d._markCompleteFailures).toBe(2);
      expect(warns.length).toBe(1);
      expect(warns[0]).toContain("markComplete failed");
    } finally {
      console.warn = origWarn;
    }
  });

  it("trio-3: host keeps its export surface; registry fault path is warn-once pinned by trio-1", () => {
    const mod = require("../../runtime/ame/continuation-host.js");
    // resolveContextWindow is internal; the fault-injection pin lives in
    // trio-1 (the warn-once handler must sit inside the catch body, audit
    // vocabulary). Here we pin the observable export surface so a refactor
    // that moves/drops the fallback cannot land unnoticed.
    expect(typeof mod.runMission).toBe("function");
    expect(typeof mod.classifyGate).toBe("function");
    expect(mod.GATE.NONE).toBe("none");
  });

  it("trio-4: live-activity observer fault warns once, stats stay truthful", () => {
    const { createLiveActivityFeed } = require("../../runtime/ame/live-activity.js");
    const warns = [];
    const origWarn = console.warn;
    console.warn = (...a) => warns.push(a.join(" "));
    try {
      const feed = createLiveActivityFeed({
        sendChunk: () => {
          throw new Error("ipc dead");
        },
        onSinkError: () => {
          throw new Error("observer dead");
        },
        throttleMs: 0, // synchronous emit path (header + each chunk)
      });
      feed.onStream("x");
      feed.onStream("y"); // second observer fault must NOT warn again
      feed.dispose();
      expect(warns.length).toBe(1);
      expect(warns[0]).toContain("observer fault");
      expect(feed.stats().sinkErrors).toBe(3); // header + 2 onStream
    } finally {
      console.warn = origWarn;
    }
  });
});
