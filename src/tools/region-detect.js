// ── Region detection: map system timezone → Places regionCode + locale ─────
// Wave 3.6 — place verification must work in EVERY country, not just AU/West.
// Google Places `regionCode` biases results (and honors local languages).

const { noteOnce } = require("../runtime/once-log");

const TZ_TO_REGION = {
  "Australia/Sydney": { region: "AU", locale: "zh-TW" }, // yoy home market — CJK-aware
  "Australia/Melbourne": { region: "AU", locale: "zh-TW" },
  "Australia/Brisbane": { region: "AU", locale: "en-AU" },
  "Australia/Perth": { region: "AU", locale: "en-AU" },
  "Australia/Adelaide": { region: "AU", locale: "en-AU" },
  "Asia/Hong_Kong": { region: "HK", locale: "zh-HK" },
  "Asia/Taipei": { region: "TW", locale: "zh-TW" },
  "Asia/Singapore": { region: "SG", locale: "en-SG" },
  "Asia/Macau": { region: "MO", locale: "zh-HK" },
  "Asia/Shanghai": { region: "CN", locale: "zh-CN", china: true },
  "Asia/Chongqing": { region: "CN", locale: "zh-CN", china: true },
  "Asia/Urumqi": { region: "CN", locale: "zh-CN", china: true },
  "Asia/Tokyo": { region: "JP", locale: "ja-JP" },
  "Asia/Seoul": { region: "KR", locale: "ko-KR" },
  "Asia/Kolkata": { region: "IN", locale: "en-IN" },
  "Asia/Dubai": { region: "AE", locale: "ar-AE" },
  "Asia/Bangkok": { region: "TH", locale: "th-TH" },
  "Asia/Kuala_Lumpur": { region: "MY", locale: "ms-MY" },
  "Asia/Jakarta": { region: "ID", locale: "id-ID" },
  "Asia/Manila": { region: "PH", locale: "en-PH" },
  "Asia/Ho_Chi_Minh": { region: "VN", locale: "vi-VN" },
  "Europe/London": { region: "GB", locale: "en-GB" },
  "Europe/Dublin": { region: "IE", locale: "en-IE" },
  "Europe/Paris": { region: "FR", locale: "fr-FR" },
  "Europe/Berlin": { region: "DE", locale: "de-DE" },
  "Europe/Zurich": { region: "CH", locale: "de-CH" },
  "Europe/Amsterdam": { region: "NL", locale: "nl-NL" },
  "Europe/Madrid": { region: "ES", locale: "es-ES" },
  "Europe/Lisbon": { region: "PT", locale: "pt-PT" },
  "Europe/Rome": { region: "IT", locale: "it-IT" },
  "Europe/Stockholm": { region: "SE", locale: "sv-SE" },
  "Europe/Warsaw": { region: "PL", locale: "pl-PL" },
  "America/New_York": { region: "US", locale: "en-US" },
  "America/Chicago": { region: "US", locale: "en-US" },
  "America/Denver": { region: "US", locale: "en-US" },
  "America/Los_Angeles": { region: "US", locale: "en-US" },
  "America/Toronto": { region: "CA", locale: "en-CA" },
  "America/Vancouver": { region: "CA", locale: "en-CA" },
  "Pacific/Auckland": { region: "NZ", locale: "en-NZ" },
};

function _detectRegion(cfg) {
  // Priority 1: explicit user country in config
  const country = cfg && cfg.user && cfg.user.country;
  if (country && /^[A-Z]{2}$/.test(country)) {
    const china = country === "CN";
    return { region: country, locale: undefined, china };
  }
  // Priority 2: system timezone
  let tz = "";
  try {
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch (e) {
    // EMPTY catch -> bounded log: still falls back to "" (region resolution unchanged),
    // but the first failure per process is now traceable instead of invisible.
    noteOnce("region-detect:system-timezone", e);
  }
  if (TZ_TO_REGION[tz]) return TZ_TO_REGION[tz];
  // Priority 3: prefix match (covers Asia/Shanghai-like variants + fallbacks)
  const prefix = tz.split("/")[0];
  if (prefix === "Australia") return TZ_TO_REGION["Australia/Sydney"];
  if (prefix === "Asia") {
    // Default Asia → HK (CJK-friendly, closest neutral hub for our market)
    return TZ_TO_REGION["Asia/Hong_Kong"];
  }
  if (prefix === "Europe") return TZ_TO_REGION["Europe/London"];
  if (prefix === "America") return TZ_TO_REGION["America/New_York"];
  if (prefix === "Pacific") return TZ_TO_REGION["Pacific/Auckland"];
  return { region: undefined, locale: undefined, china: false };
}

// China mainland: Google Places coverage is unreliable for local businesses.
// We still try (international chains / landmarks do exist there), but we must
// WARN the LLM so it does not present a thin Google hit as verified truth.
function _chinaNoticeBlock(query) {
  return [
    "⚠️ REGION NOTICE — query appears to originate from mainland China.",
    "Google Places coverage of Chinese local businesses is PARTIAL — a missing/no-result",
    "here does NOT mean the place does not exist. For full accuracy cross-check with",
    "Amap (高德地图 amap.com) or Dianping (大众点评 dianping.com) before answering.",
    "Never claim a Chinese local shop is closed/famous based on Google data alone.",
    "",
  ].join("\n");
}

module.exports = { _detectRegion, _chinaNoticeBlock };
