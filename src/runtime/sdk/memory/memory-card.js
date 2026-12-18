/**
 * memory-card.js — m8 Phase 1: visible memory cards (Option B)
 * =============================================================================
 * m8 (2026-10-23). Implements the payload half of the Option-B wireframe
 * (`workspace/output/2026-10/ame/m8-ux-wireframes.md`).
 *
 * THE PROBLEM IT SOLVES
 *   Before W2 the prompt inlined every step of every matched playbook (~2.4 KB /
 *   turn) and the user still saw NOTHING — zero recall transparency. W2 turned
 *   the prompt into a pointer (~120 B), which freed the space to SHOW something.
 *   This module builds exactly what gets shown: metadata + a path, never content.
 *
 * THREE RULES FROM THE WIREFRAME (all enforced here, not by convention)
 *   1. SHOWN != INJECTED — the card carries metadata; the prompt carries the
 *      pointer (already live in playbook-engine W2).
 *   2. ZERO FULL-TEXT TRANSFER — the IPC payload is capped at 2 KB and throws
 *      LOUDLY when exceeded, so a future change cannot quietly start shipping
 *      whole lessons to the renderer again.
 *   3. REPORTABLE — a 👎 writes an append-only feedback record that
 *      memory-telemetry / down-weighting can consume. Without it, wrong lessons
 *      are never corrected and contamination only accumulates (m6 finding).
 *
 * WHY THE BUDGET THROWS (and why that is not a violation of "never throws")
 *   Everywhere else in the memory subsystem a failure must degrade silently so a
 *   chat turn is never blocked. A payload over budget is a PROGRAMMER error in
 *   the display layer, discovered at build time in tests — swallowing it would
 *   recreate the exact defect this rule exists to prevent.
 */

const fs = require("fs");
const path = require("path");

const MAX_CARD_PAYLOAD_BYTES = 2048;
const MAX_TITLE_CHARS = 64;
const MAX_REASON_CHARS = 200;
const VALID_VERDICTS = new Set(["good", "bad"]);

/** Typed error so callers can distinguish a budget breach from a real crash. */
class CardPayloadTooLarge extends Error {
  constructor(bytes, cap) {
    super(`[memory-card] payload ${bytes}B exceeds ${cap}B cap — metadata + path only, never full text`);
    this.name = "CardPayloadTooLarge";
    this.code = "CARD_PAYLOAD_TOO_LARGE";
    this.bytes = bytes;
    this.cap = cap;
  }
}

function bytesOf(obj) {
  try {
    return Buffer.byteLength(JSON.stringify(obj), "utf8");
  } catch {
    return 0;
  }
}

/** Collapse whitespace then hard-truncate — long auto-generated titles are the
 *  known overflow risk called out in the wireframe. */
function truncateTitle(text, maxChars = MAX_TITLE_CHARS) {
  const clean = String(text == null ? "" : text)
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "(untitled)";
  if (clean.length <= maxChars) return clean;
  return clean.slice(0, maxChars - 1).trimEnd() + "…";
}

function daysAgo(ms, nowMs) {
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const d = (nowMs - ms) / 86400000;
  if (!Number.isFinite(d) || d < 0) return 0;
  return Math.round(d * 10) / 10;
}

/**
 * Turn ONE engine match into card metadata.
 *
 * @param {{id?:string, score?:number, requestDigest?:string, file?:string, steps?:string[]}} match
 * @param {{kind?:string, nowMs?:number, statFile?:(p:string)=>({mtimeMs?:number}|null)}} [opts]
 * @returns {{title:string, score:number, ageDays:number|null, path:string, kind:string}}
 */
function cardFromMatch(match, opts = {}) {
  const m = match || {};
  const kind = opts.kind || (m.steps ? "playbook" : "lesson");
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();

  // Relative path keeps the payload small and is what the UI shows; the engine
  // already guarantees `file` is absolute so the agent can read it directly.
  let shownPath = "";
  if (m.file) {
    shownPath = String(m.file);
    if (opts.baseDir) {
      const rel = path.relative(String(opts.baseDir), shownPath);
      if (rel && !rel.startsWith("..")) shownPath = rel;
    }
  }

  let mtimeMs = null;
  if (m.file) {
    const statFile =
      opts.statFile ||
      ((p) => {
        try {
          return fs.statSync(p);
        } catch {
          return null;
        }
      });
    const st = statFile(String(m.file));
    if (st && Number.isFinite(st.mtimeMs)) mtimeMs = st.mtimeMs;
  }

  return {
    title: truncateTitle(m.requestDigest || m.title || m.id || ""),
    score: Number.isFinite(m.score) ? Math.round(m.score * 100) / 100 : 0,
    ageDays: daysAgo(mtimeMs, nowMs),
    path: shownPath,
    kind,
  };
}

