"use strict";
/**
 * AME C426 — IPC wiring family (Wave-3 file-utility + "MISSING MODULE WIRING" 15-module register family).
 * Extracted VERBATIM from src/main.js L906-1025 (120 L / 3,503 B pre-cut, sha 35513b3c…).
 *
 * Contract (factory DI, C224/C424 idiom):
 *  • createIpcWiring(ctx) is called ONCE at main.js module tail — registration
 *    order preserved 1:1 (side-effect order between register() calls unchanged).
 *  • LIVE bindings arrive via ctx getters and are referenced as ctx.<name>:
 *      DATA_DIR (getDATA_DIR closures + 2 shorthand snapshots — semantics per call site),
 *      mainWindow (getter-wrapped by register blocks; must never freeze a null),
 *      memorySystem (getMemorySystem closure).
 *  • Stable-by-wiring-time deps are destructured below (snapshot semantics identical
 *    to the original module-scope reads at the same execution point).
 *  • Requires rebased ./ipc/… -> ../ipc/… (this file lives in src/main/).
 *  • Zero top-level requires: requiring this module has NO side effects until the
 *    factory is invoked (boot-require-smoke safe).
 */
module.exports.createIpcWiring = function createIpcWiring(ctx) {
  const {
    ipcMain,
    app,
    dialog,
    fs,
    loadConfig,
    saveConfig,
    checkSecurity,
    autoUpdater,
    dualUpdater,
    getPath,
    WORKSPACE_DIR,
    BrowserWindow,
    fileAgent,
    gmailSync,
    gmailOAuth,
    detectProvider,
    listProviders,
    getProviderSettings,
    sessionTrustedTools,
    relayState,
    HQ_CONFIG,
  } = ctx;

  // ── API Region Handler (International / China) ────
  // ─── File Utilities (extracted Wave 3) ────
  const { registerFileUtilityHandlers } = require("../ipc/file-utility-handlers");
  registerFileUtilityHandlers(ipcMain, {
    app,
    dialog,
    fs,
    path: require("path"),
    getPath,
    getDATA_DIR: () => ctx.DATA_DIR,
    DATA_DIR: undefined,
  });

  // ════
  // MISSING MODULE WIRING — audit fix: 14 modules were extracted but never wired
  // ════

  // ── component handlers (Settings → Components: install/verify/remove) ────
  require("../ipc/component-handlers").registerComponentHandlers(ipcMain, {
    getDataDir: () => ctx.DATA_DIR,
  });

  // ── ffmpeg handlers ────
  require("../ipc/ffmpeg-handlers").registerFfmpegHandlers(ipcMain);

  // ── behaviour handlers ────
  require("../ipc/behaviour-handlers").register(ipcMain, { app, loadConfig, saveConfig });

  // ── update handlers ────
  require("../ipc/update-handlers").register(ipcMain, { autoUpdater, dualUpdater });

  // ── knowledge handlers ────
  require("../ipc/knowledge-handlers").register(ipcMain, {
    getDATA_DIR: () => ctx.DATA_DIR,
    DATA_DIR: ctx.DATA_DIR,
    getMemorySystem: () => ctx.memorySystem,
  });

  // ── notebook/gws handlers ────
  require("../ipc/notebook-gws-handlers").registerNotebookGwsHandlers(ipcMain);

  // ────── browser sensor handlers (p29-u005 panel, ported from p28-u006) ──────
  require("../ipc/browser-sensor-handlers").registerBrowserSensorHandlers(ipcMain);

  // ── window/startup handlers ────
  require("../ipc/window-startup-handlers").registerWindowStartupHandlers(ipcMain, {
    mainWindow: () => ctx.mainWindow,
    app,
    path: require("path"),
    loadConfig,
  });

  // ── workspace handlers ────
  require("../ipc/workspace-handlers")(ipcMain, { WORKSPACE_DIR });

  // ── personality handlers ────
  require("../ipc/personality-handlers")(ipcMain, {
    loadConfig,
    saveConfig,
    BrowserWindow,
    chatroomRelay: () => relayState.chatroomRelay,
  });

  // ── SC/AppControl handlers ────
  require("../ipc/sc-handlers").registerScHandlers(ipcMain, { app, checkSecurity, loadConfig, saveConfig });

  // ── plugin/MCP/OPL handlers ────
  require("../ipc/plugin-handlers").register(ipcMain, { app });

  // ── channel handlers (Telegram, Discord, Slack, WhatsApp, etc.) ────
  require("../ipc/channel-handlers").register(ipcMain, {
    loadConfig,
    saveConfig,
    checkSecurity,
    getChannelHandlers: () => ({
      telegramHandler: relayState.telegramHandler,
      discordHandler: relayState.discordHandler,
      slackHandler: relayState.slackHandler,
      whatsappHandler: relayState.whatsappHandler,
      matrixHandler: relayState.matrixHandler,
      dingtalkHandler: relayState.dingtalkHandler,
      lineHandler: relayState.lineHandler,
      messengerHandler: relayState.messengerHandler,
      larkHandler: relayState.larkHandler,
      wecomHandler: relayState.wecomHandler,
      zaloHandler: relayState.zaloHandler,
      qqHandler: relayState.qqHandler,
      // [W1121] weixin was missing from this bag, so save-channel's handlerMap lookup
      // (`weixin: "weixinHandler"`) resolved undefined and the restart branch never ran —
      // saving WeChat settings could not reach the live handler at all.
      weixinHandler: relayState.weixinHandler,
    }),
    getChatroomRelay: () => relayState.chatroomRelay,
    chatroomRelay: () => relayState.chatroomRelay,
    HQ_CONFIG,
  });

  // ── KB handlers ────
  require("../ipc/kb-handlers").registerKbHandlers(ipcMain, {
    fileAgent,
    BrowserWindow,
    dialog,
    fs,
    shell: require("electron").shell,
  });

  // ── memory import handlers ────
  require("../ipc/memory-import-handlers").register(ipcMain, {
    mainWindow: () => ctx.mainWindow,
    DATA_DIR: ctx.DATA_DIR,
    getPath,
    // [P0 2026-10-29] C426 regression: bare `memorySystem` was never destructured
    // from ctx (same class as C390 `opts` / cascade compressionTier) — every boot
    // crashed with ReferenceError on Grace/Hugo/Fay/Eric.
    memorySystem: ctx.memorySystem,
  });

  // ── email handlers ────
  require("../ipc/email-handlers")(ipcMain, {
    loadConfig,
    saveConfig,
    getDATA_DIR: () => ctx.DATA_DIR,
    DATA_DIR: undefined,
    getPath,
    BrowserWindow,
    path: require("path"),
    fs,
    fileAgent,
    gmailSync,
    gmailOAuth,
    detectProvider,
    listProviders,
    getProviderSettings,
    sessionTrustedTools,
    // The Connect wizard keeps the IMAP app password ONLY in the connector's encrypted
    // store (integration-connect "imap" → BaseConnector.saveCredentials). email-sync-start
    // reads it through this bridge. Live getter: the manager is set after wiring time.
    // Also carries the connector's own preset for this address, so a wizard account with
    // no stored imapHost (provider auto-detect) is resolved by the ONE preset table.
    loadImapCredentials: (email) => {
      const im = ctx.integrationManager;
      if (!im) return null;
      try {
        const connector = im.getConnector("imap");
        if (!connector) return null;
        const credentials = connector.loadCredentials();
        // Preset for the address the CALLER syncs (config), not for whatever the store holds.
        const preset = connector.getPreset(email || credentials?.email) || null;
        const smtpPreset =
          typeof connector.getSmtpPreset === "function"
            ? connector.getSmtpPreset(email || credentials?.email) || null
            : null;
        return { credentials, preset, smtpPreset };
      } catch (_) {
        // best-effort — unreadable/corrupt store → sync-start answers "No email account configured"; non-fatal; safe to ignore
        return null;
      }
    },
    // [gap A 2026-12-20] pushToChat was NEVER passed here → deps.pushToChat was
    // undefined → email-handlers armed setVipPush(deps.pushToChat || (txt) => console.info(txt))
    // → an arriving VIP email went to the log and the user never saw it (dead feature).
    // Route it through the ONE chat delivery path the scheduler already uses
    // (relay.broadcastToDesktop → "new-chat" → chatroom bubble).
    pushToChat: (txt) => {
      const text = String(txt || "").trim();
      if (!text) return false;
      try {
        const relay = relayState?.chatroomRelay || global.YOY_MAIN_RELAY;
        if (relay && typeof relay.broadcastToDesktop === "function") {
          Promise.resolve(relay.broadcastToDesktop({ text, sender: "YOY", isAI: true, timestamp: Date.now() })).catch(
            (e) => console.warn("[Email] pushToChat send failed:", e?.message || e),
          );
          return true;
        }
      } catch (e) {
        console.warn("[Email] pushToChat relay unavailable:", e?.message || e);
      }
      console.info(text);
      return false;
    },
    // [gap B 2026-12-20] The digest briefing was DOM-only: _broadcastDigest sends
    // "email-digest" → renderer _pushDigestBubble appends a bubble to #messages
    // but NEVER wrote the topic history — reload / topic switch lost the briefing.
    // Persist through the ONE history path: relay.history push +
    // topicManager.saveTopicHistory(activeTopicId) (same as _sendRuntimeResponse).
    persistDigest: (txt) => {
      const text = String(txt || "").trim();
      if (!text) return false;
      try {
        const relay = relayState?.chatroomRelay || global.YOY_MAIN_RELAY;
        if (!relay || !Array.isArray(relay.history)) return false;
        relay.history.push({ role: "assistant", channel: "ai", text, timestamp: Date.now() });
        const tm = relay.topicManager;
        const activeId =
          relay._activeTopicId || (tm && typeof tm.getActiveTopicId === "function" ? tm.getActiveTopicId() : null);
        if (activeId && tm && typeof tm.saveTopicHistory === "function") {
          tm.saveTopicHistory(activeId, relay.history);
        } else if (typeof relay.saveHistory === "function") {
          relay.saveHistory();
        }
        return true;
      } catch (e) {
        console.warn("[Email] persistDigest failed:", e?.message || e);
        return false;
      }
    },
  });
};
