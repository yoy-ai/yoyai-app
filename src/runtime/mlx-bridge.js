/**
 * MLXBridge — Apple Silicon local AI via mlx-lm
 * Charles Hill — 29 Mar 2026
 *
 * Runs mlx_lm.server as a child process (OpenAI-compatible API on port 11435).
 * 2-3× faster than Ollama on M1/M2/M3/M4 chips.
 * Falls back to Ollama gracefully on non-Apple-Silicon or if MLX not installed.
 */

const { spawn, spawnSync } = require("child_process");
const http = require("http");
const https = require("https");
const os = require("os");
const path = require("path");
const fs = require("fs");
const logger = require('./logger.js');
const { getPath, getDataDir } = require("./paths");

const MLX_PORT = 11435;
const MLX_HOST = "127.0.0.1";
const VENV_PYTHON = getPath("venvPython", getDataDir());
const VENV_PIP = getPath("venvPip", getDataDir());

// Apple Silicon detection
const IS_APPLE_SILICON = process.platform === "darwin" && process.arch === "arm64";

// Known Qwen 3 MLX models (from mlx-community on HuggingFace)
const MLX_MODELS = {
  "1.7b": { hf: "mlx-community/Qwen3-1.7B-4bit", label: "Qwen 3 — 1.7B (MLX)", size: "~1GB", minRam: 4 },
  "8b": { hf: "mlx-community/Qwen3-8B-4bit", label: "Qwen 3 — 8B (MLX)", size: "~5GB", minRam: 8 },
  "14b": { hf: "mlx-community/Qwen3-14B-4bit", label: "Qwen 3 — 14B (MLX)", size: "~8GB", minRam: 16 },
  "32b": { hf: "mlx-community/Qwen3-32B-4bit", label: "Qwen 3 — 32B (MLX)", size: "~20GB", minRam: 32 },
};

class MLXBridge {
  constructor(opts = {}) {
    this.port = opts.port || MLX_PORT;
    this.host = opts.host || MLX_HOST;
    this.defaultModel = opts.defaultModel || MLX_MODELS["1.7b"].hf;
    this._server = null; // child_process
    this._model = null; // currently loaded model
    this._starting = false;
    this._onProgress = opts.onProgress || null;
  }

  // ─── DETECTION ────────────────────────────────────────────────────────────

  static get isAppleSilicon() {
    return IS_APPLE_SILICON;
  }
  static get models() {
    return MLX_MODELS;
  }

  static isMLXInstalled() {
    if (!IS_APPLE_SILICON) return false;
    try {
      if (!fs.existsSync(VENV_PYTHON)) return false;
      // FIX DEEP-135: pass argv as an array. The macOS data dir is
      // "~/Library/Application Support/YOY AI" - it contains spaces, so a
      // single command string was split by the shell and this probe always
      // failed on the only platform MLX supports.
      const probe = spawnSync(VENV_PYTHON, ["-c", "import mlx_lm"], { stdio: "pipe", timeout: 5000 });
      return probe.status === 0;
    } catch {
      return false;
    }
  }

  // ─── SERVER STATUS ────────────────────────────────────────────────────────

  async isAvailable() {
    return new Promise((resolve) => {
      const req = http.get(`http://${this.host}:${this.port}/v1/models`, { timeout: 1500 }, (res) => {
        let body = "";
        res.on("data", (d) => (body += d));
        res.on("end", () => {
          try {
            const data = JSON.parse(body);
            const model = data?.data?.[0]?.id || null;
            resolve({ available: true, model });
          } catch {
            resolve({ available: true, model: null });
          }
        });
      });
      req.on("error", () => resolve({ available: false }));
      req.on("timeout", () => {
        req.destroy();
        resolve({ available: false });
      });
    });
  }

  // ─── SERVER START / STOP ─────────────────────────────────────────────────

