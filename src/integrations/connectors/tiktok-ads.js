// ============================================
// YOYAI TikTok Ads Connector
// Fastest-growing social advertising platform
// Auth: Access Token + Advertiser ID
// API: https://ads.tiktok.com/marketing_api/docs
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

const API_VERSION = "v1.3";

class TikTokAdsConnector extends BaseConnector {
  constructor() {
    super("tiktok-ads", {
      name: "TikTok Ads",
      category: "marketing",
      authType: "apikey",
      description:
        "Manage TikTok ad campaigns, ad groups and creatives. Get performance reports via the TikTok for Business Marketing API.",
      requiredFields: [
        {
          key: "accessToken",
          label: "Access Token",
          type: "password",
          placeholder: "your-access-token",
          help: "Generate via TikTok for Business → Developer Portal → Create App → OAuth → Access Token",
        },
        {
          key: "advertiserId",
          label: "Advertiser ID",
          type: "text",
          placeholder: "7012345678901234567",
          help: "Found in TikTok Ads Manager URL or under Account Settings",
        },
      ],
      tools: [
        {
          name: "get_account",
          description: "Get advertiser account info.",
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
                enum: ["ENABLE", "DISABLE", "DELETE", "ALL"],
                default: "ENABLE",
              },
              limit: { type: "number", default: 20 },
            },
            required: [],
          },
        },
        {
          name: "create_campaign",
          description: "Create a new campaign.",
          parameters: {
            type: "object",
            properties: {
              name: { type: "string" },
              objective: {
                type: "string",
                description: "e.g. TRAFFIC, REACH, VIDEO_VIEWS, CONVERSIONS",
                default: "TRAFFIC",
              },
              budget: {
                type: "number",
                description: "Daily budget in account currency",
              },
              budgetMode: {
                type: "string",
                enum: ["BUDGET_MODE_DAY", "BUDGET_MODE_TOTAL"],
                default: "BUDGET_MODE_DAY",
              },
            },
            required: ["name"],
          },
        },
        {
          name: "update_campaign",
          description: "Update campaign status or budget.",
          parameters: {
            type: "object",
            properties: {
              campaignId: { type: "string" },
              status: { type: "string", enum: ["ENABLE", "DISABLE"] },
              budget: { type: "number" },
            },
            required: ["campaignId"],
          },
        },
        {
          name: "list_adgroups",
          description: "List ad groups (ad sets) in a campaign.",
          parameters: {
            type: "object",
            properties: {
              campaignId: { type: "string" },
              limit: { type: "number", default: 20 },
            },
            required: ["campaignId"],
          },
        },
        {
          name: "list_ads",
          description: "List ads in an ad group.",
          parameters: {
            type: "object",
            properties: {
              adgroupId: { type: "string" },
              limit: { type: "number", default: 20 },
            },
            required: ["adgroupId"],
          },
        },
        {
          name: "get_report",
          description: "Get campaign performance report.",
          parameters: {
            type: "object",
            properties: {
              startDate: { type: "string", description: "YYYY-MM-DD" },
              endDate: { type: "string", description: "YYYY-MM-DD" },
              metrics: {
                type: "array",
                items: { type: "string" },
                description: 'e.g. ["spend","impressions","clicks","ctr","cpc"]',
              },
            },
            required: ["startDate", "endDate"],
          },
        },
      ],
    });
  }

  _request(method, path, params = null, body = null) {
    return new Promise((resolve, reject) => {
      const token = this.credentials?.accessToken || "";
      let fullPath = `/open_api/${API_VERSION}${path}`;
      if (method === "GET" && params) {
        const qs = Object.entries(params)
          .map(
            ([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(typeof v === "object" ? JSON.stringify(v) : v)}`,
          )
          .join("&");
        fullPath += `?${qs}`;
      }
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "business-api.tiktok.com",
        port: 443,
        path: fullPath,
        method,
        headers: {
          "Access-Token": token,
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
            if (json.code === 40001 || json.code === 40002)
              return reject(new Error("Invalid or expired TikTok access token."));
            if (json.code !== 0 && json.code !== undefined)
              return reject(new Error(json.message || `TikTok API error ${json.code}`));
            if (res.statusCode >= 400) return reject(new Error(`TikTok API HTTP error ${res.statusCode}`));
            resolve(json.data || json);
          } catch (e) {
            reject(new Error("Invalid TikTok API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(20000, () => {
        req.destroy();
        reject(new Error("TikTok API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.accessToken) return { success: false, message: "Access Token is required." };
      if (!this.credentials?.advertiserId) return { success: false, message: "Advertiser ID is required." };
      const d = await this._request("GET", "/advertiser/info/", {
        advertiser_id: this.credentials.advertiserId,
        fields: JSON.stringify(["name", "currency", "status"]),
      });
      const info = d.list?.[0];
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `TikTok Ads connected: "${info?.name || this.credentials.advertiserId}" (${info?.currency || ""})`,
      };
    } catch (e) {
      return { success: false, message: `TikTok Ads: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "TikTok Ads is not connected." };
    const adId = this.credentials.advertiserId;
    try {
      switch (toolName) {
        case "get_account": {
          const d = await this._request("GET", "/advertiser/info/", {
            advertiser_id: adId,
            fields: JSON.stringify(["name", "currency", "status", "balance", "timezone"]),
          });
          return { success: true, account: d.list?.[0] || d };
        }
        case "list_campaigns": {
          const params = { advertiser_id: adId, page_size: args.limit || 20 };
          if (args.status !== "ALL") params.primary_status = args.status || "ENABLE";
          const d = await this._request("GET", "/campaign/get/", params);
          return {
            success: true,
            campaigns: (d.list || []).map((c) => ({
              id: c.campaign_id,
              name: c.campaign_name,
              status: c.primary_status,
              objective: c.objective_type,
              budget: c.budget,
              budgetMode: c.budget_mode,
            })),
          };
        }
        case "create_campaign": {
          const body = {
            advertiser_id: adId,
            campaign_name: args.name,
            objective_type: args.objective || "TRAFFIC",
            budget_mode: args.budgetMode || "BUDGET_MODE_DAY",
            budget: args.budget || 50,
          };
          const d = await this._request("POST", "/campaign/create/", null, body);
          return {
            success: true,
            campaign: { id: d.campaign_id },
            message: `Campaign "${args.name}" created.`,
          };
        }
        case "update_campaign": {
          const body = { advertiser_id: adId, campaign_id: args.campaignId };
          if (args.status) body.operation_status = args.status;
          if (args.budget) body.budget = args.budget;
          await this._request("POST", "/campaign/update/", null, body);
          return {
            success: true,
            message: `Campaign ${args.campaignId} updated.`,
          };
        }
        case "list_adgroups": {
          const d = await this._request("GET", "/adgroup/get/", {
            advertiser_id: adId,
            campaign_ids: JSON.stringify([args.campaignId]),
            page_size: args.limit || 20,
          });
          return {
            success: true,
            adGroups: (d.list || []).map((g) => ({
              id: g.adgroup_id,
              name: g.adgroup_name,
              status: g.primary_status,
              budget: g.budget,
              placementType: g.placement_type,
            })),
          };
        }
        case "list_ads": {
          const d = await this._request("GET", "/ad/get/", {
            advertiser_id: adId,
            adgroup_ids: JSON.stringify([args.adgroupId]),
            page_size: args.limit || 20,
          });
          return {
            success: true,
            ads: (d.list || []).map((a) => ({
              id: a.ad_id,
              name: a.ad_name,
              status: a.primary_status,
              creativeType: a.creative?.ad_format,
            })),
          };
        }
        case "get_report": {
          const metrics = args.metrics || ["spend", "impressions", "clicks", "ctr", "cpc", "reach"];
          const body = {
            advertiser_id: adId,
            report_type: "BASIC",
            dimensions: ["campaign_id"],
            metrics,
            data_level: "AUCTION_CAMPAIGN",
            start_date: args.startDate,
            end_date: args.endDate,
            page_size: 20,
          };
          const d = await this._request("POST", "/report/integrated/get/", null, body);
          return { success: true, report: d.list || [] };
        }
        default:
          return { error: `Unknown TikTok Ads tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `TikTok Ads error: ${e.message}` };
    }
  }
}

module.exports = TikTokAdsConnector;
