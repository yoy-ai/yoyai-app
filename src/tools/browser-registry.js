/**
 * browser-registry.js — Generalized multi-browser adapter registry (W2)
 *
 * Mission: PC Automation × Multi-Browser.
 *
 * Why: cdp-browser.js::findChromeBinary() hard-coded ONLY Chrome/Edge/Chromium.
 * This module generalizes executable discovery for the WHOLE Chromium family
 * (Chrome, Edge, Brave, Opera, Vivaldi, Arc, Chromium) plus Safari + Firefox,
 * and guarantees a STRUCTURED result — an unknown browser name NEVER throws.
 *
 * Contract (every resolve* / discover* call returns this shape, never throws):
 *   { ok: true,  browser, family, executable, profileDir, cdpCapable }
 *   { ok: false, code: "UNKNOWN_BROWSER" | "NOT_INSTALLED", error, browser, available: [] }
 *
 * Hard rule: this module is READ-ONLY. It only stats paths — it never writes to
 * any browser profile dir.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execSync } = require("child_process");

// ── Registry definition ─────────────────────────────────────────────────────
// profile: macOS profile dir relative to homedir (READ-ONLY).
const BROWSER_DEFS = {
  chrome: {
    name: "Chrome",
    family: "chromium",
    cdpCapable: true,
    mac: ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
    win: [
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    ],
    linux: ["google-chrome", "google-chrome-stable"],
    profile: "Library/Application Support/Google/Chrome",
  },
  edge: {
    name: "Edge",
    family: "chromium",
    cdpCapable: true,
    mac: ["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"],
    win: ["C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"],
    linux: ["microsoft-edge", "microsoft-edge-stable"],
    profile: "Library/Application Support/Microsoft Edge",
  },
  brave: {
    name: "Brave",
    family: "chromium",
    cdpCapable: true,
    mac: ["/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"],
    win: ["C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe"],
    linux: ["brave-browser"],
    profile: "Library/Application Support/BraveSoftware/Brave-Browser",
  },
  opera: {
    name: "Opera",
    family: "chromium",
    cdpCapable: true,
    mac: ["/Applications/Opera.app/Contents/MacOS/Opera"],
    win: ["C:\\Program Files\\Opera\\launcher.exe"],
    linux: ["opera"],
    profile: "Library/Application Support/com.operasoftware.Opera",
  },
  vivaldi: {
    name: "Vivaldi",
    family: "chromium",
    cdpCapable: true,
    mac: ["/Applications/Vivaldi.app/Contents/MacOS/Vivaldi"],
    win: ["C:\\Program Files\\Vivaldi\\Application\\vivaldi.exe"],
    linux: ["vivaldi"],
    profile: "Library/Application Support/Vivaldi",
  },
  arc: {
    name: "Arc",
    family: "chromium",
    cdpCapable: true,
    // Arc uses a non-standard profile layout — resolved explicitly, never assumed.
    mac: ["/Applications/Arc.app/Contents/MacOS/Arc"],
    win: [],
    linux: [],
    profile: "Library/Application Support/Arc/User Data",
  },
  chromium: {
    name: "Chromium",
    family: "chromium",
    cdpCapable: true,
    mac: ["/Applications/Chromium.app/Contents/MacOS/Chromium"],
    win: [],
    linux: ["chromium", "chromium-browser"],
    profile: "Library/Application Support/Chromium",
  },
  safari: {
    name: "Safari",
    family: "safari",
    cdpCapable: false,
    mac: ["/Applications/Safari.app/Contents/MacOS/Safari"],
    win: [],
    linux: [],
    profile: null, // system-managed
  },
  firefox: {
    name: "Firefox",
    family: "firefox",
    cdpCapable: false,
    mac: ["/Applications/Firefox.app/Contents/MacOS/firefox"],
    win: ["C:\\Program Files\\Mozilla Firefox\\firefox.exe"],
    linux: ["firefox"],
    profile: "Library/Application Support/Firefox",
  },
};

// alias → canonical key
const ALIASES = {
  chrome: "chrome",
  "google chrome": "chrome",
  "google-chrome": "chrome",
  googlechrome: "chrome",
  edge: "edge",
  msedge: "edge",
  "microsoft edge": "edge",
  brave: "brave",
  "brave browser": "brave",
  "brave-browser": "brave",
  opera: "opera",
  vivaldi: "vivaldi",
  arc: "arc",
  chromium: "chromium",
  "chrome for testing": "chromium",
  safari: "safari",
  firefox: "firefox",
  mozilla: "firefox",
};

/**
 * Normalize a user/browser-supplied name to a canonical registry key.
 * @returns {string|null} canonical key or null if unknown
 */
