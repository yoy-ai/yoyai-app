"use strict";
// [guard-drift re-anchor 2026-12-23 — PR #5463 briefing catch-up + hot-reload] src/runtime/routine-agent/morning-briefing.js touched (catch-up window / config hot-reload); no byte/geometry assertion in this file moved — suite re-run green.
/**
 * G10 (2026-12-22) — P2 step 4: "sent but no reply" follow-up reminders must
 * reach the morning briefing.
 *
 * Bug this pins:
 *   The follow-up engine (Wave 3) tracks sent mail that never got a reply and
 *   digest-engine renders it — but the MORNING BRIEFING never called it, so the
 *   reminder the user actually reads at 7am silently omitted it.
 *
 * Fix: `_buildFollowupBlock()` reads global.__emailFollowupEngine.scanFollowups()
 *   and triggerMorningBriefing() appends it to the email section. Absent engine
 *   or empty result → no block, briefing still succeeds.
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

function mockMemory() {
  global.__emailMemory = {
    stats: () => ({ threads: 5, contacts: 3, processed: 50 }),
    openItems: () => [],
    recentThreads: () => [],
  };
}

async function fire(followups) {
  const mod = require("../../runtime/routine-agent/morning-briefing.js");
  let captured = null;
  mockCalendar([]);
  mockMemory();
  if (followups) {
    global.__emailFollowupEngine = {
      scanFollowups: () => ({ success: true, followups, total: followups.length }),
    };
  } else {
    delete global.__emailFollowupEngine;
  }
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
    delete global.__emailFollowupEngine;
    mod.shutdown();
  }
}

describe("G10 — morning briefing surfaces follow-up reminders (P2 step 4)", () => {
  it("defines _buildFollowupBlock and calls it from triggerMorningBriefing", () => {
    expect(SRC).toMatch(/function _buildFollowupBlock\s*\(/);
    expect(SRC).toMatch(/const followupBlock = _buildFollowupBlock\s*\(/);
    expect(SRC).toMatch(/__emailFollowupEngine/);
  });

  it("renders the recipient + subject + age when the engine reports an unanswered send", async () => {
    const prompt = await fire([
      {
        id: "f1",
        to: ["susan@example.com"],
        subject: "Online banking form",
        ageDays: 4,
      },
    ]);
    expect(prompt).toMatch(/Follow-up needed/);
    expect(prompt).toContain("susan@example.com");
    expect(prompt).toContain("Online banking form");
    expect(prompt).toMatch(/4d ago/);
  });

  it("adds no follow-up block when the engine returns nothing", async () => {
    const prompt = await fire([]);
    expect(prompt).not.toMatch(/Follow-up needed/);
  });

  it("still fires the briefing when the followup engine is absent", async () => {
    const prompt = await fire(null);
    expect(prompt).not.toMatch(/Follow-up needed/);
    expect(prompt.length).toBeGreaterThan(0);
  });
});
