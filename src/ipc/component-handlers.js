/**
 * component-handlers.js — IPC surface for Settings → Components
 * ─────────────────────────────────────────────────────────────────────────────
 * Boss directive 2026-11-29: the installer no longer bundles third-party
 * binaries. The renderer lists what is recommended, states licence/size/source,
 * and the USER presses Install — nothing here runs on its own.
 *
 * Channels:
 *   components.list            → [{id,name,license,publisher,sizeLabel,status,...}]
 *   components.install         → {ok, installPath, sha256} | {ok:false, error}
 *   components.verify          → {ok, reason?}
 *   components.repair          → {ok, repaired, componentId, ...}
 *   components.remove          → {ok, removed}
 *   components.missingMessage  → plain-language string for a runtime-degraded feature
 *
 * Progress is pushed as "components.installProgress" events so a 1.5GB model
 * download is never a frozen dialog.
 */

const path = require("path");

let _manager = null;

function _getManager(deps) {
  if (_manager) return _manager;
  const { createComponentManager } = require("../runtime/components/component-manager");
  const dataDir = deps && typeof deps.getDataDir === "function" ? deps.getDataDir() : null;
  if (!dataDir || typeof dataDir !== "string") throw new Error("component-handlers: data directory unavailable");
  _manager = createComponentManager({ dataDir, logger: console });
  return _manager;
}

/** Test hook: forget the cached manager (after a data dir change). */
function _resetForTest() {
  _manager = null;
}

/**
 * Test hook: inject a manager stub (additive impl seam — the repo convention
 * for CJS modules, same as _resetForTest above; vi.mock cannot reach the
 * dynamic require inside _getManager under the vitest ESM runner). Production
 * never calls this; tests use it to assert IPC delegation without network.
 */
function _setManagerForTest(mgr) {
  _manager = mgr || null;
}

/** Error → serialisable envelope. The renderer shows error.userMessage verbatim. */
function _fail(e) {
  return {
    ok: false,
    code: (e && e.code) || "COMPONENT_ERROR",
    error: (e && e.message) || String(e),
    userMessage: (e && e.userMessage) || (e && e.message) || "Component operation failed.",
  };
}

function _validId(id) {
  return typeof id === "string" && /^[a-z0-9][a-z0-9-]{0,40}$/.test(id);
}

/**
 * @param {import("electron").IpcMain} ipcMain
 * @param {{getDataDir: () => string}} deps
 */
function registerComponentHandlers(ipcMain, deps) {
  ipcMain.handle("components.list", async () => {
    try {
      return { ok: true, components: _getManager(deps).list() };
    } catch (e) {
      return _fail(e);
    }
  });

  ipcMain.handle("components.install", async (event, payload) => {
    const id = payload && payload.id;
    if (!_validId(id)) return { ok: false, code: "BAD_REQUEST", error: "invalid component id" };
    try {
      const mgr = _getManager(deps);
      let lastEmit = 0;
      const result = await mgr.install(id, {
        onProgress: (done, total, pct) => {
          // Throttle: a 1.5GB download emits thousands of chunks; the UI only
          // needs ~2 updates per second.
          const now = Date.now();
          if (pct !== 100 && now - lastEmit < 400) return;
          lastEmit = now;
          try {
            event.sender.send("components.installProgress", { id, done, total, pct });
          } catch (e) {
            // Window closed mid-download is not an install failure.
            console.warn?.(`[components] progress emit skipped: ${(e && e.message) || e}`);
          }
        },
      });

      // [installer-deps 2026-12-05] Fresh-Mac contract (Boss directive
      // 2026-12-05): pressing Install on python-runtime must make every
      // Python-backed feature work — not on the next boot. python-resolver
      // now prefers this component interpreter, so bootstrap the venv
      // immediately in the background; a failure defers to the next boot's
      // silentInstall retry (installerComplete is only persisted once the
      // venv exists).
      if (id === "python-runtime" && result && result.ok) {
        try {
          const { installVenv } = require("../installer/tier1");
          if (typeof installVenv === "function") {
            installVenv((msg) => console.info(`[components:python-runtime] ${msg}`)).catch((e) =>
              console.warn(
                `[components:python-runtime] venv bootstrap deferred to next boot: ${(e && e.message) || e}`,
              ),
            );
          }
        } catch (e) {
          console.warn(`[components:python-runtime] venv retrigger unavailable: ${(e && e.message) || e}`);
        }
      }

      return { ok: true, ...result };
    } catch (e) {
      return _fail(e);
    }
  });

  ipcMain.handle("components.verify", async (_event, payload) => {
    const id = payload && payload.id;
    if (!_validId(id)) return { ok: false, code: "BAD_REQUEST", error: "invalid component id" };
    try {
      return _getManager(deps).verify(id);
    } catch (e) {
      return _fail(e);
    }
  });

  // [components-repair-ipc-reachability 2026-11-30] one-click repair surface —
  // the manager gained repair() in #4812, but nothing exposed it: verify-only
  // IPC left a user who deleted/corrupted a component reading logs to recover.
  // Same error contract as verify: clean envelope, never success-after-catch.
  ipcMain.handle("components.repair", async (_event, payload) => {
    const id = payload && payload.id;
    if (!_validId(id)) return { ok: false, code: "BAD_REQUEST", error: "invalid component id" };
    try {
      return await _getManager(deps).repair(id);
    } catch (e) {
      return _fail(e);
    }
  });

  ipcMain.handle("components.remove", async (_event, payload) => {
    const id = payload && payload.id;
    if (!_validId(id)) return { ok: false, code: "BAD_REQUEST", error: "invalid component id" };
    try {
      return _getManager(deps).remove(id);
    } catch (e) {
      return _fail(e);
    }
  });

  ipcMain.handle("components.missingMessage", async (_event, payload) => {
    const id = payload && payload.id;
    if (!_validId(id)) return { ok: false, error: "invalid component id" };
    try {
      const mgr = _getManager(deps);
      const err = mgr.missing(id);
      return {
        ok: true,
        id,
        message: err.userMessage,
        license: err.license,
        sizeLabel: err.sizeLabel,
        publisher: err.publisher,
        action: err.action,
      };
    } catch (e) {
      return _fail(e);
    }
  });

  ipcMain.handle("components.installDir", async () => {
    try {
      return { ok: true, dir: path.join(deps.getDataDir(), "components") };
    } catch (e) {
      return _fail(e);
    }
  });
}

module.exports = { registerComponentHandlers, _resetForTest, _setManagerForTest };
