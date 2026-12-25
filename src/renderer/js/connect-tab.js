// === Connect Tab — extracted from index.html Block 2 ===
// Self-contained IIFE — all functions scoped internally
// Window exports at end expose to Block 1

// [Fix 14Oct2026] escapeHtml — renderer innerHTML injection hardening (RENDER-02)
function _ctEscape(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// === Connect Tab Global State ===
const _scScanMap = {};
const _scConnectedCfg = {};
let _safetygateCallback = null;
let connectState = {}; // { appId: connectorInfo }
let connectMacApps = []; // non-biz apps found by scanner
let _macScanMap = {}; // { appId: { path, bundleId } } — from sc.scan()
let connectWizardApp = null;
let connectWizardProvider = null;
let connectWizardPrevHtml = ""; // v1.6.5 fix: store for "Try Again" button scope

async function scConnectCustomApp() {
  const input = document.getElementById("sc-custom-app-input");
  const result = document.getElementById("sc-custom-result");
  const appName = input?.value?.trim();
  if (!appName) return;

  result.style.display = "block";
  result.style.color = "var(--gray)";
  result.innerHTML = `🔍 Scanning for <strong>${_ctEscape(appName)}</strong>...`;

  try {
    const res = await window.YOY.invoke("sc.generateCustom", appName);

    if (!res.ok) {
      result.style.color = "var(--danger)";
      result.innerHTML = `❌ ${_ctEscape(res.error)}`;
      return;
    }

    result.style.color = "var(--success-dark)";
    result.innerHTML = `✅ <strong>${_ctEscape(res.appName)}</strong> connected via ${_ctEscape(res.interface)}${res.confidence === "low" ? " (basic integration)" : ""}.<br>
          <span style="font-size:11px;color:var(--gray);">Tools: ${_ctEscape(res.tools.join(", "))}</span>`;

    // Add to custom apps display
    const container = document.getElementById("sc-custom-apps");
    if (container) {
      container.innerHTML += `
            <div style="padding:12px;background:var(--white);border:1px solid var(--border);border-radius:10px;">
              <div style="font-weight:700;font-size:13px;margin-bottom:4px;">⚙️ ${_ctEscape(res.appName)} <span style="font-size:11px;color:var(--success-dark);font-weight:600;">🟢 Connected</span></div>
              <div style="font-size:11px;color:var(--gray);">${res.tools.length} tools · ${_ctEscape(res.interface)} · ${_ctEscape(res.confidence)} confidence</div>
              <div style="font-size:10px;color:var(--gray);margin-top:2px;">${_ctEscape(res.appPath)}</div>
            </div>`;
    }

    if (input) input.value = "";
  } catch (e) {
    /* surfaced to the user in-DOM below — intentional, not a silent swallow */
    result.style.color = "var(--danger)";
    result.innerHTML = `❌ Error: ${_ctEscape(e.message)}`;
  }
}

async function scScanComputer() {
  const btn = document.getElementById("sc-scan-btn");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "🔍 Scanning...";
  }
  try {
    const result = await window.YOY.invoke("sc.scan");
    window._scScanMap = result.found || {};
    // Also populate _macScanMap so Business & Professional shows install status
    _macScanMap = result.found || {};
    connectMacApps = Object.entries(result.found || {}).map(([id, info]) => ({ id, ...info }));
    const count = Object.keys(window._scScanMap).length;
    const summary = document.getElementById("sc-scan-summary");
    if (summary) summary.textContent = `${count} app${count !== 1 ? "s" : ""} found`;
    // Fix: don't hide CTA — collapse it to a slim rescan row so user can rescan
    const cta = document.getElementById("sc-scan-cta");
    if (cta) {
      cta.style.padding = "10px 16px";
      cta.style.textAlign = "left";
      cta.style.border = "1px solid #E9D5FF";
      cta.style.background = "#EBF5FF";
      cta.innerHTML = `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
            <span style="font-size:13px;color:var(--text-muted);">🔍 <strong>${count} app${count !== 1 ? "s" : ""}</strong> found on this Mac</span>
            <button class="btn btn-sm" onclick="scScanComputer()" id="sc-scan-btn" style="font-size:12px;padding:5px 14px;white-space:nowrap;">🔄 Rescan</button>
          </div>`;
    }
    renderScGroups();
    renderBizCategories(); // show installed badges in Business & Professional
  } catch (e) {
    showToast("Scan error: " + (e.message || "Unknown error"), "error");
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "🔍 Rescan";
    }
  }
}

