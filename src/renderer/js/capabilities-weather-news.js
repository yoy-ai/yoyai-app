// ── Weather + News capability providers (w1224) ────────────────────────────
// The capability-tab settings cards (same design as the Web Search card) need
// a provider table under SKILL_PROVIDERS so skBuildProviderDropdown /
// skDetectAuto / skBuildAutoChain work unchanged for cap ids "weather"/"news".
//
// WHY a separate file: enhancement-stt-data.js (where SKILL_PROVIDERS lives)
// is byte-pinned by r104 G3 — editing that part would need a sha256 re-pin.
// This part loads AFTER the pinned data files and adds the two new caps at
// runtime; sk* consumers read the table at call time, so they pick it up.
//
// Load order (index.html): after capabilities-skills.js + enhancement-stt.js
// (window.SKILL_PROVIDERS bound) — see the script tag at the end of the list.
(function () {
  "use strict";
  const P = (window.SKILL_PROVIDERS = window.SKILL_PROVIDERS || {});

  if (!P.weather) {
    P.weather = [
      {
        value: "metno",
        label: "MET Norway — built-in forecast (free)",
        endpoint: "internal",
        keyId: null,
        models: [{ value: "compact", label: "Locationforecast 2.0" }],
      },
      {
        value: "openmeteo",
        label: "Open-Meteo — free (non-commercial)",
        endpoint: "internal",
        keyId: null,
        models: [{ value: "forecast", label: "Free forecast" }],
      },
    ];
  }

  if (!P.news) {
    P.news = [
      {
        value: "rss",
        label: "Built-in News (free) — curated RSS",
        endpoint: "internal",
        keyId: null,
        models: [{ value: "rss", label: "Built-in" }],
      },
      {
        value: "newsapi",
        label: "NewsAPI — keyed",
        endpoint: "https://newsapi.org",
        keyId: "newsapi",
        models: [{ value: "v2", label: "v2 everything" }],
      },
      {
        value: "gnews",
        label: "GNews — keyed",
        endpoint: "https://gnews.io",
        keyId: "gnews",
        models: [{ value: "v4", label: "v4 search" }],
      },
    ];
  }

  // Auto-detect priority — the table is a top-level const in
  // capabilities-skills-data.js; classic scripts share the global lexical
  // environment, so the bare identifier resolves here. typeof is safe when
  // the data part is absent (test harness without it).
  if (typeof SK_AUTO_PRIORITY !== "undefined") {
    if (!SK_AUTO_PRIORITY.weather) SK_AUTO_PRIORITY.weather = ["metno", "openmeteo"];
    if (!SK_AUTO_PRIORITY.news) SK_AUTO_PRIORITY.news = ["rss", "newsapi", "gnews"];
  }

  // Keyless (built-in) providers need no credential → always available.
  // Same single-owner list skDetectAuto / skChainEntryHtml read.
  if (typeof SK_KEYLESS_PROVIDERS !== "undefined") {
    for (const id of ["metno", "openmeteo", "rss"]) {
      if (!SK_KEYLESS_PROVIDERS.includes(id)) SK_KEYLESS_PROVIDERS.push(id);
    }
  }

  // ── legacy badge guard ───────────────────────────────────────────────────
  // loadSkillsAutoChains() (pinned host, r214 = 798 lines — do NOT edit) still
  // ends with a legacy "weather badge" block that reads
  // cfg.enhancements.weather.provider (wttr / open-meteo / openweather /
  // weatherapi) and overwrites sk-weather-badge + sk-weather-provider on every
  // Capability-tab open. Those ids now belong to the w1224 Weather card, so we
  // re-apply the card state right after the legacy pass to keep it truthful.
  const _origChains = window.loadSkillsAutoChains;
  if (typeof _origChains === "function" && !_origChains._wnWrapped) {
    const _wnChains = async function () {
      await _origChains.apply(this, arguments);
      for (const cap of ["weather", "news"]) {
        if (typeof window.skLoadSaved === "function") await window.skLoadSaved(cap);
        if (typeof window.skBuildAutoChain === "function") await window.skBuildAutoChain(cap);
      }
    };
    _wnChains._wnWrapped = true;
    window.loadSkillsAutoChains = _wnChains;
  }

  // Boot: build EVERY auto chain now — the six legacy caps (search, imagegen,
  // videogen, musicgen, vision, imageedit) plus weather/news. Without this the
  // legacy six were only ever built by showTab("skills"), so the Capabilities
  // tab opened on the static "⏳ Detecting…" placeholder with an empty provider
  // chain until that async pass finished. The wrapper installed above
  // re-asserts weather/news after the legacy weather-badge block, so this one
  // call covers all eight. [w1224c]
  function _wnBoot() {
    if (typeof window.loadSkillsAutoChains === "function") {
      try {
        const p = window.loadSkillsAutoChains();
        if (p && typeof p.catch === "function") {
          p.catch((e) =>
            console.debug("[renderer:capabilities-weather-news:boot]", String((e && e.message) || e).slice(0, 200)),
          );
        }
        return;
      } catch (e) {
        console.debug("[renderer:capabilities-weather-news:boot]", String((e && e.message) || e).slice(0, 200));
      }
    }
    for (const cap of ["weather", "news"]) {
      if (typeof window.skLoadSaved === "function") window.skLoadSaved(cap);
      if (typeof window.skBuildAutoChain === "function") window.skBuildAutoChain(cap);
    }
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", _wnBoot);
  } else {
    _wnBoot();
  }
})();
