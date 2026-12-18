/**
 * p3-revival-sweep.test.js
 *
 * Boss 2026-12-08 01:44: "our system cascades key 1 -> 2 -> 3 -> 4, and regularly — every few minutes —
 * re-checks the earlier preference keys; whoever recovers goes back to the top of the preference list."
 *
 * The cascade was fine; the RETURN was not. The only automatic re-check was the HOURLY health poll, so a
 * recovered top-preference key stayed unused for up to an hour. This pins the 5-minute sweep:
 *
 *   1. a locked key whose own gate (quotaResetAt / cooldownUntil) has passed is re-tested
 *   2. a key still inside its gate is not touched (a probe cannot succeed, and would burn a token)
 *   3. a HEALTHY key is never probed
 *   4. a non-money error (rate limited / transient) is left to its own short cooldown
 *   5. when the probe succeeds, the key is HEALTHY again — so preference wins on the next selection
 *   6. start()/stop() own the timer, and the cadence is minutes, not the hourly poll
 */
import { describe, it, expect, vi } from "vitest";
import path from "node:path";

const { APIHealthMonitor } = require("../../runtime/sdk/api-health-monitor.js");

const KEYS = [
  { provider: "zai-coding", key: "k1-aaaaaaaaaaaa", model: "glm-5.4" },
  { provider: "zai-coding", key: "k2-bbbbbbbbbbbb", model: "glm-5.4" },
  { provider: "deepseek", key: "k3-cccccccccccc", model: "deepseek-flash" },
  { provider: "openai", key: "k4-dddddddddddd", model: "gpt-4o-mini" },
];

function freshMonitor() {
  const hm = new APIHealthMonitor({ dataDir: "/tmp/revival-" + Date.now() + "-" + Math.random(), apiKeys: KEYS });
  return hm;
}
const h = (hm, i) => hm._getOrCreateHealth(KEYS[i]);

describe("a recovered key goes back to the top of the preference list within minutes", () => {
  it("1+5. a locked key past its reset is re-tested, and a success makes it HEALTHY again", async () => {
    const hm = freshMonitor();
    hm._probeQuotaRevival = vi.fn(async () => ({ ok: true, latencyMs: 40, status: 200 }));
    const rec = h(hm, 0);
    rec.status = "dead";
    rec.errorType = "quota_exceeded";
    rec.quotaResetAt = Date.now() - 60 * 1000; // the provider said it resets a minute ago
    rec.cooldownUntil = Date.now() + 6 * 3600 * 1000; // but our own lock is still up
    rec.lastRevivalProbe = 0;

    const probed = await hm._revivalSweep();
    expect(probed).toBe(1);
    expect(hm._probeQuotaRevival).toHaveBeenCalledTimes(1);
    expect(rec.status).toBe("healthy");
    expect(rec.cooldownUntil).toBeFalsy();
  });

  it("2. a key still inside its own gate is not touched", async () => {
    const hm = freshMonitor();
    hm._probeQuotaRevival = vi.fn(async () => ({ ok: true, latencyMs: 1, status: 200 }));
    const rec = h(hm, 1);
    rec.status = "dead";
    rec.errorType = "quota_exceeded";
    rec.quotaResetAt = Date.now() + 30 * 60 * 1000; // still waiting on the provider
    rec.cooldownUntil = Date.now() + 6 * 3600 * 1000;
    const probed = await hm._revivalSweep();
    expect(probed).toBe(0);
    expect(hm._probeQuotaRevival).not.toHaveBeenCalled();
  });

  it("3. a HEALTHY key is never probed", async () => {
    const hm = freshMonitor();
    hm._probeQuotaRevival = vi.fn(async () => ({ ok: true, latencyMs: 1, status: 200 }));
    const rec = h(hm, 2);
    rec.status = "healthy";
    rec.errorType = null;
    expect(await hm._revivalSweep()).toBe(0);
    expect(hm._probeQuotaRevival).not.toHaveBeenCalled();
  });

  it("4. a rate-limited key waits for its own short cooldown, not the money sweep", async () => {
    const hm = freshMonitor();
    hm._probeQuotaRevival = vi.fn(async () => ({ ok: true, latencyMs: 1, status: 200 }));
    const rec = h(hm, 3);
    rec.status = "dead";
    rec.errorType = "rate_limited";
    rec.cooldownUntil = Date.now() - 1000;
    expect(await hm._revivalSweep()).toBe(0);
    expect(hm._probeQuotaRevival).not.toHaveBeenCalled();
  });

  it("6. the sweep runs on a minutes cadence, not the hourly poll, and stop() clears it", () => {
    const hm = freshMonitor();
    vmCompat(hm);
    expect(hm.opts.revivalSweepMs).toBe(5 * 60 * 1000);
    expect(hm.opts.pollIntervalMs).toBe(60 * 60 * 1000);
    hm.start(KEYS);
    expect(hm._revivalTimer).toBeTruthy();
    hm.stop();
    expect(hm._revivalTimer).toBeNull();
  });
});

/** the constructor does no timers of its own; start() needs nothing beyond the key list */
function vmCompat(hm) {
  hm._revivalSweep = async () => 0; // avoid real probing in the cadence test
}
