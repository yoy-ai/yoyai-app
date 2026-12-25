// Update a slider's live label
function updateResponseLangVisibility() {
  const mode = document.getElementById("p-response-lang-mode")?.value;
  const sel = document.getElementById("p-response-lang");
  if (sel) sel.style.display = mode === "specified" ? "" : "none";
  // Voice picker: auto mode → locked 🔄 Auto; specified → shows voices for chosen lang
  populateVoicePicker();
}

// [AME C582] Visual-only Communication-Style sync. Reflects a stored style in
// the three buttons, the description and the "Saves Tokens" badge WITHOUT
// touching the tone sliders. Boot restore MUST use this instead of
// setCommStyle() — setCommStyle applies slider presets, which would silently
// overwrite the user's saved length/formality/emoji on every launch.
function syncCommStyleUI(style) {
  const styles = { efficient: "style-efficient", balanced: "style-balanced", expressive: "style-expressive" };
  const descKeys = {
    efficient: "per_structured_concise_responses_40_fewer_",
    balanced: "per_balanced_style_desc",
    expressive: "per_expressive_style_desc",
  };
  const descs = {
    efficient:
      "Structured, concise responses — ~40% fewer tokens per reply. Best for efficiency and faster performance.",
    balanced: "Natural conversational tone — balanced detail and warmth. Good default for most users.",
    expressive: "Rich, detailed responses with personality. Maximum expressiveness but uses more tokens.",
  };
  const wanted = styles[style] ? style : "efficient";
  // Update button states
  Object.keys(styles).forEach((s) => {
    const btn = document.getElementById(styles[s]);
    if (!btn) return;
    if (s === wanted) {
      btn.style.border = "1px solid var(--primary)";
      btn.style.background = "var(--primary)";
      btn.style.color = "#fff";
      btn.style.fontWeight = "600";
    } else {
      btn.style.border = "1px solid var(--border)";
      btn.style.background = "var(--card-bg, #1e2130)";
      btn.style.color = "var(--text)";
      btn.style.fontWeight = "400";
    }
  });
  // Update description (translated where a pack key exists)
  const descEl = document.getElementById("style-desc");
  if (descEl) {
    const tr = typeof window.t === "function" ? window.t : null;
    descEl.textContent = tr ? tr(descKeys[wanted], descs[wanted]) : descs[wanted];
  }
  // Update hidden field
  const hidden = document.getElementById("p-comm-style");
  if (hidden) hidden.value = wanted;
  // Show efficiency badge
  const badge = document.getElementById("style-efficiency-badge");
  if (badge) badge.style.display = wanted === "efficient" ? "inline" : "none";
  return wanted;
}

// [AME u004 2026-11-04] DUPLICATE setCommStyle REMOVED — it shadowed the
// real implementation in personality-settings.js (loaded earlier), and did
// NOT call autoSavePersonality(), so a Comm Style click changed the hidden
// field but never persisted. Boot restore uses syncCommStyleUI() directly.

function updateSliderLabel(sliderId, labelId, labels) {
  const val = parseInt(document.getElementById(sliderId)?.value || "0", 10);
  const min = parseInt(document.getElementById(sliderId)?.min || "0", 10);
  const idx = val - min;
  const label = labels[Math.min(idx, labels.length - 1)] || "";
  const el = document.getElementById(labelId);
  if (el) el.textContent = label;
}

// Initialise all slider labels (call on load)
function initSliderLabels() {
  updateSliderLabel("p-formality", "p-formality-label", ["Very Casual", "Casual", "Neutral", "Formal", "Very Formal"]);
  updateSliderLabel("p-length", "p-length-label", ["Ultra Short", "Brief", "Balanced", "Detailed", "Comprehensive"]);
  updateSliderLabel("p-emoji", "p-emoji-label", ["None", "Rare", "Occasional", "Moderate", "Frequent", "Expressive"]);
  const spd = document.getElementById("p-voice-speed")?.value;
  if (spd) {
    const el = document.getElementById("p-voice-speed-val");
    if (el) el.textContent = spd + "%";
  }
  const fs = document.getElementById("p-font-size")?.value;
  if (fs) {
    const el = document.getElementById("p-font-size-val");
    if (el) el.textContent = fs + "px";
  }
}

