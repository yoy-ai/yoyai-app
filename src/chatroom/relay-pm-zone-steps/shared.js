/**
 * relay-pm-zone-steps/shared.js — COMPLEXITY BATCH 4 c2 (queue row 7.8
 * src/chatroom/pm-run-zone-c2). Single owner for the seven mechanisms the
 * batch-4 c1/c3 carves left duplicated byte-verbatim between execute.js
 * (runAttachmentZone, cognitive complexity 72) and resolve-route.js
 * (runTextZone, 51): security-config apply, YAR request literal, trim-marker
 * detect + notice send, stream-done flush (rich + error shapes), ACO
 * real-token utilization, thinking delivery.
 *
 * Documented transforms (family doctrine, c1/c2/c3 precedent):
 *  - dedent to top-level depth; `this` relay arrives as first arg `relay`
 *    (plain fns, seams pass `this` through)
 *  - trim-notice chunk carries the topicId field (execute's copy had it,
 *    resolve-route's lacked it — unified on the superset; receivers
 *    destructure known fields, additive key is inert)
 *  - attachment happy lane keeps its original NO-reset shape via
 *    opts.reset === false (error lane + text lane reset, as before)
 *  - ctx getters (ctx._yarEverStreamed/ctx._yarStreamDone/ctx._yarStreamSent) keep
 *    live host reads; resets route back via ctx._resetYarStreamDone()
 * r65 G1 sha256 + G2/G6 census re-measured in the same PR; tier2 concat
 * widened to include this file. RELAY_PM_RUN geometry untouched (the part
 * file is unchanged this commit).
 */
"use strict";

const logger = require("../../runtime/logger");
const { BrowserWindow } = require("electron");
const { toStreamDoneText } = require("../stream-done-text");

/**
 * Desktop window list — the electron BINDING may be absent.
 *
 * The optional chain on the getter guarded the METHOD, not the BINDING. Where
 * electron is stubbed or absent (unit runs, headless tooling) the destructured
 * binding above is `undefined`, so the member access throws BEFORE the optional
 * chain is reached: "Cannot read properties of undefined (reading
 * 'getAllWindows')". Optional chaining cannot rescue an undefined base object.
 *
 * One owner for this dereference; all four callers go through here.
 */
function allWindows() {
  if (!BrowserWindow) return [];
  return BrowserWindow.getAllWindows?.() || [];
}

/** YAR config refresh with live security config — one owner (was 2 copies). */
function applySecurityConfig(relay, ctx) {
  const _secCfg = relay._loadSecurityConfig() || {};
  relay.yar.updateConfig({
    ...ctx._yarConfig,
    enhancements: _secCfg.enhancements || ctx._yarConfig?.enhancements || {},
    security: _secCfg, // pass full security config so ToolExecutor reads shell/blockedPaths
  });
}

/** Shared YAR run() request literal — one owner (was 2 copies). */
function buildYarRequest(relay, channelName, messageData, ctx, _yarContextPct, attachments) {
  const _cleanedUserText = ctx._cleanedUserText;
  return {
    text: ctx._semanticContextHint
      ? `[Context hint: ${ctx._semanticContextHint}]

${_cleanedUserText}`
      : _cleanedUserText,
    attachments: attachments || [],
    history: ctx._requestHistoryRef || relay.history || [],
    topicContext: ctx._requestTopicContext, // TOPIC ISOLATION: request-bound topic for system prompt
    threadId: ctx._requestTopicContext?.id || relay.currentTopicId || null, // Tier 2: per-thread token attribution
    source: channelName,
    onStream: ctx._yarOnStream,
    onStep: ctx._yarOnStep,
    thinkDepth: relay._clampThinkDepth(messageData.thinkDepth || 0),
    deepThinking: messageData.deepThinking || false, // [Smart Clarify]
    contextProfile: messageData.contextProfile || "balanced",
    contextUtilization: _yarContextPct || 0, // ACO: real token utilization
    compressionTier: ctx._yarContextTier || "full", // ACO: compression tier
  };
}

/**
 * Desktop trim/timeout notice detect — one owner (was 2 copies).
 * When streaming happened, the desktop already has all the raw chunks.
 * But if agent.js truncated the response (legacy) or hit the task timeout,
 * the trim/timeout notice only exists in result.content — which the desktop
 * never sees because it already got the chunks. The notice goes out as a
 * final stream-chunk (sendTrimNotice) so the user knows to say "continue".
 */
function findTrimMarker(result, ctx) {
  return result?.content && ctx._yarEverStreamed
    ? result.content.match(/\*…response trimmed — ask me to continue if needed\.\*/) ||
        result.content.match(/⏱ \*Task hit the.*limit/) ||
        result.content.match(/⏱ This task hit the.*time limit/)
    : null;
}

/** Trim-notice sender — owner (was 2 copies). The stream-done gate stays at
 *  the call site so each lane keeps its pinned census shape
 *  (`if (_attTrimMarker && ctx._yarStreamDone)` / `if (_trimMarker …)`). */
