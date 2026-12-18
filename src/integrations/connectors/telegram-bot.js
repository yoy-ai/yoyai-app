// ============================================
// YOYAI Telegram Bot Connector
// Auth: Bot Token from @BotFather
// API: https://core.telegram.org/bots/api
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class TelegramBotConnector extends BaseConnector {
  constructor() {
    super("telegram-bot", {
      name: "Telegram Bot",
      category: "communication",
      authType: "apikey",
      description: "Send messages, files and photos, manage group chats and get updates via your Telegram Bot.",
      requiredFields: [
        {
          key: "botToken",
          label: "Bot Token",
          type: "password",
          placeholder: "123456:ABC-DEF...",
          help: "Open Telegram → search @BotFather → /newbot → copy the token it gives you",
        },
      ],
      tools: [
        {
          name: "get_me",
          description: "Get bot info (name, username).",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "send_message",
          description: "Send a text message to a chat.",
          parameters: {
            type: "object",
            properties: {
              chatId: { type: "string", description: "Chat ID or @username" },
              text: { type: "string" },
              parseMode: {
                type: "string",
                enum: ["HTML", "Markdown", "MarkdownV2"],
                description: "Optional formatting mode",
              },
              replyToMessageId: { type: "number" },
            },
            required: ["chatId", "text"],
          },
        },
        {
          name: "send_photo",
          description: "Send a photo by URL.",
          parameters: {
            type: "object",
            properties: {
              chatId: { type: "string" },
              photoUrl: { type: "string" },
              caption: { type: "string" },
            },
            required: ["chatId", "photoUrl"],
          },
        },
        {
          name: "send_document",
          description: "Send a document by URL.",
          parameters: {
            type: "object",
            properties: {
              chatId: { type: "string" },
              documentUrl: { type: "string" },
              caption: { type: "string" },
            },
            required: ["chatId", "documentUrl"],
          },
        },
        {
          name: "get_updates",
          description: "Get recent bot updates (messages sent to the bot).",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 10 } },
            required: [],
          },
        },
        {
          name: "get_chat_info",
          description: "Get info about a chat (group or user).",
          parameters: {
            type: "object",
            properties: { chatId: { type: "string" } },
            required: ["chatId"],
          },
        },
        {
          name: "pin_message",
          description: "Pin a message in a chat.",
          parameters: {
            type: "object",
            properties: {
              chatId: { type: "string" },
              messageId: { type: "number" },
            },
            required: ["chatId", "messageId"],
          },
        },
        {
          name: "create_poll",
          description: "Create a poll in a chat.",
          parameters: {
            type: "object",
            properties: {
              chatId: { type: "string" },
              question: { type: "string" },
              options: {
                type: "array",
                items: { type: "string" },
                description: "Poll answer options (2–10)",
              },
              isAnonymous: { type: "boolean", default: true },
            },
            required: ["chatId", "question", "options"],
          },
        },
        {
          name: "set_webhook",
          description: "Set a webhook URL for the bot to receive updates.",
          parameters: {
            type: "object",
            properties: {
              url: { type: "string", description: "HTTPS URL for webhook" },
            },
            required: ["url"],
          },
        },
        {
          name: "delete_webhook",
          description: "Remove the bot webhook (switch back to polling).",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    });
  }

  _request(method, body = {}) {
    return new Promise((resolve, reject) => {
      const token = this.credentials?.botToken || "";
      const post = JSON.stringify(body);
      const opts = {
        hostname: "api.telegram.org",
        port: 443,
        path: `/bot${token}/${method}`,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(post),
          "User-Agent": "YOY-AI/1.0",
        },
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            const json = JSON.parse(data);
            if (!json.ok) return reject(new Error(json.description || `Telegram error ${json.error_code}`));
            resolve(json.result);
          } catch (e) {
            reject(new Error("Invalid Telegram API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Telegram API timeout"));
      });
      req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.botToken) return { success: false, message: "Bot Token is required." };
      const d = await this._request("getMe");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Telegram Bot connected: ${d.first_name} (@${d.username})`,
      };
    } catch (e) {
      return { success: false, message: `Telegram Bot: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Telegram Bot is not connected." };
    try {
      switch (toolName) {
        case "get_me": {
          const d = await this._request("getMe");
          return {
            success: true,
            bot: {
              id: d.id,
              name: d.first_name,
              username: d.username,
              canJoinGroups: d.can_join_groups,
              canReadMessages: d.can_read_all_group_messages,
            },
          };
        }
        case "send_message": {
          const body = { chat_id: args.chatId, text: args.text };
          if (args.parseMode) body.parse_mode = args.parseMode;
          if (args.replyToMessageId) body.reply_to_message_id = args.replyToMessageId;
          const d = await this._request("sendMessage", body);
          return { success: true, messageId: d.message_id, chatId: d.chat?.id };
        }
        case "send_photo": {
          const d = await this._request("sendPhoto", {
            chat_id: args.chatId,
            photo: args.photoUrl,
            caption: args.caption || "",
          });
          return { success: true, messageId: d.message_id };
        }
        case "send_document": {
          const d = await this._request("sendDocument", {
            chat_id: args.chatId,
            document: args.documentUrl,
            caption: args.caption || "",
          });
          return { success: true, messageId: d.message_id };
        }
        case "get_updates": {
          const d = await this._request("getUpdates", {
            limit: args.limit || 10,
          });
          return {
            success: true,
            updates: (d || []).map((u) => ({
              updateId: u.update_id,
              type: Object.keys(u).filter((k) => k !== "update_id")[0],
              message: u.message?.text || u.channel_post?.text,
              from: u.message?.from?.username || u.message?.from?.first_name,
              chatId: u.message?.chat?.id || u.channel_post?.chat?.id,
              date: u.message?.date ? new Date(u.message.date * 1000).toISOString() : null,
            })),
          };
        }
        case "get_chat_info": {
          const d = await this._request("getChat", { chat_id: args.chatId });
          return {
            success: true,
            chat: {
              id: d.id,
              type: d.type,
              title: d.title,
              username: d.username,
              memberCount: d.member_count,
              description: d.description,
            },
          };
        }
        case "pin_message": {
          await this._request("pinChatMessage", {
            chat_id: args.chatId,
            message_id: args.messageId,
          });
          return { success: true, message: "Message pinned." };
        }
        case "create_poll": {
          const d = await this._request("sendPoll", {
            chat_id: args.chatId,
            question: args.question,
            options: args.options,
            is_anonymous: args.isAnonymous !== false,
          });
          return { success: true, pollId: d.poll?.id, messageId: d.message_id };
        }
        case "set_webhook": {
          await this._request("setWebhook", { url: args.url });
          return { success: true, message: `Webhook set to ${args.url}` };
        }
        case "delete_webhook": {
          await this._request("deleteWebhook", {});
          return {
            success: true,
            message: "Webhook removed. Bot is now in polling mode.",
          };
        }
        default:
          return { error: `Unknown Telegram Bot tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Telegram Bot error: ${e.message}` };
    }
  }
}

module.exports = TelegramBotConnector;
