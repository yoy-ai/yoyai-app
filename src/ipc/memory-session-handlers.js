const logger = require("../runtime/logger.js");
const { writeFileAtomicSync } = require("../runtime/util/atomic-write");

/**
 * Memory / Session / Chat Management Handlers
 * Extracted from main.js — Wave 3
 *
 * Handles: get-session, clear-session, reset-personality, wipe-memory,
 *          factory-reset, abort-mission, clear-chat, save-memory, load-memory,
 *          search-memory, clear-memory, optimize-memory, memory-v3-status,
 *          session-status, memory-v3-prompt, memory-v3-save, set-data-path
 *
 * Split (debt beat 0518, queue row 230): the 17 handler bodies were extracted
 * byte-identical into the 9 single-owner registrars below; the exported
 * registerMemorySessionHandlers() is now the thin registration sequence and
 * keeps single ownership of the shared _ipcFail envelope. No behaviour change.
 */

function _registerSessionBasics(ipcMain, deps, _ipcFail) {
  const { loadMemory } = deps;

  ipcMain.handle("get-session", (event, sessionId) => {
    return loadMemory(50);
  });

  ipcMain.handle("clear-session", (event, sessionId) => {
    try {
      return { success: true };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  ipcMain.handle("reset-personality", async () => {
    try {
      const defaultPersonality = {
        userCallMe: "Boss",
        name: "YOY",
        userName: "Boss",
        userTitle: "Boss",
        mode: "normal",
        formality: 3,
        length: 3,
        emoji: 1,
        responseFormat: "prose",
        topicFocus: "general",
        messageOpener: "",
        alwaysDo: "",
        neverDo: "",
        customSystemPrompt: "",
        responseLangMode: "auto",
        responseLang: "en",
        voice: "piper::en",
        theme: "default",
      };
      // Personality lives in config.json (config.personality) — canonical store.
      // Old getPath("personality") was never a valid PATHS key — always threw.
      const cfg = deps.loadConfig();
      cfg.personality = defaultPersonality;
      deps.saveConfig(cfg);
      return { success: true };
    } catch (e) {
      return _ipcFail(e);
    }
  });
}

function _registerWipeMemory(ipcMain, deps, _ipcFail) {
  const { getPath, dataDir, fs, path, memorySystem, log } = deps;

  ipcMain.handle("wipe-memory", async () => {
    // W1110: this handler backs the "Reset All Memories" privacy promise.
    // A per-file unlink failure used to be swallowed silently, so the
    // renderer showed "Memory wiped" while files survived on disk. Now every
    // failure is collected and surfaced as { success:false, incomplete,
    // failures[] } — resetMemory()'s {ok,error} is honoured too.
    const failures = [];
    try {
      const memDirs = [getPath("memories", dataDir), getPath("memory", dataDir)];
      for (const d of memDirs) {
        if (!fs.existsSync(d)) continue;
        let entries = [];
        try {
          entries = fs.readdirSync(d);
        } catch (e) {
          failures.push({ path: d, error: e.code || e.message });
          continue;
        }
        for (const f of entries) {
          const fp = path.join(d, f);
          try {
            fs.unlinkSync(fp);
          } catch (e) {
            if (e.code !== "ENOENT") failures.push({ path: fp, error: e.code || e.message });
          }
        }
      }
      let reset = { ok: true };
      if (memorySystem?.resetMemory) reset = (await memorySystem.resetMemory()) || { ok: true };
      if (!reset.ok && reset.error) failures.push({ path: "resetMemory", error: reset.error });
      if (failures.length) {
        log?.warn?.(`[wipe-memory] ${failures.length} item(s) NOT deleted: ` + failures.map((f) => f.path).join(", "));
        return { success: false, incomplete: true, failures, error: "partial wipe failure" };
      }
      return { success: true };
    } catch (e) {
      return { success: false, error: e.message, failures };
    }
  });
}

function _registerFactoryReset(ipcMain, deps, _ipcFail) {
  const { getChatroomRelay, getPath, dataDir, fs, path, log, app } = deps;

  ipcMain.handle("factory-reset", async () => {
    try {
      const chatroomRelay = getChatroomRelay();
      if (chatroomRelay) {
        chatroomRelay.history = [];
        chatroomRelay.saveHistory();
      }
      const configPath = getPath("config", dataDir);
      writeFileAtomicSync(
        configPath,
        JSON.stringify({ apiKeys: [], routing: {}, installerComplete: false }, null, 2),
      ); /* atomic [b142 port] */
      const memDirs = [getPath("memories", dataDir), getPath("memory", dataDir)];
      const frFailures = [];
      for (const d of memDirs) {
        if (!fs.existsSync(d)) continue;
        let entries = [];
        try {
          entries = fs.readdirSync(d);
        } catch (e) {
          frFailures.push({ path: d, error: e.code || e.message });
          continue;
        }
        for (const f of entries) {
          const fp = path.join(d, f);
          try {
            fs.unlinkSync(fp);
          } catch (e) {
            if (e.code !== "ENOENT") frFailures.push({ path: fp, error: e.code || e.message });
          }
        }
      }
      if (frFailures.length) {
        // [2026-11-23 13:02] This used to log a warning, relaunch, and answer {success:true} — telling the user their
        // data was erased while the files that refused to delete were still on disk. For a product whose promise is
        // "You Own Your AI" that is the worst lie available. wipe-memory in this same file already answers
        // {success:false, incomplete:true, failures}; factory-reset now matches it, and does NOT relaunch, so the user
        // stays on a screen where the failure is visible and can retry.
        log?.warn?.(`[factory-reset] ${frFailures.length} memory file(s) NOT deleted — refusing to report success`);
        return {
          success: false,
          incomplete: true,
          failures: frFailures,
          error: "factory reset incomplete: some files could not be deleted",
        };
      }
      setTimeout(() => {
        app.relaunch();
        app.exit(0);
      }, 1000);
      return { success: true };
    } catch (e) {
      return _ipcFail(e);
    }
  });
}

function _registerAbortAndClearChat(ipcMain, deps, _ipcFail) {
  const { getChatroomRelay } = deps;

  ipcMain.handle("abort-mission", async () => {
    try {
      const chatroomRelay = getChatroomRelay();
      if (chatroomRelay?.abortCurrentMission) chatroomRelay.abortCurrentMission();
      return { success: true };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  // E01 FIX (2026-10-18, Charles): this handler was a NO-OP returning success
  // while clearing NOTHING — QA harness "cleared successfully" but context
  // survived (cross-task answer echoes). Now performs a REAL reset:
  // relay history + active topic canonical file + AWM.
  ipcMain.handle("clear-chat", async () => {
    try {
      const cr = (typeof getChatroomRelay === "function" && getChatroomRelay()) || global.chatroomRelay || null;
      let cleared = 0;
      if (cr) {
        try {
          const tm = cr.topicManager;
          const activeId = cr._activeTopicId || (tm && tm.getActiveTopicId && tm.getActiveTopicId()) || "home";
          if (tm && typeof tm.clearTopicHistory === "function") {
            const r = tm.clearTopicHistory(activeId);
            cleared = (r && r.cleared) || 0;
            // [2026-11-24 05:55 scan-success-after-catch] A {ok:false,error} answer from the topic store is a
            // failure, not a zero — surface it as the same envelope the throw path uses below.
            if (r && r.ok === false) {
              const msg = String(r.error || "topic store refused clear").slice(0, 200);
              logger.warn(`[clear-chat] topic store refused clear — reporting failure to renderer: ${msg}`);
              return {
                success: false,
                topicClearFailed: true,
                cleared,
                error: `clear-chat incomplete: topic history could not be cleared: ${msg}`,
              };
            }
          }
        } catch (topicErr) {
          // was: /* topic clear best-effort */ — the canonical topic store (topics/<id>/history.json, the file
          // get-chat-history reads first per D23-F001) refusing or failing was swallowed and the handler still
          // answered {success:true}: the user got a success toast and every message was back on reload. Now
          // reported as a real failure, same doctrine as the AWM reset leg below and factory-reset (#1703).
          const msg = String((topicErr && topicErr.message) || topicErr).slice(0, 200);
          logger.warn(`[clear-chat] topic clear failed — reporting failure to renderer: ${msg}`);
          return {
            success: false,
            topicClearFailed: true,
            cleared: 0,
            error: `clear-chat incomplete: topic history could not be cleared: ${msg}`,
          };
        }
        cr.history = [];
        try {
          cr.saveHistory();
        } catch (_) {
          /* canonical file already removed */
        }
        // was: /* AWM reset best-effort */ — a fire-and-forget promise whose rejection
        // was swallowed at debug level while the handler still answered {success:true},
        // leaving the active working memory alive behind a success toast. Now awaited
        // and surfaced as a real failure (factory-reset doctrine, same-file lines
        // 150-159 / #1703: refuse to report success for state the user believes gone).
        try {
          if (cr.memorySystem && typeof cr.memorySystem.resetActiveWorkingMemory === "function") {
            await cr.memorySystem.resetActiveWorkingMemory();
          }
        } catch (awmErr) {
          const msg = String((awmErr && awmErr.message) || awmErr).slice(0, 200);
          logger.warn(`[clear-chat] AWM reset failed — reporting failure to renderer: ${msg}`);
          return {
            success: false,
            awmResetFailed: true,
            cleared,
            error: `clear-chat incomplete: active working memory reset failed: ${msg}`,
          };
        }
      }
      return { success: true, cleared };
    } catch (e) {
      return _ipcFail(e);
    }
  });
}

function _registerLegacyMemoryIo(ipcMain, deps, _ipcFail) {
  const { memorySystem, loadMemory, searchMemory } = deps;

  // Legacy memory IPC (transitional)
  ipcMain.handle("save-memory", (event, data) => {
    return {
      success: false,
      transitional: true,
      error: "Legacy memory store is transitional. Use memory-v3-save / canonical memory paths instead.",
    };
  });

  ipcMain.handle("load-memory", async (event, limit) => {
    if (memorySystem && typeof memorySystem.loadRecent === "function") {
      return await memorySystem.loadRecent(limit || 50);
    }
    return loadMemory(limit || 50);
  });

  ipcMain.handle("search-memory", async (event, query) => {
    if (memorySystem && typeof memorySystem.searchMemories === "function") {
      return await memorySystem.searchMemories(query || "");
    }
    return searchMemory(query);
  });
}

function _registerClearMemory(ipcMain, deps, _ipcFail) {
  const { getPath, DATA_DIR, memorySystem, fs, path, log } = deps;

  ipcMain.handle("clear-memory", async () => {
    try {
      const memDir = getPath("memories", DATA_DIR);
      const kbDir = getPath("knowledge", DATA_DIR);
      let cleared = 0;

      // 0. CRITICAL: Wipe the real DCI memory store (corpus + vectors + facts)
      // so "Reset All Memories" actually resets everything YOY has learned.
      if (memorySystem && typeof memorySystem.wipe === "function") {
        try {
          const wiped = await memorySystem.wipe();
          cleared += wiped?.removed || wiped?.deleted || 0;
          log.info("[Memory] DCI store wiped:", wiped);
        } catch (e) {
          log.warn("[Memory] DCI wipe failed (continuing with legacy paths):", e.message);
        }
      }

      if (fs.existsSync(memDir)) {
        const files = fs.readdirSync(memDir).filter((f) => f.endsWith(".json") || f.endsWith(".md"));
        for (const f of files) {
          if (f === "index.json") continue;
          fs.unlinkSync(path.join(memDir, f));
          cleared++;
        }
      }

      if (fs.existsSync(kbDir)) {
        const idxFile = path.join(kbDir, "index.json");
        if (fs.existsSync(idxFile)) {
          const idx = JSON.parse(fs.readFileSync(idxFile, "utf8"));
          const count = Object.keys(idx).length;
          writeFileAtomicSync(idxFile, "{}"); /* atomic [b142 port] */
          cleared += count;
        }
      }

      const dkFile = getPath("memories", DATA_DIR).replace("memories", "domain-knowledge.json");
      if (fs.existsSync(dkFile)) {
        writeFileAtomicSync(dkFile, "[]"); /* atomic [b142 port] */
        cleared++;
      }

      log.info(`[Memory] Clear-memory: removed ${cleared} items`);
      return { success: true, cleared };
    } catch (e) {
      log.error("[Memory] Clear-memory error:", e.message);
      return { success: false, error: e.message };
    }
  });
}

function _registerMemoryStatusLifecycle(ipcMain, deps, _ipcFail) {
  const { memorySystem, getSessionManager } = deps;

  // ── Memory Lifecycle: manual tiered optimization ───────────────
  ipcMain.handle("optimize-memory", async () => {
    try {
      const consolidation = memorySystem?.consolidation;
      if (!consolidation) {
        return { success: false, error: "Consolidation pipeline not available" };
      }
      const warmResult = await consolidation.demoteToWarm();
      const coldResult = await consolidation.demoteToCold();
      return {
        success: true,
        warm: warmResult,
        cold: coldResult,
      };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  // ─── Supreme Memory V3 ─────────────────────────────────────────
  ipcMain.handle("memory-v3-status", async () => {
    if (!memorySystem) {
      return { ready: false };
    }
    return {
      ready: true,
      skills: Object.keys(memorySystem.skills),
      projects: Object.keys(memorySystem.projects),
      hasPersona: !!memorySystem.persona,
      hasUser: !!memorySystem.userProfile,
      storeClassification:
        typeof memorySystem.getStoreClassification === "function" ? memorySystem.getStoreClassification() : null,
      orchestrator:
        typeof memorySystem.getOrchestratorStatus === "function" ? memorySystem.getOrchestratorStatus() : null,
    };
  });

  ipcMain.handle("session-status", async () => {
    if (!getSessionManager()) {
      return { ready: false };
    }
    return getSessionManager().getStatus();
  });
}

function _registerMemoryV3(ipcMain, deps, _ipcFail) {
  const { memorySystem, getSessionManager } = deps;

  ipcMain.handle("memory-v3-prompt", async (event, message) => {
    if (!memorySystem) {
      return "";
    }
    // P1 fail-never-blocks: memory failure must degrade, never throw to the caller
    try {
      memorySystem.setContext(message);
      return memorySystem.generateSystemPrompt();
    } catch (e) {
      console.error("[Memory] v3-prompt degraded:", e.message);
      return "";
    }
  });

  ipcMain.handle("memory-v3-save", async (event, { source, message, response }) => {
    if (!memorySystem) {
      return { success: false, error: "Memory not initialized" };
    }
    try {
      await memorySystem.saveConversation(source, message, response);

      if (getSessionManager()) {
        const contentLength = (message?.length || 0) + (response?.length || 0);
        const tokenEstimate = Math.ceil(contentLength / 4);
        getSessionManager().recordMessage("ai", contentLength);

        const budgetCheck = getSessionManager().checkContextBudget(tokenEstimate);

        if (budgetCheck.decision === "compact") {
          logger.debug(`[P0] Context budget: ${budgetCheck.message}`);
          if (memorySystem?.consolidation) {
            memorySystem.consolidation.runDailyConsolidation().catch((e) => {
              console.error("[P0] Compaction failed:", e.message);
            });
          }
        }
      }

      return { success: true };
    } catch (e) {
      return _ipcFail(e);
    }
  });
}

function _registerDataPath(ipcMain, deps, _ipcFail) {
  const { dialog, mainWindow, app } = deps;

  // Set data path (change storage location)
  ipcMain.handle("set-data-path", async (event, newPath) => {
    if (!newPath) {
      const result = await dialog.showOpenDialog(mainWindow, {
        title: "Select Data Folder",
        properties: ["openDirectory"],
      });

      if (result.canceled || !result.filePaths[0]) {
        return { success: false, error: "No folder selected" };
      }
      newPath = result.filePaths[0];
    }

    try {
      // Save new data path to config
      const config = deps.loadConfig();
      config.dataDir = newPath;
      deps.saveConfig(config);

      // Restart app to apply
      setTimeout(() => {
        app.relaunch();
        app.exit(0);
      }, 500);

      return { success: true, newPath };
    } catch (e) {
      return _ipcFail(e);
    }
  });
}

function registerMemorySessionHandlers(ipcMain, deps) {
  // Single owner (debt beat 0433): one envelope for the byte-identical try/catch
  // tail used by this file's non-fatal IPC handlers. 8 prior inline copies folded;
  // behaviour is byte-equivalent (no logging added or removed).
  const _ipcFail = (e) => ({ success: false, error: e.message });

  _registerSessionBasics(ipcMain, deps, _ipcFail);
  _registerWipeMemory(ipcMain, deps, _ipcFail);
  _registerFactoryReset(ipcMain, deps, _ipcFail);
  _registerAbortAndClearChat(ipcMain, deps, _ipcFail);
  _registerLegacyMemoryIo(ipcMain, deps, _ipcFail);
  _registerClearMemory(ipcMain, deps, _ipcFail);
  _registerMemoryStatusLifecycle(ipcMain, deps, _ipcFail);
  _registerMemoryV3(ipcMain, deps, _ipcFail);
  _registerDataPath(ipcMain, deps, _ipcFail);
}

module.exports = { registerMemorySessionHandlers };
