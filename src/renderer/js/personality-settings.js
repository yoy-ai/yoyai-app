// Single owner for this file's swallowed best-effort failures (debt beat 2026-11-14T14:41):
// 2 zero-statement catch sinks (auto-save / saved-summary) -> ONE bounded trail (site + 200 chars).
const _swallowed = { count: 0, last: null };
const noteSwallowed = (site, e) => {
  _swallowed.count++;
  _swallowed.last = ("[W60] " + site + (e && e.message ? ": " + e.message : "")).slice(0, 200);
  console.debug(_swallowed.last);
};

// ── Auto-save: debounced personality save on every change ──
let _personalitySaveTimer = null;
function autoSavePersonality() {
  clearTimeout(_personalitySaveTimer);
  _personalitySaveTimer = setTimeout(async () => {
    try {
      await savePersonality(undefined, { silent: true });
    } catch (e) {
      noteSwallowed("autoSavePersonality", e);
    }
  }, 800);
}

function pickAvatar(emoji, btn) {
  selectedAvatar = emoji;
  document.getElementById("p-ai-avatar")?.setAttribute("value", emoji);
  document.querySelectorAll(".avatar-btn").forEach((b) => b.classList.remove("active"));
  const target = btn || event?.target;
  if (target) target.classList.add("active");
}

// Update a slider's live label
function updateResponseLangVisibility() {
  const mode = document.getElementById("p-response-lang-mode")?.value;
  const sel = document.getElementById("p-response-lang");
  if (sel) sel.style.display = mode === "specified" ? "" : "none";
  // Voice picker: auto mode → locked 🔄 Auto; specified → shows voices for chosen lang
  populateVoicePicker();
}

