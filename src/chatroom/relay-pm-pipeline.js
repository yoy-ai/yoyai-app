/**
 * relay-pm-pipeline.js
 * Z2 AI pipeline tail (P9-P10) extracted from _processMessage (AME C60,
 * split spec step 3: AME/specs/relay-processmessage-split-spec.md).
 *
 * Byte-verbatim migration of relay.js L4524-5134 @ git pin 3e1eb215
 * (611 lines / 31,024B / sha256 24ab3d21ae161208…):
 *   P9  L4524 engine run ("USE AI ENGINE v1.0") — aiResponse / engineResult /
 *       didStream decls, attachment manifest, engine call, streaming
 *       consumption, key failover ladder, YAR real-context-% update
 *   P10 L4954 reply assembly ("let syncPhoneResponse = aiResponse;") —
 *       phone-media/image/video CDN rewrite fan-out, session summary,
 *       attachment-ledger persistence, history push, tail object
 *       { success, reply, latencyMs, toolCalls, failovers, contextStats }
 *
 * Contract (AST-verified C60; r61 G4 froze the 9-name P10 subset — this is
 * the full P9+P10 superset): params channelName + messageData; ctx carries
 * 13 try-scope locals declared in P1-P8 — aiName, _promptTokens, _ledgerDir,
 * _topicLedgerBase, normalizedAttachments, routePlan, allKeys,
 * fullSystemPrompt, preflight, _requestHistoryRef, _requestTopicId,
 * _cleanedUserText. _requestHistoryRef is SHARED array identity (in-place
 * push — no write-back needed). The mid-zone _yarContextPct write (L4635)
 * has zero post-zone readers — omitted from ctx. Zone ends with an
 * UNCONDITIONAL return of the tail object (L5125) or throws; caller
 * forwards non-undefined results (C57 undefined fall-through contract).
 *
 * Family pattern: applyPmPipelineMethods(proto) mixin
 * (C57 pm-intercept / C58 pm-routing sibling).
 */

const chatroomFs = require("./chatroom-fs");
const logger = require("../runtime/logger");
const path = require("path");
const fs = require("fs");
const { BrowserWindow } = require("electron");
const { buildAttachmentManifest } = require("./attachment-registry");
const { saveLedger } = require("./attachment-ledger");
const { buildAssetHandleSnapshot } = require("./relay-helpers");
const { createStreamSmoother, compactHistoryForEngine } = require("../ai/engine-helpers");
const { applyPmPhonesyncFamilyMethods } = require("./relay-pm-phonesync-family.js"); // AME C651 phone-sync band split
const { applyPmErrorhumanizeFamilyMethods, isPmHumanizedError } = require("./relay-pm-errorhumanize-family.js"); // AME C652 error-humanize band split; isPmHumanizedError = single owner for "is this text a humanised failure surface?" (§8 log + §9 verdict)
const { applyPmMemoryupdateFamilyMethods } = require("./relay-pm-memoryupdate-family.js"); // AME C653 working-memory band split
const { applyPmDesktopuiFamilyMethods } = require("./relay-pm-desktopui-family.js"); // AME C657 desktop-ui band split
const { runLegacyFallback } = require("./relay-pm-steps/legacy-fallback.js"); // row 8.0 legacy-fallback band split (beat 2113 known-good, split so no half >30)
const {
  _swallowWarn,
  recordEngineUsage,
  injectToolMedia,
  applyOqePolish,
  sendStreamDone,
  persistTurnAttachments,
} = require("./relay-pm-steps/ai-pipeline-bands.js"); // row 5.5 band split (CC 161 -> 30)


/**
 * Apply the Z2 AI pipeline tail to ChatroomRelay prototype.
 * @param {object} proto - ChatroomRelay.prototype
 */
/**
 * emptyTurnVerdict — one owner for "is this blank answer a success?".
 *
 * WHY: when every provider failed (most often a local model that is not installed -> 404) the pipeline used to return
 * {success:true, response:""}. The UI drew an empty assistant card and saved it; the caller could not tell a silent
 * failure from a real turn. Extracted so the decision is unit-testable without booting the whole pipeline.
 */
function emptyTurnVerdict(responseText, engineResult) {
  const text = typeof responseText === "string" ? responseText : "";
  const failovers = (engineResult && engineResult.failovers) || [];
  if (text.trim()) return { isEmpty: false, error: null };
  const firstErr = failovers.find((f) => f && f.error)?.error || engineResult?.error || null;
  return { isEmpty: true, error: firstErr };
}

