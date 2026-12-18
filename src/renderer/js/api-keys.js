function _akEsc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
if (typeof window.__esc !== "function")
  window.__esc = function (s) {
    return String(s == null ? "" : s).replace(
      /[&<>"']/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
    );
  };
// API Keys & Smart Route — extracted from index.html Phase 5f
// Function inventory lives in the code itself (knip is the source of truth).

// ── Registry IPC Loader (Wave 2) ──────────────────────────────────
// Load models from ai-model-registry.json via IPC as PRIMARY source.
// Falls through to DEFAULT_MODELS if registry not loaded.
async function _loadRegistryModels() {
  try {
    if (!window.YOY?.registry?.getAllVisible) return;
    const regModels = await window.YOY.registry.getAllVisible();
    if (!regModels || regModels.length === 0) return;
    // Group by provider into discoveredModelCache
    const byProvider = {};
    for (const m of regModels) {
      const prov = m.provider || (m.id || "").split("/")[0];
      if (!byProvider[prov]) byProvider[prov] = { models: [], buckets: {}, source: "registry" };
      byProvider[prov].models.push(m);
      // Route to buckets by category
      const cats = m.categories || ["chat"];
      // Safety: non-chat models go to their category bucket, never default to mainApi.
      // Double-gate (2026-09-12): chat category AND explicit uiPlacement.mainApiSelectable
      // flag must both allow main-chat — kills specialist/web-search leaks at source.
      const uiFlags = m.uiPlacement || {};
      const mainApiOk = cats.includes("chat") && m.chatSelectable !== false && uiFlags.mainApiSelectable !== false;
      const validSurfaces = ["imggen", "imagegen", "videogen", "musicgen", "tts", "stt", "vision"];
      const surf = mainApiOk ? "mainApi" : cats[0] && validSurfaces.includes(cats[0]) ? cats[0] : null;
      if (surf && !byProvider[prov].buckets[surf]) byProvider[prov].buckets[surf] = [];
      if (!surf) continue; // Skip non-chat models with no valid surface
      const ctx = m.contextWindow ? " (" + Math.round(m.contextWindow / 1024) + "K ctx)" : "";
      const cost = m.costTier || "";
      // Risk-flag badge for deprecated/retiring models (grey-out in dropdown)
      const rf = m.riskFlags || [];
      const riskBadge = rf.includes("deprecated") ? " ⛔ Retired" : rf.includes("retiring") ? " ⚠️ Retiring" : "";
      byProvider[prov].buckets[surf].push({
        id: m.id || m.providerModelId,
        label: (m.label || m.id) + ctx + (cost ? " · " + cost : "") + riskBadge,
        riskFlags: rf,
        // Dispatch 2026-11-29: carry the best-value rule's inputs (shared with
        // onboarding via pickBestValueModel) — tier, output price, context, role.
        costTier: m.costTier,
        costOut: m.costOut,
        contextWindow: m.contextWindow,
        chatRole: m.chatRole,
      });
    }
    for (const [prov, data] of Object.entries(byProvider)) {
      discoveredModelCache[prov] = data;
    }
    // Refresh dropdowns
    if (typeof refreshModelDropdowns === "function") refreshModelDropdowns();
  } catch (e) {
    console.log("[Registry IPC] Load skipped:", e.message);
  }
}
// Auto-load on DOM ready
if (document.readyState !== "loading") {
  _loadRegistryModels();
} else {
  document.addEventListener("DOMContentLoaded", () => _loadRegistryModels());
}

async function loadApiKeys() {
  try { apiKeys = await window.YOY.loadApiKeys(); }
  catch (e) { console.error("loadApiKeys failed:", e); return; }
  renderApiKeys();
  if (typeof efRefresh === "function") efRefresh(); // Enhanced Functions v2 (Capabilities tab)
}

// ── Trial Status ───────────────────────────────────────────────────────
// [2026-11-18 debt beat, queue row 5.0] loadTrialStatus CC54 -> thin orchestrator:
// 5 mechanisms -> 5 single owners (handles / teardown / meter / banner / badge);
// two hand-cloned precedence ladders -> declarative state tables. Behaviour byte-equivalent.
const _TRIAL_EL_IDS = {
  banner: "trial-banner",
  active: "trial-active",
  limit: "trial-limit",
  expiring: "trial-expiring",
  expired: "trial-expired",
  daysOk: "trial-days-left-ok",
  daysExp: "trial-days-left-exp",
  dailyUsed: "trial-daily-used",
  dailyBar: "trial-daily-bar",
  badge: "trial-model-badge",
};
let _trialWarned = false;

// single owner: trial DOM handles (all null-safe downstream)
const _trialEls = () => {
  const out = {};
  for (const [k, id] of Object.entries(_TRIAL_EL_IDS)) out[k] = document.getElementById(id);
  return out;
};

// single owner: no-token teardown (user has own keys) — hide banner + badge
const _hideTrialUi = (els) => {
  if (els.banner) els.banner.style.display = "none";
  if (els.badge) els.badge.style.display = "none";
};

// single owner: daily meter fill + traffic-light colour
const _renderTrialMeter = (t, els) => {
  if (typeof t.dailyCount !== "number") return;
  if (els.dailyUsed) els.dailyUsed.textContent = t.dailyCount;
  if (els.dailyBar) {
    const pct = t.dailyCount / (t.dailyLimit || 100);
    els.dailyBar.style.width = Math.min(100, pct * 100) + "%";
    els.dailyBar.style.background = pct >= 1 ? "#ef4444" : pct >= 0.8 ? "#f97316" : "#16a34a";
  }
};

// single owner: banner state ladder (expired > limit-hit > expiring > active)
const _TRIAL_BANNER_STATES = [
  { when: (t) => !t.active, show: "expired", days: "daysExp" },
  { when: (t) => t.dailyLimitHit, show: "limit" },
  { when: (t) => t.daysLeft <= 7, show: "expiring", days: "daysExp" },
  { show: "active", days: "daysOk" },
];
const _renderTrialBanner = (t, els) => {
  if (!els.banner) return;
  els.banner.style.display = "block";
  for (const el of [els.active, els.limit, els.expiring, els.expired]) {
    if (el) el.style.display = "none";
  }
  const st = _TRIAL_BANNER_STATES.find((s) => !s.when || s.when(t));
  if (els[st.show]) els[st.show].style.display = "block";
  if (st.days && els[st.days]) els[st.days].textContent = t.daysLeft;
};

// single owner: header badge ladder (same precedence as banner)
const _TRIAL_BADGE_STATES = [
  { when: (t) => !t.active, label: "⏰ Trial ended", bg: "#fee2e2", fg: "#b91c1c" },
  { when: (t) => t.dailyLimitHit, label: "⚡ Limit reached", bg: "#ffedd5", fg: "#c2410c" },
  { when: (t) => t.daysLeft <= 7, label: (t) => `⏳ ${t.daysLeft}d left`, bg: "#fef9c3", fg: "#a16207" },
  { label: (t) => `🎁 FREE · ${t.dailyLeft ?? "100"} msgs left`, bg: "#dcfce7", fg: "#15803d" },
];
const _renderTrialBadge = (t, els) => {
  if (!els.badge) return;
  const st = _TRIAL_BADGE_STATES.find((s) => !s.when || s.when(t));
  els.badge.style.display = "inline-block";
  els.badge.textContent = typeof st.label === "function" ? st.label(t) : st.label;
  els.badge.style.background = st.bg;
  els.badge.style.color = st.fg;
};

async function loadTrialStatus() {
  try {
    const t = await window.YOY.trial?.status?.();
    if (!t) return;
    const els = _trialEls();
    // No trial token at all (user has own keys) — hide everything
    if (!t.hasToken && !t.active) return _hideTrialUi(els);
    _renderTrialMeter(t, els);
    _renderTrialBanner(t, els);
    _renderTrialBadge(t, els);
  } catch (e) {
    // non-critical UI, but never fully silent — one bounded trail (#2911 convention)
    if (!_trialWarned) {
      _trialWarned = true;
      console.warn("[renderer:api-keys] trial status unavailable:", e?.message ? e.message : String(e).slice(0, 80));
    }
  }
}

// Scroll to the "Add API Key" card in the API tab
function scrollToAddKey() {
  showTab("api");
  setTimeout(() => {
    const el = document.getElementById("add-key-card") || document.getElementById("saved-keys-list");
    if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
  }, 250);
}


// H7 fix: refreshModelList() deleted — was orphaned (btn-refresh-models not in HTML)
// Live model auto-fetch is handled silently by updateModelDropdown() already.

// B5 fix: populate the Priority & Fallback display with saved API keys.
// Key order in apiKeys[] IS the priority order. Top key = #1 Primary.
function updateRoutingDropdowns() {
  const display = document.getElementById("routing-priority-display");
  if (!display) return;
  if (!apiKeys || apiKeys.length === 0 || !apiKeys.some((k) => k?.key)) {
    display.innerHTML =
      '<div style="padding: 16px; text-align: center; color: #9ca3af; font-size: 13px;">No API keys saved. Add keys in the API tab to get started.</div>';
    return;
  }
  const items = apiKeys
    .map((k, i) => {
      if (!k?.key) return "";
      const prov = k.provider || "key";
      const model = k.model || "default";
      let richLabel = model;
      const regCache = discoveredModelCache[prov];
      let match = null;
      if (regCache?.buckets?.mainApi) {
        match = regCache.buckets.mainApi.find((m) => m.id === model);
      }
      if (!match) {
        const lookup = DEFAULT_MODELS?.[prov] || [];
        match = lookup.find((m) => m.id === model);
      }
      if (match) {
        richLabel = match.label || model;
      }
      const priorityBadge =
        i === 0
          ? '<span style="background: #22c55e; color: white; font-size: 10px; padding: 2px 6px; border-radius: 4px; font-weight: 600;">PRIMARY</span>'
          : '<span style="background: #e5e7eb; color: #6b7280; font-size: 10px; padding: 2px 6px; border-radius: 4px;">#' +
            (i + 1) +
            "</span>";
      const dot =
        '<span style="width: 10px; height: 10px; border-radius: 50%; background: #d1d5db; display: inline-block;"></span>';
      return (
        '<div style="display: flex; align-items: center; gap: 10px; padding: 10px 12px; background: #f9fafb; border-radius: 8px; border: 1px solid #e5e7eb;">' +
        dot +
        '<span style="font-size: 13px; font-weight: 500; color: #374151; flex: 1;">' +
        _akEsc(prov) +
        " → " +
        _akEsc(richLabel) +
        "</span>" +
        priorityBadge +
        "</div>"
      );
    })
    .join("");
  display.innerHTML = items;
}

// [2026-11-19 debt beat, queue row 4.0] updateCurrentAIDisplay CC38 -> thin
// orchestrator: 5 mechanisms -> 5 single owners (no-key paint / routing cfg
// read / priorityList pick / task1 pick / active-key paint). Behaviour byte-equivalent.
// single owner: dot colour (null-safe)
const _setAiDot = (dot, colour) => {
  if (dot) dot.style.background = colour;
};

// single owner: no-keys empty state
const _paintNoKeyState = (label, dot) => {
  label.textContent = "No API Key — Add one in API Settings";
  _setAiDot(dot, "#0284c7");
};

// single owner: routing cfg read (loadConfig first, localStorage fallback)
const _readRoutingCfg = async () => {
  // w67: the bridge call can reject (preload not ready / handler gone). The localStorage fallback below is the
  // documented path for exactly that case, so a rejection must reach it instead of aborting the caller.
  let fullCfg = {};
  try {
    fullCfg = (await window.YOY.loadConfig?.()) || {};
  } catch (e) {
    console.warn("[api-keys] loadConfig failed, using cached routing:", e && e.message ? e.message : e);
  }
  if (fullCfg.routing) return fullCfg.routing;
  try {
    return JSON.parse(localStorage.getItem("YOY-routing") || "{}") || {};
  } catch (_) {
    return {};
  }
};

// single owner: first valid "provider:idx" entry of routing.priorityList
const _pickFromPriorityList = (priorityList, keys) => {
  for (const entry of priorityList) {
    const [, idxStr] = entry.split(":");
    const idx = parseInt(idxStr, 10);
    if (!isNaN(idx) && keys[idx]?.key) return keys[idx];
  }
  return null;
};

// single owner: task1 "provider:idx" (or plain provider) with name fallback
const _pickFromTask1 = (task1, keys) => {
  const parts = task1.split(":");
  const idx = parseInt(parts[1], 10);
  if (!isNaN(idx) && keys[idx]?.key) return keys[idx];
  return keys.find((k) => k.provider === parts[0]) || null;
};

// single owner: resolve active key via routing (priorityList > task1 > keys[0])
const _resolveActiveKey = async (keys) => {
  try {
    const routing = await _readRoutingCfg();
    const priorityList = routing.priorityList || [];
    const task1 = routing.task1 || localStorage.getItem("YOY-preferred-model") || "";
    if (priorityList.length > 0) return _pickFromPriorityList(priorityList, keys) || keys[0];
    if (task1 && task1 !== "auto" && task1 !== "local") return _pickFromTask1(task1, keys) || keys[0];
  } catch (e) {
    // expected — routing cfg/localStorage unreadable in hardened webviews; keys[0] fallback below is the documented behaviour
    console.warn("[renderer:api-keys] routing lookup failed:", e?.message ? e.message : String(e).slice(0, 80));
  }
  return keys[0];
};

// single owner: active key label + dot (model name; ⚡ for Smart Route)
const _paintActiveKey = (label, dot, active) => {
  // Show actual model name — no nickname suffix
  let modelLabel = _formatModelLabel(active.model || active.provider || "Cloud AI");
  // Smart Route keys have model=null — show provider + route indicator
  if (active.smartRoute) {
    modelLabel = _formatModelLabel(active.provider || "AI") + " ⚡";
  }
  label.textContent = modelLabel;
  _setAiDot(dot, "#10b981");
};

async function updateCurrentAIDisplay() {
  const label = document.getElementById("current-ai-label");
  const dot = document.getElementById("current-ai-dot");
  if (!label) return;
  try {
    const keys = apiKeys || [];
    if (keys.length === 0) {
      _paintNoKeyState(label, dot);
    } else {
      // Use routing priority to find active key — check priorityList then task1 (dropdown saves as task1)
      const active = await _resolveActiveKey(keys);
      _paintActiveKey(label, dot, active);
    }
  } catch (e) {
    label.textContent = "Not connected — add a key below";
    _setAiDot(dot, "#d1d5db");
  }
}
let renderApiKeys = () => {
  // let: wrapper reassigns below (noFunctionAssign fix)
  const list = document.getElementById("saved-keys-list");
  const badge = document.getElementById("api-key-slot-badge");
  const addBtn = document.querySelector("#add-key-card button.btn-success");
  const used = apiKeys.length;

  // Update slot badge — no limit
  if (badge) {
    badge.textContent = `${used} key${used !== 1 ? "s" : ""} saved`;
    badge.style.background = "#F3F4F6";
    badge.style.color = "var(--text-muted)";
  }
  if (addBtn) addBtn.disabled = false;

  if (used === 0) {
    list.innerHTML =
      '<div style="font-size:12px;color:var(--gray);padding:10px 12px;background:var(--bg);border-radius:8px;margin-bottom:4px;">No AI keys saved yet — add one below or use a recommended provider above.</div>';
  } else {
    // v2 design language — provider icon chip letters (Account-tab style)
    const providerChip = {
      openai: { cls: "ap-chip-openai", label: "●" },
      anthropic: { cls: "ap-chip-anthropic", label: "✳" },
      google: { cls: "ap-chip-google", label: "G" },
      groq: { cls: "ap-chip-groq", label: "⚡" },
      "x-ai": { cls: "ap-chip-xai", label: "𝕏" },
      xai: { cls: "ap-chip-xai", label: "𝕏" },
      minimax: { cls: "ap-chip-minimax", label: "M" },
      deepseek: { cls: "ap-chip-deepseek", label: "🐋" },
      openrouter: { cls: "ap-chip-openrouter", label: "🌐" },
      mistral: { cls: "ap-chip-mistral", label: "M" },
      qwen: { cls: "ap-chip-qwen", label: "Q" },
      moonshot: { cls: "ap-chip-moonshot", label: "🌙" },
      zhipu: { cls: "ap-chip-zhipu", label: "ZP" },
      stepfun: { cls: "ap-chip-generic", label: "S" },
      "stepfun-plan": { cls: "ap-chip-generic", label: "S" },
      yi: { cls: "ap-chip-generic", label: "Y" },
      together: { cls: "ap-chip-generic", label: "T" },
      cerebras: { cls: "ap-chip-generic", label: "C" },
      doubao: { cls: "ap-chip-generic", label: "DB" },
      ernie: { cls: "ap-chip-generic", label: "ERN" },
      hunyuan: { cls: "ap-chip-generic", label: "HY" },
      "qwen-coding": { cls: "ap-chip-qwen", label: "Q" },
      "qwen-coding-cn": { cls: "ap-chip-qwen", label: "Q" },
      cohere: { cls: "ap-chip-generic", label: "C" },
      perplexity: { cls: "ap-chip-generic", label: "P" },
      ollama: { cls: "ap-chip-local", label: "🦙" },
      lmstudio: { cls: "ap-chip-local", label: "🖥" },
      custom: { cls: "ap-chip-custom", label: "⚙" },
    };
    const priorityLabels = ["Primary", "Fallback", "Backup", "", ""];
    const priorityPillCls = ["ap-pill-teal", "ap-pill-blue", "ap-pill-warn", "ap-pill-neutral", "ap-pill-neutral"];
    list.innerHTML = apiKeys
      .map((key, i) => {
        const pillCls = priorityPillCls[Math.min(i, priorityPillCls.length - 1)];
        const roleLabel = priorityLabels[i] || "";
        const canUp = i > 0;
        const canDown = i < apiKeys.length - 1;
        const chip = providerChip[key.provider] || { cls: "ap-chip-generic", label: "🤖" };
        const isPrimary = i === 0;
        return `
          <div class="ap-key-card${isPrimary ? " ap-primary" : ""}">
            <div class="ap-reorder">
              <button onclick="${canUp ? `moveApiKey(${i},'up')` : ""}" ${canUp ? "" : "disabled"} title="Move up">▲</button>
              <button onclick="${canDown ? `moveApiKey(${i},'down')` : ""}" ${canDown ? "" : "disabled"} title="Move down">▼</button>
            </div>
            <div class="ap-icon-chip ${chip.cls}">${chip.label}</div>
            <div class="ap-key-info">
              <div class="ap-key-title-row">
                ${roleLabel ? `<span class="ap-pill ${pillCls}">${roleLabel}</span>` : ""}
                <span class="ap-key-title">${key.smartRoute ? key.provider.charAt(0).toUpperCase() + key.provider.slice(1) : _akEsc(_formatModelLabel(key.model || key.provider) || "AI Key")}</span>
                ${key.smartRoute ? `<span class="ap-pill ap-pill-blue">⚡ ${(key.routeProfile || "balanced").charAt(0).toUpperCase() + (key.routeProfile || "balanced").slice(1)}</span>` : ""}
                <span id="health-badge-${i}" class="ap-pill ap-pill-neutral" style="display:none;"></span>
              </div>
              <div class="ap-key-meta">${["ollama", "lmstudio", "jan", "llamacpp"].includes(key.provider) ? _akEsc(key.baseURL || "localhost") + " · Local · No API key" : key._locked ? "🔒 Locked (restart from desktop to unlock)" : _akEsc(key.key.substring(0, 10)) + "…"}${key.provider ? " · " + key.provider : ""}${key.smartRoute ? " · Auto-routing on" : ""}</div>
            </div>
            <div class="ap-key-actions">
              <button class="ap-ghost-btn ap-test" id="ap-test-${i}" onclick="testApiKey(${i})" title="Test this key now (real ping)">Test</button>
              <button class="ap-ghost-btn" onclick="editApiKey(${i})" title="Edit">✏️</button>
              <button class="ap-ghost-btn ap-danger" onclick="deleteApiKey(${i})" title="Remove">✕</button>
            </div>
          </div>
        `;
      })
      .join("");
  }
  updateCurrentAIDisplay();
  updateRoutingDropdowns();
};

let editingApiKeyIndex = -1;

// ── Window exports for HTML onclick access ──
window.addApiKey = addApiKey;
// (exports moved to api-keys-health.js - load-order fix)
window.fetchLocalModels = fetchLocalModels;
window.prefillProvider = prefillProvider;
if (typeof applyStarterPack === "undefined") window.applyStarterPack = prefillProvider; // AME-W7 alias (dead inline button)
window.probeCustomEndpoint = probeCustomEndpoint;
window.scrollToAddKey = scrollToAddKey;
window.loadTrialStatus = loadTrialStatus;

// ── v2: API key paste-detection → auto-select provider ──
const AP_PREFIX_MAP = [
  { re: /^sk-ant-/, provider: "anthropic", label: "Anthropic (Claude)" },
  { re: /^sk-proj-/, provider: "openai", label: "OpenAI (GPT)" },
  { re: /^AIza/, provider: "google", label: "Google (Gemini)" },
  { re: /^gsk_/, provider: "groq", label: "Groq" },
  { re: /^xai-/, provider: "x-ai", label: "xAI (Grok)" },
  { re: /^sk-cn-/, provider: "qwen-coding-cn", label: "Alibaba Coding Plan (CN)" },
  { re: /^sk-sp-/, provider: "qwen-coding", label: "Alibaba Coding Plan (Intl)" },
  // [2026-11-09] Boss report: GLM/DeepSeek keys hit the "provider unclear" cross
  // even though they are valid. These are the documented key shapes:
  //   DeepSeek  = sk- + 32 hex        Zhipu/BigModel = id.secret (32hex.16alnum)
  { re: /^sk-[a-f0-9]{32}$/i, provider: "deepseek", label: "DeepSeek" },
  { re: /^[a-f0-9]{32}\.[A-Za-z0-9]{16}$/, provider: "zhipu", label: "Zhipu GLM (BigModel)" },
];
function detectProviderFromKey(value) {
  const banner = document.getElementById("ap-detect-banner");
  const icon = document.getElementById("ap-detect-icon");
  const text = document.getElementById("ap-detect-text");
  if (!banner) return;
  const v = (value || "").trim();
  if (!v) {
    banner.classList.remove("ap-show", "ap-ambiguous");
    return;
  }
  const hit = AP_PREFIX_MAP.find((m) => m.re.test(v));
  const sel = document.getElementById("new-key-provider");
  if (hit) {
    banner.classList.add("ap-show");
    banner.classList.remove("ap-ambiguous");
    if (icon) icon.textContent = "✅";
    if (text) text.textContent = "Detected " + hit.label + " — provider auto-selected";
    // [FIX 2026-11-19, port of window #798] id.secret key shape is AMBIGUOUS:
    // z.ai, z.ai coding-plan and Zhipu BigModel all issue 32hex.16alnum keys
    // (same company, three endpoints). Old code force-switched the dropdown on
    // paste — hijacking explicit "Z.AI (Coding Plan)" choices to zhipu (dead
    // endpoint, "token invalid" spam). Now: auto-detect only PRE-SELECTS an EMPTY
    // dropdown; the ambiguous zhipu shape NEVER overrides — hint only.
    const isAmbiguousZhipuShape = hit.provider === "zhipu";
    const dropdownEmpty = !sel || !sel.value;
    if (sel && sel.value !== hit.provider && dropdownEmpty && !isAmbiguousZhipuShape) {
      sel.value = hit.provider;
      if (typeof updateModelDropdown === "function") updateModelDropdown();
      if (typeof updateProviderHint === "function") updateProviderHint();
    } else if (isAmbiguousZhipuShape && dropdownEmpty) {
      if (text)
        text.textContent =
          "Zhipu/z.ai key detected — confirm the provider: Z.AI (Coding Plan), Z.AI (Balance), or Zhipu BigModel (China)";
    }
  } else if (/^sk-[a-z0-9]{20,}/i.test(v) || v.length >= 40) {
    banner.classList.add("ap-show", "ap-ambiguous");
    if (icon) icon.textContent = "ℹ️";
    if (text) text.textContent = "Key looks valid — just confirm the provider in the list below, then save.";
  } else {
    banner.classList.remove("ap-show", "ap-ambiguous");
  }
}
window.detectProviderFromKey = detectProviderFromKey;

// ── v2: eye toggle — reveal/hide API key ──
function toggleKeyReveal(btn) {
  const input = document.getElementById("new-api-key");
  if (!input || !btn) return;
  const showing = input.type === "text";
  input.type = showing ? "password" : "text";
  btn.textContent = showing ? "👁" : "🙈";
}
window.toggleKeyReveal = toggleKeyReveal;

// ── Auto-export to window (for cross-file scope sharing) ──
window._skillModelsForSurface = _skillModelsForSurface;
window.deleteApiKey = deleteApiKey;
window.editApiKey = editApiKey;
window.findSavedApiKeyForProvider = findSavedApiKeyForProvider;
window.getDiscoveredBucket = getDiscoveredBucket;
window.getFallbackBucketMap = getFallbackBucketMap;
window.getSurfaceModels = getSurfaceModels;
window.loadApiKeys = loadApiKeys;
window.moveApiKey = moveApiKey;
window.normalizeSurfaceBucketMap = normalizeSurfaceBucketMap;
window.refreshModelDropdowns = refreshModelDropdowns;
window.renderApiKeys = renderApiKeys;
window.renderSurfaceModelOptions = renderSurfaceModelOptions;
window.resetSmartRouteForm = resetSmartRouteForm;
window.resolveRefreshApiKey = resolveRefreshApiKey;
if (typeof skillOrFallback !== "undefined") window.skillOrFallback = skillOrFallback; // AME-W7 guard
window.toggleManualModelInput = toggleManualModelInput;
window.toggleSmartRoute = toggleSmartRoute;
window.updateCurrentAIDisplay = updateCurrentAIDisplay;
window.updateModelDropdown = updateModelDropdown;
window.updateProviderHint = updateProviderHint;
window.updateRoutingDropdowns = updateRoutingDropdowns;
window.updateSmartRouteSelection = updateSmartRouteSelection;

// AME C582 (SET-11): removed updateProviderCardLinksForRegion(). It was unreachable three
// ways over: (1) no caller anywhere in src/, (2) it awaited window.YOY.registry.getAuthUrl,
// a method the preload `registry` namespace never exposed (only getAllVisible /
// getModelsByProvider), so every iteration threw and was swallowed by the local catch, and
// (3) it targeted a[data-provider-key] / button[data-provider-key] elements that no renderer
// file ever emits (provider key hints in api-keys-models.js are plain text). Dead code that
// advertises a phantom IPC channel is worse than no code — settings-bridge-parity.test.js
// now fails if a renderer calls a bridge method that does not exist.

window.addProviderKey = prefillProvider;