function setCommStyle(style) {
  const styles = { efficient: "style-efficient", balanced: "style-balanced", expressive: "style-expressive" };
  const descs = {
    efficient:
      "Structured, concise responses — ~40% fewer tokens per reply. Best for efficiency and faster performance.",
    balanced: "Natural conversational tone — balanced detail and warmth. Good default for most users.",
    expressive: "Rich, detailed responses with personality. Maximum expressiveness but uses more tokens.",
  };
  const sliderPresets = {
    efficient: { length: 2, formality: 3, emoji: 1 },
    balanced: { length: 3, formality: 2, emoji: 2 },
    expressive: { length: 4, formality: 2, emoji: 3 },
  };
  // Update button states
  Object.keys(styles).forEach((s) => {
    const btn = document.getElementById(styles[s]);
    if (!btn) return;
    if (s === style) {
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
  // Update description
  const descEl = document.getElementById("style-desc");
  if (descEl) descEl.textContent = descs[style] || descs.balanced;
  // Update hidden field
  const hidden = document.getElementById("p-comm-style");
  if (hidden) hidden.value = style;
  // Show efficiency badge
  const badge = document.getElementById("style-efficiency-badge");
  if (badge) badge.style.display = style === "efficient" ? "inline" : "none";
  // Apply slider presets — single set-and-dispatch owner (was 3 copies)
  const setSliderFromPreset = (id, val) => {
    if (val == null) return;
    const el = document.getElementById(id);
    if (el) {
      el.value = val;
      el.dispatchEvent(new Event("input"));
    }
  };
  const presets = sliderPresets[style];
  if (presets) {
    setSliderFromPreset("p-length", presets.length);
    setSliderFromPreset("p-formality", presets.formality);
    setSliderFromPreset("p-emoji", presets.emoji);
  }
  if (typeof refreshPersonalityPreview === "function") refreshPersonalityPreview();
  autoSavePersonality();
}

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
function applyPersonalityPreset(preset) {
  const presets = {
    executive: { mode: "blunt", formality: 5, length: 2, emoji: 0 },
    assistant: { mode: "normal", formality: 3, length: 3, emoji: 2 },
    creative: { mode: "creative", formality: 2, length: 4, emoji: 3 },
    analyst: { mode: "expert", formality: 4, length: 5, emoji: 0 },
    coach: { mode: "coach", formality: 2, length: 3, emoji: 3 },
    casual: { mode: "friendly", formality: 1, length: 2, emoji: 4 },
  };
  const p = presets[preset];
  if (!p) return;
  const set = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.value = val;
  };
  set("p-mode", p.mode);
  set("p-formality", p.formality);
  set("p-length", p.length);
  set("p-emoji", p.emoji);
  set("p-comm-style", p.commStyle || "efficient");
  initSliderLabels();
  if (typeof refreshPersonalityPreview === "function") refreshPersonalityPreview();
  autoSavePersonality();
  showToast("✅ " + preset.charAt(0).toUpperCase() + preset.slice(1) + " preset applied! Fine-tune below.", "success");
}

async function savePersonality(ev, opts) {
  const _silent = opts?.silent;
  // [ROW app:personality-voice-reset-on-boot] populateVoicePicker() EMPTIES
  // #voice-select (`sel.innerHTML = ""`) and only then awaits the native-voice
  // IPC, so on every settings load the live value is "" for that window. Reading
  // it back persisted "" over the user's chosen voice, and the next populate
  // resolved the empty prev to the FIRST native voice ("native::Sinji") — so
  // personality.voice flapped "" <-> "native::Sinji" with no user action.
  // An empty picker is NOT a choice: keep what is already on disk.
  let _voiceChoice = document.getElementById("voice-select")?.value || "";
  if (!_voiceChoice) {
    try {
      const _prevCfg = await window.YOY?.loadConfig?.();
      _voiceChoice = _prevCfg?.personality?.voice || "";
    } catch (_vErr) {
      _voiceChoice = ""; // best-effort: never block a save on the read-back
    }
  }
  const callMe = document.getElementById("p-call-me")?.value?.trim() || "";
  const personality = {
    // Identity — About You + Your AI (merged card, PR #79 / #91)
    userCallMe: callMe,
    name: callMe, // keep legacy compat
    userName: callMe,
    userTitle: callMe,
    userCity: document.getElementById("p-user-city")?.value?.trim() || "",
    userCountry: document.getElementById("p-user-country")?.value || "",
    aiName: document.getElementById("p-ai-name")?.value?.trim() || "YOY",
    langPrimary: document.getElementById("p-lang-primary")?.value || "en",
    cvEmotion: "neutral",
    langSecondary: document.getElementById("p-lang-secondary")?.value || "none",
    // Core tone (verified high-impact)
    mode: document.getElementById("p-mode")?.value || "normal",
    formality: parseInt(document.getElementById("p-formality")?.value, 10) || 3,
    length: parseInt(document.getElementById("p-length")?.value, 10) || 3,
    emoji: parseInt(document.getElementById("p-emoji")?.value, 10) || 2,
    // Feature 3: Response Format
    responseFormat: document.getElementById("p-response-format")?.value || "prose",
    // Feature 4: Topic Focus
    topicFocus: document.getElementById("p-topic-focus")?.value || "general",
    // Feature 2: Message Opener
    messageOpener: document.getElementById("p-message-opener")?.value?.trim() || "",
    // Rules (verified high-impact)
    alwaysDo: document.getElementById("p-always-do")?.value || "",
    neverDo: document.getElementById("p-never-do")?.value || "",
    customSystemPrompt: document.getElementById("p-custom-system-prompt")?.value || "",
    // Response Language — auto / always primary / specified
    responseLangMode: document.getElementById("p-response-lang-mode")?.value || "auto",
    responseLang: document.getElementById("p-response-lang")?.value || "en",
    // Voice (TTS) — never the transient empty picker value (see top of fn)
    voice: _voiceChoice,
    commStyle: document.getElementById("p-comm-style")?.value || "efficient",
  };
  let _saveRes = null;
  try {
    _saveRes = await window.YOY.savePersonality(personality);
  } catch (e) {
    // W60: without this the "Saved" toast was simply skipped and the user
    // had no way to know the personality was not persisted.
    if (typeof showToast === "function") {
      showToast("❌ Personality NOT saved: " + e.message, "error");
    }
    return;
  }
  // [2026-11-23 11:45 code review] The IPC RESOLVES with {success:false,error} when the config write fails (read-only
  // data dir, locked keyring, full disk) - it does not throw. Only the thrown case was handled, so a failed save still
  // showed "✓ Saved" / "✅ Personality saved!" and the user rewrote their AI name every session without ever being
  // told. Check the resolved result, not just the exception.
  if (_saveRes && _saveRes.success === false) {
    if (typeof showToast === "function") {
      showToast("❌ Personality NOT saved: " + (_saveRes.error || "unknown error"), "error");
    }
    return;
  }
  _invalidateTTSCache?.(); // bust config cache so next TTS picks up new voice/language
  if (_silent) {
    showToast("✓ Saved", "info", 1500);
  } else {
    showToast("✅ Personality saved!", "success");
  }
  flashSaveButton(ev?.target);
  restoreChatInputFocus();
  // Personality saved confirmation — show what was actually saved so the
  // user can verify their choices took effect (mode/lang/voice summary).
  try {
    const _modeLabel = (personality.mode || "normal").charAt(0).toUpperCase() + (personality.mode || "normal").slice(1);
    const _langMap = {
      en: "English",
      "zh-HK": "Cantonese",
      "zh-CN": "Mandarin",
      "zh-TW": "Taiwanese",
      ja: "Japanese",
      ko: "Korean",
      "en-GB": "English (UK)",
      es: "Spanish",
      fr: "French",
      de: "German",
      it: "Italian",
      pt: "Portuguese",
      vi: "Vietnamese",
      th: "Thai",
      id: "Indonesian",
      ms: "Malay",
      fil: "Filipino",
      ar: "Arabic",
      hi: "Hindi",
      he: "Hebrew",
      tr: "Turkish",
      nl: "Dutch",
      sv: "Swedish",
      da: "Danish",
      no: "Norwegian",
      fi: "Finnish",
      pl: "Polish",
      ru: "Russian",
      uk: "Ukrainian",
      cs: "Czech",
      ro: "Romanian",
      hu: "Hungarian",
      el: "Greek",
      bg: "Bulgarian",
      hr: "Croatian",
      sl: "Slovenian",
      lt: "Lithuanian",
      lv: "Latvian",
      et: "Estonian",
      ca: "Catalan",
      cy: "Welsh",
      is: "Icelandic",
      az: "Azerbaijani",
      uz: "Uzbek",
      sw: "Swahili",
      af: "Afrikaans",
      ta: "Tamil",
    };
    const _lang = _langMap[personality.langPrimary] || personality.langPrimary || "English";
    const _voice = personality.voice ? " · Voice: " + String(personality.voice).split("::").pop() : "";
    const _savedSummary = document.getElementById("personality-saved-summary");
    if (_savedSummary) {
      _savedSummary.textContent = "✓ Saved — Mode: " + _modeLabel + " · Language: " + _lang + _voice;
      _savedSummary.style.display = "block";
      clearTimeout(_savedSummary._hideTimer);
      _savedSummary._hideTimer = setTimeout(() => {
        _savedSummary.style.display = "none";
      }, 6000);
    }
  } catch (e) {
    noteSwallowed("savedSummary", e);
  } // non-critical UI confirmation
  // Personality saved confirmation — toast only (no chat message)
}

// ── Window exports for HTML onclick access ──
window.savePersonality = savePersonality;
window.autoSavePersonality = autoSavePersonality;
window.setCommStyle = setCommStyle;

// ── Auto-export to window (for cross-file scope sharing) ──
window.applyPersonalityPreset = applyPersonalityPreset;
window.initSliderLabels = initSliderLabels;
window.pickAvatar = pickAvatar;
window.updateResponseLangVisibility = updateResponseLangVisibility;
window.updateSliderLabel = updateSliderLabel;

// ── Auto-save: attach delegated listeners to the Personality tab ──
// Listens for any change/input event on inputs, selects, textareas, sliders
// and triggers debounced autoSavePersonality()
(function attachPersonalityAutoSave() {
  function findPersonalityRoot() {
    // The Personality tab container — try multiple selectors
    return (
      document.getElementById("content-personality") ||
      document.getElementById("tab-personality") ||
      document.querySelector('[data-tab="personality"]') ||
      document.querySelector("#personality-section") ||
      document.querySelector(".personality-settings")
    );
  }

  function onAnyChange() {
    // Refresh preview first, then auto-save
    if (typeof refreshPersonalityPreview === "function") refreshPersonalityPreview();
    autoSavePersonality();
  }

  function attach() {
    const root = findPersonalityRoot();
    if (!root) {
      // Personality tab (content-personality) not in DOM yet — retry in 1 second
      setTimeout(attach, 1000);
      return;
    }
    // Delegated listeners — catch all change and input events bubbling up
    root.addEventListener("change", onAnyChange);
    root.addEventListener("input", onAnyChange);
    console.log("[auto-save] Personality tab listeners attached");
  }

  // Attach on DOMContentLoaded or immediately if already loaded
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", attach);
  } else {
    attach();
  }
})();
