/**
 * [2026-11-04] Idle spin-down must actually stay spun down.
 *
 * THE BUG (Brian main.log, 19:38:36 — five lines, one tick):
 *     [LocalEmbedder] Idle spin-down — child killed, freed ~1.3GB
 *     [LocalEmbedder] ⚠️ Child exited: signal=SIGTERM
 *     [LocalEmbedder] Health check error: Embedder idle spin-down
 *     [LocalEmbedder] 🔄 Restarting child...
 *     [LocalEmbedder] ✅ Initialized successfully      ← 1.2s later
 *
 * The idle timer killed the child (correct). A health probe was already in
 * flight, its promise rejected with the intentional "Embedder idle spin-down"
 * reason, the catch treated that as ill health and respawned. Net effect: the
 * ~1.3GB was freed and re-allocated within the same tick, so the idle
 * spin-down saved nothing at all — and on a 16GB box running two agents that
 * is exactly the memory the setting exists to reclaim.
 *
 * CONTRACT: a probe that fails BECAUSE we intentionally stopped the child must
 * never trigger a restart. Real failures (dead child, bad vector, timeout)
 * must still restart.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
const path = require("path");
const fs = require("fs");

const SRC = path.join(__dirname, "../../memory/local-embedder.js");
// [AME u310 2026-11-05] lifecycle zone carved to local-embedder-parts.js — read both
const SRC_PARTS = path.join(__dirname, "../../memory/local-embedder-parts.js");

function readSrc() {
  return fs.readFileSync(SRC, "utf8") + "\n" + fs.readFileSync(SRC_PARTS, "utf8");
}

describe("embedder idle spin-down is not an error", () => {
  it("health-check catch ignores intentional spin-down before restarting", () => {
    const src = readSrc();
    // The guard must be INSIDE the catch, before _restartPipeline().
    const catchBlock = src.slice(src.indexOf("} catch (e) {\n        // [2026-11-04] An intentional idle spin-down"));
    expect(catchBlock.length).toBeGreaterThan(0);

    const guardIdx = catchBlock.indexOf("!_lifecycle.isAlive()");
    const restartIdx = catchBlock.indexOf("_restartPipeline()");
    expect(guardIdx).toBeGreaterThan(-1);
    expect(restartIdx).toBeGreaterThan(-1);
    expect(guardIdx).toBeLessThan(restartIdx); // guard runs first
    expect(catchBlock.slice(guardIdx, restartIdx)).toMatch(/return;/);
  });

  it("real health failures still restart the pipeline", () => {
    const src = readSrc();
    const catchBlock = src.slice(src.indexOf("} catch (e) {\n        // [2026-11-04] An intentional idle spin-down"));
    // After the guard, a genuine error path must still degrade + restart.
    expect(catchBlock).toMatch(/_probeRelease\("error"\)/);
    expect(catchBlock).toMatch(/_restartPipeline\(\)/);
  });

  it("spin-down itself still kills the child and frees memory", () => {
    const src = readSrc();
    const fnStart = src.indexOf("function _spinDown()");
    const fn = src.slice(fnStart, fnStart + 900);
    expect(fn).toMatch(/_lifecycle\.stop\(/);
  });
});
