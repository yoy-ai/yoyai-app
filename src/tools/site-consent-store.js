/**
 * site-consent-store.js — PER-SITE consent for using the USER's browser profile.
 *
 * WHY (Boss directive 2026-12-13, `arc home@1797082634900`):
 * The user's real Chrome profile carries their logged-in identity on every site
 * they have ever signed into. Using it is a PRIVILEGED act, but until now the
 * isolated browser auto-escalated to that profile on ANY login wall, silently
 * (`cdp-nav.js` `_w30EscalateOnce`). Boss's rule, verbatim in intent:
 *
 *   "唔好靜靜哋掂用戶嘢" — never silently touch the user's things.
 *
 * Permission is therefore granted PER SITE, and only ever in three forms:
 *   - "always" → standing consent, survives restarts, honoured silently after
 *                the first explicit grant (this is the UX win: ask ONCE per site,
 *                never again).
 *   - "once"   → single use, consumed the moment it is honoured. Persisted so a
 *                crash cannot silently upgrade it to "always".
 *   - "deny"   → explicit refusal, remembered, never re-asked automatically.
 * Absence of a record is NOT permission — it means "ask the user", and the
 * escalation gate treats it as a hard stop (deny-by-default).
 *
 * Storage: <data>/site-consent.json — atomic write (tmp → fsync → rename),
 * .bak rotation, survives restarts. NO SECRETS are stored: only the origin
 * key (scheme://host), the decision, and timestamps. Never a URL path, never
 * a query string, never a cookie or token.
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const logger = require("../runtime/logger.js");
const { writeJsonAtomicSync } = require("../runtime/util/atomic-write.js");

let _storePath = null;
const MAX_ORIGINS = 200; // cap — LRU-trim oldest lastSeen so the file stays bounded

const DECISION_ALWAYS = "always";
const DECISION_ONCE = "once";
const DECISION_DENY = "deny";
const VALID = [DECISION_ALWAYS, DECISION_ONCE, DECISION_DENY];

// ONE owner of failure accounting (same shape as cdp-session-store): n = count,
// warned = its single line was already emitted. A broken consent store must
// never be misread as "the user said yes".
const _failures = {
  pathFallback: { n: 0, warned: false },
  corruptLoad: { n: 0, warned: false },
  missingLoad: { n: 0, warned: false },
  persist: { n: 0, warned: false },
  rotation: { n: 0, warned: false },
};

const _msg = (e) => (e && e.message ? e.message : e);

function _noteFailure(kind) {
  const f = _failures[kind];
  f.n += 1;
  if (f.warned) return false;
  f.warned = true;
  return true;
}

function storePath() {
  if (_storePath) return _storePath;
  try {
    const { getPath } = require("../runtime/paths");
    const base = getPath("data");
    if (base) _storePath = path.join(base, "site-consent.json");
  } catch (err) {
    if (_noteFailure("pathFallback"))
      console.warn(
        `[site-consent] data-dir path resolution failed — falling back to os.tmpdir() (${_msg(err)}); further failures counted silently.`,
      );
  }
  if (!_storePath) _storePath = path.join(os.tmpdir(), "yoy-site-consent.json");
  return _storePath;
}

function _setStorePathForTests(p) {
  _storePath = p;
}

function _corruptStore(detail) {
  if (_noteFailure("corruptLoad"))
    console.warn(
      `[site-consent] store read/parse failed — file corrupt/unreadable, starting fresh store (${detail}); further failures counted silently.`,
    );
}

function _empty() {
  return { version: 1, origins: {} };
}

function _load() {
  try {
    const j = JSON.parse(fs.readFileSync(storePath(), "utf8"));
    if (j && typeof j === "object" && typeof j.origins === "object" && j.origins) return j;
    _corruptStore("not a consent store object");
  } catch (err) {
    if (err && err.code === "ENOENT") _noteFailure("missingLoad");
    else _corruptStore(_msg(err));
  }
  // Fail-SAFE: an unreadable store yields NO consents, never a default grant.
  return _empty();
}

function _atomicWrite(obj) {
  const p = storePath();
  try {
    try {
      if (fs.existsSync(p)) fs.copyFileSync(p, p + ".bak");
    } catch (e) {
      if (_noteFailure("rotation")) logger.warn(`[site-consent] .bak rotation failed: ${_msg(e)}`);
    }
    writeJsonAtomicSync(p, obj, 2, { fsync: true, mkdir: false });
  } catch (err) {
    if (_noteFailure("persist")) {
      console.warn(
        `[site-consent] atomic write failed — site consent NOT persisted (${_msg(err)}); further failures counted silently.`,
      );
      logger.warn(`[site-consent] persist failed (path=${p}): ${_msg(err)}`);
    }
  }
}

/**
 * Normalise any URL to its consent key: scheme://host (port kept when non-default).
 * Returns "" for non-HTTP(S) or unparseable input — an unknown key can never
 * match a stored grant, so garbage in => no permission (fail-safe).
 * @param {string} url
 * @returns {string}
 */
function originKey(url) {
  if (!url || typeof url !== "string") return "";
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    return `${u.protocol}//${u.hostname.toLowerCase()}${u.port ? `:${u.port}` : ""}`;
  } catch (_) {
    return ""; // expected: non-URL strings (about:, chrome:, "", malformed)
  }
}

/**
 * Read the stored decision for a URL's origin.
 * @param {string} url
 * @returns {{key: string, decision: (string|null), at: (number|null), lastSeen: (number|null), uses: number}}
 */
