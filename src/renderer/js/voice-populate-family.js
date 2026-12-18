// Voice Populate family — extracted verbatim from voice-picker.js (AME C589, 2nd ring after C575).
// Band: _VOICE_GENDER (gender lookup const) + populateVoicePicker + onvoiceschanged wiring
// + window export. Cross-file globals consumed: KOKORO_VOICES / _kokoroLangKey /
// _NOVELTY_VOICES (tts-data-constants.js, loads earlier via defer order). Loaded AFTER
// voice-picker.js — see index.html defer order.

// ── Gender lookup for built-in OS voices — module scope so previewVoice can use it ──
// 'f' = female, 'm' = male. Names not listed → fallback to raw voice name.
const _VOICE_GENDER = {
  // Female — macOS premium named voices (no parentheses in name)
  Alice: "f",
  Alva: "f",
  Amélie: "f",
  Amira: "f",
  Anna: "f",
  Carmit: "f",
  Damayanti: "f",
  Daria: "f",
  Ellen: "f",
  Ioana: "f",
  Joana: "f",
  Kanya: "f",
  Karen: "f",
  Kyoko: "f",
  Lana: "f",
  Laura: "f",
  Lekha: "f",
  Lesya: "f",
  Linh: "f",
  Luciana: "f",
  Matilda: "f",
  Meijia: "f",
  Melina: "f",
  Milena: "f",
  Moira: "f",
  Montse: "f",
  Mónica: "f",
  Monica: "f",
  Nora: "f",
  Paulina: "f",
  Samantha: "f",
  Sara: "f",
  Satu: "f",
  Sinji: "f",
  Tessa: "f",
  Tingting: "f",
  Tina: "f",
  Tünde: "f",
  Tunde: "f",
  Vani: "f",
  Yuna: "f",
  // Male — macOS premium named voices
  Aaron: "m",
  Arthur: "m",
  Daniel: "m",
  Gordon: "m",
  Jacques: "m",
  Lee: "m",
  Majed: "m",
  Rishi: "m",
  Thomas: "m",
};

// ── Shared lookups — single owners for what populateVoicePicker used to inline ──

// Strip a parenthetical locale suffix: "Eddy (English (US))" → "Eddy".
const _stripParenSuffix = (name) => name.replace(/\s*\(.*\)\s*/, "").trim();

// Novelty/joke voice blocklist. Declared in tts-data-constants.js (loads earlier).
function _noveltyVoices() {
  return typeof _NOVELTY_VOICES !== "undefined" ? _NOVELTY_VOICES : window._NOVELTY_VOICES || null;
}

function _isNoveltyVoice(name, baseName) {
  const nv = _noveltyVoices();
  return !!(nv && (nv.has(name) || nv.has(baseName)));
}

// Bounded log — ONE line per failure key per session, never throws. The picker is
// cosmetic: a missing optional voice tier must not surface as an unhandled error.
const _voiceWarned = new Set();
function _warnVoiceOnce(key, err) {
  if (_voiceWarned.has(key)) return;
  _voiceWarned.add(key);
  try {
    console.warn("[voice-populate] " + key + ": " + (err && err.message ? err.message : String(err)));
  } catch (_e) {
    /* logging must never cascade */
  }
}

// OS-native gender tables — hoisted out of the per-voice loop (they were rebuilt
// for every voice in the list). Membership semantics identical to the previous
// indexOf() checks; duplicate entries dropped because first hit already won.
const _NATIVE_FEMALE_NAMES = new Set([
  "Sinji", "Mei-Jia", "Ting-Ting", "Sin-ji", "Anna", "Amelie", "Amélie", "Karen",
  "Moira", "Fiona", "Samantha", "Tessa", "Veena", "Zira", "Hazel", "Susan",
  "Allison", "Ava", "Joanna", "Kendra", "Kimberly", "Sally", "Victoria", "Alva",
  "Ellen", "Carmit", "Daria", "Damayanti", "Amira", "Alice", "Flo", "Milena",
  "Laila", "Luciana", "Catarina", "Joana", "Lara", "Laura", "Yuna", "Yelena",
  "Zuzana",
]);

