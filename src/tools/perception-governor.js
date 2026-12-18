"use strict";
/**
 * perception-governor.js — ONE shared answer to "what is on screen right now?"
 *
 * Why this exists
 * ---------------
 * Browser and desktop automation each perceived the screen independently. A task
 * that touches both surfaces ("fill this web form, then click Export in the app")
 * re-derived the same knowledge twice, and every action invalidated everything —
 * so each step paid a fresh capture. There was also no single place that could
 * answer "how often did we screenshot this task?", so the screenshot habit could
 * never be measured, let alone fixed.
 *
 * This module is the perception counterpart of lane-governor: one registry, one
 * source ladder, one audit trail.
 *
 * Source ladder (cheapest accurate answer first — STOP at the first that answers):
 *   1. dom        web_get_text / web_get_html   ~100-300 ms · 0 image tokens · exact text
 *   2. a11y       a11y_snapshot / a11y_find     ~50-150 ms  · 0 image tokens · role+name+ref
 *   3. vision     perceive()                   ~1.5-3 s    · image tokens   · approximate geometry
 *   4. screenshot take_screenshot               capture cost · ONLY canvas/WebGL/visual proof
 *
 * API
 * ---
 *   decide({ surface, hasDom, hasA11y, needPixels, needText }) → { source, why, ladder }
 *   read(surface, { ttlMs })            → cached entry | null   (shared across lanes)
 *   record(entry)                       → { stored, reason }
 *   invalidate(reason)                  → number of entries dropped
 *   stats()                             → per-source counters + screenshot share
 *   reset()                             → test seam
 *
 * Design notes
 * ------------
 * - Module-level singleton: browser and desktop tools run in the same process and
 *   must see the same state. A per-call governor would defeat the purpose.
 * - TTL defaults to 3000 ms (matches perception-router's cache window).
 * - `invalidate()` is called after EVERY action; a stale tree is worse than none.
 * - Audit is append-only ndjson in tmp, capped by size, and never throws — a
 *   telemetry failure must never break the action it is measuring.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const DEFAULT_TTL_MS = 3000;
const MAX_AUDIT_BYTES = 2 * 1024 * 1024;
const AUDIT_PATH = process.env.YOY_PERCEPTION_GOVERNOR_LOG || path.join(os.tmpdir(), "yoy-perception-governor.ndjson");

/** Ordered cheapest-first. The index IS the preference rank. */
const LADDER = ["dom", "a11y", "vision", "screenshot"];

/** @type {Map<string, object>} key: `${surface}:${key||'*'}` */
let _entries = new Map();

/** @type {{dom:number,a11y:number,vision:number,screenshot:number,misses:number,invalidations:number}} */
let _counters = { dom: 0, a11y: 0, vision: 0, screenshot: 0, misses: 0, invalidations: 0 };

function _pgDisabled() {
  const v = String(process.env.YOY_PERCEPTION_GOVERNOR || "").toLowerCase();
  return v === "0" || v === "off" || v === "false";
}

function _nowIso() {
  return new Date().toISOString();
}

// ── [W1110-A128 2026-11-10] audit-write failure trail ────────────────────
// _appendAudit() is contractually non-fatal, and it must stay that way. The price of
// that contract used to be total silence: if the trail could never be written
// (EROFS / ENOSPC / EACCES on tmp / EMFILE), EVERY perception decision lost its
// audit row with zero signal. Worse, stats() kept reporting its decision
// counters, so the governor looked healthy while `auditPath` stayed empty —
// "why is the perception report always blank?" had no answer anywhere.
// One line per (site, code) pair, hard-capped per process; the reporter can
// never throw (telemetry is never at the mercy of telemetry). Codes only —
// err.message is never logged (it embeds absolute paths / user names).
const _AUDIT_TRAIL_CAP = 6;
let _auditTrailSeen = Object.create(null);
let _auditTrailEmitted = 0;
let _auditFailures = 0;

function _auditErrCode(err) {
  try {
    const raw =
      (err && (err.code || err.name)) ||
      (err && err.constructor && err.constructor.name) ||
      "unknown";
    return String(raw).slice(0, 40);
  } catch (_) {
    return "unknown";
  }
}

