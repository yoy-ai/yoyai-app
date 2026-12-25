"use strict";

const paths = require("../paths");
const projection = require("./history-projection");
const cards = require("./topic-card-v5");

function _topicId(topicContext) {
  return String(topicContext?.id || topicContext?.topicId || "").trim();
}

function _root(dataDir) {
  return paths.getPath("topics", dataDir);
}

function _budgetOf(acoResult) {
  const n = Number(acoResult?.budget);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// ── [PORT win#972 → mac 2026-11-29] LIVE-VIEW TOKEN CAP ─────────────────────
// Windows measured the defect live: glm-5.3 is registered at a 1M window, so
// the ACO budget (model window × profile %) handed the live view ~500K tokens
// of transcript — a one-line turn ("reply IVAN-OK") carried 491,045 input
// tokens / 29.6s. The LIVE VIEW is a lens, not the memory: cap what a single
// turn can project. The archive stays append-only and complete; tiers,
// memory_search and compaction are untouched (lens change, not memory change).
const DEFAULT_LIVE_VIEW_MAX_TOKENS = 60_000;
// [w1222 2026-12-19] Boss directive (after the 2026-12-18 memory deep review):
// 20_000 -> 40_000. Measured: trivial turns spent 17.6-18.5K of 20K (88-93% —
// the cap was binding) and covered only ~450 turns vs ~1,244 at 60K. 2x gives the
// short turn a real view without paying the 60K lens for a one-word ack.
const TRIVIAL_TURN_CAP = 40_000;
const TRIVIAL_TURN_CHARS = 64; // a one-liner ack / short command
const TRIVIAL_TURN_WORDS = 12; // a real request needs more words than this

// [w1222 2026-12-19] A CONTINUATION COMMAND is a task command, not a trivial ack.
// "Please continue" is 15 chars / 2 words, so the length heuristic classified it
// as trivial and cut the live view to the trivial cap at the exact moment the
// agent most needs the task context. Continue-class turns keep the full 60K lens.
// [2026-12-24] ReDoS fix: the single (please)?(cmd) + trailing-punctuation-star regex
// was flagged security/detect-unsafe-regex (nested optional groups -> exponential
// backtracking on a long punctuation tail). Same accepted set, linear time:
// normalise, then look the literal up in a Set.
const CONTINUE_CMDS = new Set([
  "continue",
  "cont",
  "go on",
  "go ahead",
  "carry on",
  "keep going",
  "resume",
  "proceed",
  "next",
  "照跑",
  "繼續跑",
  "继续跑",
  "繼續",
  "继续",
  "再跑",
  "放行",
]);
function _isContinueCommand(raw) {
  if (typeof raw !== "string") return false;
  let s = raw.trim().toLowerCase();
  s = s.replace(/^(?:please|pls)\s+/, "");
  s = s.replace(/[\s!！。.…]+$/, "");
  s = s.replace(/\s+/g, " ");
  return CONTINUE_CMDS.has(s);
}

/** Env override wins (operator-set), else the platform default. */
function _liveViewMaxTokens() {
  const v = Number(process.env.YOY_LIVE_VIEW_MAX_TOKENS);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : DEFAULT_LIVE_VIEW_MAX_TOKENS;
}

/**
 * A trivial turn (short ack / one-line command) never needs the full lens —
 * tighten to TRIVIAL_TURN_CAP. A question or a multi-word request is never
 * trivial. A caller that passes NO turnText (legacy shape) gets the default
 * cap, not the tightened one: unknown intent keeps the wider view.
 */
function _isTrivialTurn(text) {
  if (text === undefined || text === null) return false;
  const t = String(text).trim();
  if (!t) return true;
  if (t.length > TRIVIAL_TURN_CHARS) return false;
  if (t.includes("?")) return false;
  if (t.split(/\s+/).filter(Boolean).length > TRIVIAL_TURN_WORDS) return false;
  if (_isContinueCommand(t)) return false; // [w1222] continuation ≠ trivial
  return true;
}

/** The effective lens budget for this turn: min(ACO request, live-view cap). */
function _liveViewBudget(requestedTokens, turnText) {
  const requested = Number(requestedTokens) > 0 ? Number(requestedTokens) : 0;
  const cap = _isTrivialTurn(turnText) ? Math.min(_liveViewMaxTokens(), TRIVIAL_TURN_CAP) : _liveViewMaxTokens();
  return Math.min(requested, cap);
}

function archiveAndBuildCard({ dataDir, topicContext, messages }) {
  const topicId = _topicId(topicContext);
  if (!projection.isProjectionEnabled() || !topicId || !dataDir) {
    return { archived: false, card: null, archive: null };
  }
  const archive = projection.appendToArchive(_root(dataDir), topicId, messages);
  if (!archive.ok) return { archived: false, card: null, archive };
  const rows = projection.readArchive(_root(dataDir), topicId);
  const cardData = cards.buildCard({ topicId, records: rows, startIndex: 0, endIndex: Math.max(0, rows.length - 1) });
  return { archived: true, card: cards.render(cardData), cardData, archive };
}

function projectForTurn({ dataDir, topicContext, budgetTokens, liveMessages, turnText }) {
  const topicId = _topicId(topicContext);
  if (!projection.isProjectionEnabled() || !topicId || !(budgetTokens > 0)) return null;
  // [PORT win#972] Cap the LENS: the ACO budget is what the window could hold,
  // the live-view budget is what a turn should carry. Never inflates a smaller
  // real budget (min), never spends beyond the cap.
  const liveViewBudget = _liveViewBudget(budgetTokens, turnText);

  // [V6 P2 2026-11-09] Source order matters. The in-memory history is the SAME
  // conversation as the archive but is guaranteed COMPLETE — the archive only
  // holds turns appended since P1 shipped, so projecting from it alone would
  // silently DROP everything older than that (a regression, not a feature).
  // Archive stays as the cold-start fallback.
  let rows = null;
  if (Array.isArray(liveMessages) && liveMessages.length > 0) {
    rows = liveMessages
      .map((m) => ({
        ts: typeof m.timestamp === "number" ? m.timestamp : 0,
        role: m.role || "unknown",
        text: projection.textOnly((m && (m.content || m.text)) || ""),
      }))
      .filter((r) => r.text);
  } else if (dataDir) {
    rows = projection.readArchive(_root(dataDir), topicId);
  }
  if (!rows || rows.length === 0) return null;

  const p = projection.project(rows, liveViewBudget);
  // ── FIX (2026-11-12, MISSION-A) ────────────────────────────────────────────
  // This line used to call projection.toMessages(p), a function that has NEVER
  // existed in history-projection.js (its exports: project / renderText /
  // projectStructured / readArchive …). Result: as soon as the archive held a
  // single record, projectForTurn() threw "projection.toMessages is not a
  // function" and the permanent-layer rehydration path was dead code — the
  // archive was written every turn but never actually read back for the model.
  //
  // project() returns tiered records ({ tiers.verbatim|condensed|summary|topic,
  // tokens, totals }); each record is { ts, role, text }. Flatten the tiers and
  // order by ts ascending = the conversation view, oldest first.
  // Same message shape rehydrate() emits — one projection contract, so a caller
  // cannot get a view it can read from one path and not the other.
  return { messages: projection.toMessages(p), tokens: p.tokens, totals: p.totals, archiveRecords: rows.length };
}

function projectLiveHistory({ dataDir, topicContext, acoResult, fallbackHistory, turnText }) {
  const view = projectForTurn({ dataDir, topicContext, budgetTokens: _budgetOf(acoResult), turnText });
  if (!view || !Array.isArray(view.messages) || view.messages.length === 0) return fallbackHistory;
  return view.messages;
}

module.exports = { archiveAndBuildCard, projectForTurn, projectLiveHistory };
