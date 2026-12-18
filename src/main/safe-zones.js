// [AME C229 2026-10-23] Safe-zone validator extracted VERBATIM from src/main.js L128-167 (cluster-R knife-F).
// Zero external callers at cut time (verified repo-wide). Bodies byte-verbatim; path+getPath direct requires (same module instance via require cache).
//
// [2026-11-30 ROOT-CAUSE REWRITE, port of window-sandbox 61ad67480] This file used to enumerate
// every path the app happened to touch (userWorks, memory, projects, attachments, cache,
// support, workspace, profile/memories...). Each entry was added the day a symptom appeared, so
// the list grew one zone per incident (Mac carried 8 hardcoded zones, each with its own incident
// comment; Windows had 5 fix commits in 7 days plus a duplicated support entry). The next new
// subdirectory therefore failed again ("[SAFE ZONE] blocked: ...").
//
// The contract, stated once: THE APP'S OWN DATA ROOT AND EVERYTHING BENEATH IT IS YOY'S OWN
// STORAGE. A user document cannot be created there by the user, and the gate exists to protect
// the user's personal folders OUTSIDE it (Documents, Desktop, Pictures, iCloud). Anything under
// the data root is therefore allowed by construction - no new zone per new directory.
//
// External roots are the only exception and they are explicit: the fleet repo checkout
// (YOY_REPO_ROOT, default ~/YOY/source), whose writes are still gated per-file by the write
// lease. Agent git worktrees keep their existing escape hatch (worktree-zone.js), which the
// Windows rewrite never had - on Mac it is load-bearing for the fleet workflow.
//
// Guard rail: a data root is only trusted if it is an absolute path at least two segments deep,
// is not a filesystem root, is not the home dir, is not an ancestor of home, and is not a
// personal home folder (including Mac's Library / iCloud Mobile Documents / CloudStorage). If
// it fails that test - e.g. a misconfigured YOY_DATA_ROOT=/ or ~ - the validator falls back to
// the old explicit list instead of opening the whole home directory or the filesystem.
const path = require("path");
const os = require("os");
const { getPath, getDataDir } = require("../runtime/paths");

// ====================
// SAFE ZONE VALIDATOR - File System Access Control
// ====================
// YOY operates ONLY in its own safe zones. This validator ensures
// no file operations access user's personal folders, Photos, iCloud, etc.
// unless explicitly requested by the user.

let SAFE_ZONES = [];

/**
 * Pure zone builder - exported so the contract can be tested without booting Electron.
 * @param {object} o
 * @param {string} o.dataRoot  app data root (own storage)
 * @param {string} [o.repoRoot] external checkout the agent may edit
 * @param {string} [o.home]     user home dir
 * @param {string[]} [o.fallbackZones] used only when dataRoot is not trusted
 * @returns {string[]}
 */
function buildZoneList({ dataRoot, repoRoot, home, fallbackZones = [] } = {}) {
  const homeDir = home || os.homedir();
  const zones = [];
  const push = (p) => {
    if (!p || typeof p !== "string") return;
    const resolved = path.resolve(p);
    if (!zones.includes(resolved)) zones.push(resolved);
  };

  if (isTrustworthyRoot(dataRoot, homeDir)) {
    // The contract: own storage root, whole subtree.
    push(dataRoot);
  } else {
    // Untrusted / unknown data root: keep the old explicit behaviour rather than
    // granting a parent directory (a bad YOY_DATA_ROOT must not become "all files").
    for (const z of fallbackZones) push(z);
  }

  push(repoRoot);
  return zones;
}

/**
 * A root we are willing to grant wholesale.
 * Rejects: empty, non-absolute, filesystem root, home dir itself, any ancestor of home
 * (/ or /Users), anything shallower than two segments, and personal home folders.
 */
function isTrustworthyRoot(root, home) {
  if (!root || typeof root !== "string") return false;
  if (!path.isAbsolute(root)) return false;
  const resolved = path.resolve(root);
  const parsed = path.parse(resolved);
  if (resolved === parsed.root) return false;
  const segments = resolved.slice(parsed.root.length).split(path.sep).filter(Boolean);
  if (segments.length < 2) return false;

  const homeDir = path.resolve(home || os.homedir());
  if (samePath(resolved, homeDir)) return false;
  // Ancestor of home (e.g. /Users) would include the user's personal folders.
  if (isWithin(resolved, homeDir)) return false;
  // A home subfolder that is clearly personal is never own-storage, even if configured.
  // [Mac] library + cloud mounts: user documents live under Library/iCloud too
  // (Mobile Documents, CloudStorage). Library itself is NOT in PERSONAL: on a default
  // install the data root is ~/Library/Application Support/<app>, which is the
  // directory macOS gives this app - our storage, not a user document folder. The
  // carve-out below trusts ONLY our own leaf there; the Library parent areas (and
  // every other app's sandbox beside ours) stay untrusted.
  const PERSONAL = ["desktop", "documents", "downloads", "pictures", "photos", "music", "videos", "movies"];
  const base = path.basename(resolved).toLowerCase();
  const relFromHome = path.relative(homeDir, resolved);
  const firstSegment =
    relFromHome && !relFromHome.startsWith("..") ? relFromHome.split(path.sep)[0].toLowerCase() : null;
  if (samePath(parsed.dir, homeDir) && PERSONAL.includes(base)) return false;
  if (firstSegment && (PERSONAL.includes(firstSegment) || firstSegment.startsWith("icloud"))) return false;
  // [Mac, gate-4827] "library" is not PERSONAL (the default install data root lives
  // under it). Trust it only as OUR OWN directory: at least 3 segments from home, under
  // Application Support, and the leaf is this app's own name (same source as
  // paths.js APP_NAME, including the legacy lowercase spelling on a case-insensitive
  // filesystem). ~/Library, ~/Library/<anything>, and every sibling app stay refused,
  // so the carve-out can never widen to another app's sandbox or a user folder.
  if (firstSegment === "library") {
    const segs = relFromHome
      .split(path.sep)
      .filter(Boolean)
      .map((x) => x.toLowerCase());
    const parent = segs[1] || "";
    const leaf = segs[segs.length - 1] || "";
    const appName = (process.env.YOY_APP_NAME || "YOY AI").toLowerCase();
    if (segs.length < 3) return false;
    if (parent === "application support" || parent === "app support") {
      return leaf === appName || leaf === "yoyai";
    }
    return false; // Preferences, Containers, Mobile Documents, CloudStorage, caches, ...
  }
  return true;
}

