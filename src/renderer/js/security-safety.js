function handleFileUpload(input) {
  const files = input.files;
  if (files.length > 0) {
    addMessage("• Attached: " + files[0].name, "user");
  }
}

// ── P3: Update "Currently Active" banner dynamically ──
function updateSecurityBanner() {
  const banner = document.getElementById("security-active-banner");
  if (!banner) return;
  const statusEl = document.getElementById("security-active-status");
  const toolsEl = document.getElementById("security-active-tools");
  const iconEl = document.getElementById("security-active-icon");
  if (!statusEl || !toolsEl) return;
  const setIcon = (v) => {
    if (iconEl) iconEl.textContent = v;
  };

  const locked = document.getElementById("security-locked-mode")?.checked;
  const consented = document.getElementById("agent-mode-consent")?.checked;

  if (locked) {
    setIcon("\u{1F512}");
    statusEl.textContent = "LOCKED";
    statusEl.style.color = "#ff6b6b";
    toolsEl.textContent = "Safe Mode active — all AI tools blocked";
    return;
  }

  if (!consented) {
    setIcon("\u{1F510}");
    statusEl.textContent =
      (typeof window.t === "function" && window.t("sec_consent_required", "CONSENT REQUIRED")) || "CONSENT REQUIRED";
    statusEl.style.color = "#ffa500";
    toolsEl.textContent =
      (typeof window.t === "function" && window.t("sec_unlock_hint", "Accept responsibility to unlock AI tools")) ||
      "Accept responsibility to unlock AI tools";
    return;
  }

  // Unlocking the gate is a SEPARATE layer from the per-capability switches.
  // Show the real count instead of the contradictory "UNLOCKED (no tools)".
  const toolChecks = [
    { id: "file-access", label: "Files" },
    { id: "desktop-automation-enabled", label: "Desktop" },
    { id: "shell-commands-enabled", label: "Shell" },
    { id: "browser-control-user-toggle", label: "Browser" },
    { id: "software-control-apps-enabled", label: "App Control" },
  ];
  const active = toolChecks.filter((t) => document.getElementById(t.id)?.checked);
  const total = toolChecks.length;

  if (active.length > 0) {
    setIcon("\u2705");
    statusEl.textContent = "ACTIVE — " + active.length + "/" + total + " tools on";
    statusEl.style.color = "#4ade80";
    toolsEl.textContent = active.map((t) => t.label).join(" • ") + " enabled";
  } else {
    setIcon("\u{1F513}");
    statusEl.textContent = "UNLOCKED — 0/" + total + " tools on";
    statusEl.style.color = "#ffa500";
    toolsEl.textContent = "Gate is open — switch on the tools you want below";
  }
}
window.updateSecurityBanner = updateSecurityBanner;

// ── Auto-save: debounced security save on every toggle change ──
let _securitySaveTimer = null;
// AME C582: mirroring persisted state into the DOM is NOT an edit. While
// loadSecuritySettings() restores the tab it calls selectBrowserTier() and
// updateBrowserTierAvailability(), both of which triggered autoSaveSecurity()
// → a full save-security + desktop-safety write and a "✓ Security saved"
// toast every time the user merely OPENED Settings → Security.
let _securityLoading = false;
function autoSaveSecurity() {
  clearTimeout(_securitySaveTimer);
  if (_securityLoading) return;
  _securitySaveTimer = setTimeout(async () => {
    // Consent gate: don't auto-save unlocked capability state without consent.
    // A2 settings:security-toggle-effect — camera/mic are basic device controls,
    // independent of Safe Mode and of the AI-Agent consent statement. When the
    // consent gate is closed, a device toggle click must still persist (previously:
    // click → silently unsaved). We detect device-key drift against the persisted
    // config and merge-write ONLY those keys — capability keys stay gated.
    const locked = document.getElementById("security-locked-mode")?.checked;
    const consented = document.getElementById("agent-mode-consent")?.checked;
    try {
      if (locked || consented) {
        await saveSecurity(undefined, { silent: true });
      } else {
        const existing = await window.YOY.loadSecurity().catch(() => ({}));
        const camEl = document.getElementById("camera-access");
        const micEl = document.getElementById("microphone-access");
        const camDrift = !!camEl && camEl.checked !== (existing && existing.camera === true);
        const micDrift = !!micEl && micEl.checked !== !(existing && existing.microphone === false);
        if (camDrift || micDrift) {
          // Partial merge — the save-security handler merges, never replaces.
          const partial = {};
          if (camDrift) partial.camera = camEl.checked;
          if (micDrift) partial.microphone = micEl.checked;
          if (existing && existing.voiceLanguage) partial.voiceLanguage = existing.voiceLanguage;
          // W60 residual (same defect, auto-save path): silent console.warn on {success:false}
          // would drop a capability toggle with no user-visible trace. auto-save must stay
          // non-blocking (deliberate), so: surface ONCE via toast, then bail — no banner refresh.
          assertIpcOk(await window.YOY.saveSecurity(partial), "security auto-save");
        }
        // else: capability-only edits stay gated by consent — correct no-op
      }
      updateSecurityBanner();
    } catch (e) {
      console.warn("[SecuritySave] silent auto-save failed: " + (e && e.message));
    }
  }, 600);
}

