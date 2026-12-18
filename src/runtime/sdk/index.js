const logger = require("../logger.js");
/**
 * YOY SDK Runtime — Main Export (the ONLY active AI runtime since PR #82)
 * Replaced and removed: src/runtime/yar/ (all files deleted — dead code cleanup PR #82).
 * External interface: relay.js calls new YAR(opts), yar.run(), yar.updateConfig()
 */

const { SDKAgent } = require("./agent");

class YAR extends SDKAgent {
  constructor(opts = {}) {
    // relay.js passes: { config: yoyConfig, dataDir, memorySystem, toolExecutor, approvalCallback }
    // SDKAgent needs:  flat config at top level
    const yarConfig = opts.config || opts;
    super({
      ...yarConfig,
      dataDir: opts.dataDir || yarConfig.dataDir || "",
      toolExecutor: opts.toolExecutor || null,
      memorySystem: opts.memorySystem || null,
      // [Wave 1 Cleanup] Removed contextManager — relay builds prompt directly
      security: opts.security || yarConfig.security || {},
    });

    // Expose toolExecutor at relay level (relay.js wires onFileSaved callback here)
    this.toolExecutor = opts.toolExecutor || this._buildMinimalExecutor();

    // Re-wire executor AFTER building it (super() called setExecutor too early)
    const { setExecutor } = require("./tools");
    setExecutor(this.toolExecutor, this.dataDir);

    logger.debug("[SDK:YAR] Vercel AI SDK v6 Runtime initialised ✅");
    logger.debug("[SDK:YAR] Providers: Anthropic, OpenAI, Google, Ollama (local)");
    logger.debug(
      "[SDK:YAR] Tools: 58 tools loaded (TIL v2.1) — browser, desktop, system, clipboard, creative, app-control, local AI, case file, voice",
    );

    // ── REMOVED: YOY Free Trial relay init (trial.yoyai.io) — free API-key trial
    // discontinued per Boss directive 2026-11-01. Keyless installs get the provider
    // setup card (provider-setup-response.js) instead of a hidden relay provider.

    // ── YOY App Control harness scan (async, non-blocking) ──
    this._harnessStatus = null;
    setImmediate(async () => {
      try {
        const appCtrl = require("../../yoy-app-control/index");
        const savedPaths = this.config?.appControlPaths || {};
        this._harnessStatus = await appCtrl.scan(savedPaths);
        const available = Object.values(this._harnessStatus)
          .filter((h) => h.available)
          .map((h) => h.id);
        logger.debug(`[SDK:YAR] YOY AppControl scan ✅ — available: ${available.join(", ") || "none"}`);
      } catch (e) {
        logger.debug("[SDK:YAR] YOY AppControl scan skipped:", e.message);
      }

      // ── AppControl Engine — proactive any-software-as-tool system ──────────
      // Discovers installed apps, generates tool wrappers, wires into ToolExecutor.
      // ── AppControl Engine (PR #90 — CLI-first, lazy-load) ────────────────
      // ONE use_app tool in context (~80 tokens) replaces N per-app tools.
      // App context docs loaded on-demand when AI picks a specific app.
      // Gated by security.desktopAutomation — dormant until user enables it.
      try {
        const { AppControlEngine } = require("../../app-control/index");
        const { dynamicRegistry } = require("./dynamic-registry");
        const appControl = new AppControlEngine({ config: this.config });

        await appControl.init(dynamicRegistry);

        // Store for session-start new-app sync
        this._appControl = appControl;
        this._dynamicRegistry = dynamicRegistry;
        // init() returns without initialising when the permissions are off; only
        // a real init blocks the re-init path above (otherwise it could never fire).
        this._initializedAppControl = !!appControl._initialized;

        if (this.toolExecutor && typeof this.toolExecutor.setDynamicRegistry === "function") {
          this.toolExecutor.setDynamicRegistry(dynamicRegistry);
        }
        const { TOOLS_TIER1 } = require("./tools");
        const builtIn = Object.keys(TOOLS_TIER1 || {}).length;
        const dynamic = dynamicRegistry.size();
        logger.debug(`[SDK:YAR] AppControl ✅ — ${builtIn} built-in + ${dynamic} dynamic (use_app umbrella)`);
      } catch (e) {
        logger.debug("[SDK:YAR] AppControl init skipped:", e.message);
      }
    });
  }

