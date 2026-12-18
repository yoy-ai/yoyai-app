/**
 * ffmpeg-resolver.js — Central ffmpeg/ffprobe resolution with GPL isolation
 * ─────────────────────────────────────────────────────────────────────────
 * BOSS DIRECTIVE 2026-09-18 (licence compliance):
 *   ffmpeg-static is a GPL-3.0-or-later build WITH --enable-nonfree
 *   components. A nonfree build MUST NOT be redistributed by YOY AI Limited.
 *   Therefore the YOY installer NO LONGER bundles ffmpeg-static.
 *
 * Resolution tiers (in order):
 *   1. Components (Component Manager, #4802) — <dataDir>/components/ffmpeg.
 *   2. Legacy data-dir copy — OLD installs that migrated a bundled
 *      ffmpeg-static binary into the USER data dir (~/Library/Application
 *      Support/YOY AI AGENT/ffmpeg/ffmpeg). The app BUNDLE itself is never
 *      consulted: requiring ffmpeg-static resolves INTO the shipped
 *      asar, which is exactly the GPL redistribution Boss banned.
 *   3. User opt-in installs — the in-app "media engine" flow opens the
 *      OFFICIAL ffmpeg.org download page (user downloads from the source
 *      themselves — YOY never redistributes) plus common manual locations.
 *   4. System ffmpeg on PATH / standard locations (Homebrew, etc.).
 *
 * YOY media features (chat video playback, audio transcription prep, TTS
 * post-processing) are FREE, INTERNAL functions. Tier 1/3 make them work
 * out of the box for most users; the opt-in engine is RECOMMENDED for
 * full-format support and is always free.
 */

const { execFileSync } = require("child_process");
const path = require("path");
const os = require("os");
const boundary = require("../runtime/util/boundary-fs");
const { _fsTarget } = require("../runtime/util/fs-target");

/**
 * Bounded trail — the single sink for every swallowed resolver-probe error in
 * this module. Replaces 5 zero-statement sinks (debt beat 2026-11-14T11:43):
 * a failed tier probe is recorded as "site: first 200 chars" in a ring buffer.
 * Never throws, never logs from inside a catch (W1110 pins forbid that).
 */
const SWALLOW_CAP = 8;
const _swallowed = [];
function noteSwallowed(site, e) {
  const msg = e && e.message ? e.message : String(e);
  if (_swallowed.length >= SWALLOW_CAP) _swallowed.shift();
  _swallowed.push(`${site}: ${msg.slice(0, 200)}`);
}
/** @returns {string[]} recent swallowed probe errors, oldest first, ring-capped. */
function swallowedErrors() {
  return _swallowed.slice();
}

// ─── fs single owner ─────────────────────────────────────────────────────
// security/detect-non-literal-fs-filename choke point for this module. Every
// probed path comes from one of three audited sources — ffmpeg-static's
// the legacy data-dir probe (tier 2), `which`/`where` stdout (tier 4), or this file's
// own hardcoded install-location tables (_winLocations/_macLocations). None
// is attacker-controlled; the rule stays ON so the reasoning lives in ONE
// audited place instead of six scattered probe sites (debt beat 2026-11-16,
// house pattern a0e91be93).
//   _fsTarget(): rejects non-string / empty / NUL-containing paths (NUL
//     truncates paths inside native code). Everything else passes through.
//   _fsExists(): keeps existsSync's never-throw contract — an invalid or
//     unreadable target reads as ABSENT, which is exactly what a tier probe
//     means by "not installed here, try the next candidate".

function _fsExists(p) {
  try {
    return boundary.exists(_fsTarget(p));
  } catch (_) {
    return false; // keep existsSync's never-throw contract
  }
}

let _cached = null; // { ffmpeg, source } | null (negative cache)
let _cacheAt = 0;
const CACHE_MS = 30000;
// [STT-SELFHEAL 2026-11-08] binaries that failed a -version health check
// (e.g. Homebrew x265 ABI break on Nov 5: dyld instant death). The tier loop
// skips them so a dead install is never re-cached until process restart.
//
// [STT-FALSE-POSITIVE FIX 2026-11-09] Boss-reported (recurring): voice input
// works, then "after a while" every mic press shows the "download ffmpeg"
// opt-in dialog — on a machine where ffmpeg is installed AND healthy
// (verified: 9.0.1, `-version` exit 0, all dylibs resolve). Root cause: a
// SINGLE transient probe failure (4s timeout while the box was loaded by the
// AME test runs) permanently blacklisted the only good binary because this
// set never expired — the only cure was an app restart. The blacklist is now a
// time-bounded back-off, not a death sentence: expiry re-probes the binary, so
// a healthy install rehabilitates itself with zero user action.
const DEAD_TTL_MS = 45000;
const _deadUntil = new Map(); // path -> epoch ms until which the path is skipped

