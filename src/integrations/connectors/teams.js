// ============================================
// YOYAI Microsoft Teams Connector
// Enterprise messaging + meetings + channels
// Auth: Azure App Registration (Client Credentials or Delegated)
// API: Microsoft Graph API v1.0
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class TeamsConnector extends BaseConnector {
  constructor() {
    super("teams", {
      name: "Microsoft Teams",
      category: "communication",
      authType: "apikey",
      description: "Send messages, manage channels, list teams and schedule meetings in Microsoft Teams.",
      requiredFields: [
        {
          key: "tenantId",
          label: "Tenant ID",
          type: "text",
          placeholder: "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
          help: "Azure Portal → Azure Active Directory → Overview → Tenant ID",
        },
        {
          key: "clientId",
          label: "Client ID",
          type: "text",
          placeholder: "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
          help: "Azure Portal → App Registrations → Your App → Application (client) ID",
        },
        {
          key: "clientSecret",
          label: "Client Secret",
          type: "password",
          placeholder: "xxx...",
          help: "Azure Portal → App Registrations → Your App → Certificates & secrets → New client secret. Required permissions: Team.ReadBasic.All, Channel.ReadBasic.All, ChannelMessage.Send, OnlineMeetings.ReadWrite",
        },
      ],
      tools: [
        {
          name: "list_teams",
          description: "List all joined teams.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 20 } },
            required: [],
          },
        },
        {
          name: "list_channels",
          description: "List channels in a team.",
          parameters: {
            type: "object",
            properties: { teamId: { type: "string" } },
            required: ["teamId"],
          },
        },
        {
          name: "send_message",
          description: "Send a message to a Teams channel.",
          parameters: {
            type: "object",
            properties: {
              teamId: { type: "string" },
              channelId: { type: "string" },
              message: { type: "string" },
              isHtml: { type: "boolean", default: false },
            },
            required: ["teamId", "channelId", "message"],
          },
        },
        {
          name: "send_chat_message",
          description: "Send a direct/group chat message (requires chat ID).",
          parameters: {
            type: "object",
            properties: {
              chatId: { type: "string" },
              message: { type: "string" },
            },
            required: ["chatId", "message"],
          },
        },
        {
          name: "list_messages",
          description: "List recent messages in a channel.",
          parameters: {
            type: "object",
            properties: {
              teamId: { type: "string" },
              channelId: { type: "string" },
              limit: { type: "number", default: 20 },
            },
            required: ["teamId", "channelId"],
          },
        },
        {
          name: "list_members",
          description: "List members of a team.",
          parameters: {
            type: "object",
            properties: { teamId: { type: "string" } },
            required: ["teamId"],
          },
        },
        {
          name: "create_meeting",
          description: "Create an online meeting (Teams link generated).",
          parameters: {
            type: "object",
            properties: {
              subject: { type: "string" },
              startDateTime: { type: "string", description: "ISO 8601" },
              endDateTime: { type: "string", description: "ISO 8601" },
            },
            required: ["subject", "startDateTime", "endDateTime"],
          },
        },
        {
          name: "get_me",
          description: "Get the authenticated user's profile.",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    });
    this._accessToken = null;
    this._tokenExpiry = 0;
  }

  async _getToken() {
    if (this._accessToken && Date.now() < this._tokenExpiry) return this._accessToken;
    const c = this.credentials;
    const post = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: c.clientId,
      client_secret: c.clientSecret,
      scope: "https://graph.microsoft.com/.default",
    }).toString();
    return new Promise((resolve, reject) => {
      const opts = {
        hostname: "login.microsoftonline.com",
        port: 443,
        path: `/${c.tenantId}/oauth2/v2.0/token`,
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            const json = JSON.parse(data);
            if (json.error) return reject(new Error(`Teams auth: ${json.error_description || json.error}`));
            this._accessToken = json.access_token;
            this._tokenExpiry = Date.now() + (json.expires_in - 60) * 1000;
            resolve(json.access_token);
          } catch (e) {
            reject(new Error("Invalid Teams auth response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Teams auth timeout"));
      });
      req.write(post);
      req.end();
    });
  }

  async _request(method, path, body = null) {
    const token = await this._getToken();
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "graph.microsoft.com",
        port: 443,
        path: `/v1.0${path}`,
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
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
            if (json.error) return reject(new Error(json.error.message || json.error.code || "Graph API error"));
            if (res.statusCode >= 400) return reject(new Error(`Teams error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Graph API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Teams API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      const c = this.credentials;
      if (!c?.tenantId || !c?.clientId || !c?.clientSecret)
        return {
          success: false,
          message: "Tenant ID, Client ID and Client Secret are all required.",
        };
      await this._getToken();
      const d = await this._request("GET", "/teams?$top=1&$select=id,displayName");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Microsoft Teams connected. ${(d.value || []).length > 0 ? `First team: "${d.value[0]?.displayName}"` : "No teams found (check app permissions)."}`,
      };
    } catch (e) {
      return { success: false, message: `Teams: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Microsoft Teams is not connected." };
    try {
      switch (toolName) {
        case "list_teams": {
          const d = await this._request("GET", `/teams?$top=${args.limit || 20}&$select=id,displayName,description`);
          return {
            success: true,
            teams: (d.value || []).map((t) => ({
              id: t.id,
              name: t.displayName,
              description: t.description,
            })),
          };
        }
        case "list_channels": {
          const d = await this._request("GET", `/teams/${args.teamId}/channels`);
          return {
            success: true,
            channels: (d.value || []).map((c) => ({
              id: c.id,
              name: c.displayName,
              description: c.description,
              membershipType: c.membershipType,
            })),
          };
        }
        case "send_message": {
          const body = {
            body: {
              content: args.message,
              contentType: args.isHtml ? "html" : "text",
            },
          };
          const d = await this._request("POST", `/teams/${args.teamId}/channels/${args.channelId}/messages`, body);
          return {
            success: true,
            messageId: d.id,
            createdAt: d.createdDateTime,
          };
        }
        case "send_chat_message": {
          const body = { body: { content: args.message } };
          const d = await this._request("POST", `/chats/${args.chatId}/messages`, body);
          return { success: true, messageId: d.id };
        }
        case "list_messages": {
          const d = await this._request(
            "GET",
            `/teams/${args.teamId}/channels/${args.channelId}/messages?$top=${args.limit || 20}`,
          );
          return {
            success: true,
            messages: (d.value || []).map((m) => ({
              id: m.id,
              from: m.from?.user?.displayName,
              content: m.body?.content?.replace(/<[^>]+>/g, "").slice(0, 300),
              createdAt: m.createdDateTime,
            })),
          };
        }
        case "list_members": {
          const d = await this._request("GET", `/teams/${args.teamId}/members`);
          return {
            success: true,
            members: (d.value || []).map((m) => ({
              id: m.id,
              name: m.displayName,
              email: m.email,
              roles: m.roles,
            })),
          };
        }
        case "create_meeting": {
          const body = {
            subject: args.subject,
            startDateTime: args.startDateTime,
            endDateTime: args.endDateTime,
          };
          const d = await this._request("POST", "/me/onlineMeetings", body);
          return {
            success: true,
            meetingId: d.id,
            joinUrl: d.joinWebUrl,
            subject: d.subject,
            startDateTime: d.startDateTime,
          };
        }
        case "get_me": {
          const d = await this._request("GET", "/me?$select=id,displayName,mail,jobTitle,department");
          return {
            success: true,
            user: {
              id: d.id,
              name: d.displayName,
              email: d.mail,
              title: d.jobTitle,
              department: d.department,
            },
          };
        }
        default:
          return { error: `Unknown Teams tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Teams error: ${e.message}` };
    }
  }
}

module.exports = TeamsConnector;
