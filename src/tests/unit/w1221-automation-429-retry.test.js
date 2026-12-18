/**
 * W1221 — automation orchestrator: bounded 429 / rate-limit retry
 * ──────────────────────────────────────────────────────────────────────────
 * INSTITUTIONAL GUARANTEE under test:
 *   A transient 429 from a rung handler must retry the SAME rung (bounded)
 *   instead of burning the rest of the ladder. Non-429 errors must not be
 *   retried (no silent retry loops), and retries must be strictly bounded.
 *
 * Parity gap closed vs browser-use 1.0 (rate-limit retry with backoff).
 */
const { describe, it, expect } = global;

const { AutomationOrchestrator } = require("../../runtime/automation/orchestrator.js");

function mk() {
  return new AutomationOrchestrator();
}

describe("w1221 — orchestrator 429 rate-limit retry", () => {
  it("retries the same rung on a 429 and succeeds once the provider recovers", async () => {
    const orch = mk();
    let calls = 0;
    orch.register("a11y", async () => {
      calls += 1;
      if (calls < 3) {
        const e = new Error("Too Many Requests");
        e.status = 429;
        throw e;
      }
      return { success: true, output: { ok: 1 } };
    });

    const res = await orch.execute({}, { onlyRungs: ["a11y"], rateLimitBaseDelayMs: 1 });
    expect(res.success).toBe(true);
    expect(calls).toBe(3);
  });

  it("detects rate limits by message text when no status is attached", async () => {
    const orch = mk();
    let calls = 0;
    orch.register("a11y", async () => {
      calls += 1;
      if (calls === 1) throw new Error("429 Too Many Requests");
      return { success: true, output: null };
    });

    const res = await orch.execute({}, { onlyRungs: ["a11y"], rateLimitBaseDelayMs: 1 });
    expect(res.success).toBe(true);
    expect(calls).toBe(2);
  });

  it("does NOT retry a non-rate-limit error", async () => {
    const orch = mk();
    let calls = 0;
    orch.register("a11y", async () => {
      calls += 1;
      throw new Error("boom: selector not found");
    });

    const res = await orch.execute({}, { onlyRungs: ["a11y"], rateLimitBaseDelayMs: 1 });
    expect(res.success).toBe(false);
    expect(calls).toBe(1);
  });

  it("is strictly bounded: retries 2x then fails the rung (3 handler calls total)", async () => {
    const orch = mk();
    let calls = 0;
    orch.register("a11y", async () => {
      calls += 1;
      const e = new Error("rate limit");
      e.status = 429;
      throw e;
    });

    const res = await orch.execute({}, { onlyRungs: ["a11y"], rateLimitBaseDelayMs: 1 });
    expect(res.success).toBe(false);
    expect(calls).toBe(3);
  });

  it("honours rateLimitRetries: 0 (no retry, immediate escalation)", async () => {
    const orch = mk();
    let calls = 0;
    orch.register("a11y", async () => {
      calls += 1;
      const e = new Error("quota exceeded");
      e.status = 429;
      throw e;
    });

    const res = await orch.execute(
      {},
      { onlyRungs: ["a11y"], rateLimitRetries: 0, rateLimitBaseDelayMs: 1 },
    );
    expect(res.success).toBe(false);
    expect(calls).toBe(1);
  });
});
