/**
 * First-run autostart default (2026-12-21, Boss directive).
 *
 * The boss wants YOY to come up when the machine boots — unless the user says
 * otherwise. Before this file the behaviour toggle defaulted to OFF: a fresh
 * install had no `startWithWindows` key and `!!undefined` painted the switch
 * unchecked, so autostart was opt-in by accident.
 *
 * Two things must be true for "default ON" to be honest:
 *   1. the stored preference says true, and
 *   2. the OS login item is actually registered.
 * A checked box alone lies: the login item is only ever set by the behaviour
 * IPC (`app:set-behaviour`), so we push the default there EXACTLY ONCE and
 * record it, so every later boot is a no-op.
 *
 * INVARIANTS
 *   - write-once: an existing `startWithWindows` (true OR false) is never touched
 *   - partial payload is safe: the handler only touches prefs whose key is present
 *   - fail-soft with a bounded diagnostic trail (never a silent catch)
 *   - no direct IPC on load when the key already exists
 */
(function (root) {
  "use strict";

  var KEY = "YOY-app-behaviour";

  var _trailSeen = Object.create(null);
  function _trail(tag, err) {
    if (_trailSeen[tag]) return;
    _trailSeen[tag] = 1;
    var sink = root && root.console;
    if (sink && sink.warn) {
      sink.warn("[renderer:autostart-default:" + tag + "]", (err && err.message) || err);
    }
  }

  function _read(store) {
    var raw = null;
    try {
      raw = store.getItem(KEY);
    } catch (e) {
      _trail("read", e);
      return null;
    }
    if (!raw) return {};
    try {
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (e) {
      _trail("parse", e);
      return {};
    }
  }

  /**
   * @returns {"already-set"|"defaulted"|"no-storage"|"error"}
   */
  function apply(win) {
    var w = win || root;
    var store = w && w.localStorage;
    if (!store) return "no-storage";
    var beh = _read(store);
    if (!beh) return "error";
    if (beh.startWithWindows !== undefined) return "already-set";

    beh.startWithWindows = true;

    var api = w.electronAPI;
    if (api && typeof api.invoke === "function") {
      try {
        var p = api.invoke("app:set-behaviour", { startWithWindows: true });
        if (p && typeof p.catch === "function") {
          p.catch(function (e) {
            _trail("ipc", e);
          });
        }
      } catch (e) {
        _trail("ipc-sync", e);
      }
    } else {
      _trail("no-bridge", "electronAPI.invoke unavailable");
    }

    try {
      store.setItem(KEY, JSON.stringify(beh));
    } catch (e) {
      _trail("write", e);
    }
    return "defaulted";
  }

  var apiOut = { apply: apply, KEY: KEY };
  if (root) root.YOYAutostartDefault = apiOut;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = apiOut;
  }

  // Self-apply on load (defer script: runs after the document is parsed).
  // Guarded so a test can require() the module without side effects.
  if (root && root.document && !root.YOY_AUTOSTART_DEFAULT_NO_AUTO) {
    try {
      apply(root);
    } catch (e) {
      _trail("apply", e);
    }
  }
})(typeof window !== "undefined" ? window : null);