async function scanPCApps() {
  // Deprecated — unified into scScanComputer (Local Software Control)
  return scScanComputer();
}

function filterBizApps(query) {
  const resultsEl = document.getElementById("biz-search-results");
  const catsEl = document.getElementById("connect-biz-categories");
  if (!query.trim()) {
    if (resultsEl) resultsEl.style.display = "none";
    if (catsEl) catsEl.style.display = "block";
    return;
  }
  const q = query.toLowerCase();
  const hits = [];
  BIZ_CATALOGUE.forEach((cat) => {
    cat.apps.forEach((app) => {
      if (
        app.name.toLowerCase().includes(q) ||
        app.desc.toLowerCase().includes(q) ||
        cat.name.toLowerCase().includes(q)
      ) {
        hits.push({ ...app, catName: cat.name });
      }
    });
  });
  if (catsEl) catsEl.style.display = "none";
  if (resultsEl) resultsEl.style.display = "block";
  if (!hits.length) {
    if (resultsEl)
      resultsEl.innerHTML =
        '<div style="font-size:13px;color:var(--gray);padding:8px 0;">No matching apps found.</div>';
  } else {
    if (resultsEl)
      resultsEl.innerHTML =
        `<div style="font-size:11px;color:var(--gray);margin-bottom:8px;">${hits.length} result${hits.length !== 1 ? "s" : ""}</div>` +
        hits.map((app) => renderBizAppRow(app)).join("");
  }
}

function cancelMilestone() {
  clearInterval(_milestoneInterval);
  if (window.YOY?.softwareControl?.milestoneCancel) window.YOY.softwareControl.milestoneCancel(_milestoneCtx?.id);
  closeMilestoneOverlay();
  if (_milestoneResolve) {
    _milestoneResolve("cancelled");
    _milestoneResolve = null;
  }
}

async function checkFirstRunOnboarding() {
  // Re-enabled 2026-09-06 for public launch: first-run users with NO
  // working API key get the 3-step wizard. Dismissal is respected.
  // Original disable (pre-launch) assumed users arrived signed-in with
  // keys pre-provisioned — not true for public downloads.
  try {
    if (localStorage.getItem("YOY-onboarding-dismissed") === "1") return;
    // [2026-11-22 Boss] Skip race: if the user just pressed "Skip for now", obwDismiss set the
    // flag AND hid the modal — but this async boot path may already be in flight from before
    // the click. Re-showing here is what made Skip read as broken ("dismissed, it came back").
    // A modal that is currently shown must never be re-shown by the boot hook.
    var _obwModal = document.getElementById("onboarding-modal");
    if (_obwModal && _obwModal.classList.contains("obw-show")) return;
    const keys = (await window.YOY.loadApiKeys()) || [];
    const hasWorkingKey = Array.isArray(keys) && keys.some((k) => k && k.key);
    if (hasWorkingKey) return; // already set up — don't nag

    // China region: put China-direct providers first in the grid
    try {
      if ((window.__YOY_BRAND__?.region || window.YOYBrand?.region) === "china") {
        const chinaFirst = ["zai", "qwen", "deepseek"];
        OB_PROVIDERS.sort((a, b) => {
          const ai = chinaFirst.indexOf(a.id);
          const bi = chinaFirst.indexOf(b.id);
          return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
        });
      }
    } catch (_) {
      /* optional cosmetic provider ordering — non-fatal; wizard renders fine either way, safe to ignore */
    }
    showOnboardingModal();
  } catch (e) {
    console.warn("[Onboarding] check failed:", e);
  }
}

