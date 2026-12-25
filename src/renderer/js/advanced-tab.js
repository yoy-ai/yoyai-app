// ── Toggle helpers ────────────────────────────────────────────────────────
function _advSetToggle(el, on) {
  if (!el) return;
  el.dataset.on = on ? "true" : "false";
  el.style.background = on ? "#008080" : "#ddd";
  const dot = el.querySelector("div");
  if (dot) dot.style.left = on ? "20px" : "2px";
}

function advToggleOllama(el) {
  const on = el.dataset.on !== "true";
  _advSetToggle(el, on);
  advSaveLocalSettings();
  if (on) advRefreshOllamaStatus();
}

function advToggleCustomEndpoint(el) {
  const on = el.dataset.on !== "true";
  _advSetToggle(el, on);
  advSaveLocalSettings();
}

function advToggleExperimental(key, el) {
  // Legacy redirect — proactive monitoring moved to its own tab
  if (key === "proactiveMonitoring") {
    showToast("Scheduled Tasks has moved to its own tab — opening now...");
    setTimeout(() => showTab("proactive"), 500);
    return;
  }
}

// ── Semantic Search & Privacy Mode ──────────────────────────────────────

// togglePrivacyEmbedding removed — semantic search UI removed (BGE-M3 is always local now)

// updateSemanticModeDisplay removed — semantic search UI removed (BGE-M3 is always local now)

// ── Degradation trail ─────────────────────────────────────────────────────
// [W1109] Every catch below used to swallow its cause, so the panel rendered a
// confident verdict it could not actually support: "Ollama not detected —
// install it here" came out identically whether Ollama was missing, still
// booting, or the fetch was blocked. Each code records once (cap 8) so the
// 5s status poll can never flood the console. err.message is never printed.
var _advTrailSeen = Object.create(null);
var _advTrailCount = 0;
// Returns a warn line the FIRST time a code degrades, then null forever after
// (cap 8 distinct codes). The caller prints it with a bare console.warn in its
// own catch body, so the trail is visible to a reader and to the silent-catch
// audit — which only credits handler calls made directly inside the catch.
function _advTrailOnce(code, err) {
  if (_advTrailSeen[code]) return null;
  if (_advTrailCount >= 8) return null;
  _advTrailSeen[code] = 1;
  _advTrailCount += 1;
  var tag = (err && (err.code || err.name)) || "unknown";
  return "[Advanced] " + code + " degraded (" + tag + ")";
}

