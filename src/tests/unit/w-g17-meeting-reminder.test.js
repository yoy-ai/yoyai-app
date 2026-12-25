"use strict";
/**
 * G17 (2026-12-24) — Meeting Reminder (proactive pre-meeting warning).
 *
 * Gap this closes:
 *   The proactive engine had only 3 fixed briefing slots (morning / afternoon
 *   / evening). A 2pm meeting got one mention at 7am and nothing after — so a
 *   meeting could arrive with no last-minute warning.
 *
 * Fix:
 *   - src/runtime/routine-agent/meeting-reminder.js — 60s tick, reads today's
 *     calendar (global.calendarIntelligence.getTodaySummary), fires ONCE per
 *     event when the event starts within `minutesBefore` (default 10), through
 *     the existing RoutineAgent._notify(msg, "proactive") bridge.
 *   - wired from RoutineAgent init next to _wireMorningBriefing.
 */
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const MOD_PATH = path.join(REPO, "src/runtime/routine-agent/meeting-reminder.js");
const IDX_PATH = path.join(REPO, "src/runtime/routine-agent/index.js");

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

const mod = require("../../runtime/routine-agent/meeting-reminder.js");

describe("G17 — proactive meeting reminder", () => {
  afterEach(() => {
    try {
      mod._resetMeetingReminderState();
    } catch (_) {}
    delete global.calendarIntelligence;
  });

  test("source is wired from routine-agent index next to morning briefing", () => {
    const idx = fs.readFileSync(IDX_PATH, "utf8");
    expect(idx).toContain("meeting-reminder");
    expect(idx).toContain("initFromAgent(this)");
  });

  test("fires once when the event starts inside the lead window", async () => {
    const now = Date.parse("2026-12-24T02:00:00.000Z");
    const start = new Date(now + 8 * 60000).toISOString(); // 8 min from now
    mockCalendar([{ id: "ev-1", title: "Quote review", start, location: "Sydney office" }]);
    const sent = [];
    mod.initMeetingReminder({ config: {}, notify: (m) => sent.push(m) });

    const fired = await mod.tickMeetingReminder(now);
    expect(fired).toBe(1);
    expect(sent.length).toBe(1);
    expect(sent[0]).toContain("Quote review");
    expect(sent[0]).toContain("Sydney office");
    expect(sent[0]).toMatch(/仲有\s*8\s*分鐘/);
  });

  test("does not fire when the event is outside the lead window", async () => {
    const now = Date.parse("2026-12-24T02:00:00.000Z");
    const start = new Date(now + 45 * 60000).toISOString(); // 45 min away
    mockCalendar([{ id: "ev-2", title: "Far meeting", start }]);
    const sent = [];
    mod.initMeetingReminder({ config: {}, notify: (m) => sent.push(m) });

    expect(await mod.tickMeetingReminder(now)).toBe(0);
    expect(sent.length).toBe(0);
  });

  test("fires only ONCE per event (no repeat on the next tick)", async () => {
    const now = Date.parse("2026-12-24T02:00:00.000Z");
    const start = new Date(now + 9 * 60000).toISOString();
    mockCalendar([{ id: "ev-3", title: "Standup", start }]);
    const sent = [];
    mod.initMeetingReminder({ config: {}, notify: (m) => sent.push(m) });

    expect(await mod.tickMeetingReminder(now)).toBe(1);
    expect(await mod.tickMeetingReminder(now + 30000)).toBe(0);
    expect(sent.length).toBe(1);
  });

  test("enabled:false turns the reminder off", async () => {
    const now = Date.parse("2026-12-24T02:00:00.000Z");
    const start = new Date(now + 5 * 60000).toISOString();
    mockCalendar([{ id: "ev-4", title: "Blocked", start }]);
    const sent = [];
    mod.initMeetingReminder({
      config: { proactive: { meetingReminder: { enabled: false } } },
      notify: (m) => sent.push(m),
    });

    expect(await mod.tickMeetingReminder(now)).toBe(0);
    expect(sent.length).toBe(0);
  });

  test("minutesBefore config is honoured (and default is 10)", async () => {
    const now = Date.parse("2026-12-24T02:00:00.000Z");
    const start = new Date(now + 25 * 60000).toISOString(); // 25 min away
    mockCalendar([{ id: "ev-5", title: "Long lead", start }]);
    const sent = [];
    mod.initMeetingReminder({
      config: { proactive: { meetingReminder: { minutesBefore: 30 } } },
      notify: (m) => sent.push(m),
    });
    expect(await mod.tickMeetingReminder(now)).toBe(1);
    expect(sent.length).toBe(1);

    mod._resetMeetingReminderState();
    mockCalendar([{ id: "ev-6", title: "Default lead", start }]);
    const sent2 = [];
    mod.initMeetingReminder({ config: {}, notify: (m) => sent2.push(m) });
    expect(await mod.tickMeetingReminder(now)).toBe(0); // 25 > default 10
    expect(sent2.length).toBe(0);
  });

  test("no calendar / not connected → silent 0, never throws", async () => {
    const sent = [];
    mod.initMeetingReminder({ config: {}, notify: (m) => sent.push(m) });
    delete global.calendarIntelligence;
    expect(await mod.tickMeetingReminder(Date.now())).toBe(0);
    expect(sent.length).toBe(0);
  });

  test("past events never fire", async () => {
    const now = Date.parse("2026-12-24T02:00:00.000Z");
    const start = new Date(now - 5 * 60000).toISOString();
    mockCalendar([{ id: "ev-7", title: "Already over", start }]);
    const sent = [];
    mod.initMeetingReminder({ config: {}, notify: (m) => sent.push(m) });
    expect(await mod.tickMeetingReminder(now)).toBe(0);
    expect(sent.length).toBe(0);
  });
});
