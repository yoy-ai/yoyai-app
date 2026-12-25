// === Connect Tail — extracted from connect-tab.js (AME Cycle 12, 2026-10-18) ===
// Verbatim tail family: Feedback FAB + HITL Approval Gate + window auto-exports
// + email digest family + onboarding boot hook. Flat classic script (same pattern
// as connect-tab.js): bare-name refs resolve via global lexical scope — MUST load
// AFTER connect-tab.js (see index.html defer order, guarded by test).

// [w-inj1] renderer innerHTML hardening — account rows (label/email/provider/id)
// are user- or provider-controlled; escape before interpolation.
function _ctEsc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[c]);
}

      // ================================================
      // FEEDBACK FAB (Phase 3B — Beta Program)
      // ================================================
      let _feedbackType = "bug";

      function openFeedbackPanel() {
        const panel = document.getElementById("feedback-panel");
        if (!panel) return;
        panel.style.display = panel.style.display === "none" ? "block" : "none";
      }

      function closeFeedbackPanel() {
        const panel = document.getElementById("feedback-panel");
        if (panel) panel.style.display = "none";
      }

      function setFeedbackType(type) {
        _feedbackType = type;
        ["bug", "suggestion", "feedback"].forEach((t) => {
          const btn = document.getElementById("fb-type-" + t);
          if (!btn) return;
          if (t === type) {
            btn.style.background = "#0284c7";
            btn.style.color = "#fff";
            btn.style.borderColor = "#0284c7";
          } else {
            btn.style.background = "#fff";
            btn.style.color = "var(--text)";
            btn.style.borderColor = "var(--border)";
          }
        });
      }

      async function submitFeedbackReport() {
        const title = document.getElementById("fb-title")?.value?.trim();
        const description = document
          .getElementById("fb-description")
          ?.value?.trim();
        if (!title) {
          showToast("Please add a title for your report", "error");
          return;
        }
        showToast("Submitting...", "info");
        try {
          const result = await window.YOY.account.submitFeedback({
            reportType: _feedbackType,
            title,
            description,
          });
          if (result?.success) {
            showToast("Report submitted. Thank you!", "success");
            document.getElementById("fb-title").value = "";
            document.getElementById("fb-description").value = "";
            closeFeedbackPanel();
          } else {
            showToast(
              result?.error || "Submit failed. Try again later.",
              "error",
            );
          }
        } catch (e) {
          showToast("Submit error: " + e.message, "error");
        }
      }

      // Close feedback panel when clicking outside
      document.addEventListener("click", (e) => {
        const panel = document.getElementById("feedback-panel");
        const fab = document.getElementById("feedback-fab");
        if (panel && panel.style.display !== "none") {
          if (!panel.contains(e.target) && !fab.contains(e.target)) {
            panel.style.display = "none";
          }
        }
      });

      // ================================================
      // END CHARLES v1.6.7
      // ================================================

      // ================================================
      // HITL APPROVAL GATE — wired for ALL builds (PR #51)
      // Listens for tool-approval-request from main process.
      // Fires when AI uses: run_command, write_file (outside DATA_DIR),
      // take_screenshot, write_source_file, clipboard_read, or
      // explicitly calls request_user_confirmation tool.
      // Shows modal: Reject / Allow Once / Always Allow (not shown for HITL/source-write).
      // ================================================
      (function initDevModeApprovalGate() {
        if (
          !window.YOY ||
          typeof window.YOY.onToolApprovalRequest !== "function"
        )
          return;

        window.YOY.onToolApprovalRequest((data) => {
          const { requestId, toolName, args } = data;

          // Build modal HTML — single owner since COMPLEXITY BATCH 3 (2026-11-17 15:16):
          // the devmode approval overlay build lives in tool-approval-modal.js
          // (defer-loads right after this file; same global-lexical-scope pattern).
          const overlay = buildApprovalModal({ requestId, toolName, args });
          // Toast label for the session/always handlers (same owner: _tamToolLabel).
          const label = _tamToolLabel(toolName);

          document.body.appendChild(overlay);

          function respond(approved, remember) {
            // [A6 internal:tool-approval-denied-path 2026-12-10] Answer FIRST, dismiss SECOND.
            // This overlay is the only surface that carries the click handler. The old order
            // (el.remove(), then respondToolApproval) made the answer fire-and-forget: a throw
            // inside the preload bridge escaped the click handler after the dialog was already
            // gone, so the user's answer was lost — no dialog left, main waited out its 60s
            // timeout and auto-rejected, and the Deny was never recorded as the user's decision.
            // The bridge is now called while the dialog is still on screen, and a failing
            // bridge is reported instead of thrown. Main's gate is settle-once, so removing the
            // overlay afterwards (and any later backdrop click) can never double-answer.
            const el = document.getElementById(
              `devmode-approval-overlay-${requestId}`,
            );
            const respondFn = window.YOY?.respondToolApproval;
            if (typeof respondFn === "function") {
              try {
                respondFn.call(
                  window.YOY,
                  requestId,
                  approved,
                  remember || "once",
                );
              } catch (e) {
                // Keep the console sentinel: the answer was NOT delivered.
                console.warn(
                  "[renderer:connect-tab:5270] tool-approval response not delivered:",
                  (e && e.message) || e,
                );
              }
            } else {
              console.warn(
                "[renderer:connect-tab:5270] respondToolApproval is unavailable in preload",
              );
            }
            if (el) el.remove();
          }

          // [2026-11-23 14:20] SCOPED TO THE OVERLAY WE JUST APPENDED. Every approval overlay is built with the SAME
          // element ids, so document.getElementById() always returned the FIRST overlay's button. With five approvals
          // stacked (observed live on David :9260) the visible button had no handler at all: the user clicked "Allow"
          // and nothing happened, forever. overlay.querySelector keeps each wiring attached to its own modal.
          const _q = (sel) => overlay.querySelector(sel);

          // [2026-11-23 14:58] GHOST DIALOGS. The main-process gate auto-rejects after 60s (init-subsystems
          // approvalCallback timeoutMs), but nothing ever removed the renderer overlay, so an unattended agent that
          // queued N file reads left N dead dialogs on screen — 37 observed live on Fay :9240, 5 on David :9260.
          // Clicking one answers a request main already rejected: nothing happens, which reads as a frozen app.
          // Each overlay now expires itself just after the gate's own timeout, and any stray that outlived its
          // request (timer starved by a busy renderer) is swept on the next request.
          overlay.dataset.bornAt = String(Date.now());
          setTimeout(() => {
            const el = document.getElementById(
              `devmode-approval-overlay-${requestId}`,
            );
            if (el) el.remove();
          }, 66000);
          document
            .querySelectorAll("[id^=devmode-approval-overlay-]")
            .forEach((el) => {
              if (el === overlay) return;
              const born = Number(el.dataset.bornAt || 0);
              if (born && Date.now() - born > 70000) el.remove();
            });

          _q("#devmode-approve-btn").onclick = () => respond(true, "once");
          _q("#devmode-reject-btn").onclick = () => respond(false, "once");
          overlay.onclick = (e) => {
            if (e.target === overlay) respond(false, "once");
          };

          const sessionBtn = _q("#devmode-session-btn");
          if (sessionBtn) {
            sessionBtn.onclick = () => {
              respond(true, "session");
              const toolLabel = label.replace(/^[^\s]+\s/, ""); // strip emoji
              showToast(`🔄 ${toolLabel} approved for this session`, "success");
            };
          }
          const alwaysBtn = _q("#devmode-always-btn");
          if (alwaysBtn) {
            alwaysBtn.onclick = async () => {
              // Save to permanent approved list, then approve this request.
              // The toast must not claim more than was stored: saveApprovedTool answers {success:false}
              // when the config write fails (read-only dir, locked keyring, full disk). Previously the
              // catch only console.warn'd, the request was still answered "always", and the user was told
              // "permanently trusted — won't ask again" — so the NEXT turn asked again and the app looked
              // like it forgot. That is the same silent-lie family approval-memory.js exists to stop; this
              // is the renderer half. On failure we still honour the click for this turn ("once"), but we
              // say so honestly instead of promising permanence.
              let savedPermanently = false;
              if (window.YOY?.saveApprovedTool) {
                try {
                  // [2026-11-24 #4563] pass the arguments the user was actually shown: the main
                  // process persists a SCOPED key for argument-scoped tools, so "Always Allow" on
                  // `ls -la` stops authorising every later command forever.
                  assertIpcOk(await window.YOY.saveApprovedTool(toolName, args), "save approved tool");
                  savedPermanently = true;
                } catch (e) { console.warn("[renderer:connect-tab:5270]", e); }
              } else {
                console.warn("[renderer:connect-tab:5270] saveApprovedTool is unavailable in preload");
              }
              respond(true, savedPermanently ? "always" : "once");
              const toolLabel = label.replace(/^[^\s]+\s/, "");
              if (savedPermanently) {
                showToast(
                  `⭐ ${toolLabel} is now permanently trusted — won't ask again`,
                  "success",
                );
              } else {
                showToast(
                  `⚠️ ${toolLabel} allowed this time, but the setting could not be saved — you will be asked again`,
                  "error",
                );
              }
            };
          }
        });
      window._ttsEnqueue     = typeof _ttsEnqueue     !== "undefined" ? _ttsEnqueue     : null;
      window._ttsClearQueue  = typeof _ttsClearQueue  !== "undefined" ? _ttsClearQueue  : null;
      window._ttsDequeueNext = typeof _ttsDequeueNext !== "undefined" ? _ttsDequeueNext : null;
      window._splitForSpeech = typeof _splitForSpeech !== "undefined" ? _splitForSpeech : null;
      window.speakText       = typeof speakText       !== "undefined" ? speakText       : null;
            window.initConnectTab               = initConnectTab;
      window.maybeAutoScanLocalTools      = maybeAutoScanLocalTools;
      window.refreshPersonalityPreview    = refreshPersonalityPreview;
      // === Additional window exports for HTML onclick + cross-file access ===
      window.cancelMilestone              = cancelMilestone;
      window.checkAccessibilityPermission = checkAccessibilityPermission;
      // v1.6.9 Permission Wizard
      window.openPermissionWizard = openPermissionWizard;
      window.closePermissionWizard = closePermissionWizard;
      window.wizFixOne = wizFixOne;
      window.wizFixAll = wizFixAll;
      window.wizRecheck = wizRecheck;
      window.closeCapabilityDetailModal   = closeCapabilityDetailModal;
      window.closeConnectWizard           = closeConnectWizard;
      window.closeGoogleOAuthConfigModal  = closeGoogleOAuthConfigModal;
      window.closeMicrosoftOAuthConfigModal = closeMicrosoftOAuthConfigModal;
      window.closeMilestoneOverlay        = closeMilestoneOverlay;
      window.dismissOnboarding            = dismissOnboarding;
      window.editMilestone                = editMilestone;
      window.executeMilestone             = executeMilestone;
      window.maybeAutoScanLocalTools      = maybeAutoScanLocalTools;
      window.onDesktopAutomationToggle    = onDesktopAutomationToggle;
      window.onFileAccessToggle           = onFileAccessToggle;
      window.openAccessibilitySettings    = openAccessibilitySettings;
      window.openConnectWizard            = openConnectWizard;
      window.refreshPersonalityPreview    = refreshPersonalityPreview;
      if (typeof respond !== "undefined") window.respond = respond; // AME-W7 guard
      window.safetygateCancel             = safetygateCancel;
      window.safetygateConfirm            = safetygateConfirm;
      window.saveEnhancements             = saveEnhancements;
      window.saveGoogleOAuthCredentials   = saveGoogleOAuthCredentials;
      window.saveMicrosoftOAuthCredentials = saveMicrosoftOAuthCredentials;
      window.trustMilestoneWorkflow       = trustMilestoneWorkflow;
      window.scanPCApps                   = scanPCApps;
      window.scanLocalTools               = scanLocalTools;
      window.scScanComputer               = scScanComputer;
      window.filterBizApps                = filterBizApps;
      window.buildCapabilityGroups        = buildCapabilityGroups;
      window.initConnectTab               = initConnectTab;
      window.updateImagegenProviderHint   = updateImagegenProviderHint;
      window.updateMusicgenKeyHint        = updateMusicgenKeyHint;
      window.updateWeatherKeyVisibility   = updateWeatherKeyVisibility;
      window.scConnectCustomApp           = scConnectCustomApp;
      window.startGoogleOAuthFlow         = typeof startGoogleOAuthFlow !== 'undefined' ? startGoogleOAuthFlow : null;
      window.startMicrosoftOAuthFlow      = typeof startMicrosoftOAuthFlow !== 'undefined' ? startMicrosoftOAuthFlow : null;

})();



