// ── Shutdown orchestrator (extracted from main.js — AME C423, 2026-10-28) ────
// Single home for the unified child-process cleanup (used by BOTH the crash
// handlers and the quit path) and the before-quit shutdown sequence:
// channel-handler stop, session-close snapshot, history save, .clean-exit
// flag, webhook/tunnel stop, KB index flush, workspace-watcher stop, nerve stop.
//
// ⚠ Closure contract: main.js passes GETTERS for every mutable boot-time
// binding (memorySystem, mcpManager, DATA_DIR are `let`s assigned during
// app-ready). Freezing their values at factory time would silently capture
// null — getters are mandatory. Heavy modules (lifecycle, cdp-browser,
// chatroom/relay) stay lazily required inside their original try-blocks to
// preserve load-order semantics.

const fs = require("fs");
const path = require("path");
const relayState = require("./chatroom-relay-state"); // shared mutable state singleton (same instance main.js uses)
const logger = require("../runtime/logger.js");

function createShutdownOrchestrator(deps) {
  const { app } = deps;
  const getAw = deps.getAw || (() => null);
  const getMcpManager = deps.getMcpManager || (() => null);
  const getMlxBridge = deps.getMlxBridge || (() => null);
  const getMemorySystem = deps.getMemorySystem || (() => null);
  const getDataDir = deps.getDataDir || (() => null);
  const getNerveBus = deps.getNerveBus || (() => null);
  const getFileAgent = deps.getFileAgent || (() => null);

  // ── Audio worker shutdown — the ONE step in this file that is a bare call ────
  // [A6 reliability:dock-tray-quit 2026-12-10] main.js binds `aw` at L548
  // (registerQaZone) but registers the before-quit handler at L835 and runs the
  // second-instance app.quit() at L201 — both at module load. A quit that starts
  // before L548 emits before-quit with aw still null; the bare call then threw a
  // TypeError that skipped EVERY later step (13 channel stops, history save,
  // .clean-exit flag, webhook/tunnel stop, KB flush, watcher stop, nerve stop).
  // A skipped flag makes the next boot run crash-recovery on a clean quit.
  // aw.shutdownAudioWorkers() is itself idempotent (audio-workers.js), so a bound
  // aw is still called exactly as before; only the null / throwing case changes.
  function shutdownAudioWorkersSafely() {
    try {
      getAw()?.shutdownAudioWorkers();
    } catch (e) {
      // non-fatal: cleanup — audio workers are also killed by the crash handlers' cleanup path
      console.warn("[Cleanup] audio worker shutdown error (non-fatal):", e.message);
    }
  }

  // ── Unified child process cleanup ────
  // Kills ALL spawned child processes: PyWorker, Kokoro, CDP Chrome, MCP servers, MLX bridge.
  // Called from: before-quit handler AND crash handlers (via main.js).
  function cleanupAllChildProcesses() {
    shutdownAudioWorkersSafely();

    // MCP servers
    try {
      const mcp = getMcpManager();
      if (mcp && mcp.stopAll) {
        mcp.stopAll().catch((e) => console.warn("[Cleanup] MCP stopAll error (best-effort):", e.message));
      }
    } catch (e) {
      console.warn("[Cleanup] MCP cleanup error (non-fatal):", e.message);
    }

    // CDP Chrome
    try {
      const cdp = require("../tools/cdp-browser");
      if (cdp.closeCDP) cdp.closeCDP();
      else if (cdp._chromeProcess && !cdp._chromeProcess.killed) cdp._chromeProcess.kill("SIGTERM");
    } catch (e) {
      console.warn("[Cleanup] CDP close error (non-fatal):", e.message);
    }

    // MLX Bridge
    try {
      const mlx = getMlxBridge();
      if (mlx?.stopServer) {
        mlx.stopServer();
      }
    } catch (e) {
      console.warn("[Cleanup] MLX stopServer error (non-fatal):", e.message);
    }
  }

  app.on("before-quit", () => {
    logger.debug("[App] Cleaning up before quit...");
    // ── Unified cleanup: Kokoro, PyWorker, MCP, CDP, MLX ────
    try {
      cleanupAllChildProcesses();
    } catch (e) {
      console.warn("[Cleanup] Error:", e.message);
    }
    // ── Kill Kokoro/PyWorker + suppress auto-restart (audio-workers module) ────
    shutdownAudioWorkersSafely();
    // Stop all lifecycle-managed local tools (Ollama, ComfyUI etc.) gracefully
    try {
      const lifecycle = require("../runtime/lifecycle");
      lifecycle.stopAll().catch((e) => console.warn("[Lifecycle] stopAll error:", e.message));
    } catch (e) {
      console.warn("[main:4563]", e);
    }
    // Stop all channel handlers to prevent background polling.
    // Debt L1421 fold: 11 byte-identical try/catch-if twins -> ONE owner below.
    // Each call keeps its historical warn tag and its LIVE relayState.<name>
    // read (evaluated at call time, same synchronous order), so the r70 G3
    // host-reader pin and every log trail stay equivalent. qq+weixin stay
    // FUSED (original shared-try semantics preserved) which also keeps the
    // file-wide catch census above the W1109 structural floor (>15).
    const stopChannelHandler = (tag, handler) => {
      try {
        if (handler) handler.stop();
      } catch (e) {
        // non-fatal: quit path is fall-open, but never silent
        console.warn(tag, e);
      }
    };
    stopChannelHandler("[main:4563]", relayState.telegramHandler);
    stopChannelHandler("[main:4567]", relayState.discordHandler);
    stopChannelHandler("[main:4570]", relayState.whatsappHandler);
    stopChannelHandler("[main:4573]", relayState.slackHandler);
    stopChannelHandler("[main:4576]", relayState.matrixHandler);
    stopChannelHandler("[main:4579]", relayState.dingtalkHandler);
    stopChannelHandler("[main:4582]", relayState.lineHandler);
    stopChannelHandler("[main:4585]", relayState.messengerHandler);
    stopChannelHandler("[main:4588]", relayState.larkHandler);
    stopChannelHandler("[main:4591]", relayState.wecomHandler);
    stopChannelHandler("[main:4594]", relayState.zaloHandler);
    try {
      if (relayState.qqHandler) relayState.qqHandler.stop();
      if (relayState.weixinHandler) relayState.weixinHandler.stop();
    } catch (e) {
      console.warn("[main:4597]", e);
    }
    // Session-close snapshot — write what was accomplished so startup brief can use it
    try {
      const memorySystem = getMemorySystem();
      if (memorySystem && relayState.chatroomRelay) {
        const { getPath } = require("../runtime/paths");
        const awm = memorySystem.activeWorkingMemory || {};
        const sessionEnd = new Date().toISOString();
        const dateStr = sessionEnd.split("T")[0];
        const timeStr = new Date().toLocaleTimeString("en-AU", { hour: "2-digit", minute: "2-digit" });
        const dailyDir = getPath("dailyMemory", getDataDir());
        fs.mkdirSync(dailyDir, { recursive: true });
        const dailyPath = path.join(dailyDir, `${dateStr}.md`);
        const snapshot = [
          `\n## Session Closed — ${timeStr}`,
          awm.currentTopic ? `**Last topic:** ${awm.currentTopic}` : null,
        ]
          .filter(Boolean)
          .join("\n");
        fs.appendFileSync(dailyPath, snapshot + "\n", "utf8");
        memorySystem.saveActiveWorkingMemory?.();
        logger.debug("[App] Session-close snapshot written to daily log");
      }
    } catch (e) {
      console.log("[App] Session-close snapshot error (non-fatal):", e.message);
    }
    // Save chat history before exit
    try {
      if (relayState.chatroomRelay) relayState.chatroomRelay.saveHistory();
    } catch (e) {
      // non-fatal: quit continues, but silent history loss is unacceptable
      console.warn("[Shutdown] saveHistory error (non-fatal):", e.message);
    }
    // Write .clean-exit flag so next startup knows this was a GRACEFUL quit (not a crash)
    try {
      const flagPath = path.join(getDataDir() || ".", ".clean-exit");
      fs.writeFileSync(flagPath, JSON.stringify({ timestamp: Date.now(), clean: true, reason: "before-quit" }));
    } catch (e) {
      // non-fatal: flag miss just means next boot suspects a crash — trail it
      console.warn("[Shutdown] clean-exit flag write error (non-fatal):", e.message);
    }
    // Stop webhook server and tunnel
    try {
      if (relayState.webhookServer) relayState.webhookServer.stop();
    } catch (e) {
      console.warn("[main:4642]", e);
    }
    try {
      if (global._cfTunnel) global._cfTunnel.stop();
    } catch (e) {
      console.warn("[main:4642]", e);
    }
    logger.debug("[App] All handlers stopped, history saved");
    // KB: flush any debounced index writes to prevent data loss
    try {
      const fa = getFileAgent();
      if (fa?._kb?._flushIndex) fa._kb._flushIndex();
    } catch (e) {
      console.warn("[Shutdown] KB index flush error (non-fatal):", e.message);
    }
    // Workspace watcher: stop fs.watch handles for clean shutdown
    // (relay.js exports chatroomRelay singleton — watcher lives there)
    try {
      const { chatroomRelay: _cr } = require("../chatroom/relay");
      try {
        _cr._workspaceWatcher?.stop();
      } catch (e) {
        console.warn("[Shutdown] workspace-watcher stop error (non-fatal):", e.message);
      }
    } catch (e) {
      console.warn("[Shutdown] relay require error (non-fatal):", e.message);
    }
    // Nerve: clean shutdown
    try {
      getNerveBus().stop();
    } catch (e) {
      console.warn("[Shutdown] nerve stop error (non-fatal):", e.message);
    }
  });

  return { cleanupAllChildProcesses };
}

module.exports = { createShutdownOrchestrator };
