/**
 * index-tail.js — extracted from index-inline-1.js (AME Cycle 16, 2026-10-18).
 * Verbatim tail zone: original lines 2871-4268 (post-DOMContentLoaded families:
 * streaming-interrupt + topic-isolation state swap, welcome banner, sendMessage,
 * abortCurrentMission, applyTheme, addMessage media/link-preview rendering,
 * rich-content card, language/behaviour prefs, auto-export riders).
 * Loaded by index.html immediately after index-inline-1.js — classic scripts
 * share the global lexical scope; DOMContentLoaded fires after all scripts.
 * Lineage guard: src/tests/unit/r23-index-tail-split.test.js (pinned cd4b544c).
 */

// ── Desktop right-click context menu ─────────────────────────────────────

// Chat

// _sendMessageInFlight and _cachedAutomationTier are declared globally
// (above DOMContentLoaded) so they're accessible across all scopes.

// ═══ TTS SYSTEM ═══
// ═══════════════════════════════════════════════════════════════════════════════
// TTS (Text-to-Speech) System — Web Speech API + Chatterbox Fallback
// ═══════════════════════════════════════════════════════════════════════════════

let currentSpeakingMessage = null;
let ttsLanguage = localStorage.getItem("tts-language") || "auto";

// ── Streaming Interrupt & Multi-Message Architecture (Plan v2) ──
// Flow A: User presses Stop → types → sends → merged request
// Flow B: User types → sends during streaming → auto-abort → merged request
// Both flows converge to same code path: abort → buffer → merge → single request
let _pendingFollowups = [];
// _messageBuffer, _debounceTimer, _partialStreamResponse, _isAbortingForMerge
// are declared globally (above DOMContentLoaded) for cross-scope access.

// ── TOPIC-ISOLATION FIX: per-topic send/stream state ─────────────────────
// Cross-topic contamination bug: _partialStreamResponse / _messageBuffer /
// _pendingFollowups were GLOBAL, so a partial response saved in Topic A
// (e.g. China Trip, via Stop button or auto-abort) was injected into the
// next message sent in Topic B (e.g. Sliding Door Closer) as
// "[Previous partial response was interrupted]: ..." — permanently
// polluting Topic B's history and LLM context.
// Fix: on topic switch, stash the leaving topic's send state and restore
// the entering topic's state. Called from topic-sidebar.js switchTopic().
window.__topicSendStates = {};
window.__swapTopicSendState = function (fromTopicId, toTopicId) {
  if (fromTopicId === toTopicId) return;
  // 1. Stash the leaving topic's state (kept for when user returns)
  window.__topicSendStates[fromTopicId] = {
    partialStreamResponse: _partialStreamResponse,
    messageBuffer: _messageBuffer.slice(),
    pendingFollowups: _pendingFollowups.slice(),
    streamProgressSamples: _streamProgressSamples.slice(),
    streamText: _streamText, // RACE FIX: stream still running in
    streamId: _streamId, //   background belongs to LEAVING topic
    pendingAttachments:
      typeof pendingAttachments !== "undefined" && Array.isArray(pendingAttachments) ? pendingAttachments.slice() : [],
  };
  // 2. Kill the debounce timer — it belongs to the LEAVING topic.
  //    If it fired here it would merge old-topic messages into the new topic.
  if (_debounceTimer) {
    clearTimeout(_debounceTimer);
    _debounceTimer = null;
  }
  // 3. Restore (or reset) the entering topic's state
  const st = window.__topicSendStates[toTopicId];
  _partialStreamResponse = st ? st.partialStreamResponse : "";
  _messageBuffer = st ? st.messageBuffer.slice() : [];
  _pendingFollowups = st ? st.pendingFollowups.slice() : [];
  _streamProgressSamples = st ? st.streamProgressSamples.slice() : [];
  // RACE FIX: _streamText/_streamId were accumulated by the LEAVING topic's
  // stream. Without this swap, pressing Stop in the NEW topic would save the
  // OLD topic's stream text as the new topic's partial response → contamination.
  // (Bubble DOM refs are dead after messagesEl.innerHTML="" — null them.)
  _streamText = st ? st.streamText || "" : "";
  _streamId = st ? st.streamId : null;
  if (typeof pendingAttachments !== "undefined" && Array.isArray(pendingAttachments)) {
    pendingAttachments = st ? (st.pendingAttachments || []).slice() : [];
  }
  _streamBubble = null;
  _streamContent = null;
  // 4. Reset pipeline gates so the new topic can send immediately
  //    (multitasking: the old topic's background stream continues; its
  //    renders are already topic-gated by topicId checks elsewhere).
  _isAbortingForMerge = false;
  _sendMessageInFlight = false;
  _skipNextUserBubble = false;
  try {
    console.log(
      "[TopicIsolation] send-state swapped:",
      fromTopicId,
      "→",
      toTopicId,
      "(stashed partial:",
      (window.__topicSendStates[fromTopicId].partialStreamResponse || "").length + " chars,",
      "buffer:",
      window.__topicSendStates[fromTopicId].messageBuffer.length + ")",
    );
  } catch (_) {
    /* diagnostic: optional — swap already applied; a log-formatting failure must not undo it */
  }
};

