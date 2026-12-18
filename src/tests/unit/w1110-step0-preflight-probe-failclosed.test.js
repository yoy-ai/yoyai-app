/** [AME W1110] STEP 0 preflight — probe fail-closed pins.
 *
 *  Contract under test (module's own invariant, step0-preflight.js L174-177):
 *    "Fail-closed on BOTH probe kinds: an unreadable answer is never a licence
 *     to run. STOP gate: true = STOP present, or probe rejected → block.
 *     Watchdog: anything but a confirmed true (incl. rejection) → flag dead.
 *     'Boss must never be the only monitor.'"
 *
 *  Two holes the async-only pins (wave3 B4) do not cover:
 *    A. SYNC-throwing probe → safeCall() returned false → STOP gate read as
 *       "no stop order on disk" → tick RAN despite an unreadable stop answer.
 *    B. NEVER-SETTLING async probe → Promise.all() never resolves → runTick()
 *       hangs forever: no failure, no ledger note, heartbeat silently dead
 *       (exactly the "watchdog off for two days unnoticed" class).
 */
import assert from "node:assert";
import { describe, it } from "vitest";

import { runStep0Preflight, CHECKS } from "../../runtime/ame/step0-preflight";
import { mkTmpDir } from "../helpers/tmp-dir.js";

const tmpDir = (p) => mkTmpDir(p);

describe("AME W1110 step0-preflight probe fail-closed", () => {
  it("A: sync-throwing STOP probe must BLOCK (unreadable answer is not a licence to run)", () => {
    const dir = tmpDir("ame-w1110-a-");
    const pf = runStep0Preflight({
      missionsDir: dir,
      budgetRemaining: 40,
      probes: {
        stopGateExists: () => {
          throw new Error("EACCES: missions dir unreadable");
        },
      },
    });
    assert.equal(pf.pass, false, "a throwing STOP probe must never let the tick run");
    assert.ok(
      pf.failures.some((f) => f.check === CHECKS.STOP_GATE),
      "STOP_GATE failure must be recorded",
    );
  });

  it("B: never-settling async STOP probe must BLOCK within the probe budget", async () => {
    const dir = tmpDir("ame-w1110-b-");
    const started = Date.now();
    const pf = await runStep0Preflight({
      missionsDir: dir,
      budgetRemaining: 40,
      probeTimeoutMs: 60,
      probes: { stopGateExists: () => new Promise(() => {}) },
    });
    const elapsed = Date.now() - started;
    assert.equal(pf.pass, false, "a hung STOP probe must fail closed, not hang the tick");
    assert.ok(pf.failures.some((f) => f.check === CHECKS.STOP_GATE));
    assert.ok(elapsed < 2000, `preflight must be bounded (took ${elapsed}ms)`);
  });

  it("B2: never-settling async watchdog probe must FLAG DEAD, not hang", async () => {
    const dir = tmpDir("ame-w1110-b2-");
    const pf = await runStep0Preflight({
      missionsDir: dir,
      budgetRemaining: 40,
      probeTimeoutMs: 60,
      probes: { watchdogAlive: () => new Promise(() => {}) },
    });
    assert.equal(pf.pass, false, "an unanswerable watchdog is not proof of life");
    assert.ok(pf.failures.some((f) => f.check === CHECKS.WATCHDOG_ALIVE));
  });

  it("back-compat: honest probes keep the sync shape and the async shape", async () => {
    const dir = tmpDir("ame-w1110-c-");
    const sync = runStep0Preflight({
      missionsDir: dir,
      budgetRemaining: 40,
      probes: { stopGateExists: () => false, watchdogAlive: () => true },
    });
    assert.ok(!(sync instanceof Promise), "no async probes → plain object (sync contract)");
    assert.equal(sync.pass, true, "honest probes must still pass");

    const asyn = await runStep0Preflight({
      missionsDir: dir,
      budgetRemaining: 40,
      probes: { stopGateExists: async () => false, watchdogAlive: async () => true },
    });
    assert.equal(asyn.pass, true, "async true answers must not be mis-read");

    const dead = await runStep0Preflight({
      missionsDir: dir,
      budgetRemaining: 40,
      probes: { watchdogAlive: async () => false },
    });
    assert.ok(dead.failures.some((f) => f.check === CHECKS.WATCHDOG_ALIVE));
  });
});