// ── Consent gate — gates all capability toggles until user accepts responsibility ──
function onAgentModeConsentChange(skipAutoSave) {
  const consented = document.getElementById("agent-mode-consent")?.checked;
  const capLocks = document.getElementById("agent-capability-locks");
  if (capLocks) {
    capLocks.style.opacity = consented ? "1" : "0.45";
    capLocks.style.pointerEvents = consented ? "auto" : "none";
  }
  if (consented && !skipAutoSave) autoSaveSecurity();
  updateSecurityBanner();
}

function toggleLockedMode() {
  const locked = document.getElementById("security-locked-mode").checked;
  const unlockedSections = document.getElementById("security-unlocked-sections");
  if (unlockedSections) unlockedSections.style.display = locked ? "none" : "block";
  const statusLabel = document.getElementById("safe-mode-status-label");
  if (statusLabel) {
    statusLabel.textContent = locked ? "● ON — PC Access Locked" : "⚠️ OFF — AI Agent Mode active";
    statusLabel.style.color = locked ? "var(--success)" : "#dc2626";
  }
  if (locked) {
    // Reset consent checkbox — user must re-confirm each time they unlock
    const consent = document.getElementById("agent-mode-consent");
    if (consent) consent.checked = false;
    onAgentModeConsentChange(); // re-apply disabled state to capability locks
    [
      "file-access",
      // open-urls removed — backend fetch only, no security risk
      "desktop-automation-enabled",
      "software-control-apps-enabled",
      "browser-control-user-toggle",
      "browser-control-enabled",
      "shell-commands-enabled",
      // microphone-access & camera-access: independent of Safe Mode (basic device controls)
      // speaker-access removed: TTS always user-initiated
    ].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.checked = false;
    });
    const tierSec = document.getElementById("browser-tier-section");
    if (tierSec) tierSec.style.display = "none";
    selectBrowserTier("off");
    const notice = document.getElementById("desktop-automation-notice");
    if (notice) notice.style.display = "none";
    const depNotice = document.getElementById("automation-dependency-notice");
    if (depNotice) depNotice.style.display = "none";
  }
  // Auto-save enabled - consent gate protects against saving without acceptance.
  // [FIX] When LOCKING, consent is cleared above, so the old consent-only gate
  // skipped the save and lockedMode:true never persisted: Safe Mode looked ON
  // while the backend kept full PC access. Always persist when locking.
  if (locked || document.getElementById("agent-mode-consent")?.checked) {
    autoSaveSecurity();
  }
  updateSecurityBanner();
}

// Lock All — re-locks all capabilities and resets consent
function quickLockAll() {
  // P0 FIX (22Aug2026): previously this only unchecked toggles and never
  // enabled Safe Mode nor persisted — the consent gate in autoSaveSecurity
  // bailed, so the backend config kept ALL permissions. Now we enable the
  // master Safe Mode gate, which resets consent, unchecks every capability,
  // syncs the UI and persists lockedMode:true via toggleLockedMode().
  const lockedEl = document.getElementById("security-locked-mode");
  if (lockedEl && !lockedEl.checked) {
    lockedEl.checked = true;
  }
  toggleLockedMode();
  const notice = document.getElementById("desktop-automation-notice");
  if (notice) notice.style.display = "none";
  showToast("🔒 Safe Mode ON — all PC access locked.", "success");
}

// ── PC Approval Gate: Reset all stored approvals ─────────────────────────
async function resetAllApprovals() {
  if (!window.YOY?.resetApprovedTools) {
    showToast("Reset not available — please restart YOY.", "error");
    return;
  }
  try {
    const result = await window.YOY.resetApprovedTools();
    // {success:false} does not throw, and its counts are undefined -> total 0 -> "nothing to reset", which is a
    // different lie about the same failed write. Surface the real reason through the existing catch.
    assertIpcOk(result, "reset approvals");
    const total = (result.clearedPermanent || 0) + (result.clearedSession || 0);
    if (total === 0) {
      showToast("No saved approvals found — nothing to reset.", "info");
    } else {
      showToast(
        `✅ Reset complete — ${result.clearedPermanent || 0} permanent + ${result.clearedSession || 0} session approvals cleared. YOY will ask again for PC access.`,
        "success",
      );
    }
  } catch (e) {
    showToast("Reset failed: " + (e.message || e), "error");
  }
}

