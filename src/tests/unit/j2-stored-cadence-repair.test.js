// BUG-J part 2 — the parser fix (6a3f67917) was NOT enough to stop the live defect.
//
// Two extra gaps proven on the real store
// (~/YOY/Brian/profile/tasks/system/scheduled.json, read 2026-10-27 07:17 AEDT):
//   mvntggky-te7i7one  message "every 30 days at 9am ..."
//     intervalMs = 86400000   <-- persisted BEFORE the parser fix; stays wrong forever
//     nextFireAt = 1793052000000 = 2026-10-27 09:00 AEDT  <-- fires the same day
//
// Gap A: already-persisted rows are never re-derived from their own text
//        -> _repairStoredCadence() at restore time.
// Gap B: _nextFireTime() ignored the interval magnitude for >=1 day + timeOfDay
//        cadences (always "+1 day"), so even a correct intervalMs re-armed daily
//        -> step forward by the real cadence instead of 1 day.
const { TaskScheduler } = require("../../runtime/scheduler/index.js");

const DAY = 86400000;
const proto = () => Object.create(TaskScheduler.prototype);

// A time of day that is ALREADY PAST today — whatever the wall clock says.
// A hard-coded "00:05" is only in the past after 00:05, so a run between 00:00
// and 00:05 took the "still ahead" branch instead of the rollover branch and
// the assertion flipped (days ≈ 0.0016 instead of ≈ 30). The test was
// time-of-day flaky; this helper removes the dependency entirely.
const pastTimeOfDay = () => {
  const d = new Date();
  const mins = Math.max(0, d.getHours() * 60 + d.getMinutes() - 1);
  const hh = String(Math.floor(mins / 60)).padStart(2, "0");
  const mm = String(mins % 60).padStart(2, "0");
  return `${hh}:${mm}`;
};

describe("BUG-J part 2A — _nextFireTime honours multi-day cadences", () => {
  test("30-day cadence does NOT collapse to 'tomorrow at 9am'", () => {
    // pastTimeOfDay() is always already past, so the rollover branch is exercised.
    const next = proto()._nextFireTime(30 * DAY, pastTimeOfDay());
    const days = (next - Date.now()) / DAY;
    expect(days).toBeGreaterThan(29);
    expect(days).toBeLessThan(31);
  });

  test("7-day cadence rolls forward 7 days, not 1", () => {
    const days = (proto()._nextFireTime(7 * DAY, pastTimeOfDay()) - Date.now()) / DAY;
    expect(days).toBeGreaterThan(6);
    expect(days).toBeLessThan(8);
  });

  test("daily cadence is unchanged (still rolls to the very next occurrence, <=1 day)", () => {
    // Today's pastTimeOfDay() already passed, so a daily task rolls to TOMORROW
    // at that time — just under 1 day away. <=1 day proves the 1-day rollover
    // did not get inflated by the multi-day fix.
    const days = (proto()._nextFireTime(DAY, pastTimeOfDay()) - Date.now()) / DAY;
    expect(days).toBeGreaterThan(0);
    expect(days).toBeLessThanOrEqual(1);
  });

  test("sub-day cadence is unchanged (pure interval)", () => {
    const delta = proto()._nextFireTime(30 * 60000, null) - Date.now();
    expect(delta).toBeGreaterThan(29 * 60000);
    expect(delta).toBeLessThan(31 * 60000);
  });
});

describe("BUG-J part 2B — repair of rows already on disk", () => {
  const liveRow = () => ({
    id: "mvntggky-te7i7one",
    type: "recurring",
    active: true,
    intervalMs: DAY, // exactly the wrong value found on disk
    timeOfDay: "09:00",
    dayOfWeek: null,
    nextFireAt: Date.now() + 2 * 3600000, // 2026-10-27 09:00 — fires today
    message: "every 30 days at 9am Apple Sign-In secret 到期檢查（YOY，45 日內自動續期）",
  });

  test("live row: intervalMs 1d -> 30d and next fire moves ~30 days out", () => {
    const task = liveRow();
    const patch = proto()._repairStoredCadence(task);
    expect(patch).toBeTruthy();
    expect(patch.intervalMs).toBe(30 * DAY);
    // must NOT fire in 2h just because a repair happened
    expect((patch.nextFireAt - Date.now()) / DAY).toBeGreaterThan(29);
    // in-place, so the restore loop arms the corrected cadence
    expect(task.intervalMs).toBe(30 * DAY);
    expect(task.nextFireAt).toBe(patch.nextFireAt);
  });

  test("weeks are converted to days", () => {
    const patch = proto()._repairStoredCadence({
      type: "recurring",
      intervalMs: DAY,
      timeOfDay: "09:00",
      message: "every 2 weeks at 9am backup check",
    });
    expect(patch.intervalMs).toBe(14 * DAY);
  });

  // ---- guards: must never rewrite a job that is already right ----
  test("correct row is left untouched", () => {
    expect(
      proto()._repairStoredCadence({
        type: "recurring",
        intervalMs: 30 * DAY,
        timeOfDay: "09:00",
        message: "every 30 days at 9am Apple Sign-In secret",
      }),
    ).toBeNull();
  });

  test("plain 'daily at 9am' is not treated as a multi-day cadence", () => {
    expect(
      proto()._repairStoredCadence({
        type: "recurring",
        intervalMs: DAY,
        timeOfDay: "09:00",
        message: "daily at 9am Check support inbox",
      }),
    ).toBeNull();
  });

  test("'every 30 minutes' is not upgraded to days", () => {
    expect(
      proto()._repairStoredCadence({
        type: "recurring",
        intervalMs: 1800000,
        message: "every 30 minutes autonomous work loop",
      }),
    ).toBeNull();
  });

  test("one-shot tasks are never touched", () => {
    expect(
      proto()._repairStoredCadence({
        type: "one-shot",
        intervalMs: DAY,
        message: "every 30 days at 9am",
      }),
    ).toBeNull();
  });

  test("'every 1 day' is not a repair case (already daily)", () => {
    expect(
      proto()._repairStoredCadence({
        type: "recurring",
        intervalMs: DAY,
        timeOfDay: "09:00",
        message: "every 1 day at 9am",
      }),
    ).toBeNull();
  });
});
