// compact-contract.js — [w1130a] structured emergency compaction
// ─────────────────────────────────────────────────────────────────────────────
// WORKBUDDY LEARN-LIST #1 (research/workbuddy-vs-yoy-deep-comparison.md §J.2).
// What this replaces: at 0.95 real context utilization, agent-run-inner.js
// collapsed history to the last 5 messages (the "amnesia cliff") — the model
// kept talking but lost the task: files touched, errors fixed, pending work.
// What this does instead: a DEDICATED economy-model call produces an 8-section
// structured continuation document (Primary Request / Key Concepts / Files,
// Commands and Code / Errors and Fixes / Problem Solving / All User Messages /
// Pending Tasks / Current Work) wrapped with an ANTI-RE-EXECUTION guard,
// injected as the first message of the turn + a wider recent window (default
// 10 instead of 5).
//
// Guarantees (the "no weakening" contract):
//   - FAIL-CLOSED: any failure — no AI, failed call, invalid sections —
//     returns ok:false and the caller keeps TODAY'S exact cliff behaviour.
//   - OFF-SWITCH: YOY_STRUCTURED_COMPACT=0|off|false restores the cliff.
//   - CACHE: one summary per fold boundary (topicId + last-folded ts + count)
//     so sustained saturation re-bills nothing; cache reuse is marked.
//   - METERING TRUTH (C773 discipline): the caller bills only the chars that
//     actually went to and came back from the provider.
//   - NO WRITE-BACK: history.json is never mutated here — this shapes the
//     CURRENT request only (the archive remains the durable truth, V6).
//   - ZONES UNTOUCHED: steady-state GraduatedSummarizer behaviour is exactly
//     as before; this module only owns the emergency path.

const logger = require("../logger");

// ── 8-section compaction prompt (adapted from the WorkBuddy compaction
// contract; their prompt is plain text — re-shaped for YOY's language rule).
const COMPACTION_PROMPT = [
  "You are compacting a live conversation so work can continue with zero lost state.",
  "Summarize the conversation below into EXACTLY these 8 sections, in this order, with these exact headers:",
  "## 1. Primary Request and Intent",
  "## 2. Key Technical Concepts",
  "## 3. Files, Commands and Code",
  "## 4. Errors and Fixes",
  "## 5. Problem Solving",
  "## 6. All User Messages",
  "## 7. Pending Tasks",
  "## 8. Current Work",
  "Rules:",
  "- Files, Commands and Code: EVERY file path, command, identifier, version, and number mentioned, and what was done with it. Paths verbatim.",
  "- Errors and Fixes: every error or symptom, and the fix that resolved it — or mark it unresolved.",
  "- All User Messages: the user's own messages, near-verbatim, in chronological order — these are the ground truth of intent. Do not paraphrase away specifics.",
  "- Pending Tasks: ONLY work that is actually incomplete.",
  "- Current Work: the precise state of the task in progress — what was just done and the immediate next step.",
  "- Write in the SAME language as the conversation. Never translate.",
  "- Output ONLY the 8 sections. No preamble, no meta-commentary.",
].join("\n");

// Per-message and whole-transcript input caps for the compaction call. The
// economy model must be able to swallow the fold in ONE call; long-tail
// messages keep head+tail (R08-F003: conclusions live at the end), and the
// oldest messages are dropped whole (with a visible marker) before the
// newest ones — pending tasks and current work sit near the end.
const PER_MSG_CAP = 1600;
const PER_MSG_HEAD = 1200;
const TRANSCRIPT_CAP = 240_000;

// Validation probes — the summary must at least carry the continuation spine.
const SECTION_PROBES = [
  "primary request",
  "key technical concepts",
  "files",
  "errors",
  "problem solving",
  "all user messages",
  "pending tasks",
  "current work",
];
const REQUIRED_PROBES = ["pending tasks", "current work"];
const MIN_SUMMARY_CHARS = 300;

// ── fold-boundary cache: topicId → { foldedThroughTs, foldedCount, summaryText } ──
// Sustained saturation fires needsReset on EVERY turn; without this cache the
// same fold would be re-summarised (and re-billed) each turn. The key binds to
// the fold boundary (ts + count of the last folded message): new messages only
// invalidate it when they enter the fold region.
const _summaryCache = new Map();
const SUMMARY_CACHE_MAX = 8;

