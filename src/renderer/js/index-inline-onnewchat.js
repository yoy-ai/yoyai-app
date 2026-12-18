// [AME C731 seam / u243 / C100 pattern] relay onNewChat listener + streaming-response
// handler tail lifted from js/index-inline-1.js — byte-verbatim inside registrar fn;
// called from part A DCL at original position (registration-time preserved).
// load order: index-inline-1.js < THIS (call-time dep). Shared state: script scope (R99).
function _yoyRegisterOnNewChatTail() {
  // Listen for incoming messages from relay (synced from Telegram/other channels + AI responses)
  // C157: shared via window — C100 split moved stream-done into index-inline-stream-done.js,
  // which references this Set cross-file. A closure const here made every cross-file access
  // throw "ReferenceError: _recentMsgDedup is not defined" (renderer log, 15 hits since 20/10).
  let _recentMsgDedup = window._recentMsgDedup;
  if (!_recentMsgDedup) window._recentMsgDedup = _recentMsgDedup = new Set();
  if (window.YOY && window.YOY.onNewChat) {
    window.YOY.onNewChat((data) => {
      // ── TOPIC ISOLATION: only render messages for the ACTIVE topic ──
      // Messages carrying a topicId (AI responses + desktop sends) are routed
      // to their chatroom. Skip render if the user is viewing a different topic —
      // the message appears when they switch back (history reload). Matches the
      // stream-chunk guard below. Legacy callers (Telegram/phone sync) without
      // topicId keep legacy behavior (render wherever active).
      if (
        data.topicId &&
        window.TopicSidebar &&
        window.TopicSidebar._activeTopicId &&
        data.topicId !== window.TopicSidebar._activeTopicId
      ) {
        // v1.5.218 (C): buffer the full response for its topic instead of
        // dropping it. Combined with (B) the user gets a seamless
        // continue-reading experience when they switch back.
        _yoyBufferTopicMessage(data);
        return;
      }
      // DEDUP LAYER 1 (strongest): responseId — relay sends same _yarResponseId in stream-done
      // AND broadcastToDesktop new-chat. If stream-done already registered the responseId,
      // this new-chat is a duplicate from broadcastToDesktop — skip immediately.
      if (data.isAI && data.responseId && _seenResponseIds.has(data.responseId)) {
        log("onNewChat: responseId dedup — already shown via stream-done, skipping: " + data.responseId);
        return;
      }

      // DEDUP LAYER 2: text prefix + 3s window (catches cases without responseId — legacy engine path)
      // AI responses: use '||ai' key to match stream-done dedup key (channel excluded —
      // broadcastToDesktop doesn't always set channel, it becomes "unknown" which breaks matching)
      // QA self-chat visible prompts must use a distinct key so they are not collapsed into normal desktop-user suppression paths.
      const dedupKey = _yoyDedupKeyFor(data);
      if (_recentMsgDedup.has(dedupKey)) {
        log("Dedup: skipping duplicate");
        return;
      }
      _recentMsgDedup.add(dedupKey);
      setTimeout(() => _recentMsgDedup.delete(dedupKey), 3000);

      log(
        "Relay message: " +
          (data.sender || "unknown") +
          " isAI=" +
          (data.isAI || false) +
          " ch=" +
          (data.channel || "?"),
      );
      if (data.isAI && !(data.text || "").trim() && !data.attachments && !data.toolCalls) {
        // EMPTY-BROADCAST GUARD (2026-09-04): empty isAI text = stream-done won the broadcast race; skip the dead 26px bubble (attachments/toolCalls excepted) — stream-done renders the real text.
        console.warn("[TYPING-DEBUG] onNewChat: dropped EMPTY AI broadcast (stream race — stream-done will render)", {
          responseId: data.responseId,
          sender: data.sender,
        });
        window._streamSilenceWatchdog && window._streamSilenceWatchdog(data.responseId); // 2026-09-28: arm 120s watchdog — if stream-done never arrives, auto-recover instead of hanging forever
        return;
      }
      if (data.isAI) {
        // Streaming-primary race fix (500ms hold window) + render — single owner: _yoyScheduleAiRender (file tail)
        _yoyScheduleAiRender(data);
        return;
      }
      if (data.isQASelfChat && data.channel === "desktop") {
        // QA self-chat should show the injected desktop-side prompt in visible chat history
        addMessage(window._channelEchoText(`[${data.sender || "QA Self-Chat"}]`, data.text), "user", data.attachments);
      } else if (data.channel && data.channel !== "desktop") {
        // User message from another channel (Telegram, etc.) show as incoming user msg
        addMessage(window._channelEchoText(data.sender || `[${data.channel}]`, data.text), "user", data.attachments);
      }
      // Skip normal desktop user messages already shown by sendMessage() in UI
    });
    log("Registered new-chat listener");
  }

  // ============================================
  // STREAMING RESPONSE HANDLER
  // Shows AI response word-by-word as it arrives
  // ============================================
  // _streamBubble, _streamText, _streamId are declared globally (above DOMContentLoaded)
  // so sendMessage() and abortCurrentMission() can access them.
  // C157: shared via window (see _recentMsgDedup note above) — stream-done file registers
  // responseIds here cross-file; closure const broke that with "ReferenceError: _seenResponseIds is not defined".
  let _seenResponseIds = window._seenResponseIds;
  if (!_seenResponseIds) window._seenResponseIds = _seenResponseIds = new Set(); // Guard: track responseIds from stream-done so onNewChat deduplicates AI turns
  // [u243 seam-2] _pendingOnNewChatRenders decl promoted to script scope (head top) — cross-file lexical (R99)

  _yoyRegisterStreamWatchdog(); // [u243 seam-4] WD+CS+UC+KB lifted

  // ── TTS segment queue — moved to outer scope (see below _ttsAudio) ────

  // ── Split long AI response into digestible bubbles ─────────────────────────
  // Returns a single-element array for short responses (no split).
  // For long responses, splits at markdown headings (## / ###) first,
  // then falls back to paragraph-break grouping up to BUBBLE_MAX_CHARS each.
  // Lowered thresholds (Apr 27 2026): Boss wants separate bubbles, not one big block.
  // Previous: 480/320 — too high, most 300-500 char responses stayed as one bubble.

  _yoyRegisterStreamChunk();

  _yoyRegisterStreamDone();

  _yoyRegisterRelayListeners();

  _yoyRegisterIpcListeners();

  // Auto-save chat on exit
  window.onbeforeunload = () => {
    try {
      const messages = document.getElementById("messages");
      if (messages && messages.children.length > 0) {
        const text = (messages.innerText || messages.textContent || "").substring(0, 200000); // 200K cap — multi-MB history threw QuotaExceeded (RENDER-03 F7, resolved)
        localStorage.setItem("YOY-last-chat", text);
      }
    } catch (e) {
      console.warn("onbeforeunload: chat autosave skipped:", e?.message || e); // storage full/quota — unload must not throw
    }
  };

  // Window controls - only if custom titlebar buttons exist (frame: false mode)
  const btnMin = document.getElementById("btn-minimize");
  const btnMax = document.getElementById("btn-maximize");
  const btnClose = document.getElementById("btn-close");
  if (btnMin)
    btnMin.addEventListener("click", () => {
      if (window.YOY?.minimizeWindow) window.YOY.minimizeWindow();
      else window.close();
    });
  if (btnMax)
    btnMax.addEventListener("click", () => {
      if (window.YOY?.maximizeWindow) window.YOY.maximizeWindow();
    });
  if (btnClose)
    btnClose.addEventListener("click", () => {
      if (window.YOY?.closeWindow) window.YOY.closeWindow();
      else window.close();
    });
}