function closeCapabilityDetailModal() {
  const modal = document.getElementById("capability-detail-modal");
  if (modal) modal.style.display = "none";
}

function closeConnectWizard() {
  const overlay = document.getElementById("connect-wizard-overlay");
  if (overlay) overlay.style.display = "none";
  connectWizardApp = null;
  connectWizardProvider = null;
}

function closeGoogleOAuthConfigModal() {
  const modal = document.getElementById("google-oauth-config-modal");
  if (modal) modal.style.display = "none";
  window.__pendingOAuthService = null;
}

function closeMicrosoftOAuthConfigModal() {
  const modal = document.getElementById("microsoft-oauth-config-modal");
  if (modal) modal.style.display = "none";
  window.__pendingOAuthService = null;
}

function closeMilestoneOverlay() {
  document.getElementById("milestone-overlay").style.display = "none";
  _milestoneResolve = null;
}

function closeSetupCredentialModal() {
  const modal = document.getElementById("setup-credential-modal");
  if (modal) modal.style.display = "none";
}

async function disconnectCapability(service, isOAuth) {
  // FIX #6: Show confirmation with account info before disconnecting
  const connInfo = connectState[service] || connectState.email || {}; /* also check email alias */
  const accountLabel = connInfo.email || connInfo.name || service;
  const providerName = connInfo.provider || service;
  const confirmed = confirm(
    "Disconnect " +
      providerName +
      (accountLabel !== service ? " (" + accountLabel + ")" : "") +
      "?\nYour data is safe — you can reconnect anytime.",
  );
  if (!confirmed) return;
  try {
    let result;
    if (isOAuth) {
      result = await window.YOY.oauth.disconnect(service);
    } else {
      result = await window.YOY.disconnectIntegration(service);
    }
    if (result?.success) {
      showToast(`✅ Disconnected successfully`, "success");
      await renderResolvedIntegrationRegistry();
    } else {
      showToast("Disconnect failed: " + (result?.error || "unknown error"), "error");
    }
  } catch (e) {
    showToast("Disconnect error: " + e.message, "error");
  }
}

function dismissOnboarding() {
  // [WIZARD-V3 2026-11-12] delegate to wizard dismiss when present
  if (typeof window.obwDismiss === "function") {
    window.obwDismiss();
    return;
  }
  const modal = document.getElementById("onboarding-modal");
  if (modal) modal.classList.remove("obw-show");
  localStorage.setItem("YOY-onboarding-dismissed", "1");
}

function editMilestone() {
  clearInterval(_milestoneInterval);
  closeMilestoneOverlay();
  if (_milestoneResolve) {
    _milestoneResolve("edit");
    _milestoneResolve = null;
  }
}

function executeMilestone() {
  clearInterval(_milestoneInterval);
  document.getElementById("milestone-confirm-btn").disabled = true;
  document.getElementById("milestone-confirm-btn").textContent = "⏳ Executing…";
  if (window.YOY?.softwareControl?.milestoneProceed) window.YOY.softwareControl.milestoneProceed(_milestoneCtx?.id);
  setTimeout(() => {
    document.getElementById("milestone-confirm-btn").textContent = "✅ Done";
    document.getElementById("milestone-trust-prompt").style.display = "block";
  }, 700);
  if (_milestoneResolve) _milestoneResolve("confirmed");
}

