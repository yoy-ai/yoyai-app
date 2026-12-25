// ═══ TTS Data Constants ═══════════════════════════════════════════════════
// Extracted from index.html Phase 5 (continued) — pure data, zero scope deps
// All constants are global scope (declared with const at top level of script)

// Source: Chatterbox TTS official language support list (23 core languages)
// Kokoro-supported languages (10 core) + Chinese dialects routed through Mandarin
// Used by personality tab voice picker + TTS route selection
// Languages NOT in KOKORO_VOICES → Edge neural tier handles them (tts-edge-voices.js).
// Voice IDs stored as "kokoro::{voiceId}". zh/ja use misaki G2P (not eSpeak).
const KOKORO_VOICES = {
  en: [
    { v: "af_bella", l: "Bella ⭐ (Female)" },
    { v: "af_heart", l: "Heart ❤️ (Female)" },
    { v: "af_aoede", l: "Aoede (Female)" },
    { v: "af_kore", l: "Kore (Female)" },
    { v: "af_nicole", l: "Nicole 🎧 (Female)" },
    { v: "af_sarah", l: "Sarah (Female)" },
    { v: "am_fenrir", l: "Fenrir (Male)" },
    { v: "am_michael", l: "Michael (Male)" },
    { v: "am_puck", l: "Puck (Male)" },
  ],
  "en-gb": [
    { v: "bf_emma", l: "Emma (Female ⭐)" },
    { v: "bf_isabella", l: "Isabella (Female)" },
    { v: "bm_fable", l: "Fable (Male ⭐)" },
    { v: "bm_george", l: "George (Male)" },
  ],
  ja: [
    { v: "jf_alpha", l: "Alpha ⭐ (Female)" },
    { v: "jf_gongitsune", l: "Gongitsune (Female)" },
    { v: "jf_nezumi", l: "Nezumi (Female)" },
    { v: "jf_tebukuro", l: "Tebukuro (Female)" },
    { v: "jm_kumo", l: "Kumo (Male)" },
  ],
  "zh-cn": [
    { v: "zf_xiaobei", l: "小北 Xiaobei ⭐ (Female)" },
    { v: "zf_xiaoni", l: "小妮 Xiaoni (Female)" },
    { v: "zf_xiaoxiao", l: "小晓 Xiaoxiao (Female)" },
    { v: "zf_xiaoyi", l: "小艺 Xiaoyi (Female)" },
    { v: "zm_yunjian", l: "云健 Yunjian (Male)" },
    { v: "zm_yunxi", l: "云希 Yunxi (Male)" },
    { v: "zm_yunxia", l: "云夏 Yunxia (Male)" },
    { v: "zm_yunyang", l: "云扬 Yunyang ⭐ (Male)" },
  ],
  // zh-hk intentionally omitted — Kokoro does not support Cantonese.
  // Cantonese (HK) users will use Web Speech / OS voices only.
  "zh-tw": [
    { v: "zf_xiaobei", l: "小北 Xiaobei ⭐ (Female)" },
    { v: "zf_xiaoni", l: "小妮 Xiaoni (Female)" },
    { v: "zf_xiaoxiao", l: "小曉 Xiaoxiao (Female)" },
    { v: "zf_xiaoyi", l: "小藝 Xiaoyi (Female)" },
    { v: "zm_yunjian", l: "雲健 Yunjian (Male)" },
    { v: "zm_yunxi", l: "雲希 Yunxi (Male)" },
    { v: "zm_yunxia", l: "雲夏 Yunxia (Male)" },
    { v: "zm_yunyang", l: "雲揚 Yunyang ⭐ (Male)" },
  ],
  es: [
    { v: "ef_dora", l: "Dora ⭐ (Female)" },
    { v: "em_alex", l: "Alex (Male)" },
    { v: "em_santa", l: "Santa (Male)" },
  ],
  fr: [{ v: "ff_siwis", l: "Siwis ⭐ (Female)" }],
  hi: [
    { v: "hf_alpha", l: "Alpha ⭐ (Female)" },
    { v: "hf_beta", l: "Beta (Female)" },
    { v: "hm_omega", l: "Omega (Male)" },
    { v: "hm_psi", l: "Psi (Male)" },
  ],
  it: [
    { v: "if_sara", l: "Sara ⭐ (Female)" },
    { v: "im_nicola", l: "Nicola (Male)" },
  ],
  "pt-br": [
    { v: "pf_dora", l: "Dora ⭐ (Female)" },
    { v: "pm_alex", l: "Alex (Male)" },
    { v: "pm_santa", l: "Santa (Male)" },
  ],
};

