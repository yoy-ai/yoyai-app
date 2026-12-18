// ============================================
// YOYAI Supabase Connector
// Open-source Firebase alternative — Postgres + Auth + Storage
// Auth: Project URL + Service Role Key (or Anon Key)
// API: https://supabase.com/docs/reference/javascript/introduction
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class SupabaseConnector extends BaseConnector {
  constructor() {
    super("supabase", {
      name: "Supabase",
      category: "storage",
      authType: "apikey",
      description: "Query Postgres tables, manage auth users and read storage objects in your Supabase project.",
      requiredFields: [
        {
          key: "projectUrl",
          label: "Project URL",
          type: "text",
          placeholder: "https://xxxx.supabase.co",
          help: "Supabase Dashboard → Project Settings → API → Project URL",
        },
        {
          key: "serviceRoleKey",
          label: "Service Role Key",
          type: "password",
          placeholder: "eyJhbGci...",
          help: "Supabase Dashboard → Project Settings → API → service_role key. Bypasses RLS. Keep this secret.",
        },
      ],
      tools: [
        {
          name: "select",
          description: "Query rows from a table.",
          parameters: {
            type: "object",
            properties: {
              table: { type: "string" },
              select: {
                type: "string",
                default: "*",
                description: "Columns to select",
              },
              filter: {
                type: "string",
                description: "PostgREST filter e.g. age=gt.25",
              },
              limit: { type: "number", default: 20 },
              orderBy: { type: "string", description: "Column to order by" },
            },
            required: ["table"],
          },
        },
        {
          name: "insert",
          description: "Insert a new row into a table.",
          parameters: {
            type: "object",
            properties: {
              table: { type: "string" },
              data: {
                type: "object",
                description: "Row data as key-value pairs",
              },
            },
            required: ["table", "data"],
          },
        },
        {
          name: "update",
          description: "Update rows matching a filter.",
          parameters: {
            type: "object",
            properties: {
              table: { type: "string" },
              filter: {
                type: "string",
                description: "PostgREST filter e.g. id=eq.5",
              },
              data: { type: "object" },
            },
            required: ["table", "filter", "data"],
          },
        },
        {
          name: "delete_rows",
          description: "Delete rows matching a filter.",
          parameters: {
            type: "object",
            properties: {
              table: { type: "string" },
              filter: { type: "string" },
            },
            required: ["table", "filter"],
          },
        },
        {
          name: "rpc",
          description: "Call a Postgres function (RPC).",
          parameters: {
            type: "object",
            properties: {
              functionName: { type: "string" },
              params: { type: "object" },
            },
            required: ["functionName"],
          },
        },
        {
          name: "list_auth_users",
          description: "List auth users (requires service role key).",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 20 },
              page: { type: "number", default: 1 },
            },
            required: [],
          },
        },
        {
          name: "get_auth_user",
          description: "Get an auth user by ID.",
          parameters: {
            type: "object",
            properties: { userId: { type: "string" } },
            required: ["userId"],
          },
        },
        {
          name: "list_buckets",
          description: "List storage buckets.",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    });
  }

  _url() {
    return (this.credentials?.projectUrl || "").replace(/\/$/, "");
  }
  _key() {
    return this.credentials?.serviceRoleKey || "";
  }

  _request(method, path, body = null, extraHeaders = {}) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const url = new URL(`${this._url()}${path}`);
      const opts = {
        hostname: url.hostname,
        port: 443,
        path: url.pathname + url.search,
        method,
        headers: {
          apikey: this._key(),
          Authorization: `Bearer ${this._key()}`,
          "Content-Type": "application/json",
          Prefer: "return=representation",
          "User-Agent": "YOY-AI/1.0",
          ...extraHeaders,
        },
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            if (res.statusCode === 204) return resolve([]);
            const json = JSON.parse(data);
            if (res.statusCode === 401)
              return reject(new Error("Invalid Supabase key. Ensure you are using the service_role key."));
            if (res.statusCode === 403)
              return reject(new Error("Supabase: Permission denied. Check RLS policies or use service_role key."));
            if (res.statusCode >= 400)
              return reject(new Error(json.message || json.error || json.hint || `Supabase error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Supabase API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Supabase API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.projectUrl) return { success: false, message: "Project URL is required." };
      if (!this.credentials?.serviceRoleKey) return { success: false, message: "Service Role Key is required." };
      // Test via storage API
      const d = await this._request("GET", "/storage/v1/bucket");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Supabase connected to ${this.credentials.projectUrl}. ${(d || []).length} storage bucket(s) found.`,
      };
    } catch (e) {
      return { success: false, message: `Supabase: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Supabase is not connected." };
    try {
      switch (toolName) {
        case "select": {
          let q = `/rest/v1/${args.table}?select=${encodeURIComponent(args.select || "*")}&limit=${args.limit || 20}`;
          if (args.filter) q += `&${args.filter}`;
          if (args.orderBy) q += `&order=${encodeURIComponent(args.orderBy)}`;
          const d = await this._request("GET", q);
          return {
            success: true,
            table: args.table,
            rows: d,
            count: (d || []).length,
          };
        }
        case "insert": {
          const d = await this._request("POST", `/rest/v1/${args.table}`, args.data);
          return { success: true, inserted: d };
        }
        case "update": {
          const d = await this._request("PATCH", `/rest/v1/${args.table}?${args.filter}`, args.data);
          return { success: true, updated: d };
        }
        case "delete_rows": {
          await this._request("DELETE", `/rest/v1/${args.table}?${args.filter}`);
          return {
            success: true,
            message: `Rows matching filter "${args.filter}" deleted from ${args.table}.`,
          };
        }
        case "rpc": {
          const d = await this._request("POST", `/rest/v1/rpc/${args.functionName}`, args.params || {});
          return { success: true, result: d };
        }
        case "list_auth_users": {
          const page = args.page || 1;
          const d = await this._request("GET", `/auth/v1/admin/users?page=${page}&per_page=${args.limit || 20}`);
          return {
            success: true,
            users: (d.users || []).map((u) => ({
              id: u.id,
              email: u.email,
              createdAt: u.created_at,
              lastSignIn: u.last_sign_in_at,
              confirmed: !!u.email_confirmed_at,
            })),
            total: d.total,
          };
        }
        case "get_auth_user": {
          const d = await this._request("GET", `/auth/v1/admin/users/${args.userId}`);
          return {
            success: true,
            user: {
              id: d.id,
              email: d.email,
              createdAt: d.created_at,
              lastSignIn: d.last_sign_in_at,
              confirmed: !!d.email_confirmed_at,
              metadata: d.user_metadata,
            },
          };
        }
        case "list_buckets": {
          const d = await this._request("GET", "/storage/v1/bucket");
          return {
            success: true,
            buckets: (d || []).map((b) => ({
              id: b.id,
              name: b.name,
              public: b.public,
              createdAt: b.created_at,
            })),
          };
        }
        default:
          return { error: `Unknown Supabase tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Supabase error: ${e.message}` };
    }
  }
}

module.exports = SupabaseConnector;
