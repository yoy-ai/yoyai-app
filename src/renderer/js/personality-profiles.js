// (applyPersonalityPreset is defined in personality-settings.js — single source of truth)

// [2026-12-01 23:55 Boss order] The theme system shipped WITHOUT a way to reach it.
// applyTheme() knew five palettes, all 23 i18n packs already carried per_appearance / per_theme /
// per_appearance_desc, and PERSONALITY_SCHEMA stored a theme — but index.html had no picker and
// nothing called pickTheme() except a stale personality preset. Result: one instance (Eric) was
// left on "sunset" (amber #D97706) with no control anywhere in the UI to change it back, and every
// other agent looked different for no reason the user could see. A setting with no UI is not a
// setting, it is a state the user cannot exit.
function syncThemeUI() {
  if (typeof document === "undefined") return null;
  var current = "default";
  try {
    current = (typeof localStorage !== "undefined" && localStorage.getItem("YOY-theme")) || "default";
  } catch (_e) {
    // A locked/unavailable storage must not break the picker render — but a silent catch here is
    // exactly how this class of bug hides. Log once, then continue with "default".
    if (typeof window !== "undefined" && typeof window.yoyWarnOnce === "function")
      window.yoyWarnOnce("theme-ui:read", _e);
    current = "default";
  }
  var buttons = document.querySelectorAll(".theme-btn");
  var matched = null;
  buttons.forEach(function (b) {
    var on = b.getAttribute("data-theme") === current;
    b.classList.toggle("active", on);
    b.setAttribute("aria-checked", on ? "true" : "false");
    if (on) matched = b;
  });
  return matched ? current : null;
}

function pickTheme(theme, btn) {
  selectedTheme = theme;
  document.querySelectorAll(".theme-btn").forEach((b) => b.classList.remove("active"));
  if (btn) btn.classList.add("active");
  applyTheme(theme); // writes the CSS variables AND localStorage["YOY-theme"]
  syncThemeUI(); // keep aria-checked honest even when the caller passed no button
  if (typeof window !== "undefined" && typeof window.showToast === "function") {
    window.showToast("🎨 Theme applied", "success");
  }
}

function toggleChip(btn) {
  btn.classList.toggle("active");
}

function addSkillTag() {
  const input = document.getElementById("p-skill-input");
  if (!input) return;
  const val = input.value.trim();
  if (!val || skillTags.includes(val)) {
    input.value = "";
    return;
  }
  skillTags.push(val);
  renderSkillTags();
  input.value = "";
}

function removeSkillTag(tag) {
  const _i = typeof tag === "number" ? tag : skillTags.indexOf(tag);
  if (_i >= 0 && _i < skillTags.length) skillTags.splice(_i, 1);
  renderSkillTags();
}

function renderSkillTags() {
  const container = document.getElementById("skill-tags");
  if (!container) return;
  container.innerHTML = skillTags
    .map(
      (t, i) =>
        `<span class="skill-tag">${window._escHtml(t)} <span class="remove" onclick="removeSkillTag(${i})">&times;</span></span>`,
    )
    .join("");
}

function getSelectedChips(containerId) {
  const chips = [];
  document.querySelectorAll(`#${containerId} .chip-btn.active`).forEach((b) => chips.push(b.dataset.val));
  return chips;
}

function setSelectedChips(containerId, values) {
  if (!values || !Array.isArray(values)) return;
  document.querySelectorAll(`#${containerId} .chip-btn`).forEach((b) => {
    if (values.includes(b.dataset.val)) b.classList.add("active");
    else b.classList.remove("active");
  });
}

function savePersonalityField(field, value) {
  if (!field) return;
  window.YOY.loadPersonality()
    .then((personality) => {
      const next = personality || {};
      next[field] = value;
      return window.YOY.savePersonality(next);
    })
    .then(() => {
      showToast("Setting saved");
    })
    .catch((e) => {
      // Surface real save failures instead of silently swallowing them.
      showToast("Save failed: " + (e && e.message ? e.message : String(e)), "error");
    });
}

