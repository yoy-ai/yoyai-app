// ============================================
// YOYAI Google Ads Connector
// Largest digital advertising platform
// Auth: OAuth (reuses Gmail token) + Developer Token + Customer ID
// API: https://developers.google.com/google-ads/api/docs/start
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

const API_VERSION = "v17";

class GoogleAdsConnector extends BaseConnector {
  constructor() {
    super("google-ads", {
      name: "Google Ads",
      category: "marketing",
      authType: "apikey",
      description:
        "Manage Google Ads campaigns, ad groups and keywords. Get performance reports via the Google Ads REST API.",
      requiredFields: [
        {
          key: "developerToken",
          label: "Developer Token",
          type: "password",
          placeholder: "ABcDeFgH...",
          help: "ads.google.com → Tools → API Center → Developer Token (apply for basic access if needed)",
        },
        {
          key: "customerId",
          label: "Customer ID",
          type: "text",
          placeholder: "123-456-7890",
          help: "Your Google Ads customer ID shown at the top right of Google Ads (digits only, no dashes needed)",
        },
        {
          key: "accessToken",
          label: "OAuth Access Token",
          type: "password",
          placeholder: "ya29...",
          help: "Generate via Google OAuth playground (oauth2.googleapis.com/token). Scope: https://www.googleapis.com/auth/adwords",
        },
      ],
      tools: [
        {
          name: "list_campaigns",
          description: "List ad campaigns.",
          parameters: {
            type: "object",
            properties: {
              status: {
                type: "string",
                enum: ["ENABLED", "PAUSED", "REMOVED", "ALL"],
                default: "ENABLED",
              },
              limit: { type: "number", default: 20 },
            },
            required: [],
          },
        },
        {
          name: "get_campaign",
          description: "Get details of a campaign by ID.",
          parameters: {
            type: "object",
            properties: { campaignId: { type: "string" } },
            required: ["campaignId"],
          },
        },
        {
          name: "list_ad_groups",
          description: "List ad groups for a campaign.",
          parameters: {
            type: "object",
            properties: { campaignId: { type: "string" } },
            required: ["campaignId"],
          },
        },
        {
          name: "list_keywords",
          description: "List keywords in an ad group.",
          parameters: {
            type: "object",
            properties: { adGroupId: { type: "string" } },
            required: ["adGroupId"],
          },
        },
        {
          name: "get_performance",
          description: "Get campaign performance report (clicks, impressions, cost).",
          parameters: {
            type: "object",
            properties: {
              dateRange: {
                type: "string",
                enum: ["TODAY", "YESTERDAY", "LAST_7_DAYS", "LAST_30_DAYS", "THIS_MONTH", "LAST_MONTH"],
                default: "LAST_7_DAYS",
              },
            },
            required: [],
          },
        },
        {
          name: "pause_campaign",
          description: "Pause a campaign.",
          parameters: {
            type: "object",
            properties: { campaignId: { type: "string" } },
            required: ["campaignId"],
          },
        },
        {
          name: "enable_campaign",
          description: "Enable a paused campaign.",
          parameters: {
            type: "object",
            properties: { campaignId: { type: "string" } },
            required: ["campaignId"],
          },
        },
        {
          name: "get_account_info",
          description: "Get account currency, timezone and spend.",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    });
  }

  _cleanCustomerId() {
    return (this.credentials?.customerId || "").replace(/-/g, "");
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "googleads.googleapis.com",
        port: 443,
        path: `/${API_VERSION}/${path}`,
        method,
        headers: {
          Authorization: `Bearer ${this.credentials?.accessToken || ""}`,
          "developer-token": this.credentials?.developerToken || "",
          "login-customer-id": this._cleanCustomerId(),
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
            if (res.statusCode === 401)
              return reject(new Error("Invalid or expired OAuth token. Regenerate your access token."));
            if (res.statusCode === 403) return reject(new Error("Developer token denied or insufficient permissions."));
            if (res.statusCode >= 400) {
              const msg =
                json.error?.message || json.error?.details?.[0]?.message || `Google Ads API error ${res.statusCode}`;
              return reject(new Error(msg));
            }
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Google Ads API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(20000, () => {
        req.destroy();
        reject(new Error("Google Ads API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  _query(gaql) {
    const cid = this._cleanCustomerId();
    return this._request("POST", `customers/${cid}/googleAds:search`, {
      query: gaql,
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.developerToken) return { success: false, message: "Developer Token is required." };
      if (!this.credentials?.customerId) return { success: false, message: "Customer ID is required." };
      if (!this.credentials?.accessToken) return { success: false, message: "OAuth Access Token is required." };
      const d = await this._query(
        "SELECT customer.id, customer.descriptive_name, customer.currency_code FROM customer LIMIT 1",
      );
      const info = d.results?.[0]?.customer;
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Google Ads connected: "${info?.descriptiveName || info?.id}" (${info?.currencyCode || "unknown currency"})`,
      };
    } catch (e) {
      return { success: false, message: `Google Ads: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Google Ads is not connected." };
    try {
      switch (toolName) {
        case "get_account_info": {
          const d = await this._query(
            "SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.time_zone FROM customer LIMIT 1",
          );
          const c = d.results?.[0]?.customer;
          return {
            success: true,
            account: {
              id: c?.id,
              name: c?.descriptiveName,
              currency: c?.currencyCode,
              timezone: c?.timeZone,
            },
          };
        }
        case "list_campaigns": {
          const statusFilter = args.status !== "ALL" ? ` AND campaign.status = '${args.status || "ENABLED"}'` : "";
          const d = await this._query(
            `SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, campaign_budget.amount_micros FROM campaign WHERE campaign.status != 'REMOVED'${statusFilter} LIMIT ${args.limit || 20}`,
          );
          return {
            success: true,
            campaigns: (d.results || []).map((r) => ({
              id: r.campaign?.id,
              name: r.campaign?.name,
              status: r.campaign?.status,
              type: r.campaign?.advertisingChannelType,
              budgetMicros: r.campaignBudget?.amountMicros,
            })),
          };
        }
        case "get_campaign": {
          const d = await this._query(
            `SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, campaign.start_date, campaign.end_date FROM campaign WHERE campaign.id = ${args.campaignId} LIMIT 1`,
          );
          return { success: true, campaign: d.results?.[0]?.campaign };
        }
        case "list_ad_groups": {
          const d = await this._query(
            `SELECT ad_group.id, ad_group.name, ad_group.status, ad_group.type FROM ad_group WHERE campaign.id = ${args.campaignId} LIMIT 50`,
          );
          return {
            success: true,
            adGroups: (d.results || []).map((r) => ({
              id: r.adGroup?.id,
              name: r.adGroup?.name,
              status: r.adGroup?.status,
              type: r.adGroup?.type,
            })),
          };
        }
        case "list_keywords": {
          const d = await this._query(
            `SELECT ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, ad_group_criterion.status, ad_group_criterion.criterion_id FROM ad_group_criterion WHERE ad_group.id = ${args.adGroupId} AND ad_group_criterion.type = 'KEYWORD' LIMIT 100`,
          );
          return {
            success: true,
            keywords: (d.results || []).map((r) => ({
              id: r.adGroupCriterion?.criterionId,
              text: r.adGroupCriterion?.keyword?.text,
              matchType: r.adGroupCriterion?.keyword?.matchType,
              status: r.adGroupCriterion?.status,
            })),
          };
        }
        case "get_performance": {
          const dr = args.dateRange || "LAST_7_DAYS";
          const d = await this._query(
            `SELECT campaign.id, campaign.name, metrics.clicks, metrics.impressions, metrics.cost_micros, metrics.ctr, metrics.average_cpc FROM campaign WHERE segments.date DURING ${dr} AND campaign.status = 'ENABLED' ORDER BY metrics.cost_micros DESC LIMIT 25`,
          );
          return {
            success: true,
            performance: (d.results || []).map((r) => ({
              campaign: r.campaign?.name,
              clicks: r.metrics?.clicks,
              impressions: r.metrics?.impressions,
              costMicros: r.metrics?.costMicros,
              ctr: r.metrics?.ctr,
              avgCpc: r.metrics?.averageCpc,
            })),
          };
        }
        case "pause_campaign": {
          const cid = this._cleanCustomerId();
          await this._request("POST", `customers/${cid}/campaigns:mutate`, {
            operations: [
              {
                update: {
                  resourceName: `customers/${cid}/campaigns/${args.campaignId}`,
                  status: "PAUSED",
                },
                updateMask: "status",
              },
            ],
          });
          return {
            success: true,
            message: `Campaign ${args.campaignId} paused.`,
          };
        }
        case "enable_campaign": {
          const cid = this._cleanCustomerId();
          await this._request("POST", `customers/${cid}/campaigns:mutate`, {
            operations: [
              {
                update: {
                  resourceName: `customers/${cid}/campaigns/${args.campaignId}`,
                  status: "ENABLED",
                },
                updateMask: "status",
              },
            ],
          });
          return {
            success: true,
            message: `Campaign ${args.campaignId} enabled.`,
          };
        }
        default:
          return { error: `Unknown Google Ads tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Google Ads error: ${e.message}` };
    }
  }
}

module.exports = GoogleAdsConnector;
