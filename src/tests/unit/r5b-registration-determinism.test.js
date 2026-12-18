// r5b-registration-determinism — registered_ok must reach a PHONE, not just a room.
// Root cause 2026-10-24 18:35 (live measurement, mission m-chatlink-rnd-20261024):
//   P5 pairing E2E passed only 1 of 3 runs. The phone is still migrating to the
//   fresh room when registered_ok is posted; the relay answers sent:1 for a room
//   whose only member is the desktop session, so the retry loop declared victory
//   and the phone sat on the connection gate with yoy-registered=null.
// Guarded behaviour:
//   G1 handshake frames need phones>=1 (sent:1/phones:0 is NOT success)
//   G2 a late phone still gets the frame — re-post waves run after the loop
//   G3 token_rotated does NOT blindly repeat on success (no reconnect churn)
import { describe, test, expect, vi, afterEach } from "vitest";
import { createRequire } from "module";

const nodeRequire = createRequire(import.meta.url);
const { deliverConfirmed } = nodeRequire("../../chatroom/yoy-link-delivery.js");

const ok = (sent, phones) => ({ json: async () => ({ sent, phones }) });

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("r5b registration determinism", () => {
  test("G1: sent=1 with phones=0 is NOT success for registered_ok — keeps retrying", async () => {
    let n = 0;
    global.fetch = vi.fn(async () => (++n < 3 ? ok(1, 0) : ok(1, 1)));
    const r = await deliverConfirmed("roomA", { type: "registered_ok" }, "registered_ok", {
      attempts: 4,
      delayMs: 1,
    });
    expect(r.ok).toBe(true);
    expect(r.attempts).toBe(3);
    expect(r.phones).toBe(1);
  });

  test("G1b: sent=1/phones=0 forever reports failure (phone never joined)", async () => {
    global.fetch = vi.fn(async () => ok(1, 0));
    const r = await deliverConfirmed("roomA", { type: "registered_ok" }, "registered_ok", {
      attempts: 2,
      delayMs: 1,
    });
    expect(r.ok).toBe(false);
    expect(r.phones).toBe(0);
  });

  test("G2: repeat waves re-post registered_ok after the retry loop bails", async () => {
    vi.useFakeTimers();
    let calls = 0;
    global.fetch = vi.fn(async () => {
      calls++;
      return calls <= 1 ? ok(0, 0) : ok(1, 1);
    });
    const p = deliverConfirmed("roomA", { type: "registered_ok" }, "registered_ok", {
      attempts: 1,
      delayMs: 1,
    });
    await vi.advanceTimersByTimeAsync(10);
    const r = await p;
    expect(r.ok).toBe(false); // loop bailed…
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(2000); // …+1.5s wave fires
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(4000); // +3.5s / +6s waves
    expect(calls).toBeGreaterThanOrEqual(3);
  });

  test("G3: token_rotated success does NOT spawn repeat waves (no reconnect churn)", async () => {
    vi.useFakeTimers();
    const env = JSON.stringify({ text: JSON.stringify({ yoyControl: true, type: "token_rotated" }) });
    let calls = 0;
    global.fetch = vi.fn(async () => {
      calls++;
      return ok(1, 1);
    });
    await deliverConfirmed("roomA", env, "token_rotated", { delayMs: 1 });
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(8000);
    expect(calls).toBe(1);
  });

  test("G4: explicit requirePhones:false restores legacy sent-only semantics", async () => {
    global.fetch = vi.fn(async () => ok(1, 0));
    const r = await deliverConfirmed("roomA", { type: "topics_snapshot" }, "topics_snapshot", {
      attempts: 3,
      delayMs: 1,
      requirePhones: false,
    });
    expect(r.ok).toBe(true);
    expect(r.attempts).toBe(1);
  });
});