// ── Browser Trust Tier Selector ────────────────────────────────────────────
let _browserTier = "isolated"; // 'isolated' | 'user'

// Show/hide the tier selector when Browser Control toggle changes
function onBrowserControlToggle() {
  const on = document.getElementById("browser-control-user-toggle")?.checked;
  const tierSection = document.getElementById("browser-tier-section");
  if (tierSection) tierSection.style.display = on ? "block" : "none";
  // Sync legacy hidden checkbox
  const legacyCb = document.getElementById("browser-control-enabled");
  if (legacyCb) legacyCb.checked = !!on;
  updateBrowserTierAvailability();
  autoSaveSecurity();
}

// Dim "Your Browser" option if Desktop Automation + Software Control are not both ON
// P1 FIX: unified handler for the Software Control toggle — saves AND
// refreshes Your-Browser tier availability (previously the duplicate
// onchange attribute meant only autoSaveSecurity() ever ran).
function onSoftwareControlToggle() {
  autoSaveSecurity();
  updateBrowserTierAvailability();
}

function updateBrowserTierAvailability() {
  const daOn = !!document.getElementById("desktop-automation-enabled")?.checked;
  const scOn = !!document.getElementById("software-control-apps-enabled")?.checked;
  const canUseUserBrowser = daOn && scOn;
  const userLabel = document.getElementById("btier-user-label");
  const userReq = document.getElementById("btier-user-requires");
  if (userLabel) {
    userLabel.style.opacity = canUseUserBrowser ? "1" : "0.45";
    userLabel.style.pointerEvents = canUseUserBrowser ? "auto" : "none";
  }
  if (userReq) userReq.style.display = canUseUserBrowser ? "none" : "block";
  // If "Your Browser" was selected but prerequisites removed, fall back to isolated
  if (!canUseUserBrowser && _browserTier === "user") selectBrowserTier("isolated");
}

function selectBrowserTier(tier) {
  if (tier === "off") tier = "isolated"; // legacy fallback
  _browserTier = tier;
  ["isolated", "user"].forEach((t) => {
    const label = document.getElementById(`btier-${t}-label`);
    const check = document.getElementById(`btier-${t}-check`);
    const active = t === tier;
    if (label) {
      label.style.borderColor = active ? "var(--primary,#7c3aed)" : "var(--border)";
      label.style.background = active ? "rgba(124,58,237,0.07)" : "var(--card-bg,#1e2130)";
    }
    if (check) check.style.opacity = active ? "1" : "0";
  });
  // Sync legacy hidden checkbox
  const legacyCb = document.getElementById("browser-control-enabled");
  if (legacyCb) legacyCb.checked = tier !== "off";

  autoSaveSecurity();
}
// ─────────────────────────────────────────────────────────────────────────

// ── Load-path restore helpers — single-owner bands extracted from
// loadSecuritySettings() (queue row src::complexity::security-safety.js:240,
// CC51 → threshold 30). All bodies are verbatim relocations, no behaviour change.
function _restoreLockAndConsentUI(sec) {
  // Restore locked mode toggle
  const lockedEl = document.getElementById("security-locked-mode");
  if (lockedEl) lockedEl.checked = !!sec.lockedMode;
  // P1 FIX: sync the Safe Mode status label on load — previously it
  // kept the static HTML default ("ON") even when Safe Mode was off.
  const _statusLabel = document.getElementById("safe-mode-status-label");
  if (_statusLabel) {
    _statusLabel.textContent = sec.lockedMode
      ? "\u25cf ON \u2014 PC Access Locked"
      : "\u26a0\ufe0f OFF \u2014 AI Agent Mode active";
    _statusLabel.style.color = sec.lockedMode ? "var(--success)" : "#dc2626";
  }

  // Restore unlocked sections visibility (mirrors toggleLockedMode logic)
  const unlockedSections = document.getElementById("security-unlocked-sections");
  if (unlockedSections) unlockedSections.style.display = sec.lockedMode ? "none" : "block";

  // Restore consent state (saved-active pre-check); consent change skips auto-save (owner: loadSecuritySettings)
  if (!sec.lockedMode) {
    const consent = document.getElementById("agent-mode-consent");
    if (consent) consent.checked = true;
    onAgentModeConsentChange(true); // unlock capability sections, no save
  }
}

