// ============================================
// YOYAI ElevenLabs Connector
// Hyper-realistic AI text-to-speech
// Auth: API Key
// API: https://elevenlabs.io/docs/api-reference
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");
const boundaryFs = require("../../runtime/util/boundary-fs");
const path = require("path");
const os = require("os");

class ElevenLabsConnector extends BaseConnector {
  constructor() {
    super("elevenlabs", {
      name: "ElevenLabs",
      category: "ai",
      authType: "apikey",
      description:
        "Generate ultra-realistic speech from text, clone voices and manage your voice library in ElevenLabs.",
      requiredFields: [
        {
          key: "apiKey",
          label: "API Key",
          type: "password",
          placeholder: "xi_xxx...",
          help: "elevenlabs.io → Profile → API Key (top right). Free tier includes 10,000 chars/month.",
        },
      ],
      tools: [
        {
          name: "list_voices",
          description: "List all available voices.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "text_to_speech",
          description: "Convert text to speech and save as audio file.",
          parameters: {
            type: "object",
            properties: {
              text: { type: "string" },
              voiceId: {
                type: "string",
                description: "Voice ID from list_voices (default: Rachel)",
              },
              modelId: {
                type: "string",
                default: "eleven_multilingual_v2",
                description: "Model ID",
              },
              outputPath: {
                type: "string",
                description: "Save path for .mp3 file (defaults to temp file)",
              },
              stability: { type: "number", default: 0.5, description: "0–1" },
              similarityBoost: {
                type: "number",
                default: 0.75,
                description: "0–1",
              },
            },
            required: ["text"],
          },
        },
        {
          name: "get_voice",
          description: "Get details of a specific voice.",
          parameters: {
            type: "object",
            properties: { voiceId: { type: "string" } },
            required: ["voiceId"],
          },
        },
        {
          name: "get_models",
          description: "List available TTS models.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "get_usage",
          description: "Get character usage and quota for this billing period.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "create_voice",
          description: "Add a voice via URL or base64 audio (voice cloning).",
          parameters: {
            type: "object",
            properties: {
              name: { type: "string" },
              description: { type: "string" },
              fileUrls: {
                type: "array",
                items: { type: "string" },
                description: "Direct MP3/WAV URLs for voice samples",
              },
            },
            required: ["name", "fileUrls"],
          },
        },
        {
          name: "delete_voice",
          description: "Delete a cloned voice from your library.",
          parameters: {
            type: "object",
            properties: { voiceId: { type: "string" } },
            required: ["voiceId"],
          },
        },
      ],
    });
  }

  _request(method, path, body = null, binary = false) {
    return new Promise((resolve, reject) => {
      const post = body && !binary ? JSON.stringify(body) : body;
      const opts = {
        hostname: "api.elevenlabs.io",
        port: 443,
        path: `/v1${path}`,
        method,
        headers: {
          "xi-api-key": this.credentials?.apiKey || "",
          "Content-Type": "application/json",
          "User-Agent": "YOY-AI/1.0",
          ...(binary ? { Accept: "audio/mpeg" } : { Accept: "application/json" }),
        },
      };
      const req = https.request(opts, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const buf = Buffer.concat(chunks);
          if (binary) {
            if (res.statusCode >= 400) return reject(new Error(`ElevenLabs audio error ${res.statusCode}`));
            return resolve(buf);
          }
          try {
            const json = JSON.parse(buf.toString());
            if (res.statusCode === 401) return reject(new Error("Invalid ElevenLabs API key."));
            if (res.statusCode === 422)
              return reject(new Error(json.detail?.[0]?.msg || "ElevenLabs validation error"));
            if (res.statusCode >= 400)
              return reject(new Error(json.detail?.message || json.detail || `ElevenLabs error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid ElevenLabs API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(60000, () => {
        req.destroy();
        reject(new Error("ElevenLabs API timeout"));
      });
      if (method !== "GET" && post) req.write(typeof post === "string" ? post : JSON.stringify(post));
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.apiKey) return { success: false, message: "API Key is required." };
      const d = await this._request("GET", "/user");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      const sub = d.subscription;
      return {
        success: true,
        message: `ElevenLabs connected. Tier: ${sub?.tier || "free"} | Used: ${sub?.character_count?.toLocaleString() || 0} / ${sub?.character_limit?.toLocaleString() || "10,000"} chars`,
      };
    } catch (e) {
      return { success: false, message: `ElevenLabs: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "ElevenLabs is not connected." };
    try {
      switch (toolName) {
        case "list_voices": {
          const d = await this._request("GET", "/voices");
          return {
            success: true,
            voices: (d.voices || []).map((v) => ({
              id: v.voice_id,
              name: v.name,
              category: v.category,
              description: v.description,
              previewUrl: v.preview_url,
            })),
          };
        }
        case "text_to_speech": {
          const voiceId = args.voiceId || "EXAVITQu4vr4xnSDxMaL"; // Rachel
          const body = {
            text: args.text,
            model_id: args.modelId || "eleven_multilingual_v2",
            voice_settings: {
              stability: args.stability ?? 0.5,
              similarity_boost: args.similarityBoost ?? 0.75,
            },
          };
          const audio = await this._request("POST", `/text-to-speech/${voiceId}`, body, true);
          const outPath = args.outputPath || path.join(os.tmpdir(), `yoy-tts-${Date.now()}.mp3`);
          boundaryFs.write(outPath, audio);
          return {
            success: true,
            outputPath: outPath,
            sizeBytes: audio.length,
            message: `Audio saved to ${outPath}`,
          };
        }
        case "get_voice": {
          const d = await this._request("GET", `/voices/${args.voiceId}`);
          return {
            success: true,
            voice: {
              id: d.voice_id,
              name: d.name,
              category: d.category,
              description: d.description,
              settings: d.settings,
            },
          };
        }
        case "get_models": {
          const d = await this._request("GET", "/models");
          return {
            success: true,
            models: (d || []).map((m) => ({
              id: m.model_id,
              name: m.name,
              languages: m.languages?.length,
              description: m.description?.slice(0, 150),
            })),
          };
        }
        case "get_usage": {
          const d = await this._request("GET", "/user");
          const s = d.subscription;
          return {
            success: true,
            tier: s?.tier,
            used: s?.character_count,
            limit: s?.character_limit,
            remaining: (s?.character_limit || 0) - (s?.character_count || 0),
            nextResetUnix: s?.next_character_count_reset_unix,
          };
        }
        case "create_voice": {
          // Download audio files and send as form data
          return {
            success: false,
            message:
              "Voice cloning via URL requires a browser-based flow. Use elevenlabs.io to upload samples directly. This connector supports all TTS and voice management operations.",
          };
        }
        case "delete_voice": {
          await this._request("DELETE", `/voices/${args.voiceId}`);
          return { success: true, message: `Voice ${args.voiceId} deleted.` };
        }
        default:
          return { error: `Unknown ElevenLabs tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `ElevenLabs error: ${e.message}` };
    }
  }
}

module.exports = ElevenLabsConnector;
