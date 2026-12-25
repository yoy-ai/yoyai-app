"use strict";
/**
 * w-headless-lane-gate — [2026-12-24 HEADLESS LANE, Boss directive]
 *
 * A headless YOY worker (build-config headless:true) has no screen and no user.
 * It must run the web through YOY's own Playwright lane only — never Safari /
 * Firefox AppleScript, never the user's real Chrome, never desktop automation,
 * never app-control, and open_url must never launch the OS default browser.
 *
 * Pins:
 *  A. headless-mode: the env contract (setHeadlessFromConfig) toggles YOY_HEADLESS.
 *  B. headless-lane-gate: strips the desk/OS tool list, keeps automate_browser +
 *     web_* + open_url; declares the blocked lazy arms.
 *  C. toolset-bootstrap: applies the gate on the built table, blocks the arms,
 *     and never cross-injects desktop tools on a headless instance.
 *  D. main.js sets the contract at boot from HQ_CONFIG.
 *  E. open_url never opens the desktop browser on a headless instance.
 */
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..", "..", "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

const headlessMode = require("../../runtime/headless-mode");
const gate = require("../../runtime/sdk/headless-lane-gate");

describe("A. headless-mode env contract", () => {
  afterEach(() => {
    delete process.env.YOY_HEADLESS;
  });

  it("setHeadlessFromConfig(true) sets the env, anything else clears it", () => {
    expect(headlessMode.setHeadlessFromConfig({ headless: true })).toBe(true);
    expect(process.env.YOY_HEADLESS).toBe("1");
    expect(headlessMode.isHeadless()).toBe(true);
    expect(headlessMode.setHeadlessFromConfig({ headless: false })).toBe(false);
    expect(process.env.YOY_HEADLESS).toBeUndefined();
    expect(headlessMode.setHeadlessFromConfig(null)).toBe(false);
    expect(headlessMode.isHeadless()).toBe(false);
  });
});

describe("B. headless lane gate tool list", () => {
  it("removes desk/OS lanes and keeps the Playwright lane + reading tools", () => {
    const tools = {
      automate_browser: {},
      web_navigate: {},
      web_click: {},
      web_screenshot: {},
      open_url: {},
      web_search: {},
      read_file: {},
      // desk lanes
      safari_control: {},
      firefox_control: {},
      control_user_browser: {},
      automate_desktop: {},
      control_any_app: {},
      use_app: {},
      take_screenshot: {},
      press_key: {},
      clipboard_read: {},
      app_health: {},
      desktop_sense: {},
      a11y_click: {},
    };
    const out = gate.applyHeadlessLaneGate(tools);
    for (const keep of [
      "automate_browser",
      "web_navigate",
      "web_click",
      "web_screenshot",
      "open_url",
      "web_search",
      "read_file",
    ]) {
      expect(out[keep]).toBeDefined();
    }
    for (const gone of [
      "safari_control",
      "firefox_control",
      "control_user_browser",
      "automate_desktop",
      "control_any_app",
      "use_app",
      "take_screenshot",
      "press_key",
      "clipboard_read",
      "app_health",
      "desktop_sense",
      "a11y_click",
    ]) {
      expect(out[gone]).toBeUndefined();
    }
  });

  it("blocks exactly the desk/user-browser/app lazy arms", () => {
    expect(gate.armBlockedForHeadless("automate_desktop")).toBe(true);
    expect(gate.armBlockedForHeadless("user_browser")).toBe(true);
    expect(gate.armBlockedForHeadless("app")).toBe(true);
    expect(gate.armBlockedForHeadless("automate_browser")).toBe(false);
    expect(gate.armBlockedForHeadless("browser")).toBe(false);
    expect(gate.armBlockedForHeadless("email")).toBe(false);
  });
});

describe("C. toolset-bootstrap wiring", () => {
  const src = read("src/runtime/sdk/toolset-bootstrap.js");

  it("applies the gate on the freshly built table", () => {
    expect(src).toMatch(/isHeadlessInstance\(\)\)\s*\{\s*tools = applyHeadlessLaneGate\(tools\)/);
  });

  it("blocks desk arms before any arm runs", () => {
    expect(src).toMatch(/isHeadlessInstance\(\) && armBlockedForHeadless\(toolName\)/);
  });

  it("never cross-injects desktop tools on a headless instance", () => {
    expect(src).toMatch(/injectDesktopCrossover = isHeadlessInstance\(\)\s*\? \(\) => \{\}/);
  });

  it("behaviour: headless bootstrap has no safari/desktop tools, keeps automate_browser", () => {
    const { bootstrapToolset } = require("../../runtime/sdk/toolset-bootstrap");
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    process.env.YOY_HEADLESS = "1";
    try {
      const tools = bootstrapToolset({
        tier: 1,
        security: {
          browserControl: true,
          browserMode: "user",
          desktopAutomation: true,
          appControl: true,
          inputControl: true,
        },
        skills: [],
        apiKeys: [],
        devMode: false,
        text: "headless test",
        logger,
        visionCapable: false,
      });
      expect(tools.automate_browser).toBeDefined();
      expect(tools.open_url).toBeDefined();
      for (const gone of [
        "safari_control",
        "firefox_control",
        "control_user_browser",
        "automate_desktop",
        "control_any_app",
        "take_screenshot",
        "press_key",
        "clipboard_read",
        "app_health",
      ]) {
        expect(tools[gone]).toBeUndefined();
      }
    } finally {
      delete process.env.YOY_HEADLESS;
    }
  });
});

describe("D. main.js boot contract", () => {
  it("the HQ config loader sets the headless env contract when it loads a config", () => {
    const src = read("src/main/hq-config-loader.js");
    const parseAt = src.indexOf("cfg = JSON.parse");
    const setAt = src.indexOf("setHeadlessFromConfig(cfg)");
    expect(parseAt).toBeGreaterThan(0);
    expect(setAt).toBeGreaterThan(parseAt);
    expect(src).toMatch(/setHeadlessFromConfig\(null\)/);
    // main.js stays on the loader — no second owner
    expect(read("src/main.js")).toMatch(/loadHqConfig\(process\.env\.YOY_BUILD_CONFIG\)/);
  });
});

describe("E. open_url never opens the desktop browser on a headless instance", () => {
  const src = read("src/tool-handlers/file-ops-url-media.js");
  it("checks headless before the browserMode === usage branch", () => {
    const guardAt = src.indexOf('headless-mode").isHeadless()');
    const userAt = src.indexOf('browserMode === "user"');
    expect(guardAt).toBeGreaterThan(0);
    expect(userAt).toBeGreaterThan(guardAt);
  });
});