function _restoreCapabilityToggles(sec) {
  // Correct ID map — matches actual HTML element IDs
  const map = {
    "file-access": "fileAccess",
    // openUrls removed — backend fetch only, no security risk
    "require-pc-confirmation": "requirePcConfirmation",
    "desktop-automation-enabled": "desktopAutomation",
    "software-control-apps-enabled": "softwareControlApps",
    "shell-commands-enabled": "shell",
    "microphone-access": "microphone",
    "camera-access": "camera",
    // speaker-access removed: TTS is always user-initiated (click speaker icon). No lock needed.
    // speaker still readable from old configs for backward compat, but no UI toggle.
  };
  // A2 settings:security-toggle-effect — resolver keeps vm-sandbox tests working
  // when the optional shared script tag hasn't loaded (file:// ordering).
  const _deviceSemantics =
    (typeof YOYDeviceSemantics !== "undefined" && YOYDeviceSemantics) ||
    (window.YOYDeviceSemantics = window.YOYDeviceSemantics || {
      micChecked: (sec) => !(sec && sec.microphone === false), // default ON — matches gate
      cameraChecked: (sec) => !!(sec && sec.camera === true), // default OFF — matches gate
    });
  for (const [elId, key] of Object.entries(map)) {
    const el = document.getElementById(elId);
    if (!el) continue;
    // Device toggles are directional: mic default-ON (gate reads !== false),
    // camera default-OFF. Booleans restore literally.
    if (key === "microphone") el.checked = _deviceSemantics.micChecked(sec);
    else if (key === "camera") el.checked = _deviceSemantics.cameraChecked(sec);
    else el.checked = !!sec[key];
  }
  // requirePcConfirmation: default is ON (true) — only turn off when explicitly saved as false
  const _rcEl = document.getElementById("require-pc-confirmation");
  if (_rcEl && sec.requirePcConfirmation === undefined) _rcEl.checked = true;
}

function _restoreSafetyPresetUI(sec) {
  // Restore safety speed preset
  if (sec.minActionDelayMs !== undefined) {
    const hidden = document.getElementById("safety-speed-slider");
    if (hidden) hidden.value = sec.minActionDelayMs;
    // Determine which preset matches
    const ms = sec.minActionDelayMs;
    let preset = "normal";
    if (ms >= 800) preset = "slow";
    else if (ms <= 300) preset = "fast";
    // Highlight the matching button (single owner: _highlightSafetyPreset)
    _highlightSafetyPreset(preset);
  }
  // Restore mouse fight detection toggle
  const fightEl = document.getElementById("safety-fight-detection");
  if (fightEl) fightEl.checked = sec.mouseFightDetection !== false;
  // Apply safety settings on load
  setTimeout(() => applySafetySettings(), 100);
}

function _restoreBrowserTierAndVoiceUI(sec) {
  // Restore browser control user toggle + tier section visibility
  const bcToggle = document.getElementById("browser-control-user-toggle");
  // P1 FIX: restore from the explicit browserControl flag only —
  // browserMode is always truthy ("isolated"/"user") so it silently
  // re-enabled browser control after every restart.
  const browserOn = !!sec.browserControl;
  if (bcToggle) bcToggle.checked = browserOn;
  const tierSection = document.getElementById("browser-tier-section");
  if (tierSection) tierSection.style.display = browserOn ? "block" : "none";
  // Restore selected tier
  const savedTier = sec.browserMode || "isolated";
  selectBrowserTier(savedTier);
  // Update Your Browser availability based on DA + SC state
  updateBrowserTierAvailability();

  // Load voice language
  const voiceLangEl = document.getElementById("voice-language");
  if (voiceLangEl && sec.voiceLanguage) voiceLangEl.value = sec.voiceLanguage;
}

async function loadSecuritySettings() {
  _securityLoading = true;
  try {
    const sec = await window.YOY.loadSecurity();
    if (!sec) return;
    _restoreLockAndConsentUI(sec);
    _restoreCapabilityToggles(sec);
    _restoreSafetyPresetUI(sec);
    _restoreBrowserTierAndVoiceUI(sec);
    // SET-03b: the banner is only refreshed from onAgentModeConsentChange() DURING the
    // restore (before the capability toggles are restored) -> it stayed stuck at
    // "UNLOCKED - 0/5 tools on" although every tool was ON. Refresh after ALL restores.
    updateSecurityBanner();
    console.log("[Security] Loaded:", JSON.stringify(sec));
  } catch (e) {
    console.error("[Security] Load error:", e);
  } finally {
    _securityLoading = false;
  }
}

