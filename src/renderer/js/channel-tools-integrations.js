// HTML escaper: owned by api-keys.js (earlier in index.html). The guarded
// copy that stood here could never run — window.__esc is already a function.
// Max simultaneously-active tool plugins — mirrors main-process
// plugin-slot-manager.js MAX_SLOTS (authoritative). Keep in sync.
const TOOL_MAX_SLOTS = 3;

async function toolPluginToggle(name, enable) {
  try {
    if (enable) {
      // Check slot limit
      const downloads = await window.YOY.pluginGetDownloads().catch(() => []);
      const activeCount = downloads.filter((d) => d.status === "installed").length;
      if (activeCount >= TOOL_MAX_SLOTS) {
        skillShowToast(`Max ${TOOL_MAX_SLOTS} tool plugins already active. Disable another first.`, "error");
        return;
      }
      const result = await window.YOY.pluginInstallFromDownload(name);
      if (result?.success) {
        skillShowToast("Tool enabled", "success");
      } else {
        skillShowToast(result?.error || "Failed to enable", "error");
      }
    } else {
      const result = await window.YOY.pluginDeactivateTool(name);
      if (result?.success) {
        skillShowToast("Tool disabled", "success");
      } else {
        skillShowToast(result?.error || "Failed to disable", "error");
      }
    }
    await toolPluginRenderList();
    await toolPluginUpdateStats();
  } catch (err) {
    skillShowToast("Error: " + err.message, "error");
  }
}

async function toolPluginRemove(name) {
  if (!confirm("Remove this tool plugin?")) return;
  try {
    await window.YOY.pluginRemoveTool(name);
    skillShowToast("Tool removed", "success");
    await toolPluginRenderList();
    await toolPluginUpdateStats();
  } catch (err) {
    skillShowToast("Error: " + err.message, "error");
  }
}

// ═══════════════════════════════════════════════════════
// END TOOL PLUGINS
// ═══════════════════════════════════════════════════════

function _findConnectedChannel(status) {
  // Find connected channel
  for (const [channel, info] of Object.entries(status)) {
    if (info.status === "connected") {
      return { name: channel, ...info };
    }
  }
  return null;
}

// Single owner of the four card-visibility toggles. The connected and
// "not connected" branches only ever differed on current-connection vs
// no-connection, so both live here as one ternary pair (was 2 duplicated blocks).
function _paintConnectionCards(connectedChannel) {
  const connEl = document.getElementById("current-connection");
  const noConnEl = document.getElementById("no-connection");
  const setupEl = document.getElementById("connection-setup");
  const testEl = document.getElementById("test-connection");

  if (connEl) connEl.style.display = connectedChannel ? "block" : "none";
  if (noConnEl) noConnEl.style.display = connectedChannel ? "none" : "block";
  if (setupEl) setupEl.style.display = "block";
  if (testEl) testEl.style.display = "none"; // Test is now in the connected card
}

function _paintConnectedCard(connectedChannel) {
  // Update display
  const chanName = connectedChannel.name.charAt(0).toUpperCase() + connectedChannel.name.slice(1);
  const icon = channelIcons[connectedChannel.name] || "📱";

  // Set icon
  const iconEl = document.getElementById("connected-icon");
  if (iconEl) iconEl.textContent = icon;

  const appNameEl = document.getElementById("connected-app-name");
  if (appNameEl) appNameEl.textContent = chanName;
  const accountNameEl = document.getElementById("connected-account-name");
  if (accountNameEl)
    accountNameEl.textContent = connectedChannel.connectionName || connectedChannel.message || "Default";

  const statusEl = document.getElementById("connected-account-id");
  if (statusEl) {
    if (connectedChannel.status === "connected") {
      statusEl.textContent = "● Connected";
      statusEl.style.color = "var(--success-dark)";
    } else if (connectedChannel.status === "error") {
      statusEl.textContent = "● Error: " + (connectedChannel.message || "Unknown");
      statusEl.style.color = "var(--danger-dark)";
    } else {
      statusEl.textContent = "● Disconnected";
      statusEl.style.color = "var(--warning-dark)";
    }
  }
}

