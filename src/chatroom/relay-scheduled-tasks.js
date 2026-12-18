/**
 * Scheduled Task Methods (Mixin)
 * Extracted from relay.js - Phase 3
 */

const path = require("path");
const fs = require("fs");
const { BrowserWindow } = require("electron");

// AME C630: scheduler diag/exec logging subsystem (1MB-rotation) moved byte-verbatim
// to relay-scheduled-logging.js. Same identifiers (_diag/_execLog), so every call
// site below is untouched. Shape-guard fallback covers the sched-doublefire vm
// sandbox, whose stub require(id) returns {} for non-builtin ids — loggers there
// degrade to silent no-ops, matching the band's own best-effort never-throw contract.
const _schedLogMod = require("./relay-scheduled-logging");
const _schedLog =
  _schedLogMod && typeof _schedLogMod.makeSchedLoggers === "function"
    ? _schedLogMod.makeSchedLoggers()
    : { diag: () => {}, execLog: () => {} };
const _diag = _schedLog.diag;
const _execLog = _schedLog.execLog;

// AME C641: executor family module (shape-guarded require — the sched-doublefire
// vm sandbox stubs non-builtin requires to {}; C1-C3 never invoke the executor,
// and the factory fallback below keeps the mixin loadable there, matching the
// C630 logger shape-guard contract).
const _schedExecMod = require("./relay-scheduled-executor");
const _schedExecFactory =
  _schedExecMod && typeof _schedExecMod.makeScheduledExecutor === "function"
    ? _schedExecMod.makeScheduledExecutor
    : null;

// ─────────────────────────────────────────────────────────────────────────────
// [AME W1109 2026-11-09] Scheduled-DELIVERY error reporting — bounded.
// Before this, every delivery failure path either did nothing (two EMPTY
// catches on the HOME-topic history read/write) or logged only `e.message`.
// `e.message` is both (a) unstructured — you cannot tell a quota error from an
// EACCES without reading prose, and (b) leak-prone: Electron/fs messages embed
// absolute paths and channel tokens (D26-F001). Code+name+errno is enough to
// triage, and it is safe to persist.
// Bounded exactly like pattern-hub: one line per code, max 8 distinct codes per
// process, so a stuck 10-min recurring task can never flood the diag log.
// Never throws: this runs on the error path of delivery.
// ─────────────────────────────────────────────────────────────────────────────
const _SCHED_ERR_MAX_CODES = 8;
const _schedErrCodes = new Set();

function logError(code, err, ctx = "") {
  if (_schedErrCodes.has(code)) return;
  if (_schedErrCodes.size >= _SCHED_ERR_MAX_CODES) return;
  _schedErrCodes.add(code);
  const name = (err && (err.name || (err.constructor && err.constructor.name))) || "Error";
  const errno = (err && (err.code || err.errno)) || "n/a";
  _diag(`SCHED_ERR code=${code} name=${name} errno=${errno}${ctx ? ` ctx=${ctx}` : ""}`);
}

