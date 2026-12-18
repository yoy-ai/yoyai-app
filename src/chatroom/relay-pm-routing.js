/**
 * relay-pm-routing.js
 * Z1 topic routing zone extracted from _processMessage (AME C58, split spec step 2/4).
 *
 * Byte-verbatim migration of relay.js L2727-2829 @ git pin da57c10e
 * (103 lines / 5630B / sha256 67912c2a3a8f2e7f):
 *   1. request topic-id binding (_boundTopicId / topicId / active-topic fallback)
 *   2. per-topic history load + pre-creation foreign-message sanitize
 *   3. request-bound topic context snapshot (name / wakeup / index IIFE)
 *   4. processing-state registration (Smart Merge flags + _processingByTopic)
 *
 * State-passing contract (split spec red line 1): the zone declares four locals
 * that the rest of _processMessage consumes — _requestTopicId,
 * _requestHistoryRef, _requestTopicContext, _p3Topic (consumed by the
 * _smartMergeCleanup closure). They cross the seam via ctx write-back; the
 * caller destructures immediately after the delegate call. Zone is fully
 * synchronous — no await, delegate returns void.
 *
 * Family pattern: applyPmRoutingMethods(proto) mixin (C57 pm-intercept sibling).
 */

const chatroomFs = require("./chatroom-fs");
const logger = require("../runtime/logger");

/**
 * Apply Z1 topic routing to ChatroomRelay prototype.
 * @param {object} proto - ChatroomRelay.prototype
 */
function applyPmRoutingMethods(proto) {
  /**
   * Topic routing: bind request topic id + history, snapshot topic context,
   * register processing state. Writes ctx._requestTopicId /
   * ctx._requestHistoryRef / ctx._requestTopicContext / ctx._p3Topic.
   * @param {{channelName: string, messageData: object}} ctx
   */
  proto._pmTopicRouting = function (ctx) {
    const channelName = ctx.channelName;
    const messageData = ctx.messageData;
    // ── TOPIC ISOLATION: Capture topic context at request start ──────
    // Prevents cross-topic contamination when user switches topics mid-stream.
    // All streaming, history saves, and status broadcasts use THIS captured id,
    // NOT this._activeTopicId which may change if user switches topics mid-flight.
    // ⚠️ TOPIC BINDING FIX: Prefer the topicId bound at RECEIVE time (renderer sent it
    // with the message). This is the authoritative source — it can NEVER be wrong even
    // if the user switched topics while the AI was thinking. Fall back to the current
    // active topic only for legacy callers (Telegram/Discord/etc) that don't send one.
    const _requestTopicId =
      (messageData && (messageData._boundTopicId || messageData.topicId)) || this._activeTopicId || "home";
    // Also bind the CORRECT history array for this topic. this.history may have been
    // swapped to a different topic by switchToTopic() while we were queued. Use the
    // topic manager's own history for this specific topic so responses land correctly.
    let _requestHistoryRef = this.history;
    try {
      if (this.topicManager && typeof this.topicManager.loadTopicHistory === "function") {
        _requestHistoryRef = this.topicManager.loadTopicHistory(_requestTopicId);
        // PRE-CREATION SANITIZE (2026-08-30): never let foreign-session messages
        // (timestamped before this topic existed) into the request pipeline or
        // the LLM context. Silent drop — they are contamination, not history.
        if (this.topicManager.meta && Array.isArray(this.topicManager.meta.topics)) {
          const _tm = this.topicManager.meta.topics.find((t) => t.id === _requestTopicId);
          if (_tm && !_tm.isHome && _tm.createdAt) {
            const _cm = new Date(_tm.createdAt).getTime();
            const _tsOf = (m) => {
              const t = m && m.timestamp;
              if (typeof t === "number") return t > 0 ? t : 0;
              if (typeof t === "string") {
                const p = Date.parse(t);
                return Number.isNaN(p) ? 0 : p;
              }
              return 0;
            };
            const _isForeign = (m) => _tsOf(m) > 0 && _tsOf(m) < _cm;
            const _dirty = _requestHistoryRef.filter(_isForeign);
            if (_dirty.length > 0) {
              console.warn(
                "[Topics] Dropped " +
                  _dirty.length +
                  " pre-creation msg(s) from request history (" +
                  _requestTopicId +
                  ")",
              );
              _requestHistoryRef = _requestHistoryRef.filter((m) => !_isForeign(m));
            }
          }
        }
      }
    } catch (_eh) {
      if (global.YOY_DEBUG) console.warn("[Topics] history load fallback:", _eh.message);
    }
    // ── TOPIC ISOLATION: Build request-bound topic context for the system prompt ──
    // The global AWM (currentTopic/topicWakeup/topicIndex) is a SINGLE shared object
    // overwritten by _syncTopicToMemory() on every switch. With per-topic parallel
    // queues, this request may build its prompt AFTER the user switched topics — so
    // the AWM would say the WRONG topic. Snapshot the request's own topic identity
    // here so buildSystemPrompt() uses THIS topic, never the switched one.
    const _requestTopicContext = (() => {
      try {
        let _tcName = _requestTopicId;
        let _tcWakeup = null;
        let _tcIndex = null;
        if (this.topicManager) {
          const _tList = this.topicManager.listTopics ? this.topicManager.listTopics() : [];
          const _tFound = _tList.find((t) => t.id === _requestTopicId);
          if (_tFound?.name) _tcName = _tFound.name;
          try {
            if (this.topicManager.topicWakeupPath) {
              const _wp = this.topicManager.topicWakeupPath(_requestTopicId);
              const fsMod = require("fs");
              if (chatroomFs.existsSync(_wp)) _tcWakeup = chatroomFs.readFileSync(_wp, "utf8");
            }
          } catch (_) {
            /* non-fatal */
          }
          try {
            if (typeof this.getTopicIndex === "function") _tcIndex = this.getTopicIndex();
          } catch (_) {
            /* non-fatal */
          }
        }
        return { id: _requestTopicId, name: _tcName, wakeup: _tcWakeup, index: _tcIndex };
      } catch (_e) {
        return { id: _requestTopicId, name: _requestTopicId, wakeup: null, index: null };
      }
    })();
    logger.debug(
      `[Chatroom] Message from ${channelName} (topic: ${_requestTopicId}): ${messageData.text?.substring(0, 30)}`,
    );

    // ── Smart Merge: Mark processing state ──────────────────────────
    this._isProcessing = true;
    this._processingStartTime = Date.now();
    this._currentMessageText = (messageData.text || "").trim();
    // Per-topic: track WHICH topic this processing turn belongs to, so merge detection
    // in receiveMessage only merges supplements from the SAME topic (not cross-topic).
    this._currentMessageTopic =
      (messageData && (messageData._boundTopicId || messageData.topicId)) || this._activeTopicId || "home";
    // P3 PARALLEL: register this run in the per-topic registry (owner of the
    // state above). On exit we only clear globals if we are still the LAST owner.
    const _p3Topic =
      (messageData && (messageData._boundTopicId || messageData.topicId)) || this._activeTopicId || "home";
    this._processingByTopic.set(_p3Topic, { text: this._currentMessageText, startTime: this._processingStartTime });
    ctx._requestTopicId = _requestTopicId;
    ctx._requestHistoryRef = _requestHistoryRef;
    ctx._requestTopicContext = _requestTopicContext;
    ctx._p3Topic = _p3Topic;
  };
}

module.exports = { applyPmRoutingMethods };
