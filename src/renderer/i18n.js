// knip-ignore: loaded via <script src="i18n.js"> in index.html — not a CommonJS import
// YOY AI Agent — Full Multi-Language Translation System (aggregator form)
// Supports: en, zh-HK, zh-TW, zh-CN, ja, ko, es, pt, fr, de, it, ru, th, vi, id, ms, hi, ar, tr, pl, nl, fil, uk (23 languages)
//
// ARCHITECTURE (AME Cycle 7, 2026-10-18): this file WAS a 2.8MB/46,328-line data monolith.
// The 23 language packs now live in i18n/packs/<lang>.js — each is an IIFE that registers
// itself into the global TRANSLATIONS map (byte-for-byte extraction, verified equal to the
// original object). index.html loads all packs BEFORE this file; this aggregator simply
// normalises the global. Runtime consumers (i18n-apply.js, boot-selfcheck.js,
// brand-runtime.js, account-billing.js) read the TRANSLATIONS global — unchanged contract.
// Coverage guards: src/tests/unit/r17-i18n-coverage-guard.test.js reads i18n/packs/ directly.
(function () {
  var G = typeof window !== "undefined" ? window : globalThis;
  if (!G.TRANSLATIONS || typeof G.TRANSLATIONS !== "object") {
    // No packs loaded (e.g. someone required this file directly) — degrade to empty;
    // i18n-apply falls back to raw keys rather than crashing.
    G.TRANSLATIONS = {};
  }
  var TRANSLATIONS = G.TRANSLATIONS;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { TRANSLATIONS }; // convenience for tooling/tests only — not used by the app
  }
})();