// ── Auto-export to window (for cross-file scope sharing) ──
window.cancelEmailSync = cancelEmailSync;
window.checkFirstRunOnboarding = checkFirstRunOnboarding;
window.closeFeedbackPanel = closeFeedbackPanel;
window.closeSetupCredentialModal = closeSetupCredentialModal;
window.connectViaMCP = connectViaMCP;
window.detectAndContinue = detectAndContinue;
window.disconnectCapability = disconnectCapability;
window.disconnectEmail = disconnectEmail;
window.finishEmailMemorySync = finishEmailMemorySync;
window.getCapabilityProviderModels = getCapabilityProviderModels;
window.getCapabilityStatusTone = getCapabilityStatusTone;
window.getGroupConnectionState = getGroupConnectionState;
window.getMaturityTone = getMaturityTone;
window.getSelectedFolders = getSelectedFolders;
if (typeof initDevModeApprovalGate !== "undefined") window.initDevModeApprovalGate = initDevModeApprovalGate; // AME-W7 guard
window.isPCAppUseful = isPCAppUseful;
window.loadEmailFolders = loadEmailFolders;
window.loadEmailMemoryState = loadEmailMemoryState;
window.manageEmailConnection = manageEmailConnection;
window.openFeedbackPanel = openFeedbackPanel;
window.pauseEmailSync = pauseEmailSync;
window.pollEmailMemoryProgress = pollEmailMemoryProgress;
window.refreshEmailEstimate = refreshEmailEstimate;
window.renderBizAppRow = renderBizAppRow;
window.renderBizCategories = renderBizCategories;
window.renderCLIAuthWizard = renderCLIAuthWizard;
window.renderCalendarWizardStep1 = renderCalendarWizardStep1;
window.renderCalendarWizardStep2 = renderCalendarWizardStep2;
window.renderCapabilityCard = renderCapabilityCard;
window.renderConnectionMethodPicker = renderConnectionMethodPicker;
window.renderConnectorFields = renderConnectorFields;
window.renderEmailConnected = renderEmailConnected;
window.renderEmailWizardManual = renderEmailWizardManual;
window.renderEmailWizardStep1 = renderEmailWizardStep1;
window.renderEmailWizardStep2 = renderEmailWizardStep2;
window.renderGenericWizard = renderGenericWizard;
window.renderGenericWizardAPI = renderGenericWizardAPI;
window.renderMCPConnectionWizard = renderMCPConnectionWizard;
window.renderMacApps = renderMacApps;
window.renderResolvedIntegrationRegistry = renderResolvedIntegrationRegistry;
window.renderScGroups = renderScGroups;
window.reopenOnboarding = reopenOnboarding;
window.resumeEmailSync = resumeEmailSync;
window.safetygateShow = safetygateShow;
window.saveGenericAPIKey = saveGenericAPIKey;
window.scConnectApp = scConnectApp;
window.selectConnectionMethod = selectConnectionMethod;
window.setFeedbackType = setFeedbackType;
window.showCalendarProactivePanel = showCalendarProactivePanel;
window.showCapabilityDetails = showCapabilityDetails;
window.showEmailMemoryPanel = showEmailMemoryPanel;
window.showMilestone = showMilestone;
window.showOnboardingModal = showOnboardingModal;
window.startEmailMemorySync = startEmailMemorySync;
window.startEmailSyncFromSettings = startEmailSyncFromSettings;
window.startEmailSyncFromWizard = startEmailSyncFromWizard;
window.startGmailOAuth = startGmailOAuth;
window.submitFeedbackReport = submitFeedbackReport;
window.testAndSaveConnection = testAndSaveConnection;
window.testAndSaveEmailPassword = testAndSaveEmailPassword;
window.testCapabilityConnection = testCapabilityConnection;
window.testManualConnection = testManualConnection;
window.toggleBizCat = toggleBizCat;
window.updateCapabilityModelDropdown = updateCapabilityModelDropdown;
window.updateConnectProactiveBenefits = updateConnectProactiveBenefits;
window.updateConnectSummary = updateConnectSummary;
window.updateEmailProgress = updateEmailProgress;
window.verifyCLITool = verifyCLITool;

