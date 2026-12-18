// [u243 seam-5] Cross-block call helpers (_channelEchoText + _callIfReady) lifted to
// js/index-inline-call-helpers.js — byte-verbatim; window bridges land at part load.
// ────────────────────────────────────────────────────────────────────
let _localToolsScanDone = false;
let currentSessionId = null;
let apiKeys = [];
if (window.YOY && window.YOY.loadApiKeys) {
  window.YOY.loadApiKeys()
    .then((_keys) => {
      if (Array.isArray(_keys)) apiKeys = _keys;
    })
    .catch((e) => _bestEffort("apiKeys seeding (FIX fallback-badge)", e));
}
let _hasOpenAIKey = false; // cached flag for TTS cloud voice gating
let discoveredModelCache = {}; // Live model discovery cache — keyed by provider
let SURFACE_FALLBACK_MODELS = {}; // Static fallback for non-LLM surfaces (imggen, videogen, etc.)

// Debug logger
function log(msg) {
  console.log("[YOY UI]", msg);
}

// Single owner for this file's 6 best-effort lanes: each used a comment-only
// catch, so "skipped" and "broken" left identical evidence (none). Detail is
// bounded to 160 chars; log() cannot throw, so callers need no guard.
function _bestEffort(site, task) {
  const fail = (e) => log(site + " skipped: " + String((e && e.message) || e || "unknown").slice(0, 160));
  if (typeof task !== "function") return fail(task);
  try { return task(); } catch (e) { fail(e); }
}

// -- Textarea Resize via drag handle --
function startTextareaResize(e) {
  e.preventDefault();
  const textarea = document.getElementById("message-input");
  const handle = document.getElementById("textarea-resize-handle");
  if (!textarea) return;
  const startY = e.clientY;
  const startHeight = textarea.offsetHeight;
  handle.style.background = "var(--primary-light)";
  handle.style.color = "var(--primary)";
  function onMove(ev) {
    const delta = startY - ev.clientY; // dragging up = bigger
    const newH = Math.max(60, Math.min(400, startHeight + delta));
    textarea.style.height = newH + "px";
  }
  function onUp() {
    document.removeEventListener("mousemove", onMove);
    document.removeEventListener("mouseup", onUp);
    handle.style.background = "";
    handle.style.color = "";
  }
  document.addEventListener("mousemove", onMove);
  document.addEventListener("mouseup", onUp);
}

// -- Universal Save Button Feedback --
function flashSaveButton(btn) {
  if (!btn) return;
  const origText = btn.textContent;
  const origBg = btn.style.background;
  btn.textContent = "Saved!";
  btn.style.background = "#22c55e";
  btn.disabled = true;
  setTimeout(() => {
    btn.textContent = origText;
    btn.style.background = origBg;
    btn.disabled = false;
  }, 1500);
}

// ── Global stream & abort state ───────────────────────────────────────────
// Declared here (outside DOMContentLoaded) so sendMessage(), abortCurrentMission(),
// and other functions outside the callback can access them.
// Updated by stream handlers inside DOMContentLoaded.
let _lastStreamedText = "";
let _lastStreamedAt = 0;
// v1.5.214: detached container used during boot history restore (set/cleared
// by the history load block inside DOMContentLoaded). Declared at script scope
// so addMessage() can resolve it through indirection.
let _historyStaging = null;
let _lastSpokenText = "";
let _lastSpokenAt = 0;
let _streamText = "";
let _streamBubble = null;
let _streamId = null;
let _streamTTSActive = false;
let _streamTTSBuffer = "";
let _sendMessageInFlight = false;
let _isAbortingForMerge = false;
let _partialStreamResponse = "";
let _lastUserMessageText = ""; // captured at send time — used by cold-start empty-response auto-retry
let _messageBuffer = [];
let _debounceTimer = null;
let _skipNextUserBubble = false; // set by _sendMergedRequest to prevent duplicate user message rendering
let _streamProgressSamples = [];
let _cachedAutomationTier = "standard";
// ─────────────────────────────────────────────────────────────────────────

