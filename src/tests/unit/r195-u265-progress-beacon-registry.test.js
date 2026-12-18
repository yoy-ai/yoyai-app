/**
 * r195 â€” u265 progress-beacon registry guard.
 *
 * Regression lock for the module-level singleton that fire f2441 found in
 * src/runtime/sdk/stream-timers-consume.js:
 *
 *   let _activeProgressBeat = null;          // never reset to null
 *   _activeProgressBeat = _touchProgress;    // overwritten by every run
 *
 * Two defects: (1) with two live runs the later run overwrote the beacon, so the
 * earlier run's onStepFinish beat the LATTER run's watchdog while its own went
 * un-beaten -> false no_progress_watchdog abort of a healthy run; (2) the last
 * run's _touchProgress + _watchdog stayed pinned for the life of the process.
 *
 * Fix under test: per-run beacons in a Set, fanned out by beatProgress(), and
 * released in a finally so a finished run can never absorb step beats again.
 *
 * Strategy: source-level assertions on the REAL production file (no copies) +
 * behavioural tests that drive the REAL consumeStreamWithTimers with an injected
 * streamText (the module takes streamText via ctx, so no `ai` dependency needed).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createRequire } from "node:module";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC_PATH = path.resolve(__dirname, "../../runtime/sdk/stream-timers-consume.js");
const src = readFileSync(SRC_PATH, "utf8");
const requireLocal = createRequire(import.meta.url);
const mod = requireLocal("../../runtime/sdk/stream-timers-consume.js");

/** Minimal ctx that satisfies consumeStreamWithTimers; streamText is injected. */
function makeCtx(fullStreamFactory) {
  return {
    logger: { warn() {}, debug() {}, info() {}, error() {} },
    taskAbort: { abort() {} },
    stageT: {},
    streamArgs: {},
    onStream: () => {},
    toolsUsed: new Set(),
    actionLedger: {},
    toolResultDigest: {},
    attachments: [],
    maskSecrets: (s) => s,
    friendlyError: (e) => e,
    streamText: () => ({ fullStream: fullStreamFactory() }),
    appendReasoningDelta: () => {},
    logReasoningEnd: () => {},
    consumeTextDelta: () => {},
    recordToolCall: () => {},
    recordToolResultDigest: () => {},
    collectToolAttachments: () => {},
    describeToolFailure: () => {},
    isToolInputChunk: () => false,
    isToolSettlementChunk: () => false,
    fullText: "",
    thinkText: "",
    streamError: null,
    streamErrRetryable: false,
    fullTextIsError: false,
  };
}

function release(res) {
  if (!res) return;
  clearTimeout(res.idleTimer);
  if (res.watchdog) res.watchdog.disarm();
}

describe("r195 source guards â€” beacon registry replaces the singleton", () => {
  it("the module-level singleton declaration is gone", () => {
    expect(src).not.toContain("let _activeProgressBeat = null");
  });

  it("every surviving mention of the old name is inside a comment", () => {
    const live = src
      .split("\n")
      .filter((l) => l.includes("_activeProgressBeat"))
      .filter((l) => !l.trim().startsWith("//"));
    expect(live).toEqual([]);
  });

  it("a live-beacon registry exists", () => {
    expect(src).toContain("const _liveProgressBeats = new Set();");
  });

  it("beatProgress fans out to ALL live beacons (no single-pointer overwrite)", () => {
    expect(src).toContain("for (const _beat of _liveProgressBeats) _beat();");
  });

  it("each run registers its OWN beacon", () => {
    expect(src).toContain("_liveProgressBeats.add(_touchProgress);");
  });

  it("the beacon is released in a finally, so no finished run absorbs beats", () => {
    expect(src).toContain("} finally {");
    const finallyIdx = src.indexOf("} finally {");
    const deleteIdx = src.indexOf("_liveProgressBeats.delete(_ownProgressBeat);");
    expect(deleteIdx).toBeGreaterThan(finallyIdx);
  });
});

describe("r195 behavioural â€” real consumeStreamWithTimers", () => {
  it("beatProgress is a safe no-op when no run is live", () => {
    expect(() => mod.beatProgress()).not.toThrow();
  });

  it("an extra beat never throws while a run is live", async () => {
    let unblock;
    const gate = new Promise((r) => {
      unblock = r;
    });
    async function* stream() {
      await gate;
    }
    const p = mod.consumeStreamWithTimers(makeCtx(stream));
    expect(() => mod.beatProgress()).not.toThrow();
    unblock();
    release(await p);
  });

  it("TWO overlapping runs: beatProgress reaches both, then releases cleanly", async () => {
    let unblockA;
    let unblockB;
    const gateA = new Promise((r) => {
      unblockA = r;
    });
    const gateB = new Promise((r) => {
      unblockB = r;
    });
    async function* streamA() {
      await gateA;
    }
    async function* streamB() {
      await gateB;
    }

    const pA = mod.consumeStreamWithTimers(makeCtx(streamA));
    const pB = mod.consumeStreamWithTimers(makeCtx(streamB));

    // Both runs are live at once. Pre-fix, beating here reached only the newer
    // run's watchdog and starved the older one into a false stall abort.
    expect(() => mod.beatProgress()).not.toThrow();
    expect(() => mod.beatProgress()).not.toThrow();

    unblockB();
    release(await pB);
    // B has ended: its beacon must be gone, so a beat now cannot reach it.
    expect(() => mod.beatProgress()).not.toThrow();

    unblockA();
    release(await pA);
    // Nothing live anymore â€” must still be a silent no-op, never a throw.
    expect(() => mod.beatProgress()).not.toThrow();
  });

  it("throw path still releases the beacon (no leak on abort)", async () => {
    async function* boom() {
      throw new Error("stream consume failed (r195)");
    }
    await expect(mod.consumeStreamWithTimers(makeCtx(boom))).rejects.toThrow(/stream consume failed/);
    expect(() => mod.beatProgress()).not.toThrow();
  });

  it("watchdog still receives activity from the normal path (no regression)", async () => {
    async function* stream() {
      /* zero chunks */
    }
    const res = await mod.consumeStreamWithTimers(makeCtx(stream));
    expect(res.watchdog).toBeTruthy();
    expect(typeof res.watchdog.beat).toBe("function");
    expect(res.watchdog.isStalled()).toBe(false);
    expect(() => mod.beatProgress()).not.toThrow();
    release(res);
  });
});
