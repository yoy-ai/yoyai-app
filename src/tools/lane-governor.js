"use strict";
/**
 * LaneGovernor — ONE arbitration + audit seam for EVERY browser lane.
 * ─────────────────────────────────────────────────────────────────────────────
 * WHY (Gap G3, PC-Automation audit 2026-11-07):
 *   TabGovernor only ever saw the CDP lane (`cdp-browser.js`) plus the governance
 *   tool surface. The Safari, Firefox, Playwright/agent-session and OS-fallback
 *   lanes reused / opened tabs with ZERO audit and ZERO identity awareness, so:
 *     • nobody could answer Boss's question "邊個 browser、邊個 tab、邊個 login"
 *     • the "agent keeps opening new tabs and doesn't know what it's doing"
 *       symptom had no data trail to root-cause
 *     • a tab already open in one lane was invisible to every other lane
 *
 * WHAT THIS ADDS:
 *   + every lane calls decide() BEFORE touching / creating a tab
 *   + the decision lands in the SAME governor audit log, tagged with lane+reason
 *   + wantAccount is forwarded so IdentityCard L0 matching works on every lane
 *   + listings are synced into the governor registry so leases survive lane hops
 *
 * WHAT IT DELIBERATELY DOES NOT DO:
 *   ✗ it never invents CROSS-APP reuse. A Safari tab cannot be driven by Chrome;
 *     "reusing" it would hijack the user's window. Cross-app = awareness only.
 *
 * DOCTRINE: strictly fail-open. Any exception returns
 *   { governed:false, action:'new' } so a broken governor can NEVER break
 *   browsing (same doctrine as TabGovernor & W40 preflight digest).
 *
 * KILL SWITCH: YOY_DISABLE_LANE_GOVERNOR=1 → decide() always returns
 *   { governed:false, action:'new' } and no audit lines are written.
 */

const fs = require("fs");
const path = require("path");
const os = require("os");

const _LOG = process.env.YOY_TAB_GOVERNOR_LOG || path.join(os.tmpdir(), "yoy-tab-governor.log");

/** @returns {string} yyyy-mm-dd HH:MM:ss */
function _ts() {
  return new Date().toISOString().replace("T", " ").slice(0, 19);
}

/** Best-effort audit line into the shared governor log. `kind` is prefixed
 *  with "lane-" so existing TabGovernor consumers can filter it out. */
function audit(kind, data) {
  try {
    fs.appendFileSync(_LOG, `${_ts()} [lane-${kind}] ${JSON.stringify(data)}\n`);
  } catch (_) {
    /* audit is best-effort — never throw */
  }
}

function _disabled() {
  return process.env.YOY_DISABLE_LANE_GOVERNOR === "1";
}

/** Which app owns this tab id? Lane listings use two id shapes:
 *    "ff:123"          → Firefox Remote Agent target
 *    "safari-w0-t3"    → Safari JXA window 0 tab 3
 *    anything else     → treated as the calling lane's own id
 *  @returns {'firefox'|'safari'|'chromium'|'unknown'} */
function browserOf(tabId, fallback) {
  const id = String(tabId || "");
  if (id.startsWith("ff:")) return "firefox";
  if (id.startsWith("safari-")) return "safari";
  if (/^[0-9A-F]{8,}$/i.test(id)) return "chromium";
  return fallback || "unknown";
}

/** Strip lane prefix so the owning lane gets a usable raw id. */
function rawIdOf(tabId) {
  const id = String(tabId || "");
  if (id.startsWith("ff:")) return id.slice(3);
  return id;
}

/** Normalise any lane's listing into TabGovernor shape [{id,url,title,type}].
 *  Firefox entries arrive without a type; Safari entries are pages. Anything
 *  non-page (background/service worker) is dropped by arbitrate() itself. */
function normalize(tabs) {
  if (!Array.isArray(tabs)) return [];
  return tabs
    .filter((t) => t && t.id)
    .map((t) => ({
      id: String(t.id),
      url: t.url || "about:blank",
      title: t.title || "",
      type: t.type || "page",
      browser: t.browser || browserOf(t.id),
    }));
}

