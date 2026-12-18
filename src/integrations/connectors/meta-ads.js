// ============================================
// YOYAI Meta Ads Connector
// Facebook & Instagram advertising platform
// Auth: Long-lived Access Token + Ad Account ID
// API: https://developers.facebook.com/docs/marketing-api/
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

const API_VERSION = "v20.0";

class MetaAdsConnector extends BaseConnector {
  constructor() {
    super("meta-ads", {
      name: "Meta Ads",
      category: "marketing",
      authType: "apikey",
      description:
        "Manage Facebook & Instagram ad campaigns, get performance insights and control ad sets via the Meta Marketing API.",
      requiredFields: [
        {
          key: "accessToken",
          label: "Access Token",
          type: "password",
          placeholder: "EAABs...",
          help: "Create a long-lived access token via Meta Business Suite → Settings → System Users, or use the Graph API Explorer at developers.facebook.com",
        },
        {
          key: "adAccountId",
          label: "Ad Account ID",
          type: "text",
          placeholder: "act_1234567890",
          help: 'Found in Meta Ads Manager URL: business.facebook.com/adsmanager/manage/campaigns?act=YOUR-ID. Include "act_" prefix.',
        },
      ],
      tools: [
        {
          name: "get_account",
          description: "Get ad account info and spend limits.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_campaigns",
          description: "List ad campaigns.",
          parameters: {
            type: "object",
            properties: {
              status: {
                type: "string",
                enum: ["ACTIVE", "PAUSED", "ARCHIVED", "ALL"],
                default: "ACTIVE",
              },
              limit: { type: "number", default: 20 },
            },
            required: [],
          },
        },
        {
          name: "get_campaign",
          description: "Get details of a campaign.",
          parameters: {
            type: "object",
            properties: { campaignId: { type: "string" } },
            required: ["campaignId"],
          },
        },
        {
          name: "create_campaign",
          description: "Create a new ad campaign.",
          parameters: {
            type: "object",
            properties: {
              name: { type: "string" },
              objective: {
                type: "string",
                description: "e.g. OUTCOME_TRAFFIC, OUTCOME_AWARENESS, OUTCOME_LEADS, OUTCOME_SALES",
                default: "OUTCOME_TRAFFIC",
              },
              status: {
                type: "string",
                enum: ["ACTIVE", "PAUSED"],
                default: "PAUSED",
              },
              dailyBudget: {
                type: "number",
                description: "Budget in account currency cents (e.g. 1000 = $10.00)",
              },
            },
            required: ["name"],
          },
        },
        {
          name: "update_campaign",
          description: "Update campaign status or name.",
          parameters: {
            type: "object",
            properties: {
              campaignId: { type: "string" },
              status: {
                type: "string",
                enum: ["ACTIVE", "PAUSED", "ARCHIVED"],
              },
              name: { type: "string" },
            },
            required: ["campaignId"],
          },
        },
        {
          name: "list_adsets",
          description: "List ad sets in a campaign.",
          parameters: {
            type: "object",
            properties: {
              campaignId: { type: "string" },
              limit: { type: "number", default: 10 },
            },
            required: ["campaignId"],
          },
        },
        {
          name: "get_insights",
          description: "Get performance metrics for the ad account.",
          parameters: {
            type: "object",
            properties: {
              datePreset: {
                type: "string",
                enum: ["today", "yesterday", "last_7d", "last_14d", "last_30d", "this_month", "last_month"],
                default: "last_7d",
              },
              level: {
                type: "string",
                enum: ["account", "campaign", "adset", "ad"],
                default: "campaign",
              },
            },
            required: [],
          },
        },
        {
          name: "list_ads",
          description: "List ads in an ad set or campaign.",
          parameters: {
            type: "object",
            properties: {
              adsetId: { type: "string" },
              limit: { type: "number", default: 10 },
            },
            required: ["adsetId"],
          },
        },
        {
          name: "get_reach_estimate",
          description: "Get estimated reach for a targeting configuration.",
          parameters: {
            type: "object",
            properties: {
              optimizationGoal: { type: "string", default: "REACH" },
              currency: { type: "string", default: "AUD" },
            },
            required: [],
          },
        },
      ],
    });
  }

