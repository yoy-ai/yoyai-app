// [u243 seam-5] Cross-block call helpers lifted byte-verbatim from index-inline-1.js.
// _channelEchoText: P0 2026-10-28 fix — "[label]: url" is a Markdown LINK
// REFERENCE DEFINITION, so the echo bubble rendered EMPTY; middot separator instead.
// _callIfReady: bounded retry (20 x 100ms) for cross-block call ordering.
function _yoyRegisterCallHelpers() {
// ── Cross-block call helper ──────────────────────────────────────────
// [P0 2026-10-28] Channel-echo bubbles rendered EMPTY for one-word messages.
// Reported on Windows: sending "test" from Telegram produced a blue user bubble
// with no text. The DOM proved the text arrived —
// <div class="message-bubble" data-raw-text="[telegram]: Test"></div> — so the
// loss happened at render time, not in transport.
// Cause: the echo label is composed as "[channel]: text", and a line starting
// with "[label]: url" is a Markdown LINK REFERENCE DEFINITION. marked.parse()
// returns "" for it, so the bubble rendered with zero content. Any single-token
// first word ("test", "hi", "ok") parsed as the URL; "[discord]: hello world"
// survived only because the space made it an invalid destination. Verified:
//   "[telegram]: Test"  -> ""
//   "[telegram] · Test" -> "<p>[telegram] · Test</p>"
// Fix: keep the "[telegram]" tag look but use a middot separator, so no message
// can ever be swallowed by reference-definition parsing. No escape backslash is
// used because data-raw-text (copy / quote / context menu) must stay clean.
function _channelEchoText(label, text) {
  const name = String(label == null ? "" : label).trim() || "[channel]";
  const body = text == null ? "" : String(text);
  return name + " · " + body;
}

function _callIfReady(name, ...args) {
  if (typeof window[name] === "function") {
    window[name](...args);
    return;
  }
  let _t = 0;
  const _iv = setInterval(() => {
    if (typeof window[name] === "function") {
      clearInterval(_iv);
      window[name](...args);
    } else if (++_t > 20) clearInterval(_iv);
  }, 100);
}
  window._channelEchoText = _channelEchoText;
  window._callIfReady = _callIfReady;
}
_yoyRegisterCallHelpers();