// ── NEW: Mode chip selector ──────────────────────────────────────────────
function selectMode(mode, btn) {
  const inp = document.getElementById("p-mode");
  if (inp) inp.value = mode;
  document.querySelectorAll(".mode-chip").forEach((b) => {
    const on = b === btn || b.dataset.mode === mode;
    b.style.background = on ? "var(--primary)" : "var(--input-bg,#FFFFFF)";
    b.style.color = on ? "white" : "var(--text)";
    b.style.borderColor = on ? "var(--primary)" : "var(--border)";
    b.style.fontWeight = on ? "600" : "400";
    // [beat 1443] class + ARIA move with the paint — inline styles alone
    // are invisible to class/aria readers (E2E, a11y).
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", on ? "true" : "false");
  });
  if (typeof refreshPersonalityPreview === "function") refreshPersonalityPreview();
  autoSavePersonality();
}

// ── Feature 3: Response Format selector ──────────────────────────────────
function selectFormat(format, btn) {
  const inp = document.getElementById("p-response-format");
  if (inp) inp.value = format;
  document.querySelectorAll(".format-chip").forEach((b) => {
    const on = b === btn || b.dataset.format === format;
    b.style.background = on ? "var(--primary)" : "var(--input-bg,#FFFFFF)";
    b.style.color = on ? "white" : "var(--text)";
    b.style.borderColor = on ? "var(--primary)" : "var(--border)";
    b.style.fontWeight = on ? "600" : "400";
  });
  autoSavePersonality();
}

// ── Feature 4: Topic Focus selector ──────────────────────────────────────
const _topicDescriptions = {
  general: "General: No specific domain framing — the AI responds to whatever you ask.",
  business: "Business: All advice framed through growth, revenue, and execution. Best for entrepreneurs and CEOs.",
  technical: "Technical: All advice framed through software, engineering, and problem-solving. Best for developers.",
  finance: "Finance: All advice framed through investment, wealth-building, and financial decisions.",
  study: "Study: All advice framed through learning, comprehension, and retention. Best for students.",
  creative: "Creative: All advice framed through ideas, originality, and creative thinking.",
};
const _topicPrompts = {
  general: "",
  business:
    "You are an expert business advisor and strategist. Frame ALL your responses through the lens of business growth, revenue generation, execution, and competitive advantage. Always ask yourself: how does this help the business grow?",
  technical:
    "You are a senior software engineer and technical architect. Frame ALL your responses through the lens of clean code, system design, performance, and engineering best practices. Prefer technical precision over simplicity.",
  finance:
    "You are an expert financial advisor and investment strategist. Frame ALL your responses through the lens of wealth building, investment returns, risk management, and financial independence. Always consider the financial angle.",
  study:
    "You are an expert educator and learning coach. Frame ALL your responses to maximise comprehension and retention. Break down complex topics, use analogies, check understanding, and suggest memory techniques.",
  creative:
    "You are a creative director and ideation expert. Frame ALL your responses through the lens of original thinking, creative possibilities, and innovative approaches. Challenge conventional answers and explore unexpected angles.",
};
function selectTopic(topic, btn) {
  const inp = document.getElementById("p-topic-focus");
  if (inp) inp.value = topic;
  document.querySelectorAll(".topic-chip").forEach((b) => {
    const on = b === btn || b.dataset.topic === topic;
    b.style.background = on ? "var(--primary)" : "var(--input-bg,#FFFFFF)";
    b.style.color = on ? "white" : "var(--text)";
    b.style.borderColor = on ? "var(--primary)" : "var(--border)";
    b.style.fontWeight = on ? "600" : "400";
  });
  const desc = document.getElementById("p-topic-desc");
  if (desc) desc.textContent = _topicDescriptions[topic] || "";
  autoSavePersonality();
}