  _request(method, path, params = {}) {
    return new Promise((resolve, reject) => {
      const token = this.credentials?.accessToken || "";
      const allParams = { ...params, access_token: token };
      let fullPath, postData;
      if (method === "GET") {
        const qs = Object.entries(allParams)
          .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
          .join("&");
        fullPath = `/${API_VERSION}${path}?${qs}`;
        postData = "";
      } else {
        fullPath = `/${API_VERSION}${path}`;
        postData = Object.entries(allParams)
          .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
          .join("&");
      }
      const opts = {
        hostname: "graph.facebook.com",
        port: 443,
        path: fullPath,
        method,
        headers: { "User-Agent": "YOY-AI/1.0", Accept: "application/json" },
      };
      if (method !== "GET") opts.headers["Content-Type"] = "application/x-www-form-urlencoded";
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            const json = JSON.parse(data);
            if (json.error) {
              const msg = json.error.message || `Meta API error code ${json.error.code}`;
              if (json.error.code === 190) return reject(new Error("Invalid or expired access token."));
              return reject(new Error(msg));
            }
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Meta API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(20000, () => {
        req.destroy();
        reject(new Error("Meta API timeout"));
      });
      if (method !== "GET" && postData) req.write(postData);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.accessToken) return { success: false, message: "Access Token is required." };
      if (!this.credentials?.adAccountId)
        return {
          success: false,
          message: "Ad Account ID is required (e.g. act_1234567890).",
        };
      const acct = this.credentials.adAccountId.startsWith("act_")
        ? this.credentials.adAccountId
        : `act_${this.credentials.adAccountId}`;
      const d = await this._request("GET", `/${acct}`, {
        fields: "name,currency,account_status",
      });
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      this.credentials.adAccountId = acct;
      return {
        success: true,
        message: `Meta Ads connected to "${d.name}" (${d.currency})`,
      };
    } catch (e) {
      return { success: false, message: `Meta Ads: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Meta Ads is not connected." };
    const acct = this.credentials.adAccountId;
    try {
      switch (toolName) {
        case "get_account": {
          const d = await this._request("GET", `/${acct}`, {
            fields: "name,currency,account_status,amount_spent,balance,spend_cap,timezone_name",
          });
          return {
            success: true,
            account: {
              name: d.name,
              currency: d.currency,
              status: d.account_status,
              amountSpent: d.amount_spent,
              balance: d.balance,
              spendCap: d.spend_cap,
              timezone: d.timezone_name,
            },
          };
        }
        case "list_campaigns": {
          const filt =
            args.status !== "ALL"
              ? `{"field":"effective_status","operator":"IN","value":["${args.status || "ACTIVE"}"]}`
              : "";
          const params = {
            fields: "id,name,objective,status,daily_budget,lifetime_budget,start_time,stop_time",
            limit: args.limit || 20,
          };
          if (filt) params.filtering = `[${filt}]`;
          const d = await this._request("GET", `/${acct}/campaigns`, params);
          return {
            success: true,
            campaigns: (d.data || []).map((c) => ({
              id: c.id,
              name: c.name,
              objective: c.objective,
              status: c.status,
              dailyBudget: c.daily_budget,
              lifetimeBudget: c.lifetime_budget,
            })),
          };
        }
        case "get_campaign": {
          const d = await this._request("GET", `/${args.campaignId}`, {
            fields: "id,name,objective,status,daily_budget,lifetime_budget,start_time,stop_time,bid_strategy",
          });
          return { success: true, campaign: d };
        }
        case "create_campaign": {
          const params = {
            name: args.name,
            objective: args.objective || "OUTCOME_TRAFFIC",
            status: args.status || "PAUSED",
            special_ad_categories: "[]",
          };
          if (args.dailyBudget) params.daily_budget = String(args.dailyBudget);
          const d = await this._request("POST", `/${acct}/campaigns`, params);
          return {
            success: true,
            campaign: { id: d.id },
            message: `Campaign "${args.name}" created (status: ${args.status || "PAUSED"}).`,
          };
        }
        case "update_campaign": {
          const params = {};
          if (args.status) params.status = args.status;
          if (args.name) params.name = args.name;
          const d = await this._request("POST", `/${args.campaignId}`, params);
          return {
            success: true,
            result: d,
            message: `Campaign ${args.campaignId} updated.`,
          };
        }
        case "list_adsets": {
          const d = await this._request("GET", `/${args.campaignId}/adsets`, {
            fields: "id,name,status,daily_budget,optimization_goal,billing_event,targeting",
            limit: args.limit || 10,
          });
          return {
            success: true,
            adSets: (d.data || []).map((s) => ({
              id: s.id,
              name: s.name,
              status: s.status,
              dailyBudget: s.daily_budget,
              optimizationGoal: s.optimization_goal,
            })),
          };
        }
        case "get_insights": {
          const d = await this._request("GET", `/${acct}/insights`, {
            fields: "campaign_name,impressions,reach,clicks,spend,cpc,cpm,ctr,actions",
            date_preset: args.datePreset || "last_7d",
            level: args.level || "campaign",
            limit: 25,
          });
          return {
            success: true,
            insights: (d.data || []).map((r) => ({
              name: r.campaign_name,
              impressions: r.impressions,
              reach: r.reach,
              clicks: r.clicks,
              spend: r.spend,
              cpc: r.cpc,
              cpm: r.cpm,
              ctr: r.ctr,
            })),
          };
        }
        case "list_ads": {
          const d = await this._request("GET", `/${args.adsetId}/ads`, {
            fields: "id,name,status,creative{title,body}",
            limit: args.limit || 10,
          });
          return {
            success: true,
            ads: (d.data || []).map((a) => ({
              id: a.id,
              name: a.name,
              status: a.status,
              title: a.creative?.title,
              body: a.creative?.body,
            })),
          };
        }
        case "get_reach_estimate": {
          const d = await this._request("GET", `/${acct}/reachestimate`, {
            optimization_goal: args.optimizationGoal || "REACH",
            currency: args.currency || "AUD",
            targeting_spec: '{"geo_locations":{"countries":["AU"]}}',
          });
          return { success: true, estimate: d };
        }
        default:
          return { error: `Unknown Meta Ads tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Meta Ads error: ${e.message}` };
    }
  }
}

module.exports = MetaAdsConnector;
