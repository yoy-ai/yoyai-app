// BUG-J regression — "every N days / every N weeks" must not degrade to daily.
// Live defect that triggered this: task mvntggky-te7i7one labelled
// "every 30 days at 9am" stored intervalMs = 86400000 (= exactly 1 day).
// Root cause was TWO gaps: (1) _parseScheduleText had no day/week unit and fell
// through to `86400000 // default: daily`; (2) the recurring *gate* regex did not
// accept "every N weeks" at all, so it parsed as a one-shot with no interval.
const { TaskScheduler } = require("../../runtime/scheduler/index.js");

const DAY = 86400000;
const parse = (text) => Object.create(TaskScheduler.prototype)._parseScheduleText(text);

describe("BUG-J — every N days/weeks cadence", () => {
  test("'every 30 days at 9am' -> 30 days, recurring (was 1 day)", () => {
    const p = parse("every 30 days at 9am");
    expect(p.type).toBe("recurring");
    expect(p.intervalMs).toBe(30 * DAY);
  });

  test("'every 7 days at 8am' -> 7 days, recurring", () => {
    const p = parse("every 7 days at 8am");
    expect(p.type).toBe("recurring");
    expect(p.intervalMs).toBe(7 * DAY);
  });

  test("'every 2 weeks at 9am' -> 14 days, recurring (was one-shot w/ undefined)", () => {
    const p = parse("every 2 weeks at 9am");
    expect(p.type).toBe("recurring");
    expect(p.intervalMs).toBe(14 * DAY);
  });

  test("'every 3 days at 6pm' -> 3 days, recurring", () => {
    const p = parse("every 3 days at 6pm");
    expect(p.type).toBe("recurring");
    expect(p.intervalMs).toBe(3 * DAY);
  });

  // guards — these must NOT change
  test("'every 30 minutes' stays 30 min", () => {
    expect(parse("every 30 minutes").intervalMs).toBe(30 * 60000);
  });
  test("'every 2 hours' stays 2 hours", () => {
    expect(parse("every 2 hours").intervalMs).toBe(2 * 3600000);
  });
  test("'check my email every morning at 9am' stays daily (default)", () => {
    const p = parse("check my email every morning at 9am");
    expect(p.type).toBe("recurring");
    expect(p.intervalMs).toBe(DAY);
  });
  test("'every Monday at 9am' stays a daily tick w/ day filter", () => {
    const p = parse("every Monday at 9am");
    expect(p.type).toBe("recurring");
    expect(p.intervalMs).toBe(DAY);
    expect(p.dayOfWeek).toBe(1);
  });
});
