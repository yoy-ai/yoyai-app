// -- Provider key-ID lookup + auto-detect priority tables ----------------
// Moved to js/capabilities-skills-data.js (AME u277 seam-1, re-applied on
// current main). That file is a classic script loaded BEFORE this one, so
// both tables resolve here via the shared global lexical scope. Nothing is
// re-declared in this file.

async function skGetSavedKeys() {
  try {
    const cfg = (await window.YOY?.loadConfig?.()) || {};
    return cfg.apiKeys || [];
  } catch {
    return [];
  }
}

function skFindKey(keys, providerValue) {
  const aliases = SK_KEY_ALIASES[providerValue] || [providerValue];
  return keys.find((k) =>
    aliases.some(
      (a) =>
        (k.provider || "").toLowerCase().includes(a.toLowerCase()) ||
        (k.label || "").toLowerCase().includes(a.toLowerCase()),
    ),
  );
}

async function skDetectAuto(cap) {
  const keys = await skGetSavedKeys();
  const priority = [...(SK_AUTO_PRIORITY[cap] || []), ...(window.SKILL_PROVIDERS?.[cap] || []).map((p) => p.value)];

  // [2026-12-15] Preference order = the user's API-key order (apiKeys[0] = 1st preference). Each
  // provider that can serve this capability is tried in that order first, then the health-ordered
  // rest — the priority list is the support matrix, so an incapable provider is never tried.
  let pref = [];
  try {
    const cfg = (await window.YOY?.loadConfig?.()) || {};
    pref = (cfg.apiKeys || []).filter((k) => k && k.provider).map((k) => k.provider);
  } catch (e) {
    /* expected: loadConfig unavailable — keep the declared provider order */
  }
  const prefIds = [...new Set(pref)]
    .map((p) => priority.find((id) => skFindKey([{ provider: p }], id)))
    .filter(Boolean);
  const order = [...new Set(prefIds), ...skOrderByHealth(priority, null, await skHealthRanks())];

  for (const pid of order) {
    if (skIsKeylessProvider(pid)) return { provider: pid, key: null };
    const k = skFindKey(keys, pid);
    if (k) return { provider: pid, key: k };
  }
  return null;
}

// [AME C582] rationale + health helpers: js/capabilities-skills-health.js (loads before host)
function skAutoDetectFor(cap) {
  if (!SK_MANUAL_CAPS.has(cap)) return skDetectAuto(cap);
  return skDetectProductOnly(cap);
}

