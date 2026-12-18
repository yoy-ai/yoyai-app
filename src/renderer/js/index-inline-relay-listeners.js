/**
 * index-inline-relay-listeners.js — [AME u243 seam-3]
 * Origin: zone lifted from index-inline-1.js at pin 53ca7a20b; sanctioned
 * divergences owned by tests/unit/helpers/u243-replay-reverse.js (r146 G1
 * reverse map). Scope: 5 listener groups + renderer-ready signal.
 * R99 wrapper contract: head DCL calls _yoyRegisterRelayListeners().
 */
// [debt row256 2026-11-20] wrapper was 298 lines -> 8 single-owner helpers
// (_register* x7 + _signalRelayRendererReady), each body <=80 lines; bodies moved
// verbatim. TOOL_ICONS literal promoted to module const _RELAY_TOOL_ICONS (data,
// single owner; inner alias keeps inner refs byte-stable). Dispatcher = call list.
const _RELAY_TOOL_ICONS = {
      web_search: "🔍",
      web_fetch: "🌐",
      web_navigate: "🌐",
      web_click: "🖱️",
      web_screenshot: "📷",
      web_get_text: "📄",
      web_search_google: "🔍",
      web_agent_start: "🌐",
      web_agent_navigate: "🌐",
      web_agent_click: "🖱️",
      web_agent_screenshot: "📷",
      web_agent_autofill: "✍️",
      web_agent_type: "⌨️",
      web_agent_smart_fill: "✍️",
      web_agent_select: "📋",
      web_agent_scroll: "📜",
      web_agent_price_monitor: "💰",
      web_agent_check_captcha: "🤖",
      take_screenshot: "📷",
      open_app: "🖥️",
      run_command: "⚙️",
      read_file: "📂",
      write_file: "💾",
      list_files: "📁",
      schedule_task: "⏰",
      send_email: "📧",
      get_calendar: "📅",
      default: "⚙️",
};

function _registerSmartMergeListener() {
  // ── Smart Merge Notification ──────────────────────────────────
  try {
    window.YOY.onSmartMergeNotify((data) => {
      // Boss directive 2026-11-02: cross-channel merge bookkeeping is machine
      // noise — log it, never paint it into the conversation.
      log("SmartMerge notify: " + (data && data.message ? data.message : "(no message)"));
      if (typeof window._internalToastsEnabled === "function" && !window._internalToastsEnabled()) return;
      const messages = document.getElementById("messages");
      if (!messages) return;
      const toast = document.createElement("div");
      toast.style.cssText =
        "padding:8px 14px;margin:4px 16px;background:rgba(99,102,241,0.12);border:1px solid rgba(99,102,241,0.3);border-radius:8px;font-size:12px;color:rgba(99,102,241,0.9);text-align:center;";
      toast.textContent = "✉️ " + (data.message || "Messages merged");
      messages.appendChild(toast);
      setTimeout(() => {
        toast.style.transition = "opacity 0.5s";
        toast.style.opacity = "0";
      }, 2500);
      setTimeout(() => {
        toast.remove();
      }, 3100);
    });
    log("Registered smart-merge-notify listener");
  } catch (e) {
    console.warn("[SmartMerge] Listener registration failed:", e.message);
  }

}

function _registerLearningEventListener() {
  // ── Learning Event Toasts ────────────────────────────────────────────
  // Makes YOY's self-learning system VISIBLE to the user.
  // Green toast when a lesson is learned, amber when a failure is captured.
  try {
    window.YOY.onLearningEvent((data) => {
      const type = data.type;
      if (type === "lesson") {
        const summary = data.summary
          ? ": " + (data.summary.length > 60 ? data.summary.slice(0, 60) + "..." : data.summary)
          : "";
        showToast("📚 Learned a lesson" + summary, "success");
      } else if (type === "failure") {
        showToast("⚡ Issue captured for learning (" + (data.type || "unknown") + ")", "info");
      } else if (type === "pattern") {
        showToast("🧠 Pattern recognized (seen " + (data.count || 3) + " times)", "info");
      } else if (data.type === "memory_search") {
        showToast("🔍 " + (data.summary || "Searched memories"), "info");
      } else if (data.type === "checkpoint") {
        showToast("💾 " + (data.summary || "Checkpoint saved"), "success");
      } else if (data.type === "topic_switch") {
        showToast("🔄 " + (data.summary || "Switched topic"), "info");
      }
    });
    log("Registered yoy-learning-event listener");
  } catch (e) {
    console.warn("[LearningEvent] Listener registration failed:", e.message);
  }

}

