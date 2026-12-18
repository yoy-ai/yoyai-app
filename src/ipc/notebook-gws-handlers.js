/**
 * NotebookLM + GWS (Google Workspace) IPC Handlers — extracted from main.js (Wave 3)
 * Handles CLI-first Google Workspace and NotebookLM integration.
 */
const { exec } = require("child_process");

/**
 * @param {import("electron").IpcMain} ipcMain
 */
function registerNotebookGwsHandlers(ipcMain) {
  // ── NotebookLM ─────────────────────────────────────────────────────────────
  ipcMain.handle("notebooklm.status", async () => {
    return new Promise((resolve) => {
      exec("notebooklm --version 2>&1 || python3 -m notebooklm --version 2>&1", { timeout: 10000, windowsHide: true }, (err, out) => {
        resolve({ available: !err, version: out?.trim() || null });
      });
    });
  });

  ipcMain.handle("notebooklm.execute", async (e, { args }) => {
    const cmd = `notebooklm ${(args || []).map((a) => `"${String(a).replace(/"/g, "")}"`).join(" ")}`;
    return new Promise((resolve, reject) => {
      exec(cmd, { timeout: 30000, windowsHide: true }, (err, out, stderr) => {
        if (err) reject(new Error(stderr || err.message));
        else resolve({ success: true, output: out });
      });
    });
  });

  // ── GWS CLI ────────────────────────────────────────────────────────────────
  ipcMain.handle("gws.status", async () => {
    return new Promise((resolve) => {
      exec("gws --version 2>&1", { timeout: 10000, windowsHide: true }, (err, out) => {
        resolve({ available: !err, version: out?.trim() || null });
      });
    });
  });

  ipcMain.handle("gws.execute", async (e, { args }) => {
    const cmd = `gws ${(args || []).map((a) => `"${String(a).replace(/"/g, "")}"`).join(" ")} --format json`;
    return new Promise((resolve, reject) => {
      exec(cmd, { timeout: 30000, windowsHide: true }, (err, out, stderr) => {
        if (err) reject(new Error(stderr || err.message));
        else {
          try { resolve({ success: true, data: JSON.parse(out) }); }
          catch { resolve({ success: true, output: out }); }
        }
      });
    });
  });

  ipcMain.handle("gws.authStatus", async () => {
    return new Promise((resolve) => {
      exec("gws auth status 2>&1", { timeout: 10000, windowsHide: true }, (err, out) => {
        resolve({ authenticated: !err && !out.includes("not authenticated"), output: out?.trim() });
      });
    });
  });
}

module.exports = { registerNotebookGwsHandlers };
