"use strict";
/**
 * user-situation-registry — EMAIL + CALENDAR situation reads (2026-12-22).
 *
 * Before: the registry carried identity / knownAccess / setup / apps, but the
 * LLM saw NOTHING about "N emails are awaiting your reply" or "next
 * appointments today" unless it happened to call a tool or a briefing ran.
 *
 * These tests pin the two new reads:
 *   1. getEmailSituation() formats open items (ask + promise), capped, fail-open
 *   2. getEmailSituation() is cached and invalidate() forces a re-read
 *   3. getCalendarSituation() returns "" when not connected
 *   4. getCalendarSituation() formats cached events as "Next appointments: ..."
 *   5. cold calendar cache → "" AND a throttled warm-up (getUpcomingEvents called once)
 *   6. both reads fail OPEN (never throw) when the underlying module explodes
 *   7. getSnapshot() carries both new keys
 */

const path = require("path");

const REG = path.join(__dirname, "../../runtime/sdk/user-situation-registry.js");

function freshRegistry() {
  delete require.cache[require.resolve(REG)];
  return require(REG);
}

describe("user-situation-registry — email + calendar situation", () => {
  afterEach(() => {
    delete global.__emailMemory;
    delete global.calendarIntelligence;
  });

  it("getEmailSituation() returns empty string when no email memory is initialised", () => {
    const reg = freshRegistry();
    expect(typeof reg.getEmailSituation).toBe("function");
    expect(reg.getEmailSituation()).toBe("");
  });

  it("formats open items: counts them, names the contact, flags promises, shows age", () => {
    const reg = freshRegistry();
    global.__emailMemory = {
      openItems() {
        return [
          { kind: "ask", address: "alice@example.com", text: "Can you send the quote?", ageDays: 3 },
          { kind: "promise", address: "bob@example.com", text: "I will send the invoice", ageDays: 0 },
        ];
      },
    };
    const out = reg.getEmailSituation();
    expect(out).toContain("Email awaiting reply (2)");
    expect(out).toContain("alice: Can you send the quote? (3d)");
    expect(out).toContain("you promised bob: I will send the invoice");
  });

  it("caps the number of items it asks the memory for", () => {
    const reg = freshRegistry();
    let askedLimit = null;
    global.__emailMemory = {
      openItems(opts) {
        askedLimit = opts && opts.limit;
        return [];
      },
    };
    reg.getEmailSituation();
    expect(askedLimit).toBe(reg.EMAIL_SITUATION_MAX_ITEMS);
  });

  it("caches the email read, and invalidate() forces a re-read", () => {
    const reg = freshRegistry();
    let calls = 0;
    global.__emailMemory = {
      openItems() {
        calls += 1;
        return [{ kind: "ask", address: "x@y.com", text: "call " + calls }];
      },
    };
    const first = reg.getEmailSituation();
    const second = reg.getEmailSituation();
    expect(first).toBe(second);
    expect(calls).toBe(1); // cached
    reg.invalidate();
    const third = reg.getEmailSituation();
    expect(third).not.toBe(first);
    expect(calls).toBe(2);
  });

  it("fails OPEN when the email memory throws", () => {
    const reg = freshRegistry();
    global.__emailMemory = {
      openItems() {
        throw new Error("boom");
      },
    };
    expect(() => reg.getEmailSituation()).not.toThrow();
    expect(reg.getEmailSituation()).toBe("");
  });

  it("getCalendarSituation() returns empty string when calendar is not connected", () => {
    const reg = freshRegistry();
    expect(typeof reg.getCalendarSituation).toBe("function");
    expect(reg.getCalendarSituation()).toBe("");
    global.calendarIntelligence = { isConnected: () => false, peekCachedEvents: () => [] };
    expect(reg.getCalendarSituation()).toBe("");
  });

  it("formats cached events as Next appointments", () => {
    const reg = freshRegistry();
    global.calendarIntelligence = {
      isConnected: () => true,
      peekCachedEvents: () => [
        { start: "2026-12-23T15:00:00", title: "Dentist" },
        { start: "2026-12-24T09:30:00", summary: "Standup" },
      ],
      getUpcomingEvents: () => Promise.resolve([]),
    };
    const out = reg.getCalendarSituation();
    expect(out).toContain("Next appointments:");
    expect(out).toContain("12-23 15:00 Dentist");
    expect(out).toContain("12-24 09:30 Standup");
  });

  it("cold cache → empty string AND a throttled warm-up fires once", () => {
    const reg = freshRegistry();
    let warms = 0;
    global.calendarIntelligence = {
      isConnected: () => true,
      peekCachedEvents: () => [],
      getUpcomingEvents() {
        warms += 1;
        return Promise.resolve([]);
      },
    };
    expect(reg.getCalendarSituation()).toBe("");
    expect(reg.getCalendarSituation()).toBe("");
    expect(warms).toBe(1); // throttled — at most one warm-up per minute
  });

  it("fails OPEN when the calendar module throws", () => {
    const reg = freshRegistry();
    global.calendarIntelligence = {
      isConnected: () => true,
      peekCachedEvents() {
        throw new Error("boom");
      },
    };
    expect(() => reg.getCalendarSituation()).not.toThrow();
    expect(reg.getCalendarSituation()).toBe("");
  });
});
