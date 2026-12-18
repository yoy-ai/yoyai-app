/**
 * c766 — zero-token balance probe (Brian, 2026-11-08)
 *
 * Boss: "if a key has no quota / no credit, can we detect it WITHOUT sending
 * messages and WITHOUT wasting tokens?"
 *
 * These tests prove the probe layer reads a provider's free ACCOUNT endpoint
 * (no completions => zero token cost), normalises the answer into a single
 * shape, and degrades to null instead of ever claiming a drained key is funded.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import balanceFamily from "../../runtime/sdk/api-health-monitor-balance-family.js";

const { _probeBalance, _balDeepSeek, _balMoonshot, _balOpenRouter, _fmtMoney } = balanceFamily;

function stubFetch(payload, status = 200) {
  const fn = vi.fn(async () => ({
    status,
    ok: status >= 200 && status < 300,
    headers: { get: () => null },
    text: async () => JSON.stringify(payload),
  }));
  global.fetch = fn;
  return fn;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("c766 balance probe — zero-token credit visibility", () => {
  it("DeepSeek /user/balance — funded account reports currency + amount", async () => {
    const f = stubFetch({
      is_available: true,
      balance_infos: [{ currency: "CNY", total_balance: "12.34", granted_balance: "10.00", topped_up_balance: "2.34" }],
    });
    const r = await _balDeepSeek("sk-test", null, 5000);
    expect(r.funded).toBe(true);
    expect(r.exhausted).toBe(false);
    expect(r.balanceValue).toBeCloseTo(12.34, 5);
    expect(r.balanceText).toContain("12.34");
    expect(r.source).toBe("deepseek:/user/balance");
    // The whole point: a GET to an ACCOUNT endpoint, never a completion.
    expect(f.mock.calls[0][0]).toContain("/user/balance");
    expect(f.mock.calls[0][0]).not.toContain("chat/completions");
  });

  it("DeepSeek — zero balance is reported as exhausted", async () => {
    stubFetch({ is_available: false, balance_infos: [{ currency: "CNY", total_balance: "0.00" }] });
    const r = await _balDeepSeek("sk-test", null, 5000);
    expect(r.exhausted).toBe(true);
    expect(r.funded).toBe(false);
  });

  it("OpenRouter /credits — remaining = total_credits - total_usage", async () => {
    stubFetch({ data: { total_credits: 10, total_usage: 10 } });
    const r = await _balOpenRouter("sk-or", null, 5000);
    expect(r.balanceValue).toBe(0);
    expect(r.exhausted).toBe(true);
    expect(r.currency).toBe("USD");
  });

  it("OpenRouter — partially used credits report the remainder", async () => {
    stubFetch({ data: { total_credits: 10, total_usage: 2.5 } });
    const r = await _balOpenRouter("sk-or", null, 5000);
    expect(r.balanceValue).toBe(7.5);
    expect(r.funded).toBe(true);
  });

  it("Moonshot — falls through .ai to .cn base when the first is unreachable", async () => {
    let call = 0;
    global.fetch = vi.fn(async (url) => {
      call += 1;
      const ok = String(url).includes("moonshot.cn");
      return {
        status: ok ? 200 : 404,
        ok,
        headers: { get: () => null },
        text: async () => (ok ? JSON.stringify({ data: { available_balance: 5.5 } }) : "{}"),
      };
    });
    const r = await _balMoonshot("sk-ms", null, null, 5000);
    expect(call).toBeGreaterThan(1);
    expect(r.balanceValue).toBeCloseTo(5.5, 5);
  });

  it("network failure returns null instead of a false positive", async () => {
    global.fetch = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    const r = await _balDeepSeek("sk-test", null, 5000);
    expect(r).toBeNull();
  });

  it("HTTP 401 (bad key) returns null — never invents a balance", async () => {
    stubFetch({ error: "unauthorized" }, 401);
    const r = await _balDeepSeek("sk-bad", null, 5000);
    expect(r).toBeNull();
  });

  it("providers without a free balance endpoint return null (no wasted call)", async () => {
    const f = stubFetch({});
    const r = await _probeBalance.call({ opts: {} }, "openai", "sk-x", {}, null);
    expect(r).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });

  it("_probeBalance dispatches deepseek through the host context", async () => {
    stubFetch({ is_available: true, balance_infos: [{ currency: "CNY", total_balance: "3.00" }] });
    const r = await _probeBalance.call({ opts: { balanceTimeoutMs: 5000 } }, "deepseek", "sk-x", {}, null);
    expect(r.balanceValue).toBeCloseTo(3, 5);
  });

  it("_fmtMoney formats sub-dollar amounts with 3 decimals", () => {
    expect(_fmtMoney(0.42, "USD")).toBe("$0.420");
    expect(_fmtMoney(12.34, "USD")).toBe("$12.34");
    expect(_fmtMoney(null, "USD")).toBeNull();
  });
});