// eSpeak-NG lang codes for each Kokoro language key (used when calling tts:kokoro-speak)
// zh-hk removed — Kokoro only supports Mandarin Chinese (cmn), not Cantonese (yue)
const KOKORO_ESPEAK = {
  en: "en-us",
  "en-gb": "en-gb",
  "zh-cn": "cmn",
  "zh-tw": "cmn",
  ja: "ja",
  es: "es",
  fr: "fr-fr",
  hi: "hi",
  it: "it",
  "pt-br": "pt",
};

// Language code → KOKORO_VOICES key (Chinese split into 3 variants)
const KOKORO_LANG_MAP = {
  en: "en",
  "en-us": "en",
  "en-au": "en",
  "en-ca": "en",
  "en-in": "en",
  "en-gb": "en-gb",
  "en-uk": "en-gb",
  ja: "ja",
  "ja-jp": "ja",
  "zh-cn": "zh-cn",
  zh: "zh-cn", // Mainland Mandarin
  // zh-hk / yue → no Kokoro voices (Cantonese not supported by Kokoro)
  "zh-tw": "zh-tw",
  "zh-mo": "zh-tw", // Taiwan / Macau — Mandarin voices apply
  "zh-sg": "zh-cn", // Singapore = Mainland Mandarin
  es: "es",
  "es-es": "es",
  "es-mx": "es",
  "es-us": "es",
  fr: "fr",
  "fr-fr": "fr",
  "fr-ca": "fr",
  hi: "hi",
  "hi-in": "hi",
  it: "it",
  "it-it": "it",
  pt: "pt-br",
  "pt-br": "pt-br",
  "pt-pt": "pt-br",
};

function _kokoroLangKey(lang) {
  const l = lang.toLowerCase();
  // Hard exclusions — these languages must NEVER fall through to a Kokoro voice,
  // even if their 2-char prefix ('zh') matches another entry in the map.
  // zh-HK/yue = Cantonese (Kokoro supports Mandarin only, not Cantonese).
  // wuu/nan/hak/hsn/gan = Chinese dialects with zero TTS model support.
  const _kokoroExcluded = new Set(["zh-hk", "yue", "wuu", "nan", "hak", "hsn", "gan"]);
  if (_kokoroExcluded.has(l)) return null;
  return KOKORO_LANG_MAP[l] || KOKORO_LANG_MAP[l.slice(0, 2)] || null;
}
function _kokoroSupports(lang) {
  return !!_kokoroLangKey(lang);
}

// ── Piper TTS — fully bundled model map (resources/piper/voices/) ────────
// 41 ONNX models bundled — zero download, always available, works offline.
// Covers 42 languages. Languages with NO Piper model: zh-HK, ja, ko, hr, he,
// bn, ta, kn, mr, gu, pa, th, ms, fil, af, lt, et, si, my, km, az, uz, mk.
// Voice IDs stored as "piper::{modelKey}" in voice-select + personality config.

const _PIPER_BUNDLED = {
  ar: "ar_JO-kareem-low",
  bg: "bg_BG-dimitar-medium",
  ca: "ca_ES-upc_ona-x_low",
  cs: "cs_CZ-jirka-low",
  cy: "cy_GB-bu_tts-medium",
  da: "da_DK-talesyntese-medium",
  de: "de_DE-eva_k-x_low",
  el: "el_GR-rapunzelina-low",
  en: "en_US-lessac-low",
  "en-gb": "en_GB-alan-low",
  es: "es_ES-carlfm-x_low",
  "es-mx": "es_ES-carlfm-x_low",
  fi: "fi_FI-harri-low",
  fr: "fr_FR-siwis-low",
  hi: "hi_IN-pratham-medium",
  hu: "hu_HU-anna-medium",
  id: "id_ID-news_tts-medium",
  is: "is_IS-bui-medium",
  it: "it_IT-riccardo-x_low",
  lv: "lv_LV-aivars-medium",
  nl: "nl_BE-nathalie-x_low",
  no: "no_NO-talesyntese-medium",
  pl: "pl_PL-mls_6892-low",
  pt: "pt_BR-edresson-low",
  "pt-br": "pt_BR-edresson-low",
  ro: "ro_RO-mihai-medium",
  ru: "ru_RU-denis-medium",
  sk: "sk_SK-lili-medium",
  sl: "sl_SI-artur-medium",
  sv: "sv_SE-alma-medium",
  sw: "sw_CD-lanfrica-medium",
  tr: "tr_TR-dfki-medium",
  uk: "uk_UA-lada-x_low",
  vi: "vi_VN-vivos-x_low",
  "zh-cn": "zh_CN-huayan-x_low",
  "zh-tw": "zh_CN-huayan-x_low",
  // ── P1: Previously unmapped models (on-disk but invisible to users) ──
  eu: "eu_ES-antton-medium",
  fa: "fa_IR-amir-medium",
  ka: "ka_GE-natia-medium",
  kk: "kk_KZ-iseke-x_low",
  ml: "ml_IN-arjun-medium",
  ne: "ne_NP-google-x_low",
  sr: "sr_RS-serbski_institut-medium",
  te: "te_IN-maya-medium",
  ko: "ko_KR-kss-medium",
};

