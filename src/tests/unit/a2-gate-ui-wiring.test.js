/**
 * A2 settings:security-toggle-effect — gate/UI WIRING proof (Charles 22:00 review).
 *
 * The assertions in a2-security-toggle-effect.test.js pin the shared semantics
 * module (src/shared/security-device-semantics.js) and grep the two wiring
 * files. Charles proved the gap: revert src/renderer/js/security-safety.js and
 * src/window-init.js to their pre-fix state and that suite still passes —
 * nothing drives the REAL gate and the REAL UI through the shared module.
 *
 * This test closes that gap with a SENTINEL semantics module: every value is a
 * distinctive string that no boolean can collide with. The sentinel is injected
 * at the exact seam both wiring files are supposed to consume
 * (require("./shared/security-device-semantics") / YOYDeviceSemantics), then
 * the REAL functions are driven:
 *   1. window-init.js — vm-load the real file, run the real _wiHardenSession,
 *      then drive the captured setPermissionRequestHandler /
 *      setPermissionCheckHandler for camera/mic requests.
 *   2. security-safety.js — vm-load the real file, run the real
 *      loadSecuritySettings, read the real checkbox state.
 *
 * Wiring contract: the permission gate's decision IS the shared module's
 * decision (the gate delegates — it must not re-implement the predicate), and
 * the Settings checkbox state IS the shared module's state. Revert EITHER
 * wiring file to the pre-fix literals (sec.camera === true in the gate,
 * el.checked = !!sec[key] in the restore) and a boolean comes out where the
 * sentinel string is asserted — RED. Proven red on the reverted pair before
 * this PR was opened.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import vm from "vm";

const ROOT = process.cwd();

// Sentinel semantics — distinctive strings, never a boolean. If either wiring
// file re-implements the predicate locally, the comparison below fails.
const SENTINEL = {
  cameraAllowed: () => "CAM-ALLOWED-FROM-MODULE",
  micAllowed: () => "MIC-ALLOWED-FROM-MODULE",
  cameraChecked: () => "CAM-CHECKED-FROM-MODULE",
  micChecked: () => "MIC-CHECKED-FROM-MODULE",
};

function makeEl(id) {
  return {
    id,
    checked: false,
    value: "",
    textContent: "",
    dataset: {},
    style: {},
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener() {},
    scrollIntoView() {},
    focus() {},
    closest() {
      return null;
    },
  };
}

describe("A2 security-toggle-effect — gate/UI wiring (sentinel-driven; fails when either file is reverted)", () => {
  it("real permission gate AND real Settings restore both delegate to the shared semantics module", async () => {
    // ── 1. window-init.js — drive the REAL Electron permission gate ──
    let permReqHandler = null;
    let permChkHandler = null;
    const session = {
      setSpellCheckerDictionaryDownloadPath() {},
      setSpellCheckerLanguages() {},
      setPermissionRequestHandler(fn) {
        permReqHandler = fn;
      },
      setPermissionCheckHandler(fn) {
        permChkHandler = fn;
      },
    };
    const winCtx = {
      mainWindow: { webContents: { session, on() {} } },
      path,
      fs: { mkdirSync() {} },
      app: { getPath: () => "/tmp" },
      loadConfig: () => ({ security: {} }), // fresh config — decision must come from the module, not literals
    };
    const winSandbox = {
      require: (id) => {
        if (id === "./shared/security-device-semantics") return SENTINEL;
        if (id === "./runtime/logger.js") return { debug() {}, warn() {}, info() {}, error() {} };
        if (id === "./runtime/startup-timing.js") return { tick() {}, mark() {}, lap() {} };
        if (id === "electron") return {}; // not touched at module load; guarded at call sites
        throw new Error("unexpected require during window-init.js load: " + id);
      },
      console: { log() {}, warn() {}, error() {}, debug() {} },
      process: { env: {} },
      module: { exports: {} },
      setTimeout,
      clearTimeout,
    };
    const winCode = fs.readFileSync(path.join(ROOT, "src/window-init.js"), "utf8");
    vm.runInContext(winCode, vm.createContext(winSandbox), { filename: "window-init.js" });
    expect(typeof winSandbox._wiHardenSession).toBe("function");
    winSandbox._wiHardenSession(winCtx);
    expect(permReqHandler).toBeTypeOf("function");
    expect(permChkHandler).toBeTypeOf("function");

    const reqCam = await new Promise((res) => permReqHandler(null, "media", res, { mediaTypes: ["video"] }));
    expect(reqCam, "camera permission decision must come from the shared module").toBe("CAM-ALLOWED-FROM-MODULE");
    const reqMic = await new Promise((res) => permReqHandler(null, "media", res, { mediaTypes: ["audio"] }));
    expect(reqMic, "microphone permission decision must come from the shared module").toBe("MIC-ALLOWED-FROM-MODULE");
    expect(permChkHandler(null, "microphone"), "permission-check microphone must come from the shared module").toBe(
      "MIC-ALLOWED-FROM-MODULE",
    );

    // ── 2. security-safety.js — drive the REAL Settings restore path ──
    const els = {};
    const ids = [
      "security-locked-mode",
      "agent-mode-consent",
      "security-unlocked-sections",
      "camera-access",
      "microphone-access",
      "file-access",
      "desktop-automation-enabled",
      "software-control-apps-enabled",
      "shell-commands-enabled",
      "mcp-plugins-enabled",
      "browser-control-user-toggle",
      "browser-control-enabled",
      "require-pc-confirmation",
      "safe-mode-status-label",
      "browser-tier-section",
      "voice-language",
      "safety-speed-slider",
      "safety-fight-detection",
      "agent-capability-locks",
      "security-active-banner",
      "security-active-status",
      "security-active-tools",
      "desktop-automation-notice",
      "automation-dependency-notice",
      "btier-isolated-label",
      "btier-user-label",
      "btier-isolated-check",
      "btier-user-check",
      "btier-user-requires",
      "message-input",
    ];
    for (const id of ids) els[id] = makeEl(id);
    const persisted = {}; // fresh config — restore direction must come from the module
    const uiSandbox = {
      window: {
        YOY: {
          loadSecurity: async () => JSON.parse(JSON.stringify(persisted)),
          saveSecurity: async (sec) => {
            Object.assign(persisted, sec);
          },
          qaLogEvent: async () => {},
        },
        YOYDeviceSemantics: SENTINEL,
        showToast: () => {},
        selectBrowserTier: () => {},
        updateSecurityBanner: () => {},
      },
      YOYDeviceSemantics: SENTINEL, // both resolver arms of security-safety.js see the sentinel
      document: {
        getElementById: (id) => els[id] || null,
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener() {},
        readyState: "complete",
      },
      console: { log() {}, warn() {}, error() {} },
      setTimeout,
      clearTimeout,
      showToast: () => {},
      selectBrowserTier: () => {},
      onAgentModeConsentChange: () => {},
    };
    const uiCode = fs.readFileSync(path.join(ROOT, "src/renderer/js/security-safety.js"), "utf8");
    const uiCtx = vm.createContext(uiSandbox);
    vm.runInContext(uiCode, uiCtx, { filename: "security-safety.js" });
    expect(typeof uiCtx.loadSecuritySettings).toBe("function");
    await uiCtx.loadSecuritySettings();
    await new Promise((r) => setTimeout(r, 50));
    expect(els["camera-access"].checked, "camera checkbox state must come from the shared module").toBe(
      "CAM-CHECKED-FROM-MODULE",
    );
    expect(els["microphone-access"].checked, "microphone checkbox state must come from the shared module").toBe(
      "MIC-CHECKED-FROM-MODULE",
    );
  });
});

// [2026-12-13 re-anchor, Grace — app-control single-permission gate] App control now follows ONE
// permission: security.desktopAutomation (appControl: daOn). The old rule required BOTH desktop
// automation AND softwareControlApps, which left a fresh install — configs carry no appControl key —
// permanently dormant with zero log output. Pinned so it cannot regress.
it("app control derives from desktopAutomation alone (no third switch)", () => {
  const fsx = require("fs");
  const pth = require("path");
  const src = fsx.readFileSync(pth.join(__dirname, "..", "..", "renderer", "js", "security-safety.js"), "utf8");
  expect(src).toContain("appControl: daOn,");
  expect(src).not.toContain("appControl: daOn && scOn,");
});

// [guard-drift re-anchor 2026-12-19] src/renderer/js/security-safety.js touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.

// [guard-drift re-anchor 2026-12-20] src/renderer/js/security-safety.js touched by the F1 window-export fix (onSoftwareControlToggle);
// assertions unchanged — re-verified green by running the suite.
// [guard-drift re-anchor 2026-12-20g] src/renderer/index.html + src/renderer/js/security-safety.js touched by the security-banner copy fix (PR #5269); this guard's assertions were re-run green in the same change — re-anchored per the guard-drift union rule.