// ── ONBOARDING-BOOT-HOOK (2026-09-06) ─────────────────────────────────────
// First-run wizard trigger: fires 2.5s after DOM ready (non-blocking, after
// all defer scripts settle). Guarded internally by localStorage flag +
// existing-key check, so it no-ops for returning users.
(function () {
  function fire() {
    try {
      if (typeof window.checkFirstRunOnboarding === "function") {
        window.checkFirstRunOnboarding();
      }
    } catch (e) {
      console.warn("[Onboarding] boot hook failed:", e);
    }
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () {
      setTimeout(fire, 2500);
    });
  } else {
    setTimeout(fire, 2200);
  }
})();


// ── Email Accounts (Wave 2) — multi-account inbox management ────────────
async function _renderEmailAccounts() {
  const listEl = document.getElementById("email-accounts-list");
  if (!listEl) return;
  try {
    const r = await window.YOY.emailAccountsList(true); // include disabled
    if (!r || !r.success) { listEl.innerHTML = '<div style="font-size:11px;color:#9ca3af;">' + (r?.error || "load failed") + '</div>'; return; }
    if (!r.accounts.length) { listEl.innerHTML = '<div style="font-size:11px;color:#9ca3af;">Only primary connected \u2014 connect more inboxes above.</div>'; return; }
    listEl.innerHTML = r.accounts.map(a =>
      '<div style="display:flex;align-items:center;gap:8px;padding:8px 10px;border:1px solid var(--border);border-radius:8px;">' +
        '<span style="font-size:14px;">' + (a.provider === "imap" ? "\uD83D\uDCE7" : "\uD83D\uDCE9") + '</span>' +
        '<div style="flex:1;min-width:0;">' +
          '<div style="font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + _ctEsc(a.label) + (a.email ? ' <span style="color:#6b7280;font-weight:400;">\u00b7 ' + _ctEsc(a.email) + '</span>' : '') + '</div>' +
          '<div style="font-size:10px;color:#6b7280;">' + _ctEsc(a.provider) + (a.enabled ? "" : " \u00b7 paused") + '</div>' +
        '</div>' +
        '<label style="display:flex;align-items:center;gap:4px;font-size:10px;color:#6b7280;cursor:pointer;">' +
          '<input type="checkbox" ' + (a.enabled ? "checked" : "") + ' onchange="toggleEmailAccount(\'' + _ctEsc(a.id) + '\', this.checked)" style="cursor:pointer;">' +
        '</label>' +
        '<button onclick="markAccountVip(\'' + _ctEsc(a.email) + '\')" style="border:none;background:none;color:#f59e0b;cursor:pointer;font-size:12px;padding:2px;" title="Mark sender domain as VIP — instant push, never wait for digest">\u2726</button>' +
        (a.id !== "primary" ? '<button onclick="removeEmailAccount(\'' + _ctEsc(a.id) + '\')" style="border:none;background:none;color:#ef4444;cursor:pointer;font-size:12px;padding:2px;" title="Remove">\u2715</button>' : '<span style="font-size:10px;color:#9ca3af;padding:0 4px;">primary</span>') +
      '</div>'
    ).join("");
  } catch (e) {
    // best-effort render: a malformed account row must not blank the whole list —
    // show the reason inline as UI-only fallback; non-fatal; safe to ignore
    listEl.innerHTML = '<div style="font-size:11px;color:#9ca3af;">' + e.message + '</div>';
  }
}