// ── Desktop Safety UI Functions ──────────────────────────────────
// Speed presets: Slow = 1000ms, Normal = 500ms, Fast = 200ms
const SPEED_PRESETS = { slow: 1000, normal: 500, fast: 200 };
const SPEED_LABELS = { slow: "Slow", normal: "Normal", fast: "Fast" };

// Single owner of preset-button highlighting — was duplicated verbatim in
// loadSecuritySettings() and onSafetyPresetClick().
function _highlightSafetyPreset(preset) {
  document.querySelectorAll("#safety-speed-presets button").forEach((btn) => {
    const isActive = btn.dataset.preset === preset;
    btn.style.border = isActive ? "2px solid var(--primary,#7c3aed)" : "1px solid var(--border)";
    btn.style.background = isActive ? "rgba(124,58,237,0.1)" : "var(--card-bg,#1e2130)";
  });
}

function onSafetyPresetClick(preset) {
  const ms = SPEED_PRESETS[preset] || 500;
  // Update hidden input
  const hidden = document.getElementById("safety-speed-slider");
  if (hidden) hidden.value = ms;
  // Update button styles (single owner: _highlightSafetyPreset)
  _highlightSafetyPreset(preset);
  applySafetySettings();
  autoSaveSecurity();
}

// Backward compat — called by old slider if it exists
function onSafetySpeedChange(value) {
  const hidden = document.getElementById("safety-speed-slider");
  if (hidden) hidden.value = value;
  applySafetySettings();
  autoSaveSecurity();
}

async function applySafetySettings() {
  try {
    const speedSlider = document.getElementById("safety-speed-slider");
    const fightDetection = document.getElementById("safety-fight-detection");
    if (speedSlider && window.YOY?.desktopSafetyUpdateConfig) {
      await window.YOY.desktopSafetyUpdateConfig({
        minActionDelayMs: parseInt(speedSlider.value, 10) || 500,
        mouseFightThresholdPx: fightDetection?.checked ? 30 : 99999,
      });
    }
  } catch (e) {
    console.warn("[Safety] Config update error:", e);
  }
}

// Listen for automation safety events from main process
if (typeof window !== "undefined") {
  const safetyBridge = window.electronAPI || window.YOY;
  if (safetyBridge?.onAutomationSafetyPaused) {
    safetyBridge.onAutomationSafetyPaused((data) => {
      updateSafetyStatusUI(true, data?.reason);
    });
  }
  if (safetyBridge?.onAutomationSafetyResumed) {
    safetyBridge.onAutomationSafetyResumed((data) => {
      updateSafetyStatusUI(false, data?.reason);
    });
  }
  if (safetyBridge?.onAutomationSafetyAborted) {
    safetyBridge.onAutomationSafetyAborted((data) => {
      updateSafetyStatusUI(true, "Aborted: " + (data?.reason || "unknown"));
    });
  }
}

// Update safety status indicator
function updateSafetyStatusUI(paused, reason) {
  const dot = document.getElementById("safety-status-dot");
  const text = document.getElementById("safety-status-text");
  const indicator = document.getElementById("safety-status-indicator");
  if (dot && text && indicator) {
    if (paused) {
      dot.style.background = "#dc2626";
      text.textContent = "⏸️ Paused: " + (reason || "User override");
      indicator.style.background = "rgba(239, 68, 68, 0.08)";
      indicator.style.borderColor = "rgba(239, 68, 68, 0.2)";
    } else {
      dot.style.background = "#10b981";
      text.textContent = "Automation safety active — ready";
      indicator.style.background = "rgba(16, 185, 129, 0.08)";
      indicator.style.borderColor = "rgba(16, 185, 129, 0.2)";
    }
  }
}