const DEBOUNCE_MS = 300; // 300ms — fast enough to feel instant, catches rapid messages
const STREAM_COMPLETION_THRESHOLD = 0.9; // 90% rule — if ≥90% done, let it finish

// ── Welcome banner quick-start buttons ──
// Each button fires a real prompt through the chat pipeline so YOY
// gives a genuine, personalised AI response — not static text.
function fireWelcomePrompt(text) {
  const banner = document.getElementById("welcome-banner");
  if (banner) banner.remove();
  const input = document.getElementById("message-input");
  if (input) {
    input.value = text;
    sendMessage();
  }
}

// Legacy alias for backward compat
function sendWelcomeIntro() {
  fireWelcomePrompt("What makes YOY different from other AI assistants?");
}
// Hide welcome banner when user sends first message manually
function _hideWelcomeBanner() {
  const banner = document.getElementById("welcome-banner");
  if (banner) banner.remove();
}

// ── Onboarding modal step navigation (wizard v3 owns it; legacy obNextStep deleted r46c) ──
async function sendMessage() {
  const input = document.getElementById("message-input");
  const message = input.value.trim();
  // ── EDIT RESEND: if this send came from "Edit message", flag the ORIGINAL
  // bubble .superseded (dimmed, never deleted — same doctrine as regenerate)
  // so the thread shows one authoritative user turn instead of two.
  if (window.__yoyEditTarget) {
    try {
      const t = window.__yoyEditTarget;
      if (t.el && t.el.classList) t.el.classList.add("superseded");
    } catch (e) {
      // the edit marker is cosmetic; a detached bubble must not break the send path, but it must be observable
      if (typeof window !== "undefined" && typeof window.yoyWarnOnce === "function") window.yoyWarnOnce("send:edit-marker", e);
    }
    window.__yoyEditTarget = null;
    window.__yoyEditDraft = null;
  }
  if (message) _lastUserMessageText = message; // capture for empty-response auto-retry
  _hideWelcomeBanner(); // Remove welcome on first manual message too
  log('sendMessage called, message: "' + message + '"');
  log("currentSessionId: " + currentSessionId);

  if (!message && pendingAttachments.length === 0) return;

  // ── FLOW B: streaming/debounce active -> buffer for merged request (owner below) ──
  if (await _bufferForMergedRequest(input, message)) return;

  _sendMessageInFlight = true;
  // Tier-aware safety net: unlock after timeout matching the user's automation tier
  // Standard: 620s (10min + buffer) | Advanced: 1260s (20min + buffer) | Unlimited: 3700s (60min circuit breaker)
  // Prevents the message queue from deadlocking if the AI stream hangs, while respecting
  // the tier timeout so long tasks (code review, research) don't get cut short.
  const _tierSafetyMs = _tierSafetyTimeoutMs();
  const _safetyTimer = setTimeout(() => {
    if (_sendMessageInFlight) {
      _sendMessageInFlight = false;
      log("sendMessage safety unlock after " + Math.round(_tierSafetyMs / 1000) + "s (tier-based)");
    }
  }, _tierSafetyMs);

  // Capture and clear pending attachments
  const attachments = [...pendingAttachments];
  pendingAttachments = [];
  const preview = document.getElementById("attachment-preview");
  if (preview) preview.remove();

  // Skip user message bubble if called from _sendMergedRequest —
  // each buffered message was already shown as a queued bubble.
  _queueUserBubble(message, attachments);
  await _qaLogMessageSubmitted(message, attachments);
  input.value = "";

  // Show typing indicator
  showTypingIndicator();

  try {
    log("Calling window.YOY.sendMessage...");
    log("YOY object: " + typeof window.YOY);
    log("sendMessage function: " + typeof window.YOY?.sendMessage);

    // Unified think depth — covers all models (Qwen, Claude, OpenAI o-series, Gemini)
    // depth>0 also prepends __YOY_THINK__ for Qwen/local models (same signal as old toggle btn)
    const thinkDepthVal = parseInt(document.getElementById("think-depth-btn")?.dataset.depth || "0");
    // ── Streaming Interrupt: Include partial response context if available ──
    // Flow A: User pressed Stop → partial response saved → now sending new message
    // Flow B: Already handled by _sendMergedRequest() which pre-populates input.value
    let _finalMsg = message || "What do you see in this image?";
    if (_partialStreamResponse && !_isAbortingForMerge) {
      _finalMsg = `[Previous partial response was interrupted]:\n${_partialStreamResponse.substring(0, 500)}...\n\n[User's new message]:\n${_finalMsg}`;
      log("Including partial response context in message (" + _partialStreamResponse.length + " chars)");
      _partialStreamResponse = "";
      _streamProgressSamples = [];
    }
    const outgoingMsg = thinkDepthVal > 0 ? "__YOY_THINK__ " + _finalMsg : _finalMsg;
    const sendData = {
      sessionId: currentSessionId,
      message: outgoingMsg,
      thinkDepth: thinkDepthVal,
      deepThinking: thinkDepthVal >= 2, // [Smart Clarify] — activates Deep Think clarification at Think Depth 2+
      // [CTX-V3 BUG-E 2026-12-21] One source of truth for the context profile:
      // the same state the Settings → Advanced control writes (hardware-mlx.js
      // _contextProfileState + localStorage "yoy-context-profile").
      // The previous code read #context-profile-btn.dataset.profile — that element
      // no longer exists in index.html, so every send silently fell back to
      // "balanced" and the user's light/heavy choice was never honoured.
      contextProfile: (window._getContextProfileEntry && window._getContextProfileEntry() && window._getContextProfileEntry().profile) || (() => { try { return localStorage.getItem("yoy-context-profile") || "balanced"; } catch (e) { return "balanced"; } })(),
      // ── TOPIC BINDING FIX: Capture the topic the user is typing in AT SEND TIME.
      // Never let the relay guess the topic later (it may have switched to HOME
      // while the AI was thinking). This is what caused "message followed me to HOME".
      topicId: (window.TopicSidebar && window.TopicSidebar._activeTopicId) || "home",
    };
    // Include image attachments for vision APIs
    if (attachments.length > 0) {
      sendData.attachments = attachments.map((a) => ({
        type: a.type,
        url: a.url,
        name: a.name,
        mimeType: a.mimeType,
        // Pass path info so chatroom backend can ground read_file calls correctly
        localPath: a.localPath || a.originalPath || a.path || null,
        originalPath: a.originalPath || a.path || null,
        mediaId: a.mediaId || null,
        fileUrl: a.fileUrl || null,
      }));
    }
    // R02-F003 (2026-10-11): stamp ONE stable identity per user send. The main
    // process dedups renderer double-fires by this id (never by text), so a
    // deliberate re-send of the same text still reaches history.
    if (!sendData.clientEventId) {
      sendData.clientEventId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    }
    log("Send data: " + JSON.stringify(sendData));

    const result = await window.YOY.sendMessage(sendData);
    log("Got result: " + JSON.stringify(result).substring(0, 200));

    // Don't hide typing indicator here — keep it visible until first stream chunk arrives.
    // sendMessage() resolves fast (just HTTP POST), but LLM response takes time.
    // onStreamChunk (isFirst) handles removing the indicator when actual content starts.
    // hideTypingIndicator();

    // Relay/new-chat is the canonical assistant render path.
    // Rendering direct success replies here duplicates the same response in desktop chat.
    // Only render explicit error fallbacks locally.
    // ROW renderer:error-path-must-reset-stop-button — a failed turn returns here with
    // {success:false, error:"No provider returned an answer: …"} and NEVER emits
    // stream-done, so nothing else releases the chat controls. Reset them here or the
    // Stop button stays on screen and the renderer looks permanently busy.
    if (result && result.error) {
      const errDetails = result.errorDetails || result.error;
      addMessage("⚠️ " + errDetails, "assistant");
      _resetChatControlsAfterFailedTurn();
    } else if (result && (result.duplicateDropped || result.duplicate)) {
      // [2026-12-07 Charles] The relay dropped this send as a transport echo. Nothing will ever
      // stream, so the typing indicator and the Stop button must go NOW — before this the UI showed
      // "glm is thinking…" for as long as the user watched, with no turn and no error.
      log("sendMessage: relay dropped a duplicate send — releasing chat controls");
      hideTypingIndicator();
      _resetChatControlsAfterFailedTurn();
    } else if (typeof result === "string") {
      // ROW renderer:error-path-must-reset-stop-button-string-shape - the legacy key walk
      // resolves a failed turn as a PLAIN STRING: relay-pm-errorhumanize-family.js:11
      // assigns a template literal in EVERY branch (e.g. "⏳ I'm being rate limited..."),
      // and relay-pm-steps/legacy-fallback.js:136-139 returns it. A string carries no
      // .error, so the object branch above never fired - the humanised banner was dropped
      // and the Stop button stayed on screen with Send + input disabled until a reload.
      // Render the banner (unless blank) and always release the controls.
      const banner = result.trim();
      if (banner) addMessage(banner, "assistant");
      _resetChatControlsAfterFailedTurn();
    }
  } catch (e) {
    console.warn("[Chat] send error: " + e.message);
    // If this is our internal timeout sentinel, keep the streaming indicator alive.
    // The AI thinking motion indicator (stream/char/token) already shows the user
    // that processing is ongoing — no need for a redundant text message.
    if (e.message?.includes?.("fetch") || e.message?.includes?.("ECONNREFUSED") || e.message?.includes?.("network")) {
      hideTypingIndicator();
      addMessage("⚠️ Connection error — please check if YOY is running.", "assistant");
      _resetChatControlsAfterFailedTurn();
    }
  }

  _sendMessageInFlight = false;

  _drainNextFollowup();
}

