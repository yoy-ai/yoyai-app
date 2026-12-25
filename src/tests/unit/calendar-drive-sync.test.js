/**
 * calendar-drive-sync.test.js
 * Unit tests for the incremental Calendar/Drive sync engine.
 *
 * Contract pinned here (all facts from Google's official sync docs):
 *   - first calendar sync sends timeMin + singleEvents=true, maxResults <= 250
 *   - later syncs send syncToken and MUST NOT send timeMin/timeMax/q/orderBy/updatedMin
 *   - HTTP 410 GONE wipes that calendar's cache and does a full resync
 *   - cancelled events are removed from the cache
 *   - drive uses changes/startPageToken then changes?pageToken, and stores newStartPageToken
 *   - cache reads (getUpcoming / searchFiles) make ZERO API calls
 *
 * Run: npm test
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const { CalendarDriveSync } = require("../../calendar/calendar-drive-sync");

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "yoy-cds-"));
}

function event(id, startIso, extra = {}) {
  return Object.assign(
    {
      id,
      summary: "Event " + id,
      start: { dateTime: startIso },
      end: { dateTime: new Date(Date.parse(startIso) + 3600000).toISOString() },
      status: "confirmed",
    },
    extra,
  );
}

describe("CalendarDriveSync", () => {
  describe("calendar incremental sync", () => {
    it("first sync is a full sync: sends timeMin + singleEvents, stores nextSyncToken", async () => {
      const calls = [];
      const fakeCal = {
        _calRequest: async (endpoint, params) => {
          calls.push({ endpoint, params });
          return {
            items: [event("e1", "2026-12-22T09:00:00Z")],
            nextSyncToken: "TOKEN-1",
          };
        },
      };
      const sync = new CalendarDriveSync({
        dataDir: tmpDir(),
        calendar: fakeCal,
        now: () => Date.parse("2026-12-22T00:00:00Z"),
      });

      const r = await sync.syncCalendar({ calendarId: "primary" });

      expect(r.mode).toBe("full");
      expect(r.added).toBe(1);
      expect(calls[0].params.singleEvents).toBe("true");
      expect(calls[0].params.timeMin).toBeDefined();
      expect(calls[0].params.syncToken).toBeUndefined();
      expect(sync.getUpcoming().length).toBe(1);
      expect(sync.getStats().sources[0].hasToken).toBe(true);
    });

    it("second sync sends syncToken and NO timeMin/timeMax/q/orderBy/updatedMin", async () => {
      const calls = [];
      const fakeCal = {
        _calRequest: async (endpoint, params) => {
          calls.push(params);
          if (calls.length === 1) {
            return { items: [event("e1", "2026-12-22T09:00:00Z")], nextSyncToken: "TOKEN-1" };
          }
          return { items: [event("e2", "2026-12-23T10:00:00Z")], nextSyncToken: "TOKEN-2" };
        },
      };
      const sync = new CalendarDriveSync({
        dataDir: tmpDir(),
        calendar: fakeCal,
        now: () => Date.parse("2026-12-22T00:00:00Z"),
      });

      await sync.syncCalendar();
      const r2 = await sync.syncCalendar();

      expect(r2.mode).toBe("incremental");
      expect(calls[1].syncToken).toBe("TOKEN-1");
      for (const forbidden of ["timeMin", "timeMax", "q", "orderBy", "updatedMin"]) {
        expect(calls[1][forbidden]).toBeUndefined();
      }
      // singleEvents must stay identical between the initial and incremental call
      expect(calls[1].singleEvents).toBe(calls[0].singleEvents);
      expect(sync.getUpcoming().length).toBe(2);
    });

    it("paginates with nextPageToken and only takes nextSyncToken from the last page", async () => {
      const calls = [];
      const fakeCal = {
        _calRequest: async (endpoint, params) => {
          calls.push(params);
          if (!params.pageToken) {
            return { items: [event("e1", "2026-12-22T09:00:00Z")], nextPageToken: "P2" };
          }
          return { items: [event("e2", "2026-12-23T09:00:00Z")], nextSyncToken: "TOKEN-END" };
        },
      };
      const sync = new CalendarDriveSync({ dataDir: tmpDir(), calendar: fakeCal });
      const r = await sync.syncCalendar();

      expect(calls.length).toBe(2);
      expect(calls[1].pageToken).toBe("P2");
      expect(r.added).toBe(2);
      expect(sync.getStats().sources[0].hasToken).toBe(true);
    });

    it("cancelled events are removed from the cache", async () => {
      let round = 0;
      const fakeCal = {
        _calRequest: async () => {
          round++;
          if (round === 1) {
            return {
              items: [event("e1", "2026-12-22T09:00:00Z"), event("e2", "2026-12-23T09:00:00Z")],
              nextSyncToken: "T1",
            };
          }
          return {
            items: [Object.assign(event("e1", "2026-12-22T09:00:00Z"), { status: "cancelled" })],
            nextSyncToken: "T2",
          };
        },
      };
      const sync = new CalendarDriveSync({
        dataDir: tmpDir(),
        calendar: fakeCal,
        now: () => Date.parse("2026-12-22T00:00:00Z"),
      });

      await sync.syncCalendar();
      const r2 = await sync.syncCalendar();

      expect(r2.removed).toBe(1);
      expect(sync.getUpcoming().map((e) => e.id)).toEqual(["e2"]);
    });

    it("410 GONE wipes that calendar cache and does a full resync", async () => {
      let round = 0;
      const calls = [];
      const fakeCal = {
        _calRequest: async (endpoint, params) => {
          calls.push(params);
          round++;
          if (round === 1) {
            return { items: [event("old", "2026-12-22T09:00:00Z")], nextSyncToken: "STALE" };
          }
          if (round === 2) {
            throw new Error("Calendar API error 410");
          }
          return { items: [event("fresh", "2026-12-24T09:00:00Z")], nextSyncToken: "NEW" };
        },
      };
      const sync = new CalendarDriveSync({
        dataDir: tmpDir(),
        calendar: fakeCal,
        now: () => Date.parse("2026-12-22T00:00:00Z"),
      });

      await sync.syncCalendar();
      const r2 = await sync.syncCalendar();

      expect(r2.mode).toBe("full-resync");
      // the stale cached event is gone, the fresh one is in
      expect(sync.getUpcoming().map((e) => e.id)).toEqual(["fresh"]);
      // the resync request carried timeMin (no syncToken)
      expect(calls[2].syncToken).toBeUndefined();
      expect(calls[2].timeMin).toBeDefined();
    });

    it("caps maxResults at the API hard limit of 250", async () => {
      const calls = [];
      const fakeCal = {
        _calRequest: async (endpoint, params) => {
          calls.push(params);
          return { items: [], nextSyncToken: "T" };
        },
      };
      const sync = new CalendarDriveSync({ dataDir: tmpDir(), calendar: fakeCal });
      await sync.syncCalendar({ maxResults: 9999 });
      expect(calls[0].maxResults).toBe("250");
    });
  });

  describe("drive incremental sync", () => {
    it("seeds from startPageToken, applies changes, stores newStartPageToken", async () => {
      const calls = [];
      const fakeDrive = {
        _driveRequest: async (p, params) => {
          calls.push({ p, params });
          if (p === "changes/startPageToken") return { startPageToken: "SP1" };
          return {
            changes: [
              {
                fileId: "f1",
                file: {
                  id: "f1",
                  name: "Quote.pdf",
                  mimeType: "application/pdf",
                  modifiedTime: "2026-12-21T10:00:00Z",
                },
              },
            ],
            newStartPageToken: "SP2",
          };
        },
      };
      const sync = new CalendarDriveSync({ dataDir: tmpDir(), drive: fakeDrive });
      const r = await sync.syncDrive();

      expect(r.mode).toBe("full");
      expect(r.added).toBe(1);
      expect(calls[0].p).toBe("changes/startPageToken");
      expect(calls[1].params.pageToken).toBe("SP1");
      expect(sync.searchFiles({ query: "quote" }).length).toBe(1);
    });

    it("second drive sync uses the stored pageToken (no startPageToken call)", async () => {
      const calls = [];
      let round = 0;
      const fakeDrive = {
        _driveRequest: async (p, params) => {
          calls.push({ p, params });
          if (p === "changes/startPageToken") return { startPageToken: "SP1" };
          round++;
          if (round === 1) {
            return { changes: [], newStartPageToken: "SP2" };
          }
          return {
            changes: [
              {
                fileId: "f9",
                file: {
                  id: "f9",
                  name: "New.docx",
                  mimeType: "application/msword",
                  modifiedTime: "2026-12-22T01:00:00Z",
                },
              },
            ],
            newStartPageToken: "SP3",
          };
        },
      };
      const sync = new CalendarDriveSync({ dataDir: tmpDir(), drive: fakeDrive });

      await sync.syncDrive();
      await sync.syncDrive();

      const tokenCalls = calls.filter((c) => c.p === "changes/startPageToken").length;
      expect(tokenCalls).toBe(1);
      const lastChanges = calls[calls.length - 1];
      expect(lastChanges.params.pageToken).toBe("SP2");
      expect(sync.searchFiles({ query: "new" })[0].name).toBe("New.docx");
    });

    it("removed/trashed files leave the cache", async () => {
      let round = 0;
      const fakeDrive = {
        _driveRequest: async (p) => {
          if (p === "changes/startPageToken") return { startPageToken: "SP1" };
          round++;
          if (round === 1) {
            return {
              changes: [
                {
                  fileId: "f1",
                  file: {
                    id: "f1",
                    name: "Old.pdf",
                    mimeType: "application/pdf",
                    modifiedTime: "2026-12-20T00:00:00Z",
                  },
                },
              ],
              newStartPageToken: "SP2",
            };
          }
          return { changes: [{ fileId: "f1", removed: true }], newStartPageToken: "SP3" };
        },
      };
      const sync = new CalendarDriveSync({ dataDir: tmpDir(), drive: fakeDrive });
      await sync.syncDrive();
      const r2 = await sync.syncDrive();
      expect(r2.removed).toBe(1);
      expect(sync.searchFiles({ query: "" }).length).toBe(0);
    });
  });

  describe("cache reads make no API calls", () => {
    it("getUpcoming and searchFiles work with no connector attached", () => {
      const sync = new CalendarDriveSync({
        dataDir: tmpDir(),
        now: () => Date.parse("2026-12-22T00:00:00Z"),
      });
      // no connectors → must not throw, must just read (empty) cache
      expect(() => sync.getUpcoming()).not.toThrow();
      expect(() => sync.searchFiles({ query: "x" })).not.toThrow();
      expect(sync.getUpcoming()).toEqual([]);
    });

    it("getUpcoming drops events that already ended and respects withinHours", async () => {
      const fakeCal = {
        _calRequest: async () => ({
          items: [
            event("past", "2026-12-20T09:00:00Z"),
            event("today", "2026-12-22T10:00:00Z"),
            event("far", "2026-12-30T10:00:00Z"),
          ],
          nextSyncToken: "T",
        }),
      };
      const sync = new CalendarDriveSync({
        dataDir: tmpDir(),
        calendar: fakeCal,
        now: () => Date.parse("2026-12-22T08:00:00Z"),
      });
      await sync.syncCalendar();

      const up = sync.getUpcoming({ withinHours: 24 }).map((e) => e.id);
      expect(up).toContain("today");
      expect(up).not.toContain("past");
      expect(up).not.toContain("far");
    });
  });

  describe("state persistence", () => {
    it("state survives a new instance (same dataDir)", async () => {
      const dir = tmpDir();
      const fakeCal = {
        _calRequest: async () => ({ items: [event("e1", "2026-12-22T09:00:00Z")], nextSyncToken: "T1" }),
      };
      // [charles 2026-12-22] inject `now`: the e1 fixture is 2026-12-22T09:00Z — without a fixed
      // clock this test is a time bomb (getUpcoming drops ended events; it went red at 11:04Z).
      const now = () => Date.parse("2026-12-22T08:00:00Z");
      const s1 = new CalendarDriveSync({ dataDir: dir, calendar: fakeCal, now });
      await s1.syncCalendar();

      const s2 = new CalendarDriveSync({ dataDir: dir, calendar: fakeCal, now });
      expect(s2.getUpcoming().length).toBe(1);
      expect(s2.getStats().sources[0].hasToken).toBe(true);
    });
  });
});
