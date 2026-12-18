// message-sanitizer.js — make any history safe for strict providers (DeepSeek first
// observed, but the rules below are OpenAI-spec hygiene).
//
// INCIDENT (2026-11-12, Charles — Fay "AI error: bad request"):
//   Fay's DeepSeek calls 400'd repeatedly. Verified root causes by replaying
//   against the live API (tests T6–T13 in /tmp/ds-test3/5.sh):
//     · user/assistant `content: null` with no tool_calls  → 400
//     · duplicate tool response for the same tool_call_id  → 400 (T11)
//     · non-tool message between tool_calls and its tool
//       responses ("insufficient tool messages")            → 400 (T12)
//     · tool response whose call is not in history          → 400 (T9)
//   One malformed entry poisons every later turn because the whole history is
//   resent; failed turns then persist more empty assistant messages, so it
//   self-amplifies (17 consecutive 400s on Fay before this landed).
//
// DESIGN RULES
//   1. Pure + order-preserving where the order is already legal.
//   2. Never rewrites content of kept messages (except: synthesising a stub
//      tool response for an unanswered call — text is additive, never destructive).
//   3. Clean history returns the SAME array reference (callers can rely on it).
//   4. Reads BOTH `content` (SDK wire format) and `text` (YOY persisted format,
//      yoy-link-parts `_addToHistory`) before judging a message empty.
//
// WHAT IT ENFORCES (in one pass):
//   A. drops information-free entries (empty user/system text without
//      attachments; assistant with no text, no tool_calls, no richCards)
//   B. drops tool responses whose originating tool_call is not in the kept
//      history, and duplicate responses for the same tool_call_id
//   C. repairs sequencing: after an assistant tool_calls message, ALL of its
//      tool responses are emitted immediately and contiguously — messages that
//      were interleaved before them (e.g. a user message that arrived mid-run)
//      are re-emitted after the block closes
//   D. synthesises "(no result recorded)" responses for calls that never got
//      one, so "insufficient tool messages" can never happen
//   E. drops duplicate tool_call ids emitted by a later assistant (resume
//      double-append) together with their now-orphaned responses

function sanitizeHistory(messages, logger) {
  if (!Array.isArray(messages) || messages.length === 0) return messages;

  const stats = {
    droppedUser: 0,
    droppedAssistant: 0,
    droppedTool: 0,
    dupToolResponse: 0,
    dupCallId: 0,
    reordered: 0,
    synthesized: 0,
  };
  const ctx = { stats, seenCallIds: new Set(), out: [], pending: null };

  for (const msg of messages) {
    if (!msg || typeof msg !== "object") {
      stats.droppedUser += 1;
      continue;
    }
    const text = _textOf(msg);
    if (msg.role === "user" || msg.role === "system") _handleUserOrSystem(ctx, msg, text);
    else if (msg.role === "assistant") _handleAssistant(ctx, msg, text, _toolCallsOf(msg), logger);
    else if (msg.role === "tool") _handleToolResponse(ctx, msg, msg.tool_call_id || msg.toolCallId);
    // unknown role: keep, but respect open tool blocks
    else _holdOrEmit(ctx, msg);
  }
  _flushPending(ctx, logger);

  const droppedTotal =
    stats.droppedUser + stats.droppedAssistant + stats.droppedTool + stats.dupToolResponse + stats.dupCallId;
  const touched = droppedTotal + stats.reordered + stats.synthesized + (stats.cardPlaceholder || 0);
  if (touched > 0 && logger && typeof logger.debug === "function") {
    _logRepair(stats, droppedTotal, ctx.out, messages, logger);
  }
  return touched > 0 ? ctx.out : messages;
}

// Hold a message until the open tool block closes (rule C), else emit in order.
function _holdOrEmit(ctx, msg) {
  if (ctx.pending) ctx.pending.buffered.push(msg);
  else ctx.out.push(msg);
}

function _flushPending(ctx, logger) {
  const p = ctx.pending;
  if (!p) return;
  ctx.out.push(p.assistant, ...p.responses);
  for (const id of p.callIds) {
    // unanswered call -> synthesize so the pair is always complete (rule D)
    ctx.out.push({ role: "tool", tool_call_id: id, content: "(no result recorded)" });
    ctx.stats.synthesized += 1;
    if (logger && typeof logger.warn === "function") {
      logger.warn(`[SDK:Sanitizer] synthesized missing tool response for call ${id}`);
    }
  }
  for (const b of p.buffered) {
    ctx.stats.reordered += 1;
    ctx.out.push(b);
  }
  ctx.pending = null;
}

function _handleUserOrSystem(ctx, msg, text) {
  if (!text && !_hasPayload(msg)) {
    ctx.stats.droppedUser += 1;
    return;
  }
  _holdOrEmit(ctx, msg);
}