  updateConfig(newConfig = {}) {
    const beforePerms = this._appControlPerms();
    super.updateConfig(newConfig);
    // [2026-12-12] App control used to be initialised ONCE, at app launch. A user
    // who enabled "Desktop Automation" + "Software Control" in Settings afterwards
    // had to restart YOY before use_app worked — the toggle looked live but every
    // call silently failed. When either permission just turned ON, re-init now.
    this._syncAppControlOnPermissionChange(beforePerms);
    // REMOVED: trial token activate/deactivate logic — free API-key trial
    // discontinued (Boss directive 2026-11-01). A stale config.trialToken from an
    // old install is inert now (providers.js no longer reads it) — but clear it
    // so it can never resurface in logs or config exports.
    if (this.config?.trialToken) {
      delete this.config.trialToken;
    }
  }

  // The two flags init() gates on, read from the live config.
  _appControlPerms() {
    const sec = (this.config && this.config.security) || {};
    return { desktopAutomation: !!sec.desktopAutomation, appControl: !!sec.appControl };
  }

  // Re-init app control when a permission was just granted. Idempotent: if the
  // engine is already initialised (or the flags are still off) nothing happens.
  _syncAppControlOnPermissionChange(before) {
    try {
      const now = this._appControlPerms();
      const granted = (k) => !before[k] && now[k];
      if (!this._dynamicRegistry || this._initializedAppControl) return false;
      if (!(granted("desktopAutomation") || granted("appControl"))) return false;
      if (this._appControlReinitInFlight) return false;
      this._appControlReinitInFlight = true;
      // The async work is its own promise. setImmediate() returns an Immediate,
      // NOT a Promise - chaining .catch on its return value throws a TypeError.
      const run = async () => {
        const { AppControlEngine } = require("../../app-control/index");
        const engine = new AppControlEngine({ config: this.config });
        await engine.init(this._dynamicRegistry);
        // init() logs and swallows its own errors and leaves _initialized false —
        // keep the engine that is live now rather than swap in a half-built one.
        if (!engine._initialized) {
          logger.debug("[SDK:YAR] app-control re-init did not complete — engine not swapped in");
          return;
        }
        this._appControl = engine;
        // Flip the guard only once a real init finished, so a second grant is a no-op.
        this._initializedAppControl = true;
        if (this.toolExecutor && typeof this.toolExecutor.setDynamicRegistry === "function") {
          this.toolExecutor.setDynamicRegistry(this._dynamicRegistry);
        }
      };
      setImmediate(() => {
        run()
          .catch((e) => {
            logger.debug("[SDK:YAR] app-control re-init on permission change failed:", e.message);
          })
          .finally(() => {
            this._appControlReinitInFlight = false;
          });
      });
      return true;
    } catch (e) {
      logger.debug("[SDK:YAR] app-control re-init on permission change skipped:", e.message);
      return false;
    }
  }

  /**
   * PR #90 — called at new session start (new day / 4h gap).
   * Detects apps installed since last session, adds them to use_app.
   * Non-blocking — runs in background, won't delay first message.
   */
  syncNewApps() {
    if (!this._appControl || !this._dynamicRegistry) return;
    setImmediate(async () => {
      try {
        await this._appControl.syncSession(this._dynamicRegistry);
        if (this.toolExecutor && typeof this.toolExecutor.setDynamicRegistry === "function") {
          this.toolExecutor.setDynamicRegistry(this._dynamicRegistry);
        }
      } catch (e) {
        logger.debug("[SDK:YAR] syncNewApps error (non-fatal):", e.message);
      }
    });
  }

  _buildMinimalExecutor() {
    return {
      onFileSaved: null,
      execute: async (name) => `[SDK: executor not available for ${name}]`,
      executeTool: async (name) => `[SDK: executor not available for ${name}]`,
    };
  }
}

module.exports = { YAR };