// [single owner] Keyless providers need no credential, so they are always available.
const SK_KEYLESS_PROVIDERS = ["duckduckgo", "edge", "webspeech"];
const skIsKeylessProvider = (pid) => SK_KEYLESS_PROVIDERS.includes(pid);
// [single owner] "ElevenLabs — Cloud (recommended)" -> "ElevenLabs" (was copy-pasted 3x).
function skProviderLabel(cap, pid) {
  const provDef = (window.SKILL_PROVIDERS?.[cap] || []).find((p) => p.value === pid);
  return provDef ? provDef.label.split(" — ")[0].split(" (")[0] : pid;
}
// [single owner] Saved provider/key for a cap, honoured regardless of the auto flag.
async function skReadSavedProvider(cap) {
  try {
    const cfg = (await window.YOY?.loadConfig?.()) || {};
    const saved = cfg.skills?.[cap];
    // Honour the saved pick regardless of auto: auto-mode badges used to ignore it.
    if (saved?.provider) {
      const detected = { provider: saved.provider, key: saved.key || saved.apiKey || null, model: saved.model || null };
      return { detected, savedManual: saved.auto === false };
    }
  } catch (e) {
    /* expected: loadConfig unavailable — saved-provider lookup is optional, fall through to auto-detect */
  }
  return { detected: null, savedManual: false };
}
// [single owner] One chain-strip entry: active dot beats available dot beats dash.
function skChainEntryHtml(cap, pid, keys, detected) {
  const hasKey = skIsKeylessProvider(pid) || !!skFindKey(keys, pid);
  const isActive = detected && detected.provider === pid;
  const dot = isActive ? "●" : hasKey ? "○" : "–",
    color = isActive ? "#059669" : hasKey ? "#6b7280" : "#d1d5db";
  return `<span style="color:${color};margin-right:8px;">${dot} ${skProviderLabel(cap, pid)}</span>`;
}
// [single owner] Badge suffix: manual/built-in for manual-only caps, auto/built-in otherwise.
function skBadgeSuffix(cap, detected, savedManual) {
  if (SK_MANUAL_CAPS.has(cap) || savedManual) return detected.key ? " (manual)" : " (built-in)";
  return detected.key ? " (auto)" : " (built-in)";
}
// [single owner] Quota-honesty repaint — the never-break contract lives here once.
async function skPaintQuotaBadge(badge, name, detected) {
  try {
    const q =
      typeof window._quotaBadgeForEntry === "function" && detected.key
        ? await window._quotaBadgeForEntry({ provider: detected.provider, key: detected.key })
        : null;
    if (q) {
      badge.textContent = "● " + name + " · " + q.text;
      badge.style.background = q.bg;
      badge.style.color = q.fg;
      badge.style.border = "1px solid " + q.border;
      badge.title = q.title;
      return;
    }
    badge.style.background = badge.style.color = badge.style.border = "";
    badge.title = "";
  } catch (_) {
    /* optional: quota honesty label is a display aid only — best-effort, never breaks badge rendering */
  }
}
async function skBuildAutoChain(cap) {
  const el = document.getElementById("sk-" + cap + "-chain");
  // NOTE: the chain element is OPTIONAL — manual-only cards (videogen/
  // videoedit/i2v) have no sk-*-chain node. We must NOT early-return on a
  // missing chain element, otherwise the status badge is never updated and
  // stays stuck on the default "Auto-detect" despite a saved provider/key.
  const priority = SK_AUTO_PRIORITY[cap] || [],
    keys = await skGetSavedKeys();
  // Manual-only caps (videogen/edit/i2v) — honour the user's saved provider
  // as the badge instead of auto-detecting a chat key (fixes the "auto detect"
  // showing on the Video Studio card despite a saved fal key).
  const { detected: savedProvider, savedManual } = await skReadSavedProvider(cap);
  let detected = savedProvider;
  if (!detected) detected = await skAutoDetectFor(cap);
  if (el) {
    el.innerHTML = priority.map((pid) => skChainEntryHtml(cap, pid, keys, detected)).join("") || "⏳ Scanning...";
  }
  const badge = document.getElementById("sk-" + cap + "-badge");
  if (!badge) return;
  if (!detected) {
    badge.textContent = "● Not configured";
    badge.className = "sk-inactive-badge";
    return;
  }
  const name = skProviderLabel(cap, detected.provider) + (detected.model ? " · " + detected.model : ""); // [w1224] badge shows saved model
  badge.textContent = "● " + name + skBadgeSuffix(cap, detected, savedManual);
  badge.className = "sk-active-badge";
  // [2026-11-09 U6] configured ≠ funded: “Quota spent” for drained keys; both tabs read the SAME honesty fn. DISPLAY ONLY.
  await skPaintQuotaBadge(badge, skProviderLabel(cap, detected.provider), detected);
  if (cap === "vision") await skPaintVisionRuntimeBadge(badge); // row 837: runtime owner (capabilities-skills-vision.js)
}
// ── TTS Voice catalog per provider (for capabilities tab) ──
const TTS_PROVIDER_VOICES = {
  elevenlabs: [
    { value: "21m00Tcm4TlvDq8ikWAM", label: "Rachel (Female, Calm)" },
    { value: "AZnzlk1XvdvUeBnXldC9", label: "Domi (Female, Strong)" },
    { value: "EXAVITQu4vr4xnSDxMaL", label: "Bella (Female, Soft)" },
    { value: "ErXwobaYiN019PkySvjV", label: "Antoni (Male)" },
    { value: "MF3mGyEYCl7XYWbV9V6O", label: "Elli (Female, Emotive)" },
    { value: "TxGEqnHWrfWFTfGW9XjX", label: "Josh (Male, Deep)" },
    { value: "VR6AewLTigWG4xSOukaG", label: "Arnold (Male, Deep)" },
    { value: "pNInz6obpgDQGcFmaJgB", label: "Adam (Male)" },
    { value: "yoZ06aMxZJJ28mC3RPQe", label: "Charlotte (Female)" },
    { value: "JBFqnCBsd6RMkjVDRZzb", label: "George (Male)" },
  ],
  openai: [
    { value: "alloy", label: "Alloy (Neutral)" },
    { value: "echo", label: "Echo (Male)" },
    { value: "fable", label: "Fable (Male, British)" },
    { value: "onyx", label: "Onyx (Male, Deep)" },
    { value: "nova", label: "Nova (Female)" },
    { value: "shimmer", label: "Shimmer (Female)" },
    { value: "coral", label: "Coral (Female, Warm)" },
    { value: "sage", label: "Sage (Neutral, Calm)" },
    { value: "ash", label: "Ash (Male)" },
    { value: "ballad", label: "Ballad (Male, Soft)" },
    { value: "verse", label: "Verse (Neutral)" },
  ],
  google: [
    { value: "en-US-Standard-A", label: "Standard A (Male, US)" },
    { value: "en-US-Standard-B", label: "Standard B (Male, US)" },
    { value: "en-US-Standard-C", label: "Standard C (Female, US)" },
    { value: "en-US-Standard-D", label: "Standard D (Male, US)" },
    { value: "en-US-Standard-E", label: "Standard E (Female, US)" },
    { value: "en-US-Wavenet-A", label: "Wavenet A (Male, US)" },
    { value: "en-US-Wavenet-C", label: "Wavenet C (Female, US)" },
    { value: "en-US-Wavenet-D", label: "Wavenet D (Male, US)" },
    { value: "en-US-Wavenet-E", label: "Wavenet E (Female, US)" },
    { value: "en-US-Wavenet-F", label: "Wavenet F (Female, US)" },
  ],
  xai: [{ value: "default", label: "Grok Default Voice" }],
  together: [
    { value: "tara", label: "Tara (Female)" },
    { value: "leo", label: "Leo (Male)" },
    { value: "dan", label: "Dan (Male)" },
    { value: "jess", label: "Jess (Female)" },
    { value: "jenna", label: "Jenna (Female)" },
    { value: "julie", label: "Julie (Female)" },
    { value: "sam", label: "Sam (Male)" },
  ],
  minimax: [
    { value: "male-qn-qingse", label: "Qing Se (Male, Young)" },
    { value: "male-qn-jingying", label: "Jing Ying (Male, Mature)" },
    { value: "male-qn-badao", label: "Ba Dao (Male, Domineering)" },
    { value: "female-shaonv", label: "Shao Nv (Female, Young)" },
    { value: "female-yujie", label: "Yu Jie (Female, Mature)" },
    { value: "female-chengshu", label: "Cheng Shu (Female, Mature)" },
    { value: "female-tianmei", label: "Tian Mei (Female, Sweet)" },
    { value: "presenter_male", label: "Presenter (Male)" },
    { value: "presenter_female", label: "Presenter (Female)" },
    { value: "audiobook_male_1", label: "Audiobook (Male)" },
    { value: "audiobook_female_1", label: "Audiobook (Female)" },
    { value: "english_expressive_narrator", label: "Expressive Narrator (EN)" },
  ],
};

