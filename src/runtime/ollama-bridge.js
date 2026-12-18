/**
 * OllamaBridge — Local AI runtime integration
 *
 * Bridges YOY to a local Ollama instance.
 * Ollama is MIT licensed and free.
 * Models (Phi-3 Mini, Llama 3, Mistral) are free to download.
 */

const http = require("http");
const https = require("https");
const logger = require("./logger.js");

// Wave 9 — Qwen2.5 is the default model for YOY (global product, 29+ languages)
// 3B for 8GB RAM / 7B auto-upgrade for 16GB+ RAM
const QWEN_3B = "qwen2.5:3b"; // ~2GB, 8GB RAM, 29+ languages — global default
const QWEN_7B = "qwen2.5:7b"; // ~4.7GB, 16GB RAM, best quality
const RAM_THRESHOLD_7B = 16; // GB — auto-upgrade threshold

class OllamaBridge {
  constructor(config = {}) {
    this.host = config.host || "http://127.0.0.1:11434"; // Force IPv4 — Electron resolves localhost as ::1
    this.defaultModel = config.defaultModel || QWEN_3B;
    this.timeout = config.timeout || 120000; // 2 minutes default
  }

  /**
   * Checks if Ollama is running locally
   * @returns {Promise<{available: boolean, version: string|null}>}
   */
  async isAvailable() {
    try {
      const response = await this.makeRequest("/api/version", "GET");
      return {
        available: true,
        version: response.version || null,
      };
    } catch (error) {
      return {
        available: false,
        version: null,
      };
    }
  }

  /**
   * Returns list of locally installed models
   * @returns {Promise<Array<{name: string, size: number, modified: string}>>}
   */
  async listModels() {
    try {
      const response = await this.makeRequest("/api/tags", "GET");
      return response.models || [];
    } catch (error) {
      console.error("[OllamaBridge] Error listing models:", error.message);
      return [];
    }
  }

  /**
   * Sends chat request to Ollama
   * @param {Array} messages - Chat messages [{role: 'user'|'assistant'|'system', content: string}]
   * @param {string} model - Model name (optional, uses default)
   * @param {object} options - Additional options (temperature, top_p, etc.)
   * @returns {Promise<{content: string, model: string, done: boolean}>}
   */
  async chat(messages, model, options = {}) {
    const modelName = model || this.defaultModel;

    const payload = {
      model: modelName,
      messages: messages,
      stream: false,
      // Thinking mode — Qwen3 native chain-of-thought (Charles, 29 Mar 2026)
      // Set think:true to get reasoning steps in response.message.thinking
      think: options.think ?? false,
      options: {
        temperature: options.temperature ?? 0.7,
        top_p: options.top_p ?? 0.9,
        top_k: options.top_k ?? 40,
        num_predict: options.max_tokens ?? 2048,
        stop: options.stop || [],
      },
    };

    try {
      const response = await this.makeRequest("/api/chat", "POST", payload);
      const thinking = response.message?.thinking || null;
      const content = response.message?.content || "";

      return {
        // If thinking content exists, prefix with special tag for renderer
        content: thinking ? `<yoy-think>${thinking}</yoy-think>\n${content}` : content,
        thinking,
        model: response.model || modelName,
        done: response.done ?? true,
        totalDuration: response.total_duration,
        loadDuration: response.load_duration,
        promptEvalCount: response.prompt_eval_count,
        evalCount: response.eval_count,
      };
    } catch (error) {
      throw new Error(`Ollama chat error: ${error.message}`);
    }
  }

  /**
   * Generates a completion (non-chat) response
   * @param {string} prompt - The prompt
   * @param {string} model - Model name (optional)
   * @param {object} options - Additional options
   * @returns {Promise<{content: string, model: string, done: boolean}>}
   */
  async generate(prompt, model, options = {}) {
    const modelName = model || this.defaultModel;

    const payload = {
      model: modelName,
      prompt: prompt,
      stream: false,
      options: {
        temperature: options.temperature ?? 0.7,
        top_p: options.top_p ?? 0.9,
        top_k: options.top_k ?? 40,
        num_predict: options.max_tokens ?? 2048,
        stop: options.stop || [],
      },
    };

    try {
      const response = await this.makeRequest("/api/generate", "POST", payload);

      return {
        content: response.response || "",
        model: response.model || modelName,
        done: response.done ?? true,
        totalDuration: response.total_duration,
        loadDuration: response.load_duration,
      };
    } catch (error) {
      throw new Error(`Ollama generate error: ${error.message}`);
    }
  }

  /**
   * Downloads a model (e.g., 'phi3:mini', 'llama3:8b', 'mistral')
   * @param {string} modelName - Name of model to pull
   * @param {function} onProgress - Callback({ status, completed, total })
   * @returns {Promise<{success: boolean, error: string|null}>}
   */
  async pullModel(modelName, onProgress) {
    const payload = {
      name: modelName,
    };

    try {
      // For progress tracking, we'd need streaming - simplified here
      const response = await this.makeRequest("/api/pull", "POST", payload, true);

      if (onProgress) {
        onProgress({
          status: "success",
          completed: true,
          total: true,
        });
      }

      return {
        success: true,
        error: null,
      };
    } catch (error) {
      return {
        success: false,
        error: error.message,
      };
    }
  }

