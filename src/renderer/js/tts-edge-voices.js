// ═══ Edge Neural Voice Registry ═══════════════════════════════════════════
// Microsoft Edge neural TTS — FREE, no API key, 322 voices across 142 locales.
// Generated from the live edge_tts.list_voices() inventory (2026-11-07) and
// verified: 50/50 of YOY's picker languages synthesise real audio.
//
// This registry REPLACES espeak-ng, which never shipped a binary and therefore
// produced total silence for every language without Kokoro / an OS voice pack.
// Voice IDs are Edge ShortNames — dispatched by tts:native-speak as "edge::<id>".
//
// To regenerate: node p30-gen-edge-map.js (workspace/projects).
// ─────────────────────────────────────────────────────────────────────────
const EDGE_VOICES_RAW = {
  en: [
    ["en-AU-NatashaNeural", "Natasha (Female, en-AU)"],
    ["en-CA-ClaraNeural", "Clara (Female, en-CA)"],
    ["en-GB-LibbyNeural", "Libby (Female, en-GB)"],
    ["en-GB-MaisieNeural", "Maisie (Female, en-GB)"],
  ],
  "en-GB": [
    ["en-GB-LibbyNeural", "Libby (Female, en-GB)"],
    ["en-GB-MaisieNeural", "Maisie (Female, en-GB)"],
    ["en-GB-SoniaNeural", "Sonia (Female, en-GB)"],
    ["en-GB-RyanNeural", "Ryan (Male, en-GB)"],
  ],
  "zh-CN": [
    ["zh-CN-XiaoxiaoNeural", "Xiaoxiao (Female, zh-CN)"],
    ["zh-CN-XiaoyiNeural", "Xiaoyi (Female, zh-CN)"],
    ["zh-CN-YunjianNeural", "Yunjian (Male, zh-CN)"],
    ["zh-CN-YunxiaNeural", "Yunxia (Male, zh-CN)"],
  ],
  "zh-HK": [
    ["zh-HK-HiuGaaiNeural", "HiuGaai (Female, zh-HK)"],
    ["zh-HK-HiuMaanNeural", "HiuMaan (Female, zh-HK)"],
    ["zh-HK-WanLungNeural", "WanLung (Male, zh-HK)"],
  ],
  "zh-TW": [
    ["zh-TW-HsiaoChenNeural", "HsiaoChen (Female, zh-TW)"],
    ["zh-TW-HsiaoYuNeural", "HsiaoYu (Female, zh-TW)"],
    ["zh-TW-YunJheNeural", "YunJhe (Male, zh-TW)"],
  ],
  ja: [
    ["ja-JP-NanamiNeural", "Nanami (Female, ja-JP)"],
    ["ja-JP-KeitaNeural", "Keita (Male, ja-JP)"],
  ],
  ko: [
    ["ko-KR-SunHiNeural", "SunHi (Female, ko-KR)"],
    ["ko-KR-HyunsuMultilingualNeural", "HyunsuMultilingual (Male, ko-KR)"],
    ["ko-KR-InJoonNeural", "InJoon (Male, ko-KR)"],
  ],
  hi: [
    ["hi-IN-SwaraNeural", "Swara (Female, hi-IN)"],
    ["hi-IN-MadhurNeural", "Madhur (Male, hi-IN)"],
  ],
  ta: [
    ["ta-IN-PallaviNeural", "Pallavi (Female, ta-IN)"],
    ["ta-LK-SaranyaNeural", "Saranya (Female, ta-LK)"],
    ["ta-MY-KaniNeural", "Kani (Female, ta-MY)"],
    ["ta-SG-VenbaNeural", "Venba (Female, ta-SG)"],
  ],
  vi: [
    ["vi-VN-HoaiMyNeural", "HoaiMy (Female, vi-VN)"],
    ["vi-VN-NamMinhNeural", "NamMinh (Male, vi-VN)"],
  ],
  th: [
    ["th-TH-PremwadeeNeural", "Premwadee (Female, th-TH)"],
    ["th-TH-NiwatNeural", "Niwat (Male, th-TH)"],
  ],
  id: [
    ["id-ID-GadisNeural", "Gadis (Female, id-ID)"],
    ["id-ID-ArdiNeural", "Ardi (Male, id-ID)"],
  ],
  ms: [
    ["ms-MY-YasminNeural", "Yasmin (Female, ms-MY)"],
    ["ms-MY-OsmanNeural", "Osman (Male, ms-MY)"],
  ],
  fil: [
    ["fil-PH-BlessicaNeural", "Blessica (Female, fil-PH)"],
    ["fil-PH-AngeloNeural", "Angelo (Male, fil-PH)"],
  ],
  ar: [
    ["ar-AE-FatimaNeural", "Fatima (Female, ar-AE)"],
    ["ar-BH-LailaNeural", "Laila (Female, ar-BH)"],
    ["ar-DZ-AminaNeural", "Amina (Female, ar-DZ)"],
    ["ar-EG-SalmaNeural", "Salma (Female, ar-EG)"],
  ],
  he: [
    ["he-IL-HilaNeural", "Hila (Female, he-IL)"],
    ["he-IL-AvriNeural", "Avri (Male, he-IL)"],
  ],
  tr: [
    ["tr-TR-EmelNeural", "Emel (Female, tr-TR)"],
    ["tr-TR-AhmetNeural", "Ahmet (Male, tr-TR)"],
  ],
  az: [
    ["az-AZ-BanuNeural", "Banu (Female, az-AZ)"],
    ["az-AZ-BabekNeural", "Babek (Male, az-AZ)"],
  ],
  uz: [
    ["uz-UZ-MadinaNeural", "Madina (Female, uz-UZ)"],
    ["uz-UZ-SardorNeural", "Sardor (Male, uz-UZ)"],
  ],
  es: [
    ["es-AR-ElenaNeural", "Elena (Female, es-AR)"],
    ["es-BO-SofiaNeural", "Sofia (Female, es-BO)"],
    ["es-CL-CatalinaNeural", "Catalina (Female, es-CL)"],
    ["es-CO-SalomeNeural", "Salome (Female, es-CO)"],
  ],
  "es-MX": [
    ["es-MX-DaliaNeural", "Dalia (Female, es-MX)"],
    ["es-MX-JorgeNeural", "Jorge (Male, es-MX)"],
  ],
  fr: [
    ["fr-BE-CharlineNeural", "Charline (Female, fr-BE)"],
    ["fr-CA-SylvieNeural", "Sylvie (Female, fr-CA)"],
    ["fr-CH-ArianeNeural", "Ariane (Female, fr-CH)"],
    ["fr-FR-DeniseNeural", "Denise (Female, fr-FR)"],
  ],
  de: [
    ["de-AT-IngridNeural", "Ingrid (Female, de-AT)"],
    ["de-CH-LeniNeural", "Leni (Female, de-CH)"],
    ["de-DE-AmalaNeural", "Amala (Female, de-DE)"],
    ["de-DE-KatjaNeural", "Katja (Female, de-DE)"],
  ],
  it: [
    ["it-IT-ElsaNeural", "Elsa (Female, it-IT)"],
    ["it-IT-IsabellaNeural", "Isabella (Female, it-IT)"],
    ["it-IT-DiegoNeural", "Diego (Male, it-IT)"],
    ["it-IT-GiuseppeMultilingualNeural", "GiuseppeMultilingual (Male, it-IT)"],
  ],
  pt: [
    ["pt-BR-FranciscaNeural", "Francisca (Female, pt-BR)"],
    ["pt-BR-ThalitaMultilingualNeural", "ThalitaMultilingual (Female, pt-BR)"],
    ["pt-PT-RaquelNeural", "Raquel (Female, pt-PT)"],
    ["pt-BR-AntonioNeural", "Antonio (Male, pt-BR)"],
  ],
  "pt-BR": [
    ["pt-BR-FranciscaNeural", "Francisca (Female, pt-BR)"],
    ["pt-BR-ThalitaMultilingualNeural", "ThalitaMultilingual (Female, pt-BR)"],
    ["pt-BR-AntonioNeural", "Antonio (Male, pt-BR)"],
  ],
  nl: [
    ["nl-BE-DenaNeural", "Dena (Female, nl-BE)"],
    ["nl-NL-ColetteNeural", "Colette (Female, nl-NL)"],
    ["nl-NL-FennaNeural", "Fenna (Female, nl-NL)"],
    ["nl-BE-ArnaudNeural", "Arnaud (Male, nl-BE)"],
  ],
  sv: [
    ["sv-SE-SofieNeural", "Sofie (Female, sv-SE)"],
    ["sv-SE-MattiasNeural", "Mattias (Male, sv-SE)"],
  ],
  da: [
    ["da-DK-ChristelNeural", "Christel (Female, da-DK)"],
    ["da-DK-JeppeNeural", "Jeppe (Male, da-DK)"],
  ],
  no: [
    ["nb-NO-PernilleNeural", "Pernille (Female, nb-NO)"],
    ["nb-NO-FinnNeural", "Finn (Male, nb-NO)"],
  ],
  fi: [
    ["fi-FI-NooraNeural", "Noora (Female, fi-FI)"],
    ["fi-FI-HarriNeural", "Harri (Male, fi-FI)"],
  ],
  is: [
    ["is-IS-GudrunNeural", "Gudrun (Female, is-IS)"],
    ["is-IS-GunnarNeural", "Gunnar (Male, is-IS)"],
  ],
  ca: [
    ["ca-ES-JoanaNeural", "Joana (Female, ca-ES)"],
    ["ca-ES-EnricNeural", "Enric (Male, ca-ES)"],
  ],
  cy: [
    ["cy-GB-NiaNeural", "Nia (Female, cy-GB)"],
    ["cy-GB-AledNeural", "Aled (Male, cy-GB)"],
  ],
  pl: [
    ["pl-PL-ZofiaNeural", "Zofia (Female, pl-PL)"],
    ["pl-PL-MarekNeural", "Marek (Male, pl-PL)"],
  ],
  ru: [
    ["ru-RU-SvetlanaNeural", "Svetlana (Female, ru-RU)"],
    ["ru-RU-DmitryNeural", "Dmitry (Male, ru-RU)"],
  ],
  uk: [
    ["uk-UA-PolinaNeural", "Polina (Female, uk-UA)"],
    ["uk-UA-OstapNeural", "Ostap (Male, uk-UA)"],
  ],
  cs: [
    ["cs-CZ-VlastaNeural", "Vlasta (Female, cs-CZ)"],
    ["cs-CZ-AntoninNeural", "Antonin (Male, cs-CZ)"],
  ],
  sk: [
    ["sk-SK-ViktoriaNeural", "Viktoria (Female, sk-SK)"],
    ["sk-SK-LukasNeural", "Lukas (Male, sk-SK)"],
  ],
  ro: [
    ["ro-RO-AlinaNeural", "Alina (Female, ro-RO)"],
    ["ro-RO-EmilNeural", "Emil (Male, ro-RO)"],
  ],
  hu: [
    ["hu-HU-NoemiNeural", "Noemi (Female, hu-HU)"],
    ["hu-HU-TamasNeural", "Tamas (Male, hu-HU)"],
  ],
  el: [
    ["el-GR-AthinaNeural", "Athina (Female, el-GR)"],
    ["el-GR-NestorasNeural", "Nestoras (Male, el-GR)"],
  ],
  bg: [
    ["bg-BG-KalinaNeural", "Kalina (Female, bg-BG)"],
    ["bg-BG-BorislavNeural", "Borislav (Male, bg-BG)"],
  ],
  hr: [
    ["hr-HR-GabrijelaNeural", "Gabrijela (Female, hr-HR)"],
    ["hr-HR-SreckoNeural", "Srecko (Male, hr-HR)"],
  ],
  sl: [
    ["sl-SI-PetraNeural", "Petra (Female, sl-SI)"],
    ["sl-SI-RokNeural", "Rok (Male, sl-SI)"],
  ],
  lt: [
    ["lt-LT-OnaNeural", "Ona (Female, lt-LT)"],
    ["lt-LT-LeonasNeural", "Leonas (Male, lt-LT)"],
  ],
  lv: [
    ["lv-LV-EveritaNeural", "Everita (Female, lv-LV)"],
    ["lv-LV-NilsNeural", "Nils (Male, lv-LV)"],
  ],
  et: [
    ["et-EE-AnuNeural", "Anu (Female, et-EE)"],
    ["et-EE-KertNeural", "Kert (Male, et-EE)"],
  ],
  af: [
    ["af-ZA-AdriNeural", "Adri (Female, af-ZA)"],
    ["af-ZA-WillemNeural", "Willem (Male, af-ZA)"],
  ],
  sw: [
    ["sw-KE-ZuriNeural", "Zuri (Female, sw-KE)"],
    ["sw-TZ-RehemaNeural", "Rehema (Female, sw-TZ)"],
    ["sw-KE-RafikiNeural", "Rafiki (Male, sw-KE)"],
    ["sw-TZ-DaudiNeural", "Daudi (Male, sw-TZ)"],
  ],
};

