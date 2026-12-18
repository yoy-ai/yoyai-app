/**
 * download-guard.js — P3 download interception (U3 φ5)
 * ─────────────────────────────────────────────────────────────────────
 * CDP-level download gate, mirror-discipline of mac-modal-guard/win-modal-guard.
 * Never throws. Flow, wired by the popup-dispatcher sweep:
 *   armDownloadGuard → classifyDownload → cancelDownload (deny) | hand back (allow)
 *
 * Extension list is the Boss-approved superset (2026-11-12 12:42): core 5
 * (exe/dmg/sh/bat/msi) + cmd/js/vbs/scr/pkg. It has exactly one owner — a second
 * copy of this table is drift, not a feature.
 */

const DANGEROUS_EXT_RE = /\.(exe|dmg|sh|bat|msi|cmd|js|vbs|scr|pkg)$/i;
const WILL_BEGIN = "Browser.downloadWillBegin";
const LOG_CAP = 8;
const LOG_LINE_MAX = 80;

/**
 * Bounded log: the single sink for swallowed CDP errors (was three empty catches).
 *
 * [DEBT 2026-11-16 row 319] This owner used to be an in-memory array ONLY, so
 * every guarded download failure was invisible in production unless a caller
 * happened to dump swallowedErrors(). That made the "owner" a second swallow:
 * three catch sites routed here and none of them ever reached a human. It now
 * emits one bounded line (1 line, LOG_LINE_MAX chars) UNCONDITIONALLY — a
 * debug-gated sink is not a log, it is a swallow with extra steps — and the ring
 * buffer stays for swallowedErrors() callers.
 *
 * Deliberately NOT wrapped in try/catch: the console sink is optional-called so a
 * torn-down console cannot throw, and wrapping the write would put the only trace
 * of these failures inside a TryStatement, i.e. recreate the silent catch this
 * owner exists to remove (same reasoning as src/runtime/once-log.js). The error
 * is interpolated straight from the params so the trace always carries it.
 */
const swallowed = [];
function noteSwallowed(where, err) {
  if (swallowed.length >= LOG_CAP) swallowed.shift();
  swallowed.push(`${where}: ${(err && err.message) || err}`);
  console.warn?.(`[download-guard] ${where}: ${(err && err.message) || err}`.slice(0, LOG_LINE_MAX));
}

/** @returns {string[]} recent swallowed errors, oldest first, capped at LOG_CAP */
function swallowedErrors() {
  return swallowed.slice();
}

/** @returns {{method:string, params:{behavior:string}}} */
function buildSetDownloadBehaviorCmd(behavior) {
  return {
    method: "Browser.setDownloadBehavior",
    params: { behavior: String(behavior || "defaultAndTell") },
  };
}

/** @returns {{guid:string,url:string,filename:string,ext:string,dangerous:boolean,evidence:{kind:string,ext:string}}} */
function parseDownloadWillBegin(params) {
  const p = params && typeof params === "object" ? params : {};
  const filename = String(p.suggestedFilename || p.filename || "");
  const dot = filename.lastIndexOf(".");
  const ext = dot >= 0 ? filename.slice(dot) : "";
  return {
    guid: String(p.guid || ""),
    url: String(p.url || ""),
    filename,
    ext,
    dangerous: DANGEROUS_EXT_RE.test(filename),
    evidence: { kind: "download", ext },
  };
}

/** @returns {import('./popup-dispatcher.js').Classification} */
function classifyDownload(d) {
  if (!d || typeof d !== "object") {
    return { verdict: "undecided", reason: "no download evidence — snapshot + report" };
  }
  if (d.dangerous) {
    return { verdict: "deny", reason: `dangerous extension ${d.filename} — deny + report (D3-APPROVED list)` };
  }
  return { verdict: "actionable", reason: "safe download — continue" };
}

/** Cancel an in-flight download via CDP. Never throws. @returns {Promise<boolean>} */
async function cancelDownload(session, guid) {
  if (!session || typeof session.send !== "function" || !guid) return false;
  try {
    await session.send("Browser.cancelDownload", { guid });
    return true;
  } catch (err) {
    noteSwallowed("cancelDownload", err);
    return false;
  }
}

/**
 * Arm the guard on a CDP session. Never throws; null when there is no subscribe surface.
 * @param {object} session CDP-like client exposing on()/off()
 * @returns {{evidence: object|null, disarm: () => void}|null}
 */
function armDownloadGuard(session) {
  if (!session || typeof session.on !== "function") return null;
  const ev = { evidence: null, disarm: () => {} };
  const handler = (params) => {
    ev.evidence = parseDownloadWillBegin(params);
  };
  try {
    session.on(WILL_BEGIN, handler);
  } catch (err) {
    noteSwallowed("armDownloadGuard", err);
    return null;
  }
  ev.disarm = () => {
    if (typeof session.off !== "function") return;
    try {
      session.off(WILL_BEGIN, handler);
    } catch (err) {
      noteSwallowed("disarm", err);
    }
  };
  return ev;
}

module.exports = {
  DANGEROUS_EXT_RE,
  swallowedErrors,
  buildSetDownloadBehaviorCmd,
  parseDownloadWillBegin,
  classifyDownload,
  cancelDownload,
  armDownloadGuard,
};