/**
 * Build the IPC payload the renderer draws. Metadata + paths only.
 * @throws {CardPayloadTooLarge} when the JSON exceeds MAX_CARD_PAYLOAD_BYTES
 */
function buildCardPayload(matches, opts = {}) {
  const list = Array.isArray(matches) ? matches : [];
  const hits = list.map((m) => cardFromMatch(m, opts));
  const maxScore = hits.reduce((acc, h) => (h.score > acc ? h.score : acc), 0);
  const payload = { hits, maxScore, count: hits.length };
  const bytes = bytesOf(payload);
  if (bytes > MAX_CARD_PAYLOAD_BYTES) {
    throw new CardPayloadTooLarge(bytes, MAX_CARD_PAYLOAD_BYTES);
  }
  return { ...payload, bytes };
}

/** Renderer-facing one-liner: "🧠 記憶 2 條 · 最高信心 0.77" (collapsed state). */
function collapsedLabel(payload) {
  const p = payload || {};
  const count = Number.isFinite(p.count) ? p.count : (p.hits || []).length;
  if (!count) return "";
  const top = Number.isFinite(p.maxScore) ? p.maxScore.toFixed(2) : "—";
  return `🧠 記憶 ${count} 條 · 最高信心 ${top}`;
}

/** Feedback log path: <profileDir>/memories/dci/metrics/feedback.jsonl */
function resolveFeedbackPath(opts = {}) {
  if (opts.feedbackPath) return opts.feedbackPath;
  const root = opts.profileDir || opts.dataDir;
  if (!root) return null;
  return path.join(root, "memories", "dci", "metrics", "feedback.jsonl");
}

/**
 * Rule 3 — a 👎 (or 👍) becomes an append-only record.
 *
 * @param {{lessonKey?:string, playbookId?:string, verdict:"good"|"bad", reason?:string, agent?:string}} entry
 * @param {{profileDir?:string, dataDir?:string, feedbackPath?:string, counters?:object, nowMs?:number}} [opts]
 * @returns {{ok:boolean, written?:boolean, record?:object, error?:string}}
 */
function recordFeedback(entry, opts = {}) {
  const e = entry || {};
  if (!VALID_VERDICTS.has(e.verdict)) {
    return { ok: false, error: `invalid verdict: ${e.verdict} (expected good|bad)` };
  }
  const target = e.lessonKey || e.playbookId;
  if (!target) return { ok: false, error: "missing lessonKey/playbookId" };

  const record = {
    ts: Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now(),
    target: String(target),
    verdict: e.verdict,
    reason: e.reason ? String(e.reason).slice(0, MAX_REASON_CHARS) : "",
    agent: e.agent ? String(e.agent) : "",
  };

  // Counters are optional and must never block the write (memory-counters rule 1).
  try {
    if (opts.counters && typeof opts.counters.inc === "function") {
      opts.counters.inc(e.verdict === "bad" ? "memory_feedback_bad" : "memory_feedback_good");
    }
  } catch {
    /* counters are optional */
  }

  const file = resolveFeedbackPath(opts);
  if (!file) {
    // No home for the record — still report the validated shape so callers can
    // decide (e.g. a test or an in-memory UI optimistic update).
    return { ok: true, written: false, record };
  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(record) + "\n", "utf8");
    return { ok: true, written: true, record };
  } catch (err) {
    return { ok: false, error: err.message, record };
  }
}

/** Read feedback back (telemetry / future down-weighting). Never throws. */
function readFeedback(opts = {}) {
  const file = resolveFeedbackPath(opts);
  if (!file) return [];
  try {
    if (!fs.existsSync(file)) return [];
    return fs
      .readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

/** Aggregate bad/good counts per target — the input a down-weight pass needs. */
function feedbackSummary(opts = {}) {
  const rows = readFeedback(opts);
  const byTarget = new Map();
  for (const r of rows) {
    if (!r || !r.target) continue;
    const cur = byTarget.get(r.target) || { target: r.target, good: 0, bad: 0 };
    if (r.verdict === "bad") cur.bad++;
    else if (r.verdict === "good") cur.good++;
    byTarget.set(r.target, cur);
  }
  return [...byTarget.values()].sort((a, b) => b.bad - a.bad);
}

module.exports = {
  MAX_CARD_PAYLOAD_BYTES,
  MAX_TITLE_CHARS,
  CardPayloadTooLarge,
  truncateTitle,
  cardFromMatch,
  buildCardPayload,
  collapsedLabel,

  recordFeedback,
  readFeedback,
  feedbackSummary,
};