/** Kill-switch: default ON; YOY_STRUCTURED_COMPACT=0|off|false|no restores the cliff. */
function isStructuredCompactionEnabled() {
  const raw = process.env.YOY_STRUCTURED_COMPACT;
  if (raw === undefined || raw === null) return true;
  const v = String(raw).trim().toLowerCase();
  if (v === "0" || v === "off" || v === "false" || v === "no") return false;
  return true;
}

// [V6 P0-3 lineage] binary/base64 never reaches an AI compressor. Same guard
// shape as graduated-summarizer.textOnly (local copy — that one is not exported).
function _textOnly(s) {
  const str = typeof s === "string" ? s : "";
  if (!str) return "";
  return str
    .replace(/data:[a-z0-9.+/-]+;base64,[A-Za-z0-9+/=\s]{80,}/gi, "[binary attachment omitted]")
    .replace(/[A-Za-z0-9+/]{1500,}={0,2}/g, (m) => (/[+/]/.test(m) ? "[binary attachment omitted]" : m));
}

function _clipMsg(str, cap) {
  if (str.length <= cap) return str;
  const head = str.slice(0, PER_MSG_HEAD);
  const tail = str.slice(-(cap - PER_MSG_HEAD));
  return head + "\n[...middle truncated for compaction...]\n" + tail;
}

/**
 * Render the fold region as a transcript for the compaction call.
 * Newest messages are always kept; overflow drops OLDEST messages whole with
 * a visible count marker. Returns the transcript string.
 */
function renderFoldTranscript(history = [], { perMsgCap = PER_MSG_CAP, transcriptCap = TRANSCRIPT_CAP } = {}) {
  const lines = [];
  let total = 0;
  let dropped = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i] || {};
    const role = m.role === "assistant" ? "assistant" : "user";
    const ts = Number(m.timestamp || m.ts || 0);
    const stamp = Number.isFinite(ts) && ts > 0 ? new Date(ts).toISOString() : "";
    const body = _clipMsg(_textOnly(String(m.content || m.text || "")), perMsgCap);
    const line = "[" + stamp + "] " + role + ": " + body;
    if (total + line.length > transcriptCap && lines.length > 0) {
      dropped = i + 1; // messages 0..i are the ones not included
      break;
    }
    lines.unshift(line);
    total += line.length;
  }
  const header =
    dropped > 0 ? "[... " + dropped + " oldest message(s) omitted to fit the compaction window ...]\n" : "";
  return header + lines.join("\n");
}

/**
 * Validate a compaction summary: must carry the continuation spine
 * (Pending Tasks + Current Work) and at least 4 recognizable sections.
 */
function validateSummary(text) {
  const s = String(text || "").trim();
  if (s.length < MIN_SUMMARY_CHARS) return { ok: false, reason: "too short (" + s.length + " chars)" };
  const low = s.toLowerCase();
  const missingRequired = REQUIRED_PROBES.filter((p) => !low.includes(p));
  if (missingRequired.length) return { ok: false, reason: "missing sections: " + missingRequired.join(", ") };
  const found = SECTION_PROBES.filter((p) => low.includes(p)).length;
  if (found < 4) return { ok: false, reason: "only " + found + "/8 sections recognized" };
  return { ok: true };
}

/**
 * Build the injected summary pseudo-message (user-role) with the
 * <conversation_history_summary> wrapper and the anti-re-execution guard.
 */
function buildSummaryMessage(summaryText, meta = {}) {
  const spanFrom = Number(meta.spanFrom || 0);
  const spanTo = Number(meta.spanTo || 0);
  const span =
    spanFrom > 0 && spanTo > 0
      ? " (" + new Date(spanFrom).toISOString() + " → " + new Date(spanTo).toISOString() + ")"
      : "";
  const reason = meta.reason || "context saturation";
  const content = [
    "<conversation_history_summary>",
    "[Compaction " +
      new Date().toISOString() +
      ": folded " +
      (meta.foldedCount || 0) +
      " message(s)" +
      span +
      ", reason: " +
      reason +
      "]",
    "",
    String(summaryText || "").trim(),
    "",
    "</conversation_history_summary>",
    'IMPORTANT: The tasks described in this summary are ALREADY COMPLETED unless they are listed under "Pending Tasks". DO NOT re-run or re-execute completed work. Continue from "Current Work".',
  ].join("\n");
  return { role: "user", content, _structuredCompaction: true };
}

