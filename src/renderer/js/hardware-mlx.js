// Hardware Scanner + MLX + Think Depth + Context Profile
// Extracted from index.html Block 1a

// Single-owner helpers for scanHardware() — extracted to cut cognitive complexity (CC35→target ≤30),
// behaviour byte-identical: same fallback object, same tier strings/colors, same badge/tip text.

function _hwFallbackInfo(e) {
  console.warn("[renderer:hardware-mlx:17] hardware-info fallback:", e);
  return {
    ramGB: Math.round((performance?.memory?.jsHeapSizeLimit || 8 * 1073741824) / 1073741824),
    platform: navigator.platform || "unknown",
    arch: "unknown",
    cpuModel: "Unknown CPU",
    cpuCores: navigator.hardwareConcurrency || 4,
    gpuInfo: null,
  };
}

function _hwTier(ram) {
  if (ram >= 32) return { tier: "🚀 Pro / GPU Rig", color: "#7C3AED" };
  if (ram >= 16) return { tier: "🟢 Power User", color: "#059669" };
  if (ram >= 8) return { tier: "🟡 Standard", color: "#D97706" };
  return { tier: "🔴 Basic", color: "#DC2626" };
}

function _hwPlatformLabel(arch, platform) {
  const labels = { "arm64:darwin": "Apple Silicon", "x:darwin": "Mac Intel", "x:win32": "Windows" };
  return labels[`${arch}:${platform}`] || labels[`x:${platform}`] || null;
}

// _toastFail is owned by ui-utilities.js (single owner, next to showToast); this
// copy was unreachable dead code (load order) — 4 call-site labels verbatim (w67 pins).

function _hwPaintBadges(badge8b, badge14b, row32b, ram) {
  if (badge8b) badge8b.style.display = ram >= 8 && ram < 16 ? "inline" : "none";
  if (badge14b) badge14b.style.display = ram >= 16 && ram < 32 ? "inline" : "none";
  if (row32b) row32b.style.opacity = ram >= 32 ? "1" : "0.5";
}

function _hwRamTipText(ram, isAppleSilicon) {
  let text;
  if (ram < 8) text = "⚠️ " + ram + "GB RAM detected — Qwen 3 1.7B is the best fit for your PC.";
  else if (ram < 16) text = "✅ " + ram + "GB RAM — Qwen 3 8B recommended for your system.";
  else if (ram < 32) text = "✅ " + ram + "GB RAM — You can run Qwen 3 14B for near-cloud quality.";
  else text = "🚀 " + ram + "GB RAM — Your system can handle any model including Qwen 3 32B.";
  if (isAppleSilicon) text += " Apple Silicon detected — consider MLX for 2-3× faster inference.";
  return text;
}

async function scanHardware() {
  const banner = document.getElementById("hw-tier-banner");
  const label = document.getElementById("hw-tier-label");
  const detail = document.getElementById("hw-tier-detail");
  const row32b = document.getElementById("local-32b-row");
  const badge8b = document.getElementById("local-8b-rec-badge");
  const badge14b = document.getElementById("local-14b-badge");
  const ramTip = document.getElementById("local-ai-ram-tip");

  try {
    let hw;
    try {
      hw = await window.YOY.invoke("get-hardware-info");
    } catch (e) {
      hw = _hwFallbackInfo(e);
    }

    const ram = hw.ramGB || 8;
    const arch = hw.arch || "";
    const plat = hw.platform || "";
    const platformLabel = _hwPlatformLabel(arch, plat);
    const isAppleSilicon = platformLabel === "Apple Silicon";

    const { tier, color } = _hwTier(ram);

    if (banner) banner.style.display = "block";
    if (label) {
      label.textContent = tier;
      label.style.color = color;
    }
    if (detail) {
      const parts = [ram + "GB RAM"];
      if (platformLabel) parts.push(platformLabel);
      if (hw.cpuCores) parts.push(hw.cpuCores + " cores");
      detail.textContent = parts.join(" · ");
    }

    _hwPaintBadges(badge8b, badge14b, row32b, ram);

    if (ramTip) {
      ramTip.style.display = "block";
      ramTip.textContent = _hwRamTipText(ram, isAppleSilicon);
    }

    showToast("Hardware scanned: " + tier, "success");
  } catch (e) {
    console.error("[HardwareScan]", e);
    _toastFail("Hardware scan failed: ", e);
  }
}

