/**
 * MLX & Hardware Info IPC Handlers
 * Extracted from main.js — Wave 3
 */
function registerMlxHandlers(ipcMain, deps) {
  const { BrowserWindow, MLXBridge, mlxBridge: getMlxBridge, IS_APPLE_SILICON, app } = deps;

  function bridge() { return typeof getMlxBridge === "function" ? getMlxBridge() : getMlxBridge; }
  function progressSender(event) {
    const win = BrowserWindow.fromWebContents(event.sender);
    return (d) => { try { win?.webContents.send("mlx-progress", d); } catch { /* non-fatal: progress ping is best-effort — renderer may be mid-teardown */ } };
  }

  ipcMain.handle("get-hardware-info", async () => {
    try {
      const ramBytes = require("os").totalmem();
      const ramGB = Math.round(ramBytes / (1024 * 1024 * 1024));
      const cpus = require("os").cpus() || [];
      const cpuModel = cpus[0]?.model || "Unknown CPU";
      const cpuCores = cpus.length || 0;
      const platform = process.platform;
      const arch = process.arch;
      let gpuVendor = null,
        gpuRenderer = null;
      try {
        const gpuInfo = await app.getGPUInfo("basic");
        gpuVendor = gpuInfo?.auxAttributes?.glVendor || null;
        gpuRenderer = gpuInfo?.auxAttributes?.glRenderer || null;
      } catch (e) {
        /* non-fatal: GPU probe is optional — CPU/RAM/platform report still returns */
      }
      return { success: true, ramGB, platform, arch, cpuModel, cpuCores, gpuVendor, gpuRenderer };
    } catch (e) {
      return { success: false, error: e.message, ramGB: 8, platform: process.platform, arch: process.arch };
    }
  });

  ipcMain.handle("mlx-get-status", async () => {
    const mlx = bridge();
    if (!mlx) return { isAppleSilicon: false, installed: false, running: false };
    try {
      return await mlx.getStatus();
    } catch (e) {
      return { isAppleSilicon: IS_APPLE_SILICON, installed: false, running: false, error: e.message };
    }
  });

  ipcMain.handle("mlx-install", async (event) => {
    if (!IS_APPLE_SILICON) return { success: false, reason: "not_apple_silicon" };
    const send = progressSender(event);
    try {
      return await MLXBridge.installMLX(send);
    } catch (e) {
      return { success: false, reason: e.message };
    }
  });

  ipcMain.handle("mlx-start-server", async (event, modelHF) => {
    const mlx = bridge();
    if (!mlx) return { started: false, reason: "not_apple_silicon" };
    const send = progressSender(event);
    try {
      return await mlx.startServer(modelHF, send);
    } catch (e) {
      return { started: false, reason: e.message };
    }
  });

  ipcMain.handle("mlx-stop-server", async () => {
    const mlx = bridge();
    if (!mlx) return { stopped: false, reason: "not_apple_silicon" };
    try {
      await mlx.stopServer();
      return { stopped: true };
    } catch (e) {
      return { stopped: false, reason: e.message };
    }
  });

  ipcMain.handle("trigger-local-ai-setup", async (event) => {
    // Returns a UI action for the renderer to handle
    if (!IS_APPLE_SILICON) {
      return { action: "show-ollama-install", url: "https://ollama.com/download" };
    }
    // Apple Silicon — offer MLX
    return { action: "show-mlx-setup" };
  });
}

module.exports = { registerMlxHandlers };