/** Char-weighted size of a message (same calibration as ACO's trimmer). */
function _msgWeight(m) {
  try {
    return require("./aco")._weightedChars((m && (m.content || m.text)) || "") + 40;
  } catch (_) {
    return String((m && (m.content || m.text)) || "").length + 40;
  }
}

/**
 * Trim the recent window oldest-first to a char budget so the compacted
 * request still fits. Never returns fewer than 1 message; floor leaves a
 * minimum of recent context even under a tiny budget (better a full attempt
 * than an empty history — same trade the cliff makes with 5).
 */
function _trimRecent(recent, maxChars) {
  if (!Array.isArray(recent) || recent.length === 0) return recent;
  if (!Number.isFinite(maxChars) || maxChars <= 0) return recent;
  const floorChars = 8000;
  const effective = Math.max(maxChars, floorChars);
  let total = 0;
  for (const m of recent) total += _msgWeight(m);
  let start = 0;
  while (start < recent.length - 1 && total > effective) {
    total -= _msgWeight(recent[start]);
    start++;
  }
  return start > 0 ? recent.slice(start) : recent;
}

/**
 * Structured emergency compaction orchestrator.
 *
 * @param {object} params
 * @param {object} [params.summarizer]   GraduatedSummarizer instance (seam for the generative call)
 * @param {Array}  [params.history]      cleanHistory (oldest first)
 * @param {number} [params.keepRecent]   messages kept verbatim after the fold (default 10)
 * @param {string} [params.topicId]      topic id — REQUIRED for cache reuse (no topic = no cache)
 * @param {string} [params.reason]       reset reason for the wrapper note
 * @param {number} [params.maxTokens]    compaction call output budget (default 2400)
 * @param {number} [params.maxRecentChars] char budget for the recent window (acoResult.maxHistoryChars)
 * @returns {Promise<{ok:boolean, reason?:string, summaryMessage?:object, recent?:Array, foldedCount?:number, cached?:boolean, usage?:{inputChars:number, outputChars:number}}>}
 */
async function structuredEmergencyCompaction({
  summarizer = null,
  history = [],
  keepRecent = 10,
  topicId = "",
  reason = "",
  maxTokens = 2400,
  maxRecentChars = Infinity,
} = {}) {
  try {
    if (!isStructuredCompactionEnabled()) {
      return { ok: false, reason: "disabled (YOY_STRUCTURED_COMPACT=0)" };
    }
    if (!Array.isArray(history) || history.length <= keepRecent) {
      return { ok: false, reason: "nothing to fold" };
    }
    if (!summarizer || typeof summarizer.generateCompactionText !== "function") {
      return { ok: false, reason: "no summarizer (AI unavailable)" };
    }

    const fold = history.slice(0, history.length - keepRecent);
    const rawRecent = history.slice(-keepRecent);
    const lastFolded = fold[fold.length - 1] || {};
    const foldThroughTs = Number(lastFolded.timestamp || lastFolded.ts || 0);

    const cacheKey = topicId || null;
    let cached = false;
    let summaryText = null;
    let usage = null;

    if (cacheKey) {
      const entry = _summaryCache.get(cacheKey);
      if (entry && entry.foldedThroughTs === foldThroughTs && entry.foldedCount === fold.length) {
        summaryText = entry.summaryText;
        cached = true;
      }
    }

    if (!cached) {
      const transcript = renderFoldTranscript(fold);
      const raw = await summarizer.generateCompactionText(COMPACTION_PROMPT, transcript, { maxTokens });
      if (!raw || !String(raw).trim()) {
        return { ok: false, reason: "empty compaction output" };
      }
      const check = validateSummary(raw);
      if (!check.ok) {
        return { ok: false, reason: "invalid summary: " + check.reason };
      }
      summaryText = String(raw).trim();
      usage = { inputChars: transcript.length, outputChars: summaryText.length };
      if (cacheKey) {
        if (_summaryCache.size >= SUMMARY_CACHE_MAX) {
          _summaryCache.delete(_summaryCache.keys().next().value);
        }
        _summaryCache.set(cacheKey, {
          foldedThroughTs: foldThroughTs,
          foldedCount: fold.length,
          summaryText,
          createdAt: Date.now(),
        });
      }
    }

    const summaryMessage = buildSummaryMessage(summaryText, {
      foldedCount: fold.length,
      spanFrom: fold[0]?.timestamp || fold[0]?.ts,
      spanTo: foldThroughTs,
      reason,
    });

    // Keep the compacted request within the ACO char budget: trim the recent
    // window oldest-first, reserving room for the summary block itself.
    const recentBudget =
      Number.isFinite(maxRecentChars) && maxRecentChars > 0
        ? Math.max(maxRecentChars - _msgWeight(summaryMessage) - 1000, 8000)
        : Infinity;
    const recent = _trimRecent(rawRecent, recentBudget);

    return { ok: true, summaryMessage, recent, foldedCount: fold.length, cached, usage };
  } catch (err) {
    return { ok: false, reason: err?.message || String(err) };
  }
}