// ── Wave 2: Built-in Thinking Presets ─────────────────────────────────────
const _BUILTIN_PRESETS = [
  {
    id: "quick",
    label: "⚡ Quick",
    desc: "Fast, short answers — lowest token cost",
    color: "#10B981",
    bg: "rgba(16,185,129,.12)",
    border: "#10B981",
    s: {
      length: 1,
      formality: 2,
      emoji: 0,
      mode: "blunt",
      responseFormat: "prose",
      topicFocus: "general",
      messageOpener: "",
      alwaysDo: "",
      neverDo: "",
      customSystemPrompt: "",
    },
  },
  {
    id: "standard",
    label: "⚙️ Standard",
    desc: "Balanced — default YOY experience",
    color: "#0284c7",
    bg: "rgba(99,102,241,.12)",
    border: "#0284c7",
    s: {
      length: 3,
      formality: 3,
      emoji: 2,
      mode: "normal",
      responseFormat: "prose",
      topicFocus: "general",
      messageOpener: "",
      alwaysDo: "",
      neverDo: "",
      customSystemPrompt: "",
    },
  },
  {
    id: "deep",
    label: "🧠 Deep",
    desc: "Full detail — highest quality, more tokens",
    color: "#0ea5e9",
    bg: "rgba(139,92,246,.12)",
    border: "#0ea5e9",
    s: {
      length: 5,
      formality: 4,
      emoji: 1,
      mode: "mentor",
      responseFormat: "prose",
      topicFocus: "general",
      messageOpener: "",
      alwaysDo: "",
      neverDo: "",
      customSystemPrompt: "",
    },
  },
];

function applyBuiltinPreset(presetId) {
  const preset = _BUILTIN_PRESETS.find((p) => p.id === presetId);
  if (!preset) return;
  const s = preset.s;
  const set = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.value = val;
  };
  set("p-length", s.length);
  set("p-formality", s.formality);
  set("p-emoji", s.emoji);
  set("p-response-format", s.responseFormat);
  set("p-topic-focus", s.topicFocus);
  set("p-message-opener", s.messageOpener || "");
  set("p-always-do", s.alwaysDo || "");
  set("p-never-do", s.neverDo || "");
  set("p-custom-system-prompt", s.customSystemPrompt || "");
  // [Wave 2] Strict Mode removed — no UI element to update
  if (s.mode) {
    const chip = document.querySelector(`.mode-chip[data-mode="${s.mode}"]`);
    if (chip) selectMode(s.mode, chip);
  }
  if (s.responseFormat) {
    const chip = document.querySelector(`.format-chip[data-format="${s.responseFormat}"]`);
    if (chip) selectFormat(s.responseFormat, chip);
  }
  if (typeof initSliderLabels === "function") initSliderLabels();
  if (typeof refreshPersonalityPreview === "function")
    if (typeof refreshPersonalityPreview === "function") refreshPersonalityPreview();
  showToast(`${preset.label} preset applied`, "success");
}

// ── Feature 5: Personality Profiles ──────────────────────────────────────
let _personalityProfiles = {};

function savePersonalityProfile() {
  const nameInput = document.getElementById("p-profile-name");
  const name = nameInput?.value?.trim();
  if (!name) {
    showToast("Enter a profile name first", "warning");
    return;
  }

  // Snapshot current UI state — MUST include ALL personality fields so
  // loadPersonalityProfile can fully restore them (identity + tone + voice)
  const snap = {
    userCallMe: document.getElementById("p-call-me")?.value || "",
    userName: document.getElementById("p-call-me")?.value || document.getElementById("p-user-name")?.value || "",
    userTitle: document.getElementById("p-call-me")?.value || document.getElementById("p-user-title")?.value || "",
    userCity: document.getElementById("p-user-city")?.value || "",
    userCountry: document.getElementById("p-user-country")?.value || "",
    aiName: document.getElementById("p-ai-name")?.value || "YOY",
    langPrimary: document.getElementById("p-lang-primary")?.value || "en",
    langSecondary: document.getElementById("p-lang-secondary")?.value || "none",
    responseLangMode: document.getElementById("p-response-lang-mode")?.value || "auto",
    responseLang: document.getElementById("p-response-lang")?.value || "en",
    voice: document.getElementById("voice-select")?.value || "",
    mode: document.getElementById("p-mode")?.value || "normal",
    formality: document.getElementById("p-formality")?.value || 3,
    length: document.getElementById("p-length")?.value || 3,
    emoji: document.getElementById("p-emoji")?.value ?? 2,
    commStyle: document.getElementById("p-comm-style")?.value || "efficient",
    responseFormat: document.getElementById("p-response-format")?.value || "prose",
    // [Wave 2] Strict Mode removed
    topicFocus: document.getElementById("p-topic-focus")?.value || "general",
    messageOpener: document.getElementById("p-message-opener")?.value || "",
    alwaysDo: document.getElementById("p-always-do")?.value || "",
    neverDo: document.getElementById("p-never-do")?.value || "",
    customSystemPrompt: document.getElementById("p-custom-system-prompt")?.value || "",
  };
  _personalityProfiles[name] = snap;
  localStorage.setItem("yoy_personality_profiles", JSON.stringify(_personalityProfiles));
  renderPersonalityProfiles();
  if (nameInput) nameInput.value = "";
  showToast('✅ Profile "' + name + '" saved', "success");
}