// Terminal failure of the current turn: no stream will arrive, so this is the only
// place that can release the main chat controls (Stop hidden, Send usable, input open).
// Called from the sendMessage() error branch and its connection-error catch.
function _resetChatControlsAfterFailedTurn() {
  // Stop's visual state has ONE owner: src/renderer/js/stop-control.js.
  if (typeof applyStopState === "function") {
    applyStopState(document.getElementById("stop-btn"), { phase: "stopped" });
  }
  const sendBtn = document.getElementById("send-btn");
  if (sendBtn) sendBtn.disabled = false;
  // Real markup id is #message-input; #chat-input stays as a harmless legacy fallback.
  for (const inputId of ["message-input", "chat-input"]) {
    const input = document.getElementById(inputId);
    if (input) input.disabled = false;
  }
  if (typeof hideTypingIndicator === "function") hideTypingIndicator();
}

function _tierSafetyTimeoutMs() {
    const tier = _cachedAutomationTier || "standard";
    if (tier === "unlimited") return 3700000; // 61.7 min — circuit breaker only
    if (tier === "advanced") return 1260000; // 21 min
    return 620000; // 10.3 min
}

async function _bufferForMergedRequest(input, message) {
  if (!(_sendMessageInFlight || _debounceTimer)) return false;
  // Capture what the user is trying to send
  const newMessage = { message, attachments: [...pendingAttachments] };

  // Clear input immediately so user can keep typing
  input.value = "";
  const preview = document.getElementById("attachment-preview");
  if (preview) preview.remove();
  pendingAttachments = [];

  // If debounce is already active (rapid messages 2nd, 3rd...), just buffer and return
  if (_debounceTimer) {
    _messageBuffer.push(newMessage);
    log("Debounce active — buffering rapid message #" + _messageBuffer.length + ": " + message.substring(0, 40));
    addMessage(message || "• Queued", "user", [], null, { queued: true, queuePosition: _messageBuffer.length });
    return true;
  }

  // 90% Rule: Check if stream is nearly complete
  // If ≥90% done (heuristic: growth rate slowing), let it finish — append as follow-up
  const streamProgress = _estimateStreamProgress();
  if (streamProgress >= STREAM_COMPLETION_THRESHOLD) {
    // Stream is nearly done — queue as follow-up instead of aborting
    _pendingFollowups.push(newMessage);
    log("Stream ≥90% done (" + Math.round(streamProgress * 100) + "%) — queuing as follow-up instead of abort");
    const queueNum = _pendingFollowups.length;
    addMessage(message || "• Queued", "user", [], null, { queued: true, queuePosition: queueNum });
    return true;
  }

  // Stream not near completion — AUTO-ABORT (Flow B)
  log("Auto-aborting stream for merged request — progress: " + Math.round(streamProgress * 100) + "%");

  // Save partial response
  _partialStreamResponse = _streamText || "";

  // Abort the current mission (same as Stop button)
  _isAbortingForMerge = true;
  try {
    await window.YOY?.abortMission?.();
    // Kill active stream
    if (window._activeStream) {
      window._activeStream.close();
      window._activeStream = null;
    }
    // Clear streaming UI state
    if (typeof _removeStreamFooter === "function") _removeStreamFooter();
    // Safety net: remove empty dead bubble (abort path)
    if (_streamBubble) {
      const _cEl = _streamBubble.querySelector(".stream-content");
      const _realTxt = _cEl ? (_cEl.textContent || "").trim() : (_streamBubble.textContent || "").trim();
      if (_realTxt.length === 0) {
        try {
          _streamBubble.closest(".message")?.remove();
        } catch (_) {
          /* cleanup: expected — bubble may already be detached by abort path */
        }
      }
    }
    _streamBubble = null;
    _streamContent = null;
    _streamText = "";
    _streamId = null;
    _streamTTSActive = false;
    _streamTTSBuffer = "";
    _stopStreamTimer();
    // The aborted turn is over. If the replacement turn never starts (the
    // merged send throws before showTypingIndicator), nothing else would ever
    // release the control — so hand it a terminal phase here; a real next turn
    // re-arms `running` immediately after.
    // Stop's visual state has ONE owner: src/renderer/js/stop-control.js.
    if (typeof applyStopState === "function") {
      applyStopState(document.getElementById("stop-btn"), { phase: "stopped" });
    }
    document.getElementById("typing-indicator")?.remove();
    clearProgressHeartbeat();
  } catch (e) {
    log("Auto-abort error (non-fatal): " + e.message);
    /* cleanup: best-effort — already trailed via log() above */
  }

  // Keep _sendMessageInFlight = true during debounce to prevent race condition
  // (rapid 2nd/3rd messages will hit the _debounceTimer guard above instead)

  // Buffer this message
  _messageBuffer.push(newMessage);

  // Show the user's message immediately
  addMessage(message || "• Queued", "user", [], null, { queued: true, queuePosition: _messageBuffer.length });

  // Show "processing your updates..." indicator
  showTypingIndicator();

  // Debounce: wait for more rapid messages
  clearTimeout(_debounceTimer);
  _debounceTimer = setTimeout(() => {
    _debounceTimer = null;
    _sendMergedRequest();
  }, DEBOUNCE_MS);
  return true;
}

