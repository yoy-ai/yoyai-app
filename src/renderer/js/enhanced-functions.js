// Enhanced Functions Panel v2 — moved from API tab to Capabilities tab top.
// Shows real per-function status: reads cfg.skills[cap] (user's saved pick,
// manual/auto) and falls back to auto-detect via skDetectAuto + saved keys.
// Reuses capabilities-skills.js helpers (skDetectAuto, skFindKey) via window
// exports — zero duplication of existing logic, zero changes to sk* workflow.
//
// Placement (v2 approved):
//   • Capabilities tab top — full card grid (status + management in one place)
//   • API Keys tab bottom — one-line summary strip linking to Capabilities

// ── Static card definitions ────────────────────────────────────────────────
const EF_CORE_CARDS = [
  { cap: "memory", icon: "🧠", name: "Smart Memory", desc: "Remembers people, projects & preferences across chats" },
  { cap: "search", icon: "🔍", name: "Semantic Search", desc: "Local BGE-M3 embeddings — find things by meaning" },
  { cap: "web", icon: "🌐", name: "Web Research", desc: "Live search, deep research & page reading" },
  { cap: "voice", icon: "🎙️", name: "Voice", desc: "Speak & listen — built-in processing, no key needed" },
  { cap: "weather", icon: "⛅", name: "Weather", desc: "Live forecast by location — built-in, no key needed" },
  { cap: "news", icon: "📰", name: "News", desc: "Headlines by topic & region — built-in, no key needed" },
];

const EF_KEY_CARDS = [
  { cap: "vision", icon: "👁️", name: "Vision", desc: "Understands images & screenshots" },
  { cap: "imagegen", icon: "🎨", name: "Image Gen", desc: "AI drawing, photos, logos" },
  { cap: "videogen", icon: "🎬", name: "Video Gen", desc: "Text & image to video" },
  { cap: "musicgen", icon: "🎵", name: "Music Gen", desc: "Compose music & soundtracks" },
];

// Caps that always count as manual (mirrors MANUAL_CAPS in capabilities-skills.js
// skBuildAutoChain) — they honour the user's saved provider/key setup.
const EF_MANUAL_CAPS = new Set(["videogen", "videoedit", "i2v"]);

const EF_FALLBACK_LABELS = {
  openai: "OpenAI",
  google: "Google",
  zai: "Z.AI",
  zai_cn: "Z.AI",
  anthropic: "Anthropic",
  fal: "fal.ai",
  xai: "xAI",
  together: "Together",
  elevenlabs: "ElevenLabs",
  runway: "Runway",
  kling: "Kling",
  hailuo: "Hailuo",
  qwen: "Qwen",
  groq: "Groq",
  perplexity: "Perplexity",
  stability: "Stability",
  minimax: "MiniMax",
};

// ── Degradation diagnostics (AME W1110 / A139) ───────────────────────────────
// Both catches below are intentional best-effort: a broken provider registry or
// an unavailable skDetectAuto must never break the Capabilities panel. The gap
// was that a *failure* was indistinguishable from a genuine "off" — a user with
// a working key saw "Needs an API key" with zero forensic trail. Counters are
// module-scope (one renderer process); each kind warns at most once so a hot
// refresh loop cannot flood the console.
const _efDiagFailures = { provLabel: 0, capDetect: 0 };
const _efDiagWarned = { provLabel: false, capDetect: false };
// No try/catch here on purpose: a nested suppression site would just move the
// blindness one level down. Plain object counter increments cannot throw, and
// console.warn is feature-detected, so this helper is throw-free by construction.
function _efNoteDiagFailure(kind) {
  if (!(kind in _efDiagFailures)) return;
  _efDiagFailures[kind] += 1;
  if (_efDiagWarned[kind]) return;
  _efDiagWarned[kind] = true;
  if (typeof console !== "undefined" && typeof console.warn === "function") {
    console.warn(
      "[enhanced-functions] " + kind + " failed — degraded to fallback (first occurrence only; counter keeps counting)",
    );
  }
}
window.efGetDiagFailureCounters = function () {
  return {
    provLabel: _efDiagFailures.provLabel,
    capDetect: _efDiagFailures.capDetect,
  };
};

// ── Helpers ────────────────────────────────────────────────────────────────
function efProvLabel(cap, pid) {
  try {
    const def = (window.SKILL_PROVIDERS?.[cap] || []).find((p) => p.value === pid);
    if (def) return def.label.split(" — ")[0].split(" (")[0];
  } catch (e) {
    /* intentional best-effort — label falls back to EF_FALLBACK_LABELS below.
       Never reads the caught error: a hostile getter must not throw in here. */
    _efNoteDiagFailure("provLabel");
  }
  return EF_FALLBACK_LABELS[pid] || pid;
}