function _auditTrail(site, err) {
  try {
    const code = _auditErrCode(err);
    const key = site + ":" + code;
    if (_auditTrailSeen[key]) return null;
    _auditTrailSeen[key] = true; // seen even when the cap blocks the line
    if (_auditTrailEmitted >= _AUDIT_TRAIL_CAP) return null;
    _auditTrailEmitted += 1;
    console.warn(
      "[perception-audit] " + site + " failed (" + code + ") — decisions still served, audit trail incomplete"
    );
    return key;
  } catch (_) {
    return null;
  }
}

/**
 * Append one audit row. Never throws, never blocks the caller.
 * @param {string} kind
 * @param {object} data
 */
function _appendAudit(kind, data) {
  if (_pgDisabled()) return;
  try {
    const line = JSON.stringify({ ts: _nowIso(), kind, ...data }) + "\n";
    try {
      const st = fs.statSync(AUDIT_PATH);
      if (st.size > MAX_AUDIT_BYTES) fs.renameSync(AUDIT_PATH, `${AUDIT_PATH}.1`);
    } catch (_statErr) {
      // ENOENT is the expected first-write case — appending creates the file.
      // Anything else means rotation is broken: the file keeps growing past
      // MAX_AUDIT_BYTES forever and nothing ever says so.
      if (_auditErrCode(_statErr) !== "ENOENT") {
        _auditFailures += 1; // surfaced by stats().auditFailures
        _auditTrail("rotate", _statErr);
      }
    }
    fs.appendFileSync(AUDIT_PATH, line);
  } catch (_appendErr) {
    // Telemetry is never allowed to break perception — but a dead trail must
    // not be invisible either. Decisions are already served; this only reports.
    _auditFailures += 1; // surfaced by stats().auditFailures
    _auditTrail("append", _appendErr);
  }
}

function _normalizeSurface(surface) {
  const s = String(surface || "").toLowerCase();
  if (s === "browser" || s === "web" || s === "page") return "browser";
  if (s === "desktop" || s === "native" || s === "app" || s === "screen") return "desktop";
  return "unknown";
}

/**
 * Pick the cheapest source that can actually answer this request.
 *
 * The rule that fixes the screenshot habit: `needPixels` is the ONLY argument that
 * can justify "screenshot", and it must be a genuine pixel need (canvas/WebGL,
 * visual proof, layout verification) — not "I want to see what's there".
 *
 * @param {object} opts
 * @param {string} opts.surface           'browser' | 'desktop'
 * @param {boolean} [opts.hasDom]         this surface exposes readable DOM/text
 * @param {boolean} [opts.hasA11y]        an accessibility tree is available
 * @param {boolean} [opts.needPixels]     the answer genuinely requires image bytes
 * @param {boolean} [opts.needText]       the answer is text/labels/values (default true)
 * @param {boolean} [opts.needGeometry]   the answer needs positions (a11y supplies them)
 * @returns {{source:string, why:string, ladder:string[]}}
 */
function decide(opts = {}) {
  const surface = _normalizeSurface(opts.surface);
  const hasDom = !!opts.hasDom;
  const hasA11y = !!opts.hasA11y;
  const needPixels = !!opts.needPixels;
  const needText = opts.needText !== false;
  const needGeometry = !!opts.needGeometry;

  // A surface with no DOM and no a11y can only be answered by pixels.
  const pixelOnly = !hasDom && !hasA11y;

  if (needPixels) {
    // Geometry can often come from a11y bounds, but a true pixel need (canvas
    // content, visual regression, colour) cannot — screenshot is correct here.
    return {
      source: "screenshot",
      why: "caller declared a genuine pixel need (canvas/visual proof) — screenshot is the only source that carries image bytes",
      ladder: LADDER,
    };
  }

  if (pixelOnly) {
    return {
      source: "screenshot",
      why: `surface "${surface}" exposes neither DOM nor a11y — pixels are the only available answer`,
      ladder: LADDER,
    };
  }

  if (hasDom && surface === "browser") {
    return {
      source: "dom",
      why: needText
        ? "browser surface has DOM — text/values/labels come back exact with zero image tokens"
        : "browser surface has DOM — cheapest structured read",
      ladder: LADDER,
    };
  }

  if (hasA11y) {
    return {
      source: "a11y",
      why: needGeometry
        ? "a11y tree supplies role+name+ref AND element bounds — act by ref, never by eyeballed coordinates"
        : "a11y tree supplies role+name+ref with zero image tokens",
      ladder: LADDER,
    };
  }

  if (hasDom) {
    return {
      source: "dom",
      why: "DOM is readable on this surface even though it is not classified as a browser lane",
      ladder: LADDER,
    };
  }

  return {
    source: "a11y",
    why: "fallback to the a11y tree — cheapest remaining structured source",
    ladder: LADDER,
  };
}