function skBuildTTSVoiceDropdown() {
  const provSel = document.getElementById("sk-tts-provider");
  const voiceSel = document.getElementById("sk-tts-voice-select");
  if (!provSel || !voiceSel) return;
  const voices = TTS_PROVIDER_VOICES[provSel.value] || [];
  voiceSel.innerHTML = voices.length
    ? voices.map((v) => `<option value="${v.value}">${v.label}</option>`).join("")
    : '<option value="">Default</option>';
}

async function skTestTTSVoice() {
  const provSel = document.getElementById("sk-tts-provider");
  const modelSel = document.getElementById("sk-tts-model");
  const voiceSel = document.getElementById("sk-tts-voice-select");
  const keyInput = document.getElementById("sk-tts-key");
  const speedInput = document.getElementById("sk-tts-speed");
  const resultEl = document.getElementById("sk-tts-test-result");

  if (!provSel?.value) {
    if (resultEl) {
      resultEl.textContent = "❌ Select a provider first";
      resultEl.style.color = "#dc2626";
    }
    return;
  }

  const testText = "Hello! This is a test of your selected TTS voice. How does it sound?";
  const provider = provSel.value;
  const model = modelSel?.value || "";
  const voice = voiceSel?.value || "";
  const speed = parseFloat(speedInput?.value || "1.0");
  const key = keyInput?.value?.trim() || "";

  if (resultEl) {
    resultEl.textContent = "⏳ Testing...";
    resultEl.style.color = "#6b7280";
  }

  try {
    const result = await window.YOY.invoke("tts:enhanced-speak", {
      text: testText,
      provider: provider,
      model: model,
      voice: voice,
      speed: speed,
      apiKey: key || undefined,
      preview: true,
    });

    if (result?.audioBase64) {
      const audio = new Audio("data:audio/wav;base64," + result.audioBase64);
      audio.play();
      if (resultEl) {
        resultEl.textContent = "✅ Playing test voice";
        resultEl.style.color = "#059669";
      }
    } else {
      if (resultEl) {
        resultEl.textContent = "⚠️ " + (result?.error || "No audio returned");
        resultEl.style.color = "#d97706";
      }
    }
  } catch (e) {
    /* non-fatal: TTS voice test is a best-effort probe — error surfaces via resultEl when bound */
    if (resultEl) {
      resultEl.textContent = "❌ " + (e.message || "Test failed").slice(0, 50);
      resultEl.style.color = "#dc2626";
    }
  }
}

