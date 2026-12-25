/**
 * W1224 — Weather + News capability (auto-first, no login, no API key).
 *
 * [Boss directive 2026-12-24] the capability tab had no weather / news input,
 * and morning-briefing asked the model to "Use web search" for every weather
 * and headline lookup — a full browser research loop per briefing.
 *
 * Locks:
 *   1. weather-news-service is auto-first: MET Norway (free, CC BY 4.0,
 *      commercial OK) is the default weather provider; Open-Meteo is only a
 *      fallback (its free tier is non-commercial).
 *   2. RSS parsing + tag stripping are pure and offline-testable.
 *   3. The two tools are registered in tool-defs + TOOLS_TIER1/TIER2.
 *   4. The briefing prompts point at get_weather / get_news, not web search.
 */
const path = require("path");

const SRC = path.join(__dirname, "..", "..");
const svc = require(path.join(SRC, "tools", "weather-news-service.js"));
const coreDefs = require(path.join(SRC, "runtime", "sdk", "tool-defs-core.js"));
const tier = require(path.join(SRC, "runtime", "sdk", "tools", "tool-tables-tier.js"));

describe("w1224 weather + news capability", () => {
  test("service exposes fetchWeather / fetchNews / parseRss and curated feeds", () => {
    expect(typeof svc.fetchWeather).toBe("function");
    expect(typeof svc.fetchNews).toBe("function");
    expect(typeof svc.parseRss).toBe("function");
    expect(Array.isArray(svc.NEWS_FEEDS)).toBe(true);
    expect(svc.NEWS_FEEDS.length).toBeGreaterThan(2);
    // every curated feed is https — no key, no login
    for (const f of svc.NEWS_FEEDS) expect(f.url.startsWith("https://")).toBe(true);
  });

  test("parseRss extracts title/link/summary/published from an RSS item", () => {
    const xml =
      "<rss><channel><item>" +
      "<title>Test headline &amp; more</title>" +
      "<link>https://example.com/a</link>" +
      "<description><![CDATA[<p>Some <b>body</b></p>]]></description>" +
      "<pubDate>Wed, 24 Dec 2026 00:00:00 GMT</pubDate>" +
      "</item></channel></rss>";
    const items = svc.parseRss(xml, { id: "x", name: "X" });
    expect(items.length).toBe(1);
    expect(items[0].title).toBe("Test headline & more");
    expect(items[0].link).toBe("https://example.com/a");
    expect(items[0].summary).toBe("Some body");
    expect(items[0].source).toBe("X");
  });

  test("geocode fast-path accepts lat,lon without any network call", async () => {
    const g = await svc.geocode("-33.87, 151.21");
    expect(g.lat).toBeCloseTo(-33.87, 2);
    expect(g.lon).toBeCloseTo(151.21, 2);
  });

  test("both tools are exported from tool-defs-core and wired in TIER1 + TIER2", () => {
    expect(coreDefs.getWeather).toBeTruthy();
    expect(coreDefs.getNews).toBeTruthy();
    expect(tier.TOOLS_TIER1.get_weather).toBe(coreDefs.getWeather);
    expect(tier.TOOLS_TIER1.get_news).toBe(coreDefs.getNews);
    expect(tier.TOOLS_TIER2.get_weather).toBe(coreDefs.getWeather);
  });

  test("briefing prompts use get_weather / get_news instead of web search", () => {
    const fs = require("fs");
    const src = fs.readFileSync(path.join(SRC, "runtime", "routine-agent", "morning-briefing.js"), "utf8");
    expect(src).toMatch(/get_weather tool/);
    expect(src).toMatch(/get_news tool/);
    expect(src).not.toMatch(/Use web search to get real data/);
    expect(src).not.toMatch(/Use web search for current stories/);
  });

  test("Capability tab renders Weather + News as FREE/ON core cards", () => {
    const fs = require("fs");
    const src = fs.readFileSync(path.join(SRC, "renderer", "js", "enhanced-functions.js"), "utf8");
    // EF_CORE_CARDS entries — rendered as the "Always on — free" grid at the top
    // of the Capabilities tab. Both are keyless, so they belong to the core
    // grid, not the API-key-unlocked grid.
    expect(src).toMatch(/\{ cap: "weather", icon: "⛅", name: "Weather"/);
    expect(src).toMatch(/\{ cap: "news", icon: "📰", name: "News"/);
  });

  test("auto-defaults: capability-tab provider pick + briefing city/topics feed the tools", () => {
    const { _pickProvider } = require(path.join(SRC, "tool-handlers", "weather-news-tools.js"));
    // auto ON (or no saved entry) → "auto" chain; auto OFF → the saved provider
    expect(_pickProvider({}, "weather")).toBe("auto");
    expect(_pickProvider({ skills: { weather: { auto: true, provider: "openmeteo" } } }, "weather")).toBe("auto");
    expect(_pickProvider({ skills: { weather: { auto: false, provider: "openmeteo" } } }, "weather")).toBe("openmeteo");
    expect(_pickProvider({ skills: { news: { auto: false, provider: "newsapi" } } }, "news")).toBe("newsapi");
    // handler injects location/topic from the briefing prefs when args omit them
    const { applyWeatherNewsMixin } = require(path.join(SRC, "tool-handlers", "weather-news-tools.js"));
    function FakeExec() {}
    applyWeatherNewsMixin(FakeExec);
    const fe = new FakeExec();
    fe.loadConfig = () => ({
      proactive: { morningBriefing: { city: "Sydney", topics: "technology, AI, business" } },
      skills: { weather: { auto: false, provider: "openmeteo" } },
    });
    let seen = null;
    const orig = svc.fetchWeather;
    svc.fetchWeather = async (a) => {
      seen = a;
      return { success: true };
    };
    return fe._getWeather({}).then(() => {
      svc.fetchWeather = orig;
      expect(seen.location).toBe("Sydney");
      expect(seen.provider).toBe("openmeteo");
    });
  });

  test("weather/news card guards against the legacy badge overwrite in loadSkillsAutoChains", () => {
    const fs = require("fs");
    const src = fs.readFileSync(path.join(SRC, "renderer", "js", "capabilities-weather-news.js"), "utf8");
    // The pinned host (capabilities-skills.js) still ends loadSkillsAutoChains
    // with a legacy weather badge block that rewrites sk-weather-badge from
    // cfg.enhancements.weather.provider (wttr …). Our card re-asserts after it.
    expect(src).toMatch(/window\.loadSkillsAutoChains = _wnChains/);
    expect(src).toMatch(/skLoadSaved\(cap\)/);
  });

  test("[w1224b] news provider pick is honoured (keyed NewsAPI/GNews) and falls back to RSS", () => {
    // provider routing is pure — no network
    expect(svc.resolveNewsProvider("auto", "")).toBe("rss");
    expect(svc.resolveNewsProvider("newsapi", "")).toBe("rss"); // no key → built-in RSS
    expect(svc.resolveNewsProvider("newsapi", "k")).toBe("newsapi");
    expect(svc.resolveNewsProvider("gnews", "k")).toBe("gnews");
    expect(svc.resolveNewsProvider("rss", "k")).toBe("rss");
    // _getNews passes the saved news provider + key to the service
    const { applyWeatherNewsMixin } = require(path.join(SRC, "tool-handlers", "weather-news-tools.js"));
    function FakeExec2() {}
    applyWeatherNewsMixin(FakeExec2);
    const fe = new FakeExec2();
    fe.loadConfig = () => ({
      proactive: { morningBriefing: { city: "Sydney", topics: "AI" } },
      skills: { news: { auto: false, provider: "newsapi", key: "test-key" } },
    });
    let seen = null;
    const orig = svc.fetchNews;
    svc.fetchNews = async (a) => {
      seen = a;
      return { success: true };
    };
    return fe._getNews({}).then(() => {
      svc.fetchNews = orig;
      expect(seen.provider).toBe("newsapi");
      expect(seen.apiKey).toBe("test-key");
      expect(seen.location).toBe("Sydney");
    });
  });

  test("[w1224b] geocode result is cached — 2nd lookup makes 0 extra network calls", async () => {
    svc.clearCache();
    const realFetch = global.fetch;
    let calls = 0;
    global.fetch = async () => {
      calls++;
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([{ display_name: "Sydney, NSW, Australia", lat: "-33.87", lon: "151.21" }]),
      };
    };
    try {
      const a = await svc.geocode("Sydney");
      const b = await svc.geocode("Sydney");
      expect(calls).toBe(1);
      expect(a.lat).toBeCloseTo(-33.87, 2);
      expect(b.name).toMatch(/Sydney/);
    } finally {
      global.fetch = realFetch;
      svc.clearCache();
    }
  });
});
