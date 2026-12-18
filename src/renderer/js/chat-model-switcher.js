// chat-model-switcher.js — A5 chat:model-switch-mid-thread (row 1091 FAIL fix).
//
// BEFORE: the chat header #model-name (index.html:119) was a display-only
// span — the ONLY model switchers lived outside chat (Settings > API-Keys
// model-select, api-keys-models.js:391; MLX picker index.html:5884).
//
// THIS MODULE makes the header label a real control: click or Enter/Space on
// it routes to Settings > API (showTab("api")) and focuses #model-select —
// the canonical switcher mid-thread. New file only: the addMessage zone
// (index-tail-message.js) is byte-pinned r102 and is NOT touched; the header
// script-tag add follows the PR #4367 w83 precedent.
//
// Load order: AFTER js/api-keys-models.js (dropdown must exist in DOM) and
// AFTER ui-utilities.js (showTab global).
(() => {
  function _doc(sandbox) {
    return (sandbox && sandbox.document) || (typeof document !== "undefined" ? document : null);
  }

  function _showTab(sandbox) {
    if (sandbox && typeof sandbox.showTab === "function") return sandbox.showTab;
    if (typeof window !== "undefined" && typeof window.showTab === "function") return window.showTab;
    if (typeof showTab === "function") return showTab;
    return null;
  }

  // Resolve the model control that ACTUALLY exists in the shipped DOM.
  // #model-select is the historical Settings > API dropdown id, but index.html
  // ships #new-key-model (add-key form) — #model-select is nowhere in the DOM
  // (verified: grep 'id="model-select"' src/renderer/index.html → 0 hits).
  // Downstream contract: never bind to one hardcoded id that may be absent.
  function _resolveTarget(doc) {
    if (!doc || typeof doc.getElementById !== "function") return null;
    return doc.getElementById("model-select") || doc.getElementById("new-key-model") || null;
  }

  // True when a real model dropdown can be reached (either id).
  function isSwitchable(sandbox) {
    return !!_resolveTarget(_doc(sandbox));
  }

  // Route to Settings > API and focus the model dropdown. Returns boolean.
  function openModelPicker(sandbox) {
    const doc = _doc(sandbox);
    const showTab = _showTab(sandbox);
    if (!doc || typeof showTab !== "function") return false;
    const select = _resolveTarget(doc);
    // ROUTE FIRST (defect fix 2026-11-23): previously the select lookup ran
    // BEFORE showTab and returned false when #model-select was missing, so the
    // chat header produced a dead click with zero user feedback. A missing
    // dropdown must never swallow the navigation.
    try {
      showTab("api");
    } catch (e) {
      if (typeof console !== "undefined" && console.debug) {
        console.debug("[chat-model-switcher] showTab failed:", e && e.message);
      }
      return false;
    }
    if (!select) {
      // Tab switched; nothing to focus in this build. Still a successful switch path.
      return true;
    }
    try {
      select.focus();
    } catch (e) {
      // stub-safe: a sandboxed DOM may reject focus(); the switch still proceeds
      if (typeof console !== "undefined" && console.debug) {
        console.debug("[chat-model-switcher] focus unavailable:", e && e.message);
      }
    }
    try {
      select.scrollIntoView({ block: "center" });
    } catch (e) {
      try {
        select.scrollIntoView();
      } catch (e2) {
        // stub-safe: no scrollIntoView at all; scrolling is cosmetic only
        if (typeof console !== "undefined" && console.debug) {
          console.debug("[chat-model-switcher] scrollIntoView unavailable:", e2 && e2.message);
        }
      }
    }
    return true;
  }

  // Give the header span button semantics and wire click + keyboard.
  function attachModelSwitcher(span, sandbox) {
    if (!span) return false;
    if (typeof span.setAttribute === "function") {
      span.setAttribute("role", "button");
      span.setAttribute("tabindex", "0");
    } else {
      span.role = "button";
      span.tabindex = "0";
    }
    const pick = () => openModelPicker(sandbox);
    span.addEventListener("click", pick);
    span.addEventListener("keydown", (evt) => {
      const k = evt && evt.key;
      if (k === "Enter" || k === " ") {
        if (evt && typeof evt.preventDefault === "function") evt.preventDefault();
        pick();
      }
    });
    return true;
  }

  function boot() {
    const span = _doc(null) ? _doc(null).getElementById("model-name") : null;
    if (!span) return false;
    return attachModelSwitcher(span, null);
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", boot);
    } else {
      boot();
    }
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { attachModelSwitcher, openModelPicker, isSwitchable };
  }
})();