function _keyOf(surface, key) {
  return `${surface}:${key || "*"}`;
}

/**
 * Read previously perceived state, if it is still fresh.
 * @param {string} surface
 * @param {{key?:string, ttlMs?:number}} [opts]
 * @returns {object|null}
 */
function read(surface, opts = {}) {
  const s = _normalizeSurface(surface);
  const ttl = Number.isFinite(opts.ttlMs) ? opts.ttlMs : DEFAULT_TTL_MS;
  const entry = _entries.get(_keyOf(s, opts.key));
  if (!entry) {
    _counters.misses += 1;
    return null;
  }
  if (Date.now() - entry.ts > ttl) {
    _entries.delete(_keyOf(s, opts.key));
    _counters.misses += 1;
    _appendAudit("expired", { surface: s, key: opts.key || "*", ageMs: Date.now() - entry.ts });
    return null;
  }
  _appendAudit("hit", { surface: s, key: opts.key || "*", source: entry.source, ageMs: Date.now() - entry.ts });
  return entry;
}

/**
 * Freshest still-valid entry for a surface, ignoring the sub-key.
 *
 * Why this exists: preflight has to answer "is fresh structured state available
 * for this surface?", not "was it stored under the exact key I guessed?". Before
 * this, a tree recorded under key "Safari" was invisible to a take_screenshot
 * call that omitted `app` (key "*"), so the enforcement never fired in practice.
 * @param {string} surface
 * @param {number} [ttlMs]
 * @returns {object|null}
 */
function _readFreshest(surface, ttlMs) {
  const s = _normalizeSurface(surface);
  const ttl = Number.isFinite(ttlMs) ? ttlMs : DEFAULT_TTL_MS;
  const now = Date.now();
  let best = null;
  for (const [k, entry] of _entries) {
    if (entry.surface !== s) continue;
    if (now - entry.ts > ttl) {
      _entries.delete(k);
      continue;
    }
    if (!best || entry.ts > best.ts) best = entry;
  }
  return best;
}

/**
 * Store a perception result so the other lane can reuse it.
 * @param {object} entry
 * @param {string} entry.surface
 * @param {string} entry.source    dom|a11y|vision|screenshot
 * @param {string} [entry.key]     sub-key (app name, url origin, window title)
 * @param {number} [entry.elements]
 * @param {number} [entry.elapsedMs]
 * @param {*} [entry.payload]      the actual tree/text (kept small by the caller)
 * @returns {{stored:boolean, reason:string}}
 */
function record(entry = {}) {
  const surface = _normalizeSurface(entry.surface);
  const source = LADDER.includes(entry.source) ? entry.source : "a11y";
  if (surface === "unknown") return { stored: false, reason: "unknown surface — nothing recorded" };

  _entries.set(_keyOf(surface, entry.key), {
    surface,
    source,
    key: entry.key || "*",
    elements: Number.isFinite(entry.elements) ? entry.elements : null,
    elapsedMs: Number.isFinite(entry.elapsedMs) ? entry.elapsedMs : null,
    payload: entry.payload === undefined ? null : entry.payload,
    ts: Date.now(),
  });

  _counters[source] = (_counters[source] || 0) + 1;
  _appendAudit("record", {
    surface,
    source,
    key: entry.key || "*",
    elements: entry.elements ?? null,
    elapsedMs: entry.elapsedMs ?? null,
    pixelsCaptured: source === "screenshot" || source === "vision",
  });
  return { stored: true, reason: `${source} state for ${surface} is now shared across lanes` };
}

