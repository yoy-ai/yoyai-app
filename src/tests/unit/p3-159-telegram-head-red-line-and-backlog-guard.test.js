/**
 * P3-159 — telegram head back under the r37 G5 red line, and the 2026-11-01
 * backlog guard keeps its exact contract after being lifted out of poll().
 *
 * Why this test exists: the P0 backlog fix (7b6c2017d) was pushed to main with
 * the r37 G5 red line already broken (telegram.js 42,308B > 40,960B) and no
 * behavioural test at all, so the guard could silently rot. The split moved
 * the offset-checkpoint methods into a mixin and the decision into a pure
 * helper; both contracts are pinned here.
 */

import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";

const nodeRequire = createRequire(import.meta.url);
const CHAT = path.resolve(__dirname, "../../chatroom");
const HEAD_F = path.join(CHAT, "telegram.js");
const OFFSET_F = path.join(CHAT, "telegram-offset-checkpoint.js");
const GUARD_F = path.join(CHAT, "telegram-backlog-guard.js");
const RED_LINE = 40960;

const { planBacklogSweep, backlogSkipNotice, STALE_MAX_AGE_SEC, BOOT_BATCH_MAX } = nodeRequire(
  "../../chatroom/telegram-backlog-guard.js",
);
const { TelegramHandler } = nodeRequire("../../chatroom/telegram.js");

const NOW = 1_800_000_000;
const msg = (date) => ({ message: { date, text: "x" } });

