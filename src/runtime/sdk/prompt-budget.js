// prompt-budget.js — keep the outgoing prompt inside the model's real window.
//
// ROOT CAUSE THIS FIXES (2026-11-12, Grace):
//   `runtime/history-cap.js` caps the STORED history file at 2 MB. 2 MB is ~500K
//   tokens — far beyond any model window, so a 1.24 MB topic history passed the
//   storage cap and still blew the model limit on every turn:
//       "Error: AI error: Prompt exceeds max length"  (11x in one file)
//   The failure loop then re-appended its own status text until one assistant
//   message reached 122,838 chars and a single status block appeared 18x.
//
//   The storage cap is not the bug — it exists to bound disk. The missing piece
//   was a cap at the point where history becomes a REQUEST. That is this file.
//
// DESIGN (no retries, no injection, no loops):
//   · pure function, deterministic, zero I/O
//   · ALWAYS keeps every system message (persona/rules)
//   · ALWAYS keeps the newest `keepTail` messages (current turn + tool round)
//   · fills the remaining character budget newest-first
//   · drops whole messages only — never truncates content mid-sentence
//   · returns { messages, dropped, droppedChars, budget } for honest logging
//
// The budget is deliberately conservative: CJK is ~1.5-2 chars/token on most
// tokenisers, so chars/token 3.5 would over-estimate the window. We use 2.5.

const CHARS_PER_TOKEN = 2.5;
const DEFAULT_WINDOW_TOKENS = 131072; // model-agnostic safe floor
const SAFETY_RATIO = 0.55; // leave room for the reply, tools and system prompt growth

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
 * @param {Array<object>} messages
 * @param {{maxChars?:number, windowTokens?:number, keepTail?:number, logger?:object}} [opts]
 */
function applyPromptBudget(messages, opts = {}) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { messages, dropped: 0, droppedChars: 0, budget: 0 };
  }
  const windowTokens =
    Number(opts.windowTokens) > 0
      ? Number(opts.windowTokens)
      : Number(process.env.YOY_MODEL_WINDOW_TOKENS) > 0
        ? Number(process.env.YOY_MODEL_WINDOW_TOKENS)
        : DEFAULT_WINDOW_TOKENS;
  const budget =
    Number(opts.maxChars) > 0
      ? Number(opts.maxChars)
      : Math.floor(windowTokens * CHARS_PER_TOKEN * SAFETY_RATIO);
  const keepTail = Number(opts.keepTail) > 0 ? Number(opts.keepTail) : 8;

  const total = messages.reduce((n, m) => n + _len(m), 0);
  if (total <= budget) {
    return { messages, dropped: 0, droppedChars: 0, budget, total };
  }

  const systemMsgs = [];
  const rest = [];
  for (const m of messages) {
    if (m && m.role === "system") systemMsgs.push(m);
    else rest.push(m);
  }

  let used = systemMsgs.reduce((n, m) => n + _len(m), 0);

  // newest-first fill, but never take more than the tail allowance beyond budget
  const keptReversed = [];
  for (let i = rest.length - 1; i >= 0; i--) {
    const size = _len(rest[i]);
    const isProtectedTail = rest.length - i <= keepTail;
    if (used + size <= budget || isProtectedTail) {
      keptReversed.push(rest[i]);
      used += size;
    } else {
      break; // everything older than this is dropped wholesale
    }
  }
  const kept = keptReversed.reverse();
  const out = [...systemMsgs, ...kept];

  const dropped = messages.length - out.length;
  const droppedChars = total - used;
  if (dropped > 0 && opts.logger && typeof opts.logger.warn === "function") {
    opts.logger.warn(
      `[PromptBudget] dropped ${dropped} oldest message(s) (~${droppedChars} chars) to fit ` +
        `budget ${budget} chars (window ${windowTokens} tok); kept ${out.length}/${messages.length}`,
    );
  }
  return { messages: dropped > 0 ? out : messages, dropped, droppedChars, budget, total };
}

module.exports = { applyPromptBudget, CHARS_PER_TOKEN, DEFAULT_WINDOW_TOKENS, SAFETY_RATIO };
