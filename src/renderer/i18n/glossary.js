// i18n terminology glossary — single source of truth for how a tracked term must be
// spelled in each of the 23 locale packs.
//
// BOSS RULE (2026-12-21): brand names and widely-known technical terms keep their
// original form in every language; unfamiliar jargon is translated into everyday
// wording. A term that has one canonical spelling per locale must never drift into
// two or three variants inside the same pack.
//
// Enforced by: src/tests/unit/r156-i18n-glossary-consistency.test.js (CI guard).
// To add a term: add an entry to TERMS, normalise the packs in the same change.

const LOCALES = [
  "en",
  "zh-HK",
  "zh-TW",
  "zh-CN",
  "ja",
  "ko",
  "es",
  "pt",
  "fr",
  "de",
  "it",
  "ru",
  "th",
  "vi",
  "id",
  "ms",
  "hi",
  "ar",
  "tr",
  "pl",
  "nl",
  "fil",
  "uk",
];

// Brand / product names that must never be translated (rendered verbatim everywhere).
const DO_NOT_TRANSLATE = [
  "OpenAI",
  "ChatGPT",
  "Anthropic",
  "Claude",
  "Gemini",
  "MiniMax",
  "Ollama",
  "LM Studio",
  "Azure OpenAI",
  "GitHub",
  "Telegram",
  "Discord",
  "Slack",
  "Gmail",
  "Outlook",
  "Google Calendar",
  "Google Analytics",
  "Google Takeout",
  "Volcengine",
  "Doubao",
  "MCP",
];

// Tracked terms. `canonical[locale]` = the ONLY spelling allowed in that pack.
// A locale with no explicit entry inherits `canonical.en`.
// `forbidden` = every other variant seen in the wild; the guard fails if any appears.
const TERMS = {
  api_key: {
    meaning: "the credential a user pastes into Settings -> API",
    canonical: {
      en: "API key",
      "zh-HK": "API key",
      "zh-CN": "API key",
      "zh-TW": "API key",
      ja: "APIキー",
      ko: "API 키",
      ru: "API-ключ",
      uk: "API-ключ",
    },
    forbidden: [
      "API 金鑰",
      "API金鑰",
      "API密鑰",
      "API 密鑰",
      "API 密钥",
      "API密钥",
      "API キー",
      "APIキー",
      "API ключ",
      "API-ключ",
    ],
  },
};

// Keys whose value may legitimately stay identical to English inside the CJK packs
// (product names, cloud-console UI paths, endpoints — not UI copy).
const ENGLISH_LEAK_ALLOW = [
  "api_claude_opus_47_anthropic",
  "api_doubao_volcengine_ark_arkcnbeijingvolc",
  "mem_google_takeout_gemini",
  "rt_create_credentials_oauth_20_client_id",
];

// Packs whose UI copy must not fall back to English sentences.
const CJK_PACKS = ["zh-HK", "zh-CN", "zh-TW", "ja", "ko"];

module.exports = { LOCALES, DO_NOT_TRANSLATE, TERMS, ENGLISH_LEAK_ALLOW, CJK_PACKS };