function _queueUserBubble(message, attachments) {
  if (!_skipNextUserBubble) {
    addMessage(
      message || (attachments.length > 0 ? "• Sent " + attachments.length + " file(s)" : ""),
      "user",
      attachments,
    );
  }
  _skipNextUserBubble = false; // reset flag
}

async function _qaLogMessageSubmitted(message, attachments) {
  try {
    await window.YOY.qaLogEvent?.(
      "message_submitted",
      {
        source: "desktop-ui",
        messageLength: message ? message.length : 0,
        containsAttachment: attachments.length > 0,
        attachmentCount: attachments.length,
      },
      { process: "renderer" },
    );
  } catch (_) {
    /* telemetry: best-effort — qa analytics must never block the send path */
  }
}

function _drainNextFollowup() {
  if (_pendingFollowups.length > 0) {
    const next = _pendingFollowups.shift();
    log("Processing queued follow-up: " + (next.message || "(attachments)").substring(0, 40));
    // Pre-populate and send the next queued message
    const input = document.getElementById("message-input");
    input.value = next.message || "";
    if (next.attachments && next.attachments.length > 0) {
      pendingAttachments = next.attachments;
    }
    // Small delay to let UI settle
    setTimeout(() => sendMessage(), 200);
  }
}

// ── Stream progress estimator for 90% rule ──
// Heuristic: tracks character count growth rate.
// If stream has been running and growth has slowed significantly, it's likely near completion.
// Conservative: only triggers for long responses that have clearly slowed down.
// _streamProgressSamples declared globally (above DOMContentLoaded)
function _estimateStreamProgress() {
  const charCount = (_streamText || "").length;
  if (charCount === 0) return 0;
  if (charCount < 100) return 0.05;
  if (charCount < 300) return 0.15;
  if (charCount < 600) return 0.3;
  // For responses > 600 chars, use growth rate heuristic
  const now = Date.now();
  _streamProgressSamples.push({ chars: charCount, time: now });
  if (_streamProgressSamples.length > 3) _streamProgressSamples.shift();
  if (_streamProgressSamples.length >= 2) {
    const oldest = _streamProgressSamples[0];
    const newest = _streamProgressSamples[_streamProgressSamples.length - 1];
    const timeDelta = newest.time - oldest.time;
    const charDelta = newest.chars - oldest.chars;
    if (timeDelta > 0) {
      const growthRate = charDelta / (timeDelta / 1000); // chars/sec
      if (growthRate > 200) return 0.4;
      if (growthRate > 100) return 0.55;
      if (growthRate > 50) return 0.7;
      if (growthRate > 20) return 0.8;
      return 0.9; // Very slow growth — likely near done
    }
  }
  return 0.5;
}

