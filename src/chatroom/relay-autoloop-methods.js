/**
 * relay-autoloop-methods.js — AutoLoop family extracted from relay.js
 * (AME C84; spec: AME/specs/c84-relay-autoloop-family-split-spec.md).
 *
 * Zone relay.js L2337-2672 @ pin fa821eec (336 lines / 13,923B incl. trailing
 * blank): banner + JSDoc blocks + 6 methods — _isAutoLoopRequest / _runMissionUnit /
 * _persistMissionActivity / _missionActivityFeed / _executeAutoLoop /
 * _createAutoLoopReport. AutoLoopController itself lives in
 * runtime/autoloop/loop-controller.js; this.autoLoop is instantiated in
 * relay init(). Outside call sites (all this.* form, unchanged in head):
 * init() setMissionRunner lambda, _processMessage intercept (2 sites each).
 * Module-scope deps: fs + electron BrowserWindow only.
 *
 * Transforms (12 of 335 zone lines, guard r86 G2 pins lineage):
 *  - 6 signature lines: class-method form -> proto.X = [async ]function(...) {
 *  - 6 method-closing lines: "  }" -> "  };"
 * All other lines byte-verbatim (zone body sha 223298c37bd7277b).
 */

const chatroomFs = require("./chatroom-fs");
const { toStreamDoneText } = require("./stream-done-text");
const fs = require("fs");
const { BrowserWindow } = require("electron");

// SINGLE OWNER for this family's 5 swallowed sinks (was 3 comment-only catches +
// 2 empty .catch handlers). One bounded 200-char trail; never alters control flow.
const noteSwallowed = (site, e) =>
  console.warn(`[autoloop] swallowed ${site}: ${e && e.message ? e.message : e}`.slice(0, 200));


function installMissionUnitRunner(proto) {
  /**
   * AME (G11): execute ONE mission unit via the YAR agent.
   * Contract: (unit, ctx) → { status, result, reason } where status ∈
   * done|review|blocked|parked|failed (normalised by the UnitExecutor).
   * Returns `blocked` (not `failed`) when YAR is unavailable so the mission
   * parks-and-continues instead of burning a retry.
   */
  proto._runMissionUnit = async function (unit, ctx = {}) {
    const text = (unit && (unit.task || unit.title || unit.objective)) || "";
    if (!text) return { status: "failed", reason: "unit has no task/title" };
    // [E2 USER-PREEMPT 2026-10-29] PARK, don't retry, while the user is active.
    // Without this the preempted unit would immediately re-enter and be killed
    // again — a kill/retry storm that burns tokens and (worse) starves the reply
    // the user is waiting for. `parked` is the contract's own "come back later"
    // status, so the mission resumes on a later cycle instead of failing.
    if (this.yar && typeof this.yar.isUserActive === "function" && this.yar.isUserActive()) {
      return { status: "parked", reason: "user-preempt" };
    }
    if (!this.yar || typeof this.yar.run !== "function") {
      return { status: "blocked", reason: "YAR unavailable" };
    }
    // ── AME LIVE ACTIVITY (production, Boss-verified UX fix) ─────────────
    // BEFORE: yar.run({ text }) with NO onStream/onStep → every mission unit
    // was a black box; the user saw nothing until it ended, then only a brief
    // card. NOW: forward the LLM's live output + tool activity to the chatroom
    // via the SAME proven stream-chunk/stream-step/stream-done IPC the normal
    // chat uses (renderer support already exists). Display-only — zero extra
    // LLM tokens — and never mutates mission state.
    const feed = this._missionActivityFeed(unit, ctx);
    try {
      const out = await this.yar.run({
        text,
        source: "scheduled",
        topicContext: ctx.topicContext || null,
        onStream: feed.onStream,
        onStep: feed.onStep,
      });
      // [KEY-TRUTH 2026-11-08] Scheduled/autoloop turns serve traffic too — record
      // the key or /status keeps reporting the static priorityList[0] preference.
      require("../runtime/sdk/record-served-route-safe").recordServedRouteSafe(this, out, null);
      const resp = (out && (out.response || out.text)) || "";
      feed.finish(resp);
      // W36-P2: persist the finished unit into the owning topic's history so the
      // real work survives a restart and can be scrolled back (was display-only,
      // so the user lost the record of what the mission actually did).
      this._persistMissionActivity(unit, resp, ctx);
      // v1.6.1 FIX (H3): flush any rich cards recorded during this scheduled
      // turn into the OWNING topic's persisted history — previously they were
      // left pending and re-attached to whatever topic was active next.
      // Purged from the r86 lineage replay as a sanctioned amendment
      // (H3_FLUSH_PARK there); contract pinned by chart-history-survives-restart.test.js.
      this._flushRichCardsIntoLastAssistant?.(this.history);
      if (this.topicManager && this._requestTopicId && typeof this.topicManager.saveTopicHistory === "function") {
        try {
          this.topicManager.saveTopicHistory(this._requestTopicId, this.history);
        } catch (e) {
          if (global.YOY_DEBUG)
            console.warn("[H3-flush] history save skipped:", (e && e.message) || String(e).slice(0, 80));
        }
      }
      return { status: "done", result: resp };
    } catch (e) {
      feed.finish("");
      return { status: "failed", reason: e && e.message ? e.message : String(e) };
    }
  };
}