function getDecision(url) {
  const key = originKey(url);
  const miss = { key, decision: null, at: null, lastSeen: null, uses: 0 };
  if (!key) return miss;
  const store = _load();
  const rec = store.origins[key];
  if (!rec || typeof rec !== "object") return miss;
  const decision = VALID.includes(rec.decision) ? rec.decision : null;
  return {
    key,
    decision,
    at: typeof rec.at === "number" ? rec.at : null,
    lastSeen: typeof rec.lastSeen === "number" ? rec.lastSeen : null,
    uses: typeof rec.uses === "number" ? rec.uses : 0,
  };
}

// Trim the store to MAX_ORIGINS by oldest lastSeen. Bounded file, no unbounded growth.
function _trim(store) {
  const keys = Object.keys(store.origins);
  if (keys.length <= MAX_ORIGINS) return store;
  keys
    .sort((a, b) => (store.origins[a].lastSeen || 0) - (store.origins[b].lastSeen || 0))
    .slice(0, keys.length - MAX_ORIGINS)
    .forEach((k) => {
      delete store.origins[k];
    });
  return store;
}

function _writeDecision(url, decision, extra = {}) {
  const key = originKey(url);
  if (!key || !VALID.includes(decision)) return { ok: false, reason: "bad-input", key };
  const store = _load();
  const prev = store.origins[key] || {};
  const now = Date.now();
  store.origins[key] = {
    decision,
    at: now,
    lastSeen: now,
    uses: typeof prev.uses === "number" ? prev.uses : 0,
    ...extra,
  };
  _trim(store);
  _atomicWrite(store);
  return { ok: true, key, decision };
}

/** Grant standing permission: this site may use the user's profile from now on. */
function allowAlways(url) {
  return _writeDecision(url, DECISION_ALWAYS, { source: "user" });
}

/** Grant one single use. Consumed by consumeOnce(); never auto-upgrades. */
function allowOnce(url) {
  return _writeDecision(url, DECISION_ONCE, { source: "user" });
}

/** Explicit refusal — remembered, so the same site is not asked again automatically. */
function deny(url) {
  return _writeDecision(url, DECISION_DENY, { source: "user" });
}

/** Forget the decision so the next hit asks again. */
function clearDecision(url) {
  const key = originKey(url);
  if (!key) return { ok: false, reason: "bad-input", key };
  const store = _load();
  if (!store.origins[key]) return { ok: true, key, cleared: false };
  delete store.origins[key];
  _atomicWrite(store);
  return { ok: true, key, cleared: true };
}

/**
 * Honour a one-shot grant. Returns true only for a "once" record, which is then
 * deleted in the same write (atomic: a crash can never leave it reusable).
 * @param {string} url
 * @returns {boolean}
 */
function consumeOnce(url) {
  const key = originKey(url);
  if (!key) return false;
  const store = _load();
  const rec = store.origins[key];
  if (!rec || rec.decision !== DECISION_ONCE) return false;
  delete store.origins[key];
  _atomicWrite(store);
  return true;
}

/** Mark a stored consent as used (audit only — does not change the decision). */
function noteUse(url) {
  const key = originKey(url);
  if (!key) return { ok: false, reason: "bad-input" };
  const store = _load();
  const rec = store.origins[key];
  if (!rec) return { ok: false, reason: "no-record" };
  rec.uses = (typeof rec.uses === "number" ? rec.uses : 0) + 1;
  rec.lastSeen = Date.now();
  _atomicWrite(store);
  return { ok: true, key, uses: rec.uses };
}

/**
 * The single decision point for "may I use the user's real profile for this site?".
 *
 * Callers must NOT branch on getDecision() themselves: this function is the
 * contract, and it fails CLOSED.
 *
 * @param {string} url
 * @returns {{allowed: boolean, reason: string, key: string, decision: (string|null)}}
 *   reason ∈ 'always' | 'once' | 'denied' | 'needs-consent' | 'bad-url'
 */
function checkConsent(url) {
  const key = originKey(url);
  if (!key) return { allowed: false, reason: "bad-url", key: "", decision: null };
  const d = getDecision(url);
  if (d.decision === DECISION_ALWAYS) {
    noteUse(url);
    return { allowed: true, reason: DECISION_ALWAYS, key, decision: DECISION_ALWAYS };
  }
  if (d.decision === DECISION_ONCE) {
    const consumed = consumeOnce(url);
    return { allowed: consumed, reason: consumed ? "once" : "needs-consent", key, decision: DECISION_ONCE };
  }
  if (d.decision === DECISION_DENY) {
    return { allowed: false, reason: "denied", key, decision: DECISION_DENY };
  }
  return { allowed: false, reason: "needs-consent", key, decision: null };
}

/** All stored decisions, newest first — for the Security tab list + audit. */
function listDecisions() {
  const store = _load();
  return Object.entries(store.origins)
    .map(([key, r]) => ({
      key,
      decision: VALID.includes(r.decision) ? r.decision : null,
      at: r.at || null,
      lastSeen: r.lastSeen || null,
      uses: r.uses || 0,
    }))
    .sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
}

function _resetForTests() {
  _storePath = null;
  for (const f of Object.values(_failures)) {
    f.n = 0;
    f.warned = false;
  }
}

module.exports = {
  originKey,
  getDecision,
  checkConsent,
  allowAlways,
  allowOnce,
  deny,
  clearDecision,
  consumeOnce,
  noteUse,
  listDecisions,
  storePath,
  _setStorePathForTests,
  _load,
  _resetForTests,
  _internals: { MAX_ORIGINS, VALID, DECISION_ALWAYS, DECISION_ONCE, DECISION_DENY },
  __failureStats: () => ({
    pathFallback: _failures.pathFallback.n,
    corruptLoad: _failures.corruptLoad.n,
    persist: _failures.persist.n,
  }),
};
