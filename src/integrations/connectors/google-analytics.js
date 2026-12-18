// ============================================
// YOYAI Google Analytics 4 Connector
// Every serious website runs GA4
// Auth: OAuth Access Token (reuses Gmail OAuth or standalone)
// API: https://developers.google.com/analytics/devguides/reporting/data/v1
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class GoogleAnalyticsConnector extends BaseConnector {
  constructor() {
    super("google-analytics", {
      name: "Google Analytics",
      category: "marketing",
      authType: "apikey",
      description:
        "Query GA4 website traffic, user behaviour, conversions and real-time data via the Google Analytics Data API.",
      requiredFields: [
        {
          key: "accessToken",
          label: "OAuth Access Token",
          type: "password",
          placeholder: "ya29...",
          help: "Generate via Google OAuth Playground with scope: https://www.googleapis.com/auth/analytics.readonly",
        },
        {
          key: "propertyId",
          label: "GA4 Property ID",
          type: "text",
          placeholder: "123456789",
          help: 'Google Analytics → Admin → Property Settings → Property ID (numbers only, no "properties/" prefix)',
        },
      ],
      tools: [
        {
          name: "get_realtime",
          description: "Get real-time active users and page views.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "get_overview",
          description: "Get sessions, users, pageviews and bounce rate.",
          parameters: {
            type: "object",
            properties: {
              days: {
                type: "number",
                default: 28,
                description: "Number of days to look back",
              },
            },
            required: [],
          },
        },
        {
          name: "get_top_pages",
          description: "Get the top landing pages by session count.",
          parameters: {
            type: "object",
            properties: {
              days: { type: "number", default: 28 },
              limit: { type: "number", default: 10 },
            },
            required: [],
          },
        },
        {
          name: "get_traffic_sources",
          description: "Get traffic sources (organic, direct, referral, paid).",
          parameters: {
            type: "object",
            properties: { days: { type: "number", default: 28 } },
            required: [],
          },
        },
        {
          name: "get_devices",
          description: "Get device breakdown (desktop, mobile, tablet).",
          parameters: {
            type: "object",
            properties: { days: { type: "number", default: 28 } },
            required: [],
          },
        },
        {
          name: "get_countries",
          description: "Get top countries by user count.",
          parameters: {
            type: "object",
            properties: {
              days: { type: "number", default: 28 },
              limit: { type: "number", default: 10 },
            },
            required: [],
          },
        },
        {
          name: "get_conversions",
          description: "Get conversion events and goal completions.",
          parameters: {
            type: "object",
            properties: { days: { type: "number", default: 28 } },
            required: [],
          },
        },
        {
          name: "run_report",
          description: "Run a custom GA4 report with any dimensions/metrics.",
          parameters: {
            type: "object",
            properties: {
              dimensions: {
                type: "array",
                items: { type: "string" },
                description: 'e.g. ["date","country"]',
              },
              metrics: {
                type: "array",
                items: { type: "string" },
                description: 'e.g. ["sessions","activeUsers"]',
              },
              days: { type: "number", default: 28 },
              limit: { type: "number", default: 20 },
            },
            required: ["dimensions", "metrics"],
          },
        },
      ],
    });
  }

  _report(body) {
    return new Promise((resolve, reject) => {
      const pid = (this.credentials?.propertyId || "").replace(/^properties\//, "");
      const post = JSON.stringify(body);
      const opts = {
        hostname: "analyticsdata.googleapis.com",
        port: 443,
        path: `/v1beta/properties/${pid}:runReport`,
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.credentials?.accessToken}`,
          "Content-Type": "application/json",
          "User-Agent": "YOY-AI/1.0",
        },
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            const json = JSON.parse(data);
            if (res.statusCode === 401) return reject(new Error("Invalid or expired Google Analytics token."));
            if (res.statusCode === 403)
              return reject(new Error("No access to this GA4 property. Check the property ID and token scopes."));
            if (res.statusCode >= 400) return reject(new Error(json.error?.message || `GA4 error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid GA4 API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(20000, () => {
        req.destroy();
        reject(new Error("GA4 API timeout"));
      });
      req.write(post);
      req.end();
    });
  }

  _realtimeReport(body) {
    return new Promise((resolve, reject) => {
      const pid = (this.credentials?.propertyId || "").replace(/^properties\//, "");
      const post = JSON.stringify(body);
      const opts = {
        hostname: "analyticsdata.googleapis.com",
        port: 443,
        path: `/v1beta/properties/${pid}:runRealtimeReport`,
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.credentials?.accessToken}`,
          "Content-Type": "application/json",
          "User-Agent": "YOY-AI/1.0",
        },
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            resolve(JSON.parse(data));
          } catch (e) {
            reject(new Error("Invalid GA4 response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("GA4 timeout"));
      });
      req.write(post);
      req.end();
    });
  }

  _parseRows(result, dimNames, metNames) {
    return (result.rows || []).map((row) => {
      const out = {};
      (row.dimensionValues || []).forEach((v, i) => {
        out[dimNames[i]] = v.value;
      });
      (row.metricValues || []).forEach((v, i) => {
        out[metNames[i]] = v.value;
      });
      return out;
    });
  }

  _dateRange(days) {
    const e = new Date(),
      s = new Date(e - days * 86400000);
    // INTEGR-06 fix: local date — UTC slice returned yesterday before 10am in UTC+10/+11 (same class as INTEGR-04 openai-direct)
    const f = (d) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    return [{ startDate: f(s), endDate: f(e) }];
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.accessToken) return { success: false, message: "OAuth Access Token is required." };
      if (!this.credentials?.propertyId) return { success: false, message: "GA4 Property ID is required." };
      const d = await this._report({
        dateRanges: this._dateRange(1),
        metrics: [{ name: "sessions" }],
        limit: 1,
      });
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Google Analytics 4 connected to property ${this.credentials.propertyId}.`,
      };
    } catch (e) {
      return { success: false, message: `Google Analytics: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Google Analytics is not connected." };
    try {
      switch (toolName) {
        case "get_realtime": {
          const d = await this._realtimeReport({
            dimensions: [{ name: "unifiedScreenName" }],
            metrics: [{ name: "activeUsers" }],
            limit: 10,
          });
          const total = (d.rows || []).reduce((s, r) => s + parseInt(r.metricValues?.[0]?.value || 0, 10), 0);
          return {
            success: true,
            activeUsers: total,
            topPages: this._parseRows(d, ["page"], ["activeUsers"]),
          };
        }
        case "get_overview": {
          const d = await this._report({
            dateRanges: this._dateRange(args.days || 28),
            metrics: [
              { name: "sessions" },
              { name: "activeUsers" },
              { name: "screenPageViews" },
              { name: "bounceRate" },
              { name: "averageSessionDuration" },
            ],
          });
          const row = d.rows?.[0];
          const v = (i) => row?.metricValues?.[i]?.value;
          return {
            success: true,
            period: `Last ${args.days || 28} days`,
            sessions: v(0),
            users: v(1),
            pageviews: v(2),
            bounceRate: parseFloat(v(3) || 0).toFixed(2) + "%",
            avgSessionSec: parseFloat(v(4) || 0).toFixed(0) + "s",
          };
        }
        case "get_top_pages": {
          const d = await this._report({
            dateRanges: this._dateRange(args.days || 28),
            dimensions: [{ name: "pagePath" }],
            metrics: [{ name: "sessions" }, { name: "screenPageViews" }, { name: "bounceRate" }],
            orderBys: [{ metric: { metricName: "sessions" }, desc: true }],
            limit: args.limit || 10,
          });
          return {
            success: true,
            pages: this._parseRows(d, ["path"], ["sessions", "pageviews", "bounceRate"]),
          };
        }
        case "get_traffic_sources": {
          const d = await this._report({
            dateRanges: this._dateRange(args.days || 28),
            dimensions: [{ name: "sessionDefaultChannelGroup" }],
            metrics: [{ name: "sessions" }, { name: "activeUsers" }],
            orderBys: [{ metric: { metricName: "sessions" }, desc: true }],
          });
          return {
            success: true,
            sources: this._parseRows(d, ["channel"], ["sessions", "users"]),
          };
        }
        case "get_devices": {
          const d = await this._report({
            dateRanges: this._dateRange(args.days || 28),
            dimensions: [{ name: "deviceCategory" }],
            metrics: [{ name: "sessions" }, { name: "activeUsers" }],
          });
          return {
            success: true,
            devices: this._parseRows(d, ["device"], ["sessions", "users"]),
          };
        }
        case "get_countries": {
          const d = await this._report({
            dateRanges: this._dateRange(args.days || 28),
            dimensions: [{ name: "country" }],
            metrics: [{ name: "activeUsers" }],
            orderBys: [{ metric: { metricName: "activeUsers" }, desc: true }],
            limit: args.limit || 10,
          });
          return {
            success: true,
            countries: this._parseRows(d, ["country"], ["users"]),
          };
        }
        case "get_conversions": {
          const d = await this._report({
            dateRanges: this._dateRange(args.days || 28),
            dimensions: [{ name: "eventName" }],
            metrics: [{ name: "eventCount" }, { name: "conversions" }],
            dimensionFilter: {
              filter: {
                fieldName: "isConversionEvent",
                stringFilter: { value: "true" },
              },
            },
          });
          return {
            success: true,
            conversions: this._parseRows(d, ["event"], ["count", "conversions"]),
          };
        }
        case "run_report": {
          const body = {
            dateRanges: this._dateRange(args.days || 28),
            dimensions: (args.dimensions || []).map((n) => ({ name: n })),
            metrics: (args.metrics || []).map((n) => ({ name: n })),
            limit: args.limit || 20,
          };
          const d = await this._report(body);
          return {
            success: true,
            rows: this._parseRows(d, args.dimensions, args.metrics),
            rowCount: d.rowCount,
          };
        }
        default:
          return { error: `Unknown GA4 tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Google Analytics error: ${e.message}` };
    }
  }
}

module.exports = GoogleAnalyticsConnector;
