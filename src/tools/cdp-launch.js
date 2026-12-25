// === AME Cycle 50 - src/tools/cdp-launch.js ================================
// Lineage: two-zone extraction from cdp-browser.js @ pin f4e24ad9 (C45, part 1
// of 4: launch). Zone A: CDP port infra. Zone B: isCDPPortOpen +
// launchChromeWithDebug (W2/W70/R15 banners intact) + single-flight
// ensureChromeWithDebug + W25 cooldown. Both zones were byte-verbatim at
// surgery; Zone B's body has since grown the degradation ledger (noteIssue).
// Purity: no head-side helper refs; shared state via ./cdp-state (C45).
// Deps: net/path/fs/os + logger + cdp-chrome-finder (C44). Consumers: the head
// re-exports isCDPPortOpen/ensureChromeWithDebug (30-export surface intact).

const net = require("net");
const path = require("path");
const fs = require("fs");
const os = require("os");
const logger = require("../runtime/logger.js");
const { findChromeBinary } = require("./cdp-chrome-finder"); // AME C44
const cdpState = require("./cdp-state"); // AME C45 accessor seam

// ── Degradation ledger — ONE owner for "a fail-open just fired" ──────────────
// Every catch here is a fail-open, so degradation left no trace. R15-B15 [Lane B
// b31] was worst: an unresolvable data dir reverted the profile to OS tmp (wiped
// on reboot) via three parallel mechanisms - counter object, warn boolean,
// bespoke warn fn - while sibling catches had none. noteIssue is now the only
// writer: one counter + one bounded warn per issue. Fail-open unchanged.
const launchIssues = {
  profileDataDirFailed: 0,
  profileDirCreateFailed: 0,
  browserModeConfigFailed: 0,
  instanceProbeFailed: 0,
  userProfileCloneFailed: 0,
  userProfileCloneCopyFailed: 0,
  userProfileSourceFailed: 0,
  userProfileCloneLocalStateFailed: 0,
};
const _warnedIssues = Object.create(null);
function noteIssue(issue, detail) {
  launchIssues[issue] = (launchIssues[issue] || 0) + 1;
  if (_warnedIssues[issue]) return;
  _warnedIssues[issue] = true;
  try {
    console.warn(`[cdp-launch] ${issue} — ${detail}`);
  } catch (_) {
    /* logging must never throw */
  }
}
// One owner of the tmp-fallback wording (catch + test seam).
const _profileTmpDetail = (e) =>
  `persistent profile data dir unresolvable — falling back to OS tmp profile (logins will NOT survive a reboot) (${(e && e.message) || e})`;
// One owner for "read runtime config, or say why not".
function readConfigOr(issue) {
  try {
    return require("../runtime/runtime-config-reader").readConfig() || null;
  } catch (e) {
    noteIssue(issue, `runtime config unreadable (${(e && e.message) || e})`);
    return null;
  }
}

// ── CDP port — read from build config (ports.cdp) with safe fallback to 9222 ──
function resolveCDPPort() {
  // [2026-11-16] single owner of the config read; failure now reaches noteIssue.
  const cfg = readConfigOr("cdpPortConfigFailed");
  const p = cfg?.ports?.cdp;
  if (typeof p === "number" && p > 0) return p;
  return 9222;
}
const CDP_PORT = resolveCDPPort();
const CDP_HOST = "127.0.0.1";

// ── Check if CDP port is already in use (Chrome already running with debug) ────

async function isCDPPortOpen() {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(1000);
    socket.on("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.on("timeout", () => {
      socket.destroy();
      resolve(false);
    });
    socket.on("error", () => {
      socket.destroy();
      resolve(false);
    });
    socket.connect(CDP_PORT, CDP_HOST);
  });
}

// ── Launch Chrome with remote debugging ───────────────────────────────────────

// ── Launch helpers — one owner each (CC34 split 2026-11-19, debt L186) ────
// Verbatim moves out of launchChromeWithDebug(): profile-dir resolve, arg
// build + browser-mode pick, and the mode-aware single-instance guard. The
// parent keeps only binary pick + spawn/CDP-wait; behaviour byte-identical.

