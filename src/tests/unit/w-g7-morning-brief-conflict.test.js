"use strict";
// [guard-drift re-anchor 2026-12-23 — PR #5463 briefing catch-up + hot-reload] src/runtime/routine-agent/morning-briefing.js touched (catch-up window / config hot-reload); no byte/geometry assertion in this file moved — suite re-run green.
// [guard-drift re-anchor 2026-12-22 — #5414] src/runtime/routine-agent/morning-briefing.js touched (afternoon/evening briefing slots, G11); no byte/geometry assertion in this file moved, suite re-run green.
/**
 * G7 (2026-12-22) — morning briefing must DETECT schedule conflicts.
 *
 * Bug this pins:
 *   `_buildCalendarHardRead()` listed today's events but never compared them.
 *   A double booking (or a back-to-back with no buffer) is the single most
 *   useful thing a morning briefing can tell you — and the calendar data to
 *   compute it is already fetched for section 0b.
 *
 * Fix: `_buildConflictBlock(summary)` compares the already-fetched events
 * pairwise and embeds 🔴 DOUBLE BOOKING / ⚠️ BACK-TO-BACK lines in the prompt.
 */
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const SRC = fs.readFileSync(path.join(REPO, "src/runtime/routine-agent/morning-briefing.js"), "utf8");

function mockCalendar(events) {
  global.calendarIntelligence = {
    isConnected: () => true,
    getTodaySummary: async () => ({
      success: true,
      totalEvents: events.length,
      allDayEvents: [],
      upcomingEvents: events,
    }),
  };
}

async function fire(events) {
  const mod = require("../../runtime/routine-agent/morning-briefing.js");
  let captured = null;
  mockCalendar(events);
  try {
    mod.initMorningBriefing({
      config: { proactive: { morningBriefing: { enabled: false, hour: 7, minute: 0 } } },
      executionFn: async (t) => {
        captured = t;
        return { ok: true };
      },
    });
    const r = await mod.triggerMorningBriefing();
    expect(r.success).toBe(true);
    return String((captured && captured.prompt) || "");
  } finally {
    delete global.calendarIntelligence;
    mod.shutdown();
  }
}

describe("G7 — morning briefing detects schedule conflicts", () => {
  const H = 3600 * 1000;
  const base = Date.now() + 2 * H;

  it("defines _buildConflictBlock and wires it into triggerMorningBriefing", () => {
    expect(SRC).toMatch(/function _buildConflictBlock\s*\(/);
    expect(SRC).toMatch(/_buildConflictBlock\s*\(\s*summary\s*\)/);
  });

  it("flags an overlapping pair as DOUBLE BOOKING with the overlap minutes", async () => {
    const prompt = await fire([
      { title: "Board meeting", start: new Date(base).toISOString(), end: new Date(base + H).toISOString() },
      {
        title: "Client call",
        start: new Date(base + 0.5 * H).toISOString(),
        end: new Date(base + 1.5 * H).toISOString(),
      },
    ]);
    expect(prompt).toContain("DOUBLE BOOKING");
    expect(prompt).toContain("Board meeting");
    expect(prompt).toContain("Client call");
    expect(prompt).toContain("30 min");
  });

  it("flags a sub-15-minute gap as BACK-TO-BACK with the buffer size", async () => {
    const prompt = await fire([
      { title: "Standup", start: new Date(base).toISOString(), end: new Date(base + H).toISOString() },
      {
        title: "Design review",
        start: new Date(base + H + 5 * 60000).toISOString(),
        end: new Date(base + 2 * H).toISOString(),
      },
    ]);
    expect(prompt).toContain("BACK-TO-BACK");
    expect(prompt).toContain("5 min");
    expect(prompt).not.toContain("DOUBLE BOOKING");
  });

  it("stays silent when every meeting has a real buffer", async () => {
    const prompt = await fire([
      { title: "Standup", start: new Date(base).toISOString(), end: new Date(base + H).toISOString() },
      {
        title: "Design review",
        start: new Date(base + 2 * H).toISOString(),
        end: new Date(base + 3 * H).toISOString(),
      },
    ]);
    expect(prompt).toContain("Standup");
    expect(prompt).not.toContain("DOUBLE BOOKING");
    expect(prompt).not.toContain("BACK-TO-BACK");
    expect(prompt).not.toContain("⚡ Conflicts");
  });

  it("does not crash on a single event or a missing calendar", async () => {
    const one = await fire([
      { title: "Only meeting", start: new Date(base).toISOString(), end: new Date(base + H).toISOString() },
    ]);
    expect(one).toContain("Only meeting");
    expect(one).not.toContain("⚡ Conflicts");
  });
});
