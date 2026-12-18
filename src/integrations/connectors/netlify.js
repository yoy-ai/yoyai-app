// ============================================
// YOYAI Netlify Connector
// JAMstack hosting — sites, deploys, forms, DNS
// Auth: Personal Access Token
// API: https://open-api.netlify.com
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class NetlifyConnector extends BaseConnector {
  constructor() {
    super("netlify", {
      name: "Netlify",
      category: "developer",
      authType: "apikey",
      description: "Manage Netlify sites, deployments, form submissions and DNS zones.",
      requiredFields: [
        {
          key: "accessToken",
          label: "Personal Access Token",
          type: "password",
          placeholder: "xxx...",
          help: "app.netlify.com → User Settings → Applications → Personal access tokens → New access token",
        },
      ],
      tools: [
        {
          name: "list_sites",
          description: "List all Netlify sites.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 20 } },
            required: [],
          },
        },
        {
          name: "get_site",
          description: "Get site details and latest deploy status.",
          parameters: {
            type: "object",
            properties: { siteId: { type: "string" } },
            required: ["siteId"],
          },
        },
        {
          name: "list_deploys",
          description: "List recent deploys for a site.",
          parameters: {
            type: "object",
            properties: {
              siteId: { type: "string" },
              limit: { type: "number", default: 10 },
            },
            required: ["siteId"],
          },
        },
        {
          name: "get_deploy",
          description: "Get deploy details.",
          parameters: {
            type: "object",
            properties: { deployId: { type: "string" } },
            required: ["deployId"],
          },
        },
        {
          name: "trigger_deploy",
          description: "Trigger a new build/deploy via deploy hook or API.",
          parameters: {
            type: "object",
            properties: {
              siteId: { type: "string" },
              title: { type: "string", description: "Optional deploy title" },
            },
            required: ["siteId"],
          },
        },
        {
          name: "rollback_deploy",
          description: "Roll back a site to its previous published deploy.",
          parameters: {
            type: "object",
            properties: { siteId: { type: "string" } },
            required: ["siteId"],
          },
        },
        {
          name: "list_form_submissions",
          description: "List form submissions for a site.",
          parameters: {
            type: "object",
            properties: {
              siteId: { type: "string" },
              formName: {
                type: "string",
                description: "Form name to filter by",
              },
              limit: { type: "number", default: 20 },
            },
            required: ["siteId"],
          },
        },
        {
          name: "list_dns_zones",
          description: "List DNS zones managed by Netlify.",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "api.netlify.com",
        port: 443,
        path: `/api/v1${path}`,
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
            if (res.statusCode === 401) return reject(new Error("Invalid Netlify access token."));
            if (res.statusCode >= 400)
              return reject(new Error(json.message || json.errors?.[0] || `Netlify error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Netlify API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Netlify API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.accessToken) return { success: false, message: "Access Token is required." };
      const d = await this._request("GET", "/user");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Netlify connected: ${d.full_name || d.email}`,
      };
    } catch (e) {
      return { success: false, message: `Netlify: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Netlify is not connected." };
    try {
      switch (toolName) {
        case "list_sites": {
          const d = await this._request("GET", `/sites?per_page=${args.limit || 20}`);
          return {
            success: true,
            sites: (d || []).map((s) => ({
              id: s.id,
              name: s.name,
              url: s.ssl_url || s.url,
              state: s.published_deploy?.state,
              branch: s.build_settings?.repo_branch,
              updatedAt: s.updated_at,
            })),
          };
        }
        case "get_site": {
          const d = await this._request("GET", `/sites/${args.siteId}`);
          return {
            success: true,
            site: {
              id: d.id,
              name: d.name,
              url: d.ssl_url,
              state: d.published_deploy?.state,
              branch: d.build_settings?.repo_branch,
              buildCommand: d.build_settings?.cmd,
              publishDir: d.build_settings?.dir,
              updatedAt: d.updated_at,
            },
          };
        }
        case "list_deploys": {
          const d = await this._request("GET", `/sites/${args.siteId}/deploys?per_page=${args.limit || 10}`);
          return {
            success: true,
            deploys: (d || []).map((dep) => ({
              id: dep.id,
              state: dep.state,
              branch: dep.branch,
              title: dep.title,
              deployTime: dep.deploy_time,
              createdAt: dep.created_at,
              url: dep.deploy_ssl_url,
            })),
          };
        }
        case "get_deploy": {
          const d = await this._request("GET", `/deploys/${args.deployId}`);
          return {
            success: true,
            deploy: {
              id: d.id,
              state: d.state,
              branch: d.branch,
              title: d.title,
              errorMessage: d.error_message,
              deployTime: d.deploy_time,
              url: d.deploy_ssl_url,
              createdAt: d.created_at,
            },
          };
        }
        case "trigger_deploy": {
          const d = await this._request("POST", `/sites/${args.siteId}/deploys`, {
            title: args.title || "YOY AI triggered deploy",
            clear_cache: false,
          });
          return {
            success: true,
            deployId: d.id,
            state: d.state,
            message: `Deploy triggered for site ${args.siteId}`,
          };
        }
        case "rollback_deploy": {
          const deploys = await this._request("GET", `/sites/${args.siteId}/deploys?per_page=5`);
          const ready = (deploys || []).filter((d) => d.state === "ready");
          if (ready.length < 2) return { error: "No previous ready deploy found to roll back to." };
          const prev = ready[1];
          await this._request("POST", `/sites/${args.siteId}/deploys/${prev.id}/restore`);
          return {
            success: true,
            restoredDeployId: prev.id,
            message: `Site rolled back to deploy ${prev.id} (${prev.created_at})`,
          };
        }
        case "list_form_submissions": {
          let path = `/sites/${args.siteId}/submissions?per_page=${args.limit || 20}`;
          if (args.formName) {
            const forms = await this._request("GET", `/sites/${args.siteId}/forms`);
            const form = (forms || []).find((f) => f.name === args.formName);
            if (form) path = `/forms/${form.id}/submissions?per_page=${args.limit || 20}`;
          }
          const d = await this._request("GET", path);
          return {
            success: true,
            submissions: (d || []).map((s) => ({
              id: s.id,
              email: s.email,
              name: s.name,
              data: s.data,
              createdAt: s.created_at,
            })),
          };
        }
        case "list_dns_zones": {
          const d = await this._request("GET", "/dns_zones");
          return {
            success: true,
            zones: (d || []).map((z) => ({
              id: z.id,
              name: z.name,
              records: z.records?.length,
              supported: z.supported,
            })),
          };
        }
        default:
          return { error: `Unknown Netlify tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Netlify error: ${e.message}` };
    }
  }
}

module.exports = NetlifyConnector;
