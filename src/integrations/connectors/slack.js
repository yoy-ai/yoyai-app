// ============================================
// YOYAI Slack Connector
// Auth: Bot token (xoxb-...)
// Tools: send_message, list_channels, list_users, search_messages
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class SlackConnector extends BaseConnector {
  constructor() {
    super("slack", {
      name: "Slack",
      category: "business",
      authType: "token",
      description: "Send messages, list channels, users, and search messages in Slack.",
      requiredFields: [
        {
          key: "token",
          label: "Bot Token",
          type: "password",
          placeholder: "xoxb-xxx",
          help: "Slack App → OAuth & Permissions → Bot User OAuth Token (starts with xoxb-)",
        },
      ],
      tools: [
        {
          name: "send_message",
          description: "Send a message to a Slack channel or user.",
          parameters: {
            type: "object",
            properties: {
              channel: { type: "string", description: "Channel ID (e.g., C01...) or name (e.g., #general)" },
              text: { type: "string", description: "Message text to send" },
              thread_ts: { type: "string", description: "Optional thread timestamp to reply in thread", default: null },
            },
            required: ["channel", "text"],
          },
        },
        {
          name: "list_channels",
          description: "List all channels in the Slack workspace.",
          parameters: {
            type: "object",
            properties: {
              exclude_archived: { type: "boolean", description: "Exclude archived channels", default: true },
            },
            required: [],
          },
        },
        {
          name: "list_users",
          description: "List all users in the Slack workspace.",
          parameters: {
            type: "object",
            properties: {},
            required: [],
          },
        },
        {
          name: "search_messages",
          description: "Search for messages in Slack.",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string", description: "Search query" },
              count: { type: "number", description: "Number of results", default: 20 },
            },
            required: ["query"],
          },
        },
      ],
    });
  }

  _apiRequest(method, endpoint, data = null) {
    return new Promise((resolve, reject) => {
      const postData = data
        ? Object.keys(data)
            .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(data[k])}`)
            .join("&")
        : "";

      const options = {
        hostname: "slack.com",
        path: `/api/${endpoint}`,
        method: method,
        headers: {
          Authorization: `Bearer ${this.credentials.token}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
      };

      if (method === "GET" && postData) {
        options.path += "?" + postData;
      }

      const req = https.request(options, (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => {
          try {
            const json = JSON.parse(body);
            if (!json.ok) {
              reject(new Error(json.error || "Slack API error"));
            } else {
              resolve(json);
            }
          } catch (e) {
            reject(new Error("Invalid Slack API response"));
          }
        });
      });

      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Slack API timeout"));
      });

      if (method !== "GET" && postData) req.write(postData);
      req.end();
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.token) {
        return { success: false, message: "Slack bot token is required." };
      }
      const result = await this._apiRequest("POST", "auth.test");
      return { success: true, message: `Connected as @${result.user} in ${result.team}!` };
    } catch (e) {
      return { success: false, message: `Slack connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.token) {
      return { error: "Slack is not configured. Please add your bot token." };
    }

    try {
      switch (toolName) {
        case "send_message":
          return await this._sendMessage(args.channel, args.text, args.thread_ts);
        case "list_channels":
          return await this._listChannels(args.exclude_archived !== false);
        case "list_users":
          return await this._listUsers();
        case "search_messages":
          return await this._searchMessages(args.query, args.count || 20);
        default:
          return { error: `Unknown Slack tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Slack error: ${e.message}` };
    }
  }

  async _sendMessage(channel, text, threadTs) {
    const data = { channel, text };
    if (threadTs) data.thread_ts = threadTs;
    const result = await this._apiRequest("POST", "chat.postMessage", data);
    return {
      success: true,
      message: `Message sent to ${channel}.`,
    };
  }

  async _listChannels(excludeArchived) {
    const result = await this._apiRequest("GET", "conversations.list", {
      exclude_archived: excludeArchived ? "true" : "false",
      types: "public_channel,private_channel",
      limit: 200,
    });
    const channels = result.channels.map((c) => ({
      id: c.id,
      name: c.name,
      is_private: c.is_private,
      num_members: c.num_members,
      topic: c.topic?.value,
      purpose: c.purpose?.value,
    }));
    return { success: true, channels, total: channels.length };
  }

  async _listUsers() {
    const result = await this._apiRequest("GET", "users.list", { limit: 200 });
    const users = result.members
      .filter((m) => !m.deleted)
      .map((u) => ({
        id: u.id,
        name: u.name,
        real_name: u.real_name,
        is_bot: u.is_bot,
        color: u.color,
      }));
    return { success: true, users, total: users.length };
  }

  async _searchMessages(query, count) {
    const result = await this._apiRequest("GET", "search.messages", {
      query,
      count: Math.min(count, 100),
    });
    const messages =
      result.messages?.matches?.map((m) => ({
        channel: m.channel?.id,
        channel_name: m.channel?.name,
        user: m.username || m.user,
        text: m.text,
        ts: m.ts,
      })) || [];
    return { success: true, messages, total: result.messages?.total || 0 };
  }
}

module.exports = SlackConnector;