function sendTrimNotice(marker, ctx) {
  const _tw = allWindows();
  if (_tw.length > 0) {
    _tw[0].webContents.send("stream-chunk", {
      streamId: ctx._yarStreamId,
      topicId: ctx._requestTopicId,
      chunk: "\n\n" + marker[0],
      isFirst: false,
    });
  }
}

/** Rich stream-done payload (text lane) — shape owner (was inline). */
function buildStreamDonePayload(yarResult, ctx, _yarContextPct) {
  const _payload = {
    streamId: ctx._yarStreamId,
    responseId: ctx._yarResponseId,
    model: yarResult?.model || null,
    provider: yarResult?.provider || null,
    latencyMs: Date.now() - ctx._yarT0,
    usage: yarResult?.usage || null,
    streamComplete: yarResult?.stream_complete,
    streamStatus: yarResult?.stream_status,
    isSmartRouted: yarResult?.isSmartRouted || false,
    topicId: ctx._requestTopicId,
    routeComplexity: yarResult?.routeComplexity || null,
    contextUtilization: _yarContextPct || 0, // ACO: real utilization for UI bar
  };
  // [2026-12-16 Charles — Fay 01:37 / 10:03, "no reply, no error"] A turn that never streamed ONE
  // text chunk (a provider error delivered as text, a failure narration, a tools-only turn) used to
  // close its stream with no text in this payload. The renderer's no-bubble rescue therefore never
  // fired (it needs text), stream-done still marked the responseId as "shown", and the desktop
  // broadcast of the real final text was deduplicated away in onNewChat — the user saw a blank,
  // stuck view and the reply only reappeared after a reload. Hand the final text over exactly when
  // nothing was streamed; the normal streamed path is byte-for-byte unchanged (payload has no fullText,
  // as before). Normalised through the boundary owner (w1130 contract).
  if (!ctx._yarEverStreamed) {
    _payload.fullText = toStreamDoneText(yarResult?.content ?? null);
  }
  return _payload;
}

/**
 * stream-done flush — one owner (was 3 hand-copies: att-done, att-error,
 * text). CRITICAL: Always flush stream-done BEFORE checking content. If
 * result.content is empty (image-only, empty AI reply, etc.) the stream
 * bubble must still be closed — otherwise relay falls to "No AI configured".
 * opts.phoneParity: text lane closes the phone's streaming bubble so the
 * final type:"message" delivery renders fresh (prevents double bubble).
 * opts.topicStatus: attachment lane also broadcasts the sidebar
 * topic:status "result-pending" update (original rode inside the gate).
 * opts.reset === false: attachment happy lane keeps the stream state open
 * (original shape — only the error lane and the text lane reset).
 */
function flushStreamDone(relay, ctx, payload, opts) {
  if (ctx._yarStreamDone) {
    // #4281 rework: single funnel — every zone-steps caller's fullText is
    // boundary-normalised here (idempotent for already-normalised payloads).
    if (payload && "fullText" in payload) {
      payload = { ...payload, fullText: toStreamDoneText(payload.fullText) };
    }
    const _w = allWindows();
    if (_w.length > 0) _w[0].webContents.send("stream-done", payload);
    if (opts?.phoneParity && relay.yoyLinkRef?.sendStreamChunk) {
      relay.yoyLinkRef.sendStreamChunk(null, { streamId: payload.streamId, done: true });
    }
    if (opts?.topicStatus) {
      // Broadcast topic status update for sidebar
      const _tsW = allWindows();
      for (const _w2 of _tsW) {
        _w2.webContents.send("topic:status", { topicId: ctx._requestTopicId, status: "result-pending" });
      }
    }
    if (opts?.reset !== false) ctx._resetYarStreamDone();
  }
}

/**
 * ACO: Update context utilization from ACTUAL API token count — one owner
 * (was 2 copies). OpenClaw uses actual promptTokens from the API response
 * for compaction decisions. YOY was using char-based estimates — now uses
 * real tokens when available. verbose: text lane logs the before/after
 * trail (the attachment lane stayed quiet in the original).
 */
function updateContextUtilization(relay, result, prevPct, verbose) {
  if (result?.usage?.input) {
    const _cw = relay._getContextWindowForModel(result.provider, result.model);
    if (_cw > 0) {
      const _rp = Math.min(0.99, result.usage.input / _cw);
      if (_rp > 0) {
        if (verbose) {
          logger.debug(
            `[ACO] 📊 Real token utilization: ${result.usage.input}/${_cw} = ${Math.round(_rp * 100)}% (was estimated ${Math.round(prevPct * 100)}%)`,
          );
        }
        relay._lastContextPct = _rp;
        return _rp;
      }
    }
  }
  return prevPct;
}

/** Item 5: send thinking content to desktop UI — one owner (was 2 copies). */
function deliverThinking(thinking) {
  if (!thinking?.trim()) return;
  try {
    const _tw = allWindows();
    if (_tw.length > 0) _tw[0].webContents.send("stream-thinking", { thinking });
  } catch (_) {
    if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
  }
}

module.exports = {
  applySecurityConfig,
  buildYarRequest,
  findTrimMarker,
  sendTrimNotice,
  buildStreamDonePayload,
  flushStreamDone,
  updateContextUtilization,
  deliverThinking,
};