const _NATIVE_MALE_NAMES = new Set([
  "Daniel", "Diego", "Luca", "Markus", "Martin", "Rishi", "Ryan", "Alex", "Bruce",
  "Fred", "Ralph", "Tom", "David", "George", "James", "Aaron", "Arthur", "Gordon",
  "Oliver", "Thomas", "Lee", "Xander", "Jorge", "Taru", "Nicky", "Oskar", "Pawel",
  "Raman", "Stefan", "Tamas",
]);

function _nativeGenderSuffix(name) {
  if (_NATIVE_FEMALE_NAMES.has(name)) return ", Female";
  if (_NATIVE_MALE_NAMES.has(name)) return ", Male";
  return "";
}

// Native voice must match the requested language; zh dialects match exactly
// (zh-HK ≠ zh-CN) while other languages match on the bare code.
function _nativeVoiceMatches(v, wsLangKey, wsBareLang) {
  const vl = (v.lang || "").toLowerCase().replace("_", "-");
  const vbare = vl.split("-")[0];
  if (_isNoveltyVoice(v.name, _stripParenSuffix(v.name))) return false;
  if (vl === wsLangKey) return true;
  if (wsBareLang === "zh") return vl === wsLangKey;
  return vbare === wsBareLang;
}

// ── Kokoro AI options (per-language speaker selection) ─────────────────
function _appendKokoroGroup(sel, lang) {
  const kokoroKey = _kokoroLangKey(lang);
  if (!kokoroKey || !KOKORO_VOICES[kokoroKey]) return;
  const kGrp = document.createElement("optgroup");
  kGrp.label = "Premium Voices";
  KOKORO_VOICES[kokoroKey].forEach((sp) => {
    const opt = document.createElement("option");
    opt.value = "kokoro::" + sp.v;
    opt.textContent = sp.l;
    kGrp.appendChild(opt);
  });
  sel.appendChild(kGrp);
}

// ── Native OS Voices — Cross-platform (macOS `say` / Windows SAPI) ──────
// Bypasses Chromium's broken Web Speech bridge entirely.
// Returns the first native option (auto-selection fallback) or null.
async function _appendNativeGroup(sel, wsLangKey, wsBareLang) {
  if (!window.YOY?.invoke || !wsLangKey) return null;
  try {
    const nRes = await window.YOY.invoke("tts:native-voices");
    if (!nRes?.success || !nRes.voices?.length) return null;
    const nativeForLang = nRes.voices.filter((v) => _nativeVoiceMatches(v, wsLangKey, wsBareLang));
    if (nativeForLang.length === 0) return null;
    const platLabel = nRes.platform === "win32" ? "Windows" : "macOS";
    const nGrp = document.createElement("optgroup");
    nGrp.label = "\uD83C\uDF1F OS Native Voice (" + platLabel + ")";
    nativeForLang.forEach((v) => {
      const nOpt = document.createElement("option");
      nOpt.value = "native::" + v.name;
      nOpt.textContent = v.name + " (" + v.lang.replace("_", "-") + _nativeGenderSuffix(v.name) + ")";
      nGrp.appendChild(nOpt);
    });
    sel.appendChild(nGrp);
    return { value: "native::" + nativeForLang[0].name };
  } catch (e) {
    _warnVoiceOnce("native-voices", e);
    return null;
  }
}

