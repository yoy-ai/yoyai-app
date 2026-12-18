/**
 * history-commit.js — pm-fallback step (COMPLEXITY BATCH 4, queue row 8.0).
 * Verbatim core @45c8cce62 src/chatroom/relay-pm-fallback.js L466-L523.
 * Entry relay-pm-fallback.js keeps the policy if-conditions; this step owns the body.
 * Prologue destructures reuse the C61 ctx names so the core stays byte-verbatim.
 * Lineage pin: r63 G1 reassembles the zone from BATCH4-CORE markers (byte-exact).
 * [2026-11-30 :302+G GUARD INSERTION] The topic-switched branch inside the core
 * now carries the mid-turn delete guard (port of #4791's pipeline predicate):
 * the fallback lane resurrects topics/<id>/ via saveTopicHistory's mkdirp when
 * the user deletes the request topic mid-turn. Declared in r63's GUARD_SWAP
 * lineage replay (live block -> pin block) so G1 stays provable. Behaviour
 * pinned by src/tests/unit/t13g-fallback-guard.test.js; HOME is exempt.
 */
const logger = require("../../runtime/logger");
const { BrowserWindow } = require("electron");

function commitHistory(s) {
  const { ctx, aiResponse, phoneResponse, _yarImgUrl, _yarVidUrl } = s;
  const _requestTopicId = ctx._requestTopicId;
  const _requestHistoryRef = ctx._requestHistoryRef;
  // [BATCH4-CORE-START verbatim@45c8cce62:L466-L523]
        // If user switched topics mid-stream, save to the ORIGINAL topic, not current.
        const _stillOnSameTopic = _requestTopicId === (this._activeTopicId || "home");
        if (_stillOnSameTopic) {
          this.history.push({
            role: "assistant",
            channel: "ai",
            text: aiResponse,
            timestamp: Date.now(),
          });
          // v1.5.214: attach rich-card metadata generated during this turn
          this._flushRichCardsIntoLastAssistant(this.history);
          this.saveHistory();
        } else {
          // Topic switched mid-flight — save to original topic's history
          _requestHistoryRef.push({
            role: "assistant",
            channel: "ai",
            text: aiResponse,
            timestamp: Date.now(),
          });
          this._flushRichCardsIntoLastAssistant(_requestHistoryRef);
          if (this.topicManager) {
            // [backlog :302+G 2026-11-30 FALLBACK GUARD] port of the #4791 pipeline
            // predicate (relay-pm-pipeline.js :296-315): the fallback lane resurrects
            // topics/<id>/ via saveTopicHistory's mkdirp when the user deletes the
            // request topic mid-turn (G-FAIL @d1d938c26, 23:32 runlog: +3.4s/+4.9s).
            // #4791 guards the pipeline lane only; this is the same contract for the
            // fallback lane. Declared in r63 GUARD_SWAP; pinned by t13g-fallback-guard
            // .test.js. HOME is exempt (never meta-listed).
            const _tm = this.topicManager;
            const _topicAlive =
              _requestTopicId === "home" ||
              (Array.isArray(_tm.meta?.topics) && _tm.meta.topics.some((t) => t && t.id === _requestTopicId));
            if (_topicAlive) {
              _tm.saveTopicHistory(_requestTopicId, _requestHistoryRef);
              logger.info(
                `[Topics] Response saved to original topic "${_requestTopicId}" (user switched to "${this._activeTopicId}" mid-stream)`,
              );
            } else {
              logger.warn(
                `[Chatroom] Skipped persisting history for deleted topic ${_requestTopicId} (mid-turn delete) — not resurrecting`,
              );
            }
          }
          try {
            this._emitTransparency("topic_switch", `Switched to topic`);
          } catch (_e) {
            logger.warn("[Relay] topic_switch transparency emit failed:", _e?.message || _e);
          }
          // Broadcast topic:updated so sidebar shows new status on original topic
          try {
            const _uw = BrowserWindow.getAllWindows();
            if (_uw.length > 0) {
              _uw[0].webContents.send("topic:status", { topicId: _requestTopicId, status: "result-pending" });
              _uw[0].webContents.send("topic:updated", {});
            }
          } catch (_e) {
            logger.warn("[Relay] topic:status/updated broadcast failed (orig topic " + _requestTopicId + "):", _e?.message || _e);
          }
        }

        // ── Track in phone history buffer (YAR path) ─────────────────────────
        // NOTE: The legacy SDK path at ~line 4349 is NEVER reached when YAR
        // handles the request (it returns here). This is the only correct place
        // to track assistant replies for the YAR engine (gpt-5.4, etc).
        try {
          const _yarTrackMedia = _yarImgUrl
            ? { type: "image", url: _yarImgUrl, name: "Generated Image", mime: "image/jpeg" }
            : _yarVidUrl
              ? { type: "video", url: _yarVidUrl, name: "Generated Video", mime: "video/mp4" }
              : null;
          this.yoyLinkRef?.trackMessage("assistant", phoneResponse, _yarTrackMedia);
        } catch (_) {
          if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
        }
  // [BATCH4-CORE-END]
}

module.exports = { commitHistory };