// ── Merged Request: combines buffered messages into single AI request ──
async function _sendMergedRequest() {
  if (_messageBuffer.length === 0) {
    _isAbortingForMerge = false;
    _sendMessageInFlight = false;
    return;
  }

  log("_sendMergedRequest: sending " + _messageBuffer.length + " buffered message(s)");

  // Combine all buffered messages into one coherent text
  let mergedMessage = "";
  const allAttachments = [];

  if (_messageBuffer.length === 1) {
    mergedMessage = _messageBuffer[0].message || "";
    if (_messageBuffer[0].attachments) allAttachments.push(..._messageBuffer[0].attachments);
  } else {
    const parts = [];
    if (_partialStreamResponse) {
      parts.push("[Previous partial response was interrupted. The user has additional input below.]\n");
    }
    _messageBuffer.forEach((msg) => {
      if (msg.message) parts.push(msg.message);
      if (msg.attachments) allAttachments.push(...msg.attachments);
    });
    mergedMessage = parts.join("\n\n");
  }

  // Clear buffer and unlock send gate
  _messageBuffer = [];
  _partialStreamResponse = "";
  _isAbortingForMerge = false;
  _streamProgressSamples = [];
  _sendMessageInFlight = false; // Unlock — was kept true during debounce

  // Send via normal sendMessage path — but skip user message rendering
  // because each buffered message was already shown as a queued bubble.
  // We set a flag so sendMessage() knows to skip addMessage() for "user" role.
  _skipNextUserBubble = true;

  const input = document.getElementById("message-input");
  input.value = mergedMessage;
  if (allAttachments.length > 0) {
    pendingAttachments = allAttachments;
  }

  // Small delay to ensure abort fully propagated
  setTimeout(() => sendMessage(), 100);
}

