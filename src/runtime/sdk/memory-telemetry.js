/**
 * [V6 P3 2026-11-09] Memory telemetry + status snapshot.
 *
 * WHY: until now the projection layer computed real numbers (records / spent /
 * budget / per-tier tokens) and then threw them away into a debug log line. The
 * user's actual complaint — "記憶力好似差咗" — could never be checked against
 * evidence, because there was none on disk.
 *
 * This module turns every live projection into a durable, append-only JSONL
 * record, plus a single "latest" snapshot file that any surface (prompt, UI,
 * support) can read cheaply.
 *
 * CONTRACT (deliberately boring):
 *  - Never throws. Telemetry must never break a turn.
 *  - Never blocks. Synchronous small writes only (one line, one small file).
 *  - Bounded. JSONL rotates by day; hard cap on lines per day.
 *  - No content. Counts and ratios only — never message text (privacy).
 *  - pct is HONEST: spent/budget, so it can legitimately read ~46% when the
 *    user expected 85%. That gap is the point — it is measurable now.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const paths = require("../paths");
const { mkdirSafe } = require("../mkdir-safe");

const MAX_LINES_PER_DAY = 5000;
const KEEP_DAYS = 14;

// One-shot flags backing _bounded() — the single owner for bounded warnings.
const _warned = { read: false, rotate: false, unlink: false };

// Single owner for one-shot bounded warnings: visible once, not silent, never floods.
function _bounded(key, tag, detail) {
  if (_warned[key]) return;
  _warned[key] = true;
  console.warn(`[MemoryTelemetry] fault (${tag})`, detail);
}

function _safeDir(dataDir) {
  try {
    // Always via paths.getPath — never a hardcoded data path (yoy rule).
    const dir = paths.getPath("logs", dataDir || undefined);
    // [2026-12-09] NOT fs.mkdirSync(dir, {recursive:true}): on filesystems where
    // mkdir returns EACCES while stat reports ENOENT (procfs and friends) Node's
    // recursive implementation loops forever at ~140% CPU with no JS frame — a
    // whole-turn hang that looks like a test flake. mkdirSafe creates one level
    // at a time and gives up on the first refusal, so an unwritable dir is just
    // {ok:false}. Reproduced on linux/x64; macOS throws immediately, which is
    // why it was invisible on every developer machine.
    if (!mkdirSafe(dir)) return null;
    return dir;
  } catch (_) {
    return null;
  }
}

function _dayStamp(d) {
  const dt = d instanceof Date ? d : new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
}

function _num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** Tier token counts → { verbatim, condensed, summary, topic } (never text). */
function _tierTokens(tokens) {
  const t = tokens && typeof tokens === "object" ? tokens : {};
  return {
    verbatim: _num(t.verbatim),
    condensed: _num(t.condensed),
    summary: _num(t.summary),
    topic: _num(t.topic),
  };
}

/**
 * Build the status object from a projection view. Pure — no IO.
 * @param {object} view  result of live-history-projection.projectForTurn()
 * @param {object} [extra] { model, tier, windowTokens }
 * @returns {object|null}
 */
function buildStatus(view, extra = {}) {
  if (!view || !view.totals) return null;
  const spent = _num(view.totals.spent);
  const budget = _num(view.totals.budget);
  const records = _num(view.totals.records);
  const tiers = _tierTokens(view.tokens);
  const messages = Array.isArray(view.messages) ? view.messages.length : 0;
  const verbatim = Array.isArray(view.messages)
    ? view.messages.filter((m) => (m && (m._tier || "verbatim")) === "verbatim").length
    : 0;
  return {
    ts: Date.now(),
    pct: budget > 0 ? Math.round((spent / budget) * 1000) / 10 : 0,
    spent,
    budget,
    // records = SIZE OF THE ARCHIVE; covered = what actually made it into the
    // view this turn. Conflating them was a real telemetry bug: "436 archived
    // turns" said nothing about how much memory the model really got.
    records,
    covered: messages,
    messages,
    verbatim,
    tiers,
    model: extra.model ? String(extra.model) : null,
    tier: extra.tier ? String(extra.tier) : null,
    windowTokens: _num(extra.windowTokens) || null,
  };
}

/**
 * Human one-liner — this is what the model/user sees.
 * Accepts EITHER a built status OR a raw projection view (normalised here), so a
 * caller that forgets buildStatus() still gets a line instead of a TypeError.
 */