function normalizeName(name) {
  if (!name || typeof name !== "string") return null;
  const key = name.trim().toLowerCase();
  return ALIASES[key] || (BROWSER_DEFS[key] ? key : null);
}

/**
 * Discover an executable path for a canonical key.
 * Injectable dependencies allow deterministic unit testing on any host.
 */
function discoverExecutable(key, deps = {}) {
  const def = BROWSER_DEFS[key];
  if (!def) return null;

  const platform = deps.platform || process.platform;
  const exists =
    deps.exists ||
    ((p) => {
      try {
        return fs.existsSync(p);
      } catch (_) {
        return false;
      }
    });
  const which = deps.which || defaultWhich;

  let candidates = [];
  if (platform === "darwin") candidates = def.mac;
  else if (platform === "win32") candidates = def.win;
  else candidates = def.linux;

  for (const c of candidates) {
    if (platform === "linux") {
      const resolved = which(c);
      if (resolved) return resolved;
    } else if (exists(c)) {
      return c;
    }
  }
  return null;
}

function defaultWhich(bin) {
  try {
    const out = execSync(`command -v ${bin}`, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return out || null;
  } catch (_) {
    return null;
  }
}

function resolveProfileDir(key, homedir = os.homedir()) {
  const def = BROWSER_DEFS[key];
  if (!def || !def.profile) return null;
  // Profile dirs are macOS-relative posix paths. Join as posix regardless of host
  // so the injected-deps determinism contract ("works on any host") holds on
  // Windows/Linux too (path.join would flip separators on win32 hosts).
  return String(homedir || "").replace(/[\\/]+$/, "") + "/" + def.profile;
}

/**
 * Resolve a browser by name into a STRUCTURED result. NEVER throws.
 * @param {string} name
 * @param {object} [deps] injectable { platform, exists, which, homedir }
 */
function resolveBrowser(name, deps = {}) {
  const key = normalizeName(name);
  if (!key) {
    return {
      ok: false,
      code: "UNKNOWN_BROWSER",
      error: `Unknown browser "${name}". Available: ${Object.values(BROWSER_DEFS)
        .map((d) => d.name)
        .join(", ")}`,
      browser: name || null,
      available: Object.values(BROWSER_DEFS).map((d) => d.name),
    };
  }

  const def = BROWSER_DEFS[key];
  const executable = discoverExecutable(key, deps);
  if (!executable) {
    return {
      ok: false,
      code: "NOT_INSTALLED",
      error: `Browser "${def.name}" is not installed on this machine.`,
      browser: def.name,
      family: def.family,
      cdpCapable: def.cdpCapable,
      available: listInstalledNames(deps),
    };
  }

  return {
    ok: true,
    browser: def.name,
    key,
    family: def.family,
    cdpCapable: def.cdpCapable,
    executable,
    profileDir: resolveProfileDir(key, deps.homedir),
  };
}

/**
 * Names of installed browsers — NON-RECURSIVE (used by resolveBrowser error paths).
 * Do NOT call resolveBrowser/listInstalled here: that would recurse infinitely when
 * nothing is installed (bug caught by the W2 acceptance test).
 */
function listInstalledNames(deps = {}) {
  return Object.keys(BROWSER_DEFS)
    .filter((k) => !!discoverExecutable(k, deps))
    .map((k) => BROWSER_DEFS[k].name);
}

// Non-recursive variant kept for resolveBrowser error paths:
function listAvailableNames(deps) {
  return listInstalledNames(deps);
}

/**
 * List every installed browser (structured, never throws).
 */
function listInstalled(deps = {}) {
  const out = [];
  for (const key of Object.keys(BROWSER_DEFS)) {
    const r = resolveBrowser(key, deps);
    if (r.ok) out.push(r);
  }
  return out;
}

/**
 * Return the full registry descriptor list with availability flags.
 */
function listRegistry(deps = {}) {
  return Object.keys(BROWSER_DEFS).map((key) => {
    const def = BROWSER_DEFS[key];
    const installed = !!discoverExecutable(key, deps);
    return {
      key,
      name: def.name,
      family: def.family,
      cdpCapable: def.cdpCapable,
      installed,
      profileDir: resolveProfileDir(key, deps.homedir),
    };
  });
}

module.exports = {
  BROWSER_DEFS,
  ALIASES,
  normalizeName,
  discoverExecutable,

  resolveBrowser,
  listInstalled,
  listRegistry,
};
