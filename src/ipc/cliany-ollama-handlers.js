/**
 * CLI-Anything + Ollama IPC Handlers — extracted from main.js (Wave 3)
 * Handles CLI tool execution and local Ollama model management.
 *
 * Dependencies passed in:
 *   { ipcMain, app, checkSecurity, dataDir, getDATA_DIR }
 */
const path = require("path");
const logger = require("../runtime/logger.js");
const { writeFileAtomicSync } = require("../runtime/util/atomic-write");
const boundary = require("../runtime/util/boundary-fs");

const LARGE_MODEL_THRESHOLD_GB = 10;
const LARGE_MODEL_IDLE_MS = 3 * 60 * 1000;

/**
 * Single owner of everything the registrars below share: the app-control
 * binding, the resolved config-file path, and the two async entry points
 * (unload-one-model / resolve-one-harness). Registers no channels.
 *
 * @param {any} app
 * @param {string} dataDir
 * @param {Function} getDATA_DIR
 */
function _createCliAnyContext(app, dataDir, getDATA_DIR) {
  const appCtrl = require("../yoy-app-control");
  const resolveDataDir = () => (typeof getDATA_DIR === "function" ? getDATA_DIR() : dataDir) || app.getPath("userData");
  let CLIANY_CFG_FILE;
  try { CLIANY_CFG_FILE = path.join(resolveDataDir(), "yoy-app-control.json"); } catch { CLIANY_CFG_FILE = path.join(app.getPath("userData"), "yoy-app-control.json"); }

  function loadCliAnyCfg() {
    try { return JSON.parse(boundary.read(CLIANY_CFG_FILE, "utf8")); }
    catch { return {}; }
  }
  function saveCliAnyCfg(cfg) {
    try { writeFileAtomicSync(CLIANY_CFG_FILE, JSON.stringify(cfg, null, 2)); /* atomic [ame port 2026-11-01] */ }
    catch (e) { console.error("[cliany] saveCliAnyCfg error:", e.message); }
  }

  // Both eviction sites hand-copied this POST (unloadAll + watchdog); log-only, never throws.
  const unloadViaKeepAlive = (model) => appCtrl
    .callOllama("/api/generate", { model, prompt: "", keep_alive: "0", stream: false }, 8000)
    .catch((e) => logger.debug(`[OllamaVRAM] unload ${model} failed: ${String(e?.message ?? e).slice(0, 200)}`));
  // cliany.execute + cliany.writeTempAndRun hand-copied this load-scan-pick block.
  const resolveHarness = async (name) => (await appCtrl.scan(loadCliAnyCfg().paths || {}))[name];

  return { appCtrl, loadCliAnyCfg, saveCliAnyCfg, unloadViaKeepAlive, resolveHarness };
}

/**
 * cliany.* — exactly six channels. Source order is a pinned contract
 * (cliany-ollama-handlers-ipc-smoke.test.js).
 *
 * @param {import("electron").IpcMain} ipcMain
 * @param {Function} checkSecurity
 * @param {ReturnType<typeof _createCliAnyContext>} ctx
 */