function _registerAutoLoopProgressListener() {
  // ── AutoLoop Live Progress Card ─────────────────────────────────────────
  // Receives autoloop-progress IPC events from the relay.
  // Creates a SINGLE card that updates in-place as iterations run.
  // States: scanning | fixing | verifying | converged | aborted | error

  // Register IPC listener for autoloop-progress events
  if (window.YOY && window.YOY.onAutoLoopProgress) {
    window.YOY.onAutoLoopProgress((data) => {
      log("AutoLoop progress: " + JSON.stringify(data).substring(0, 200));
      _renderAutoLoopCard(data);
      if (data.state === "converged" || data.state === "aborted" || data.state === "error") {
        // Final state — reset for next autoloop
        setTimeout(() => {
          _resetAutoLoopCard();
        }, 2000);
        // Also unlock the send gate
        _sendMessageInFlight = false;
      }
    });
    log("Registered autoloop-progress listener");
  }

}

function _registerToolRunningListener() {
  // ── Tool running status — show what the AI is doing inside the typing indicator ──
  // Fires from tool-executor.js whenever a tool starts executing.
  // Gives users full transparency: "🔍 web_search" / "🌐 web_agent_navigate" / etc.
  if (window.YOY && window.YOY.onToolRunning) {
    const TOOL_ICONS = _RELAY_TOOL_ICONS; // single owner: module const above (row256)
    window.YOY.onToolRunning((data) => {
      // Boss directive 2026-11-02: users do not need the machine's tool names
      // narrated at them. Quiet mode keeps the "working" signal, drops the jargon.
      const _quiet =
        typeof window._internalToastsEnabled === "function" ? !window._internalToastsEnabled() : true;
      const indicator = document.getElementById("typing-indicator");
      // Also update stream footer if typing indicator is gone (mid-stream tool call)
      if (!indicator) {
        const footerLbl = document.getElementById("slf-label");
        if (footerLbl) {
          const tIcon = _quiet ? "⚙️" : TOOL_ICONS[data.tool] || "⚙️";
          const tLabel = _quiet ? "working" : data.tool.replace(/_/g, " ");
          _stepToolCount++;
          _stepPhase = "working";
          footerLbl.innerHTML = tIcon + " " + tLabel + "… (step " + _stepToolCount + ")";
          const tl = document.getElementById("slf-tools");
          if (tl) tl.textContent = "🔧 " + _stepToolCount + " tool" + (_stepToolCount > 1 ? "s" : "") + " · ";
        }
        return;
      }
      const bubble = indicator.querySelector(".message-bubble");
      if (!bubble) return;
      const icon = _quiet ? "⚙️" : TOOL_ICONS[data.tool] || TOOL_ICONS.default;
      const toolLabel = _quiet ? "working" : data.tool.replace(/_/g, " ");
      // Update bubble: show dots + tool name (replace previous status if any)
      bubble.innerHTML =
        '<span style="display:flex;align-items:center;gap:6px;">' +
        '<span style="display:inline-flex;gap:3px;align-items:center;">' +
        '<span style="width:6px;height:6px;border-radius:50%;background:var(--primary,#3B82F6);animation:pulse 1s infinite;display:inline-block;"></span>' +
        '<span style="width:6px;height:6px;border-radius:50%;background:var(--primary,#3B82F6);animation:pulse 1s infinite 0.2s;display:inline-block;"></span>' +
        '<span style="width:6px;height:6px;border-radius:50%;background:var(--primary,#3B82F6);animation:pulse 1s infinite 0.4s;display:inline-block;"></span>' +
        "</span>" +
        '<span style="font-size:11px;color:var(--gray,#6B7280);font-style:italic;">' +
        icon +
        " " +
        toolLabel +
        "</span>" +
        "</span>";
    });
  }

}

