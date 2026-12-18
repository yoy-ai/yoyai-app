/**
 * session-bridge.js — Session Bridge **Tier 2** (W36)
 *
 * Mission: PC Automation × Multi-Browser.
 *
 * THE PROBLEM THIS SOLVES
 * -----------------------
 * live-browser.js (Tier 1) can attach read-only to a browser that ALREADY has a
 * CDP port open (`--remote-debugging-port=9222`). But a user's normal Chrome is
 * started WITHOUT that flag — and you cannot inject the flag into a running
 * process. So from Telegram, YOY always fell through to launching its own clean
 * isolated profile → zero logins → login wall → stop.
 *
 * This module closes that hole with three escalating strategies:
 *
 *   A. ATTACH   (zero risk)  — a CDP port is already live → attach read-only.
 *   B. CLONE    (safe)       — copy the user's real profile into a YOY-owned
 *                              clone dir, launch THAT with a debug port, attach.
 *                              The user's live browser is never touched and never
 *                              has to be quit. Cookies/Login Data/Local Storage
 *                              are carried over, so sessions survive (macOS
 *                              decrypts cookies with the same "Chrome Safe
 *                              Storage" Keychain item for the same user).
 *   C. PROFILE  (aggressive) — launch the user's REAL profile dir with a debug
 *                              port. Requires the browser to be fully quit
 *                              (single-instance lock) and EXPLICIT consent.
 *
 * HARD RULES
 * ----------
 *  1. Never throws — every entry point returns a STRUCTURED result.
 *  2. Never writes to a user profile dir. Clone only READS from it.
 *  3. Never silently stops — every failure returns `nextStep` the user can act on.
 *  4. Tier C requires an explicit consent token; Tier B requires consent only the
 *     first time a clone is created (reused clones are consent-free afterwards).
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const { spawn, execSync } = require("child_process");

const registry = require("./browser-registry");
const attach = require("./browser-attach");

const DEFAULT_PORT = 9222;
const DEFAULT_READY_TIMEOUT_MS = 15000;

// ── Lane B §5 — disk-hygiene silent-catch surfacing (2026-11-09) ──────────────
// Fail-open contract UNCHANGED: pruneClones still never throws and still returns
// { ok: true, removed } no matter what. The only change is that a sweep which
// silently no-ops (un-stat-able clone dirs, rmSync failures, unreadable root)
// now leaves a counter + one warn line instead of nothing at all.
const laneBCounters = {
  pruneStatSkipped: 0, // clone dir could not be stat'd → it can never age out
  pruneRemoveFailed: 0, // rmSync failed → stale clone left on disk
  pruneSweepFailed: 0, // whole-sweep readdir/stat failed → nothing pruned
  ownerCmdUnavailable: 0, // W38: process command line unreadable → owner cannot be verified
};
function laneBHygieneWarn(detail) {
  if (!globalThis.__yoySessionBridgeHygieneWarned) {
    globalThis.__yoySessionBridgeHygieneWarned = true;
    console.warn(
      `[session-bridge] ⚠️ ${detail} — failing open; further silent-failure issues in this process are counted silently (LaneB §5 / W38).`,
    );
  }
}

/** Where YOY keeps its own browser clones (never the user's real profile). */
function defaultCloneRoot() {
  // [AME v3 2026-10-28] Honour per-instance roots before the legacy default.
  // Before this, every instance wrote clones to ~/YOY/EricChan-Data/browser-clones,
  // so HQ instances (David/Brian/Eric) shared ONE clone folder and two agents
  // could attach to the same CDP endpoint (cross-contaminated browser sessions).
  if (process.env.YOY_BROWSER_CLONE_ROOT) return process.env.YOY_BROWSER_CLONE_ROOT;
  const _root = process.env.YOY_DATA_ROOT || process.env.YOY_DATA_DIR;
  if (_root) return path.join(_root, "browser-clones");
  const _inst = process.env.YOY_INSTANCE || "EricChan";
  return path.join(os.homedir(), "YOY", _inst + "-Data", "browser-clones");
}

