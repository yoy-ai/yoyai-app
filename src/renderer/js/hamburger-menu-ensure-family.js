/**
 * Hamburger Menu — ensure/build family (extracted from hamburger-menu.js _ensure, AME L2 C668).
 *
 * ZERO BEHAVIOUR CHANGE: the build() body below is byte-identical to the pre-cut
 * host blob (sha256 5158f69d2e8808b974ec125a78757c63967fdf1cce042cddb867a85597c58295).
 * Factory deps are explicit: (MENU_ID, _bindDismiss, _bindStatus, _el); the built
 * element is RETURNED to the host, which memoises it in its closure variable.
 * Load contract: this file loads immediately after hamburger-menu.js (defer order).
 */
(function () {
  "use strict";

  function build(MENU_ID, _bindDismiss, _bindStatus, _el) {
    if (_el) return _el;
    _el = document.createElement("div");
    _el.id = MENU_ID;
    _el.setAttribute("role", "menu");
    // Full-height panel (Boss v3: menu stretches to match app height; topics scroll inside)
    _el.style.cssText = [
      "position:fixed",
      "top:52px",
      "left:8px",
      "bottom:14px",
      "width:284px",
      "display:none",
      "flex-direction:column",
      "background:var(--white,#fff)",
      "border:1px solid var(--border,#e2e8f0)",
      "border-radius:12px",
      "box-shadow:0 12px 40px rgba(15,23,42,.18)",
      "z-index:9999",
      "font-family:inherit",
      "overflow:hidden",
    ].join(";");
    document.body.appendChild(_el);
    _bindDismiss();
    _bindStatus();
    return _el;
  }

  window.HMEnsure = { build };
})();
