/**
 * STTLanguageMapper.js
 * Maps BCP-47 language codes to Whisper-compatible language codes.
 * Handles the Cantonese HK (zh-HK → yue) case and all other
 * languages where the BCP-47 region tag must be stripped for Whisper.
 *
 * Fallback: "en" (explicit is always safer than "auto" for Whisper —
 * auto-detection is what caused zh-HK to be misclassified as Mandarin).
 */

class STTLanguageMapper {
  constructor() {
    // BCP-47 → Whisper ISO 639-1/639-3 language code
    this.languageMap = {
      // Chinese variants — order matters: most specific first
      "yue-Hant-HK": "yue", // Cantonese (Hong Kong) — must use 639-3 "yue"
      "yue-Hant": "yue", // Cantonese (Traditional)
      "yue-HK": "yue", // Cantonese (HK, no script subtag)
      yue: "yue", // Cantonese ISO 639-3 (direct pass-through)
      "zh-HK": "zh", // Chinese (Hong Kong) → use "zh" — local whisper-cli build has NO "yue" token; -l yue produces garbage English (verified 22Aug2026). Cloud API path maps separately to "yue" if needed.
      "zh-TW": "zh", // Chinese (Taiwan) → Mandarin
      "zh-CN": "zh", // Chinese (Mainland) → Mandarin
      zh: "zh", // Chinese default → Mandarin

      // English variants
      "en-AU": "en",
      "en-GB": "en",
      "en-US": "en",
      "en-CA": "en",
      "en-IN": "en",
      en: "en",

      // Spanish
      "es-ES": "es",
      "es-MX": "es",
      es: "es",

      // Portuguese
      "pt-BR": "pt",
      "pt-PT": "pt",
      pt: "pt",

      // French
      "fr-FR": "fr",
      "fr-CA": "fr",
      fr: "fr",

      // German
      "de-DE": "de",
      "de-AT": "de",
      "de-CH": "de",
      de: "de",

      // Italian
      "it-IT": "it",
      it: "it",

      // Japanese
      "ja-JP": "ja",
      ja: "ja",

      // Korean
      "ko-KR": "ko",
      ko: "ko",

      // Russian
      "ru-RU": "ru",
      ru: "ru",

      // Arabic
      "ar-SA": "ar",
      ar: "ar",

      // Hindi
      "hi-IN": "hi",
      hi: "hi",

      // Thai
      "th-TH": "th",
      th: "th",

      // Vietnamese
      "vi-VN": "vi",
      vi: "vi",

      // Turkish
      "tr-TR": "tr",
      tr: "tr",

      // Polish
      "pl-PL": "pl",
      pl: "pl",

      // Dutch
      "nl-NL": "nl",
      "nl-BE": "nl",
      nl: "nl",

      // Swedish
      "sv-SE": "sv",
      sv: "sv",

      // Norwegian
      "no-NO": "no",
      no: "no",

      // Danish
      "da-DK": "da",
      da: "da",

      // Finnish
      "fi-FI": "fi",
      fi: "fi",

      // Greek
      "el-GR": "el",
      el: "el",

      // Hungarian
      "hu-HU": "hu",
      hu: "hu",

      // Czech
      "cs-CZ": "cs",
      cs: "cs",

      // Romanian
      "ro-RO": "ro",
      ro: "ro",

      // Hebrew
      "he-IL": "he",
      he: "he",

      // Ukrainian
      "uk-UA": "uk",
      uk: "uk",

      // Indonesian
      "id-ID": "id",
      id: "id",

      // Malay
      "ms-MY": "ms",
      ms: "ms",



      // ── P2 fix: Gap languages for full coverage ──
      "fil-PH": "tl", // Filipino/Tagalog — whisper.cpp uses ISO 639-1 "tl"
      fil: "tl",
      "az-AZ": "az",
      az: "az",
      "uz-UZ": "uz",
      uz: "uz",
      "hr-HR": "hr",
      hr: "hr",
      "lt-LT": "lt",
      lt: "lt",
      "et-EE": "et",
      et: "et",

      // ── P2 fix v2 (22Aug2026): languages present in the STT picker /
      // personality map but MISSING here — they silently fell back to "en",
      // causing Whisper to listen with an English model → garbage output,
      // the SAME class of bug as Cantonese. All are Whisper-supported. ──
      "ta-IN": "ta",
      ta: "ta",
      "nb-NO": "no", // Norwegian Bokmål — Whisper uses ISO 639-1 "no"
      nb: "no",
      "af-ZA": "af",
      af: "af",
      "sw-KE": "sw",
      sw: "sw",
      "bg-BG": "bg",
      bg: "bg",
      "sk-SK": "sk",
      sk: "sk",
      "sl-SI": "sl",
      sl: "sl",
      "lv-LV": "lv",
      lv: "lv",
      "ca-ES": "ca",
      ca: "ca",
      "cy-GB": "cy",
      cy: "cy",
      "is-IS": "is",
      is: "is",
      // Additional Whisper-supported languages used in TTS maps
      "bn-BD": "bn",
      "bn-IN": "bn",
      bn: "bn",
      "ur-PK": "ur",
      ur: "ur",
      "ml-IN": "ml",
      ml: "ml",
      "kn-IN": "kn",
      kn: "kn",
      "mr-IN": "mr",
      mr: "mr",
      "gu-IN": "gu",
      gu: "gu",
      "pa-IN": "pa",
      pa: "pa",
      "fa-IR": "fa",
      fa: "fa",
      "ka-GE": "ka",
      ka: "ka",
      "sr-RS": "sr",
      sr: "sr",
      "mk-MK": "mk",
      mk: "mk",
      "ne-NP": "ne",
      ne: "ne",
      "si-LK": "si",
      si: "si",
      "km-KH": "km",
      km: "km",
      "lo-LA": "lo",
      lo: "lo",
      "my-MM": "my",
      my: "my",
      "mn-MN": "mn",
      mn: "mn",
      "kk-KZ": "kk",
      kk: "kk",
      "hy-AM": "hy",
      hy: "hy",
      "am-ET": "am",
      am: "am",
      "eu-ES": "eu",
      eu: "eu",
      "gl-ES": "gl",
      gl: "gl",
      "bs-BA": "bs",
      bs: "bs",
      "sq-AL": "sq",
      sq: "sq",

      // Auto-detect (explicit opt-in only)
      auto: "auto",
    };
  }