// ── Ollama ────────────────────────────────────────────────────────────────
async function advRefreshOllamaStatus() {
  const badge = document.getElementById("adv-ollama-status-badge");
  const modelsEl = document.getElementById("adv-ollama-models");
  const modelSel = document.getElementById("adv-local-model");
  try {
    const res = await fetch("http://localhost:11434/api/tags", {
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) throw new Error("not ok");
    const data = await res.json();
    const models = (data.models || []).map((m) => m.name);
    if (badge) {
      badge.textContent = "● Running";
      badge.style.background = "#d1fae5";
      badge.style.color = "#065f46";
    }
    if (modelsEl)
      modelsEl.innerHTML = models.length
        ? models
            .map(
              (m) =>
                `<span style="display:inline-block;padding:2px 8px;margin:2px;border-radius:12px;background:#e6f7f7;color:#00695c;font-size:11px;">${m}</span>`,
            )
            .join("")
        : '<span style="color:var(--text-muted);">No models installed — download one below</span>';
    if (modelSel) {
      // [AME C582] this rebuilt the picker without keeping the current pick:
      // loadAdvancedTab() restores la.activeModel and THEN calls this refresh,
      // so simply opening Settings snapped the selection to whatever model
      // Ollama listed first — and the next save wrote that model into config,
      // silently changing which local model YOY actually runs. Also: an empty
      // model list used to blank the picker entirely (no options => the save
      // then wrote the hardcoded "qwen2.5:3b" default).
      const keepModel = modelSel.value;
      if (models.length) {
        modelSel.innerHTML = models.map((m) => `<option value="${m}">${m}</option>`).join("");
        if (keepModel && models.includes(keepModel)) modelSel.value = keepModel;
      }
    }
  } catch (e) {
    const _w = _advTrailOnce("ollama_status", e);
    if (_w) console.warn(_w);
    if (badge) {
      badge.textContent = "● Not running";
      badge.style.background = "#fee2e2";
      badge.style.color = "#dc2626";
    }
    if (modelsEl)
      modelsEl.innerHTML =
        '<span style="color:var(--text-muted);">Ollama not detected — <a href="https://ollama.ai" target="_blank" style="color:var(--brand-teal);">install it here</a></span>';
  }
}

async function advDownloadModel(modelName) {
  const prog = document.getElementById("adv-download-progress");
  if (prog) {
    prog.style.display = "block";
    prog.textContent = `⏳ Pulling ${modelName}...`;
  }
  try {
    // 2026-08-23: now AWAITS the command result before claiming success —
    // previously showed "✅ Download started" even when the pull failed.
    const r = window.YOY?.runCommand ? await window.YOY.runCommand(`ollama pull ${modelName}`) : null;
    if (r && r.success === false) {
      if (prog) prog.textContent = `❌ ${r.error || "Download failed"}`;
      return;
    }
    if (prog) prog.textContent = `✅ Download started for ${modelName}. Check terminal for progress.`;
    setTimeout(() => advRefreshOllamaStatus(), 5000);
  } catch (e) {
    const _w = _advTrailOnce("ollama_pull", e);
    if (_w) console.warn(_w);
    if (prog) prog.textContent = `❌ Could not start download: ${e.message}`;
  }
}

function advDownloadCustomModel() {
  const name = document.getElementById("adv-custom-model-input")?.value?.trim();
  if (!name) return;
  advDownloadModel(name);
}

// ── Custom endpoint ───────────────────────────────────────────────────────
// Standard local OpenAI-compatible server presets (2026-08-23: was referenced
// but never defined — clicking a preset threw ReferenceError and did nothing)
const ENDPOINT_PRESETS = {
  lmstudio: { url: "http://localhost:1234/v1", model: "local-model" },
  jan: { url: "http://localhost:1337/v1", model: "local-model" },
  llamacpp: { url: "http://localhost:8080/v1", model: "local-model" },
  vllm: { url: "http://localhost:8000/v1", model: "local-model" },
};
function advSetEndpointPreset(key) {
  const preset = ENDPOINT_PRESETS[key];
  if (!preset) return;
  const urlEl = document.getElementById("adv-endpoint-url");
  const modelEl = document.getElementById("adv-endpoint-model");
  if (urlEl) urlEl.value = preset.url;
  if (modelEl) modelEl.value = preset.model;
  advSaveLocalSettings();
}

async function advTestEndpoint() {
  const url = document.getElementById("adv-endpoint-url")?.value?.trim();
  const key = document.getElementById("adv-endpoint-key")?.value?.trim();
  const result = document.getElementById("adv-endpoint-result");
  if (!url) {
    if (result) result.textContent = "❌ Enter a URL first";
    return;
  }
  if (result) result.textContent = "⏳ Testing...";
  try {
    const headers = { "Content-Type": "application/json" };
    if (key) headers.Authorization = `Bearer ${key}`;
    const res = await fetch(`${url.replace(/\/$/, "")}/models`, {
      headers,
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) {
      if (result) {
        result.textContent = "✅ Connected";
        result.style.color = "#059669";
      }
    } else {
      if (result) {
        result.textContent = `⚠️ HTTP ${res.status}`;
        result.style.color = "#d97706";
      }
    }
  } catch (e) {
    const _w = _advTrailOnce("endpoint_probe", e);
    if (_w) console.warn(_w);
    if (result) {
      result.textContent = `❌ ${e.message.slice(0, 60)}`;
      result.style.color = "#dc2626";
    }
  }
}

// ── Save / Load ───────────────────────────────────────────────────────────
/**
 * [AME C582] The three custom-endpoint text inputs are wired to `oninput`.
 * Every keystroke therefore ran a full get-config + save-config round trip —
 * which in the main process means a config write, a secret re-seal, a
 * telemetry event, lifecycle/routine-agent re-sync and a provider-cache clear —
 * plus a "✓ Local AI settings saved" toast. Typing one 30-character URL = ~30
 * disk writes and 30 stacked toasts, and each write raced the API Keys tab.
 * Typing now coalesces into a single silent save.
 */
let _advLocalSaveTimer = null;
function advScheduleLocalSave() {
  if (_advLocalSaveTimer) clearTimeout(_advLocalSaveTimer);
  _advLocalSaveTimer = setTimeout(() => {
    _advLocalSaveTimer = null;
    advSaveLocalSettings({ silent: true });
  }, 600);
}

async function advSaveLocalSettings(opts) {
  const silent = opts && opts.silent === true;
  let cfg = {};
  try {
    cfg = (await window.YOY?.loadConfig?.()) || {};
  } catch (e) {
    // W66: a rejection here used to throw out of the function and silently
    // skip every line below (no toast / no render). Log + fall back to
    // defaults so the panel still renders and the cause is diagnosable.
    console.warn("[Advanced] loadConfig failed, using defaults:", e);
  }
  cfg.advanced = cfg.advanced || {};
  // [FIX 2026-11-19 Alex] Local-AI DOM state is only trustworthy once the
  // Advanced tab has RENDERED (loadAdvancedSettings initializes the toggles
  // from config and stamps data-rendered on the panel). advSaveLocalSettings
  // also fires from un-rendered contexts (600ms debounced oninput after a fast
  // tab switch, programmatic saves) — reading never-rendered DOM (shipped HTML
  // hardcodes data-on="false") silently DISABLED local AI and removed the
  // provider apiKeys entry (May-9284 incident 2026-11-19). Guard: before the
  // render stamp exists, keep the persisted values verbatim.
  const _panelRendered = document.getElementById("content-advanced")?.dataset?.rendered === "1";
  const _prevLocalAI = cfg.advanced.localAI || {};
  let ollamaEnabled, activeModel, customEnabled, customUrl, customModel, customKey;
  if (_panelRendered) {
    ollamaEnabled = document.getElementById("adv-ollama-toggle")?.dataset.on === "true";
    activeModel = document.getElementById("adv-local-model")?.value || "qwen2.5:3b";
    customEnabled = document.getElementById("adv-endpoint-toggle")?.dataset.on === "true";
    customUrl = document.getElementById("adv-endpoint-url")?.value?.trim() || "";
    customModel = document.getElementById("adv-endpoint-model")?.value?.trim() || "";
    customKey = document.getElementById("adv-endpoint-key")?.value?.trim() || "";
  } else {
    const _pe = _prevLocalAI.customEndpoint || {};
    ollamaEnabled = _prevLocalAI.ollamaEnabled === true;
    activeModel = _prevLocalAI.activeModel || "qwen2.5:3b";
    customEnabled = _pe.enabled === true;
    customUrl = _pe.url || "";
    customModel = _pe.model || "";
    customKey = _pe.key || "";
  }

  const roleSel = document.getElementById("adv-local-role");
  cfg.advanced.localAI = {
    ollamaEnabled,
    activeModel,
    role: roleSel?.value === "fallback" ? "fallback" : "primary",
    customEndpoint: {
      enabled: customEnabled,
      url: customUrl,
      model: customModel,
      key: customKey,
    },
  };

  // ═══ Ollama → API Key Bridge ═══
  // When user enables Ollama, auto-create/update an API key entry
  // so it appears in the API tab for easy switching.
  cfg.apiKeys = Array.isArray(cfg.apiKeys) ? cfg.apiKeys : [];

  if (ollamaEnabled) {
    const existingIdx = cfg.apiKeys.findIndex((k) => k.provider === "ollama");
    const ollamaEntry = {
      provider: "ollama",
      label: "Local Ollama (" + activeModel + ")",
      baseURL: "http://localhost:11434/v1",
      model: activeModel,
      key: "local",
      local: true,
    };
    if (existingIdx >= 0) {
      cfg.apiKeys[existingIdx] = ollamaEntry;
    } else {
      cfg.apiKeys.push(ollamaEntry);
    }
  } else {
    // Remove Ollama entry when disabled
    cfg.apiKeys = cfg.apiKeys.filter((k) => k.provider !== "ollama");
  }

  // Custom endpoint → API key entry
  if (customEnabled && customUrl) {
    const epIdx = cfg.apiKeys.findIndex((k) => k.provider === "custom-endpoint");
    const epEntry = {
      provider: "custom-endpoint",
      label: "Custom Endpoint (" + (customModel || "default") + ")",
      endpoint: customUrl,
      model: customModel || "",
      key: customKey || "",
      active: false,
      local: false,
    };
    if (epIdx >= 0) {
      cfg.apiKeys[epIdx] = epEntry;
    } else {
      cfg.apiKeys.push(epEntry);
    }
  } else {
    cfg.apiKeys = cfg.apiKeys.filter((k) => k.provider !== "custom-endpoint");
  }

  try {
    await window.YOY?.saveConfig?.(cfg);
  } catch (e) {
    // W60: no catch meant a rejected write skipped the toast entirely.
    if (typeof showToast === "function") {
      showToast("❌ Local AI settings NOT saved: " + e.message, "error");
    }
    return;
  }
  // Errors always surface (above); success feedback is only for deliberate
  // actions — a debounced keystroke save must not spam the toast stack ([AME C582]).
  if (!silent) showToast("✓ Local AI settings saved");
}

// ── Response footer detail (2026-11-18 Boss) ────────────────────────────────────────────────
// "每個 YOY 回應下面都有一段…好多 noise…setting page 邊個位畀 user 去 set…應該係 advanced tab"
// Values map straight onto config.visibility, which the agent runner already reads.
async function advSaveResponseDetail() {
  let cfg = {};
  try {
    cfg = (await window.YOY?.loadConfig?.()) || {};
  } catch (e) {
    console.warn("[Advanced] loadConfig failed, refusing to overwrite:", e);
    return;
  }
  const el = document.getElementById("adv-response-detail");
  cfg.visibility = el?.value || "summary";
  try {
    await window.YOY?.saveConfig?.(cfg);
    if (typeof showToast === "function") showToast("✓ Response detail saved");
  } catch (e) {
    if (typeof showToast === "function") showToast("❌ Response detail NOT saved: " + e.message, "error");
  }
}

async function advSaveDevSettings() {
  let cfg = {};
  try {
    cfg = (await window.YOY?.loadConfig?.()) || {};
  } catch (e) {
    // W66: a rejection here used to throw out of the function and silently
    // skip every line below (no toast / no render). Log + fall back to
    // defaults so the panel still renders and the cause is diagnosable.
    console.warn("[Advanced] loadConfig failed, using defaults:", e);
  }
  cfg.advanced = cfg.advanced || {};
  cfg.advanced.dev = {
    logLevel: document.getElementById("adv-log-level")?.value || "normal",
  };
  try {
    await window.YOY?.saveConfig?.(cfg);
  } catch (e) {
    // W60: this path had NO confirmation at all on success, so a failure
    // was completely invisible to the user.
    if (typeof showToast === "function") {
      showToast("❌ Developer settings NOT saved: " + e.message, "error");
    }
    return;
  }
}

// Self-Access Mode — removed (code encrypted in production)
// Developer Mode — removed (code encrypted in production)

// ── Refresh Ollama Models ─────────────────────────────────────────────────
// 2026-08-23: Previous version called invoke("ollama-list-models") which had
// NO IPC handler and was NOT in the invoke whitelist — the button ALWAYS
// failed with a misleading "Make sure Ollama is running" message. Now uses
// the same direct localhost fetch as advRefreshOllamaStatus() (works live).
function advRefreshModels() {
  const modelDiv = document.getElementById("adv-ollama-models");
  if (modelDiv) modelDiv.innerHTML = "🔄 Scanning for models…";
  advRefreshOllamaStatus();
}

// ── 🧠 Context Fill Indicator (ACO-powered) ────────────────────────────────
// P1/P6: Now uses REAL token utilization from preflight (via stream-done IPC).
// Falls back to DOM char estimate if real data not yet received.
// ACO tiers: <65% = full (green), 65-75% = soft (yellow), 75-85% = hard (orange),
//            85-92% = core (red), 92%+ = floor (critical red + ACO active badge)
const CTX_BUDGET_CHARS = 200_000; // Kept for fallback estimate only
window._acoContextPct = null; // Set by stream-done handler when real data arrives

// Context fill — UI removed Apr 2026. YOY manages context automatically.
// Function kept as silent stub to prevent crashes from streaming code that calls it.
function updateContextFill() {}

// ── 30-second progress heartbeat ──────────────────────────────────────────
// Shows a gentle "still working" status if the AI hasn't responded in 30s.
var _progressTimer = null;
var _progressStartMs = 0;

function startProgressHeartbeat() {
  clearProgressHeartbeat();
  _progressStartMs = Date.now();
  // 1s tick = smooth timer (one tiny textContent update per second — no
  // perf impact). Row only appears after a 10s grace period so fast
  // replies never flash a "still working" status.
  _progressTimer = setInterval(() => {
    var elapsed = Math.round((Date.now() - _progressStartMs) / 1000);
    var bubble = document.getElementById("typing-bubble");
    if (!bubble) {
      clearProgressHeartbeat();
      return;
    }
    if (elapsed < 10) return; // grace period
    var existing = bubble.querySelector(".progress-heartbeat");
    var mins = Math.floor(elapsed / 60);
    var secs = elapsed % 60;
    var pad = secs < 10 ? "0" : "";
    var timeStr = mins > 0 ? mins + "m " + pad + secs + "s" : secs + "s";
    var _m = "";
    try {
      _m = (typeof window._getCurrentModelLabel === "function" && window._getCurrentModelLabel()) || "";
    } catch (e) {
      const _w = _advTrailOnce("model_label", e);
      if (_w) console.warn(_w);
    }
    var text = "⚙️ " + (_m ? _m + " " : "") + "still working… (" + timeStr + ")";
    if (existing) {
      existing.textContent = text;
    } else {
      var hb = document.createElement("div");
      hb.className = "progress-heartbeat";
      hb.style.cssText = "font-size:11px;color:var(--text-muted);margin-top:4px;";
      hb.textContent = text;
      bubble.appendChild(hb);
    }
  }, 1_000);
}

function clearProgressHeartbeat() {
  if (_progressTimer) {
    clearInterval(_progressTimer);
    _progressTimer = null;
  }
}

// Developer Mode — removed (code encrypted in production)

async function loadAdvancedSettings() {
  try {
    const cfg = (await window.YOY?.loadConfig?.()) || {};
    const adv = cfg.advanced || {};
    const la = adv.localAI || {};
    const exp = adv.experimental || {};
    const dev = adv.dev || {};
    const ce = la.customEndpoint || {};
    const mon = exp.monitoring || {};

    _advSetToggle(document.getElementById("adv-ollama-toggle"), la.ollamaEnabled);
    _advSetToggle(document.getElementById("adv-endpoint-toggle"), ce.enabled);
    // [FIX 2026-11-19 Alex] Panel-rendered marker: advSaveLocalSettings refuses
    // to trust toggle/select DOM before this point (shipped HTML hardcodes
    // data-on="false", so "un-rendered" is indistinguishable from "user turned
    // it off" via dataset alone). See the May-9284 silent-disable incident.
    document.getElementById("content-advanced")?.setAttribute("data-rendered", "1");
    // multiAgent toggle removed — always on
    const set = (id, val) => {
      if (val == null) return;
      const el = document.getElementById(id);
      if (el) el.value = val;
    };
    set("adv-endpoint-url", ce.url);
    set("adv-endpoint-model", ce.model);
    set("adv-endpoint-key", ce.key);
    set("adv-log-level", dev.logLevel);
    // [2026-11-18 Boss] Response footer detail, restored on every visit (an unrestored select shows the wrong
    // value and the user "changes" it to what it already is).
    set("adv-response-detail", cfg.visibility || "summary");
    // Restore saved active local model (2026-08-23: previously never
    // restored — the dropdown always showed the hardcoded default)
    if (la.activeModel) {
      const _lm = document.getElementById("adv-local-model");
      if (_lm) _lm.value = la.activeModel;
    }
    // [AME C582] role was written by advSaveLocalSettings() but never restored —
    // every visit to Settings showed "Primary" even for a user on "Fallback",
    // and (before the onchange was wired) the dropdown never triggered a save
    // at all, so the choice was dropped on both ends. providers.js reads
    // advanced.localAI.role to decide whether the local endpoint leads or
    // trails apiKeys, so a dropped role changes real routing.
    set("adv-local-role", la.role || "primary");

    // Self-Access Mode and Developer Mode — removed from production

    // Developer Mode — removed from production build

    // Scheduled Tasks moved to dedicated tab — no legacy loading needed
  } catch (e) {
    console.log("[Advanced] loadSettings error:", e.message);
  }
}

// ── System info ───────────────────────────────────────────────────────────
/**
 * [AME C582] Both version readouts pointed at globals that never existed:
 * the `appVersion` bridge method (it never existed — preload exposes
 * getVersion/getAppVersion) and `window.YOY_APP_VERSION` (set nowhere in the
 * renderer). System Info and the Health Check therefore always rendered "—",
 * and the only fallback was a /\d[\d.]+/ match against document.title, which
 * is the product name. One cached resolver, three call sites.
 */
let _advVersionCache = null;
async function advResolveAppVersion() {
  if (_advVersionCache) return _advVersionCache;
  let v = "";
  try {
    const r = await window.YOY?.getVersion?.();
    v = (r && (r.version || r.electronVersion)) || "";
  } catch (e) {
    console.warn("[Advanced] getVersion failed:", e && e.message);
  }
  if (!v) {
    try {
      const alt = await window.YOY?.getAppVersion?.();
      v = (alt && (alt.version || alt.appVersion)) || "";
    } catch (e) {
      // both bridge paths unavailable — fall through to the title fallback
      const _w = _advTrailOnce("app_version_alt", e);
      if (_w) console.warn(_w);
    }
  }
  if (!v) v = (typeof document !== "undefined" && (document.title.match(/\d[\d.]+/) || [""])[0]) || "";
  _advVersionCache = v || "—";
  return _advVersionCache;
}

async function advLoadSysInfo() {
  try {
    const version = await advResolveAppVersion();
    const set = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = val || "—";
    };
    set("adv-si-version", version);
    set("adv-si-platform", typeof process !== "undefined" ? `${process.platform} ${process.arch}` : navigator.platform);
    // Show the system info container if any data was written
    const container = document.getElementById("adv-sysinfo");
    if (container) container.style.display = "block";
  } catch (e) {
    console.warn("[renderer:advanced-tab:488]", e);
  }
}

function advOpenDataFolder() {
  try {
    window.YOY?.openDataPath?.();
  } catch (e) {
    console.warn("[Advanced] Open data folder failed:", e);
  }
}

// ── Diagnostics ───────────────────────────────────────────────────────────
async function advRunHealthCheck() {
  const el = document.getElementById("adv-diagnostics-result");
  if (el) el.textContent = "⏳ Running health check...";
  const lines = [];
  // Platform info
  const platform = navigator.platform || "Unknown";
  lines.push(`<div style="margin-bottom:8px;"><b>System Check</b> — ${platform}</div>`);
  // API keys (most important for users)
  let cfg = {};
  try {
    cfg = (await window.YOY?.loadConfig?.()) || {};
  } catch (e) {
    // W66: a rejection here used to throw out of the function and silently
    // skip every line below (no toast / no render). Log + fall back to
    // defaults so the panel still renders and the cause is diagnosable.
    console.warn("[Advanced] loadConfig failed, using defaults:", e);
  }
  const keys = cfg.apiKeys || [];
  const activeKeys = keys.filter((k) => k.active !== false);
  if (keys.length > 0) {
    lines.push(
      `✅ <b>AI Connection</b> — ${keys.length} API key${keys.length > 1 ? "s" : ""} configured (${activeKeys.length} active)`,
    );
  } else {
    lines.push(`⚠️ <b>AI Connection</b> — No API keys configured. Add one in the <b>API</b> tab to get started.`);
  }
  // Memory system
  try {
    const mem = await window.YOY?.getWorkspaceStats?.();
    if (mem) {
      const count = mem.memories || mem.totalMemories || 0;
      lines.push(`✅ <b>Memory</b> — ${count} memories stored`);
    }
  } catch (e) {
    const _w = _advTrailOnce("health_memory", e);
    if (_w) console.warn(_w);
    lines.push("ℹ️ <b>Memory</b> — Stats temporarily unavailable");
  }
  // Ollama (only show if user has enabled it — don't scare users who never installed it)
  const ollamaEnabled = document.getElementById("adv-ollama-toggle")?.dataset.on === "true";
  if (ollamaEnabled) {
    try {
      const r = await fetch("http://localhost:11434/api/tags", {
        signal: AbortSignal.timeout(3000),
      });
      lines.push(
        r.ok
          ? "✅ <b>Local AI (Ollama)</b> — Running"
          : "⚠️ <b>Local AI (Ollama)</b> — Installed but responding with error",
      );
    } catch (e) {
      const _w = _advTrailOnce("health_ollama", e);
      if (_w) console.warn(_w);
      // Say what is actually known: the probe failed. "Not installed" and
      // "app not running" are guesses, and telling an installed user to go
      // install is the kind of wrong advice that burns trust.
      lines.push(
        '⚠️ <b>Local AI (Ollama)</b> — Could not reach localhost:11434 (probe failed). If you have not installed it, <a href="https://ollama.ai" target="_blank" style="color:var(--brand-teal);">get it here</a>; otherwise start the Ollama app.',
      );
    }
  }
  // App version — [AME C582] read window.YOY_APP_VERSION, which is never set
  // anywhere in the renderer, so this line always printed "YOY —".
  const ver = await advResolveAppVersion();
  lines.push(`ℹ️ <b>Version</b> — YOY ${ver}`);
  if (el) el.innerHTML = lines.map((l) => `<div style="margin-bottom:5px;font-size:12px;">${l}</div>`).join("");
}

async function advTestAllKeys() {
  const el = document.getElementById("adv-diagnostics-result");
  if (el) el.textContent = "⏳ Testing API keys...";
  try {
    if (window.YOY?.apiHealthCheckAll) {
      const results = await window.YOY.apiHealthCheckAll();
      if (Array.isArray(results) && results.length && el) {
        el.innerHTML = results
          .map((r) => {
            const ok = r.status === "healthy" || r.status === "ok";
            return `<div style="margin-bottom:3px;">${ok ? "✅" : "❌"} ${r.keyId || "unknown"} (${r.status || "unknown"}${r.latencyMs ? ", " + r.latencyMs + "ms" : ""})</div>`;
          })
          .join("");
        return;
      }
    }
    // Fallback: sequential testAPI
    if (window.YOY?.testAPI && apiKeys.length > 0) {
      const results = {};
      for (const k of apiKeys) {
        if (!k?.key) continue;
        try {
          // Provider-aware probe. Was `k.model || "gpt-4o-mini"` for EVERY provider,
          // so a valid z.ai/Google/DeepSeek key with no model field was probed with
          // an OpenAI model id → 404 → false "key broken".
          let ok = false;
          if (k.model) {
            const r = await window.YOY.testAPI(k.key, k.model);
            ok = r?.success === true;
          } else if (window.YOY?.validateApiKey) {
            const v = await window.YOY.validateApiKey({ key: k.key, provider: k.provider });
            ok = v?.valid === true;
          }
          results[k.provider || "key"] = ok;
        } catch (e) {
          const _w = _advTrailOnce("key_test", e);
          if (_w) console.warn(_w);
          results[k.provider || "key"] = false;
        }
      }
      if (Object.keys(results).length > 0 && el) {
        el.innerHTML = Object.entries(results)
          .map(([k, v]) => `<div style="margin-bottom:3px;">${v ? "✅" : "❌"} ${k}</div>`)
          .join("");
        return;
      }
    }
    if (el) el.textContent = "ℹ️ No API keys configured to test";
  } catch (e) {
    const _w = _advTrailOnce("health_keys", e);
    if (_w) console.warn(_w);
    if (el) el.textContent = `❌ ${e.message}`;
  }
}

async function advShowTokenUsage() {
  const el = document.getElementById("adv-diagnostics-result");
  if (el) el.textContent = "⏳ Loading usage...";
  try {
    const usage = await window.YOY?.getLastUsage?.();
    if (usage && el) {
      el.innerHTML = `
              <div style="font-size:12px;line-height:1.8;">
                <div><b>Token Usage</b> (last response)</div>
                <div style="margin-top:6px;">Prompt: <b>${(usage.prompt || 0).toLocaleString()}</b> tokens</div>
                <div>Response: <b>${(usage.completion || 0).toLocaleString()}</b> tokens</div>
                <div>Total: <b>${((usage.prompt || 0) + (usage.completion || 0)).toLocaleString()}</b> tokens</div>
                ${usage.model ? `<div style="margin-top:4px;color:var(--text-muted);">Model: ${usage.model}</div>` : ""}
                <div style="margin-top:6px;color:var(--text-muted);font-size:11px;">Tokens are units of text that AI models process. Roughly 1 token = 4 characters or ¾ of a word.</div>
              </div>`;
    } else if (el) {
      el.innerHTML = `
              <div style="font-size:12px;line-height:1.6;color:var(--text-muted);">
                <b>Token Usage</b><br/>
                No usage data yet. Send a message to your AI, then check back here to see how many tokens were used.
                <br/><br/>
                <span style="font-size:11px;">Tokens are units of text that AI models process. Roughly 1 token = 4 characters or ¾ of a word.</span>
              </div>`;
    }
  } catch (e) {
    const _w = _advTrailOnce("token_usage", e);
    if (_w) console.warn(_w);
    if (el) el.textContent = `❌ ${e.message}`;
  }
}

async function advOpenLogFile() {
  // [2026-11-23 13:52] This used to discard the result, so a refusal from main was invisible. Say it out loud:
  // if the log cannot be opened, the user needs to know WHY (unwritable data folder), not a silent no-op.
  try {
    const res = await window.YOY?.openLogFile?.();
    if (res && res.success === false) {
      const msg = res.error || "Could not open the log file.";
      if (typeof showToast === "function") showToast(msg, "error");
      const el = document.getElementById("adv-log-status");
      if (el) el.textContent = `❌ ${msg}`;
    }
    return res;
  } catch (e) {
    console.warn("[renderer:advanced-tab:630]", e);
    return { success: false, error: e.message };
  }
}
async function advCopyLogs() {
  try {
    const result = await window.YOY?.copyLogs?.();
    if (result?.success === true) {
      // IPC handler already wrote to clipboard via Electron
      showToast("Last 100 log lines copied to clipboard", "success");
    } else {
      // [A6 diagnostics-export 2026-11-23] The old fallback branch caught the
      // FAILURE payload's error string, clipboard'd it, and toasted success —
      // a refusal rendered as a success (ledger row 70 DEFECT 2). Failure
      // payloads no longer carry `content`; anything not success errors.
      showToast(result?.error || "No log file found", "error");
    }
  } catch (e) {
    showToast("Error copying logs: " + e.message, "error");
  }
}

// ── Reset actions ─────────────────────────────────────────────────────────
// abortCurrentMission() has been moved INSIDE DOMContentLoaded (same scope as
// _streamText, _sendMessageInFlight, etc.) and exposed via window.abortCurrentMission.
// See search for "Stop / abort current AI mission" inside DOMContentLoaded.

async function advClearHistory() {
  // [AME C582] This panel cleared the backend and toasted "Chat history cleared"
  // while the transcript stayed on screen (clear-chat-history only removes the
  // topic file + relay.history; the DOM is never touched here). personality-
  // profiles.js already owns the complete flow — custom confirm, #messages
  // emptied, same IPC, toast — so delegate instead of duplicating it badly.
  if (typeof window.clearChatHistory === "function") {
    return window.clearChatHistory();
  }
  if (!confirm("Clear chat history? Your AI's memories and learning are not affected.")) return;
  try {
    await window.YOY?.clearChatHistory?.();
    const box = document.getElementById("messages");
    if (box) box.innerHTML = "";
    showToast("Chat history cleared", "success");
  } catch (e) {
    showToast("Error: " + e.message, "error");
  }
}

async function advResetPersonality() {
  if (!confirm("Reset personality to defaults?")) return;
  try {
    await window.YOY?.resetPersonality?.();
    showToast("Personality reset to defaults", "success");
    loadAdvancedTab();
  } catch (e) {
    showToast("Error: " + e.message, "error");
  }
}

async function advWipeMemory() {
  if (!confirm("⚠️ This permanently deletes everything YOY has learned about you. Continue?")) return;
  if (!confirm("Are you sure? This cannot be undone.")) return;
  try {
    // W1110: handler reports { success, incomplete, failures } — surface the
    // truth instead of a blanket "Memory wiped".
    const res = await window.YOY?.wipeMemory?.();
    if (res && res.success === false) {
      const n = Array.isArray(res.failures) ? res.failures.length : 0;
      showToast(n ? `Memory wipe incomplete — ${n} item(s) could not be deleted` : "Memory wipe failed", "error");
    } else {
      showToast("Memory wiped", "success");
    }
  } catch (e) {
    showToast("Error: " + e.message, "error");
  }
}

async function advFactoryReset() {
  if (!confirm("⚠️ Factory reset will wipe ALL settings, API keys, memory, and chat history. This cannot be undone."))
    return;
  if (!confirm("Last chance — factory reset everything?")) return;
  try {
    await window.YOY?.factoryReset?.();
  } catch (e) {
    showToast("Error: " + e.message, "error");
  }
}

// ── Window exports for HTML onclick access ──
window.advClearHistory = advClearHistory;
window.advCopyLogs = advCopyLogs;
window.advDownloadCustomModel = advDownloadCustomModel;
window.advDownloadModel = advDownloadModel;
window.advFactoryReset = advFactoryReset;
window.advOpenDataFolder = advOpenDataFolder;
window.advOpenLogFile = advOpenLogFile;
window.advResetPersonality = advResetPersonality;
window.advRunHealthCheck = advRunHealthCheck;
window.advSetEndpointPreset = advSetEndpointPreset;
window.advShowTokenUsage = advShowTokenUsage;
window.advTestAllKeys = advTestAllKeys;
window.advTestEndpoint = advTestEndpoint;
window.advToggleCustomEndpoint = advToggleCustomEndpoint;
window.advToggleOllama = advToggleOllama;
window.advRefreshModels = advRefreshModels;
window.advWipeMemory = advWipeMemory;

// ── Auto-export to window (for cross-file scope sharing) ──
window._advSetToggle = _advSetToggle;
window.advLoadSysInfo = advLoadSysInfo;
window.advRefreshOllamaStatus = advRefreshOllamaStatus;
window.advSaveDevSettings = advSaveDevSettings;
window.advSaveLocalSettings = advSaveLocalSettings;
window.advScheduleLocalSave = advScheduleLocalSave;
window.advResolveAppVersion = advResolveAppVersion;
window.advToggleExperimental = advToggleExperimental;
window.clearProgressHeartbeat = clearProgressHeartbeat;
window.loadAdvancedSettings = loadAdvancedSettings;
window.startProgressHeartbeat = startProgressHeartbeat;
window.updateContextFill = updateContextFill;

// ── Advanced tab inline depth controls (Boss 2026-12-21) ────────────────────
// Thin wrappers over the hardware-mlx setters (single source of truth with the
// hamburger quick-toggles: same localStorage + config). Resolved at click time
// so the markup's inline on*="adv…()" still resolves when hardware-mlx.js is
// not loaded alongside this module (the SET-09 jsdom harness loads only this).
function advSetContextProfile(profile) {
  if (typeof window._setContextProfile === "function") window._setContextProfile(profile);
  if (typeof window._syncAdvSettingsUI === "function") window._syncAdvSettingsUI();
}
function advSetThinkDepth(depth) {
  if (typeof window._setThinkDepth === "function") window._setThinkDepth(parseInt(depth, 10) || 0);
  if (typeof window._syncAdvSettingsUI === "function") window._syncAdvSettingsUI();
}
function advSetResearchMode(mode) {
  if (typeof window._setResearchMode === "function") window._setResearchMode(mode);
  if (typeof window._syncAdvSettingsUI === "function") window._syncAdvSettingsUI();
}
window.advSetContextProfile = advSetContextProfile;
window.advSetThinkDepth = advSetThinkDepth;
window.advSetResearchMode = advSetResearchMode;
