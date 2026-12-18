"use strict";
/**
 * [P3-145 2026-11-01] A tool that FAILED is not a tool that is still RUNNING.
 *
 * The fullStream loop in agent.js keeps a two-tier stall watchdog fed by
 * `_toolRunning` (progress-watchdog.js): 240 s of silence while waiting on the
 * model, 600 s while a tool is executing. `tool-call` increments the counter and
 * `tool-result` decrements it — and NOTHING ELSE does.
 *
 * AI SDK v6 (locked 6.0.141) does not always emit `tool-result` after a
 * `tool-call`. Its TextStreamPart union has three siblings that settle a tool
 * call, and the loop matched exactly one of them:
 *
 *   tool-result          execute() returned            → decrements (handled)
 *   tool-error           execute() threw, or the model
 *                        called a tool that does not
 *                        exist (NoSuchToolError)        → LEAK (no case)
 *   tool-output-denied   output was denied/withheld     → LEAK (no case)
 *
 * Measured, not assumed (scripts in the P3-145 test drive `ai@6.0.141` through
 * `MockLanguageModelV3`, both cases):
 *
 *   1. `execute: async () => { throw new Error("kaboom") }`
 *        → tool-input-start, tool-call, **tool-error: kaboom**, finish-step
 *        → zero `tool-result`
 *   2. a tool call naming an unavailable tool
 *        → tool-input-start, tool-call, **tool-error: NoSuchToolError**, finish-step
 *        → zero `tool-result` (`chunk.error` is the message STRING, not an Error)
 *
 * Consequence of the leak, and why it is a user-visible bug rather than a nit:
 *
 *   • `_toolRunning` never returns to 0, so from the first failed tool onward
 *     every model wait is judged by the 600 s "tool running" tier instead of the
 *     240 s "waiting on model" tier. A genuinely wedged provider — the exact
 *     case the #960 idle tier exists for — now hangs the turn for 10 minutes.
 *   • `tool-call` also CLEARED `_idleTimer`; only a settlement re-arms the 300 s
 *     stream-idle timer. After a `tool-error` that timer stays off until some
 *     other handled chunk arrives, so the run has no 300 s guard either.
 *   • the action ledger keeps the call `pending` until `finalize()` labels it
 *     "Stream ended before tool result arrived" — a false story, and the real
 *     error text is never persisted anywhere.
 *
 * The fix is the twin of P3-143: teach the loop that a failed tool is a
 * settlement, so it re-arms both timers and releases the busy counter, and give
 * the failure a name in the log. No threshold changes, no provider logic.
 *
 * Pure helper, zero deps, so the invariant is testable without booting agent.js.
 */

// Ordered for readability only — membership is what matters.
const SETTLEMENT_CHUNK_TYPES = Object.freeze(["tool-result", "tool-error", "tool-output-denied"]);

const SETTLEMENT_CHUNK_SET = new Set(SETTLEMENT_CHUNK_TYPES);

const MAX_MESSAGE_CHARS = 200;

/**
 * True when `type` is an AI SDK v6 chunk that SETTLES a tool call. Every one of
 * these must release `_toolRunning` and re-arm the stall timers, otherwise a
 * single failed tool silences the short tier for the rest of the run.
 *
 * @param {*} type chunk.type from result.fullStream
 * @returns {boolean}
 */
function isToolSettlementChunk(type) {
  return typeof type === "string" && SETTLEMENT_CHUNK_SET.has(type);
}

/**
 * Turn a `tool-error` chunk into a one-line, log-safe description.
 *
 * `chunk.error` is whatever the SDK/provider put there: an Error (execute threw),
 * a bare message string (NoSuchToolError, measured above), a plain object, or
 * nothing at all. `util.inspect` is used instead of `JSON.stringify` because a
 * circular error object would throw — and a helper that throws inside the stream
 * loop would turn a bad tool call into a dead run.
 *
 * @param {*} chunk tool-error part from result.fullStream
 * @returns {{toolName: string, message: string, truncated: boolean, errorName: string}}
 */
function describeToolFailure(chunk) {
  const c = chunk && typeof chunk === "object" ? chunk : {};
  const toolName = typeof c.toolName === "string" && c.toolName ? c.toolName : "(unnamed tool)";
  const err = c.error;

  let message = "";
  let errorName = "none";
  if (typeof err === "string") {
    message = err;
    errorName = "string";
  } else if (err && typeof err === "object") {
    errorName = (err.constructor && err.constructor.name) || "object";
    if (typeof err.message === "string" && err.message) message = err.message;
    else if (typeof err.name === "string" && err.name) message = err.name;
    else message = require("util").inspect(err, { depth: 1, breakLength: Infinity });
  } else if (err !== undefined && err !== null) {
    errorName = typeof err;
    message = String(err);
  }

  message = String(message || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!message) message = "(the runtime reported no message)";

  const truncated = message.length > MAX_MESSAGE_CHARS;
  return {
    toolName,
    message: truncated ? message.slice(0, MAX_MESSAGE_CHARS) + "…" : message,
    truncated,
    errorName,
  };
}

module.exports = {
  isToolSettlementChunk,
  describeToolFailure,
  SETTLEMENT_CHUNK_TYPES,
  MAX_MESSAGE_CHARS,
};