function installMissionActivityPersistence(proto) {
  /**
   * AME: build a live activity feed for ONE mission unit and wire its sinks to
   * the desktop chatroom (+ Chat Link phones). Reuses the existing renderer
   * contract (stream-chunk / stream-step / stream-done) so the mission's real
   * LLM work streams live — exactly like a normal chat turn — instead of being
   * hidden behind a progress card. Presentation only: never throws into the
   * mission loop.
   */
  /**
   * W36-P2: persist one finished mission unit into the owning topic's history.
   *
   * Why: the live activity stream used to be display-only, so after a restart the
   * user lost every record of what the mission actually did. Now the finished
   * unit text is appended to the topic the mission belongs to, so it survives a
   * restart and can be scrolled back like any normal chat turn.
   *
   * Safety: topic-isolated (never leaks into another topic), atomic write (via
   * topic-manager), and it never throws into the mission loop.
   */
  proto._persistMissionActivity = function (unit, text, ctx = {}) {
    try {
      const body = typeof text === "string" ? text.trim() : "";
      if (!body) return;
      const { appendMissionActivity } = require("../runtime/ame/live-activity");
      const missionId = ctx.missionId || (unit && unit.missionId) || "mission";
      const unitId = (unit && (unit.id || unit.unitId)) || "u";
      const title = (unit && (unit.title || unit.task || unit.objective)) || "";
      const topicId = ctx.topicId || this._activeTopicId || "home";
      const entry = {
        text: body,
        streamId: `mission-${missionId}-${unitId}`,
        topicId,
        missionId,
        unitId,
        title,
      };

      // Active topic (or no topic manager) → in-memory array + standard save.
      const activeId = this._activeTopicId || "home";
      if (!this.topicManager || topicId === activeId) {
        if (!Array.isArray(this.history)) return;
        appendMissionActivity(this.history, entry);
        if (typeof this.saveHistory === "function") this.saveHistory();
        return;
      }

      // Different topic → append into that topic's own history file, isolated.
      const tm = this.topicManager;
      if (typeof tm._historyFile !== "function" || typeof tm.saveTopicHistory !== "function") {
        // Cannot resolve safely — skip rather than risk cross-topic leakage.
        return;
      }
      const fs = require("fs");
      const file = tm._historyFile(topicId);
      let arr = [];
      try {
        const parsed = JSON.parse(chatroomFs.readFileSync(file, "utf8"));
        if (Array.isArray(parsed)) arr = parsed;
        else if (parsed && Array.isArray(parsed.messages)) arr = parsed.messages;
      } catch (_) {
        arr = [];
      }
      appendMissionActivity(arr, entry);
      tm.saveTopicHistory(topicId, arr);
    } catch (e) {
      noteSwallowed("_persistMissionActivity.saveTopicHistory", e);
    }
  };
}

