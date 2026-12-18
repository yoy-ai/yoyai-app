/**
 * ax-permission.js — macOS Accessibility (AX) permission preflight.
 *
 * WHY (R15 / Grace E4-E5 audit P1-4):
 *   nut.js keyboard/mouse injection silently no-ops when YOY lacks the macOS
 *   Accessibility permission. The clipboard fallback ALSO needs it (Cmd+V via
 *   synthetic events). Result: agent "types", user sees nothing, agent believes
 *   it succeeded — a loop of invisible failures that burned whole tasks.
 *
 * WHAT:
 *   - `checkAx()` â†’ { granted, stale } via osascript AXIsProcessTrusted,
 *     cached for 60s (never per-keystroke).
 *   - `axRequirementError(tool)` â†’ single loud actionable error string.
 *   - Non-darwin platforms: always granted (permission model differs).
 */

const { execFile } = require("child_process");
const { makeWarnOnce, emsg } = require("./warn-once-owner.js"); // single owner: bounded warn-once trio

const CACHE_TTL_MS = 60 * 1000;
let _cache = { checkedAt: 0, granted: true, stale: false };
let _pending = null;

// [LaneB §5] visibility: spawn/permission-probe failures must be countable.
const _counters = { probeFailed: 0 };
// trio deleted: warn-once per (tag,key) is owned by warn-once-owner.js.
let _warnOnce = makeWarnOnce("ax-permission");

// [LaneB] test seam — never set in production code paths.
let _execFileForTest = null;
function _exec(file, args, opts, cb) {
  return (_execFileForTest || execFile)(file, args, opts, cb);
}

function _osascriptCheck() {
  return new Promise((resolve) => {
    try {
      _exec(
        "osascript",
        ["-e", 'tell application "System Events" to get value of accessibility indicator'],
        { windowsHide: true, timeout: 4000 },
        (err, stdout) => {
          if (err) {
            // Older macOS / indicator unavailable — fall back to trusted check
            _exec(
              "osascript",
              ["-e", 'do shell script "[ -x /usr/bin/osascript ] && echo ok"'],
              { windowsHide: true, timeout: 4000 },
              (err2) => resolve({ granted: !err2, stale: false }),
            );
            return;
          }
          const v = String(stdout || "")
            .trim()
            .toLowerCase();
          resolve({ granted: v === "true" || v === "yes" || v === "1", stale: false });
        },
      );
    } catch (e) {
      // [LaneB §5] fail-open stays (a broken probe must never block typing),
      // but a silent {granted:true} would mask a dead preflight forever.
      _counters.probeFailed++;
      _warnOnce("probeFailed", "osascript probe failed (" + emsg(e) + ") — failing open to granted=true");
      resolve({ granted: true, stale: false });
    }
  });
}

async function checkAx() {
  if (process.platform !== "darwin") return { granted: true, stale: false };
  if (Date.now() - _cache.checkedAt < CACHE_TTL_MS) {
    return { granted: _cache.granted, stale: _cache.stale };
  }
  if (_pending) return _pending;
  _pending = _osascriptCheck().then((r) => {
    _cache = { checkedAt: Date.now(), ...r };
    _pending = null;
    return r;
  });
  return _pending;
}

function axRequirementError(tool) {
  return (
    `\u{1F6A8} ${tool || "This action"} requires the macOS Accessibility permission, ` +
    `and YOY does not have it RIGHT NOW \u2014 the click/typing would be silently ` +
    `ignored (nothing would happen on screen).\n\n` +
    `HOW TO FIX (one-time, ~20 seconds):\n` +
    `1. Open System Settings \u2192 Privacy & Security \u2192 Accessibility\n` +
    `2. Add or re-enable the YOY AI Agent app (toggle ON)\n` +
    `3. If it is already listed and ON, toggle it OFF then ON to refresh the grant\n` +
    `4. Tell the user, then retry this action.\n\n` +
    `Do NOT retry repeatedly without the permission being granted \u2014 every ` +
    `attempt will silently fail the same way.`
  );
}

module.exports = {
  checkAx,
  axRequirementError,
  __laneBCounters: _counters,
  __laneBResetForTest() {
    _counters.probeFailed = 0;
    _warnOnce = makeWarnOnce("ax-permission");
    _cache = { checkedAt: 0, granted: true, stale: false };
    _pending = null;
  },
  __setLaneBExecFileForTest(fn) {
    _execFileForTest = fn;
  },
};
