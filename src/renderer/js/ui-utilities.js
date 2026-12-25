function reloadApp() {
  window.YOY.reloadApp();
}
function showAbout() {
  // Build identity is dynamic (version + commit hash + drift) so the
  // running commit is always visible — no more invisible deploy lag.
  try {
    if (window.YOY && typeof window.YOY.getBuildInfo === "function") {
      window.YOY.getBuildInfo()
        .then(function (info) {
          var line = (info && info.line) || "YOY";
          showToast("• " + line + " · Your Personal AI Agent 2026", "info");
        })
        .catch(function () {
          showToast("• YOY Your Personal AI Agent 2026", "info");
        });
      return;
    }
  } catch (_e) {
    console.warn("[ui-utilities] getBuildInfo unavailable, using static line:", _e && _e.message);
  }
  showToast("• YOY Your Personal AI Agent 2026", "info");
}

// ── _writeClipboard — reliable clipboard write for Electron ──────────────
// The web clipboard API throws "NotAllowedError: Document is not focused"
// when the renderer loses focus (e.g. right-click context menus).
// This helper tries native IPC first (always works), then falls back to web
// clipboard API, then legacy execCommand.
async function _writeClipboard(text) {
  // Tier 1: native Electron IPC — uses main-process clipboard, focus-independent
  if (window.YOY?.setClipboard) {
    try {
      await window.YOY.setClipboard(text);
      return true;
    } catch (e) {
      console.warn("[ui-utilities] clipboard tier-1 (IPC setClipboard) failed, falling back:", e && e.message);
    }
  }
  // Tier 2: web clipboard API — may fail if window not focused
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      console.warn("[ui-utilities] clipboard tier-2 (navigator.clipboard) failed, falling back:", e && e.message);
    }
  }
  // Tier 3: legacy execCommand fallback
  try {
    const ta = Object.assign(document.createElement("textarea"), {
      value: text,
      style: "position:fixed;opacity:0;top:0;left:0;",
    });
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch (e) {
    return false;
  }
}
window._writeClipboard = _writeClipboard; // expose globally for QA panels + link copy

// ── Quiet mode for internal-ops toasts (Boss directive 2026-11-02) ──
// The user does not need a running commentary on the machine's own
// machinery ("learned a lesson", "pattern recognized", "checkpoint
// saved", "messages merged", re-index progress). Every one of those is
// still logged; none of them should steal the screen. Errors and warnings
// are NEVER suppressed — if the machine is unhappy the user must see it.
// Opt back in for debugging: localStorage.setItem("yoy.ui.internalToasts","1")
var INTERNAL_TOAST_PATTERNS = [
  /learned a lesson/i,
  /issue captured for learning/i,
  /pattern recognized/i,
  /searched memories/i,
  /checkpoint saved/i,
  /switched topic/i,
  /messages merged/i,
  /smart[ -]merge/i,
  /\breindex(ed|ing)?\b/i,
  /\bindex(ed|ing)\b/i,
  /\bembedd(ed|ing)\b|\bembedding/i,
  /knowledge base/i,
  /\bdna\b/i,
  /lesson(s)? (mined|staged|promoted|distilled)/i,
  /memory (synced|sync complete|consolidat)/i,
];

function internalToastsEnabled() {
  try {
    return localStorage.getItem("yoy.ui.internalToasts") === "1";
  } catch (_) {
    return false; // storage unavailable → stay quiet
  }
}

function isInternalToast(msg) {
  const s = String(msg == null ? "" : msg);
  for (let i = 0; i < INTERNAL_TOAST_PATTERNS.length; i++) {
    if (INTERNAL_TOAST_PATTERNS[i].test(s)) return true;
  }
  return false;
}

// Exposed so other renderer modules can gate their own banners.
window._internalToastsEnabled = internalToastsEnabled;
window._isInternalToast = isInternalToast;