function _resolveProfileDir() {
  // [R15-B15] Persistent profile — was os.tmpdir() (wiped on reboot), so cookies
  // + logins were lost between runs and the agent hit login walls. Now under the
  // app data dir so sessions survive restarts; falls back to tmp if unresolvable.
  let userDataDir = null;
  try {
    const { getPath } = require("../runtime/paths");
    const base = getPath("data");
    if (base) userDataDir = path.join(base, "chrome-profile");
  } catch (e) {
    // [Lane B b31] visible degradation — tmp fail-open unchanged
    noteIssue("profileDataDirFailed", _profileTmpDetail(e));
  }
  if (!userDataDir) userDataDir = path.join(os.tmpdir(), "yoy-chrome-profile");
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
  } catch (e) {
    noteIssue(
      "profileDirCreateFailed",
      `profile not creatable (${userDataDir}) — launching anyway: ${(e && e.message) || e}`,
    );
  }
  return userDataDir;
}

// ── User-profile clone (Chrome 136+ requirement) ───────────────────────────
// One owner of "where does the user's real Chrome profile live".
function _resolveUserProfileSource() {
  try {
    const home = os.homedir();
    if (process.platform === "darwin") {
      return path.join(
        home,
        "Library",
        "Application Support",
        "Google",
        "Chrome",
      );
    }
    if (process.platform === "win32") {
      const local =
        process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
      return path.join(local, "Google", "Chrome", "User Data");
    }
    return path.join(home, ".config", "google-chrome");
  } catch (e) {
    noteIssue(
      "userProfileSourceFailed",
      `cannot resolve real Chrome profile (${(e && e.message) || e})`,
    );
    return null;
  }
}

// One owner of "which profile subpaths carry a logged-in session".
const _PROFILE_CARRY = [
  "Cookies",
  "Login Data",
  "Web Data",
  "Preferences",
  "History",
];

// One owner of the clone dir path (sibling of the isolated profile dir).
function _resolveUserProfileCloneDir(isolatedDir) {
  const parent = path.dirname(isolatedDir);
  return path.join(parent, "chrome-user-clone");
}

// Names of profile dirs that exist under a Chrome user-data root.
function _listSourceProfiles(srcRoot) {
  const out = [];
  try {
    if (fs.existsSync(path.join(srcRoot, "Default"))) out.push("Default");
    for (const e of fs.readdirSync(srcRoot, { withFileTypes: true })) {
      if (e.isDirectory() && /^Profile \d+$/.test(e.name)) out.push(e.name);
    }
  } catch (e) {
    noteIssue(
      "userProfileSourceScanFailed",
      `cannot list profiles in ${srcRoot} — ${(e && e.message) || e}`,
    );
  }
  return out;
}

// The profile the user's Chrome used LAST — Chrome records this in Local State,
// so it is authoritative rather than guessed. YOY_CHROME_PROFILE pins a specific
// account (e.g. "Profile 1") when the user wants a different one than last used.
function _readLastUsedProfile(srcRoot) {
  const override = process.env.YOY_CHROME_PROFILE;
  if (override && fs.existsSync(path.join(srcRoot, override))) return override;
  try {
    const ls = JSON.parse(
      fs.readFileSync(path.join(srcRoot, "Local State"), "utf8"),
    );
    const last = ls && ls.profile && ls.profile.last_used;
    if (last && fs.existsSync(path.join(srcRoot, last))) return last;
  } catch (e) {
    noteIssue(
      "userProfileCloneLocalStateFailed",
      `cannot read last_used from ${srcRoot}/Local State — ${(e && e.message) || e}`,
    );
  }
  return null;
}