// Directories inside a Chromium profile that hold NO session data but can be
// gigabytes. Skipped during clone so a clone is fast and small.
const SKIP_DIRS = new Set([
  "cache",
  "code cache",
  "gpucache",
  "dawncache",
  "dawnwebgpucache",
  "graphitedawncache",
  "shadercache",
  "grshadercache",
  "service worker",
  "media cache",
  "application cache",
  "component crx cache",
  "crashpad",
  "blob_storage",
  "file system",
  "gpu cache",
  "pnacl",
  "swiftshader",
  "segmentation platform",
  "optimization hints",
  "commerce hints",
  "safe browsing",
  "crowd deny",
  "autofill states",
  "subresource filter",
]);

// ── pure helpers (unit-testable, no side effects) ────────────────────────────

/**
 * Build the argv for a CDP-capable launch.
 * NOTE: never pass `--password-store=basic` — it disables the Keychain path and
 * breaks cookie decryption for a cloned profile.
 */
function buildLaunchArgs({
  userDataDir,
  port = DEFAULT_PORT,
  profileDirectory = "Default",
  restoreSession = true,
  extra = [],
}) {
  const args = [
    `--user-data-dir=${userDataDir}`,
    `--remote-debugging-port=${port}`,
    `--remote-allow-origins=*`,
    `--profile-directory=${profileDirectory}`,
    "--no-first-run",
    "--no-default-browser-check",
  ];
  if (restoreSession) args.push("--restore-last-session");
  for (const a of extra) if (typeof a === "string" && a.trim()) args.push(a);
  return args;
}

/** Which strategy applies, given observable state. Pure. */
function decideStrategy({ cdpLive, browserRunning, consent, allowProfileLaunch, cloneExists }) {
  if (cdpLive) return { strategy: "attach", reason: "A CDP port is already live — attaching read-only." };
  if (!browserRunning && consent && allowProfileLaunch) {
    return { strategy: "profile", reason: "Browser is quit + consent granted — launching the real profile." };
  }
  if (cloneExists)
    return { strategy: "clone", reason: "A previous YOY clone exists — reusing it (no consent needed)." };
  if (consent)
    return { strategy: "clone", reason: "Building a YOY clone of your profile (your live browser is untouched)." };
  return {
    strategy: "none",
    reason: "No CDP port is live and consent has not been granted.",
    code: "CONSENT_REQUIRED",
  };
}

// ── side-effecting helpers ───────────────────────────────────────────────────

/** GET a CDP /json/* endpoint with a hard timeout. Never rejects. */
function cdpGet(port, pathname, timeout = 2000, host = "127.0.0.1") {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => {
      if (!settled) {
        settled = true;
        resolve(v);
      }
    };
    let req;
    try {
      req = http.get({ host, port, path: pathname, timeout }, (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c) => {
          body += c;
          if (body.length > 1_000_000) req.destroy();
        });
        res.on("end", () => {
          try {
            done({ ok: true, status: res.statusCode, json: JSON.parse(body) });
          } catch (_) {
            done({ ok: false, code: "BAD_JSON", status: res.statusCode });
          }
        });
      });
      req.on("timeout", () => {
        req.destroy();
        done({ ok: false, code: "TIMEOUT" });
      });
      req.on("error", (e) => done({ ok: false, code: "ECONNREFUSED", error: e.message }));
    } catch (e) {
      done({ ok: false, code: "REQUEST_ERROR", error: e && e.message });
    }
  });
}

/** True if a CDP endpoint answers on this port. */
async function isCdpLive(port = DEFAULT_PORT, host = "127.0.0.1") {
  const r = await cdpGet(port, "/json/version", 1500, host);
  return !!(r.ok && r.json && (r.json.Browser || r.json.webSocketDebuggerUrl));
}

// Markers that identify a Chromium instance YOY ITSELF launched (isolated profile).
// Attaching to one of these "succeeds" but has NONE of the user's logins — the
// exact false-positive behind "connected from Telegram, then hit a login wall".
const YOY_OWN_MARKERS = [
  "chrome-headless-shell",
  "headless_shell",
  "yoy-chrome-profile",
  "ericchan-data/eval-instance",
  "/evalinstance",
  "yoy-eval",
  "ms-playwright",
];

/**
 * Identify WHO owns a live CDP endpoint by inspecting the listening process.
 * Returns { known, pid, yoyOwned, command } — never throws.
 */