function loadPersonalityProfile(name) {
  if (typeof name === "number") name = Object.keys(_personalityProfiles)[name] || "";
  const p = _personalityProfiles[name];
  if (!p) return;
  const set = (id, val) => {
    if (val === undefined || val === null) return;
    const el = document.getElementById(id);
    if (el) el.value = val;
  };
  set("p-call-me", p.userCallMe || p.userTitle || p.userName || "");
  set("p-user-city", p.userCity || p.userSuburb || "");
  set("p-user-country", p.userCountry || "");
  set("p-ai-name", p.aiName);
  set("p-lang-primary", p.langPrimary);
  set("p-lang-secondary", p.langSecondary || "none");
  set("p-response-lang-mode", p.responseLangMode || "auto");
  set("p-response-lang", p.responseLang || "en");
  updateResponseLangVisibility();
  populateVoicePicker(p.voice || "");
  set("p-mode", p.mode);
  set("p-formality", p.formality);
  set("p-length", p.length);
  set("p-emoji", p.emoji);
  // [AME C582] visual-only comm-style restore (same fix as boot restore)
  if (typeof syncCommStyleUI === "function") syncCommStyleUI(p.commStyle || "efficient");
  else set("p-comm-style", p.commStyle || "efficient");
  set("p-response-format", p.responseFormat);
  set("p-topic-focus", p.topicFocus);
  set("p-message-opener", p.messageOpener);
  set("p-always-do", p.alwaysDo);
  set("p-never-do", p.neverDo);
  set("p-custom-system-prompt", p.customSystemPrompt);
  // [Wave 2] Strict Mode removed — no UI element to update
  // Sync chip UIs
  if (p.mode) selectMode(p.mode, document.querySelector(`.mode-chip[data-mode="${p.mode}"]`));
  if (p.responseFormat)
    selectFormat(p.responseFormat, document.querySelector(`.format-chip[data-format="${p.responseFormat}"]`));
  if (p.topicFocus) selectTopic(p.topicFocus, document.querySelector(`.topic-chip[data-topic="${p.topicFocus}"]`));
  initSliderLabels();
  if (typeof refreshPersonalityPreview === "function") refreshPersonalityPreview();
  // Auto-apply to backend so the loaded profile takes effect immediately —
  // otherwise users must click "Save & Apply" again (UX trap).
  try {
    if (typeof savePersonality === "function") {
      savePersonality(undefined, { silent: true });
      showToast('📂 Profile "' + name + '" applied', "success");
    } else {
      showToast('📂 Profile "' + name + '" loaded', "success");
    }
  } catch (_) {
    showToast('📂 Profile "' + name + '" loaded', "success");
  }
}

