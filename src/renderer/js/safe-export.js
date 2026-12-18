// ═══════════════════════════════════════════════════════
// SAFE EXPORT — guarded globals for inline handlers
// ═══════════════════════════════════════════════════════
// Prefer `safeExport("fnName", fn)` over raw `window.fnName = fn`.
// Why: raw assignment to an out-of-scope / undefined identifier
// throws a ReferenceError that aborts the ENTIRE remaining script
// and silently kills every later function in that file.
// safeExport takes the NAME as a string, so it can never throw
// that way, and it warns instead of dying when the fn is missing.
(function () {
  "use strict";

  function safeExport(name, fn) {
    if (typeof name !== "string" || !name) {
      console.warn("[YOY safeExport] refused: bad name", name);
      return false;
    }
    if (typeof fn !== "function") {
      console.warn(
        "[YOY safeExport] ⚠️ '" +
          name +
          "' is not a function (got " +
          typeof fn +
          ") — global NOT registered. Check definition scope.",
      );
      return false;
    }
    window[name] = fn;
    return true;
  }

  // Bulk form: safeExportAll({ fnA: fnA, fnB: fnB })
  function safeExportAll(map) {
    if (!map || typeof map !== "object") return 0;
    var ok = 0;
    Object.keys(map).forEach(function (k) {
      if (safeExport(k, map[k])) ok++;
    });
    return ok;
  }

  window.safeExport = safeExport;
  window.safeExportAll = safeExportAll;
})();