// ── Stop / abort current AI mission ──────────────────────────────────────
// MUST live inside DOMContentLoaded — references _streamText, _sendMessageInFlight,
// _isAbortingForMerge, etc. which are scoped to this callback.
// Exposed globally via window.abortCurrentMission for HTML onclick binding.
async function abortCurrentMission() {
  // 0. Mark this turn as user-aborted BEFORE anything else. The stream-done handler
  //    (_sdMaybeAutoRetryEmpty) suppresses its empty-response auto-retry when it sees
  //    this flag — without a writer the guard is dead and Stop on a not-yet-streaming
  //    turn silently re-sends the user's prompt. Consumed once by that handler; the
  //    timer is only a safety net so a stale flag cannot block a later cold-start retry.
  window._lastAbortWasUserStop = true;
  clearTimeout(window._lastAbortWasUserStopTimer);
  window._lastAbortWasUserStopTimer = setTimeout(() => {
    window._lastAbortWasUserStop = false;
  }, 15000);
  try {
    // 1. Tell main process to abort
    await window.YOY?.abortMission?.();
    // 2. Kill any active EventSource/stream
    if (window._activeStream) {
      window._activeStream.close();
      window._activeStream = null;
    }
    // 3. Clear thinking state
    const typingEl = document.getElementById("typing-indicator");
    if (typingEl) typingEl.style.display = "none";
    // 4. Re-enable input
    const sendBtn = document.getElementById("send-btn");
    if (sendBtn) sendBtn.disabled = false;
    const chatInput = document.getElementById("chat-input");
    if (chatInput) chatInput.disabled = false;
    // 5. Visual feedback — acknowledge the abort, then the owner retires the
    //    control to idle. The old code re-armed "⏹ Stop" after 1.5s, which
    //    could leave a dead red button on a turn that was already over.
    if (typeof applyStopState === "function") {
      applyStopState(document.getElementById("stop-btn"), { phase: "stopping" });
    }

    // ── Streaming Interrupt: Save partial response for Flow A context ──
    if (_streamText && _streamText.length > 0 && !_isAbortingForMerge) {
      _partialStreamResponse = _streamText;
      log("Stop button: saved partial response (" + _streamText.length + " chars) for next message context");
    }
    // Reset streaming progress tracking
    _streamProgressSamples = [];

    // Clear streaming state
    if (typeof _removeStreamFooter === "function") _removeStreamFooter();
    // Safety net: remove empty dead bubble (stop-button path)
    if (_streamBubble) {
      const _cEl2 = _streamBubble.querySelector(".stream-content");
      const _realTxt2 = _cEl2 ? (_cEl2.textContent || "").trim() : (_streamBubble.textContent || "").trim();
      if (_realTxt2.length === 0) {
        try {
          _streamBubble.closest(".message")?.remove();
        } catch (_) {
          /* cleanup: expected — bubble may already be detached by stop-button path */
        }
      }
    }
    _streamBubble = null;
    _streamContent = null;
    _streamText = "";
    _streamId = null;
    _streamTTSActive = false;
    _streamTTSBuffer = "";
    if (typeof _stopStreamTimer === "function") _stopStreamTimer();
    clearProgressHeartbeat();

    // Unlock send gate so user can type new message
    _sendMessageInFlight = false;
    // Clear any debounce/buffer state from Flow B
    _debounceTimer = null;
    _messageBuffer = [];
    _isAbortingForMerge = false;

    showToast("Mission aborted", "info");
  } catch (e) {
    // Even on error, unlock the send gate — deadlocks are worse than double-sends
    _sendMessageInFlight = false;
    _debounceTimer = null;
    _messageBuffer = [];
    _isAbortingForMerge = false;
    showToast("Stop: " + e.message, "error");
  }
}
window.abortCurrentMission = abortCurrentMission; // expose for HTML onclick
window.sendMessage = sendMessage; // expose for HTML onclick (send-btn)

