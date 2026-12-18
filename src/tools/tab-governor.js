"use strict";
/**
 * TabGovernor — centralized tab-creation arbitration & registry
 * ─────────────────────────────────────────────────────────────────────────────
 * WHY (Boss pain, 2026-10-22): "明明開咗個 tab 做緊嘢，agent 無啦啦開新 tab"
 * W1-NAV-TABREUSE (cdp-nav) already arbitrates the navigate() path, but tabs
 * are STILL spawned unarbitrated from other funnels:
 *   - cdp-browser.newTab()      (cdp.New direct)
 *   - agent habit of "open fresh tab" via any tool surface
 *   - zero reuse of blank/newtab placeholder targets (browser-use PR#29 pattern)
 *
 * DESIGN (SOTA-informed — see shared-knowledge/research/pc-automation-2026-10):
 *   1. THREE-LEVEL ARBITRATION before any creation:
 *        L1  same-origin live tab  → reuse (focus + navigate if path differs)
 *        L2  a blank placeholder   → reuse (about:blank / chrome://newtab*)
 *        L3  create new            → ONLY with a logged reason
 *   2. STABLE TAB REGISTRY — id, url, owner session, createdAt; survives
 *      listTabs refreshes (keyed by CDP targetId which is stable per tab).
 *   3. LEASE (ownership) — a tab can be leased to a session; other sessions
 *      get tab_gone/foreign errors instead of silently hijacking (ThinkRun
 *      ownership pattern). Release on task end.
 *   4. AUDIT — every creation appends one line to the governor log; Boss can
 *      ask "點解開咗新 tab" and we answer from data.
 *
 * Integration is strictly fail-open: governor errors NEVER block browser
 * actions (a broken governor must not break browsing) — same doctrine as
 * W40 preflight digest.
 */
const path = require("path");
const fs = require("fs");
const os = require("os");

const _LOG =
  process.env.YOY_TAB_GOVERNOR_LOG ||
  path.join(os.tmpdir(), "yoy-tab-governor.log");

/** @returns {string} yyyy-mm-dd HH:MM:ss */
function _ts() {
  return new Date().toISOString().replace("T", " ").slice(0, 19);
}

function _audit(kind, data) {
  try {
    fs.appendFileSync(_LOG, `${_ts()} [${kind}] ${JSON.stringify(data)}\n`);
  } catch (_) {
    /* audit is best-effort */
  }
}

// ── Registry ────────────────────────────────────────────────────────────────
const _registry = new Map(); // targetId -> { url, owner, createdAt, lastSeen }

const _BLANK_RE = /^(about:blank|chrome:\/\/newtab\/?|chrome:\/\/new-tab-page\/?|)$/i;
const _INTERNAL_RE = /^(chrome|edge|about|devtools|view-source):/i;

function _originOf(raw) {
  try {
    return new URL(raw).origin;
  } catch (_) {
    return null;
  }
}

/** Refresh registry from a live listing (cdp List / listTabs output).
 *  Keeps existing entries (leases survive), updates URLs, prunes dead ids. */
function syncFromListing(tabs) {
  if (!Array.isArray(tabs)) return { ok: false, error: "tabs must be an array" };
  const live = new Set();
  for (const t of tabs) {
    if (!t || !t.id) continue;
    live.add(t.id);
    const prev = _registry.get(t.id) || { owner: null, createdAt: Date.now() };
    _registry.set(t.id, {
      id: t.id,
      url: t.url || prev.url || "about:blank",
      title: t.title || "",
      owner: prev.owner,
      createdAt: prev.createdAt,
      lastSeen: Date.now(),
    });
  }
  for (const id of _registry.keys()) {
    if (!live.has(id)) _registry.delete(id); // closed elsewhere → gone
  }
  return { ok: true, tracked: _registry.size };
}

// ── Lease (ownership) ───────────────────────────────────────────────────────
/** Lease a tab to a session. Returns {ok} or {ok:false, code:'foreign'} */
function lease(tabId, session) {
  const e = _registry.get(tabId);
  if (!e) return { ok: false, code: "unknown_tab" };
  if (e.owner && e.owner !== session) return { ok: false, code: "foreign", owner: e.owner };
  e.owner = session;
  _audit("lease", { tabId, session });
  return { ok: true };
}

function release(tabId, session) {
  const e = _registry.get(tabId);
  if (e && (!session || e.owner === session)) {
    e.owner = null;
    _audit("release", { tabId, session: session || e.owner });
  }
  return { ok: true };
}

// ── THE ARBITRATION ─────────────────────────────────────────────────────────
/**
 * Decide how to satisfy a navigation/create intent WITHOUT opening a new tab
 * unless truly needed.
 *
 * @param {object} p
 * @param {string} p.wantUrl        the URL the caller wants to end up on
 * @param {Array}  p.tabs           live listing [{id,url,title,type:'page'}]
 * @param {string} [p.session]      caller session id (for lease respect)
 * @param {string} [p.excludeId]    never reuse this id (e.g. current tab when caller explicitly wants ANOTHER)
 * @returns {{action:'reuse-tab'|'reuse-blank'|'new', tabId?:string, reason:string, reused?:boolean}}
 */
/** Candidate page tabs, minus excluded id — single owner of both filters. */
function _poolOf(tabs, excludeId) {
  if (!Array.isArray(tabs)) return [];
  const pages = tabs.filter((t) => t && t.id && (!t.type || t.type === "page"));
  return excludeId ? pages.filter((t) => t.id !== excludeId) : pages;
}

/** True when tabId is leased to another session — hands-off guard (L1+L2 owner). */
function _leasedToOther(tabId, session) {
  const e = _registry.get(tabId);
  return Boolean(e && session && e.owner && e.owner !== session);
}

