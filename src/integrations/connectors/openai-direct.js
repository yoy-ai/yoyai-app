// ============================================
// YOYAI OpenAI Direct Connector
// GPT-4o, DALL-E 3, Whisper, Assistants API
// Auth: API Key
// API: https://platform.openai.com/docs/api-reference
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");
const path = require("path");
const os = require("os");
const boundary = require("../../runtime/util/boundary-fs");

class OpenAIDirectConnector extends BaseConnector {
  constructor() {
    super("openai-direct", {
      name: "OpenAI",
      category: "ai",
      authType: "apikey",
      description: "Access GPT-4o, DALL-E 3, Whisper STT, embeddings and the Assistants API directly.",
      requiredFields: [
        {
          key: "apiKey",
          label: "API Key",
          type: "password",
          placeholder: "sk-proj-xxx...",
          help: "platform.openai.com → API Keys → Create new secret key",
        },
        {
          key: "organizationId",
          label: "Organization ID (optional)",
          type: "text",
          placeholder: "org-xxx",
          help: "Only required if you belong to multiple organizations. platform.openai.com → Settings → Organization ID",
        },
      ],
      tools: [
        {
          name: "chat",
          description: "Send a chat completion request to GPT-4o or any OpenAI model.",
          parameters: {
            type: "object",
            properties: {
              messages: {
                type: "array",
                items: { type: "object" },
                description: "Array of {role, content} message objects",
              },
              model: {
                type: "string",
                default: "gpt-4o",
                description: "Model ID e.g. gpt-4o, gpt-4o-mini, gpt-4-turbo",
              },
              temperature: { type: "number", default: 0.7 },
              maxTokens: { type: "number", default: 1000 },
              systemPrompt: {
                type: "string",
                description: "Shortcut to prepend a system message",
              },
            },
            required: ["messages"],
          },
        },
        {
          name: "generate_image",
          description: "Generate an image with DALL-E 3.",
          parameters: {
            type: "object",
            properties: {
              prompt: { type: "string" },
              size: {
                type: "string",
                enum: ["1024x1024", "1792x1024", "1024x1792"],
                default: "1024x1024",
              },
              quality: {
                type: "string",
                enum: ["standard", "hd"],
                default: "standard",
              },
              style: {
                type: "string",
                enum: ["vivid", "natural"],
                default: "vivid",
              },
              n: { type: "number", default: 1 },
            },
            required: ["prompt"],
          },
        },
        {
          name: "transcribe",
          description: "Transcribe audio file to text with Whisper.",
          parameters: {
            type: "object",
            properties: {
              filePath: {
                type: "string",
                description: "Path to audio file (.mp3/.mp4/.wav/.m4a etc)",
              },
              language: {
                type: "string",
                description: "ISO language code (optional)",
              },
              responseFormat: {
                type: "string",
                enum: ["json", "text", "srt", "vtt"],
                default: "text",
              },
            },
            required: ["filePath"],
          },
        },
        {
          name: "create_embedding",
          description: "Create text embeddings (text-embedding-3-large).",
          parameters: {
            type: "object",
            properties: {
              text: { type: "string" },
              model: { type: "string", default: "text-embedding-3-small" },
            },
            required: ["text"],
          },
        },
        {
          name: "list_models",
          description: "List all available OpenAI models.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "get_usage",
          description: "Get API usage and cost for a date.",
          parameters: {
            type: "object",
            properties: {
              date: {
                type: "string",
                description: "YYYY-MM-DD (defaults to today)",
              },
            },
            required: [],
          },
        },
        {
          name: "list_assistants",
          description: "List Assistants API assistants.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 20 } },
            required: [],
          },
        },
        {
          name: "create_assistant",
          description: "Create an OpenAI Assistant.",
          parameters: {
            type: "object",
            properties: {
              name: { type: "string" },
              instructions: { type: "string" },
              model: { type: "string", default: "gpt-4o" },
              tools: {
                type: "array",
                items: { type: "object" },
                description: 'Tool definitions e.g. [{type:"code_interpreter"}]',
              },
            },
            required: ["name", "instructions"],
          },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const hdrs = {
        Authorization: `Bearer ${this.credentials?.apiKey || ""}`,
        "Content-Type": "application/json",
        "User-Agent": "YOY-AI/1.0",
        "OpenAI-Beta": "assistants=v2",
      };
      if (this.credentials?.organizationId) hdrs["OpenAI-Organization"] = this.credentials.organizationId;
      const opts = {
        hostname: "api.openai.com",
        port: 443,
        path: `/v1${path}`,
        method,
        headers: hdrs,
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            const json = JSON.parse(data);
            if (res.statusCode === 401) return reject(new Error("Invalid OpenAI API key."));
            if (res.statusCode === 429) return reject(new Error("OpenAI rate limit or quota exceeded."));
            if (res.statusCode >= 400)
              return reject(new Error(json.error?.message || `OpenAI error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid OpenAI API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(60000, () => {
        req.destroy();
        reject(new Error("OpenAI API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.apiKey) return { success: false, message: "API Key is required." };
      const d = await this._request("GET", "/models");
      const models = (d.data || [])
        .filter((m) => m.id.startsWith("gpt-4"))
        .map((m) => m.id)
        .slice(0, 3);
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `OpenAI connected. Available GPT-4 models: ${models.join(", ")}`,
      };
    } catch (e) {
      return { success: false, message: `OpenAI: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "OpenAI is not connected." };
    try {
      switch (toolName) {
        case "chat": {
          const messages = [...(args.messages || [])];
          if (args.systemPrompt && messages[0]?.role !== "system")
            messages.unshift({ role: "system", content: args.systemPrompt });
          const d = await this._request("POST", "/chat/completions", {
            model: args.model || "gpt-4o",
            messages,
            temperature: args.temperature ?? 0.7,
            max_tokens: args.maxTokens || 1000,
          });
          const choice = d.choices?.[0];
          return {
            success: true,
            content: choice?.message?.content,
            role: choice?.message?.role,
            finishReason: choice?.finish_reason,
            usage: d.usage,
          };
        }
        case "generate_image": {
          const d = await this._request("POST", "/images/generations", {
            model: args.model || "gpt-image-2",
            prompt: args.prompt,
            size: args.size || "1024x1024",
            quality: args.quality || "standard",
            style: args.style || "vivid",
            n: args.n || 1,
            response_format: "url",
          });
          return {
            success: true,
            images: (d.data || []).map((img) => ({
              url: img.url,
              revisedPrompt: img.revised_prompt,
            })),
            prompt: args.prompt,
          };
        }
        case "transcribe": {
          if (!boundary.exists(args.filePath)) return { error: `File not found: ${args.filePath}` };
          // Multipart form upload using raw HTTP
          const fileData = boundary.read(args.filePath);
          const fileName = path.basename(args.filePath);
          const boundary = `----YOY${Date.now()}`;
          const parts = [];
          parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\nwhisper-1\r\n`));
          if (args.language)
            parts.push(
              Buffer.from(
                `--${boundary}\r\nContent-Disposition: form-data; name="language"\r\n\r\n${args.language}\r\n`,
              ),
            );
          if (args.responseFormat)
            parts.push(
              Buffer.from(
                `--${boundary}\r\nContent-Disposition: form-data; name="response_format"\r\n\r\n${args.responseFormat}\r\n`,
              ),
            );
          parts.push(
            Buffer.from(
              `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
            ),
          );
          parts.push(fileData);
          parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));
          const payload = Buffer.concat(parts);
          const result = await new Promise((resolve, reject) => {
            const hdrs = {
              Authorization: `Bearer ${this.credentials.apiKey}`,
              "Content-Type": `multipart/form-data; boundary=${boundary}`,
              "Content-Length": payload.length,
              "User-Agent": "YOY-AI/1.0",
            };
            const opts = {
              hostname: "api.openai.com",
              port: 443,
              path: "/v1/audio/transcriptions",
              method: "POST",
              headers: hdrs,
            };
            const req = https.request(opts, (res) => {
              let data = "";
              res.on("data", (c) => (data += c));
              res.on("end", () => {
                try {
                  resolve(JSON.parse(data));
                } catch {
                  resolve({ text: data });
                }
              });
            });
            req.on("error", reject);
            // W53: audio upload with no default timeout — a stalled peer hung the
            // transcription tool forever. 60s covers a large audio upload.
            req.setTimeout(60000, () => {
              req.destroy();
              reject(new Error("OpenAI audio endpoint timeout"));
            });
            req.write(payload);
            req.end();
          });
          return { success: true, text: result.text || result, file: fileName };
        }
        case "create_embedding": {
          const d = await this._request("POST", "/embeddings", {
            model: args.model || "text-embedding-3-small",
            input: args.text,
          });
          return {
            success: true,
            embedding: d.data?.[0]?.embedding,
            dimensions: d.data?.[0]?.embedding?.length,
            model: d.model,
            usage: d.usage,
          };
        }
        case "list_models": {
          const d = await this._request("GET", "/models");
          const models = (d.data || [])
            .sort((a, b) => b.created - a.created)
            .slice(0, 30)
            .map((m) => ({
              id: m.id,
              created: new Date(m.created * 1000).toISOString().slice(0, 10),
            }));
          return { success: true, models };
        }
        case "get_usage": {
          // INTEGR-04 fix: local date — UTC slice shows yesterday's usage before 10am in UTC+10/+11
          const _n = new Date();
          const date =
            args.date ||
            `${_n.getFullYear()}-${String(_n.getMonth() + 1).padStart(2, "0")}-${String(_n.getDate()).padStart(2, "0")}`;
          const d = await this._request("GET", `/usage?date=${date}`);
          return {
            success: true,
            date,
            totalTokens: d.total_tokens,
            contextTokens: d.total_context_tokens,
            generatedTokens: d.total_generated_tokens,
            requests: d.total_requests,
          };
        }
        case "list_assistants": {
          const d = await this._request("GET", `/assistants?limit=${args.limit || 20}&order=desc`);
          return {
            success: true,
            assistants: (d.data || []).map((a) => ({
              id: a.id,
              name: a.name,
              instructions: a.instructions?.slice(0, 200),
              model: a.model,
              tools: a.tools?.map((t) => t.type),
              createdAt: new Date(a.created_at * 1000).toISOString(),
            })),
          };
        }
        case "create_assistant": {
          const body = {
            name: args.name,
            instructions: args.instructions,
            model: args.model || "gpt-4o",
          };
          if (args.tools?.length) body.tools = args.tools;
          const d = await this._request("POST", "/assistants", body);
          return {
            success: true,
            assistant: { id: d.id, name: d.name, model: d.model },
            message: `Assistant "${d.name}" created (ID: ${d.id})`,
          };
        }
        default:
          return { error: `Unknown OpenAI tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `OpenAI error: ${e.message}` };
    }
  }
}

module.exports = OpenAIDirectConnector;
