// ime-enter-guard.js — Enter during a CJK composition must not send the message.
//
// WHY (A5 journey chat:ime-enter-does-not-send, re-landed 2026-11-23 12:10 after being reverted for breaking four lineage
// guards). The send handler lives in index-inline-1.js, a file that r96/r97/r99 reverse-map byte-for-byte: adding two lines
// there changed a cc59 anchor and main went red for half an hour. The behaviour is right; the PLACEMENT was wrong.
//
// This file owns the same behaviour from outside the pinned file: a document-level CAPTURE listener runs before the
// element's own keydown handler, so while an IME composition is open we stop the event there. Nothing in the pinned file
// changes, which means nothing in the lineage changes.
//
// Detection is deliberately belt-and-braces because Chromium's two signals disagree across platforms/IMEs:
//   e.isComposing === true   (spec; Chrome ≥ 110)
//   e.keyCode === 229        (legacy; still what several IME bridges emit)
//   e.key === "Process"      (some Android/ChromeOS IMEs)
(function () {
  "use strict";

  function shouldBlockEnter(e) {
    if (!e || typeof e !== "object") return false;
    // "Process" IS the IME commit signal on some platforms — it is not an Enter keydown at all, so it is checked first.
    if (e.key === "Process") return true;
    const isEnter = e.key === "Enter" || e.keyCode === 13 || e.which === 13;
    if (!isEnter) return false;
    return e.isComposing === true || e.keyCode === 229;
  }

  function install(doc) {
    if (!doc || typeof doc.addEventListener !== "function") return false;
    if (doc.__yoyImeEnterGuard) return true; // installed-once: a second boot must not stack listeners
    doc.__yoyImeEnterGuard = true;
    doc.addEventListener(
      "keydown",
      (e) => {
        if (!shouldBlockEnter(e)) return;
        // The element's own handler would send the turn. Stop the event in the capture phase so it never reaches it.
        e.stopPropagation();
        if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
      },
      true,
    );
    return true;
  }

  const api = { shouldBlockEnter: shouldBlockEnter, install: install };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  /* global window, document */
  if (typeof document !== "undefined") install(document);
  if (typeof window !== "undefined") window.__yoyImeEnterGuardShouldBlock = shouldBlockEnter;
})();
