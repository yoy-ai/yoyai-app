/** [W1110 pin] metrics-recorder — ame-metrics.jsonl must stay BOUNDED.
 *
 *  Defect (before): recordTick() was append-only with no rotation, and
 *  summarizeMetrics() readFileSync'd the entire file to use its last 24 lines.
 *  A 10-minute tick writes ~150 B → ~7.9 MB/year of never-read history, and
 *  every summarize call paid O(file) to look at 24 rows.
 *
 *  Contract pinned here:
 *   1. the live jsonl never exceeds the cap by more than one row,
 *   2. the archive keeps the overflow (nothing is truncated away),
 *   3. summarizeMetrics() still returns the TRUE last-N across a rotation,
 *   4. no rotation happens while under the cap (back-compat).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert";
import { describe, it } from "vitest";

import { recordTick, summarizeMetrics } from "../../runtime/ame/metrics-recorder";
import * as metricsMod from "../../runtime/ame/metrics-recorder";

// Derived from the documented on-disk contract, NOT from the new exports — so
// this pin fails on BEHAVIOUR (unbounded growth) instead of on a missing symbol.
const METRICS_FILE = "ame-metrics.jsonl";
const METRICS_ROTATED_FILE = "ame-metrics.jsonl.1";
const METRICS_MAX_BYTES = 512 * 1024;

const tmpDir = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const livePath = (dir) => path.join(dir, METRICS_FILE);
const archPath = (dir) => path.join(dir, METRICS_ROTATED_FILE);
const linesOf = (p) => {
  try {
    const raw = fs.readFileSync(p, "utf-8");
    return raw ? raw.split("\n").filter((l) => l.length > 0) : [];
  } catch {
    return [];
  }
};

describe("w1110 metrics-recorder bounded rotation", () => {
  it("exposes the cap so callers/tests can assert the bound", () => {
    assert.equal(metricsMod.METRICS_MAX_BYTES, METRICS_MAX_BYTES);
    assert.equal(metricsMod.METRICS_ROTATED_FILE, METRICS_ROTATED_FILE);
    assert.equal(metricsMod.METRICS_FILE, METRICS_FILE);
  });

  it("live file stays bounded; overflow is archived, not lost", () => {
    const dir = tmpDir("ame-mx-bound-");
    const cap = 2048;
    const N = 400;
    for (let i = 1; i <= N; i += 1) {
      assert.ok(recordTick(dir, { tick: i, actionsUsed: 1, unitsDone: i % 2, reason: `t${i}` }, { maxBytes: cap }));
    }
    const live = linesOf(livePath(dir));
    const arch = linesOf(archPath(dir));
    const liveBytes = fs.statSync(livePath(dir)).size;

    // 1. live file bounded (cap + at most the single row just appended)
    assert.ok(liveBytes <= cap + 512, `live file must stay bounded, got ${liveBytes}`);
    // 2. the newest tick is always in the live file
    assert.equal(JSON.parse(live[live.length - 1]).tick, N);
    // 3. archive holds the overflow instead of dropping it
    assert.ok(arch.length > 0, "rotation must archive the overflow");
    assert.ok(arch.length + live.length <= N, "archive + live cannot invent rows");
    // 4. total on-disk footprint is bounded at ~2x cap
    const totalBytes = liveBytes + (fs.existsSync(archPath(dir)) ? fs.statSync(archPath(dir)).size : 0);
    assert.ok(totalBytes <= 2 * cap + 1024, `footprint must be bounded, got ${totalBytes}`);
  });

  it("summarizeMetrics returns the true last-N across a rotation boundary", () => {
    const dir = tmpDir("ame-mx-sum-");
    const cap = 600; // forces several rotations during the run
    const N = 60;
    let rotated = 0;
    for (let i = 1; i <= N; i += 1) {
      const hadArch = fs.existsSync(archPath(dir));
      recordTick(dir, { tick: i, actionsUsed: 2, unitsDone: 1, reason: `t${i}` }, { maxBytes: cap });
      if (!hadArch && fs.existsSync(archPath(dir))) rotated += 1;
    }
    assert.ok(rotated >= 1, "test must actually cross a rotation");

    const s = summarizeMetrics(dir, 10);
    assert.equal(s.ticks, 10, "exactly the last 10 ticks");
    assert.equal(s.actionsUsed, 20);
    assert.equal(s.unitsDone, 10);
    assert.equal(s.emptyTicks, 0);
    assert.ok(s.lastAt, "lastAt must survive rotation");

    // and the window still matches the raw rows, whichever file they live in
    const rawRows = linesOf(archPath(dir))
      .concat(linesOf(livePath(dir)))
      .slice(-10);
    assert.equal(rawRows.length, 10);
    const rawUnits = rawRows.reduce((a, l) => a + (Number(JSON.parse(l).unitsDone) || 0), 0);
    assert.equal(s.unitsDone, rawUnits, "summary must agree with the raw tail");
  });

  it("under the cap nothing rotates (back-compat: no .1, one line per tick)", () => {
    const dir = tmpDir("ame-mx-bc-");
    assert.ok(recordTick(dir, { tick: 1, actionsUsed: 40, unitsDone: 2, reason: "ok" }));
    assert.ok(recordTick(dir, { tick: 2, actionsUsed: 15, unitsDone: 0, reason: "drained-clean" }));
    assert.ok(recordTick(dir, { tick: 3, actionsUsed: 0, unitsDone: 0, budgetBlocked: true, reason: "floor" }));
    assert.equal(fs.existsSync(archPath(dir)), false, "no archive while under the cap");
    assert.equal(linesOf(livePath(dir)).length, 3);

    const s = summarizeMetrics(dir, 24);
    assert.equal(s.ticks, 3);
    assert.equal(s.actionsUsed, 55);
    assert.equal(s.unitsDone, 2);
    assert.equal(s.emptyTicks, 2);
    assert.equal(s.budgetBlockedTicks, 1);
    assert.equal(s.actionsPerUnit, 28);
  });

  it("rotation failure never blocks the append", () => {
    const dir = tmpDir("ame-mx-safe-");
    recordTick(dir, { tick: 1, reason: "seed" }, { maxBytes: 10 });
    // make the archive target a directory so rename must fail
    fs.mkdirSync(archPath(dir), { recursive: true });
    assert.ok(recordTick(dir, { tick: 2, reason: "still-appends" }, { maxBytes: 10 }));
    const live = linesOf(livePath(dir));
    assert.equal(JSON.parse(live[live.length - 1]).tick, 2);
  });
});
