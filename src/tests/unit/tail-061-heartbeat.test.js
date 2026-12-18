import { describe, it, expect, vi, afterEach } from "vitest";

const { Heartbeat, _selectUpcoming, _eventStartMs } = require("../../chatroom/heartbeat.js");

const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 9, 18, 0, 0, 0);

describe("TAIL-061 heartbeat upcoming window", () => {
  it("_eventStartMs reads dateTime or date and rejects junk", () => {
    expect(_eventStartMs({ start: { dateTime: "2026-10-18T01:00:00Z" } })).toBe(NOW + HOUR);
    expect(_eventStartMs({ start: { date: "2026-10-18" } })).toBe(Date.UTC(2026, 9, 18));
    expect(Number.isFinite(_eventStartMs({}))).toBe(false);
    expect(Number.isFinite(_eventStartMs(null))).toBe(false);
    expect(Number.isFinite(_eventStartMs({ start: {} }))).toBe(false);
    expect(Number.isFinite(_eventStartMs({ start: { dateTime: "not-a-date" } }))).toBe(false);
  });

  it("never reports an already-finished event as upcoming", () => {
    const past = { start: { dateTime: new Date(NOW - HOUR).toISOString() } };
    const soon = { start: { dateTime: new Date(NOW + HOUR).toISOString() } };
    const later = { start: { dateTime: new Date(NOW + 5 * HOUR).toISOString() } };

    expect(_selectUpcoming([past, soon, later], NOW, 2 * HOUR)).toEqual([soon]);

    // Documents the defect this guards: the old formula had no lower bound.
    const oldFormula = (startMs) => startMs - NOW < 2 * HOUR;
    expect(oldFormula(NOW - HOUR)).toBe(true);
  });

  it("all-day events yield a real minute count instead of NaN", () => {
    const allDay = { start: { date: "2026-10-18" } };
    const startMs = _eventStartMs(allDay);
    expect(Number.isFinite(startMs)).toBe(true);
    expect(Math.round((startMs - Date.UTC(2026, 9, 17, 23, 0, 0)) / 60000)).toBe(60);
  });
});

describe("TAIL-061 heartbeat lifecycle", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("stop() releases the interval so no handle lingers", () => {
    vi.useFakeTimers();
    const heartbeat = new Heartbeat(null);
    heartbeat.runChecks = async () => {};

    heartbeat.start(60000);
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    heartbeat.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a rejected check cannot surface as an unhandled rejection", async () => {
    const heartbeat = new Heartbeat(null);
    heartbeat.runChecks = async () => {
      throw new Error("boom");
    };

    const seen = [];
    const onUnhandled = (err) => seen.push(err);
    process.on("unhandledRejection", onUnhandled);

    heartbeat.start(600000);
    await new Promise((resolve) => setTimeout(resolve, 60));
    heartbeat.stop();
    process.off("unhandledRejection", onUnhandled);

    expect(seen).toEqual([]);
  });
});