function getCapabilityProviderModels(capability, provider) {
  const registry = {
    imagegen: {
      openai: ["gpt-image-2"], // registry truth 2026-11-20: gpt-image-1 dead (w1110-a135)
      stability: ["stable-image-ultra", "stable-image-core"],
      midjourney: ["midjourney-default"],
      replicate: ["flux-dev", "flux-schnell"],
      fal: ["fal-flux-pro", "fal-imagen4-fast"],
      google: ["imagen-4.0-generate"],
      ideogram: ["ideogram-v2"],
      leonardo: ["leonardo-phoenix"],
      together: ["black-forest-labs/FLUX.1-schnell"],
    },
    videogen: {
      // Registry truth (2026-12-15): no selectable OpenAI video models (sora-2/pro hidden).
      openai: [],
      minimax: ["video-01", "hailuo-02"],
      runway: ["gen4_5", "gen4_turbo"],
      kling: ["kling-v2"],
      google: ["veo-3.1-generate-preview"],
      luma: ["dream-machine"],
      pika: ["pika-2.2"],
      replicate: ["video-model-default"],
      fal: ["fal-veo2", "fal-kling-video"],
    },
    tts: {
      webspeech: ["browser-default"],
      elevenlabs: ["eleven-multilingual-v2", "eleven-turbo-v2_5"],
      openai: ["gpt-4o-mini-tts", "tts-1-hd"],
      minimax: ["speech-02-hd"],
      azure: ["azure-neural-default"],
      google: ["google-neural2-default"],
    },
    stt: {
      webspeech: ["browser-default"],
      openai: ["whisper-1", "gpt-4o-mini-transcribe"],
      deepgram: ["nova-3"],
      assemblyai: ["universal-streaming"],
      azure: ["azure-speech-default"],
      google: ["chirp-2"],
    },
    vision: {
      auto: ["auto-detect"],
      openai: ["gpt-4.1-mini", "gpt-4o"],
      anthropic: ["claude-3-5-sonnet", "claude-3-7-sonnet"],
      google: ["gemini-2.0-flash", "gemini-1.5-pro"],
      qwen: ["qwen-vl-max"],
    },
  };
  return registry[capability]?.[provider] || ["default"];
}

function getCapabilityStatusTone(status) {
  if (status === "connected")
    return {
      bg: "var(--success-light)",
      color: "var(--success-dark)",
      label: "Connected",
    };
  if (status === "error") return { bg: "#FEE2E2", color: "var(--danger-dark)", label: "Error" };
  return {
    bg: "#E2E8F0",
    color: "var(--text-secondary)",
    label: status === "partial" ? "Partial" : "Not connected",
  };
}

function getGroupConnectionState(group) {
  const connectedItems = (group.items || []).filter((item) => item?.connectionState?.status === "connected");
  return {
    connected: connectedItems.length > 0,
    count: connectedItems.length,
    connectedItems,
  };
}

function getMaturityTone(maturity) {
  if (maturity === "ready")
    return {
      bg: "var(--primary-100)",
      color: "var(--primary)",
      label: "Ready",
    };
  if (maturity === "partial")
    return {
      bg: "var(--warning-light)",
      color: "var(--warning-dark)",
      label: "Partial",
    };
  return {
    bg: "var(--border)",
    color: "#4B5563",
    label: maturity || "R&D",
  };
}

