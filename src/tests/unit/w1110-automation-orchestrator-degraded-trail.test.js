/**
 * W1110 pin — src/runtime/automation/orchestrator.js degraded feedback trail.
 * Lane: fix/automation-orchestrator-degraded-feedback-trail-w1110 (AME heartbeat 17:13).
 *
 * FINDING (before this fix):
 *   Four hooks in the automation ladder swallowed their own failures with a
 *   bare `catch (_) {}` — classifier, recipe write-back (learn rung), onSuccess,
 *   and the metrics sink. Control flow was correct (execute() must never throw),
 *   but there was ZERO trace anywhere: getStats() looked perfect while the
 *   learning loop was dead. A permanently broken onSuccess means the automation
 *   never learns from ANY successful run, and nobody ever finds out.
 *
 * CONTRACT PINNED HERE (zero behaviour change to the ladder):
 *   1. execute() still never throws / never rejects when a hook is broken.
 *   2. A broken hook is counted once per hook in getStats().degraded.
 *   3. The warn fires ONCE per hook per stats cycle (bounded — no log flood).
 *   4. resetStats() clears the degraded trail with the stats it belongs to.
 *   5. Structural: the four hooks call this._degrade(...) — the file can never
 *      regress to EMPTY/SILENT catches without this test going red.
 *
 * Convention per u-docimages-silent-catch-pins (Bible §5).
 */
const { describe, it, expect, beforeEach } = global;

const fs = require("fs");
const path = require("path");
const { AutomationOrchestrator } = require("../../runtime/automation/orchestrator.js");

const SRC_PATH = path.join(__dirname, "..", "..", "runtime", "automation", "orchestrator.js");
const SRC = fs.readFileSync(SRC_PATH, "utf8");

let orch;

beforeEach(() => {
  orch = new AutomationOrchestrator();
});

/** A logger that records calls, so warn-once is assertable. */
function makeLogger() {
  const calls = { warn: [], debug: [] };
  return {
    calls,
    logger: {
      warn: (msg) => calls.warn.push(msg),
      debug: (msg) => calls.debug.push(msg),
    },
  };
}

// ── Shared owners: one per claim, so no hook block is hand-copied again ─────

/** A sync hook that always throws `message`. */
const throws = (message) => () => {
  throw new Error(message);
};
/** An async hook that always throws `message`. */
const boom = (message) => async () => {
  throw new Error(message);
};

/** Rung names, in escalation order — one owner, so no test hand-copies the ladder. */
const RUNGS = ["builtin", "cli", "browser"];

/** The two rung outcomes — one owner each. */
const passing =
  (output = "ok") =>
  async () => ({ success: true, output });
const failing = (error) => async () => ({ success: false, error });

/** The only way each feedback hook breaks — a hook is pinned by adding a row. */
const BREAKS = {
  classifier: (reason) => ({ options: { classifier: throws(reason) } }),
  "recipe-writeback": (reason) => ({ rung: ["learn", boom(reason)] }),
  onSuccess: (reason) => ({ options: { onSuccess: boom(reason) } }),
  metrics: (reason) => ({ options: { metrics: { record: throws(reason) } } }),
};

/** One owner for "run the ladder once with `hook` broken". */
function runBroken(hook, reason, { rungs = [passing()], options = {}, execute = {} } = {}) {
  const breakage = BREAKS[hook](reason);
  orch = new AutomationOrchestrator({ ...breakage.options, ...options });
  rungs.forEach((rung, i) => orch.register(RUNGS[i], rung));
  if (breakage.rung) orch.register(...breakage.rung);
  return orch.execute({ action: "x", ...execute });
}

/** One owner for "this hook degraded exactly once, for this reason". */
function expectOneDegradation(hook, reason) {
  const degraded = orch.getStats().degraded;
  expect(degraded[hook].count).toBe(1);
  expect(degraded[hook].lastReason).toBe(reason);
}

// ── 1. Structural pin ───────────────────────────────────────────────────────
describe("W1110 structural: all four hooks leave a degraded trail", () => {
  it("orchestrator.js references this._degrade for every silent hook", () => {
    for (const hook of ["classifier", "recipe-writeback", "onSuccess", "metrics"]) {
      expect(SRC, `missing degraded trail for hook "${hook}"`).toContain(`this._degrade("${hook}"`);
    }
  });

  it("exposes getStats().degraded and a _degradedSnapshot helper", () => {
    expect(SRC).toContain("_degradedSnapshot()");
    expect(SRC).toContain("degraded: this._degradedSnapshot()");
  });
});