// Apply a personality preset (one-click setup)
async function loadPersonalitySettings() {
  try {
    const p = await window.YOY.loadPersonality();
    _lastLoadedPersonality = p;
    if (!p) return;

    // Safe setter — skips if element doesn't exist
    const set = (id, val) => {
      if (val === undefined || val === null) return;
      const el = document.getElementById(id);
      if (el) el.value = val;
    };

    // Identity — About You + Your AI (PR #91 merged card)
    set("p-call-me", p.userCallMe || p.userTitle || p.userName || p.name || "");
    set("p-user-city", p.userCity || p.userSuburb || "");
    set("p-user-country", p.userCountry || "");
    set("p-ai-name", p.aiName);
    // Legacy hidden fields (keep JS that reads these from breaking)
    set("p-user-name", p.userName || p.name);
    set("p-user-title", p.userTitle || p.userCallMe || "");

    // Core tone (p-mode written by selectMode below — single writer)
    set("p-formality", p.formality);
    set("p-length", p.length);
    set("p-emoji", p.emoji);
    // [AME C582] Restore the Communication-Style UI from the saved value —
    // visual-only (buttons/description/badge). Previously only the hidden
    // field was set, so after a restart the tab showed "Efficient" selected
    // (and no "Saves Tokens" badge) even when the stored style was Balanced
    // or Expressive, contradicting the saved config.
    syncCommStyleUI(p.commStyle || "efficient");

    // Language + response language mode
    set("p-lang-primary", p.langPrimary || "en");

    set("p-lang-secondary", p.langSecondary || "none");
    set("p-response-lang-mode", p.responseLangMode || "auto");
    set("p-response-lang", p.responseLang || "en");
    updateResponseLangVisibility();
    // Populate voice picker for this language (must happen before restoring voice value)
    populateVoicePicker(p.voice || "");

    // Rules (new IDs)
    set("p-always-do", p.alwaysDo);
    set("p-never-do", p.neverDo);
    set("p-custom-system-prompt", p.customSystemPrompt);
    set("p-message-opener", p.messageOpener);

    // [Wave 2] Strict Mode removed — skip

    // Feature 3: Response Format chips
    const savedFormat = p.responseFormat || "prose";
    set("p-response-format", savedFormat);
    document.querySelectorAll(".format-chip").forEach((b) => {
      const on = b.dataset.format === savedFormat;
      b.style.background = on ? "var(--primary)" : "var(--input-bg,#FFFFFF)";
      b.style.color = on ? "white" : "var(--text)";
      b.style.borderColor = on ? "var(--primary)" : "var(--border)";
      b.style.fontWeight = on ? "600" : "400";
    });

    // Feature 4: Topic Focus chips
    const savedTopic = p.topicFocus || "general";
    set("p-topic-focus", savedTopic);
    document.querySelectorAll(".topic-chip").forEach((b) => {
      const on = b.dataset.topic === savedTopic;
      b.style.background = on ? "var(--primary)" : "var(--input-bg,#FFFFFF)";
      b.style.color = on ? "white" : "var(--text)";
      b.style.borderColor = on ? "var(--primary)" : "var(--border)";
      b.style.fontWeight = on ? "600" : "400";
    });
    const desc = document.getElementById("p-topic-desc");
    if (desc && _topicDescriptions) desc.textContent = _topicDescriptions[savedTopic] || "";

    // [beat 1443 P1] one painter: selectMode() — old inline dup split-brained .active/aria/#p-mode vs disk
    if (window.selectMode) {
      const m = p.mode || "normal";
      window.selectMode(m, document.querySelector(`.mode-chip[data-mode="${m}"]`));
    }

    // Voice — already restored by populateVoicePicker(p.voice) above

    // Appearance (still apply if stored)
    if (p.theme) {
      selectedTheme = p.theme;
      if (typeof pickTheme === "function") pickTheme(p.theme, null);
    }
    if (p.fontSize) {
      const msgs = document.getElementById("messages");
      if (msgs) msgs.style.fontSize = p.fontSize + "px";
    }

    // Feature 5: Load profiles from localStorage
    initPersonalityProfiles();

    setTimeout(() => {
      initSliderLabels();
      if (typeof refreshPersonalityPreview === "function") refreshPersonalityPreview();
    }, 100);
  } catch (e) {
    console.log("Load personality error:", e.message);
  }
}