  /**
   * Map a BCP-47 language code to the Whisper API language code.
   * NEVER returns "auto" unless the input is explicitly "auto".
   * Defaults to "en" for unknown codes — explicit is safer than auto-detect
   * (auto-detect mis-classifies Cantonese zh-HK as Mandarin zh).
   *
   * @param {string} langCode  BCP-47 code, e.g. "yue-Hant-HK", "zh-HK", "en-AU"
   * @returns {string}         Whisper code, e.g. "yue", "en"
   */
  mapToWhisper(langCode) {
    if (!langCode) return "en";
    if (langCode === "auto") return "auto";

    // 1. Exact match (handles "yue-Hant-HK", "zh-HK", "en-AU", etc.)
    if (this.languageMap[langCode]) return this.languageMap[langCode];

    // 2. Strip region subtag: "zh-TW" → "zh", "en-AU" → "en"
    const withoutRegion = langCode.split("-")[0];
    if (withoutRegion && this.languageMap[withoutRegion]) {
      return this.languageMap[withoutRegion];
    }

    // 3. ISO 639-1 two-letter prefix
    const iso2 = langCode.substring(0, 2).toLowerCase();
    if (this.languageMap[iso2]) return this.languageMap[iso2];

    // 4. Unknown → default to "en" (never auto — auto-detect causes mis-classification)
    return "en";
  }

  /**
   * Get all supported language codes (excludes "auto").
   */
  getSupportedLanguages() {
    return Object.keys(this.languageMap).filter((code) => code !== "auto");
  }

  /**
   * Check if a language code has explicit Whisper support.
   */
  isSupported(langCode) {
    const code = this.mapToWhisper(langCode);
    return code !== "en" || (langCode || "").startsWith("en");
  }