// Speed slider live update
document.addEventListener("DOMContentLoaded", () => {
  const speedSlider = document.getElementById("sk-tts-speed");
  if (speedSlider) {
    speedSlider.addEventListener("input", function () {
      const valEl = document.getElementById("sk-tts-speed-val");
      if (valEl) valEl.textContent = parseFloat(this.value).toFixed(2) + "x";
    });
  }
});

// Override skSave for TTS to include voice + speed
const _skSaveOrig = typeof skSave !== "undefined" ? skSave : null;
function skSaveTTSOverride(cap) {
  if (cap !== "tts") return _skSaveOrig ? _skSaveOrig(cap) : null;
  const provider = document.getElementById("sk-tts-provider")?.value || "auto";
  const model = document.getElementById("sk-tts-model")?.value || "";
  const voice = document.getElementById("sk-tts-voice-select")?.value || "";
  const speed = parseFloat(document.getElementById("sk-tts-speed")?.value || "1.0");
  const keyInput = document.getElementById("sk-tts-key");
  const apiKey = keyInput?.value?.trim() || "";
  const auto = document.getElementById("sk-tts-auto")?.checked ?? true;

  var bridge = window.YOY;
  if (!bridge || typeof bridge.loadConfig !== "function") {
    showToast("Error saving TTS: config bridge unavailable", "error");
    return;
  }
  // NOTE (DEEP-053): this used to be `window.YOY?.loadConfig?.().then(...)`.
  // Optional chaining short-circuits to undefined when the bridge is absent,
  // and calling .then() on undefined throws TypeError synchronously; the chain
  // also had no rejection handler, so a loadConfig failure produced an unhandled
  // promise rejection AND a silent non-save. Same bug existed on saveConfig.
  Promise.resolve(bridge.loadConfig())
    .then((cfg) => {
      cfg = cfg || {};
      if (!cfg.enhanced) cfg.enhanced = {};
      cfg.enhanced.tts = {
        auto: auto,
        provider: auto ? "auto" : provider,
        model: model,
        voice: voice,
        speed: speed,
        apiKey: apiKey || undefined,
      };
      if (typeof bridge.saveConfig !== "function") {
        throw new Error("saveConfig unavailable");
      }
      return Promise.resolve(bridge.saveConfig(cfg)).then(() => {
        showToast("TTS preferences saved!", "success");
        skFlashSaved("tts");
        skBuildAutoChain("tts"); // refresh TTS badge after save (was missing)
      });
    })
    .catch((e) => {
      showToast("Error saving TTS: " + (e && e.message ? e.message : e), "error");
    });
}

function skBuildProviderDropdown(cap) {
  const sel = document.getElementById("sk-" + cap + "-provider");
  if (!sel) return;
  // [AME C582] Keep the current pick across a rebuild. Toggling "Use my AI
  // key automatically" off rebuilt this list and silently snapped the
  // select back to the FIRST provider, so the next Save overwrote the
  // user's saved provider (e.g. fal/flux-pro) with openai/gpt-image-2.
  const keep = sel.value;
  sel.innerHTML = (window.SKILL_PROVIDERS?.[cap] || [])
    .map((p) => `<option value="${p.value}">${p.label}</option>`)
    .join("");
  if (keep && Array.from(sel.options || []).some((o) => o.value === keep)) sel.value = keep;
  skBuildModelDropdown(cap);
}

function skOptionValues(sel) {
  return Array.from(sel?.options || []).map((o) => o.value);
}

