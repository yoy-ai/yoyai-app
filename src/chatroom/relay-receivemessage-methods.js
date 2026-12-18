/**
 * relay-receivemessage-methods.js — receiveMessage family extracted from relay.js
 * (C85; spec: HugoDay/AME/specs/c85-relay-receivemessage-family-split-spec.md).
 * Zone relay.js L1937-2333 @ pin 9cda8771: receiveMessage / _isMessageSupplement /
 * _commitMerge. Module-scope dep: logger only. Transforms (3 sig + 3 close)
 * pinned byte-exact by r87 G2; content pin owned by r87 G5 — never duplicated here.
 */

const logger = require("../runtime/logger");
const { BrowserWindow } = require("electron"); // fix 2026-10-22 audit: bare BrowserWindow at L385 — no electron require in this part → smart-merge-notify silently never sent (swallowed ReferenceError, 9th missing-import of the AME era)


// [2026-11-18 debt-beat] D17 gated channels: static set. It used to be rebuilt as
// a fresh 10-element array on EVERY inbound message (per-call allocation inside
// receiveMessage). One owner, materialised once at module load.
const _D17_GATED_CHANNELS = [
  "slack",
  "line",
  "wecom",
  "weixin",
  "dingtalk",
  "lark",
  "matrix",
  "qq",
  "messenger",
  "zalo",
];