// Resolve one key-unlocked capability to its real current state.
// Mirrors skBuildAutoChain truth: saved provider first (honoured regardless of
// auto flag), then auto-detect. MANUAL_CAPS always tagged manual.
async function efResolveCap(cap, cfg, keys) {
  const saved = cfg.skills?.[cap];
  if (saved?.provider) {
    const hasKey = saved.key || saved.apiKey || (window.skFindKey ? window.skFindKey(keys, saved.provider) : null);
    return {
      active: true,
      provider: saved.provider,
      model: saved.model || null,
      manual: saved.auto === false || EF_MANUAL_CAPS.has(cap),
      hasKey,
    };
  }
  // [AME C582] Manual-only caps never auto-detect a chat key — same rule as
  // skBuildAutoChain in capabilities-skills.js, so both surfaces agree that
  // Video Gen is OFF until the user actually picks a video provider.
  if (EF_MANUAL_CAPS.has(cap)) return { active: false };
  try {
    const detected = await window.skDetectAuto(cap); // {provider,key} | null
    if (detected && detected.key) {
      return {
        active: true,
        provider: detected.provider,
        model: null,
        manual: EF_MANUAL_CAPS.has(cap),
        hasKey: detected.key,
      };
    }
  } catch (e) {
    /* intentional best-effort — skDetectAuto unavailable, treat as off.
       Counter records that the "off" may be a failure, not a real absence. */
    _efNoteDiagFailure("capDetect");
  }
  return { active: false };
}

// ── Card HTML builders (inline styles to match codebase conventions) ───────
function efCoreCardHtml(c) {
  return `<div style="border:1px solid #bbf7d0;border-radius:10px;padding:10px;background:#f0fdf4;">
    <div style="font-size:16px;margin-bottom:6px;">${c.icon}</div>
    <div style="font-size:11px;font-weight:700;color:#111827;margin-bottom:3px;display:flex;align-items:center;gap:5px;">${c.name}
      <span style="font-size:8px;font-weight:800;padding:1px 5px;border-radius:4px;letter-spacing:.03em;background:#d1fae5;color:#065f46;">FREE</span>
    </div>
    <div style="font-size:10px;color:#166534;line-height:1.45;">${c.desc}</div>
    <span style="display:inline-block;margin-top:6px;font-size:9px;font-weight:700;padding:2px 8px;border-radius:999px;background:#dcfce7;color:#166534;">● ON</span>
  </div>`;
}

function efKeyCardHtml(c, st) {
  if (!st.active) {
    return `<div style="border:1px solid #e5e7eb;border-radius:10px;padding:10px;background:#fff;">
      <div style="font-size:16px;margin-bottom:6px;">${c.icon}</div>
      <div style="font-size:11px;font-weight:700;color:#111827;margin-bottom:3px;">${c.name}</div>
      <div style="font-size:10px;color:#6b7280;line-height:1.45;">${c.desc}</div>
      <div style="font-size:9px;color:#9ca3af;margin-top:5px;font-weight:600;">Needs an API key</div>
      <span style="display:inline-block;margin-top:6px;font-size:9px;font-weight:700;padding:2px 8px;border-radius:999px;background:#f3f4f6;color:#9ca3af;">OFF</span>
    </div>`;
  }
  const tag = st.manual
    ? '<span style="font-size:8px;font-weight:800;padding:1px 5px;border-radius:4px;letter-spacing:.03em;background:#d1fae5;color:#065f46;">MANUAL</span>'
    : '<span style="font-size:8px;font-weight:800;padding:1px 5px;border-radius:4px;letter-spacing:.03em;background:#e0f2fe;color:#075985;">AUTO</span>';
  const border = st.manual
    ? "border:1px solid #34d399;box-shadow:0 0 0 1px #34d399 inset;"
    : "border:1px solid #86efac;";
  const prov = efProvLabel(c.cap, st.provider);
  const model = st.model ? ` · ${st.model}` : "";
  return `<div style="${border}border-radius:10px;padding:10px;background:#f0fdf4;">
    <div style="font-size:16px;margin-bottom:6px;">${c.icon}</div>
    <div style="font-size:11px;font-weight:700;color:#111827;margin-bottom:3px;display:flex;align-items:center;gap:5px;">${c.name} ${tag}</div>
    <div style="font-size:10px;color:#166534;line-height:1.45;">${c.desc}</div>
    <div style="font-size:9px;color:#065f46;margin-top:5px;font-weight:600;">${prov}${model}</div>
    <span style="display:inline-block;margin-top:6px;font-size:9px;font-weight:700;padding:2px 8px;border-radius:999px;background:#dcfce7;color:#166534;">● ON</span>
  </div>`;
}

