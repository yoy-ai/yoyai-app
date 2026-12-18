"use strict";
/**
 * [AME W1109 2026-11-09] Pin: relay post-run error reporting is bounded,
 * leak-free and never throws.
 *
 * Before this, src/chatroom/relay-scheduled-postrun.js had 3 unobservable
 * failure paths: EMPTY catches on the idleStreak reset and on cancelTask
 * during AUTO_PAUSE, plus a fatal catch that logged only `e.message`.
 * Contract pinned here:
 *   1. a throwing `diag` can never break the fire cycle (counter instead);
 *   2. no error MESSAGE ever reaches the diag log (D26-F001: absolute paths /
 *      channel tokens);
 *   3. one line per code per process (a stuck 10-min recurring task can't
 *      flood diag);
 *   4. the AUTO_PAUSE delivery still happens when cancelTask itself fails.
 */
import { describe, test, expect } from "vitest";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const path = require("path");
const MOD = path.resolve(__dirname, "../../chatroom/relay-scheduled-postrun.js");
const { makeRelayPostRun } = require(MOD);

function harness({ intervalMs, idleStreak, updateTaskThrows, cancelThrows } = {}) {
  const lines = [];
  const diag = (m) => lines.push(String(m));
  const delivered = [];
  const store = {
    getTasks: () => [{ id: "t1", active: true, idleStreak: idleStreak || 0, intervalMs }],
    updateTask: (id, patch) => {
      if (updateTaskThrows && "idleStreak" in patch) throw new Error("EACCES /Users/boss/secret/token-abc");
      return { id, ...patch };
    },
  };
  const ctx = {
    scheduler: {
      store,
      _armRecurring: () => {},
      cancelTask: () => {
        if (cancelThrows) throw new Error("EACCES /Users/boss/secret/token-abc");
        return true;
      },
    },
    __schedIdleFlags: new Map(),
    _deliverScheduledResult: async (task, msg, kind) => {
      delivered.push({ id: task.id, msg, kind });
    },
  };
  const fn = makeRelayPostRun({
    diag,
    relayFailStreaks: new Map(),
    schedIdleFlags: new Map(),
    relayFailTtlMs: 60_000,
  });
  return { fn, ctx, lines, delivered };
}

describe("post-run error reporting", () => {
  test("fatal path: never throws, never logs e.message, one line per code", async () => {
    const ctx = {};
    Object.defineProperty(ctx, "scheduler", {
      get() {
        throw new Error("boom /Users/boss/secret/token-abc");
      },
    });
    const lines = [];
    const fn = makeRelayPostRun({
      diag: (m) => lines.push(String(m)),
      relayFailStreaks: new Map(),
      schedIdleFlags: new Map(),
      relayFailTtlMs: 60_000,
    });

    await expect(fn.call(ctx, { id: "t1" }, false)).resolves.toBeUndefined();
    await expect(fn.call(ctx, { id: "t1" }, false)).resolves.toBeUndefined();

    const errs = lines.filter((l) => l.includes("POSTRUN_ERR"));
    expect(errs.length).toBe(1); // bounded: 2nd occurrence deduped
    expect(errs[0]).toContain("code=postrun_fatal");
    // leak guard: no absolute path, no token, no free-form message
    expect(errs.join("\n")).not.toMatch(/token-abc/);
    expect(errs.join("\n")).not.toMatch(/\/Users\//);
    expect(errs.join("\n")).not.toMatch(/boom/);
    expect(errs[0]).toContain("name=Error");
  });

  test("idleStreak reset failure is reported and does not abort the fire", async () => {
    const h = harness({ updateTaskThrows: true, idleStreak: 3 });
    await expect(h.fn.call(h.ctx, { id: "t1" }, true)).resolves.toBeUndefined();
    const errs = h.lines.filter((l) => l.includes("POSTRUN_ERR"));
    expect(errs.some((l) => l.includes("code=postrun_idle_reset"))).toBe(true);
    expect(errs.join("\n")).not.toMatch(/token-abc|\/Users\//);
  });

  test("cancelTask failure during AUTO_PAUSE still delivers the pause message", async () => {
    const h = harness({ cancelThrows: true });
    for (let i = 0; i < 5; i++) await h.fn.call(h.ctx, { id: "t1" }, false);
    const errs = h.lines.filter((l) => l.includes("POSTRUN_ERR"));
    expect(errs.some((l) => l.includes("code=postrun_cancel_task"))).toBe(true);
    expect(errs.join("\n")).not.toMatch(/token-abc|\/Users\//);
    expect(h.lines.some((l) => l.includes("AUTO_PAUSE"))).toBe(true);
    expect(h.delivered.some((d) => d.kind === "auto-pause")).toBe(true);
  });

  test("a throwing diag never breaks the fire cycle", async () => {
    const fn = makeRelayPostRun({
      diag: () => {
        throw new Error("diag rotation failed: ENOSPC");
      },
      relayFailStreaks: new Map(),
      schedIdleFlags: new Map(),
      relayFailTtlMs: 60_000,
    });
    const ctx = {};
    Object.defineProperty(ctx, "scheduler", {
      get() {
        throw new Error("boom");
      },
    });
    await expect(fn.call(ctx, { id: "t1" }, false)).resolves.toBeUndefined();
  });
});
