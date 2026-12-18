/**
 * resilient-fetch-retry-budget.test.js
 *
 * Why this test exists: commit 45d4d29ca widened the provider retry window (400/800ms ×3 → 1.5/3/6/12s ×5) to ride out
 * a slow uplink. The fix-doctrine audit rightly rejected it as a symptom-level change, because it named no test and no
 * root cause. The root cause of the silent turn is row 54 (persistence owned by a DOM path) and is NOT fixed here.
 *
 * This test pins what the change actually is — a mitigation with a bounded, increasing retry budget — so that nobody
 * can later "improve" it into an unbounded wait, and so the difference between mitigation and fix stays visible.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const MOD = "../../runtime/sdk/resilient-fetch.js";

describe("resilientFetch retry budget (mitigation for row 54)", () => {
  let calls;

  beforeEach(() => {
    calls = 0;
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("retries a transient transport error, then succeeds", async () => {
    const { resilientFetch } = await import(MOD);
    const err = Object.assign(new Error("fetch failed"), { cause: { code: "ETIMEDOUT" } });
    global.fetch = vi.fn(async () => {
      calls += 1;
      if (calls < 3) throw err;
      return { ok: true, status: 200 };
    });

    const p = resilientFetch("https://example.invalid/v1/chat", {}, 5);
    // drain the two backoffs (1.5s, 3s)
    await vi.advanceTimersByTimeAsync(10_000);
    const res = await p;

    expect(calls).toBe(3);
    expect(res.status).toBe(200);
  });

  it("gives up after the attempt budget and rethrows the real error", async () => {
    const { resilientFetch } = await import(MOD);
    const err = Object.assign(new Error("fetch failed"), { cause: { code: "ETIMEDOUT" } });
    global.fetch = vi.fn(async () => {
      calls += 1;
      throw err;
    });

    const p = resilientFetch("https://example.invalid/v1/chat", {}, 3);
    p.catch(() => {}); // avoid unhandled rejection while timers advance
    await vi.advanceTimersByTimeAsync(30_000);

    await expect(p).rejects.toThrow(/fetch failed/);
    expect(calls).toBe(3); // bounded: exactly the budget, never a hot loop
  });

  it("does NOT retry a non-transient error (bad request must fail fast)", async () => {
    const { resilientFetch } = await import(MOD);
    global.fetch = vi.fn(async () => {
      calls += 1;
      const e = new Error("400 Bad Request");
      e.code = "ERR_BAD_REQUEST";
      throw e;
    });

    await expect(resilientFetch("https://example.invalid/v1/chat", {}, 5)).rejects.toThrow(/400/);
    expect(calls).toBe(1);
  });
});
