// esc-html.js — SINGLE OWNER for renderer HTML-entity escaping (debt 2026-11-19,
// row59 family): replaces 3 diverged hand-copies in account.js, tts-speak-functions.js
// and rich-card-add-family.js; rich-card omitted ' -> &#39; (single-quoted attribute
// breakout = XSS). NULL CONTRACT: null/undefined -> ""; 0/false -> "0"/"false".
function _escHtml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
window._escHtml = _escHtml;