/** True only while a path is inside its back-off window. Expired entries self-heal. */
function _isDead(p) {
  const until = _deadUntil.get(p);
  if (!until) return false;
  if (Date.now() >= until) {
    _deadUntil.delete(p); // TTL elapsed — allow a fresh health check
    return false;
  }
  return true;
}

function _winLocations() {
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  return [
    path.join(local, "YOY AI AGENT", "ffmpeg", "ffmpeg.exe"),
    path.join(local, "ffmpeg", "bin", "ffmpeg.exe"),
    "C:\\ffmpeg\\bin\\ffmpeg.exe",
  ];
}

function _macLocations() {
  return [
    "/opt/homebrew/bin/ffmpeg",
    "/usr/local/bin/ffmpeg",
    "/opt/local/bin/ffmpeg",
    "/usr/bin/ffmpeg",
    path.join(os.homedir(), "Library", "Application Support", "YOY AI AGENT", "ffmpeg", "ffmpeg"),
  ];
}

/** Tier 2 — legacy data-dir copy only (OLD installs; NEVER the app bundle). */
function _tryLegacyDataDir() {
  // [GPL-REMOVAL 2026-11-30] ffmpeg-static ^5.3.0 was still a runtime
  // dependency — the ffmpeg-static require resolved INTO app.asar, so the
  // "legacy transitional" story was false on current builds: we were shipping
  // the GPL-3.0-or-later nonfree binary in every signed DMG. Tier 2 now probes
  // the USER data dir only (where the 2026-11-08 self-heal flow copies old
  // bundled binaries out to); the bundle is never consulted again.
  try {
    const home = os.homedir();
    const legacy = path.join(home, "Library", "Application Support", "YOY AI AGENT", "ffmpeg", "ffmpeg");
    if (legacy && _fsExists(legacy)) return legacy;
  } catch (e) {
    /* not present — expected on new installs */
    noteSwallowed("_tryLegacyDataDir.probe", e);
  }
  return null;
}

/** Tier 3 — PATH lookup. */
function _tryPath(bin) {
  try {
    const which = process.platform === "win32" ? "where" : "which";
    const out = execFileSync(which, [bin], { encoding: "utf8", timeout: 4000, windowsHide: true }).trim();
    const first = out.split(/\r?\n/)[0];
    return first && _fsExists(first) ? first : null;
  } catch (_) {
    return null;
  }
}

/** Resolve ffmpeg binary path, or null. Cached 30s. */
// [COMPONENTS 2026-11-29] User-installed FFmpeg (Settings → Components) is the
// newest, most explicit choice on the machine — it outranks every other tier.
// Never throws: no Electron/no component simply means "not installed here".
function _tryComponent(dataDir) {
  try {
    const { componentBinFor } = require("../runtime/components/component-manager");
    let root = dataDir;
    if (!root) {
      const { app } = require("electron");
      root = app && typeof app.getPath === "function" ? app.getPath("userData") : null;
      if (!root) root = process.env.YOY_DATA_DIR || null;
    }
    return root ? componentBinFor(root, "ffmpeg", "ffmpeg") : null;
  } catch (e) {
    noteSwallowed("components-tier", e);
    return null;
  }
}

function resolveFfmpeg() {
  if (_cached && Date.now() - _cacheAt < CACHE_MS) return _cached.ffmpeg;
  const tiers = [
    ["components", _tryComponent],
    ["legacy-data-dir", _tryLegacyDataDir],
    [
      "optin-or-system",
      () => {
        const locals = process.platform === "win32" ? _winLocations() : _macLocations();
        for (const c of locals) if (_fsExists(c)) return c;
        return _tryPath("ffmpeg");
      },
    ],
  ];
  let _skippedDead = false;
  for (const [source, fn] of tiers) {
    const p = fn();
    if (p && _isDead(p)) {
      // [STT-LOAD-FIX 2026-11-09] in back-off window — skip to next tier
      _skippedDead = true;
      continue;
    }
    if (p) {
      _cached = { ffmpeg: p, source };
      _cacheAt = Date.now();
      return p;
    }
  }
  // [STT-LOAD-FIX 2026-11-09] NEVER negative-cache a null that was caused by a
  // back-off window. Caching it turned a 45s blip into a compounded 30s lockout
  // (45s dead + 30s stale null = up to 75s of "engine busy" toasts on a machine
  // whose ffmpeg was healthy the whole time). Absence must be re-evaluated on
  // the very next press; only PROVEN-absent results may be cached.
  if (_skippedDead) return null;
  _cached = { ffmpeg: null, source: null };
  _cacheAt = Date.now();
  return null;
}