function skBuildModelDropdown(cap) {
  const provSel = document.getElementById("sk-" + cap + "-provider");
  const modSel = document.getElementById("sk-" + cap + "-model");
  if (!provSel || !modSel) return;
  const prov = (window.SKILL_PROVIDERS?.[cap] || []).find((p) => p.value === provSel.value);
  // ── Wave 5: Show capability badges in model labels ──
  // Plain-English badges (no t2v/i2v/v2v jargon) based on model capabilities from registry
  function _badgeLabel(originalLabel, modelValue) {
    // Try to find model in registry to get capabilities
    var badges = [];
    try {
      var regModels = window.__YOY_REGISTRY_MODELS__ || [];
      var model = regModels.find((m) => m && (m.id === modelValue || m.modelId === modelValue));
      if (model?.capabilities && typeof model.capabilities === "object") {
        var caps = model.capabilities;
        if (caps.imageGeneration) badges.push("Create image");
        if (caps.imageToImage) badges.push("Edit image");
        if (caps.textToVideo) badges.push("Video from text");
        if (caps.imageToVideo) badges.push("Video from photo");
        if (caps.videoToVideo) badges.push("Edit video");
        if (caps.textToMusic) badges.push("Create music");
      }
    } catch (e) {
      /* optional: model registry not loaded — plain provider labels are the expected fallback */
    }
    if (badges.length === 0) return originalLabel;
    return originalLabel + " — " + badges.join(" · ");
  }

  const keepModel = modSel.value; // [AME C582] survive a provider-list rebuild
  modSel.innerHTML = prov
    ? prov.models.map((m) => '<option value="' + m.value + '">' + _badgeLabel(m.label, m.value) + "</option>").join("")
    : "";
  if (keepModel && skOptionValues(modSel).includes(keepModel)) modSel.value = keepModel;

  // ── Wave 5: Update capability status badge for this card ──
  var statusEl = document.getElementById("sk-" + cap + "-provider-desc");
  if (statusEl && cap === "imagegen") {
    statusEl.textContent = "Key shared with AI Image Editing — same provider key works for both.";
    statusEl.style.display = "block";
    statusEl.style.color = "var(--gray)";
    statusEl.style.fontSize = "12px";
  }
  if (statusEl && cap === "videogen") {
    statusEl.textContent =
      "What each model can do: create video from text, animate your photo, or edit an existing video.";
    statusEl.style.display = "block";
    statusEl.style.color = "var(--gray)";
    statusEl.style.fontSize = "12px";
  }
}

function skOnProviderChange(cap) {
  skBuildModelDropdown(cap);
}

function skToggleEdge(cap) {
  const edgeOn = document.getElementById("sk-" + cap + "-edge")?.checked;
  const customDiv = document.getElementById("sk-" + cap + "-custom");
  if (customDiv) customDiv.style.display = edgeOn ? "none" : "block";
  if (!edgeOn) skBuildProviderDropdown(cap);
  const badge = document.getElementById("sk-" + cap + "-badge");
  if (badge) {
    badge.textContent = edgeOn ? "● Edge (coming) / Web Speech" : "● Custom provider";
    badge.className = "sk-active-badge";
  }
  skSaveSkillMeta(cap, edgeOn);
}

function skToggleAuto(cap) {
  const auto = document.getElementById("sk-" + cap + "-auto")?.checked;
  const customDiv = document.getElementById("sk-" + cap + "-custom");
  if (customDiv) customDiv.style.display = auto ? "none" : "block";
  if (!auto) skBuildProviderDropdown(cap);
  skSaveSkillMeta(cap, auto);
}

async function skSaveSkillMeta(cap, flagValue) {
  try {
    const cfg = (await window.YOY?.loadConfig?.()) || {};
    cfg.skills = cfg.skills || {};
    cfg.skills[cap] = cfg.skills[cap] || {};
    if (cap === "tts" || cap === "stt") {
      cfg.skills[cap].edgeDefault = flagValue;
    } else {
      cfg.skills[cap].auto = flagValue;
    }
    await window.YOY?.saveConfig?.(cfg);
  } catch (e) {
    console.log("[Skills] save meta error:", e.message);
  }
}

async function skSave(cap) {
  if (cap === "tts") {
    skSaveTTSOverride("tts");
    return;
  }
  try {
    const cfg = (await window.YOY?.loadConfig?.()) || {};
    cfg.skills = cfg.skills || {};
    const provSel = document.getElementById("sk-" + cap + "-provider");
    const modSel = document.getElementById("sk-" + cap + "-model");
    const keyInput = document.getElementById("sk-" + cap + "-key");
    cfg.skills[cap] = {
      auto: document.getElementById("sk-" + cap + "-auto")?.checked ?? false,
      provider: provSel?.value || "",
      model: modSel?.value || "",
      key: keyInput?.value?.trim() || "",
    };
    await window.YOY?.saveConfig?.(cfg);
    showToast("Saved " + cap + " settings", "success");
    // Inline "saved" confirmation on the key field so it visibly
    // confirms the save instead of the field appearing unchanged.
    skFlashSaved(cap);
    // Show a clear "✓ Saved: Provider / Model" confirmation so the user
    // immediately sees what they saved and what's now active.
    const savedProvider = cfg.skills[cap].provider;
    const savedModel = cfg.skills[cap].model;
    const resultEl = document.getElementById("sk-" + cap + "-test-result");
    if (resultEl) {
      const provLabel =
        (window.SKILL_PROVIDERS?.[cap] || []).find((p) => p.value === savedProvider)?.label?.split(" — ")[0] ||
        savedProvider ||
        "Auto";
      const modelLabel = savedModel ? " / " + savedModel : "";
      resultEl.textContent = "✓ Saved: " + provLabel + modelLabel;
      resultEl.style.color = "#059669";
      resultEl.style.fontWeight = "600";
      resultEl.style.fontSize = "12px";
      resultEl.style.display = "inline";
    }
    await skBuildAutoChain(cap);
  } catch (e) {
    showToast("Save error: " + e.message, "error");
  }
}

