// prompt-budget.js — keep the outgoing prompt inside the model's real window.
//
// ROOT CAUSE THIS FIXES (2026-11-12, Grace):
//   `runtime/history-cap.js` caps the STORED history file at 2 MB. 2 MB is ~500K
//   tokens — far beyond any model window, so a 1.24 MB topic history passed the
//   storage cap and still blew the model limit on every turn:
//       "Error: AI error: Prompt exceeds max length"  (11x in one file)
//
// [2026-12-24 ROOT CAUSE #2, Boss mid-task stops] The budget was measured in
// CHARS with a flat 2.5 chars/token assumption:
//     budget = windowTokens × 2.5 × 0.55  → 1,048,576 × 1.375 = 1,441,792 chars
// Measured live (Brian, Dec 24 05:09): 1,563,430 chars = 835,655 tokens on
// DeepSeek → request 1,229,271 tokens > 1,048,576 window → HTTP 400
// `context_length_exceeded` → the turn died and the user saw "I stopped
// part-way…". Two errors compounded it:
//   (a) CJK/JSON is ~1.1–2.0 chars/token, not 2.5 — the char budget was ~1.8x
//       too generous for exactly the mixed zh/en + tool-JSON history YOY keeps;
//   (b) the protected tail (newest `keepTail` messages) was kept NO MATTER HOW
//       BIG — one large tool result pushed the total past the budget forever.
//
// NOW: the budget is in TOKENS and uses the single CJK-aware estimator
// (./script-weights: 5.0 Latin / 1.1 dense / 2.0 wide chars-per-token, errs
// high on purpose). The tail is capped at TAIL_BUDGET_RATIO of the budget
// (newest message always survives — it is the current turn — but the other
// protected messages only while they fit).
//
// DESIGN (no retries, no injection, no loops):
//   · pure function, deterministic, zero I/O
//   · ALWAYS keeps every system message (persona/rules)
//   · ALWAYS keeps the newest message
//   · fills the remaining token budget newest-first
//   · drops whole messages only — never truncates content mid-sentence
//   · returns { messages, dropped, droppedChars, budget, budgetTokens, totalTokens } for honest logging

const { estimateTextTokens } = require("./script-weights");

const CHARS_PER_TOKEN = 2.5; // legacy exported constant (no longer the budget basis)
const DEFAULT_WINDOW_TOKENS = 131072; // model-agnostic safe floor
// [2026-12-24] 0.55 of the window is the HISTORY budget; the remaining 45% must
// hold the reply (deepseek-flash maxOutput 393,216 = 37.5% of its 1M window) and
// the tool schemas. 0.55 → 576k + 393k = 969k < 1,048,576 ✓.
const SAFETY_RATIO = 0.55;
// The newest `keepTail` messages together may take at most this share of the budget
// (the single newest message is always kept regardless — it is the current turn).
const TAIL_BUDGET_RATIO = 0.6;

function _len(m) {
  const c = m && (m.content !== undefined && m.content !== null ? m.content : m.text);
  if (typeof c === "string") return c.length;
  if (Array.isArray(c)) {
    let n = 0;
    for (const p of c) {
      if (typeof p === "string") n += p.length;
      else if (p && typeof p === "object") n += (p.text || "").length;
    }
    return n;
  }
  // tool_calls / richCards payloads still cost tokens
  if (m && Array.isArray(m.tool_calls)) {
    try {
      return JSON.stringify(m.tool_calls).length;
    } catch (_) {
      return 0;
    }
  }
  return 0;
}

/**
 * Token cost of one message, using the CJK-aware estimator on the serialized
 * message. Serializing errs high (quotes/escapes), which is the safe direction.
 */
function _msgTokens(m) {
  try {
    return estimateTextTokens(JSON.stringify(m));
  } catch (_) {
    return 0;
  }
}

/**
 * @param {Array<object>} messages
 * @param {{maxChars?:number, maxTokens?:number, windowTokens?:number, keepTail?:number, logger?:object}} [opts]
 */
function applyPromptBudget(messages, opts = {}) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { messages, dropped: 0, droppedChars: 0, budget: 0, budgetTokens: 0, totalTokens: 0 };
  }
  const windowTokens =
    Number(opts.windowTokens) > 0
      ? Number(opts.windowTokens)
      : Number(process.env.YOY_MODEL_WINDOW_TOKENS) > 0
        ? Number(process.env.YOY_MODEL_WINDOW_TOKENS)
        : DEFAULT_WINDOW_TOKENS;
  const keepTail = Number(opts.keepTail) > 0 ? Number(opts.keepTail) : 8;

  // Legacy chars budget (explicit maxChars only — tests / old callers).
  const _legacyChars = Number(opts.maxChars) > 0 ? Number(opts.maxChars) : 0;
  const budgetTokens = Number(opts.maxTokens) > 0 ? Number(opts.maxTokens) : Math.floor(windowTokens * SAFETY_RATIO);

  const costOf = _legacyChars > 0 ? _len : _msgTokens;
  const budget = _legacyChars > 0 ? _legacyChars : budgetTokens;
  const total = messages.reduce((n, m) => n + costOf(m), 0);
  const totalTokens = _legacyChars > 0 ? 0 : total;

  if (total <= budget) {
    return { messages, dropped: 0, droppedChars: 0, budget, budgetTokens, total, totalTokens };
  }

  const systemMsgs = [];
  const rest = [];
  for (const m of messages) {
    if (m && m.role === "system") systemMsgs.push(m);
    else rest.push(m);
  }

  let used = systemMsgs.reduce((n, m) => n + costOf(m), 0);
  const tailCap = Math.max(0, Math.floor(budget * TAIL_BUDGET_RATIO));
  let tailUsed = 0;

  // newest-first fill: newest message always kept; other protected-tail messages
  // only while the tail stays inside its cap.
  const keptReversed = [];
  for (let i = rest.length - 1; i >= 0; i--) {
    const size = costOf(rest[i]);
    const isNewest = keptReversed.length === 0;
    const inTail = rest.length - i <= keepTail;
    const fitsBudget = used + size <= budget;
    if (isNewest || (inTail && tailUsed + size <= tailCap && used + size <= budget) || fitsBudget) {
      keptReversed.push(rest[i]);
      used += size;
      if (inTail) tailUsed += size;
    } else {
      break; // everything older than this is dropped wholesale
    }
  }
  const kept = keptReversed.reverse();
  const out = [...systemMsgs, ...kept];

  const dropped = messages.length - out.length;
  const droppedChars = messages.reduce((n, m) => n + _len(m), 0) - out.reduce((n, m) => n + _len(m), 0);
  if (dropped > 0 && opts.logger && typeof opts.logger.warn === "function") {
    opts.logger.warn(
      `[PromptBudget] dropped ${dropped} oldest message(s) to fit budget ${budget}` +
        (_legacyChars > 0 ? " chars" : ` tokens (window ${windowTokens} tok, est ${total} tok)`) +
        `; kept ${out.length}/${messages.length}`,
    );
  }
  return {
    messages: dropped > 0 ? out : messages,
    dropped,
    droppedChars,
    budget,
    budgetTokens,
    total,
    totalTokens,
  };
}

module.exports = {
  applyPromptBudget,
  CHARS_PER_TOKEN,
  DEFAULT_WINDOW_TOKENS,
  SAFETY_RATIO,
  TAIL_BUDGET_RATIO,
};
