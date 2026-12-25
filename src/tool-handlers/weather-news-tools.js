"use strict";
/**
 * weather-news-tools.js — ToolExecutor mixin for get_weather / get_news.
 *
 * Thin adapter only: the data logic lives in src/tools/weather-news-service.js
 * (auto-first: MET Norway for weather, curated publisher RSS for news — no
 * login, no API key). This file just makes them callable as agent tools.
 *
 * Wiring: src/tool-executor.js requires { applyWeatherNewsMixin } and calls it
 * on ToolExecutor, same pattern as applyWebMixin.
 */

const svc = require("../tools/weather-news-service");

/**
 * [w1224 auto-defaults] The Capability tab saves the user's pick at
 * cfg.skills.<cap> = { auto, provider, model, key }. Until now nothing on the
 * runtime side read it, and get_weather threw "location is required" whenever
 * the user said nothing. Fall back to what the app already knows:
 *   provider → cfg.skills.<cap> (auto ON = "auto", OFF = saved provider)
 *   location → cfg.proactive.morningBriefing.city  (same city the briefing uses)
 *   news topic → cfg.proactive.morningBriefing.topics (the user's interests)
 */
function _pickProvider(cfg, cap) {
  const s = cfg && cfg.skills && cfg.skills[cap];
  if (s && s.auto === false && s.provider) return s.provider;
  return "auto";
}

function _briefingPrefs(cfg) {
  const mb = (cfg && cfg.proactive && cfg.proactive.morningBriefing) || {};
  return { city: mb.city || "", topics: mb.topics || "" };
}

function applyWeatherNewsMixin(ToolExecutor) {
  ToolExecutor.prototype._getWeather = async function (args = {}) {
    try {
      const cfg = (this && typeof this.loadConfig === "function" && this.loadConfig()) || {};
      const prefs = _briefingPrefs(cfg);
      const a = { ...args };
      if (!a.provider) a.provider = _pickProvider(cfg, "weather");
      if (!a.location) a.location = prefs.city || "Sydney";
      return await svc.fetchWeather(a);
    } catch (e) {
      return { success: false, error: String((e && e.message) || e) };
    }
  };

  ToolExecutor.prototype._getNews = async function (args = {}) {
    try {
      const cfg = (this && typeof this.loadConfig === "function" && this.loadConfig()) || {};
      const prefs = _briefingPrefs(cfg);
      const a = { ...args };
      if (!a.topic) a.topic = prefs.topics || "";
      if (!a.location) a.location = prefs.city || "";
      // [w1224b] honour the Capability tab pick for news too (was weather-only,
      // so a saved NewsAPI/GNews key was silently ignored and RSS served instead).
      if (!a.provider) a.provider = _pickProvider(cfg, "news");
      if (!a.apiKey) {
        const s = (cfg && cfg.skills && cfg.skills.news) || {};
        if (s.key) a.apiKey = s.key;
      }
      return await svc.fetchNews(a);
    } catch (e) {
      return { success: false, error: String((e && e.message) || e) };
    }
  };
}

module.exports = { applyWeatherNewsMixin, _pickProvider };