// Flash a visible "✓ Saved" state on the cap's key input + test result
// area so the user gets clear inline confirmation after saving.
function skFlashSaved(cap) {
  const keyInput = document.getElementById("sk-" + cap + "-key");
  if (keyInput) {
    keyInput.style.borderColor = "#059669";
    keyInput.style.boxShadow = "0 0 0 2px rgba(5,150,105,0.25)";
    setTimeout(() => {
      keyInput.style.borderColor = "";
      keyInput.style.boxShadow = "";
    }, 1600);
  }
  const resultEl = document.getElementById("sk-" + cap + "-test-result");
  if (resultEl) {
    resultEl.textContent = "✓ Saved";
    resultEl.style.color = "#059669";
    setTimeout(() => {
      if (resultEl.textContent === "✓ Saved") resultEl.textContent = "";
    }, 1600);
  }
}

// Resolve the key to test, in the same order the backend resolves it:
// typed value → saved Capabilities key → synced enhancements key → any key
// saved for this provider in the API Keys tab.  [AME C582]
async function skResolveTestKey(cap, providerValue) {
  const typed = document.getElementById("sk-" + cap + "-key")?.value?.trim();
  if (typed) return typed;
  try {
    const cfg = (await window.YOY?.loadConfig?.()) || {};
    const saved = cfg.skills?.[cap];
    if (saved?.key && (!saved.provider || saved.provider === providerValue)) return saved.key;
    const enh = cfg.security?.enhancements?.[cap];
    if (enh?.apiKey && (!enh.provider || enh.provider === providerValue)) return enh.apiKey;
  } catch (e) {
    console.warn("[renderer:capabilities-skills:test-key]", e);
  }
  const k = skFindKey(await skGetSavedKeys(), providerValue);
  return k?.key || "";
}

// -- Key-test result writer + per-provider reachability probes ------------
// Row 31: skTest was a single 114-line body at CC 45. The repeated
// "if (resultEl) { textContent + colour }" write is now skSetTestResult,
// the 2xx verdict is skReportProbeStatus, and each provider family has one
// probe owner. Bodies are the previous inline branches moved verbatim —
// probe rejection inside skTest's catch, where it always surfaced. The file
// stays at 797 lines — measured identical on both sides of this diff.
const SK_TEST_TONE = { ok: "#059669", warn: "#d97706", bad: "#dc2626", muted: "#6b7280" };

function skSetTestResult(el, text, tone) {
  if (!el) return;
  el.textContent = text;
  el.style.color = SK_TEST_TONE[tone] || SK_TEST_TONE.muted;
}

// Verdict shared by the google/openai/generic GET probes: any 2xx is a
// connection, anything else is an HTTP status reported for a human to read.
function skReportProbeStatus(el, ok, status) {
  if (ok) skSetTestResult(el, "✅ Connected", "ok");
  else skSetTestResult(el, "⚠️ HTTP " + status, "warn");
}

// Detect by provider VALUE first (robust), endpoint substring second.
function skTestProviderKind(prov) {
  const ep = prov.endpoint || "";
  if (prov.value === "fal" || ep.includes("fal.run")) return "fal";
  if (prov.value === "google" || ep.includes("generativelanguage")) return "google";
  if (prov.value === "openai" || ep.includes("openai")) return "openai";
  return "generic";
}

// google and openai differ only by URL and auth header: one GET probe owner.
async function skProbeGet(url, headers, resultEl) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(6000) });
  skReportProbeStatus(resultEl, res.ok, res.status);
}

function skOpenAiBaseUrl(endpoint) {
  return endpoint
    .replace("/images/generations", "")
    .replace("/audio/speech", "")
    .replace("/audio/transcriptions", "")
    .replace("/videos/generations", "");
}

