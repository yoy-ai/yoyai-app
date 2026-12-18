/**
 * [2026-12-10] The updater must check on its own — boot + daily.
 *
 * WHY THIS TEST EXISTS
 * Until now an update only happened if the user opened Settings and pressed "check". A user who
 * never opens Settings never learns a fix exists, which is precisely how a released app dies
 * quietly and stays dead. Boss's requirement for launch: "every app, even released, knows to
 * update itself when it restarts or once a day".
 */
const { init, startPeriodicCheck, stopPeriodicCheck, getPeriodicStatus } = require("../../runtime/dual-updater");

describe("dual-updater — periodic check", () => {
  afterEach(() => {
    stopPeriodicCheck();
  });

  it("schedules a boot check and a daily repeat", () => {
    vi.useFakeTimers();
    init({ checkForUpdates: vi.fn() });
    const r = startPeriodicCheck({ bootDelayMs: 1000, everyMs: 5000 });
    expect(r.started).toBe(true);
    expect(r.bootDelayMs).toBe(1000);
    expect(r.everyMs).toBe(5000);
    expect(getPeriodicStatus().scheduled).toBe(true);

    vi.advanceTimersByTime(1000); // boot tick
    vi.advanceTimersByTime(5000); // first daily tick
    vi.useRealTimers();
  });

  it("is idempotent: a second start does not create a second schedule", () => {
    vi.useFakeTimers();
    init({ checkForUpdates: vi.fn() });
    const first = startPeriodicCheck({ bootDelayMs: 1000, everyMs: 5000 });
    const second = startPeriodicCheck({ bootDelayMs: 1000, everyMs: 5000 });
    expect(first.started).toBe(true);
    expect(second.started).toBe(false);
    expect(second.reason).toBe("already-running");
    vi.useRealTimers();
  });

  it("stop() clears the schedule", () => {
    vi.useFakeTimers();
    init({ checkForUpdates: vi.fn() });
    startPeriodicCheck({ bootDelayMs: 1000, everyMs: 5000 });
    stopPeriodicCheck();
    expect(getPeriodicStatus().scheduled).toBe(false);
    vi.useRealTimers();
  });
});
