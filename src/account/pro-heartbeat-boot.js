/**
 * W145 — Pro heartbeat boot wiring.
 *
 * Kept OUT of main.js on purpose. `src/main.js` carries a hard byte ratchet
 * (r75-G6 / r77-G8) because the AME refactor stream is splitting it down; every
 * inline block added there is debt charged to that workstream. So the whole
 * wiring lives here and main.js gets a single call.
 *
 * Behaviour is fire-and-forget: a broken heartbeat must never prevent the app
 * from starting, so every step is guarded and `startProHeartbeat` never throws.
 */

const { ProHeartbeat } = require("./pro-heartbeat");

// ── W1119: bounded degraded trail ───────────────────────────────────────────
// Both steps below are best-effort by design: the heartbeat must never stop the
// app from booting. Silence, however, made a genuinely broken wiring identical
// to a headless test run. Each failure now leaves exactly ONE line — bounded per
// site and capped per process — carrying only the error's `code`/`name`, never
// its `message` (this path can carry install ids and user paths).
const TRAIL_CAP = 3;
const _trailSites = new Set();

function _errLabel(e) {
  if (!e) return "unknown";
  const label = e.code || e.name;
  return label ? String(label) : "error";
}

// Returns the one-line trail for a site, or null when that site already spoke
// (bounded: once per site, and never more than TRAIL_CAP lines per process).
function _trailLine(site, e) {
  if (_trailSites.size >= TRAIL_CAP) return null;
  if (_trailSites.has(site)) return null;
  _trailSites.add(site);
  return `[ProHeartbeat] degraded: ${site} (${_errLabel(e)})`;
}

function _sink(logger) {
  return logger && typeof logger.warn === "function" ? logger : console;
}

/**
 * @param {object}  opts
 * @param {object}  opts.account  AccountManager
 * @param {object}  opts.billing  BillingManager
 * @param {object} [opts.logger]
 * @returns {ProHeartbeat|null}
 */
function startProHeartbeat(opts = {}) {
  try {
    if (!opts.account || !opts.billing) return null;

    const heartbeat = new ProHeartbeat({
      account: opts.account,
      billing: opts.billing,
      logger: opts.logger || console,
      // Best-effort renderer notice. The revoke itself never depends on it.
      notify: (payload) => {
        try {
          const { BrowserWindow } = require("electron");
          for (const w of BrowserWindow.getAllWindows()) {
            if (w && !w.isDestroyed()) w.webContents.send("yoy:pro-ended", payload);
          }
        } catch (e) {
          // headless / no window yet — degraded, not fatal
          const line = _trailLine("renderer-notice", e);
          if (line) _sink(opts.logger).warn(line);
        }
      },
    });

    heartbeat.start();

    try {
      const { app } = require("electron");
      if (app && typeof app.on === "function") {
        app.on("before-quit", () => heartbeat.stop());
      }
    } catch (e) {
      // not running under Electron (tests) — timer is unref'd anyway
      const line = _trailLine("quit-hook", e);
      if (line) _sink(opts.logger).warn(line);
    }

    return heartbeat;
  } catch (e) {
    (opts.logger || console).warn?.("[ProHeartbeat] boot failed (non-fatal):", e?.message);
    return null;
  }
}

module.exports = { startProHeartbeat };