// Seed the clone from the real profile ONCE PER SOURCE-CHANGE. Copying a live
// SQLite db can lose the newest writes but never corrupts the source (we only
// read). Re-seed when the source Cookies file is newer than our copy, so a fresh
// login in the user's browser reaches the agent on the next launch.
// [PROFILE MULTI-SEED FIX 2026-12-13] Seeding ONLY "Default" left every user whose
// logins live in "Profile 1"/"Profile 2" signed out (Default carried no auth
// cookies) — CDP bound fine but each page hit a login wall. Seed every profile's
// small carry files so all of the user's accounts survive the clone; the heavy
// dirs (Local Storage / IndexedDB / Session Storage) are copied for the profile we
// actually launch, because those can be gigabytes.
function _seedUserProfileClone(cloneDir) {
  const srcRoot = _resolveUserProfileSource();
  if (!srcRoot) return false;
  try {
    const profiles = _listSourceProfiles(srcRoot);
    if (profiles.length === 0) return false;
    fs.mkdirSync(cloneDir, { recursive: true });

    // Local State holds the profile-name map (profile.last_used); copy it whole
    // and first, because both the seeder and the profile picker read it.
    const srcLocalState = path.join(srcRoot, "Local State");
    try {
      if (fs.existsSync(srcLocalState)) {
        fs.copyFileSync(srcLocalState, path.join(cloneDir, "Local State"));
      }
    } catch (e) {
      noteIssue(
        "userProfileCloneLocalStateFailed",
        `Local State not copied — ${(e && e.message) || e}`,
      );
    }

    const lastUsed = _readLastUsedProfile(srcRoot);
    // [PERSISTENT AGENT PROFILE 2026-12-13] Fill MISSING files only — never
    // overwrite. macOS Chrome's app-bound encryption deletes cookies copied from
    // another profile, while cookies written BY this clone persist. Re-copying the
    // real profile's Cookies on every launch would therefore wipe the user's
    // one-time sign-in inside the agent browser, forever.
    const seedFile = (from, to, label) => {
      if (!fs.existsSync(from)) return;
      if (fs.existsSync(to)) return; // clone state wins
      try {
        fs.copyFileSync(from, to);
      } catch (e) {
        noteIssue(
          "userProfileCloneCopyFailed",
          `${label} not copied — ${(e && e.message) || e}`,
        );
      }
    };

    const heavyDirs = ["Local Storage", "IndexedDB", "Session Storage"];
    for (const name of profiles) {
      const srcProfile = path.join(srcRoot, name);
      const dstProfile = path.join(cloneDir, name);
      try {
        fs.mkdirSync(dstProfile, { recursive: true });
      } catch (e) {
        noteIssue(
          "userProfileCloneFailed",
          `${name} dir not created — ${(e && e.message) || e}`,
        );
        continue;
      }
      for (const file of _PROFILE_CARRY) {
        seedFile(
          path.join(srcProfile, file),
          path.join(dstProfile, file),
          `${name}/${file}`,
        );
      }
      // Heavy dirs only for the profile we launch, and only if absent.
      if (lastUsed && name !== lastUsed) continue;
      for (const dirName of heavyDirs) {
        const from = path.join(srcProfile, dirName);
        if (!fs.existsSync(from)) continue;
        try {
          fs.cpSync(from, path.join(dstProfile, dirName), {
            recursive: true,
            force: false,
            errorOnExist: false,
          });
        } catch (e) {
          noteIssue(
            "userProfileCloneCopyFailed",
            `${name}/${dirName} not fully copied — ${(e && e.message) || e}`,
          );
        }
      }
    }
    return true;
  } catch (e) {
    noteIssue(
      "userProfileCloneFailed",
      `clone seed failed (${cloneDir}) — ${(e && e.message) || e}`,
    );
    return false;
  }
}

function _pickCloneProfileDirectory(cloneDir) {
  // Prefer the profile Chrome itself used last, else Default, else the first dir
  // that looks like a profile (has a Preferences file). Returns null when nothing
  // is usable so the caller falls back to Chrome's own default behaviour.
  const pinned = process.env.YOY_CHROME_PROFILE;
  if (pinned && fs.existsSync(path.join(cloneDir, pinned))) return pinned;
  try {
    const localState = path.join(cloneDir, "Local State");
    if (fs.existsSync(localState)) {
      const ls = JSON.parse(fs.readFileSync(localState, "utf8"));
      const lastUsed = ls && ls.profile && ls.profile.last_used;
      if (lastUsed && fs.existsSync(path.join(cloneDir, lastUsed)))
        return lastUsed;
    }
  } catch (e) {
    noteIssue(
      "userProfileCloneLocalStateFailed",
      `Local State unreadable in ${cloneDir} — falling back to a directory scan (${(e && e.message) || e})`,
    );
  }
  try {
    if (fs.existsSync(path.join(cloneDir, "Default", "Preferences")))
      return "Default";
    const entries = fs.readdirSync(cloneDir, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      if (!/^Profile \d+$/.test(e.name)) continue;
      if (fs.existsSync(path.join(cloneDir, e.name, "Preferences")))
        return e.name;
    }
  } catch (e) {
    noteIssue(
      "userProfileCloneFailed",
      `profile directory scan failed in ${cloneDir} — letting Chrome choose (${(e && e.message) || e})`,
    );
  }
  return null;
}

