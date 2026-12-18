// ── YOY stream-chunk registration + typing-indicator reaper — lifted from index-inline-1.js (AME u243 seam-2, 2026-11-02) ──
// Contract: zone registered inline inside index-inline-1.js DOMContentLoaded callback;
// timing preserved — head calls _yoyRegisterStreamChunk() at the original call-site
// (R99 wrapper+stub). Cross-file bindings (_streamId/_streamText/_streamBubble/
// _streamTTSBuffer/_streamTTSActive/log, _seenResponseIds via the C157 window-bridge
// global-object fallback — same mechanism as stream-done.js) resolve through the shared
// global lexical scope under index.html script-order loading. _pendingOnNewChatRenders
// is promoted to script scope at the top of the head so bare refs here stay legal.
// ── single-owner step helpers — CC-split of _yoyRegisterStreamChunk (row 5.5 cc100):
// bodies moved byte-verbatim (indent-only change); cross-file bindings still resolve
// through the shared global lexical scope (R99 contract, unchanged); call order and
// every early-return site identical to the monolith. ──
function _startTypingReaper(_warned) {
  // ── TYPING-INDICATOR ORPHAN REAPER (2026-08-23) ──────────────────────
  // Ultimate safety net: ANY code path that leaves a #typing-indicator in
  // the DOM (topic-mismatch early returns, dedup skips, aborted streams,
  // cold-start edge cases) gets cleaned up here. showTypingIndicator's own
  // 30s/90s safety timers can be cancelled by hideTypingIndicator calls
  // from unrelated events; this reaper is independent and cannot be
  // cancelled. 620s = just past the typing bubble's own 600s dead-bubble
  // window — long thinking tasks (Ultra) are never reaped while live.
  const _typingReaperTimer = setInterval(() => {
    try {
      const _orphan = document.getElementById("typing-indicator");
      if (!_orphan) return;
      const _bornAt = parseInt(_orphan.dataset.bornAt || "0", 10);
      if (!_bornAt) {
        _orphan.dataset.bornAt = String(Date.now());
        return;
      }
      if (Date.now() - _bornAt > 620000) {
        console.warn(
          "[TYPING-DEBUG] REAPER: removing orphaned typing indicator (age " +
            Math.round((Date.now() - _bornAt) / 1000) +
            "s) — a cleanup path missed it",
        );
        _orphan.remove();
        if (typeof clearProgressHeartbeat === "function") clearProgressHeartbeat();
      }
    } catch (_reaperErr) {
      if (!_warned.reaper) {
        _warned.reaper = true;
        console.warn("[TYPING-DEBUG] REAPER: tick threw (interval keeps running):", _reaperErr?.message || _reaperErr);
      }
    }
  }, 15000);
  if (_typingReaperTimer && _typingReaperTimer.unref) _typingReaperTimer.unref(); // AME W1109: bind handle — 15s reaper must not pin renderer teardown
}

function _bufferChunkForOtherTopic(data, _chunkTopic, _activeTopic, _warned) {
  // v1.5.218 (B) PER-TOPIC STREAM BUFFER: chunks for a NON-active topic
  // are captured, not dropped. When the user switches back, the buffered
  // text flushes into the stream bubble — a live continuation, not a gap.
  try {
    if (!window._topicStreamBuffers) window._topicStreamBuffers = {};
    const buf = (window._topicStreamBuffers[_chunkTopic] = window._topicStreamBuffers[_chunkTopic] || {
      streamId: data.streamId,
      text: "",
      done: false,
    });
    if (buf.streamId !== data.streamId) {
      buf.streamId = data.streamId;
      buf.text = "";
    }
    if (data.isFirst) buf.text = "";
    if (typeof data.chunk === "string") buf.text += data.chunk;
    else if (typeof data.textDelta === "string") buf.text += data.textDelta;
    else if (typeof data.text === "string" && data.isFull) buf.text = data.text;
    if (data.done || data.isDone) buf.done = true;
  } catch (_bufErr) {
    if (!_warned.buffer) {
      _warned.buffer = true;
      console.warn(
        "[TYPING-DEBUG] per-topic stream buffer failed (delivery continues):",
        _bufErr?.message || _bufErr,
      );
    }
  }
  console.warn("[TYPING-DEBUG] stream-chunk buffered for other topic", {
    chunkTopic: _chunkTopic,
    activeTopic: _activeTopic,
  });
}