function installMissionActivityFeed(proto) {
  proto._missionActivityFeed = function (unit, ctx = {}) {
    const { createLiveActivityFeed } = require("../runtime/ame/live-activity");
    const missionId = ctx.missionId || (unit && unit.missionId) || "mission";
    const unitId = (unit && (unit.id || unit.unitId)) || "u";
    const streamId = `mission-${missionId}-${unitId}`;
    const topicId = this.currentTopicId || (ctx.topicContext && ctx.topicContext.id) || null;
    const title = (unit && (unit.title || unit.task || unit.objective)) || "";
    const win = () => {
      try {
        const wins = BrowserWindow.getAllWindows?.() || [];
        return wins[0] || null;
      } catch (_) {
        return null;
      }
    };
    return createLiveActivityFeed({
      streamId,
      topicId,
      title,
      // W36-P2: the bubble now carries the agent's identity, so the user reads
      // "YOY · <unit title>" instead of an anonymous system progress card.
      agentName: "YOY",
      // W36-P3: coalesce chunk IPC so a long mission cannot flood the renderer.
      throttleMs: 80,
      // W36-P3: brief (tool names only) by default; verbose adds step numbers.
      detail: (() => {
        try {
          return this.ameActivityDetail || process.env.YOY_AME_ACTIVITY_DETAIL || "brief";
        } catch (_) {
          return "brief";
        }
      })(),
      sendChunk: (chunk, isFirst) => {
        const w = win();
        if (w) w.webContents.send("stream-chunk", { streamId, chunk, isFirst, topicId });
        // BUG-1 fix (Plan B): broadcast streaming status on first chunk — same channel
        // as result-pending (proven working). TopicSidebar listens via topic:status.
        // LaneB §5: guard w — previously a null deref here threw, was silently
        // swallowed by live-activity's catch, and skipped the Chat Link forward
        // below (phone streaming died whenever no window existed).
        if (w && isFirst && topicId) {
          w.webContents.send("topic:status", { topicId, status: "streaming" });
        }
        // Phone streaming parity (Chat Link) — same contract as _yarOnStream.
        if (this.yoyLinkRef?.sendStreamChunk) {
          try {
            this.yoyLinkRef.sendStreamChunk(chunk, { streamId, isFirst });
          } catch (e) {
            noteSwallowed("feed.sendChunk.yoyLink", e);
          }
        }
      },
      sendStep: (data) => {
        const w = win();
        if (w) w.webContents.send("stream-step", data);
      },
      sendDone: (data) => {
        const w = win();
        if (w) w.webContents.send("stream-done", { streamId, topicId, fullText: toStreamDoneText(data.fullText) });
      },
    });
  };
}


/**
 * [DEBT LONGFN 6.9 extraction] ONE owner for the AutoLoop report's markdown
 * assembly (summary / findings / changes / iteration table). Pure: takes the
 * run result, returns the document text; no IPC, no executor, no I/O.
 * Body moved verbatim from _createAutoLoopReport (dedented one level); the
 * lineage pin (r86 G2) reverts this extraction for its byte-exact replay.
 */


// Applied via applyAutoLoopMethods(ChatroomRelay.prototype) at bottom of relay.js
// [DEBT LONGFN 2026-11-20] was one 367-line body (debt row 6.9) — now six
// single-owner installers above + one pure markdown helper. Family bodies
// byte-verbatim; lineage pins: r86 G2 SPLIT_SWAP + G5 ledger (r86 test).
/**
 * [2026-11-22] The "auto <task>" prefix surface is gone (Boss: a fixed loop that cannot re-read the situation
 * each step is strictly worse than AME, which decides per beat). Removed: _isAutoLoopRequest / _executeAutoLoop
 * (the trigger and its executor), _createAutoLoopReport + its markdown. Kept, with live owners:
 *   _runMissionUnit          — routineAgent.setMissionRunner() runs scheduled mission units through it
 *   _persistMissionActivity  — the unit's activity record
 *   _missionActivityFeed     — what AME's live-activity view reads
 * The engine (runtime/autoloop/loop-controller) stays until deep_work hands off to AME.
 */
function applyAutoLoopMethods(proto) {
  installMissionUnitRunner(proto);
  installMissionActivityPersistence(proto);
  installMissionActivityFeed(proto);
}

module.exports = { applyAutoLoopMethods };