// ── Cloud TTS removed — all languages now use Kokoro + Native + Piper + Web Speech
function _piperModel(lang) {
  const l = (lang || "en").toLowerCase().replace("_", "-");
  return _PIPER_BUNDLED[l] || _PIPER_BUNDLED[l.split("-")[0]] || null;
}

// -- Piper voice label generator --
function _piperVoiceLabel(modelKey, lang) {
  const parts = modelKey.split("-");
  if (parts.length >= 2) {
    const speaker = parts[parts.length - 2];
    const quality = parts[parts.length - 1];
    const speakerCap = speaker.charAt(0).toUpperCase() + speaker.slice(1);
    const qBadge =
      quality === "medium" ? "Standard" : quality === "low" ? "Basic" : quality === "x_low" ? "Basic" : "Standard";
    return speakerCap + " (" + qBadge + ", offline)";
  }
  return "AI Voice (offline)";
}

// ── TTS Quality Tier System ──────────────────────────────────────────
// Returns quality info for a language: premium (Kokoro), standard (Piper medium),
// basic (Piper low/x_low), or none (no offline TTS — needs cloud fallback).
function _ttsQualityInfo(lang) {
  const l = (lang || "en").toLowerCase();
  const kokoroKey = _kokoroLangKey(l);
  if (kokoroKey && KOKORO_VOICES[kokoroKey]) {
    return { tier: "premium", label: "Premium AI", icon: "✨", color: "#10b981" };
  }
  const piperModel = _piperModel(l);
  if (piperModel) {
    if (piperModel.includes("medium")) {
      return { tier: "standard", label: "Standard AI", icon: "🎙️", color: "#3b82f6" };
    }
    return { tier: "basic", label: "Basic AI", icon: "🔊", color: "#f59e0b" };
  }
  return { tier: "none", label: "No Voice", icon: "⚠️", color: "#ef4444" };
}

// ── Languages with NO offline TTS model (need cloud fallback) ────────
// _TTS_GAP_LANGUAGES removed — no more gap language system

// _isTtsGap removed — no more gap language system

// ── macOS novelty / non-speech voice blocklist ──────────────────────────
// Novelty / character / robot / alien / silly macOS voices — hidden from picker.
// These are inappropriate for a professional AI assistant product.
// Sources: macOS "Other" category voices + all classic MacinTalk novelty voices.
const _NOVELTY_VOICES = new Set([
  // ── Classic MacinTalk robot / alien / sound-effect voices ──────────
  "Albert",
  "Bad News",
  "Bahh",
  "Bells",
  "Boing",
  "Bubbles",
  "Cellos",
  "Cello",
  "Deranged",
  "Fred",
  "Good News",
  "Hysterical",
  "Jester",
  "Junior",
  "Kathy",
  "Laugh",
  "Organ",
  "Pipe Organ",
  "Princess",
  "Ralph",
  "Rocko",
  "Sandy",
  "Shelley",
  "Superstar",
  "Tinker Bell",
  "Trinoids",
  "Whisper",
  "Wobble",
  "Zarvox",
  // ── macOS "Other" category (expressive/character — not assistant-grade) ──
  "Reed",
  "Eddy",
  "Flo",
  "Grandma",
  "Grandpa",
  "Grandmom",
  // ── Generic/robotic system voices (not natural) ──
  "Tina",
  "Aru",
  "Ona",
  "Tarosa",
  "Tünde",
  "Vani",
  "Majed",
  "Montse",
  "Ioana",
  "Jacques",
  "Whisper",
  // ── Novelty duplicates ──
  "Bad News",
  "Good News",
  "Pipe Organ",
  "Trinoids",
  "Zarvox",
  "Deranged",
  "Hysterical",
  "Superstar",
  "Tinker Bell",
]);

// ── Edge Neural voices (all languages) moved to tts-edge-voices.js (2026-11-07 p30) ──
// Generated from LIVE `python -m edge_tts --list-voices` (322 voices / 140+ locales).
// Exposes window.EDGE_VOICES / window._edgeVoicesFor / window._edgeSupports.
// Replaces the fake espeak-ng picker option (binary never shipped → silence).

// ── Auto-export to window (for cross-file scope sharing) ──
window._kokoroLangKey = _kokoroLangKey;
window._kokoroSupports = _kokoroSupports;
window._piperModel = _piperModel;
window._piperVoiceLabel = _piperVoiceLabel;
window._ttsQualityInfo = _ttsQualityInfo;
window._NOVELTY_VOICES = _NOVELTY_VOICES;