// Initialize
// [u243 seam-2] _pendingOnNewChatRenders promoted to script scope — the stream-chunk
// zone now lives in index-inline-stream-chunk.js; resolves cross-file via the shared
// global lexical scope (R99 contract).
const _pendingOnNewChatRenders = new Map();

// [debt cc59 2026-11-18] DOMContentLoaded CC59→≤30 — four bands lifted byte-verbatim
// (try-body bands dedented -2; zero logic edits). Single-owner helpers, #3718 pattern.
// Owner: live registry model overlay into discoveredModelCache (fire-and-forget).
function _loadRegistryModelOverlay() {
  // Registry overlay — load live trusted models into discoveredModelCache.
  // v2 (2026-07-27): Rich data — price, context, capabilities. Always overrides DEFAULT_MODELS.
  if (window.YOY?.registry?.getAllVisible) {
    window.YOY.registry
      .getAllVisible()
      .then((liveModels) => {
        if (!Array.isArray(liveModels) || liveModels.length === 0) return;
        const grouped = {};
        for (const m of liveModels) {
          const parts = (m.id || "").split("/");
          const prov = parts.length > 1 ? parts[0] : m.provider || "unknown";
          // Extract bare model ID (after provider prefix)
          const bareId = parts.length > 1 ? parts.slice(1).join("/") : m.id;
          if (!grouped[prov]) grouped[prov] = [];
          // Build rich label with context + price tier
          const ctxK = m.contextWindow ? Math.round(m.contextWindow / 1000) + "K" : "";
          const tier = m.costTier ? " \u00b7 " + m.costTier : "";
          const ctxLabel = ctxK ? " (" + ctxK + " ctx)" : "";
          const label = (m.label || m.name || bareId) + ctxLabel + tier;
          grouped[prov].push({
            id: bareId,
            label: label,
            categories: m.categories || ["chat"],
            uiPlacement: m.uiPlacement || { mainApiSelectable: true },
            contextWindow: m.contextWindow || null,
            costTier: m.costTier || null,
            capabilities: m.capabilities || {},
          });
        }
        for (const [prov, models] of Object.entries(grouped)) {
          discoveredModelCache[prov] = {
            buckets: {
              mainApi: models,
              imggen: [],
              videogen: [],
              musicgen: [],
              tts: [],
              stt: [],
              vision: [],
            },
            source: "registry",
          };
        }
        console.log(
          "[Registry] Live model overlay loaded: " +
            liveModels.length +
            " models across " +
            Object.keys(grouped).length +
            " providers",
        );
        // Re-render any open model dropdowns
        if (typeof refreshModelDropdowns === "function") refreshModelDropdowns();
      })
      .catch((e) => console.log("[Registry] Live overlay failed (using defaults): " + e.message));
  }
}
// Owner: legacy relay-history boot render + mutex (v1.5.218 contract, comments verbatim).
async function _bootRestoreHistoryFromRelay() {
  // Load chat history from relay
  // v1.5.218 HISTORY BOOT UX + TOPIC MUTEX:
  //  (a) render into a detached container, then swap in one reflow
  //  (b) MUTEX: TopicSidebar.boot-history owns the boot render when it
  //      succeeds — this legacy relay-history path must NEVER double-render
  //      the same messages on top of the topic render (root cause of the
  //      "duplicated history bubbles after restart" class of bugs).
  //  (c) SKELETON: if the sidebar's topic load hasn't finished within the
  //      wait window, show a loading shimmer instead of a silent blank.
  try {
    // Wait briefly for the topic system to claim the boot render
    let _topicWon = false;
    let _bootWeClaimedMutex = false; // 2026-11-08: set when THIS path claims the boot mutex
    for (let _w = 0; _w < 20 && !_topicWon; _w++) {
      await new Promise((r) => setTimeout(r, 100));
      _topicWon = window._yoyBootHistoryRendered === true;
    }
    if (_topicWon) {
      console.log("[History Boot] Topic system already rendered boot history — legacy path skipped (mutex)");
    } else {
      // Show loading shimmer (only if still blank) while we fetch
      _bestEffort("optional boot skeleton — best-effort visual polish, safe to ignore", () => {
        const _mc = document.getElementById("messages");
        if (_mc?.childElementCount === 0 && typeof window._yoyShowBootSkeleton === "function") window._yoyShowBootSkeleton();
      });
      const _histStart = performance.now();
      const history = await window.YOY.getChatHistory();
      if (history && history.length > 0) {
        // 2026-10-15: claim the boot-render flag so the topic path cannot
        // double-render on top. getChatHistory() is now disk-deterministic
        // (never serves the stale legacy array), so whichever path wins the
        // 2s race produces the correct history — we just need exactly one.
        _renderBootHistoryBatch(history, (v) => (_bootWeClaimedMutex = v)); // [debt cc59 pass-2] batch body lifted verbatim below; mutex flag via callback keeps catch-release semantics
            } // close if (history...) — v1.5.218 mutex restructure
    }
  } catch (e) {
    console.log("History load error:", e);
    // 2026-11-08 (Boss blocker): if THIS path claimed the boot mutex but died
    // mid-render, RELEASE it so the topic-sidebar retry loop / C770 watchdog
    // can still paint the history. Pre-fix: the mutex stayed claimed -> both
    // boot paths skipped -> blank chatroom with healthy disk history (the
    // "chat history disappeared after restart" signature).
    if (typeof _bootWeClaimedMutex !== "undefined" && _bootWeClaimedMutex) {
      window._yoyBootHistoryRendered = false;
      _bootWeClaimedMutex = false;
      console.log("[History Boot] mutex released after render failure — recovery paths may proceed");
    }
  }
}
// Owner: boot-history batch render — staging container, message loop, single-reflow merge.
// Pass-2 split of _bootRestoreHistoryFromRelay (CC 38→≤30); body byte-verbatim (dedent -4),
// mutex claim routed via claimMutex callback so the caller catch still releases it.
function _renderBootHistoryBatch(history, claimMutex) {
    window._yoyBootHistoryRendered = true;
    claimMutex(true); // 2026-11-08: this path owns the mutex now
    // Hide static welcome banner — real history exists
    _hideWelcomeBanner();
    if (typeof window._setSuppressTTS === "function") window._setSuppressTTS(true);
    else window._suppressTTS = true; // v1.5.199: Don't speak history messages on startup
    // ── Detached batch render (v1.5.214) ─────────────────────────────
    const _realContainer = document.getElementById("messages");
    const _stage = document.createElement("div");
    // [P3-170] remember how many children the real container had when
    // staging began — anything appended DIRECTLY to it during staging
    // (a bypass path) is a "live arrival" that must stay BELOW history.
    let _preStageCount = 0;
    if (_realContainer) {
      _preStageCount = _realContainer.children.length;
      _realContainer.style.display = "none";
      _realContainer.parentElement.insertBefore(_stage, _realContainer);
      // v1.5.214: point addMessage() at the detached staging container
      _historyStaging = _stage;
    }
    // Filter out system error messages saved from previous sessions (e.g. "[AI error: OpenAI timeout]")
    const _isSystemError = (t) => {
      if (!t) return false;
      return (
        t.startsWith("[AI error:") ||
        t.startsWith("❌ Error:") ||
        t.startsWith("❌ No response") ||
        t.startsWith("⚠️ Error processing")
      );
    };
    // v1.5.214: temporarily point #messages at the staging container so
    // addMessage() (and any card renderers) append into the detached DOM.
    let _rendered = 0;
    history.forEach((msg) => {
      const _msgText = msg.text || msg.content || ""; // Handle both YOY format {text} and SDK format {content}
      if (_isSystemError(_msgText)) return; // skip stale system errors
      // Strip __YOY_THINK__ prefix from user messages — legacy entries stored the raw prefix
      const _histText =
        msg.role === "user" && _msgText
          ? _msgText
              .replace(/^__YOY_THINK__\s*/i, "")
              .replace(/\[\[INTERNAL-MEMORY-CONTEXT\]\][\s\S]*?\[\[\/INTERNAL-MEMORY-CONTEXT\]\]\s*/g, "")
              .replace(/\[\[INTERNAL-MEMORY-CONTEXT\]\][\s\S]*$/g, "")
              .replace(/\[\[\/INTERNAL-MEMORY-CONTEXT\]\]/g, "")
          : _msgText;
      // 2026-11-08: per-message guard — one poisoned history message can
      // never abort the whole boot render (belt-and-suspenders on top of
      // the addMessage-never-throws wrapper).
      let _anchorEl = null;
      try {
        _anchorEl = addMessage(_histText, msg.role === "user" ? "user" : "assistant", false, msg.timestamp);
      } catch (_mErr) {
        console.log("[History Boot] msg render failed — skipped:", (_mErr && _mErr.message) || _mErr);
      }
      _rendered++;
      // ── v1.5.214 RICH CARD RESTORE ────────────────────────────────
      // v1.5.215: pass _anchorEl so each card re-hydrates directly after
      // its OWN message instead of piling at the chat bottom.
      if (msg.richCards && msg.richCards.length) {
        msg.richCards.forEach((rc) =>
          _bestEffort("single card restore failure is non-fatal — best-effort, must not kill boot", () => {
            if (typeof window.addRichCard === "function") window.addRichCard({ ...rc, restoreOnly: true, anchorEl: _anchorEl });
          }),
        );
      }
    });
    // ── Swap staged DOM in with ONE reflow ─────────────────────────
    if (_realContainer) {
      _historyStaging = null; // restore live container first (avoid races)
      // [P3-170] single merge point with live-arrival relocation: history
      // lands first, any bubbles appended directly during staging move to
      // the bottom — the AI reply can never end up ABOVE the user message.
      if (window._yoyMergeStagedIntoReal) {
        window._yoyMergeStagedIntoReal(_realContainer, _stage, _preStageCount);
      } else {
      while (_stage.firstChild) _realContainer.appendChild(_stage.firstChild);
      }
      _stage.remove();
      _realContainer.style.display = "";
    }
    if (typeof window._setSuppressTTS === "function") window._setSuppressTTS(false);
    else window._suppressTTS = false;
    const messages = document.getElementById("messages");
    if (messages) messages.scrollTop = messages.scrollHeight;
    console.log(
      "[History Boot] " +
        _rendered +
        " msgs restored in " +
        Math.round(performance.now() - _histStart) +
        "ms (single reflow)",
    );
    window._yoyBootHistoryRendered = true; // claim mutex: sidebar boot path must skip

}