// ═══ [debt L184 / 2026-11-18] onNewChat cohesive helpers ═══
// Lifted from the callback (CC 44 -> 18, every helper <= 13; R99 script-scope hoist).
// State: _recentMsgDedup closure (registrar above), _seenResponseIds window bridge (C157),
// _pendingOnNewChatRenders script-scope const (u243 seam-2). Same guards/order/log/timing.
function _yoyBufferTopicMessage(data) {
  // (from topic-mismatch branch, v1.5.218 C) buffer for its topic; never break delivery.
  try {
    if (!window._topicStreamBuffers) window._topicStreamBuffers = {};
    const _bufs = window._topicStreamBuffers;
    const cbuf = (_bufs[data.topicId] = _bufs[data.topicId] || { streamId: null, text: "", done: false });
    const fullText =
      data.text !== undefined && data.text !== null ? String(data.text) : (data.message && data.message.text) || "";
    if (fullText) {
      cbuf.text = fullText;
      cbuf.done = true;
    }
  } catch (_cbErr) {
    console.warn("onNewChat: topic buffer write failed — delivering anyway:", _cbErr?.message || _cbErr); // buffering must never break delivery
  }
  log(
    "onNewChat: topic mismatch — buffered for " +
      data.topicId +
      " (active: " +
      window.TopicSidebar._activeTopicId +
      ")",
  );
  if (window.__yoyDebugStream)
    console.warn("[TYPING-DEBUG] onNewChat buffered: topic mismatch", {
      msgTopic: data.topicId,
      activeTopic: window.TopicSidebar._activeTopicId,
      typingStillVisible: !!document.getElementById("typing-indicator"),
    });
  // Response is for ANOTHER topic — the typing indicator in THIS view is orphaned; remove it.
  const _orphanTI = document.getElementById("typing-indicator");
  if (_orphanTI) {
    const _orphanAge = parseInt(_orphanTI.dataset.bornAt || "0", 10);
    if (_orphanAge && Date.now() - _orphanAge > 5000) {
      console.warn("[TYPING-DEBUG] onNewChat: removing typing indicator orphaned by topic mismatch");
      _orphanTI.remove();
      if (typeof clearProgressHeartbeat === "function") clearProgressHeartbeat();
    }
  }
}