  /**
   * Returns best Qwen2.5 model for this hardware.
   * Wave 9 mandate: Qwen2.5 is the ONLY default — 29+ languages for global product.
   * - 16GB+ RAM → Qwen2.5-7B (best quality)
   * - 8GB+ RAM  → Qwen2.5-3B (default, fast + capable)
   * - <8GB RAM  → Qwen2.5-3B with warning
   * @param {object} hardwareProfile - { totalRamGB: number }
   * @returns {{model: string, reason: string, downloadSize: string, tier: string}}
   */
  getRecommendedModel(hardwareProfile) {
    const totalRam = hardwareProfile?.totalRamGB || hardwareProfile?.ramGB || 8;

    if (totalRam >= RAM_THRESHOLD_7B) {
      return {
        model: QWEN_7B,
        tier: "high",
        reason: `Qwen2.5-7B — best quality, 29+ languages. Auto-selected for your ${totalRam}GB RAM.`,
        downloadSize: "4.7GB",
        languages: "29+",
      };
    }

    // Default: 3B for everyone else
    return {
      model: QWEN_3B,
      tier: "standard",
      reason: `Qwen2.5-3B — fast, multilingual (29+ languages), works on ${totalRam}GB RAM.`,
      downloadSize: "2.0GB",
      languages: "29+",
      lowRamWarning: totalRam < 8 ? "Your system has less than 8GB RAM. Performance may be slower." : null,
    };
  }

  /**
   * Detects hardware profile for model selection.
   * Uses TOTAL RAM (not free RAM) — model selection is based on what the machine CAN run,
   * not what happens to be free at this moment. OS manages memory; total is the right signal.
   * @returns {Promise<{totalRamGB: number, freeRamGB: number, recommendedModel: string}>}
   */
  async detectHardware() {
    try {
      const os = require("os");
      const totalMemory = os.totalmem();
      const freeMemory = os.freemem();
      const totalRamGB = Math.round((totalMemory / (1024 * 1024 * 1024)) * 10) / 10;
      const freeRamGB = Math.round((freeMemory / (1024 * 1024 * 1024)) * 10) / 10;

      // Use total RAM for model selection (Wave 9 mandate: 16GB+ → 7B, else 3B)
      const recommendedModel = totalRamGB >= RAM_THRESHOLD_7B ? QWEN_7B : QWEN_3B;

      logger.debug(
        `[OllamaBridge] RAM: ${totalRamGB}GB total / ${freeRamGB}GB free → recommended: ${recommendedModel}`,
      );

      return {
        totalRamGB,
        freeRamGB,
        ramGB: totalRamGB, // alias for backwards compat
        recommendedModel,
        autoUpgrade: totalRamGB >= RAM_THRESHOLD_7B,
      };
    } catch (error) {
      logger.debug("[OllamaBridge] Hardware detection failed, defaulting to 3B model");
      return {
        totalRamGB: 8,
        freeRamGB: 4,
        ramGB: 8,
        recommendedModel: QWEN_3B,
        autoUpgrade: false,
      };
    }
  }

  /**
   * Makes HTTP request to Ollama
   * @private
   */
  makeRequest(path, method, data = null, stream = false) {
    return new Promise((resolve, reject) => {
      const url = new URL(this.host + path);
      const client = url.protocol === "https:" ? https : http;

      const options = {
        hostname: url.hostname,
        port: url.port || (url.protocol === "https:" ? 443 : 11434),
        path: url.pathname,
        method: method,
        headers: {
          "Content-Type": "application/json",
        },
        timeout: this.timeout,
      };

      const req = client.request(options, (res) => {
        let body = "";

        res.on("data", (chunk) => {
          body += chunk;
        });

        res.on("end", () => {
          try {
            if (res.statusCode >= 400) {
              reject(new Error(`HTTP ${res.statusCode}: ${body}`));
              return;
            }

            // For streaming responses, handle each line
            if (stream) {
              const lines = body.split("\n").filter((line) => line.trim());
              const lastLine = lines[lines.length - 1];
              resolve(lastLine ? JSON.parse(lastLine) : {});
            } else {
              resolve(body ? JSON.parse(body) : {});
            }
          } catch (parseError) {
            reject(new Error(`Failed to parse response: ${parseError.message}`));
          }
        });
      });

      req.on("error", (error) => {
        reject(error);
      });

      req.on("timeout", () => {
        req.destroy();
        reject(new Error("Request timed out"));
      });

      if (data) {
        req.write(JSON.stringify(data));
      }

      req.end();
    });
  }

  /**
   * Get model info
   * @param {string} modelName - Model name
   * @returns {Promise<object>}
   */
  async getModelInfo(modelName) {
    try {
      const response = await this.makeRequest(`/api/show`, "POST", { name: modelName });
      return response;
    } catch (error) {
      return null;
    }
  }

  /**
   * Check if a specific model is available
   * @param {string} modelName - Model name to check
   * @returns {Promise<boolean>}
   */
  async hasModel(modelName) {
    const models = await this.listModels();
    return models.some((m) => m.name === modelName || (!modelName.includes(":") && m.name.startsWith(modelName + ":")));
  }
}

module.exports = { OllamaBridge };