// ── Edge Neural voices — ALL languages, cross-platform (Mac + Windows) ──
// Proven: Microsoft Edge neural TTS covers 142 locales with zero API key.
// This is the universal tier that replaced espeak-ng (which never shipped a
// binary and produced total silence for ~40 languages).
function _appendEdgeGroup(sel, lang) {
  const edgeList = typeof _edgeVoicesFor === "function" ? _edgeVoicesFor(lang) : [];
  if (!edgeList.length) return;
  const eGrp = document.createElement("optgroup");
  eGrp.label = "🧠 Neural Voice (cloud, all languages)";
  edgeList.forEach((sp) => {
    const opt = document.createElement("option");
    opt.value = "edge::" + sp.v;
    opt.textContent = sp.l;
    eGrp.appendChild(opt);
  });
  sel.appendChild(eGrp);
}

// zh-HK (Cantonese) special rules:
//   - ONLY show 善怡 / Sinji for zh-HK (Cantonese).
//   - NEVER show 善怡 / Sinji for zh-CN / zh-TW / zh-SG (Mandarin) — Cantonese-only voices.
const _ZH_HK_WHITELIST = new Set(["Sinji", "善怡"]);
const _ZH_MANDARIN_KEYS = ["zh-cn", "zh-tw", "zh-sg", "zh_cn", "zh_tw", "zh_sg"];

// STRICT locale matching: exact locale, or exact bare code. Prevents Chinese
// voices leaking into Korean/Thai etc., and keeps zh-HK ≠ zh-CN.
function _wsVoiceMatches(v, wsLangKey) {
  const vl = v.lang.toLowerCase().replace(/_/g, "-");
  const vbare = vl.split("-")[0];
  const sbare = wsLangKey.split("-")[0];
  if (vl === wsLangKey) return true;
  if (vbare === sbare && vl === sbare) return true;
  if (vbare === sbare) {
    if (wsLangKey === "zh-hk" && vbare === "zh") return vl === "zh-hk";
    if ((wsLangKey === "zh-cn" || wsLangKey === "zh-tw" || wsLangKey === "zh-sg") && vbare === "zh") {
      return vl !== "zh-hk";
    }
    return true;
  }
  return false;
}

// Label one Web Speech voice. Non-English keeps the real name (Tingting, Sinji,
// Yuna…); English gets generic "System Female/Male", numbered when duplicated.
function _wsVoiceLabel(v, wsBareLang, counts) {
  const gender = _VOICE_GENDER[v.name] || "";
  const cloud = v.localService ? " 💻" : " ☁️";
  const baseName = _stripParenSuffix(v.name);
  if (wsBareLang !== "en" && v.name && !_NOVELTY_VOICES.has(v.name) && !_NOVELTY_VOICES.has(baseName)) {
    return v.name + cloud;
  }
  if (gender === "f") {
    counts.f++;
    return counts.fTotal > 1 ? "System Female " + counts.f + cloud : "System Female" + cloud;
  }
  if (gender === "m") {
    counts.m++;
    return counts.mTotal > 1 ? "System Male " + counts.m + cloud : "System Male" + cloud;
  }
  // Unknown gender — show name (rare: new voices not yet in our map)
  return v.name + cloud;
}

// ── Web Speech voices — actual OS voices for this language ──────────
function _appendWsGroup(sel, wsLangKey, wsBareLang) {
  const wsAllVoices = window.speechSynthesis ? window.speechSynthesis.getVoices() || [] : [];
  const isZhMandarin = _ZH_MANDARIN_KEYS.includes(wsLangKey);
  const seen = new Set();
  const filtered = wsAllVoices.filter((v) => _wsVoiceMatches(v, wsLangKey)).filter((v) => {
    if (_isNoveltyVoice(v.name, _stripParenSuffix(v.name))) return false;
    if (isZhMandarin && _ZH_HK_WHITELIST.has(v.name)) return false; // Mandarin: no Cantonese voices
    if (seen.has(v.name)) return false; // deduplicate
    seen.add(v.name);
    return true;
  });
  if (filtered.length === 0) return;
  const wsGrp = document.createElement("optgroup");
  wsGrp.label = "\uD83C\uDF10 System Voice (Web Speech)";
  const counts = {
    f: 0,
    m: 0,
    fTotal: filtered.filter((v) => _VOICE_GENDER[v.name] === "f").length,
    mTotal: filtered.filter((v) => _VOICE_GENDER[v.name] === "m").length,
  };
  filtered.forEach((v) => {
    const o = document.createElement("option");
    o.value = "ws::" + v.name;
    o.textContent = _wsVoiceLabel(v, wsBareLang, counts);
    wsGrp.appendChild(o);
  });
  sel.appendChild(wsGrp);
}

