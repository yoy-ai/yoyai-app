// ============================================
// YOYAI Intercom Connector
// Customer messaging, support & CRM platform
// Auth: Access Token (app.intercom.com → Settings → Developer Hub → Tokens)
// API: https://developers.intercom.com/docs/build-an-integration/
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class IntercomConnector extends BaseConnector {
  constructor() {
    super("intercom", {
      name: "Intercom",
      category: "support",
      authType: "apikey",
      description: "Search contacts, read & send conversations, manage tags and create tickets via Intercom REST API.",
      requiredFields: [
        {
          key: "accessToken",
          label: "Access Token",
          type: "password",
          placeholder: "dG9r...",
          help: "app.intercom.com → Settings → Developer Hub → Your App → Authentication → Access Token",
        },
      ],
      tools: [
        {
          name: "list_conversations",
          description: "List recent conversations.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 20 },
              state: {
                type: "string",
                enum: ["open", "closed", "snoozed", "all"],
                default: "open",
              },
            },
            required: [],
          },
        },
        {
          name: "get_conversation",
          description: "Get a conversation by ID.",
          parameters: {
            type: "object",
            properties: { conversationId: { type: "string" } },
            required: ["conversationId"],
          },
        },
        {
          name: "reply_to_conversation",
          description: "Reply to an open conversation.",
          parameters: {
            type: "object",
            properties: {
              conversationId: { type: "string" },
              message: { type: "string" },
              type: {
                type: "string",
                enum: ["comment", "note"],
                default: "comment",
              },
            },
            required: ["conversationId", "message"],
          },
        },
        {
          name: "close_conversation",
          description: "Close an open conversation.",
          parameters: {
            type: "object",
            properties: { conversationId: { type: "string" } },
            required: ["conversationId"],
          },
        },
        {
          name: "search_contacts",
          description: "Search for contacts/leads by email or name.",
          parameters: {
            type: "object",
            properties: { query: { type: "string" } },
            required: ["query"],
          },
        },
        {
          name: "get_contact",
          description: "Get a contact by ID.",
          parameters: {
            type: "object",
            properties: { contactId: { type: "string" } },
            required: ["contactId"],
          },
        },
        {
          name: "create_contact",
          description: "Create a new contact (lead or user).",
          parameters: {
            type: "object",
            properties: {
              email: { type: "string" },
              name: { type: "string" },
              phone: { type: "string" },
              role: { type: "string", enum: ["user", "lead"], default: "lead" },
              customAttributes: { type: "object" },
            },
            required: ["email"],
          },
        },
        {
          name: "create_note",
          description: "Add an internal note to a contact.",
          parameters: {
            type: "object",
            properties: {
              contactId: { type: "string" },
              body: { type: "string" },
            },
            required: ["contactId", "body"],
          },
        },
        {
          name: "list_tags",
          description: "List all contact tags.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "tag_contact",
          description: "Tag a contact.",
          parameters: {
            type: "object",
            properties: {
              contactId: { type: "string" },
              tagId: { type: "string" },
            },
            required: ["contactId", "tagId"],
          },
        },
        {
          name: "assign_conversation",
          description: "Assign a conversation to an admin/teammate.",
          parameters: {
            type: "object",
            properties: {
              conversationId: { type: "string" },
              assigneeId: { type: "string" },
              adminId: { type: "string" },
            },
            required: ["conversationId", "assigneeId", "adminId"],
          },
        },
        {
          name: "snooze_conversation",
          description: "Snooze a conversation until a given Unix timestamp.",
          parameters: {
            type: "object",
            properties: {
              conversationId: { type: "string" },
              snoozedUntil: {
                type: "number",
                description: "Unix timestamp (seconds)",
              },
            },
            required: ["conversationId", "snoozedUntil"],
          },
        },
        {
          name: "list_articles",
          description: "List help articles in Intercom.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 20 } },
            required: [],
          },
        },
        {
          name: "create_article",
          description: "Create a new help article.",
          parameters: {
            type: "object",
            properties: {
              title: { type: "string" },
              body: { type: "string" },
              authorId: { type: "number" },
            },
            required: ["title", "body", "authorId"],
          },
        },
        {
          name: "list_admins",
          description: "List all admins/teammates in the workspace.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "search_articles",
          description: "Search Help Center articles by keyword.",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string", description: "Search keyword" },
            },
            required: ["query"],
          },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "api.intercom.io",
        port: 443,
        path,
        method,
        headers: {
          Authorization: `Bearer ${this.credentials?.accessToken || ""}`,
          Accept: "application/json",
          "Intercom-Version": "2.11",
          "User-Agent": "YOY-AI/1.0",
        },
      };
      if (method !== "GET") opts.headers["Content-Type"] = "application/json";
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            if (res.statusCode === 204) return resolve({});
            const json = JSON.parse(data);
            if (res.statusCode === 401 || res.statusCode === 403)
              return reject(new Error("Invalid or expired Intercom access token."));
            if (res.statusCode === 404) return reject(new Error(`Intercom resource not found: ${path}`));
            if (res.statusCode >= 400)
              return reject(
                new Error(json.errors?.[0]?.message || json.message || `Intercom API error ${res.statusCode}`),
              );
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Intercom API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Intercom API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.accessToken) return { success: false, message: "Access Token is required." };
      const d = await this._request("GET", "/me");
      this.connected = true;
      this.accountEmail = d.email;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Intercom connected as ${d.name || d.email} (${d.app?.name || "workspace"})`,
      };
    } catch (e) {
      return { success: false, message: `Intercom: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Intercom is not connected." };
    try {
      switch (toolName) {
        case "list_conversations": {
          const d = await this._request(
            "GET",
            `/conversations?per_page=${args.limit || 20}&open=${args.state === "open" ? "true" : "false"}`,
          );
          return {
            success: true,
            conversations: (d.conversations || []).map((c) => ({
              id: c.id,
              state: c.state,
              subject: c.conversation_message?.subject,
              preview: c.conversation_message?.body?.replace(/<[^>]+>/g, "").slice(0, 120),
              assignee: c.assignee?.name,
              createdAt: c.created_at,
              updatedAt: c.updated_at,
            })),
          };
        }
        case "get_conversation": {
          const d = await this._request("GET", `/conversations/${args.conversationId}`);
          const parts = (d.conversation_parts?.conversation_parts || []).slice(-10);
          return {
            success: true,
            conversation: {
              id: d.id,
              state: d.state,
              subject: d.conversation_message?.subject,
              messages: parts.map((p) => ({
                id: p.id,
                type: p.part_type,
                body: p.body?.replace(/<[^>]+>/g, "").slice(0, 300),
                author: p.author?.name,
                createdAt: p.created_at,
              })),
            },
          };
        }
        case "reply_to_conversation": {
          const body = {
            message_type: args.type || "comment",
            type: "admin",
            body: args.message,
          };
          await this._request("POST", `/conversations/${args.conversationId}/reply`, body);
          return {
            success: true,
            message: `Reply sent to conversation ${args.conversationId}.`,
          };
        }
        case "close_conversation": {
          await this._request("POST", `/conversations/${args.conversationId}/parts`, {
            message_type: "close",
            type: "admin",
            body: "",
          });
          return {
            success: true,
            message: `Conversation ${args.conversationId} closed.`,
          };
        }
        case "search_contacts": {
          const body = {
            query: {
              operator: "OR",
              value: [
                { field: "email", operator: "~", value: args.query },
                { field: "name", operator: "~", value: args.query },
              ],
            },
            pagination: { per_page: 20 },
          };
          const d = await this._request("POST", "/contacts/search", body);
          return {
            success: true,
            contacts: (d.data || []).map((c) => ({
              id: c.id,
              name: c.name,
              email: c.email,
              role: c.role,
              createdAt: c.created_at,
              lastSeen: c.last_seen_at,
            })),
          };
        }
        case "get_contact": {
          const d = await this._request("GET", `/contacts/${args.contactId}`);
          return {
            success: true,
            contact: {
              id: d.id,
              name: d.name,
              email: d.email,
              role: d.role,
              phone: d.phone,
              createdAt: d.created_at,
              customAttributes: d.custom_attributes,
            },
          };
        }
        case "create_contact": {
          const body = { role: args.role || "lead", email: args.email };
          if (args.name) body.name = args.name;
          if (args.phone) body.phone = args.phone;
          if (args.customAttributes) body.custom_attributes = args.customAttributes;
          const d = await this._request("POST", "/contacts", body);
          return {
            success: true,
            contact: { id: d.id, email: d.email, name: d.name, role: d.role },
          };
        }
        case "create_note": {
          const body = { type: "note", body: args.body };
          const d = await this._request("POST", `/contacts/${args.contactId}/notes`, body);
          return {
            success: true,
            note: { id: d.id, body: d.body, createdAt: d.created_at },
          };
        }
        case "list_tags": {
          const d = await this._request("GET", "/tags");
          return {
            success: true,
            tags: (d.data || []).map((t) => ({ id: t.id, name: t.name })),
          };
        }
        case "tag_contact": {
          await this._request("POST", `/contacts/${args.contactId}/tags`, {
            id: args.tagId,
          });
          return {
            success: true,
            message: `Tag ${args.tagId} applied to contact ${args.contactId}.`,
          };
        }
        case "assign_conversation": {
          const body = {
            message_type: "assignment",
            type: "admin",
            assignee_id: args.assigneeId,
            admin_id: args.adminId,
          };
          await this._request("POST", `/conversations/${args.conversationId}/parts`, body);
          return {
            success: true,
            message: `Conversation ${args.conversationId} assigned to admin ${args.assigneeId}.`,
          };
        }
        case "snooze_conversation": {
          const body = {
            message_type: "snoozed",
            type: "admin",
            snoozed_until: args.snoozedUntil,
          };
          await this._request("POST", `/conversations/${args.conversationId}/parts`, body);
          return {
            success: true,
            message: `Conversation ${args.conversationId} snoozed until ${new Date(args.snoozedUntil * 1000).toISOString()}.`,
          };
        }
        case "list_articles": {
          const d = await this._request("GET", `/articles?per_page=${args.limit || 20}`);
          return {
            success: true,
            articles: (d.data || []).map((a) => ({
              id: a.id,
              title: a.title,
              state: a.state,
              authorId: a.author_id,
              url: a.url,
              createdAt: a.created_at,
            })),
          };
        }
        case "create_article": {
          const body = {
            title: args.title,
            body: args.body,
            author_id: args.authorId,
            state: "published",
          };
          const d = await this._request("POST", "/articles", body);
          return {
            success: true,
            article: { id: d.id, title: d.title, url: d.url, state: d.state },
          };
        }
        case "list_admins": {
          const d = await this._request("GET", "/admins");
          return {
            success: true,
            admins: (d.admins || []).map((a) => ({
              id: a.id,
              name: a.name,
              email: a.email,
              jobTitle: a.job_title,
            })),
          };
        }
        case "search_articles": {
          const d = await this._request("GET", `/articles?q=${encodeURIComponent(args.query || "")}`);
          return {
            success: true,
            articles: (d.data || []).map((a) => ({
              id: a.id,
              title: a.title,
              state: a.state,
              authorId: a.author_id,
              url: a.url,
              createdAt: a.created_at,
            })),
          };
        }
        default:
          return { error: `Unknown Intercom tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Intercom error: ${e.message}` };
    }
  }
}

module.exports = IntercomConnector;