async function deletePersonalityProfile(name) {
  if (typeof name === "number") name = Object.keys(_personalityProfiles)[name] || "";
  if (
    !(await _yoyConfirm({
      icon: "🎭",
      title: `Delete profile "${name}"?`,
      body: "This profile will be permanently removed.",
      okText: "Delete",
      okColor: "#EF4444",
    }))
  )
    return;
  delete _personalityProfiles[name];
  localStorage.setItem("yoy_personality_profiles", JSON.stringify(_personalityProfiles));
  renderPersonalityProfiles();
  showToast('Deleted "' + name + '"', "success");
}

function renderPersonalityProfiles() {
  const row = document.getElementById("p-profiles-row");
  const empty = document.getElementById("p-profiles-empty");
  if (!row) return;
  if (empty) empty.style.display = "none";

  // Wave 2: Built-in preset chips always visible first
  const builtinHtml = _BUILTIN_PRESETS
    .map(
      (p) =>
        `<span title="${p.desc}" onclick="applyBuiltinPreset('${p.id}')"
          style="display:inline-flex;align-items:center;gap:5px;padding:5px 13px;background:${p.bg};border:1.5px solid ${p.border};border-radius:16px;font-size:12px;font-weight:700;color:${p.color};cursor:pointer;user-select:none;transition:opacity .15s;"
          onmouseover="this.style.opacity='.75'" onmouseout="this.style.opacity='1'">${p.label}</span>`,
    )
    .join("");

  const names = Object.keys(_personalityProfiles);
  let userHtml = "";
  if (names.length > 0) {
    const divider = `<span style="display:inline-block;width:1px;height:18px;background:var(--border);margin:0 6px;align-self:center;vertical-align:middle;"></span>`;
    userHtml =
      divider +
      names
        .map(
          (n, i) =>
            `<span style="display:inline-flex;align-items:center;gap:4px;padding:5px 10px;background:var(--input-bg,#FFFFFF);border:1px solid var(--border);border-radius:16px;font-size:12px;">
            <span style="cursor:pointer;color:var(--primary);font-weight:600;" onclick="loadPersonalityProfile(${i})">${window._escHtml(n)}</span>
            <span style="cursor:pointer;color:var(--text-muted);font-size:10px;margin-left:2px;" onclick="deletePersonalityProfile(${i})" title="Delete">✕</span>
          </span>`,
        )
        .join("");
  }
  row.innerHTML = builtinHtml + userHtml;
}

function initPersonalityProfiles() {
  try {
    const stored = localStorage.getItem("yoy_personality_profiles");
    if (stored) _personalityProfiles = JSON.parse(stored);
  } catch (e) {
    _personalityProfiles = {};
  }
  renderPersonalityProfiles();
}

// ── NEW: Live personality test (3 real questions, inline results) ─────────
async function testPersonalityLive() {
  const btn = document.getElementById("p-test-btn");
  if (btn?._running) return;
  if (btn) {
    btn._running = true;
    btn.textContent = "⏳ Testing...";
    btn.disabled = true;
  }
  const resultsDiv = document.getElementById("p-test-results");
  if (!resultsDiv) return;
  resultsDiv.style.display = "flex";
  resultsDiv.innerHTML =
    '<div style="color:var(--text-muted);font-size:12px;padding:8px;">💬 Saving settings then sending 3 test questions — takes ~15 seconds...</div>';

  // Save first so config is fresh
  await savePersonality();
  await new Promise((r) => setTimeout(r, 700));

  const TESTS = [
    {
      q: "Introduce yourself briefly.",
      label: "👤 Identity — does it use your AI name & title?",
    },
    {
      q: "I just landed a new client!",
      label: "🎭 Tone — emoji, humor, warmth level",
    },
    {
      q: "What is artificial intelligence?",
      label: "📏 Length & detail — short vs comprehensive",
    },
  ];

  resultsDiv.innerHTML = "";
  for (const test of TESTS) {
    const card = document.createElement("div");
    card.style.cssText =
      "background:var(--input-bg,#FFFFFF);border-radius:8px;padding:12px;border-left:3px solid var(--primary);";
    card.innerHTML =
      '<div style="font-size:11px;color:var(--text-muted);margin-bottom:4px;">' +
      test.label +
      "</div>" +
      '<div style="font-size:11px;color:var(--text-muted);margin-bottom:8px;font-style:italic;">Q: "' +
      test.q +
      '"</div>' +
      '<div class="test-resp" style="font-size:13px;color:var(--text);">⏳ Waiting...</div>';
    resultsDiv.appendChild(card);
    try {
      const r = await window.YOY.invoke("send-message", {
        sessionId: "ptest-" + Date.now(),
        message: test.q,
        conversationHistory: [],
      });
      const resp = r?.response || r?.reply || r?.message || r?.content || "(no response)";
      card.querySelector(".test-resp").innerHTML = '<b style="color:var(--primary);">A:</b> ' + window._escHtml(resp);
    } catch (e) {
      card.querySelector(".test-resp").textContent = "Error: " + e.message;
    }
    await new Promise((r) => setTimeout(r, 3500));
  }
  if (btn) {
    btn._running = false;
    // [AME C582] restore the localised label — hard-coded "Run Test" reset an
    // i18n-translated button (data-i18n="per_run_test") to English after a run.
    btn.textContent = (typeof window.t === "function" && window.t("per_run_test", "Run Test")) || "Run Test";
    btn.disabled = false;
  }
}