// [COMPONENTS 2026-12-05] ffprobe gets the same top tier as ffmpeg: a
// user-installed component (Settings → Components) outranks system copies.
// evermeet.cx ships ffmpeg and ffprobe as separate archives, so ffprobe is
// its own registry entry; this resolver consults it before PATH.
function _tryComponentFfprobe() {
  // Same shape as _tryComponent: one try, one handled catch. In non-Electron
  // contexts require("electron") resolves to the binary path string, so the
  // destructure yields undefined app and root falls to YOY_DATA_DIR — it does
  // not throw, no nested catch needed.
  try {
    let root = null;
    const { app } = require("electron");
    if (app && typeof app.getPath === "function") root = app.getPath("userData");
    if (!root) root = process.env.YOY_DATA_DIR || null;
    if (!root) return null;
    const { componentBinFor } = require("../runtime/components/component-manager");
    return componentBinFor(root, "ffprobe", "ffprobe");
  } catch (e) {
    noteSwallowed("components-tier-ffprobe", e);
    return null;
  }
}

/** Resolve ffprobe (component tier first, then system installs). */
function resolveFfprobe() {
  const comp = _tryComponentFfprobe();
  if (comp) return comp;
  const locals =
    process.platform === "win32"
      ? [path.join(process.env.LOCALAPPDATA || "", "ffmpeg", "bin", "ffprobe.exe")]
      : ["/opt/homebrew/bin/ffprobe", "/usr/local/bin/ffprobe", "/opt/local/bin/ffprobe", "/usr/bin/ffprobe"];
  for (const c of locals) if (_fsExists(c)) return c;
  return _tryPath("ffprobe");
}

/**
 * [STT-FALSE-POSITIVE FIX 2026-11-09] Is ANY ffmpeg binary present on disk,
 * regardless of its current health? Lets callers tell the two failure modes
 * apart:
 *   - nothing on disk    -> genuinely not installed -> offer the opt-in download
 *   - present but flaky  -> transient problem -> NEVER nag the user to install
 *     (that was the bug: a healthy install kept asking Boss to download it).
 */
function hasAnyFfmpegOnDisk() {
  try {
    if (_tryLegacyDataDir()) return true;
  } catch (e) {
    /* expected: legacy-data-dir probe failure — falls through to local paths + PATH scan below */
    noteSwallowed("hasAnyFfmpegOnDisk.legacy", e);
  }
  const locals = process.platform === "win32" ? _winLocations() : _macLocations();
  for (const c of locals) if (_fsExists(c)) return true;
  return !!_tryPath("ffmpeg");
}

/**
 * Full status for UI / agent tool (ffmpeg.info).
 * optIn: { url, hint } — in-app one-click opt-in flow data.
 */
function getFfmpegStatus() {
  const ffmpeg = resolveFfmpeg();
  const ffprobe = resolveFfprobe();
  return {
    available: !!ffmpeg,
    path: ffmpeg,
    source: _cached ? _cached.source : null,
    ffprobeAvailable: !!ffprobe,
    engine: "optional-free", // free, internal, opt-in download — never bundled
    // Only offer the download when the binary is truly absent. A present but
    // momentarily-unhealthy install must never be presented as "not installed".
    optIn:
      ffmpeg || hasAnyFfmpegOnDisk()
        ? null
        : {
            url:
              // [2026-11-09] ffmpeg.org/download.html shows SOURCE first and confused
              // users (Boss report). macOS → evermeet.cx static build; Windows keeps gyan.
              process.platform === "win32" ? "https://www.gyan.dev/ffmpeg/builds/" : "https://evermeet.cx/ffmpeg/",
            hint: "Voice input needs the free ffmpeg engine (not bundled). One click opens a ready-made download — macOS: evermeet.cx (grab ffmpeg.zip); Windows: gyan.dev, or just run: winget install Gyan.FFmpeg. YOY auto-detects it right after install.",
          },
  };
}

/** Invalidate cache (call after user installs ffmpeg / consent flow completes). */
function invalidateCache() {
  _cached = null;
  _cacheAt = 0;
}

