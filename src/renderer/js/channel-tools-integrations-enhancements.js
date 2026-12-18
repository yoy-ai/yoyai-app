// [AME C732] Enhancement band lifted byte-verbatim from
// js/channel-tools-integrations.js L304-604 (saveEnhancement / toggleCapForm /
// loadEnhancementStatuses / setupEnhancement). Classic-script part: loads BEFORE
// the host via defer; t()/__esc() are i18n-apply globals (loaded earlier);
// PROVIDER_LABEL resolves via the host's global lexical binding at call time.

// Single owner for the auto-mode skill list (was duplicated 3x across this band)
const AUTO_MODE_SKILLS = ["imagegen", "videogen", "musicgen", "tts", "stt", "search", "vision"];

const _capEl = (id, field) => document.getElementById(`cap-${id}-${field}`);

// Single owner: provider/model/apiKey triple read shared by media + soft skills
function readProviderModelKey(id, providerDefault) {
  return {
    provider: _capEl(id, "provider")?.value || providerDefault,
    model: _capEl(id, "model")?.value || "",
    apiKey: _capEl(id, "key")?.value?.trim() || "",
  };
}

// Per-skill form field readers. Returns false when validation failed (toast shown).
function applyEnhancementFields(id, enhancement) {
  const MEDIA_DEFAULTS = { imagegen: "together", videogen: "runway", musicgen: "elevenlabs" };
  const SOFT_DEFAULTS = { tts: "webspeech", stt: "webspeech" };
  const providerDefault = MEDIA_DEFAULTS[id] || SOFT_DEFAULTS[id];
  if (providerDefault) {
    Object.assign(enhancement, readProviderModelKey(id, providerDefault));
    if (MEDIA_DEFAULTS[id] && !enhancement.auto && !enhancement.apiKey) {
      showToast('⚠️ Enter an API key or enable "Use my AI key automatically"', "error");
      return false;
    }
    return true;
  }
  if (id === "weather") {
    enhancement.provider = _capEl(id, "provider")?.value || "wttr";
    enhancement.apiKey = _capEl(id, "key")?.value?.trim() || "";
    const noKeyNeeded = enhancement.provider === "wttr" || enhancement.provider === "open-meteo";
    if (!enhancement.apiKey && !noKeyNeeded) {
      showToast("⚠️ Please enter a Weather API key for the selected provider.", "error");
      return false;
    }
    return true;
  }
  if (id === "search") {
    enhancement.provider = _capEl(id, "provider")?.value || "brave";
    enhancement.apiKey = _capEl(id, "key")?.value?.trim() || "";
    return true;
  }
  if (id === "vision") {
    enhancement.provider = _capEl(id, "provider")?.value || "auto";
    enhancement.apiKey = _capEl(id, "key")?.value?.trim() || "";
    if (enhancement.provider === "auto" && !enhancement.apiKey) enhancement.enabled = true;
    return true;
  }
  if (id === "email") {
    enhancement.email = document.getElementById("cap-email-address")?.value?.trim() || "";
    enhancement.password = document.getElementById("cap-email-password")?.value || "";
    enhancement.smtp = document.getElementById("cap-email-smtp")?.value?.trim() || "";
    if (!enhancement.email) {
      showToast("⚠️ Please enter your email address first.", "error");
      return false;
    }
    return true;
  }
  return true;
}

// Verify the save actually worked by reloading and comparing key fields
async function verifyEnhancementSave(id, enhancement) {
  // w67: a rejected verification READ must not be reported as a failed save — the save already happened. Warn and
  // let the caller continue; the badge reload that follows is the observable confirmation.
  let verify = null;
  try {
    verify = await window.YOY.loadSecurity();
  } catch (e) {
    console.warn("[enhancements] save verification read failed:", e && e.message ? e.message : e);
    return true;
  }
  const saved = verify?.enhancements?.[id];
  const keyFields = ["apiKey", "email", "password"];
  const anyKeyField = keyFields.some((k) => enhancement[k]);
  if (!anyKeyField) return true;
  const keyMatch = keyFields.some((k) => enhancement[k] && saved?.[k] === enhancement[k]);
  if (!keyMatch) {
    console.error("[saveEnhancement] Save verification FAILED for", id, { enhancement, saved });
    showToast("❌ Save verification failed — key may not have persisted. Try again.", "error");
    return false;
  }
  return true;
}