// ─── END HARDWARE SCANNER ──────────────────────────────────────────────

// ─── MLX — Apple Silicon Fast Path (Charles, 29 Mar 2026) ───────────────
let _mlxRunning = false;

async function initMLXSection() {
  const section = document.getElementById("mlx-section");
  if (!section) return;
  // L15 fix: skip IPC round-trip entirely on non-Mac (mlxBridge is always null on Windows)
  if (!navigator.platform.startsWith("Mac")) {
    section.style.display = "none";
    return;
  }
  try {
    const st = await window.YOY.invoke("mlx-get-status");
    if (!st?.isAppleSilicon) {
      section.style.display = "none";
      return;
    }

    section.style.display = "block";
    _mlxUpdateUI(st);

    // Listen for progress events from main process
    if (window.YOY?.onMLXProgress) {
      window.YOY.onMLXProgress((data) => _mlxProgress(data));
    }
  } catch (e) {
    console.warn("[renderer:hardware-mlx:111] MLX section hidden:", e);
    section.style.display = "none";
  }
}

function _mlxText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

function _mlxStyle(id, prop, value) {
  const el = document.getElementById(id);
  if (el) el[prop] = value;
}

function _mlxPaintRunning(on) {
  _mlxRunning = on;
  _mlxStyle("mlx-status-dot", "background", on ? "#16a34a" : "#d1d5db");
  const btn = document.getElementById("mlx-toggle-btn");
  if (btn) {
    btn.textContent = on ? "■ Stop" : "▶ Start";
    btn.style.background = on ? "#dc2626" : "#16a34a";
  }
}

function _mlxUpdateUI(st) {
  _mlxStyle("mlx-not-installed", "display", st.installed ? "none" : "block");
  _mlxStyle("mlx-installed", "display", st.installed ? "block" : "none");
  if (!st.installed) {
    _mlxStyle("mlx-status-dot", "background", "#d1d5db");
    return;
  }
  _mlxPaintRunning(!!st.running);
  _mlxText(
    "mlx-status-text",
    st.running ? `⚡ Running — ${st.model || "Qwen 3 MLX"}` : "Stopped — click Start to enable MLX acceleration",
  );
}

// step -> paint, single owner; unknown step = no-op (was the empty else-chain tail)
const _MLX_STEP_PAINTERS = {
  installing: () => _mlxText("mlx-status-text", "⬇ Installing MLX engine..."),
  installed: () => {
    _mlxText("mlx-status-text", "✅ MLX installed! Click Start to activate.");
    initMLXSection();
  },
  starting: () => {
    _mlxText("mlx-status-text", "⏳ Starting MLX server...");
    _mlxStyle("mlx-status-dot", "background", "#f59e0b");
  },
  downloading: (data) => {
    const pct = data.progress || 0;
    _mlxText("mlx-status-text", `⬇ Downloading model — ${pct}% (first time only)`);
    _mlxStyle("mlx-progress-bar-wrap", "display", "block");
    _mlxStyle("mlx-progress-bar", "width", pct + "%");
  },
  ready: (data) => {
    _mlxPaintRunning(true);
    _mlxText("mlx-status-text", `⚡ MLX running — ${data.model || "Qwen 3 MLX"}`);
    _mlxStyle("mlx-progress-bar-wrap", "display", "none");
  },
  stopped: () => {
    _mlxPaintRunning(false);
    _mlxText("mlx-status-text", "Stopped");
    _mlxStyle("mlx-progress-bar-wrap", "display", "none");
  },
  error: (data) => {
    _mlxText("mlx-status-text", "❌ Error: " + (data.error || "Unknown"));
    _mlxStyle("mlx-status-dot", "background", "#dc2626");
  },
};

function _mlxProgress(data) {
  if (!data) return;
  const paint = _MLX_STEP_PAINTERS[data.step];
  if (paint) paint(data);
}

async function installMLX() {
  const btn = document.querySelector("#mlx-not-installed button");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "⏳ Installing...";
  }
  try {
    await window.YOY.invoke("mlx-install");
  } catch (e) {
    _toastFail("MLX install failed: ", e);
    if (btn) {
      btn.disabled = false;
      btn.textContent = "⬇ Install MLX Engine (free, ~200MB)";
    }
  }
}

