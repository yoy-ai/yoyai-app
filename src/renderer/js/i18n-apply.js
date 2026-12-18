// ════════════════════════════════════════════════════════════════════
// i18n-apply.js — YOY UI Language Engine
// Loads AFTER i18n.js (TRANSLATIONS dict). Applies translations to the
// DOM, persists the choice, and exposes window.setUiLanguage().
//
// Priority: saved preference → OS locale → English
// ════════════════════════════════════════════════════════════════════
(function () {
  "use strict";

  var STORAGE_KEY = "YOY-account";
  var LANG_FLAG_KEY = "YOY-lang-picked"; // "1" after first explicit choice
  var currentLang = "en";

  // ── Bounded degraded-trail (AME W1110 A126) ──────────────────────────
  // Same convention as _ddTrail / _imgTrail / the account-tz band:
  //   per (site|code) dedupe, cap 6 lines per session, identity ONLY —
  //   never err.message, which carries user paths / raw storage payloads.
  // Why this file needs it: every failure below is a silent UX downgrade
  //   (language silently resets to the OS default, the main-process search
  //    floor keeps grading on the old language, the China-region brand swap
  //    is skipped, listeners never learn the language changed). None threw
  //    to the user; none left a single line in the log — support dead-ends.
  // Trailing ".warn" name is deliberate: this IS a warn sink, and it is the
  //   shape the silent-catch auditor recognises as handled.
  // The sink itself must never throw: a logging failure degrades to null.
  var _i18nTrail = (function () {
    var CAP = 6;
    var seen = Object.create(null);
    var count = 0;
    function code(err) {
      try {
        return String((err && (err.code || err.name)) || "Error").slice(0, 40);
      } catch (_) {
        /* best-effort: identity extraction must never throw */
        return "Error";
      }
    }
    return {
      warn: function (site, err) {
        try {
          var c = code(err);
          var k = site + "|" + c;
          if (seen[k]) return null;
          // Mark BEFORE the cap so a broken dependency can never become a retry storm.
          seen[k] = 1;
          if (count >= CAP) return null;
          count += 1;
          var line = "[i18n] degraded " + site + ": " + c;
          try {
            console.warn(line);
          } catch (_) {
            /* best-effort: console may be torn down */
          }
          return line;
        } catch (_) {
          /* best-effort: diagnostics must never break language application */
          return null;
        }
      },
    };
  })();

  // Locale → i18n key mapping (OS gives "zh-HK", "pt-BR" etc.)
  var LOCALE_MAP = {
    "zh-hk": "zh-HK",
    "zh-mo": "zh-HK",
    yue: "zh-HK",
    "zh-tw": "zh-TW",
    "zh-hant": "zh-TW",
    "zh-cn": "zh-CN",
    "zh-hans": "zh-CN",
    "zh-sg": "zh-CN",
    zh: "zh-CN",
    ja: "ja",
    ko: "ko",
    es: "es",
    "pt-br": "pt-BR",
    "pt-pt": "pt-PT",
    pt: "pt-PT",
    fr: "fr",
    de: "de",
    it: "it",
    nl: "nl",
    ru: "ru",
    uk: "uk",
    tr: "tr",
    pl: "pl",
    ar: "ar",
    hi: "hi",
    th: "th",
    vi: "vi",
    id: "id",
    ms: "ms",
    fil: "fil",
    tl: "fil",
  };

  function normalizeLocale(tag) {
    if (!tag) return null;
    var lower = String(tag).toLowerCase();
    if (LOCALE_MAP[lower]) return LOCALE_MAP[lower];
    var base = lower.split("-")[0];
    return LOCALE_MAP[base] || (base.length === 2 ? base : null);
  }

  function detectOsLanguage() {
    var candidates = [navigator.language].concat(navigator.languages || []);
    for (var i = 0; i < candidates.length; i++) {
      var mapped = normalizeLocale(candidates[i]);
      if (mapped && hasPack(mapped)) return mapped;
    }
    return "en";
  }

  function hasPack(lang) {
    return typeof TRANSLATIONS !== "undefined" && TRANSLATIONS && !!TRANSLATIONS[lang];
  }

  // Single storage read for both the getter and the writer. Two failure modes
  // used to vanish inside a duplicated nested IIFE: storage denied outright
  // (private mode / disabled storage) and a corrupt payload. Both still
  // continue with an empty object - but on the record.
  function readStore() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}") || {};
    } catch (e) {
      // Denied storage means the saved preference is unknowable, so boot()
      // falls through to OS locale detection. One bounded trail makes
      // "my language keeps resetting itself" diagnosable instead of invisible.
      _i18nTrail.warn("saved-lang-read", e);
      return {};
    }
  }

  function getSavedLanguage() {
    try {
      var saved = readStore();
      if (saved.uiLanguage && hasPack(saved.uiLanguage)) return saved.uiLanguage;
    } catch (e) {
      // Guard for a hostile TRANSLATIONS/getter: the language is simply
      // unknown and the OS locale wins. Never let boot() die here.
      _i18nTrail.warn("saved-lang-apply", e);
    }
    return null;
  }

  function persistLanguage(lang, picked) {
    try {
      var saved = readStore();
      saved.uiLanguage = lang;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
    } catch (e) {
      // Quota / private-mode write failure: the user's choice silently does not
      // survive a relaunch. Never block the UI (fail-open below), but say so.
      _i18nTrail.warn("lang-persist", e);
    }
    // #3 — mirror to config so the main-process search floor can read the UI
    // language for exact engine gating (best-effort; never block the UI).
    // [P0 FIX 2026-09-24] `picked=true` writes the explicit langPicked marker —
    // file-based proof of user choice that survives localStorage wipes.
    try {
      if (window.YOY && typeof window.YOY.saveUiLanguage === "function") {
        window.YOY.saveUiLanguage(lang, picked === true);
      }
    } catch (e) {
      // Best-effort mirror to the main process: the UI still switches, but the
      // exact-engine search floor keeps grading against the OLD language.
      _i18nTrail.warn("lang-config-mirror", e);
    }
  }

  // ── Copy resolver ─────────────────────────────────────────────────
  // [AME C595] SET-10: a pack entry is only "real copy" when it is a
  // non-blank string that is not the raw key echoed back.
  //   • 1058 entries across the 12 non-English beta packs ship "" (never
  //     translated) and 192 more shipped the key itself (e.g. it.api_grok45
  //     = "api_grok45"). Rendering those wrote an EMPTY label or a raw key
  //     into Settings for nl/pl/uk/id/ms/th/it/tr/ar/hi/ru/vi readers.
  //   • Rule (never go silent): fall back to EN, then leave the shipped DOM
  //     text untouched — never blank, never a raw key.
  function isRealCopy(v, key) {
    return typeof v === "string" && v.trim() !== "" && v !== key;
  }

  function resolveCopy(pack, key) {
    if (!key) return null;
    if (pack && isRealCopy(pack[key], key)) return pack[key];
    var en = TRANSLATIONS && TRANSLATIONS.en;
    if (en && en !== pack && isRealCopy(en[key], key)) return en[key];
    return null;
  }

  // ── Core: apply TRANSLATIONS[lang] to every data-i18n element ──

  // [winp-49, Windows 2ae952bb parity] 9+ i18n keys per locale ship emphasis
  // markup (e.g. chat_welcome_prereq2 "...in <strong>Settings → API</strong>")
  // but .textContent rendered the tags literally in the UI. Safe subset:
  // escape ALL HTML first, then release ONLY bare <strong>/<b>/<em>/<br>
  // (attribute-free by construction — nothing else can pass), so emphasis
  // renders while the XSS surface stays identical to plain textContent.
  function renderI18nCopy(el, copy) {
    var s = String(copy);
    if (s.indexOf("<") === -1) { el.textContent = s; return; }
    var escaped = s
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/&lt;(\/?)(strong|b|em|br)&gt;/gi, function (_all, slash, tag) {
        return "<" + slash + tag.toLowerCase() + ">";
      });
    el.innerHTML = escaped;
  }

  function applyI18n(lang) {
    if (!hasPack(lang)) lang = "en";
    currentLang = lang;

    var pack = TRANSLATIONS[lang];
    var applied = 0,
      missed = 0;

    // 1. textContent for data-i18n
    var nodes = document.querySelectorAll("[data-i18n]");
    for (var i = 0; i < nodes.length; i++) {
      var key = nodes[i].getAttribute("data-i18n");
      var copy = resolveCopy(pack, key);
      if (copy != null) {
        renderI18nCopy(nodes[i], copy);
        applied++;
      } else {
        missed++;
      }
    }

    // 2. placeholders
    var phNodes = document.querySelectorAll("[data-i18n-placeholder]");
    for (var j = 0; j < phNodes.length; j++) {
      var pKey = phNodes[j].getAttribute("data-i18n-placeholder");
      var phCopy = resolveCopy(pack, pKey);
      if (phCopy != null) phNodes[j].setAttribute("placeholder", phCopy);
    }

    // 3. titles (tooltips)
    var tNodes = document.querySelectorAll("[data-i18n-title]");
    for (var k = 0; k < tNodes.length; k++) {
      var tKey = tNodes[k].getAttribute("data-i18n-title");
      var tCopy = resolveCopy(pack, tKey);
      if (tCopy != null) tNodes[k].setAttribute("title", tCopy);
    }

    // 4. html lang attribute (screen readers, font selection)
    document.documentElement.setAttribute("lang", lang);

    // 5. RTL support for Arabic
    document.documentElement.setAttribute("dir", lang === "ar" ? "rtl" : "ltr");

    // 6. Sync the Account dropdown if present
    var sel = document.getElementById("ui-language");
    if (sel) sel.value = lang;

    // 7. Re-run brand substitution (china region: YOY → 您的AI)
    if (typeof window.__reapplyBrand === "function") {
      try {
        window.__reapplyBrand();
      } catch (e) {
        // China-region brand substitution (YOY -> the localized brand) failed;
        // the UI keeps the untranslated brand. Non-fatal for the language pass.
        _i18nTrail.warn("brand-reapply", e);
      }
    }

    // 8. Notify listeners (topic sidebar, dynamic renderers)
    try {
      window.dispatchEvent(
        new CustomEvent("yoy-language-changed", {
          detail: { lang: lang },
        }),
      );
    } catch (e) {
      // Topic sidebar / dynamic renderers re-render off this event; if the
      // dispatch dies they keep the previous language with no trace anywhere.
      _i18nTrail.warn("lang-event-dispatch", e);
    }

    console.log("[i18n] Applied '" + lang + "' — " + applied + " nodes, " + missed + " missing keys");
    return applied;
  }

  // ── Global t() helper for dynamic renderers (topic sidebar, rich cards, toasts) ──
  // t(key, fallback) → translated string or fallback/en/original. Never throws.
  // [AME C595] SET-10: blank and key-echo pack values count as MISSING, so a
  // dialog in Dutch/Italian/Thai shows the English sentence instead of "" or
  // "per_this_page_shapes_how_yoy_talks_and_wor" (192 such entries shipped).
  window.t = function (key, fallback) {
    try {
      if (typeof TRANSLATIONS === "undefined" || !TRANSLATIONS) return fallback !== undefined ? fallback : key;
      var lang = (typeof currentLang !== "undefined" && currentLang) || "en";
      var pack = TRANSLATIONS[lang] || TRANSLATIONS.en || {};
      if (isRealCopy(pack[key], key)) return pack[key];
      var en = (TRANSLATIONS.en || {})[key];
      if (isRealCopy(en, key)) return en;
      return fallback !== undefined ? fallback : key;
    } catch (e) {
      return fallback !== undefined ? fallback : key;
    }
  };

  // ── Public API ──
  // #2 — public setter: persist (localStorage + config) then apply
  window.setUiLanguage = function (lang, opts) {
    opts = opts || {};
    if (!hasPack(lang)) {
      console.warn("[i18n] No pack for '" + lang + "' — keeping " + currentLang);
      return false;
    }
    persistLanguage(lang, opts.userPicked === true);
    localStorage.setItem(LANG_FLAG_KEY, "1");
    applyI18n(lang);
    if (opts.toast !== false && typeof showToast === "function") {
      showToast("🌐 " + (TRANSLATIONS[lang].lang_name || lang), "success");
    }
    return true;
  };

  window.getUiLanguage = function () {
    return currentLang;
  };
  window.__i18nApply = applyI18n; // internal re-apply after dynamic DOM injection
  // [AME C595] diagnostics hook (set10-settings-i18n-sync.test.js): what copy
  // would this key render as, and is it real copy rather than ""/raw key?
  window.__i18nResolve = function (key, lang) {
    return resolveCopy(TRANSLATIONS[lang || currentLang] || TRANSLATIONS.en, key);
  };

  // ── Boot language control painter ───────────────────────────────────
  // [A1 2026-11-24] Single owner for repainting #ui-language at boot.
  // Before this, the boot paint lived in index-inline-1.js and was a no-op:
  // it read localStorage["YOY-ui-lang"] (a key nothing ever writes — real
  // persistence is STORAGE_KEY.uiLanguage) and called an `applyUILanguage`
  // symbol defined nowhere. So the Settings dropdown kept showing whatever
  // the DOM shipped with.
  async function restoreLanguageControl() {
    var lang = null;
    try {
      // Fast path ONLY when the explicit-pick flag is present: boot() itself
      // writes uiLanguage for an OS-detected default, and that value must never
      // masquerade as a user choice.
      if (localStorage.getItem(LANG_FLAG_KEY) === "1") {
        var raw = localStorage.getItem(STORAGE_KEY);
        var saved = raw ? JSON.parse(raw) || {} : {};
        if (typeof saved.uiLanguage === "string" && saved.uiLanguage) lang = saved.uiLanguage;
      }
    } catch (e) {
      // Denied storage: the persisted preference is unknowable, so the control
      // keeps the DOM default and boot()'s OS-detected language stays visible.
      _i18nTrail.warn("lang-control-read", e);
    }
    if (!lang) {
      // ── Durable fallback ────────────────────────────────────────────
      // A Windows userData wipe drops localStorage but NOT the config file
      // (index.html:16441 documents the wipe). config.ui.langPicked === true is
      // file-based proof that a human chose this language, so replay it instead
      // of booting in the OS language and telling the user their choice was
      // never made. A detected/first-launch default (langPicked !== true) is
      // never replayed — that would invent a pick.
      try {
        var cfg = window.YOY && typeof window.YOY.loadConfig === "function" ? await window.YOY.loadConfig() : null;
        var ui = (cfg && cfg.ui) || {};
        if (ui.langPicked === true && typeof ui.language === "string" && ui.language) lang = ui.language;
      } catch (e) {
        // Config unreadable: the control keeps the DOM default. Boot continues.
        _i18nTrail.warn("lang-control-config", e);
      }
    }
    if (!lang) return false;
    // The config may carry any BCP-47 tag ("zh-Hant"), but #ui-language only has
    // the shipped option codes ("zh-TW"). Painting an unmapped tag would set the
    // control to "" — a blank dropdown, worse than the bug being fixed. Map
    // first; if the value maps to no pack, leave the control alone and say so.
    if (!hasPack(lang)) {
      var mapped = normalizeLocale(lang);
      if (!mapped || !hasPack(mapped)) {
        _i18nTrail.warn("lang-control-unknown", null);
        return false;
      }
      lang = mapped;
    }
    var el = document.getElementById("ui-language");
    if (el) el.value = lang;
    applyI18n(lang);
    // Self-heal the wipe: rewrite the fast-path record so the next boot does not
    // depend on the config read. Best-effort — the control is already correct.
    try {
      persistLanguage(lang, true);
    } catch (e) {
      _i18nTrail.warn("lang-control-repersist", e);
    }
    return true;
  }

  // ── Boot: resolve + apply as early as possible ──
  function boot() {
    var saved = getSavedLanguage();
    var lang = saved || detectOsLanguage();
    applyI18n(lang);
    // ORDER MATTERS: persistLanguage() mirrors into config.ui.language. If we
    // wrote the OS-detected language before the config backstop had a chance to
    // read config.ui.langPicked, a localStorage wipe would overwrite the human's
    // explicit choice with the OS locale — and langPicked would still say
    // "chosen", so every later boot would replay the wrong language. Wait for
    // the backstop, and only persist the detected default when it did not win.
    var hasBackstop = false;
    try {
      hasBackstop = !!(window.YOY && typeof window.YOY.loadConfig === "function");
    } catch (e) {
      _i18nTrail.warn("lang-control-boot", e);
    }
    if (!hasBackstop) {
      // No config backstop to consult: nothing can be clobbered, so keep the
      // original synchronous persist (and its bounded failure trail).
      restoreLanguageControl().catch(function (e) {
        _i18nTrail.warn("lang-control-boot", e);
      });
      if (!saved) persistLanguage(lang);
      return;
    }
    restoreLanguageControl().then(function (restored) {
      if (restored) return;
      // If user never explicitly picked, remember the detected one so
      // the Account dropdown shows reality (but no "picked" flag — the
      // first-launch picker still shows for truly fresh installs).
      if (!saved) persistLanguage(lang);
    }).catch(function (e) {
      _i18nTrail.warn("lang-control-boot", e);
      if (!saved) persistLanguage(lang);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }

  // Re-apply 1s after load — catches late-rendered tabs/sections
  window.addEventListener("load", function () {
    setTimeout(function () {
      applyI18n(currentLang);
    }, 1000);
  });
})();