function _buildLaunchArgs(binary, userDataDir) {
  const _profileModeOverride = cdpState.get("_profileModeOverride");
  const args = [
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${userDataDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    // [2026-12-19] --disable-extensions REMOVED: it blocked every extension,
    // so chrome://extensions → Load unpacked silently did nothing and the
    // YOY Bridge extension (per-site consent + cross-origin iframe control)
    // could never install. Chrome launched by YOY must allow extensions.
    "--window-size=1280,900",
  ];

  // ── [P28-u003 2026-11-07] Renderer accessibility ──────────────────────────
  // Measured: UIA-walking a Chrome window launched WITHOUT this flag yields an
  // empty Pane (0 children) — Chromium keeps its renderer tree behind an
  // accessibility opt-in, so the agent "sees" a blank browser and clicks blind.
  // Only affects instances YOY launches; never retro-flags a running browser.
  // Opt-out: YOY_NO_RENDERER_A11Y=1 (perf-sensitive/CI runs).
  if (process.env.YOY_NO_RENDERER_A11Y !== "1") {
    args.push("--force-renderer-accessibility");
  }

  // [R15-B9] Playwright headless-shell cannot reuse a real Chrome profile and
  // needs an explicit --headless flag. Detect it by path so we adapt args safely.
  const isHeadlessShell = /chrome-headless-shell/.test(String(binary));
  if (isHeadlessShell) {
    args.push("--headless");
  }

  // Use the user's real Chrome profile when browserMode === "user" or "auto"
  // This preserves logins, cookies, and extensions — critical for real-world browsing
  // [R15-B10] YOY_BROWSER_MODE wins over config — automation (E2E, CI, smokes)
  // forces isolated mode so it NEVER touches the real session. An unreadable
  // config used to pin isolated mode silently; it now reports (default unchanged).
  const envMode = process.env.YOY_BROWSER_MODE;
  const config = readConfigOr("browserModeConfigFailed");
  const mode = envMode || _profileModeOverride || config?.security?.browserMode;
  const useRealProfile = mode === "user" || mode === "auto";
  if (useRealProfile && !isHeadlessShell) {
    // [Chrome 136+ FIX 2026-12-12] Chrome REFUSES --remote-debugging-port on the
    // default user-data-dir (since M136). The old code dropped --user-data-dir so
    // Chrome used its default profile -> CDP never bound -> the guard below then
    // QUIT the user's Chrome and relaunched, which still failed: the "my Chrome
    // keeps closing" + "empty automation Chrome" loop.
    // Correct approach: keep --user-data-dir, but aim it at a CLONE of the real
    // profile. A non-default dir is allowed to be debugged, and copying the
    // profile carries cookies/logins so the agent does not hit login walls.
    const cloneDir = _resolveUserProfileCloneDir(userDataDir);
    const seeded = _seedUserProfileClone(cloneDir);
    const idx = args.findIndex((a) => a.startsWith("--user-data-dir="));
    if (idx >= 0) args[idx] = `--user-data-dir=${cloneDir}`;
    else args.push(`--user-data-dir=${cloneDir}`);
    // [PROFILE PICKER FIX 2026-12-12] A cloned user-data-dir carries EVERY profile
    // from the real Chrome (Default, Profile 1, Profile 2, ...). With more than one
    // profile Chrome opens the "Who's using Chrome?" picker instead of a window, so
    // CDP binds but every agent action lands on chrome://profile-picker and does
    // nothing. Pin the directory so a real browsing window is always the target.
    if (!args.some((a) => a.startsWith("--profile-directory="))) {
      const pinned = _pickCloneProfileDirectory(cloneDir);
      if (pinned) args.push(`--profile-directory=${pinned}`);
    }
    if (!seeded) {
      noteIssue(
        "userProfileCloneFailed",
        `user-profile clone not seeded (${cloneDir}) — CDP will work but logins may be missing`,
      );
    }
  }
  return { args, useRealProfile, isHeadlessShell };
}

async function _ensureDebuggableInstance(useRealProfile, isHeadlessShell) {
  // ── Single-instance guard — MODE-AWARE (P0-1 FIX 2026-09-15) ────────────────
  // Ran UNCONDITIONALLY before: with the user's everyday Chrome open (no debug
  // port) YOY quit it — all windows, all tabs — and relaunched. User reopens
  // Chrome, next task kills it = the "my Chrome keeps closing" loop. Now:
  //   • real-profile (user|auto): guard RUNS — CDP can only attach by relaunching
  //     that instance with the debug port, which is the mode the user opted into.
  //   • isolated (default): guard SKIPPED — YOY launches its own temp-profile
  //     Chrome and NEVER touches the user's; a bind failure just fails this
  //     launch and browser-cascade falls back to Playwright.
  // [Chrome 136+ FIX 2026-12-12] The guard that used to live here QUIT the
  // user's running Chrome (osascript / taskkill) whenever CDP was not bound, then
  // relaunched it. That destroyed every window and tab the user had open, and it
  // still failed because the relaunch used the default profile (refused for
  // debugging since M136). The user-visible symptom was "my Chrome keeps closing
  // by itself" plus a blank automation Chrome left behind.
  // The clone-profile launch above uses its OWN user-data-dir, so there is no
  // single-instance conflict to resolve: we simply do not touch the user's
  // browser. Non-destructive by construction — no probe, no kill, no wait.
  if (useRealProfile && !isHeadlessShell) {
    logger?.info?.(
      "[CDP] real-profile mode: attaching via cloned profile — the user's own Chrome is left untouched",
    );
  }
}

async function launchChromeWithDebug() {
  // [2026-12-25 ROOT FIX] Never spawn the real Chrome from a unit-test run.
  // Crash reports (coalition com.yoy.pr-gate-sweep / com.yoy.main-fullsuite)
  // showed Chrome instances launched by vitest crashing hours later with
  // EXC_BREAKPOINT → macOS "Google Chrome quit unexpectedly" dialogs on the Mac.
  // Launch-chain tests that stub child_process set YOY_TEST_ALLOW_CHROME_LAUNCH=1.
  if (process.env.VITEST && process.env.YOY_TEST_ALLOW_CHROME_LAUNCH !== "1") {
    return {
      ok: false,
      error:
        "Chrome launch disabled during tests (set YOY_TEST_ALLOW_CHROME_LAUNCH=1 for a stubbed launch-chain test).",
    };
  }
  const binary = findChromeBinary();
  if (!binary) {
    return {
      ok: false,
      error:
        "No Chrome/Edge/Chromium binary found. Install Chrome or switch to Playwright mode.",
    };
  }
  const userDataDir = _resolveProfileDir();
  const { args, useRealProfile, isHeadlessShell } = _buildLaunchArgs(
    binary,
    userDataDir,
  );
  await _ensureDebuggableInstance(useRealProfile, isHeadlessShell);

  try {
    const child = require("child_process").spawn(binary, args, {
      detached: true,
      stdio: "ignore",
    });
    cdpState.set("_chromeProcess", child);

    // W70: 'error' (ENOENT/EACCES/EMFILE) is emitted on a LATER tick, so the
    // try/catch around this block can never see it — and detached + unref does
    // NOT suppress it. Unhandled it is an uncaught exception that kills the
    // whole main process. Capture it and fail just this launch instead.
    let spawnErr = null;
    child.once("error", (e) => {
      spawnErr = e;
      cdpState.set("_chromeProcess", null);
    });
    child.unref();

    // Wait for CDP to be ready (real Chrome cold start can exceed 7.5s)
    let attempts = 0;
    // W70: spawnErr lives in the loop condition — one exit owner (post-loop), not two.
    while (attempts < 30 && !spawnErr) {
      await new Promise((r) => setTimeout(r, 500));
      if (await isCDPPortOpen()) {
        return { ok: true, port: CDP_PORT, binary };
      }
      attempts++;
    }
    if (spawnErr) {
      return {
        ok: false,
        error: `Failed to launch Chrome: ${spawnErr.message}`,
      };
    }
    return {
      ok: false,
      error: "Chrome launched but CDP port not responding after 15s",
    };
  } catch (e) {
    return { ok: false, error: `Failed to launch Chrome: ${e.message}` };
  }
}

// ── Single-flight launch guard ────────────────────────────────────────────────
// ROOT CAUSE FIX (window spam): browser-cascade probes isAvailable() before
// every browser operation. Two protections are required:
//   1. Only ONE launch may be in flight at a time (concurrent probes dedupe).
//   2. A failed launch is remembered for a cooldown window so we never enter a
//      quit-Chrome / relaunch-Chrome / fail loop (which spawned a window per
//      attempt and destroyed the user's browsing session).
// [AME C45] _launchPromise/_launchFailedAt moved behind the cdp-state.js accessor seam
const LAUNCH_FAIL_COOLDOWN_MS = 5 * 60 * 1000; // [W25 2026-10-16] 5 minutes — 10min starved overnight E2E; window-spam guard still intact (single-flight launch + cooldown)

// ── CDP identity probe — a TCP listener is NOT proof of a usable browser ──
// ROOT CAUSE (2026-12-15): isCDPPortOpen() is a pure TCP connect, so ANY listener
// on the CDP port (a stale YOY automation Chrome with 0 pages, or an unrelated
// app) made ensureChromeWithDebug() answer { alreadyRunning: true }. Every CDP
// call then read 0 targets and the whole automation reported "no browser".
// Same guard firefox-remote.js already uses: /json/version's Browser field.
async function probeCDPIdentity(baseUrl = `http://${CDP_HOST}:${CDP_PORT}`) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 1500);
  try {
    const res = await fetch(`${baseUrl}/json/version`, { signal: ctl.signal });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const data = await res.json();
    const browser = String((data && data.Browser) || "");
    if (!/chrome|chromium|edg|brave|vivaldi|opera|arc/i.test(browser)) {
      return {
        ok: false,
        error: `Browser field is not Chromium: ${browser || "(empty)"}`,
      };
    }
    return { ok: true, browser };
  } catch (e) {
    return {
      ok: false,
      error:
        e && e.name === "AbortError"
          ? "timeout"
          : (e && e.message) || "probe failed",
    };
  } finally {
    clearTimeout(t);
  }
}

