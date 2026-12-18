/**
 * [W1109] eyevue auto-push interval — timer release contract
 *
 * Finding (census db04ad534): `chatroom/yoy-link-eyevue-methods.js:173`
 *   const _setInterval = deps.setInterval || ((fn, ms) => setInterval(fn, ms));
 * → [discarded-handle] in the AST census. The handle WAS returned from the arrow
 * expression body and cleared by _eyevuAutoStop, but nothing ever unref'd it, so a
 * 30s "optional screenshot" interval could pin the Electron main-process event
 * loop past window close. The release was also unprovable to the audit.
 *
 * Fix under test:
 *   1. default armer binds the handle explicitly and calls .unref() (when present)
 *   2. _eyevuAutoStop detaches the handle BEFORE clearing (settle-once): a
 *      throwing clear must not strand a dead handle that blocks re-arming
 *
 * Pins: default-path unref · unref-optional handles · no stacking · stop nulls ·
 *       throwing clear still detaches + re-arms · census shows zero findings here.
 */
import { describe, test, expect, vi } from "vitest";

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..", "..", "..");
const MIXIN = path.join(ROOT, "src", "chatroom", "yoy-link-eyevue-methods.js");

function wire(deps = {}) {
  delete require.cache[require.resolve(MIXIN)];
  const { applyYoyLinkEyevueMethods } = require(MIXIN);
  class H {
    constructor() {
      this.deviceSessions = new Map([["TOK1", {}]]);
    }
  }
  H.prototype._handleDeviceMessage = function () {
    this.origCalled = true;
  };
  H.prototype.sendStreamChunk = function (text) {
    return `streamed:${text}`;
  };
  applyYoyLinkEyevueMethods(H, deps);
  return new H();
}

describe("[W1109] eyevue auto-push timer release", () => {
  test("A1 default armer binds the handle AND unrefs it (no event-loop pin)", () => {
    const realSetInterval = global.setInterval;
    const calls = [];
    const handle = { tag: "H1", unref: vi.fn() };
    global.setInterval = (fn, ms) => {
      calls.push(ms);
      return handle;
    };
    try {
      const h = wire(); // no deps.setInterval → exercises the real default armer
      h._eyevuAutoStart();
      expect(calls).toEqual([30000]);
      expect(handle.unref).toHaveBeenCalledTimes(1);
      expect(h._eyevuAutoTimer).toBe(handle);
    } finally {
      global.setInterval = realSetInterval;
    }
  });

  test("A2 handle without unref() is tolerated (no throw, still tracked)", () => {
    const realSetInterval = global.setInterval;
    const plain = { tag: "no-unref" }; // e.g. a non-Node timer shim
    global.setInterval = () => plain;
    try {
      const h = wire();
      expect(() => h._eyevuAutoStart()).not.toThrow();
      expect(h._eyevuAutoTimer).toBe(plain);
    } finally {
      global.setInterval = realSetInterval;
    }
  });

  test("A3 injected timers: no stacking, stop clears exactly once and nulls", () => {
    const armed = [];
    const cleared = [];
    const h = wire({
      setInterval: (fn, ms) => {
        armed.push(ms);
        return `T${armed.length}`;
      },
      clearInterval: (id) => cleared.push(id),
    });
    h._eyevuAutoStart();
    h._eyevuAutoStart(); // double-arm must be a no-op
    expect(armed).toEqual([30000]);
    expect(h._eyevuAutoTimer).toBe("T1");

    h._eyevuAutoStop();
    expect(cleared).toEqual(["T1"]);
    expect(h._eyevuAutoTimer).toBeNull();

    h._eyevuAutoStop(); // idempotent
    expect(cleared).toEqual(["T1"]);
  });

  test("A4 settle-once: throwing clear still detaches handle and allows re-arm", () => {
    const cleared = [];
    let armCount = 0;
    const h = wire({
      setInterval: () => {
        armCount += 1;
        return `T${armCount}`;
      },
      clearInterval: (id) => {
        cleared.push(id);
        throw new Error("clear exploded");
      },
    });
    h._eyevuAutoStart();
    expect(h._eyevuAutoTimer).toBe("T1");

    expect(() => h._eyevuAutoStop()).not.toThrow();
    expect(cleared).toEqual(["T1"]);
    expect(h._eyevuAutoTimer).toBeNull(); // detached BEFORE clear

    // the feature must recover — a stale handle would make this a silent no-op
    h._eyevuAutoStart();
    expect(h._eyevuAutoTimer).toBe("T2");
  });

  test("A5 census contract: audit-interval-leaks reports ZERO findings in this file", () => {
    const out = execFileSync("node", ["scripts/audit-interval-leaks.js", "--json"], {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      timeout: 60000,
    });
    const report = JSON.parse(out);
    const mine = (report.results || []).filter((r) => /yoy-link-eyevue-methods\.js$/.test(r.rel));
    expect(mine).toEqual([]);
    expect(report.parseErrors).toBe(0);
  }, 60000);
});