// Single owner: read every Security-tab control into the persisted config object.
// locked=true forces every lock-dependent capability off; voice/camera stay user-owned.
function _securityConfigFromDOM(locked, existingLang) {
  const daOn = !locked && !!document.getElementById("desktop-automation-enabled")?.checked;
  const scOn = !locked && !!document.getElementById("software-control-apps-enabled")?.checked;
  return {
    lockedMode: locked,
    // PC Access
    fileAccess: locked ? false : !!document.getElementById("file-access")?.checked,
    // openUrls removed — backend fetch only, no security risk
    // Confirmation gate — UX preference, not a security lock; survives locked mode
    requirePcConfirmation: !!document.getElementById("require-pc-confirmation")?.checked,
    // Desktop Automation — screen, mouse, keyboard, launch programs (NOT app control)
    desktopAutomation: daOn,
    shell: locked ? false : !!document.getElementById("shell-commands-enabled")?.checked, // INDEPENDENT — separate lock
    inputControl: daOn, // backend compat: mouse & keyboard
    screenCapture: daOn, // backend compat: see screen
    // Software Control — separate lock for controlling installed local apps
    softwareControlApps: scOn,
    // App control follows Desktop Automation — ONE permission, no third switch
    // (Boss directive 2026-12-13). The old rule required softwareControlApps too,
    // which left fresh installs (no appControl key in config) permanently dormant.
    // softwareControlApps is still persisted for back-compat but gates nothing.
    appControl: daOn,
    // Browser control: save tier + derive legacy boolean flag
    browserMode: locked ? "isolated" : _browserTier || "isolated",
    browserControl: !locked && !!document.getElementById("browser-control-user-toggle")?.checked,
    // Voice & camera — INDEPENDENT of Safe Mode (user controls directly)
    microphone: !!document.getElementById("microphone-access")?.checked,
    camera: !!document.getElementById("camera-access")?.checked,
    // speaker removed: TTS always user-initiated, no lock. Keep reading old config for back-compat.
    speaker: true,
    voiceLanguage: existingLang,
    // Safety settings
    minActionDelayMs: parseInt(document.getElementById("safety-speed-slider")?.value, 10) || 500,
    mouseFightDetection: document.getElementById("safety-fight-detection")?.checked !== false,
  };
}

// Single owner: human-readable labels of every enabled capability (locked mode = none).
function _activeToolLabels(security, locked) {
  const toolList = [];
  if (locked) return toolList;
  if (security.fileAccess) toolList.push("File Access");
  if (security.shell) toolList.push("Shell");
  if (security.desktopAutomation) toolList.push("Desktop Automation");
  if (security.browserControl) {
    toolList.push(security.browserMode === "isolated" ? "Browser (YOY)" : "Browser Control");
  }
  if (security.microphone) toolList.push("Voice Input");
  if (security.camera) toolList.push("Camera");
  return toolList;
}

async function saveSecurity(ev, opts) {
  const _silent = opts?.silent;
  const locked = document.getElementById("security-locked-mode").checked;
  // Consent gate — if AI Agent Mode is active, user must have ticked the responsibility checkbox
  if (!locked && !document.getElementById("agent-mode-consent")?.checked) {
    showToast("Please read and accept the responsibility statement before saving AI Agent Mode settings.", "warning");
    document.getElementById("agent-mode-consent")?.scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }
  // Preserve existing voiceLanguage — language picker moved to Account page
  const existingLang = (await window.YOY.loadSecurity().catch(() => ({}))).voiceLanguage || "en-US";
  const security = _securityConfigFromDOM(locked, existingLang);

  try {
    // W60 residual: IPC answers {success:false} by convention (config-store.js saveConfig NEVER
    // throws) - the old try/catch only covered thrown errors, so a failed disk write resolved,
    // the catch never fired, and the UI showed "✓ Security saved" over a lost write.
    assertIpcOk(await window.YOY.saveSecurity(security), "security settings");
  } catch (e) {
    // W60: silent failure here is the worst case in the app — the user
    // believes Safe Mode is ON while the config was never persisted.
    if (typeof showToast === "function") {
      showToast("❌ Security settings were NOT saved: " + e.message, "error");
    }
    return;
  }
  _invalidateTTSCache?.(); // bust AV + config cache so next TTS picks up new settings
  syncAVChatroomState(); // C2: update chatroom mic/speaker buttons immediately after security save
  try {
    await window.YOY.qaLogEvent?.(
      "settings_saved",
      {
        settingsGroup: "security",
        keysChanged: Object.keys(security || {}),
      },
      { process: "renderer" },
    );
  } catch (e) {
    console.warn("[SecTelemetry] settings_saved event failed: " + (e && e.message));
  }

  const toolList = _activeToolLabels(security, locked);
  const visibleSecurityMsg = locked
    ? "Safe Mode ON — PC access locked. YOY tools still available."
    : "Security saved. Active: " + (toolList.length > 0 ? toolList.join(", ") : "None enabled yet") + ".";
  if (_silent) {
    showToast("✓ Security saved", "info", 1500);
  } else {
    showToast(visibleSecurityMsg, "success");
    flashSaveButton(ev?.target);
  }
  setTimeout(() => {
    document.getElementById("message-input")?.focus();
  }, 150);
}

// --- Personality Helper Functions ---
const selectedAvatar = "🤖";
let selectedTheme = "default";
const skillTags = [];

// ── Window exports for HTML onclick access ──
window.applySafetySettings = applySafetySettings;
window.quickLockAll = quickLockAll;
window.resetAllApprovals = resetAllApprovals;
window.saveSecurity = saveSecurity;
window.autoSaveSecurity = autoSaveSecurity;
window.selectBrowserTier = selectBrowserTier;

