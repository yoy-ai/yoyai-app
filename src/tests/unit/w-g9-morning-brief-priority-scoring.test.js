"use strict";
// [guard-drift re-anchor 2026-12-23 — PR #5463 briefing catch-up + hot-reload] src/runtime/routine-agent/morning-briefing.js touched (catch-up window / config hot-reload); no byte/geometry assertion in this file moved — suite re-run green.
// [guard-drift re-anchor 2026-12-22 — #5414] src/runtime/routine-agent/morning-briefing.js touched (afternoon/evening briefing slots, G11); no byte/geometry assertion in this file moved, suite re-run green.
/**
 * G9 (2026-12-22) — the briefing's "still waiting on you" list must be RANKED
 * by importance, not just recency.
 *
 * Bug this pins:
 *   `_buildEmailHardRead()` listed open items newest-first. A VIP who asked
 *   3 days ago ranked BELOW a stranger who emailed an hour ago, and a person
 *   you are meeting TODAY ranked no higher than anyone else — even though the
 *   config already carries vipSenders / watchList and today's attendees are
 *   already fetched for the calendar section.
 *
 * Fix: `_scoreOpenItem(it, ctx)` scores each open item
 *   (today's meeting attendee +40 · VIP +30 · watch list +15 · promise +8 ·
 *    age +2/day capped at 14) and `_buildEmailHardRead(summary)` sorts by it.
 *   Top items get a 🔥 / ⚠️ marker.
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
    stats: () => ({ threads: 5, contacts: 3, processed: 50 }),
    openItems: () => openItems,
    recentThreads: () => [],
  };
}

async function fire(events, cfgExtra) {
  const mod = require("../../runtime/routine-agent/morning-briefing.js");
  let captured = null;
  mockCalendar(events);
  try {
    mod.initMorningBriefing({
      config: Object.assign({ proactive: { morningBriefing: { enabled: false, hour: 7, minute: 0 } } }, cfgExtra || {}),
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

describe("G9 — morning briefing scores email priority", () => {
  const H = 3600 * 1000;

  it("defines the scoring helpers and threads summary into _buildEmailHardRead", () => {
    expect(SRC).toMatch(/function _scoreOpenItem\s*\(/);
    expect(SRC).toMatch(/function _buildPriorityContext\s*\(/);
    expect(SRC).toMatch(/function _priorityMarker\s*\(/);
    expect(SRC).toMatch(/async function _buildEmailHardRead\s*\(\s*summary\s*\)/);
    expect(SRC).toMatch(/await _buildEmailHardRead\s*\(\s*summary\s*\)/);
  });

  it("ranks a VIP sender above a newer stranger email", async () => {
    mockMemory([
      {
        kind: "ask",
        address: "stranger@example.com",
        text: "Newest stranger ask",
        at: new Date(Date.now() - 1 * H).toISOString(),
        ageDays: 0,
      },
      {
        kind: "ask",
        address: "vip@example.com",
        text: "VIP ask from three days ago",
        at: new Date(Date.now() - 72 * H).toISOString(),
        ageDays: 3,
      },
    ]);
    const prompt = await fire([], { emailDigest: { vipSenders: ["vip@example.com"] } });
    const vipIdx = prompt.indexOf("vip@example.com");
    const strIdx = prompt.indexOf("stranger@example.com");
    expect(vipIdx).toBeGreaterThan(-1);
    expect(strIdx).toBeGreaterThan(-1);
    expect(vipIdx).toBeLessThan(strIdx);
  });

  it("puts a person you are meeting TODAY first, with a 🔥 marker", async () => {
    const ev = {
      title: "Susan online banking",
      start: new Date(Date.now() + 2 * H).toISOString(),
      end: new Date(Date.now() + 3 * H).toISOString(),
      attendees: [{ email: "susan@example.com", name: "Susan", status: "accepted" }],
    };
    mockMemory([
      {
        kind: "ask",
        address: "someone@example.com",
        text: "Unrelated ask",
        at: new Date(Date.now() - 1 * H).toISOString(),
        ageDays: 0,
      },
      {
        kind: "ask",
        address: "susan@example.com",
        text: "Can you send me the online banking form?",
        at: new Date(Date.now() - 24 * H).toISOString(),
        ageDays: 1,
      },
    ]);
    const prompt = await fire([ev]);
    const susanIdx = prompt.indexOf("susan@example.com");
    const otherIdx = prompt.indexOf("someone@example.com");
    expect(susanIdx).toBeGreaterThan(-1);
    expect(susanIdx).toBeLessThan(otherIdx);
    expect(prompt).toMatch(/🔥/);
  });

  it("ranks an older unanswered ask above a fresher one from an ordinary sender", async () => {
    mockMemory([
      {
        kind: "ask",
        address: "fresh@example.com",
        text: "Fresh ask",
        at: new Date(Date.now() - 1 * H).toISOString(),
        ageDays: 0,
      },
      {
        kind: "ask",
        address: "old@example.com",
        text: "Old ask",
        at: new Date(Date.now() - 120 * H).toISOString(),
        ageDays: 5,
      },
    ]);
    const prompt = await fire([]);
    const oldIdx = prompt.indexOf("old@example.com");
    const freshIdx = prompt.indexOf("fresh@example.com");
    expect(oldIdx).toBeGreaterThan(-1);
    expect(freshIdx).toBeGreaterThan(-1);
    expect(oldIdx).toBeLessThan(freshIdx);
  });
});
