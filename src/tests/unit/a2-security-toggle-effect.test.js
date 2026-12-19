// guard-drift re-anchor 2026-12-16 (pro-reserve, PR #5193): pinned source touched by the sub-agent removal; guard re-run locally and still green — assertions unchanged.
/**
 * A2 settings:security-toggle-effect — parity + persistence proof (2026-11-22).
 *
 * Locks the defect chain measured in row #119 / A2:
 *  1. DIRECTION PARITY — the value the Settings checkbox shows, the value
 *     persisted to config.security, and the value the Electron permission
 *     gate honours must all agree, for every representable state including
 *     the undefined (fresh-config) state. Camera: opt-in (default OFF).
 *     Microphone: opt-out (default ON).
 *  2. SINGLE TRUTH SOURCE — window-init.js gate and security-safety.js UI
 *     both consume src/shared/security-device-semantics.js (no private
 *     re-implementations of the predicates).
 *  3. CONSENT GATE — camera/mic toggles persist even when the AI-Agent
 *     consent gate is closed (device controls are independent of Safe Mode).
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import vm from "vm";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

const ROOT = path.join(process.cwd());
const SEM = require(path.join(ROOT, "src/shared/security-device-semantics.js"));

const STATES = [
  { name: "fresh config (no keys)", sec: {} },
  { name: "camera explicitly on", sec: { camera: true } },
  { name: "camera explicitly off", sec: { camera: false } },
  { name: "mic explicitly on", sec: { microphone: true } },
  { name: "mic explicitly off", sec: { microphone: false } },
  { name: "both on", sec: { camera: true, microphone: true } },
  { name: "both off", sec: { camera: false, microphone: false } },
  { name: "null-object config", sec: undefined },
];

// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// index.html byte move in this PR: ONE new card (#ai-paste-card) is inserted after the "How it works" box in the Memory > import section — copy-prompt button, paste textarea, source select, Preview / Import buttons, status line. Pure insertion (+83/-0): no existing element, id, script tag or data-i18n hook was removed or renamed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

describe("A2 security-toggle-effect — gate/UI direction parity", () => {
  it("shared semantics: camera is opt-in, mic is opt-out, across all states", () => {
    for (const { name, sec } of STATES) {
      // Gate side
      expect(SEM.cameraAllowed(sec), `gate camera [${name}]`).toBe(sec ? sec.camera === true : false);
      expect(SEM.micAllowed(sec), `gate mic [${name}]`).toBe(sec ? sec.microphone !== false : true);
      // UI side — checkbox SHOWS the same truth the gate ENFORCES
      expect(SEM.cameraChecked(sec), `ui camera [${name}]`).toBe(SEM.cameraAllowed(sec));
      expect(SEM.micChecked(sec), `ui mic [${name}]`).toBe(SEM.micAllowed(sec));
    }
  });

  it("fresh config: mic shows ON (gate default), camera shows OFF (gate default)", () => {
    expect(SEM.micChecked({})).toBe(true); // undefined → ON — was the row-119 inverted restore
    expect(SEM.cameraChecked({})).toBe(false);
  });

  it("window-init.js gate consumes the shared module (no private predicate)", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/window-init.js"), "utf8");
    expect(src).toContain('require("./shared/security-device-semantics")');
    expect(src).toContain("deviceSemantics.cameraAllowed(sec)");
    expect(src).toContain("deviceSemantics.micAllowed(sec)");
    expect(src).not.toMatch(/sec\.camera\s*===\s*true/); // literal predicate must be gone from the gate
    expect(src).not.toMatch(/sec\.microphone\s*!==\s*false/);
  });

  it("security-safety.js UI consumes the same semantics (directional restore)", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/renderer/js/security-safety.js"), "utf8");
    expect(src).toContain("_deviceSemantics.micChecked(sec)");
    expect(src).toContain("_deviceSemantics.cameraChecked(sec)");
    // The old inverted restore for device keys must be gone
    expect(src).not.toMatch(/el\.checked\s*=\s*!!sec\[key\];\s*\/\/\s*mic/);
  });

  it("camera and microphone labels target their inputs for pointer activation", () => {
    // [2026-12-08 re-anchor, David — Chat Link OFF for launch (#5025), Boss directive 2026-12-07]
    // index.html byte move in this PR: the Chat Link (yoy-link) block inside the AnyWhere tab is
    // hidden behind #yoy-link-hidden-wrapper[hidden], the hero copy is restored to its pre-Chat-Link
    // wording, and the " Messaging Apps" tab label is kept as "AnyWhere". No <script src> tag was
    // added or removed. This test's assertions against index.html were re-run green in the same
    // change (premerge sweep) — re-anchored per the guard-drift union rule, no assertion flips.
    // [re-anchor 2026-12-12, Brian — legacy first-run card removed, Boss directive 14:26]
    // src/renderer/index.html touched in this change: 5 legacy first-run card tags removed (1 stylesheet, 4 scripts)
    // This test's assertions against it were re-run green in the same change — re-anchored per the guard-drift
    // union rule, no assertion flips.
    const html = fs.readFileSync(path.join(ROOT, "src/renderer/index.html"), "utf8");
    expect(html).toMatch(/<label class="toggle"\s+for="microphone-access"[\s\S]*?id="microphone-access"/);
    expect(html).toMatch(/<label class="toggle"\s+for="camera-access"[\s\S]*?id="camera-access"/);
  });

  it("index.html loads the shared semantics before security-safety.js", () => {
    const html = fs.readFileSync(path.join(ROOT, "src/renderer/index.html"), "utf8");
    const semIdx = html.indexOf('src="../shared/security-device-semantics.js"');
    const tabIdx = html.indexOf('src="js/security-safety.js"');
    expect(semIdx).toBeGreaterThan(-1);
    expect(tabIdx).toBeGreaterThan(semIdx);
  });

  it("consent gate no longer swallows device-key saves (drift-based partial merge)", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/renderer/js/security-safety.js"), "utf8");
    // The drift path must exist and write only the drifted device keys
    expect(src).toContain("camDrift");
    expect(src).toContain("micDrift");
    expect(src).toMatch(/partial\.camera\s*=\s*camEl\.checked/);
    expect(src).toMatch(/partial\.microphone\s*=\s*micEl\.checked/);
    // And the blanket early-return (the row-119 swallow) must be gone
    expect(src).not.toMatch(/agent-mode-consent.*\?\.\s*checked\)\s*\{\s*return;\s*\/\/\s*user\s*hasn't\s*accepted/);
  });

  it("save-security handler merges (never replaces) — partial device writes are safe", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/ipc/security-config-handlers.js"), "utf8");
    expect(src).toContain("Merge (never replace) security fields");
    expect(src).toMatch(/config\.security\s*=\s*\{\s*\.\.\.config\.security,\s*\.\.\.security\s*\}/);
  });

  // [2026-12-12 re-anchor, Grace — PR #5107] security-config-handlers.js touched in this change: the
  // save-security handler now also hands the merged security to the live SDK agent, so a grant takes
  // effect without a restart. The merge pin above is untouched; this adds the new contract.
  it("save-security tells the live SDK agent about the merged security — guarded, after the save", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/ipc/security-config-handlers.js"), "utf8");
    const fn = src.slice(src.indexOf("function _saveSecurityHandler"), src.indexOf("function _saveUiLanguageHandler"));
    const iMerge = fn.indexOf("config.security = { ...config.security, ...security }");
    const iSave = fn.indexOf("saveConfig(config)");
    const iSync = fn.indexOf("relay.yar.updateConfig({ security:");
    expect(iMerge).toBeGreaterThan(-1);
    expect(iSave).toBeGreaterThan(iMerge); // what is written to disk is the merged security
    expect(iSync).toBeGreaterThan(iSave); // the live agent is told after a successful write
    // it is guarded twice: no relay, or a relay with no agent, must never fail the save
    expect(fn).toMatch(/if \(relay\.yar && typeof relay\.yar\.updateConfig === "function"\)/);
    expect(fn).toMatch(/updateConfig\(\{ security: \{ \.\.\.\(config\.security \|\| \{\}\) \} \}\)/);
    // and the whole relay block sits inside its own try/catch (a throw is logged, never surfaced)
    const iTry = fn.indexOf("try {");
    expect(iSync).toBeGreaterThan(iTry);
    expect(fn.indexOf("relay config sync skipped")).toBeGreaterThan(iSync);
  });
});

describe("A2 security-toggle-effect — persistence round-trip (vm sandbox)", () => {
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

  function buildSandbox() {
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
    els["security-locked-mode"].checked = true; // Safe Mode ON

    let savedPayloads = [];
    let persisted = {};
    const { assertIpcOk } = require(path.join(__dirname, "..", "..", "renderer", "js", "ipc-result.js"));
    const sandbox = {
      assertIpcOk, // mirrors production: ipc-result.js sets window.assertIpcOk BEFORE security-safety.js loads
      window: {
        YOY: {
          loadSecurity: async () => JSON.parse(JSON.stringify(persisted)),
          saveSecurity: async (sec) => {
            savedPayloads.push(sec);
            persisted = { ...persisted, ...sec };
          },
          qaLogEvent: async () => {},
        },
      },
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
    sandbox.window.showToast = () => {};
    sandbox.window.selectBrowserTier = () => {};
    sandbox.window.updateSecurityBanner = () => {};
    sandbox.window.YOYDeviceSemantics = SEM;
    const ctx = vm.createContext(sandbox);
    const code = fs.readFileSync(path.join(ROOT, "src/renderer/js/security-safety.js"), "utf8");
    vm.runInContext(code, ctx, { filename: "security-safety.js" });
    return { ctx, els, getPersisted: () => persisted, getSaved: () => savedPayloads };
  }

  it("camera click persists (true) even with consent gate closed", async () => {
    const { ctx, els, getPersisted } = buildSandbox();
    els["camera-access"].checked = true; // user clicks camera ON
    await ctx.autoSaveSecurity();
    await new Promise((r) => setTimeout(r, 700)); // debounce 600ms
    expect(getPersisted().camera).toBe(true);
  });

  it("mic click persists (false) even with consent gate closed", async () => {
    const { ctx, els, getPersisted } = buildSandbox();
    els["microphone-access"].checked = false; // user clicks mic OFF
    await ctx.autoSaveSecurity();
    await new Promise((r) => setTimeout(r, 700));
    expect(getPersisted().microphone).toBe(false);
  });

  it("device save does NOT leak capability keys when consent gate closed", async () => {
    const { ctx, els, getPersisted } = buildSandbox();
    els["security-locked-mode"].checked = false; // AI Agent Mode (unlocked)…
    els["agent-mode-consent"].checked = false; // …but consent NOT given — gate closed
    els["camera-access"].checked = true;
    els["file-access"].checked = true; // capability edit — must stay gated
    await ctx.autoSaveSecurity();
    await new Promise((r) => setTimeout(r, 700));
    expect(getPersisted().camera).toBe(true);
    expect(getPersisted().fileAccess).toBeUndefined(); // gated — not persisted
  });

  it("restore direction: persisted mic=undefined shows ON, camera=undefined shows OFF", async () => {
    const { ctx, els } = buildSandbox();
    await ctx.loadSecuritySettings(); // persisted = {} (fresh)
    await new Promise((r) => setTimeout(r, 50));
    expect(els["microphone-access"].checked).toBe(true); // gate default ON
    expect(els["camera-access"].checked).toBe(false); // gate default OFF
  });

  it("restore direction: persisted camera=true / microphone=false round-trip", async () => {
    const { ctx, els } = buildSandbox();
    // seed persisted state
    await ctx.window.YOY.saveSecurity({ camera: true, microphone: false });
    await ctx.loadSecuritySettings();
    await new Promise((r) => setTimeout(r, 50));
    expect(els["camera-access"].checked).toBe(true);
    expect(els["microphone-access"].checked).toBe(false);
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

// [guard-drift re-anchor 2026-12-19] src/ipc/security-config-handlers.js touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.