// ── Attached-instance identity — WHICH Chrome am I actually driving? ────────────
// [2026-12-19] Finding: the user's real Chrome could NOT bind the CDP port because
// the YOY clone (chrome-user-clone) already held it, and ensureChromeWithDebug()
// only ever answered { alreadyRunning: true } — nothing said WHICH instance was
// attached, so a logged-in user tab list and a stale clone looked identical.
function classifyAttachedCmdline(cmdline) {
  const m = /--user-data-dir=(\S+)/.exec(String(cmdline || ""));
  const dir = m ? m[1] : "";
  if (!dir) return { instance: "user-default", userDataDir: null };
  return {
    instance: /chrome-user-clone/.test(dir) ? "yoy-clone" : "other-profile",
    userDataDir: dir,
  };
}

async function probeAttachedInstance() {
  try {
    const { execSync } = require("child_process");
    const pid = String(
      execSync(`lsof -nP -iTCP:${CDP_PORT} -sTCP:LISTEN -t`, {
        encoding: "utf8",
      }),
    )
      .trim()
      .split(/\s+/)[0];
    if (!pid) return { ok: false, error: "no listener pid" };
    const cmd = execSync(`ps -o command= -p ${pid}`, { encoding: "utf8" });
    return { ok: true, pid: Number(pid), ...classifyAttachedCmdline(cmd) };
  } catch (e) {
    return { ok: false, error: (e && e.message) || "probe failed" };
  }
}