// ── 2. Baseline ─────────────────────────────────────────────────────────────
describe("W1110 baseline: healthy orchestrator reports no degradation", () => {
  it("getStats().degraded is an empty object on a fresh instance", () => {
    expect(orch.getStats().degraded).toEqual({});
  });

  it("a clean successful run leaves degraded empty", async () => {
    orch.register(RUNGS[0], passing());
    const res = await orch.execute({ action: "x" });
    expect(res.success).toBe(true);
    expect(orch.getStats().degraded).toEqual({});
  });
});

// ── 3. Broken classifier (hook 1) — sync throw, as the ladder calls it ──────
describe("W1110 hook 1: broken classifier is counted, run still succeeds", () => {
  it("counts the failure and keeps the promotion path intact", async () => {
    const res = await runBroken("classifier", "classifier down", {
      rungs: [failing("x"), passing()],
      execute: { action: "a" },
    });
    expect(res.success).toBe(true); // ladder unaffected
    expectOneDegradation("classifier", "classifier down");
  });
});

// ── 4-6. Hooks 2-4: one matrix [title, it, hook, lastReason], one runner ────
const HOOK_MATRIX = [
  [
    "W1110 hook 2: broken learn rung is counted, success is preserved",
    "counts recipe-writeback degradation without failing the run",
    "recipe-writeback",
    "recipe store missing",
  ],
  [
    "W1110 hook 3: broken onSuccess is counted, never turns success into failure",
    "counts onSuccess degradation",
    "onSuccess",
    "recipe write failed",
  ],
  [
    "W1110 hook 4: broken metrics sink is counted (dead telemetry is visible)",
    "counts metrics degradation",
    "metrics",
    "metrics sink closed",
  ],
];

for (const [title, name, hook, reason] of HOOK_MATRIX) {
  describe(title, () => {
    it(name, async () => {
      const res = await runBroken(hook, reason);
      expect(res.success).toBe(true); // a broken hook never fails the run
      expectOneDegradation(hook, reason);
    });
  });
}

// ── 7. Bounded: warn once, count all ────────────────────────────────────────
describe("W1110 bounded trail: warns once per hook, counts every occurrence", () => {
  it("three classifier failures produce exactly one warn and count 3", async () => {
    const { logger, calls } = makeLogger();
    // Three failing rungs → three _noteAttempt calls → three classifier throws.
    await runBroken("classifier", "classifier down", {
      rungs: ["a", "b", "c"].map(failing),
      options: { logger },
      execute: { maxEscalations: 10 },
    });

    const degraded = orch.getStats().degraded;
    expect(degraded.classifier.count).toBe(3); // counted every time
    expect(calls.warn.length).toBe(1); // but warned only once (no log flood)
    expect(calls.warn[0]).toMatch(/classifier hook failed/i);
  });
});

// ── 8. Reset ────────────────────────────────────────────────────────────────
describe("W1110 reset: degraded trail clears with stats", () => {
  it("resetStats() clears the degraded trail", async () => {
    orch = new AutomationOrchestrator({ onSuccess: boom("nope") });
    orch.register(RUNGS[0], passing());
    await orch.execute({ action: "x" });
    expectOneDegradation("onSuccess", "nope");

    orch.resetStats();
    expect(orch.getStats().degraded).toEqual({});
  });
});

// ── 9. Defensive: the trail itself never throws ─────────────────────────────
describe("W1110 defense: a broken logger cannot break the run", () => {
  it("survives a logger whose warn/debug both throw", async () => {
    orch = new AutomationOrchestrator({
      logger: {
        warn: () => {
          throw new Error("warn broken");
        },
        debug: () => {
          throw new Error("debug broken");
        },
      },
      onSuccess: boom("hook broken"),
    });
    orch.register(RUNGS[0], passing());

    const res = await orch.execute({ action: "x" });
    expect(res.success).toBe(true);
    // Count still lands even though logging blew up.
    expect(orch.getStats().degraded.onSuccess.count).toBe(1);
  });
});