  async startServer(modelHF, opts = {}) {
    if (this._starting) return { started: false, reason: "already_starting" };

    // Check if already running with same model
    const status = await this.isAvailable();
    if (status.available) {
      this._model = status.model;
      return { started: true, already: true, model: this._model };
    }

    if (!IS_APPLE_SILICON) return { started: false, reason: "not_apple_silicon" };
    if (!MLXBridge.isMLXInstalled()) return { started: false, reason: "mlx_not_installed" };

    const model = modelHF || this.defaultModel;
    this._starting = true;
    this._model = model;

    logger.debug(`[MLX] Starting server — model: ${model} on port ${this.port}`);

    if (this._onProgress) this._onProgress({ step: "starting", model });

    const args = ["-m", "mlx_lm.server", "--model", model, "--port", String(this.port), "--host", this.host];

    this._server = spawn(VENV_PYTHON, args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, PYTHONUNBUFFERED: "1" },
    });

    this._server.stdout.on("data", (d) => {
      const txt = d.toString();
      logger.debug("[MLX server]", txt.trim());
      // Detect download progress: "Fetching 5 files: 100%|██"
      const pct = (txt.match(/(\d+)%/) || [])[1];
      if (pct && this._onProgress) this._onProgress({ step: "downloading", progress: parseInt(pct, 10), model });
      // Detect ready: "Application startup complete"
      if (txt.includes("Application startup complete") || txt.includes("Uvicorn running")) {
        this._starting = false;
        if (this._onProgress) this._onProgress({ step: "ready", model });
      }
    });

    this._server.stderr.on("data", (d) => {
      const txt = d.toString();
      logger.debug("[MLX stderr]", txt.trim());
      if (txt.includes("Application startup complete") || txt.includes("Uvicorn running")) {
        this._starting = false;
        if (this._onProgress) this._onProgress({ step: "ready", model });
      }
    });

    this._server.on("close", (code) => {
      logger.debug(`[MLX] Server exited (code ${code})`);
      this._server = null;
      this._model = null;
      this._starting = false;
      if (this._onProgress) this._onProgress({ step: "stopped", code });
    });

    this._server.on("error", (e) => {
      console.error("[MLX] Server spawn error:", e.message);
      this._server = null;
      this._starting = false;
      if (this._onProgress) this._onProgress({ step: "error", error: e.message });
    });

    // Wait up to 120s for server to become available (first run downloads model)
    return new Promise((resolve) => {
      const timeout = opts.timeout || 120000;
      const start = Date.now();
      const poll = setInterval(async () => {
        let st;
        try {
          st = await this.isAvailable();
        } catch (e) {
          // W54: a throwing probe used to reject this async callback with no
          // owner -> the enclosing Promise never settled (startServer awaited
          // forever) and the interval leaked for the life of the process.
          clearInterval(poll);
          this._starting = false;
          resolve({ started: false, reason: `probe-error: ${e.message}` });
          return;
        }
        if (st.available) {
          clearInterval(poll);
          this._starting = false;
          resolve({ started: true, model });
        } else if (Date.now() - start > timeout) {
          clearInterval(poll);
          this._starting = false;
          resolve({ started: false, reason: "timeout" });
        }
      }, 2000);
    });
  }

  stopServer() {
    if (this._server) {
      this._server.kill("SIGTERM");
      this._server = null;
      this._model = null;
    }
  }

  // ─── CHAT ─────────────────────────────────────────────────────────────────

  async chat(messages, model, opts = {}) {
    const body = JSON.stringify({
      model: model || this._model || this.defaultModel,
      messages,
      temperature: opts.temperature ?? 0.7,
      max_tokens: opts.maxTokens ?? 2048,
      stream: false,
    });

    return new Promise((resolve, reject) => {
      const options = {
        hostname: this.host,
        port: this.port,
        path: "/v1/chat/completions",
        method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
        timeout: opts.timeout ?? 60000,
      };

      const req = http.request(options, (res) => {
        let data = "";
        res.on("data", (d) => (data += d));
        res.on("end", () => {
          try {
            const json = JSON.parse(data);
            const content = json?.choices?.[0]?.message?.content || "";
            resolve({ content, model: json?.model, usage: json?.usage });
          } catch (e) {
            reject(new Error(`MLX parse error: ${e.message} — raw: ${data.slice(0, 200)}`));
          }
        });
      });

      req.on("error", (e) => reject(new Error(`MLX request error: ${e.message}`)));
      req.on("timeout", () => {
        req.destroy();
        reject(new Error("MLX request timeout"));
      });
      req.write(body);
      req.end();
    });
  }

  // ─── INSTALL ──────────────────────────────────────────────────────────────

  static async installMLX(onProgress) {
    return new Promise((resolve) => {
      if (!IS_APPLE_SILICON) return resolve({ success: false, reason: "not_apple_silicon" });
      if (!fs.existsSync(VENV_PIP)) return resolve({ success: false, reason: "venv_not_found" });

      if (onProgress) onProgress({ step: "installing" });

      const proc = spawn(VENV_PIP, ["install", "mlx-lm", "-q"], {
        stdio: ["ignore", "pipe", "pipe"],
      });

      proc.stdout.on("data", (d) => {
        if (onProgress) onProgress({ step: "installing", log: d.toString().trim() });
      });

      proc.on("close", (code) => {
        if (code === 0) {
          if (onProgress) onProgress({ step: "installed" });
          resolve({ success: true });
        } else {
          resolve({ success: false, reason: "pip_failed", code });
        }
      });

      proc.on("error", (e) => resolve({ success: false, reason: e.message }));
    });
  }

  // ─── STATUS SUMMARY ──────────────────────────────────────────────────────

  async getStatus() {
    const installed = MLXBridge.isMLXInstalled();
    const serverStatus = await this.isAvailable();
    return {
      isAppleSilicon: IS_APPLE_SILICON,
      installed,
      running: serverStatus.available,
      model: serverStatus.model || this._model,
      port: this.port,
      models: MLX_MODELS,
    };
  }
}

module.exports = { MLXBridge, IS_APPLE_SILICON };
