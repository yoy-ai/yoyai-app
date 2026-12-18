// ============================================
// YOYAI OneSignal Connector
// Push notifications — web, iOS, Android
// Auth: REST API Key + App ID
// API: https://documentation.onesignal.com/reference
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class OneSignalConnector extends BaseConnector {
  constructor() {
    super("onesignal", {
      name: "OneSignal",
      category: "marketing",
      authType: "apikey",
      description: "Send push notifications to web, iOS and Android users via OneSignal.",
      requiredFields: [
        {
          key: "apiKey",
          label: "REST API Key",
          type: "password",
          placeholder: "os_v2_app_xxx...",
          help: "OneSignal Dashboard → Settings → Keys & IDs → REST API Key.",
        },
        {
          key: "appId",
          label: "App ID",
          type: "text",
          placeholder: "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
          help: "OneSignal Dashboard → Settings → Keys & IDs → OneSignal App ID (UUID).",
        },
      ],
      tools: [
        {
          name: "send_notification",
          description: "Send a push notification to all or specific users.",
          parameters: {
            type: "object",
            properties: {
              title: { type: "string" },
              message: { type: "string" },
              url: { type: "string", description: "Click destination URL" },
              segments: {
                type: "array",
                items: { type: "string" },
                description: 'Target segments e.g. ["All","Subscribed Users"]. Defaults to All.',
              },
              playerIds: {
                type: "array",
                items: { type: "string" },
                description: "Send to specific player IDs only (overrides segments)",
              },
              data: { type: "object", description: "Custom data payload" },
              imageUrl: {
                type: "string",
                description: "Image URL for rich notification",
              },
            },
            required: ["message"],
          },
        },
        {
          name: "list_notifications",
          description: "List recent push notifications.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 20 },
              offset: { type: "number", default: 0 },
              kind: {
                type: "number",
                description: "0=sent,1=test,3=automated",
              },
            },
            required: [],
          },
        },
        {
          name: "get_notification",
          description: "Get details and stats for a notification.",
          parameters: {
            type: "object",
            properties: { notificationId: { type: "string" } },
            required: ["notificationId"],
          },
        },
        {
          name: "cancel_notification",
          description: "Cancel a scheduled notification.",
          parameters: {
            type: "object",
            properties: { notificationId: { type: "string" } },
            required: ["notificationId"],
          },
        },
        {
          name: "list_devices",
          description: "List subscribed devices/players.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 50 },
              offset: { type: "number", default: 0 },
            },
            required: [],
          },
        },
        {
          name: "get_device",
          description: "Get device/player details.",
          parameters: {
            type: "object",
            properties: { playerId: { type: "string" } },
            required: ["playerId"],
          },
        },
        {
          name: "list_segments",
          description: "List all audience segments.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "get_app_stats",
          description: "Get app subscriber count and notification stats.",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    });
  }

  _request(method, path, body = null, useUserKey = false) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "api.onesignal.com",
        port: 443,
        path: `/api/v1${path}`,
        method,
        headers: {
          Authorization: `Key ${this.credentials?.apiKey || ""}`,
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
            if (res.statusCode === 400 && json.errors?.[0]?.includes("Invalid"))
              return reject(new Error("Invalid OneSignal API key or App ID."));
            if (res.statusCode >= 400)
              return reject(new Error(json.errors?.[0] || json.error || `OneSignal error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid OneSignal API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("OneSignal API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  _appId() {
    return this.credentials?.appId || "";
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.apiKey) return { success: false, message: "REST API Key is required." };
      if (!this.credentials?.appId) return { success: false, message: "App ID is required." };
      const d = await this._request("GET", `/apps/${this._appId()}`);
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `OneSignal connected: "${d.name}" — ${d.players?.toLocaleString() || 0} subscribers`,
      };
    } catch (e) {
      return { success: false, message: `OneSignal: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "OneSignal is not connected." };
    const appId = this._appId();
    try {
      switch (toolName) {
        case "send_notification": {
          const body = {
            app_id: appId,
            headings: { en: args.title || "Notification" },
            contents: { en: args.message },
            url: args.url,
          };
          if (args.playerIds?.length) {
            body.include_player_ids = args.playerIds;
          } else {
            body.included_segments = args.segments || ["All"];
          }
          if (args.data) body.data = args.data;
          if (args.imageUrl) body.big_picture = args.imageUrl;
          const d = await this._request("POST", "/notifications", body);
          return {
            success: true,
            notificationId: d.id,
            recipients: d.recipients,
            message: `Notification sent to ${d.recipients} recipients.`,
          };
        }
        case "list_notifications": {
          let q = `/notifications?app_id=${appId}&limit=${args.limit || 20}&offset=${args.offset || 0}`;
          if (args.kind !== undefined) q += `&kind=${args.kind}`;
          const d = await this._request("GET", q);
          return {
            success: true,
            total: d.total_count,
            notifications: (d.notifications || []).map((n) => ({
              id: n.id,
              title: n.headings?.en,
              message: n.contents?.en,
              sent: n.queued_at,
              successful: n.successful,
              failed: n.failed,
              remaining: n.remaining,
            })),
          };
        }
        case "get_notification": {
          const d = await this._request("GET", `/notifications/${args.notificationId}?app_id=${appId}`);
          return {
            success: true,
            notification: {
              id: d.id,
              title: d.headings?.en,
              message: d.contents?.en,
              successful: d.successful,
              failed: d.failed,
              remaining: d.remaining,
              converted: d.converted,
              sentAt: d.queued_at,
            },
          };
        }
        case "cancel_notification": {
          const d = await this._request("DELETE", `/notifications/${args.notificationId}?app_id=${appId}`);
          return {
            success: true,
            cancelled: d.success,
            message: `Notification ${args.notificationId} cancelled.`,
          };
        }
        case "list_devices": {
          const d = await this._request(
            "GET",
            `/players?app_id=${appId}&limit=${args.limit || 50}&offset=${args.offset || 0}`,
          );
          return {
            success: true,
            total: d.total_count,
            devices: (d.players || []).map((p) => ({
              id: p.id,
              identifier: p.identifier,
              deviceType: p.device_type,
              tags: p.tags,
              lastActive: p.last_active,
              country: p.country,
            })),
          };
        }
        case "get_device": {
          const d = await this._request("GET", `/players/${args.playerId}?app_id=${appId}`);
          return {
            success: true,
            device: {
              id: d.id,
              identifier: d.identifier,
              deviceType: d.device_type,
              tags: d.tags,
              lastActive: d.last_active,
              country: d.country,
              language: d.language,
            },
          };
        }
        case "list_segments": {
          const d = await this._request("GET", `/apps/${appId}/segments`);
          return {
            success: true,
            segments: (d.segments || []).map((s) => ({
              id: s.id,
              name: s.name,
              createdAt: s.created_at,
            })),
          };
        }
        case "get_app_stats": {
          const d = await this._request("GET", `/apps/${appId}`);
          return {
            success: true,
            app: {
              id: d.id,
              name: d.name,
              players: d.players,
              messagable_players: d.messagable_players,
              updated: d.updated_at,
            },
          };
        }
        default:
          return { error: `Unknown OneSignal tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `OneSignal error: ${e.message}` };
    }
  }
}

module.exports = OneSignalConnector;
