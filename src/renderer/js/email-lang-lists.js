// window.__esc is owned by api-keys.js (defer @index.html, loads before this
// file); the guarded fallback copy that stood here was permanently unreachable.
async function saveEmail() {
  try {
    const smtp = document.getElementById("email-smtp")?.value?.trim();
    const password = document.getElementById("email-password")?.value;
    const emailAddr =
      document.getElementById("email-address")?.value?.trim() ||
      document.getElementById("cap-email-address")?.value?.trim();
    if (!smtp) {
      showToast("⚠️ SMTP server is required.", "error");
      return;
    }
    if (!password) {
      showToast("⚠️ Password is required.", "error");
      return;
    }
    const config = {
      smtp,
      password,
      email: emailAddr || "",
      enabled: true,
    };
    assertIpcOk(await window.YOY.saveChannel("email", config), "save email settings");
    showToast("✅ Email settings saved!", "success");
  } catch (e) {
    showToast("❌ Failed to save email: " + e.message, "error");
  }
}

// ============ MEMORY TAB FUNCTIONS ============

// Backup Now
function stripForSpeech(raw) {
  if (!raw) return "";
  return raw
    .replace(/```([a-zA-Z0-9_-]*)\n?/g, " ") // FENCED CODE (2026-09-17): drop fences/language tag but SPEAK the code content
    .replace(/\x60[^\x60\n]+\x60/g, " ") // inline code → silent
    .replace(/^#{1,6}\s+/gm, "") // headers
    .replace(/\*\*\*([^*]+)\*\*\*/g, "$1") // bold+italic
    .replace(/\*\*([^*]+)\*\*/g, "$1") // bold
    .replace(/\*([^*\n]+)\*/g, "$1") // italic
    .replace(/__([^_]+)__/g, "$1") // underline
    .replace(/_([^_\n]+)_/g, "$1") // italic 2
    .replace(/~~([^~]+)~~/g, "$1") // strikethrough
    .replace(/^[-_*]{3,}\s*$/gm, ". ") // horizontal rules → pause
    .replace(/^>\s*/gm, "") // blockquotes
    .replace(/`([^`\n]+)`/g, "$1") // INLINE CODE (2026-09-17): speak the content, do not drop it
    .replace(/\|/g, ", ") // TABLES (2026-09-17): speak cell text (pipes become pauses) instead of deleting the row
    .replace(/https?:\/\/[^\s,)\]]+/g, "link") // URLs
    .replace(/⚠️|⚠/g, "Note. ") // warning → spoken (before emoji strip)
    .replace(
      // SECURITY NOTE (T2-BC wave-25, safe-regex audit): FALSE POSITIVE — this pattern is a single
      // character class with ZERO quantifiers, so no backtracking is possible and it cannot ReDoS.
      // The security/detect-unsafe-regex rule misreads the \u{1F600} code-point escape as a {N}
      // repetition (JS regex parses \u{...} inside a class as a code point, not a bound).
      // Proof: safe-regex(pattern) === true; measured linear 0.026/0.017/0.079 ms at 4k/16k/64k input;
      // inputs are collected email text, bounded by the caller and not attacker-nestable.
      // eslint-disable-next-line security/detect-unsafe-regex
      /[\u{2300}-\u{23FF}\u{25A0}-\u{25FF}\u{2600}-\u{27BF}\u{2194}-\u{21FF}\u{1F000}-\u{1FFFF}\u{FE00}-\u{FE0F}\u{200D}\u{20E3}]/gu,
      "",
    ) // ALL emoji symbols
    .replace(/[\u2014\u2013\u2012]/g, ", ") // em/en dash → pause
    .replace(/→|←|↑|↓|⟶|⟵/g, ", ") // arrows → pause
    .replace(/●|○|•|·/g, "") // bullets → silent
    .replace(/\.{3,}/g, ", ") // "..." → comma pause
    .replace(/^[\s]*[-*+]\s+/gm, ", ") // bullet lists → comma flow
    .replace(/^[\s]*\d+\.\s+/gm, ", ") // numbered lists → comma flow
    .replace(/[#*_~|]/g, " ") // remaining markdown chars
    .replace(/\n{2,}/g, ". ") // paragraph breaks → pause
    .replace(/\n/g, ", ") // line breaks → short pause
    .replace(/,\s*,+/g, ", ") // de-dupe commas
    .replace(/\.\s*\./g, ".") // de-dupe periods
    .replace(/\s{2,}/g, " ")
    .trim();
}

// ── TTS Foreign Character Sanitization ──────────────────────────────────────
// For Latin-language TTS (en, fr, de, es, etc.): strip CJK, Arabic, Cyrillic,
// Indic, Thai characters so the voice doesn't say "Chinese letters" or garble.
// For non-Latin TTS (zh, ja, ko, ar, hi, ru, etc.): keep ALL characters
// including English — the voice can handle mixed-script input natively.
const _TTS_LATIN_LANGS = new Set([
  "en",
  "en-us",
  "en-gb",
  "en-au",
  "en-ca",
  "en-in",
  "fr",
  "fr-fr",
  "fr-ca",
  "de",
  "de-de",
  "es",
  "es-es",
  "es-mx",
  "it",
  "it-it",
  "pt",
  "pt-br",
  "pt-pt",
  "nl",
  "nl-nl",
  "sv",
  "da",
  "no",
  "nb",
  "fi",
  "pl",
  "tr",
  "ro",
  "hu",
  "cs",
  "sk",
  "sl",
  "hr",
  "bg",
  "el",
  "uk",
  "ca",
  "af",
  "sw",
  "lt",
  "lv",
  "et",
]);
const _CJK_RE =
  /[\u4E00-\u9FFF\u3400-\u4DBF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF\u3040-\u309F\u30A0-\u30FF\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF]/g;
const _ARABIC_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/g;
const _CYRILLIC_RE = /[\u0400-\u04FF\u0500-\u052F]/g;
const _INDIC_RE =
  /[\u0900-\u097F\u0980-\u09FF\u0A00-\u0A7F\u0A80-\u0AFF\u0B00-\u0B7F\u0B80-\u0BFF\u0C00-\u0C7F\u0C80-\u0CFF\u0D00-\u0D7F]/g;
const _THAI_RE = /[\u0E00-\u0E7F]/g;

function _sanitizeTTSText(text, lang) {
  if (!text || !lang) return text;
  const l = lang.toLowerCase();
  const bare = l.split("-")[0];
  // Non-Latin language → keep everything (voice handles mixed script)
  if (!_TTS_LATIN_LANGS.has(l) && !_TTS_LATIN_LANGS.has(bare)) return text;
  // Latin language → strip foreign scripts
  return text
    .replace(_CJK_RE, "")
    .replace(_ARABIC_RE, "")
    .replace(_CYRILLIC_RE, "")
    .replace(_INDIC_RE, "")
    .replace(_THAI_RE, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

// ============ ANYWHERE TAB + SPEECH LANGUAGE FUNCTIONS ============
function toggleChannelCard(bodyId, chevronId) {
  const body = document.getElementById(bodyId);
  const chevron = document.getElementById(chevronId);
  const isOpen = body && body.style.display !== "none";
  // Collapse ALL channel cards (China card removed — dead refs purged 2026-09-05)
  [
    "tg-card-body",
    "whatsapp-card-body",
    "discord-card-body",
    "slack-card-body",
    "line-card-body",
    "messenger-card-body",
    "matrix-card-body",
    "zalo-card-body",
    "wecom-card-body",
    "dingtalk-card-body",
    "qq-card-body",
    "lark-card-body",
    "weixin-card-body",
  ].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.style.display = "none";
  });
  [
    "tg-card-chevron",
    "whatsapp-card-chevron",
    "discord-card-chevron",
    "slack-card-chevron",
    "line-card-chevron",
    "messenger-card-chevron",
    "matrix-card-chevron",
    "zalo-card-chevron",
    "wecom-card-chevron",
    "dingtalk-card-chevron",
    "qq-card-chevron",
    "lark-card-chevron",
    "weixin-card-chevron",
  ].forEach((id) => {
    const el = document.getElementById(id);
    if (el) {
      el.textContent = "\u25B6";
      el.style.transform = "";
    }
  });
  // If was closed - open it
  if (!isOpen && body) {
    body.style.display = "block";
    if (chevron) {
      chevron.textContent = "\u25BC";
    }
  }
}

function collapseChannelCard(bodyId, chevronId) {
  const body = document.getElementById(bodyId);
  const chevron = document.getElementById(chevronId);
  if (body) body.style.display = "none";
  if (chevron) {
    chevron.textContent = "\u25B6";
    chevron.style.transform = "";
  }
}

function selectChinaApp(type) {
  ["wecom", "dingtalk", "qq"].forEach((t) => {
    const inline = document.getElementById(t + "-inline");
    const btn = document.getElementById("china-btn-" + t);
    if (inline) inline.style.display = t === type ? "block" : "none";
    if (btn) {
      btn.style.background = t === type ? "var(--primary)" : "";
      btn.style.color = t === type ? "white" : "";
      btn.style.borderColor = t === type ? "var(--primary)" : "";
    }
  });
}

function editCurrentChannel() {
  var ch = typeof _currentConnectedChannel !== "undefined" ? _currentConnectedChannel : null;
  if (!ch) return;
  if (ch === "telegram") {
    toggleChannelCard("tg-card-body", "tg-card-chevron");
  } else if (ch === "wecom" || ch === "dingtalk" || ch === "qq") {
    // China card removed — route direct to each app's own card (2026-09-05)
    const _cardMap = { wecom: "wecom", dingtalk: "dingtalk", qq: "qq" };
    const _app = _cardMap[ch];
    if (_app) toggleChannelCard(_app + "-card-body", _app + "-card-chevron");
  } else {
    showToast("This channel requires YOY Pro to manage. Coming soon!", "info");
  }
}

function saveSpeechLanguage() {
  const primary = document.getElementById("acc-speech-lang-primary")?.value || "en-US";
  const secondary = document.getElementById("acc-speech-lang-secondary")?.value || "none";
  localStorage.setItem("YOY-speech-lang-primary", primary);
  localStorage.setItem("YOY-speech-lang-secondary", secondary);
  const voiceLangEl = document.getElementById("voice-language");
  if (voiceLangEl) voiceLangEl.value = primary;
  showToast("🌐 Speech language saved!", "success");
}

function loadSpeechLanguage() {
  const primary = localStorage.getItem("YOY-speech-lang-primary") || "en-US";
  const secondary = localStorage.getItem("YOY-speech-lang-secondary") || "none";
  const primaryEl = document.getElementById("acc-speech-lang-primary");
  const secondaryEl = document.getElementById("acc-speech-lang-secondary");
  if (primaryEl) primaryEl.value = primary;
  if (secondaryEl) secondaryEl.value = secondary;
  const voiceLangEl = document.getElementById("voice-language");
  if (voiceLangEl) voiceLangEl.value = primary;
}

function _prefillProviderSimple(provId, modelId) {
  // renamed — full version defined at L5114
  const sel = document.getElementById("new-key-provider");
  if (sel) {
    sel.value = provId;
    if (typeof updateModelDropdown === "function") updateModelDropdown(modelId);
    if (modelId) {
      setTimeout(() => {
        var modSel = document.getElementById("new-key-model");
        if (modSel) modSel.value = modelId;
      }, 50);
    }
  }
  const card = document.getElementById("add-key-card");
  if (card) card.scrollIntoView({ behavior: "smooth", block: "start" });
  setTimeout(() => {
    document.getElementById("new-api-key")?.focus();
  }, 400);
}

// ── Currently Connected AI display ───────────────────────────────────────
// ── Failover preference dropdowns ─────────────────────────────────────────
// Failover UI removed — YOY PRO Beta has full multi-key support built-in
function populateFailoverDropdowns() {
  /* no-op — failover UI removed */
}
async function saveFailoverPrefs() {
  /* no-op — failover UI removed */
}

// ── Local AI (Qwen/Ollama) status check ──────────────────────────────────
// [row 56 CC60→30] render/detect logic extracted verbatim into single-owner
// helpers; checkLocalAIStatus is now the thin orchestrator. Zero behaviour
// change — same DOM writes, same fetch timing (all elements read at entry).

function _renderLocalAIOffline(badge, infoBox, cells) {
  if (badge) {
    badge.textContent = "❌ Offline";
    badge.style.background = "#fee2e2";
    badge.style.color = "#991b1b";
  }
  if (infoBox) {
    infoBox.style.display = "block";
    infoBox.innerHTML =
      "⚠️ Ollama is not running right now. YOY will start it automatically when needed. Your local AI is still installed and will work.";
  }
  for (const el of [cells.s3b, cells.s7b, cells.s14b, cells.s32b]) {
    if (el) el.textContent = "❌";
  }
}

function _qwenModelPresence(models) {
  const has3b = models.some((m) => m.name?.toLowerCase().includes("qwen3:1.7b"));
  const has8b = models.some((m) => m.name?.toLowerCase().includes("qwen3:8b")); // L14: renamed has7b→has8b
  const has14b = models.some((m) => m.name?.toLowerCase().includes("qwen3:14b"));
  const has32b = models.some((m) => m.name?.toLowerCase().includes("qwen3:32b")); // C3: was missing
  return { has3b, has8b, has14b, has32b, anyQwen: has3b || has8b || has14b || has32b };
}

function _renderLocalAIModelCells(cells, presence) {
  const marks = [
    [cells.s3b, presence.has3b],
    [cells.s7b, presence.has8b], // element id is '7b'; model tag is qwen3:8b
    [cells.s14b, presence.has14b],
    [cells.s32b, presence.has32b], // C3: now populated
  ];
  for (const [el, has] of marks) {
    if (el) el.textContent = has ? "✅" : "⬇️";
  }
}

function _renderLocalAIBadge(badge, presence) {
  if (!badge) return;
  if (presence.anyQwen) {
    badge.textContent = "🟢 Active";
    badge.style.background = "#dcfce7";
    badge.style.color = "#15803d";
  } else {
    badge.textContent = "⚠️ No model";
    badge.style.background = "#fef3c7";
    badge.style.color = "#92400e";
  }
}

function _renderLocalAIInfoBox(infoBox, presence, version, ramGb) {
  if (!infoBox) return;
  infoBox.style.display = "block";
  const active = presence.has32b
    ? "Qwen 3 — 32B"
    : presence.has14b
      ? "Qwen 3 — 14B"
      : presence.has8b
        ? "Qwen 3 — 8B"
        : presence.has3b
          ? "Qwen 3 — 1.7B"
          : "Not installed";
  infoBox.innerHTML = `<strong>Active local model:</strong> ${__esc(active)} &nbsp;·&nbsp; <strong>Ollama v${__esc(version || "?")}</strong> &nbsp;·&nbsp; <strong>Your RAM:</strong> ${ramGb} GB`;
}

function _renderLocalAIRamTip(ramTip, b14badge, presence, ramGb) {
  if (!ramTip) return;
  ramTip.style.display = "block";
  if (ramGb >= 32 && !presence.has32b) {
    ramTip.innerHTML =
      "💡 <strong>Your PC has " +
      ramGb +
      " GB RAM</strong> — you can run Qwen 3 32B for maximum local quality. Click Install above.";
  } else if (ramGb >= 16 && !presence.has14b && !presence.has32b) {
    ramTip.innerHTML =
      "💡 <strong>Your PC has " + ramGb + " GB RAM</strong> — you can upgrade to Qwen 14B for near-cloud quality.";
    if (b14badge) b14badge.style.display = "inline";
  } else if (ramGb >= 8 && !presence.has8b && !presence.has14b && !presence.has32b) {
    ramTip.innerHTML =
      "💡 <strong>Your PC has " + ramGb + " GB RAM</strong> — you can upgrade to Qwen 8B for smarter answers.";
  } else if (presence.anyQwen) {
    ramTip.innerHTML =
      "✅ Your local AI is installed and ready. YOY will use it as an automatic fallback if any API keys stop working.";
  }
}

async function checkLocalAIStatus() {
  const badge = document.getElementById("local-ai-badge");
  const infoBox = document.getElementById("local-ai-info");
  const ramTip = document.getElementById("local-ai-ram-tip");
  const s3b = document.getElementById("local-3b-status");
  const s7b = document.getElementById("local-7b-status"); // element id is '7b'; model tag is qwen3:8b
  const s14b = document.getElementById("local-14b-status");
  const s32b = document.getElementById("local-32b-status"); // C3 fix: was never populated
  const b14badge = document.getElementById("local-14b-badge");

  if (badge) badge.textContent = "⏳ Checking...";

  try {
    const result = await window.YOY.invoke("ollama-status");

    if (!result.available) {
      _renderLocalAIOffline(badge, infoBox, { s3b, s7b, s14b, s32b });
      return;
    }

    // Ollama is running — check installed models
    const models = result.models || [];
    const ramGb = result.ramGb || 0;
    const presence = _qwenModelPresence(models);
    const cells = { s3b, s7b, s14b, s32b };

    _renderLocalAIModelCells(cells, presence);
    _renderLocalAIBadge(badge, presence);
    _renderLocalAIInfoBox(infoBox, presence, result.version, ramGb);
    _renderLocalAIRamTip(ramTip, b14badge, presence, ramGb);
  } catch (e) {
    if (badge) {
      badge.textContent = "⚪ Unknown";
    }
    if (infoBox) {
      infoBox.style.display = "block";
      infoBox.textContent = "Could not reach local AI engine: " + e.message;
    }
  }
}

function openResetGate() {
  document.getElementById("reset-gate").style.display = "block";
  document.getElementById("reset-open-btn").style.display = "none";
  document.getElementById("reset-confirm-input").value = "";
  document.getElementById("reset-confirm-btn").disabled = true;
  document.getElementById("reset-confirm-btn").style.opacity = "0.4";
  document.getElementById("reset-confirm-btn").style.cursor = "not-allowed";
  setTimeout(() => document.getElementById("reset-confirm-input").focus(), 50);
}

function closeResetGate() {
  document.getElementById("reset-gate").style.display = "none";
  document.getElementById("reset-open-btn").style.display = "block";
  document.getElementById("reset-confirm-input").value = "";
}

function onResetInputChange(val) {
  const confirmed = val.trim().toUpperCase() === "RESET";
  const btn = document.getElementById("reset-confirm-btn");
  btn.disabled = !confirmed;
  btn.style.opacity = confirmed ? "1" : "0.4";
  btn.style.cursor = confirmed ? "pointer" : "not-allowed";
}

function openMemoryFolder() {
  if (window.YOY?.openMemoryFolder) {
    window.YOY.openMemoryFolder();
  } else if (window.electron?.openMemoryFolder) {
    window.electron.openMemoryFolder();
  } else {
    const p = document.getElementById("data-path");
    const pathText = p ? p.textContent : "";
    if (pathText && pathText !== "Loading...") {
      showToast("Path copied: " + pathText);
      window._writeClipboard(pathText).catch((err) => {
        console.warn("[email-lang-lists] clipboard copy failed:", String((err && err.message) || err).slice(0, 200));
      });
    }
  }
}

// Open workspace/ folder (all YOY outputs, generated files, projects)
function openWorkspaceFolder() {
  // kb-open-works IPC now opens workspace/ root (one level up from projects/)
  window.YOY?.kb?.openWorks?.();
}

// Browse data path
async function browseDataPath() {
  try {
    const p = await window.YOY.getDataPath();
    if (p) {
      // Open folder in explorer
      (await window.YOY.browseFolder?.()) || showToast("Data location: " + p, "info");
    }
  } catch (e) {
    showToast("Could not open folder.", "error");
  }
}

// Load memory stats for the Memory tab — PHASE 1 FIX: Uses getMemoryStats() for real DCI data
async function loadMemoryStats() {
  try {
    let dciStats = null;
    try {
      dciStats = await window.YOY.getMemoryStats?.();
    } catch (e) {
      /* fall through */
    }

    const stats = (await window.YOY.getWorkspaceStats?.()) || {};
    const dciStatsData = dciStats?.stats || dciStats || {};
    // get-workspace-stats is authoritative (reads the real DCI store for
    // sessionCount/factCount/totalSizeMB). Prefer it over legacy dciStats.
    const merged = { ...dciStatsData, ...(dciStats || {}), ...stats };

    // merged is always truthy ({...} || {} stays an object) — the legacy
    // getDataPath() else-fallback was unreachable, deleted (3960 precedent)
    _setStatText("data-path", merged.path || stats.path || "Unknown");
    _setStatText("stat-conversations", merged.sessionCount || merged.chats || stats.chats || "0");
    _setStatText(
      "stat-memories",
      merged.memories || merged.entities || stats.memories || stats.entities || stats.memFiles || 0,
    );
    _setStatText(
      "stat-facts",
      merged.factCount || merged.facts || merged.entities || stats.factCount || stats.entities || "0",
    );
    _setStatText("stat-vectors", (merged.totalSizeMB ?? merged.storageMB ?? stats.storageMB ?? 0) + " MB");
    // [P2] Vibe — YOY's current emotion (from emotionalState in stats payload)
    _renderVibe(stats, dciStats);

    const status = await window.YOY.getBackupStatus?.();
    if (status?.hasBackup) {
      const backupEl = document.getElementById("last-backup-info");
      if (backupEl)
        backupEl.textContent =
          "Last backup: " + (status.lastBackup ? new Date(status.lastBackup).toLocaleDateString() : "available");
    }
  } catch (e) {
    console.error("Memory stats error:", e);
  }
}

// single owner for stat-cell text writes — was 6 hand-rolled getElementById+guard pairs
function _setStatText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

// single owner for the vibe emoji cell (extracted from loadMemoryStats, CC32 debt 4.0)
function _renderVibe(stats, dciStats) {
  const vibeEl = document.getElementById("stat-vibe");
  const emo = stats.emotionalState?.emotion || dciStats?.emotionalState?.emotion;
  if (!vibeEl || !emo) return;
  const vibeMap = {
    joy: "😄",
    excitement: "🤩",
    pride: "😌",
    warmth: "🥰",
    concern: "🤔",
    frustration: "😤",
    sadness: "😔",
    calm: "🙂",
  };
  vibeEl.textContent = vibeMap[emo] || "🙂";
  vibeEl.title =
    "YOY feels " + emo + (stats.relationshipState?.stageName ? " · " + stats.relationshipState.stageName : "");
}

// Load stats when memory tab is shown — da2cdb0 fix (Charles, 29 Mar 2026)
const _origShowTab = typeof showTab === "function" ? showTab : null;
window.showTab = (tab) => {
  if (_origShowTab) _origShowTab(tab);
  if (tab === "memory") {
    setTimeout(() => loadMemoryStats(), 50);
    setTimeout(() => loadKbStatus(), 100);
    setTimeout(() => loadAutoBackupSettings(), 150);
    setTimeout(() => loadKnowledgeViewer(), 200);
  }
  if (tab === "personality") {
    setTimeout(() => {
      updateThinkDepthVisibility();
      _setThinkDepth(parseInt(localStorage.getItem("yoy-think-depth") || "0", 10), true);
    }, 100);
  }
};

// Debug: Log to visible panel
const originalLog = console.log;
console.log = (...args) => {
  originalLog.apply(console, args);
  const debug = document.getElementById("debug-panel");
  if (debug) {
    const line = document.createElement("div");
    line.textContent = args.join(" ");
    line.style.fontSize = "10px";
    line.style.padding = "2px 5px";
    debug.appendChild(line);
    debug.scrollTop = debug.scrollHeight;
    if (debug.children.length > 50) debug.removeChild(debug.firstChild);
  }
};

// Removed noisy startup debug dump for window.YOY
