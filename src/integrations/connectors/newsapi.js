// ============================================
// YOYAI NewsAPI Connector
// Auth: API key
// Tools: top_headlines, search_news, trending_topics
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class NewsAPIConnector extends BaseConnector {
  constructor() {
    super("newsapi", {
      name: "NewsAPI",
      category: "apps",
      authType: "apikey",
      description: "Get latest news headlines, search news articles, and trending topics.",
      requiredFields: [
        {
          key: "apiKey",
          label: "API Key",
          type: "password",
          placeholder: "xxx",
          help: "newsapi.org → Get API Key (free tier available)",
        },
      ],
      tools: [
        {
          name: "top_headlines",
          description: "Get top headlines from a country or category.",
          parameters: {
            type: "object",
            properties: {
              country: { type: "string", description: "Country code (e.g., au, us, gb)", default: "au" },
              category: {
                type: "string",
                description: "Category: general, business, technology, sports, entertainment, health, science",
                default: "general",
              },
              pageSize: { type: "number", description: "Number of articles (max 100)", default: 20 },
            },
            required: [],
          },
        },
        {
          name: "search_news",
          description: "Search for news articles by keyword.",
          parameters: {
            type: "object",
            properties: {
              q: { type: "string", description: "Search query" },
              from: { type: "string", description: "From date (YYYY-MM-DD)", default: "" },
              sortBy: {
                type: "string",
                description: "Sort by: relevance, publishedAt, popularity",
                default: "publishedAt",
              },
              pageSize: { type: "number", description: "Number of results", default: 20 },
            },
            required: ["q"],
          },
        },
        {
          name: "trending_topics",
          description: "Get trending/popular topics (uses top headlines as proxy).",
          parameters: {
            type: "object",
            properties: {
              country: { type: "string", description: "Country code", default: "au" },
              pageSize: { type: "number", description: "Number of headlines", default: 10 },
            },
            required: [],
          },
        },
      ],
    });
  }

  _apiRequest(method, endpoint, data = null) {
    return new Promise((resolve, reject) => {
      const apiKey = this.credentials.apiKey;
      const params = data
        ? Object.keys(data)
            .filter((k) => data[k])
            .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(data[k])}`)
            .join("&")
        : "";
      const path = `/v2/${endpoint}${params ? "?" + params + "&" : "?"}apiKey=${apiKey}`;

      const options = {
        hostname: "newsapi.org",
        path: path,
        method: method,
        headers: {
          Accept: "application/json",
        },
      };

      const req = https.request(options, (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => {
          try {
            const json = JSON.parse(body);
            if (res.statusCode >= 400) {
              const errMsg = json.message || json.error || `HTTP ${res.statusCode}`;
              reject(new Error(errMsg));
            } else if (json.status === "error") {
              reject(new Error(json.message || "NewsAPI error"));
            } else {
              resolve(json);
            }
          } catch (e) {
            reject(new Error("Invalid NewsAPI response"));
          }
        });
      });

      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("NewsAPI timeout"));
      });

      req.end();
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.apiKey) {
        return { success: false, message: "NewsAPI key is required." };
      }
      const result = await this._apiRequest("GET", "top-headlines", { country: "au", pageSize: 1 });
      return { success: true, message: `Connected! Found ${result.totalResults} headlines.` };
    } catch (e) {
      return { success: false, message: `NewsAPI connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.apiKey) {
      return { error: "NewsAPI is not configured. Please add your API key." };
    }

    try {
      switch (toolName) {
        case "top_headlines":
          return await this._topHeadlines(args.country || "au", args.category || "general", args.pageSize || 20);
        case "search_news":
          return await this._searchNews(args.q, args.from || "", args.sortBy || "publishedAt", args.pageSize || 20);
        case "trending_topics":
          return await this._trendingTopics(args.country || "au", args.pageSize || 10);
        default:
          return { error: `Unknown NewsAPI tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `NewsAPI error: ${e.message}` };
    }
  }

  async _topHeadlines(country, category, pageSize) {
    const data = await this._apiRequest("GET", "top-headlines", {
      country,
      category,
      pageSize: Math.min(pageSize, 100),
    });
    const articles = data.articles.map((a) => ({
      title: a.title,
      description: a.description,
      url: a.url,
      source: a.source?.name,
      publishedAt: a.publishedAt,
      author: a.author,
    }));
    return { success: true, articles, total: data.totalResults };
  }

  async _searchNews(q, from, sortBy, pageSize) {
    const params = { q, pageSize: Math.min(pageSize, 100) };
    if (from) params.from = from;
    if (sortBy) params.sortBy = sortBy;
    const data = await this._apiRequest("GET", "everything", params);
    const articles = data.articles.map((a) => ({
      title: a.title,
      description: a.description,
      url: a.url,
      source: a.source?.name,
      publishedAt: a.publishedAt,
      author: a.author,
    }));
    return { success: true, articles, total: data.totalResults };
  }

  async _trendingTopics(country, pageSize) {
    const data = await this._apiRequest("GET", "top-headlines", {
      country,
      pageSize: Math.min(pageSize, 100),
    });
    // Extract unique sources as trending "topics"
    const sources = [...new Set(data.articles.map((a) => a.source?.name).filter(Boolean))];
    const topics = data.articles.slice(0, pageSize).map((a) => ({
      title: a.title,
      source: a.source?.name,
      description: a.description,
    }));
    return { success: true, topics, trending_sources: sources, total: data.totalResults };
  }
}

module.exports = NewsAPIConnector;