// ── [2026-12-22] Usability probe — a Chromium on the port is not a DRIVABLE browser ──
// ROOT CAUSE (2026-12-22 post-mortem): the user's real Chrome (no debug flag)
// cannot be attached, and the shared port ${CDP_PORT} was held by ANOTHER agent
// instance's windowless clone (--no-startup-window -> 0 page targets). This
// function still answered { alreadyRunning: true } so every CDP call read 0
// tabs and the whole automation reported "no browser".
async function probePageTargets(baseUrl = `http://${CDP_HOST}:${CDP_PORT}`) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 1500);
  try {
    const res = await fetch(`${baseUrl}/json/list`, { signal: ctl.signal });
    if (!res.ok) return { ok: false, count: 0, error: `HTTP ${res.status}` };
    const list = await res.json();
    const pages = Array.isArray(list)
      ? list.filter((x) => x && x.type === "page")
      : [];
    return {
      ok: true,
      count: pages.length,
      pages: pages.map((p) => ({ url: p.url || "", title: p.title || "" })),
    };
  } catch (e) {
    return {
      ok: false,
      count: 0,
      error:
        e && e.name === "AbortError"
          ? "timeout"
          : (e && e.message) || "probe failed",
    };
  } finally {
    clearTimeout(t);
  }
}

