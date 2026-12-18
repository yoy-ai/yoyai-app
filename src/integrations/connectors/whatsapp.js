// ============================================
// YOYAI WhatsApp Business Connector
// 2B+ users — Meta Cloud API (official)
// Auth: Phone Number ID + Access Token
// API: https://developers.facebook.com/docs/whatsapp/cloud-api
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

const API_VERSION = "v20.0";

class WhatsAppConnector extends BaseConnector {
  constructor() {
    super("whatsapp", {
      name: "WhatsApp Business",
      category: "communication",
      authType: "apikey",
      description: "Send messages, templates and media to WhatsApp users via the official Meta Cloud API.",
      requiredFields: [
        {
          key: "accessToken",
          label: "Access Token",
          type: "password",
          placeholder: "EAABs...",
          help: "Meta Developer Dashboard → Your App → WhatsApp → API Setup → Temporary or Permanent Token",
        },
        {
          key: "phoneNumberId",
          label: "Phone Number ID",
          type: "text",
          placeholder: "1234567890",
          help: "Meta Developer Dashboard → WhatsApp → API Setup → From phone number ID",
        },
        {
          key: "businessId",
          label: "Business Account ID (optional)",
          type: "text",
          placeholder: "987654321",
          help: "Meta Business Account ID. Required for template management.",
        },
      ],
      tools: [
        {
          name: "send_text",
          description: "Send a text message to a WhatsApp number.",
          parameters: {
            type: "object",
            properties: {
              to: {
                type: "string",
                description: "Phone number with country code, no + (e.g. 61412345678)",
              },
              message: { type: "string" },
            },
            required: ["to", "message"],
          },
        },
        {
          name: "send_template",
          description: "Send an approved message template.",
          parameters: {
            type: "object",
            properties: {
              to: { type: "string" },
              templateName: { type: "string" },
              languageCode: { type: "string", default: "en_US" },
              components: {
                type: "array",
                description: "Template variable components",
              },
            },
            required: ["to", "templateName"],
          },
        },
        {
          name: "send_image",
          description: "Send an image by URL.",
          parameters: {
            type: "object",
            properties: {
              to: { type: "string" },
              imageUrl: { type: "string" },
              caption: { type: "string" },
            },
            required: ["to", "imageUrl"],
          },
        },
        {
          name: "send_document",
          description: "Send a document by URL.",
          parameters: {
            type: "object",
            properties: {
              to: { type: "string" },
              documentUrl: { type: "string" },
              filename: { type: "string" },
              caption: { type: "string" },
            },
            required: ["to", "documentUrl"],
          },
        },
        {
          name: "send_location",
          description: "Send a location pin.",
          parameters: {
            type: "object",
            properties: {
              to: { type: "string" },
              latitude: { type: "number" },
              longitude: { type: "number" },
              name: { type: "string" },
              address: { type: "string" },
            },
            required: ["to", "latitude", "longitude"],
          },
        },
        {
          name: "mark_read",
          description: "Mark a message as read.",
          parameters: {
            type: "object",
            properties: { messageId: { type: "string" } },
            required: ["messageId"],
          },
        },
        {
          name: "list_templates",
          description: "List approved message templates.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 20 } },
            required: [],
          },
        },
        {
          name: "get_phone_info",
          description: "Get your WhatsApp Business phone number info.",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "graph.facebook.com",
        port: 443,
        path: `/${API_VERSION}${path}`,
        method,
        headers: {
          Authorization: `Bearer ${this.credentials?.accessToken || ""}`,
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
            if (json.error?.code === 190) return reject(new Error("Invalid or expired WhatsApp access token."));
            if (json.error) return reject(new Error(json.error.message || `WhatsApp API error ${json.error.code}`));
            if (res.statusCode >= 400) return reject(new Error(`WhatsApp error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid WhatsApp API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("WhatsApp API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.accessToken) return { success: false, message: "Access Token is required." };
      if (!this.credentials?.phoneNumberId) return { success: false, message: "Phone Number ID is required." };
      const d = await this._request(
        "GET",
        `/${this.credentials.phoneNumberId}?fields=display_phone_number,verified_name`,
      );
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `WhatsApp Business connected: ${d.verified_name} (${d.display_phone_number})`,
      };
    } catch (e) {
      return { success: false, message: `WhatsApp: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "WhatsApp Business is not connected." };
    const phoneId = this.credentials.phoneNumberId;
    try {
      switch (toolName) {
        case "send_text": {
          const d = await this._request("POST", `/${phoneId}/messages`, {
            messaging_product: "whatsapp",
            recipient_type: "individual",
            to: String(args.to),
            type: "text",
            text: { preview_url: false, body: args.message },
          });
          return { success: true, messageId: d.messages?.[0]?.id, to: args.to };
        }
        case "send_template": {
          const body = {
            messaging_product: "whatsapp",
            to: String(args.to),
            type: "template",
            template: {
              name: args.templateName,
              language: { code: args.languageCode || "en_US" },
            },
          };
          if (args.components?.length) body.template.components = args.components;
          const d = await this._request("POST", `/${phoneId}/messages`, body);
          return { success: true, messageId: d.messages?.[0]?.id };
        }
        case "send_image": {
          const d = await this._request("POST", `/${phoneId}/messages`, {
            messaging_product: "whatsapp",
            to: String(args.to),
            type: "image",
            image: { link: args.imageUrl, caption: args.caption || "" },
          });
          return { success: true, messageId: d.messages?.[0]?.id };
        }
        case "send_document": {
          const d = await this._request("POST", `/${phoneId}/messages`, {
            messaging_product: "whatsapp",
            to: String(args.to),
            type: "document",
            document: {
              link: args.documentUrl,
              filename: args.filename || "document.pdf",
              caption: args.caption || "",
            },
          });
          return { success: true, messageId: d.messages?.[0]?.id };
        }
        case "send_location": {
          const d = await this._request("POST", `/${phoneId}/messages`, {
            messaging_product: "whatsapp",
            to: String(args.to),
            type: "location",
            location: {
              latitude: args.latitude,
              longitude: args.longitude,
              name: args.name || "",
              address: args.address || "",
            },
          });
          return { success: true, messageId: d.messages?.[0]?.id };
        }
        case "mark_read": {
          await this._request("POST", `/${phoneId}/messages`, {
            messaging_product: "whatsapp",
            status: "read",
            message_id: args.messageId,
          });
          return {
            success: true,
            message: `Message ${args.messageId} marked as read.`,
          };
        }
        case "list_templates": {
          const bizId = this.credentials.businessId;
          if (!bizId)
            return {
              error: "Business Account ID is required to list templates.",
            };
          const d = await this._request(
            "GET",
            `/${bizId}/message_templates?limit=${args.limit || 20}&fields=name,status,language,components`,
          );
          return {
            success: true,
            templates: (d.data || []).map((t) => ({
              name: t.name,
              status: t.status,
              language: t.language,
              components: t.components?.map((c) => c.type),
            })),
          };
        }
        case "get_phone_info": {
          const d = await this._request(
            "GET",
            `/${phoneId}?fields=display_phone_number,verified_name,quality_rating,platform_type`,
          );
          return { success: true, phone: d };
        }
        default:
          return { error: `Unknown WhatsApp tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `WhatsApp error: ${e.message}` };
    }
  }
}

module.exports = WhatsAppConnector;
