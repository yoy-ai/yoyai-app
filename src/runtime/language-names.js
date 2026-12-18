/**
 * language-names.js — Single source of truth for language code → English display name.
 *
 * Why this exists (D21-F001): the personality prompt builder
 * (src/chatroom/personality-prompt.js) and the instruction engine
 * (src/runtime/instruction-engine.js) each carried their own partial `langNames`
 * map (22 and 18 entries respectively, and mutually inconsistent). The
 * Settings → Personality language dropdown (src/renderer/index.html #p-lang-primary)
 * offers 49 languages, so any user who selected one of the ~27 uncovered codes
 * (uk, sv, he, az, cs, ...) got a system prompt reading "respond in uk" instead of
 * "respond in Ukrainian" — weakening language adherence for those users.
 * Centralising the map removes the drift class of bug for good.
 */

const LANGUAGE_NAMES = {
  en: "English",
  "en-GB": "English (UK)",
  "zh-CN": "Simplified Chinese",
  "zh-HK": "Cantonese (Traditional Chinese)",
  "zh-TW": "Traditional Chinese (Taiwan)",
  yue: "Cantonese",
  ja: "Japanese",
  ko: "Korean",
  hi: "Hindi",
  vi: "Vietnamese",
  th: "Thai",
  id: "Indonesian",
  ms: "Malay",
  fil: "Filipino",
  ar: "Arabic",
  he: "Hebrew",
  tr: "Turkish",
  az: "Azerbaijani",
  uz: "Uzbek",
  es: "Spanish",
  "es-MX": "Spanish (Mexico)",
  fr: "French",
  de: "German",
  it: "Italian",
  pt: "Portuguese",
  "pt-BR": "Portuguese (Brazil)",
  nl: "Dutch",
  sv: "Swedish",
  da: "Danish",
  no: "Norwegian",
  fi: "Finnish",
  is: "Icelandic",
  ca: "Catalan",
  cy: "Welsh",
  pl: "Polish",
  ru: "Russian",
  uk: "Ukrainian",
  cs: "Czech",
  sk: "Slovak",
  ro: "Romanian",
  hu: "Hungarian",
  el: "Greek",
  bg: "Bulgarian",
  hr: "Croatian",
  sl: "Slovenian",
  lt: "Lithuanian",
  lv: "Latvian",
  et: "Estonian",
  af: "Afrikaans",
  sw: "Swahili",
};

/** Languages offered by the Settings → Personality language dropdown. */
const SUPPORTED_LANGUAGES = Object.freeze([
  "en", "en-GB", "zh-CN", "zh-HK", "zh-TW", "ja", "ko", "hi", "vi", "th",
  "id", "ms", "fil", "ar", "he", "tr", "az", "uz", "es", "es-MX",
  "fr", "de", "it", "pt", "pt-BR", "nl", "sv", "da", "no", "fi",
  "is", "ca", "cy", "pl", "ru", "uk", "cs", "sk", "ro", "hu",
  "el", "bg", "hr", "sl", "lt", "lv", "et", "af", "sw",
]);

/** Resolve a language code to its English display name (falls back to the code). */
function languageName(code) {
  if (!code) return "";
  return LANGUAGE_NAMES[code] || code;
}

module.exports = { LANGUAGE_NAMES, languageName };