// Owner: C770 boot watchdog — disk recovery when both boot paths lose the race.
function _bootWatchdogC770() {
  // [C770-BOOT-WATCHDOG 2026-11-08] Both boot paths can silently lose the
  // race on a slow boot (topic retry loop exhausts ~15s, legacy path then
  // sees an empty/missing history array, or its own throw lands in the
  // catch above) -> chatroom stays BLANK until the next live message
  // forces a full re-render. User-visible as "history vanished after
  // restart" (2026-08-25 + 2026-11-08, twice). One-time watchdog: after
  // both paths had their chance, if #messages is still empty, render the
  // topic history from disk directly. Idempotent + fail-safe.
  try {
    setTimeout(async () => {
      try {
        const _mc = document.getElementById("messages");
        if (!_mc || _mc.childElementCount > 0 || window._yoyBootHistoryRendered === true) return;
        console.warn("[History Boot][C770] watchdog: container still empty after both boot paths — recovering from disk");
        const _sync = await window.electronAPI.invoke("topic:list").catch(() => null);
        const _tid = (_sync && _sync.activeTopicId) || "home";
        const _hist = await window.electronAPI.invoke("topic:history", _tid);
        const _arr = _hist && Array.isArray(_hist.history) ? _hist.history : [];
        if (!_arr.length) return;
        if (typeof window._setSuppressTTS === "function") window._setSuppressTTS(true);
        else window._suppressTTS = true;
        for (const _m of _arr) {
          const _t = _m.text || _m.content || "";
          if (_t.startsWith("[AI error:") || _t.startsWith("❌ Error:") || _t.startsWith("⚠️ Error processing")) continue;
          addMessage(_t, _m.role === "user" ? "user" : "assistant", false, _m.timestamp);
        }
        if (typeof window._setSuppressTTS === "function") window._setSuppressTTS(false);
        else window._suppressTTS = false;
        window._yoyBootHistoryRendered = true;
        _mc.scrollTop = _mc.scrollHeight;
        console.log("[History Boot][C770] watchdog restored", _arr.length, "messages");
      } catch (e) { console.error("[History Boot][C770] watchdog restore failed:", e && e.message ? e.message : e); }
    }, 12000);
  } catch (e) { console.error("[History Boot][C770] watchdog setup failed:", e && e.message ? e.message : e); }
}
// Owner: message-input UX — keydown send, click/drift caret guards, focus restore.
function _wireMessageInputUx() {
  document.getElementById("message-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  });

  // Ensure textarea is focusable and always responsive
  const msgInput = document.getElementById("message-input");
  if (msgInput) {
    msgInput.removeAttribute("disabled");
    msgInput.removeAttribute("readonly");
    msgInput.style.pointerEvents = "auto";

    // Cursor visibility: set via style directly (CSS caret-color rule also applied)
    msgInput.style.caretColor = "var(--text, #111827)";

    // ── First-click cursor positioning fix ────────────────────────────────
    // Electron/Chromium issue: first click on an unfocused textarea only focuses
    // it — the cursor does NOT jump to the clicked position until the second click.
    // Fix: on mousedown, force focus + use caretPositionFromPoint to place cursor
    // at the exact click coordinates on first click.
    // ── Cursor positioning fix (v2) ──────────────────────────────────────
    // Previous blur/focus trick BROKE cursor placement by resetting position
    // on every click. New approach: use selectionStart/End + click coords
    // to place cursor precisely without fighting Chromium's native behavior.
    let _mdX = 0,
      _mdY = 0;
    msgInput.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      // v1.5.217 FIX (Boss 2026-10-09): record single-click coords so the
      // mouseup guard can distinguish trackpad drift (<5px) from real drags.
      if (e.detail === 1) {
        _mdX = e.clientX;
        _mdY = e.clientY;
      }
      // Focus immediately so the textarea accepts the click
      if (document.activeElement !== msgInput) {
        msgInput.focus();
      }
      // Let native Chromium handle cursor placement — do NOT interfere
      // with blur/focus tricks that reset the cursor position.
    });

    // ── Left-click micro-drag guard (30Aug2026) ────────────────────────
    // Extends David's right-click guard (68817221) to LEFT clicks: macOS
    // trackpad clicks with 1-2px finger drift create an accidental 1-2
    // char drag-selection. It then sits highlighted, and the next keystroke
    // or paste overwrites it. Collapse tiny selections that appear from a
    // SINGLE click (detail===1) so double-click word select still works.
    msgInput.addEventListener("mouseup", (e) => {
      if (e.button !== 0 || e.detail !== 1) return;
      _bestEffort("optional caret restore — best-effort UX polish, safe to ignore", () => {
        const s0 = msgInput.selectionStart, s1 = msgInput.selectionEnd;
        // v1.5.217 FIX (Boss 2026-10-09): distance-based drift guard.
        // macOS trackpad clicks drift 1-4px; Chromium misreads that as a
        // drag-select of a few chars which the next paste then eats.
        // <5px of movement cannot be an intentional select — collapse it
        // at ANY length (old guard only covered <=2 chars, leaking 3-6
        // char Chinese drift). Real drags are tens of px, double-click is
        // detail===2 — both untouched.
        const dx = e.clientX - _mdX, dy = e.clientY - _mdY;
        const driftedTiny = Math.hypot(dx, dy) < 5;
        if (s0 !== s1 && (Math.abs(s1 - s0) <= 2 || driftedTiny)) {
          const caret = Math.min(s0, s1);
          msgInput.setSelectionRange(caret, caret);
        }
      });
    });

    // ── Focus Restore — permanent cursor stability fix ────────────────────
    // Problem: clicking anywhere (message bubbles, headers, etc.) steals focus
    // from the message input so the cursor vanishes and typing stops working.
    // Fix: clicking in the chat messages area (non-interactive elements only)
    // silently restores focus to the input after the click settles.
    // Scope: #messages only — settings/modals/buttons are NOT affected.
    const _chatMsgs = document.getElementById("messages");
    if (_chatMsgs) {
      // Use mouseup (not mousedown) so text selection drags complete before we check.
      // Only restore focus to input if the user did NOT select any text — a drag-select
      // on mousedown+setTimeout was stealing focus mid-selection and cancelling it.
      _chatMsgs.addEventListener("mouseup", (e) => {
        if (e.button !== 0) return; // left-click only
        // Don't steal focus from interactive widgets
        if (
          e.target.closest(
            "button, a, input, select, textarea, [tabindex], .message-actions, .desk-ctx, .rich-card-action",
          )
        )
          return;
        // If user selected text — leave it alone, don't steal focus
        if (window.getSelection()?.toString().length > 0) return;
        // Plain click with no selection — restore focus to input
        if (document.activeElement !== msgInput) msgInput.focus();
      });
    }

    msgInput.focus();
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  log("Starting YOY...");
  try {
    currentSessionId = await window.YOY.createSession();

    // ── Cross-scope exports for functions called from external JS files ──
    window._callIfReady = typeof _callIfReady !== "undefined" ? _callIfReady : null;
    window._removeStreamFooter = typeof _removeStreamFooter !== "undefined" ? _removeStreamFooter : null;
    window.addMessage = typeof addMessage !== "undefined" ? addMessage : null;
    window.applyTheme = typeof applyTheme !== "undefined" ? applyTheme : null;
    window.flashSaveButton = typeof flashSaveButton !== "undefined" ? flashSaveButton : null;
    window.log = typeof log !== "undefined" ? log : console.log;
    window.saveAppBehaviour = typeof saveAppBehaviour !== "undefined" ? saveAppBehaviour : null;
    window.saveLanguagePreference = typeof saveLanguagePreference !== "undefined" ? saveLanguagePreference : null;

    log("Session created: " + currentSessionId);
    await loadApiKeys();
    updateApiStatus();
    loadTrialStatus().catch((e) => _bestEffort("FREE TRIAL header badge", e)); // show FREE TRIAL badge in header if on trial
    loadFontSize(); // Load saved font size
    loadInputHeight(); // Load saved input height (dup call of the same loader removed)
    loadPersonalitySettings(); // Load personality settings
    loadAccount(); // Load account settings
    const savedLang = localStorage.getItem("YOY-ui-lang");
    if (savedLang) {
      document.getElementById("ui-language").value = savedLang;
      applyUILanguage(savedLang);
    }
    await loadSecuritySettings(); // Load security toggle states

    _loadRegistryModelOverlay(); // [debt cc59 2026-11-18] registry overlay band lifted verbatim to single-owner helper below (fire-and-forget, as before)

    // Load data path for Memory tab
    try {
      const dataPathResult = await window.YOY.getDataPath();
      // Handle both string and object formats
      const dataPath = typeof dataPathResult === "string" ? dataPathResult : dataPathResult?.path || "Default location";
      const pathEl = document.getElementById("data-path");
      if (pathEl) pathEl.textContent = dataPath || "Default location";
    } catch (e) {
      console.log("Data path load error:", e);
    }

    await _bootRestoreHistoryFromRelay(); // [debt cc59 2026-11-18] history-boot band lifted verbatim below — await keeps boot sequencing identical
    _bootWatchdogC770(); // [debt cc59 2026-11-18] C770 watchdog band lifted verbatim below (sync setup, as before)


    log("Initialization complete");

    // Agent name label is owned by brand-runtime.js — ONE single dynamic
    // source (header-right, follows Personality). Purge the legacy
    // hardcoded wordmark label ("HQ DAVID PARKER" nameMap) if a previous
    // build left it in the DOM.
    _bestEffort("legacy label purge is optional cleanup — non-fatal, safe to ignore", () =>
      document.getElementById("hq-instance-label")?.remove());

    // Init YOY Chat Link (QR code + phone status)
    // OFF FOR LAUNCH (Boss directive 2026-12-07) — backend off (YOY_LINK_ENABLED=false in
    // src/chatroom-init.js — NOT main.js, that zone moved). Kept as a call on purpose: the
    // UI block is hidden (not deleted) in index.html, so the renderer-side init still has to
    // run for the day it is un-hidden. Re-enable: flip the flag, drop `hidden` from
    // #yoy-link-hidden-wrapper and the hero card. Guard: chatlink-off-for-launch.test.js
    initYOYLink();
  } catch (e) {
    /* intentional top-level init guard — error is logged, non-fatal so partial UI still boots */
    log("Init error: " + e.message);
  }

  _wireMessageInputUx(); // [debt cc59 2026-11-18] input-UX band lifted verbatim to single-owner helper below

  // Update routing dropdowns with saved API keys
  updateRoutingDropdowns();

  document.getElementById("message-input").addEventListener("input", (e) => {
    const len = e.target.value.length;
    const counter = document.getElementById("char-count");
    if (counter) counter.textContent = len + " chars";
  });

  // Initialize context menu for all input fields (settings, etc.)

  // ── Command Palette ────────────────────────────────────────────────────
  const YOY_COMMANDS = [
    { cmd: "/stop", icon: "🛑", name: "Stop", desc: "Abort current task", cat: "Quick Controls", admin: false },
    { cmd: "/reset", icon: "🔄", name: "Reset", desc: "Full context reset", cat: "Quick Controls", admin: false },
    { cmd: "/sync", icon: "📥", name: "Sync", desc: "Force save memory", cat: "Quick Controls", admin: false },
    { cmd: "/topics", icon: "📋", name: "Topics", desc: "List all topics", cat: "Topics", admin: false },
    {
      cmd: "/newtopic",
      icon: "➕",
      name: "New Topic",
      desc: "Create & switch to a topic",
      cat: "Topics",
      admin: false,
    },
    { cmd: "/switch", icon: "🔀", name: "Switch", desc: "Switch to a topic", cat: "Topics", admin: false },
    { cmd: "/home", icon: "🏠", name: "Home", desc: "Back to HOME topic", cat: "Topics", admin: false },
    { cmd: "/deltopic", icon: "🗑️", name: "Delete Topic", desc: "Delete a topic", cat: "Topics", admin: false },
    { cmd: "/renametopic", icon: "✏️", name: "Rename Topic", desc: "Rename a topic", cat: "Topics", admin: false },
    { cmd: "/voice", icon: "🔊", name: "Voice", desc: "Toggle voice on/off", cat: "Settings", admin: false },
    { cmd: "/language", icon: "🌐", name: "Language", desc: "Switch response language", cat: "Settings", admin: false },
    { cmd: "/model", icon: "🤖", name: "Model", desc: "Switch AI model", cat: "Settings", admin: false },
    { cmd: "/keys", icon: "🔑", name: "Keys", desc: "Show API keys (masked)", cat: "Settings", admin: false },
    { cmd: "/safe", icon: "🔒", name: "Safe Mode", desc: "Toggle safe mode", cat: "Settings", admin: false },
    { cmd: "/restart", icon: "🔁", name: "Restart", desc: "Restart YOY", cat: "Settings", admin: false },
    { cmd: "/nextkey", icon: "🔀", name: "Next Key", desc: "Switch to next API key", cat: "Settings", admin: false },
    { cmd: "/status", icon: "📊", name: "Status", desc: "System status & info", cat: "Info", admin: false },
    { cmd: "/memory", icon: "🧠", name: "Memory", desc: "Memory status", cat: "Info", admin: false },
    { cmd: "/history", icon: "📜", name: "History", desc: "Recent messages", cat: "Info", admin: false },
    { cmd: "/help", icon: "❓", name: "Help", desc: "Show all commands", cat: "Info", admin: false },
  ];



  _yoyRegisterOnNewChatTail(); // [AME C731 seam] relay onNewChat listener + streaming/
  // auto-save/window-controls tail lifted to js/index-inline-onnewchat.js — byte-verbatim;
  // registrar called at original position (registration-time preserved, u243/C100 pattern),
  // shared state stays on script scope + window bridges (R99 contract).
});