function _paintChannelStatusError(e) {
  console.log("Load channel status error:", e);
  document.getElementById("current-connection")?.style &&
    (document.getElementById("current-connection").style.display = "none");
  const noConnEl = document.getElementById("no-connection");
  if (noConnEl) noConnEl.style.display = "block";
  document.getElementById("connection-setup")?.style &&
    (document.getElementById("connection-setup").style.display = "block");
}

async function loadChannelStatus() {
  try {
    const status = await window.YOY.getAllChannelStatuses();
    const connectedChannel = _findConnectedChannel(status);

    _currentConnectedChannel = connectedChannel ? connectedChannel.name : null;
    _paintConnectionCards(connectedChannel);
    if (connectedChannel) {
      _paintConnectedCard(connectedChannel);
    }
  } catch (e) {
    _paintChannelStatusError(e);
  }
}

// Disconnect current channel completely
async function disconnectCurrentChannel() {
  if (!_currentConnectedChannel) {
    showToast("No channel connected", "error");
    return;
  }
  const confirmed = await _yoyConfirm({
    icon: "🔌",
    title: `Disconnect ${_currentConnectedChannel.charAt(0).toUpperCase() + _currentConnectedChannel.slice(1)}?`,
    body: "Your AI will only be available on this desktop until you connect a new channel.",
    okText: "Disconnect",
    okColor: "#EF4444",
  });
  if (!confirmed) return;

  try {
    assertIpcOk(await window.YOY.deleteChannel(_currentConnectedChannel), "disconnect channel");
    showToast("✅ " + _currentConnectedChannel + " disconnected. Restart app to fully apply.", "success");
    _currentConnectedChannel = null;
    loadChannelStatus();
  } catch (e) {
    showToast("❌ Error disconnecting: " + e.message, "error");
  }
}

// Channel key -> card id prefix in index.html (#content-channels).
// "tg" is the only prefix that does not match its channel key; every other card
// is <channel>-card-body. Keep in sync with the cards on the Channels tab.
const CHANNEL_CARD_PREFIX = {
  telegram: "tg",
  whatsapp: "whatsapp",
  discord: "discord",
  slack: "slack",
  line: "line",
  messenger: "messenger",
  matrix: "matrix",
  zalo: "zalo",
  wecom: "wecom",
  dingtalk: "dingtalk",
  qq: "qq",
  lark: "lark",
  weixin: "weixin",
};

// SET-05: Edit on the connected card opens that channel's own settings card.
// The old editCurrentChannel() only knew telegram + the China set and told every
// other channel "requires YOY Pro to manage" — a dead end, even though all of
// those cards live on this same tab.
function editCurrentChannelCard() {
  const ch = typeof _currentConnectedChannel !== "undefined" ? _currentConnectedChannel : null;
  if (!ch) {
    showToast("No channel connected", "error");
    return;
  }
  const prefix = CHANNEL_CARD_PREFIX[ch] || ch;
  const body = document.getElementById(prefix + "-card-body");
  if (!body) {
    showToast("This channel has no settings card in this build.", "info");
    return;
  }
  toggleChannelCard(prefix + "-card-body", prefix + "-card-chevron");
  if (typeof body.scrollIntoView === "function") {
    body.scrollIntoView({ behavior: "smooth", block: "center" });
  }
}
window.editCurrentChannelCard = editCurrentChannelCard;

// API Keys
function refreshSkills() {}

function saveSkillSettings(ev) {
  const btn = ev?.target;
  saveEnhancements()
    .then(() => {
      showToast("Skill settings saved!", "success");
      flashSaveButton(btn);
      restoreChatInputFocus();
    })
    .catch((e) => {
      showToast("Save failed: " + (e?.message || e), "error");
    });
}

async function setupIntegration(service) {
  // window.prompt() is banned — route to the proper wizard
  openConnectWizard(service);
}

function addCustomIntegration() {
  showToast("Custom integration setup coming in next update!", "info");
}

