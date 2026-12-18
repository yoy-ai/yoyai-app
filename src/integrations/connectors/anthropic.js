// ============================================
// YOYAI Anthropic (Claude) Direct Connector
// Claude 3/4 models — 200K context window
// Auth: API Key
// API: https://docs.anthropic.com/en/api
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class AnthropicConnector extends BaseConnector {
  constructor() {
    super("anthropic", {
      name: "Anthropic (Claude)",
      category: "ai",
      authType: "apikey",
      description: "Use Claude models directly — 200K context window, vision, document analysis and more.",
      requiredFields: [
        {
          key: "apiKey",
          label: "API Key",
          type: "password",
          placeholder: "sk-ant-xxx...",
          help: "console.anthropic.com → API Keys → Create Key.",
        },
      ],
      tools: [
        {
          name: "chat",
          description: "Send a message to Claude and get a response.",
          parameters: {
            type: "object",
            properties: {
              message: { type: "string" },
              model: {
                type: "string",
                default: "claude-sonnet-4-5",
                description: "e.g. claude-sonnet-4-5, claude-3-haiku-20240307, claude-opus-4-5",
              },
              systemPrompt: { type: "string" },
              maxTokens: { type: "number", default: 1024 },
              temperature: { type: "number", default: 1.0 },
            },
            required: ["message"],
          },
        },
        {
          name: "analyze_document",
          description: "Send a long document or text to Claude for analysis (up to 200K tokens).",
          parameters: {
            type: "object",
            properties: {
              content: { type: "string", description: "The document text" },
              instructions: {
                type: "string",
                description: "What to do with the document",
              },
              model: { type: "string", default: "claude-sonnet-4-5" },
            },
            required: ["content", "instructions"],
          },
        },
        {
          name: "analyze_image",
          description: "Describe or analyze an image from a URL.",
          parameters: {
            type: "object",
            properties: {
              imageUrl: { type: "string" },
              question: {
                type: "string",
                default: "Describe this image in detail.",
              },
              model: { type: "string", default: "claude-sonnet-4-5" },
            },
            required: ["imageUrl"],
          },
        },
        {
          name: "list_models",
          description: "List available Claude models.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "count_tokens",
          description: "Count how many tokens a message would consume.",
          parameters: {
            type: "object",
            properties: {
              message: { type: "string" },
              model: { type: "string", default: "claude-sonnet-4-5" },
            },
            required: ["message"],
          },
        },
        {
          name: "summarize",
          description: "Summarize a long piece of text using Claude.",
          parameters: {
            type: "object",
            properties: {
              text: { type: "string" },
              style: {
                type: "string",
                enum: ["bullet", "paragraph", "tldr"],
                default: "bullet",
              },
              model: { type: "string", default: "claude-3-haiku-20240307" },
            },
            required: ["text"],
          },
        },
        {
          name: "extract_structured",
          description: "Extract structured data (JSON) from unstructured text.",
          parameters: {
            type: "object",
            properties: {
              text: { type: "string" },
              schema: {
                type: "string",
                description: 'Describe the fields to extract e.g. "name, email, phone"',
              },
              model: { type: "string", default: "claude-sonnet-4-5" },
            },
            required: ["text", "schema"],
          },
        },
        {
          name: "batch_prompts",
          description: "Send up to 5 prompts in one call and get all responses.",
          parameters: {
            type: "object",
            properties: {
              prompts: {
                type: "array",
                items: { type: "string" },
                description: "Array of prompt strings",
              },
              model: { type: "string", default: "claude-3-haiku-20240307" },
            },
            required: ["prompts"],
          },
        },
      ],
    });
  }

  _request(body) {
    return new Promise((resolve, reject) => {
      const post = JSON.stringify(body);
      const opts = {
        hostname: "api.anthropic.com",
        port: 443,
        path: "/v1/messages",
        method: "POST",
        headers: {
          "x-api-key": this.credentials?.apiKey || "",
          "anthropic-version": "2023-06-01",
          "content-type": "application/json",
          "user-agent": "YOY-AI/1.0",
        },
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            const json = JSON.parse(data);
            if (res.statusCode === 401) return reject(new Error("Invalid Anthropic API key."));
            if (res.statusCode === 429) return reject(new Error("Anthropic rate limit hit. Please wait and retry."));
            if (res.statusCode >= 400)
              return reject(new Error(json.error?.message || `Anthropic error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Anthropic API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(60000, () => {
        req.destroy();
        reject(new Error("Anthropic API timeout (60s)"));
      });
      req.write(post);
      req.end();
    });
  }

  async _chat(model, systemPrompt, userContent, maxTokens = 1024, temperature = 1.0) {
    const body = {
      model: model || "claude-sonnet-4-5",
      max_tokens: maxTokens,
      messages: [{ role: "user", content: userContent }],
    };
    if (systemPrompt) body.system = systemPrompt;
    const d = await this._request(body);
    return d.content?.[0]?.text || "";
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.apiKey) return { success: false, message: "API Key is required." };
      const text = await this._chat("claude-3-haiku-20240307", null, "Reply with only: OK", 10);
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Anthropic connected. Claude replied: "${text.trim()}"`,
      };
    } catch (e) {
      return { success: false, message: `Anthropic: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Anthropic is not connected." };
    try {
      switch (toolName) {
        case "chat": {
          const text = await this._chat(
            args.model,
            args.systemPrompt,
            args.message,
            args.maxTokens || 1024,
            args.temperature,
          );
          return {
            success: true,
            model: args.model || "claude-sonnet-4-5",
            response: text,
          };
        }
        case "analyze_document": {
          const sys = "You are a precise document analyst. Follow user instructions exactly.";
          const msg = `${args.instructions}\n\n---DOCUMENT---\n${args.content}`;
          const text = await this._chat(args.model || "claude-sonnet-4-5", sys, msg, 4096);
          return {
            success: true,
            model: args.model || "claude-sonnet-4-5",
            analysis: text,
          };
        }
        case "analyze_image": {
          const body = {
            model: args.model || "claude-sonnet-4-5",
            max_tokens: 1024,
            messages: [
              {
                role: "user",
                content: [
                  {
                    type: "image",
                    source: { type: "url", url: args.imageUrl },
                  },
                  {
                    type: "text",
                    text: args.question || "Describe this image in detail.",
                  },
                ],
              },
            ],
          };
          const d = await this._request(body);
          return {
            success: true,
            imageUrl: args.imageUrl,
            description: d.content?.[0]?.text,
          };
        }
        case "list_models": {
          const models = [
            {
              id: "claude-opus-4-5",
              description: "Most capable — complex reasoning, long docs",
              contextWindow: 200000,
              outputTokens: 32000,
            },
            {
              id: "claude-sonnet-4-5",
              description: "Balanced — speed + capability, best for most",
              contextWindow: 200000,
              outputTokens: 16000,
            },
            {
              id: "claude-3-5-haiku-20241022",
              description: "Fast + cheap — summaries, classification",
              contextWindow: 200000,
              outputTokens: 8192,
            },
            {
              id: "claude-3-haiku-20240307",
              description: "Ultra-fast + ultra-cheap",
              contextWindow: 200000,
              outputTokens: 4096,
            },
          ];
          return { success: true, models };
        }
        case "count_tokens": {
          // Rough token count (≈4 chars per token for English)
          const estimated = Math.ceil(args.message.length / 4);
          return {
            success: true,
            model: args.model,
            estimatedTokens: estimated,
            note: "Estimation only (~4 chars/token). Actual count varies.",
          };
        }
        case "summarize": {
          const styleInstructions = {
            bullet: "Summarize the following text as concise bullet points. Be brief but comprehensive.",
            paragraph: "Write a concise 2-3 paragraph summary of the following text.",
            tldr: "Write a one-sentence TL;DR of the following text.",
          };
          const sys = styleInstructions[args.style || "bullet"];
          const text = await this._chat(args.model || "claude-3-haiku-20240307", sys, args.text, 1024);
          return {
            success: true,
            style: args.style || "bullet",
            summary: text,
          };
        }
        case "extract_structured": {
          const sys = `Extract the following fields from the provided text and return ONLY valid JSON: ${args.schema}. If a field is not found, use null.`;
          const text = await this._chat(args.model || "claude-sonnet-4-5", sys, args.text, 2048);
          try {
            const jsonMatch = text.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
            const parsed = jsonMatch ? JSON.parse(jsonMatch[0]) : null;
            return { success: true, extracted: parsed, raw: text };
          } catch {
            return {
              success: true,
              extracted: null,
              raw: text,
              note: "Could not parse JSON — raw text provided.",
            };
          }
        }
        case "batch_prompts": {
          if (!Array.isArray(args.prompts) || args.prompts.length === 0)
            return { error: "prompts must be a non-empty array." };
          if (args.prompts.length > 5) return { error: "Maximum 5 prompts per batch call." };
          const results = [];
          for (const prompt of args.prompts) {
            try {
              const text = await this._chat(args.model || "claude-3-haiku-20240307", null, prompt, 512);
              results.push({ prompt: prompt.slice(0, 80), response: text });
            } catch (e) {
              results.push({ prompt: prompt.slice(0, 80), error: e.message });
            }
          }
          return { success: true, count: results.length, results };
        }
        default:
          return { error: `Unknown Anthropic tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Anthropic error: ${e.message}` };
    }
  }
}

module.exports = AnthropicConnector;