async function openBlankPageTarget(baseUrl = `http://${CDP_HOST}:${CDP_PORT}`) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 3000);
  try {
    // Chrome 111+ requires PUT on /json/new
    const res = await fetch(`${baseUrl}/json/new?about:blank`, {
      method: "PUT",
      signal: ctl.signal,
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const data = await res.json().catch(() => null);
    return { ok: true, targetId: data && data.id ? data.id : null };
  } catch (e) {
    return {
      ok: false,
      error:
        e && e.name === "AbortError"
          ? "timeout"
          : (e && e.message) || "open failed",
    };
  } finally {
    clearTimeout(t);
  }
}

async function ensureChromeWithDebug() {
  const _launchFailedAt = cdpState.get("_launchFailedAt");
  const _launchPromise = cdpState.get("_launchPromise");
  if (await isCDPPortOpen()) {
    const id = await probeCDPIdentity();
    if (id.ok) {
      const inst = await probeAttachedInstance();
      if (!inst.ok) noteIssue("instanceProbeFailed", inst.error);
      // [2026-12-22] Usability gate: a Chromium on the port is not proof the
      // browser is drivable (0 page targets = windowless clone from another
      // agent instance). Try to open a blank tab; still 0 -> fail honestly.
      let pages = await probePageTargets();
      if (pages.ok && pages.count === 0) {
        const opened = await openBlankPageTarget();
        if (opened.ok) pages = await probePageTargets();
        if (pages.count === 0) {
          noteIssue("attachedNoPages", inst && inst.userDataDir);
          return {
            ok: false,
            port: CDP_PORT,
            attached: inst,
            pages: 0,
            error: `CDP port ${CDP_PORT} is held by a Chromium with 0 page targets (instance=${(inst && inst.instance) || "unknown"}${inst && inst.userDataDir ? `, user-data-dir=${inst.userDataDir}` : ""}) — not a drivable browser. Usually another agent instance's windowless clone (--no-startup-window). Free the port (close that clone) and retry.`,
          };
        }
      }
      return {
        ok: true,
        port: CDP_PORT,
        alreadyRunning: true,
        attached: inst,
        pages: pages.count,
      };
    }
    return {
      ok: false,
      port: CDP_PORT,
      error: `CDP port ${CDP_PORT} is held by something that is not a Chromium DevTools endpoint (${id.error}). Refusing to report an attached browser; free the port (usually a stale YOY automation Chrome) and retry.`,
    };
  }

  if (_launchPromise) return _launchPromise; // dedupe concurrent callers

  if (
    _launchFailedAt &&
    Date.now() - _launchFailedAt < LAUNCH_FAIL_COOLDOWN_MS
  ) {
    return {
      ok: false,
      error:
        "Chrome CDP launch previously failed — cooldown active (prevents window spam).",
    };
  }

  cdpState.set(
    "_launchPromise",
    (async () => {
      try {
        const r = await launchChromeWithDebug();
        cdpState.set("_launchFailedAt", r && r.ok ? 0 : Date.now());
        return r;
      } finally {
        cdpState.set("_launchPromise", null);
      }
    })(),
  );

  return cdpState.get("_launchPromise");
}

module.exports = {
  __laneBCounters: () => launchIssues,
  __laneBResetForTests: () => {
    for (const k of Object.keys(launchIssues)) launchIssues[k] = 0;
    for (const k of Object.keys(_warnedIssues)) delete _warnedIssues[k];
  },
  __laneBProfileWarnOnceForTest: (e) =>
    noteIssue("profileDataDirFailed", _profileTmpDetail(e)),
  CDP_PORT,
  isCDPPortOpen,
  launchChromeWithDebug,
  ensureChromeWithDebug,
  probeCDPIdentity,
  probeAttachedInstance,
  probePageTargets,
  openBlankPageTarget,
  classifyAttachedCmdline,
  LAUNCH_FAIL_COOLDOWN_MS,
};