// ── Skill Auto-Mode ───────────────────────────────────────────────────────
// Provider label map used by getAutoInfo + status badges
const SKILL_CAPABLE = {
  imagegen: ["openai", "google", "fal", "together", "stability", "replicate", "ideogram", "leonardo", "xai"],
  videogen: ["google", "minimax", "replicate", "xai"],
  musicgen: ["google", "fal", "elevenlabs", "replicate", "minimax"],
  tts: ["openai", "google", "xai", "together", "elevenlabs"],
  stt: ["openai", "google", "groq"],
  search: ["perplexity", "brave"],
  vision: ["openai", "google", "groq", "anthropic"],
};
const PROVIDER_LABEL = {
  openai: "OpenAI",
  openrouter: "OpenRouter",
  google: "Google Gemini",
  anthropic: "Claude",
  groq: "Groq",
  fal: "fal.ai",
  together: "Together AI",
  xai: "xAI Grok",
  elevenlabs: "ElevenLabs",
  minimax: "MiniMax",
  replicate: "Replicate",
  stability: "Stability AI",
  ideogram: "Ideogram",
  leonardo: "Leonardo",
  perplexity: "Perplexity Sonar",
  brave: "Brave Search",
};

function getAutoInfo(skill) {
  const capable = SKILL_CAPABLE[skill] || [];
  const best = (apiKeys || []).find((k) => k?.key && capable.includes(k?.provider));
  return best
    ? {
        found: true,
        label: PROVIDER_LABEL[best.provider] || best.provider,
        provider: best.provider,
      }
    : { found: false };
}

function updateSkillAutoInfo(skill) {
  const info = document.getElementById(`cap-${skill}-auto-info`);
  const statusEl = document.getElementById(`cap-${skill}-status`);
  if (!info) return;
  const { found, label } = getAutoInfo(skill);
  if (found) {
    info.style.cssText =
      "font-size:12px;margin-top:6px;padding:8px 10px;border-radius:6px;background:#F0FDF4;color:#166534;border:1px solid #BBF7D0;";
    info.innerHTML = `✅ Ready — will use <strong>${__esc(label)}</strong> automatically`;
    if (statusEl) statusEl.innerHTML = `<span style="color:var(--success);">✅ Auto (${__esc(label)})</span>`;
  } else {
    info.style.cssText =
      "font-size:12px;margin-top:6px;padding:8px 10px;border-radius:6px;background:#FEF3C7;color:#92400E;border:1px solid #FDE68A;";
    info.innerHTML = `⚠️ No capable key found — <a style="cursor:pointer;text-decoration:underline;color:#92400E;" onclick="showTab('api')" data-tab="api">add a key in API Keys →</a>`;
    if (statusEl) statusEl.innerHTML = '<span style="color:var(--warning-dark);">⚠️ Auto — no key yet</span>';
  }
}

function toggleSkillAuto(skill) {
  const auto = document.getElementById(`cap-${skill}-auto`)?.checked !== false;
  const manual = document.getElementById(`cap-${skill}-manual`);
  const infoDiv = document.getElementById(`cap-${skill}-auto-info`);
  if (manual) manual.style.display = auto ? "none" : "block";
  if (infoDiv) infoDiv.style.display = auto ? "block" : "none";
  if (auto) updateSkillAutoInfo(skill);
  saveEnhancement(skill, null); // persist the auto flag immediately
}

function initSkillAutoUI(skill, isAuto) {
  const checkbox = document.getElementById(`cap-${skill}-auto`);
  const manual = document.getElementById(`cap-${skill}-manual`);
  const infoDiv = document.getElementById(`cap-${skill}-auto-info`);
  if (checkbox) checkbox.checked = isAuto;
  if (manual) manual.style.display = isAuto ? "none" : "block";
  if (infoDiv) infoDiv.style.display = isAuto ? "block" : "none";
  if (isAuto) updateSkillAutoInfo(skill);
}

// [AME C732] saveEnhancement / toggleCapForm / loadEnhancementStatuses / setupEnhancement
// lifted byte-verbatim to js/channel-tools-integrations-enhancements.js (15046B, sha16 74641fe9b51e8f79).

