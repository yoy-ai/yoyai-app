/**
 * Dual-Source Auto-Updater
 *
 * Tries GitHub first (for global users), falls back to China mirror (nindeai.cn)
 * for users behind the Great Firewall where GitHub is slow/blocked.
 *
 * After 3 consecutive GitHub failures, switches permanently to China mirror
 * for the current session — avoids wasting time on timeouts.
 */

// DIRECTORY, not a file. electron-updater's GenericProvider treats this as a base
// and force-appends a trailing slash (newBaseUrl), then resolves the per-platform
// manifest against it: <base>/latest.yml, <base>/latest-mac.yml, <base>/latest-linux.yml.
// The previous value ended in "/latest", so the forced slash made "latest" a
// DIRECTORY and every request became /updates/latest/latest.yml => 404 on all three
// platforms (measured 2026-12-13), while the real manifests are published at the
// /updates/ root (latest.yml => 200). The GFW fallback therefore never served a
// single update. Pinned by cn-fallback-feed-url-resolves.test.js.
const CHINA_MIRROR_URL = "https://nindeai.cn/updates";
const GITHUB_TIMEOUT_MS = 15000; // 15s — if GitHub hasn't responded, it's blocked
const MAX_GITHUB_FAILURES = 3; // After this many failures, skip GitHub for the session

// SINGLE SOURCE OF TRUTH: build.publish in package.json.
// Previously this file hardcoded a personal repo path while package.json declared
// the product org's repo — the two disagreed, so both feeds 404'd and no user could
// ever receive an update. Read the manifest instead so there is exactly one
// place to change when the official org goes live.
// Env override (YOY_UPDATE_OWNER / YOY_UPDATE_REPO) exists for staging builds.
function _resolveGithubFeed() {
  // 1) Explicit env override (staging / pre-release testing)
  const envOwner = process.env.YOY_UPDATE_OWNER;
  const envRepo = process.env.YOY_UPDATE_REPO;
  if (envOwner && envRepo) {
    return { owner: envOwner, repo: envRepo, source: "env" };
  }

  // 2) package.json -> build.publish (the authoritative manifest)
  try {
    const pkgPath = require("path").join(__dirname, "..", "..", "package.json");
    const pkg = JSON.parse(require("fs").readFileSync(pkgPath, "utf8"));
    const pub = (pkg.build && pkg.build.publish) || [];
    const gh = (Array.isArray(pub) ? pub : [pub]).find((p) => p && p.provider === "github" && p.owner && p.repo);
    if (gh) return { owner: gh.owner, repo: gh.repo, source: "package.json" };
  } catch (e) {
    console.warn("[DualUpdate] Could not read package.json publish config:", e.message);
  }

  // 3) Last-resort fallback — official org. Must match build.publish in package.json: the
  //    parity test refuses a mismatch, because a feed that disagrees with the manifest is a
  //    silent 404. Staging builds inject YOY_UPDATE_OWNER / YOY_UPDATE_REPO instead of editing
  //    this value, so the manifest never lies about where a real release lives.
  return { owner: "yoy-ai", repo: "yoyai-app", source: "fallback" };
}

const _GITHUB_FEED = _resolveGithubFeed();
const GITHUB_OWNER = _GITHUB_FEED.owner;
const GITHUB_REPO = _GITHUB_FEED.repo;

if (process.env.YOY_UPDATE_DEBUG === "1") {
  console.log(`[DualUpdate] GitHub feed resolved from ${_GITHUB_FEED.source}: ${GITHUB_OWNER}/${GITHUB_REPO}`);
}

let _githubFailures = 0;
let _activeSource = "github"; // "github" | "china"
let _autoUpdater = null;

/**
 * Initialize the dual-source updater with the electron-updater instance
 */
function init(autoUpdater) {
  _autoUpdater = autoUpdater;
}