  // ── FIX (30Aug2026 v3): Shared STT prompt engine ─────────────────────────
  // Root cause of the "Cantonese → simplified Mandarin" bug: the ORIGINAL
  // BCP-47 lang (zh-HK / yue*) carries the Cantonese signal, but after
  // mapToWhisper() it collapses to "zh" and the prompt lookup keyed on "zh"
  // returned a MANDARIN SIMPLIFIED prompt — biasing the decoder to output
  // simplified Mandarin text (你们/这个/不是) instead of Cantonese (你哋/呢個/唔係).
  // Verified by direct CLI test (Sinji TTS audio, ggml-medium):
  //   -l zh + Mandarin prompt   → 你们帮我check一下这个API ❌ simplified
  //   -l zh + Cantonese prompt  → 你哋幫我 check 下呢個 API ✅ Cantonese
  // Prompt selection MUST use the original BCP-47 lang, not the whisper code.

  /**
   * True if the original BCP-47 lang means Cantonese (Hong Kong).
   * Detects: yue, yue-Hant, yue-Hant-HK, yue-HK, zh-HK, zh_HK, zh-Hant-HK.
   */
  isCantonese(origLang) {
    const l = String(origLang || "").toLowerCase().replace("_", "-");
    return l === "yue" || l.startsWith("yue-") ||
      l === "zh-hk" || l.startsWith("zh-hant-hk");
  }

  /**
   * True if the original BCP-47 lang means Traditional Chinese script
   * (Taiwan/Macau/Hant) — needs a Traditional-character prompt so the
   * decoder does not drift to simplified characters.
   */
  isTraditionalChinese(origLang) {
    const l = String(origLang || "").toLowerCase().replace("_", "-");
    if (this.isCantonese(origLang)) return false; // Cantonese has its own prompt
    return l === "zh-tw" || l.startsWith("zh-hant") || l === "zh-mo" || l.startsWith("zh-tw");
  }

  /**
   * Code-switching prompt for a given ORIGINAL BCP-47 lang.
   * Teaches the whisper decoder that (a) the target script/characters are
   * expected and (b) English tech words belong in the output (HK-style mix).
   * Returns null for English/auto (no prompt needed).
   */
  getSttPrompt(origLang) {
    if (!origLang || origLang === "auto") return null;
    const l = String(origLang).toLowerCase();
    if (l === "en" || l.startsWith("en-")) return null;

    if (this.isCantonese(origLang)) return this.STT_PROMPTS.yue;
    if (this.isTraditionalChinese(origLang)) return this.STT_PROMPTS["zh-TW"];

    const base = l.split(/[-_]/)[0];
    return this.STT_PROMPTS[base] || this.GENERIC_STT_PROMPT;
  }
}

// Prompt data lives on the prototype so every instance shares it.
STTLanguageMapper.prototype.STT_PROMPTS = {
  yue: "你哋幫我 check 下呢個 API 同 update 個 config file，啲嘢唔係噉乜嘢喇 OK",
  "zh-TW": "幫我 check 一下這個 API，再 update 那個 config 檔案，這些東西都沒問題 OK",
  zh: "帮我check一下这个API，再update那个config文件，这些东西都没问题OK",
  ja: "このAPIをcheckして、configをupdateしてください。問題ないですOK",
  ko: "이 API를 check하고 config를 update해 주세요. 괜찮아요 OK",
  es: "Checa esta API y actualiza el config, todo está bien OK",
  fr: "Vérifie cette API et update le config, c'est tout bon OK",
  de: "Check diese API und update die Config, alles gut OK",
  pt: "Checa essa API e atualiza o config, tá tudo bem OK",
  vi: "Check giúp tôi API này và update cái config, không sao OK",
  th: "ช่วย check API นี้และ update config หน่อย ไม่เป็นไร OK",
  id: "Cek API ini dan update config-nya, tidak masalah OK",
  it: "Controlla questa API e aggiorna il config, tutto ok OK",
  ru: "Проверь этот API и обнови config, всё в порядке OK",
  hi: "इस API को check करो और config update करो, सब ठीक है OK",
  ar: "تحقق من هذا الـ API وحدّث الـ config، كل شيء تمام OK",
};
STTLanguageMapper.prototype.GENERIC_STT_PROMPT =
  "Check the API and update the config file, the server is running fine OK.";

module.exports = STTLanguageMapper;