// Post-save UI refresh: toast, badge reload, manual-form close policy
async function finishEnhancementSave(id, btn) {
  showToast("✅ " + id + " saved!", "success");
  flashSaveButton(btn);
  await loadEnhancementStatuses();
  loadSkillsAutoChains(); // refreshes status badge + auto-info
  // Only close the manual form if we're in auto-mode (auto checkbox is checked)
  if (AUTO_MODE_SKILLS.includes(id)) {
    const auto = document.getElementById(`cap-${id}-auto`)?.checked !== false;
    if (!auto) {
      const m = document.getElementById(`cap-${id}-manual`);
      if (m) m.style.display = "none";
    }
  } else {
    toggleCapForm(id);
  }
  restoreChatInputFocus();
}

async function saveEnhancement(id, btnEl) {
  const btn = btnEl || null;
  try {
    const config = (await window.YOY.loadSecurity()) || {};
    if (!config.enhancements) config.enhancements = {};

    const enhancement = { enabled: true };

    // ── Read auto-mode flag for all skill sections ─────────────────────────
    if (AUTO_MODE_SKILLS.includes(id)) {
      const chk = document.getElementById(`cap-${id}-auto`);
      enhancement.auto = chk ? chk.checked !== false : true; // default true
    }

    if (!applyEnhancementFields(id, enhancement)) return;

    config.enhancements[id] = enhancement;
    await window.YOY.saveSecurity(config);

    if (!(await verifyEnhancementSave(id, enhancement))) return;
    await finishEnhancementSave(id, btn);
  } catch (e) {
    console.error("[saveEnhancement] Error saving", id, e);
    showToast("❌ Save failed: " + (e?.message || "Unknown error"), "error");
  }
}

// Pre-fill enhancement form when opened (so saved values reappear on reopen)
const _origToggleCapForm = window.toggleCapForm;
function toggleCapForm(id) {
  // Auto-mode skills use -manual suffix; legacy skills still use -form
  const formId = AUTO_MODE_SKILLS.includes(id) ? `cap-${id}-manual` : `cap-${id}-form`;
  const form = document.getElementById(formId);
  if (!form) return;
  const opening = form.style.display === "none";
  form.style.display = opening ? "block" : "none";
  // Pre-fill saved values when opening
  if (opening) {
    window.YOY?.loadSecurity?.()
      .then((config) => {
        const cfg = config?.enhancements?.[id];
        if (!cfg) return;
        const keyEl = document.getElementById("cap-" + id + "-key");
        const provEl = document.getElementById("cap-" + id + "-provider");
        const styleEl = document.getElementById("cap-" + id + "-style");
        if (keyEl && cfg.apiKey) keyEl.value = cfg.apiKey;
        if (provEl && cfg.provider) provEl.value = cfg.provider;
        if (styleEl && cfg.style) styleEl.value = cfg.style;
        // email special case
        const emailEl = document.getElementById("cap-email-address");
        const smtpEl = document.getElementById("cap-email-smtp");
        if (emailEl && cfg.email) emailEl.value = cfg.email;
        if (smtpEl && cfg.smtp) smtpEl.value = cfg.smtp;
      })
      .catch((e) => console.warn("[renderer:channel-tools-integrations-enhancements] enhancement prefill load failed:", e?.message ? e.message : String(e).slice(0, 200))); // non-fatal — form still opens; saved values pre-fill on next toggle
  }
}

async function loadEnhancementStatuses() {
  try {
    const config = (await window.YOY.loadSecurity()) || {};
    const enh = config.enhancements || {};

    // Update status badges
    const caps = [
      "imagegen",
      "videogen",
      "musicgen",
      "tts",
      "stt",
      "vision",
      "weather",
      "search",
      "email",
      "webbrowser",
    ];
    for (const id of caps) {
      const statusEl = document.getElementById("cap-" + id + "-status");
      if (!statusEl) continue;

      const cfg = enh[id];
      if (["imagegen", "videogen", "musicgen", "tts", "stt", "vision", "search"].includes(id)) {
        assembleAutoSkillStatus(statusEl, id, cfg, apiKeys);
      } else if (id === "webbrowser") {
        assembleWebbrowserStatus(config);
      } else if (id === "weather") {
        assembleWeatherStatus(statusEl, cfg);
      } else if (cfg?.enabled && (cfg?.apiKey || cfg?.email)) {
        assembleGenericConfiguredStatus(statusEl, id, cfg);
      } else {
        assembleNotConfiguredStatus(statusEl);
      }
    }
  } catch (e) {
    console.log("Enhancement status load error:", e);
  }
}

function setupEnhancement(id) {
  // Legacy function redirect to new toggle
  toggleCapForm(id);
}

// ── Window exports for HTML onclick access (moved with the band) ──
window.loadEnhancementStatuses = loadEnhancementStatuses;
window.saveEnhancement = saveEnhancement;
window.setupEnhancement = setupEnhancement;
window.toggleCapForm = toggleCapForm;