function showToast(msg, type = "") {
  const toast = document.getElementById("toast");
  if (!toast) return; // Fail-safe: never throw from a notification path.
  // Quiet mode: informational toasts about internal operations are logged,
  // never shown. error / warning / failover always pass through.
  const informational = type === "" || type === "success" || type === "info";
  if (informational && !internalToastsEnabled() && isInternalToast(msg)) {
    console.debug("[toast:suppressed]", msg);
    return;
  }
  toast.textContent = msg;
  // Failover toasts: longer duration + special styling
  const duration = type === "failover" ? 6000 : type === "failover-all-failed" ? 10000 : 3000;
  if (type === "failover") {
    toast.className = "toast show failover-toast";
  } else if (type === "failover-all-failed") {
    toast.className = "toast show failover-toast-all-failed";
  } else {
    toast.className = "toast " + type + " show";
  }
  // Clear any existing timer
  if (toast._timer) clearTimeout(toast._timer);
  toast._timer = setTimeout(() => toast.classList.remove("show"), duration);
  // CRITICAL: Restore chat input focus after any toast/save action
  setTimeout(() => restoreChatInput(), 100);
}

// [single owner — G4] Fail-toast envelope; formerly declared in both
// hardware-mlx.js and account-billing.js (load order silently killed one copy).
function _toastFail(label, e) {
  showToast(label + e.message, "error");
}

// Restore chat input focus call after any action that might steal focus
function restoreChatInput() {
  const input = document.getElementById("message-input");
  const settingsModal = document.getElementById("settings-modal");
  // Fail-safe: a missing modal must not leave the chat input permanently unfocused.
  const modalBlocks = !!(settingsModal && settingsModal.classList.contains("active"));
  if (input && !modalBlocks) {
    input.focus();
  }
}

// Paste function for input fields
// Uses IPC clipboard read (security-gated in main.js) instead of navigator.clipboard
// to avoid triggering OS clipboard permission prompts when security is locked.
async function pasteToInput(inputId) {
  const input = document.getElementById(inputId);
  if (!input) return;
  try {
    // IPC path: goes through main.js checkSecurity("inputControl") gate
    // nativeClipboardGet → ipcMain.handle("native-clipboard-get") → checkSecurity("inputControl")
    // The handler answers an ENVELOPE ({success,text} / {success:false,error}), never a bare
    // string: asserting first stops the refusal envelope being pasted as "[object Object]"
    // and stops a green "Pasted!" toast when nothing was read.
    if (!window.YOY || typeof window.YOY.nativeClipboardGet !== "function") {
      showToast("Paste unavailable — please restart YOY.", "error");
      return;
    }
    const res = assertIpcOk(await window.YOY.nativeClipboardGet(), "read clipboard");
    const text = res && typeof res === "object" ? res.text : res;
    if (typeof text === "string" && text.length > 0) {
      input.value = text;
      input.focus();
      showToast("Pasted!", "success");
    } else {
      showToast("Clipboard empty or access denied", "error");
    }
  } catch (e) {
    showToast((e && e.message) || "Use Ctrl+V to paste", "error");
  }
}

// Typing indicator
// ── Streaming bubble timer ─────────────────────────────────────────────────
let _streamTimerInterval = null;
let _streamStartTime = null;
let _streamCharCount = 0;
let _typingTimeout = null; // Safety timer: auto-remove dead typing bubbles after 30s

function _stopStreamTimer() {
  clearInterval(_streamTimerInterval);
  _streamTimerInterval = null;
  // Also clean up streaming footer if stream was stopped mid-way
  if (typeof _removeStreamFooter === "function") _removeStreamFooter();
}

