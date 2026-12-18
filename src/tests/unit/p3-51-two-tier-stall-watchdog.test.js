/**
 * P3-51 — two-tier no-progress watchdog (model wait vs tool running)
 *
 * Boss-visible symptom 2026-10-28: "Brian 同 David 成日都冇反應".
 * Traces showed the turn dying in total silence:
 *   Brian 11:36:19 send → 11:36:21 last log line (memory_search) → 191 s of nothing
 *   Brian 11:47:31 send → 11:47:44 last log line               → 346 s of nothing
 * Both ended only when MY probe client gave up at 180 s. Nothing inside YOY fired:
 * the single-tier watchdog needed 600 s of zero progress, so a wedged provider
 * call looked exactly like a dead agent for 3-6 minutes.
 *
 * Now: 90 s of silence while waiting on the model aborts the call and lets the
 * cascade answer; 600 s while a tool is genuinely executing (tools have their own
 * caps and must never be killed by a stall timer).
 */
const { createProgressWatchdog } = require("../../runtime/sdk/progress-watchdog");

function makeLogger() {
  const lines = [];
  return { lines, warn: (m) => lines.push(m) };
}

const tick = (ms) => new Promise((r) => setTimeout(r, ms));

describe("P3-51 two-tier stall watchdog", () => {
  it("aborts a silent model wait at the idle threshold, not at 10 minutes", async () => {
    const logger = makeLogger();
    let stalled = 0;
    const wd = createProgressWatchdog({
      idleNoProgressMs: 60,
      noProgressMs: 10_000,
      intervalMs: 20,
      logger,
      isBusy: () => false,
      onStall: () => (stalled += 1),
    });
    wd.arm();
    await tick(120);
    wd.disarm();
    expect(stalled).toBe(1);
    expect(wd.isStalled()).toBe(true);
    expect(logger.lines.join(" ")).toMatch(/waiting on model/);
  });

  it("never kills a legitimately long tool run", async () => {
    const logger = makeLogger();
    let stalled = 0;
    const wd = createProgressWatchdog({
      idleNoProgressMs: 60,
      noProgressMs: 10_000,
      intervalMs: 20,
      logger,
      isBusy: () => true, // a tool is executing the whole time
      onStall: () => (stalled += 1),
    });
    wd.arm();
    await tick(120);
    wd.disarm();
    expect(stalled).toBe(0);
    expect(wd.isStalled()).toBe(false);
  });

  it("busy() throwing must not crash the watchdog", async () => {
    const logger = makeLogger();
    let stalled = 0;
    const wd = createProgressWatchdog({
      idleNoProgressMs: 60,
      noProgressMs: 10_000,
      intervalMs: 20,
      logger,
      isBusy: () => {
        throw new Error("boom");
      },
      onStall: () => (stalled += 1),
    });
    wd.arm();
    await tick(120);
    wd.disarm();
    expect(stalled).toBe(1); // treated as idle → answer the user instead of hanging
  });

  it("activity beats hold the watchdog off", async () => {
    const logger = makeLogger();
    let stalled = 0;
    const wd = createProgressWatchdog({
      idleNoProgressMs: 80,
      noProgressMs: 10_000,
      intervalMs: 20,
      logger,
      isBusy: () => false,
      onStall: () => (stalled += 1),
    });
    wd.arm();
    for (let i = 0; i < 6; i++) {
      await tick(30);
      wd.beat();
    }
    wd.disarm();
    expect(stalled).toBe(0);
  });
});
