// [AME C733 / debt L101] Per-integration enhancement-status assembly, split
// byte-verbatim from loadEnhancementStatuses() in
// js/channel-tools-integrations-enhancements.js (old L174-210 / L212-262 /
// L264-286 / L288-293 / L295). Classic-script part: loads AFTER the host band
// via defer; host lexical globals (apiKeys, PROVIDER_LABEL, getAutoInfo,
// initSkillAutoUI, populateSkillModels) resolve at call time, same convention
// as the host file-top note. The caller only collects; each function returns
// nothing and mutates the DOM exactly as the inlined branch did.

function assembleAutoSkillStatus(statusEl, id, cfg, apiKeys) {
  // ── Unified auto-mode skill restore ───────────────────────────────
  const isAuto = cfg?.auto !== false; // default true (new installs)
  initSkillAutoUI(id, isAuto);

  if (!isAuto) {
    // Manual mode — restore form fields and show configured status
    const keyEl = document.getElementById(`cap-${id}-key`);
    const provEl = document.getElementById(`cap-${id}-provider`);
    const modEl = document.getElementById(`cap-${id}-model`);
    if (keyEl && cfg?.apiKey) keyEl.value = cfg.apiKey;
    if (provEl && cfg?.provider) {
      provEl.value = cfg.provider;
      populateSkillModels(id);
    }
    if (modEl && cfg?.model) modEl.value = cfg.model;
    // Status badge for manual mode
    const manualLabel = PROVIDER_LABEL[cfg?.provider] || cfg?.provider || "Manual";
    if (cfg?.apiKey) {
      statusEl.innerHTML = `<span style="color:var(--success);">✅ ${__esc(manualLabel)}</span>`;
    } else {
      statusEl.innerHTML = '<span style="color:var(--gray);">⚙️ Manual — no key set</span>';
    }
  }
  // Search has DDG built-in fallback — always show something
  if (id === "search" && isAuto) {
    const hasBrave = (apiKeys || []).find((k) => k?.key && k?.provider === "brave");
    const hasPlx = (apiKeys || []).find((k) => k?.key && k?.provider === "perplexity");
    if (hasPlx) statusEl.innerHTML = '<span style="color:var(--success);">✅ Perplexity Sonar (auto)</span>';
    else if (hasBrave) statusEl.innerHTML = '<span style="color:var(--success);">✅ Brave Search (auto)</span>';
    else statusEl.innerHTML = '<span style="color:var(--success);">✅ Built-in Search</span>';
  }
  // TTS + STT have built-in OS/Web Speech fallbacks
  if ((id === "tts" || id === "stt") && isAuto) {
    const { found, label } = getAutoInfo(id);
    if (!found)
      statusEl.innerHTML = `<span style="color:var(--success);">✅ ${id === "tts" ? "Web Speech (Built-in)" : "Browser Speech (Built-in)"}</span>`;
  }
}

function assembleWebbrowserStatus(config) {
  // Web browser automation — gated by Security → Browser Control
  // NOTE: loadSecurity() returns the security object directly (not nested)
  const statusEl2 = document.getElementById("cap-webbrowser-status");
  const chipEl = document.getElementById("cap-webbrowser-chip");
  if (!statusEl2) return;
  const locked = !!config.lockedMode;
  const bcOn = !locked && !!config.browserControl;
  // Remove any stale hint from a previous "disabled" render
  const oldHint = document.getElementById("cap-webbrowser-hint");
  if (oldHint) oldHint.remove();

  if (locked) {
    statusEl2.innerHTML = '<span style="color:var(--text-muted);">🔒 Safe Mode is ON</span>';
    if (chipEl) {
      chipEl.textContent = "Off — Safe Mode";
      chipEl.style.background = "#F3F4F6";
      chipEl.style.color = "var(--text-muted)";
      chipEl.style.borderColor = "var(--border)";
    }
    // Hint for safe mode
    const hintEl = document.createElement("div");
    hintEl.id = "cap-webbrowser-hint";
    hintEl.style.cssText =
      "font-size:11px;color:var(--text-secondary);margin-top:8px;padding:7px 10px;background:var(--background);border:1px solid var(--border);border-radius:7px;";
    hintEl.innerHTML =
      "💡 To enable: go to <strong>Settings → Security</strong>, turn off Safe Mode, then enable <strong>Browser Control</strong>.";
    statusEl2.closest(".skcard")?.appendChild(hintEl);
  } else if (bcOn) {
    statusEl2.innerHTML = '<span style="color:var(--success);">✅ Active</span>';
    if (chipEl) {
      chipEl.textContent = "Active";
      chipEl.style.background = "var(--success-light)";
      chipEl.style.color = "var(--success-dark)";
      chipEl.style.borderColor = "var(--success-border)";
    }
  } else {
    statusEl2.innerHTML = '<span style="color:var(--warning);">⚠️ Not enabled</span>';
    if (chipEl) {
      chipEl.textContent = "Not enabled";
      chipEl.style.background = "var(--warning-light)";
      chipEl.style.color = "var(--warning-dark)";
      chipEl.style.borderColor = "#FDE68A";
    }
    const hintEl = document.createElement("div");
    hintEl.id = "cap-webbrowser-hint";
    hintEl.style.cssText =
      "font-size:11px;color:var(--warning-dark);margin-top:8px;padding:7px 10px;background:var(--warning-light);border:1px solid #FDE68A;border-radius:7px;";
    hintEl.innerHTML =
      "💡 Safe Mode is off. Go to <strong>Settings → Security → Browser Control</strong> and enable it to activate.";
    statusEl2.closest(".skcard")?.appendChild(hintEl);
  }
}

function assembleWeatherStatus(statusEl, cfg) {
  // Weather: wttr.in & open-meteo are built-in — no API key needed
  const savedProvider = cfg?.provider || "wttr";
  const builtIn = !cfg?.provider || cfg.provider === "wttr" || cfg.provider === "open-meteo";
  if (builtIn) {
    const label = cfg?.provider === "open-meteo" ? "Open-Meteo (built-in)" : "wttr.in (built-in)";
    statusEl.innerHTML = '<span style="color:var(--success);">✅ Active — ' + label + "</span>";
  } else if (cfg?.apiKey) {
    const pLabel =
      cfg.provider === "openweather"
        ? "OpenWeatherMap"
        : cfg.provider === "weatherapi"
          ? "WeatherAPI"
          : cfg.provider;
    statusEl.innerHTML = '<span style="color:var(--success);">✅ ' + pLabel + "</span>";
  } else {
    // Paid provider selected but no key saved
    statusEl.innerHTML = '<span style="color:var(--warning);">⚠️ API key needed</span>';
  }
  // Pre-fill form fields
  const wKeyEl = document.getElementById("cap-weather-key");
  const wProvEl = document.getElementById("cap-weather-provider");
  if (wKeyEl && cfg?.apiKey) wKeyEl.value = cfg.apiKey;
  if (wProvEl && cfg?.provider) wProvEl.value = cfg.provider;
}

function assembleGenericConfiguredStatus(statusEl, id, cfg) {
  statusEl.innerHTML = '<span style="color:var(--success);">✅ Configured</span>';
  // Pre-fill form fields
  const keyEl = document.getElementById("cap-" + id + "-key");
  if (keyEl && cfg.apiKey) keyEl.value = cfg.apiKey;
  const provEl = document.getElementById("cap-" + id + "-provider");
  if (provEl && cfg.provider) provEl.value = cfg.provider;
}

function assembleNotConfiguredStatus(statusEl) {
  statusEl.innerHTML = "• Not configured";
}
