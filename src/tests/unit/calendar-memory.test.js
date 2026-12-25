"use strict";
/**
 * Calendar memory — per-contact meeting history (2026-12-23).
 *
 * Before: the calendar had no memory. The LLM saw "Next appointments: 12-23
 * 10:00 Meeting" and nothing about WHO that is. calendar-memory.js indexes
 * past + upcoming events per attendee (meetings count, lastMet, nextMeeting,
 * recent topics) and USR renders one line for the next appointment.
 *
 * These tests pin:
 *   1. rebuildFromEvents() builds the contact index (count, lastMet, nextMeeting, topics)
 *   2. self emails are never indexed as contacts
 *   3. the same event twice counts once
 *   4. topics are newest-first and capped at MAX_TOPICS
 *   5. contextForEvent() renders "with Name — met N×, last MM-DD (topic)"
 *   6. unknown attendee → "(no prior meetings)"; no attendees → ""
 *   7. stale contacts (older than CONTACT_TTL_DAYS) are pruned
 *   8. stats() + persistence (file written); nothing throws on garbage input
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-calmem-"));
process.env.YOY_DATA_DIR = tmpDir;

const MOD = path.join(__dirname, "../../calendar/calendar-memory.js");

function freshModule() {
  delete require.cache[require.resolve(MOD)];
  return require(MOD);
}

function ev({ id, title, start, emails }) {
  return {
    id: id || "e-" + title,
    title,
    start,
    attendees: (emails || []).map((e) => ({ email: e, name: e.split("@")[0] })),
  };
}

const NOW = new Date("2026-12-23T00:00:00.000Z");

describe("calendar-memory — per-contact meeting history", () => {
  afterAll(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (e) {
      console.debug("[calendar-memory test] cleanup skipped:", (e && e.message) || e); // fail-open
    }
  });

  beforeEach(() => {
    process.env.YOY_DATA_DIR = tmpDir;
    try {
      fs.unlinkSync(path.join(tmpDir, "calendar-memory.json"));
    } catch (e) {
      console.debug("[calendar-memory test] unlink skipped:", (e && e.message) || e); // fail-open
    }
  });

  it("rebuildFromEvents() builds meetings count, lastMet, nextMeeting and topics", () => {
    const mem = freshModule();
    mem.rebuildFromEvents(
      [
        ev({ title: "Quote follow-up", start: "2026-12-12T10:00:00.000Z", emails: ["john@acme.com"] }),
        ev({ title: "Site visit", start: "2026-12-18T10:00:00.000Z", emails: ["john@acme.com"] }),
        ev({ title: "Delivery planning", start: "2026-12-30T10:00:00.000Z", emails: ["john@acme.com"] }),
      ],
      { now: NOW, selfEmails: [] },
    );
    const st = mem.stats();
    expect(st.contacts).toBe(1);
    const line = mem.contextForEvent({ attendees: [{ email: "john@acme.com", name: "John" }] });
    expect(line).toContain("met 3×");
    expect(line).toContain("last 12-18");
    expect(line).toContain("Delivery planning");
  });

  it("never indexes the user's own address as a contact", () => {
    const mem = freshModule();
    mem.rebuildFromEvents(
      [ev({ title: "Sync", start: "2026-12-20T09:00:00.000Z", emails: ["me@yoy.ai", "john@acme.com"] })],
      { now: NOW, selfEmails: ["me@yoy.ai"] },
    );
    expect(mem.stats().contacts).toBe(1);
    expect(mem.summaryFor("me@yoy.ai")).toBe("");
  });

  it("the same event twice counts once", () => {
    const mem = freshModule();
    const e = ev({ id: "same-1", title: "Duplicate", start: "2026-12-20T09:00:00.000Z", emails: ["a@b.com"] });
    mem.rebuildFromEvents([e, e], { now: NOW, selfEmails: [] });
    expect(mem.contextForEvent({ attendees: [{ email: "a@b.com" }] })).toContain("met once");
  });

  it("topics are newest-first and capped at MAX_TOPICS", () => {
    const mem = freshModule();
    const events = [];
    for (let i = 0; i < 8; i++) {
      events.push(
        ev({
          title: "Topic " + i,
          start: "2026-12-0" + (i + 1) + "T10:00:00.000Z",
          emails: ["john@acme.com"],
        }),
      );
    }
    mem.rebuildFromEvents(events, { now: NOW, selfEmails: [] });
    const sum = mem.summaryFor("john@acme.com");
    const topicLine = sum.split("\n").find((l) => l.startsWith("Recent topics: ")) || "";
    const shown = topicLine.replace("Recent topics: ", "").split(" · ");
    expect(shown.length).toBe(mem.MAX_TOPICS);
    expect(shown[0]).toBe("Topic 7"); // newest first
  });

  it("contextForEvent(): unknown attendee says so; no attendees returns empty", () => {
    const mem = freshModule();
    mem.rebuildFromEvents([], { now: NOW, selfEmails: [] });
    expect(mem.contextForEvent({ attendees: [{ email: "new@x.com", name: "New Person" }] })).toContain(
      "no prior meetings",
    );
    expect(mem.contextForEvent({ title: "Solo" })).toBe("");
    expect(mem.contextForEvent(null)).toBe("");
  });

  it("prunes contacts whose latest event is older than CONTACT_TTL_DAYS", () => {
    const mem = freshModule();
    mem.rebuildFromEvents([ev({ title: "Ancient", start: "2025-01-01T10:00:00.000Z", emails: ["old@x.com"] })], {
      now: NOW,
      selfEmails: [],
    });
    expect(mem.stats().contacts).toBe(0);
  });

  it("persists to calendar-memory.json and stats() reads it back", () => {
    const mem = freshModule();
    mem.rebuildFromEvents([ev({ title: "Persist me", start: "2026-12-22T10:00:00.000Z", emails: ["p@x.com"] })], {
      now: NOW,
      selfEmails: [],
    });
    const raw = fs.readFileSync(path.join(tmpDir, "calendar-memory.json"), "utf8");
    expect(raw).toContain("p@x.com");
    const again = freshModule(); // fresh process view — loads from disk
    expect(again.stats().contacts).toBe(1);
  });
});
