// P3-54 — [2026-10-29] memory_search must not crash AFTER formatting (t5 on null).
//
// 0dfa78ce added per-step timings but recorded t5 AFTER the logging block that
// nulled the timing object — so EVERY memory_search threw
// "Cannot set properties of null (setting 't5')" and executeTool's catch turned
// that into a generic tool error: facts + conversation snippets + KB previews
// were silently dropped from every recall (live: 14 throws on Brian, first at
// 2026-10-28T12:45:34Z; fix authored on mini2 as ae41d2de, not yet pushed).
//
// [P3-127 2026-10-31] The timings object is no longer instance state (it became a
// per-call local after the concurrency race fixed in p3-127 — see
// p3-127-memsearch-timing-race.test.js), but THIS pin's intent is unchanged:
// t5 is recorded BEFORE the logging block reads it, the block never nulls it out
// mid-flight, and the kb step still uses the same t5-t4 math.
// [T2-P 2026-11-15 re-base] The logging block split its old push(k,v) helper
// into at() (lane completion offsets from t0, no per-lane threshold — a fast
// lane inside a slow search is the detail the report exists to reveal) and
// dur() (true durations: format/kb, plus the single total= that gates the
// 1000ms slow-threshold). The kb line's SHAPE is what this pin owns — t5-t4
// math, read AFTER the assignment — only its helper spelling moved.
// "use strict";
// test/expect are provided by the vitest runner (house style — see r63 pins)

const fs = require("fs");
const path = require("path");

const FILE = path.resolve(__dirname, "../../memory-dci-pure/tools.js");
const src = fs.readFileSync(FILE, "utf8");

test("P3-54: t5 recorded before the step-logging block reads it (memory_search keeps its results)", () => {
  const t5Idx = src.indexOf("stepT.t5 = Date.now();");
  const readIdx = src.indexOf('dur("kb", _t.t5 - _t.t4);');
  expect(t5Idx).toBeGreaterThan(-1);
  expect(readIdx).toBeGreaterThan(-1);
  // t5 assignment must come BEFORE the block that consumes it…
  expect(t5Idx).toBeLessThan(readIdx);
  // …and there must be exactly ONE t5 assignment (no stale duplicate after the block).
  expect((src.match(/stepT\.t5 = Date\.now\(\);/g) || []).length).toBe(1);
});

test("P3-54: the step-logging block nulls nothing out (per-call object now)", () => {
  expect(src).toContain('dur("kb", _t.t5 - _t.t4);');
  // The old `this._stepTimings = null;` teardown is gone: a per-call local cannot
  // be nulled by a concurrent call.
  expect(src).not.toContain("this._stepTimings = null;");
});
