// ============================================
// YOYAI DocuSign Connector
// eSignature — envelopes, documents, recipients
// Auth: OAuth Access Token + Account ID
// API: https://developers.docusign.com/docs/esign-rest-api
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class DocuSignConnector extends BaseConnector {
  constructor() {
    super("docusign", {
      name: "DocuSign",
      category: "business",
      authType: "apikey",
      description: "Send documents for eSignature, track envelopes and manage recipients in DocuSign.",
      requiredFields: [
        {
          key: "accessToken",
          label: "OAuth Access Token",
          type: "password",
          placeholder: "eyJhbGci...",
          help: "DocuSign Admin → My Apps & Keys → Generate OAuth token. Requires signature scope.",
        },
        {
          key: "accountId",
          label: "Account ID",
          type: "text",
          placeholder: "abc123-...",
          help: "DocuSign Admin → My Apps & Keys → API Account ID (UUID format).",
        },
        {
          key: "baseUrl",
          label: "Base URL",
          type: "text",
          placeholder: "na.docusign.net",
          help: "Your DocuSign server: na.docusign.net (US), eu.docusign.net (EU), na2.docusign.net etc.",
        },
      ],
      tools: [
        {
          name: "list_envelopes",
          description: "List recent envelopes (requires from_date).",
          parameters: {
            type: "object",
            properties: {
              fromDate: {
                type: "string",
                description: "ISO date e.g. 2024-01-01",
              },
              status: {
                type: "string",
                enum: ["sent", "delivered", "completed", "declined", "voided", "created"],
                description: "Filter by status",
              },
              count: { type: "number", default: 20 },
            },
            required: [],
          },
        },
        {
          name: "get_envelope",
          description: "Get envelope details and current status.",
          parameters: {
            type: "object",
            properties: { envelopeId: { type: "string" } },
            required: ["envelopeId"],
          },
        },
        {
          name: "list_recipients",
          description: "List all recipients of an envelope.",
          parameters: {
            type: "object",
            properties: { envelopeId: { type: "string" } },
            required: ["envelopeId"],
          },
        },
        {
          name: "send_envelope",
          description: "Send a document for signature (base64 encoded).",
          parameters: {
            type: "object",
            properties: {
              subject: { type: "string" },
              message: { type: "string" },
              signerEmail: { type: "string" },
              signerName: { type: "string" },
              documentBase64: {
                type: "string",
                description: "Base64 encoded document content",
              },
              documentName: { type: "string", default: "Document.pdf" },
            },
            required: ["subject", "signerEmail", "signerName", "documentBase64"],
          },
        },
        {
          name: "void_envelope",
          description: "Void (cancel) an envelope.",
          parameters: {
            type: "object",
            properties: {
              envelopeId: { type: "string" },
              reason: { type: "string", default: "Voided by sender" },
            },
            required: ["envelopeId"],
          },
        },
        {
          name: "resend_envelope",
          description: "Resend signing notifications to recipients.",
          parameters: {
            type: "object",
            properties: { envelopeId: { type: "string" } },
            required: ["envelopeId"],
          },
        },
        {
          name: "create_from_template",
          description: "Create and send an envelope from a saved template.",
          parameters: {
            type: "object",
            properties: {
              templateId: { type: "string" },
              subject: { type: "string" },
              signerEmail: { type: "string" },
              signerName: { type: "string" },
              templateRoleName: {
                type: "string",
                description: "Template role to assign signer to",
              },
            },
            required: ["templateId", "subject", "signerEmail", "signerName"],
          },
        },
        {
          name: "list_templates",
          description: "List available DocuSign templates.",
          parameters: {
            type: "object",
            properties: { count: { type: "number", default: 20 } },
            required: [],
          },
        },
      ],
    });
  }

  _base() {
    return (this.credentials?.baseUrl || "na.docusign.net").replace(/^https?:\/\//, "").replace(/\/$/, "");
  }
  _acct() {
    return this.credentials?.accountId || "";
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: this._base(),
        port: 443,
        path: `/restapi/v2.1/accounts/${this._acct()}${path}`,
        method,
        headers: {
          Authorization: `Bearer ${this.credentials?.accessToken || ""}`,
          Accept: "application/json",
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
            if (res.statusCode === 401) return reject(new Error("Invalid DocuSign access token."));
            if (res.statusCode >= 400)
              return reject(new Error(json.message || json.errorCode || `DocuSign error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid DocuSign API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(20000, () => {
        req.destroy();
        reject(new Error("DocuSign API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.accessToken) return { success: false, message: "Access Token is required." };
      if (!this.credentials?.accountId) return { success: false, message: "Account ID is required." };
      const d = await this._request("GET", "");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `DocuSign connected: account ${d.accountName || this._acct()} (${d.currentPlanName || "plan unknown"})`,
      };
    } catch (e) {
      return { success: false, message: `DocuSign: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "DocuSign is not connected." };
    try {
      switch (toolName) {
        case "list_envelopes": {
          const from = args.fromDate || new Date(Date.now() - 30 * 86400000).toISOString().split("T")[0];
          let q = `/envelopes?from_date=${from}&count=${args.count || 20}`;
          if (args.status) q += `&status=${args.status}`;
          const d = await this._request("GET", q);
          return {
            success: true,
            total: d.totalSetSize,
            envelopes: (d.envelopes || []).map((e) => ({
              id: e.envelopeId,
              subject: e.emailSubject,
              status: e.status,
              sent: e.sentDateTime,
              completed: e.completedDateTime,
              senderName: e.sender?.userName,
            })),
          };
        }
        case "get_envelope": {
          const d = await this._request("GET", `/envelopes/${args.envelopeId}`);
          return {
            success: true,
            envelope: {
              id: d.envelopeId,
              subject: d.emailSubject,
              status: d.status,
              sent: d.sentDateTime,
              completed: d.completedDateTime,
              expired: d.expireDateTime,
              recipientCount: d.recipientsUri ? "see list_recipients" : 0,
            },
          };
        }
        case "list_recipients": {
          const d = await this._request("GET", `/envelopes/${args.envelopeId}/recipients`);
          const all = [...(d.signers || []), ...(d.carbonCopies || []), ...(d.certifiedDeliveries || [])];
          return {
            success: true,
            envelopeId: args.envelopeId,
            recipients: all.map((r) => ({
              name: r.name,
              email: r.email,
              role: r.roleName,
              status: r.status,
              signedAt: r.signedDateTime,
            })),
          };
        }
        case "send_envelope": {
          const body = {
            emailSubject: args.subject,
            emailBlurb: args.message || "",
            status: "sent",
            documents: [
              {
                documentBase64: args.documentBase64,
                name: args.documentName || "Document.pdf",
                fileExtension: "pdf",
                documentId: "1",
              },
            ],
            recipients: {
              signers: [
                {
                  email: args.signerEmail,
                  name: args.signerName,
                  recipientId: "1",
                  routingOrder: "1",
                  tabs: {
                    signHereTabs: [
                      {
                        documentId: "1",
                        pageNumber: "1",
                        xPosition: "100",
                        yPosition: "100",
                      },
                    ],
                  },
                },
              ],
            },
          };
          const d = await this._request("POST", "/envelopes", body);
          return {
            success: true,
            envelopeId: d.envelopeId,
            status: d.status,
            uri: d.uri,
          };
        }
        case "void_envelope": {
          const d = await this._request("PUT", `/envelopes/${args.envelopeId}`, {
            status: "voided",
            voidedReason: args.reason || "Voided by sender",
          });
          return {
            success: true,
            envelopeId: args.envelopeId,
            status: d.status || "voided",
          };
        }
        case "resend_envelope": {
          await this._request("PUT", `/envelopes/${args.envelopeId}?resend_envelope=true`, {});
          return {
            success: true,
            message: `Resend triggered for envelope ${args.envelopeId}.`,
          };
        }
        case "create_from_template": {
          const body = {
            emailSubject: args.subject,
            status: "sent",
            templateId: args.templateId,
            templateRoles: [
              {
                email: args.signerEmail,
                name: args.signerName,
                roleName: args.templateRoleName || "Signer",
              },
            ],
          };
          const d = await this._request("POST", "/envelopes", body);
          return { success: true, envelopeId: d.envelopeId, status: d.status };
        }
        case "list_templates": {
          const d = await this._request("GET", `/templates?count=${args.count || 20}`);
          return {
            success: true,
            templates: (d.envelopeTemplates || []).map((t) => ({
              id: t.templateId,
              name: t.name,
              description: t.description,
              created: t.created,
              shared: t.shared,
            })),
          };
        }
        default:
          return { error: `Unknown DocuSign tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `DocuSign error: ${e.message}` };
    }
  }
}

module.exports = DocuSignConnector;
