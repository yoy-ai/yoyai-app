// ============================================
// YOYAI Procore Connector
// Construction project & site management
// Auth: OAuth2 Access Token
// API: https://developers.procore.com/reference
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class ProcoreConnector extends BaseConnector {
  constructor() {
    super("procore", {
      name: "Procore",
      category: "business",
      authType: "oauth2",
      description: "Manage construction projects, tasks, RFIs, documents and users via the Procore REST API.",
      requiredFields: [
        {
          key: "accessToken",
          label: "OAuth2 Access Token",
          type: "password",
          placeholder: "eyJhbGci...",
          help: "app.procore.com → Developer Portal → Create App → OAuth2 → Access Token. Use the Procore Developer Sandbox for testing.",
        },
        {
          key: "companyId",
          label: "Company ID",
          type: "text",
          placeholder: "123456",
          help: "Your Procore Company ID. Found in the URL when logged in: app.procore.com/123456/company/home",
        },
      ],
      tools: [
        {
          name: "list_projects",
          description: "List all projects in the company.",
          parameters: {
            type: "object",
            properties: {
              page: { type: "number", default: 1 },
              perPage: { type: "number", default: 20 },
            },
            required: [],
          },
        },
        {
          name: "get_project",
          description: "Get details of a specific project.",
          parameters: {
            type: "object",
            properties: { projectId: { type: "string" } },
            required: ["projectId"],
          },
        },
        {
          name: "list_tasks",
          description: "List tasks/items in a project.",
          parameters: {
            type: "object",
            properties: {
              projectId: { type: "string" },
              page: { type: "number", default: 1 },
            },
            required: ["projectId"],
          },
        },
        {
          name: "get_task",
          description: "Get details of a specific task/item.",
          parameters: {
            type: "object",
            properties: {
              projectId: { type: "string" },
              taskId: { type: "string" },
            },
            required: ["projectId", "taskId"],
          },
        },
        {
          name: "list_users",
          description: "List users in the company.",
          parameters: {
            type: "object",
            properties: {
              page: { type: "number", default: 1 },
              perPage: { type: "number", default: 20 },
            },
            required: [],
          },
        },
        {
          name: "get_company",
          description: "Get company information.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_documents",
          description: "List documents in a project.",
          parameters: {
            type: "object",
            properties: {
              projectId: { type: "string" },
              page: { type: "number", default: 1 },
            },
            required: ["projectId"],
          },
        },
        {
          name: "create_rfi",
          description: "Create an RFI (Request for Information) in a project.",
          parameters: {
            type: "object",
            properties: {
              projectId: { type: "string" },
              subject: { type: "string" },
              question: { type: "string" },
              dueDate: { type: "string" },
            },
            required: ["projectId", "subject", "question"],
          },
        },
      ],
    });
    this.baseUrl = "api.procore.com";
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: this.baseUrl,
        port: 443,
        path,
        method,
        headers: {
          Authorization: `Bearer ${this.credentials?.accessToken || ""}`,
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": "YOY-AI/1.0",
        },
      };
      if (post) opts.headers["Content-Length"] = Buffer.byteLength(post);
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            if (res.statusCode === 204) return resolve({});
            const json = JSON.parse(data);
            if (res.statusCode === 401) return reject(new Error("Invalid Procore access token."));
            if (res.statusCode >= 400)
              return reject(new Error(json.errors?.join(", ") || json.error || `Procore error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Procore API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Procore API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.accessToken) return { success: false, message: "OAuth2 Access Token is required." };
      if (!this.credentials?.companyId) return { success: false, message: "Company ID is required." };
      const d = await this._request("GET", `/rest/v1.0/companies/${this.credentials.companyId}`);
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Procore connected. Company: ${d.name || this.credentials.companyId}`,
      };
    } catch (e) {
      return { success: false, message: `Procore: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Procore is not connected." };
    const cid = this.credentials.companyId;
    try {
      switch (toolName) {
        case "list_projects": {
          const q = `?company_id=${cid}&page=${args.page || 1}&per_page=${args.perPage || 20}`;
          const d = await this._request("GET", `/rest/v1.0/projects${q}`);
          return {
            success: true,
            projects: (d || []).map((p) => ({
              id: p.id,
              name: p.name,
              status: p.status,
              startDate: p.start_date,
              completionDate: p.completion_date,
              address: p.address,
            })),
          };
        }
        case "get_project": {
          const d = await this._request("GET", `/rest/v1.0/projects/${args.projectId}?company_id=${cid}`);
          return {
            success: true,
            project: {
              id: d.id,
              name: d.name,
              status: d.status,
              description: d.description,
              startDate: d.start_date,
              completionDate: d.completion_date,
              budget: d.estimated_value,
              address: d.address,
              timezone: d.time_zone,
            },
          };
        }
        case "list_tasks": {
          const q = `?project_id=${args.projectId}&page=${args.page || 1}&per_page=20`;
          const d = await this._request("GET", `/rest/v1.0/punch_items${q}`);
          return {
            success: true,
            tasks: (d || []).map((t) => ({
              id: t.id,
              title: t.name,
              status: t.status,
              priority: t.priority,
              dueDate: t.due_date,
              assignee: t.assignee?.name,
            })),
          };
        }
        case "get_task": {
          const d = await this._request("GET", `/rest/v1.0/punch_items/${args.taskId}?project_id=${args.projectId}`);
          return {
            success: true,
            task: {
              id: d.id,
              title: d.name,
              status: d.status,
              priority: d.priority,
              description: d.description,
              dueDate: d.due_date,
              assignee: d.assignee?.name,
              createdAt: d.created_at,
            },
          };
        }
        case "list_users": {
          const q = `?company_id=${cid}&page=${args.page || 1}&per_page=${args.perPage || 20}`;
          const d = await this._request("GET", `/rest/v1.0/companies/${cid}/users${q}`);
          return {
            success: true,
            users: (d || []).map((u) => ({
              id: u.id,
              name: `${u.first_name || ""} ${u.last_name || ""}`.trim(),
              email: u.email_address,
              role: u.default_permission_template_name,
            })),
          };
        }
        case "get_company": {
          const d = await this._request("GET", `/rest/v1.0/companies/${cid}`);
          return {
            success: true,
            company: {
              id: d.id,
              name: d.name,
              phone: d.phone,
              address: d.address,
              city: d.city,
              state: d.state_code,
              country: d.country_code,
              logoUrl: d.logo_url,
            },
          };
        }
        case "list_documents": {
          const q = `?project_id=${args.projectId}&page=${args.page || 1}&per_page=20`;
          const d = await this._request("GET", `/rest/v1.0/documents${q}`);
          return {
            success: true,
            documents: (d || []).map((doc) => ({
              id: doc.id,
              name: doc.name,
              fileType: doc.document_type,
              size: doc.file_size,
              uploadedBy: doc.created_by?.name,
              createdAt: doc.created_at,
            })),
          };
        }
        case "create_rfi": {
          const payload = {
            rfi: {
              subject: args.subject,
              question: args.question,
              project_id: parseInt(args.projectId, 10),
            },
          };
          if (args.dueDate) payload.rfi.due_date = args.dueDate;
          const q = `?project_id=${args.projectId}`;
          const d = await this._request("POST", `/rest/v1.0/rfis${q}`, payload);
          return {
            success: true,
            rfiId: d.id,
            rfiNumber: d.number,
            subject: d.subject,
            status: d.status,
          };
        }
        default:
          return { error: `Unknown Procore tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Procore error: ${e.message}` };
    }
  }
}

module.exports = ProcoreConnector;