// Single owner for the three account-row failure toasts (debt lane d, beat 1131):
// identical envelope, only the label differs — labels stay verbatim at call sites.
function _tailToastFail(label, e) {
  showToast(label + e.message, "error");
}

async function toggleEmailAccount(id, enabled) {
  try {
    assertIpcOk(await window.YOY.emailAccountsSetEnabled(id, enabled), "toggle email account");
    showToast(enabled ? "\u2705 Account active" : "\u23F8 Account paused \u2014 excluded from digests", "success");
    _renderEmailAccounts();
  } catch (e) { _tailToastFail("Toggle failed: ", e); }
}

async function markAccountVip(email) {
  if (!email) { showToast("No sender email on this account", "error"); return; }
  const domain = email.split("@")[1] || email;
  if (!confirm("Mark " + domain + " as VIP?\nVIP senders bypass the digest schedule — you get instant push the moment their email lands.")) return;
  try {
    // AME C582 (SET-11): was window.YOY.email.vipAdd — there is no `email` namespace on the
    // preload bridge, so every click threw "Cannot read properties of undefined (reading
    // 'vipAdd')" and the ✦ Mark-VIP button never worked. The live method is emailMemory.vipAdd
    // (preload-parts/memory-account.js → channel email:vip-add).
    const r = await window.YOY.emailMemory.vipAdd(domain);
    if (r && r.success) { showToast("\u2b50 " + domain + " added to VIP list", "success"); }
    else { showToast((r && r.error) || "VIP add failed", "error"); }
  } catch (e) { _tailToastFail("VIP add failed: ", e); }
}

