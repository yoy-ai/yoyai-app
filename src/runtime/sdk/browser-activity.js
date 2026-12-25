"use strict";
/**
 * Browser Activity — persistent memory of WHERE we worked in the browser.
 *
 * WHY [Boss directive 2026-12-22]: browser / desktop automation is our single
 * strongest capability, yet every session started blind about it. We logged
 * into a site, filled a form, booked a thing — and the next session had no
 * idea it ever happened. cdp-session-store only remembers "this origin was
 * logged in" (a boolean), identity-card only remembers WHICH account — neither
 * remembers WHAT WE DID there or WHEN.
 *
 * This module is the bounded, self-expiring ledger of browser work:
 *   • record()  — append/coalesce one site visit or action
 *   • list()    — prune-expired read (also persists the prune)
 *   • render()  — the prompt block the registry injects (BROWSER ACTIVITY)
 *
 * BOUNDED BY DESIGN (no file mountain):
 *   • every entry expires (TTL_DAYS, default 30) → stale history drops itself
 *   • MAX_ENTRIES cap (80) → oldest-lastSeen evicted first
 *   • same site+account+what COALESCES (count++, lastSeen refreshed)
 *   • NEVER stores secrets — site/account/what/outcome only. Secrets live in
 *     credential-vault.js and are fetched through the credential_lookup tool.
 *
 * Never throws: every disk op is try/catch'd and fails open to an empty list.
 */

const fs = require("fs");
const path = require("path");

const TTL_DAYS = 30;
const MAX_ENTRIES = 80;
const MAX_SUMMARY = 160;
const MAX_RENDERED = 20;
const FILE_NAME = "user-browser-activity.json";

function _dataDir() {
  try {
    const paths = require("../paths");
    if (paths && typeof paths.getDataDir === "function") return paths.getDataDir() || null;
  } catch (e) {
    console.debug("[browser-activity] dataDir skipped:", (e && e.message) || e); // fail-open
  }
  return null;
}

function _file() {
  const dir = _dataDir();
  if (!dir) return null;
  return path.join(dir, FILE_NAME);
}

function _load() {
  try {
    const file = _file();
    if (!file || !fs.existsSync(file)) return [];
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? parsed.filter((x) => x && typeof x === "object") : [];
  } catch (e) {
    console.debug("[browser-activity] load skipped:", (e && e.message) || e); // fail-open
    return [];
  }
}

function _save(rows) {
  try {
    const file = _file();
    if (!file) return false;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(rows, null, 2), "utf8");
    fs.renameSync(tmp, file);
    return true;
  } catch (e) {
    console.debug("[browser-activity] save skipped:", (e && e.message) || e); // fail-open
    return false;
  }
}

function _clip(s, n) {
  const t = String(s == null ? "" : s)
    .trim()
    .replace(/\s+/g, " ");
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
}

function _site(input) {
  const raw = String((input && input.site) || "").trim();
  if (!raw) return "";
  try {
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : "https://" + raw);
    return u.hostname.replace(/^www\./i, "").toLowerCase();
  } catch (_) {
    return _clip(raw, 60).toLowerCase(); // not a URL — keep it as given
  }
}

function _key(r) {
  return [r.site || "", r.account || "", (r.what || "").toLowerCase()].join("|");
}

/** Append or coalesce one browser activity entry. Returns the stored row or null. */
function record(entry) {
  try {
    const e = entry || {};
    const site = _site(e);
    const what = _clip(e.what || e.action || e.summary, MAX_SUMMARY);
    if (!site && !what) return null; // nothing worth remembering
    const now = Date.now();
    const rows = _load().filter((r) => {
      const ts = r.lastSeen || r.at || 0;
      return now - ts <= TTL_DAYS * 86400000;
    });
    const account = _clip(e.account, 80) || "";
    const outcome = _clip(e.outcome, 40) || "ok";
    const cand = { site, account, what, outcome, at: now, lastSeen: now, count: 1 };
    const k = _key(cand);
    const hit = rows.find((r) => _key(r) === k);
    if (hit) {
      hit.count = (hit.count || 1) + 1;
      hit.lastSeen = now;
      hit.outcome = outcome;
    } else {
      rows.push(cand);
    }
    rows.sort((a, b) => (b.lastSeen || b.at || 0) - (a.lastSeen || a.at || 0));
    const bounded = rows.slice(0, MAX_ENTRIES);
    _save(bounded);
    return hit || cand;
  } catch (e) {
    console.debug("[browser-activity] record skipped:", (e && e.message) || e); // fail-open
    return null;
  }
}

/** Prune-expired read, newest first. */
function list() {
  try {
    const now = Date.now();
    const rows = _load().filter((r) => {
      const ts = r.lastSeen || r.at || 0;
      return now - ts <= TTL_DAYS * 86400000;
    });
    rows.sort((a, b) => (b.lastSeen || b.at || 0) - (a.lastSeen || a.at || 0));
    return rows.slice(0, MAX_ENTRIES);
  } catch (e) {
    console.debug("[browser-activity] list skipped:", (e && e.message) || e); // fail-open
    return [];
  }
}

function _ago(ts, now) {
  const mins = Math.max(0, Math.round((now - ts) / 60000));
  if (mins < 60) return mins <= 1 ? "just now" : mins + "m ago";
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return hrs + "h ago";
  return Math.round(hrs / 24) + "d ago";
}

/** The prompt block. Empty string when there is nothing to show. */
function render() {
  try {
    const rows = list();
    if (!rows.length) return "";
    const now = Date.now();
    const lines = rows.slice(0, MAX_RENDERED).map((r) => {
      const acct = r.account ? " (" + r.account + ")" : "";
      const what = r.what ? " — " + r.what : "";
      const again = r.count > 1 ? " ×" + r.count : "";
      return (
        "• [" +
        _ago(r.lastSeen || r.at || now, now) +
        "] " +
        (r.site || "?") +
        acct +
        what +
        " [" +
        (r.outcome || "ok") +
        "]" +
        again
      );
    });
    return (
      "## BROWSER ACTIVITY — sites you have ALREADY worked in for this user\n" +
      "This is first-hand history: where we logged in, what we did, which account, how long ago.\n" +
      "Do NOT re-ask which site/account to use and do NOT re-discover a login you already used.\n" +
      "Secrets are never shown here — when you need a password, call credential_lookup (site, account).\n" +
      lines.join("\n") +
      "\n"
    );
  } catch (e) {
    console.debug("[browser-activity] render skipped:", (e && e.message) || e); // fail-open
    return "";
  }
}

/** Clear the ledger — tests and explicit user reset only. */
function clear() {
  try {
    const file = _file();
    if (file && fs.existsSync(file)) fs.unlinkSync(file);
    return true;
  } catch (e) {
    console.debug("[browser-activity] clear skipped:", (e && e.message) || e); // fail-open
    return false;
  }
}

module.exports = {
  record,
  list,
  render,
  clear,
  TTL_DAYS,
  MAX_ENTRIES,
  MAX_SUMMARY,
  MAX_RENDERED,
  FILE_NAME,
};
