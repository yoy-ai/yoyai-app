/**
 * W1110-A96 — desktop-safety max-retry escalation notification trail
 *
 * The escalation path (auto-resume retries exceeded → manual resume required)
 * is the ONLY signal telling the user to press Cmd+Shift+Esc. The old empty
 * catch meant a failing Electron Notification made that moment fully silent.
 * The fix keeps the catch (notification failure must never break the manager)
 * and adds the file-conventional YOY_DEBUG-bounded console.warn trail — the
 * exact same pattern as the sibling pause-notification catch at L166.
 *
 * Contract pinned here (require-cache patching per w1110-a14 house style —
 * vi.doMock does not intercept this CJS require chain):
 *   A96-1  escalation notification failure leaves a console.warn trail
 *          (requires global.YOY_DEBUG, matching sibling L166)
 *   A96-2  trail is bounded — message only, no stringify, no stack
 *   A96-3  healthy notification: zero trail; debug-off: zero trail
 *          (zero behavior change for normal users)
 *   A96-4  escalation path creates no timer (returns before setTimeout)
 *   A96-5  anti-regression — no empty catch left in desktop-safety.js
 *   A96-6  module surface lock (DesktopSafetyManager constructor export)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

const SRC_PATH = path.join(__dirname, "..", "..", "..", "src", "tools", "desktop-safety.js");
const LOGGER_PATH = path.join(__dirname, "..", "..", "..", "src", "runtime", "logger.js");
const ELECTRON_PATH = "electron";

function patchModule(absPath, exportsObj) {
  const resolved = require.resolve(absPath);
  delete require.cache[resolved];
  require.cache[resolved] = {
    id: absPath,
    filename: absPath,
    loaded: true,
    exports: exportsObj,
  };
}

function loadFresh() {
  delete require.cache[require.resolve(SRC_PATH)];
  return require(SRC_PATH);
}

function installElectron(notificationImpl) {
  patchModule(ELECTRON_PATH, {
    globalShortcut: { register: () => true, unregister: () => true, isRegistered: () => false },
    Notification: notificationImpl,
  });
}

describe("W1110-A96 desktop-safety escalation notification trail", () => {
  let warnSpy;

  beforeEach(() => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    global.YOY_DEBUG = true;
    patchModule(LOGGER_PATH, {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    });
  });

  afterEach(() => {
    warnSpy.mockRestore();
    delete global.YOY_DEBUG;
  });

  function makeManager() {
    const { DesktopSafetyManager } = loadFresh();
    const m = new DesktopSafetyManager({ config: { autoResumeMaxRetries: 3 } });
    m._autoResumeRetryCount = 3; // next increment (4) exceeds max → escalation branch
    return m;
  }

  it("A96-1: failing escalation Notification leaves a console.warn trail with the message", () => {
    class BoomNotification {
      constructor() {
        throw new Error("notification daemon gone");
      }
    }
    installElectron(BoomNotification);
    const m = makeManager();
    expect(() => m._startAutoResumeTimer()).not.toThrow();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const args = warnSpy.mock.calls[0];
    expect(args[0]).toBe("[catch]");
    expect(String(args[1])).toContain("notification daemon gone");
  });

  it("A96-2: trail is bounded — message only, no stringify, no stack", () => {
    class BoomNotification {
      constructor() {
        throw new Error("boom-962");
      }
    }
    installElectron(BoomNotification);
    const m = makeManager();
    m._startAutoResumeTimer();
    const payload = String(warnSpy.mock.calls[0][1]);
    expect(payload).toBe("boom-962");
    expect(payload).not.toContain("stack");
    expect(payload.length).toBeLessThan(120);
    // long non-Error throws are sliced to 80 chars, per sibling convention
    class LongThrow {
      constructor() {
        throw "x".repeat(500);
      }
    }
    installElectron(LongThrow);
    warnSpy.mockClear();
    const m2 = makeManager();
    m2._startAutoResumeTimer();
    expect(String(warnSpy.mock.calls[0][1]).length).toBe(80);
  });

  it("A96-3: healthy notification → zero trail; debug off → zero trail (no behavior change)", () => {
    const shown = [];
    class OkNotification {
      constructor(opts) {
        this.opts = opts;
      }
      show() {
        shown.push(this.opts);
      }
    }
    installElectron(OkNotification);
    const m = makeManager();
    m._startAutoResumeTimer();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(shown).toHaveLength(1);
    expect(shown[0].title).toContain("Manual Resume Needed");
    // debug flag off: failure still silent-by-design (matches L166 sibling)
    class BoomNotification {
      constructor() {
        throw new Error("nope");
      }
    }
    installElectron(BoomNotification);
    delete global.YOY_DEBUG;
    warnSpy.mockClear();
    const m2 = makeManager();
    expect(() => m2._startAutoResumeTimer()).not.toThrow();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("A96-4: escalation path returns before setTimeout — no timer created", () => {
    class BoomNotification {
      constructor() {
        throw new Error("x");
      }
    }
    installElectron(BoomNotification);
    const m = makeManager();
    m._startAutoResumeTimer();
    expect(m._autoResumeTimer).toBeNull();
    expect(m._autoResumeRetryCount).toBe(4);
  });

  it("A96-5: anti-regression — no empty catch remains in desktop-safety.js", () => {
    const src = fs.readFileSync(SRC_PATH, "utf8");
    expect(src).not.toMatch(/catch\s*\([^)]*\)\s*\{\s*\}/);
  });

  it("A96-6: module surface lock — exports DesktopSafetyManager constructor", () => {
    installElectron(
      class {
        constructor() {}
        show() {}
      },
    );
    const mod = loadFresh();
    expect(typeof mod.DesktopSafetyManager).toBe("function");
    expect(Object.keys(mod)).toEqual(["DesktopSafetyManager"]);
  });
});
