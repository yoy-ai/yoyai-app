/**
 * P3-52 — recall budget: a stalled memory window must never freeze the turn
 *
 * Boss 2026-10-28 21:45: "Brian 同 David 完全傻咗，成日都冇反應."
 * Traces: the recall window (`Promise.all([gsCompression, memoryRecall,
 * lessonSearch])`) was unbounded AND ran before the progress watchdog existed.
 * Brian 12:15:39 → 12:19:30 = 231 s of silence, no log, no cascade; only the
 * client disconnecting ended it.
 *
 * Recall is an optimisation. It now gets a budget: past it, the turn answers
 * with the context that is ready and logs what it skipped.
 */
const { withBudget } = require("../../runtime/sdk/recall-budget");

const tick = (ms) => new Promise((r) => setTimeout(r, ms));

describe("P3-52 recall budget", () => {
  it("returns the value when recall finishes inside the budget", async () => {
    const res = await withBudget(Promise.resolve("context"), 500);
    expect(res.timedOut).toBe(false);
    expect(res.value).toBe("context");
  });

  it("releases the turn when recall stalls past the budget", async () => {
    const stall = new Promise(() => {}); // never resolves — the 231 s hang
    const t0 = Date.now();
    const res = await withBudget(stall, 60);
    expect(res.timedOut).toBe(true);
    expect(Date.now() - t0).toBeLessThan(1000); // released on budget, not on the stall
  });

  it("a recall rejection is data, not a thrown turn", async () => {
    const res = await withBudget(Promise.reject(new Error("embedder wedged")), 500);
    expect(res.timedOut).toBe(false);
    expect(res.error).toBeInstanceOf(Error);
    expect(res.error.message).toBe("embedder wedged");
  });

  it("a late rejection after timeout is reported, never unhandled", async () => {
    const seen = [];
    const slowFail = new Promise((_, reject) => setTimeout(() => reject(new Error("late boom")), 40));
    const res = await withBudget(slowFail, 10, (ms, err) => seen.push(err.message));
    expect(res.timedOut).toBe(true);
    await tick(120);
    expect(seen).toEqual(["late boom"]);
  });

  it("budget 0 disables the guard (explicit opt-out)", async () => {
    const res = await withBudget(Promise.resolve(7), 0);
    expect(res.timedOut).toBe(false);
    expect(res.value).toBe(7);
  });
});