function _reuseStreamBubble(_prevBubble, _chunkHasText) {
  // Same stream already has a bubble — reuse it, don't duplicate
  _streamId = data.streamId;
  _streamText = "";
  _streamBubble = _prevBubble.querySelector(".message-bubble") || _streamBubble;
  if (_chunkHasText) {
    // P1 debt 2026-11-19: head label = NEWEST step time — advance in place via
    // the single owner (forward-only), instead of re-stamping a fresh label.
    _advanceHeadTime(_prevBubble, Date.now());
  }
  // fall through to chunk-append below with the reused bubble
}

function _noteSkippedEmptyFirstChunk(data) {
  // (3) no existing bubble AND this chunk is empty → do NOT create
  // an empty bubble. A later chunk with real text will create it.
  _streamId = data.streamId;
  _streamText = "";
  if (window.__yoyDebugStream)
    console.warn("[STREAM-GUARD] skipped empty-first-chunk bubble for", data.streamId);
}

function _startNewStreamBubble(data, messages, _warned) {
  // First chunk: remove typing indicator, create new message bubble
  document.getElementById("typing-indicator")?.remove();
  clearProgressHeartbeat();
  _streamId = data.streamId;
  _streamText = "";

  // ── Progressive TTS: reset buffer on new stream ──────────────────
  _streamTTSBuffer = "";
  _streamTTSActive =
    _ttsEnabled &&
    !window._suppressTTS &&
    typeof _ttsEnqueue === "function" &&
    (!data.topicId || !window.TopicSidebar || data.topicId === window.TopicSidebar._activeTopicId);
  if (_streamTTSActive) {
    if (typeof _ttsClearQueue === "function") _ttsClearQueue(); // clear any previous queue
    // Resolve TTS language once per stream (FIX RENDER-03 F4: safe-parse — corrupt JSON killed the whole chunk handler)
    let _cfg = {};
    try {
      _cfg = JSON.parse(localStorage.getItem("yoy-personality") || "{}") || {};
    } catch (_cfgErr) {
      if (!_warned.cfg) {
        _warned.cfg = true;
        console.warn(
          "[TYPING-DEBUG] yoy-personality prefs unparseable (defaults used):",
          _cfgErr?.message || _cfgErr,
        );
      }
    }
    // Prefer DOM dropdown (populated from config.json on load) over stale localStorage
    const _domLang = document.getElementById("p-lang-primary")?.value;
    const _domRespMode = document.getElementById("p-response-lang-mode")?.value;
    const _domRespLang = document.getElementById("p-response-lang")?.value;
    _streamTTSLang =
      (_domRespMode || _cfg.responseLangMode) === "specified"
        ? _domRespLang || _cfg.responseLang || _domLang || _cfg.langPrimary || "en"
        : _domLang || _cfg.langPrimary || "en";
  }

  const div = document.createElement("div");
  div.className = "message assistant";
  div.id = "stream-msg-" + data.streamId;

  const bubble = document.createElement("div");
  bubble.className = "message-bubble";
  bubble.style.whiteSpace = "pre-wrap";
  // EMPTY-BUBBLE-FIX v2 (b): set the data-stream-id attribute the old
  // reuse guard always queried — keeps legacy selectors working.
  bubble.setAttribute("data-stream-id", String(data.streamId));
  div.appendChild(bubble);

  _applyMsgTime(div, 0); // single owner; tsMs recorded so continuations advance head forward-only

  messages.appendChild(div);
  _streamBubble = bubble;
  // ── Create persistent streaming footer at the bottom of the bubble ──
  _createStreamFooter(bubble);
}