function showTypingIndicator() {
  // [P3-170] route through the staging-aware target so the thinking
  // bubble lands in the SAME container as addMessage() during boot
  const messages = window._yoyChatTarget ? window._yoyChatTarget() : document.getElementById("messages");
  if (!messages) return;
  let typing = document.getElementById("typing-indicator");
  if (!typing) {
    // Get model label safely
    var _label = "AI";
    try {
      _label = typeof window._getCurrentModelLabel === "function" ? window._getCurrentModelLabel() || "AI" : "AI";
    } catch (_e) {
      console.warn("[ui-utilities] _getCurrentModelLabel threw, using default AI label:", _e && _e.message);
    }

    typing = document.createElement("div");
    typing.id = "typing-indicator";
    typing.className = "message assistant";
    try {
      typing.dataset.bornAt = String(Date.now());
    } catch (_e) {
      console.warn("[ui-utilities] bornAt stamp failed, orphan reaper will skip this bubble:", _e && _e.message);
    } // for orphan reaper

    // Match the NORMAL assistant bubble look (white bg + light border) so the
    // thinking indicator blends in with the chat. Bars + text use the primary
    // colour so they stay clearly visible on the light background.
    var barColor = "var(--primary, #2563eb)"; // primary-coloured bars on white
    var bubbleBg = "var(--white, #ffffff)"; // same as normal assistant bubble
    typing.style.opacity = "1";

    typing.innerHTML =
      '<div class="message-bubble" id="typing-bubble" style="' +
      "min-width:260px;" +
      "padding:14px 18px 12px;" +
      "background:" +
      bubbleBg +
      ";" +
      "border:1px solid var(--border, #e5e7eb);" +
      "box-shadow:0 1px 4px rgba(0,80,200,0.06);" +
      "border-radius:16px;" +
      "border-bottom-left-radius:4px;" +
      "opacity:1 !important;" +
      '">' +
      '<div style="display:flex;align-items:center;gap:10px;margin-bottom:6px;">' +
      '<div class="ai-bars" style="display:flex;align-items:flex-end;gap:4px;height:32px;flex-shrink:0;">' +
      '<div style="width:4px;height:12px;border-radius:3px;background:' +
      barColor +
      ';animation:aiwave 1.5s ease-in-out infinite;animation-delay:0s;transform-origin:bottom;"></div>' +
      '<div style="width:4px;height:24px;border-radius:3px;background:' +
      barColor +
      ';animation:aiwave 1.5s ease-in-out infinite;animation-delay:0.14s;transform-origin:bottom;"></div>' +
      '<div style="width:4px;height:16px;border-radius:3px;background:' +
      barColor +
      ';animation:aiwave 1.5s ease-in-out infinite;animation-delay:0.28s;transform-origin:bottom;"></div>' +
      '<div style="width:4px;height:26px;border-radius:3px;background:' +
      barColor +
      ';animation:aiwave 1.5s ease-in-out infinite;animation-delay:0.42s;transform-origin:bottom;"></div>' +
      '<div style="width:4px;height:14px;border-radius:3px;background:' +
      barColor +
      ';animation:aiwave 1.5s ease-in-out infinite;animation-delay:0.21s;transform-origin:bottom;"></div>' +
      "</div>" +
      '<span id="typing-label" style="font-size:15px;font-weight:700;color:var(--text, #111827);line-height:1.3;white-space:nowrap;">⚡ ' +
      _label +
      " is thinking…</span>" +
      "</div>" +
      "</div>" +
      '<div class="message-time">Now</div>';
    messages.appendChild(typing);
  }
  typing.style.display = "flex";
  // Stop's visual state has ONE owner: src/renderer/js/stop-control.js.
  if (typeof applyStopState === "function") {
    applyStopState(document.getElementById("stop-btn"), { phase: "running" });
  }
  messages.scrollTop = messages.scrollHeight;
  startProgressHeartbeat();
  // Safety: dead-bubble cleanup — but do NOT remove prematurely.
  // Slow first responses (context restore / memory recall after restart)
  // can exceed 30s. Upgrade to "still working" first, then remove only if
  // genuinely dead after a long grace period.
  clearTimeout(_typingTimeout);
  _typingTimeout = setTimeout(() => {
    const t2 = document.getElementById("typing-indicator");
    if (t2) t2.remove();
  }, 600000);
}

