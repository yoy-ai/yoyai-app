"use strict";
/**
 * Guard — calendar-intelligence MUST be exposed on global at boot.
 *
 * Bug this pins (fixed in 9d246852b / #5297):
 *   `global.calendarIntelligence` was never assigned at boot, so
 *     - the USER SETUP prompt block's Calendar line never rendered, and
 *     - all 8 calendar agent tools answered "Calendar Intelligence not available",
 *   even when the user had calendars connected.
 *
 * Two checks:
 *   1. whenready-init-core.js assigns global.calendarIntelligence from the module.
 *   2. the module exports every function the tools + setup block actually call.
 *
 * Re-anchored 2026-12-21 (PR #5324): this guard reads whenready-init-core.js
 * bytes, so the same change that dropped the edition skill-slot cap
 * (`ctx.HQ_CONFIG ? 0 : 3` → `0`) updates this pin in lock-step.
 */
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const INIT_SRC = fs.readFileSync(path.join(REPO, "src/main/whenready-init-core.js"), "utf8");
const CI = require("../../calendar/calendar-intelligence.js");

describe("calendar-global boot wiring (#5297)", () => {
  it("assigns global.calendarIntelligence at boot", () => {
    expect(INIT_SRC).toMatch(
      /global\.calendarIntelligence\s*=\s*require\(\s*["']\.\.\/calendar\/calendar-intelligence["']\s*\)/
    );
  });

  it("exports every function the calendar tools + setup block call", () => {
    const REQUIRED = [
      "initCalendarIntelligence",
      "updateConfig",
      "getUpcomingEvents",
      "getTodaySchedule",
      "getMeetingPrep",
      "findFreeSlots",
      "checkConflicts",
      "createEvent",
      "isConnected",
      "getStatus",
    ];
    for (const fn of REQUIRED) {
      expect(typeof CI[fn], `calendar-intelligence.${fn} must be a function`).toBe("function");
    }
  });

  it("skill slots are unlimited for every edition (no 3-slot cap)", () => {
    // [2026-12-21 PR #5324] The public build used to cap Skill slots at 3
    // (`ctx.HQ_CONFIG ? 0 : 3`) while the connector tab had no cap at all.
    // The real budget guard is maxContextChars enforced in
    // PluginSlotManager.toggleSkill — the slot count cap is gone for all editions.
    expect(INIT_SRC).not.toMatch(/_skillMaxSlots\s*=\s*ctx\.HQ_CONFIG\s*\?\s*0\s*:\s*3/);
    expect(INIT_SRC).toMatch(/const _skillMaxSlots\s*=\s*0\b/);
  });
});
