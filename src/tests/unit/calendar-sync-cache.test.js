/**
 * calendar-sync-cache.test.js
 * Unit tests for the read-through cache wiring around the incremental
 * Calendar/Drive sync engine.
 *
 * Contract pinned here:
 *   - cache answers ONLY when the mirror source was synced inside the TTL
 *   - stale / missing / empty mirror → null (caller falls back to the live API)
 *   - YOY_CALENDAR_CACHE_TTL_MS=0 disables the cache entirely
 *   - cached payloads are flagged { cached: true, partial: true, syncedAt }
 *   - scheduleRefresh is fire-and-forget and dedupes one in-flight refresh
 *   - IntegrationManager wires a lazy sync provider onto both connectors
 *
 * Run: npm test
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const { CalendarDriveSync } = require("../../calendar/calendar-drive-sync");
const cache = require("../../calendar/calendar-sync-cache");
const IntegrationManager = require("../../integrations/manager");

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "yoy-cdcache-"));
}

function event(id, startIso, extra = {}) {
  return Object.assign(
    {
      id,
      summary: "Meeting " + id,
      start: { dateTime: startIso },
      end: { dateTime: new Date(Date.parse(startIso) + 3600000).toISOString() },
      status: "confirmed",
    },
    extra,
  );
}

const NOW = Date.parse("2026-12-22T00:00:00.000Z");
const SOON = "2026-12-22T02:00:00.000Z";

function fakeCalendarConnector(items) {
  return {
    _calRequest: async () => ({ items, nextSyncToken: "tok-1" }),
  };
}

function fakeDriveConnector() {
  return {
    _driveRequest: async (pathname) => {
      if (pathname === "changes/startPageToken") return { startPageToken: "p0" };
      return {
        changes: [
          {
            fileId: "f1",
            file: {
              id: "f1",
              name: "Q3 budget.xlsx",
              mimeType: "application/vnd.google-apps.spreadsheet",
              modifiedTime: "2026-12-20T00:00:00.000Z",
              webViewLink: "https://drive.google.com/file/d/f1",
            },
          },
        ],
        newStartPageToken: "p1",
      };
    },
  };
}

async function syncedEngine() {
  const sync = new CalendarDriveSync({
    dataDir: tmpDir(),
    calendar: fakeCalendarConnector([event("e1", SOON)]),
    drive: fakeDriveConnector(),
    now: () => NOW,
  });
  await sync.syncCalendar({ calendarId: "primary" });
  await sync.syncDrive({});
  return sync;
}

afterEach(() => {
  delete process.env.YOY_CALENDAR_CACHE_TTL_MS;
  cache._resetInflight();
});

describe("calendar-sync-cache", () => {
  describe("cachedCalendarEvents", () => {
    it("returns null when there is no sync engine (always live)", () => {
      expect(cache.cachedCalendarEvents(null, { days: 7 })).toBeNull();
    });

    it("returns null when the mirror has never been synced", () => {
      const empty = new CalendarDriveSync({ dataDir: tmpDir(), now: () => NOW });
      expect(cache.cachedCalendarEvents(empty, { days: 7, calendarId: "primary", now: NOW })).toBeNull();
    });

    it("serves a fresh mirror with the connector event shape + cache flags", async () => {
      const sync = await syncedEngine();
      const res = cache.cachedCalendarEvents(sync, { days: 7, maxResults: 10, calendarId: "primary", now: NOW });

      expect(res).toBeTruthy();
      expect(res.success).toBe(true);
      expect(res.cached).toBe(true);
      expect(res.partial).toBe(true);
      expect(res.syncedAt).toBe(NOW);
      expect(res.events.length).toBe(1);
      expect(res.events[0].title).toBe("Meeting e1");
      expect(res.events[0].start).toBe(SOON);
      expect(res.total).toBe(1);
    });

    it("returns null once the mirror is older than the TTL (falls back to live)", async () => {
      const sync = await syncedEngine();
      const later = NOW + cache.DEFAULT_TTL_MS + 1000;
      expect(cache.cachedCalendarEvents(sync, { days: 7, calendarId: "primary", now: later })).toBeNull();
    });

    it("returns null for an unknown calendar id", async () => {
      const sync = await syncedEngine();
      expect(cache.cachedCalendarEvents(sync, { days: 7, calendarId: "other@group", now: NOW })).toBeNull();
    });

    it("YOY_CALENDAR_CACHE_TTL_MS=0 disables the cache completely", async () => {
      process.env.YOY_CALENDAR_CACHE_TTL_MS = "0";
      const sync = await syncedEngine();
      expect(cache.cachedCalendarEvents(sync, { days: 7, calendarId: "primary", now: NOW })).toBeNull();
    });
  });

  describe("cachedDriveFiles", () => {
    it("returns null without a query", async () => {
      const sync = await syncedEngine();
      expect(cache.cachedDriveFiles(sync, { query: "", now: NOW })).toBeNull();
    });

    it("serves name matches from a fresh mirror in the connector file shape", async () => {
      const sync = await syncedEngine();
      const res = cache.cachedDriveFiles(sync, {
        query: "budget",
        limit: 5,
        friendlyMime: () => "Sheet",
        now: NOW,
      });

      expect(res).toBeTruthy();
      expect(res.cached).toBe(true);
      expect(res.total).toBe(1);
      expect(res.files[0].name).toBe("Q3 budget.xlsx");
      expect(res.files[0].type).toBe("Sheet");
    });

    it("returns null when the mirror has no name match (caller goes live for fullText)", async () => {
      const sync = await syncedEngine();
      expect(cache.cachedDriveFiles(sync, { query: "zzz-no-such-file", now: NOW })).toBeNull();
    });

    it("returns null when the drive mirror is stale", async () => {
      const sync = await syncedEngine();
      const later = NOW + cache.DEFAULT_TTL_MS + 1000;
      expect(cache.cachedDriveFiles(sync, { query: "budget", now: later })).toBeNull();
    });
  });

  describe("scheduleRefresh", () => {
    it("starts one background refresh and dedupes the second call", async () => {
      const calls = { calendar: 0 };
      const sync = {
        syncCalendar: () => {
          calls.calendar++;
          return new Promise((resolve) => setTimeout(() => resolve({ mode: "incremental" }), 10));
        },
        syncDrive: () => Promise.resolve({}),
      };

      expect(cache.scheduleRefresh(sync, "calendar", { calendarId: "primary" })).toBe(true);
      expect(cache.scheduleRefresh(sync, "calendar", { calendarId: "primary" })).toBe(false);
      expect(calls.calendar).toBe(1);

      await new Promise((r) => setTimeout(r, 30));
      expect(cache.scheduleRefresh(sync, "calendar", { calendarId: "primary" })).toBe(true);
    });

    it("never throws when the engine rejects", () => {
      const sync = { syncCalendar: () => Promise.reject(new Error("boom")) };
      expect(() => cache.scheduleRefresh(sync, "calendar", { calendarId: "primary" })).not.toThrow();
    });

    it("returns false without an engine", () => {
      expect(cache.scheduleRefresh(null, "calendar", {})).toBe(false);
    });
  });

  describe("IntegrationManager wiring", () => {
    function fakeConnector(id) {
      return {
        id,
        name: id,
        connected: false,
        loadCredentials() {},
        getTools() {
          return [];
        },
        getSystemPrompt() {
          return "";
        },
      };
    }

    it("gives google-calendar + google-drive a lazy sync provider on register", () => {
      const manager = new IntegrationManager({ dataDir: tmpDir() });
      const cal = fakeConnector("gcalendar");
      const drv = fakeConnector("google-drive");

      manager.register(cal);
      manager.register(drv);

      expect(typeof cal.calendarSyncProvider).toBe("function");
      expect(typeof drv.calendarSyncProvider).toBe("function");

      const engine = cal.calendarSyncProvider();
      expect(engine).toBeTruthy();
      expect(engine.calendar).toBe(cal);
      expect(engine.drive).toBe(drv);
      // one shared engine, not one per connector
      expect(drv.calendarSyncProvider()).toBe(engine);
    });

    it("does not touch other connectors", () => {
      const manager = new IntegrationManager({ dataDir: tmpDir() });
      const gmail = fakeConnector("gmail");
      manager.register(gmail);
      expect(gmail.calendarSyncProvider).toBeUndefined();
    });
  });
});
