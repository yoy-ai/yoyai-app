"use strict";
/**
 * oauth-popup-steward.js — OPERATION FULL-CONTROL G16 (Boss approved 2026-11-11 17:51 "all approve")
 *
 * Gap (gap matrix PARK item "OAuth popup window handling"):
 *   popup-dispatcher classify() marks kind=oauth as hitl — but NOBODY executes
 *   the hitl contract. Automation keeps polling the original tab for a login that
 *   can only ever happen inside the popup, so flows silently stall.
 *
 * Steward = the HITL handler for OAuth/credential popups. Contract:
 *   1. ADOPT — record the popup + its parent tab (where the flow started).
 *   2. NOTIFY — loud log that the flow is paused waiting for HUMAN login.
 *   3. WATCH — pollAdoptions() explicit sweeps (event-driven hooks later —
 *      guardian targetInfoUpdated/targetDestroyed wiring lands with the
 *      dispatcher integration PR).
 *   4. RESUME — on completion: re-pin the parent tab (cdpState _activeTargetId)
 *      and announce the flow may resume. On timeout: release + announce stall.
 *
 * HITL invariants (never violated, locked by tests):
 *   - NEVER type/click/auto-fill inside the credential window.
 *   - NEVER auto-close the credential window.
 *   - NEVER read or log credential content (URL host/path only, truncated).
 *   - Every operation non-blocking: failures are logged, never thrown (L5).
 */

const cdpState = require("./cdp-state");
const logger = require("../runtime/logger.js");

const VERSION = "g16-phi1";

// ── Credential-surface detection ─────────────────────────────────────────────
// Dedicated auth hosts (host-only match, subdomains included).
const CRED_HOST_RES = [
  /(^|\.)accounts\.google\.com$/i,
  /(^|\.)accounts\.youtube\.com$/i,
  /(^|\.)login\.microsoftonline\.com$/i,
  /(^|\.)login\.live\.com$/i,
  /(^|\.)login\.apple\.com$/i,
  /(^|\.)appleid\.apple\.com$/i,
  /(^|\.)signin\.aws\.amazon\.com$/i,
  /(^|\.)okta\.com$/i,
  /(^|\.)auth0\.com$/i,
  /(^|\.)onelogin\.com$/i,
];
// Path-based detection — auth ENTRY paths only (only ever applied to POPUPS;
// a /login path on the pinned main tab is normal navigation, never adopted).
const CRED_PATH_RE = /\/(login|signin|sign-in|signon|sso|oauth|authorize|authenticate)(\/|$|\?)/i;
// Callback/continuation segments EXCLUDED: a popup navigating to
// /oauth/callback means the login FINISHED — that must classify as complete,
// not still-waiting (locked by S1/P1).
const CRED_CALLBACK_RE = /\/(callback|cb|token|code|redirect|redirect_uri|continue)(\/|$|\?)/i;
const BLANK_URL_RE = /^(about:blank|)$/i;

/** isCredentialUrl(url) → true when the URL is an auth ENTRY surface. */
function isCredentialUrl(url) {
  let u;
  try {
    u = new URL(String(url || ""));
  } catch (_) {
    return false;
  }
  if (!/^https?:$/.test(u.protocol)) return false;
  if (CRED_CALLBACK_RE.test(u.pathname)) return false; // callback = login DONE
  if (CRED_HOST_RES.some((re) => re.test(u.hostname))) return true;
  return CRED_PATH_RE.test(u.pathname);
}

/**
 * classifyOAuthState(targetInfo) → "blank" | "waiting" | "complete"
 *   blank   — popup still on about:blank (provider JS about to navigate)
 *   waiting — popup sitting on an auth ENTRY surface (user hasn't finished)
 *   complete— popup navigated OFF the entry surface (callback landed)
 */
function classifyOAuthState(ti = {}) {
  const url = String(ti.url || "");
  if (BLANK_URL_RE.test(url)) return "blank";
  return isCredentialUrl(url) ? "waiting" : "complete";
}

// ── Adoption registry (module-level, resetForTest for isolation) ─────────────
let _adoptions = new Map();

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000; // human login can be slow — 10 min

/**
 * adopt(targetInfo, opts) → adoption record | existing record (idempotent)
 * opts: { parentTargetId?, onNotify?(event), timeoutMs?, now? }
 * Non-credential URLs are REJECTED (guard against misuse — locked by test).
 */