function _registerCliAnyHandlers(ipcMain, checkSecurity, ctx) {
  // ── CLI-Anything handlers ──────────────────────────────────────────────────
  ipcMain.handle("cliany.scan", async () => {
    if (!checkSecurity("appControl")) return { ok: false, error: "App Control disabled. Enable in Security settings." };
    const cfg = ctx.loadCliAnyCfg();
    const results = await ctx.appCtrl.scan(cfg.paths || {});
    return results;
  });

  ipcMain.handle("cliany.execute", async (e, { harness, args, timeoutMs }) => {
    if (!checkSecurity("appControl")) return { ok: false, error: "App Control disabled. Enable in Security settings." };
    const h = await ctx.resolveHarness(harness);
    if (!h?.available) return { ok: false, error: `${harness} not available on this machine` };
    return await ctx.appCtrl.executeHarness(h.path, args, timeoutMs || 60000);
  });

  ipcMain.handle("cliany.executePython", async (e, { script, timeoutMs }) => {
    if (!checkSecurity("appControl")) return { ok: false, error: "App Control disabled. Enable in Security settings." };
    return await ctx.appCtrl.executePython(script, timeoutMs || 30000);
  });

  ipcMain.handle("cliany.writeTempAndRun", async (e, { content, ext, harness, argsTemplate, timeoutMs }) => {
    if (!checkSecurity("appControl")) return { ok: false, error: "App Control disabled. Enable in Security settings." };
    const h = await ctx.resolveHarness(harness);
    if (!h?.available) return { ok: false, error: `${harness} not available` };
    return await ctx.appCtrl.writeTempAndRun(content, ext, h.path, argsTemplate, timeoutMs || 30000);
  });

  ipcMain.handle("cliany.getConfig", () => ctx.loadCliAnyCfg());

  ipcMain.handle("cliany.saveConfig", (e, cfg) => {
    ctx.saveCliAnyCfg(cfg);
    return { ok: true };
  });
}

/**
 * ollama.* inference surface — generate / chat / listModels / isRunning.
 *
 * @param {import("electron").IpcMain} ipcMain
 * @param {ReturnType<typeof _createCliAnyContext>} ctx
 */
function _registerOllamaHandlers(ipcMain, ctx) {
  // ── Ollama handlers ────────────────────────────────────────────────────────
  ipcMain.handle("ollama.generate", async (e, { model, prompt, system, stream = false, options = {} }) => {
    const body = { model, prompt, stream, options };
    if (system) body.system = system;
    const result = await ctx.appCtrl.callOllama("/api/generate", body, 120000);
    if (!result.ok) return result;
    return { ok: true, response: result.data.response, model: result.data.model, done: result.data.done };
  });

  ipcMain.handle("ollama.chat", async (e, { model, messages, stream = false, options = {} }) => {
    const result = await ctx.appCtrl.callOllama("/api/chat", { model, messages, stream, options }, 120000);
    if (!result.ok) return result;
    return { ok: true, response: result.data.message?.content, model: result.data.model, done: result.data.done };
  });

  ipcMain.handle("ollama.listModels", async () => {
    const result = await ctx.appCtrl.callOllama("/api/tags", null, 5000);
    if (!result.ok) return { ok: false, models: [], error: result.error };
    return {
      ok: true,
      models: (result.data.models || []).map((m) => ({ name: m.name, size: m.size, modified: m.modified_at })),
    };
  });

  ipcMain.handle("ollama.isRunning", async () => {
    const running = await ctx.appCtrl.isOllamaRunning();
    return { running };
  });
}

/**
 * ollama.* VRAM management — loadedModels / unloadAll / unloadModel.
 * Eviction goes through ctx.unloadViaKeepAlive (the single POST owner).
 *
 * @param {import("electron").IpcMain} ipcMain
 * @param {ReturnType<typeof _createCliAnyContext>} ctx
 */
