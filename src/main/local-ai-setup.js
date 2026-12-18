const logger = require("../runtime/logger.js");
// [AME C227 2026-10-23] Local AI auto-setup extracted VERBATIM from src/main.js L724-820 (cluster-R knife-D).
// Zero closure deps: win param + inline requires only. Consumers: windowInitCtx (window-init.js setTimeout).
// ── Local AI Auto-Setup ────
// Silently pulls qwen3:1.7b on first launch if Ollama is running and model isn't installed.
// Always uses 3B — simple, no selection. Upgrade path (7B/14B) is in API tab.
async function autoSetupLocalAI(win) {
  function send(data) {
    try {
      if (win?.webContents && !win.webContents.isDestroyed()) {
        win.webContents.send("local-ai-setup-progress", data);
      }
    } catch (e) {
      /* renderer may not be ready */
    }
  }

  try {
    const http = require("http");

    // Quick check: is Ollama running?
    const ollamaRunning = await new Promise((resolve) => {
      const req = http.get({ hostname: "127.0.0.1", port: 11434, path: "/api/tags", timeout: 3000 }, (res) => {
        let data = "";
        res.on("data", (d) => {
          data += d;
        });
        res.on("end", () => {
          try {
            const parsed = JSON.parse(data);
            const models = (parsed.models || []).map((m) => m.name);
            resolve({ running: true, models });
          } catch (e) {
            resolve({ running: true, models: [] });
          }
        });
      });
      req.on("error", () => resolve({ running: false, models: [] }));
      req.on("timeout", () => {
        req.destroy();
        resolve({ running: false, models: [] });
      });
    });

    if (!ollamaRunning.running) {
      logger.debug("[LocalAI] Ollama not running — skipping auto-setup");
      send({ step: "ollama-missing", status: "ollama_not_running" });
      return;
    }

    // Check if any qwen3:1.7b variant is already installed (also accept qwen2.5 as fallback)
    const qwenInstalled = ollamaRunning.models.some(
      (m) =>
        m.toLowerCase().includes("qwen3:1.7b") ||
        m.toLowerCase().includes("qwen3:latest") ||
        m.toLowerCase().includes("qwen2.5:3b") ||
        m.toLowerCase().includes("qwen2.5:latest"),
    );
    if (qwenInstalled) {
      logger.debug("[LocalAI] qwen3:1.7b already installed — skipping");
      send({ step: "complete", status: "already_installed", model: "qwen3:1.7b" });
      return;
    }

    logger.debug("[LocalAI] qwen3:1.7b not found — starting background pull...");
    send({ step: "downloading", status: "downloading", model: "qwen3:1.7b" });

    // Pull in background using child_process — won't block app
    const { spawn } = require("child_process");
    const pull = spawn("ollama", ["pull", "qwen3:1.7b"], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let lastPct = 0;

    pull.stdout.on("data", (chunk) => {
      const txt = chunk.toString();
      // Ollama progress lines: "pulling sha256:... 45% ▕████  ▏  2.5 GB/5.5 GB"
      const pct = (txt.match(/(\d+)%/) || [])[1];
      if (pct && parseInt(pct, 10) !== lastPct) {
        lastPct = parseInt(pct, 10);
        send({ step: "downloading", status: "downloading", model: "qwen3:1.7b", progress: lastPct });
      }
    });

    pull.on("close", (code) => {
      if (code === 0) {
        logger.debug("[LocalAI] qwen3:1.7b installed successfully");
        send({ step: "complete", status: "installed", model: "qwen3:1.7b" });
      } else {
        console.log("[LocalAI] qwen3:1.7b pull failed — exit code:", code);
        send({ step: "error", status: "pull_failed", code });
      }
    });

    pull.on("error", (e) => {
      console.log("[LocalAI] ollama spawn error:", e.message);
      send({ step: "error", status: "spawn_failed", error: e.message });
    });
  } catch (e) {
    console.log("[LocalAI] autoSetupLocalAI error:", e.message);
  }
}

module.exports = { autoSetupLocalAI };
