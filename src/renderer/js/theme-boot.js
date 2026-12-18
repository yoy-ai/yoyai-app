// theme-boot.js — the missing half of theme persistence (defect #350).
//
// WHY: applyTheme() in index-tail.js writes the CSS variables AND localStorage["YOY-theme"], but nothing ever READS that key
// at startup. So choosing a theme worked until you quit, and the next launch came back on the default — the classic
// "did my settings save?" bug a user hits once and never trusts again. The two halves were simply in different files with
// no owner between them.
//
// This file is deliberately tiny and dependency-free so the boot half can be unit-tested without booting Electron:
//   applyStoredTheme(storage, applyFn) -> the theme key it applied, or null
// and the wiring below runs it as soon as the DOM is usable, before the first paint of user content.
(function () {
  "use strict";

  var KEY = "YOY-theme";

  function applyStoredTheme(storage, applyFn) {
    try {
      var theme = storage && storage.getItem(KEY);
      if (theme && typeof applyFn === "function") {
        applyFn(theme);
        return theme;
      }
    } catch (_e) {
      if (typeof window !== "undefined" && typeof window.yoyWarnOnce === "function")
        window.yoyWarnOnce("theme-boot:storage", _e);
      /* a locked/absent localStorage must not stop the app from rendering */
    }
    return null;
  }

  function boot() {
    if (typeof window === "undefined") return;
    applyStoredTheme(window.localStorage, window.applyTheme);
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { applyStoredTheme: applyStoredTheme, boot: boot, KEY: KEY };
  }
  if (typeof window !== "undefined") {
    window.applyStoredTheme = applyStoredTheme;
    window.__themeBoot = boot;
  }
  if (typeof document !== "undefined") {
    // index-tail.js is loaded at the end of <body>, so DOMContentLoaded may already have fired by the time this runs —
    // a listener alone would silently never fire, which is the same class of bug this file exists to fix.
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
    else boot();
  }
})();