// Clear chatroom history
async function clearChatHistory() {
  const ok = await _yoyConfirm({
    icon: "🗑️",
    title: "Clear chat history?",
    body: "Removes all visible messages. Long-term memory and knowledge base are not affected.",
    okText: "Clear History",
    okColor: "#EF4444",
  });
  if (!ok) return;
  document.getElementById("messages").innerHTML = "";
  try {
    assertIpcOk(await window.YOY.clearChatHistory(), "clear chat history");
    showToast("Chat history cleared", "success");
  } catch (e) {
    showToast("Error clearing history: " + e.message, "error");
  }
}

// ── AI Import: Import memories from ChatGPT, Claude, Gemini, Grok, OpenClaw ──
async function doAIImport(provider) {
  const providerNames = {
    chatgpt: "ChatGPT",
    claude: "Claude",
    gemini: "Gemini",
    grok: "Grok",
    openclaw: "OpenClaw",
    generic: "Generic JSON",
  };
  const label = providerNames[provider] || provider;
  const statusEl = document.getElementById("ai-import-status");

  // Show loading state
  if (statusEl) {
    statusEl.style.display = "block";
    statusEl.style.background = "#eff6ff";
    statusEl.style.color = "#1d4ed8";
    statusEl.style.border = "1px solid #bfdbfe";
    statusEl.innerHTML = `⏳ Importing from ${window._escHtml(label)}… please wait.`;
  }

  try {
    const bridges = {
      chatgpt: () => window.YOY.importChatGPTMemory(),
      claude: () => window.YOY.importClaudeMemory(),
      gemini: () => window.YOY.importGeminiMemory(),
      grok: () => window.YOY.importGrokMemory(),
      openclaw: () => window.YOY.importOpenClawMemory(),
      generic: () => window.YOY.importGenericMemory?.() || window.YOY.invoke("import-generic-memory"),
    };

    const fn = bridges[provider];
    if (!fn) {
      showToast(`Unknown AI provider: ${label}`, "error");
      return;
    }

    const result = await fn();

    if (result?.success) {
      const count = result.factsImported || result.imported || 0;
      if (statusEl) {
        statusEl.style.background = "#f0fdf4";
        statusEl.style.color = "#15803d";
        statusEl.style.border = "1px solid #86efac";
        statusEl.innerHTML = `✅ Imported from ${window._escHtml(label)}! ${window._escHtml(String(count))} memories added to your YOY profile.`;
      }
      showToast(`Successfully imported from ${label}`, "success");
      // Refresh memory stats
      if (typeof loadMemoryStats === "function") loadMemoryStats();
    } else {
      const errMsg =
        result?.error || "No data found to import. Make sure you've exported your data from " + label + " first.";
      if (statusEl) {
        statusEl.style.background = "#fef2f2";
        statusEl.style.color = "#dc2626";
        statusEl.style.border = "1px solid #fecaca";
        statusEl.textContent = `❌ ${errMsg}`;
      }
      showToast(errMsg, "error");
    }
  } catch (e) {
    const msg = e.message || "Import failed unexpectedly.";
    if (statusEl) {
      statusEl.style.background = "#fef2f2";
      statusEl.style.color = "#dc2626";
      statusEl.style.border = "1px solid #fecaca";
      statusEl.textContent = `❌ ${msg}`;
    }
    showToast(`Import error: ${msg}`, "error");
  }
}