function summarize(statusOrView) {
  if (!statusOrView) return "";
  const status = statusOrView.totals && statusOrView.pct === undefined ? buildStatus(statusOrView) : statusOrView;
  // A built status has NO `totals` field (it is flattened), so validating on
  // `totals` here silently returned "" for every real status. Validate on what
  // a status actually carries instead.
  if (!status || typeof status.pct !== "number") return "";
  const k = (n) => `${Math.round(n / 1000)}K`;
  const tiers = status.tiers || { verbatim: 0, condensed: 0, summary: 0, topic: 0 };
  const has = (n) => (n > 0 ? "yes" : "none");
  return (
    `memory ${status.pct}% of budget ` +
    `(${k(status.spent)}/${k(status.budget)} tok) · ` +
    `view ${status.covered}/${status.records} turns · ` +
    `verbatim ${status.verbatim} · ` +
    `condensed ${has(tiers.condensed)} summary ${has(tiers.summary)} topic ${has(tiers.topic)}`
  );
}

/** Append one JSONL line. Trims the day file when it exceeds the cap. */
function record(status, dataDir) {
  if (!status) return { ok: false, reason: "no-status" };
  try {
    const dir = _safeDir(dataDir);
    if (!dir) return { ok: false, reason: "no-dir" };
    const file = path.join(dir, `memory-telemetry-${_dayStamp()}.jsonl`);
    let lines = 0;
    try {
      lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).length;
    } catch (e) {
      // Fresh day with no file yet is normal; anything else is a real read fault.
      if (e && e.code !== "ENOENT") _bounded("read", "MT_READ", (e && e.code) || "EUNKNOWN");
    }
    if (lines >= MAX_LINES_PER_DAY) {
      // Rotate: keep the newest half, drop the oldest — bounded growth.
      try {
        const keep = fs
          .readFileSync(file, "utf8")
          .split("\n")
          .filter(Boolean)
          .slice(-Math.floor(MAX_LINES_PER_DAY / 2));
        fs.writeFileSync(file, keep.join("\n") + "\n", "utf8");
      } catch (e) {
        _bounded("rotate", "MT_ROTATE", (e && e.code) || "EUNKNOWN");
      }
    }
    fs.appendFileSync(file, JSON.stringify(status) + "\n", "utf8");
    return { ok: true, file };
  } catch (_) {
    return { ok: false, reason: "write-failed" };
  }
}

/** Write the single "latest" snapshot — cheap for UI/prompt reads. */
function writeSnapshot(status, dataDir) {
  if (!status) return { ok: false, reason: "no-status" };
  try {
    const dir = _safeDir(dataDir);
    if (!dir) return { ok: false, reason: "no-dir" };
    const file = path.join(dir, "memory-status.json");
    const payload = { ...status, summary: summarize(status) };
    fs.writeFileSync(file, JSON.stringify(payload, null, 2), "utf8");
    return { ok: true, file };
  } catch (_) {
    return { ok: false, reason: "write-failed" };
  }
}

/** Record + snapshot in one call (the turn-path entry point). */
function emit(status, dataDir) {
  const r = record(status, dataDir);
  writeSnapshot(status, dataDir);
  return r;
}

/** Remove day files older than KEEP_DAYS. Best-effort; never throws. */
function prune(dataDir, now = new Date()) {
  try {
    const dir = _safeDir(dataDir);
    if (!dir) return { removed: 0 };
    const cutoff = new Date(now.getTime() - KEEP_DAYS * 86400000);
    let removed = 0;
    for (const f of fs.readdirSync(dir)) {
      const m = /^memory-telemetry-(\d{4})-(\d{2})-(\d{2})\.jsonl$/.exec(f);
      if (!m) continue;
      const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
      if (d < cutoff) {
        try {
          fs.unlinkSync(path.join(dir, f));
          removed++;
        } catch (e) {
          _bounded("unlink", "MT_UNLINK", (e && e.code) || "EUNKNOWN");
        }
      }
    }
    return { removed };
  } catch (_) {
    return { removed: 0 };
  }
}

/** Read the latest snapshot (used by tools / UI). */
function readSnapshot(dataDir) {
  try {
    const dir = _safeDir(dataDir);
    if (!dir) return null;
    return JSON.parse(fs.readFileSync(path.join(dir, "memory-status.json"), "utf8"));
  } catch (_) {
    return null;
  }
}

module.exports = {
  buildStatus,
  summarize,
  record,
  writeSnapshot,
  emit,
  prune,
  readSnapshot,
  MAX_LINES_PER_DAY,
  KEEP_DAYS,
};
