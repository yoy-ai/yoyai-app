// index-inline-footer.js — extracted from index-inline-1.js by AME C98 (2026-10-20)
// Z2-FOOTER pinned L791-935 byte-verbatim zone: persistent stream footer + queued tool images + TTS lang/regex.
// Same commit removed dead decl `let _streamContent = null;` (i1 L91, zero consumers — recon/c97-z2-verdict); zone L802 decl is now its only home.
  let _queuedToolImages = []; // images queued by tool-file-ready, injected on stream-done
  // Returns only queued images whose topic matches the current active topic.
  function _takeQueuedImagesForActiveTopic() {
    const active = (window.TopicSidebar && window.TopicSidebar._activeTopicId) || "home";
    const mine = _queuedToolImages.filter((qi) => !qi.topicId || qi.topicId === active);
    _queuedToolImages = _queuedToolImages.filter((qi) => qi.topicId && qi.topicId !== active);
    return mine;
  }

  // ── Persistent streaming footer indicator ──────────────────────────────
  let _streamFooter = null; // the footer DOM node inside the bubble
  let _streamContent = null; // content wrapper div (text goes here, footer stays below)
  let _streamFooterTimer = null; // setInterval updating elapsed + chars
  let _streamFooterStart = 0; // timestamp when streaming began

  // ── Stream step tracking variables (outer scope — accessible from all handlers) ──
  let _stepPhase = "thinking"; // thinking → working → composing
  let _stepToolCount = 0; // total tools used this message
  let _stepTokenSum = 0; // total tokens used this message
  let _stepModelName = ""; // model name for display
  // Helper: get current model label from the API status bar (instant, no waiting)
  window._getCurrentModelLabel = function _getCurrentModelLabel() {
    const apiText = document.getElementById("api-text");
    if (apiText) {
      const txt = apiText.textContent.trim();
      if (txt && !txt.includes("Error") && !txt.includes("No API") && !txt.includes("Click")) {
        return txt;
      }
    }
    return "";
  };

  // Helper: convert phase to user-friendly label
  function _phaseLabel(phase) {
    switch (phase) {
      case "thinking":
        return "Understanding your request…";
      case "working":
        return "Working on it…";
      case "composing":
        return "Composing response…";
      default:
        return null;
    }
  }

  function _createStreamFooter(bubble) {
    if (_streamFooter) return; // already created
    _streamFooterStart = Date.now();
    // W1+W2: Reset step tracking for this new message
    _stepToolCount = 0;
    _stepTokenSum = 0;
    _stepPhase = "thinking";
    _stepModelName = window._getCurrentModelLabel() || "";
    // Create an animation header (bars + label) — shown at TOP of bubble during streaming
    const animHeader = document.createElement("div");
    animHeader.id = "stream-anim-header";
    animHeader.style.cssText = "display:flex;align-items:center;gap:10px;margin-bottom:8px;";
    animHeader.innerHTML =
      '<div class="ai-bars"><div class="ai-bar"></div><div class="ai-bar"></div><div class="ai-bar"></div><div class="ai-bar"></div><div class="ai-bar"></div></div>' +
      '<span class="stream-action-label ai-lbl-desktop" id="stream-anim-label">⚡ ' +
      (window._getCurrentModelLabel() || _stepModelName
        ? (window._getCurrentModelLabel() || _stepModelName) + " is thinking…"
        : "AI is thinking…") +
      "</span>";
    bubble.appendChild(animHeader);

    // Create a content wrapper so footer stays at BOTTOM of bubble
    const contentDiv = document.createElement("div");
    contentDiv.className = "stream-content";
    bubble.appendChild(contentDiv);
    _streamContent = contentDiv;
    const footer = document.createElement("div");
    footer.className = "stream-live-footer";
    footer.id = "stream-live-footer";
    footer.innerHTML =
      '<div class="stream-live-dots"><span></span><span></span><span></span></div>' +
      '<span class="stream-live-label" id="slf-label">⚡ ' +
      (window._getCurrentModelLabel() || _stepModelName
        ? (window._getCurrentModelLabel() || _stepModelName) + " is thinking…"
        : "AI is thinking…") +
      "</span>" +
      '<span class="stream-live-elapsed" id="slf-elapsed">0s</span>' +
      '<span class="stream-live-tools" id="slf-tools"></span>' +
      ""; // removed grey chars/tok — info shown in completion summary
    bubble.appendChild(footer); // AFTER content div = bottom of bubble
    _streamFooter = footer;
    // Tick every second
    _streamFooterTimer = setInterval(() => {
      const sec = Math.floor((Date.now() - _streamFooterStart) / 1000);
      const el = document.getElementById("slf-elapsed");
      const ch = document.getElementById("slf-chars");
      // W2: Show tool count badge in footer
      const tl = document.getElementById("slf-tools");
      if (tl && _stepToolCount > 0)
        tl.textContent = "🔧 " + _stepToolCount + " tool" + (_stepToolCount > 1 ? "s" : "") + " · ";
      if (el) el.textContent = sec + "s";
      if (ch && _streamText.length > 0)
        ch.textContent =
          "\u00b7 " +
          _streamText.length.toLocaleString() +
          " chars" +
          (_stepTokenSum > 0 ? "\u00b7 " + _stepTokenSum.toLocaleString() + " tok" : "");
    }, 1000);
  }

  function _removeStreamFooter() {
    if (_streamFooterTimer) {
      clearInterval(_streamFooterTimer);
      _streamFooterTimer = null;
    }
    const _animHdr = document.getElementById("stream-anim-header");
    if (_animHdr) _animHdr.remove();
    const el = document.getElementById("stream-live-footer");
    if (el) {
      // Transition to "done" state instead of instant removal
      el.classList.add("slf-done");
      const lbl = document.getElementById("slf-label");
      if (lbl) {
        const _compParts = ["✅ Complete"];
        if (_stepToolCount > 0) _compParts.push("🔧 " + _stepToolCount + " tool" + (_stepToolCount > 1 ? "s" : ""));
        if (_stepTokenSum > 0) _compParts.push("🪙 " + _stepTokenSum.toLocaleString() + " tok");
        if (_stepModelName) _compParts.push("⚡ " + _stepModelName);
        lbl.textContent = _compParts.join(" · ");
      }
      // Remove from DOM after fade-out animation completes (2s + 2s delay = 4s)
      setTimeout(() => {
        if (el.parentNode) el.remove();
      }, 4500);
    }
    _streamFooter = null;
    _streamContent = null;
  }

  // ── Progressive streaming TTS state ────────────────────────────────────
  // Accumulates stream chunks, extracts complete sentences, and enqueues
  // them for TTS BEFORE the stream finishes — so voice starts speaking
  // as soon as the first sentence is available, not after the full response.
  // _streamTTSBuffer and _streamTTSActive declared globally (above DOMContentLoaded)
  let _streamTTSLang = "en"; // resolved TTS language for this response

  // Sentence boundary regex: matches . ! ? 。！？ followed by space/end/string
  // Minimum 15 chars per sentence to avoid speaking tiny fragments
  const _SENTENCE_RE = /[^.!?。！？\n]+[.!?。！？]\s*/g;
  const _MIN_SENTENCE_LEN = 15;
