//  AI ASSISTANT TAB — Email & Calendar Intelligence Functions
// ═══════════════════════════════════════════════════════════════

let _aiAssistantLoaded = false;
let _aiEventSource = null;

// ── Bounded failure trail (W1109) ────────────────────────────────────
// Renderer counterpart of the main-process logError pattern kept by the
// heartbeat lanes: one structured line per failure code (deduped), a hard
// cap on distinct codes per session, and an absolute never-throws rule —
// a broken console/DevTools must not take the tab down.
// Only err.name / err.code / errno are reported. err.message is never
// written: it can embed absolute paths, localised input and OAuth tokens.
const AI_ERR_CODE_CAP = 12;
const _aiErrSeen = new Set();
let _aiErrCodeCount = 0;
let _aiErrLogFailures = 0;

function logError(code, err) {
  try {
    if (_aiErrSeen.has(code)) return;
    if (_aiErrCodeCount >= AI_ERR_CODE_CAP) return;
    _aiErrSeen.add(code);
    _aiErrCodeCount += 1;
    const name = (err && err.name) || "Error";
    const num = err && (err.code || err.errno);
    console.warn("[AI Assistant] " + code + " failed" + (num ? " (" + num + ")" : "") + " — " + name);
  } catch (_logFailure) {
    _aiErrLogFailures += 1;
  }
}

async function loadAIAssistantTab() {
  if (_aiAssistantLoaded) return;

  // 2026-12-23: the Morning Briefing card lives in this tab, but its loader
  // (loadMorningBriefingControls -> loadBriefingExtraControls, which also
  // injects the Afternoon / Evening rows into #morning-briefing-card) had NO
  // caller in the renderer: loadProactiveTab() is never invoked, so the card
  // rendered with empty values and no afternoon/evening slots at all.
  try {
    if (typeof window.loadMorningBriefingControls === "function") {
      await window.loadMorningBriefingControls();
    }
  } catch (e) {
    logError("ai_assistant_briefing_controls", e);
  }

  // Check if email is connected
  try {
    const cfg = await YOY.getConfig();
    // Truth sources for "email connected" (2026-12-19): the wizard persists to
    // cfg.connectors.email (legacy copy in cfg.integrations.email). A mailbox
    // registered via email-accounts-add also counts — it is what the proactive
    // digest actually reads, so the card, the banner and the digest can never
    // disagree about whether mail is reachable.
    let emailConnected = cfg?.integrations?.email?.connected || cfg?.connectors?.email?.connected || false;
    if (!emailConnected) {
      try {
        const accounts = await YOY.emailAccountsList(false);
        const list = Array.isArray(accounts) ? accounts : accounts?.accounts || [];
        emailConnected = list.some((a) => a && a.enabled !== false);
      } catch (e) {
        logError("ai_assistant_email_accounts", e);
      }
    }
    const onboarding = document.getElementById("ai-onboarding-banner");

    // Honest-capability gating: Email/Calendar Intelligence cards only
    // show when the respective integration is actually connected.
    // (Boss directive 2026-09-08: no beta badges, no unverified promises —
    // backend modules exist but the feature needs a live connection.)
    const emailCard = document.getElementById("ai-email-intelligence-card");
    if (emailCard) emailCard.style.display = emailConnected ? "block" : "none";

    const calendarConnected =
      cfg?.integrations?.calendar?.connected ||
      cfg?.connectors?.calendar?.connected ||
      cfg?.integrations?.caldav?.connected ||
      cfg?.connectors?.google_calendar?.connected;
    const calendarCard = document.getElementById("ai-calendar-intelligence-card");
    if (calendarCard) calendarCard.style.display = calendarConnected ? "block" : "none";

    if (!emailConnected && onboarding) {
      onboarding.style.display = "block";
    } else if (onboarding) {
      onboarding.style.display = "none";
    }

    // Load current settings
    const settingsResult = await YOY.aiGetSettings();
    if (settingsResult?.success) {
      _applySettingsToUI(settingsResult.settings);
    }

    // Load activity stats
    const logResult = await YOY.aiGetActivityLog(5);
    if (logResult?.success) {
      const stats = logResult.stats || {};
      document.getElementById("ai-activity-stats").textContent =
        (stats.totalSent || 0) + " sent, " + (stats.totalDrafted || 0) + " drafted";
    }

    // Load scheduled tasks (fix: tab previously always showed "0 tasks")
    if (typeof loadProactiveTasks === "function") {
      try {
        await loadProactiveTasks();
      } catch (e) {
        logError("ai_assistant_proactive_tasks", e);
      }
    }

    // Listen for AI assistant events from main process
    if (!_aiEventSource) {
      YOY.onAiAssistantEvent((event) => {
        _handleAIAssistantEvent(event);
      });
      _aiEventSource = true;
    }

    _aiAssistantLoaded = true;
  } catch (e) {
    console.error("[AI Assistant] loadAIAssistantTab error:", e);
  }
}