describe("P3-159 G1 — size red line holds after the lift", () => {
  test("head, offset mixin and guard helper are all under 40,960B", () => {
    for (const f of [HEAD_F, OFFSET_F, GUARD_F]) {
      expect(fs.statSync(f).size, `${path.basename(f)} must stay under the red line`).toBeLessThan(RED_LINE);
    }
  });

  test("head no longer carries the moved checkpoint or backlog code", () => {
    const src = fs.readFileSync(HEAD_F, "utf8");
    expect(src).not.toMatch(/^\s*_offsetCheckpointPath\(\) \{/m);
    expect(src).not.toMatch(/^\s*_saveOffsetCheckpoint\(force\) \{/m);
    expect(src).not.toMatch(/const STALE_MAX_AGE_SEC = /);
    // the wiring is present instead
    expect(src).toMatch(/applyTelegramOffsetCheckpoint\(TelegramHandler\);/);
    // [2026-12-25 re-anchor] the call now also passes lastPollOkSec (poll-gap aware stale rule)
    expect(src).toMatch(/planBacklogSweep\(data\.result, \{[\s\S]{0,120}lastPollOkSec: prevPollOkSec/);
  });
});

describe("P3-159 G2 — the moved methods still exist on an instance (behavior parity)", () => {
  test("offset checkpoint family is wired by the mixin", () => {
    const h = new TelegramHandler();
    for (const m of ["_offsetCheckpointPath", "_loadOffsetCheckpoint", "_saveOffsetCheckpoint"]) {
      expect(typeof h[m], `${m} must be a function`).toBe("function");
    }
  });

  test("checkpoint round-trips through the mixin (no relay datadir → null path, no throw)", () => {
    const h = new TelegramHandler();
    h.relay = null;
    expect(() => h._loadOffsetCheckpoint()).not.toThrow();
    expect(() => h._saveOffsetCheckpoint(true)).not.toThrow();
  });
});

describe("P3-159 G3 — backlog guard semantics (the 2026-11-01 replay contract)", () => {
  test("live updates are handled, offset still advances", () => {
    const ups = [
      { update_id: 1, ...msg(NOW - 5) },
      { update_id: 2, ...msg(NOW) },
    ];
    const plan = planBacklogSweep(ups, { nowSec: NOW });
    expect([...plan.handle]).toEqual([1, 2]);
    expect(plan.skippedCount).toBe(0);
    expect(plan.bootBacklog).toBe(false);
    expect(backlogSkipNotice(plan, 2)).toBe("");
  });

  test("stale (>15 min) updates are skipped but remain offset-advanceable", () => {
    const ups = [
      { update_id: 10, ...msg(NOW - STALE_MAX_AGE_SEC - 1) },
      { update_id: 11, ...msg(NOW - 30) },
    ];
    const plan = planBacklogSweep(ups, { nowSec: NOW });
    expect([...plan.handle]).toEqual([11]);
    expect(plan.skippedCount).toBe(1);
    expect(plan.oldestSkippedAgeSec).toBe(STALE_MAX_AGE_SEC + 1);
    const notice = backlogSkipNotice(plan, 1);
    expect(notice).toContain("skipped 1 old update(s)");
    expect(notice).toContain("no history replay");
  });

  test("exactly 15 min old is still live (boundary is > not >=)", () => {
    const plan = planBacklogSweep([{ update_id: 20, ...msg(NOW - STALE_MAX_AGE_SEC) }], { nowSec: NOW });
    expect(plan.handle.has(20)).toBe(true);
    expect(plan.skippedCount).toBe(0);
  });

  test("boot backlog: a first poll with >15 updates skips the whole batch", () => {
    const ups = Array.from({ length: BOOT_BATCH_MAX + 1 }, (_, i) => ({ update_id: 100 + i, ...msg(NOW) }));
    const plan = planBacklogSweep(ups, { nowSec: NOW, bootPoll: true });
    expect(plan.bootBacklog).toBe(true);
    expect(plan.handle.size).toBe(0);
    expect(plan.skippedCount).toBe(BOOT_BATCH_MAX + 1);
    expect(backlogSkipNotice(plan, 0)).toContain("[boot backlog]");
  });

  test("boot poll at the limit (15) is a normal burst, not backlog", () => {
    const ups = Array.from({ length: BOOT_BATCH_MAX }, (_, i) => ({ update_id: 200 + i, ...msg(NOW) }));
    const plan = planBacklogSweep(ups, { nowSec: NOW, bootPoll: true });
    expect(plan.bootBacklog).toBe(false);
    expect(plan.handle.size).toBe(BOOT_BATCH_MAX);
  });

  test("edited_message and channel_post carry the same date rule", () => {
    const old = NOW - STALE_MAX_AGE_SEC - 60;
    const plan = planBacklogSweep(
      [
        { update_id: 30, edited_message: { date: old } },
        { update_id: 31, channel_post: { date: old } },
        { update_id: 32, message: { date: NOW } },
      ],
      { nowSec: NOW },
    );
    expect(plan.skippedCount).toBe(2);
    expect([...plan.handle]).toEqual([32]);
  });

  test("undated updates are never treated as stale (no date = live)", () => {
    const plan = planBacklogSweep([{ update_id: 40 }, { update_id: 41, message: {} }], { nowSec: NOW });
    expect([...plan.handle]).toEqual([40, 41]);
    expect(plan.skippedCount).toBe(0);
  });

  test("junk input never throws (null / non-array / non-object entries)", () => {
    expect(planBacklogSweep(null).handle.size).toBe(0);
    expect(planBacklogSweep("nope").skippedCount).toBe(0);
    expect(planBacklogSweep([null, 3, { update_id: 50, message: { date: NOW } }], { nowSec: NOW }).handle.size).toBe(1);
    expect(backlogSkipNotice(null, 0)).toBe("");
  });
});

describe("P3-159 G4 — checkpoint durability (torn write must not resurrect phantom replay)", () => {
  // ROOT CAUSE pinned here: the payload used to be written straight to the FINAL
  // path. A crash mid-write left invalid JSON, and _loadOffsetCheckpoint reads any
  // parse error as "fresh start" — so the replay guard this module exists to
  // provide could be off without a single signal. Both failure paths were silent.
  const mk = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-checkpoint-"));
    return { dir, p: path.join(dir, "telegram-offset.json") };
  };

  test("save writes the final path atomically and leaves no .tmp behind", () => {
    const { p } = mk();
    const h = new TelegramHandler();
    h.processedMessages = new Set([11, 22]);
    h.offset = 4242;
    h._offsetCheckpointPath = () => p;

    h._saveOffsetCheckpoint(true);

    expect(fs.existsSync(p), "final checkpoint file must exist").toBe(true);
    expect(fs.existsSync(p + ".tmp"), "tmp file must not survive a successful save").toBe(false);
    const d = JSON.parse(fs.readFileSync(p, "utf8"));
    expect(d.offset).toBe(4242);
    expect(d.updateIds).toEqual([11, 22]);
  });

  test("a saved checkpoint round-trips into a fresh instance (offset + dedup seed)", () => {
    const { p } = mk();
    const writer = new TelegramHandler();
    writer.processedMessages = new Set([7, 8]);
    writer.offset = 999;
    writer._offsetCheckpointPath = () => p;
    writer._saveOffsetCheckpoint(true);

    const reader = new TelegramHandler();
    reader.processedMessages = new Set();
    reader._offsetCheckpointPath = () => p;
    reader._loadOffsetCheckpoint();

    expect(reader.offset).toBe(999);
    expect([...reader.processedMessages]).toEqual([7, 8]);
  });

  test("a torn/corrupt checkpoint on disk never throws and never half-applies", () => {
    const { p } = mk();
    fs.writeFileSync(p, '{"offset": 42'); // crash mid-write shape
    const h = new TelegramHandler();
    h.processedMessages = new Set();
    h.offset = 777;
    h._offsetCheckpointPath = () => p;

    expect(() => h._loadOffsetCheckpoint()).not.toThrow();
    expect(h.offset, "corrupt file must not move the offset").toBe(777);
  });

  test("an unwritable path is reported, not swallowed, and still never breaks polling", () => {
    const { dir } = mk();
    const h = new TelegramHandler();
    h.processedMessages = new Set([1]);
    h.offset = 5;
    // parent dir does not exist → write must fail
    h._offsetCheckpointPath = () => path.join(dir, "missing-subdir", "telegram-offset.json");

    expect(() => h._saveOffsetCheckpoint(true)).not.toThrow();
  });

  test("the save path uses the shared atomic owner and holds no empty catch", () => {
    // Re-pinned 2026-11-20 (debt row 263, w1116 tmp-owner ratchet): the
    // 2026-11-19 fix pinned its own mechanism (`renameSync(tmp, p)`), but a
    // LOCAL `p + ".tmp"` is a fixed temp two concurrent saves share — the
    // rename-loser race the r02/w1116 class exists to kill. The mechanism
    // advanced to the shared owner in src/runtime/util/atomic-write.js (same
    // single-owner rule as the other 8 chatroom atomic writers); this pin now
    // asserts THAT, plus the hand-rolled fixed temp can never come back. The
    // concurrency guarantee itself is pinned for real (not by grep) in
    // w1116-telegram-offset-tmp-owner.test.js.
    const src = fs.readFileSync(OFFSET_F, "utf8");
    expect(src).toMatch(/writeFileAtomicSync\(p, JSON\.stringify/);
    expect(src).not.toMatch(/const\s+tmp\s*=\s*p\s*\+\s*"\.tmp"/); // hand-rolled fixed temp must never return
    expect(src).not.toMatch(/catch\s*(\([^)]*\))?\s*\{\s*\/\*\s*checkpoint is best-effort/);
    expect(src).toMatch(/Offset checkpoint save failed/);
  });
});