async function toggleMLXServer() {
  const select = document.getElementById("mlx-model-select");
  const model = select ? select.value : "mlx-community/Qwen3-1.7B-4bit";
  if (_mlxRunning) {
    try {
      await window.YOY.invoke("mlx-stop-server");
    } catch (e) {
      _toastFail("MLX stop failed: ", e);
      return;
    }
    _mlxPaintRunning(false);
    _mlxText("mlx-status-text", "Stopped");
    showToast("MLX server stopped", "info");
  } else {
    const txt = document.getElementById("mlx-status-text");
    if (txt) txt.textContent = "⏳ Starting MLX server...";
    try {
      await window.YOY.invoke("mlx-start-server", model);
    } catch (e) {
      // Without this the status text stays on "Starting..." forever.
      if (txt) txt.textContent = "\u26a0\ufe0f Start failed";
      _toastFail("MLX start failed: ", e);
    }
  }
}
// ─── END MLX ─────────────────────────────────────────────────────────────

// ─── THINKING MODE TOGGLE (Charles, 29 Mar 2026) ─────────────────────
// ─── UNIFIED THINKING DEPTH (2026-03-30) ─────────────────────────────────
// Single button covers ALL AI models — YOY auto-manages the right underlying feature:
//   Fast  → no thinking (Qwen: off, Claude: 0 budget, OpenAI o: low effort)
//   Think → moderate reasoning (Qwen: think:on, Claude: 8k, OpenAI o: medium)
//   Deep  → extended reasoning (Qwen: think:on, Claude: 20k, OpenAI o: high)
//   Ultra → available for ALL providers (Claude: 80k, GLM: 2 passes, etc.)
const _THINK_LEVELS = [
  {
    depth: 0,
    icon: "⚡",
    label: " Fast",
    tip: "Fast — quick answer, fewer tokens. Best for simple questions and casual chat.",
  },
  {
    depth: 1,
    icon: "🧠",
    label: " Think",
    tip: "Think — more thoughtful answer, moderate tokens. Great for analysis and writing tasks.",
  },
  {
    depth: 2,
    icon: "🔥",
    label: " Deep",
    tip: "Deep — maximum reasoning, higher token use. Best for complex problems and code.",
  },
];

function _supportsUltraThink() {
  // [Boss Directive Aug 2026] Ultra Think is available for ALL providers.
  // The verification passes (QualityGate) and DNA framing work on any LLM.
  // Provider native thinking settings are handled separately in agent.js
  // where thinkDepth > 0 gears up reasoning to max for every provider.
  return true;
}

// Sandbox = full premium — all think depths (0-3) unlocked
// Free-tier gate will be added in PUBLIC repo build via build-time replacement
function _isThinkPremium() {
  return true; // Sandbox always premium
}

function _getMaxThinkDepth() {
  const premium = _isThinkPremium();
  if (!premium) return 1; // Free: Fast + Think only
  return 2; // 3 tiers max — Deep is the top tier (Ultra removed 2026-12-21)
}

// [Boss 2026-10-17] toolbar depth button removed from DOM (lives in hamburger
// menu now). State kept in module var — DOM writes are best-effort only.
let _thinkDepthState = (() => {
  try {
    const v = parseInt(localStorage.getItem("yoy-think-depth") || "0", 10);
    // Clamp to 0..2 — depth 3 (Ultra) was removed 2026-12-21. Old saved value 3 → 2.
    return isNaN(v) ? 0 : Math.max(0, Math.min(v, 2));
  } catch (e) {
    return 0;
  }
})();

function cycleThinkDepth() {
  const cur = _thinkDepthState;
  const maxDepth = _getMaxThinkDepth();
  // All depths available — no premium gate in sandbox
  const next = cur >= maxDepth ? 0 : cur + 1;
  _setThinkDepth(next);
}