async function removeEmailAccount(id) {
  if (!confirm("Remove this email account? (Archived emails stay on disk)")) return;
  try {
    assertIpcOk(await window.YOY.emailAccountsRemove(id), "remove email account");
    showToast("\u2705 Account removed", "success");
    _renderEmailAccounts();
  } catch (e) { _tailToastFail("Remove failed: ", e); }
}

// ── Email Digest (Wave 1) — settings + test fire + chat push ─────────────
async function _loadDigestSettingsIntoWizard() {
  try {
    const s = await window.YOY.emailMemory.getDigestSettings();
    const freq = document.getElementById("digest-freq");
    const time = document.getElementById("digest-time");
    const timesEl = document.getElementById("digest-times");
    if (freq) freq.value = s.frequency || "four";
    if (time) time.value = s.timeOfDay || "08:00";
    if (timesEl && Array.isArray(s.times) && s.frequency === "custom") timesEl.value = s.times.join(", ");
  } catch (_) { /* best-effort probe: no saved digest settings yet — wizard keeps built-in defaults; optional; non-fatal; safe to ignore */ }
  _renderEmailAccounts();
  const _btn = document.getElementById("email-accounts-refresh");
  if (_btn && !_btn._wired) { _btn._wired = true; _btn.addEventListener("click", _renderEmailAccounts); }
}