function describeEndpointOwner(port, deps = {}) {
  const exec = deps.execSync || execSync;
  const platform = deps.platform || process.platform;
  try {
    let pids = "";
    if (platform === "win32") {
      const out = exec("netstat -ano -p tcp", {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      });
      const needle = ":" + port + " ";
      const line = String(out)
        .split(/\r?\n/)
        .find((l) => l.indexOf(needle) !== -1 && /LISTEN/i.test(l));
      if (line) pids = line.trim().split(/\s+/).pop();
    } else {
      pids = exec("lsof -nP -iTCP:" + port + " -sTCP:LISTEN -t", {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      }).trim();
    }
    if (!pids) return { known: false, yoyOwned: false, port };
    const pid = String(pids).split(/\s+/)[0];
    let command = "";
    try {
      command =
        platform === "win32"
          ? exec("wmic process where ProcessId=" + pid + " get CommandLine /value", {
              encoding: "utf8",
              stdio: ["ignore", "pipe", "ignore"],
              windowsHide: true,
            }).trim()
          : exec("ps -o command= -p " + pid, {
              encoding: "utf8",
              stdio: ["ignore", "pipe", "ignore"],
              windowsHide: true,
            }).trim();
    } catch (_) {
      // Fail-open UNCHANGED (command stays "" → yoyOwned is false), but the miss
      // is now counted + surfaced once instead of vanishing silently (W38).
      laneBCounters.ownerCmdUnavailable++;
      laneBHygieneWarn(`process command line unreadable for pid ${pid} — owner unverifiable: ${_?.message || _}`);
    }
    const hay = command.toLowerCase();
    const yoyOwned = YOY_OWN_MARKERS.some((m) => hay.indexOf(m) !== -1);
    return { known: true, pid, yoyOwned, command: command.slice(0, 300), port };
  } catch (_) {
    return { known: false, yoyOwned: false, port };
  }
}