// ── PERIODIC CHECK (2026-12-10) ────────────────────────────────────────────────
// WHY: before this, an update only ever happened when the user opened Settings and pressed
// "check". A user who never opens Settings never learns a fix exists — which is exactly the
// failure Boss named: "the app dies quietly and stays dead". So: check shortly after boot,
// then once a day. Both are best-effort: a failed check is logged and retried next tick,
// never surfaced as an error and never allowed to block boot.
const BOOT_CHECK_DELAY_MS = 60 * 1000; // let the app settle first
const DAILY_CHECK_MS = 24 * 60 * 60 * 1000;

let _bootTimer = null;
let _dailyTimer = null;
let _lastCheckAt = 0;

function startPeriodicCheck(opts = {}) {
  const bootDelay = Number(opts.bootDelayMs ?? BOOT_CHECK_DELAY_MS);
  const every = Number(opts.everyMs ?? DAILY_CHECK_MS);
  if (_bootTimer || _dailyTimer) return { started: false, reason: "already-running" };

  const run = (reason) => {
    if (!_autoUpdater) return; // not wired: nothing to ask
    checkForUpdates()
      .then((r) => {
        _lastCheckAt = Date.now();
        const src = (r && r.source) || "?";
        const ver = (r && r.result && r.result.updateInfo && r.result.updateInfo.version) || "";
        console.log(`[DualUpdate] periodic check (${reason}) source=${src}${ver ? " available=" + ver : ""}`);
      })
      .catch((e) => {
        // best-effort by design: never throw into the timer, never crash the app
        console.warn("[DualUpdate] periodic check failed:", String((e && e.message) || e).slice(0, 160));
      });
  };

  _bootTimer = setTimeout(() => {
    _bootTimer = null;
    run("boot");
    _dailyTimer = setInterval(() => run("daily"), every);
  }, bootDelay);

  return { started: true, bootDelayMs: bootDelay, everyMs: every };
}

function stopPeriodicCheck() {
  if (_bootTimer) clearTimeout(_bootTimer);
  if (_dailyTimer) clearInterval(_dailyTimer);
  _bootTimer = null;
  _dailyTimer = null;
}

function getPeriodicStatus() {
  return { scheduled: !!(_bootTimer || _dailyTimer), lastCheckAt: _lastCheckAt };
}

/**
 * Get current active source
 */
function getActiveSource() {
  return _activeSource;
}

/**
 * Get failure count
 */
function getGithubFailures() {
  return _githubFailures;
}

/**
 * Switch to China mirror feed
 */
function switchToChinaMirror() {
  console.log("[DualUpdate] Switching to China mirror (nindeai.cn)");
  try {
    _autoUpdater.setFeedURL({
      provider: "generic",
      url: CHINA_MIRROR_URL,
    });
    _activeSource = "china";
    return true;
  } catch (e) {
    console.error("[DualUpdate] Failed to set China feed URL:", e.message);
    return false;
  }
}

/**
 * Set GitHub as the feed source
 */
function switchToGithub() {
  console.log("[DualUpdate] Using GitHub feed");
  try {
    _autoUpdater.setFeedURL({
      provider: "github",
      owner: GITHUB_OWNER,
      repo: GITHUB_REPO,
    });
    _activeSource = "github";
    return true;
  } catch (e) {
    console.error("[DualUpdate] Failed to set GitHub feed URL:", e.message);
    return false;
  }
}

/**
 * Race a promise against a timeout
 */
