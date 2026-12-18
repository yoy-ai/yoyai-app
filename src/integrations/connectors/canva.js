// ============================================
// YOYAI Canva Connector
// Online design platform — 150M+ users
// Auth: OAuth 2.0 (Canva Connect API)
// API: https://www.canva.com/developers/docs/connect/
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class CanvaConnector extends BaseConnector {
  constructor() {
    super("canva", {
      name: "Canva",
      category: "design",
      authType: "apikey",
      description:
        "Access and export your Canva designs, list brand templates and manage assets via the Canva Connect API.",
      requiredFields: [
        {
          key: "accessToken",
          label: "OAuth Access Token",
          type: "password",
          placeholder: "oat_...",
          help: "canva.com/developers → Create Integration → OAuth 2.0 → Authorize → copy Access Token. Scopes: design:content:read, design:meta:read, asset:read",
        },
      ],
      tools: [
        {
          name: "get_me",
          description: "Get your Canva user profile.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_designs",
          description: "List your Canva designs.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 20 },
              query: { type: "string", description: "Search keyword" },
            },
            required: [],
          },
        },
        {
          name: "get_design",
          description: "Get details of a design.",
          parameters: {
            type: "object",
            properties: { designId: { type: "string" } },
            required: ["designId"],
          },
        },
        {
          name: "export_design",
          description: "Export a Canva design as PDF, PNG or JPG.",
          parameters: {
            type: "object",
            properties: {
              designId: { type: "string" },
              format: {
                type: "string",
                enum: ["pdf", "png", "jpg", "gif", "pptx"],
                default: "png",
              },
              pages: {
                type: "array",
                items: { type: "number" },
                description: "Page numbers to export (1-indexed). Leave blank for all pages.",
              },
            },
            required: ["designId"],
          },
        },
        {
          name: "get_export_status",
          description: "Check the status of an export job.",
          parameters: {
            type: "object",
            properties: { exportJobId: { type: "string" } },
            required: ["exportJobId"],
          },
        },
        {
          name: "list_brand_templates",
          description: "List brand templates available to you.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 20 } },
            required: [],
          },
        },
        {
          name: "list_folders",
          description: "List design folders.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 20 } },
            required: [],
          },
        },
        {
          name: "create_folder",
          description: "Create a new design folder.",
          parameters: {
            type: "object",
            properties: { folderName: { type: "string" } },
            required: ["folderName"],
          },
        },
        {
          name: "move_asset_to_folder",
          description: "Move an asset into a folder.",
          parameters: {
            type: "object",
            properties: {
              folderId: { type: "string" },
              assetId: { type: "string" },
            },
            required: ["folderId", "assetId"],
          },
        },
        {
          name: "list_folder_items",
          description: "List items inside a folder.",
          parameters: {
            type: "object",
            properties: { folderId: { type: "string" } },
            required: ["folderId"],
          },
        },
        {
          name: "create_design_from_template",
          description: "Create a new design from a brand template.",
          parameters: {
            type: "object",
            properties: {
              templateId: { type: "string" },
              designTypeName: { type: "string", default: "Presentation" },
            },
            required: ["templateId"],
          },
        },
        {
          name: "delete_design",
          description: "Delete a Canva design.",
          parameters: {
            type: "object",
            properties: { designId: { type: "string" } },
            required: ["designId"],
          },
        },
      ],
    });
  }

  _request(method, path, body = null, params = null) {
    return new Promise((resolve, reject) => {
      let fullPath = `/rest/v1${path}`;
      if (params) {
        const qs = Object.entries(params)
          .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
          .join("&");
        fullPath += `?${qs}`;
      }
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "api.canva.com",
        port: 443,
        path: fullPath,
        method,
        headers: {
          Authorization: `Bearer ${this.credentials?.accessToken || ""}`,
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
            const json = JSON.parse(data);
            if (res.statusCode === 401) return reject(new Error("Invalid or expired Canva access token."));
            if (res.statusCode === 403) return reject(new Error("Insufficient Canva permissions. Check API scopes."));
            if (res.statusCode === 404) return reject(new Error(`Canva resource not found: ${path}`));
            if (res.statusCode >= 400)
              return reject(new Error(json.error?.message || json.message || `Canva API error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Canva API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(30000, () => {
        req.destroy();
        reject(new Error("Canva API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.accessToken) return { success: false, message: "OAuth Access Token is required." };
      const d = await this._request("GET", "/users/me");
      this.connected = true;
      this.accountEmail = d.profile?.email;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Canva connected as ${d.profile?.display_name || d.profile?.email || "user"}`,
      };
    } catch (e) {
      return { success: false, message: `Canva: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Canva is not connected." };
    try {
      switch (toolName) {
        case "get_me": {
          const d = await this._request("GET", "/users/me");
          return {
            success: true,
            user: {
              id: d.profile?.user_id,
              name: d.profile?.display_name,
              email: d.profile?.email,
            },
          };
        }
        case "list_designs": {
          const params = { limit: args.limit || 20 };
          if (args.query) params.query = args.query;
          const d = await this._request("GET", "/designs", null, params);
          return {
            success: true,
            designs: (d.items || []).map((d) => ({
              id: d.id,
              title: d.title,
              type: d.design_type?.name,
              createdAt: d.created_at,
              updatedAt: d.updated_at,
              thumbnailUrl: d.thumbnail?.url,
              url: d.urls?.edit_url,
            })),
          };
        }
        case "get_design": {
          const d = await this._request("GET", `/designs/${args.designId}`);
          return {
            success: true,
            design: {
              id: d.id,
              title: d.title,
              type: d.design_type?.name,
              pageCount: d.page_count,
              width: d.width,
              height: d.height,
              unit: d.unit,
              createdAt: d.created_at,
              updatedAt: d.updated_at,
              url: d.urls?.edit_url,
              thumbnailUrl: d.thumbnail?.url,
            },
          };
        }
        case "export_design": {
          const body = {
            design_id: args.designId,
            format: args.format || "png",
          };
          if (args.pages?.length) body.pages = args.pages;
          const d = await this._request("POST", "/exports", body);
          const jobId = d.job?.id;
          return {
            success: true,
            exportJobId: jobId,
            status: d.job?.status,
            message: `Export started (job: ${jobId}). Use get_export_status to check progress.`,
          };
        }
        case "get_export_status": {
          const d = await this._request("GET", `/exports/${args.exportJobId}`);
          const job = d.job;
          const urls = job?.urls || [];
          return {
            success: true,
            jobId: job?.id,
            status: job?.status,
            exportUrls: urls,
            message: job?.status === "success" ? `Export ready: ${urls.join(", ")}` : `Status: ${job?.status}`,
          };
        }
        case "list_brand_templates": {
          const d = await this._request("GET", "/brand-templates", null, {
            limit: args.limit || 20,
          });
          return {
            success: true,
            templates: (d.items || []).map((t) => ({
              id: t.id,
              title: t.title,
              type: t.design_type?.name,
              thumbnailUrl: t.thumbnail?.url,
            })),
          };
        }
        case "list_folders": {
          const d = await this._request("GET", "/folders", null, {
            limit: args.limit || 20,
          });
          return {
            success: true,
            folders: (d.items || []).map((f) => ({
              id: f.id,
              name: f.name,
              createdAt: f.created_at,
            })),
          };
        }
        case "create_folder": {
          const d = await this._request("POST", "/folders", {
            name: args.folderName,
          });
          return {
            success: true,
            folder: {
              id: d.folder?.id || d.id,
              name: d.folder?.name || d.name,
            },
            message: `Folder "${args.folderName}" created.`,
          };
        }
        case "move_asset_to_folder": {
          await this._request("POST", `/folders/${args.folderId}/items`, {
            item_id: args.assetId,
            item_type: "design",
          });
          return {
            success: true,
            message: `Asset ${args.assetId} moved to folder ${args.folderId}.`,
          };
        }
        case "list_folder_items": {
          const d = await this._request("GET", `/folders/${args.folderId}/items`);
          return {
            success: true,
            items: (d.items || []).map((i) => ({
              id: i.id,
              name: i.name || i.title,
              type: i.type,
            })),
          };
        }
        case "create_design_from_template": {
          const body = {
            asset_id: args.templateId,
            design_type: { name: args.designTypeName || "Presentation" },
          };
          const d = await this._request("POST", "/designs", body);
          return {
            success: true,
            design: {
              id: d.design?.id || d.id,
              title: d.design?.title || d.title,
              url: d.design?.urls?.edit_url,
            },
            message: "Design created from template.",
          };
        }
        case "delete_design": {
          await this._request("DELETE", `/designs/${args.designId}`);
          return { success: true, message: `Design ${args.designId} deleted.` };
        }
        default:
          return { error: `Unknown Canva tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Canva error: ${e.message}` };
    }
  }
}

module.exports = CanvaConnector;