function applyTheme(theme) {
  const root = document.documentElement;
  const themes = {
    default: {
      primary: "#0284c7",
      primaryLight: "#EBF5FF",
      bg: "#FFFFFF",
      text: "#1E293B",
    }, // YOY standard — white bg, sky blue
    dark: {
      primary: "#0ea5e9",
      primaryLight: "#1E293B",
      bg: "#0F172A",
      text: "#E2E8F0",
    }, // Dark — navy bg, light blue accent
    blue: {
      primary: "#0284c7",
      primaryLight: "#EBF5FF",
      bg: "#F8FAFC",
      text: "#1E293B",
    }, // Blue — subtle off-white bg
    green: {
      primary: "var(--success)",
      primaryLight: "var(--success-light)",
      bg: "#FFFFFF",
      text: "#1E293B",
    }, // Green — success accent
    sunset: {
      primary: "#D97706",
      primaryLight: "#FFFBEB",
      bg: "#FFFAF0",
      text: "#1E293B",
    }, // Sunset — warm amber accent
  };
  const t = themes[theme] || themes.default;
  root.style.setProperty("--primary", t.primary);
  root.style.setProperty("--primary-light", t.primaryLight);
  root.style.setProperty("--bg", t.bg);
  root.style.setProperty("--text", t.text);
  localStorage.setItem("YOY-theme", theme);
}

async function toggleAutoStart() {
  const enabled = document.getElementById("auto-start").checked;
  let _res = null;
  try {
    _res = await window.YOY.setAutoStart(enabled);
  } catch (e) {
    console.error("toggleAutoStart failed:", e);
    const box = document.getElementById("auto-start");
    if (box) box.checked = !enabled; // revert: the setting was never persisted
    showToast("❌ Could not update auto-start: " + (e?.message || e), "error");
    return;
  }
  // [2026-11-23 11:00 code review] The main process used to answer {success:true} even when the OS refused to register
  // the startup entry, so this line promised "YOY will start with Windows!" regardless. Report what actually happened:
  // saved-in-YOY and accepted-by-the-OS are two different facts.
  if (_res && _res.osApplied === false) {
    showToast("⚠️ " + (_res.message || "Saved in YOY, but your system did not apply it."), "warning");
    return;
  }
  showToast(enabled ? "YOY will start with Windows!" : "Auto-start disabled.", "success");
}

