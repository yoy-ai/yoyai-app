// W1117 — Mission C phase 2: embedder lifecycle shadow binding.
//
// These are the four historical incidents local-embedder.js paid for with 27
// `fix` commits. Phase 3 (flip authority) is only safe if the shadow can SEE
// each of them, so every case below replays the real event order and asserts
// the shadow counts it — with the real code's own numbers.

import { describe, it, expect } from "vitest";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { EmbedderLifecycleShadow, REAL_TO_SHADOW, DIVERGENCE } = require("../../memory/embedder-lifecycle-shadow.js");

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("W1117 embedder lifecycle shadow", () => {
  it("cc669d677 cold-load race: a second spawn while alive is counted, not performed", async () => {
    const sh = new EmbedderLifecycleShadow();
    sh.noteSpawn(1);
    await flush();
    expect(sh.state).toBe("ready");

    sh.noteSpawn(1); // second caller reached the spawn section
    await flush();
    expect(sh.counts.duplicateSpawns).toBe(1);
    expect(sh.events.at(-1).kind).toBe(DIVERGENCE.DUPLICATE_SPAWN);
    // shadow never invented a second child
    expect(sh.state).toBe("ready");
  });

  it("e9364abf3 flap loop: an exit AFTER a stop is expected; an exit while ready is a fault", async () => {
    const sh = new EmbedderLifecycleShadow();

    // healthy child killed by idle spin-down → exit arrives with state=stopping
    sh.noteSpawn(1);
    await flush();
    sh.noteKill(1, "idle_spindown");
    sh.noteExit(1, { code: 0, signal: "SIGTERM" });
    await flush();
    expect(sh.counts.unexpectedExits).toBe(0);

    // the same exit with no stop in front of it IS the flap-loop defect
    sh.noteSpawn(2);
    await flush();
    sh.noteExit(2, { code: 1, signal: null });
    await flush();
    expect(sh.counts.unexpectedExits).toBe(1);
    expect(sh.events.at(-1).kind).toBe(DIVERGENCE.UNEXPECTED_EXIT);
  });

  it("2026-11-03 probe SIGKILLed its own in-flight batch: kill at refcount>0 is counted", async () => {
    const sh = new EmbedderLifecycleShadow();
    sh.noteSpawn(1);
    await flush();

    const release = sh.noteWorkStart("batch");
    expect(typeof release).toBe("function");
    expect(sh._lifecycle.refcount).toBe(1);

    sh.noteKill(1, "watchdog_unresponsive"); // a probe decides to kill mid-batch
    expect(sh.counts.unownedKills).toBe(1);
    expect(sh.events.at(-1).kind).toBe(DIVERGENCE.UNOWNED_KILL);

    release("ok");
    expect(sh._lifecycle.refcount).toBe(0);
  });

  it("e005ff41d generation scope: events from a dead generation are ignored", async () => {
    const sh = new EmbedderLifecycleShadow();
    sh.noteSpawn(1);
    await flush();
    sh.noteExit(1, { code: 1 });
    await flush();
    sh.noteSpawn(2);
    await flush();

    const exitsBefore = sh.counts.unexpectedExits;
    sh.noteExit(1, { code: 1 }); // late exit from gen 1
    sh.noteReady(1);
    expect(sh.counts.staleEvents).toBeGreaterThanOrEqual(2);
    expect(sh.counts.unexpectedExits).toBe(exitsBefore); // the live child is untouched
  });

  it("state mapping: every real _state string maps to a lifecycle family", () => {
    expect(REAL_TO_SHADOW).toEqual({
      stopped: "stopped",
      loading: "starting",
      healthy: "ready",
      degraded: "failed",
      crashed: "failed",
    });
  });

  it("observeRealState reports disagreement without correcting it", async () => {
    const sh = new EmbedderLifecycleShadow();
    sh.noteSpawn(1);
    await flush();

    const agree = sh.observeRealState("healthy");
    expect(agree.agree).toBe(true);

    const disagree = sh.observeRealState("stopped"); // real says stopped, shadow says ready
    expect(disagree.agree).toBe(false);
    expect(disagree.actual).toBe("ready");
    expect(sh.counts.stateMismatches).toBe(1);
    expect(sh.isClean()).toBe(false);
  });

  it("isClean is true only when no phase-3 defect was observed", async () => {
    const sh = new EmbedderLifecycleShadow();
    expect(sh.isClean()).toBe(true);
    sh.noteSpawn(1);
    await flush();
    sh.observeRealState("healthy");
    expect(sh.isClean()).toBe(true);
  });

  it("never throws: garbage arguments are absorbed, not propagated", () => {
    const sh = new EmbedderLifecycleShadow();
    expect(() => sh.noteSpawn(undefined)).not.toThrow();
    expect(() => sh.noteReady(null)).not.toThrow();
    expect(() => sh.noteExit(undefined, null)).not.toThrow();
    expect(() => sh.noteKill(undefined, undefined)).not.toThrow();
    expect(() => sh.observeRealState(undefined)).not.toThrow();
    expect(() => sh.snapshot()).not.toThrow();
    expect(sh.snapshot().mode).toBe("shadow");
  });

  it("events are bounded (no unbounded growth in a crash loop)", async () => {
    const sh = new EmbedderLifecycleShadow();
    for (let i = 0; i < 200; i += 1) {
      sh.noteSpawn(i + 1);
      sh.noteExit(i + 1, { code: 1 });
      sh.noteSpawn(i + 1);
      sh.noteExit(i + 1, { code: 1 });
    }
    await flush();
    expect(sh.events.length).toBeLessThanOrEqual(40);
  });
});