function _setThinkDepth(depth, silent) {
  const level = _THINK_LEVELS[depth] || _THINK_LEVELS[0];
  _thinkDepthState = depth;
  const btn = document.getElementById("think-depth-btn"); // null after removal — fine
  const icon = document.getElementById("think-depth-icon");
  const lbl = document.getElementById("think-depth-label");
  if (btn) {
    btn.dataset.depth = depth;
    btn.title = level.title;
    if (icon) icon.textContent = level.icon;
    if (lbl) lbl.textContent = level.label;
  }
  localStorage.setItem("yoy-think-depth", depth);
  // Persist to config so Chat Link / Telegram can read it (same pattern as context profile)
  try {
    window.YOY.saveThinkDepth?.(depth);
  } catch (e) {
    console.warn("[renderer:hardware-mlx:331]", e);
  }
  if (!silent) {
    if (depth === 0) {
      showToast("⚡ Fast — quick answer, fewer tokens", "info");
    } else {
      // Show tip badge below the button for 3 seconds
      let _tipEl = document.getElementById("think-depth-tip");
      if (!_tipEl) {
        _tipEl = document.createElement("div");
        _tipEl.id = "think-depth-tip";
        _tipEl.style.cssText =
          "position:fixed;bottom:80px;left:50%;transform:translateX(-50%);background:#1e293b;color:#fff;padding:8px 16px;border-radius:20px;font-size:12px;z-index:9999;pointer-events:none;text-align:center;max-width:320px;line-height:1.4;box-shadow:0 4px 12px rgba(0,0,0,0.3);";
        document.body.appendChild(_tipEl);
      }
      _tipEl.textContent = level.icon + " " + level.tip;
      _tipEl.style.opacity = "1";
      clearTimeout(_tipEl._hideTimer);
      _tipEl._hideTimer = setTimeout(() => {
        if (_tipEl) _tipEl.style.opacity = "0";
      }, 3000);
    }
  }
  // Sync settings panel cards
  for (let i = 0; i < 4; i++) {
    const card = document.getElementById("tdcard-" + i);
    if (!card) continue;
    if (i === depth) {
      card.style.borderColor = ["#94a3b8", "#818cf8", "#f97316", "#7c3aed"][i];
      card.style.background = ["#f8fafc", "#eef2ff", "#fff7ed", "#f5f3ff"][i];
      card.style.boxShadow = "0 0 0 3px " + ["#e2e8f0", "#c7d2fe", "#fed7aa", "#ddd6fe"][i];
    } else {
      card.style.borderColor = "var(--border)";
      card.style.background = "var(--input-bg,#fff)";
      card.style.boxShadow = "none";
    }
  }
}

function selectThinkDepthCard(depth) {
  _setThinkDepth(depth);
}

function _isClaudeProvider() {
  // Wave C1: all providers now support Think Depth — button always visible
  return true;
}

function _detectActiveProvider() {
  // Read current provider from the UI label or api-text field
  const apiText = (document.getElementById("api-text")?.textContent || "").toLowerCase();
  const modelName = (document.getElementById("current-model-name")?.textContent || "").toLowerCase();
  const combined = apiText + " " + modelName;
  if (/claude|anthropic|sonnet|haiku|opus/.test(combined)) return "anthropic";
  if (/gemini.2\.5|gemini-2\.5/.test(combined)) return "google-gemini25";
  if (/o3|o4.mini|o1/.test(modelName)) return "openai-o";
  if (/deepseek.r1|qwq/.test(combined)) return "groq-reasoning";
  if (/groq/.test(combined)) return "groq";
  if (/ollama|local|qwen|llama|gemma/.test(combined)) return "ollama";
  return "other";
}

function updateThinkDepthVisibility() {
  // Unified button is always visible — no show/hide needed
  // Update Ultra card opacity: fully clickable only for compatible models
  _updateThinkDepthLockState();
  const premium = _isThinkPremium();
  const ultraCard = document.getElementById("tdcard-3");
  const hasUltra = premium && _supportsUltraThink();
  if (ultraCard) {
    ultraCard.style.opacity = hasUltra ? "1" : "0.45";
    ultraCard.title = hasUltra ? "" : "Ultra only available with Claude, OpenAI o-series, or Gemini 2.5";
  }
  // Provider note — only for Claude
  const note = document.getElementById("think-depth-claude-note");
  const provider = _detectActiveProvider();
  if (note) note.style.display = provider === "anthropic" ? "inline" : "none";
}

// [P0 FIX] Defer init to ensure showToast (from ui-utilities.js) is available
setTimeout(function initThinkDepth() {
  try {
    const saved = parseInt(localStorage.getItem("yoy-think-depth") || "0", 10);
    const maxAllowed = _getMaxThinkDepth();
    const effective = Math.min(saved, maxAllowed); // Clamp to premium tier
    if (saved !== effective) {
      localStorage.setItem("yoy-think-depth", String(effective));
    }
    _setThinkDepth(effective);
    setTimeout(() => {
      updateThinkDepthVisibility();
      _updateThinkDepthLockState();
    }, 1500);
  } catch (e) {
    console.warn("[initThinkDepth] deferred init:", e.message);
  }
}, 100);