function hideTypingIndicator() {
  if (typeof _stopStreamTimer === "function") _stopStreamTimer(); // void return — side-effect call
  clearTimeout(_typingTimeout); // Cancel safety timeout — bubble removed normally
  const typing = document.getElementById("typing-indicator");
  if (typing) typing.remove();
}

// One owner for fire-and-forget tab loaders: a rejection must never escape the
// switch, and must never vanish — one bounded 200-char debug breadcrumb.
function _quietLoad(p) {
  return Promise.resolve(p).catch((e) =>
    console.debug("[ui-utilities] tab loader failed:", String((e && e.message) || e).slice(0, 200)),
  );
}
function showTab(tab) {
  // Always close any open wizard overlay when switching tabs
  const _wov = document.getElementById("connect-wizard-overlay");
  if (_wov && _wov.style.display !== "none") _wov.style.display = "none";
  // Remove active from all tabs and content
  document.querySelectorAll(".tab").forEach((t) => { t.classList.remove("active"); t.setAttribute("aria-selected", "false"); });
  document.querySelectorAll(".tab-content").forEach((c) => c.classList.remove("active"));

  // Find the clicked tab button and add active
  const tabs = document.querySelectorAll(".tab");
  // [BUG FIX M5] Use data-tab attribute instead of fragile index matching
  const activeTab =
    document.querySelector(".tab[data-tab=" + tab + "]") ||
    document.querySelectorAll(".tab")[
      [
        "account",
        "api",
        "security",
        "personality",
        "channels",
        "ai-assistant",
        "extensions",
        "skills",
        "team",
        "advanced",
      ].indexOf(tab)
    ];
  if (activeTab) { activeTab.classList.add("active"); activeTab.setAttribute("aria-selected", "true"); }

  // Show the content
  const content = document.getElementById("content-" + tab);
  if (content) content.classList.add("active");

  // Scroll modal-body to top when switching tabs
  const modalBody = document.querySelector(".modal-body");
  if (modalBody) modalBody.scrollTop = 0;

  // Load channel status if channels tab
  if (tab === "account") loadAccountTab();
  if (tab === "channels") loadChannelStatus();
  // integrations tab removed — merged into Extensions
  if (tab === "skills") {
    loadEnhancementStatuses();
    loadSkillsAutoChains();
    // [defect #345] The Capabilities list (#unified-addon-list) ships a static
    // "Loading..." placeholder that only unifiedRenderList() ever replaces, and the
    // only caller of that is loadMcpTab() — which had no callers at all. So the tab
    // opened on a placeholder forever while pluginGetAll underneath was healthy:
    // a missing call, not a swallowed error (that is why the console was clean).
    _callIfReady("loadMcpTab");
    _callIfReady("maybeAutoScanLocalTools");
    // The Optional Components list (#components-list) was folded into this panel by
    // 4776cee68 (#4902) and has no tab button of its own, so this is the only
    // place its shipped "Loading components…" placeholder can get replaced.
    _callIfReady("renderComponentsTab");
  }
  if (tab === "memory") {
    loadMemoryStats();
    loadAutoBackupSettings();
    loadKnowledgeViewer();
  }
  if (tab === "api") {
    [checkLocalAIStatus(), initMLXSection(), loadTrialStatus()].forEach(_quietLoad);
    updateRoutingDropdowns();
  }
  if (tab === "extensions") {
    loadExtensionsTab();
  }
  if (tab === "components") _callIfReady("renderComponentsTab");
  if (tab === "advanced") loadAdvancedTab();
  if (tab === "ai-assistant") loadAIAssistantTab();
}

// ── Export showTab to window so external JS files can override it ──
window.showTab = showTab;

