/**
 * Email auto-sync scheduler (2026-12-21, Hugo)
 *
 * WHY: after a restart NOTHING ever fetches new mail. `email-sync-start` is only
 * ever invoked from the renderer (wizard buttons "Start Downloading Emails" /
 * "Sync Emails Now"); the digest engine ticks once a minute but only reads the
 * offline archive, and its VIP check reads the same archive. Verified on disk:
 * archive frozen at 8 files (newest 02:57) and email-memory-state.json absent
 * after a 12:06 restart — so "proactive email" was pull-only, never autonomous.
 *
 * This scheduler is the missing owner: while the app runs, it calls the SAME
 * sync body the IPC handler uses, on a fixed interval. Incremental by design —
 * it passes NO `since`, so gmail-sync's IMAP cursor (opts.since absent → resume
 * from lastSync - 24h overlap) keeps each tick cheap instead of re-scanning 3m.
 *
 * Fail-soft: a tick that throws is logged and swallowed; the timer never dies.
 * Idempotent: a second start() is a no-op (one timer per process).
 */
"use strict";

const DEFAULT_INTERVAL_MS = 10 * 60 * 1000; // every 10 minutes
const DEFAULT_FIRST_DELAY_MS = 60 * 1000; // first tick 60s after boot (let the app settle)

let _timer = null;
let _firstTimer = null;
let _started = false;

/**
 * @param {object} args
 * @param {(opts:object)=>Promise<object>} args.runSync  the sync body (same one the IPC handler runs)
 * @param {{getStatus?:Function}} [args.gmailSync]       used to skip a tick while a sync is live
 * @param {object} [args.logger]                         console-like logger (default console)
 * @param {number} [args.intervalMs]                     tick interval (min 60s)
 * @param {number} [args.firstDelayMs]                   delay before the first tick
 * @returns {{started:boolean, intervalMs?:number, firstDelayMs?:number, reason?:string}}
 */
function startEmailAutoSync({ runSync, gmailSync, logger, intervalMs, firstDelayMs } = {}) {
  if (typeof runSync !== "function") return { started: false, reason: "no-runSync" };
  if (_started) return { started: false, reason: "already-started" };

  const interval = Number.isFinite(intervalMs) && intervalMs >= 60000 ? intervalMs : DEFAULT_INTERVAL_MS;
  const delay = Number.isFinite(firstDelayMs) && firstDelayMs >= 0 ? firstDelayMs : DEFAULT_FIRST_DELAY_MS;
  const log = logger || console;

  const tick = async () => {
    try {
      const st = gmailSync && typeof gmailSync.getStatus === "function" ? gmailSync.getStatus() : null;
      if (st && st.syncing) {
        log.info && log.info("[EmailAutoSync] skip — a sync is already running");
        return;
      }
      const r = await runSync({});
      if (r && r.error) {
        // "No email account configured" is the normal state for a user who never
        // connected a mailbox — log it at info so the boot log explains itself.
        log.info && log.info("[EmailAutoSync] no sync — " + r.error);
        return;
      }
      const processed = r && typeof r.processed === "number" ? r.processed : 0;
      log.info && log.info("[EmailAutoSync] tick done — processed=" + processed);
    } catch (e) {
      log.warn && log.warn("[EmailAutoSync] tick failed (non-fatal): " + ((e && e.message) || e));
    }
  };

  _started = true;
  _firstTimer = setTimeout(() => {
    tick();
  }, delay);
  _timer = setInterval(() => {
    tick();
  }, interval);
  if (_firstTimer.unref) _firstTimer.unref();
  if (_timer.unref) _timer.unref();

  log.info && log.info("[EmailAutoSync] armed — every " + Math.round(interval / 60000) + " min");
  return { started: true, intervalMs: interval, firstDelayMs: delay };
}

/** Test / shutdown hook — stops timers and lets start() run again. */
function stopEmailAutoSync() {
  if (_firstTimer) clearTimeout(_firstTimer);
  if (_timer) clearInterval(_timer);
  _firstTimer = null;
  _timer = null;
  _started = false;
  return { stopped: true };
}

module.exports = { startEmailAutoSync, stopEmailAutoSync };
