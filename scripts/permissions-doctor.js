#!/usr/bin/env node
/**
 * permissions-doctor.js — YOY macOS Permission Doctor
 * ---------------------------------------------------
 * ONE guided flow instead of hunting through System Settings:
 *   1. Detects exactly which macOS permissions are missing
 *   2. Opens the EXACT Settings pane for each missing one
 *   3. Polls until granted, then confirms — no restart needed
 *
 * Usage:  npm run permissions   (or: node scripts/permissions-doctor.js)
 *
 * 2026-08-30 ACCURACY FIXES (no more false alarms):
 *   - ScreenRecording: probes the REAL Electron binary via
 *     systemPreferences.getMediaAccessStatus("screen") — the same API the app
 *     uses. The old `screencapture` CLI test probed the CLI's own TCC entry
 *     (never granted) → permanent false "MISSING".
 *   - Accessibility: removed the `version` fallback — running `--version`
 *     proves the binary executes, NOT that AX permission is granted.
 *     Ground truth = the helper actually enumerating windows.
 */
const { execFileSync, execSync, spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const HELPER = path.join(__dirname, "..", "src", "tools", "a11y-helper", "a11y-tree");
const ELECTRON_BIN = path.join(__dirname, "..", "node_modules", ".bin", "electron");
const SR_PROBE = "/tmp/yoy-sr-probe.js";
const DEEP_LINKS = {
  Accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
  ScreenRecording: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
  InputMonitoring: "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent",
  FullDiskAccess: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
  Automation: null, // no public deep link — triggered via real AppleEvent
};

const C = { green: "\x1b[32m", red: "\x1b[31m", yellow: "\x1b[33m", dim: "\x1b[2m", reset: "\x1b[0m" };
const ok = (m) => console.log(`  ${C.green}✔${C.reset} ${m}`);
const bad = (m) => console.log(`  ${C.red}✘${C.reset} ${m}`);
const info = (m) => console.log(`  ${C.yellow}›${C.reset} ${m}`);
const dim = (m) => console.log(`  ${C.dim}${m}${C.reset}`);

let lastSRStatus = ""; // raw probe status, for diagnostics when denied

function checkAccessibility() {
  // Ground truth ONLY: the helper must actually enumerate windows via the AX API.
  // (The old `version` fallback proved the binary runs — not that permission is
  //  granted. That caused false "granted" reports. Removed 2026-08-30.)
  try {
    const out = execFileSync(HELPER, ["windows", "--json"], { timeout: 15000, encoding: "utf8" });
    const data = JSON.parse(out);
    return Array.isArray(data) && data.length > 0;
  } catch { return false; }
}

function legacyScreenRecordingCheck() {
  // Last-resort fallback when the Electron probe can't run (no electron bin).
  // NOTE: this measures the CALLING process's TCC entry, so on its own it can
  // only prove "granted", never "denied". We only trust a positive here.
  try {
    const tmp = "/tmp/yoy-perm-probe.png";
    execSync(`screencapture -x "${tmp}" 2>/dev/null`, { timeout: 8000 });
    const st = fs.statSync(tmp);
    fs.unlinkSync(tmp);
    return st.size > 10000; // blocked capture = tiny/blank
  } catch { return false; }
}

function checkScreenRecording() {
  // Probe the REAL Electron binary the app runs as — same API the app uses.
  // Returns true only on "granted"; anything else is honestly reported.
  try {
    if (!fs.existsSync(ELECTRON_BIN)) {
      lastSRStatus = "probe-unavailable (legacy check used)";
      return legacyScreenRecordingCheck();
    }
    if (!fs.existsSync(SR_PROBE)) {
      fs.writeFileSync(SR_PROBE, `const { app, systemPreferences } = require("electron");
try { if (app.dock) app.dock.hide(); } catch (_) {}
app.whenReady().then(() => {
  try { console.log("PROBE:" + systemPreferences.getMediaAccessStatus("screen")); }
  catch (e) { console.log("PROBE:error:" + e.message); }
  app.exit(0);
}).catch((e) => { console.log("PROBE:error:" + e.message); app.exit(0); });
`);
    }
    const out = execFileSync(ELECTRON_BIN, [SR_PROBE], { timeout: 30000, encoding: "utf8" });
    const m = out.match(/PROBE:([^\n]*)/);
    const status = m ? m[1].trim() : "no-output";
    lastSRStatus = status;
    return status === "granted";
  } catch (e) {
    lastSRStatus = "probe-failed: " + (e.message || String(e)).slice(0, 120);
    return legacyScreenRecordingCheck();
  }
}

function checkAutomation() {
  try {
    const r = spawnSync("osascript", ["-e", 'tell application "System Events" to get name of first process'], {
      timeout: 8000, encoding: "utf8",
    });
    return r.status === 0 && !r.stderr.includes("-1743");
  } catch { return false; }
}

function openPane(name) {
  const link = DEEP_LINKS[name];
  if (!link) return false;
  execSync(`open "${link}"`, { stdio: "ignore" });
  return true;
}

function triggerAutomationDialog() {
  // Firing a real AppleEvent surfaces macOS's native consent dialog
  spawnSync("osascript", ["-e", 'tell application "System Events" to get name of first process'], {
    timeout: 5000, stdio: "ignore",
  });
}

function waitFor(check, label, timeoutMs = 120000) {
  const start = Date.now();
  process.stdout.write(`  ${C.yellow}›${C.reset} waiting for ${label} grant`);
  while (Date.now() - start < timeoutMs) {
    if (check()) { process.stdout.write(` ${C.green}✔ GRANTED${C.reset}\n`); return true; }
    process.stdout.write(".");
    execSync("sleep 2");
  }
  process.stdout.write(` ${C.red}✘ timeout${C.reset}\n`);
  return false;
}

// ── [P4b-2026-11-08] AUTO-SPAWN GUARD ──────────────────────────────────────
// a11y-tools.js _autoRunPermissionDoctor() spawns this script detached with
// stdio:"ignore" (no TTY). In that mode the guided flow is INVISIBLE to the
// user — it just pops System Settings panes + loops osascript every 2s for
// 120s per permission (the "settings window keeps opening by itself" bug).
// Fix: detached/auto-spawned (no controlling terminal) => log & exit 0.
// A human running `npm run permissions` in a terminal (TTY present) still
// gets the full guided fix flow, unchanged.
// ── [2026-11-09] FILE/ENV KILL-SWITCH ─────────────────────────────────────
// Boss-level suppression of the recurring System-Settings eruptions. Works
// even when the script is run from a real TTY or with --force, because the
// TTY guard below only covers the auto-spawn case.
try {
  const _kill = require("path").join(require("os").homedir(), ".yoy-suppress-permission-popups");
  if (
    require("fs").existsSync(_kill) ||
    String(process.env.YOY_SUPPRESS_PERMISSION_POPUPS || "") === "1"
  ) {
    console.error(
      "[permissions-doctor] suppressed by kill-switch (~/.yoy-suppress-permission-popups) — no Settings panes opened.",
    );
    process.exit(0);
  }
} catch (_) {
  /* fail-open */
}

if (!process.stdout.isTTY && !process.argv.includes("--force")) {
  console.error(
    "[permissions-doctor] auto-spawned without a terminal — suppressed " +
    "(System Settings panes NOT opened). Run `npm run permissions` " +
    "manually in a terminal for the guided flow."
  );
  process.exit(0);
}

async function main() {
  const checkOnly = process.argv.includes("--check");
  console.log(`\n${C.green}== YOY macOS Permission Doctor ==${C.reset}`);
  console.log("Detecting current grant state...\n");

  const results = {
    Accessibility: checkAccessibility(),
    ScreenRecording: checkScreenRecording(),
    Automation: checkAutomation(),
  };

  for (const [name, granted] of Object.entries(results)) {
    granted ? ok(`${name}: granted`) : bad(`${name}: MISSING`);
  }
  if (!results.ScreenRecording && lastSRStatus) {
    dim(`  ScreenRecording probe status: ${lastSRStatus}`);
  }
  console.log("");

  const missing = Object.entries(results).filter(([, v]) => !v).map(([k]) => k);
  if (missing.length === 0) {
    console.log(`${C.green}All permissions are live — no action needed.${C.reset}\n`);
    return;
  }

  if (checkOnly) {
    console.log(`${C.yellow}Missing: ${missing.join(", ")}${C.reset}`);
    console.log(`Re-run without --check for the guided fix flow.\n`);
    return;
  }

  console.log(`${C.yellow}Opening System Settings for the missing permission(s)...${C.reset}`);
  for (const name of missing) {
    if (name === "Automation") {
      info("Automation: firing a test AppleEvent to surface the consent dialog");
      triggerAutomationDialog();
      dim("  (in the dialog: choose your YOY app → check 'Always Allow')");
    } else if (openPane(name)) {
      info(`${name}: opened Settings pane (${DEEP_LINKS[name]})`);
    }
  }

  console.log("\nClick Allow / Always Allow in each dialog, then I'll confirm automatically.\n");
  for (const name of missing) {
    const check = name === "Accessibility" ? checkAccessibility
      : name === "ScreenRecording" ? checkScreenRecording
      : checkAutomation;
    if (waitFor(check, name)) results[name] = true;
  }

  console.log("");
  if (Object.values(results).every(Boolean)) {
    console.log(`${C.green}== All permissions granted. This should now persist across launches. ==${C.reset}\n`);
  } else {
    const still = Object.entries(results).filter(([, v]) => !v).map(([k]) => k);
    console.log(`${C.red}Still missing: ${still.join(", ")}${C.reset}`);
    if (!results.ScreenRecording && lastSRStatus) {
      dim(`  ScreenRecording probe status: ${lastSRStatus}`);
    }
    console.log("Re-run 'npm run permissions' after granting, or check System Settings → Privacy & Security.\n");
  }
}

main().catch((e) => { console.error("Permission doctor failed:", e.message); process.exit(1); });