function _yoyDedupKeyFor(data) {
  // QA self-chat gets a distinct key so it never collapses into desktop-user suppression.
  const dedupRole = data.isQASelfChat ? "qa-user" : data.isAI ? "ai" : "user";
  return data.isAI
    ? (data.text || "").substring(0, 100) + "||ai"
    : (data.text || "").substring(0, 100) + "|" + (data.channel || "") + "|" + dedupRole;
}

function _yoyScheduleAiRender(data) {
  // 500ms hold lets stream-chunk claim the responseId (thinking->streaming transition)
  // before the full text renders; falls through to immediate render on remote paths.
  if (
    data.responseId &&
    !window._seenResponseIds.has(data.responseId) &&
    !_pendingOnNewChatRenders.has(data.responseId)
  ) {
    const _holdTimer = setTimeout(() => {
      _pendingOnNewChatRenders.delete(data.responseId);
      _yoyRenderAiResponse(data);
    }, 500); // 500ms window for stream-chunk to claim this responseId
    _pendingOnNewChatRenders.set(data.responseId, _holdTimer);
    return;
  }
  if (_pendingOnNewChatRenders.has(data.responseId)) return; // already held
  _yoyRenderAiResponse(data);
}

function _yoyRenderAiResponse(data) {
  // AI response: remove typing indicator + show as assistant
  document.getElementById("typing-indicator")?.remove();
  // Terminal render: this turn has produced its final text and no stream follows, so
  // release the main chat controls here too. PM-error bubbles arrive on THIS path with
  // no result.error and no stream-done event, so neither sendMessage's reset branch nor
  // _sdTeardownStreamState fired — leaving "⏹ Stop" visible over a dead turn.
  if (typeof _resetChatControlsAfterFailedTurn === "function") _resetChatControlsAfterFailedTurn();
  clearProgressHeartbeat();
  updateContextFill();
  const mergedAttachments = [...(data.attachments || []), ..._yoyBuildToolMedia(data)];
  // Wave 2: fetch token usage then render (getLastUsage clears store, so call once)
  (async () => {
    let usageData = null;
    try {
      usageData = await window.YOY.getLastUsage?.();
    } catch (_uErr) {
      console.warn("onNewChat: getLastUsage unavailable — rendering without usage:", _uErr?.message || _uErr); // usage is cosmetic; render must proceed
    }
    addMessage(data.text, "assistant", mergedAttachments, usageData || undefined);
    if (data.responseId) window._seenResponseIds.add(data.responseId); // stream-chunk knows we rendered
    _yoyFlushQueuedImagesToBubble(); // queued tool images into the new bubble
  })();
}

function _yoyBuildToolMedia(data) {
  // toolCalls -> media items (single owner of the result->item mapping)
  return Array.isArray(data.toolCalls)
    ? data.toolCalls
        .map((tc) => tc?.result)
        .filter(Boolean)
        .flatMap((result) => {
          const items = [];
          if (result.imageUrl) items.push({ type: "image", url: result.imageUrl, alt: "Generated Image" });
          if (result.filePath && /\.(png|jpg|jpeg|gif|webp|bmp)$/i.test(result.filePath))
            items.push({ type: "image", path: result.filePath, alt: "Generated Image" });
          // Video: CDN URL for immediate playback; fall back to local file
          if (result.videoUrl) items.push({ type: "video", url: result.videoUrl });
          else if (result.videoPath)
            items.push({ type: "video", url: "file:///" + result.videoPath.replace(/\\/g, "/") });
          return items;
        })
    : [];
}

function _yoyFlushQueuedImagesToBubble() {
  const _pendingImgs = _takeQueuedImagesForActiveTopic();
  if (_pendingImgs.length === 0) return;
  const allB = document.querySelectorAll('#messages .message-bubble[data-role="assistant"]');
  const bubble = allB.length > 0 ? allB[allB.length - 1] : null;
  if (!bubble) return;
  for (const qi of _pendingImgs) {
    const img = document.createElement("img");
    img.src = qi.dataUri;
    img.alt = qi.fileName || "Image";
    img.style.cssText =
      "max-width:100%;max-height:400px;border-radius:8px;cursor:pointer;display:block;margin:8px 0 4px 0;";
    img.onerror = () => {
      img.style.display = "none";
    };
    img.onclick = () => {
      if (typeof openMediaViewer === "function") openMediaViewer(qi.dataUri, "image");
    };
    bubble.insertBefore(img, bubble.firstChild);
  }
}
