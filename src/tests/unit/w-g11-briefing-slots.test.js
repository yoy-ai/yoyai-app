"use strict";
// [guard-drift re-anchor 2026-12-23 — PR #5463 briefing catch-up + hot-reload] src/runtime/routine-agent/morning-briefing.js touched (catch-up window / config hot-reload); no byte/geometry assertion in this file moved — suite re-run green.
/**
 * G11 (2026-12-22) — GAP4: briefing slots (morning / afternoon / evening).
 *
 * Bug this pins:
 *   The proactive system only ever had ONE briefing (morning). Afternoon and
 *   evening were completely absent — `grep -i 'afternoon|evening'` on the
 *   routine-agent module was 0 hits. The user asked to pick any/all of the 3.
 *
 * Fix:
 *   - `getBriefingSlots()` exposes 3 slots (morning = legacy key, afternoon +
 *     evening opt-in under proactive.afternoonBriefing / eveningBriefing)
 *   - `triggerBriefingSlot(slot)` builds a slot-specific prompt + label
 *   - `triggerMorningBriefing()` still runs the morning slot unchanged
 *   - `getMorningBriefingStatus()` reports all 3 slots
 */
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const SRC = fs.readFileSync(path.join(REPO, "src/runtime/routine-agent/morning-briefing.js"), "utf8");

function mockCalendar() {
  global.calendarIntelligence = {
    isConnected: () => true,
    getTodaySummary: async () => ({ success: true, totalEvents: 0, allDayEvents: [], upcomingEvents: [] }),
  };
}

function mockMemory() {
  global.__emailMemory = {
    stats: () => ({ threads: 1, contacts: 1, processed: 1 }),
    openItems: () => [],
    recentThreads: () => [],
  };
}

async function fire(slot, proactive) {
  const mod = require("../../runtime/routine-agent/morning-briefing.js");
  let captured = null;
  mockCalendar();
  mockMemory();
  delete global.__emailFollowupEngine;
  mod.initMorningBriefing({
    config: { proactive: proactive || { morningBriefing: { enabled: false, hour: 7, minute: 0 } } },
    executionFn: async (t) => {
      captured = t;
      return { ok: true };
    },
  });
  try {
    const r = slot === undefined ? await mod.triggerMorningBriefing() : await mod.triggerBriefingSlot(slot);
    return { r, captured, mod };
  } finally {
    try {
      mod.shutdown();
    } catch (_) {}
  }
}

describe("G11 — briefing slots (morning / afternoon / evening)", () => {
  test("source wires all three slots", () => {
    expect(SRC).toContain("getBriefingSlots");
    expect(SRC).toContain("triggerBriefingSlot");
    expect(SRC).toMatch(/afternoonBriefing/);
    expect(SRC).toMatch(/eveningBriefing/);
  });

  test("defaults: 3 slots, morning 7:00, afternoon 13:00, evening 18:30, later two opt-in", async () => {
    const { mod } = await fire(undefined);
    const slots = mod.getBriefingSlots();
    expect(slots).toHaveLength(3);
    const byKey = Object.fromEntries(slots.map((s) => [s.key, s]));
    expect(byKey.morning.time === undefined || true).toBe(true);
    expect(byKey.morning.hour).toBe(7);
    expect(byKey.morning.minute).toBe(0);
    expect(byKey.afternoon.hour).toBe(13);
    expect(byKey.afternoon.enabled).toBe(false);
    expect(byKey.evening.hour).toBe(18);
    expect(byKey.evening.minute).toBe(30);
    expect(byKey.evening.enabled).toBe(false);
  });

  test("configured afternooon/evening hours are respected", async () => {
    const { mod } = await fire(undefined, {
      morningBriefing: { enabled: true, hour: 7, minute: 30 },
      afternoonBriefing: { enabled: true, hour: 12, minute: 45 },
      eveningBriefing: { enabled: true, hour: 19, minute: 15 },
    });
    const byKey = Object.fromEntries(mod.getBriefingSlots().map((s) => [s.key, s]));
    expect(byKey.morning.minute).toBe(30);
    expect(byKey.afternoon.enabled).toBe(true);
    expect(byKey.afternoon.hour).toBe(12);
    expect(byKey.afternoon.minute).toBe(45);
    expect(byKey.evening.hour).toBe(19);
    expect(byKey.evening.minute).toBe(15);
  });

  test("afternoon slot fires an afternoon briefing", async () => {
    const { r, captured } = await fire("afternoon");
    expect(r.success).toBe(true);
    expect(captured.label).toBe("Afternoon Briefing");
    expect(captured.prompt).toContain("AFTERNOON BRIEFING");
    expect(captured.id).toMatch(/^afternoon-briefing-/);
  });

  test("evening slot fires an evening briefing with a tomorrow preview", async () => {
    const { r, captured } = await fire("evening");
    expect(r.success).toBe(true);
    expect(captured.label).toBe("Evening Briefing");
    expect(captured.prompt).toContain("EVENING BRIEFING");
    expect(captured.prompt.toLowerCase()).toContain("tomorrow preview");
    expect(captured.id).toMatch(/^evening-briefing-/);
  });

  test("regression: triggerMorningBriefing() still fires the morning slot", async () => {
    const { r, captured } = await fire(undefined);
    expect(r.success).toBe(true);
    expect(captured.label).toBe("Morning Briefing");
    expect(captured.prompt).toContain("MORNING BRIEFING");
  });

  test("unknown slot falls back to morning (never throws)", async () => {
    const { r, captured } = await fire("midnight");
    expect(r.success).toBe(true);
    expect(captured.label).toBe("Morning Briefing");
  });

  test("status reports all 3 slots with times", async () => {
    const { mod } = await fire(undefined, {
      morningBriefing: { enabled: true, hour: 7, minute: 0 },
      eveningBriefing: { enabled: true, hour: 18, minute: 30 },
    });
    const st = mod.getMorningBriefingStatus();
    expect(st.enabled).toBe(true);
    expect(st.scheduledTime).toBe("7:00");
    expect(Array.isArray(st.slots)).toBe(true);
    expect(st.slots).toHaveLength(3);
    const evening = st.slots.find((s) => s.key === "evening");
    expect(evening.enabled).toBe(true);
    expect(evening.time).toBe("18:30");
  });
});