function filterIntegrations(query) {
  const buttons = document.querySelectorAll(".int-card");
  const lowerQuery = query.toLowerCase();
  buttons.forEach((btn) => {
    const text = btn.textContent.toLowerCase();
    btn.style.display = text.includes(lowerQuery) ? "" : "none";
  });
}

function toggleCategory(id) {
  const content = document.getElementById("category-" + id);
  const toggle = document.getElementById("toggle-" + id);
  if (content) {
    if (content.style.display === "none") {
      content.style.display = "block";
      if (toggle) toggle.textContent = "▼";
    } else {
      content.style.display = "none";
      if (toggle) toggle.textContent = "▶";
    }
  }
}

// ACTUAL MODEL TRACKING - set on stream-done/provider-info events
let _lastActualProvider = null;
let _lastActualModel = null;

async function _resolvePreferredProvider() {
  try {
    const fullCfg = (await window.YOY.loadConfig?.()) || {};
    const routing =
      fullCfg.routing ||
      (function () {
        try {
          return JSON.parse(localStorage.getItem("YOY-routing") || "{}") || {};
        } catch (_) {
          return {};
        }
      })();
    const pl = routing.priorityList || [];
    const kArr = Array.isArray(fullCfg.apiKeys) ? fullCfg.apiKeys : typeof apiKeys !== "undefined" ? apiKeys : [];
    if (pl.length > 0) {
      // [2026-11-30 dispatch] Same shared resolver as the runtime: an entry means "the Nth key of the
      // NAMED provider". The inline parseInt() here read "deepseek:4" as apiKeys[4] and reported a
      // preferred provider that the transport would never use.
      const fromList = _primaryFromPriorityListFor(pl, kArr);
      if (fromList) return { provider: fromList.provider, model: fromList.model || null };
    }
    if (kArr.length > 0 && kArr[0].key) return { provider: kArr[0].provider, model: kArr[0].model || null };
  } catch (e) {
    console.warn("[renderer:channel-tools-integrations:762]", e);
  }
  return null;
}

async function _isUsingFallback() {
  if (!_lastActualProvider) return false;
  const pref = await _resolvePreferredProvider();
  if (!pref?.provider) return false;
  return String(pref.provider).toLowerCase() !== String(_lastActualProvider).toLowerCase();
}

// ── updateApiStatus single owners (instrumentation declaration: bodies are
// byte-verbatim relocations from updateApiStatus — debt/chti-cc33-20261119) ──

/**
 * First routable key from a priorityList — SINGLE OWNER, shared with the runtime
 * (src/shared/priority-list-resolver.js, loaded as a script tag before this file).
 *
 * [2026-11-30 dispatch] An entry is "provider:N" = the Nth key of THAT provider. The old parse here
 * was digits-only, so the renderer could name one provider as "preferred" while the transport routed
 * another — the exact drift this delegate removes.
 */
function _primaryFromPriorityListFor(priorityList, keyList) {
  const PL = typeof globalThis !== "undefined" ? globalThis.YoyPriorityList : undefined;
  if (!PL || typeof PL.resolveEntry !== "function") {
    console.warn("[renderer] priority-list resolver missing (shared/priority-list-resolver.js) — routing order not read");
    return null;
  }
  const list = Array.isArray(keyList) ? keyList : [];
  for (const entry of priorityList) {
    const hit = PL.resolveEntry(entry, list);
    if (hit && hit.index >= 0 && list[hit.index] && list[hit.index].key) return list[hit.index];
  }
  return null;
}

function _primaryFromPriorityList(priorityList) {
  return _primaryFromPriorityListFor(priorityList, apiKeys);
}

function _primaryFromTask1Pref(taskPref) {
  // Fallback: legacy task1 preference
  const parts = taskPref.split(":");
  const idx = parseInt(parts[1], 10);
  if (!isNaN(idx) && apiKeys[idx]) return apiKeys[idx];
  return null;
}