// ── Main refresh ───────────────────────────────────────────────────────────
async function efRefresh() {
  try {
    const cfg = (await window.YOY?.loadConfig?.()) || {};
    const keys = cfg.apiKeys || [];
    const hasAnyKey = keys.some((k) => k.key && !["ollama", "lmstudio"].includes(k.provider));

    // Resolve all key-unlocked caps in parallel
    const states = {};
    await Promise.all(
      EF_KEY_CARDS.map(async (c) => {
        states[c.cap] = await efResolveCap(c.cap, cfg, keys);
      }),
    );
    const activeCount = EF_KEY_CARDS.filter((c) => states[c.cap].active).length;
    const total = EF_KEY_CARDS.length;
    // [w1224 polish] The panel pill counts the WHOLE panel: the free always-on
    // cards (EF_CORE_CARDS) are active by definition, so a key-only "1 of 4"
    // no longer hides them. The API-tab strip below keeps the key-only ratio
    // — it literally says "unlocked by YOUR API keys".
    const panelActive = EF_CORE_CARDS.length + activeCount;
    const panelTotal = EF_CORE_CARDS.length + total;

    // ── Capabilities tab panel ──
    const core = document.getElementById("ef-core-cards");
    if (core) core.innerHTML = EF_CORE_CARDS.map(efCoreCardHtml).join("");
    const keyCards = document.getElementById("ef-key-cards");
    if (keyCards) keyCards.innerHTML = EF_KEY_CARDS.map((c) => efKeyCardHtml(c, states[c.cap])).join("");

    const overall = document.getElementById("ef-overall");
    if (overall) {
      if (panelActive === panelTotal) {
        overall.textContent = `✅ All ${panelTotal} active`;
        overall.style.background = "#dcfce7";
        overall.style.color = "#166534";
      } else if (panelActive > 0) {
        overall.textContent = `⚡ ${panelActive} / ${panelTotal} active`;
        overall.style.background = "#fef3c7";
        overall.style.color = "#92400e";
      } else {
        overall.textContent = "⚠️ Basic mode";
        overall.style.background = "#fef2f2";
        overall.style.color = "#991b1b";
      }
    }

    const tip = document.getElementById("ef-tip");
    if (tip) {
      if (!hasAnyKey) {
        tip.style.display = "flex";
        tip.innerHTML = `🔑 <span style="flex:1;">YOY works fully offline for the basics above. Add an API key to unlock vision, image, video &amp; music generation.</span><a href="#" onclick="showTab('api');return false;" style="color:#1d4ed8;font-weight:700;text-decoration:none;white-space:nowrap;">Add a key →</a>`;
      } else if (activeCount < total) {
        tip.style.display = "flex";
        tip.innerHTML = `💡 <span style="flex:1;">Some functions are still OFF — pick a provider for each one in the settings below.</span>`;
      } else {
        tip.style.display = "none";
      }
    }

    // ── API tab bottom summary strip ──
    // i18n-aware: this span carries data-i18n, so applyI18n() has ALREADY
    // translated it by the time efRefresh() runs (boot order: i18n engine ->
    // this module). Writing a hardcoded English sentence here overrode the
    // user's language on screen — a 繁體中文/日本語 UI with one English line
    // squatting inside the API tab. Route both states through the dictionaries;
    // window.t() falls back to the English sentence, never to a raw key.
    const stripText = document.getElementById("ef-api-strip-text");
    if (stripText) {
      const tr = (k, fb) => (typeof window.t === "function" ? window.t(k, fb) : fb);
      stripText.textContent = hasAnyKey
        ? `${tr("sk_unlocked_by_your_api_keys", "Unlocked by your API keys")} — ${activeCount}/${total} · ${tr("api_manage_in_capabilities", "Manage in Capabilities")}`
        : tr("api_enhanced_functions_unlock_with_an_api_", "Enhanced functions unlock with an API key.");
    }
  } catch (e) {
    console.warn("[enhanced-functions] refresh skipped:", e.message);
  }
}

// Debounced schedule — coalesces bursts (key add/delete, skill saves)
let _efTimer = null;
function efSchedule() {
  clearTimeout(_efTimer);
  _efTimer = setTimeout(efRefresh, 250);
}

// ── Refresh on data changes (wrap existing window fns, never replace) ─────
function efHookAfterSave(name) {
  const orig = window[name];
  if (typeof orig !== "function" || orig._efHooked) return;
  const wrapped = async function (...args) {
    const r = await orig.apply(this, args);
    efSchedule();
    return r;
  };
  wrapped._efHooked = true;
  window[name] = wrapped;
}

// ── Boot ───────────────────────────────────────────────────────────────────
window.efRefresh = efRefresh;
window.efSchedule = efSchedule;
let _efBooted = false;
function efBoot() {
  if (_efBooted) return; // guard: deferred script may exec after DOMContentLoaded
  _efBooted = true;
  efHookAfterSave("skSave");
  efHookAfterSave("skSaveSkillMeta");
  efHookAfterSave("skSaveTTSOverride");
  efHookAfterSave("addApiKey");
  efHookAfterSave("deleteApiKey");
  efHookAfterSave("editApiKey");
  efRefresh();
}
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", efBoot);
} else {
  efBoot(); // deferred script — DOM already parsed
}
