// ── User preferences prompt injection ── extracted from agent.js _runInner (AME C285, zero behaviour change) ──
// Reads user-preferences.json fresh each turn (3+ confirmed observations) and
// returns a prompt suffix (or ""). The caller appends it AFTER buildSystemPrompt
// so the 3-min prompt cache stays valid. Best-effort: any error → "" (never fatal).
const logger = require("../logger");
const _pathPrefs = require("path");
const { getPath: _getPathPrefs } = require("../paths");
const _fsPrefs = require("fs");

function getUserPrefsInjection(agent) {
  try {
    // [FIX carried from agent.js] path / getPath / fs were never required in the
    // original scope → the confirmed user-preferences block never got appended.
    const _prefsFile = agent.dataDir
      ? _pathPrefs.join(_getPathPrefs("workspace", agent.dataDir), "user-preferences.json")
      : null;
    if (_prefsFile && _fsPrefs.existsSync(_prefsFile)) {
      const _prefs = JSON.parse(_fsPrefs.readFileSync(_prefsFile, "utf8"));
      if (Array.isArray(_prefs.confirmed) && _prefs.confirmed.length > 0) {
        const _lines = _prefs.confirmed
          .slice(0, 12)
          .map((p) => "- " + p.text)
          .join("\n");
        logger.debug("[Prefs] " + _prefs.confirmed.length + " confirmed preferences injected into prompt");
        return "\n\n## USER PREFERENCES (confirmed " + _prefs.confirmed.length + " — obey these)\n" + _lines + "\n";
      }
    }
  } catch (_) {
    /* preferences injection is best-effort, never fatal */
  }
  return "";
}

module.exports = { getUserPrefsInjection };
