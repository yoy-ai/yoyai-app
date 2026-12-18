#!/usr/bin/env node
/**
 * browser-recon.js — Multi-browser reconnaissance for YOY PC Automation.
 *
 * Mission: PC Automation × Multi-Browser (W1).
 * Purpose: Single source of truth for which browsers exist on this machine,
 * their families, their profile dirs, and whether a CDP endpoint is live.
 *
 * Output: human-readable table (stdout) + machine-readable JSON (--json).
 *
 * Rules honoured:
 *   - NEVER writes to a user profile dir (read-only stat only).
 *   - No recursive grep; only direct path checks.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const net = require("net");
const { execSync } = require("child_process");

// ── Browser registry ────────────────────────────────────────────────────────
// family: chromium (CDP-capable) | safari (AppleScript/WebKit) | firefox (WebDriver BiDi)
const REGISTRY = [
  { name: "Chrome", family: "chromium", mac: "/Applications/Google Chrome.app", win: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", linux: ["google-chrome", "google-chrome-stable"] },
  { name: "Edge", family: "chromium", mac: "/Applications/Microsoft Edge.app", win: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", linux: ["microsoft-edge", "microsoft-edge-stable"] },
  { name: "Brave", family: "chromium", mac: "/Applications/Brave Browser.app", win: "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe", linux: ["brave-browser"] },
  { name: "Opera", family: "chromium", mac: "/Applications/Opera.app", win: "C:\\Program Files\\Opera\\launcher.exe", linux: ["opera"] },
  { name: "Vivaldi", family: "chromium", mac: "/Applications/Vivaldi.app", win: "C:\\Program Files\\Vivaldi\\Application\\vivaldi.exe", linux: ["vivaldi"] },
  { name: "Arc", family: "chromium", mac: "/Applications/Arc.app", win: null, linux: null },
  { name: "Chromium", family: "chromium", mac: "/Applications/Chromium.app", win: null, linux: ["chromium", "chromium-browser"] },
  { name: "Safari", family: "safari", mac: "/Applications/Safari.app", win: null, linux: null },
  { name: "Firefox", family: "firefox", mac: "/Applications/Firefox.app", win: "C:\\Program Files\\Mozilla Firefox\\firefox.exe", linux: ["firefox"] },
];

// User profile dirs (READ-ONLY — never write here)
const PROFILE_DIRS = {
  Chrome: path.join(os.homedir(), "Library/Application Support/Google/Chrome"),
  Edge: path.join(os.homedir(), "Library/Application Support/Microsoft Edge"),
  Brave: path.join(os.homedir(), "Library/Application Support/BraveSoftware/Brave-Browser"),
  Opera: path.join(os.homedir(), "Library/Application Support/com.operasoftware.Opera"),
  Vivaldi: path.join(os.homedir(), "Library/Application Support/Vivaldi"),
  Arc: path.join(os.homedir(), "Library/Application Support/Arc"),
  Chromium: path.join(os.homedir(), "Library/Application Support/Chromium"),
  Firefox: path.join(os.homedir(), "Library/Application Support/Firefox"),
};

function readVersion(appPath) {
  try {
    const plist = path.join(appPath, "Contents", "Info.plist");
    const out = execSync(`defaults read "${plist}" CFBundleShortVersionString 2>/dev/null`, { encoding: "utf8" }).trim();
    return out || "unknown";
  } catch (_) {
    return "unknown";
  }
}

function macInstalled() {
  if (process.platform !== "darwin") return false;
  return true;
}

function hasUserProfile(name) {
  const dir = PROFILE_DIRS[name];
  if (!dir) return false;
  try {
    return fs.existsSync(dir);
  } catch (_) {
    return false;
  }
}

function detectInstalled() {
  const rows = [];
  for (const b of REGISTRY) {
    let present = false;
    let version = "unknown";
    if (currentPlatform() === "darwin") {
      present = !!(b.mac && fs.existsSync(b.mac));
      if (present) version = readVersion(b.mac);
    } else if (currentPlatform() === "win32") {
      present = !!(b.win && fs.existsSync(b.win));
    } else {
      for (const bin of b.linux || []) {
        try {
          execSync(`command -v ${bin}`, { stdio: "ignore" });
          present = true;
          break;
        } catch (_) {
          /* not found */
        }
      }
    }
    rows.push({
      name: b.name,
      family: b.family,
      installed: present,
      version,
      userProfile: hasUserProfile(b.name),
      cdpCapable: b.family === "chromium",
    });
  }
  return rows;
}

function currentPlatform() {
  return process.platform;
}

// ── CDP endpoint probe (read-only) ──────────────────────────────────────────
function probePort(port, host = "127.0.0.1", timeout = 800) {
  return new Promise((resolve) => {
    const s = new net.Socket();
    let done = false;
    const finish = (open) => {
      if (done) return;
      done = true;
      s.destroy();
      resolve(open);
    };
    s.setTimeout(timeout);
    s.on("connect", () => finish(true));
    s.on("timeout", () => finish(false));
    s.on("error", () => finish(false));
    s.connect(port, host);
  });
}

async function probeCdp(ports) {
  const out = [];
  for (const p of ports) {
    const open = await probePort(p);
    out.push({ port: p, listening: open });
  }
  return out;
}

async function main() {
  const json = process.argv.includes("--json");
  const rows = detectInstalled();
  const cdp = await probeCdp([9222, 9223]);

  const result = {
    platform: currentPlatform(),
    generatedAt: new Date().toISOString(),
    browsers: rows,
    cdpPorts: cdp,
    summary: {
      installedChromium: rows.filter((r) => r.installed && r.family === "chromium").map((r) => r.name),
      installedSafari: rows.filter((r) => r.installed && r.family === "safari").map((r) => r.name),
      installedFirefox: rows.filter((r) => r.installed && r.family === "firefox").map((r) => r.name),
      cdpLive: cdp.filter((c) => c.listening).map((c) => c.port),
    },
  };

  if (json) {
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    return;
  }

  console.log(`YOY Browser Recon — ${result.platform} — ${result.generatedAt}\n`);
  console.log("| Browser | Family | Installed | Version | User Profile | CDP-capable |");
  console.log("|---------|--------|-----------|---------|--------------|-------------|");
  for (const r of rows) {
    console.log(`| ${r.name} | ${r.family} | ${r.installed ? "yes" : "no"} | ${r.version} | ${r.userProfile ? "yes" : "no"} | ${r.cdpCapable ? "yes" : "no"} |`);
  }
  console.log("\nCDP ports:");
  for (const c of cdp) console.log(`  :${c.port} — ${c.listening ? "LISTENING" : "closed"}`);
  console.log(`\nInstalled Chromium-family: ${result.summary.installedChromium.join(", ") || "(none)"}`);
  console.log(`Installed others: ${[...result.summary.installedSafari, ...result.summary.installedFirefox].join(", ") || "(none)"}`);
}

main().catch((e) => {
  console.error("recon failed:", e.message);
  process.exit(1);
});

module.exports = { REGISTRY, PROFILE_DIRS, detectInstalled };
