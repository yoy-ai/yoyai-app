/**
 * [W1109 timer-leak sweep] eyevu auto-push interval — release on teardown.
 *
 * Bug under test (production, src/chatroom/yoy-link-eyevue-methods.js):
 *   _eyevuAutoStart() arms a 30s screenshot interval bound to this._eyevuAutoTimer.
 *   Happy path disarm: sendStreamChunk(done|reset). But a run that dies without a
 *   `done` chunk (relay drop, agent crash, quit-while-streaming) left the loop
 *   armed, and YOYLinkHandler.stop() — the ONE teardown the app calls on relay
 *   stop/restart/shutdown — cleared only _stalePruneTimer. The observer therefore
 *   outlived the handler that owned it (and could pin the Electron event loop).
 *
 * Fix pinned here:
 *   1. arm → unref() when the handle supports it (feature-detected; DI fakes are strings)
 *   2. stop()/restart() → _eyevuAutoStop() BEFORE the original hook runs
 *   3. pass-through untouched: original stop() still runs and its return value survives
 *
 * Plus the census contract: this file must report ZERO findings, and the audit
 * must STILL flag real leaks of the same syntactic shape (anti-neutering).
 */
import { describe, test, expect } from "vitest";

const fs = require("fs");
const path = require("path");
const { createRequire } = require("module");

const ROOT = path.join(__dirname, "..", "..", "..");
const MIXIN = path.join(ROOT, "src", "chatroom", "yoy-link-eyevue-methods.js");
const AUDIT = path.join(ROOT, "scripts", "audit-interval-leaks.js");

/** Wire the real mixin onto a throwaway handler class with injectable timers. */
function wire(overrides = {}) {
  const { applyYoyLinkEyevueMethods } = require(MIXIN);
  const timers = { armed: [], cleared: [], fns: [] };
  const unrefs = [];

  class H {
    constructor() {
      this.deviceSessions = new Map();
    }
    stop() {
      this.stopCalls = (this.stopCalls || 0) + 1;
      return "stopped";
    }
    restart() {
      this.restartCalls = (this.restartCalls || 0) + 1;
      return "restarted";
    }
  }
  H.prototype._handleDeviceMessage = function () {};
  // MUST exist before the mixin applies — the decorator installs only when the
  // prototype method it wraps already exists (house pattern).
  H.prototype.sendStreamChunk = function () {
    return "streamed";
  };

  applyYoyLinkEyevueMethods(H, {
    tmpDir: () => "/tmp/w1109-eyevu",
    capture: async () => ({ success: true, path: "/tmp/none.png", bytes: 1, width: 1, height: 1 }),
    setInterval: (fn, ms) => {
      timers.fns.push(fn);
      timers.armed.push(ms);
      // A Node-like handle: id + unref spy. Proves the unref branch actually runs.
      return { id: `T${timers.armed.length}`, unref: () => unrefs.push(`T${timers.armed.length}`) };
    },
    clearInterval: (id) => timers.cleared.push(id && id.id ? id.id : id),
    ...overrides.deps,
  });

  return { h: new H(), timers, unrefs };
}

describe("[W1109] eyevu auto-push timer — teardown release", () => {
  test("arm binds a 30s interval and unrefs it", () => {
    const { h, timers, unrefs } = wire();
    h._eyevuAutoStart();
    expect(timers.armed).toEqual([30000]);
    expect(h._eyevuAutoTimer).toBeTruthy();
    expect(unrefs).toEqual(["T1"]); // unref reached, handle can't pin the loop
  });

  test("arm tolerates handles without unref (DI fakes / string ids)", () => {
    const { h } = wire({
      deps: {
        setInterval: (fn, ms) => `FAKE-${ms}`,
        clearInterval: () => {},
      },
    });
    expect(() => h._eyevuAutoStart()).not.toThrow();
    expect(h._eyevuAutoTimer).toBe("FAKE-30000");
  });

  test("stop() disarms an armed loop before the original stop runs", () => {
    const { h, timers } = wire();
    h._eyevuAutoStart();
    expect(h._eyevuAutoTimer).toBeTruthy();

    const rv = h.stop();

    expect(timers.cleared).toEqual(["T1"]);
    expect(h._eyevuAutoTimer).toBeNull();
    expect(h.stopCalls).toBe(1); // decorator is a pass-through, not a replacement
    expect(rv).toBe("stopped"); // and it preserves the original return value
  });

  test("restart() disarms an armed loop (restart does not call stop() in yoy-link.js)", () => {
    const { h, timers } = wire();
    h._eyevuAutoStart();
    const rv = h.restart();
    expect(timers.cleared).toEqual(["T1"]);
    expect(h._eyevuAutoTimer).toBeNull();
    expect(h.restartCalls).toBe(1);
    expect(rv).toBe("restarted");
  });

  test("idempotent: stop() with no armed timer is a no-op (no stray clearInterval)", () => {
    const { h, timers } = wire();
    h.stop();
    h.stop();
    expect(timers.cleared).toEqual([]);
    expect(h.stopCalls).toBe(2);
  });

  test("happy path still disarms: done / reset via sendStreamChunk", () => {
    const { h, timers } = wire();
    h._eyevuAutoStart();
    expect(h.sendStreamChunk(null, { done: true })).toBe("streamed"); // decorator passthrough
    expect(h._eyevuAutoTimer).toBeNull();

    h._eyevuAutoStart();
    h.sendStreamChunk(null, { reset: true });
    expect(h._eyevuAutoTimer).toBeNull();
    expect(timers.cleared).toEqual(["T1", "T2"]);
  });
});

describe("[W1109] interval census — eyevue clean, real leaks still caught", () => {
  const require_ = createRequire(__filename);
  const { auditFile } = require_(AUDIT);

  const auditSource = (src) => {
    const tmp = path.join(ROOT, `.w1109-eyevu-tmp-${process.pid}-${Math.random().toString(36).slice(2)}.js`);
    fs.writeFileSync(tmp, src, "utf8");
    try {
      return auditFile(tmp, ROOT).findings;
    } finally {
      try {
        fs.unlinkSync(tmp);
      } catch (_) {
        /* best effort */
      }
    }
  };

  test("real production file reports ZERO timer findings", () => {
    const res = auditFile(MIXIN, ROOT);
    expect(res.parseError).toBeNull();
    expect(res.findings).toEqual([]);
  });

  test("FP-5 shape (DI default factory) is NOT a leak", () => {
    const findings = auditSource(`
      const _setInterval = deps.setInterval || ((fn, ms) => setInterval(fn, ms));
      const _clearInterval = deps.clearInterval || ((id) => clearInterval(id));
    `);
    expect(findings).toEqual([]);
  });

  test("ANTI-NEUTERING: expression-bodied Promise executor timer IS still a leak", () => {
    // This is the real src/email/gmail-oauth.js:138 shape (PR #1438). new Promise
    // ignores the executor's return value, so the handle really is dropped.
    const findings = auditSource(`
      const codeResult = await Promise.race([
        codePromise,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('timeout')), 300000),
        ),
      ]);
    `);
    expect(findings).toHaveLength(1);
    expect(findings[0].kind).toBe("discarded-handle");
    expect(findings[0].fn).toBe("setTimeout");
  });

  test("ANTI-NEUTERING: block-bodied arrow still drops its handle", () => {
    const findings = auditSource(`
      const arm = () => { setInterval(() => {}, 60000); };
    `);
    expect(findings).toHaveLength(1);
    expect(findings[0].kind).toBe("discarded-handle");
  });
});