function applyScheduledTaskMixin(ChatroomRelay) {
  // SUCCESS-DELIVERY GATE (2026-10-04): when a fire-cycle already delivered a
  // real result, later retry-failure placeholders ("AI error" / "YAR not
  // available") must NOT be broadcast over it. Keyed by task.id, 6h TTL.
  const _OK_TTL_MS = 6 * 60 * 60 * 1000;
  const _okDelivered = (ChatroomRelay.prototype.__schedOkDelivered =
    ChatroomRelay.prototype.__schedOkDelivered || new Map());

  // ─────────────────────────────────────────────────────────────────────────
  // [P1-AME 2026-10-26 — D3+D4] Relay hardening requested by Boss after the
  // fleet AME audit (memory/AME-RND-2026-10-26.md):
  //   D3 auto-pause — a recurring relay whose fires fail 5× in a row is stuck
  //      on a dead model/API lane; previously it burned forever (Grace/Eric
  //      every-10-min quota spam for days). Now it cancels itself and TELLS the
  //      room, so a human can re-arm once the lane is healthy.
  //   D4 chain-next — relay-class tasks (interval ≤ 30min) resume +2min after a
  //      SUCCESSFUL fire instead of idling to the next tick, making missions
  //      back-to-back without violating the overlap guard in runtime/scheduler
  //      (which still refuses to stack concurrent fires).
  // ─────────────────────────────────────────────────────────────────────────
  const _RELAY_FAIL_TTL_MS = 24 * 60 * 60 * 1000;
  const _relayFailStreaks = (ChatroomRelay.prototype.__relayFailStreaks =
    ChatroomRelay.prototype.__relayFailStreaks || new Map());

  // IDLE AUTO-STOP (Boss directive 2026-11-03): per-fire flag. True when the
  // run reported "nothing to do" via manage_schedule({action:'idle'}), which
  // keeps the idleStreak alive; a fire that did real work clears it.
  const _schedIdleFlags = (ChatroomRelay.prototype.__schedIdleFlags =
    ChatroomRelay.prototype.__schedIdleFlags || new Map());

  const { makeRelayPostRun } = require("./relay-scheduled-postrun");
  ChatroomRelay.prototype._relayPostRun = makeRelayPostRun({
    diag: _diag,
    relayFailStreaks: _relayFailStreaks,
    schedIdleFlags: _schedIdleFlags,
    relayFailTtlMs: _RELAY_FAIL_TTL_MS,
  });

  const _runSchedExec = _schedExecFactory
    ? _schedExecFactory({ diag: _diag, execLog: _execLog })
    : async function () {
        return { success: false, error: "scheduled-executor module unavailable" };
      };

  // ─────────────────────────────────────────────────────────────────────────
  //  _executeScheduledTask — runs a task through the full YAR pipeline
  // ─────────────────────────────────────────────────────────────────────────

  // AME C641: Token-Efficiency executor family (tool allowlist + slimming
  // helper + this pipeline body) moved byte-verbatim to relay-scheduled-executor.js
  // via makeScheduledExecutor({ diag, execLog }) — same identifiers, deps injected.
  // Wrapper keeps the pinned prototype-assignment signature form on the host
  // file (p3-66 + r92 G-integrity) while the module owns the body.
  ChatroomRelay.prototype._executeScheduledTask = async function (task) {
    return _runSchedExec.call(this, task);
  };

  // ─────────────────────────────────────────────────────────────────────────
  //  _deliverScheduledResult — broadcasts task output to ALL channels
  // ─────────────────────────────────────────────────────────────────────────
  // [debt 4.0 — beat 2009] One owner per delivery failure family; the method
  // below is a thin sequencer. Moved verbatim — no behaviour change.
  // OWNER 1 — success-delivery gate (2026-10-04): a failed retry after a
  // successful delivery must not bury the real report. true = SKIP delivery.
  function _schedSkipRetryFailure(task, provider) {
    if (!task?.id) return false;
    const _isOkProvider = provider !== "error" && provider !== "fallback-no-yar";
    if (_isOkProvider) {
      _okDelivered.set(task.id, Date.now());
      for (const [k, ts] of _okDelivered) {
        if (Date.now() - ts > _OK_TTL_MS) _okDelivered.delete(k);
      }
      return false;
    }
    const lastOk = _okDelivered.get(task.id);
    if (lastOk && Date.now() - lastOk < _OK_TTL_MS) {
      _diag(`DELIVER_SUPPRESSED id=${task.id} reason=retry-failure-after-success lastOkAgeMs=${Date.now() - lastOk}`);
      return true;
    }
    return false;
  }

  // OWNER 2 — Telegram A/B/C fallback: one lane table, one bounded catch
  // (the three blocks were duplicates). First lane to accept wins; lazy.
  async function _schedDeliverTelegram(relay, task, text) {
    _diag(
      `DELIVER_TELEGRAM_DEBUG id=${task?.id} this.telegramRef=${!!relay.telegramRef} has-send=${!!relay.telegramRef?.send} channels.telegram=${!!relay._channels?.telegram} global.telegramRef=${!!global.chatroomRelay?.telegramRef?.send}`,
    );
    const _lanes = [
      { via: "telegramRef", has: () => !!relay.telegramRef?.send, send: () => relay.telegramRef.send(text) },
      { via: "channel-callback", has: () => !!relay._channels?.telegram, send: () => relay._channels.telegram(text) },
      {
        via: "global-relay",
        has: () => !!global.chatroomRelay?.telegramRef?.send,
        send: () => global.chatroomRelay.telegramRef.send(text),
      },
    ];
    for (const lane of _lanes) {
      if (!lane.has()) continue;
      try {
        await lane.send();
        _diag(`DELIVER_TELEGRAM_OK id=${task?.id} via=${lane.via}`);
        return true;
      } catch (e) {
        logError("sched_telegram_delivery", e, `id=${task && task.id} via=${lane.via}`);
      }
    }
    return false;
  }

  // OWNER 3 — chat-history append (channel 4). TOPIC ISOLATION: scheduled tasks
  // always land in HOME, never the viewed topic (cross-contamination). Logs,
  // never throws — delivery already happened.
  function _schedPersistHomeHistory(relay, task, text) {
    const label = task?.label || task?.task || task?.message || "Scheduled task";
    const _inTopic = relay.topicManager && relay._activeTopicId && relay._activeTopicId !== "home";
    let _schHist = relay.history;
    if (_inTopic) {
      try {
        _schHist = relay.topicManager.loadTopicHistory("home") || [];
      } catch (e) {
        // Fall back to the in-memory history, but say so: a permanently
        // unreadable HOME history means the room silently loses context.
        logError("sched_topic_history_load", e, `id=${task && task.id}`);
      }
    }
    _schHist.push(
      { role: "user", content: `[Scheduled] ${label}`, channel: "scheduled", timestamp: Date.now() },
      { role: "assistant", content: text, channel: "scheduled", timestamp: Date.now() },
    );
    if (_schHist.length > 200) _schHist = _schHist.slice(-100);
    if (_inTopic) {
      try {
        relay.topicManager.saveTopicHistory("home", _schHist);
      } catch (e) {
        // Delivery already happened; a failed persist must be visible but
        // must not abort the fire cycle.
        logError("sched_topic_history_save", e, `id=${task && task.id}`);
      }
    } else if (typeof relay.saveHistory === "function") relay.saveHistory();
  }

  // _deliverScheduledResult — thin sequencer over the three owners above.
  ChatroomRelay.prototype._deliverScheduledResult = async function (
    task,
    text,
    provider = "unknown",
    result = null,
    streamId = null,
  ) {
    _diag(`DELIVER_START id=${task?.id} textLen=${text?.length || 0} provider=${provider}`);

    if (_schedSkipRetryFailure(task, provider)) return;

    try {
      // Channel 1: Desktop UI
      const _responseId = streamId || "scheduled-" + (task?.id || Date.now()) + "-" + Date.now();
      this.broadcastToDesktop({
        text,
        sender: "YOY",
        isAI: true,
        timestamp: Date.now(),
        responseId: _responseId,
        renderedByNewChat: true, // SCHED-DESKTOP-FIX: renderer renders THIS copy; stream-done below must NOT eat its dedup
      });

      // SCHED-DESKTOP-FIX (2026-10-21): the stream-done broadcast was REMOVED.
      // Scheduled delivery has NO stream-chunk and NO stream bubble, so that
      // event always hit the renderer's no-bubble branch: it registered the
      // responseId dedup and set _lastStreamedText, which then caused the held
      // 500ms new-chat render (streaming-primary race hold) to be dropped as a
      // "duplicate" -> full report silently vanished from the desktop UI
      // (Telegram kept working -> Boss saw "AME stopped" while it was running).
      // The new-chat payload above (with renderedByNewChat flag) is the one
      // true render for this delivery. stream-done remains for real streams.

      // Channel 2: YOY Link
      try {
        if (this.yoyLinkRef?.send) {
          await this.yoyLinkRef.send(text);
          _diag(`DELIVER_YOYLINK_OK id=${task?.id}`);
        }
      } catch (e) {
        logError("sched_yoylink_delivery", e, `id=${task && task.id}`);
      }

      // Channel 3: Telegram — owner: _schedDeliverTelegram (A→B→C cascade)
      const _tgDelivered = await _schedDeliverTelegram(this, task, text);
      if (!_tgDelivered) {
        _diag(`DELIVER_TELEGRAM_FAILED id=${task?.id} — no delivery source available`);
      }

      // Channel 4: chat history — owner: _schedPersistHomeHistory (HOME only)
      try {
        _schedPersistHomeHistory(this, task, text);
      } catch (e) {
        logError("sched_history_append", e, `id=${task && task.id}`);
      }

      _diag(`DELIVER_DONE id=${task?.id} tgDelivered=${_tgDelivered}`);
    } catch (e) {
      logError("sched_deliver_fatal", e, `id=${task && task.id}`);
    }
  };

  // _trackExecution: the authoritative JSON-history version lives in
  // relay-local-ai-methods.js (applied later in relay.js, so it wins).
  // fireCount/lastFiredAt persistence is owned by runtime/scheduler/index.js
  // (_fireRecurring → store.updateTask). The old stats-only shadow here was
  // dead code and risked double-incrementing fireCount if apply order changed.
}

module.exports = { applyScheduledTaskMixin };