// Applied via applyReceiveMessageMethods(ChatroomRelay.prototype) at bottom of relay.js
function applyReceiveMessageMethods(proto) {
  // ── receiveMessage single owners (2026-11-18 debt-beat) ─────────────────
  // receiveMessage was CC 47 because it inlined five mechanisms, two of them
  // twice. Each now has exactly one owner here; the public entrypoint is a
  // sequencer. Gate order and behaviour are unchanged.

  // D17 sender gate (fail-closed): may this message proceed?
  proto._recvSenderGateOk = function(channelName, messageData) {
    const _chCfg = (this.config && this.config.channels && this.config.channels[channelName]) || {};
    const _allow = Array.isArray(_chCfg.allowedIds) ? _chCfg.allowedIds.map(String) : [];
    const _who = String((messageData && (messageData.userId || messageData.chatId || messageData.from)) || "");
    if (_allow.length === 0 || !_who || !_allow.includes(_who)) {
      logger.info(
        "[Relay] SENDER-GATE(" + channelName + "): dropped message from unauthorized sender " + (_who || "?"),
      );
      return false;
    }
    return true;
  };

  // Readiness gate: wait max 15s for a startup promise, then proceed anyway.
  proto._recvAwaitReady = async function(promise, timeoutMsg, logMsg, onTimeout) {
    if (!promise) return;
    try {
      await Promise.race([
        promise,
        new Promise((_, reject) => setTimeout(() => reject(new Error(timeoutMsg)), 15000)),
      ]);
    } catch (_) {
      if (onTimeout) onTimeout();
      logger.debug(logMsg);
    }
  };

  // [E2 USER-PREEMPT] A human beats background work, always.
  proto._recvPreemptBackground = function(topicId) {
    if (!this.yar || typeof this.yar.noteUserActivity !== "function") return;
    try {
      this.yar.noteUserActivity();
      const _bgKilled =
        typeof this.yar.abortBackground === "function" ? this.yar.abortBackground("user-preempt") : 0;
      if (_bgKilled > 0) {
        logger.info(`[E2] Preempted ${_bgKilled} background run(s) for user message on "${topicId}"`);
      }
    } catch (e) {
      logger.warn(`[E2] Preempt failed (message still processed): ${e.message}`);
    }
  };

  // SmartMerge changes AI ordering only, never UI display: the supplement must
  // still reach the desktop chatroom or the user sees their message vanish.
  proto._recvBroadcastSupplement = async function(channelName, text, messageData) {
    try {
      await this.broadcastToDesktop({
        role: "user",
        channel: channelName,
        text,
        sender: `[${channelName}]`,
        isAI: false,
        timestamp: Date.now(),
        attachments: messageData.attachments || undefined,
      });
    } catch (_) {
      logger.warn("[SmartMerge] Failed to broadcast supplement to desktop — user may not see merged message");
    }
  };

  // Debounced merge commit — clear-timer + re-arm + commit-failure path in one place.
  proto._recvScheduleMergeCommit = function(channelName, messageData, resolve) {
    if (this._mergeDebounceTimer) clearTimeout(this._mergeDebounceTimer);
    this._mergeDebounceTimer = setTimeout(async () => {
      try {
        await this._commitMerge(channelName, messageData, resolve);
      } catch (e) {
        logger.error(`[SmartMerge] Commit failed: ${e.message}`);
        resolve(null);
      }
    }, this._mergeDebounceMs);
  };

  // P3 PARALLEL: hand the processing globals back to the most-recent still-running
  // topic; clear them when this was the last one (or the registry is missing).
  proto._recvReleaseProcessingState = function(topicId) {
    if (!this._processingByTopic || !this._processingByTopic.delete(topicId) || this._processingByTopic.size === 0) {
      this._recvClearProcessingState();
      return;
    }
    const _last = [...this._processingByTopic.entries()].pop();
    this._isProcessing = true;
    this._processingStartTime = _last[1].startTime;
    this._currentMessageText = _last[1].text;
    this._currentMessageTopic = _last[0];
  };

  proto._recvClearProcessingState = function() {
    this._isProcessing = false;
    this._processingStartTime = 0;
    this._currentMessageText = "";
  };

  // ── Smart Merge: Detect supplement messages ─────────────────────

  // ── Smart Merge: Commit merge — abort AI, combine, reprocess ──────

  proto.receiveMessage = async function(channelName, messageData) {
    // ── E16 QA BUSY-GATE (2026-10-18, Charles) ─────────────────────────────
    // While a qa-self-chat benchmark run is in flight, a human typing into the
    // eval window interleaves with the task session and corrupts it (overnight
    // GAIA: one task answered "No question was provided in this session" right
    // after Boss typed "hi"). QA-routed messages carry qaSelfChatVisiblePrompt
    // and are ALWAYS allowed; everything else gets a polite deferral.
    if (global.__qaRunInFlight && !messageData?.qaSelfChatVisiblePrompt) {
      const _who = String(messageData?.text || "").slice(0, 60);
      logger.info(`[QA-Gate] benchmark in flight — deferring ${channelName} input: "${_who}"`);
      return {
        success: false,
        deferred: true,
        error: "QA benchmark in progress — input deferred (try again after the run).",
      };
    }

    // Snapshot the merge generation at receive time. If a smart-merge bumps
    // the generation while this message is processing, this run has been
    // superseded — it must NOT clear shared processing state on exit.
    const _recvMergeGen = this._mergeGeneration || 0;

    // -- D17 SENDER-GATE (2026-10-13): channels WITHOUT handler-level gates must
    // not accept messages unless the sender is in the channel's configured
    // allowlist (fail-closed). Telegram/Discord/WhatsApp gate in their handlers.
    if (_D17_GATED_CHANNELS.includes(channelName)) {
      try {
        if (!this._recvSenderGateOk(channelName, messageData)) return;
      } catch (_e) {
        logger.warn("[Relay] SENDER-GATE(" + channelName + ") check failed - dropping (fail-closed)", _e);
        return;
      }
    }

    // ── Readiness Gate: wait for relay.init() to complete ────────────────
    // init() is async but main.js doesn't await it. If the user sends a message
    // before YAR/AIEngine/SmartRouter are fully initialized, the message would
    // hit partially-wired systems → "unknown error" or silent bubble.
    // Gate here so the first message waits (max 15s) for init to finish.
    await this._recvAwaitReady(
      this._relayReady,
      "relay init timeout",
      "[Relay] receiveMessage: init() still running after 15s — proceeding anyway",
    );

    // ── Renderer readiness gate ──────────────────────────────────────
    // Wait (max 15s) for the renderer to signal it has registered its
    // stream-chunk / relay-processing-started listeners. Without this, a
    // Telegram message that arrives immediately after restart streams into
    // a renderer that isn't listening yet → empty bubble + no "thinking"
    // indicator + full response dumping in all at once. See constructor.
    await this._recvAwaitReady(
      this._rendererReady ? null : this._rendererReadyPromise,
      "renderer ready timeout",
      "[Relay] receiveMessage: renderer ready timeout — proceeding anyway",
      () => {
        this._rendererReady = true; // timeout path — proceed anyway
      },
    );

    // ── Smart Message Merge System ──────────────────────────────────
    // When AI is actively processing and user sends another message,
    // decide: is this a supplement (merge) or a new topic (queue)?
    const _msgText = (messageData.text || "").trim();
    const _now = Date.now();
    const _elapsed = this._isProcessing ? _now - (this._processingStartTime || _now) : 0;

    // Never merge slash commands — always process immediately
    const _isSlashCmd = _msgText.startsWith("/");

    // ⚠️ TOPIC PARALLELISM: Only merge supplements from the SAME topic currently processing.
    // If the user switched topics while topic A is running, a message in topic B is a NEW
    // task for B — it must NOT be merged into A's turn. This is the merge half of the
    // parallel multi-tasking fix (the queue half is the per-topic chain in the default path).
    const _incomingTopic =
      (messageData && (messageData.topicId || messageData._boundTopicId)) || this._activeTopicId || "home";
    const _sameTopicProcessing = this._currentMessageTopic === null || this._currentMessageTopic === _incomingTopic;

    // ── [:302 T13-E ECHO-DROP 2026-11-29] Byte-identical transport echo of the
    // IN-FLIGHT turn (same topic, trimmed text byte-equals _currentMessageText)
    // is DROPPED at intake — before E2 preemption and before SmartMerge.
    // WHY: live evidence 2026-11-29 15:54:54 to 15:55:00 (main.log:6473-6474):
    // one desktop turn's own text echoed back 5.4s in, _isMessageSupplement
    // returned true (unconditional <60s band), MERGE path ran, _commitMerge
    // ABORTED the in-flight run and re-ran it = second GENERATION of the same
    // question (two different assistant replies persisted to one topic).
    // Queuing it (default path) would re-generate too (depth-2 serial chain).
    // Narrow contract: drop ONLY when processing, same topic, and trimmed
    // incoming text byte-equals the in-flight turn's text. A genuine resend
    // AFTER completion (_isProcessing=false) still processes; different text
    // (human supplement) still merges; cross-topic still queues; probe and
    // slash-command bands are untouched: this guard fires ONLY on text that
    // byte-equals the in-flight turn, which probes and slash commands never do.
    if (
      this._isProcessing &&
      !_isSlashCmd &&
      _sameTopicProcessing &&
      this._currentMessageText &&
      _msgText === this._currentMessageText
    ) {
      logger.info(
        `[SmartMerge] :302 echo-drop: byte-identical transport echo of in-flight turn dropped (${_elapsed}ms in) - "${_msgText.substring(0, 50)}"`,
      );
      return { success: true, deduped: true, droppedEcho: true };
    }

    // ── [E2 USER-PREEMPT 2026-10-29] A human beats background work, always ────
    // WHY: background work (AME mission units, scheduled tasks) runs under
    // source:"scheduled" and can hold the engine for minutes. A message typed
    // meanwhile simply queued behind it — the user saw "no response". Background
    // work is resumable (the unit parks and the scheduler retries later); a human
    // waiting at the keyboard is not. So every inbound human message (a) opens a
    // 2-minute "user active" window that background runners check before starting,
    // and (b) aborts any in-flight background run. Human-to-human turns are never
    // touched (abortBackgroundRuns only sweeps source == "scheduled").
    this._recvPreemptBackground(_incomingTopic);

    // [FIX 2026-09-22 PHONE-MERGE-SWALLOW] Messages from phones (yoy-link channel)
    // are NEVER treated as SmartMerge supplements. Live E2E evidence 2026-09-22
    // 01:59-02:05 UTC: phone message was captured on WS, relay phone_connected
    // logged, relay.receiveMessage entered — but while the desktop AI was mid-run
    // (<60s window), _isMessageSupplement returned true (short text) and the
    // message vanished: _commitMerge aborted the CURRENT run and re-enqueued a
    // merged turn whose requestedOutcome never contained the phone text
    // (turn-checkpoint.json verified). Result: "user typed on phone, AI never
    // saw it" — the #1 Chat Link complaint for 25 turns. Phone messages now
    // queue normally and are processed in order.
    // [FIX 2026-10-29 BRIAN/DAVID STOP-LOOP] Automated transport diagnostics
    // ("[W284 D20-g-8] Please reply with the single word PONG-STREAM and
    // nothing else. Automated transport diagnostic.") are SHORT messages, so the
    // <100-char heuristic classified them as human supplements mid-run:
    // _commitMerge ABORTED the in-flight run and re-ran with the probe text
    // merged into the working prompt. Both agents reported "something keeps
    // stopping me after I start a task" (David log 14:42:10 abort → W284
    // PROMPT-ECHO; Brian failure-log clusters of "Task stopped by user" with no
    // scoped-abort line = the relay-level controller in _commitMerge). Probes
    // must queue normally — never trigger the merge-abort.
    const _isAutomatedProbe =
      /^\s*[\[(]W\d+/i.test(_msgText) || // wave-tagged probes: [W284 D20-g-8] …
      /(?:automated\s+transport\s+|automated\s+)diagnostic/i.test(_msgText) ||
      /reply\s+with\s+the\s+single\s+word/i.test(_msgText) || // canned-reply demand
      /\bPONG-\w{1,32}\b|\bPONG\b/.test(_msgText); // pong-family transport probes

    // [FIX 2026-11-29 :302 T13-E] Intake-echo guard — a byte-identical transport
    // echo of the in-flight message arriving mid-run is NOT a supplement. Live
    // evidence (T13 multi-window, 2026-11-28): echo 2 at +5.4s into the run took
    // the merge path; _commitMerge aborted GEN 1 and re-enqueued the text joined
    // as "MSG\n\n[Additional note]: MSG" — a form _isRepeatIntake cannot recognise
    // (normalized text differs) -> a full second generation (2x PROMPT-ECHO + two
    // different replies persisted). The merge band runs BEFORE _pmUserIntake's
    // dedup, so it must consult the same window: a peek (records nothing) hit here
    // means transport duplicate -> drop with NO buffer push, NO yar.abort, NO
    // re-enqueue. Same-topic scope matches the dedup's own recognition surface.
    if (
      this._isProcessing &&
      _sameTopicProcessing &&
      typeof this._pmUserIntakePeekEcho === "function" &&
      this._pmUserIntakePeekEcho(_msgText)
    ) {
      logger.info(
        `[Relay] Intake-echo guard: dropped mid-run transport duplicate (${_elapsed}ms into processing): "${_msgText.substring(0, 50)}"`,
      );
      return { success: true, duplicateDropped: true };
    }

    const _looksLikeSupplement =
      !_isSlashCmd &&
      channelName !== "yoy-link" &&
      _sameTopicProcessing &&
      !_isAutomatedProbe &&
      this._isMessageSupplement(_msgText, _elapsed);

    if (this._isProcessing && _looksLikeSupplement && _elapsed < this._mergeMaxAge) {
      // ── MERGE PATH: Buffer the message, abort current run, merge ──
      // FIX: Still broadcast to desktop so the user sees their message in the chatroom.
      // SmartMerge should only affect AI processing order, not UI display.
      if (channelName !== "desktop") await this._recvBroadcastSupplement(channelName, _msgText, messageData);
      logger.info(`[SmartMerge] Supplement detected (${_elapsed}ms into processing): "${_msgText.substring(0, 50)}"`);

      this._pendingMergeBuffer.push({
        text: _msgText,
        channelName,
        messageData,
        timestamp: _now,
      });

      // Debounce — if no more messages arrive in _mergeDebounceMs, commit the merge
      return new Promise((resolve) => this._recvScheduleMergeCommit(channelName, messageData, resolve));
    }

    // ── DEFAULT PATH: Per-topic serial queue (Plan v8 — parallel multi-tasking) ──
    // (slash commands, new topics, or processing finished)
    // ⚠️ TOPIC PARALLELISM: Bind the topic at RECEIVE time (authoritative), then run
    // this message on THAT topic's OWN promise chain. Each topic has an independent
    // queue, so topic B can start while topic A is still processing — true multi-task.
    const _receiveTopicId = messageData?.topicId || this._activeTopicId || "home";
    messageData._boundTopicId = _receiveTopicId;
    this._topicDepths[_receiveTopicId] = (this._topicDepths[_receiveTopicId] || 0) + 1;
    const queueDepth = this._topicDepths[_receiveTopicId];
    if (queueDepth > 1) {
      logger.debug(
        `[Chatroom] Topic "${_receiveTopicId}" queued (depth: ${queueDepth}): ${messageData.text?.substring(0, 30)}`,
      );
    }
    const topicChain = this._topicQueues[_receiveTopicId] || Promise.resolve();
    const nextInQueue = topicChain
      .then(
        () => this._processMessage(channelName, messageData),
        () => this._processMessage(channelName, messageData),
      )
      .finally(() => {
        this._topicDepths[_receiveTopicId] = Math.max(0, (this._topicDepths[_receiveTopicId] || 1) - 1);
      });
    this._topicQueues[_receiveTopicId] = nextInQueue;
    // Reuse the global queue pointer for backward-compat (Telegram etc. awaiting it)
    this._messageQueue = nextInQueue;
    const result = await nextInQueue;
    // Race check: if a smart-merge bumped the generation while this message
    // was processing, the merged run now owns the state — do NOT clear it.
    if (this._mergeGeneration === _recvMergeGen) {
      // P3 PARALLEL: deregister this topic's run; keep globals alive if
      // another topic is still processing (transfer to most-recent owner).
      this._recvReleaseProcessingState(_receiveTopicId);
    }
    return result;
  };

  // ── Smart Merge: Heuristic for detecting supplement messages ──────
  proto._isMessageSupplement = function(text, elapsedMs) {
    if (!text || text.length === 0) return false;

    // Always treat as supplement in first 60s (most common case)
    if (elapsedMs < 60000) return true;

    // After 60s, check for supplement signals
    const _text = text.toLowerCase();
    const supplementPatterns = [
      /^(also|additionally|also add|also include|plus|and|and also|oh|oh wait|wait|actually|actually also|btw|by the way|note|p\.s|reminder|don't forget|don't forget|one more thing|lastly|finally|before that|instead of)/i,
      /^(please (also|add|include|make sure|ensure|note))/i,
      /\b(ignore|instead|actually|correction|update|revise|change|modify|scratch that|nevermind|wait no)\b/i,
    ];
    for (const re of supplementPatterns) {
      if (re.test(text)) return true;
    }

    // Short messages (< 100 chars) after 60s are likely supplements
    if (text.length < 100) return true;

    // Otherwise treat as new topic
    return false;
  };

  // ── Smart Merge: Commit the merge — abort AI, combine messages ────
  proto._commitMerge = async function(channelName, originalMessageData, resolveFn) {
    const _merged = this._pendingMergeBuffer.splice(0);
    this._mergeDebounceTimer = null;

    if (_merged.length === 0) {
      // Nothing to merge — process normally
      this._messageQueueDepth = (this._messageQueueDepth || 0) + 1;
      const nextInQueue = this._messageQueue
        .then(
          () => this._processMessage(channelName, originalMessageData),
          () => this._processMessage(channelName, originalMessageData),
        )
        .finally(() => {
          this._messageQueueDepth = Math.max(0, (this._messageQueueDepth || 1) - 1);
        });
      this._messageQueue = nextInQueue;
      try {
        const result = await nextInQueue;
        resolveFn(result);
      } catch (e) {
        logger.error(`[SmartMerge] Process (empty merge) failed: ${e.message}`);
        resolveFn(null);
      }
      return;
    }

    logger.info(`[SmartMerge] Committing merge: ${_merged.length} supplement message(s) + aborting current run`);

    // 1. Abort the current AI run
    // 1. SNAPSHOT the original text BEFORE aborting — the old run's finally
    //    block clears _currentMessageText and may fire during the 200ms settle
    //    window below, silently dropping the original message from the merge.
    const _originalText = this._currentMessageText || "";

    // P5 SCOPED-ABORT (2026-10-17): only kill the topic being merged — parallel
    // topics' in-flight runs must survive untouched.
    const _mergeTopicId = this._currentMessageTopic || this._activeTopicId || "home";
    if (this.yar && typeof this.yar.abort === "function") {
      try {
        this.yar.abort({ reason: "smart-merge", topicId: _mergeTopicId });
      } catch (_) {
        this.yar.abort("smart-merge");
      }
    }
    if (this._taskAbortController) {
      this._taskAbortController.abort("smart-merge");
      this._taskAbortController = null;
    }
    this._missionKilled = true;
    // [A5 FIX 2026-11-23] source tag + token: merge suppressions stay scoped to this merge
    // run, and the 5s timer can never clear a newer kill.
    this._missionKillSource = "smart-merge";
    const _mergeKillTok = (this._missionKillToken = (this._missionKillToken || 0) + 1);
    if (this._missionKilledByTopic) this._missionKilledByTopic.add(_mergeTopicId);
    // EMPTY-BUBBLE-FIX (2026-09-05): the re-run reuses the same stream closure —
    // flag it so the first TEXT chunk of the re-run resets isFirst (relay stream cb).
    this._yarMergeRestarted = true;
    setTimeout(() => {
      if (this._missionKillToken !== _mergeKillTok) return;
      this._missionKilled = false;
      this._missionKillSource = null;
      if (this._missionKilledByTopic) this._missionKilledByTopic.delete(_mergeTopicId);
    }, 5000);

    // Give the abort 200ms to settle
    await new Promise((r) => setTimeout(r, 200));

    // 2. Clear processing state so next message starts fresh.
    // NOTE: Only clear _isProcessing — keep _currentMessageText intact so
    // the merged message preserves the original text. The old run's finally
    // block may still fire after abort; we prevent it overwriting
    // state by setting a merge-generation marker below.
    this._isProcessing = false;
    this._processingStartTime = 0;
    const _mergeGen = (this._mergeGeneration || 0) + 1;
    this._mergeGeneration = _mergeGen;

    // 3. Build merged message text (uses the pre-abort snapshot above)
    // Fixed 2026-09-25 SMART-MERGE LIVE LEAK: the DCI [[INTERNAL-MEMORY-CONTEXT]]
    // block can land in the merge buffer / _currentMessageText and the unsanitised
    // _mergedText was echoed into the chatroom UI ("giant internal block glued on"
    // the message). Save-path (topic-manager / channel-methods) already strips
    // these markers; stripping per fragment BEFORE the join closes the last
    // live path.
    const _stripInternalCtx = (s) => {
      if (typeof s !== "string" || !s) return s;
      let out = s;
      // paired block (non-greedy)
      out = out.replace(/\[\[INTERNAL-MEMORY-CONTEXT\]\][\s\S]*?\[\[\/INTERNAL-MEMORY-CONTEXT\]\]\s*/g, "");
      // orphan open — everything after it is injected memory
      out = out.replace(/\[\[INTERNAL-MEMORY-CONTEXT\]\][\s\S]*$/g, "");
      // stray close
      out = out.replace(/\[\[\/INTERNAL-MEMORY-CONTEXT\]\]/g, "");
      // defence-in-depth: unmarked DCI recall signature
      out = out.replace(/\u{1F4CC} RELEVANT FACTS:[\s\S]*$/u, "");
      return out.trim();
    };
    const _supplements = _merged.map((m) => _stripInternalCtx(m.text));
    const _cleanOriginal = _stripInternalCtx(_originalText);
    const _mergedText = [_cleanOriginal, ..._supplements].filter(Boolean).join("\n\n[Additional note]: ");

    logger.debug(`[SmartMerge] Merged text length: ${_mergedText.length} (original: ${_originalText.length})`);

    // 4. Send the merged message through normal processing
    const mergedMessageData = {
      ...originalMessageData,
      text: _mergedText,
      _isMerged: true,
      _mergeCount: _merged.length,
    };

    // Send a brief notification to the user
    try {
      const _wins = BrowserWindow.getAllWindows?.() || [];
      for (const win of _wins) {
        win.webContents.send("smart-merge-notify", {
          message: `Merged ${_merged.length} follow-up message(s) into current task`,
          supplements: _supplements,
        });
      }
    } catch (_) {
      logger.warn(`[SmartMerge] smart-merge-notify broadcast failed: ${_.message}`);
    }

    // 5. Process the merged message through the normal queue
    this._messageQueueDepth = (this._messageQueueDepth || 0) + 1;
    const nextInQueue = this._messageQueue
      .then(
        () => this._processMessage(channelName, mergedMessageData),
        () => this._processMessage(channelName, mergedMessageData),
      )
      .finally(() => {
        this._messageQueueDepth = Math.max(0, (this._messageQueueDepth || 1) - 1);
      });
    this._messageQueue = nextInQueue;
    try {
      const result = await nextInQueue;
      this._isProcessing = false;
      this._processingStartTime = 0;
      this._currentMessageText = "";
      resolveFn(result);
    } catch (e) {
      logger.error(`[SmartMerge] Merged message processing failed: ${e.message}`);
      this._isProcessing = false;
      this._processingStartTime = 0;
      this._currentMessageText = "";
      resolveFn(null);
    }
  };

  // ── [row257 TURN-SCOPED-MERGE 2026-11-21] Orphan-drain staleness gate ─────
  // Row 257 CROSS-TURN-MESSAGE-CONTAMINATION: a buffered supplement whose turn
  // died (task abort / SIGKILL) before _commitMerge ran stayed in
  // _pendingMergeBuffer forever — the buffer has exactly one push + one splice
  // and NO terminal drain — and fused into an UNRELATED later merge as
  // "\n\n[Additional note]: …", silently rewriting the user's next message
  // (live evidence: topics/home/history.json idx49, a tea-essay note from a
  // turn killed hours earlier was appended to a fresh unrelated send).
  // Fix: _commitMerge drops any buffered note older than the merge window
  // (_mergeMaxAge, 2 min) BEFORE committing. Fresh notes merge exactly as
  // before; only notes whose owning turn can no longer commit are drained.
  const _rawCommitMerge = proto._commitMerge;
  proto._commitMerge = function (channelName, originalMessageData, resolveFn) {
    const _buf = this._pendingMergeBuffer || [];
    if (_buf.length > 0) {
      const _maxAge = this._mergeMaxAge || 120000;
      const _now = Date.now();
      const _fresh = _buf.filter((m) => _now - (m.timestamp || 0) <= _maxAge);
      const _drained = _buf.length - _fresh.length;
      if (_drained > 0) {
        this._pendingMergeBuffer = _fresh;
        logger.info(
          `[SmartMerge] Orphan-drain: dropped ${_drained} stale buffered note(s) older than ${Math.round(_maxAge / 1000)}s before merge commit (row257 turn-scope gate)`,
        );
      }
    }
    return _rawCommitMerge.call(this, channelName, originalMessageData, resolveFn);
  };
}

module.exports = { applyReceiveMessageMethods };
