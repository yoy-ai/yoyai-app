/**
 * Knowledge Base IPC Handlers
 * Extracted from main.js — Wave 3
 *
 * Single-owner layout: registerKbHandlers is a thin orchestrator; each
 * _register* helper owns ONE cohesive channel group. Channel ORDER is
 * contract-pinned by src/tests/unit/kb-handlers-ipc-smoke.test.js
 * (EXPECTED_CHANNELS) — keep group order intact when editing.
 */
function registerKbHandlers(ipcMain, deps) {
  const { fileAgent: getFileAgent, BrowserWindow, dialog, fs, shell } = deps;

  function fa() { return typeof getFileAgent === "function" ? getFileAgent() : getFileAgent; }
  function getWin() { return BrowserWindow.getAllWindows()[0]; }
  const ctx = { fa, getWin, dialog, fs, shell, notReady: () => ({ error: "FileAgent not ready" }) };

  _registerScanLifecycle(ipcMain, ctx);
  _registerPathHandlers(ipcMain, ctx);
  _registerWorksHandlers(ipcMain, ctx);
  _registerDetailHandlers(ipcMain, ctx);
  _registerOpenHandlers(ipcMain, ctx);
}

// ── status + scan lifecycle ──
function _registerScanLifecycle(ipcMain, { fa, getWin, notReady }) {
  ipcMain.handle("kb-get-status", () => {
    const agent = fa();
    if (!agent?._ready)
      return {
        ready: false,
        totalFiles: 0,
        totalSizeMb: "0.0",
        types: "",
        knowledgeDir: "",
        extraPaths: [],
        lastScan: null,
        scanning: false,
      };
    return agent.getKbStatus();
  });

  ipcMain.handle("kb-scan-now", async (_, opts = {}) => {
    const agent = fa();
    if (!agent?._ready) return notReady();
    try {
      const win = getWin();
      const result = await agent.scan((progress) => {
        win?.webContents?.send("kb-scan-progress", progress);
      });
      return result;
    } catch (e) {
      return { error: e.message };
    }
  });

  // Cancel an in-flight scan — async walk checks abort signal every batch,
  // so this works even on huge cloud trees (2026-08-19 freeze fix).
  ipcMain.handle("kb-cancel-scan", () => {
    const agent = fa();
    if (!agent?._ready) return notReady();
    return agent.cancelScan?.() || { ok: false, cancelled: false };
  });

  // W3: Pause / Resume an in-flight scan — pauses between chunks, preserves
  // the checkpoint, and resumes exactly where it stopped (no re-scan).
  ipcMain.handle("kb-pause-scan", () => {
    const agent = fa();
    if (!agent?._ready) return notReady();
    return agent.pauseScan?.() || { ok: false, paused: false };
  });

  ipcMain.handle("kb-resume-scan", () => {
    const agent = fa();
    if (!agent?._ready) return notReady();
    return agent.resumeScan?.() || { ok: false, paused: false };
  });
}

// ── folder management ──
function _registerPathHandlers(ipcMain, { fa, dialog, shell, notReady }) {
  ipcMain.handle("kb-open-folder", () => {
    const agent = fa();
    const dir = agent?._knowledgeDir;
    if (dir) shell.openPath(dir);
    return { ok: true };
  });

  ipcMain.handle("kb-add-path", (_, folderPath) => {
    const agent = fa();
    if (!agent?._ready) return notReady();
    agent.addExtraPath(folderPath);
    return { ok: true, extraPaths: agent.getExtraPaths() };
  });

  ipcMain.handle("kb-remove-path", (_, folderPath) => {
    const agent = fa();
    if (!agent?._ready) return notReady();
    agent.removeExtraPath(folderPath);
    return { ok: true, extraPaths: agent.getExtraPaths() };
  });

  ipcMain.handle("kb-browse-folder", async () => {
    const result = await dialog.showOpenDialog({ properties: ["openDirectory"] });
    if (result.canceled || !result.filePaths.length) return { canceled: true };
    return { path: result.filePaths[0] };
  });
}

// ── works + compare ──
function _registerWorksHandlers(ipcMain, { fa, shell, notReady }) {
  ipcMain.handle("kb-copy-to-works", async (_, { paths, folderName }) => {
    const agent = fa();
    if (!agent?._ready) return notReady();
    try {
      return await agent.copyToWorks(paths, folderName);
    } catch (e) {
      return { error: e.message };
    }
  });

  ipcMain.handle("kb-compare-files", async (_, { question, fileRefs }) => {
    const agent = fa();
    if (!agent?._ready) return notReady();
    try {
      return await agent.compareFiles(question, fileRefs);
    } catch (e) {
      return { error: e.message };
    }
  });

  ipcMain.handle("kb-open-works", () => {
    const agent = fa();
    const worksDir = agent?._worksDir;
    if (worksDir) {
      const workspaceDir = worksDir.replace(/[/\\]projects[/\\]?$/, "").replace(/[/\\]user_works[/\\]?$/, "");
      shell.openPath(workspaceDir || worksDir);
    }
    return { ok: true };
  });
}

// ── thumbnails + source detail ──
function _registerDetailHandlers(ipcMain, { fa, getWin, fs, notReady }) {
  ipcMain.handle("kb-read-thumbnail", (_, thumbPath) => {
    const agent = fa();
    try {
      if (!thumbPath || !fs.existsSync(thumbPath)) return null;
      const safeDir = agent?._thumbDir;
      if (safeDir) {
        const path = require("path");
        const dirPrefix = path.resolve(safeDir) + path.sep;
        if (!path.resolve(thumbPath).startsWith(dirPrefix)) return null;
      }
      const buf = fs.readFileSync(thumbPath);
      return `data:image/jpeg;base64,${buf.toString("base64")}`;
    } catch (_) {
      return null;
    }
  });

  ipcMain.handle("kb-get-source-detail", (_, sourcePath) => {
    const agent = fa();
    if (!agent?._ready) return { files: [], sourcePath };
    const records = agent._kb._index || {};
    const files = Object.values(records)
      .filter((r) => r.sourcePath === sourcePath || (!r.sourcePath && sourcePath === agent._knowledgeDir))
      .map((r) => ({
        fileId: r.fileId,
        filename: r.filename,
        type: r.type,
        size_kb: r.size_kb,
        ingestedAt: r.ingestedAt,
        what_about: r.what_about,
        status: r.status,
      }))
      .sort((a, b) => (b.ingestedAt || "").localeCompare(a.ingestedAt || ""));
    return { files, sourcePath, total: files.length };
  });

  ipcMain.handle("kb-scan-source", async (_, sourcePath) => {
    const agent = fa();
    if (!agent?._ready) return notReady();
    try {
      const win = getWin();
      const result = await agent.scanSource(sourcePath, (progress) => {
        win?.webContents?.send("kb-scan-progress", progress);
      });
      return result;
    } catch (e) {
      return { error: e.message };
    }
  });
}

// ── cloud awareness + open ──
function _registerOpenHandlers(ipcMain, { shell }) {
  // Cloud-mount awareness for folder picker — warn before adding a path
  // whose first scan will materialize metadata over the network.
  ipcMain.handle("kb-check-cloud", (_, folderPath) => {
    try {
      const { isCloudPath } = require("../runtime/file-agent/ingestion-coordinator");
      return { isCloud: isCloudPath(folderPath) };
    } catch (_) {
      return { isCloud: false };
    }
  });

  ipcMain.handle("kb-open-source-folder", (_, sourcePath) => {
    if (sourcePath) shell.openPath(sourcePath);
    return { ok: true };
  });
}

module.exports = { registerKbHandlers };
