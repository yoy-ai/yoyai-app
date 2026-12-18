// app-description-family.js — use_app list and description methods extracted verbatim from index.js
// The family only reads ToolControlEngine instance state; no hidden module dependencies.

function applyAppDescriptionFamily(AppControlEngine, { logger } = {}) {
  AppControlEngine.prototype._refreshUseAppDescription = function (dynamicRegistry) {
    const appList = this._buildAppList();
    dynamicRegistry.update("use_app", {
      function: { description: this._buildUseAppDescription(appList) },
    });
    logger.debug(`[AppControl] use_app refreshed — ${appList.length} apps`);
  };

  AppControlEngine.prototype._buildAppList = function () {
    return Array.from(this._harnesses.keys()).sort();
  };

  AppControlEngine.prototype._buildUseAppDescription = function (appList) {
    const lines = [
      "Control any app installed on this computer.",
      "",
      "USAGE:",
      '  { "app": "<name>" }                       → See what this app can do',
      '  { "app": "<name>", "action": "<action>" } → Execute an action',
      '  { "app": "list" }                         → List all available apps',
      "",
      'TIP: BROWSER APPS (Chrome/Safari/Edge): use "url" to navigate and "js" to run JavaScript in the page (click, read text, fill forms) — faster and more reliable than pixel automation.',
      "",
      "INSTALLED APPS:",
      appList.length > 0
        ? appList.map((n) => `  • ${n}`).join("\n")
        : "  (none — enable Desktop Automation in Settings → Security)",
    ];
    return lines.join("\n");
  };
}

module.exports = { applyAppDescriptionFamily };
