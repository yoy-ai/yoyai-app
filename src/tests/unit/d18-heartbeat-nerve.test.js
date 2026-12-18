// D18 — YOY Link / Nerve bus / Heartbeat
// Fail-first regression tests for the D18 deep-review fixes.
//   D18-F001  heartbeat.checkCalendar "upcoming" filter was one-sided (accepted
//             every PAST event) and the notification read start.dateTime only,
//             so an all-day event (start.date) rendered "in NaN minutes".
//   D18-F003  nerve-bus _attemptRecovery reset consecutiveFailures/errorCount on
//             success but NOT recoveryAttempts -> the auto-recovery budget was a
//             LIFETIME counter, so after 2 heals a subsystem could never self-heal
//             again for the rest of the process lifetime.
const path = require("path");

const SRC = path.join(__dirname, "../../chatroom");
const { _selectUpcoming, _eventStartMs } = require(path.join(SRC, "heartbeat.js"));
const { nerveBus } = require(path.join(SRC, "nerve-bus.js"));

const MIN = 60 * 1000;
const H = 60 * MIN;

describe("D18-F001 — heartbeat calendar 'upcoming' selection", () => {
  const now = 1_700_000_000_000; // fixed clock

  it("excludes PAST events (the old one-sided filter included them)", () => {
    const evs = [
      { summary: "past", start: { dateTime: new Date(now - 3 * H).toISOString() } },
      { summary: "soon", start: { dateTime: new Date(now + 30 * MIN).toISOString() } },
    ];
    expect(_selectUpcoming(evs, now, 2 * H).map((e) => e.summary)).toEqual(["soon"]);
  });

  it("includes a FUTURE event inside the 2h window, excludes one beyond it", () => {
    const evs = [
      { summary: "in-window", start: { dateTime: new Date(now + 90 * MIN).toISOString() } },
      { summary: "too-far", start: { dateTime: new Date(now + 3 * H).toISOString() } },
    ];
    expect(_selectUpcoming(evs, now, 2 * H).map((e) => e.summary)).toEqual(["in-window"]);
  });

  it("all-day event (start.date, no dateTime) resolves to a finite time — never NaN", () => {
    const ev = { summary: "allday", start: { date: "2026-10-20" } };
    expect(Number.isFinite(_eventStartMs(ev))).toBe(true);
  });

  it("sorts ascending and drops malformed events", () => {
    const evs = [
      { summary: "b", start: { dateTime: new Date(now + 100 * MIN).toISOString() } },
      { summary: "bad" },
      { summary: "a", start: { dateTime: new Date(now + 10 * MIN).toISOString() } },
    ];
    expect(_selectUpcoming(evs, now, 2 * H).map((e) => e.summary)).toEqual(["a", "b"]);
  });
});

describe("D18-F003 — nerve-bus recovery budget resets after a successful heal", () => {
  it("a THIRD incident can still self-heal (pre-fix: attempts stayed exhausted at 2)", async () => {
    const name = "d18-test-subsys";
    let fired = 0;
    nerveBus.register(name, {
      recoveryFn: async () => {
        fired++;
        return { success: true };
      },
    });

    const burst = async (n) => {
      for (let i = 0; i < n; i++) {
        nerveBus.error(name, "boom");
        await new Promise((r) => setTimeout(r, 2));
      }
    };

    await burst(12);
    const after1 = fired;
    expect(after1).toBeGreaterThanOrEqual(1);
    // A successful heal must restore the budget (pre-fix this stayed at max).
    expect(nerveBus.getStatus(name).recoveryAttempts).toBeLessThan(2);

    await burst(12);
    const after2 = fired;
    expect(after2).toBeGreaterThan(after1);

    await burst(12);
    // Pre-fix the budget was exhausted after 2 heals, so this THIRD incident
    // produced no new recovery — the nervous system was silently dead.
    expect(fired).toBeGreaterThan(after2);
  });
});