// [Research Mode] Defer init — restore last chosen mode (localStorage wins,
// then config as fallback for a freshly-installed instance).
setTimeout(function initResearchMode() {
  try {
    let mode = "balanced";
    try {
      mode = localStorage.getItem("yoy-research-mode") || "balanced";
    } catch (e) {
      console.warn("[initResearchMode] localStorage read failed:", e);
    }
    _setResearchMode(mode, true);
    if (!localStorage.getItem("yoy-research-mode")) {
      window.YOY?.getConfig?.()
        .then((cfg) => {
          const m = cfg?.research?.mode;
          if (m) _setResearchMode(m, true);
        })
        .catch((err) => {
          console.error("initResearchMode config fetch failed:", err);
        });
    }
  } catch (e) {
    console.warn("[initResearchMode] deferred init:", e.message);
  }
}, 150);

function _updateThinkDepthLockState() {
  const premium = _isThinkPremium();
  ["tdcard-2", "tdcard-3"].forEach((id) => {
    var card = document.getElementById(id);
    if (!card) return;
    if (!premium) {
      card.style.opacity = "0.35";
      card.style.pointerEvents = "none";
      card.title = "🔒 Premium feature — upgrade to unlock";
      card.style.position = "relative";
      if (!card.querySelector(".think-lock-overlay")) {
        var lock = document.createElement("div");
        lock.className = "think-lock-overlay";
        lock.textContent = "🔒";
        lock.style.cssText = "position:absolute;top:4px;right:8px;font-size:14px;";
        card.appendChild(lock);
      }
    } else {
      card.style.opacity = "1";
      card.style.pointerEvents = "auto";
      card.title = "";
      var lock = card.querySelector(".think-lock-overlay");
      if (lock) lock.remove();
    }
  });
}
// ─── END CLAUDE EXTENDED THINKING ──────────────────────────────────────────────────

// ─── CONTEXT PROFILE SELECTOR ──────────────────────────────────────────────────
const _CONTEXT_PROFILES = [
  {
    profile: "light",
    icon: "🪶",
    label: " Light",
    tip: "Light — smaller memory footprint, aggressive tail cutting. Best for quick tasks.",
  },
  {
    profile: "balanced",
    icon: "⚖️",
    label: " Balanced",
    tip: "Balanced — smart trade-off. Best for most conversations.",
  },
  {
    profile: "heavy",
    icon: "🧠",
    label: " Heavy",
    tip: "Heavy — maximum memory retention. Best for deep work sessions.",
  },
];

let _contextProfileState = (() => {
  try {
    return localStorage.getItem("yoy-context-profile") || "balanced";
  } catch (e) {
    return "balanced";
  }
})();

function cycleContextProfile() {
  const cur = _contextProfileState;
  const idx = _CONTEXT_PROFILES.findIndex((p) => p.profile === cur);
  const next = _CONTEXT_PROFILES[(idx + 1) % _CONTEXT_PROFILES.length];
  _setContextProfile(next.profile);
}

function _setContextProfile(profile, silent) {
  const p = _CONTEXT_PROFILES.find((x) => x.profile === profile) || _CONTEXT_PROFILES[1];
  _contextProfileState = p.profile;
  const btn = document.getElementById("context-profile-btn"); // null after removal — fine
  const icon = document.getElementById("context-profile-icon");
  const lbl = document.getElementById("context-profile-label");
  if (btn) {
    btn.dataset.profile = p.profile;
    btn.title = p.profile + " — " + p.tip;
    if (icon) icon.textContent = p.icon;
    if (lbl) lbl.textContent = p.label;
  }
  localStorage.setItem("yoy-context-profile", p.profile);
  // Persist to config so Chat Link / Telegram can read it
  try {
    window.YOY.saveContextProfile?.(p.profile);
  } catch (e) {
    console.warn("[renderer:hardware-mlx:512]", e);
  }
  if (!silent) {
    showToast(p.icon + " " + p.tip, "info");
  }
}