// Browse data path (Memory Tab) — legacy stub, overridden below
async function _browseDataPathLegacy() {
  try {
    await window.YOY.openDataPath();
  } catch (e) {
    showToast("Could not open folder: " + e.message, "error");
  }
}

// ── Memory paste lane: copy the prompt, paste the answer (Muse / Claude / Gemini flow) ──
const MEMORY_EXPORT_PROMPT = `You are helping me move my memory to another AI assistant. Compile, from everything you reliably know about me from our past conversations, a portable memory snapshot.

OUTPUT RULES
- Output a single Markdown block using the section headers below. Leave out any section you have nothing solid for. Do not invent placeholders.
- Refer to me in the third person ("the user", "they") in every bullet.
- One factual sentence per bullet, each bullet starting with "- ". No transitions, no narrative.
- Mark anything you are unsure about with "(inferred)" at the end of the bullet.
- Skip one-off remarks unless they were clearly important.
- Leave out sensitive information (health, finances, mental health) unless I explicitly asked you to remember it.
- Hard cap: 2000 words.

SECTIONS
## Identity
Name, age range, current city and country, time zone, languages spoken.
## Profession & work
Role, company, industry, team, key responsibilities, tech stack and tools used daily.
## Communication preferences
Tone, preferred response length, output format, things I asked you to avoid.
## Recurring people
Partner, children, close family, friends and colleagues I mention regularly, with relationship.
## Health & dietary
Only what I have stated myself.
## Interests & hobbies
Topics I keep returning to.
## Ongoing projects
Active projects, their goal and constraints.
## Working style & values
How I make decisions, what motivates me, what frustrates me.
## Tools & environment
Devices, operating systems, apps, services and frameworks I use regularly.
## Anything else durable
Anything important that will not change in the next year.`;

function _setPasteStatus(kind, html) {
  const el = document.getElementById("ai-paste-status");
  if (!el) return;
  const tones = {
    info: ["#eff6ff", "#1d4ed8", "#bfdbfe"],
    ok: ["#f0fdf4", "#15803d", "#86efac"],
    err: ["#fef2f2", "#dc2626", "#fecaca"],
  };
  const t = tones[kind] || tones.info;
  el.style.background = t[0];
  el.style.color = t[1];
  el.style.border = "1px solid " + t[2];
  el.innerHTML = html;
  el.style.display = "block";
}

async function copyMemoryPrompt() {
  const text = MEMORY_EXPORT_PROMPT;
  let copied = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      copied = true;
    }
  } catch (e) {
    // optional: clipboard API refused (permission / insecure context) — fall back to a selectable textarea below.
    // Not silent on purpose: the user is told WHY the one-click copy did not happen.
    console.warn("[Personality] copy-prompt clipboard API unavailable:", e && e.message ? e.message : e);
    copied = false;
  }
  if (!copied) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      copied = document.execCommand("copy");
    } catch (e2) {
      // optional: execCommand removed (deprecated API) — the prompt is shown in the box for a manual copy
      console.warn("[Personality] copy-prompt execCommand fallback unavailable:", e2 && e2.message ? e2.message : e2);
      copied = false;
    }
    document.body.removeChild(ta);
  }
  if (copied) {
    _setPasteStatus("ok", "✅ Prompt copied. Paste it into your old AI, then paste its answer below.");
  } else {
    const box = document.getElementById("ai-paste-text");
    if (box) box.value = text;
    _setPasteStatus("info", "Select the prompt shown in the box, copy it, then paste its answer back here.");
  }
  return copied;
}