function adopt(ti = {}, opts = {}) {
  const targetId = String(ti.targetId || "");
  if (!targetId) return null;
  const existing = _adoptions.get(targetId);
  if (existing) return existing;
  const url = String(ti.url || "");
  if (!isCredentialUrl(url)) {
    logger?.warn?.(`[oauth-steward] adopt rejected (not a credential surface): ${url.slice(0, 100)}`);
    return null;
  }
  const record = {
    targetId,
    url,
    title: String(ti.title || "").slice(0, 80),
    parentTargetId: opts.parentTargetId ? String(opts.parentTargetId) : null,
    adoptedAt: Number(opts.now || Date.now()),
    timeoutMs: Number(opts.timeoutMs || DEFAULT_TIMEOUT_MS),
    state: "watching",
    completedAt: null,
    completedVia: null,
    repinned: false,
    onNotify: typeof opts.onNotify === "function" ? opts.onNotify : null,
  };
  _adoptions.set(targetId, record);
  const ev = {
    type: "adopted",
    targetId,
    host: safeHost(url),
    parentTargetId: record.parentTargetId,
  };
  logger?.warn?.(
    `[oauth-steward] ADOPTED credential popup #${targetId} (${ev.host}) — HITL: waiting for human login. Flow paused on parent tab; will resume on completion.`,
  );
  record.onNotify?.(ev);
  return record;
}

function safeHost(url) {
  try {
    return new URL(url).host;
  } catch (_) {
    return String(url).slice(0, 60);
  }
}

function getAdoption(targetId) {
  return _adoptions.get(String(targetId || "")) || null;
}

function listAdoptions() {
  return Array.from(_adoptions.values());
}

/** release(targetId, reason) — drop adoption WITHOUT re-pin (state unknown). */
function release(targetId, reason = "released") {
  const id = String(targetId || "");
  const rec = _adoptions.get(id);
  if (!rec) return false;
  _adoptions.delete(id);
  rec.state = "released";
  logger?.warn?.(`[oauth-steward] released #${id} (${reason})`);
  return true;
}

/**
 * pollAdoptions(browserSession) → { checked, completed: [ids], released: [ids] }
 * For every watching adoption: locate its target.
 *   - target gone            → complete via window_closed (user finished + closed)
 *   - classify = complete    → complete via navigated_off_credential → RE-PIN parent
 *   - classify = waiting/blank and past timeout → expired → release + announce
 * All failures isolated per-adoption; the sweep itself never throws (L5).
 */
async function pollAdoptions(browserSession) {
  const out = { checked: 0, completed: [], released: [] };
  if (!browserSession?.Target || _adoptions.size === 0) return out;
  let infos;
  try {
    ({ targetInfos: infos } = await browserSession.Target.getTargets());
  } catch (e) {
    logger?.warn?.(`[oauth-steward] getTargets failed (non-fatal): ${e?.message || e}`);
    return out;
  }
  const byId = new Map((infos || []).map((t) => [t.targetId, t]));
  for (const rec of Array.from(_adoptions.values())) {
    out.checked++;
    try {
      const ti = byId.get(rec.targetId);
      if (!ti) {
        complete(rec, "window_closed", rec.adoptedAt);
        out.completed.push(rec.targetId);
        continue;
      }
      const st = classifyOAuthState(ti);
      if (st === "complete") {
        complete(rec, "navigated_off_credential", rec.adoptedAt);
        out.completed.push(rec.targetId);
        continue;
      }
      if (Date.now() - rec.adoptedAt > rec.timeoutMs) {
        release(rec.targetId, `expired after ${Math.round(rec.timeoutMs / 1000)}s — human login never completed`);
        rec.onNotify?.({ type: "expired", targetId: rec.targetId, host: safeHost(rec.url) });
        logger?.warn?.(
          `[oauth-steward] TIMEOUT #${rec.targetId} (${safeHost(rec.url)}) — credential popup still open after ${Math.round(rec.timeoutMs / 60000)} min. Human action required; flow stays paused. Window left open.`,
        );
        out.released.push(rec.targetId);
      }
    } catch (e) {
      logger?.warn?.(`[oauth-steward] poll for #${rec.targetId} failed (isolated): ${e?.message || e}`);
    }
  }
  return out;
}

/** complete(rec, via, at) — mark complete, re-pin parent (guarded), announce. */
function complete(rec, via, at) {
  rec.state = "complete";
  rec.completedAt = Number(at || Date.now());
  rec.completedVia = via;
  _adoptions.delete(rec.targetId);
  // Re-pin guard: only when we know the parent AND the pin is not already there.
  if (rec.parentTargetId && cdpState.get("_activeTargetId") !== rec.parentTargetId) {
    cdpState.set("_activeTargetId", rec.parentTargetId);
    rec.repinned = true;
  }
  logger?.warn?.(
    `[oauth-steward] COMPLETE #${rec.targetId} (via ${via}, ${safeHost(rec.url)}) — resumed on parent tab${rec.parentTargetId ? ` #${rec.parentTargetId}` : ""}. Automation flow may continue.`,
  );
  rec.onNotify?.({
    type: "complete",
    targetId: rec.targetId,
    via,
    parentTargetId: rec.parentTargetId,
    repinned: rec.repinned,
  });
}

/** resetForTest() — clear registry (test isolation; never call in production). */
function resetForTest() {
  _adoptions = new Map();
}

module.exports = {
  VERSION,
  isCredentialUrl,
  classifyOAuthState,
  adopt,
  getAdoption,
  listAdoptions,
  release,
  pollAdoptions,
  resetForTest,
  DEFAULT_TIMEOUT_MS,
};