async function saveDigestSettings() {
  try {
    const freq = document.getElementById("digest-freq")?.value || "four";
    const time = document.getElementById("digest-time")?.value || "08:00";
    const rawTimes = (document.getElementById("digest-times")?.value || "")
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    const payload = { frequency: freq, timeOfDay: time };
    if (freq === "custom" && rawTimes.length) payload.times = rawTimes;
    const s = await window.YOY.emailMemory.saveDigestSettings(payload);
    showToast(
      "\u2705 Briefing saved — " +
        (s.frequency === "off" ? "off" : (Array.isArray(s.times) && s.times.length ? s.times.join(" · ") : s.timeOfDay)),
      "success",
    );
  } catch (e) {
    showToast("Save error: " + e.message, "error");
  }
}

async function fireDigestNow() {
  try {
    showToast("Generating briefing...", "info");
    const r = await window.YOY.emailMemory.fireDigestNow();
    if (r && r.success) {
      _pushDigestBubble(r.briefing);
    } else {
      showToast("Briefing failed: " + (r?.error || "unknown"), "error");
    }
  } catch (e) {
    showToast("Briefing error: " + e.message, "error");
  }
}

function _pushDigestBubble(text) {
  try {
    const messages = document.getElementById("messages");
    if (!messages) return;
    const div = document.createElement("div");
    div.className = "message assistant";
    const bubble = document.createElement("div");
    bubble.className = "message-bubble";
    bubble.dataset.rawText = text;
    try {
      bubble.innerHTML = typeof marked !== "undefined" && marked.parse ? marked.parse(text) : text.replace(/\n/g, "<br>");
    } catch (_e) {
      // best-effort format: marked.parse choked on this briefing — fall back to
      // raw text via textContent; non-fatal; safe to ignore
      bubble.textContent = text;
    }
    const time = document.createElement("div");
    time.className = "message-time";
    time.textContent = new Date().toLocaleTimeString("en-AU", { hour: "2-digit", minute: "2-digit" });
    bubble.appendChild(time);
    div.appendChild(bubble);
    messages.appendChild(div);
    messages.scrollTop = messages.scrollHeight;
  } catch (_) { /* best-effort UI push: #messages missing mid-navigation — briefing is advisory, not chat state; optional; non-fatal; safe to ignore */ }
}

// Auto-digest push listener (fires at scheduled time)
if (window.YOY?.emailMemory?.onDigest) {
  window.YOY.emailMemory.onDigest((data) => {
    if (data && data.text) _pushDigestBubble(data.text);
  });
}

// Hook: fill digest settings whenever email wizard opens
const _origManageEmail = typeof manageEmailConnection === "function" ? manageEmailConnection : null;
if (_origManageEmail) {
  window.manageEmailConnection = async function () {
    await _origManageEmail();
    _loadDigestSettingsIntoWizard();
  };
}
