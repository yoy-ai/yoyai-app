"use strict";
/**
 * w1212-popup-hardening.test.js — locks the three rails added on 2026-12-12 (launch eve).
 *
 * Evidence (dev MacBook Air, the machine the user actually looks at):
 *   - ~/.yoy-permission-popup-state.json recorded THREE pane requests in the same second (19:07:48:
 *     Accessibility, Voice, and the key "[object Object]"), and runningboardd shows two
 *     "Launch request for application.com.apple.systempreferences" at 19:07:48.926/.927.
 *   - System Settings was launched by YOY at 18:52:49, 19:07:48 (x2) and 19:48:19 (x2) that evening.
 *   - The per-pane 30-minute window never saw the burst: each pane has its own key.
 *
 * Rails:
 *   A. permission-popup-guard: a pane key must be a real name; at most BURST_MAX opens per
 *      BURST_WINDOW_MS across ALL panes.
 *   B. focus-guard._openApp: macOS system UI (Finder, System Settings, Spotlight, Dock…) is never
 *      refocused by an automation action.
 *   C. DesktopSafetyManager.verifyMousePosition: on darwin a click inside the menu bar strip
 *      (Spotlight / menu extras) is refused without pausing automation.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync, mkdtempSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = dirname(fileURLToPath(import.meta.url));
const fs = { readFileSync, mkdtempSync, rmSync, existsSync, writeFileSync };
const os = { tmpdir };
const path = { join, resolve };

const ROOT = join(__dirname, "..", "..", "..");

function freshRequire(rel) {
  const modPath = require.resolve(join(ROOT, rel));
  if (require.cache[modPath]) delete require.cache[modPath];
  return require(modPath);
}

describe("A. permission-popup-guard — key hygiene + global burst limit", () => {
  const ORIG_HOME = process.env.HOME;
  let tmp;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "popup-guard-"));
    process.env.HOME = tmp; // STATE_FILE and the kill switch are computed from HOME at load time
  });
  afterEach(() => {
    if (ORIG_HOME === undefined) delete process.env.HOME;
    else process.env.HOME = ORIG_HOME;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("exports the burst constants", () => {
    const g = freshRequire("src/runtime/permission-popup-guard.js");
    expect(g.BURST_WINDOW_MS).toBe(60 * 1000);
    expect(g.BURST_MAX).toBe(2);
    expect(dirname(g.STATE_FILE)).toBe(tmp);
  });

  it("a non-string or '[object Object]' key never opens and never consumes a slot", () => {
    const g = freshRequire("src/runtime/permission-popup-guard.js");
    expect(g.tryOpen({ pane: "Accessibility" })).toBe(false);
    expect(g.tryOpen("[object Object]")).toBe(false);
    expect(g.tryOpen("")).toBe(false);
    expect(fs.existsSync(g.STATE_FILE)).toBe(false);
  });

  it("at most BURST_MAX pane opens across ALL panes inside the burst window", () => {
    const g = freshRequire("src/runtime/permission-popup-guard.js");
    expect(g.tryOpen("Accessibility")).toBe(true); // 1
    expect(g.tryOpen("ScreenRecording")).toBe(true); // 2
    expect(g.tryOpen("InputMonitoring")).toBe(false); // 3rd inside 60s: refused
    expect(g.tryOpen("Voice")).toBe(false);
    // Nothing was recorded for the refused ones: each refused pane may still open later.
    const st = JSON.parse(fs.readFileSync(g.STATE_FILE, "utf8"));
    expect(st.Accessibility).toBeTypeOf("number");
    expect(st.InputMonitoring).toBeUndefined();
    expect(st.Voice).toBeUndefined();
  });

  it("the burst window rolls: old recent entries stop blocking a new pane", () => {
    const g = freshRequire("src/runtime/permission-popup-guard.js");
    g.tryOpen("Accessibility");
    g.tryOpen("ScreenRecording");
    const st = JSON.parse(fs.readFileSync(g.STATE_FILE, "utf8"));
    st.__recent = st.__recent.map((t) => Number(t) - g.BURST_WINDOW_MS - 1000); // push them out of the window
    fs.writeFileSync(g.STATE_FILE, JSON.stringify(st));
    expect(g.tryOpen("InputMonitoring")).toBe(true);
  });

  it("the home kill switch still wins over everything", () => {
    fs.writeFileSync(path.join(tmp, ".yoy-suppress-permission-popups"), "test");
    const g = freshRequire("src/runtime/permission-popup-guard.js");
    expect(g.isSuppressed()).toBe(true);
    expect(g.tryOpen("Accessibility")).toBe(false);
    expect(fs.existsSync(g.STATE_FILE)).toBe(false);
  });
});

describe("B. focus-guard._openApp never refocuses macOS system UI", () => {
  it("Finder / System Settings / Spotlight / Dock resolve false without touching osascript or open", async () => {
    const fg = freshRequire("src/tools/focus-guard.js");
    const cp = require("child_process");
    const execSpy = vi.spyOn(cp, "execFile").mockImplementation(() => {
      throw new Error("must not be called");
    });
    try {
      for (const name of ["Finder", "System Settings", "System Preferences", "Spotlight", "Dock", "Launchpad"]) {
        await expect(fg._openApp(name)).resolves.toBe(false);
      }
      expect(execSpy).not.toHaveBeenCalled();
    } finally {
      execSpy.mockRestore();
    }
  });

  it("the deny-list lives in source (not a runtime toggle an agent could flip)", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/tools/focus-guard.js"), "utf8");
    expect(src).toMatch(/const NEVER_REFOCUS = new Set\(\[/);
    expect(src).toMatch(/"Finder"/);
    expect(src).toMatch(/"System Settings"/);
    expect(src).toMatch(/"Spotlight"/);
  });
});

describe("C. DesktopSafetyManager refuses clicks inside the macOS menu bar strip", () => {
  it("the manager exposes MENU_BAR_PX = 20 (module surface unchanged)", () => {
    const mod = freshRequire("src/tools/desktop-safety.js");
    expect(typeof mod.DesktopSafetyManager).toBe("function");
    expect(Object.keys(mod)).toEqual(["DesktopSafetyManager"]);
    expect(mod.DesktopSafetyManager.MENU_BAR_PX).toBe(20);
  });

  it.skipIf(process.platform !== "darwin")(
    "verifyMousePosition(x, y<20) is blocked with reason menu-bar-zone and does not pause",
    async () => {
      const { DesktopSafetyManager } = freshRequire("src/tools/desktop-safety.js");
      const safety = new DesktopSafetyManager({ mainWindow: null });
      const r = await safety.verifyMousePosition(400, 5);
      expect(r.ok).toBe(false);
      expect(r.fight).toBe(true); // the caller (_mouseClickNut) only stops on fight
      expect(r.blocked).toBe(true);
      expect(r.reason).toBe("menu-bar-zone");
      expect(safety.isPaused ? safety.isPaused() : false).toBe(false); // one bad click must not stop the session
    },
  );

  it.skipIf(process.platform !== "darwin")("a normal in-window y is not treated as the menu bar", async () => {
    const { DesktopSafetyManager } = freshRequire("src/tools/desktop-safety.js");
    const safety = new DesktopSafetyManager({ mainWindow: null });
    const r = await safety.verifyMousePosition(400, DesktopSafetyManager.MENU_BAR_PX + 80);
    expect(r.reason).toBeUndefined();
  });

  it("the source carries the marker and the config default", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/tools/desktop-safety.js"), "utf8");
    expect(src).toMatch(/W1212 popup-hardening/);
    expect(src).toMatch(/menuBarPx: MENU_BAR_PX/);
  });
});
