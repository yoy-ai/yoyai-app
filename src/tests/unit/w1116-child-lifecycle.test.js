// W1116 — child-lifecycle: one owner for helper processes.
// Every test below is named after a real incident from the 60-day audit of
// src/memory/local-embedder*.js (27 of 32 commits were `fix`, none removed a
// mechanism). If these pass, the 7 compensating mechanisms become redundant.
import { describe, it, expect, vi } from "vitest";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { ChildLifecycle, STATES } = require("../../runtime/child-lifecycle.js");

const mk = (over = {}) =>
  new ChildLifecycle(Object.assign({ name: "test-child", spawn: async () => ({ pid: 1 }), kill: () => {} }, over));

describe("W1116 child-lifecycle", () => {
  it("starts stopped and reaches ready", async () => {
    const c = mk();
    expect(c.state).toBe(STATES.STOPPED);
    await c.start();
    expect(c.state).toBe(STATES.READY);
    expect(c.generation).toBe(1);
  });

  it("cold-load race (cc669d677): start is single-flight", async () => {
    let spawns = 0;
    const c = mk({
      spawn: async () => {
        spawns += 1;
        await new Promise((r) => setTimeout(r, 10));
        return {};
      },
    });
    await Promise.all([c.start(), c.start(), c.start(), c.start()]);
    expect(spawns).toBe(1);
  });

  it("flap loop (e9364abf3): an exit during stop is EXPECTED, not a crash", async () => {
    const c = mk();
    await c.start();
    const gen = c.generation;
    const stopping = c.stop("idle");
    const res = c.onExit(gen, { code: 0 });
    await stopping;
    expect(res.expected).toBe(true);
    expect(c.failReason).toBe(null);
    expect(c.state).toBe(STATES.STOPPED);
  });

  it("production shape (2026-12-10): an exit that arrives AFTER stop() resolved is still our own stop", async () => {
    // A real kill only SENDS the signal (local-embedder's _killChildHard), so
    // stop() completes first and the OS delivers `exit` later: state STOPPED,
    // same generation. On the lanes that was every idle spin-down reading
    // "unexpected exit" / expected=false.
    const c = mk();
    await c.start();
    const gen = c.generation;
    await c.stop("idle_spindown");
    expect(c.state).toBe(STATES.STOPPED);
    const res = c.onExit(gen, { code: null, signal: "SIGTERM" });
    expect(res).toEqual({ expected: true, ignored: false });
    expect(c.state).toBe(STATES.STOPPED);
    expect(c.failReason).toBe(null);
    expect(c.lastError).toBe(null);
    expect(c.snapshot().failReason).toBe(null);
  });

  it("production shape (2026-12-10): same verdict after a DEFERRED stop (work was in flight)", async () => {
    const c = mk();
    await c.start();
    const gen = c.generation;
    const release = c.acquire("batch");
    expect(await c.stop("idle_spindown")).toBe(false); // deferred: the batch holds a lease
    release("ok");
    await new Promise((r) => setTimeout(r, 0)); // the deferred stop proceeds by itself
    expect(c.state).toBe(STATES.STOPPED);
    expect(c.onExit(gen, { code: null, signal: "SIGTERM" })).toEqual({ expected: true, ignored: false });
    expect(c.failReason).toBe(null);
  });

  it("production shape (2026-12-10): a real crash is still a fault and a stale exit stays ignored", async () => {
    const c = mk();
    await c.start(); // generation 1
    await c.stop("idle");
    await c.start(); // generation 2 - the exit of generation 1 arrives only now
    expect(c.onExit(1, { code: null, signal: "SIGTERM" }).ignored).toBe(true);
    expect(c.state).toBe(STATES.READY);
    expect(c.failReason).toBe(null);
    // generation 2 dying on its own is a crash
    expect(c.onExit(2, { code: 1, signal: null }).expected).toBe(false);
    expect(c.state).toBe(STATES.FAILED);
    expect(c.failReason).toBe("unexpected_exit");
  });

  it("an exit while READY is a fault", async () => {
    const c = mk();
    await c.start();
    const res = c.onExit(c.generation, { code: 1 });
    expect(res.expected).toBe(false);
    expect(c.state).toBe(STATES.FAILED);
    expect(c.failReason).toBe("unexpected_exit");
  });

  it("generation scope (e005ff41d): stale exits are ignored", async () => {
    const c = mk();
    await c.start(); // generation 1
    await c.stop("restart");
    await c.start(); // generation 2
    const res = c.onExit(1, { code: 0 }); // late event from gen 1
    expect(res.ignored).toBe(true);
    expect(c.state).toBe(STATES.READY);
  });

  it("probe must not kill in-flight work (2026-11-03): stop is deferred while busy", async () => {
    const killed = vi.fn();
    const c = mk({ kill: killed });
    await c.start();
    const release = c.acquire("embed-batch");
    expect(c.state).toBe(STATES.BUSY);

    const stopped = await c.stop("health_probe");
    expect(stopped).toBe(false); // deferred
    expect(killed).not.toHaveBeenCalled();
    expect(c.stopDeferred).toBe(true);

    release("ok");
    await new Promise((r) => setTimeout(r, 20)); // deferred stop runs
    expect(killed).toHaveBeenCalledTimes(1);
  });

  it("spin-down is not undone by an in-flight check (2026-11-04): refcount is the only gate", async () => {
    const c = mk();
    await c.start();
    const release = c.acquire("work");
    // a spin-down request while work is in flight cannot flip state back
    await c.stop("idle_shutdown");
    expect(c.state).toBe(STATES.BUSY);
    release("ok");
    await new Promise((r) => setTimeout(r, 20));
    expect(c.state).toBe(STATES.STOPPED);
  });

  it("acquire is refused when not ready, and release is idempotent", async () => {
    const c = mk();
    expect(c.acquire()).toBe(null); // stopped
    await c.start();
    const release = c.acquire();
    expect(release("ok")).toBe(true);
    expect(release("ok")).toBe(false); // second release ignored
    expect(c.refcount).toBe(0);
  });

  it("idle shutdown is a health VERDICT, not an actor's decision", async () => {
    const c = mk({ limits: { idleShutdownMs: 1000, unhealthyAfterMs: 999999 } });
    await c.start();
    const now = Date.now() + 5000;
    const v = c.evaluate(now);
    expect(v.shouldShutdown).toBe(true);
    expect(v.reason).toBe("idle_shutdown");
    expect(c.state).toBe(STATES.READY); // verdict changes nothing by itself
  });

  it("start timeout and failed spawn both surface as failed", async () => {
    const c1 = mk({ limits: { startTimeoutMs: 10 }, spawn: () => new Promise(() => {}) });
    c1.start();
    await new Promise((r) => setTimeout(r, 20));
    expect(c1.evaluate().reason).toBe("start_timeout");

    const c2 = mk({
      spawn: async () => {
        throw new Error("nope");
      },
    });
    await c2.start();
    expect(c2.state).toBe(STATES.FAILED);
    expect(c2.failReason).toBe("spawn_failed");
  });

  it("a failed child can be restarted (and generation advances)", async () => {
    const c = mk();
    await c.start();
    c.onExit(c.generation, { code: 1 });
    expect(c.state).toBe(STATES.FAILED);
    await c.start("restart");
    expect(c.state).toBe(STATES.READY);
    expect(c.generation).toBe(2);
  });

  it("illegal transitions are refused", () => {
    const c = mk();
    expect(c._to(STATES.BUSY, "nope")).toBe(false);
    expect(c.state).toBe(STATES.STOPPED);
  });

  it("snapshot is self-describing for logs", async () => {
    const c = mk();
    await c.start();
    const s = c.snapshot();
    expect(s.name).toBe("test-child");
    expect(s.state).toBe(STATES.READY);
    expect(typeof s.generation).toBe("number");
    expect(s.healthy).toBe(true);
  });
});
