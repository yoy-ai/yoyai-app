/**
 * W140 guard — "every N days / N weeks" must NOT silently degrade to daily.
 *
 * HISTORY (why this test exists): task `mvntggky-te7i7one` was labelled
 * "every 30 days at 9am Apple Sign-In secret 到期檢查" but the live store at
 * ~/YOY/Brian/profile/tasks/system/scheduled.json held intervalMs = 86400000
 * (exactly 1 day) and ~/.yoy-scheduler-diag.log proved it really fired daily.
 *
 * ROOT CAUSE: _parseScheduleText() only had `every N min` and `every N hour`
 * patterns. Any day/week phrasing matched neither and fell through to the
 * `else { intervalMs = 86400000 }` default — so the *default* silently became
 * a wrong answer instead of a fallback. Not specific to that one job.
 *
 * These cases pin the units AND the pre-existing minute/hour behaviour so the
 * fix cannot be "achieved" by breaking the cases that already worked.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { TaskScheduler } = require("../../runtime/scheduler/index.js");

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

let scheduler;
let dataDir;

beforeAll(() => {
  // Isolated data dir: the real constructor wires a TaskStore + a 10s store-watch
  // interval. Pointing it at a temp dir keeps the test off the live task store.
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "w140-sched-"));
  scheduler = new TaskScheduler({ dataDir });
});

afterAll(() => {
  try {
    scheduler?.stop?.();
  } catch {
    /* not started */
  }
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});

/** Parse through the real method — no reimplementation of the regex here. */
function parse(text) {
  return scheduler._parseScheduleText(text);
}

describe("W140 — day/week interval units", () => {
  it('parses "every 30 days at 9am" as 30 days (the live regression)', () => {
    const p = parse("every 30 days at 9am");
    expect(p.type).toBe("recurring");
    expect(p.intervalMs).toBe(30 * DAY);
    expect(p.intervalMs).not.toBe(DAY); // the exact shape of the old bug
    expect(p.timeOfDay).toBe("09:00");
  });

  it("parses the real shipped label with the Chinese suffix", () => {
    const p = parse("every 30 days at 9am Apple Sign-In secret 到期檢查");
    expect(p.type).toBe("recurring");
    expect(p.intervalMs).toBe(30 * DAY);
  });

  it('parses "every 1 day" / "every 2 days"', () => {
    expect(parse("every 1 day at 9am").intervalMs).toBe(DAY);
    expect(parse("every 2 days at 9am").intervalMs).toBe(2 * DAY);
    expect(parse("every 3 days").intervalMs).toBe(3 * DAY);
  });

  it('parses weeks: "every 2 weeks" = 14 days, and the wk abbreviation', () => {
    expect(parse("every 2 weeks at 9am").intervalMs).toBe(2 * WEEK);
    expect(parse("every 1 week").intervalMs).toBe(WEEK);
    expect(parse("every 3 wk at 9am").intervalMs).toBe(3 * WEEK);
  });

  it("does not let a day count leak into the hour unit", () => {
    // "every 30 days" must not be read as "every 30 h" (both contain a number).
    expect(parse("every 30 days at 9am").intervalMs).toBe(30 * DAY);
    expect(parse("every 30 days at 9am").intervalMs).not.toBe(30 * HOUR);
  });
});

describe("W140 — no regression on the units that already worked", () => {
  it("keeps minute units", () => {
    expect(parse("every 30 minutes").intervalMs).toBe(30 * MIN);
    expect(parse("every 5 min").intervalMs).toBe(5 * MIN);
  });

  it("keeps hour units", () => {
    expect(parse("every 4 hours").intervalMs).toBe(4 * HOUR);
    expect(parse("every 2 hr").intervalMs).toBe(2 * HOUR);
  });

  it("still defaults to daily when no unit is given", () => {
    expect(parse("daily at 9am").intervalMs).toBe(DAY);
    expect(parse("every morning at 8am").intervalMs).toBe(DAY);
  });

  it("keeps the day-of-week path intact", () => {
    const p = parse("every Monday at 9am");
    expect(p.type).toBe("recurring");
    expect(p.dayOfWeek).toBeDefined();
  });
});