async function skProbeFal(prov, authHeader, resultEl) {
  // fal.ai has no GET health endpoint — POST to a model with empty body
  // If auth is valid, returns 200 with request_id; if invalid, returns 401
  const testModel = prov.models?.[0]?.value || "fal-ai/fast-sdxl";
  const res = await fetch("https://queue.fal.run/" + testModel, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: authHeader },
    body: JSON.stringify({ prompt: "__YOY_KEY_TEST__" }),
    signal: AbortSignal.timeout(8000),
  });
  // 200 = valid key, 401/403 = invalid key, other = endpoint issue
  // 400 = auth passed but body rejected (expected for our test body)
  if (res.ok || res.status === 400) skSetTestResult(resultEl, "✅ Connected", "ok");
  else if (res.status === 401 || res.status === 403) skSetTestResult(resultEl, "❌ Invalid key", "bad");
  else skSetTestResult(resultEl, "⚠️ HTTP " + res.status, "warn");
}

async function skProbeGeneric(prov, authHeader, resultEl) {
  // Generic fallback for other providers (runway, kling, stability, etc.)
  const res = await fetch(prov.endpoint, {
    headers: { "Content-Type": "application/json", Authorization: authHeader },
    signal: AbortSignal.timeout(6000),
  });
  // Some providers return 401/403 for GET on base URL even with valid key
  // Accept 200, 401(auth required = endpoint exists), 404(resource = endpoint exists)
  const ok = res.ok || res.status === 401 || res.status === 404 || res.status === 405;
  skReportProbeStatus(resultEl, ok, res.status);
}

async function skTest(cap) {
  const resultEl = document.getElementById("sk-" + cap + "-test-result");
  if (resultEl) resultEl.textContent = "⏳";
  try {
    const provSel = document.getElementById("sk-" + cap + "-provider");
    const prov = (window.SKILL_PROVIDERS?.[cap] || []).find((p) => p.value === provSel?.value);
    if (!prov || prov.endpoint === "internal" || prov.endpoint === "local") {
      skSetTestResult(resultEl, "✅ Built-in", "ok");
      return;
    }
    // [AME C582] Test with the key the app would actually use. It used to
    // read ONLY the input box, so a key already saved (Capabilities save,
    // or the API Keys tab) still produced "⚠️ Enter key first" and issued
    // no request at all — the button looked broken for every returning user.
    const apiKey = await skResolveTestKey(cap, prov.value);
    if (!apiKey) {
      skSetTestResult(resultEl, "⚠️ Enter key first", "warn");
      return;
    }
    if (!prov.endpoint) {
      skSetTestResult(resultEl, "ℹ️ Managed at runtime — no direct test URL", "muted");
      return;
    }

    // Provider-specific auth header + test endpoint
    const kind = skTestProviderKind(prov);
    const authHeader = kind === "fal" ? "Key " + apiKey : "Bearer " + apiKey;
    if (kind === "fal") await skProbeFal(prov, authHeader, resultEl);
    else if (kind === "google") await skProbeGet(prov.endpoint + "/v1beta/models?key=" + apiKey, undefined, resultEl);
    else if (kind === "openai")
      await skProbeGet(skOpenAiBaseUrl(prov.endpoint) + "/models", { Authorization: authHeader }, resultEl);
    else await skProbeGeneric(prov, authHeader, resultEl);
  } catch (e) {
    /* expected: reachability probe failure is best-effort — surfaces via resultEl when bound */
    if (resultEl) {
      resultEl.textContent = "❌ " + e.message.slice(0, 40);
      resultEl.style.color = "#dc2626";
    }
  }
}

async function skLoadSaved(cap) {
  try {
    const cfg = (await window.YOY?.loadConfig?.()) || {};
    const saved = cfg.skills?.[cap];
    // Always populate the provider dropdown — even on fresh installs
    // (no saved config) so the provider/model/key pickers are usable.
    skBuildProviderDropdown(cap);
    if (!saved) return;
    const autoEl = document.getElementById("sk-" + cap + "-auto");
    if (autoEl) autoEl.checked = saved.auto !== false;
    const customDiv = document.getElementById("sk-" + cap + "-custom");
    if (saved.auto === false && customDiv) {
      customDiv.style.display = "block";
    }
    // Restore saved provider/model/key selection
    const provSel = document.getElementById("sk-" + cap + "-provider");
    if (provSel && saved.provider) {
      provSel.value = saved.provider;
      skBuildModelDropdown(cap);
    }
    const modSel = document.getElementById("sk-" + cap + "-model");
    if (modSel && saved.model) modSel.value = saved.model;
    const keyInput = document.getElementById("sk-" + cap + "-key");
    if (keyInput && saved.key) keyInput.value = saved.key;
  } catch (e) {
    console.log("[Skills] load saved error:", e.message);
  }
}

function skToggleWeatherForm() {
  const f = document.getElementById("sk-weather-form");
  if (f) f.style.display = f.style.display === "none" ? "block" : "none";
}