// [P0 FIX] Defer init to ensure showToast and all dependencies are loaded
// [CTX-PROFILE-HONOUR 2026-12-21] config.context.profile is the single source
// of truth (written by save-context-profile, read by Chat Link / Telegram).
// Boot read ONLY localStorage, so a stale mirror silently reverted the user's
// choice to "balanced" — and the saveContextProfile() inside _setContextProfile
// then wrote that "balanced" back into config. Prefer config on boot; fall back
// to the localStorage mirror, then the default.
setTimeout(async function initContextProfile() {
  try {
    let saved = null;
    try {
      const cfg = (await window.YOY?.loadConfig?.()) || {};
      const fromCfg = cfg?.context?.profile;
      if (fromCfg === "light" || fromCfg === "balanced" || fromCfg === "heavy") saved = fromCfg;
    } catch (e) {
      console.warn("[initContextProfile] config read failed, using localStorage mirror:", e && e.message);
    }
    if (!saved) saved = localStorage.getItem("yoy-context-profile") || "balanced";
    _setContextProfile(saved);
  } catch (e) {
    console.warn("[initContextProfile] deferred init:", e.message);
  }
}, 150);
// ─── END CONTEXT PROFILE SELECTOR ──────────────────────────────────────────────
// One-click local model install via Ollama pull (M10: now streams progress)
async function installLocalModel(modelTag) {
  // C1 fix: map by exact size tag — '7b' check was stale after Qwen 3 renamed 7B→8B
  const _tagBtnMap = {
    "1.7b": null,
    "8b": "btn-install-7b",
    "14b": "btn-install-14b",
    "32b": "btn-install-32b",
  };
  const _sizeTag = (modelTag.split(":")[1] || "").toLowerCase();
  const btnId = _tagBtnMap[_sizeTag] || null;
  const btn = btnId ? document.getElementById(btnId) : null;
  if (btn) {
    btn.textContent = "⏳ 0%";
    btn.disabled = true;
  }
  showToast("⬇ Installing " + modelTag + "...", "info");

  // M10 fix: register progress listener before invoke so no events are missed
  if (window.YOY?.onOllamaPullProgress) {
    window.YOY.onOllamaPullProgress((data) => {
      if (!btn) return;
      if (data.step === "downloading" && data.pct !== undefined) {
        btn.textContent = "⏳ " + data.pct + "%";
      } else if (data.step === "status" && data.status) {
        // Show first word of status (e.g. "pulling", "verifying") for compact display
        const shortStatus = data.status.split(" ")[0];
        if (shortStatus && shortStatus.length < 12) btn.textContent = "⏳ " + shortStatus;
      }
    });
  }

  try {
    const result = await window.YOY.invoke("ollama-pull", {
      model: modelTag,
    });
    if (result && result.success !== false) {
      if (btn) {
        btn.textContent = "✅ Done";
      }
      showToast("✅ " + modelTag + " installed!", "success");
      await checkLocalAIStatus();
      // Reset button after refresh
      if (btn) {
        btn.textContent = "⬇ Install";
        btn.disabled = false;
      }
    } else {
      showToast("❌ Install failed: " + (result?.error || "Unknown error"), "error");
      if (btn) {
        btn.textContent = "⬇ Install";
        btn.disabled = false;
      }
    }
  } catch (e) {
    showToast("❌ Install error: " + e.message, "error");
    if (btn) {
      btn.textContent = "⬇ Install";
      btn.disabled = false;
    }
  }
}

// Find the first saved API key entry for a given provider.
// Returns the key entry object { key, provider, model, ... } or undefined.

// ── Research Mode — Light / Balanced / Deep ──
// Sets the default tier for the research_topic tool. The backend ALSO
// auto-escalates complex queries, so "Balanced" is a floor, not a ceiling.
const _RESEARCH_MODES = [
  { mode: "light", icon: "🌐", label: "Light", title: "Research: Light — auto-depth, fastest (escalates if needed)" },
  {
    mode: "balanced",
    icon: "🌐",
    label: "Balanced",
    title: "Research: Balanced (recommended) — 3+ sub-agents, escalates for complex",
  },
  { mode: "deep", icon: "🌐", label: "Deep", title: "Research: Deep — maximum sub-agents, most thorough" },
];

let _researchModeState = (() => {
  try {
    return localStorage.getItem("yoy-research-mode") || "balanced";
  } catch (e) {
    return "balanced";
  }
})();