/**
 * [STT-SELFHEAL 2026-11-08] Mark a binary dead (failed -version health check
 * or a mid-session exec failure). Resolver immediately skips it and re-caches
 * from the remaining tiers — no app restart needed.
 *
 * [STT-FALSE-POSITIVE FIX 2026-11-09] The skip is now time-bounded
 * (DEAD_TTL_MS). Before this fix the entry was permanent for the process
 * lifetime, so one transient failure on a healthy binary produced the
 * "download ffmpeg" dialog on every subsequent mic press until restart.
 */
function markFfmpegDead(p) {
  if (!p) return;
  _deadUntil.set(p, Date.now() + DEAD_TTL_MS); // back off, then re-probe
  if (_cached && _cached.ffmpeg === p) {
    _cached = null;
    _cacheAt = 0;
  }
}

/**
 * [MISSION-B 2026-11-12] Single busy/dead authority — closes the R1/R4/R5
 * root cause at the resolver layer: a TIMEOUT-shaped exec failure (killed on
 * the timeout window — SIGTERM/SIGKILL — or spawn-level resource exhaustion
 * EAGAIN/EMFILE/ENFILE/ETIMEDOUT) is a LOAD signal: the binary started fine,
 * the machine did not keep up. "busy" must NEVER reach markFfmpegDead().
 * Only positive death evidence may: ENOENT (absent), dyld/bad-CPU (cannot
 * execute), EACCES/ENOEXEC (permission/format), or an unknown non-timeout
 * exec failure (suspect binary — the pre-existing self-heal default).
 * @param {Error|undefined} err
 * @returns {"busy"|"dead"}
 */
function classifyFfmpegFailure(err) {
  const e = err || {};
  const msg = String(e.message || "");
  const code = String(e.code || "");
  if (code === "ENOENT") return "dead";
  if (e.killed === true || e.signal === "SIGTERM" || e.signal === "SIGKILL") return "busy";
  if (/timed out|timeout/i.test(msg)) return "busy";
  if (/^(EAGAIN|EMFILE|ENFILE|ETIMEDOUT)$/.test(code)) return "busy";
  if (/dyld|Library not loaded|bad CPU type|cannot execute binary|ENOEXEC|EACCES/i.test(msg)) return "dead";
  if (/^(EACCES|ENOEXEC)$/.test(code)) return "dead";
  return "dead";
}

/**
 * [STT-LOAD-FIX 2026-11-09] Last-chance recovery primitives.
 *
 * Boss-reported (3rd recurrence, Grace): "STT error: voice engine is busy
 * (not responding)" on a box whose ffmpeg is PROVEN healthy. The verdict was a
 * false positive: the health probe runs while AME full-gate runs peg the
 * machine (hundreds of forked vitest workers), so `spawn` itself fails with
 * EAGAIN/EMFILE/ETIMEDOUT — resource exhaustion, not a dead binary. The binary
 * was blacklisted anyway, and the user saw "busy" until restart.
 *
 * `clearDead()` wipes every back-off entry and the resolver cache so a final
 * independent re-probe is possible. `allCandidates()` lists every on-disk
 * ffmpeg path ignoring back-off state, so that final probe can be decisive:
 * "busy" is only allowed to reach the user once the binary has been PROVEN
 * unable to start (ENOENT / dyld abort / non-zero exit), never on a timeout.
 */
function clearDead() {
  _deadUntil.clear();
  _cached = null;
  _cacheAt = 0;
}

/** Every ffmpeg path that exists on THIS machine, ignoring back-off state. */
function allCandidates() {
  const out = [];
  const push = (p) => {
    try {
      if (p && !out.includes(p) && _fsExists(p)) out.push(p);
    } catch (e) {
      /* expected: one bad candidate path — skipped, remaining candidates still probed */
      noteSwallowed("allCandidates.push", e);
    }
  };
  try {
    push(_tryLegacyDataDir());
  } catch (e) {
    /* optional: legacy data-dir tier absent — locals + PATH candidates collected below */
    noteSwallowed("allCandidates.legacy", e);
  }
  const locals = process.platform === "win32" ? _winLocations() : _macLocations();
  for (const c of locals) push(c);
  try {
    const onPath = _tryPath("ffmpeg");
    push(onPath);
  } catch (e) {
    /* optional: PATH lookup failed — on-disk candidates already collected above */
    noteSwallowed("allCandidates.path", e);
  }
  return out;
}

module.exports = {
  clearDead,
  allCandidates,
  classifyFfmpegFailure,
  resolveFfmpeg,
  resolveFfprobe,
  getFfmpegStatus,
  invalidateCache,
  markFfmpegDead,
  hasAnyFfmpegOnDisk,
  swallowedErrors,
};
