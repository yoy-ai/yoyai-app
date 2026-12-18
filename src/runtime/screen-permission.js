/**
 * screen-permission.js — silent macOS Screen Recording gate. [C763 2026-11-08]
 *
 * WHY: `screencapture -x` on a machine WITHOUT the Screen Recording grant makes
 * macOS TCC record an access request and (Sequoia) auto-launch System Settings
 * → Privacy panes. Observed 2026-11-07: 15 Settings eruptions, unified log shows
 * the same signature each time — screencapture TCCAccessRequest → 2× `open`
 * LAUNCH within 5 seconds. Every probe/screenshot attempt on an ungranted
 * machine = one Settings window covering the user's screen.
 *
 * WHAT: systemPreferences.getMediaAccessStatus("screen") is a pure status
 * query — NEVER fires TCC UI, never spawns anything. Gate every production
 * screencapture call site behind this.
 *
 * Fail-open policy: if the Electron module is unavailable in the current
 * context (plain-node unit tests get a path string from require("electron")),
 * we do NOT block the call — tests keep exercising the real code path, and
 * production (main process) always gets the real status.
 */

function screenRecordingStatus() {
  try {
    if (process.platform !== "darwin") return { granted: true, status: "n/a" };
    const { systemPreferences } = require("electron");
    const status = systemPreferences.getMediaAccessStatus("screen");
    return { granted: status === "granted", status };
  } catch (_) {
    // electron unavailable (unit-test context) — fail open, do not gate tests
    return { granted: true, status: "electron-unavailable" };
  }
}

/**
 * Returns null when capture may proceed, else an actionable block result.
 * Zero TCC UI, zero Settings eruptions, zero child processes on the blocked path.
 */
function screenCaptureGate(tool) {
  const { granted, status } = screenRecordingStatus();
  if (granted) return null;
  return {
    ok: false,
    blocked: "screen-recording-permission",
    error:
      `🚫 ${tool || "Screenshot"} skipped BEFORE running screencapture: macOS Screen ` +
      `Recording permission is "${status}". Running screencapture without the grant ` +
      `would silently produce no pixels AND make macOS auto-open System Settings ` +
      `panes over the user's screen (recurring eruption bug, 2026-11-07). ` +
      `Fix once: System Settings → Privacy & Security → Screen Recording → enable ` +
      `YOY (toggle OFF/ON if already listed), then retry.`,
  };
}

module.exports = { screenRecordingStatus, screenCaptureGate };