function _setResearchMode(mode, silent) {
  const entry = _RESEARCH_MODES.find((m) => m.mode === mode) || _RESEARCH_MODES[1];
  _researchModeState = entry.mode;
  const btn = document.getElementById("research-mode-btn"); // null after removal — fine
  const lbl = document.getElementById("research-mode-label");
  if (btn) {
    btn.dataset.mode = entry.mode;
    btn.title = entry.title;
    if (lbl) lbl.textContent = " " + entry.label;
  }
  try {
    localStorage.setItem("yoy-research-mode", entry.mode);
  } catch (e) {
    console.warn("[renderer:hardware-mlx:644] research-mode persist skipped:", e);
  }
  // Persist to config so the backend tier resolver + every channel share it
  try {
    window.YOY.saveResearchMode?.(entry.mode);
  } catch (e) {
    /* non-fatal */
  }
  if (!silent) {
    const msg =
      entry.mode === "light"
        ? "🌐 Research: Light — fastest (auto-escalates for complex)"
        : entry.mode === "deep"
          ? "🌐 Research: Deep — maximum depth (more sub-agents)"
          : "🌐 Research: Balanced — 3+ sub-agents, escalates when needed";
    try {
      showToast(msg, "info");
    } catch (e) {
      console.warn("[renderer:hardware-mlx:662] research-mode toast skipped:", e);
    }
  }
}

function cycleResearchMode() {
  const cur = _researchModeState;
  const idx = _RESEARCH_MODES.findIndex((m) => m.mode === cur);
  const next = _RESEARCH_MODES[(idx + 1) % _RESEARCH_MODES.length];
  _setResearchMode(next.mode);
}

// ── Window exports for HTML onclick access ──
window.cycleContextProfile = cycleContextProfile;
window.cycleThinkDepth = cycleThinkDepth;
window.cycleResearchMode = cycleResearchMode;
window._setResearchMode = _setResearchMode;

// ── State getters for hamburger menu (DOM-free sync, Boss 2026-10-17) ──
window._getThinkDepthEntry = () => _THINK_LEVELS[_thinkDepthState] || _THINK_LEVELS[0];
window._getContextProfileEntry = () =>
  _CONTEXT_PROFILES.find((x) => x.profile === _contextProfileState) || _CONTEXT_PROFILES[1];
window._getResearchModeEntry = () => _RESEARCH_MODES.find((m) => m.mode === _researchModeState) || _RESEARCH_MODES[1];

// ── Advanced tab inline controls (Boss 2026-12-21) ──────────────────────────
// Same underlying setters as the hamburger quick-toggles → one source of truth
// (localStorage + config), so both surfaces always show the same state.
function _advMarkButtons(attr, activeVal) {
  document.querySelectorAll("[data-" + attr + "]").forEach((b) => {
    const on = b.getAttribute("data-" + attr) === String(activeVal);
    b.style.borderColor = on ? "var(--brand-teal, #008080)" : "var(--border)";
    b.style.background = on ? "rgba(0,128,128,0.10)" : "var(--bg, #fff)";
    b.style.fontWeight = on ? "700" : "400";
  });
}
function _syncAdvSettingsUI() {
  try {
    _advMarkButtons("adv-cp", window._getContextProfileEntry().profile);
    _advMarkButtons("adv-td", window._getThinkDepthEntry().depth);
    _advMarkButtons("adv-rm", window._getResearchModeEntry().mode);
  } catch (e) {
    console.warn("[renderer:hardware-mlx:adv] sync skipped:", e && e.message);
  }
}
// NOTE: the three advSet* wrappers live in advanced-tab.js so the inline
// on*="adv…()" handlers resolve wherever the Advanced tab markup is mounted
// (the SET-09 jsdom harness evaluates only that module). They delegate here
// through window._setContextProfile / _setThinkDepth / _setResearchMode.
window._syncAdvSettingsUI = _syncAdvSettingsUI;

// ── Auto-export to window (for cross-file scope sharing) ──
window._detectActiveProvider = _detectActiveProvider;
window._isClaudeProvider = _isClaudeProvider;
window._mlxProgress = _mlxProgress;
window._mlxUpdateUI = _mlxUpdateUI;
window._setContextProfile = _setContextProfile;
window._setThinkDepth = _setThinkDepth;
window._supportsUltraThink = _supportsUltraThink;
window.initMLXSection = initMLXSection;
if (typeof initThinkDepth !== "undefined") window.initThinkDepth = initThinkDepth; // AME-W7 guard
window.installLocalModel = installLocalModel;
window.installMLX = installMLX;
window.scanHardware = scanHardware;
window.selectThinkDepthCard = selectThinkDepthCard;
window.toggleMLXServer = toggleMLXServer;
window.updateThinkDepthVisibility = updateThinkDepthVisibility;