/** Test seam: reset the fold-boundary cache between tests. */
function __resetCompactionCacheForTest() {
  _summaryCache.clear();
}

function __compactionCacheSizeForTest() {
  return _summaryCache.size;
}


/**
 * [win-sync w1130a] Mac adapter — ONE call from agent-run-inner (its line ratchet is 960), with today's cliff as
 * the fail-closed fallback. Windows inlined this block; here the host must stay thin, so the whole decision lives
 * in this module and the host just awaits an array.
 *
 * Billing follows the gs-history-compression lesson: record ONLY what actually went to the provider and came
 * back (the /2.5 char estimate is the same one that path uses), fire-and-forget, never blocking the turn.
 *
 * @param {object} agent - the ToolExecutor/agent (needs _getTokenBudget for billing; optional)
 * @param {object} acoResult - { needsReset, resetReason, maxHistoryChars, budgetChars }
 * @param {Array} history - cleanHistory
 * @returns {Promise<Array>} the replacement history (never throws)
 */
async function applyEmergencyCompaction(agent, acoResult, history) {
  const CLIFF = () => (Array.isArray(history) ? history.slice(-5) : []);
  try {
    const { graduatedSummarizer } = require("./graduated-summarizer");
    const res = await structuredEmergencyCompaction({
      summarizer: graduatedSummarizer,
      history,
      keepRecent: 10,
      reason: (acoResult && acoResult.resetReason) || "context saturation",
      maxRecentChars:
        (acoResult && (acoResult.maxHistoryChars || acoResult.budgetChars)) || Infinity,
    });
    if (!res || !res.ok) return CLIFF();
    logger.info(
      `[ACO][compact] structured summary: folded ${res.foldedCount} + kept ${res.recent.length} recent (cached=${res.cached})` +
        (res.usage ? ` | spend ${res.usage.inputChars}\u2192${res.usage.outputChars} chars` : ""),
    );
    if (res.usage && agent && typeof agent._getTokenBudget === "function") {
      const tokens = Math.ceil((res.usage.inputChars + res.usage.outputChars) / 2.5);
      if (tokens > 0) {
        agent
          ._getTokenBudget()
          .then((b) => (b ? b.recordUsage(tokens, res.usage.model || "summarizer", "structured_compaction", { requestClass: "internal" }) : null))
          .catch((e) => logger.debug("[ACO][compact] usage record skipped: " + (e && e.message)));
      }
    }
    return [res.summaryMessage, ...res.recent];
  } catch (e) {
    logger.debug("[ACO][compact] fail-closed to cliff: " + (e && e.message));
    return CLIFF();
  }
}

/**
 * [win-sync w1130a] Host-thin entry: the whole decision — no reset, structured fold, or cliff — lives here so
 * agent-run-inner stays inside its line ratchet.
 * @param {{needsReset:boolean}} acoResult
 * @param {Array} history
 * @param {object} agent
 * @returns {Promise<Array>}
 */
async function resolveHistory(acoResult, history, agent) {
  if (!acoResult || !acoResult.needsReset) return history;
  return applyEmergencyCompaction(agent, acoResult, history);
}

module.exports = {
  COMPACTION_PROMPT,
  applyEmergencyCompaction,
  resolveHistory,
  structuredEmergencyCompaction,
  isStructuredCompactionEnabled,
  renderFoldTranscript,
  validateSummary,
  buildSummaryMessage,
  __resetCompactionCacheForTest,
  __compactionCacheSizeForTest,
};