function skOnWeatherProviderChange() {
  const sel = document.getElementById("sk-weather-provider");
  const kg = document.getElementById("sk-weather-key-group");
  if (kg) kg.style.display = sel?.value === "wttr" || sel?.value === "open-meteo" ? "none" : "block";
}

async function skSaveWeather() {
  try {
    const cfg = (await window.YOY?.loadConfig?.()) || {};
    cfg.enhancements = cfg.enhancements || {};
    cfg.enhancements.weather = {
      provider: document.getElementById("sk-weather-provider")?.value || "wttr",
      key: document.getElementById("sk-weather-key")?.value?.trim() || "",
    };
    await window.YOY?.saveConfig?.(cfg);
    showToast("Weather saved", "success");
    const badge = document.getElementById("sk-weather-badge");
    const p = cfg.enhancements.weather.provider;
    if (badge)
      badge.textContent =
        "● " +
        ({
          wttr: "wttr.in",
          "open-meteo": "Open-Meteo",
          openweather: "OpenWeatherMap",
          weatherapi: "WeatherAPI",
        }[p] || p);
  } catch (e) {
    showToast("Error: " + e.message, "error");
  }
}

async function loadSkillsAutoChains() {
  // tts/stt use Edge default — no auto-key chain detection
  const chainCaps = ["search", "imagegen", "videogen", "musicgen", "vision", "imageedit"];
  const edgeCaps = ["tts", "stt"];
  for (const cap of chainCaps) {
    await skLoadSaved(cap);
    await skBuildAutoChain(cap);
  }
  for (const cap of edgeCaps) {
    await skLoadSaved(cap);
    // Restore edge checkbox state
    let cfg = {};
    try {
      cfg = (await window.YOY?.loadConfig?.()) || {};
    } catch (e) {
      console.warn("[renderer:capabilities-skills:edge-default]", e);
    }
    const edgeOn = cfg.skills?.[cap]?.edgeDefault !== false;
    const edgeEl = document.getElementById("sk-" + cap + "-edge");
    if (edgeEl) edgeEl.checked = edgeOn;
    const customDiv = document.getElementById("sk-" + cap + "-custom");
    if (customDiv) customDiv.style.display = edgeOn ? "none" : "block";
    if (!edgeOn) skBuildProviderDropdown(cap);
  }
  // legacy weather badge
  try {
    const cfg = (await window.YOY?.loadConfig?.()) || {};
    const wp = cfg.enhancements?.weather?.provider || "wttr";
    const badge = document.getElementById("sk-weather-badge");
    if (badge)
      badge.textContent =
        "● " +
        ({
          wttr: "wttr.in",
          "open-meteo": "Open-Meteo",
          openweather: "OpenWeatherMap",
          weatherapi: "WeatherAPI",
        }[wp] || wp);
    const wpSel = document.getElementById("sk-weather-provider");
    if (wpSel && wp) {
      wpSel.value = wp;
      skOnWeatherProviderChange();
    }
    const wk = document.getElementById("sk-weather-key");
    if (wk && cfg.enhancements?.weather?.key) wk.value = cfg.enhancements.weather.key;
  } catch (e) {
    console.warn("[renderer:capabilities-skills:756]", e);
  }
}

// ═══════════════════════════════════════════════════════════

// ── Window exports for HTML onclick access ──
window.skSave = skSave;
window.skFlashSaved = skFlashSaved;
window.skSaveWeather = skSaveWeather;
window.skTest = skTest;
window.skTestTTSVoice = skTestTTSVoice;
window.skToggleWeatherForm = skToggleWeatherForm;
window.loadSkillsAutoChains = loadSkillsAutoChains;

// ── Auto-export to window (for cross-file scope sharing) ──
window.skBuildAutoChain = skBuildAutoChain;
window.skBuildModelDropdown = skBuildModelDropdown;
window.skBuildProviderDropdown = skBuildProviderDropdown;
window.skBuildTTSVoiceDropdown = skBuildTTSVoiceDropdown;
window.skDetectAuto = skDetectAuto;
window.skFindKey = skFindKey;
window.skGetSavedKeys = skGetSavedKeys;
window.skLoadSaved = skLoadSaved;
window.skOnProviderChange = skOnProviderChange;
window.skOnWeatherProviderChange = skOnWeatherProviderChange;
window.skSaveSkillMeta = skSaveSkillMeta;
window.skSaveTTSOverride = skSaveTTSOverride;
window.skToggleAuto = skToggleAuto;
window.skToggleEdge = skToggleEdge;
