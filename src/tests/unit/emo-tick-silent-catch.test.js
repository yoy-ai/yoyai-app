import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "module";

const require = createRequire(import.meta.url);

/**
 * [W1109 LaneB §5 → re-anchored 2026-11-12 per ticket 12] Pin: emotional-tick
 * silent catches must SURFACE via the bounded degraded trail, not swallow.
 *
 * PROVENANCE (why this test was re-anchored — audit trail):
 *   - 757544ab7 (2026-11-09): W1109 bounded degraded trail — cap 8, dedupe,
 *     identity-only codes (NEVER err.message — it can carry user text).
 *   - 73a59f14e (#1451, 2026-11-10): overwrote the source with [EMO-TICK]
 *     tag + err.message warns, shipping THIS test in the SAME commit as a
 *     coupled pair.
 *   - bc246ce7c (ticket 12, 2026-11-11 10:17): reverted the source half
 *     byte-identical to 757544ab7 (git diff = 0), ruling the #1451 overwrite
 *     dropped the cap/dedupe/identity-only contract. The coupled test was
 *     accidentally left behind pinning the VETOED contract → 3 red on main.
 *
 * This re-anchor follows that decision: source behaviour is UNCHANGED and is
 * additionally pinned by w1109-emotional-tick-degraded-trail.test.js (stub
 * based, S1-S4 + B1-B8). What THIS file uniquely adds: REAL-module integration
 * (no require-cache stubs) — monkey-patched methods on the real singletons,
 * the real setImmediate cluster timing (double flush), and the never-throws
 * contract. Contract asserted here: every injected failure produces ONE
 * `[emotional-tick] degraded: <site> (<code>)` line whose payload is
 * identity-only — the error MESSAGE must never reach the log.
 */

const EMO_TICK = "runtime/sdk/emotional-tick.js";
const REL_ENGINE = "runtime/sdk/memory/relationship-engine";
const EMO_ENGINE = "runtime/sdk/memory/emotional-engine";

function loadEmoTick() {
  // fresh require cache per case so module-level requires re-resolve with our mocks
  delete require.cache[require.resolve("../../" + EMO_TICK)];
  return require("../../" + EMO_TICK);
}

const trailLines = (warns) => warns.filter((w) => w.includes("[emotional-tick] degraded:"));

// The real setImmediate cluster: the tick's work is deferred, so a single
// macrotask boundary can observe a half-finished trail. Two flushes.
const flushCluster = async () => {
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
};

/**
 * Single owner for "stub methods on the real singletons, then ALWAYS put them
 * back". Three cases used to hand-write save/assign/restore (4-7 lines each)
 * and two of them restored only part of what they stubbed, so a leaked stub
 * could quietly mask the next case's failure. Restoration now lives in a
 * `finally`, so it runs on assertion failure too.
 */
async function withStubs(stubs, body) {
  const saved = [];
  for (const [modPath, props] of Object.entries(stubs)) {
    const mod = require(require.resolve("../../" + modPath));
    for (const [name, value] of Object.entries(props)) {
      saved.push([mod, name, mod[name]]);
      mod[name] = value;
    }
  }
  try {
    return await body();
  } finally {
    for (const [mod, name, value] of saved) mod[name] = value;
  }
}

describe("emotional-tick silent-catch surfacing (W1109 re-anchored, ticket 12)", () => {
  let warns;
  let origWarn;

  beforeEach(() => {
    warns = [];
    origWarn = console.warn;
    console.warn = (...a) => warns.push(a.join(" "));
  });
  afterEach(() => {
    console.warn = origWarn;
    // Fresh module instances for the next case. An unresolvable path here means
    // the module moved or the stub leaked a bad resolution — say so, bounded:
    // the error CODE only, never err.message (same identity-only rule as the
    // contract this file pins).
    for (const p of ["../../" + REL_ENGINE, "../../" + EMO_ENGINE, "../../" + EMO_TICK]) {
      try {
        delete require.cache[require.resolve(p)];
      } catch (err) {
        console.error(`[emo-tick] cache reset skipped: ${p} (${err.code || "unresolvable"})`);
      }
    }
  });

  it("warns (trail line, identity-only) when EmotionalEngine.processMessage throws", async () => {
    await withStubs(
      {
        [REL_ENGINE]: {
          load: () => ({ lastSeen: Date.now(), sessionCount: 3 }),
          checkOptOutIntent: () => {},
          recordMilestonesFromEvents: () => {},
        },
        [EMO_ENGINE]: {
          processMessage: () => {
            throw new Error("pm-boom");
          },
          detectEvents: () => [],
        },
      },
      async () => {
        const { runEmotionalTick } = loadEmoTick();
        runEmotionalTick({ text: "hello world this is a test message", userDataPath: "/tmp" });
        await flushCluster();
      },
    );
    // surfacing: the degradation trail line exists for this site
    expect(trailLines(warns).some((w) => w.includes("emotional_process"))).toBe(true);
    // privacy (ticket 12 / W1109 contract): err.message must NEVER be logged
    expect(warns.some((w) => w.includes("pm-boom"))).toBe(false);
  });

  it("warns (trail line, identity-only) when session-start tick (onSessionStart) throws", async () => {
    await withStubs(
      {
        [REL_ENGINE]: {
          load: () => ({ lastSeen: 0, sessionCount: 5 }),
          onSessionStart: () => {
            throw new Error("session-boom");
          },
          checkOptOutIntent: () => {},
        },
      },
      async () => {
        const { runEmotionalTick } = loadEmoTick();
        runEmotionalTick({ text: "hi", userDataPath: "/tmp" });
        await flushCluster();
      },
    );
    expect(trailLines(warns).some((w) => w.includes("rel_session_tick"))).toBe(true);
    expect(warns.some((w) => w.includes("session-boom"))).toBe(false);
  });

  it("warns (trail line, identity-only) when opt-out intent check throws", async () => {
    await withStubs(
      {
        [REL_ENGINE]: {
          load: () => ({ lastSeen: Date.now(), sessionCount: 7 }),
          checkOptOutIntent: () => {
            throw new Error("optout-boom");
          },
        },
      },
      async () => {
        const { runEmotionalTick } = loadEmoTick();
        runEmotionalTick({ text: "hi", userDataPath: "/tmp" });
        await flushCluster();
      },
    );
    expect(trailLines(warns).some((w) => w.includes("rel_optout_intent"))).toBe(true);
    expect(warns.some((w) => w.includes("optout-boom"))).toBe(false);
  });

  it("never throws to the caller even when everything fails", async () => {
    await withStubs(
      {
        [REL_ENGINE]: {
          load: () => {
            throw new Error("total-meltdown");
          },
        },
      },
      async () => {
        const { runEmotionalTick } = loadEmoTick();
        expect(() => runEmotionalTick({ text: "x", userDataPath: "/tmp" })).not.toThrow();
      },
    );
  });
});