async function _resolvePrimaryApiKey() {
  let primary = apiKeys[0];
  try {
    // UI-FIX: Read routing from live config (priorityList) not stale localStorage
    // priorityList format: ["provider:keyIndex", ...] — first entry = user's preferred model
    const fullCfg = (await window.YOY.loadConfig?.()) || {};
    const routing =
      fullCfg.routing ||
      (function () {
        try {
          return JSON.parse(localStorage.getItem("YOY-routing") || "{}") || {};
        } catch (_) {
          return {};
        }
      })();
    const priorityList = routing.priorityList || [];
    if (priorityList.length > 0) {
      const fromPriority = _primaryFromPriorityList(priorityList);
      if (fromPriority) primary = fromPriority;
    } else {
      const taskPref = routing.task1 || "auto";
      if (taskPref !== "auto") {
        const fromTask1 = _primaryFromTask1Pref(taskPref);
        if (fromTask1) primary = fromTask1;
      }
    }
  } catch (e) {
    console.warn("[renderer:channel-tools-integrations:808]", e);
  }
  return primary;
}

function _paintFallbackStatus(dot, text, modelEl, cloudLabel, actualLabel) {
  dot.className = "api-dot fallback";
  text.innerHTML = `<span style="cursor:pointer;color:#f59e0b;" onclick="openSettings('api');" title="Primary: ${_escapeHTML(cloudLabel)} - currently on fallback">${_escapeHTML(actualLabel)} <span style="font-size:9px;">(fallback)</span></span>`;
  if (modelEl) {
    modelEl.textContent = "";
    modelEl.style.display = "none";
  }
}

function _paintCloudStatus(dot, text, modelEl, cloudLabel) {
  dot.className = "api-dot connected";
  text.innerHTML = `<span style="cursor:pointer;" onclick="openSettings('api');">${_escapeHTML(cloudLabel)}</span>`;
  if (modelEl) {
    modelEl.textContent = ""; // hide — api-text already shows model name
    modelEl.style.display = "none";
  }
}

function _paintDisconnectedStatus(dot, text, modelEl) {
  dot.className = "api-dot disconnected";
  text.innerHTML = `<span style="cursor:pointer;" onclick="openSettings('api');">No API Key — Click to add</span>`;
  if (modelEl) {
    modelEl.textContent = "";
    modelEl.style.display = "none";
  }
}

async function updateApiStatus() {
  const dot = document.getElementById("api-dot");
  const text = document.getElementById("api-text");
  const modelEl = document.getElementById("model-name");

  if (apiKeys.length > 0) {
    // ── CLOUD MODE — has an API key ──────────────────────────
    const primary = await _resolvePrimaryApiKey();
    const cloudModel = primary.model || primary.provider || "Cloud AI";
    const cloudLabel = _formatModelLabel(cloudModel);

    // CHECK IF WE ARE ACTUALLY ON A FALLBACK
    const _fb = await _isUsingFallback();
    if (_fb && _lastActualModel) {
      _paintFallbackStatus(dot, text, modelEl, cloudLabel, _formatModelLabel(_lastActualModel));
      return;
    }

    _paintCloudStatus(dot, text, modelEl, cloudLabel);
  } else {
    // ── NO API KEY — prompt user to add one ──────────────
    _paintDisconnectedStatus(dot, text, modelEl);
  }
}
// [AME u302] _formatModelLabel() lifted byte-verbatim to
// js/channel-tools-integrations-model-label.js (seam-1).

// ── Window exports for HTML onclick access ──
window.disconnectCurrentChannel = disconnectCurrentChannel;
window.loadChannelStatus = loadChannelStatus;

// ── Auto-export to window (for cross-file scope sharing) ──
window._formatModelLabel = _formatModelLabel;
window.addCustomIntegration = addCustomIntegration;
window.filterIntegrations = filterIntegrations;
window.getAutoInfo = getAutoInfo;
window.initSkillAutoUI = initSkillAutoUI;
window.refreshSkills = refreshSkills;
window.saveSkillSettings = saveSkillSettings;
window.setupIntegration = setupIntegration;
window.toggleCategory = toggleCategory;
window.toggleSkillAuto = toggleSkillAuto;
window.toolPluginRemove = toolPluginRemove;
window.toolPluginToggle = toolPluginToggle;
window.updateApiStatus = updateApiStatus;
window.updateSkillAutoInfo = updateSkillAutoInfo;