async function initConnectTab() {
  try {
    const list = await window.YOY.listIntegrations().catch(() => []);
    connectState = {};
    (list || []).forEach((i) => {
      if (i.connected) {
        connectState[i.id] = i;
        // Map email-type connectors to canonical "email" key
        if (["gmail", "outlook", "imap", "email"].includes(i.id) && !connectState.email) {
          connectState.email = i;
        }
      }
    });
    // Fetch config ONCE — used for both email and calendar state recovery
    let cfg = {};
    try {
      cfg = (await window.YOY.getConfig()) || {};
    } catch (_) {
      /* best-effort optional config fetch — cfg stays {} and state recovery is skipped; safe to ignore */
    }
    // Email state recovery from config
    try {
      const hasOAuth = !!(cfg?.emailMemory?.oauthRefreshToken || cfg?.emailMemory?.oauthAccessToken);
      const hasConnector = !!cfg?.connectors?.email?.connected;
      if (hasOAuth || hasConnector) {
        const emailInfo = cfg.connectors?.email || {};
        connectState.email = connectState.email || { connected: true };
        connectState.email.connected = true;
        connectState.email.email = emailInfo.email || cfg.emailMemory?.oauthEmail || "";
        connectState.email.provider = emailInfo.provider || (hasOAuth ? "gmail-oauth" : "");
      }
    } catch (_) {
      /* best-effort optional email state recovery — connect tab still works without it; safe to ignore */
    }
    // Calendar state recovery from config (same cfg object — no scoping issue)
    try {
      const calProviders = ["google-calendar", "caldav", "outlook-calendar", "google-cal"];
      calProviders.forEach((pid) => {
        if (cfg?.connectors?.[pid]?.connected && !connectState[pid]) {
          connectState[pid] = { connected: true, provider: pid };
          if (!connectState.calendar) connectState.calendar = connectState[pid];
        }
      });
    } catch (_) {
      /* best-effort optional calendar state recovery — connect tab still works without it; safe to ignore */
    }
  } catch (e) {
    console.warn("[renderer:connect-tab:1379]", e);
  }
  updateConnectSummary();
  renderBizCategories();
  // Background install-detection scan
  try {
    const result = await window.YOY.softwareControl.scan().catch(() => ({ found: {} }));
    _macScanMap = result.found || {};
    renderBizCategories();
  } catch (e) {
    console.warn("[renderer:connect-tab:1389]", e);
  }
}

// Windows PC version — filter out system noise, keep useful productivity/creative apps
function isPCAppUseful(name) {
  if (!name) return false;
  const nl = name.toLowerCase();
  // Filter out Windows system components and common noise
  const systemNoise = [
    "windows",
    "microsoft edge",
    "microsoft store",
    "xbox",
    "cortana",
    "onedrive",
    "skydrive",
    "runtime",
    "visual c++",
    "visual studio redistributable",
    "net framework",
    ".net",
    "directx",
    "update",
    "driver",
    "installer",
    "uninstaller",
    "setup",
    "service",
    "host",
  ];
  if (systemNoise.some((n) => nl.includes(n))) return false;
  if (GAME_SIGNALS.some((g) => nl.includes(g))) return false;
  return true;
}

function maybeAutoScanLocalTools() {
  if (_localToolsScanDone) return;
  _localToolsScanDone = true;
  if (typeof window.YOY?.appCtrl?.scan === "function") scanLocalTools();
}

function refreshPersonalityPreview() {
  const mode = document.getElementById("p-mode")?.value || "normal";
  const callName =
    document.getElementById("p-call-me")?.value?.trim() ||
    document.getElementById("p-user-name")?.value?.trim() ||
    document.getElementById("p-user-title")?.value?.trim() ||
    "there";
  const aiName = document.getElementById("p-ai-name")?.value?.trim() || "YOY";
  const emojiLvl = parseInt(document.getElementById("p-emoji")?.value ?? "2", 10);
  const length = parseInt(document.getElementById("p-length")?.value ?? "3", 10);

  const esfx = emojiLvl >= 4 ? " 🎯✨💡🚀" : emojiLvl >= 3 ? " 💡✅" : emojiLvl >= 2 ? " 👍" : "";
  const short = length <= 2;
  const long = length >= 4;

  const PREVIEWS = {
    normal: short
      ? `Got it, ${callName}. Here's the short version.`
      : `Hey ${callName}! I looked into that. Here's a quick breakdown — let me know if you want more depth.${esfx}`,
    professional: `Good day, ${callName}. I have reviewed your request and prepared a structured summary. Please advise if you require further elaboration.`,
    friendly: `Hey ${callName}!${emojiLvl > 1 ? " 😊" : ""} Just checked that out for you — here's what I found! Really straightforward once you see it.${esfx}`,
    cheerful: `Amazing question, ${callName}!${emojiLvl > 0 ? " 🌟" : ""} I love this topic — here's the full scoop. This is actually really exciting!${esfx}`,
    blunt: `${callName}. Direct answer: done. No filler.`,
    witty: `Ah, ${callName} — great question. *checks the records* ...here's what I found. 😄`,
    mentor: `Great question, ${callName}. Let me walk you through this carefully — understanding the fundamentals will serve you well.`,
    creative: `Oh, this is interesting, ${callName}! Let me explore a few angles — there are unexpected connections here that might spark ideas.${esfx}`,
    coach: `${callName}, you've got this!${emojiLvl > 1 ? " 💪" : ""} Here's your action plan. Let's break it into steps you can tackle right now.${esfx}`,
    butler: `Very good, ${callName}. I have taken the liberty of preparing a thorough summary for your review. Shall I elaborate further?`,
    concise: `${callName}: direct answer. Done.`,
    expert: `${callName}, technical analysis: Key finding → [primary factor]. Recommendation → [action]. Full breakdown below.`,
  };

  const preview = PREVIEWS[mode] || PREVIEWS.normal;
  for (const id of ["personality-preview-bubble", "personality-preview-box"]) {
    const box = document.getElementById(id);
    if (box) {
      box.innerHTML = '<strong style="color:var(--primary);">' + aiName + ":</strong> " + preview;
    }
  }
}