function _applySettingsToUI(settings) {
  // NOTE: Dead-setting toggles (Daily Summary, Priority Alerts, Meeting Prep,
  // Schedule Awareness, Morning Briefing) were removed from the UI as part of
  // the honest-capability redesign. They were saved to cfg.aiAssistant but never
  // read by any backend module. The Email features below (Trust Level, Writing
  // Style, Trusted Senders, Activity Log) talk to real backend modules and are
  // loaded separately in loadAIAssistantTab.
  void settings;
}

function _escHTML(str) {
  const d = document.createElement("div");
  d.textContent = str;
  return d.innerHTML;
}

// Settings save removed — the previous Email/Calendar toggles (Daily Summary,
// Priority Alerts, Meeting Prep, Schedule Awareness) were "dead settings":
// saved to cfg.aiAssistant but never read by any backend module. They have been
// removed from the UI in favour of the honest core-capability view.
// The remaining Email features (Trust Level, Trusted Senders, Activity Log)
// all talk directly to real backend modules (approval-gateway).

// Activity-log entry icons — single owner (was a 3-level nested ternary chain).
const ACTIVITY_LOG_ICONS = { "email-sent": "✅", "email-discarded": "🗑️", "email-send-failed": "❌" };

function _activityLogEntryHTML(entry) {
  const time = entry.timestamp ? new Date(entry.timestamp).toLocaleString() : "";
  let html = '<div style="padding: 6px 0; border-bottom: 1px solid var(--border); font-size: 11px;">';
  html += (ACTIVITY_LOG_ICONS[entry.type] || "📝") + " <strong>" + _escHTML(entry.type || "") + "</strong>";
  if (entry.to) html += " → " + _escHTML(entry.to);
  if (entry.subject) html += " — " + _escHTML(entry.subject);
  html += '<span style="color: var(--text-muted); float: right;">' + time + "</span>";
  return html + "</div>";
}

function _buildActivityLogHTML(log, stats) {
  let html = '<div style="padding: 16px; max-height: 400px; overflow-y: auto;">';
  html += '<div style="margin-bottom: 12px; font-size: 12px; color: var(--text-muted);">';
  html += "<strong>" + (stats.totalSent || 0) + "</strong> sent, ";
  html += "<strong>" + (stats.totalDrafted || 0) + "</strong> drafted, ";
  html += "<strong>" + (stats.totalDiscarded || 0) + "</strong> discarded";
  html += "</div>";
  if (log.length === 0) {
    html +=
      '<div style="font-size: 12px; color: var(--text-muted); text-align: center; padding: 20px;">No activity yet.</div>';
  } else {
    for (const entry of log) html += _activityLogEntryHTML(entry);
  }
  return html + "</div>";
}

async function viewActivityLog() {
  try {
    const result = await YOY.aiGetActivityLog(50);
    if (result?.success) {
      const html = _buildActivityLogHTML(result.log || [], result.stats || {});
      _showModal("AI Assistant Activity Log", html);
    }
  } catch (e) {
    logError("ai_assistant_activity_log", e);
    _showToast("Error loading log: " + e.message, "error");
  }
}

