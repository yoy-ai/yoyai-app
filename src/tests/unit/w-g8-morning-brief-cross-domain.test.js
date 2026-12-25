"use strict";
// [guard-drift re-anchor 2026-12-23 — PR #5463 briefing catch-up + hot-reload] src/runtime/routine-agent/morning-briefing.js touched (catch-up window / config hot-reload); no byte/geometry assertion in this file moved — suite re-run green.
// [guard-drift re-anchor 2026-12-22 — #5414] src/runtime/routine-agent/morning-briefing.js touched (afternoon/evening briefing slots, G11); no byte/geometry assertion in this file moved, suite re-run green.
/**
 * G8 (2026-12-22) — morning briefing must CROSS-REFERENCE email x calendar.
 *
 * Bug this pins:
 *   `_buildCalendarHardRead()` listed today's meetings and `_buildEmailHardRead()`
 *   listed the inbox, but nothing connected them. If the person you meet at
 *   13:30 asked you something yesterday that is still unanswered, the briefing
 *   never said so.
 *
 * Fix: `_buildCrossDomainBlock(summary)` matches today's meeting attendees
 * against email-memory open items and embeds a "BEFORE <meeting>" prep line.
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

function mockMemory(openItems) {
  global.__emailMemory = {
    stats: () => ({ threads: 10, contacts: 5, processed: 100 }),
    openItems: () => openItems,
    recentThreads: () => [],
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
    delete global.__emailMemory;
    mod.shutdown();
  }
}

describe("G8 — morning briefing cross-references email x calendar", () => {
  const H = 3600 * 1000;

  it("defines _buildCrossDomainBlock and wires it into triggerMorningBriefing", () => {
    expect(SRC).toMatch(/function _buildCrossDomainBlock\s*\(/);
    expect(SRC).toMatch(/_buildCrossDomainBlock\s*\(\s*summary\s*\)/);
  });

  it("flags an unanswered email from today's meeting attendee", async () => {
    const ev = {
      title: "Susan online banking",
      start: new Date(Date.now() + 2 * H).toISOString(),
      end: new Date(Date.now() + 3 * H).toISOString(),
      attendees: [{ email: "susan@example.com", name: "Susan", status: "accepted" }],
    };
    mockMemory([
      {
        kind: "ask",
        address: "susan@example.com",
        text: "Can you send me the online banking form?",
        at: new Date(Date.now() - 24 * H).toISOString(),
        ageDays: 1,
      },
    ]);
    const prompt = await fire([ev]);
    expect(prompt).toMatch(/Email × Calendar/);
    expect(prompt).toContain("BEFORE");
    expect(prompt).toContain("susan@example.com");
    expect(prompt).toMatch(/suggested:/);
  });

  it("stays silent when no attendee has an open item", async () => {
    const ev = {
      title: "Internal standup",
      start: new Date(Date.now() + 2 * H).toISOString(),
      end: new Date(Date.now() + 3 * H).toISOString(),
      attendees: [{ email: "nobody@example.com", name: "Nobody", status: "accepted" }],
    };
    mockMemory([
      {
        kind: "ask",
        address: "someone-else@example.com",
        text: "Unrelated ask",
        at: new Date().toISOString(),
        ageDays: 0,
      },
    ]);
    const prompt = await fire([ev]);
    expect(prompt).not.toMatch(/Email × Calendar/);
  });

  it("does not throw when email memory is absent", async () => {
    const ev = {
      title: "Solo",
      start: new Date(Date.now() + 2 * H).toISOString(),
      end: new Date(Date.now() + 3 * H).toISOString(),
      attendees: [{ email: "susan@example.com", name: "Susan", status: "accepted" }],
    };
    const prompt = await fire([ev]);
    expect(typeof prompt).toBe("string");
  });
});
