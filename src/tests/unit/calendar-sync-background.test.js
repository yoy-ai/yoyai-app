/**
 * calendar-sync-background.test.js
 * Unit tests for the periodic (LLM-free) background refresh of the
 * Calendar/Drive incremental mirror.
 *
 * Contract pinned here:
 *   - interval = clamp(cacheTtlMs()/2, 60s, 15min); env override; 0 disables
 *   - cache TTL=0 (cache off) ⇒ background refresh disabled too
 *   - a tick only touches connectors that are loaded AND connected
 *   - a sync error never throws out of a tick
 *   - start() is idempotent for the same manager; stop() clears timers
 *   - timers are unref()'d (never hold the process open)
 *
 * Run: npm test
 */

import { describe, it, expect, afterEach, vi } from "vitest";

const bg = require("../../calendar/calendar-sync-background");

function fakeManager({ calConnected = true, drvConnected = true, calId = "gcalendar" } = {}) {
  const calls = { syncCalendar: 0, syncDrive: 0 };
  const connectors = new Map();
  connectors.set(calId, { connected: calConnected, id: calId });
  connectors.set("google-drive", { connected: drvConnected, id: "google-drive" });
  const sync = {
    syncCalendar: async () => {
      calls.syncCalendar++;
      return { ok: true };
    },
    syncDrive: async () => {
      calls.syncDrive++;
      return { ok: true };
    },
  };
  return { calls, connectors, getCalendarSync: () => sync };
}

afterEach(() => {
  bg.stopCalendarSyncBackground();
  delete process.env.YOY_CALENDAR_BG_SYNC_MS;
  delete process.env.YOY_CALENDAR_CACHE_TTL_MS;
  vi.useRealTimers();
});

describe("calendar-sync-background — interval", () => {
  it("default: half the 5-min cache TTL (150s)", () => {
    expect(bg.backgroundIntervalMs()).toBe(150000);
  });

  it("env override wins, 0 = disabled", () => {
    process.env.YOY_CALENDAR_BG_SYNC_MS = "0";
    expect(bg.backgroundIntervalMs()).toBe(0);
    process.env.YOY_CALENDAR_BG_SYNC_MS = "120000";
    expect(bg.backgroundIntervalMs()).toBe(120000);
  });

  it("garbage env value falls back to the computed default", () => {
    process.env.YOY_CALENDAR_BG_SYNC_MS = "not-a-number";
    expect(bg.backgroundIntervalMs()).toBe(150000);
  });

  it("cache off (TTL=0) ⇒ background refresh off", () => {
    process.env.YOY_CALENDAR_CACHE_TTL_MS = "0";
    expect(bg.backgroundIntervalMs()).toBe(0);
  });

  it("clamped: TTL 60s → floor 60s; TTL 1h → ceiling 15min", () => {
    process.env.YOY_CALENDAR_CACHE_TTL_MS = "60000";
    expect(bg.backgroundIntervalMs()).toBe(60000);
    process.env.YOY_CALENDAR_CACHE_TTL_MS = "3600000";
    expect(bg.backgroundIntervalMs()).toBe(900000);
  });
});

describe("calendar-sync-background — tick", () => {
  it("syncs calendar + drive when both connected", async () => {
    const m = fakeManager();
    const out = await bg._tick(m);
    expect(out).toEqual({ calendar: "synced", drive: "synced" });
    expect(m.calls.syncCalendar).toBe(1);
    expect(m.calls.syncDrive).toBe(1);
  });

  it("skips a disconnected connector (never calls the API for it)", async () => {
    const m = fakeManager({ calConnected: false });
    const out = await bg._tick(m);
    expect(out).toEqual({ calendar: "skipped", drive: "synced" });
    expect(m.calls.syncCalendar).toBe(0);
    expect(m.calls.syncDrive).toBe(1);
  });

  it("accepts the legacy google-calendar connector id", async () => {
    const m = fakeManager({ calId: "google-calendar" });
    const out = await bg._tick(m);
    expect(out.calendar).toBe("synced");
    expect(m.calls.syncCalendar).toBe(1);
  });

  it("a throwing sync is reported as error and never rejects", async () => {
    const m = fakeManager();
    m.getCalendarSync = () => ({
      syncCalendar: async () => {
        throw new Error("quota");
      },
      syncDrive: async () => {
        throw new Error("quota");
      },
    });
    const out = await bg._tick(m);
    expect(out).toEqual({ calendar: "error", drive: "error" });
  });

  it("no manager / no sync engine → skipped, no throw", async () => {
    expect(await bg._tick(null)).toEqual({ calendar: "skipped", drive: "skipped" });
    expect(await bg._tick({})).toEqual({ calendar: "skipped", drive: "skipped" });
    expect(await bg._tick({ getCalendarSync: () => null })).toEqual({
      calendar: "skipped",
      drive: "skipped",
    });
  });
});

describe("calendar-sync-background — lifecycle", () => {
  it("intervalMs 0 = disabled: no timer, tick still callable", async () => {
    const m = fakeManager();
    const h = bg.startCalendarSyncBackground({ manager: m, intervalMs: 0 });
    expect(h.timer).toBeNull();
    expect(h.intervalMs).toBe(0);
    const out = await h.tick();
    expect(out.calendar).toBe("synced");
  });

  it("idempotent for the same manager", () => {
    const m = fakeManager();
    const h1 = bg.startCalendarSyncBackground({ manager: m, intervalMs: 60000 });
    const h2 = bg.startCalendarSyncBackground({ manager: m, intervalMs: 60000 });
    expect(h2).toBe(h1);
    expect(bg.activeHandle()).toBe(h1);
  });

  it("timers are unref()'d so they never hold the process open", () => {
    const m = fakeManager();
    const h = bg.startCalendarSyncBackground({ manager: m, intervalMs: 60000 });
    expect(h.timer).toBeTruthy();
    expect(typeof h.timer.unref).toBe("function");
    // Node exposes hasRef(); unref'd timers report false
    expect(h.timer.hasRef()).toBe(false);
  });

  it("warms once after FIRST_TICK_MS then ticks on the interval", async () => {
    vi.useFakeTimers();
    const m = fakeManager();
    bg.startCalendarSyncBackground({ manager: m, intervalMs: 60000 });

    await vi.advanceTimersByTimeAsync(bg.FIRST_TICK_MS);
    expect(m.calls.syncCalendar).toBe(1); // warm-up tick

    await vi.advanceTimersByTimeAsync(60000);
    expect(m.calls.syncCalendar).toBe(2); // interval tick
  });

  it("stop() clears both timers", async () => {
    vi.useFakeTimers();
    const m = fakeManager();
    const h = bg.startCalendarSyncBackground({ manager: m, intervalMs: 60000 });
    h.stop();
    expect(h.timer).toBeNull();
    expect(h.firstTimer).toBeNull();
    expect(bg.activeHandle()).toBeNull();

    await vi.advanceTimersByTimeAsync(120000);
    expect(m.calls.syncCalendar).toBe(0);
  });

  it("overlap guard: a tick already running reports busy", async () => {
    const m = fakeManager();
    const h = bg.startCalendarSyncBackground({ manager: m, intervalMs: 0 });
    let release;
    const p = new Promise((r) => (release = r));
    m.getCalendarSync = () => ({
      syncCalendar: async () => {
        await p;
        return { ok: true };
      },
      syncDrive: async () => ({ ok: true }),
    });
    const first = h.tick();
    const second = await h.tick();
    expect(second).toEqual({ calendar: "busy", drive: "busy" });
    release();
    await first;
  });
});