function _withTimeout(promise, ms) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timeout after ${ms}ms`)), ms);
    // Do not hold the event loop open for the full timeout once the race settles.
    if (typeof timer.unref === "function") timer.unref();
  });
  // Clear the pending timer on both paths — otherwise a successful GitHub check
  // still leaves a 15s timer alive and the process cannot exit cleanly.
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Smart check for updates with dual-source fallback.
 *
 * Flow:
 * 1. If GitHub has failed 3+ times this session → go straight to China mirror
 * 2. Try GitHub with 15s timeout
 * 3. On timeout/error → increment failure count, try China mirror
 * 4. Return result from whichever source succeeds
 *
 * @returns {Promise<{source: string, result: object, fellBack: boolean}>}
 */
async function checkForUpdates() {
  if (!_autoUpdater) {
    throw new Error("Auto-updater not initialized");
  }

  // Dev-mode guard: never poll update channels from unpacked runs.
  // Single choke point — covers startup/daily/interval/IPC callers.
  try {
    const { app } = require("electron");
    if (app && !app.isPackaged) {
      console.log("[DualUpdate] Dev mode — update check skipped");
      return { source: "dev-skipped", result: null, fellBack: false };
    }
  } catch (e) {
    // Non-Electron context (tests / node scripts) — proceed with the check.
    // [W1110-A68] bounded trail: a broken electron require used to vanish
    // here with zero diagnostics (census EMPTY catch at L155).
    console.warn(
      "[DualUpdate] electron require unavailable — proceeding:",
      String((e && e.message) || e).slice(0, 120),
    );
  }

  // Sticky-China ONLY after MAX_GITHUB_FAILURES consecutive GitHub failures this
  // session. D42-F001: previously the gate was `_activeSource === "china"`, which
  // switchToChinaMirror() sets on the very first fallback — so a single transient
  // GitHub hiccup pinned the whole session to the mirror and GitHub was never
  // retried (the 3-failure threshold became dead logic). Gate on the counter, not
  // on the last-used feed, so GitHub keeps getting a chance until 3 failures accrue.
  if (_githubFailures >= MAX_GITHUB_FAILURES) {
    if (_activeSource !== "china") {
      console.log(`[DualUpdate] GitHub failed ${_githubFailures}x this session — using China mirror directly`);
      switchToChinaMirror();
    }
    try {
      const result = await _autoUpdater.checkForUpdates();
      return { source: "china", result, fellBack: true };
    } catch (e) {
      console.error("[DualUpdate] China mirror also failed:", e.message);
      throw e;
    }
  }

  // Try GitHub first
  try {
    switchToGithub();
    console.log("[DualUpdate] Checking GitHub for updates (15s timeout)...");
    const result = await _withTimeout(_autoUpdater.checkForUpdates(), GITHUB_TIMEOUT_MS);
    // Success — reset failure count
    _githubFailures = 0;
    console.log("[DualUpdate] GitHub check succeeded");
    return { source: "github", result, fellBack: false };
  } catch (githubError) {
    _githubFailures++;
    console.log(
      `[DualUpdate] GitHub check failed (attempt ${_githubFailures}/${MAX_GITHUB_FAILURES}): ${githubError.message}`,
    );

    // Fall back to China mirror
    console.log("[DualUpdate] Falling back to China mirror (nindeai.cn)...");
    try {
      switchToChinaMirror();
      const result = await _autoUpdater.checkForUpdates();
      console.log("[DualUpdate] China mirror check succeeded");
      return { source: "china", result, fellBack: true };
    } catch (chinaError) {
      console.error("[DualUpdate] Both sources failed.");
      console.error("  GitHub:", githubError.message);
      console.error("  China:", chinaError.message);
      throw new Error(
        `Update check failed on both sources. GitHub: ${githubError.message}. China: ${chinaError.message}`,
      );
    }
  }
}

/**
 * Get status info for UI/logging
 */
function getStatus() {
  return {
    activeSource: _activeSource,
    githubFailures: _githubFailures,
    githubThreshold: MAX_GITHUB_FAILURES,
    chinaMirrorUrl: CHINA_MIRROR_URL,
    githubRepo: `${GITHUB_OWNER}/${GITHUB_REPO}`,
  };
}

module.exports = {
  init,
  checkForUpdates,
  getStatus,
  startPeriodicCheck,
  stopPeriodicCheck,
  getPeriodicStatus,
};
