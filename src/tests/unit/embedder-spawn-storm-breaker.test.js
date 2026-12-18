// [Mission C 2026-11-13] RETIREMENT PIN — the spawn-storm breaker is gone.
//
// History: 2026-10-22 spawn storm (381 children, ~50GB swap) was answered with
// four local layers (give-up latch, 5/10min rate limiter, 5s spawn gap, offline
// env). Mission C removed the first three: the storm's fuel was that spawn was
// reachable from five code paths and "is the child alive" was re-derived in
// each. ChildLifecycle.start() is single-flight by construction, so a second
// caller while STARTING/READY gets the existing handle — there is no spawn race
// left for a breaker to bound.
//
// This file now pins the RETIREMENT: the deleted layers must not come back.
// L4 (offline env flags) survives and is still pinned here — it is a
// correctness property of the child, not a storm guard.
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..", "..");
const EMB = path.join(REPO, "src", "memory", "local-embedder.js");
const EMB_PARTS = path.join(REPO, "src", "memory", "local-embedder-parts.js");
const SRC = `${fs.readFileSync(EMB, "utf8")}\n${fs.readFileSync(EMB_PARTS, "utf8")}`;

describe("embedder spawn-storm breaker — retired by Mission C", () => {
  it("L1 give-up latch is gone", () => {
    expect(SRC).not.toContain("_embedderGaveUp");
  });

  it("L2/L3 rate limiter + spawn gap are gone", () => {
    expect(SRC).not.toContain("_spawnTimestamps");
    expect(SRC).not.toMatch(/spawnRateLimit|5 \* 60 \* 1000.*spawn/i);
  });

  it("spawn is only reachable through the owner (one call site)", () => {
    const startCalls = (SRC.match(/_lifecycle\.start\(/g) || []).length;
    const forks = (SRC.match(/fork\(childPath/g) || []).length;
    expect(forks).toBe(1); // only inside the lifecycle spawn() callback
    expect(startCalls).toBeGreaterThan(0);
  });

  it("L4 child env offline flags still hold (correctness, not a guard)", () => {
    expect(SRC).toContain('HF_HUB_OFFLINE = "1"');
    expect(SRC).toContain('TRANSFORMERS_OFFLINE = "1"');
  });
});