// ── Auto-export to window (for cross-file scope sharing) ──
window.handleFileUpload = handleFileUpload;
window.loadSecuritySettings = loadSecuritySettings;
window.onAgentModeConsentChange = onAgentModeConsentChange;
window.onBrowserControlToggle = onBrowserControlToggle;
window.onSafetySpeedChange = onSafetySpeedChange;
window.onSafetyPresetClick = onSafetyPresetClick;
window.onSoftwareControlToggle = onSoftwareControlToggle;
window.toggleLockedMode = toggleLockedMode;
window.updateBrowserTierAvailability = updateBrowserTierAvailability;
window.updateSafetyStatusUI = updateSafetyStatusUI;

// ── Auto-save: attach delegated listeners to the Security tab ──
// Listens for any change event on toggles/selects inside the Security tab
// and triggers debounced autoSaveSecurity(). Consent gate is checked inside autoSaveSecurity.
(function attachSecurityAutoSave() {
  function findSecurityRoot() {
    return (
      document.getElementById("content-security") ||
      document.getElementById("tab-security") ||
      document.querySelector('[data-tab="security"]') ||
      document.querySelector("#security-section") ||
      document.querySelector(".security-settings")
    );
  }

  function attach() {
    const root = findSecurityRoot();
    if (!root) {
      setTimeout(attach, 1000);
      return;
    }
    root.addEventListener("change", () => {
      autoSaveSecurity();
    });
    console.log("[auto-save] Security tab listener attached");
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", attach);
  } else {
    attach();
  }
})();