function _ackStreamChunk(data, _warned) {
  // ── Desktop delivery ACK (2026-08-23): notifyStreamAck lives on window.YOY (preload), NOT electronAPI.
  // Un-ACKed streams → relay falls back to broadcastToDesktop. History: git log 2026-08-23.
  try {
    if (window.YOY && typeof window.YOY.notifyStreamAck === "function") {
      window.YOY.notifyStreamAck(data.streamId);
    } else if (window.electronAPI && window.electronAPI.notifyStreamAck) {
      window.electronAPI.notifyStreamAck(data.streamId);
    } else {
      console.warn("[TYPING-DEBUG] ACK bridge missing on BOTH namespaces (YOY + electronAPI)");
    }
  } catch (_ackErr) {
    if (!_warned.ack) {
      _warned.ack = true;
      console.warn(
        "[TYPING-DEBUG] stream ACK bridge threw (relay fallback still covers delivery):",
        _ackErr?.message || _ackErr,
      );
    }
  }
}

function _pumpProgressiveTTS(data) {
  // ── Progressive TTS: extract complete sentences and enqueue ─────────
  if (
    _streamTTSActive &&
    data.chunk &&
    (!data.topicId || !window.TopicSidebar || data.topicId === window.TopicSidebar._activeTopicId)
  ) {
    _streamTTSBuffer += data.chunk;
    // Extract complete sentences from the buffer
    let match;
    let extracted = "";
    let lastIdx = 0;
    _SENTENCE_RE.lastIndex = 0;
    while ((match = _SENTENCE_RE.exec(_streamTTSBuffer)) !== null) {
      const sentence = match[0].trim();
      if (sentence.length >= _MIN_SENTENCE_LEN) {
        // Strip markdown + sanitize foreign chars before enqueueing
        const clean =
          typeof _sanitizeTTSText === "function"
            ? _sanitizeTTSText(stripForSpeech(sentence), _streamTTSLang)
            : stripForSpeech(sentence);
        if (clean && typeof _ttsEnqueue === "function") {
          _ttsEnqueue(clean);
          extracted += sentence;
        }
      }
      lastIdx = _SENTENCE_RE.lastIndex;
    }
    // Keep remaining buffer (partial sentence) for next chunk
    if (extracted) {
      _streamTTSBuffer = _streamTTSBuffer.slice(lastIdx);
      if (typeof _ttsDequeueNext === "function") _ttsDequeueNext(); // kick off TTS queue
    }
  }
}

function _appendChunkFastPath(data) {
  if (_streamBubble && _streamContent) {
    // Split on newlines — collapse double newlines to single <br> to reduce paragraph gap during streaming
    const parts = data.chunk.split("\n");
    let prevWasEmpty = false;
    parts.forEach((part, idx) => {
      if (part.length > 0) {
        _streamContent.appendChild(document.createTextNode(part));
        prevWasEmpty = false;
      }
      if (idx < parts.length - 1) {
        // Skip double-blank lines (would produce <br><br> = huge gap) — use single <br>
        const isEmpty = part.length === 0;
        if (!(isEmpty && prevWasEmpty)) _streamContent.appendChild(document.createElement("br"));
        prevWasEmpty = isEmpty;
      }
    });
  }
}

