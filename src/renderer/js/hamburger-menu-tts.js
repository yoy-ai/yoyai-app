/**
 * Hamburger Menu — TTS sync family (extracted from hamburger-menu.js, AME L2 knife).
 *
 * ZERO BEHAVIOUR CHANGE: the function body is byte-verbatim from the host.
 * Loaded after hamburger-menu.js; the host resolves this family at call time.
 */
(function () {
  "use strict";

  function _syncTTS() {
    const row = document.getElementById("hm-tts-row");
    if (!row) return;
    const btn = document.getElementById("tts-toggle-btn");
    const on = !!(btn && btn.title && btn.title.indexOf("ON") !== -1);
    const icon = row.querySelector("span");
    if (icon) icon.textContent = on ? "🔊" : "🔇";
    const txt = row.querySelector("div div");
    if (txt) txt.textContent = "Voice (TTS) — " + (on ? "ON" : "OFF");
  }

  window.HMMenuTTS = { sync: _syncTTS };
})();