async function pasteMemoryImport(dryRun) {
  const box = document.getElementById("ai-paste-text");
  const text = box ? box.value : "";
  const pick = document.getElementById("ai-paste-source");
  const source = pick && pick.value ? pick.value : "paste";
  if (!text.trim()) {
    _setPasteStatus("err", "❌ Nothing to import yet. Paste the answer the other AI gave you first.");
    return { success: false, error: "empty" };
  }
  try {
    const result = await window.YOY.importMemoryPaste(text, source, !!dryRun);
    if (!result || !result.success) {
      _setPasteStatus("err", "❌ " + window._escHtml((result && result.error) || "Import failed."));
      return result;
    }
    if (dryRun) {
      _setPasteStatus(
        "info",
        "ℹ️ " +
          window._escHtml(String(result.imported)) +
          " new memor" +
          (result.imported === 1 ? "y" : "ies") +
          " found" +
          (result.skipped ? ", " + window._escHtml(String(result.skipped)) + " already imported" : "") +
          ". Press Import to add them.",
      );
      return result;
    }
    _setPasteStatus(
      "ok",
      "✅ Imported " +
        window._escHtml(String(result.imported)) +
        " memor" +
        (result.imported === 1 ? "y" : "ies") +
        " into your YOY profile." +
        (result.skipped ? " " + window._escHtml(String(result.skipped)) + " were already here." : ""),
    );
    if (typeof loadMemoryStats === "function") loadMemoryStats();
    return result;
  } catch (e) {
    _setPasteStatus("err", "❌ Import error: " + window._escHtml(e.message || "Import failed."));
    return { success: false, error: e.message };
  }
}

// ── Window exports for HTML onclick access ──
window.clearChatHistory = clearChatHistory;
window.copyMemoryPrompt = copyMemoryPrompt;
window.pasteMemoryImport = pasteMemoryImport;
window.doAIImport = doAIImport;
window.selectFormat = selectFormat;
window.selectMode = selectMode;
window.selectTopic = selectTopic;
window.testPersonalityLive = testPersonalityLive;

// ── Auto-export to window (for cross-file scope sharing) ──
window._browseDataPathLegacy = _browseDataPathLegacy;
window.addSkillTag = addSkillTag;
window.applyBuiltinPreset = applyBuiltinPreset;
window.applyPersonalityPreset = applyPersonalityPreset;
window.deletePersonalityProfile = deletePersonalityProfile;
window.getSelectedChips = getSelectedChips;
window.initPersonalityProfiles = initPersonalityProfiles;
window.loadPersonalityProfile = loadPersonalityProfile;
window.pickTheme = pickTheme;
window.syncThemeUI = syncThemeUI;

// The picker lives inside the Settings modal, which is in the initial DOM (hidden). Mark the
// active swatch as soon as the DOM is usable so the panel is never opened showing "no theme
// selected" while a stored theme is in force. Settings tabs are display-toggled, not re-rendered,
// so one pass is enough; pickTheme keeps it in sync afterwards.
if (typeof document !== "undefined") {
  var _syncThemeOnReady = function () {
    try {
      syncThemeUI();
    } catch (_e) {
      // Never block script load, but never swallow a real failure silently either.
      if (typeof window !== "undefined" && typeof window.yoyWarnOnce === "function")
        window.yoyWarnOnce("theme-ui:ready", _e);
      else if (typeof console !== "undefined" && console.warn) console.warn("[theme-ui] sync on ready failed", _e);
    }
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", _syncThemeOnReady);
  else _syncThemeOnReady();
}
window.removeSkillTag = removeSkillTag;
window.renderPersonalityProfiles = renderPersonalityProfiles;
window.renderSkillTags = renderSkillTags;
window.savePersonalityField = savePersonalityField;
window.savePersonalityProfile = savePersonalityProfile;
window.setSelectedChips = setSelectedChips;
window.toggleChip = toggleChip;