function _showModal(title, bodyHTML) {
  // Re-use existing modal pattern if available, otherwise simple overlay
  const existing = document.getElementById("ai-modal-overlay");
  if (existing) existing.remove();

  const overlay = document.createElement("div");
  overlay.id = "ai-modal-overlay";
  overlay.style.cssText =
    "position: fixed; top: 0; left: 0; right: 0; bottom: 0; background: rgba(0,0,0,0.5); z-index: 10000; display: flex; align-items: center; justify-content: center;";
  overlay.innerHTML =
    '<div style="background: var(--background, #fff); border-radius: 12px; max-width: 500px; width: 90%; max-height: 80vh; overflow: hidden; box-shadow: 0 20px 60px rgba(0,0,0,0.3);">' +
    '<div style="display: flex; align-items: center; justify-content: space-between; padding: 16px 20px; border-bottom: 1px solid var(--border);">' +
    '<h3 style="margin: 0; font-size: 14px; font-weight: 600;">' +
    _escHTML(title) +
    "</h3>" +
    '<button onclick="document.getElementById(\'ai-modal-overlay\').remove()" style="background: none; border: none; font-size: 18px; cursor: pointer; color: var(--text-muted);">✕</button>' +
    "</div>" +
    bodyHTML +
    "</div>";
  document.body.appendChild(overlay);
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) overlay.remove();
  });
}

function _showToast(message, type) {
  // Boss directive 2026-11-02: keep the green corner toast for real user-facing
  // confirmations, but never for internal machinery (index/sync/learned/merged).
  if (type !== "error" && typeof window._isInternalToast === "function" && window._isInternalToast(message)) {
    const quiet = typeof window._internalToastsEnabled === "function" ? !window._internalToastsEnabled() : true;
    if (quiet) {
      console.debug("[ai-toast:suppressed]", message);
      return;
    }
  }
  const existing = document.getElementById("ai-toast");
  if (existing) existing.remove();

  const toast = document.createElement("div");
  toast.id = "ai-toast";
  const bg = type === "error" ? "#fef2f2" : "#f0fdf4";
  const color = type === "error" ? "#dc2626" : "#16a34a";
  const border = type === "error" ? "#fecaca" : "#bbf7d0";
  toast.style.cssText =
    "position: fixed; bottom: 20px; right: 20px; padding: 10px 16px; border-radius: 8px; font-size: 12px; z-index: 10001; background: " +
    bg +
    "; color: " +
    color +
    "; border: 1px solid " +
    border +
    "; transition: opacity 0.3s; box-shadow: 0 4px 12px rgba(0,0,0,0.1);";
  toast.textContent = message;
  document.body.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = "0";
    setTimeout(() => toast.remove(), 300);
  }, 3000);
}

function _handleAIAssistantEvent(event) {
  if (event.type === "email-sent") {
    _showToast("Email sent to " + (event.to || "recipient"));
  } else if (event.type === "draft-queued") {
    _showToast("New draft ready for review");
  }
}

async function disconnectAIEmail() {
  const confirmed = await _yoyConfirm({
    icon: "📧",
    title: "Disconnect Email AI?",
    body: "This will remove all saved email credentials and stop email intelligence.",
    okText: "Disconnect",
    okColor: "#EF4444",
  });
  if (!confirmed) return;

  try {
    // Real disconnect — clears OAuth tokens + email connector config.
    // NOTE [SET-06]: the flat YOY bridge has no oauthDisconnect(); that method
    // only exists on the emailMemory namespace. The old call threw a
    // TypeError, so credentials were never revoked and the card never
    // disappeared.
    const emailBridge = YOY?.emailMemory;
    if (typeof emailBridge?.oauthDisconnect !== "function") {
      _showToast("Email disconnect is unavailable in this build — nothing was changed.", "error");
      return;
    }

    const result = await emailBridge.oauthDisconnect();
    if (result?.success) {
      await YOY.aiSaveSettings({ email: { disconnected: true, connected: false } });
      _teardownEmailAICards();
      _showToast("Email disconnected — credentials removed");
    } else {
      _showToast(result?.error || "Failed to disconnect email", "error");
    }
  } catch (e) {
    logError("ai_assistant_disconnect_email", e);
    _showToast("Error disconnecting: " + e.message, "error");
  }
}

