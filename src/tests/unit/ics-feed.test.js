// ============================================
// ICS feed unit tests — no-OAuth calendar source
// Locks: parse shape (Google-compatible), all-day, CANCELLED skip,
//        RRULE daily expansion, line unfolding, and the
//        calendar-intelligence fallback when no Google OAuth is present.
// ============================================

const assert = require("assert");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const icsFeed = require(path.join(ROOT, "src/calendar/ics-feed.js"));
const cal = require(path.join(ROOT, "src/calendar/calendar-intelligence.js"));

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// 2026-12-20: fixture dates were pinned to 2026-12-19. Once that day passed,
// getUpcomingEvents' "e >= now" filter dropped the Dentist event and main CI
// went red (run 50553418973). Build the fixture from TOMORROW (UTC) so the
// fixture can never expire.
const _t = new Date();
const TOMORROW = new Date(Date.UTC(_t.getUTCFullYear(), _t.getUTCMonth(), _t.getUTCDate() + 1));
const YMD = `${TOMORROW.getUTCFullYear()}${String(TOMORROW.getUTCMonth() + 1).padStart(2, "0")}${String(TOMORROW.getUTCDate()).padStart(2, "0")}`;
const YMD_NEXT = (() => {
  const d = new Date(TOMORROW.getTime() + 24 * 60 * 60 * 1000);
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
})();
const ISO_DAY = TOMORROW.toISOString().slice(0, 10);

const SAMPLE = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Google Inc//Google Calendar//EN",
  "BEGIN:VEVENT",
  "UID:abc123@google.com",
  `DTSTART:${YMD}T220000Z`,
  `DTEND:${YMD}T230000Z`,
  "SUMMARY:Dentist appointment",
  "LOCATION:123 Main St",
  "DESCRIPTION:Check-up\\, bring insurance",
  "STATUS:CONFIRMED",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:allday1@google.com",
  `DTSTART;VALUE=DATE:${YMD}`,
  `DTEND;VALUE=DATE:${YMD_NEXT}`,
  "SUMMARY:Public holiday",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:cancelled1@google.com",
  `DTSTART:${YMD}T100000Z`,
  `DTEND:${YMD}T110000Z`,
  "SUMMARY:Cancelled meeting",
  "STATUS:CANCELLED",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

test("parseIcs: maps a timed event to the Google event shape", () => {
  const events = icsFeed.parseIcs(SAMPLE);
  const ev = events.find((e) => e.title === "Dentist appointment");
  assert.ok(ev, "timed event must be parsed");
  assert.strictEqual(ev.isAllDay, false);
  assert.strictEqual(ev.location, "123 Main St");
  assert.strictEqual(ev.description, "Check-up, bring insurance");
  assert.strictEqual(new Date(ev.start).toISOString(), `${ISO_DAY}T22:00:00.000Z`);
  assert.strictEqual(new Date(ev.end).toISOString(), `${ISO_DAY}T23:00:00.000Z`);
});

test("parseIcs: all-day event has isAllDay=true and date boundaries", () => {
  const events = icsFeed.parseIcs(SAMPLE);
  const ev = events.find((e) => e.title === "Public holiday");
  assert.ok(ev, "all-day event must be parsed");
  assert.strictEqual(ev.isAllDay, true);
});

test("parseIcs: CANCELLED events are dropped", () => {
  const events = icsFeed.parseIcs(SAMPLE);
  assert.strictEqual(
    events.find((e) => e.title === "Cancelled meeting"),
    undefined,
  );
});

test("parseIcs: DAILY RRULE expands inside the horizon", () => {
  const ics = [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:r1@x",
    "DTSTART:20261219T080000Z",
    "DTEND:20261219T083000Z",
    "RRULE:FREQ=DAILY;COUNT=3",
    "SUMMARY:Standup",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const events = icsFeed.parseIcs(ics);
  assert.strictEqual(events.length, 3, "COUNT=3 must yield 3 instances");
});

test("parseIcs: folded continuation lines are unfolded", () => {
  const ics = [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:fold1@x",
    "DTSTART:20261219T090000Z",
    "DTEND:20261219T100000Z",
    "SUMMARY:Long title that is",
    "  folded across lines",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const events = icsFeed.parseIcs(ics);
  assert.strictEqual(events[0].title, "Long title that is folded across lines");
});

test("calendar-intelligence: ICS URL alone counts as connected (no OAuth)", () => {
  cal.initCalendarIntelligence({
    config: { calendar: { connected: false, icsUrl: "https://calendar.google.com/x/basic.ics" } },
  });
  assert.strictEqual(cal.isConnected(), true, "ICS URL must be a valid no-OAuth source");
});

test("calendar-intelligence: getUpcomingEvents falls back to ICS when no OAuth client", async () => {
  cal.initCalendarIntelligence({
    config: { calendar: { connected: false, icsUrl: "https://calendar.google.com/x/basic.ics" } },
  });
  icsFeed._resetCache();
  const origFetch = global.fetch;
  global.fetch = async () => ({ ok: true, status: 200, text: async () => SAMPLE });
  try {
    const res = await cal.getUpcomingEvents({ daysAhead: 3650, maxResults: 100 });
    assert.strictEqual(res.success, true, "must succeed via ICS fallback");
    assert.strictEqual(res.source, "ics");
    assert.ok(res.events.some((e) => e.title === "Dentist appointment"));
  } finally {
    global.fetch = origFetch;
    icsFeed._resetCache();
  }
});

test("calendar-intelligence: no OAuth and no ICS URL stays disconnected", () => {
  cal.initCalendarIntelligence({ config: { calendar: { connected: false } } });
  assert.strictEqual(cal.isConnected(), false);
});

test("parseIcs: YEARLY RRULE returns the base occurrence instead of crashing", () => {
  // Regression: _expandRecurrence returned a bare Date for non DAILY/WEEKLY
  // RRULEs, so inst.start was undefined -> toISOString() TypeError crashed
  // the whole calendar tool on any real Google feed (which has YEARLY rules).
  const ics = [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:yearly1@google.com",
    "DTSTART:20260101T090000Z",
    "DTEND:20260101T100000Z",
    "SUMMARY:Annual renewal",
    "RRULE:FREQ=YEARLY;COUNT=3",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const events = icsFeed.parseIcs(ics);
  assert.strictEqual(events.length, 1, "YEARLY falls back to the base occurrence only");
  assert.strictEqual(events[0].title, "Annual renewal");
  assert.ok(events[0].start && events[0].end, "start/end must both be ISO strings");
});

test("parseIcs: MONTHLY RRULE also falls back to the base occurrence", () => {
  const ics = [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:monthly1@google.com",
    "DTSTART:20260201T090000Z",
    "DTEND:20260201T100000Z",
    "SUMMARY:Monthly report",
    "RRULE:FREQ=MONTHLY;COUNT=4",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const events = icsFeed.parseIcs(ics);
  assert.strictEqual(events.length, 1);
  assert.ok(events[0].start);
});

describe("ics-feed", () => {
  for (const t of tests) {
    it(t.name, t.fn);
  }
});
