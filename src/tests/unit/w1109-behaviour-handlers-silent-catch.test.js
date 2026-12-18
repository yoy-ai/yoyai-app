/**
 * [W1109 pin] src/ipc/behaviour-handlers.js — silent-catch 1 EMPTY → 0.
 *
 * WHY THIS EXISTS
 * `app:set-behaviour` writes `config.startup.autoLaunch` and then calls
 * `app.setLoginItemSettings(...)`. In dev / unsigned builds (and on hosts where
 * the call throws) the OS login item is NEVER registered, but the catch was
 * `catch (_) {}` — so the handler still answered `{ success: true }`, the toggle
 * stayed visually ON, and the user silently had no launch-at-login with zero
 * diagnostic trail anywhere.
 *
 * PINNED CONTRACT (behaviour must not drift):
 *   1. census contract — no bare `catch (_)` / `catch {` left in the module
 *   2. happy path      — login item IS registered, config persisted, no warn
 *   3. degraded path   — setLoginItemSettings throws ⇒ still {success:true},
 *                        config STILL saved (autoLaunch honoured), and ONE
 *                        [AppBehaviour] warn trail is emitted
 *   4. warn-once       — a persistently failing OS call logs exactly once per
 *                        site (no per-toggle log flooding)
 *   5. non-autoLaunch  — save-startup-setting path is untouched
 *
 * [debt 2026-11-14 02:47] The census arm hand-copied the silent-catch
 * vocabulary out of scripts/audit-silent-catch.cjs (3 regexes) and had ALREADY
 * drifted: it MISSES a named-param empty body `catch (e) { }` and a
 * comment-only body containing `*`. Now the owner's exports (catchBodies/
 * SENTINEL/HANDLES from helpers/silent-catch-common.js). The two throw-fixture
 * spellings are one `throwingLogin()`.
 */
const fs = require("fs");
const path = require("path");
// NOTE: vitest globals (describe/it/expect/vi) come from the repo vitest config —
// do NOT require("vitest") from a CommonJS test file.
const { catchBodies, SENTINEL, HANDLES } = require("./helpers/silent-catch-common.js");

const MODULE = path.join(__dirname, "..", "..", "..", "src", "ipc", "behaviour-handlers.js");

// A catch is ACKNOWLEDGED when its body carries a sentinel rationale or reaches
// a handler form. Both vocabularies and the brace-balanced extraction belong to
// the audit's owner — this pin only asks the question.
const unacknowledged = (text) => catchBodies(text).filter((b) => !SENTINEL.test(b.body) && !HANDLES.test(b.body));
const MODULE_SRC = fs.readFileSync(MODULE, "utf8");

function loadFresh() {
  vi.resetModules();
  delete require.cache[require.resolve(MODULE)];
  return require(MODULE);
}

function harness(appOverrides = {}) {
  const handlers = {};
  const ipcMain = {
    handle: (ch, fn) => {
      handlers[ch] = fn;
    },
  };
  const config = { startup: {} };
  const saves = [];
  const app = {
    setLoginItemSettings: vi.fn(),
    ...appOverrides,
  };
  const { register } = loadFresh();
  register(ipcMain, {
    app,
    loadConfig: () => config,
    saveConfig: (c) => {
      saves.push(JSON.parse(JSON.stringify(c)));
    },
  });
  return { handlers, config, saves, app };
}

// The single spelling of "the OS login-item call is unsupported on this host".
const throwingLogin = (msg) => ({
  setLoginItemSettings: () => {
    throw new Error(msg);
  },
});

let warnSpy;
beforeEach(() => {
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  warnSpy.mockRestore();
  vi.restoreAllMocks();
});

describe("behaviour-handlers silent-catch (W1109)", () => {
  it("census contract: every catch in the module is acknowledged", () => {
    expect(unacknowledged(MODULE_SRC)).toEqual([]);
    // de-spelling must not neuter the pin: a bare empty catch still registers
    expect(unacknowledged("try { g(); } catch (_) {}")).toHaveLength(1);
  });

  it("happy path: login item registered, config persisted, zero warn", async () => {
    const { handlers, config, saves, app } = harness();
    const res = await handlers["app:set-behaviour"]({}, { startWithWindows: true, startMinimised: true });

    expect(res).toEqual({ success: true });
    expect(app.setLoginItemSettings).toHaveBeenCalledTimes(1);
    expect(app.setLoginItemSettings).toHaveBeenCalledWith({ openAtLogin: true, openAsHidden: true });
    expect(config.startup.autoLaunch).toBe(true);
    expect(saves).toHaveLength(1);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("degraded path: OS call throws ⇒ explicit failure + config saved + warn trail", async () => {
    const { handlers, config, saves } = harness(throwingLogin("not supported in this build"));

    const res = await handlers["app:set-behaviour"]({}, { startWithWindows: true });

    // The user setting is retained, but the failed OS side effect must not be
    // presented to the renderer as success.
    expect(res).toEqual({
      success: false,
      code: "OS_LOGIN_ITEM_FAILED",
      error: "not supported in this build",
      saved: true,
    });
    expect(config.startup.autoLaunch).toBe(true);
    expect(saves).toHaveLength(1);

    expect(warnSpy).toHaveBeenCalledTimes(1);
    const [msg, detail] = warnSpy.mock.calls[0];
    expect(msg).toContain("[AppBehaviour]");
    expect(msg.toLowerCase()).toContain("login item");
    expect(detail).toContain("not supported in this build");
  });

  it("warn-once: repeated failures log exactly one trail per site", async () => {
    const { handlers } = harness(throwingLogin("boom"));
    await handlers["app:set-behaviour"]({}, { startWithWindows: true });
    await handlers["app:set-behaviour"]({}, { startWithWindows: false });
    await handlers["app:set-behaviour"]({}, { startWithWindows: true });
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it("save-startup-setting non-autoLaunch setting: unchanged, no warn, no throw", async () => {
    const { handlers, config, saves } = harness();
    const res = await handlers["save-startup-setting"]({}, { setting: "minimiseToTray", enabled: true });

    // [2026-11-23 23:55] The handler no longer answers a bare {success:true}: #4447 made it report whether the OS
    // actually applied the change and whether the config write landed, because "success" alone hid a refused
    // auto-launch. The honest shape is what this test must pin — a strict deep-equal here was asserting the old lie.
    expect(res.success).toBe(true);
    expect(res.osApplied).toBe(true); // no OS call is made for a non-autoLaunch setting
    expect(typeof res.saved).toBe("boolean");
    expect(config.startup.minimiseToTray).toBe(true);
    expect(saves).toHaveLength(1);
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