/** True if the browser process appears to be running (single-instance lock check). */
function isBrowserRunning(browserName, deps = {}) {
  const exec = deps.execSync || execSync;
  const platform = deps.platform || process.platform;
  const needle = String(browserName || "").trim();
  if (!needle) return false;
  // Names can contain regex metachars (e.g. "c++"); an unescaped RegExp threw below and the
  // catch reported a false "not running". Escape before building the matcher.
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // tasklist /FI takes a quoted filter value: strip chars that would break out of the quotes.
  const filterSafe = needle.replace(/["\\]/g, "");
  try {
    if (platform === "win32") {
      const out = exec(`tasklist /FI "IMAGENAME eq ${filterSafe}.exe"`, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      });
      return !/No tasks|INFO:/i.test(out) && new RegExp(`${escaped}\\.exe`, "i").test(out);
    }
    exec(`pgrep -fi ${JSON.stringify(needle)}`, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    return true;
  } catch (e) {
    // pgrep exits 1 when nothing matches.
    return false;
  }
}

function ensureDir(p) {
  try {
    fs.mkdirSync(p, { recursive: true });
    return true;
  } catch (_) {
    return false;
  }
}

// LaneB §5 note (2026-11-09): dirSize() was removed — it had ZERO callers
// (cloneProfile computes its own running total against maxBytes) and carried
// 4 silent catches that could under-count a profile's size. Dead code deleted
// rather than surfaced: no behaviour can change if nobody calls it.

/**
 * Copy a Chromium profile's SESSION-BEARING parts into `destDir`.
 * Reads only from `srcDir`. Skips caches. Bounded by maxBytes (default 1.5 GB).
 * Returns { ok, copied, skipped, bytes, destDir } — never throws.
 */
function cloneProfile(srcDir, destDir, opts = {}) {
  const maxBytes = typeof opts.maxBytes === "number" ? opts.maxBytes : 1.5 * 1024 * 1024 * 1024;
  const stats = { files: 0, bytes: 0, skippedDirs: [] };

  if (!srcDir || !fs.existsSync(srcDir)) {
    return { ok: false, code: "NO_PROFILE", error: `Profile dir not found: ${srcDir}`, srcDir };
  }
  if (!ensureDir(destDir)) {
    return { ok: false, code: "CLONE_DIR_UNWRITABLE", error: `Cannot create clone dir: ${destDir}` };
  }

  function copyEntry(src, dst) {
    if (stats.bytes > maxBytes) {
      stats.skippedDirs.push(path.relative(srcDir, src) + " (size cap)");
      return;
    }
    let st;
    try {
      st = fs.lstatSync(src);
    } catch (_) {
      return;
    }
    if (st.isSymbolicLink()) return; // never follow links out of the profile
    if (st.isDirectory()) {
      const base = path.basename(src).toLowerCase();
      if (SKIP_DIRS.has(base)) {
        stats.skippedDirs.push(path.relative(srcDir, src));
        return;
      }
      ensureDir(dst);
      let entries = [];
      try {
        entries = fs.readdirSync(src, { withFileTypes: true });
      } catch (_) {
        return;
      }
      for (const e of entries) copyEntry(path.join(src, e.name), path.join(dst, e.name));
      return;
    }
    if (!st.isFile()) return;
    try {
      ensureDir(path.dirname(dst));
      fs.copyFileSync(src, dst);
      stats.files += 1;
      stats.bytes += st.size;
    } catch (_) {
      /* best-effort: a locked file must not abort the clone */
    }
  }

  // "Local State" is REQUIRED — it holds the OS-crypt key metadata.
  const localState = path.join(srcDir, "Local State");
  if (fs.existsSync(localState)) copyEntry(localState, path.join(destDir, "Local State"));

  for (const entry of ["Default", "Profile 1", "Profile 2"]) {
    const p = path.join(srcDir, entry);
    if (fs.existsSync(p)) copyEntry(p, path.join(destDir, entry));
  }

  return {
    ok: stats.files > 0,
    code: stats.files > 0 ? "CLONED" : "CLONE_EMPTY",
    destDir,
    srcDir,
    files: stats.files,
    bytes: stats.bytes,
    skippedDirs: stats.skippedDirs.slice(0, 25),
  };
}

/** Poll until the CDP endpoint answers or the timeout elapses. */
async function waitForCdp(port, timeoutMs = DEFAULT_READY_TIMEOUT_MS, intervalMs = 400) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await isCdpLive(port)) return { ok: true, port, waitedMs: Date.now() - started };
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return {
    ok: false,
    code: "CDP_NOT_READY",
    port,
    waitedMs: Date.now() - started,
    error: `Browser did not open a CDP endpoint on port ${port} within ${timeoutMs}ms.`,
    nextStep:
      "The browser may have refused the debug flag (policy/managed device). Try strategy ATTACH with a manually launched browser.",
  };
}

/** Spawn the browser detached with a debug port. Returns { ok, pid } / structured error. */
function launchBrowser({
  executable,
  userDataDir,
  port = DEFAULT_PORT,
  profileDirectory = "Default",
  extra = [],
  deps = {},
}) {
  const spawnFn = deps.spawn || spawn;
  if (!executable || !fs.existsSync(executable)) {
    return { ok: false, code: "NO_EXECUTABLE", error: `Executable not found: ${executable}` };
  }
  if (!ensureDir(userDataDir)) {
    return { ok: false, code: "PROFILE_DIR_UNWRITABLE", error: `Cannot use user-data-dir: ${userDataDir}` };
  }
  const args = buildLaunchArgs({ userDataDir, port, profileDirectory, extra });
  try {
    const child = spawnFn(executable, args, { detached: true, stdio: "ignore" });
    if (child && typeof child.unref === "function") child.unref();
    // A detached child that fails to exec surfaces here.
    if (child && child.error) {
      return { ok: false, code: "SPAWN_ERROR", error: String(child.error.message || child.error) };
    }
    return { ok: true, pid: child && child.pid, args };
  } catch (e) {
    return { ok: false, code: "SPAWN_THREW", error: e && e.message ? e.message : String(e) };
  }
}