function _registerStreamThinkingListener() {
  // ── Item 5: Thinking block delivery ──────────────────────────────────────────
  // stream-thinking fires AFTER stream-done (after yar.run() fully resolves).
  // Inserts the thinking block into the last completed assistant message bubble.
  if (window.YOY && window.YOY.onStreamThinking) {
    window.YOY.onStreamThinking((data) => {
      if (!data || !data.thinking || !data.thinking.trim()) return;
      const messages = document.getElementById("messages");
      if (!messages) return;
      // Find the last rendered assistant bubble
      const allAssistant = messages.querySelectorAll(".message.assistant");
      const lastMsg = allAssistant[allAssistant.length - 1];
      if (!lastMsg) return;
      const bubble = lastMsg.querySelector(".message-bubble");
      if (!bubble) return;
      // Don't double-insert if thinking block already present
      if (bubble.querySelector(".yoy-thinking-block")) return;
      const escaped = data.thinking.replace(/</g, "&lt;").replace(/>/g, "&gt;");
      const thinkBlock = document.createElement("div");
      thinkBlock.className = "yoy-thinking-block";
      thinkBlock.innerHTML =
        "<div class=\"yoy-thinking-header\" onclick=\"this.closest('.yoy-thinking-block').classList.toggle('expanded')\">" +
        '<i class="yoy-thinking-chevron">▶</i>' +
        "<span>💭 AI Thinking</span>" +
        '<span style="margin-left:auto;font-size:10px;opacity:0.6;font-weight:400;">click to expand</span>' +
        "</div>" +
        '<div class="yoy-thinking-body">' +
        escaped +
        "</div>";
      bubble.insertBefore(thinkBlock, bubble.firstChild);
      log("Thinking block inserted: " + data.thinking.length + " chars");
    });
    log("Registered stream-thinking listener");
  }

}

function _registerStreamStepListener() {
  // ── Item 1: Step progress — update typing indicator with live tool name ──────
  if (window.YOY && window.YOY.onStreamStep) {
    const STEP_LABELS = {
      web_search: "🔍 Searching web…",
      web_search_google: "🔍 Searching Google…",
      web_navigate: "🌐 Loading page…",
      open_url: "🌐 Opening link…",
      web_get_text: "📖 Reading page…",
      read_file: "📄 Reading file…",
      read_file_chunk: "📄 Reading file…",
      list_directory: "📁 Browsing files…",
      save_file: "💾 Saving file…",
      write_source_file: "💾 Writing file…",
      shell_exec: "💻 Running command…",
      take_screenshot: "📸 Taking screenshot…",
      mouse_click: "🖱️ Clicking…",
      generate_image: "🎨 Generating image…",
      create_diagram: "📊 Drawing diagram…",
      create_document: "📝 Creating document…",
      create_chart: "📈 Creating chart…",
      create_spreadsheet: "📊 Creating spreadsheet…",
      create_diagram_drawio: "📊 Drawing diagram…",
      create_pdf: "📄 Creating PDF…",
      edit_image: "🖼️ Editing image…",
      web_click: "🖱️ Clicking element…",
      web_type: "⌨️ Typing text…",
      web_agent: "🤖 Web automation…",
      perceive: "👁️ Analyzing screen…",
      keyboard_type: "⌨️ Typing…",
      clipboard_read: "📋 Reading clipboard…",
      clipboard_write: "📋 Writing clipboard…",
      create_svg: "✏️ Creating graphic…",
      memory_read: "🧠 Reading memory…",
      memory_write: "🧠 Saving memory…",
      create_app_tool: "⚙️ Building tool…",
    };
    // ── Phase tracking for intelligent status labels ───────────────────
    // NO local re-declaration: outer-scope vars (declared before _createStreamFooter)
    // are read by the stream footer. Shadowing them here made footer tok
    // counters permanently 0. [Streaming Step Audit Sep 5]
    window.YOY.onStreamStep((data) => {
      let stepText = "";
      if (data.toolsUsed && data.toolsUsed.length > 0) {
        _stepToolCount += data.toolsUsed.length;
        const tool = data.toolsUsed[0];
        const stepNum = data.stepNumber || _stepToolCount; // use agent's real step number
        if (data.tokens) _stepTokenSum += data.tokens;
        const tokStr = data.tokens ? ` · ${data.tokens.toLocaleString()} tok` : "";
        stepText = (STEP_LABELS[tool] || `⚙️ ${tool.replace(/_/g, " ")}…`) + ` (step ${stepNum})${tokStr}`;
      } else if (data.finishReason === "stop") {
        _stepPhase = "composing";
        const _animLbl = document.getElementById("stream-anim-label");
        const _phaseTxt = _phaseLabel("composing");
        if (_animLbl && _phaseTxt) _animLbl.textContent = "✍️ " + _phaseTxt;
        const _footLbl = document.getElementById("slf-label");
        if (_footLbl && _phaseTxt) _footLbl.textContent = "✍️ " + _phaseTxt;
        stepText = "✍️ Writing answer…";
      }
      if (!stepText) return;
      /* Update typing bubble (pre-stream) */
      const lbl = document.querySelector("#typing-bubble .stream-action-label");
      if (lbl) lbl.textContent = stepText;
      /* Update persistent stream footer (during stream) */
      const footerLbl = document.getElementById("slf-label");
      if (footerLbl) footerLbl.textContent = stepText;
      /* Animation header keeps clean "thinking" label — step info only in footer to avoid duplication */
    });
    log("Registered stream-step listener");
  }

}