/** L0 identity-card pick → hit or null (fail-open by design). */
function _pickByIdentity(pool, wantUrl, wantAccount) {
  try {
    const { pickTabWithIdentity } = require("./identity-card");
    const hit = pickTabWithIdentity(pool, wantUrl, wantAccount);
    return hit && hit.why.startsWith("identity:") ? hit : null;
  } catch (e) {
    console.debug("[TabGovernor] identity pick unavailable — L1 path:", e.message);
    return null;
  }
}

/** L1 same-origin scan → {hit, exact} or null (exact path beats same origin). */
function _findSameOrigin(pool, wantUrl, want, session) {
  let exact = null, sameSite = null, wantPath = null;
  try { wantPath = new URL(wantUrl).pathname; } catch (e) {
    console.debug("[TabGovernor] wantUrl unparseable — origin-only matching:", wantUrl);
  }
  for (const t of pool) {
    const o = _originOf(t.url || "");
    if (!o || o !== want || _leasedToOther(t.id, session)) continue; // foreign lease — hands off
    if (wantPath) {
      try { if (new URL(t.url).pathname === wantPath) exact = exact || t; } catch (e) {
        console.debug("[TabGovernor] tab url unparseable, origin-match only:", t.url);
      }
    }
    sameSite = sameSite || t;
  }
  const hit = exact || sameSite;
  return hit ? { hit, exact: !!exact } : null;
}

/** L2 blank-placeholder pick → {id, url} or null. */
function _findBlank(pool, session) {
  for (const t of pool) {
    const url = t.url || "";
    if (_BLANK_RE.test(url) && !_leasedToOther(t.id, session)) return { id: t.id, url };
  }
  return null;
}

function arbitrate({ wantUrl, tabs, session, excludeId, wantAccount } = {}) {
  const pool = _poolOf(tabs, excludeId);
  // L0 — IDENTITY MATCH [IdentityCard W2 2026-10-23]: prefer the tab whose origin
  // carries the wanted account's login card; fail-open degrades to L1.
  if (wantAccount) {
    const hit = _pickByIdentity(pool, wantUrl, wantAccount);
    if (hit) return { action: "reuse-tab", tabId: hit.tabId, exact: false, reason: `L0-identity ${hit.why} (${hit.card && hit.card.account || "?"})`, reused: true };
  }
  // L1 — same-origin live tab (exact path beats same origin).
  const want = _originOf(wantUrl || "");
  if (want) {
    const found = _findSameOrigin(pool, wantUrl, want, session);
    if (found) return { action: "reuse-tab", tabId: found.hit.id, exact: found.exact, reason: `${found.exact ? "L1-exact" : "L1-origin"}: ${found.hit.url}`, reused: true };
  }
  // L2 — blank placeholder (never open a 2nd tab to get a blank page).
  const blank = _findBlank(pool, session);
  if (blank) return { action: "reuse-blank", tabId: blank.id, reason: `L2-blank: ${blank.url}`, reused: true };
  // L3 — create new (caller MUST log why via this reason).
  return { action: "new", reason: "L3-no-reusable-tab", reused: false };
}

// ── Creation funnel wrapper ─────────────────────────────────────────────────
/**
 * Wrap ANY tab-creation function with arbitration. Usage:
 *   const created = await governor.guardNewTab(
 *     { wantUrl, session, why: "user asked for separate tab" },
 *     () => cdp.New({ url, port }),
 *   );
 * If a reusable tab exists the factory is NOT called and the reuse decision
 * is returned instead ({action:'reuse-tab', tabId}).
 */
// ── snapshot provider seam (G1 2026-10-24) ─────────────────────────────────
// browser-tab-watcher registers its lastSnapshot reader here on first tick.
// Injected rather than required so tab-governor has NO edge to the watcher.
let _snapshotProvider = null;
function setSnapshotProvider(fn) {
  _snapshotProvider = typeof fn === "function" ? fn : null;
}

async function guardNewTab({ wantUrl, session, why, tabs }, factory) {
  let listing = tabs;
  if (!Array.isArray(listing)) {
    // caller didn't pass a listing — use the snapshot provider registered by
    // browser-tab-watcher at first tick. [G1 circular-dep fix 2026-10-24] We do
    // NOT require the watcher here: that edge plus watcher->governor formed a
    // require cycle (madge). Registration keeps behaviour, drops the cycle.
    try {
      listing = (typeof _snapshotProvider === "function" && _snapshotProvider()) || [];
    } catch (e) {
      console.debug("[TabGovernor] watcher cache unavailable — empty listing:", e && e.message);
      listing = [];
    }
  }
  const decision = arbitrate({ wantUrl, tabs: listing, session });
  if (decision.action !== "new") {
    _audit("creation-blocked", { wantUrl, why, ...decision });
    return { ok: true, ...decision };
  }
  if (typeof factory !== "function") {
    // audit-only mode: caller performs its own creation (e.g. cdp.New inline)
    _audit("created-approved", { wantUrl, why: why || "(no reason given)" });
    return { ok: true, action: "new", reason: decision.reason };
  }
  const t0 = Date.now();
  const made = await factory();
  _audit("created", {
    wantUrl,
    why: why || "(no reason given)",
    ms: Date.now() - t0,
    made: made && made.targetId ? made.targetId : undefined,
  });
  return { ok: true, action: "new", reason: decision.reason, made };
}

function stats() {
  return {
    tracked: _registry.size,
    leased: [..._registry.values()].filter((e) => e.owner).length,
    log: _LOG,
  };
}

module.exports = {
  setSnapshotProvider,
  arbitrate,
  guardNewTab,
  syncFromListing,
  lease,
  release,
  stats,
  _BLANK_RE,

  _originOf,
};