function reopenOnboarding() {
  // Clear dismissal flag and show wizard
  localStorage.removeItem("YOY-onboarding-dismissed");
  const wizard = document.getElementById("onboarding-modal");
  if (wizard) {
    // Use existing showOnboardingModal if available, otherwise show directly
    if (typeof showOnboardingModal === "function") {
      showOnboardingModal();
    } else {
      wizard.style.display = "flex";
    }
  } else {
    // Fallback: reload to trigger auto-launch
    location.reload();
  }
}

function safetygateCancel() {
  document.getElementById("safetygate-modal").style.display = "none";
  _safetygateCallback = null;
}

function safetygateConfirm() {
  document.getElementById("safetygate-modal").style.display = "none";
  if (_safetygateCallback) _safetygateCallback();
  _safetygateCallback = null;
}

function safetygateShow({ icon, title, message, warning, confirmLabel, confirmStyle, onConfirm }) {
  document.getElementById("sg-icon").textContent = icon || "⚠️";
  document.getElementById("sg-title").textContent = title || "Confirm Action";
  document.getElementById("sg-message").textContent = message || "";
  const warnEl = document.getElementById("sg-warning");
  if (warning) {
    warnEl.style.display = "block";
    warnEl.textContent = warning;
  } else {
    warnEl.style.display = "none";
  }
  const btn = document.getElementById("sg-confirm-btn");
  btn.textContent = confirmLabel || "Confirm";
  btn.style.background = confirmStyle === "danger" ? "var(--danger)" : "#0284c7";
  btn.style.borderColor = confirmStyle === "danger" ? "var(--danger)" : "#0284c7";
  _safetygateCallback = onConfirm;
  const modal = document.getElementById("safetygate-modal");
  modal.style.display = "flex";
}

async function saveEnhancements() {
  // Flush all enhancement form states to config in one sequential pass.
  // IMPORTANT: Do NOT gate on key presence — imagegen (ComfyUI), weather (wttr),
  // tts/stt (webspeech) are all valid configured states with no API key.
  // Use sequential await to prevent concurrent read-modify-write races.
  for (const id of ["imagegen", "videogen", "musicgen", "tts", "stt", "weather", "search"]) {
    await saveEnhancement(id, null);
  }
}

async function scConnectApp(appId) {
  try {
    const btn = document.querySelector(`#sc-card-${appId} button`);
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Connecting...";
    }
    await window.YOY.invoke("sc.connect", appId);
    // Reload config and re-render
    const cfg = await window.YOY.invoke("sc.getConfig");
    window._scConnectedCfg = cfg.connected || {};
    renderScGroups();
    showNotification(`✅ ${appId} connected`);
  } catch (e) {
    showToast("Connection error: " + (e.message || "Unknown error"), "error");
  }
}