// [BUG FIX C2] saveSkills() removed — old skill toggle UI elements no longer exist.
// Capabilities tab uses the local capability registry + chat-driven skill setup. Stub kept to prevent crash if called.
async function saveSkills() {
  console.log("[Settings] saveSkills() called but UI elements removed — no-op");
  showToast("Skills are managed through the Capabilities tab", "info");
}
// Legacy stub — kept for IPC compatibility
async function saveRouting() {
  savePreferredModel();
}

function savePreferredModel() {
  // Priority & Fallback: key order IS the priority order.
  // Rebuild priorityList from current apiKeys array order (apiKeys[0] = 1st preference).
  // [2026-12-07 Grace] Canonical form from the single owner ("provider:ordinal", array-position based).
  // The inline `${provider}:${i}` wrote GLOBAL indices, which the resolver reads as provider ordinals
  // whenever a provider's keys do not start at index 0 — one key ended up named twice, one never routed.
  const _keyArr = typeof apiKeys !== "undefined" ? apiKeys : [];
  const _PL = globalThis.YoyPriorityList;
  const priorityList =
    _PL && typeof _PL.buildPriorityList === "function"
      ? _PL.buildPriorityList(_keyArr)
      : _keyArr.map((k, i) => (k?.key ? (k.provider || "unknown") + ":" + i : null)).filter(Boolean); // resolver not loaded yet: legacy form, healed on read

  // DEEP-082 FIX: a rejected/failed saveRouting IPC was swallowed by
  // `.catch(() => {})` while the success toast below fired UNCONDITIONALLY —
  // the user was told "priority order saved" even when nothing was written.
  let _routingSavePromise = null;
  if (window.YOY?.saveRouting) {
    _routingSavePromise = window.YOY.saveRouting({
      priorityList: priorityList,
      autoFailover: true,
      returnToPreferred: true,
    });
  }
  if (typeof updateApiStatus === "function") updateApiStatus();
  if (typeof updateCurrentAIDisplay === "function") updateCurrentAIDisplay();
  if (_routingSavePromise && typeof _routingSavePromise.then === "function") {
    _routingSavePromise
      .then((r) => {
        if (r && r.success === false) {
          if (typeof showToast === "function")
            showToast("⚠️ Priority order NOT saved: " + (r.error || "unknown error"), "error");
        } else if (typeof showToast === "function") {
          showToast("✅ Priority order saved!", "success");
        }
      })
      .catch((err) => {
        if (typeof showToast === "function")
          showToast("⚠️ Priority order NOT saved: " + ((err && err.message) || err), "error");
      });
  } else if (typeof showToast === "function") {
    showToast("✅ Priority order saved!", "success");
  }
}

// Channel Functions
async function loadAdvancedTab() {
  await loadAdvancedSettings();
  advLoadSysInfo();
  advRefreshOllamaStatus();
  // Highlight the active Think Depth / Context Profile / Research Depth button (Boss 2026-12-21)
  if (typeof window._syncAdvSettingsUI === "function") window._syncAdvSettingsUI();
}

// ── close DOMContentLoaded scope ──

// ── Window exports for HTML onclick access ──
window.saveRouting = saveRouting;
window.setCommStyle = setCommStyle;
window.loadAdvancedTab = loadAdvancedTab;

// ── Auto-export to window (for cross-file scope sharing) ──
window.initSliderLabels = initSliderLabels;
window.syncCommStyleUI = syncCommStyleUI;
window.loadPersonalitySettings = loadPersonalitySettings;
window.savePreferredModel = savePreferredModel;
window.saveSkills = saveSkills;
window.updateResponseLangVisibility = updateResponseLangVisibility;
window.updateSliderLabel = updateSliderLabel;