/**
 * decide() — ask the governor what THIS lane should do for a navigation intent.
 *
 * @param {object} p
 * @param {string} p.lane        'applescript' | 'playwright' | 'web_agent' | 'os'
 * @param {string} p.wantUrl     URL the caller wants to end up on
 * @param {Array}  p.tabs        live listing for THIS lane (any shape; normalised)
 * @param {string} [p.session]   caller session id (lease respect)
 * @param {string} [p.wantAccount] account the caller needs logged in
 * @param {string} [p.why]       reason string for the audit trail
 * @param {string} [p.excludeId] never reuse this tab
 * @returns {{governed:boolean, action:'reuse-tab'|'reuse-blank'|'new',
 *            tabId?:string, rawId?:string, browser?:string,
 *            reason:string, lane:string}}
 */
function decide(opts) {
  // Null-safe: a caller may pass null on a degraded path. Governance must NEVER
  // be the reason a browser action breaks, so we normalise before destructuring.
  const o = opts && typeof opts === "object" ? opts : {};
  const { lane, wantUrl, tabs, session, wantAccount, why, excludeId } = o;
  const base = { governed: false, action: "new", reason: "ungoverned", lane: lane || "unknown" };
  if (_disabled()) {
    return { ...base, reason: "kill-switch" };
  }
  try {
    const governor = require("./tab-governor");
    const listing = normalize(tabs);

    // Keep the registry warm so leases (ownership) survive lane hops and the
    // Situation Block sees one coherent tab picture.
    try {
      governor.syncFromListing(listing);
    } catch (syncErr) {
      console.debug("[LaneGovernor] registry sync skipped:", syncErr && syncErr.message);
    }

    const d = governor.arbitrate({
      wantUrl,
      tabs: listing,
      session,
      wantAccount,
      excludeId,
    });

    const out = {
      governed: true,
      action: d.action,
      reason: d.reason,
      lane: lane || "unknown",
      tabId: d.tabId,
      rawId: d.tabId ? rawIdOf(d.tabId) : undefined,
      browser: d.tabId ? browserOf(d.tabId) : undefined,
      reused: !!d.reused,
    };
    audit("decision", {
      lane: out.lane,
      wantUrl,
      why: why || "(no reason given)",
      action: out.action,
      tabId: out.tabId,
      reason: out.reason,
      account: wantAccount || undefined,
    });
    return out;
  } catch (e) {
    // Fail-open: governor broken → lane behaves exactly as it did before.
    audit("error", { lane: lane || "unknown", wantUrl, error: e && e.message });
    return { ...base, reason: `governor-error: ${e && e.message}` };
  }
}

/** Record that a lane DID create a tab (the L3 path) — keeps the audit trail
 *  complete so "點解開咗新 tab" always has an answer. Never throws. */
function auditCreate({ lane, wantUrl, why, decision } = {}) {
  if (_disabled()) return;
  audit("created", {
    lane: lane || "unknown",
    wantUrl,
    why: why || "(no reason given)",
    reason: (decision && decision.reason) || "ungoverned",
  });
}

/** Record that a lane REUSED a tab it found by its own lane logic (fires when
 *  the lane's own same-origin scan won and the governor had no listing). */
function auditReuse({ lane, wantUrl, tabId } = {}) {
  if (_disabled()) return;
  audit("reused", { lane: lane || "unknown", wantUrl, tabId });
}

/**
 * Wrap a Playwright `ctx.newPage()` so EVERY page creation in a lane is tagged
 * + audited — even when there is no tab to arbitrate (headless singleton,
 * brand-new isolated browser, first context in a fresh profile). Without this
 * the audit trail carries anonymous pages and "邊個 lane 開咗呢個 window"
 * becomes unanswerable. Never throws; kill switch honoured via auditCreate.
 */
async function createTracked(ctx, { lane, wantUrl, why } = {}) {
  const page = await ctx.newPage();
  try {
    auditCreate({
      lane: lane || "unknown",
      wantUrl: wantUrl || null,
      why: why || "newPage",
      decision: { action: "create-tab", governed: false, reason: "no-tab-to-arbitrate" },
    });
  } catch (_) {
    /* audit is best-effort — never throw */
  }
  return page;
}

module.exports = {
  decide,
  createTracked,
  auditCreate,
  auditReuse,
  audit,
  normalize,
  browserOf,
  rawIdOf,
  _disabled,
};