function _fold(p, platform) {
  return (platform || process.platform) === "win32" ? p.toLowerCase() : p;
}

function samePath(a, b, platform) {
  return _fold(path.resolve(a), platform) === _fold(path.resolve(b), platform);
}

/** True when filePath is parent/ or strictly inside parent/. */
function isWithin(parent, filePath, platform) {
  const p = _fold(path.resolve(parent), platform);
  const f = _fold(path.resolve(filePath), platform);
  return f === p || f.startsWith(p + path.sep);
}

function _fallbackZones() {
  // The pre-contract explicit list, kept as the floor when the data root is untrusted.
  const zones = [];
  for (const key of ["userWorks", "memory", "projects", "attachments", "cache", "support", "workspace"]) {
    try {
      zones.push(getPath(key));
    } catch (e) {
      // key absent on this build - skip, never fatal (fallback floor, not the gate)
      if (global.YOY_DEBUG) console.warn("[SafeZones] fallback zone missing:", key, (e && e.message) || e);
    }
  }
  try {
    zones.push(path.join(getPath("profileDir"), "memories"));
  } catch (e) {
    if (global.YOY_DEBUG) console.warn("[SafeZones] fallback memories zone missing:", (e && e.message) || e);
  }
  return zones;
}

function initializeSafeZones() {
  let dataRoot = null;
  try {
    dataRoot = getDataDir();
  } catch (e) {
    // unresolvable data root -> fall back to the explicit zone floor (never fatal, never silent)
    if (global.YOY_DEBUG)
      console.warn("[SafeZones] data root unresolvable, using fallback floor:", (e && e.message) || e);
    dataRoot = null;
  }
  SAFE_ZONES = buildZoneList({
    dataRoot,
    // [Mac] fleet repo checkout (Windows defaulted to ~/YOY/window; ours is ~/YOY/source).
    // Agent worktrees do NOT go through this entry - they keep the worktree-zone escape hatch.
    repoRoot: process.env.YOY_REPO_ROOT || path.join(os.homedir(), "YOY", "source"),
    home: os.homedir(),
    fallbackZones: _fallbackZones(),
  });
}

function isPathInSafeZone(filePath) {
  if (!filePath) return false;
  if (SAFE_ZONES.length === 0) initializeSafeZones();

  if (SAFE_ZONES.some((zone) => isWithin(zone, filePath))) return true;

  // [2026-11-18] An agent's own git worktree is its scratch space, not the user's documents. Without this, every agent
  // that follows "never experiment in the shared tree" gets its own files refused:
  //   [SAFE ZONE] File operation "read_file_chunk" blocked: /tmp/beat1959-r23/src/renderer/js/index-tail.js
  // and then works around the gate with shell heredocs — a second, unguarded write path, which is worse.
  // [2026-11-30] Kept in the contract rewrite: the Windows 61ad67480 rewrite never had this
  // hatch (its fleet does not use the worktree convention); on Mac it is load-bearing.
  try {
    const { isAgentWorktree } = require("./worktree-zone");
    return isAgentWorktree(filePath).allowed;
  } catch (_e) {
    return false; // the gate must never open because the helper failed
  }
}

function validateFileAccess(filePath, operation = "read") {
  // [2026-11-23 12:35 A6 internal:tool-permission-denied-path] This function used to console.error
  //   [SAFE ZONE] File operation "read_file" blocked: <path>
  //   from inside the gate, while every caller ran in log mode and returned nothing. main.log therefore said BLOCKED
  //   five times for a file the model went on to quote verbatim. A verdict function has no business writing a verdict
  //   line: it answers, the caller reports — with its real mode. Behaviour is unchanged (still allow/deny, still log
  //   mode); only the lie is gone.
  if (!isPathInSafeZone(filePath)) {
    return {
      allowed: false,
      error: `[SAFE ZONE] "${operation}" is outside the safe zones: ${filePath}`,
    };
  }
  return { allowed: true };
}

module.exports = {
  initializeSafeZones,
  isPathInSafeZone,
  validateFileAccess,
  getSafeZones: () => SAFE_ZONES,
  // exported for the contract tests
  buildZoneList,
  isTrustworthyRoot,
  isWithin,
};