// ── No voice available — offer Cloud TTS (OpenAI) as a working option ──
// espeak-ng REMOVED (2026-11-07): the binary never shipped, so the
// "142-language fallback" was a silent failure. Edge neural covers
// 50/50 YOY languages, so this branch should now be unreachable.
async function _appendCloudFallback(sel) {
  try {
    const cfg = (await window.YOY?.loadConfig?.()) || {};
    const hasOpenAI = (cfg.apiKeys || []).some((k) => k.provider === "openai" && k.key) || cfg.enhanced?.tts?.apiKey;
    if (!hasOpenAI) return;
    const cloudGrp = document.createElement("optgroup");
    cloudGrp.label = "☁️ Cloud TTS (OpenAI)";
    const cloudOpt = document.createElement("option");
    cloudOpt.value = "enhanced::openai";
    cloudOpt.textContent = "OpenAI Neural Voice (cloud, 50+ languages)";
    cloudGrp.appendChild(cloudOpt);
    sel.appendChild(cloudGrp);
  } catch (e) {
    _warnVoiceOnce("cloud-config", e);
  }
}

// ── Restore previous selection ────────────────────────────────────────
// Priority: Kokoro AI → first OS Native → Web Speech
function _restoreVoiceSelection(sel, prev, firstNative) {
  const matched = prev && Array.from(sel.options).find((o) => o.value === prev);
  if (matched) {
    sel.value = prev;
  } else {
    const firstKokoro = Array.from(sel.options).find((o) => o.value.startsWith("kokoro::"));
    sel.value = firstKokoro ? firstKokoro.value : firstNative ? firstNative.value : sel.options[0] ? sel.options[0].value : "";
  }
  if (sel.value !== undefined) sel.dataset.lastVoice = sel.value;
}

// ── Populate voice-select — Kokoro AI + Native OS + Edge Neural + Web Speech ──
// Thin sequencer: each tier is one owner function; order is the contract.
async function populateVoicePicker(restoreVoiceId) {
  const mode = document.getElementById("p-response-lang-mode")?.value || "auto";
  const sel = document.getElementById("voice-select");
  if (!sel) return;

  const lang =
    mode === "specified"
      ? document.getElementById("p-response-lang")?.value || "en"
      : document.getElementById("p-lang-primary")?.value || "en";
  const prev = restoreVoiceId || sel.value;
  const wsLangKey = lang.toLowerCase();
  const wsBareLang = wsLangKey.split("-")[0];

  sel.innerHTML = "";
  sel.disabled = false;
  sel.style.opacity = "1";

  _appendKokoroGroup(sel, lang);
  const firstNative = await _appendNativeGroup(sel, wsLangKey, wsBareLang);
  _appendEdgeGroup(sel, lang);
  _appendWsGroup(sel, wsLangKey, wsBareLang);
  if (sel.options.length === 0) await _appendCloudFallback(sel);
  _restoreVoiceSelection(sel, prev, firstNative);
}

// ── Repopulate picker once OS voices are ready (they load async) ────────
if (window.speechSynthesis) {
  window.speechSynthesis.onvoiceschanged = () => {
    if (typeof populateVoicePicker === "function") {
      populateVoicePicker(document.getElementById("voice-select")?.value || "");
    }
  };
  window.speechSynthesis.getVoices(); // trigger load
}
window.populateVoicePicker = populateVoicePicker;
