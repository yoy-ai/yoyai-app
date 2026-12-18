/**
 * calendar-intelligence.test.js
 * Unit tests for CalendarIntelligence module
 *
 * These tests pin the observable contract that tool-executor.js and
 * ipc/email-handlers.js depend on:
 *   - positional arguments (findFreeSlots(date, duration, workHours),
 *     checkConflicts(startTime, endTime)) — NOT a single args object
 *   - { success, error } envelopes with the exact "No calendar connected" error
 *   - lifecycle: provider/token/client state is fully reset by both
 *     initCalendarIntelligence() and updateConfig()
 *
 * Covers:
 *   initCalendarIntelligence, updateConfig, getStatus,
 *   isConnected, getTodaySchedule, getTodaySummary (alias),
 *   findFreeSlots, findAvailableSlots,
 *   getMeetingPrep, generateMeetingPrep (alias),
 *   checkConflicts, createEvent, deleteEvent, updateEvent
 *
 * Run: npm test
 */

const { describe, it, expect, beforeEach, afterEach } = global;

const NO_CALENDAR = "No calendar connected";

/** Config that marks a Google calendar as connected. */
function connectedConfig() {
  return {
    calendar: {
      connected: true,
      provider: "google",
      tokens: { access_token: "test-access-token" },
    },
  };
}