/** Remove clone dirs older than `days`. Consent-free (YOY owns these). */
function pruneClones(rootDir = defaultCloneRoot(), days = 7) {
  const cutoff = Date.now() - days * 86400_000;
  const removed = [];
  try {
    if (!fs.existsSync(rootDir)) return { ok: true, removed };
    for (const e of fs.readdirSync(rootDir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const p = path.join(rootDir, e.name);
      let mtime = 0;
      try {
        mtime = fs.statSync(p).mtimeMs;
      } catch (e) {
        // LaneB §5: an un-stat-able dir can NEVER age out — surface it, still skip it.
        laneBCounters.pruneStatSkipped++;
        laneBHygieneWarn(`clone dir not stat-able (will never age out): ${p} — ${(e && e.message) || e}`);
        continue;
      }
      if (mtime < cutoff) {
        try {
          fs.rmSync(p, { recursive: true, force: true });
          removed.push(e.name);
        } catch (e) {
          // LaneB §5: stale clone left on disk — count it, keep sweeping the rest.
          laneBCounters.pruneRemoveFailed++;
          laneBHygieneWarn(`failed to remove stale clone (still on disk): ${p} — ${(e && e.message) || e}`);
        }
      }
    }
  } catch (e) {
    // LaneB §5: whole sweep failed → NOTHING gets pruned, disk fills silently. Surface once.
    laneBCounters.pruneSweepFailed++;
    laneBHygieneWarn(`clone sweep failed (nothing pruned) under ${rootDir} — ${(e && e.message) || e}`);
  }
  return { ok: true, removed };
}

/**
 * Guard before any launch: if a live CDP endpoint is already listening on the port,
 * attach read-only — UNLESS the endpoint is YOY-owned (a previous headless attach that
 * holds none of the user's logins).
 *
 * @returns {Promise<object|null>} attach result, {skippedOwnEndpoint:true}, or null if no live endpoint
 */
async function tryAttachLiveEndpoint(resolved, port, forceStrategy, deps) {
  if (forceStrategy === "clone" || forceStrategy === "profile") return null;
  const liveCheck = deps.isCdpLive || isCdpLive;
  if (!(await liveCheck(port))) return null;

  // CRITICAL GUARD: YOY's own Playwright/headless Chromium also listens on a
  // CDP port (9222 with --user-data-dir=/tmp/yoy-chrome-profile on this host).
  // Attaching to THAT "succeeds" while holding none of the user's logins —
  // the false positive that made Telegram runs look connected but dead.
  const owner = (deps.describeEndpointOwner || describeEndpointOwner)(port, deps);
  if (owner.yoyOwned) return { skippedOwnEndpoint: true };

  const live = await attach.attachReadOnly(port);
  const targets = (live && live.targets) || [];
  return {
    ok: true,
    strategy: "attach",
    browser: resolved.browser,
    port,
    endpointOwner: owner,
    profileTouched: false,
    loggedIn: true,
    cdpVersion: live && live.version ? live.version : null,
    targets,
    targetCount: targets.length,
    note: "Attached read-only to an already-running CDP endpoint. No launch, no profile write.",
  };
}

/** Structured "no strategy" refusal with a self-serve remediation plan. Single owner. */
function buildNoStrategyResult({
  decision,
  resolved,
  port,
  running,
  cloneExists,
  skippedOwnEndpoint,
  allowProfileLaunch,
  consent,
}) {
  return {
    ok: false,
    code: decision.code || "NO_STRATEGY",
    browser: resolved.browser,
    port,
    browserRunning: running,
    cloneExists,
    skippedOwnEndpoint,
    error: decision.reason,
    plan: {
      attach: "If a browser already has a debug port open, YOY attaches read-only (zero risk).",
      clone:
        "YOY copies your profile into its own folder and launches that — your live browser stays untouched and logged in.",
      profile: allowProfileLaunch
        ? "YOY launches your real profile with a debug port — requires quitting the browser first."
        : "Not enabled: launching the real profile requires allowProfileLaunch + consent.",
    },
    nextStep: consent
      ? `Quit ${resolved.browser} and retry, or enable a clone by passing consent.`
      : `Ask the user: "May YOY use a copy of your ${resolved.browser} profile to reach your logged-in sessions?"`,
  };
}

/* Strategy C: launch the REAL profile (aggressive; needs consent + quit browser). Single owner. */
async function launchRealProfile({ resolved, port, running, consent, deps }) {
  if (!consent) {
    return {
      ok: false,
      code: "CONSENT_REQUIRED",
      error: "Real-profile launch requires explicit consent.",
      nextStep: "Ask the user to approve.",
    };
  }
  if (running) {
    return {
      ok: false,
      code: "BROWSER_RUNNING",
      browser: resolved.browser,
      error: `${resolved.browser} is currently running — the profile is locked (single-instance).`,
      nextStep: `Quit ${resolved.browser} completely (⌘Q) and retry, or use the clone strategy instead.`,
    };
  }
  const launched = launchBrowser({ executable: resolved.executable, userDataDir: resolved.profileDir, port, deps });
  if (!launched.ok) return { ...launched, strategy: "profile", browser: resolved.browser };
  const ready = await waitForCdp(port);
  if (!ready.ok) return { ...ready, strategy: "profile", browser: resolved.browser, pid: launched.pid };
  const live = await attach.attachReadOnly(port);
  return {
    ok: true,
    strategy: "profile",
    browser: resolved.browser,
    port,
    profileDir: resolved.profileDir,
    pid: launched.pid,
    profileTouched: true,
    targetCount: ((live && live.targets) || []).length,
    targets: (live && live.targets) || [],
    note: "Launched the REAL profile with a debug port. Tabs restored from the live session.",
  };
}

/* Strategy B: clone the profile into a YOY-owned dir and launch that (safe default). Single owner. */
async function launchCloneProfile({
  resolved,
  port,
  cloneRoot,
  cloneDir,
  cloneExists,
  consent,
  deps,
  skippedOwnEndpoint,
}) {
  if (!cloneExists && !consent) {
    return {
      ok: false,
      code: "CONSENT_REQUIRED",
      browser: resolved.browser,
      error: "Creating a profile clone requires one-time consent.",
      nextStep: `Ask the user: "May YOY make a private copy of your ${resolved.browser} profile so it can use your existing logins? Your live browser is not modified."`,
    };
  }

  if (!cloneExists) {
    if (!resolved.profileDir || !fs.existsSync(resolved.profileDir)) {
      return {
        ok: false,
        code: "NO_PROFILE",
        browser: resolved.browser,
        error: `No profile found at ${resolved.profileDir}`,
        nextStep: `Open ${resolved.browser} at least once and sign in, then retry.`,
      };
    }
    pruneClones(cloneRoot, 7);
    const cloned = cloneProfile(resolved.profileDir, cloneDir);
    if (!cloned.ok) {
      return {
        ok: false,
        code: cloned.code || "CLONE_FAILED",
        browser: resolved.browser,
        error: cloned.error || "Profile clone produced no files.",
        nextStep: `Check permissions on ${resolved.profileDir} (macOS: System Settings → Privacy & Security → Full Disk Access).`,
      };
    }
  }

  const launched = launchBrowser({ executable: resolved.executable, userDataDir: cloneDir, port, deps });
  if (!launched.ok) return { ...launched, strategy: "clone", browser: resolved.browser };
  const ready = await waitForCdp(port);
  if (!ready.ok) return { ...ready, strategy: "clone", browser: resolved.browser, pid: launched.pid, cloneDir };

  const live = await attach.attachReadOnly(port);
  const targets = (live && live.targets) || [];
  return {
    ok: true,
    strategy: "clone",
    browser: resolved.browser,
    port,
    cloneDir,
    pid: launched.pid,
    profileTouched: false,
    targetCount: targets.length,
    targets,
    sessionRestored: targets.length > 0,
    skippedOwnEndpoint,
    note: "Launched a YOY-owned clone of the user profile. Live browser untouched; existing logins carried over.",
  };
}

/**
 * Open the user's logged-in browser session over CDP.
 *
 * Strategies, cheapest first:
 *   A. attach   — a live CDP endpoint already exists → read-only attach
 *   B. clone    — copy the profile into a YOY-owned dir and launch it (default)
 *   C. profile  — launch the real profile (consent + browser must be quit)
 *
 * @param {object} opts
 * @param {string} [opts.browser="chrome"]
 * @param {number} [opts.port=DEFAULT_PORT]
 * @param {boolean} [opts.consent]           true once the user approved launching/reading their profile
 * @param {boolean} [opts.allowProfileLaunch] permit strategy C (real profile, requires browser quit)
 * @param {string}  [opts.forceStrategy]      "attach" | "clone" | "profile" — override the decision
 * @param {string}  [opts.cloneRoot]          override clone dir root (tests)
 * @param {object}  [opts.deps]               { spawn, execSync, platform, homedir } for tests
 * @returns {Promise<object>} structured result — never throws
 */
async function openLoggedInBrowser(opts = {}) {
  const {
    browser = "chrome",
    port = DEFAULT_PORT,
    consent = false,
    allowProfileLaunch = false,
    forceStrategy = null,
    cloneRoot = defaultCloneRoot(),
    deps = {},
  } = opts;

  const resolved = registry.resolveBrowser(browser, deps);
  if (!resolved.ok) {
    return {
      ok: false,
      code: resolved.code,
      error: resolved.error,
      available: resolved.available,
      nextStep: "Pick one of the installed browsers listed in `available`.",
    };
  }
  if (!resolved.cdpCapable) {
    return {
      ok: false,
      code: "NON_CDP_BROWSER",
      browser: resolved.browser,
      family: resolved.family,
      error: `${resolved.browser} cannot be driven over CDP.`,
      nextStep:
        resolved.family === "safari"
          ? "Use the Safari AppleScript adapter (browser-cascade.js) — enable Develop → Allow JavaScript from Apple Events."
          : "Use the Firefox WebDriver-BiDi adapter (Remote Agent) — see browser-tab-watcher.js.",
    };
  }

  // ── Strategy A: something is already live on this port ────────────────────
  let skippedOwnEndpoint = false;
  const attachOutcome = await tryAttachLiveEndpoint(resolved, port, forceStrategy, deps);
  if (attachOutcome) {
    if (attachOutcome.skippedOwnEndpoint) {
      skippedOwnEndpoint = true;
    } else {
      return attachOutcome;
    }
  }

  // ── Decide ────────────────────────────────────────────────────────────────
  const running = isBrowserRunning(resolved.browser, deps);
  const cloneDir = path.join(cloneRoot, `${resolved.key}-profile`);
  const cloneExists = fs.existsSync(path.join(cloneDir, "Local State"));

  let decision = decideStrategy({ cdpLive: false, browserRunning: running, consent, allowProfileLaunch, cloneExists });
  if (forceStrategy === "clone") decision = { strategy: "clone", reason: "Forced clone strategy." };
  if (forceStrategy === "profile") {
    decision = running
      ? {
          strategy: "none",
          code: "BROWSER_RUNNING",
          reason: `${resolved.browser} is running — quit it first to launch the real profile.`,
        }
      : { strategy: "profile", reason: "Forced profile strategy." };
  }

  const ctx = {
    resolved,
    port,
    running,
    consent,
    allowProfileLaunch,
    cloneRoot,
    cloneDir,
    cloneExists,
    skippedOwnEndpoint,
    deps,
  };
  if (decision.strategy === "none") return buildNoStrategyResult({ ...ctx, decision });
  if (decision.strategy === "profile") return launchRealProfile(ctx);
  return launchCloneProfile(ctx);
}

/** Human-readable capability summary for a channel like Telegram. */
function describeAvailability(deps = {}) {
  const installed = registry.listInstalled(deps);
  return {
    ok: true,
    installed: installed.map((b) => ({
      browser: b.browser,
      cdpCapable: b.cdpCapable,
      profileDir: b.profileDir,
      strategy: b.cdpCapable ? "attach | clone | profile" : "adapter-only",
    })),
    tiers: {
      attach: "read-only, zero risk — needs a browser already started with --remote-debugging-port",
      clone: "safe default — private copy of the profile, live browser untouched, logins carried over",
      profile: "aggressive — real profile + debug port, requires the browser to be quit and explicit consent",
    },
  };
}

module.exports = {
  DEFAULT_PORT,

  buildLaunchArgs,
  decideStrategy,
  isCdpLive,
  describeEndpointOwner,

  isBrowserRunning,
  cloneProfile,
  waitForCdp,

  pruneClones,
  openLoggedInBrowser,
  describeAvailability,
  SKIP_DIRS,

  // LaneB §5 test seam (additive) — live counter object + reset. No behaviour.
  __laneBCounters: laneBCounters,
  __laneBResetForTest() {
    laneBCounters.pruneStatSkipped = 0;
    laneBCounters.pruneRemoveFailed = 0;
    laneBCounters.pruneSweepFailed = 0;
    laneBCounters.ownerCmdUnavailable = 0;
    globalThis.__yoySessionBridgeHygieneWarned = false;
  },
};