// Normalise [id, label] tuples → { v, l } objects (picker + backend contract)
const EDGE_VOICES = {};
for (const _k of Object.keys(EDGE_VOICES_RAW)) {
  EDGE_VOICES[_k] = EDGE_VOICES_RAW[_k].map(function (pair) {
    return { v: pair[0], l: pair[1] };
  });
}

function _edgeVoicesFor(lang) {
  const l = String(lang || "en")
    .toLowerCase()
    .replace("_", "-");
  const keys = Object.keys(EDGE_VOICES);
  if (EDGE_VOICES[l]) return EDGE_VOICES[l];
  const exact = keys.find(function (k) {
    return k.toLowerCase() === l;
  });
  if (exact) return EDGE_VOICES[exact];
  // Norwegian: app uses "no", edge_tts ships nb-NO (Bokmål)
  if (l === "no" || l === "nb" || l === "nb-no") return EDGE_VOICES.no || [];
  const bare = l.split("-")[0];
  const hit = keys.find(function (k) {
    return k.toLowerCase().split("-")[0] === bare;
  });
  return hit ? EDGE_VOICES[hit] : [];
}

function _edgeSupports(lang) {
  return _edgeVoicesFor(lang).length > 0;
}

window.EDGE_VOICES = EDGE_VOICES;
window._edgeVoicesFor = _edgeVoicesFor;
window._edgeSupports = _edgeSupports;