async function scDisconnectApp(appId) {
  if (
    !(await _yoyConfirm({
      icon: "🔌",
      title: `Disconnect ${appId}?`,
      body: "This integration will be disconnected. You can reconnect it anytime.",
      okText: "Disconnect",
      okColor: "#EF4444",
    }))
  )
    return;
  try {
    await window.YOY.invoke("sc.disconnect", appId);
    const cfg = await window.YOY.invoke("sc.getConfig");
    window._scConnectedCfg = cfg.connected || {};
    renderScGroups();
  } catch (e) {
    showToast("Disconnect error: " + (e.message || "Unknown error"), "error");
  }
}

function toggleBizCat(id) {
  const body = document.getElementById(`biz-cat-${id}`);
  const arrow = document.getElementById(`biz-cat-arrow-${id}`);
  if (!body) return;
  const open = body.style.display !== "none";
  body.style.display = open ? "none" : "block";
  if (arrow) arrow.style.transform = open ? "" : "rotate(90deg)";
}

async function trustMilestoneWorkflow() {
  if (!_milestoneCtx) return;
  const wf = {
    id: Date.now().toString(),
    description: _milestoneCtx.action,
    type: _milestoneCtx.type,
    createdAt: new Date().toISOString(),
  };
  try {
    await window.YOY.softwareControl.addTrustedWorkflow(wf);
  } catch (e) {
    console.warn("[renderer:connect-tab:4403]", e);
  }
  showToast("Workflow trusted — YOY will skip confirmation next time", "success");
  closeMilestoneOverlay();
}

function updateCapabilityModelDropdown(capability) {
  const providerEl = document.getElementById(`cap-${capability}-provider`);
  const modelEl = document.getElementById(`cap-${capability}-model`);
  if (!modelEl) return;
  const provider = providerEl?.value || "default";
  const models = getCapabilityProviderModels(capability, provider);
  const current = modelEl.value;
  modelEl.innerHTML = "";
  models.forEach((model) => {
    const opt = document.createElement("option");
    opt.value = model;
    opt.textContent = model;
    modelEl.appendChild(opt);
  });
  if (current && models.includes(current)) modelEl.value = current;
}

function updateConnectSummary() {
  const n = Object.keys(connectState).length;
  const el = document.getElementById("connect-summary");
  if (el) el.textContent = n === 0 ? "0 connected" : `${n} connected`;
  const hint = document.getElementById("connect-hint");
  if (hint)
    hint.textContent =
      n === 0
        ? "Connect Email or Calendar to get started."
        : `${n} service${n !== 1 ? "s" : ""} giving YOY deeper access.`;
  ["email", "calendar"].forEach((id) => {
    const s = document.getElementById(`ccard-${id}-status`);
    const b = document.getElementById(`ccard-${id}-btn`);
    const card = document.getElementById(`ccard-${id}`);
    const conn = connectState[id];
    if (s) {
      if (conn) {
        const email = conn.email || conn.credentials?.email || "";
        const provider = conn.provider === "gmail-oauth" ? "Gmail" : conn.provider || "account";
        s.textContent = email ? `${provider} — ${email}` : `Connected — ${provider}`;
      } else {
        s.textContent = "Not connected";
      }
      s.style.color = conn ? "var(--success)" : "var(--gray-light)";
    }
    if (card) card.classList.toggle("connected", !!conn);
    if (b) {
      b.textContent = conn ? "Manage" : "Set Up";
      b.className = conn ? "btn btn-sm" : "btn btn-primary btn-sm";
      if (id === "email" && conn) {
        b.setAttribute("onclick", "manageEmailConnection()");
      } else if (id === "email") {
        b.setAttribute("onclick", "openConnectWizard('email')");
      }
    }
  });
  // Show Email Memory panel if email is connected
  if (typeof showEmailMemoryPanel === "function") showEmailMemoryPanel();
  // Show Calendar Proactive panel if calendar is connected
  if (typeof showCalendarProactivePanel === "function") showCalendarProactivePanel();
}
