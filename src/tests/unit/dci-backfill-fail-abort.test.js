/**
 * [P1-7 2026-10-25] DCI lesson-backfill must NEVER hammer a dead embedder.
 *
 * Live incident (Eric, Mini2): agent.js schedules backfillLessons(..., 1000)
 * on boot (45s delay). With the embedder child dead, embed() returned null
 * instantly and the loop ran at FULL SPEED — the success-only delay meant
 * failures had zero pacing. Result: 1,000 "Embedder child not running" ERROR
 * lines in 4ms (2026-10-24 20:43:18.338→.342Z; 16,160 lines total in the log),
 * event-loop saturation, false fleet DOWN at 07:40.
 *
 * Pinned behaviour:
 *   1. LESSON_BACKFILL_ABORT_STREAK (3) consecutive embed failures abort the
 *      run — deferred files stay "missing" so the next launch resumes them.
 *   2. Failures are PACED (EMBED_DELAY_MS between them too — no full-speed
 *      error loops, even before the streak trips).
 *   3. A success mid-run resets the streak (one bad file ≠ dead embedder).
 *   4. The conversation drain worker now COUNTS null embeds toward its
 *      circuit breaker (embed() returns null on failure — it does not throw;
 *      the old loop was blind to a dead embedder).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { DCISemantic } = require("../../memory-dci-pure/semantic");

const DIM = 1024;

/** Dead embedder: child not running — embed() resolves null instantly. */
function deadEmbedder() {
  const calls = [];
  return {
    calls,
    isReady: () => false,
    embed: async (text) => {
      calls.push(text);
      return null;
    },
  };
}

/** Embedder that succeeds N times, then dies forever. */
function dyingEmbedder(successes) {
  const calls = [];
  let ok = 0;
  return {
    calls,
    isReady: () => false,
    embed: async (text) => {
      calls.push(text);
      if (ok++ < successes) return new Array(DIM).fill(0.05);
      return null;
    },
  };
}

/** LanceDB lesson-table stub: everything missing, add/delete succeed. */
function fakeLessonTable() {
  return {
    query: () => ({
      select: () => ({
        limit: () => ({
          toArray: async () => [], // no keys present → every file is "missing"
        }),
      }),
    }),
    delete: async () => {},
    add: async () => {},
  };
}

/** Write N lesson .md files into a temp dir; returns dir path. */
function makeLessons(n) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-p1p7-"));
  for (let i = 0; i < n; i++) {
    const body = "# Lesson " + i + "\n\n" + "detail ".repeat(12) + i;
    fs.writeFileSync(path.join(dir, "lesson_" + i + ".md"), body, "utf8");
  }
  return dir;
}

/** A semantic instance whose index is OPEN (write-ready) with a lesson table. */
function openWithTable() {
  const s = new DCISemantic();
  s._ready = true;
  s._table = { search: () => ({ limit: () => ({ toArray: async () => [] }) }) };
  s._lessonTable = fakeLessonTable();
  // [2026-11-04] These tests exercise failures DURING a run, so they must not
  // spend 30s in the new startup warm-up gate. A run whose embedder never comes
  // up now defers everything without charging strikes — covered separately in
  // lesson-backfill-poison-quarantine.test.js.
  s._embedderWarmupMs = 0;
  return s;
}

describe("P1-7 — backfillLessons aborts on a dead embedder", () => {
  let prev;
  beforeEach(() => {
    prev = global.localEmbedder;
  });
  afterEach(() => {
    global.localEmbedder = prev;
  });

  it("stops after 3 consecutive failures; all files deferred, not hammered", async () => {
    global.localEmbedder = deadEmbedder();
    const s = openWithTable();
    const dir = makeLessons(50);

    const r = await s.backfillLessons(dir, 0);

    // Exactly the abort-streak number of embed attempts — not 50
    expect(global.localEmbedder.calls).toHaveLength(3);
    expect(r.indexed).toBe(0);
    expect(r.total).toBe(50);
    expect(r.missing).toBe(50); // deferred → stays resumable for the next run
  });

  it("paces failures with EMBED_DELAY_MS — 3 attempts cannot finish in <1s", async () => {
    global.localEmbedder = deadEmbedder();
    const s = openWithTable();
    const dir = makeLessons(50);

    const t0 = Date.now();
    await s.backfillLessons(dir, 0);
    const elapsed = Date.now() - t0;

    // 2 paced gaps × 500ms before the 3rd failure aborts (setTimeout ≥ request)
    expect(elapsed).toBeGreaterThanOrEqual(950);
  });

  it("a mid-run success resets the streak (one flaky file ≠ dead embedder)", async () => {
    global.localEmbedder = dyingEmbedder(1); // first file ok, rest fail
    const s = openWithTable();
    const dir = makeLessons(50);

    const r = await s.backfillLessons(dir, 0);

    // 1 success + 3 consecutive failures = 4 calls, then abort
    expect(global.localEmbedder.calls).toHaveLength(4);
    expect(r.indexed).toBe(1);
    expect(r.missing).toBe(49);
  });
});

describe("P1-7 — conversation drain counts null embeds toward its breaker", () => {
  let prev;
  beforeEach(() => {
    prev = global.localEmbedder;
  });
  afterEach(() => {
    global.localEmbedder = prev;
  });

  it("5 null embeds trip the circuit; remaining buffer stays queued", async () => {
    global.localEmbedder = deadEmbedder();
    const s = new DCISemantic();
    s._ready = true;
    s._table = { add: async () => {}, search: () => ({ limit: () => ({ toArray: async () => [] }) }) };

    for (let i = 0; i < 8; i++) {
      s.embedAndStore("sess", "2026-10-25", i, "user turn " + i, "assistant turn " + i);
    }

    // Drain runs async; give it room to hit the breaker (paced 500ms/item)
    await new Promise((r) => setTimeout(r, 3200));

    const q = s.getQueueStatus();
    expect(q.circuitOpen).toBe(true); // breaker finally SEES the dead embedder
    expect(q.totalFailed).toBeGreaterThanOrEqual(5); // nulls counted, not invisible
    expect(global.localEmbedder.calls.length).toBeLessThan(8); // stopped early
  });
});