function _registerRelayProcessingStartedListener() {
  // ── Relay processing started (Telegram/other sources) — show typing indicator ──
  if (window.YOY && window.YOY.onRelayProcessingStarted) {
    window.YOY.onRelayProcessingStarted((data) => {
      // A message arrived from Telegram/Discord/etc — show thinking indicator
      // on desktop so Boss sees that AI is working on it.
      // ── Dedup window (600ms) ────────────────────────────────────────
      // relay now emits processing-started for ALL channels (was Telegram-
      // only). Desktop-origin messages may ALSO have shown a local indicator
      // on send. Skip: if we already showed one for substantially the same
      // text within 600ms, skip the second show (prevents double bubble).
      const _now = Date.now();
      const _txt = (data && data.text) || "";
      if (window._lastProcStartedAt && _now - window._lastProcStartedAt < 600 && window._lastProcStartedText === _txt) {
        return; // duplicate — renderer already showed indicator
      }
      window._lastProcStartedAt = _now;
      window._lastProcStartedText = _txt;
      if (typeof showTypingIndicator === "function") {
        showTypingIndicator();
      }
    });
    log("Registered relay-processing-started listener");
  }

}

function _signalRelayRendererReady() {
  // ── Signal renderer readiness to the main process ──────────────
  // All stream/typing-indicator listeners (onNewChat, onStreamChunk,
  // onStreamDone, onRelayProcessingStarted) are now registered. This
  // lets relay.js gate receiveMessage() so startup Telegram messages
  // don't stream into a not-yet-listening renderer (empty-bubble bug).
  try {
    if (window.YOY && window.YOY.notifyRendererReady) window.YOY.notifyRendererReady();
  } catch (e) {
    // expected — notifyRendererReady is host-injected; a hardened/embedded DOM may
    // throw on it. Main's ready-gate falls back to its timeout, so the renderer still
    // works; all listeners above are already registered. Safe to skip after logging.
    console.warn(
      "[renderer:relay-listeners] notifyRendererReady() failed:",
      e?.message ? e.message : String(e).slice(0, 80),
    );
  }
}

function _yoyRegisterRelayListeners() {
  _registerSmartMergeListener();
  _registerLearningEventListener();
  _registerAutoLoopProgressListener();
  _registerToolRunningListener();
  _registerStreamThinkingListener();
  _registerStreamStepListener();
  _registerRelayProcessingStartedListener();
  _signalRelayRendererReady();
}
