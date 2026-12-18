// ============================================
// YOYAI Discord Bot Connector
// Auth: Bot Token (Bearer)
// Tools: send_message, list_guilds, list_channels, get_messages
// ============================================

const BaseConnector = require("../base-connector");

class DiscordBotConnector extends BaseConnector {
  constructor() {
    super("discord-bot", {
      name: "Discord Bot",
      category: "social",
      authType: "token",
      description: "Manage Discord servers, channels, and messages with your bot.",
      requiredFields: [
        {
          key: "botToken",
          label: "Bot Token",
          type: "password",
          placeholder: "Your Discord bot token",
          help: "Get from Discord Developer Portal → Bot → Token",
        },
      ],
      tools: [
        {
          name: "send_message",
          description: "Send a message to a channel.",
          parameters: {
            type: "object",
            properties: {
              channel_id: { type: "string", description: "Channel ID" },
              content: { type: "string", description: "Message content" },
            },
            required: ["channel_id", "content"],
          },
        },
        {
          name: "list_guilds",
          description: "List servers the bot is in.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_channels",
          description: "List channels in a server.",
          parameters: {
            type: "object",
            properties: {
              guild_id: { type: "string", description: "Server/Guild ID" },
            },
            required: ["guild_id"],
          },
        },
        {
          name: "get_messages",
          description: "Get recent messages from a channel.",
          parameters: {
            type: "object",
            properties: {
              channel_id: { type: "string", description: "Channel ID" },
              limit: { type: "number", description: "Number of messages", default: 10 },
            },
            required: ["channel_id"],
          },
        },
      ],
    });
  }

  _apiRequest(method, endpoint, data = null) {
    return this._requestJson(
      {
        hostname: "discord.com",
        path: `/api/v10/${endpoint}`,
        method,
        headers: {
          Authorization: `Bot ${this.credentials.botToken}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
      },
      {
        payload: data ? JSON.stringify(data) : "",
        errorOf: BaseConnector.errorOfEnvelope("message", "error.message"),
        invalidMsg: "Invalid Discord API response",
        timeoutMsg: "Discord API timeout",
      },
    );
  }

  async testConnection() {
    try {
      if (!this.credentials?.botToken) {
        return { message: "Bot success: false, token is required." };
      }
      const result = await this._apiRequest("GET", "users/@me");
      return { success: true, message: `Connected! Bot: ${result.username}` };
    } catch (e) {
      return { success: false, message: `Discord connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.botToken) {
      return { error: "Discord Bot is not configured. Please add your bot token." };
    }

    try {
      switch (toolName) {
        case "send_message":
          return await this._sendMessage(args);
        case "list_guilds":
          return await this._listGuilds();
        case "list_channels":
          return await this._listChannels(args.guild_id);
        case "get_messages":
          return await this._getMessages(args.channel_id, args.limit || 10);
        default:
          return { error: `Unknown Discord tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Discord error: ${e.message}` };
    }
  }

  async _sendMessage(args) {
    const result = await this._apiRequest("POST", `channels/${args.channel_id}/messages`, {
      content: args.content,
    });
    return {
      success: true,
      message: `Message sent to channel ${args.channel_id}.`,
    };
  }

  async _listGuilds() {
    const data = await this._apiRequest("GET", "users/@me/guilds");
    const guilds = data.map((g) => ({ id: g.id, name: g.name, icon: g.icon }));
    return { success: true, guilds, total: guilds.length };
  }

  async _listChannels(guildId) {
    const data = await this._apiRequest("GET", `guilds/${guildId}/channels`);
    const channels = data.map((c) => ({ id: c.id, name: c.name, type: c.type }));
    return { success: true, channels, total: channels.length };
  }

  async _getMessages(channelId, limit) {
    const data = await this._apiRequest("GET", `channels/${channelId}/messages?limit=${limit}`);
    const messages = data.map((m) => ({
      id: m.id,
      author: m.author.username,
      content: m.content,
      timestamp: m.timestamp,
    }));
    return { success: true, messages, total: messages.length };
  }
}

module.exports = DiscordBotConnector;
