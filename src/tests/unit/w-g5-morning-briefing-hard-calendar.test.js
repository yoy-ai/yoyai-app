"use strict";
// [guard-drift re-anchor 2026-12-23 — PR #5463 briefing catch-up + hot-reload] src/runtime/routine-agent/morning-briefing.js touched (catch-up window / config hot-reload); no byte/geometry assertion in this file moved — suite re-run green.
// [guard-drift re-anchor 2026-12-22 — #5414] src/runtime/routine-agent/morning-briefing.js touched (afternoon/evening briefing slots, G11); no byte/geometry assertion in this file moved, suite re-run green.
/**
 * G5 (2026-12-21) — Morning briefing's calendar section MUST be a hard read.
 *
 * Bug this pins:
 *   `_buildBriefingPrompt()` only *hinted* the LLM:
 *     "0b. 📅 Calendar — Use calendar_today tool if available..."
 *   If that turn didn't call the tool, the morning briefing had NO calendar
 *   section at all — even when a calendar was connected and readable.
 *
 * Fix: `_buildCalendarHardRead()` calls calendarIntelligence.getTodaySummary()
 * at briefing time and embeds the real events into the prompt.
 */
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const SRC = fs.readFileSync(path.join(REPO, "src/runtime/routine-agent/morning-briefing.js"), "utf8");

describe("G5 — morning briefing calendar is hard-read", () => {
  it("defines _buildCalendarHardRead and reads getTodaySummary()", () => {
    expect(SRC).toMatch(/async function _buildCalendarHardRead\s*\(/);
    expect(SRC).toMatch(/ci\.getTodaySummary\s*\(/);
  });

  it("awaits the hard read inside triggerMorningBriefing and passes it to the prompt", () => {
    expect(SRC).toMatch(/await _buildCalendarHardRead\s*\(/);
    expect(SRC).toMatch(/_buildBriefingPrompt\s*\(\s*calendarBlock\s*[,)]/);
  });

  it("embeds real events into the fired prompt (deterministic, no tool call needed)", async () => {
    const mod = require("../../runtime/routine-agent/morning-briefing.js");

    let captured = null;
    global.calendarIntelligence = {
      isConnected: () => true,
      getTodaySummary: async () => ({
        success: true,
        totalEvents: 2,
        allDayEvents: ["Company offsite"],
        upcomingEvents: [
          {
            title: "Board meeting",
            start: new Date(Date.now() + 3600 * 1000).toISOString(),
            end: new Date(Date.now() + 7200 * 1000).toISOString(),
            location: "Level 5",
            attendees: 3,
          },
        ],
      }),
    };

    try {
      mod.initMorningBriefing({
        // enabled:false so no timer is armed
        config: { proactive: { morningBriefing: { enabled: false, hour: 7, minute: 0 } } },
        executionFn: async (t) => {
          captured = t;
          return { ok: true };
        },
      });

      const r = await mod.triggerMorningBriefing();
      expect(r.success).toBe(true);
      expect(captured).toBeTruthy();
      const prompt = String(captured.prompt || "");
      expect(prompt).toContain("Board meeting");
      expect(prompt).toContain("Company offsite");
      expect(prompt).toContain("hard data read at briefing time");
    } finally {
      delete global.calendarIntelligence;
      mod.shutdown();
    }
  });

  it("falls back to the tool hint when no calendar is connected", async () => {
    const mod = require("../../runtime/routine-agent/morning-briefing.js");

    let captured = null;
    global.calendarIntelligence = {
      isConnected: () => false,
      getTodaySummary: async () => ({ success: false, error: "not connected" }),
    };

    try {
      mod.initMorningBriefing({
        config: { proactive: { morningBriefing: { enabled: false, hour: 7, minute: 0 } } },
        executionFn: async (t) => {
          captured = t;
          return { ok: true };
        },
      });

      await mod.triggerMorningBriefing();
      const prompt = String(captured && captured.prompt);
      expect(prompt).toContain("Use calendar_today tool if available");
      expect(prompt).not.toContain("hard data read at briefing time");
    } finally {
      delete global.calendarIntelligence;
      mod.shutdown();
    }
  });
});
