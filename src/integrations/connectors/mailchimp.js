// ============================================
// YOYAI Mailchimp Connector
// Auth: API Key (format: key-dc, e.g., abc123-us8)
// Tools: list_audiences, list_campaigns, get_campaign_report, add_subscriber
// ============================================

const BaseConnector = require("../base-connector");

class MailchimpConnector extends BaseConnector {
  constructor() {
    super("mailchimp", {
      name: "Mailchimp",
      category: "ecommerce",
      authType: "apikey",
      description: "Manage email audiences, campaigns, and subscribers in Mailchimp.",
      requiredFields: [
        {
          key: "apiKey",
          label: "API Key",
          type: "password",
          placeholder: "abc123-us8",
          help: "Mailchimp Profile → Extras → API Keys → Create Key",
        },
      ],
      tools: [
        {
          name: "list_audiences",
          description: "List all email audiences/lists in Mailchimp.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Number of audiences (max 100)", default: 10 },
            },
            required: [],
          },
        },
        {
          name: "list_campaigns",
          description: "List email campaigns with status and send time.",
          parameters: {
            type: "object",
            properties: {
              status: { type: "string", description: "Filter: sent, save, paused, sending", default: "sent" },
              limit: { type: "number", description: "Number of campaigns (max 100)", default: 10 },
            },
            required: [],
          },
        },
        {
          name: "get_campaign_report",
          description: "Get campaign report with opens, clicks, and unsubscribes.",
          parameters: {
            type: "object",
            properties: {
              campaign_id: { type: "string", description: "Campaign ID to get report for" },
            },
            required: ["campaign_id"],
          },
        },
        {
          name: "add_subscriber",
          description: "Add a new subscriber to an audience.",
          parameters: {
            type: "object",
            properties: {
              list_id: { type: "string", description: "Audience/List ID" },
              email: { type: "string", description: "Subscriber email" },
              firstname: { type: "string", description: "First name" },
              lastname: { type: "string", description: "Last name" },
              status: { type: "string", description: "Status: subscribed (default), pending", default: "subscribed" },
            },
            required: ["email"],
          },
        },
      ],
    });
  }

  _getDatacenter() {
    if (!this.credentials?.apiKey) return null;
    const parts = this.credentials.apiKey.split("-");
    return parts.length > 1 ? parts[1] : "us1";
  }

  _apiRequest(method, endpoint, data = null) {
    const dc = this._getDatacenter();
    if (!dc) {
      return Promise.reject(new Error("Mailchimp API key is required"));
    }
    const auth = Buffer.from(`any:${this.credentials.apiKey}`).toString("base64");
    const options = {
      hostname: `${dc}.api.mailchimp.com`,
      path: `/3.0/${endpoint}`,
      method: method,
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/json",
      },
    };
    return this._requestJson(options, {
      payload: data ? JSON.stringify(data) : "",
      invalidMsg: "Invalid Mailchimp API response",
      timeoutMsg: "Mailchimp API timeout",
      errorOf: BaseConnector.errorOfEnvelope("detail", "error"),
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.apiKey) {
        return { success: false, message: "Mailchimp API key is required." };
      }
      const result = await this._apiRequest("GET", "ping");
      if (result.health_status === "Everything's Chimpy!") {
        return { success: true, message: `Connected to Mailchimp (${this._getDatacenter()})!` };
      }
      return { success: true, message: "Connected!" };
    } catch (e) {
      return { success: false, message: `Mailchimp connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.apiKey) {
      return { error: "Mailchimp is not configured. Please add your API key." };
    }

    try {
      switch (toolName) {
        case "list_audiences":
          return await this._listAudiences(args);
        case "list_campaigns":
          return await this._listCampaigns(args);
        case "get_campaign_report":
          return await this._getCampaignReport(args);
        case "add_subscriber":
          return await this._addSubscriber(args);
        default:
          return { error: `Unknown Mailchimp tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Mailchimp error: ${e.message}` };
    }
  }

  async _listAudiences(args) {
    const limit = Math.min(args.limit || 10, 100);
    const result = await this._apiRequest("GET", `lists?count=${limit}`);
    const audiences = (result.lists || []).map((l) => ({
      id: l.id,
      name: l.name,
      memberCount: l.stats.member_count,
      openRate: l.stats.open_rate,
      clickRate: l.stats.click_rate,
      created: l.date_created,
    }));
    return { success: true, audiences, total: audiences.length };
  }

  async _listCampaigns(args) {
    const status = args.status || "sent";
    const limit = Math.min(args.limit || 10, 100);
    const result = await this._apiRequest("GET", `campaigns?status=${status}&count=${limit}`);
    const campaigns = (result.campaigns || []).map((c) => ({
      id: c.id,
      title: c.settings?.title || c.settings?.subject_line || "(No title)",
      type: c.type,
      status: c.status,
      subject: c.settings?.subject_line,
      fromName: c.settings?.from_name,
      sendTime: c.send_time,
      recipients: c.recipients?.recipient_count,
    }));
    return { success: true, campaigns, total: campaigns.length };
  }

  async _getCampaignReport(args) {
    if (!args.campaign_id) return { error: "campaign_id is required" };
    const result = await this._apiRequest("GET", `reports/${args.campaign_id}`);
    return {
      success: true,
      report: {
        id: result.id,
        campaignTitle: result.campaign_title,
        subject: result.subject_line,
        sendTime: result.send_time,
        emailsSent: result.emails_sent,
        opens: { total: result.opens?.opens_total, unique: result.opens?.unique_opens, rate: result.opens?.open_rate },
        clicks: {
          total: result.clicks?.clicks_total,
          unique: result.clicks?.unique_clicks,
          rate: result.clicks?.click_rate,
        },
        unsubscribes: result.unsubscribed,
        bounces: { hard: result.bounces?.hard_bounces, soft: result.bounces?.soft_bounces },
      },
    };
  }

  async _addSubscriber(args) {
    if (!args.email) return { error: "email is required" };
    if (!args.list_id) return { error: "list_id is required" };

    const data = {
      email_address: args.email,
      status: args.status || "subscribed",
      merge_fields: {},
    };
    if (args.firstname) data.merge_fields.FNAME = args.firstname;
    if (args.lastname) data.merge_fields.LNAME = args.lastname;

    const result = await this._apiRequest("POST", `lists/${args.list_id}/members`, data);
    return {
      success: true,
      subscriber: { id: result.id, email: result.email_address, status: result.status },
      message: `Subscriber "${args.email}" added.`,
    };
  }
}

module.exports = MailchimpConnector;
