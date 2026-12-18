// ============================================
// YOYAI Figma Connector
// 4M+ designers worldwide — most popular design tool
// Auth: Personal Access Token (figma.com → Settings → Access tokens)
// API: https://www.figma.com/developers/api
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class FigmaConnector extends BaseConnector {
  constructor() {
    super("figma", {
      name: "Figma",
      category: "design",
      authType: "apikey",
      description: "Access Figma files, projects, components and export assets via Figma REST API.",
      requiredFields: [
        {
          key: "accessToken",
          label: "Personal Access Token",
          type: "password",
          placeholder: "figd_...",
          help: "figma.com → Profile → Settings → Security → Personal access tokens → Generate new token",
        },
      ],
      tools: [
        {
          name: "get_me",
          description: "Get your Figma account info.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_projects",
          description: "List all projects in a Figma team.",
          parameters: {
            type: "object",
            properties: {
              teamId: {
                type: "string",
                description: "Team ID from your Figma team URL",
              },
            },
            required: ["teamId"],
          },
        },
        {
          name: "list_files",
          description: "List all files in a Figma project.",
          parameters: {
            type: "object",
            properties: { projectId: { type: "string" } },
            required: ["projectId"],
          },
        },
        {
          name: "get_file",
          description: "Get full details of a Figma file including pages and components.",
          parameters: {
            type: "object",
            properties: {
              fileKey: {
                type: "string",
                description: "File key from the Figma URL",
              },
            },
            required: ["fileKey"],
          },
        },
        {
          name: "list_components",
          description: "List all published components in a file.",
          parameters: {
            type: "object",
            properties: { fileKey: { type: "string" } },
            required: ["fileKey"],
          },
        },
        {
          name: "get_comments",
          description: "Get comments on a Figma file.",
          parameters: {
            type: "object",
            properties: { fileKey: { type: "string" } },
            required: ["fileKey"],
          },
        },
        {
          name: "post_comment",
          description: "Post a comment on a Figma file.",
          parameters: {
            type: "object",
            properties: {
              fileKey: { type: "string" },
              message: { type: "string" },
            },
            required: ["fileKey", "message"],
          },
        },
        {
          name: "export_image",
          description: "Export a node/frame as PNG or SVG.",
          parameters: {
            type: "object",
            properties: {
              fileKey: { type: "string" },
              nodeId: { type: "string" },
              format: {
                type: "string",
                enum: ["png", "svg", "jpg", "pdf"],
                default: "png",
              },
              scale: { type: "number", default: 2 },
            },
            required: ["fileKey", "nodeId"],
          },
        },
        {
          name: "get_node",
          description: "Get a specific node from a Figma file.",
          parameters: {
            type: "object",
            properties: {
              fileKey: { type: "string" },
              nodeId: { type: "string" },
            },
            required: ["fileKey", "nodeId"],
          },
        },
        {
          name: "get_styles",
          description: "Get all published styles in a file (colors, text, effects).",
          parameters: {
            type: "object",
            properties: { fileKey: { type: "string" } },
            required: ["fileKey"],
          },
        },
        {
          name: "list_versions",
          description: "List version history of a Figma file.",
          parameters: {
            type: "object",
            properties: { fileKey: { type: "string" } },
            required: ["fileKey"],
          },
        },
        {
          name: "create_comment",
          description: "Create a comment at a specific position in a file.",
          parameters: {
            type: "object",
            properties: {
              fileKey: { type: "string" },
              message: { type: "string" },
              x: { type: "number", description: "X coordinate" },
              y: { type: "number", description: "Y coordinate" },
              nodeId: {
                type: "string",
                description: "Optional: attach comment to a specific node",
              },
            },
            required: ["fileKey", "message"],
          },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const postData = body ? JSON.stringify(body) : "";
      const options = {
        hostname: "api.figma.com",
        path,
        method,
        headers: {
          "X-Figma-Token": this.credentials?.accessToken || "",
          "Content-Type": "application/json",
          "User-Agent": "YOY-AI/1.0",
        },
      };
      const req = https.request(options, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            const json = JSON.parse(data);
            if (res.statusCode === 403) return reject(new Error("Invalid Figma token. Please regenerate it."));
            if (res.statusCode === 404)
              return reject(new Error("Figma resource not found. Check your file key or team ID."));
            if (res.statusCode >= 400) return reject(new Error(json.err || `Figma API error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Figma API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Figma API timeout"));
      });
      if (method !== "GET" && postData) req.write(postData);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.accessToken)
        return {
          success: false,
          message: "Personal Access Token is required.",
        };
      const data = await this._request("GET", "/v1/me");
      this.connected = true;
      this.accountEmail = data.email;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Figma connected as ${data.handle || data.email}`,
      };
    } catch (e) {
      return { success: false, message: `Figma: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Figma is not connected." };
    try {
      switch (toolName) {
        case "get_me": {
          const d = await this._request("GET", "/v1/me");
          return {
            success: true,
            user: {
              id: d.id,
              handle: d.handle,
              email: d.email,
              imgUrl: d.img_url,
            },
          };
        }
        case "list_projects": {
          const d = await this._request("GET", `/v1/teams/${encodeURIComponent(args.teamId)}/projects`);
          return {
            success: true,
            projects: (d.projects || []).map((p) => ({
              id: p.id,
              name: p.name,
            })),
          };
        }
        case "list_files": {
          const d = await this._request("GET", `/v1/projects/${encodeURIComponent(args.projectId)}/files`);
          return {
            success: true,
            files: (d.files || []).map((f) => ({
              key: f.key,
              name: f.name,
              lastModified: f.last_modified,
              thumbnailUrl: f.thumbnail_url,
            })),
          };
        }
        case "get_file": {
          const d = await this._request("GET", `/v1/files/${args.fileKey}`);
          const pages = (d.document?.children || []).map((p) => ({
            id: p.id,
            name: p.name,
            type: p.type,
            childCount: p.children?.length || 0,
          }));
          return {
            success: true,
            file: {
              key: args.fileKey,
              name: d.name,
              lastModified: d.lastModified,
              pages,
              version: d.version,
            },
          };
        }
        case "list_components": {
          const d = await this._request("GET", `/v1/files/${args.fileKey}/components`);
          return {
            success: true,
            components: (d.meta?.components || []).map((c) => ({
              key: c.key,
              name: c.name,
              description: c.description,
              nodeId: c.node_id,
            })),
          };
        }
        case "get_comments": {
          const d = await this._request("GET", `/v1/files/${args.fileKey}/comments`);
          return {
            success: true,
            comments: (d.comments || []).map((c) => ({
              id: c.id,
              message: c.message,
              author: c.user?.handle,
              createdAt: c.created_at,
              resolved: c.resolved_at != null,
            })),
          };
        }
        case "post_comment": {
          const d = await this._request("POST", `/v1/files/${args.fileKey}/comments`, { message: args.message });
          return { success: true, comment: { id: d.id, message: d.message } };
        }
        case "export_image": {
          const fmt = args.format || "png";
          const scale = args.scale || 2;
          const d = await this._request(
            "GET",
            `/v1/images/${args.fileKey}?ids=${encodeURIComponent(args.nodeId)}&format=${fmt}&scale=${scale}`,
          );
          const url = d.images?.[args.nodeId];
          return url
            ? { success: true, url, format: fmt, nodeId: args.nodeId }
            : { error: "Could not generate export URL." };
        }
        case "get_node": {
          const d = await this._request(
            "GET",
            `/v1/files/${args.fileKey}/nodes?ids=${encodeURIComponent(args.nodeId)}`,
          );
          const node = d.nodes?.[args.nodeId]?.document;
          if (!node) return { error: `Node ${args.nodeId} not found.` };
          return {
            success: true,
            node: {
              id: node.id,
              name: node.name,
              type: node.type,
              children: node.children?.length,
            },
          };
        }
        case "get_styles": {
          const d = await this._request("GET", `/v1/files/${args.fileKey}/styles`);
          return {
            success: true,
            styles: (d.meta?.styles || []).map((s) => ({
              key: s.key,
              name: s.name,
              styleType: s.style_type,
              description: s.description,
            })),
          };
        }
        case "list_versions": {
          const d = await this._request("GET", `/v1/files/${args.fileKey}/versions`);
          return {
            success: true,
            versions: (d.versions || []).map((v) => ({
              id: v.id,
              label: v.label,
              description: v.description,
              createdAt: v.created_at,
              user: v.user?.handle,
            })),
          };
        }
        case "create_comment": {
          const body = { message: args.message };
          if (args.x !== undefined && args.y !== undefined)
            body.client_meta = {
              x: args.x,
              y: args.y,
              node_id: args.nodeId,
              node_offset: { x: 0, y: 0 },
            };
          const d = await this._request("POST", `/v1/files/${args.fileKey}/comments`, body);
          return {
            success: true,
            commentId: d.id,
            message: d.message,
            createdAt: d.created_at,
          };
        }
        default:
          return { error: `Unknown Figma tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Figma error: ${e.message}` };
    }
  }
}

module.exports = FigmaConnector;
