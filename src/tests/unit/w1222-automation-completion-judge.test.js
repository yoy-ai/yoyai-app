/**
 * w1222 — automation completion judge (goal-level success gate)
 * ──────────────────────────────────────────────────────────────────────────
 * INSTITUTIONAL GUARANTEE under test:
 *   A rung reporting success is NOT proof the caller's goal was achieved.
 *   When the caller supplies `request.goal` AND a judge is wired, a negative
 *   verdict promotes to the NEXT rung instead of returning a false success.
 *   (browser-use "completion judge" parity — finding #3, 2026-12-19.)
 *
 *   Fail-open: a judge that throws must never block a working rung — the
 *   error is reported in `judgeReason`, never swallowed. A judge is only
 *   consulted when a goal is supplied; without a goal behaviour is unchanged.
 */
const { describe, it, expect } = global;

const { AutomationOrchestrator } = require("../../runtime/automation/orchestrator.js");

/** Two-rung ladder, both wired by each test. "builtin" then "cli". */
function twoRungOrchestrator(options = {}) {
  return new AutomationOrchestrator({
    ...options,
    ladder: [
      { id: 1, key: "builtin", label: "Builtin", world: "host", needsVerification: false },
      { id: 2, key: "cli", label: "CLI", world: "host", needsVerification: false },
    ],
  });
}

describe("w1222 — completion judge", () => {
  it("does not call the judge when no goal is supplied (behaviour unchanged)", async () => {
    let judgeCalls = 0;
    const orch = twoRungOrchestrator({
      judge: () => {
        judgeCalls += 1;
        return { goalMet: false };
      },
    });
    orch.register("builtin", async () => ({ success: true, output: "done" }));

    const res = await orch.execute({ action: "click" });
    expect(res.success).toBe(true);
    expect(judgeCalls).toBe(0);
    expect(res.goalMet).toBeUndefined();
    expect(res.judgeReason).toBeUndefined();
  });

  it("returns goalMet:true when the judge confirms the goal", async () => {
    const orch = twoRungOrchestrator({
      judge: () => ({ goalMet: true, reason: "cart shows 1 item" }),
    });
    orch.register("builtin", async () => ({ success: true, output: "added" }));

    const res = await orch.execute({ action: "add to cart", goal: "add a book to the cart" });
    expect(res.success).toBe(true);
    expect(res.goalMet).toBe(true);
    expect(res.judgeReason).toBe("cart shows 1 item");
    expect(res.rung.key).toBe("builtin");
  });

  it("promotes to the next rung when the judge says the goal was NOT met", async () => {
    let calls = 0;
    const orch = twoRungOrchestrator({
      judge: () => {
        calls += 1;
        return calls === 1
          ? { goalMet: false, reason: "still on the product page" }
          : { goalMet: true, reason: "order confirmed" };
      },
    });
    orch.register("builtin", async () => ({ success: true, output: "claimed done" }));
    orch.register("cli", async () => ({ success: true, output: "really done" }));

    const res = await orch.execute({ action: "add to cart", goal: "add a book to the cart" });
    expect(res.success).toBe(true);
    expect(res.rung.key).toBe("cli");
    expect(res.escalated).toBe(1);
    expect(res.attempts[0].status).toBe("goal_unmet");
    expect(res.attempts[0].reason).toBe("still on the product page");
    expect(res.goalMet).toBe(true);
  });

  it("exhausts the ladder when every rung's goal stays unmet", async () => {
    const orch = twoRungOrchestrator({
      judge: () => ({ goalMet: false, reason: "nothing changed on the page" }),
    });
    orch.register("builtin", async () => ({ success: true }));
    orch.register("cli", async () => ({ success: true }));

    const res = await orch.execute({ action: "a", goal: "reach checkout" });
    expect(res.success).toBe(false);
    expect(res.error).toBe("nothing changed on the page");
    expect(res.attempts.every((a) => a.status === "goal_unmet")).toBe(true);
  });

  it("fails OPEN when the judge throws — a broken judge never blocks a working rung", async () => {
    const orch = twoRungOrchestrator({
      judge: () => {
        throw new Error("judge service down");
      },
    });
    orch.register("builtin", async () => ({ success: true, output: "done" }));

    const res = await orch.execute({ action: "a", goal: "anything" });
    expect(res.success).toBe(true);
    expect(res.judgeReason).toBe("judge service down");
    expect(res.goalMet).toBeUndefined();
  });

  it("setJudge(null) detaches, and request.judge:false / options.judge:false skip the judge", async () => {
    let calls = 0;
    const judge = () => {
      calls += 1;
      return { goalMet: false };
    };

    const detached = twoRungOrchestrator({ judge });
    detached.setJudge(null);
    detached.register("builtin", async () => ({ success: true }));
    expect((await detached.execute({ goal: "x" })).success).toBe(true);
    expect(calls).toBe(0);

    const perRequest = twoRungOrchestrator({ judge });
    perRequest.register("builtin", async () => ({ success: true }));
    expect((await perRequest.execute({ goal: "x", judge: false })).success).toBe(true);
    expect(calls).toBe(0);

    const perCall = twoRungOrchestrator({ judge });
    perCall.register("builtin", async () => ({ success: true }));
    expect((await perCall.execute({ goal: "x" }, { judge: false })).success).toBe(true);
    expect(calls).toBe(0);
  });

  it("accepts a { judge() } object (same normalisation as the verifier)", async () => {
    const orch = twoRungOrchestrator({
      judge: { judge: () => ({ goalMet: true, reason: "ok" }) },
    });
    orch.register("builtin", async () => ({ success: true }));

    const res = await orch.execute({ goal: "do the thing" });
    expect(res.success).toBe(true);
    expect(res.goalMet).toBe(true);
  });
});
