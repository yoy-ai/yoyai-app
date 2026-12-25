"use strict";
/**
 * w-telegram-backlog-live-owner-1225 — [2026-12-25 ROOT FIX]
 * Boss messaged Brian → no reply. Brian log:
 *   [Telegram] 🛡️ BACKLOG GUARD — skipped 1 old update(s) (handled 0, oldest 16min)
 * The message was LIVE (owner, just sent), but our own Telegram poll had been
 * failing (timeout errors) so delivery was 16 min late → the stale rule
 * (age > 15 min) treated it as downtime backlog and DROPPED it.
 *
 * Fix: stale counts as backlog ONLY when the poll loop itself was also down
 * (lastPollOkSec older than STALE_MAX_AGE_SEC). Healthy polling + old timestamp
 * = delayed live traffic → handle it.
 */
const { planBacklogSweep, STALE_MAX_AGE_SEC } = require("../../chatroom/telegram-backlog-guard");
const NOW = 1_800_000_000;
const msg = (date) => ({ message: { date, chat: { id: 6805174532 }, text: "hi" } });

describe("backlog guard: delayed live message is not dropped", () => {
  it("stale message + healthy poll (last ok 5s ago) → HANDLED", () => {
    const p = planBacklogSweep([{ update_id: 1, ...msg(NOW - 16 * 60) }], { nowSec: NOW, lastPollOkSec: NOW - 5 });
    expect(p.handle.has(1)).toBe(true);
    expect(p.skippedCount).toBe(0);
  });

  it("stale message + poll was down > 15 min → skipped (true backlog)", () => {
    const p = planBacklogSweep([{ update_id: 2, ...msg(NOW - 20 * 60) }], {
      nowSec: NOW,
      lastPollOkSec: NOW - (STALE_MAX_AGE_SEC + 300),
    });
    expect(p.handle.has(2)).toBe(false);
    expect(p.skippedCount).toBe(1);
  });

  it("no lastPollOkSec (legacy callers) → original stale skip unchanged", () => {
    const p = planBacklogSweep([{ update_id: 3, ...msg(NOW - 20 * 60) }], { nowSec: NOW });
    expect(p.handle.has(3)).toBe(false);
  });

  it("fresh message is always handled", () => {
    const p = planBacklogSweep([{ update_id: 4, ...msg(NOW - 10) }], { nowSec: NOW, lastPollOkSec: NOW - 1 });
    expect(p.handle.has(4)).toBe(true);
  });
});
