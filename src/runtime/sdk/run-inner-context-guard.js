"use strict";
/**
 * run-inner-context-guard.js — [CALL-LEVEL ACO 2026-12-03]
 *
 * ACO runs ONCE per turn; the tool loop then appends each tool result with NO
 * budget re-check, so one heavy curl/file-read can push the turn past the model
 * window and die as "unexpected internal error". This runs inside prepareStep
 * (between every step) and stubs the OLDEST bulky payloads back under the turn's
 * ACO budget. Stubbing content (not dropping messages) keeps roles / tool_call
 * ids / pairing byte-intact. Never touched: system/developer messages, the first
 * user message (the actual request), and the most recent messages.
 * Fail-closed: any error returns null and the caller keeps the original.
 */

const aco = require("./aco");

const STUB_MIN_CHARS = 400; // below this the bookkeeping costs more than it saves
const KEEP_TAIL = 6; // stage 1: keep the live working set byte-identical
const KEEP_FLOOR = 2; // stage 2: relax tail to the last exchange if still over
const TRIGGER_RATIO = 0.92; // leave headroom for system prompt + tool schemas

const STUB_TEXT = (chars, tokens) =>
  `[context-trimmed: ${chars} chars (~${tokens} tokens) elided by the call-level ACO guard to stay inside the model window. Re-run the tool if you need this output again.]`;

/** Weighted (CJK-aware) token estimate for one string. */
function _tokensOf(str) {
  if (!str) return 0;
  try {
    return aco.estimateTokens(aco._weightedChars(str));
  } catch {
    return Math.ceil(str.length / 4);
  }
}

/** Total weighted tokens across all string-content messages (multimodal left alone). */
function _totalTokens(messages) {
  let total = 0;
  for (const m of messages) {
    if (m && typeof m.content === "string") total += _tokensOf(m.content);
  }
  return total;
}

function _isProtectedRole(role) {
  return role === "system" || role === "developer";
}

/** One stubbing pass. Mutates `out` in place. */
function _stubPass({ messages, out, limit, startTokens, tailFloor, firstUser }) {
  let current = startTokens;
  let stubbed = 0;
  const tailStart = Math.max(0, messages.length - tailFloor);

  for (let i = 0; i < messages.length && current > limit; i++) {
    if (i === firstUser) continue; // never touch the original request
    if (i >= tailStart) continue; // never touch the protected tail
    const m = messages[i];
    if (!m || _isProtectedRole(m.role) || typeof m.content !== "string") continue;
    if (m.content.length < STUB_MIN_CHARS) continue;
    if (out[i] !== m) continue; // already stubbed in an earlier pass

    const saved = _tokensOf(m.content);
    out[i] = { ...m, content: STUB_TEXT(m.content.length, saved) };
    current -= saved - _tokensOf(out[i].content);
    stubbed++;
  }

  return { stubbed, tokens: current };
}

/**
 * Pull `messages` back under the ACO budget by stubbing the OLDEST bulky
 * payloads. Returns {changed:true, messages} when it acted, else null.
 */
function guardStepMessages({ messages, contextWindow, contextProfile, stepNumber, logger } = {}) {
  try {
    if (!Array.isArray(messages) || messages.length === 0) return null;

    const win = Number(contextWindow) > 0 ? Number(contextWindow) : 128000;
    const profile = typeof contextProfile === "string" && contextProfile ? contextProfile : "balanced";
    const budget = aco.calculateBudget(win, profile);
    if (!Number.isFinite(budget) || budget <= 0) return null;

    const limit = Math.floor(budget * TRIGGER_RATIO);
    const beforeTokens = _totalTokens(messages);
    if (beforeTokens <= limit) return null; // healthy — leave the turn alone

    let firstUser = -1;
    for (let i = 0; i < messages.length; i++) {
      if (messages[i] && messages[i].role === "user") {
        firstUser = i;
        break;
      }
    }

    const out = messages.slice();

    // Stage 1 — protect the live working set.
    const s1 = _stubPass({ messages, out, limit, startTokens: beforeTokens, tailFloor: KEEP_TAIL, firstUser });

    // Stage 2 — escalate only if stage 1 fell short (e.g. the tail itself is huge).
    let finalTokens = s1.tokens;
    let stubbed = s1.stubbed;
    if (finalTokens > limit && messages.length > KEEP_FLOOR + 1) {
      const s2 = _stubPass({ messages, out, limit, startTokens: finalTokens, tailFloor: KEEP_FLOOR, firstUser });
      stubbed += s2.stubbed;
      finalTokens = s2.tokens;
    }

    if (stubbed === 0) return null;

    if (logger && typeof logger.debug === "function") {
      logger.debug(
        `[CALL-LEVEL ACO] step ${stepNumber ?? "?"} over budget ` +
          `(${beforeTokens} > ${limit} of ${budget} @ ${profile}/${win}) → ` +
          `stubbed ${stubbed} payload(s), now ${finalTokens} tokens`,
      );
    }

    return { changed: true, messages: out };
  } catch (err) {
    if (logger && typeof logger.debug === "function") {
      logger.debug(`[CALL-LEVEL ACO] guard skipped (fail-closed): ${err && err.message}`);
    }
    return null;
  }
}

module.exports = { guardStepMessages };