function _registerOllamaVramHandlers(ipcMain, ctx) {
  // ── Ollama VRAM management ────────────────────────────────────────────────
  ipcMain.handle("ollama.loadedModels", async () => {
    const result = await ctx.appCtrl.callOllama("/api/ps", null, 5000);
    if (!result.ok) return { ok: false, models: [] };
    return { ok: true, models: result.data.models || [] };
  });

  ipcMain.handle("ollama.unloadAll", async () => {
    try {
      const ps = await ctx.appCtrl.callOllama("/api/ps", null, 5000);
      const loaded = ps.data?.models || [];
      if (!loaded.length) return { ok: true, message: "No models loaded — VRAM already free." };
      for (const m of loaded) {
        await ctx.unloadViaKeepAlive(m.name);
      }
      return { ok: true, message: `Unloaded ${loaded.length} models from VRAM.` };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle("ollama.unloadModel", async (e, { model }) => {
    try {
      await ctx.appCtrl.callOllama("/api/generate", { model, prompt: "", keep_alive: "0", stream: false }, 8000);
      return { ok: true, message: `Unloaded ${model} from VRAM.` };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });
}

// ── Auto-unload watchdog: every 3 minutes, force-unload large VLM models ──
// [W1110-A14] Idle clock MUST be seeded at registration, not left at 0.
// With `0` the very first watchdog tick (3 min after boot) computed
// idleMs = Date.now() - 0 (~56 years) and force-unloaded every >=10 GB model
// via keep_alive:"0" — even one the user had just loaded in this session and
// was actively using. `ollama.trackUse` is the only writer of this clock and it
// is emitted from a single preload site (memory-account.js), so any boot /
// window-reload path that does not fire it hit the "idle since 1970" branch.
// Seeding = "last observed use is now": a freshly booted app is idle 0ms, so an
// unload can only happen after a genuine full idle window. The reported sentinel
// semantics ("never observed" is NOT "idle forever") are pinned by
// w1110-a14-ollama-vram-idle-sentinel.test.js.
/**
 * Single owner of the VRAM idle clock, the settle-once guard, the
 * `ollama.trackUse` listener and the 3-minute sweep interval.
 *
 * @param {import("electron").IpcMain} ipcMain
 * @param {ReturnType<typeof _createCliAnyContext>} ctx
 */
function _registerVramWatchdog(ipcMain, ctx) {
  let _lastLocalAIUse = Date.now();
  let _vramSweepBusy = false;

  ipcMain.on("ollama.trackUse", () => {
    _lastLocalAIUse = Date.now();
  });

  const _watchdog = setInterval(async () => {
    // [W1110-A14] Settle-once re-entrancy guard: an async interval callback with
    // no guard stacks sweeps when the body outlives the 3-min period (callOllama
    // /api/ps 3s + N x /api/generate 8s each). Overlapping sweeps re-issue the same
    // keep_alive:"0" unload and can double-unload a model mid-load. Skipping the
    // tick is safe — the next tick re-evaluates the same idle window.
    if (_vramSweepBusy) return;
    _vramSweepBusy = true;
    try {
      if (!(await ctx.appCtrl.isOllamaRunning())) return;
      const ps = await ctx.appCtrl.callOllama("/api/ps", null, 3000);
      const loaded = ps.data?.models || [];
      const now = Date.now();
      const idleMs = now - _lastLocalAIUse;

      for (const m of loaded) {
        const sizeGB = (m.size_vram || m.size || 0) / 1e9;
        if (sizeGB >= LARGE_MODEL_THRESHOLD_GB && idleMs > LARGE_MODEL_IDLE_MS) {
          logger.debug(
            `[OllamaVRAM] Auto-unloading large model: ${m.name} (${sizeGB.toFixed(1)}GB VRAM, idle ${Math.round(idleMs / 60000)}m)`,
          );
          await ctx.unloadViaKeepAlive(m.name);
        }
      }
    } catch (e) { console.warn("[ipc:cliany-ollama-handlers:vram-watchdog]", e); } // silent — background watchdog
    finally { _vramSweepBusy = false; } // [W1110-A14] release AFTER every exit path
  }, LARGE_MODEL_IDLE_MS);
  _watchdog.unref(); // don't block app exit
}

/**
 * @param {import("electron").IpcMain} ipcMain
 * @param {{ app: any, checkSecurity: Function, dataDir: string, getDATA_DIR: Function }} deps
 */
function registerCliAnyOllamaHandlers(ipcMain, { app, checkSecurity, dataDir, getDATA_DIR }) {
  const ctx = _createCliAnyContext(app, dataDir, getDATA_DIR);
  _registerCliAnyHandlers(ipcMain, checkSecurity, ctx);
  _registerOllamaHandlers(ipcMain, ctx);
  _registerOllamaVramHandlers(ipcMain, ctx);
  _registerVramWatchdog(ipcMain, ctx);
}

module.exports = { registerCliAnyOllamaHandlers };