// ══════════════════════════════════════════════════════════════════
// U6 CAPTCHA solver card (2026-11-29, Boss-approved 15:53) —
// Optional third-party CAPTCHA solving, OFF by default, key never in
// config.json (file-keyring on the main side), provider whitelist
// {2captcha, capsolver}. UI value wins; env stays the headless fallback.
// ══════════════════════════════════════════════════════════════════
(function initCaptchaSolverCard() {
  function _t(key, fallback) {
    try {
      if (typeof window !== "undefined" && typeof window.t === "function") {
        return window.t(key, fallback);
      }
    } catch (_e) {
      // [W1110] i18n helper down → English fallback — bounded trail, never throws
      console.warn("[CaptchaCard] i18n helper unavailable, using fallback for", key);
    }
    return fallback;
  }

  const els = {};
  function findEls() {
    els.toggle = document.getElementById("captcha-solver-toggle");
    els.provider = document.getElementById("captcha-solver-provider");
    els.key = document.getElementById("captcha-solver-key");
    els.keySave = document.getElementById("captcha-solver-key-save");
    els.keySaved = document.getElementById("captcha-solver-key-saved");
    els.status = document.getElementById("captcha-solver-status");
    els.statusLabel = document.getElementById("captcha-solver-status-label");
    return !!els.toggle;
  }

  function api() {
    return (window.YOY && window.YOY.saveCaptchaSettings && window.YOY) || null;
  }

  function renderStatus(st) {
    if (!els.status) return;
    const state = st && st.status ? st.status : "off";
    if (state === "ready") {
      els.status.textContent = _t("sec_captcha_status_ready", "Ready");
      els.status.style.background = "#dcfce7";
      els.status.style.color = "#15803d";
      if (els.statusLabel)
        els.statusLabel.textContent = _t("sec_captcha_status_ready_label", "Live — CAPTCHAs go to the provider");
    } else if (state === "needs-a-key") {
      els.status.textContent = _t("sec_captcha_status_needs_key", "Needs a key");
      els.status.style.background = "#fef3c7";
      els.status.style.color = "#92400e";
      if (els.statusLabel)
        els.statusLabel.textContent = _t("sec_captcha_status_needs_key_label", "Turned on, but no API key saved yet");
    } else {
      els.status.textContent = _t("sec_captcha_status_off", "Off");
      els.status.style.background = "#e5e7eb";
      els.status.style.color = "#4b5563";
      if (els.statusLabel) els.statusLabel.textContent = "";
    }
    const on = state === "ready";
    if (els.toggle) {
      els.toggle.setAttribute("aria-checked", on ? "true" : "false");
      els.toggle.style.background = on ? "#0284c7" : "#d1d5db";
      els.toggle.firstElementChild.style.left = on ? "20px" : "2px";
    }
    if (els.provider) els.provider.disabled = !on && !(st && st.status === "needs-a-key");
    if (els.key) els.key.disabled = !els.provider || els.provider.value === "none";
    if (els.keySave) els.keySave.disabled = els.key.disabled;
  }

  async function refresh() {
    const Y = api();
    if (!Y || !Y.loadCaptchaSettings) return null;
    try {
      const st = await Y.loadCaptchaSettings();
      if (st && st.success !== false) {
        renderStatus(st);
        if (els.provider && st.provider && st.provider !== "none") els.provider.value = st.provider;
        if (st.keyConfigured && els.keySaved) els.keySaved.style.display = "block";
        return st;
      }
    } catch (e) {
      console.warn("[CaptchaCard] load failed:", e && e.message);
    }
    return null;
  }

  async function saveSettings(enabled, provider) {
    const Y = api();
    if (!Y || !Y.saveCaptchaSettings) return null;
    try {
      const st = await Y.saveCaptchaSettings({ enabled: !!enabled, provider: provider || "none" });
      renderStatus(st);
      return st;
    } catch (e) {
      showToast &&
        showToast(_t("sec_captcha_save_failed", "CAPTCHA settings save failed") + ": " + (e && e.message), "error");
      return null;
    }
  }

  async function onToggleRequest(turnOn) {
    if (!turnOn) {
      await saveSettings(false, (els.provider && els.provider.value) || "none");
      return;
    }
    // Confirm before the switch takes effect
    const confirmed = await _yoyConfirm({
      icon: "🔐",
      title: _t("sec_captcha_confirm_title", "Turn on third-party CAPTCHA solving?"),
      body: _t("sec_captcha_confirm_body", "Captcha images and page URLs will be sent to the provider."),
      okText: _t("sec_captcha_confirm_ok", "Enable"),
      okColor: "#0284c7",
    });
    if (!confirmed) {
      renderStatus({ status: "off" }); // snap back — no partial state
      return;
    }
    const st = await saveSettings(true, (els.provider && els.provider.value) || "none");
    // A2: ON with no key → the main side keeps it OFF; we show "Needs a key"
    if (st && st.status === "needs-a-key") {
      showToast &&
        showToast(_t("sec_captcha_needs_key_toast", "Add an API key to finish enabling CAPTCHA solving"), "info");
      if (els.key) els.key.focus();
    }
  }

  function setToggleInteractive(on) {
    if (!els.toggle) return;
    els.toggle.setAttribute("aria-checked", on ? "true" : "false");
    els.toggle.style.background = on ? "#0284c7" : "#d1d5db";
    els.toggle.firstElementChild.style.left = on ? "20px" : "2px";
  }

  function wire() {
    if (!findEls()) {
      setTimeout(wire, 1500);
      return;
    }
    let optimistic = false;
    els.toggle.addEventListener("click", async () => {
      const wantOn = els.toggle.getAttribute("aria-checked") !== "true";
      // optimistic flip, confirm inside handler can cancel
      setToggleInteractive(wantOn);
      optimistic = wantOn;
      await onToggleRequest(wantOn);
      optimistic = false;
    });
    els.toggle.addEventListener("keydown", (e) => {
      if (e.key === " " || e.key === "Enter") {
        e.preventDefault();
        els.toggle.click();
      }
    });
    els.provider.addEventListener("change", async () => {
      if (els.key) els.key.disabled = els.provider.value === "none";
      if (els.keySave) els.keySave.disabled = els.key.disabled;
      const st = await refresh();
      if (!st) return;
      // persist the provider pick in BOTH states: live (ready) keeps it on,
      // waiting (needs-a-key) stores it so the next key-save can go live
      if (st.status === "ready") {
        await saveSettings(true, els.provider.value);
      } else if (st.status === "needs-a-key") {
        await saveSettings(true, els.provider.value); // main keeps enabled=false, stores provider
      }
    });
    els.keySave.addEventListener("click", async () => {
      const Y = api();
      if (!Y || !Y.saveCaptchaKey) return;
      const val = (els.key.value || "").trim();
      try {
        const st = await Y.saveCaptchaKey({ key: val });
        if (st && st.success !== false) {
          els.key.value = ""; // never echo the key back
          if (els.keySaved) els.keySaved.style.display = "block";
          renderStatus(st);
          showToast && showToast(_t("sec_captcha_key_saved", "Key saved"), "success");
          // a stored switch that was waiting for a key can go live now
          if (st.status === "ready") {
            if (els.provider) els.provider.disabled = false;
          }
        }
      } catch (e) {
        showToast && showToast(_t("sec_captcha_key_save_failed", "Key save failed") + ": " + (e && e.message), "error");
      }
    });
    refresh();
    console.log("[CaptchaCard] U6 card wired");
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", wire);
  } else {
    wire();
  }
})();
