// ============================================
// YOYAI Mailgun Connector
// Auth: HTTP Basic (api:<apiKey>)
// Tools: send_email, list_messages, get_message, list_domains, get_domain,
//        list_suppressions, delete_suppression, get_stats
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class MailgunConnector extends BaseConnector {
  constructor() {
    super("mailgun", {
      name: "Mailgun",
      category: "communication",
      authType: "apikey",
      description: "Send transactional emails, manage domains, and view delivery stats via Mailgun.",
      requiredFields: [
        {
          key: "apiKey",
          label: "API Key",
          type: "password",
          placeholder: "key-xxx",
          help: "Mailgun Dashboard → Settings → API Keys → Private API key",
        },
        {
          key: "domain",
          label: "Sending Domain",
          type: "text",
          placeholder: "mg.example.com",
          help: "Your verified Mailgun sending domain",
        },
        {
          key: "region",
          label: "Region",
          type: "text",
          placeholder: "us",
          help: "us or eu (default: us)",
        },
      ],
      tools: [
        {
          name: "send_email",
          description: "Send a transactional email via Mailgun.",
          parameters: {
            type: "object",
            properties: {
              to: { type: "string", description: "Recipient email" },
              from: { type: "string", description: "Sender email" },
              subject: { type: "string" },
              text: { type: "string", description: "Plain text body" },
              html: { type: "string", description: "HTML body (optional)" },
            },
            required: ["to", "from", "subject", "text"],
          },
        },
        {
          name: "list_messages",
          description: "List stored messages/events for the domain.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "get_message",
          description: "Get a specific stored message by key.",
          parameters: {
            type: "object",
            properties: {
              message_key: {
                type: "string",
                description: "Mailgun storage message key",
              },
            },
            required: ["message_key"],
          },
        },
        {
          name: "list_domains",
          description: "List all domains on this Mailgun account.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "get_domain",
          description: "Get details for a specific domain.",
          parameters: {
            type: "object",
            properties: {
              domain_name: { type: "string", description: "Domain to query" },
            },
            required: ["domain_name"],
          },
        },
        {
          name: "list_suppressions",
          description: "List bounce-suppressed addresses for the domain.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "delete_suppression",
          description: "Remove an email address from the bounce suppression list.",
          parameters: {
            type: "object",
            properties: {
              email: { type: "string", description: "Email to un-suppress" },
            },
            required: ["email"],
          },
        },
        {
          name: "get_stats",
          description: "Get sent/delivered/failed stats for the domain (last 1 month).",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    });
  }

  _hostname() {
    const region = (this.credentials.region || "us").toLowerCase();
    return region === "eu" ? "api.eu.mailgun.net" : "api.mailgun.net";
  }

  _authHeader() {
    return "Basic " + Buffer.from("api:" + this.credentials.apiKey).toString("base64");
  }

  _apiRequest(method, path, formData = null) {
    return new Promise((resolve, reject) => {
      const postData = formData
        ? Object.keys(formData)
            .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(formData[k])}`)
            .join("&")
        : "";
      const options = {
        hostname: this._hostname(),
        path: path,
        method: method,
        headers: {
          Authorization: this._authHeader(),
          "Content-Type": "application/x-www-form-urlencoded",
        },
      };
      if (method === "GET" && postData) options.path += "?" + postData;

      const req = https.request(options, (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => {
          try {
            const json = JSON.parse(body);
            if (res.statusCode >= 400) return reject(new Error(json.message || `HTTP ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            if (res.statusCode === 200) resolve({ success: true });
            else reject(new Error("Invalid Mailgun response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Mailgun API timeout"));
      });
      if (method !== "GET" && postData) req.write(postData);
      req.end();
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.apiKey) return { success: false, message: "Mailgun API key is required." };
      const d = await this._apiRequest("GET", "/v3/domains");
      return {
        success: true,
        message: `Mailgun connected. ${(d.items || []).length} domain(s) found.`,
      };
    } catch (e) {
      return {
        success: false,
        message: `Mailgun connection failed: ${e.message}`,
      };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.apiKey || !this.credentials?.domain) {
      return {
        error: "Mailgun is not configured. Please add your API key and domain.",
      };
    }
    const domain = this.credentials.domain;
    try {
      switch (toolName) {
        case "send_email": {
          const form = {
            to: args.to,
            from: args.from,
            subject: args.subject,
            text: args.text,
          };
          if (args.html) form.html = args.html;
          const d = await this._apiRequest("POST", `/v3/${domain}/messages`, form);
          return {
            success: true,
            id: d.id,
            message: d.message || "Email sent.",
          };
        }
        case "list_messages": {
          const d = await this._apiRequest("GET", `/v3/${domain}/events?event=stored&limit=25`);
          return {
            success: true,
            events: d.items || [],
            total: (d.items || []).length,
          };
        }
        case "get_message": {
          const d = await this._apiRequest("GET", `/v3/${domain}/messages/${args.message_key}`);
          return { success: true, message: d };
        }
        case "list_domains": {
          const d = await this._apiRequest("GET", "/v3/domains");
          return {
            success: true,
            domains: (d.items || []).map((dom) => ({
              name: dom.name,
              state: dom.state,
              type: dom.type,
              created_at: dom.created_at,
            })),
          };
        }
        case "get_domain": {
          const d = await this._apiRequest("GET", `/v3/domains/${args.domain_name}`);
          return {
            success: true,
            domain: d.domain,
            receiving_dns_records: d.receiving_dns_records,
            sending_dns_records: d.sending_dns_records,
          };
        }
        case "list_suppressions": {
          const d = await this._apiRequest("GET", `/v3/${domain}/suppressions/bounces`);
          return {
            success: true,
            bounces: (d.items || []).map((b) => ({
              address: b.address,
              code: b.code,
              error: b.error,
              created_at: b.created_at,
            })),
            total: (d.items || []).length,
          };
        }
        case "delete_suppression": {
          await this._apiRequest("DELETE", `/v3/${domain}/suppressions/bounces/${encodeURIComponent(args.email)}`);
          return {
            success: true,
            message: `${args.email} removed from bounce list.`,
          };
        }
        case "get_stats": {
          const d = await this._apiRequest(
            "GET",
            `/v3/${domain}/stats/total?event=sent&event=delivered&event=failed&duration=1m`,
          );
          return { success: true, stats: d.stats || d };
        }
        default:
          return { error: `Unknown Mailgun tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Mailgun error: ${e.message}` };
    }
  }
}

module.exports = MailgunConnector;