function _yoyRegisterStreamChunk() {
  // bounded once-logs: a throwing path warns ONCE per page-load, never per 15s tick / per chunk
  const _warned = { reaper: false, buffer: false, cfg: false, ack: false };
  _startTypingReaper(_warned);

  if (window.YOY && window.YOY.onStreamChunk) {
    window.YOY.onStreamChunk((data) => {
      // [P3-170] staging-aware append target — stream bubble must land in the
      // same container as the user message during boot history staging
      const messages = window._yoyChatTarget ? window._yoyChatTarget() : document.getElementById("messages");

      // ── TOPIC ISOLATION FIX ──────────────────────────────────────────
      // If this stream belongs to a DIFFERENT topic than the one currently
      // visible, do NOT render it in this view. The AI is still thinking in
      // the original topic — don't let its text "follow" the user around.
      const _activeTopic = (window.TopicSidebar && window.TopicSidebar._activeTopicId) || "home";
      const _chunkTopic = data.topicId || null;
      if (_chunkTopic && _chunkTopic !== _activeTopic) {
        _bufferChunkForOtherTopic(data, _chunkTopic, _activeTopic, _warned);
        return;
      }

      // ── DEDUP: responseId already in _seenResponseIds → onNewChat rendered it first; skip bubble ──
      if (data.responseId && _seenResponseIds.has(data.responseId)) {
        if (_streamId !== data.streamId) {
          _streamId = data.streamId;
          _streamText = "";
        }
        return; // skip bubble — onNewChat rendered it first
      }

      // EMPTY-BUBBLE-FIX v2 (2026-09-13, resolved): reuse = id-based lookup +
      // data-stream-id set + never create a bubble for an empty chunk.
      // Full incident write-up: git log 2026-09-13 "50 empty bubbles".
      if (data.isFirst || _streamId !== data.streamId) {
        // ── Streaming-primary race fix: if onNewChat was holding a full-text
        // render for this responseId, cancel it — streaming wins, giving the
        // user the thinking→streaming transition instead of a full-text pop. ──
        if (data.responseId && _pendingOnNewChatRenders.has(data.responseId)) {
          clearTimeout(_pendingOnNewChatRenders.get(data.responseId));
          _pendingOnNewChatRenders.delete(data.responseId);
        }
        // (1)+(2) id-based reuse for the same streamId: reuse any existing
        // empty bubble for this stream (anywhere in the list, not just
        // last-child) instead of stacking duplicates.
        const _prevBubble = document.getElementById("stream-msg-" + data.streamId);
        const _chunkHasText = typeof data.chunk === "string" && data.chunk.trim().length > 0;
        if (_prevBubble) {
          _reuseStreamBubble(_prevBubble, _chunkHasText);
        } else if (!_chunkHasText) {
          _noteSkippedEmptyFirstChunk(data);
          return;
        } else {
          _startNewStreamBubble(data, messages, _warned);
        }
      }

      // INTERNAL-MEMORY-LEAK FIX (2026-09-14): relay sends reset:true when it
      // detects an internal-memory block mid-stream — clear the bubble so nothing
      // is left visible.
      if (data.reset) {
        _streamText = "";
        if (_streamContent) _streamContent.textContent = "";
        return;
      }
      // Last-line defence (renderer): never paint the internal-memory block even
      // if a chunk slips past the main-process guard.
      if (/\[\[INTERNAL-MEMORY-CONTEXT\]\]|RELEVANT FACTS:|KNOWLEDGE BASE PREVIEWS:/.test(_streamText + data.chunk)) {
        _streamText = "";
        if (_streamContent) _streamContent.textContent = "";
        return;
      }

      // Append chunk text — FAST PATH: append only the new chunk, no full re-render per chunk.
      // Full markdown rendering happens at stream-done (like Telegram). Fixes streaming jerkiness.
      _streamText += data.chunk;
      _streamCharCount = _streamText.length; // drives live counter in typing bubble

      _ackStreamChunk(data, _warned);

      _pumpProgressiveTTS(data);
      _appendChunkFastPath(data);

      // Smart auto-scroll — only scroll if user is near the bottom (within 120px)
      // Prevents yanking user away when they scroll up to re-read during streaming
      const _distFromBottom = messages.scrollHeight - messages.scrollTop - messages.clientHeight;
      if (_distFromBottom < 120) messages.scrollTop = messages.scrollHeight;
    });
    log("Registered stream-chunk listener");
  }
}
