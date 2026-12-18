// ============================================
// YOYAI Replicate Connector
// Run AI models (Stable Diffusion, LLaMA, etc.)
// Auth: API Token
// API: https://replicate.com/docs/reference/http
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");
const fs = require("fs");
const path = require("path");
const os = require("os");

class ReplicateConnector extends BaseConnector {
  constructor() {
    super("replicate", {
      name: "Replicate",
      category: "ai",
      authType: "apikey",
      description: "Run Stable Diffusion, LLaMA, Whisper and 50,000+ open-source AI models via Replicate API.",
      requiredFields: [
        {
          key: "apiToken",
          label: "API Token",
          type: "password",
          placeholder: "r8_xxx...",
          help: "replicate.com → Account Settings → API Tokens → Create token",
        },
      ],
      tools: [
        {
          name: "run_model",
          description: "Run any Replicate model synchronously (waits for output).",
          parameters: {
            type: "object",
            properties: {
              model: {
                type: "string",
                description: "owner/model or owner/model:version e.g. stability-ai/sdxl:latest",
              },
              input: {
                type: "object",
                description: "Model-specific input parameters",
              },
            },
            required: ["model", "input"],
          },
        },
        {
          name: "create_prediction",
          description: "Start a prediction asynchronously (returns prediction ID).",
          parameters: {
            type: "object",
            properties: {
              model: { type: "string" },
              input: { type: "object" },
            },
            required: ["model", "input"],
          },
        },
        {
          name: "get_prediction",
          description: "Get the status and output of a prediction.",
          parameters: {
            type: "object",
            properties: { predictionId: { type: "string" } },
            required: ["predictionId"],
          },
        },
        {
          name: "cancel_prediction",
          description: "Cancel a running prediction.",
          parameters: {
            type: "object",
            properties: { predictionId: { type: "string" } },
            required: ["predictionId"],
          },
        },
        {
          name: "list_predictions",
          description: "List recent predictions.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 10 } },
            required: [],
          },
        },
        {
          name: "search_models",
          description: "Search for models on Replicate.",
          parameters: {
            type: "object",
            properties: { query: { type: "string" } },
            required: ["query"],
          },
        },
        {
          name: "get_model",
          description: "Get model details and latest version.",
          parameters: {
            type: "object",
            properties: { owner: { type: "string" }, name: { type: "string" } },
            required: ["owner", "name"],
          },
        },
        {
          name: "generate_image",
          description: "Quick shortcut to generate an image with Stable Diffusion XL.",
          parameters: {
            type: "object",
            properties: {
              prompt: { type: "string" },
              negativePrompt: { type: "string" },
              width: { type: "number", default: 1024 },
              height: { type: "number", default: 1024 },
              numOutputs: { type: "number", default: 1 },
            },
            required: ["prompt"],
          },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "api.replicate.com",
        port: 443,
        path: `/v1${path}`,
        method,
        headers: {
          Authorization: `Token ${this.credentials?.apiToken || ""}`,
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
            if (res.statusCode === 401) return reject(new Error("Invalid Replicate API token."));
            if (res.statusCode >= 400)
              return reject(new Error(json.detail || json.title || `Replicate error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Replicate API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(120000, () => {
        req.destroy();
        reject(new Error("Replicate API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async _poll(predictionId, maxWaitMs = 90000) {
    const start = Date.now();
    while (Date.now() - start < maxWaitMs) {
      const d = await this._request("GET", `/predictions/${predictionId}`);
      if (d.status === "succeeded") return d;
      if (d.status === "failed" || d.status === "canceled") throw new Error(`Prediction ${d.status}: ${d.error || ""}`);
      await new Promise((r) => setTimeout(r, 2000));
    }
    throw new Error("Replicate prediction timed out.");
  }

  _parseModel(model) {
    // "owner/name" or "owner/name:version"
    const [ownerName, version] = model.split(":");
    const [owner, name] = ownerName.split("/");
    return { owner, name, version };
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.apiToken) return { success: false, message: "API Token is required." };
      const d = await this._request("GET", "/account");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Replicate connected: ${d.username || d.name} (${d.type})`,
      };
    } catch (e) {
      return { success: false, message: `Replicate: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Replicate is not connected." };
    try {
      switch (toolName) {
        case "run_model": {
          const { owner, name, version } = this._parseModel(args.model);
          let body;
          if (version) {
            body = { version, input: args.input };
          } else {
            // Use model's latest version
            const m = await this._request("GET", `/models/${owner}/${name}`);
            body = { version: m.latest_version?.id, input: args.input };
          }
          const pred = await this._request("POST", "/predictions", body);
          const done = await this._poll(pred.id);
          return {
            success: true,
            predictionId: done.id,
            output: done.output,
            metrics: done.metrics,
          };
        }
        case "create_prediction": {
          const { owner, name, version } = this._parseModel(args.model);
          let body;
          if (version) {
            body = { version, input: args.input };
          } else {
            const m = await this._request("GET", `/models/${owner}/${name}`);
            body = { version: m.latest_version?.id, input: args.input };
          }
          const pred = await this._request("POST", "/predictions", body);
          return {
            success: true,
            predictionId: pred.id,
            status: pred.status,
            message: `Prediction started. Poll with get_prediction("${pred.id}")`,
          };
        }
        case "get_prediction": {
          const d = await this._request("GET", `/predictions/${args.predictionId}`);
          return {
            success: true,
            id: d.id,
            status: d.status,
            output: d.output,
            error: d.error,
            created_at: d.created_at,
            completed_at: d.completed_at,
          };
        }
        case "cancel_prediction": {
          await this._request("POST", `/predictions/${args.predictionId}/cancel`);
          return {
            success: true,
            message: `Prediction ${args.predictionId} cancelled.`,
          };
        }
        case "list_predictions": {
          const d = await this._request("GET", "/predictions");
          return {
            success: true,
            predictions: (d.results || []).slice(0, args.limit || 10).map((p) => ({
              id: p.id,
              status: p.status,
              model: p.model,
              createdAt: p.created_at,
            })),
          };
        }
        case "search_models": {
          const d = await this._request("GET", `/models?query=${encodeURIComponent(args.query)}`);
          return {
            success: true,
            models: (d.results || []).slice(0, 10).map((m) => ({
              owner: m.owner,
              name: m.name,
              description: m.description?.slice(0, 150),
              runs: m.run_count,
              url: m.url,
            })),
          };
        }
        case "get_model": {
          const d = await this._request("GET", `/models/${args.owner}/${args.name}`);
          return {
            success: true,
            model: {
              owner: d.owner,
              name: d.name,
              description: d.description?.slice(0, 300),
              latestVersion: d.latest_version?.id,
              runs: d.run_count,
              url: d.url,
            },
          };
        }
        case "generate_image": {
          const pred = await this._request("POST", "/predictions", {
            version: "da77bc59ee60423279fd632efb4795ab731d9e3ca9705ef3341091fb989b7eaf", // SDXL
            input: {
              prompt: args.prompt,
              negative_prompt: args.negativePrompt || "",
              width: args.width || 1024,
              height: args.height || 1024,
              num_outputs: args.numOutputs || 1,
              refine: "expert_ensemble_refiner",
              apply_watermark: false,
            },
          });
          const done = await this._poll(pred.id);
          return {
            success: true,
            images: done.output,
            predictionId: done.id,
            prompt: args.prompt,
          };
        }
        default:
          return { error: `Unknown Replicate tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Replicate error: ${e.message}` };
    }
  }
}

module.exports = ReplicateConnector;
