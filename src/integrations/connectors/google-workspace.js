// ============================================
// YOYAI Google Workspace Admin Connector
// Users, groups, org units, reports
// Auth: Service Account or Admin OAuth
// API: https://developers.google.com/admin-sdk
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class GoogleWorkspaceConnector extends BaseConnector {
  constructor() {
    super("google-workspace", {
      name: "Google Workspace Admin",
      category: "business",
      authType: "apikey",
      description: "Manage Workspace users, groups, org units and view usage reports via the Admin SDK.",
      requiredFields: [
        {
          key: "accessToken",
          label: "OAuth Access Token",
          type: "password",
          placeholder: "ya29.xxx...",
          help: "OAuth 2.0 access token with admin.directory.user, admin.directory.group, reports.audit.readonly scopes.",
        },
        {
          key: "domain",
          label: "Primary Domain",
          type: "text",
          placeholder: "yourcompany.com",
          help: "Your Google Workspace primary domain e.g. yourcompany.com",
        },
        {
          key: "customerId",
          label: "Customer ID (optional)",
          type: "text",
          placeholder: "C0abc1234",
          help: 'Your Workspace customer ID. Found at admin.google.com → Account → Settings. Leave blank to use "my_customer".',
        },
      ],
      tools: [
        {
          name: "list_users",
          description: "List Workspace users.",
          parameters: {
            type: "object",
            properties: {
              maxResults: { type: "number", default: 50 },
              query: {
                type: "string",
                description: "Search query e.g. name:John",
              },
              orderBy: {
                type: "string",
                enum: ["email", "givenName", "familyName"],
                default: "email",
              },
            },
            required: [],
          },
        },
        {
          name: "get_user",
          description: "Get a user by email address.",
          parameters: {
            type: "object",
            properties: { email: { type: "string" } },
            required: ["email"],
          },
        },
        {
          name: "create_user",
          description: "Create a new Workspace user.",
          parameters: {
            type: "object",
            properties: {
              email: { type: "string" },
              firstName: { type: "string" },
              lastName: { type: "string" },
              password: { type: "string" },
              orgUnitPath: { type: "string", default: "/" },
            },
            required: ["email", "firstName", "lastName", "password"],
          },
        },
        {
          name: "suspend_user",
          description: "Suspend a user account.",
          parameters: {
            type: "object",
            properties: { email: { type: "string" } },
            required: ["email"],
          },
        },
        {
          name: "unsuspend_user",
          description: "Re-activate a suspended user account.",
          parameters: {
            type: "object",
            properties: { email: { type: "string" } },
            required: ["email"],
          },
        },
        {
          name: "list_groups",
          description: "List Workspace groups.",
          parameters: {
            type: "object",
            properties: { maxResults: { type: "number", default: 50 } },
            required: [],
          },
        },
        {
          name: "get_group_members",
          description: "List members of a group.",
          parameters: {
            type: "object",
            properties: { groupEmail: { type: "string" } },
            required: ["groupEmail"],
          },
        },
        {
          name: "get_activity_report",
          description: "Get admin activity audit report.",
          parameters: {
            type: "object",
            properties: {
              applicationName: {
                type: "string",
                enum: ["admin", "drive", "login", "token", "groups"],
                default: "admin",
              },
              maxResults: { type: "number", default: 50 },
              startTime: { type: "string", description: "ISO 8601 datetime" },
            },
            required: [],
          },
        },
      ],
    });
  }

  _customer() {
    return this.credentials?.customerId || "my_customer";
  }

  _request(method, hostname, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname,
        port: 443,
        path,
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
            if (res.statusCode === 204) return resolve({});
            const json = JSON.parse(data);
            if (res.statusCode === 401) return reject(new Error("Invalid or expired access token."));
            if (res.statusCode === 403)
              return reject(new Error("Insufficient permissions. Check OAuth scopes and admin role."));
            if (res.statusCode >= 400)
              return reject(new Error(json.error?.message || `Workspace error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Workspace API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Workspace API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  _admin(method, path, body = null) {
    return this._request(method, "admin.googleapis.com", path, body);
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.accessToken) return { success: false, message: "Access Token is required." };
      if (!this.credentials?.domain) return { success: false, message: "Domain is required." };
      const d = await this._admin("GET", `/admin/directory/v1/users?domain=${this.credentials.domain}&maxResults=1`);
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Google Workspace Admin connected: ${d.users?.length ? d.users[0].primaryEmail : "no users returned"} (${this.credentials.domain})`,
      };
    } catch (e) {
      return { success: false, message: `Workspace: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Google Workspace is not connected." };
    const cust = this._customer();
    try {
      switch (toolName) {
        case "list_users": {
          let q = `/admin/directory/v1/users?domain=${this.credentials.domain}&maxResults=${args.maxResults || 50}&orderBy=${args.orderBy || "email"}`;
          if (args.query) q += `&query=${encodeURIComponent(args.query)}`;
          const d = await this._admin("GET", q);
          return {
            success: true,
            users: (d.users || []).map((u) => ({
              id: u.id,
              email: u.primaryEmail,
              name: u.name?.fullName,
              orgUnit: u.orgUnitPath,
              suspended: u.suspended,
              lastLogin: u.lastLoginTime,
            })),
          };
        }
        case "get_user": {
          const d = await this._admin("GET", `/admin/directory/v1/users/${encodeURIComponent(args.email)}`);
          return {
            success: true,
            user: {
              id: d.id,
              email: d.primaryEmail,
              name: d.name?.fullName,
              orgUnit: d.orgUnitPath,
              suspended: d.suspended,
              isAdmin: d.isAdmin,
              createdAt: d.creationTime,
              lastLogin: d.lastLoginTime,
            },
          };
        }
        case "create_user": {
          const body = {
            primaryEmail: args.email,
            name: { givenName: args.firstName, familyName: args.lastName },
            password: args.password,
            orgUnitPath: args.orgUnitPath || "/",
            changePasswordAtNextLogin: true,
          };
          const d = await this._admin("POST", "/admin/directory/v1/users", body);
          return {
            success: true,
            id: d.id,
            email: d.primaryEmail,
            message: `User ${args.email} created.`,
          };
        }
        case "suspend_user": {
          await this._admin("PATCH", `/admin/directory/v1/users/${encodeURIComponent(args.email)}`, {
            suspended: true,
          });
          return { success: true, message: `User ${args.email} suspended.` };
        }
        case "unsuspend_user": {
          await this._admin("PATCH", `/admin/directory/v1/users/${encodeURIComponent(args.email)}`, {
            suspended: false,
          });
          return { success: true, message: `User ${args.email} re-activated.` };
        }
        case "list_groups": {
          const d = await this._admin(
            "GET",
            `/admin/directory/v1/groups?customer=${cust}&maxResults=${args.maxResults || 50}`,
          );
          return {
            success: true,
            groups: (d.groups || []).map((g) => ({
              id: g.id,
              name: g.name,
              email: g.email,
              description: g.description,
              memberCount: g.directMembersCount,
            })),
          };
        }
        case "get_group_members": {
          const d = await this._admin(
            "GET",
            `/admin/directory/v1/groups/${encodeURIComponent(args.groupEmail)}/members`,
          );
          return {
            success: true,
            groupEmail: args.groupEmail,
            members: (d.members || []).map((m) => ({
              email: m.email,
              role: m.role,
              type: m.type,
              status: m.status,
            })),
          };
        }
        case "get_activity_report": {
          const app = args.applicationName || "admin";
          let q = `/admin/reports/v1/activity/users/all/applications/${app}?maxResults=${args.maxResults || 50}`;
          if (args.startTime) q += `&startTime=${encodeURIComponent(args.startTime)}`;
          const d = await this._request("GET", "admin.googleapis.com", q);
          return {
            success: true,
            application: app,
            events: (d.items || []).map((i) => ({
              actorEmail: i.actor?.email,
              time: i.id?.time,
              events: i.events
                ?.map((e) => `${e.name}: ${e.parameters?.map((p) => `${p.name}=${p.value}`).join(", ")}`)
                .join(" | "),
            })),
          };
        }
        default:
          return { error: `Unknown Google Workspace tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Google Workspace error: ${e.message}` };
    }
  }
}

module.exports = GoogleWorkspaceConnector;
