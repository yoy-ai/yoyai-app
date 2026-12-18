/**
 * App discovery family — verbatim extraction from app-control/index.js.
 * The scan/load/save methods remain on AppControlEngine; this module only
 * installs the same prototype methods with explicit family dependencies.
 */

const { makeWarnOnce, emsg } = require("../tools/warn-once-owner"); // single owner: bounded warn-once

function applyAppDiscoveryFamily(AppControlEngine, deps = {}) {
  const { APP_SCAN_PATHS, SKIP_APPS, fs, path, logger } = deps;
  // Catch trail -> shared owner (was YOY_DEBUG-gated, so production swallowed every
  // discovery failure); addDiscovered stays a single owner for the .app branch.
  const _warnCaught = makeWarnOnce("AppControl");
  const addDiscovered = (engine, dirPath, name, method) => {
    const appName = name.replace(/\.(app|lnk)$/, "");
    if (engine._discovered.has(appName) || SKIP_APPS.has(appName)) return;
    const info = { appPath: path.join(dirPath, name), appName, ...(method && { method }) };
    engine._discovered.set(appName, info);
  };

  // Single owner for the one-level-deep app scan of a single directory entry.
  // Extracted verbatim from _scanInstalledApps (CC 31 -> bounded): same gates,
  // same catch trail, same addDiscovered owner — behaviour is unchanged.
  const scanEntryForApps = (engine, scanPath, entry) => {
    if (entry.name.endsWith(".app")) {
      addDiscovered(engine, scanPath, entry.name);
    }
    // One level only (.app dirs were handled above); .lnk files never reach
    // here — the isDirectory() gate excludes them, so that branch was dead.
    if (!entry.name.endsWith(".app") && !entry.name.endsWith(".lnk") && !entry.name.startsWith(".")) {
      try {
        const subPath = path.join(scanPath, entry.name);
        for (const subEntry of fs.readdirSync(subPath, { withFileTypes: true })) {
          if (subEntry.isDirectory() && subEntry.name.endsWith(".app")) {
            addDiscovered(engine, subPath, subEntry.name);
          }
        }
      } catch (_) {
        _warnCaught("scan:subdir", "subdir scan failed: " + emsg(_).slice(0, 200));
      }
    }
  };

  AppControlEngine.prototype._scanInstalledApps = async function _scanInstalledApps() {
    const scanPaths = APP_SCAN_PATHS[this.platform] || [];
    for (const scanPath of scanPaths) {
      if (!fs.existsSync(scanPath)) continue;
      try {
        const entries = fs.readdirSync(scanPath, { withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isDirectory()) continue;
          scanEntryForApps(this, scanPath, entry);
        }
      } catch (_) {
        _warnCaught("scan", "scan failed: " + emsg(_).slice(0, 200));
      }
    }
    logger.debug(`[AppControl] Scanned — ${this._discovered.size} apps found`);
  };

  AppControlEngine.prototype._loadSavedDiscovery = function _loadSavedDiscovery() {
    try {
      if (fs.existsSync(this._persistPath)) {
        const data = JSON.parse(fs.readFileSync(this._persistPath, "utf8"));
        return new Set(Object.keys(data.apps || {}));
      }
    } catch (_) {
      _warnCaught("load", "saved discovery load failed: " + emsg(_).slice(0, 200));
    }
    return new Set();
  };

  AppControlEngine.prototype._saveDiscovery = async function _saveDiscovery() {
    try {
      const dir = path.dirname(this._persistPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        this._persistPath,
        JSON.stringify(
          {
            savedAt: Date.now(),
            platform: this.platform,
            apps: Object.fromEntries(
              Array.from(this._discovered.entries()).map(([name, info]) => [
                name,
                this._methods.has(name) ? { ...info, controlMethod: this._methods.get(name) } : info,
              ]),
            ),
          },
          null,
          2,
        ),
        "utf8",
      );
    } catch (_) {
      _warnCaught("save", "discovery persist failed: " + emsg(_).slice(0, 200));
    }
  };
}

module.exports = { applyAppDiscoveryFamily };
