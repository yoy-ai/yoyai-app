"use strict";
/**
 * G12 (2026-12-23) — morning briefing silently missed at 07:00.
 *
 * Bug this pins (all three verified in the running instance):
 *   1. The 60s timer was only created when the config was enabled at app boot.
 *      system/config.json had no watcher → flipping enabled:true on disk never
 *      reached the running process → NO timer existed at all.
 *   2. The tick compared EXACT minute equality (hour === s.hour && minute === s.minute)
 *      → one missed tick (sleep / event-loop stall) lost the whole slot for the day.
 *   3. _lastSlotTime[slot] was set BEFORE the try block → a FAILED attempt
 *      still marked the slot as fired and blocked the retry for 6 hours.
 *
 * Fix:
 *   - 60s tick always runs; config.json is re-read when its mtime changes
 *   - slot is DUE from its scheduled time up to BRIEFING_CATCHUP_MS (3h)
 *   - at most one fire per local calendar day (_lastFiredDay)
 *   - the fired marker is only set on SUCCESS
 */
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const SRC = fs.readFileSync(path.join(REPO, "src/runtime/routine-agent/morning-briefing.js"), "utf8");

const TZ = "Australia/Sydney";
// 2026-12-23 is AEDT (UTC+11)
const at = (hhmm) => new Date("2026-12-23T" + hhmm + ":00+11:00").getTime();

const slot = (over) => Object.assign({ key: "morning", enabled: true, hour: 7, minute: 0 }, over || {});

function mockGlobals() {
  global.calendarIntelligence = {
    isConnected: () => true,
    getTodaySummary: async () => ({ success: true, totalEvents: 0, allDayEvents: [], upcomingEvents: [] }),
  };
  global.__emailMemory = {
    stats: () => ({ threads: 1, contacts: 1, processed: 1 }),
    openItems: () => [],
    recentThreads: () => [],
  };
  delete global.__emailFollowupEngine;
}

describe("G12 — briefing catch-up window", () => {
  test("not due before the scheduled time", () => {
    const mod = require("../../runtime/routine-agent/morning-briefing.js");
    expect(mod.isSlotDue(slot(), at("06:59"), TZ, null)).toBe(false);
  });

  test("due exactly at the scheduled time", () => {
    const mod = require("../../runtime/routine-agent/morning-briefing.js");
    expect(mod.isSlotDue(slot(), at("07:00"), TZ, null)).toBe(true);
  });

  test("still due after the minute passed (catch-up)", () => {
    const mod = require("../../runtime/routine-agent/morning-briefing.js");
    expect(mod.isSlotDue(slot(), at("07:01"), TZ, null)).toBe(true);
    expect(mod.isSlotDue(slot(), at("09:59"), TZ, null)).toBe(true);
  });

  test("outside the 3h catch-up window → not due", () => {
    const mod = require("../../runtime/routine-agent/morning-briefing.js");
    expect(mod.isSlotDue(slot(), at("10:30"), TZ, null)).toBe(false);
  });

  test("already fired today → not due again", () => {
    const mod = require("../../runtime/routine-agent/morning-briefing.js");
    expect(mod.isSlotDue(slot(), at("08:00"), TZ, "2026-12-23")).toBe(false);
    // a previous day's fire does not block today
    expect(mod.isSlotDue(slot(), at("08:00"), TZ, "2026-12-22")).toBe(true);
  });

  test("disabled slot is never due", () => {
    const mod = require("../../runtime/routine-agent/morning-briefing.js");
    expect(mod.isSlotDue(slot({ enabled: false }), at("07:00"), TZ, null)).toBe(false);
  });

  test("afternoon/evening slots use their own hour", () => {
    const mod = require("../../runtime/routine-agent/morning-briefing.js");
    const evening = slot({ key: "evening", hour: 18, minute: 30 });
    expect(mod.isSlotDue(evening, at("18:30"), TZ, null)).toBe(true);
    expect(mod.isSlotDue(evening, at("07:00"), TZ, null)).toBe(false);
  });
});

describe("G12 — fired marker only on success", () => {
  test("successful briefing records the local day", async () => {
    mockGlobals();
    const mod = require("../../runtime/routine-agent/morning-briefing.js");
    mod._resetBriefingState();
    mod.initMorningBriefing({
      config: { proactive: { morningBriefing: { enabled: true, hour: 7, minute: 0 } } },
      executionFn: async () => ({ ok: true }),
    });
    try {
      const r = await mod.triggerBriefingSlot("morning");
      expect(r.success).toBe(true);
      expect(mod._getLastFiredDay().morning).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    } finally {
      mod.shutdown();
    }
  });

  test("failed briefing does NOT mark the slot as fired", async () => {
    mockGlobals();
    const mod = require("../../runtime/routine-agent/morning-briefing.js");
    mod._resetBriefingState();
    mod.initMorningBriefing({
      config: { proactive: { morningBriefing: { enabled: true, hour: 7, minute: 0 } } },
      executionFn: async () => {
        throw new Error("boom");
      },
    });
    try {
      const r = await mod.triggerBriefingSlot("morning");
      expect(r.success).toBe(false);
      expect(mod._getLastFiredDay().morning).toBeUndefined();
    } finally {
      mod.shutdown();
    }
  });
});

describe("G12 — source sentinels", () => {
  test("exact-minute matching is gone", () => {
    expect(SRC).not.toContain("hour === s.hour && minute === s.minute");
  });

  test("catch-up window + hot reload + per-day marker are wired", () => {
    expect(SRC).toContain("BRIEFING_CATCHUP_MS");
    expect(SRC).toContain("isSlotDue");
    expect(SRC).toContain("_hotReloadConfig");
    expect(SRC).toContain("_lastFiredDay");
    expect(SRC).toContain('getPath("config")');
  });

  test("timer is scheduled even with no slot enabled (so hot reload can pick up changes)", () => {
    const idx = SRC.indexOf("function _scheduleNextBriefing()");
    const body = SRC.slice(idx, idx + 900);
    expect(body).toContain("setInterval(_tickBriefingSlots, 60000)");
    expect(body).not.toContain("Disabled — skipping schedule");
  });

  test("the fired marker is not set before the attempt", () => {
    const fnStart = SRC.indexOf("async function triggerBriefingSlot");
    const fn = SRC.slice(fnStart, fnStart + 2600);
    const marker = fn.indexOf("_lastSlotTime[slot] = startedAt");
    const attempt = fn.indexOf("await _executionFn(");
    expect(marker).toBeGreaterThan(-1);
    expect(attempt).toBeGreaterThan(-1);
    expect(marker).toBeGreaterThan(attempt);
  });
});