async function toggleStartupSetting(setting) {
  const idMap = {
    autostart: "startup-autostart",
    notifications: "startup-notifications",
    minimised: "startup-minimised",
  };
  const elementId = idMap[setting];
  if (!elementId) return;

  const enabled = document.getElementById(elementId)?.checked || false;
  try {
    assertIpcOk(await window.YOY.saveStartupSetting(setting, enabled), "save startup setting");
    showToast(`${setting} ${enabled ? "enabled" : "disabled"}`, "success");
  } catch (e) {
    console.error("Error saving startup setting:", e);
  }
}

function quickReply(text) {
  document.getElementById("message-input").value = text;
  sendMessage();
}
let autoScroll = true;


// ── Rich Content Card — inline document/spreadsheet/text viewer ──────────
// Renders file content directly in the chatroom so users never need to
// open a folder. Copy / Download / Open buttons are all in the card.
function saveLanguagePreference(lang) {
  try {
    // v1.6: actually SWITCH the UI — i18n-apply.js engine
    if (window.setUiLanguage) {
      window.setUiLanguage(lang, { toast: false });
      showToast("🌐 Language updated", "success");
      return;
    }
    // Fallback (engine not loaded): persist only
    var saved = (function(){try{return JSON.parse(localStorage.getItem("YOY-account")||"{}")||{}}catch(_){return {}}})();
    saved.uiLanguage = lang;
    localStorage.setItem("YOY-account", JSON.stringify(saved));
    showToast("Language saved (restart to apply)", "success");
  } catch (e) {
    console.warn("[Prefs] language save failed: " + e.message);
  }
}
function saveAppBehaviour() {
  try {
    var prefs = {
      startWithWindows: document.getElementById("toggle-startup")?.checked || false,
      startMinimised: document.getElementById("toggle-minimised")?.checked || false,
      minimiseToTray: document.getElementById("toggle-tray")?.checked || false,
      notifications: document.getElementById("toggle-notify")?.checked || false,
    };
    localStorage.setItem("YOY-app-behaviour", JSON.stringify(prefs));
    if (window.electronAPI && window.electronAPI.invoke) {
      window.electronAPI.invoke("app:set-behaviour", prefs).catch(function (e) {
        console.warn("[Prefs] app:set-behaviour invoke failed: " + (e && e.message));
      });
    }
  } catch (e) {
    console.warn("[Prefs] app-behaviour save failed: " + e.message);
  }
}
// ── KNOWLEDGE.md viewer ───────────────────────────────────────────────────

// ── auto-export inline functions to window scope ──
if (typeof _attachTokenBadge !== "undefined") window._attachTokenBadge = _attachTokenBadge;
if (typeof _createAssistantBubble !== "undefined") window._createAssistantBubble = _createAssistantBubble;
if (typeof _createStreamFooter !== "undefined") window._createStreamFooter = _createStreamFooter;
if (typeof _escapeHTML !== "undefined") window._escapeHTML = _escapeHTML;
if (typeof _estimateStreamProgress !== "undefined") window._estimateStreamProgress = _estimateStreamProgress;


if (typeof _isSystemError !== "undefined") window._isSystemError = _isSystemError;
if (typeof _phaseLabel !== "undefined") window._phaseLabel = _phaseLabel;
if (typeof _sendMergedRequest !== "undefined") window._sendMergedRequest = _sendMergedRequest;
if (typeof _stripTTSMarkdown !== "undefined") window._stripTTSMarkdown = _stripTTSMarkdown;
if (typeof _tierSafetyMs !== "undefined") window._tierSafetyMs = _tierSafetyMs;
if (typeof normalizeMediaKey !== "undefined") window.normalizeMediaKey = normalizeMediaKey;
if (typeof onMove !== "undefined") window.onMove = onMove;
if (typeof onUp !== "undefined") window.onUp = onUp;
if (typeof quickReply !== "undefined") window.quickReply = quickReply;
if (typeof sendWelcomeIntro !== "undefined") window.sendWelcomeIntro = sendWelcomeIntro;
if (typeof fireWelcomePrompt !== "undefined") window.fireWelcomePrompt = fireWelcomePrompt;
if (typeof dismissOnboarding !== "undefined") window.dismissOnboarding = dismissOnboarding;
if (typeof splitIntoBubbles !== "undefined") window.splitIntoBubbles = splitIntoBubbles;
if (typeof startTextareaResize !== "undefined") window.startTextareaResize = startTextareaResize;
if (typeof toggleAutoStart !== "undefined") window.toggleAutoStart = toggleAutoStart;
if (typeof toggleStartupSetting !== "undefined") window.toggleStartupSetting = toggleStartupSetting;
if (typeof updateClock !== "undefined") window.updateClock = updateClock;
