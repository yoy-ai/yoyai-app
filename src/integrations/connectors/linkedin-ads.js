// ============================================
// YOYAI LinkedIn Ads Connector
// B2B advertising — #1 for professional targeting
// Auth: OAuth 2.0 Access Token
// API: https://learn.microsoft.com/en-us/linkedin/marketing/
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class LinkedInAdsConnector extends BaseConnector {
  constructor() {
    super("linkedin-ads", {
      name: "LinkedIn Ads",
      category: "marketing",
      authType: "apikey",
      description:
        "Manage LinkedIn ad campaigns, get analytics and control campaign status via the LinkedIn Marketing Solutions API.",
      requiredFields: [
        {
          key: "accessToken",
          label: "OAuth Access Token",
          type: "password",
          placeholder: "AQX...",
          help: "Generate via LinkedIn Developer App → OAuth 2.0 flow with scopes: r_ads, rw_ads, r_ads_reporting",
        },
        {
          key: "accountId",
          label: "Ad Account ID",
          type: "text",
          placeholder: "123456789",
          help: "Found in your LinkedIn Campaign Manager URL: linkedin.com/campaignmanager/accounts/YOUR-ID/campaigns",
        },
      ],
      tools: [
        {
          name: "get_account",
          description: "Get ad account details.",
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
          description: "Get details of a specific campaign.",
          parameters: {
            type: "object",
            properties: { campaignId: { type: "string" } },
            required: ["campaignId"],
          },
        },
        {
          name: "update_campaign",
          description: "Pause or activate a campaign.",
          parameters: {
            type: "object",
            properties: {
              campaignId: { type: "string" },
              status: {
                type: "string",
                enum: ["ACTIVE", "PAUSED", "ARCHIVED"],
              },
            },
            required: ["campaignId", "status"],
          },
        },
        {
          name: "get_analytics",
          description: "Get campaign performance analytics.",
          parameters: {
            type: "object",
            properties: {
              dateRange: {
                type: "string",
                enum: ["LAST_7_DAYS", "LAST_30_DAYS", "THIS_MONTH", "LAST_MONTH"],
                default: "LAST_30_DAYS",
              },
            },
            required: [],
          },
        },
        {
          name: "list_creatives",
          description: "List ad creatives for a campaign.",
          parameters: {
            type: "object",
            properties: { campaignId: { type: "string" } },
            required: ["campaignId"],
          },
        },
        {
          name: "list_audiences",
          description: "List saved audience segments.",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "api.linkedin.com",
        port: 443,
        path: `/v2${path}`,
        method,
        headers: {
          Authorization: `Bearer ${this.credentials?.accessToken || ""}`,
          "X-Restli-Protocol-Version": "2.0.0",
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": "YOY-AI/1.0",
        },
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            if (res.statusCode === 204) return resolve({});
            const json = JSON.parse(data);
            if (res.statusCode === 401) return reject(new Error("Invalid or expired LinkedIn access token."));
            if (res.statusCode === 403)
              return reject(
                new Error("Insufficient LinkedIn API permissions. Ensure scopes: r_ads, rw_ads, r_ads_reporting."),
              );
            if (res.statusCode >= 400)
              return reject(new Error(json.message || json.serviceErrorCode || `LinkedIn API error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid LinkedIn API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("LinkedIn API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.accessToken) return { success: false, message: "OAuth Access Token is required." };
      if (!this.credentials?.accountId) return { success: false, message: "Ad Account ID is required." };
      const acct = `urn:li:sponsoredAccount:${this.credentials.accountId}`;
      const d = await this._request("GET", `/adAccountsV2/${encodeURIComponent(acct)}`);
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `LinkedIn Ads connected to account "${d.name || this.credentials.accountId}" (${d.currency || ""})`,
      };
    } catch (e) {
      return { success: false, message: `LinkedIn Ads: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "LinkedIn Ads is not connected." };
    const accountUrn = `urn:li:sponsoredAccount:${this.credentials.accountId}`;
    const encodedAccount = encodeURIComponent(accountUrn);
    try {
      switch (toolName) {
        case "get_account": {
          const d = await this._request("GET", `/adAccountsV2/${encodedAccount}`);
          return {
            success: true,
            account: {
              id: d.id,
              name: d.name,
              currency: d.currency,
              status: d.status,
              type: d.type,
            },
          };
        }
        case "list_campaigns": {
          const q = args.status !== "ALL" ? `&search.status.values[0]=${args.status || "ACTIVE"}` : "";
          const d = await this._request(
            "GET",
            `/adCampaignsV2?search.account.values[0]=${encodedAccount}${q}&count=${args.limit || 20}`,
          );
          return {
            success: true,
            campaigns: (d.elements || []).map((c) => ({
              id: c.id,
              name: c.name,
              status: c.status,
              type: c.type,
              objective: c.objectiveType,
              dailyBudget: c.dailyBudget?.amount,
              startDate: c.runSchedule?.start,
            })),
          };
        }
        case "get_campaign": {
          const d = await this._request("GET", `/adCampaignsV2/${args.campaignId}`);
          return {
            success: true,
            campaign: {
              id: d.id,
              name: d.name,
              status: d.status,
              objective: d.objectiveType,
              type: d.type,
              dailyBudget: d.dailyBudget,
              totalBudget: d.totalBudget,
            },
          };
        }
        case "update_campaign": {
          const d = await this._request("POST", `/adCampaignsV2/${args.campaignId}?action=partialUpdate`, {
            patch: { $set: { status: args.status } },
          });
          return {
            success: true,
            message: `Campaign ${args.campaignId} set to ${args.status}.`,
          };
        }
        case "get_analytics": {
          const now = new Date();
          const end = {
            day: now.getDate(),
            month: now.getMonth() + 1,
            year: now.getFullYear(),
          };
          const daysMap = {
            LAST_7_DAYS: 7,
            LAST_30_DAYS: 30,
            THIS_MONTH: now.getDate() - 1,
            LAST_MONTH: 30,
          };
          const days = daysMap[args.dateRange || "LAST_30_DAYS"] || 30;
          const startDate = new Date(now.getTime() - days * 86400000);
          const start = {
            day: startDate.getDate(),
            month: startDate.getMonth() + 1,
            year: startDate.getFullYear(),
          };
          const q = `accounts[0]=${encodedAccount}&fields=clicks,impressions,costInLocalCurrency,externalWebsiteConversions,dateRange&dateRange.start.day=${start.day}&dateRange.start.month=${start.month}&dateRange.start.year=${start.year}&dateRange.end.day=${end.day}&dateRange.end.month=${end.month}&dateRange.end.year=${end.year}&timeGranularity=ALL`;
          const d = await this._request("GET", `/adAnalyticsV2?${q}`);
          const el = d.elements?.[0] || {};
          return {
            success: true,
            analytics: {
              clicks: el.clicks,
              impressions: el.impressions,
              spend: el.costInLocalCurrency,
              conversions: el.externalWebsiteConversions,
              dateRange: args.dateRange || "LAST_30_DAYS",
            },
          };
        }
        case "list_creatives": {
          const d = await this._request(
            "GET",
            `/adCreativesV2?search.campaign.values[0]=urn:li:sponsoredCampaign:${args.campaignId}&count=20`,
          );
          return {
            success: true,
            creatives: (d.elements || []).map((c) => ({
              id: c.id,
              status: c.status,
              type: c.type,
              reference: c.reference,
            })),
          };
        }
        case "list_audiences": {
          const d = await this._request("GET", `/dmpSegments?account=${encodedAccount}&count=20`);
          return {
            success: true,
            audiences: (d.elements || []).map((a) => ({
              id: a.id,
              name: a.name,
              type: a.type,
              count: a.audienceCount,
            })),
          };
        }
        default:
          return { error: `Unknown LinkedIn Ads tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `LinkedIn Ads error: ${e.message}` };
    }
  }
}

module.exports = LinkedInAdsConnector;