function _handleAssistant(ctx, msg, text, toolCalls, logger) {
  if (!text && toolCalls.length === 0 && !msg.richCards) {
    ctx.stats.droppedAssistant += 1;
    return;
  }
  if (!text && toolCalls.length === 0 && msg.richCards) {
    // card-only assistant entry (persisted for the UI). On the wire it must
    // still carry text or DeepSeek rejects it — emit a placeholder clone.
    _flushPending(ctx, logger);
    ctx.out.push({ role: "assistant", content: "[sent a card/attachment]" });
    ctx.stats.cardPlaceholder = (ctx.stats.cardPlaceholder || 0) + 1;
    return;
  }
  if (toolCalls.length === 0) {
    _flushPending(ctx, logger);
    ctx.out.push(msg);
    return;
  }
  _beginToolBlock(ctx, msg, text, toolCalls, logger);
}

function _beginToolBlock(ctx, msg, text, toolCalls, logger) {
  // de-duplicate call ids (rule E); an assistant left with zero unique calls
  // but carrying text is still a normal assistant message
  const kept = [];
  for (const tc of toolCalls) {
    const id = tc?.id;
    if (id && ctx.seenCallIds.has(id)) {
      ctx.stats.dupCallId += 1;
      continue;
    }
    if (id) ctx.seenCallIds.add(id);
    kept.push(tc);
  }
  if (kept.length === 0) {
    if (!text) {
      ctx.stats.droppedAssistant += 1;
      return;
    }
    _flushPending(ctx, logger);
    const clone = Object.assign({}, msg);
    delete clone.tool_calls;
    delete clone.toolCalls;
    ctx.out.push(clone);
    return;
  }
  _flushPending(ctx, logger); // a new tool block always closes the previous one
  let assistantMsg = msg;
  if (kept.length !== toolCalls.length) {
    assistantMsg = Object.assign({}, msg);
    if (msg.tool_calls) assistantMsg.tool_calls = kept;
    if (msg.toolCalls) assistantMsg.toolCalls = kept;
  }
  ctx.pending = {
    assistant: assistantMsg,
    callIds: new Set(kept.filter((t) => t.id).map((t) => t.id)),
    responses: [],
    buffered: [],
  };
}

function _handleToolResponse(ctx, msg, toolCallId) {
  const p = ctx.pending;
  if (p && toolCallId && p.callIds.has(toolCallId)) {
    p.responses.push(msg);
    p.callIds.delete(toolCallId);
  } else if (p && p.callIds.size === 0 && toolCallId) {
    // response for an id we already answered inside this block -> duplicate
    ctx.stats.dupToolResponse += 1;
  } else {
    ctx.stats.droppedTool += 1; // orphan (its assistant is not adjacent/kept)
  }
}

function _logRepair(stats, droppedTotal, out, messages, logger) {
  logger.debug(
    `[SDK:Sanitizer] repaired history: dropped=${droppedTotal} ` +
      `(user_empty=${stats.droppedUser} assistant_empty=${stats.droppedAssistant} ` +
      `orphan_tool=${stats.droppedTool} dup_response=${stats.dupToolResponse} dup_call=${stats.dupCallId}) ` +
      `reordered=${stats.reordered} synthesized=${stats.synthesized} card_placeholder=${stats.cardPlaceholder || 0} ` +
      `(kept ${out.length}/${messages.length})`,
  );
}
function _textOf(msg) {
  // YOY persists `text`; the SDK wire format uses `content`. Read both and
  // prefer whichever carries text (2026-11-12 lesson: checking only `content`
  // misjudged every persisted entry as empty).
  const c = msg.content;
  if ((c === undefined || c === null || c === "") && typeof msg.text === "string") {
    return msg.text.trim();
  }
  if (typeof c === "string") return c.trim();
  if (Array.isArray(c)) {
    let s = "";
    for (const part of c) {
      if (typeof part === "string") s += part;
      else if (part && typeof part === "object") s += part.text || part.content || "";
    }
    return s.trim();
  }
  return "";
}

function _toolCallsOf(msg) {
  const tc = msg.tool_calls || msg.toolCalls;
  return Array.isArray(tc) ? tc : [];
}

function _hasPayload(msg) {
  return Boolean(
    (Array.isArray(msg.experimental_attachments) && msg.experimental_attachments.length > 0) ||
      (Array.isArray(msg.attachments) && msg.attachments.length > 0) ||
      (Array.isArray(msg.parts) && msg.parts.length > 0) ||
      (Array.isArray(msg.richCards) && msg.richCards.length > 0),
  );
}

module.exports = { sanitizeHistory };
