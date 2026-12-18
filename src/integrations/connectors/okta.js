// ============================================
// YOYAI Okta Connector
// Identity and access management
// Auth: API Token
// API: https://developer.okta.com/docs/reference/
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class OktaConnector extends BaseConnector {
  constructor() {
    super("okta", {
      name: "Okta",
      category: "security",
      authType: "apikey",
      description: "Manage users, groups, apps and security policies in Okta Identity.",
      requiredFields: [
        {
          key: "apiToken",
          label: "API Token",
          type: "password",
          placeholder: "00xxx...",
          help: "Okta Admin Console → Security → API → Tokens → Create Token.",
        },
        {
          key: "domain",
          label: "Okta Domain",
          type: "text",
          placeholder: "yourorg.okta.com",
          help: "Your Okta domain e.g. yourorg.okta.com or yourorg.oktapreview.com.",
        },
      ],
      tools: [
        {
          name: "list_users",
          description: "List Okta users.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 25 },
              search: {
                type: "string",
                description: 'Search filter e.g. profile.email eq "user@org.com"',
              },
            },
            required: [],
          },
        },
        {
          name: "get_user",
          description: "Get an Okta user by ID or email.",
          parameters: {
            type: "object",
            properties: {
              userId: { type: "string", description: "User ID or login email" },
            },
            required: ["userId"],
          },
        },
        {
          name: "create_user",
          description: "Create a new Okta user.",
          parameters: {
            type: "object",
            properties: {
              firstName: { type: "string" },
              lastName: { type: "string" },
              email: { type: "string" },
              password: { type: "string" },
              activate: { type: "boolean", default: true },
            },
            required: ["firstName", "lastName", "email"],
          },
        },
        {
          name: "deactivate_user",
          description: "Deactivate an Okta user.",
          parameters: {
            type: "object",
            properties: { userId: { type: "string" } },
            required: ["userId"],
          },
        },
        {
          name: "reset_password",
          description: "Send a password reset email to a user.",
          parameters: {
            type: "object",
            properties: { userId: { type: "string" } },
            required: ["userId"],
          },
        },
        {
          name: "list_groups",
          description: "List Okta groups.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 25 },
              search: { type: "string" },
            },
            required: [],
          },
        },
        {
          name: "list_group_users",
          description: "List members of a group.",
          parameters: {
            type: "object",
            properties: {
              groupId: { type: "string" },
              limit: { type: "number", default: 25 },
            },
            required: ["groupId"],
          },
        },
        {
          name: "list_apps",
          description: "List Okta applications.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 25 } },
            required: [],
          },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: (this.credentials?.domain || "").replace(/^https?:\/\//, "").replace(/\/$/, ""),
        port: 443,
        path: `/api/v1${path}`,
        method,
        headers: {
          Authorization: `SSWS ${this.credentials?.apiToken || ""}`,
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
            if (res.statusCode === 401) return reject(new Error("Invalid Okta API token."));
            if (res.statusCode >= 400)
              return reject(
                new Error(json.errorSummary || json.errorCauses?.[0]?.errorSummary || `Okta error ${res.statusCode}`),
              );
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Okta API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Okta API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.apiToken) return { success: false, message: "API Token is required." };
      if (!this.credentials?.domain) return { success: false, message: "Okta Domain is required." };
      const d = await this._request("GET", "/users/me");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Okta connected: ${d.profile?.firstName} ${d.profile?.lastName} (${d.profile?.email})`,
      };
    } catch (e) {
      return { success: false, message: `Okta: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Okta is not connected." };
    try {
      switch (toolName) {
        case "list_users": {
          let q = `/users?limit=${args.limit || 25}`;
          if (args.search) q += `&search=${encodeURIComponent(args.search)}`;
          const d = await this._request("GET", q);
          return {
            success: true,
            users: (Array.isArray(d) ? d : []).map((u) => ({
              id: u.id,
              email: u.profile?.email,
              firstName: u.profile?.firstName,
              lastName: u.profile?.lastName,
              status: u.status,
              lastLogin: u.lastLogin,
            })),
          };
        }
        case "get_user": {
          const d = await this._request("GET", `/users/${encodeURIComponent(args.userId)}`);
          return {
            success: true,
            user: {
              id: d.id,
              email: d.profile?.email,
              firstName: d.profile?.firstName,
              lastName: d.profile?.lastName,
              status: d.status,
              created: d.created,
              lastLogin: d.lastLogin,
              passwordChanged: d.passwordChanged,
            },
          };
        }
        case "create_user": {
          const body = {
            profile: {
              firstName: args.firstName,
              lastName: args.lastName,
              email: args.email,
              login: args.email,
            },
            credentials: args.password ? { password: { value: args.password } } : undefined,
          };
          const d = await this._request("POST", `/users?activate=${args.activate !== false}`, body);
          return {
            success: true,
            userId: d.id,
            email: d.profile?.email,
            status: d.status,
            message: `User ${args.email} created.`,
          };
        }
        case "deactivate_user": {
          await this._request("POST", `/users/${args.userId}/lifecycle/deactivate`);
          return { success: true, message: `User ${args.userId} deactivated.` };
        }
        case "reset_password": {
          const d = await this._request("POST", `/users/${args.userId}/lifecycle/resetPassword?sendEmail=true`);
          return {
            success: true,
            message: `Password reset email sent to user ${args.userId}.`,
            resetUrl: d.resetPasswordUrl,
          };
        }
        case "list_groups": {
          let q = `/groups?limit=${args.limit || 25}`;
          if (args.search) q += `&search=${encodeURIComponent(args.search)}`;
          const d = await this._request("GET", q);
          return {
            success: true,
            groups: (Array.isArray(d) ? d : []).map((g) => ({
              id: g.id,
              name: g.profile?.name,
              description: g.profile?.description,
              userCount: g.objectClass,
              type: g.type,
            })),
          };
        }
        case "list_group_users": {
          const d = await this._request("GET", `/groups/${args.groupId}/users?limit=${args.limit || 25}`);
          return {
            success: true,
            groupId: args.groupId,
            members: (Array.isArray(d) ? d : []).map((u) => ({
              id: u.id,
              email: u.profile?.email,
              name: `${u.profile?.firstName || ""} ${u.profile?.lastName || ""}`.trim(),
              status: u.status,
            })),
          };
        }
        case "list_apps": {
          const d = await this._request("GET", `/apps?limit=${args.limit || 25}`);
          return {
            success: true,
            apps: (Array.isArray(d) ? d : []).map((a) => ({
              id: a.id,
              name: a.name,
              label: a.label,
              status: a.status,
              signOnMode: a.signOnMode,
            })),
          };
        }
        default:
          return { error: `Unknown Okta tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Okta error: ${e.message}` };
    }
  }
}

module.exports = OktaConnector;