// Channel Forms for AnyWhere
const channelForms = {
  telegram: `
        <div class="form-group"><label>Bot Token:</label><div style="display:flex;gap:5px;"><input type="password" id="new-chan-token" placeholder="123456:ABC-DEF..." style="flex:1"><button type="button" onclick="pasteToInput('new-chan-token')" style="padding:8px;cursor:pointer;font-size:14px;">📋</button></div></div>
        <div class="form-group"><label>Chat ID:</label><div style="display:flex;gap:5px;"><input type="text" id="new-chan-chatid" placeholder="123456789" style="flex:1"><button type="button" onclick="pasteToInput('new-chan-chatid')" style="padding:8px;cursor:pointer;font-size:14px;">📋</button></div></div>
        <button class="btn btn-success" onclick="saveNewChannel('telegram')" style="width:100%">✅ Connect</button>
      `,
  discord: `
        <div class="form-group"><label>Bot Token:</label><div style="display:flex;gap:5px;"><input type="password" id="new-chan-token" placeholder="Discord bot token" style="flex:1"><button type="button" onclick="pasteToInput('new-chan-token')" style="padding:8px;cursor:pointer;font-size:14px;">📋</button></div></div>
        <button class="btn btn-success" onclick="saveNewChannel('discord')" style="width:100%">✅ Connect</button>
      `,
  whatsapp: `
        <div class="form-group"><label>Phone Number ID:</label><div style="display:flex;gap:5px;"><input type="text" id="new-chan-phoneid" placeholder="Phone Number ID" style="flex:1"><button type="button" onclick="pasteToInput('new-chan-phoneid')" style="padding:8px;cursor:pointer;font-size:14px;">📋</button></div></div>
        <div class="form-group"><label>Access Token:</label><div style="display:flex;gap:5px;"><input type="password" id="new-chan-token" placeholder="Access Token" style="flex:1"><button type="button" onclick="pasteToInput('new-chan-token')" style="padding:8px;cursor:pointer;font-size:14px;">📋</button></div></div>
        <button class="btn btn-success" onclick="saveNewChannel('whatsapp')" style="width:100%">✅ Connect</button>
      `,
};

// ── Auto-export to window (for cross-file scope sharing) ──
window._stopStreamTimer = _stopStreamTimer;
window.hideTypingIndicator = hideTypingIndicator;
window.pasteToInput = pasteToInput;
window.reloadApp = reloadApp;
window.restoreChatInput = restoreChatInput;
window.showAbout = showAbout;
window.showToast = showToast;
window.showTypingIndicator = showTypingIndicator;

// ── Email CTA (rewired 2026-12-19): this used to scroll to the Extensions
// "Gmail" row, whose Connect button runs a Google OAuth that only grants
// identity scopes (openid + userinfo) — it can never read a single message,
// so users saw "connected" with a mailbox that stayed empty (misleading UX).
// The honest, working path for EVERY provider (Gmail, Outlook, iCloud, Yahoo,
// any IMAP) is the email wizard (App Password → IMAP/SMTP), so route there.
// This file loads LAST, so it must agree with the copy in ai-assistant-tab.js.
function goToEmailConnect() {
  try {
    // 2026-12-20 fix: renderEmailWizardStep1() only paints #wizard-body — it
    // never un-hides the overlay (index.html sets display:none), so "Connect
    // your email →" looked completely dead. openConnectWizard("email") shows
    // the overlay + sets the title + renders step 1 in one place.
    if (typeof openConnectWizard === "function") {
      openConnectWizard("email");
      return;
    }
    var overlay = document.getElementById("connect-wizard-overlay");
    if (overlay) overlay.style.display = "flex";
    if (typeof renderEmailWizardStep1 === "function") renderEmailWizardStep1();
  } catch (e) {
    // Bounded trail: message only — no stack, no account data.
    console.warn("[renderer:email-cta] email connect flow failed:", (e && e.message) || String(e));
  }
}
window.goToEmailConnect = goToEmailConnect;
