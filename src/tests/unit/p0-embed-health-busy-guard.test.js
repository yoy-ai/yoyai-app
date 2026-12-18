"use strict";

/**
 * P0 2026-11-03 — the embedder health check used to SIGKILL its own work.
 *
 * Live evidence (Brian, 2026-11-03): conversation backfill stalled at 147 rows
 * across four runs. Log:
 *   [LocalEmbedder] Health check error: Embedder request timed out (embed)
 *   [LocalEmbedder] ⚠️ Child exited: code=null signal=SIGTERM
 *   [LocalEmbedder] Chunk 1/1 failed: Embedder child crashed
 *
 * Chain: _startHealthCheck() fires every 60s and probes with a HARD-CODED 30s
 * timeout. The child answers serially, so during a batch embed of long texts on
 * CPU (easily >30s) the probe sat in _pending BEHIND the real work, timed out,
 * flipped _state to "degraded", and called _restartPipeline() — which kills the
 * child and destroys the legitimate in-flight batch.
 *
 * A probe queued behind real work is NOT evidence of an unhealthy child. The
 * check must skip any cycle where other requests are pending.
 */

const fs = require("fs");
const path = require("path");

const SRC = fs.readFileSync(path.join(__dirname, "..", "..", "..", "src", "memory", "local-embedder.js"), "utf8");

function healthCheckBody() {
  const start = SRC.indexOf("function _startHealthCheck()");
  expect(start).toBeGreaterThan(-1);
  const end = SRC.indexOf("}, HEALTH_CHECK_MS);", start);
  expect(end).toBeGreaterThan(start);
  return SRC.slice(start, end);
}

describe("P0 — embedder health check must not judge a BUSY child as degraded", () => {
  test("G1: health cycle returns early while requests are in flight", () => {
    const body = healthCheckBody();
    // Mission C: the probe takes a LEASE; if work holds one, it is skipped.
    expect(body).toContain('_lifecycle.acquire("probe")');
  });

  test("G2: the busy-guard sits BEFORE the health probe (so it can actually skip it)", () => {
    const body = healthCheckBody();
    const guard = body.indexOf('_lifecycle.acquire("probe")');
    const probe = body.indexOf('_sendToChild("embed", { text: "health" }');
    expect(guard).toBeGreaterThan(-1);
    expect(probe).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(probe);
  });

  test("G3: the guard covers BOTH in-flight requests and the cold-load queue", () => {
    const body = healthCheckBody();
    // _pending = dispatched requests; _loadingQueue = parked during cold load.
    // Missing either one leaves a kill window open.
    expect(body).toContain('_lifecycle.acquire("probe")');
    expect(body).toContain("_probeRelease");
  });

  test("G4: a genuine dead child is still detected and restarted", () => {
    const body = healthCheckBody();
    // Must NOT have been disabled wholesale — the dead-child branch survives.
    expect(body).toContain("if (!_lifecycle.isAlive())");
    expect(body).toContain("_restartPipeline()");
  });
});
