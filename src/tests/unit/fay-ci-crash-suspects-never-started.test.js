/**
 * Regression test — CI shard runner phase 1b must never drop a never-started file.
 *
 * Context (Fay, 2026-12-13): on main 44d3958f, phase 1b selected the right 42
 * candidate files from the artifact of run 48186633336 and then applied
 * `.slice(-K)` with K=8. That keeps the last 8 in the artifact's ALPHABETICAL
 * order, so the files that never started a single test — the strongest possible
 * suspects — were sliced away first. The 8 survivors replayed clean and the
 * report printed `crashed workers: (none named)`.
 *
 * This test pins the contract that caused that miss:
 *   1. a never-started file is ALWAYS in the replay list, whatever its position;
 *   2. never-started files outrank late-ending files for the limited budget;
 *   3. a suspect that does not fit the budget is still NAMED, never forgotten.
 */
const { selectCrashSuspects, LATE_WINDOW_MS } = require("../../../scripts/lib/ci-crash-suspects.cjs");

const NEVER_STARTED = "src/tests/unit/aaa-never-started.test.js";

/** Build an artifact shaped like vitest's testResults: one worker died before
 *  its first file, so that file has zero duration and sits first alphabetically. */
function artifactWithNeverStartedEarly() {
  const rows = [];
  // 42 candidates, same shape as the real artifact from run 48186633336.
  for (let i = 0; i < 42; i++) {
    const name = `src/tests/unit/file-${String(i).padStart(2, "0")}.test.js`;
    rows.push({ name, startTime: 1000 + i * 100, endTime: 1010 + i * 100, status: "passed" });
  }
  // The never-started file: alphabetically FIRST, duration 0.
  rows.unshift({ name: NEVER_STARTED, startTime: 1000, endTime: 1000, status: "passed" });
  // Files that ended right before the crash (the old selector's whole diet).
  for (let i = 0; i < 12; i++) {
    rows.push({
      name: `src/tests/unit/late-${String(i).padStart(2, "0")}.test.js`,
      startTime: 5000 + i * 10,
      endTime: 9000 + i * 10,
      status: "passed",
    });
  }
  return rows;
}

/** The algorithm as shipped on main 44d3958f — kept only to demonstrate the bug. */
function legacySuspects(rows, K) {
  const withTimes = rows.filter((r) => Number.isFinite(r.endTime) && Number.isFinite(r.startTime));
  const lastEnd = withTimes.reduce((m, r) => Math.max(m, r.endTime), 0);
  return withTimes
    .filter((r) => lastEnd - r.endTime < 8000 || r.endTime - r.startTime <= 0)
    .slice(-K)
    .map((r) => String(r.name || r.file || ""))
    .filter(Boolean);
}

describe("ci-shard-runner phase 1b — never-started attribution", () => {
  it("legacy selector really did drop the never-started file (the bug being fixed)", () => {
    const rows = artifactWithNeverStartedEarly();
    const legacy = legacySuspects(rows, 8);
    expect(legacy.length).toBe(8);
    expect(legacy).not.toContain(NEVER_STARTED);
  });

  it("keeps the never-started file in the replay list and replays it FIRST", () => {
    const rows = artifactWithNeverStartedEarly();
    const sel = selectCrashSuspects(rows, 8);
    expect(sel.suspects).toContain(NEVER_STARTED);
    expect(sel.suspects[0]).toBe(NEVER_STARTED);
  });

  it("never-started files outrank late-ending files for a tight budget", () => {
    const rows = artifactWithNeverStartedEarly();
    const sel = selectCrashSuspects(rows, 2);
    expect(sel.suspects.length).toBe(2);
    // the one never-started file takes slot 1 ...
    expect(sel.suspects[0]).toBe(NEVER_STARTED);
    // ... and only the leftover slot goes to a late ender (newest first)
    expect(sel.suspects[1]).toBe("src/tests/unit/late-11.test.js");
  });

  it("respects the replay budget (does not spawn unbounded work)", () => {
    const sel = selectCrashSuspects(artifactWithNeverStartedEarly(), 8);
    expect(sel.suspects.length).toBeLessThanOrEqual(8);
    expect(sel.budget).toBe(8);
  });

  it("names suspects beyond the budget instead of forgetting them", () => {
    const rows = [
      { name: "a.test.js", startTime: 1, endTime: 1 },
      { name: "b.test.js", startTime: 1, endTime: 1 },
      { name: "c.test.js", startTime: 1, endTime: 1 },
      { name: "late.test.js", startTime: 100, endTime: 1000 },
    ];
    const sel = selectCrashSuspects(rows, 1);
    expect(sel.suspects).toEqual(["a.test.js"]);
    expect(sel.neverStarted).toEqual(["a.test.js", "b.test.js", "c.test.js"]);
    // the two that could not be replayed are still reported by name
    expect(sel.named).toContain("b.test.js");
    expect(sel.named).toContain("c.test.js");
    // 3 never-started + 1 late = 4 named, only 1 replayed -> 3 not replayed
    expect(sel.named.length).toBe(4);
    expect(sel.truncated).toBe(3);
  });

  it("treats inverted durations as never-started too", () => {
    const rows = [{ name: "clock-skew.test.js", startTime: 900, endTime: 100 }];
    const sel = selectCrashSuspects(rows, 8);
    expect(sel.neverStarted).toEqual(["clock-skew.test.js"]);
  });

  it("degenerate input yields no suspects and does not throw", () => {
    expect(selectCrashSuspects([], 8).suspects).toEqual([]);
    expect(selectCrashSuspects(null, 8).suspects).toEqual([]);
    expect(selectCrashSuspects([{ name: "no-times.test.js" }], 8).suspects).toEqual([]);
    expect(selectCrashSuspects([{ name: "x.test.js", startTime: 1, endTime: 2 }], 0).budget).toBe(8);
  });

  it("uses the same 8s late window the runner documents", () => {
    expect(LATE_WINDOW_MS).toBe(8000);
    const rows = [
      { name: "early.test.js", startTime: 1, endTime: 1000 },
      { name: "tail.test.js", startTime: 20000, endTime: 21000 },
    ];
    const sel = selectCrashSuspects(rows, 8);
    expect(sel.late).toEqual(["tail.test.js"]);
    expect(sel.late).not.toContain("early.test.js");
  });
});