function applyPmPipelineMethods(proto) {
  /**
   * AI pipeline tail (P9-P10): engine run + reply assembly + persistence.
   * Always returns the _processMessage tail object (never undefined).
   * @param {string} channelName
   * @param {object} messageData
   * @param {object} ctx - 13 inbound try-scope locals (see file header)
   */
  applyPmPhonesyncFamilyMethods(proto); // AME C651
  applyPmErrorhumanizeFamilyMethods(proto); // AME C652
  applyPmMemoryupdateFamilyMethods(proto); // AME C653
  applyPmDesktopuiFamilyMethods(proto); // AME C657
  proto._pmAiPipeline = async function (channelName, messageData, ctx) {
    const aiName = ctx.aiName;
    const _promptTokens = ctx._promptTokens;
    const _ledgerDir = ctx._ledgerDir;
    const _topicLedgerBase = ctx._topicLedgerBase;
    const normalizedAttachments = ctx.normalizedAttachments;
    const routePlan = ctx.routePlan;
    const allKeys = ctx.allKeys;
    const fullSystemPrompt = ctx.fullSystemPrompt;
    const preflight = ctx.preflight;
    const _requestHistoryRef = ctx._requestHistoryRef;
    const _requestTopicId = ctx._requestTopicId;
    const _cleanedUserText = ctx._cleanedUserText;
    // --- USE AI ENGINE v1.0 (with legacy fallback) ---
    let aiResponse = null;
    let engineResult = null;
    let didStream = false;

    // [FIX 2026-09-15] `currentStateDirectAnswer` was never declared or assigned →
    // direct ReferenceError on EVERY message, killing the whole reply path.
    const currentStateDirectAnswer = this._currentStateDirectAnswer || null;
    if (currentStateDirectAnswer) {
      aiResponse = this._sanitizeResponse(currentStateDirectAnswer);
    } else if (this.aiEngine) {
      // Update security config fresh
      this.aiEngine.setSecurityConfig(this._loadSecurityConfig());
      if (this.toolExecutor) this.aiEngine.setToolExecutor(this.toolExecutor);

      // Enable streaming: send chunks to Desktop UI in real-time
      // C122: reuse the turn's YAR streamId when present — renderer's
      // streamId-keyed dedup then treats these chunks as the same delivery.
      const streamId = ctx._yarStreamId || Date.now().toString();
      // [u5 B2 — m-64380a85] Coalesce token deltas into ~30ms frames before
      // the IPC send. Reasoning models emit hundreds of tiny deltas per
      // second; the old per-delta webContents.send flooded the renderer with
      // hundreds of IPC messages/sec (visible stutter). The FIRST frame
      // still emits immediately — time-to-first-token is unchanged.
      const _smoother = createStreamSmoother((frameText, isFirst) => {
        const windows = BrowserWindow.getAllWindows?.() || [];
        if (windows.length > 0) {
          windows[0].webContents.send("stream-chunk", {
            streamId,
            chunk: frameText,
            isFirst,
          });
        }
      });
      // v1.5.84: Prompt leakage prevention - buffer and sanitize stream chunks
      let _streamBuffer = "";
      let _thinkTagOpen = false;
      this.aiEngine.onStream = (chunk) => {
        try {
          didStream = true;

          // C122 (one turn, one bubble): YAR already painted this turn —
          // swallow engine chunks. Renderer keeps the YAR bubble; stream-done
          // below still carries the turn's responseId so nothing re-renders.
          if (ctx._yarEverStreamed) {
            return;
          }

          // Buffer the chunk to handle <think> tags that may span multiple chunks
          _streamBuffer += chunk;

          // Strip complete <think>...</think> blocks (MiniMax reasoning tokens)
          _streamBuffer = _streamBuffer.replace(/<think>[\s\S]*?<\/think>\s*/g, "");

          // Check if we're inside an incomplete <think> tag
          const thinkOpenIdx = _streamBuffer.lastIndexOf("<think>");
          const thinkCloseIdx = _streamBuffer.lastIndexOf("</think>");

          let safeText;
          if (thinkOpenIdx > thinkCloseIdx) {
            // Incomplete <think> tag - send only text before it, buffer the rest
            safeText = _streamBuffer.substring(0, thinkOpenIdx);
            _streamBuffer = _streamBuffer.substring(thinkOpenIdx);
            _thinkTagOpen = true;
          } else {
            safeText = _streamBuffer;
            _streamBuffer = "";
            _thinkTagOpen = false;
          }

          // Don't send empty chunks
          if (!safeText || safeText.length === 0) return;

          // [u5 B2 — m-64380a85] frame-coalesced send (see _smoother above)
          _smoother.push(safeText);
        } catch (e) {
          // A dropped chunk silently truncates the visible reply; the repair
          // question "why did it truncate" needs a trail. Log only, no retry.
          _swallowWarn("stream-chunk-send", e);
        }
      };

      // Build conversation history for engine
      // v1.5.92: Exclude the CURRENT message from history (engine adds it separately)
      // This prevents the current user message from appearing twice in the messages array
      // ⚠️ TOPIC BINDING FIX: Use _requestHistoryRef (the topic-bound array captured at
      // request start), NOT this.history — which may have been swapped to another topic
      // by switchToTopic() while this message was queued.
      const conversationHistory = compactHistoryForEngine(_requestHistoryRef.slice(-21, -1)); // [u5 B2 — m-64380a85] volume guard: oversized turns compacted head+tail

      // P0 (2026-09-25): build the manifest from the FULL registry (this topic's
      // persisted + current assets) on EVERY turn — not only when this turn carried
      // new attachments. Previously turn-scoped, so a follow-up turn dropped the
      // attachment memory entirely and the LLM forgot files it had already received.
      const attachmentManifest =
        this.attachmentRegistry.size() > 0 ? buildAttachmentManifest(this.attachmentRegistry.list()) : null;
      engineResult = await this.aiEngine.processMessage(messageData.text, fullSystemPrompt, allKeys, {
        attachments: normalizedAttachments,
        conversationHistory,
        timeout: 60000,
        routePlan,
        preflight,
        recentAssetHandles: this.recentAssetHandles || [],
        attachmentManifest: attachmentManifest ? attachmentManifest.text : null,
      });

      // Clear stream callback
      this.aiEngine.onStream = null;
      _smoother.flush(); // [u5 B2 — m-64380a85] drain buffered tail before stream-done/reply assembly

      if (engineResult.success) {
        aiResponse = engineResult.response;

        // ── FIX #1: ACO feedback on the MAIN engine path ─────────────────────
        // Previously engineResult.usage was discarded after processMessage, so
        // _lastContextPct stayed on stale turn-1 char estimates and ACO/graduated
        // summarizer never saw the REAL growing context → could exceed the model's
        // practical limit → provider killed the stream mid-response.
        // Mirror the YAR attachment path (lines ~2515/2674) to restore real feedback.
        recordEngineUsage(this, engineResult);

        aiResponse = injectToolMedia(this, engineResult, aiResponse);

        // v1.5.84: Sanitize response - strip reasoning tokens and any leaked system content
        aiResponse = this._sanitizeResponse(aiResponse);

        aiResponse = applyOqePolish(this, aiResponse, _cleanedUserText, engineResult);

        // [win#979 port 2026-11-30] LOOSE TABLE REFLOW — before sendStreamDone,
        // the path streamed turns actually render. Some lanes emit a whole table on
        // one line, which no markdown renderer can turn into a <table>.
        try {
          const { reflowLooseTables } = require("../runtime/sdk/loose-table");
          aiResponse = reflowLooseTables(aiResponse);
        } catch (e) {
          logger.debug(`[Chatroom] loose-table reflow (stream) skipped: ${e.message}`);
        }

        sendStreamDone(this, { streamId, ctx, aiResponse, engineResult, requestTopicId: _requestTopicId });

        logger.debug(
          `[Engine] ✅ Response from ${engineResult.providerName || engineResult.provider} (${engineResult.model}) in ${engineResult.latencyMs}ms`,
        );
        if (engineResult.toolCalls && engineResult.toolCalls.length > 0) {
          logger.debug(`[Engine] 🔧 ${engineResult.toolCalls.length} tool call(s) executed`);
        }
        if (engineResult.failovers && engineResult.failovers.length > 0) {
          logger.debug(
            `[Engine] ⚡ ${engineResult.failovers.length} failover(s): ${engineResult.failovers.map((f) => f.providerName).join(" → ")}`,
          );
        }
      } else {
        this.aiEngine.onStream = null;
        _smoother.flush(); // [u5 B2 — m-64380a85] drain buffered tail before legacy fallback
        logger.debug(`[Engine] âŒ All providers failed, trying legacy mode...`);
      }
    }

    // Legacy fallback: if engine unavailable or failed, use old callAIWithTools
    if (!aiResponse) {
      aiResponse = await runLegacyFallback(this, { // row 8.0: single owner -> relay-pm-steps/legacy-fallback.js (byte-verbatim pre-cut L396-492)
        aiResponse,
        allKeys,
        engineResult,
        fullSystemPrompt,
        messageData,
        normalizedAttachments,
      });
    }

    // v1.5.84: Comprehensive response sanitization (replaces old simple <think> strip)
    aiResponse = this._sanitizeResponse(aiResponse);

    // [win#978 port 2026-11-30] LOOSE TABLE REFLOW for non-streamed fallbacks.
    try {
      const { reflowLooseTables } = require("../runtime/sdk/loose-table");
      aiResponse = reflowLooseTables(aiResponse);
    } catch (e) {
      logger.debug(`[Chatroom] loose-table reflow skipped: ${e.message}`);
    }

    logger.debug(`[Chatroom] AI Response: ${aiResponse?.substring(0, 50)}...`);

    // 5. Working-memory update + conversation save -> relay-pm-memoryupdate-family.js (AME C653, byte-verbatim pre-cut L471-L516)
    this._pmUpdateWorkingMemory(channelName, messageData, aiResponse);

    // ── Output cap REMOVED (Boss directive 2026-08-02) ──────────────────────
    // OUTPUT_CAP was a legacy tier-based response truncation (16K/8K/4K chars).
    // With GLM-5.2's 128K output and YOY's ACO context management, there is no
    // need for artificial character limits. Responses flow at full length.

    // ── 5. SYNC phone-media build + channel fan-out + history track → relay-pm-phonesync-family.js (AME C651, byte-verbatim pre-cut L533-L588) ──
    await this._pmBuildAndSyncPhoneResponse(aiResponse);

    // 6. Show on Desktop UI (include engine metadata) -> relay-pm-desktopui-family.js (AME C657, byte-verbatim pre-cut L484-L514, 31L/1368B sha16 27e33a708ec16ffb)
    await this._pmShowOnDesktopUi(didStream, aiResponse, engineResult, aiName, _requestTopicId, ctx);

    // 7. Save to history — TOPIC ISOLATION: push to the request-bound history,
    // not this.history (may be a different topic if user switched mid-flight).
    // [w1122] Never persist an empty assistant message: that is what produced the
    // blank bubbles (15 in one May topic) the J3 journey flags.
    if (String(aiResponse ?? "").trim()) {
      _requestHistoryRef.push({
        role: "assistant",
        channel: "ai",
        text: aiResponse,
        timestamp: Date.now(),
      });
      // v1.5.214: attach rich-card metadata generated during this turn
      this._flushRichCardsIntoLastAssistant(_requestHistoryRef);
    } else {
      logger.warn("[Chatroom] empty assistant response - not persisted (no blank bubble)");
    }
    // Persist to the request topic's own history file when user switched mid-flight
    // (this.saveHistory() below only saves the ACTIVE topic's array).
    if (_requestHistoryRef !== this.history && this.topicManager) {
      try {
        // [backlog :302+G 2026-11-29] MID-TURN DELETE GUARD (G-FAIL @d1d938c26, t13mw-eadjud):
        // the user can delete the request topic while this turn is still in flight (delete
        // is guard-blind to status=read turns). saveTopicHistory mkdirps the topic folder, so
        // persisting would resurrect topics/<id>/ on disk (+3.4s post-delete observed) while
        // meta.json no longer lists it. The topic:append-turn tombstone (topic-handlers.js)
        // never fires on this path — the PM pipeline writes directly. Refuse: a deleted
        // topic must stay deleted. HOME is exempt (not meta-listed).
        const _tm = this.topicManager;
        const _topicAlive =
          _requestTopicId === "home" ||
          (Array.isArray(_tm.meta?.topics) && _tm.meta.topics.some((t) => t && t.id === _requestTopicId));
        if (_topicAlive) {
          this.topicManager.saveTopicHistory(_requestTopicId, _requestHistoryRef);
        } else {
          logger.warn(
            `[Chatroom] Skipped persisting history for deleted topic ${_requestTopicId} (mid-turn delete) — not resurrecting`,
          );
        }
      } catch (_e) {
        logger.warn(
          `[Topics] Failed to persist history for request topic ${_requestTopicId} — AI response may be lost on reload`,
          _e,
        );
      }
    }

    persistTurnAttachments(this, {
      messageData,
      normalizedAttachments,
      routePlan,
      ledgerDir: _ledgerDir,
      topicLedgerBase: _topicLedgerBase,
      requestHistoryRef: _requestHistoryRef,
    });

    // 8. LOG FAILURES for learning
    // The ladder only ever runs when no provider produced text, so a humanised
    // surface can never be a real answer — hence the origin check, not just text.
    const _engineAnswered = !!(
      engineResult &&
      engineResult.success &&
      String(engineResult.response || "").trim()
    );
    const _humanized = !_engineAnswered && isPmHumanizedError(aiResponse);
    // Owner: isPmHumanizedError() knows every surface _pmHumanizeError can produce.
    // The old ⚠️ / "Error:" pair missed ⏳429 · 🔑401 · 💳billing · 🌐network ·
    // 🤖model-not-found · 🔀tool-incompat entirely, so those total failures were
    // never logged for learning.
    if (_humanized || String(aiResponse ?? "").startsWith("Error:")) {
      this.logFailure(messageData.text, aiResponse, engineResult?.error || null);
    }

    // 9. AUTO-SUMMARY: Trigger every 50 messages
    // TOPIC ISOLATION: use the request-bound history, not this.history (may be a
    // different topic if user switched mid-flight while this request was queued).
    if (_requestHistoryRef.length % 50 === 0 && _requestHistoryRef.length > 50) {
      this.generateSessionSummary(_requestHistoryRef);
    }

    // Save to disk
    this.saveHistory();

    // [2026-11-23 00:20 Charles, ported from window-sandbox 61cdf9c88] An empty answer is NOT a success. When every
    // provider in the chain failed (e.g. the local model is not installed and returns 404) this used to return
    // {success:true, response:""}, so the UI drew an empty assistant card and the caller could not tell a silent failure
    // from a real turn. The caller gets the first real error instead of a cheerful blank.
    const _responseText = typeof aiResponse === "string" ? aiResponse : "";
    const _failovers = engineResult?.failovers || [];
    const _verdict = emptyTurnVerdict(_responseText, engineResult);
    if (_verdict.isEmpty) {
      const _firstErr = _verdict.error;
      logger.warn(`[Chatroom] turn produced no text - reporting failure to caller${_firstErr ? ` (${_firstErr})` : ""}`);
      return {
        success: false,
        isEmpty: true,
        degraded: false,
        response: "",
        error: _firstErr ? `No provider returned an answer: ${_firstErr}` : "No provider returned an answer.",
        provider: engineResult?.provider || null,
        model: engineResult?.model || null,
        latencyMs: engineResult?.latencyMs || null,
        toolCalls: engineResult?.toolCalls || [],
        failovers: _failovers,
        contextStats: { promptTokens: _promptTokens },
      };
    }

    // A humanised failure surface is NOT a real turn: every key was spent, and what
    // we have is the friendly explanation rather than an answer. #4392 covered the
    // empty-text case; this covers the NON-empty humanised case, which used to
    // report success:true and left the caller unable to tell total failure from a
    // real turn. The text is deliberately KEPT in `response` — the desktop bubble
    // and the phone push already carried it, and silently dropping the friendly
    // wording would trade one lie for another. Only the machine-readable verdict
    // changes: success:false + degraded:true.
    if (_humanized) {
      // emptyTurnVerdict() only fills `error` on its EMPTY branch, so on this
      // lane the failure text has to come from the engine result itself — same
      // precedence the empty lane uses (first failover wins).
      const _firstErr = _failovers.find((f) => f && f.error)?.error || engineResult?.error || null;
      logger.warn(
        "[Chatroom] turn ended on a humanised failure surface - reporting failure to caller" +
          (_firstErr ? ` (${_firstErr})` : ""),
      );
      return {
        success: false,
        isEmpty: false,
        degraded: true,
        response: _responseText,
        error: _firstErr ? `No provider returned an answer: ${_firstErr}` : "No provider returned an answer.",
        provider: engineResult?.provider || null,
        model: engineResult?.model || null,
        latencyMs: engineResult?.latencyMs || null,
        toolCalls: engineResult?.toolCalls || [],
        failovers: _failovers,
        contextStats: { promptTokens: _promptTokens },
      };
    }

    return {
      success: true,
      isEmpty: false,
      degraded: false,
      response: _responseText,
      provider: engineResult?.provider || null,
      model: engineResult?.model || null,
      latencyMs: engineResult?.latencyMs || null,
      toolCalls: engineResult?.toolCalls || [],
      failovers: _failovers,
      contextStats: { promptTokens: _promptTokens }, // [Wave 1 Cleanup] Simplified stats
    };
  };
}

module.exports = { applyPmPipelineMethods, emptyTurnVerdict };
