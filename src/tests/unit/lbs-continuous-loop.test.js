/**
 * [lesson-coverage 2026-12-22] Pin — the lesson backfill scheduler must keep
 * taking background batches until missing === 0 (was ONE 1,000-file batch per
 * boot → 23,154 lessons needed ~10 restarts; measured 56% coverage after a
 * full day of uptime).
 *
 * Two pins:
 *   1. loop — 3 batches (missing 2000 → 1000 → 0), flag written ONLY at the
 *      end, with the accumulated indexed count for the whole boot.
 *   2. stall guard — two consecutive batches that index nothing → stop
 *      (embedder down / all quarantined) instead of spinning every 3s.
 */
import { describe, it, expect, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const CWD = process.cwd();
const LBS = path.join(CWD, "src/runtime/sdk/lesson-backfill-scheduler.js");
const BFV = require(LBS).BACKFILL_VERSION;

function freshRequire(mod) {
  delete require.cache[require.resolve(mod)];
  return require(mod);
}
function makeDataDir() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lbs-loop-"));
  const vectors = path.join(dataDir, "vectors"); // [flag-home 2026-12-22] flag now lives beside the live index
  fs.mkdirSync(vectors, { recursive: true });
  return { dataDir, vectors };
}

describe("lesson-backfill-scheduler — continuous batch loop", () => {
  it("keeps taking batches until missing === 0, writes the flag only on completion", async () => {
    vi.useFakeTimers();
    const { dataDir, vectors } = makeDataDir();
    const results = [
      { indexed: 1000, skipped: 0, total: 3000, missing: 2000 },
      { indexed: 1000, skipped: 1000, total: 3000, missing: 1000 },
      { indexed: 1000, skipped: 2000, total: 3000, missing: 0 },
    ];
    let n = 0;
    const semantic = {
      backfillLessons: vi.fn(async () => results[Math.min(n++, results.length - 1)]),
    };
    const logger = {
      debug() {},
      warn() {
        throw new Error("must not warn");
      },
    };
    const lbs = freshRequire(LBS);
    lbs.scheduleLessonBackfill({ semantic, dataDir, logger });

    await vi.advanceTimersByTimeAsync(46_000); // batch 1 (45s boot delay)
    expect(semantic.backfillLessons).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(path.join(vectors, ".lessons-backfilled"))).toBe(false); // not complete yet

    await vi.advanceTimersByTimeAsync(3_000); // batch 2
    await vi.advanceTimersByTimeAsync(3_000); // batch 3 → complete
    expect(semantic.backfillLessons).toHaveBeenCalledTimes(3);

    const flag = JSON.parse(fs.readFileSync(path.join(vectors, ".lessons-backfilled"), "utf8"));
    expect(flag.v).toBe(BFV);
    expect(flag.missing).toBe(0);
    expect(flag.indexed).toBe(3000); // accumulated across the boot, not just the last batch
  });

  it("stall guard: two batches that index nothing → stops (no infinite spin)", async () => {
    vi.useFakeTimers();
    const { dataDir } = makeDataDir();
    const semantic = {
      backfillLessons: vi.fn(async () => ({ indexed: 0, skipped: 0, total: 500, missing: 500 })),
    };
    const logger = { debug() {}, warn() {} };
    const lbs = freshRequire(LBS);
    lbs.scheduleLessonBackfill({ semantic, dataDir, logger });
    await vi.advanceTimersByTimeAsync(46_000);
    await vi.advanceTimersByTimeAsync(3_000);
    await vi.advanceTimersByTimeAsync(120_000); // nothing else should fire
    expect(semantic.backfillLessons).toHaveBeenCalledTimes(2);
  });
});
