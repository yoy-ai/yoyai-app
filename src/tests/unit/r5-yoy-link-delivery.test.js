// r5-yoy-link-delivery — confirmed-delivery guard for desktop→phone control frames.
// Root cause 2026-10-24: relay.yoyai.io /api/send answers HTTP 200 {sent:0} for ANY
// token (live verified with a garbage token), so a dropped token_rotated/registered_ok
// looked like success and the phone stalled on the connection gate forever.
import { describe, test, expect, vi, afterEach } from "vitest";
import { createRequire } from "module";

const nodeRequire = createRequire(import.meta.url);
const { deliverConfirmed } = nodeRequire("../../chatroom/yoy-link-delivery.js");

const ok = (sent, phones = 1) => ({ json: async () => ({ sent, phones }) });

afterEach(() => {
  vi.restoreAllMocks();
});

describe("r5 deliverConfirmed", () => {
  test("acks immediately when the relay reports sent>=1 (no retry)", async () => {
    const f = vi.fn(async () => ok(1));
    global.fetch = f;
    const r = await deliverConfirmed("roomA", { type: "registered_ok" }, "registered_ok", { delayMs: 1 });
    expect(r).toEqual({ ok: true, sent: 1, phones: 1, attempts: 1 });
    expect(f).toHaveBeenCalledTimes(1);
  });

  test("retries while sent=0 and succeeds on a later attempt", async () => {
    let n = 0;
    global.fetch = vi.fn(async () => ok(++n >= 3 ? 2 : 0, n >= 3 ? 2 : 0));
    const r = await deliverConfirmed("roomA", { type: "token_rotated" }, "token_rotated", {
      attempts: 4,
      delayMs: 1,
    });
    expect(r.ok).toBe(true);
    expect(r.sent).toBe(2);
    expect(r.attempts).toBe(3);
  });

  test("HTTP 200 with sent:0 forever is NOT success — gives up and reports", async () => {
    global.fetch = vi.fn(async () => ok(0, 0));
    const r = await deliverConfirmed("deadroom", { type: "registered_ok" }, "registered_ok", {
      attempts: 2,
      delayMs: 1,
    });
    expect(r.ok).toBe(false);
    expect(r.sent).toBe(0);
    expect(r.attempts).toBe(2);
  });

  test("transport errors are retried, not swallowed", async () => {
    let n = 0;
    global.fetch = vi.fn(async () => {
      if (++n < 2) throw new Error("ECONNRESET");
      return ok(1);
    });
    const r = await deliverConfirmed("roomA", "raw-body", "raw", { attempts: 3, delayMs: 1 });
    expect(r.ok).toBe(true);
    expect(n).toBe(2);
  });

  test("string payload is passed through verbatim (envelope frames)", async () => {
    const body = JSON.stringify({ text: JSON.stringify({ yoyControl: true, type: "token_rotated" }) });
    global.fetch = vi.fn(async (_u, o) => {
      expect(o.body).toBe(body);
      return ok(1);
    });
    const r = await deliverConfirmed("roomA", body, "token_rotated", { delayMs: 1 });
    expect(r.ok).toBe(true);
  });
});
