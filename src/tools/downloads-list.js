/**
 * downloads-list.js — [BU-gap U2 2026-11-29] additive download ledger + enumeration.
 *
 * Root cause of the gap: browser-use exposes downloads() so the model can CHECK
 * what already downloaded instead of re-clicking download buttons. YOY's
 * download-guard.js only intercepts/cancels (P3 policy) and is dormant in the
 * agent lane; the agent has zero sight of download state.
 *
 * DESIGN CONTRACT (Boss directive: only-improvement, zero weakening):
 *  - OBSERVATION ONLY. This module never invokes any download-behavior
 *    setter, never aborts or cancels anything, never touches download-guard.js.
 *    Download handling policy stays exactly as it is today.
 *  - armBrowserDownloadLedger(page) attaches a Playwright 'download' listener
 *    and appends to a per-process ring buffer (cap 50, newest last). Any fault
 *    in the listener is swallowed with a sentinel (observation must never
 *    break a session) and counted in __downloadsLedgerStats.
 *  - listAgentDownloads() returns { ok, count, downloads[], guidance } —
 *    guidance steers the agent to CHECK before re-clicking (BU lesson).
 *  - Optional Browser-domain CDP ledger for the cdp-* lane is OUT OF SCOPE here
 *    (would require Browser.enable — a behavior-relevant domain enable; not
 *    additive-safe by this unit's rules). The Playwright agent lane covers the
 *    web_agent_* surface.
 */
"use strict";

const _LEDGER_MAX = 50;
const _ledger = []; // { ts, url, suggestedFilename, finderId? }
const _stats = { armFailures: 0, eventFailures: 0, armedPages: new WeakSet() };

function _record(entry) {
  try {
    _ledger.push({ ts: new Date().toISOString(), ...entry });
    if (_ledger.length > _LEDGER_MAX) _ledger.splice(0, _ledger.length - _LEDGER_MAX);
  } catch (e) {
    /* non-fatal: ledger append failure must never break the download flow */
    _stats.eventFailures += 1;
  }
}

/**
 * Arm the observation ledger on a Playwright Page. Idempotent per page.
 * @param {import('playwright').Page} page
 * @returns {boolean} true when the listener was attached
 */
function armBrowserDownloadLedger(page) {
  try {
    if (!page || typeof page.on !== "function") return false;
    if (_stats.armedPages.has(page)) return false;
    _stats.armedPages.add(page);
    page.on("download", (download) => {
      try {
        _record({
          url: download?.url?.() || "",
          suggestedFilename: download?.suggestedFilename?.() || "",
        });
      } catch (e) {
        /* non-fatal: per-event extraction failure; ledger stays partial */
        _stats.eventFailures += 1;
      }
    });
    return true;
  } catch (e) {
    /* non-fatal: arming failure degrades to "ledger unavailable", sessions unaffected */
    _stats.armFailures += 1;
    return false;
  }
}

/**
 * Enumerate observed downloads for the agent. PURE READ.
 * @returns {{ok:boolean, count:number, downloads:Array, guidance?:string}}
 */
function listAgentDownloads() {
  const downloads = _ledger.slice();
  return {
    ok: true,
    count: downloads.length,
    downloads,
    guidance:
      downloads.length > 0
        ? "CHECK this list before clicking any download button again — the file may already be downloaded. Verify on disk (ls) for path + size; do not re-trigger downloads."
        : "No downloads observed this session. If the task needs a file, trigger the download once, then re-call web_agent_downloads to confirm.",
  };
}

function __downloadsLedgerResetForTests() {
  _ledger.length = 0;
  _stats.armFailures = 0;
  _stats.eventFailures = 0;
  _stats.armedPages = new WeakSet();
}

function __downloadsLedgerStats() {
  return { armedPagesTracked: undefined, armFailures: _stats.armFailures, eventFailures: _stats.eventFailures, ledgerSize: _ledger.length };
}

module.exports = { armBrowserDownloadLedger, listAgentDownloads, __downloadsLedgerResetForTests, __downloadsLedgerStats };