/**
 * Drop all cached perception. MUST be called after any action that changes screen
 * state (click, type, navigate, key press) — a stale tree is worse than none.
 * @param {string} [reason]
 * @returns {number} entries dropped
 */
function invalidate(reason = "action") {
  const n = _entries.size;
  _entries.clear();
  _counters.invalidations += 1;
  _appendAudit("invalidate", { reason, dropped: n });
  return n;
}

/**
 * Telemetry snapshot — this is the number that was previously unmeasurable.
 * @returns {object}
 */
function stats() {
  const total = _counters.dom + _counters.a11y + _counters.vision + _counters.screenshot;
  const pixel = _counters.vision + _counters.screenshot;
  return {
    ..._counters,
    avoided: _counters.avoided || 0,
    total,
    pixelShare: total ? Math.round((pixel / total) * 1000) / 10 : 0,
    cached: _entries.size,
    ladder: LADDER,
    auditPath: AUDIT_PATH,
    // Machine-visible proof that the trail is intact: 0 means every row landed.
    auditFailures: _auditFailures,
  };
}

/**
 * ENFORCEMENT — the one thing telemetry alone could never do.
 *
 * Wiring `decide()` into a real dispatch path is what separates a registry from a
 * policy. `take_screenshot` is the most expensive rung of the ladder; if a FRESH
 * structured entry already answers for this surface AND the caller did not declare
 * a genuine pixel need, we hand back what we already know and name the escape
 * hatch. Capability is never removed: `needPixels: true` always captures.
 *
 * @param {{toolName:string, args:object}} req
 * @returns {{blocked:boolean, reason?:string, decision?:object, entry?:object, escape?:string}}
 */
function preflight(req = {}) {
  const toolName = String(req.toolName || "");
  const args = req.args || {};
  if (toolName !== "take_screenshot") return { blocked: false, reason: "not a pixel read" };
  if (_pgDisabled()) return { blocked: false, reason: "governor disabled via env" };
  const enforce = String(process.env.YOY_PERCEPTION_ENFORCE || "").toLowerCase();
  if (enforce === "0" || enforce === "off" || enforce === "false") {
    return { blocked: false, reason: "enforcement disabled via env" };
  }
  if (args.needPixels === true) {
    const decision = decide({ surface: "desktop", hasA11y: false, needPixels: true });
    _appendAudit("pixel-need-declared", { app: args.app || "*", source: decision.source });
    return { blocked: false, reason: "caller declared a genuine pixel need", decision };
  }

  const entry = read("desktop", { key: args.app || "*" }) || _readFreshest("desktop");
  const decision = decide({ surface: "desktop", hasDom: false, hasA11y: !!(entry && entry.payload) });
  if (decision.source === "screenshot") return { blocked: false, reason: decision.why, decision };
  if (!entry || !entry.payload) return { blocked: false, reason: decision.why, decision };

  _counters.avoided = (_counters.avoided || 0) + 1;
  _appendAudit("deferred-screenshot", { app: args.app || "*", reusedSource: entry.source, ageMs: Date.now() - entry.ts });
  return {
    blocked: true,
    reason: "fresh structured state is already in the shared registry — a capture would re-derive what is known",
    decision,
    entry,
    escape:
      "re-call take_screenshot with needPixels:true if this genuinely needs pixels (canvas/WebGL, colour, visual proof)",
  };
}

/** Test seam — clears state and counters. */
function reset() {
  _entries = new Map();
  _counters = { dom: 0, a11y: 0, vision: 0, screenshot: 0, misses: 0, invalidations: 0, avoided: 0 };
  _auditFailures = 0;
}

/** Test seam — clears the audit-failure trail dedupe/cap (NOT part of reset():
 *  the cap applies for the whole process lifetime, so tests must opt in explicitly). */
function _resetAuditTrail() {
  _auditTrailSeen = Object.create(null);
  _auditTrailEmitted = 0;
  _auditFailures = 0;
}

module.exports = {
  _readFreshest,
  _resetAuditTrail,
  LADDER,
  DEFAULT_TTL_MS,
  AUDIT_PATH,
  decide,
  read,
  record,
  invalidate,
  preflight,
  stats,
  reset,
};