// Hide the Email Intelligence block immediately after a successful disconnect. [SET-06]
// (the trust-section / trusted-senders teardown went away with the trust ladder, 2026-12-20)
function _teardownEmailAICards() {
  const emailCard = document.getElementById("ai-email-intelligence-card");
  if (emailCard) emailCard.style.display = "none";
  const onboarding = document.getElementById("ai-onboarding-banner");
  if (onboarding) onboarding.style.display = "block";
  _aiAssistantLoaded = false;
}

// Connector ids that actually feed calendar intelligence.
const CALENDAR_CONNECTOR_IDS = ["google-calendar", "microsoft-calendar", "microsoft365", "caldav"];

async function disconnectAICalendar() {
  const confirmed = await _yoyConfirm({
    icon: "📅",
    title: "Disconnect Calendar AI?",
    body: "This will stop meeting prep and schedule awareness, and remove calendar access.",
    okText: "Disconnect",
    okColor: "#EF4444",
  });
  if (!confirmed) return;

  try {
    // [SET-06] This used to only write cfg.aiAssistant.calendar.disconnected —
    // a flag no backend module reads — so calendar credentials survived a
    // "disconnect". Revoke the real connectors first.
    const revoked = [];
    if (typeof YOY.listIntegrations === "function" && typeof YOY.disconnectIntegration === "function") {
      const integrations = (await YOY.listIntegrations().catch(() => [])) || [];
      for (const integ of integrations) {
        const id = String(integ?.id || "");
        if (!integ?.connected || !CALENDAR_CONNECTOR_IDS.includes(id)) continue;
        const res = await YOY.disconnectIntegration(id);
        if (res?.success) revoked.push(id);
      }
    }

    await YOY.aiSaveSettings({ calendar: { disconnected: true, connected: false } });

    const calendarCard = document.getElementById("ai-calendar-intelligence-card");
    if (calendarCard) calendarCard.style.display = "none";
    _aiAssistantLoaded = false;

    if (revoked.length) {
      _showToast("Calendar disconnected — access removed");
    } else {
      _showToast("No connected calendar credentials found — Calendar AI disabled");
    }
  } catch (e) {
    logError("ai_assistant_disconnect_calendar", e);
    _showToast("Error disconnecting: " + e.message, "error");
  }
}

// ── Window exports for HTML onclick access ──
window.disconnectAICalendar = disconnectAICalendar;
window.disconnectAIEmail = disconnectAIEmail;
window.viewActivityLog = viewActivityLog;
window.loadAIAssistantTab = loadAIAssistantTab;

// ── Auto-export to window (for cross-file scope sharing) ──
window._applySettingsToUI = _applySettingsToUI;
window._escHTML = _escHTML;
window._handleAIAssistantEvent = _handleAIAssistantEvent;
window._showModal = _showModal;
window._showToast = _showToast;

// ── Email CTA (index.html:14211) ─────────────────────────────────────────────
// The AI-assistant tab's "Connect your email →" button calls goToEmailConnect().
// That function was never defined anywhere, so every click threw
// "Uncaught ReferenceError: goToEmailConnect is not defined" and the button was
// dead (found by the 2026-11-20 UI click sweep). Route it into the real email
// setup flow: renderEmailWizardStep1() owns the same #connect-wizard-overlay.
window.goToEmailConnect = function goToEmailConnect() {
  try {
    // 2026-12-20 fix: renderEmailWizardStep1() only paints #wizard-body — it
    // never un-hides the overlay (index.html sets display:none), so "Connect
    // your email →" looked completely dead. openConnectWizard("email") shows
    // the overlay + sets the title + renders step 1 in one place.
    if (typeof openConnectWizard === "function") {
      openConnectWizard("email");
      return;
    }
    const overlay = document.getElementById("connect-wizard-overlay");
    if (overlay) overlay.style.display = "flex";
    if (typeof renderEmailWizardStep1 === "function") renderEmailWizardStep1();
  } catch (e) {
    // Bounded trail: message only, no stack, no account data.
    console.warn("[renderer:email-cta] email connect flow failed:", (e && e.message) || String(e));
  }
};