describe("CalendarIntelligence", () => {
  let CI;

  beforeEach(() => {
    delete require.cache[require.resolve("../../calendar/calendar-intelligence")];
    CI = require("../../calendar/calendar-intelligence");
  });

  afterEach(() => {
    // Reset module state
    CI.updateConfig(null);
  });

  // ── initCalendarIntelligence ─────────────────────────────────────────

  describe("initCalendarIntelligence", () => {
    it("starts disconnected with an empty cache when no config is supplied", () => {
      CI.initCalendarIntelligence({});
      expect(CI.getStatus()).toEqual({
        connected: false,
        provider: null,
        cachedEvents: 0,
        cacheExpiry: null,
      });
    });

    it("stays disconnected when config has no calendar section", () => {
      CI.initCalendarIntelligence({ config: { email: {} } });
      expect(CI.isConnected()).toBe(false);
      expect(CI.getStatus().provider).toBeNull();
    });

    it("ignores calendar tokens unless calendar.connected is true", () => {
      CI.initCalendarIntelligence({
        config: { calendar: { connected: false, provider: "google", tokens: { access_token: "t" } } },
      });
      expect(CI.isConnected()).toBe(false);
      expect(CI.getStatus().provider).toBeNull();
    });

    it("reports connected when calendar.connected is true", () => {
      CI.initCalendarIntelligence({ config: connectedConfig() });
      expect(CI.isConnected()).toBe(true);
      expect(CI.getStatus().connected).toBe(true);
      expect(CI.getStatus().provider).toBe("google");
    });

    it("clears a previous connection when re-initialised without config", () => {
      CI.initCalendarIntelligence({ config: connectedConfig() });
      expect(CI.isConnected()).toBe(true);

      CI.initCalendarIntelligence({});
      expect(CI.isConnected()).toBe(false);
      expect(CI.getStatus().provider).toBeNull();
    });
  });

  // ── isConnected ──────────────────────────────────────────────────────

  describe("isConnected", () => {
    it("returns false without config", () => {
      CI.initCalendarIntelligence({});
      expect(CI.isConnected()).toBe(false);
    });

    it("returns false without calendar connection", () => {
      CI.initCalendarIntelligence({ config: { email: {} } });
      expect(CI.isConnected()).toBe(false);
    });
  });

  // ── Function aliases ─────────────────────────────────────────────────

  describe("function aliases", () => {
    it("getTodaySchedule is the same function as getTodaySummary", () => {
      expect(typeof CI.getTodaySchedule).toBe("function");
      expect(CI.getTodaySchedule).toBe(CI.getTodaySummary);
    });

    it("findFreeSlots is the same function as findAvailableSlots", () => {
      expect(typeof CI.findFreeSlots).toBe("function");
      expect(CI.findFreeSlots).toBe(CI.findAvailableSlots);
    });

    it("getMeetingPrep is the same function as generateMeetingPrep", () => {
      expect(typeof CI.getMeetingPrep).toBe("function");
      expect(CI.getMeetingPrep).toBe(CI.generateMeetingPrep);
    });
  });

  // ── getUpcomingEvents (no calendar) ──────────────────────────────────

  describe("getUpcomingEvents", () => {
    it("returns the No-calendar error envelope without a provider", async () => {
      CI.initCalendarIntelligence({});
      const result = await CI.getUpcomingEvents();
      expect(result).toEqual({ success: false, error: NO_CALENDAR, events: [] });
    });
  });

  // ── getTodaySchedule (without real calendar) ─────────────────────────

  describe("getTodaySchedule", () => {
    it("returns success:false with a null summary when no calendar is connected", async () => {
      CI.initCalendarIntelligence({});
      const result = await CI.getTodaySchedule();
      expect(result).toEqual({ success: false, error: NO_CALENDAR, summary: null });
    });
  });

  // ── findFreeSlots (without real calendar) ────────────────────────────

  describe("findFreeSlots", () => {
    it("accepts a positional date and returns the No-calendar error", async () => {
      CI.initCalendarIntelligence({});
      const result = await CI.findFreeSlots("2026-05-08");
      expect(result.success).toBe(false);
      expect(result.error).toBe(NO_CALENDAR);
      expect(result.events).toEqual([]);
    });
  });

  // ── checkConflicts (without real calendar) ───────────────────────────

  describe("checkConflicts", () => {
    it("accepts positional start/end and reports no conflict without a calendar", async () => {
      CI.initCalendarIntelligence({});
      const result = await CI.checkConflicts("2026-05-08T10:00:00", "2026-05-08T11:00:00");
      expect(result.success).toBe(false);
      expect(result.error).toBe(NO_CALENDAR);
      expect(result.hasConflict).toBe(false);
      expect(result.conflicts).toEqual([]);
    });
  });

  // ── createEvent (without real calendar) ──────────────────────────────

  describe("createEvent", () => {
    it("refuses to create an event without a connected calendar", async () => {
      CI.initCalendarIntelligence({});
      const result = await CI.createEvent({
        title: "Test Meeting",
        startTime: "2026-05-08T10:00:00",
        endTime: "2026-05-08T11:00:00",
      });
      expect(result).toEqual({ success: false, error: NO_CALENDAR });
      expect(result.eventId).toBeUndefined();
    });
  });

  // ── deleteEvent (without real calendar) ──────────────────────────────

  describe("deleteEvent", () => {
    it("refuses to delete without a connected calendar", async () => {
      CI.initCalendarIntelligence({});
      const result = await CI.deleteEvent("nonexistent");
      expect(result).toEqual({ success: false, error: NO_CALENDAR });
    });
  });

  // ── updateEvent (without real calendar) ──────────────────────────────

  describe("updateEvent", () => {
    it("refuses to update without a connected calendar", async () => {
      CI.initCalendarIntelligence({});
      const result = await CI.updateEvent("some-event-id", { title: "Renamed" });
      expect(result).toEqual({ success: false, error: NO_CALENDAR });
    });
  });

  // ── getMeetingPrep (without real calendar) ───────────────────────────

  describe("getMeetingPrep", () => {
    it("returns the No-calendar error instead of prep notes", async () => {
      CI.initCalendarIntelligence({});
      const result = await CI.getMeetingPrep("some-event-id");
      expect(result.success).toBe(false);
      expect(result.error).toBe(NO_CALENDAR);
      expect(result.prepNotes).toBeUndefined();
    });
  });

  // ── updateConfig lifecycle ───────────────────────────────────────────

  describe("updateConfig", () => {
    it("resets the cached event state", () => {
      CI.initCalendarIntelligence({});
      CI.updateConfig({ email: {} });
      expect(CI.getStatus().cachedEvents).toBe(0);
      expect(CI.getStatus().cacheExpiry).toBeNull();
    });

    it("drops the connection when the new config disconnects the calendar", () => {
      CI.initCalendarIntelligence({ config: connectedConfig() });
      expect(CI.isConnected()).toBe(true);

      CI.updateConfig({ email: { provider: "google" } });

      expect(CI.isConnected()).toBe(false);
      expect(CI.getStatus().provider).toBeNull();
      expect(CI.getStatus().connected).toBe(false);
    });

    it("switches provider when the new config connects a different account", () => {
      CI.initCalendarIntelligence({ config: connectedConfig() });
      expect(CI.getStatus().provider).toBe("google");

      CI.updateConfig({
        calendar: { connected: true, provider: "outlook", tokens: { access_token: "o" } },
      });

      expect(CI.isConnected()).toBe(true);
      expect(CI.getStatus().provider).toBe("outlook");
    });

    it("connects when the new config connects the calendar", () => {
      CI.initCalendarIntelligence({});
      expect(CI.isConnected()).toBe(false);

      CI.updateConfig(connectedConfig());

      expect(CI.isConnected()).toBe(true);
      expect(CI.getStatus().provider).toBe("google");
    });
  });
});
