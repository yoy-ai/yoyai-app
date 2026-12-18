// [AME u243 seam-4] Stream watchdog + config-saved listener + updateClock + keyboard shortcuts
// lifted byte-verbatim from index-inline-1.js (pre-split pin 93f5787d7, split a0b03c789; byte-pinned by r147 G1). Free refs resolve cross-file:
// _seenResponseIds/_pendingOnNewChatRenders (window-bridge/script-scope), _createAssistantBubble
// (families), updateApiStatus (ipc-listeners), showToast, _lastActualProvider/_lastActualModel.
function _yoyRegisterStreamWatchdog() {
  // ── Stream Silence Watchdog (2026-09-28) ────────────────────────────────
  // Symptom: long instruction -> agent "stops" (empty broadcast dropped here,
  // stream-done never arrives) -> user must manually send "please continue".
  // Fix: when we DROP an empty AI broadcast, arm a 120s watchdog. If by then
  // neither stream-chunk nor stream-done claimed the responseId, recover once:
  // render final text from history if present, else bounded auto-retry (shares
  // the per-text guard used by cold-start empty-response retry), else honest
  // error bubble. 120s is deliberately conservative — only fires when the
  // generation has definitively failed to reach the renderer at all.
  function _streamSilenceWatchdog(responseId) {
    if (!responseId) return;
    const _wid = `[watchdog:${responseId}]`;
    // [W1109-WD-BIND-BEGIN]
    const _silenceTimer = setTimeout(() => {
      // [W1109-WD-BIND-END]
      try {
        if (_seenResponseIds.has(responseId)) return; // Case 1: stream won the race — real render happened. Done.
        if (_pendingOnNewChatRenders.has(responseId)) return; // Case 2: hold-timer path owns it. Done.
        console.warn(`${_wid} stream-done never arrived — recovering`);
        // Case 3: final text already landed in topic history (relay persisted it) — render it.
        try {
          const hist = window.__yoyBridge?.getChatHistory?.() || [];
          for (let i = hist.length - 1; i >= 0; i--) {
            const h = hist[i];
            if (h && h.isAI && h.responseId === responseId && (h.text || "").trim()) {
              console.warn(`${_wid} recovered from history`);
              _createAssistantBubble(h.text);
              _seenResponseIds.add(responseId);
              return;
            }
          }
          // [W1114-WH-BEGIN] was a comment-only catch — silent swallow of a broken
          // history probe; bounded trail now, same fall-through to the ladder below.
        } catch (e) {
          console.warn(`${_wid} history unavailable — falling through`, e && e.message);
        }
        // [W1114-WH-END]
        // Case 4: nothing anywhere — bounded single auto-retry of the user text.
        const _lastMsg = (_lastUserMessageText || "").trim();
        if (_lastMsg) {
          if (!window._yoyAutoRetriedTexts) window._yoyAutoRetriedTexts = new Set();
          const _key = _lastMsg.substring(0, 200);
          if (!window._yoyAutoRetriedTexts.has(_key)) {
            window._yoyAutoRetriedTexts.add(_key);
            console.warn(`${_wid} silent-drop auto-retry (once)`);
            sendMessage();
            return;
          }
        }
        // Case 5: retry already used — honest error bubble, never dead silence.
        _createAssistantBubble("⚠️ 嗰個回應喺傳送途中斷咗線。請再發一次或者講聲 'continue'，我即刻接住。");
      } catch (e) {
        console.error(`${_wid} watchdog error`, e);
      }
    }, 120000);
    // [W1109-WD-UNREF-BEGIN]
    if (_silenceTimer && _silenceTimer.unref) _silenceTimer.unref(); // AME W1109: bind handle — 120s watchdog must not pin renderer teardown
    // [W1109-WD-UNREF-END]
  }
  // ── End Stream Silence Watchdog ─────────────────────────────────────────
  window._streamSilenceWatchdog = _streamSilenceWatchdog; // bridge for host call-site (sanctioned transform)

  function updateClock() {
    const now = new Date();
    const time = now.toLocaleTimeString("en-AU", {
      hour: "2-digit",
      minute: "2-digit",
    });
    document.getElementById("clock").textContent = time;
  }
  updateClock();
  // [W1109-CLOCK-BEGIN] Clock heartbeat: BIND the handle instead of discarding it.
  // Before: `setInterval(updateClock, 1000);` was a discarded handle — it could never
  // be cleared on pagehide, and a re-register would silently stack a second 1s timer.
  // Cadence and rendered text are unchanged. Sanctioned transform for R147 G1.
  const _clockHost = typeof window !== "undefined" ? window : globalThis;
  // [W1114] one settle owner: the re-register path and the pagehide handler each
  // carried a copy of detach-before-clear + benign-swallow (2 sites, drift risk).
  // Both now call _settleClockTimer. Semantics identical, one home.
  function _settleClockTimer(host, _t) {
    host.__yoyW1109ClockTimer = null; // settle-once: detach before clear
    if (!_t) return;
    try {
      clearInterval(_t);
    } catch (e) {
      // bounded trail, not silence: a stale handle means nothing is live (benign)
      console.warn("[W1109-clock] stale timer handle — nothing live to clear", e && e.message);
    }
  }
  if (_clockHost.__yoyW1109ClockTimer) {
    _settleClockTimer(_clockHost, _clockHost.__yoyW1109ClockTimer);
  }
  const _clockTimer = setInterval(updateClock, 1000);
  if (_clockTimer && typeof _clockTimer.unref === "function") _clockTimer.unref();
  _clockHost.__yoyW1109ClockTimer = _clockTimer;
  if (!_clockHost.__yoyW1109ClockSettleBound && typeof _clockHost.addEventListener === "function") {
    _clockHost.__yoyW1109ClockSettleBound = true; // single bind, never per-register
    _clockHost.addEventListener("pagehide", function () {
      _settleClockTimer(_clockHost, _clockHost.__yoyW1109ClockTimer);
    });
  }
  // [W1109-CLOCK-END]

  // Keyboard shortcuts
  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey && e.key === "/") {
      e.preventDefault();
      showToast("Ctrl+Shift+S: Screenshot | Ctrl+Shift+N: New Chat | Ctrl+Shift+,: Settings");
    }
  });

  // v1.5.213: settings saved → refresh model indicator immediately
  // (previously the status bar kept showing the old model + stale
  // "(fallback)" badge until the next AI response arrived)
  if (window.YOY && window.YOY.onConfigSaved) {
    window.YOY.onConfigSaved((data) => {
      if (typeof _lastActualProvider !== "undefined") {
        _lastActualProvider = null;
      }
      if (typeof _lastActualModel !== "undefined") {
        _lastActualModel = null;
      }
      // [W1114-CS-BEGIN] was `catch (_) {}` — a refresh failure left the stale
      // "(fallback)" badge silently. Bounded log, same fail-soft behaviour.
      if (typeof updateApiStatus === "function") {
        try {
          updateApiStatus();
        } catch (e) {
          console.warn("[config-saved] status refresh failed — badge stays until next reply", e && e.message);
        }
      }
      // [A2-NAME-LIVE] header agent-name tag follows the save too. window.YOY is
      // frozen (contextBridge), so the label cannot hook the save bridges directly;
      // this broadcast is the only live path.
      if (window.YOYBrand && typeof window.YOYBrand.refreshAgentLabel === "function") {
        try {
          window.YOYBrand.refreshAgentLabel();
        } catch (e) {
          console.warn("[config-saved] header name refresh failed — tag stays until reload", e && e.message);
        }
      }
      // [W1114-CS-END]
    });
  }
}
