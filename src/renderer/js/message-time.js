// message-time.js — SINGLE OWNER for .message-time labels (debt P1 2026-11-19).
// Two gaps this closes:
// (1) history replay passed msg.timestamp in the `usage` slot of addMessage()
//     where it was silently ignored — every restored bubble showed restore-time
//     ("22:5x" for a 01:10 message), so the panel read as frozen/stale.
// (2) one multi-step turn is ONE bubble: on continuation the visible head must
//     carry the NEWEST step time (STEER 2026-11-19), never the first step's.
// NULL CONTRACT: ts 0/NaN/undefined → render-time now (legacy behaviour kept).

function _normMsgTs(t) {
  if (typeof t === "number") return t > 0 ? t : 0;
  if (typeof t === "string") {
    const p = Date.parse(t);
    return Number.isNaN(p) ? 0 : p;
  }
  return 0;
}

function _fmtMsgTime(ms) {
  return new Date(ms).toLocaleTimeString("en-AU", { hour: "2-digit", minute: "2-digit" });
}

// Set (or replace) the .message-time label on a .message wrapper.
function _applyMsgTime(div, ts) {
  const ms = _normMsgTs(ts) || Date.now();
  const existing = div.querySelector(".message-time");
  const time = existing || document.createElement("div");
  time.className = "message-time";
  time.textContent = _fmtMsgTime(ms);
  time.title = new Date(ms).toLocaleString("en-AU");
  time.dataset.tsMs = String(ms);
  if (!existing) div.appendChild(time);
  return time;
}

// Head shows the newest step: advance an existing label forward, never back.
function _advanceHeadTime(div, ts) {
  const label = div.querySelector(".message-time");
  if (!label) return _applyMsgTime(div, ts);
  const incoming = _normMsgTs(ts) || Date.now();
  const cur = Number(label.dataset.tsMs) || _normMsgTs(label.dataset.tsMs) || 0;
  if (incoming > cur) {
    label.textContent = _fmtMsgTime(incoming);
    label.title = new Date(incoming).toLocaleString("en-AU");
    label.dataset.tsMs = String(incoming);
  }
  return label;
}

if (typeof window !== "undefined") {
  window._normMsgTs = _normMsgTs;
  window._fmtMsgTime = _fmtMsgTime;
  window._applyMsgTime = _applyMsgTime;
  window._advanceHeadTime = _advanceHeadTime;
}
if (typeof module !== "undefined" && module.exports) {
  module.exports = { _normMsgTs, _fmtMsgTime, _applyMsgTime, _advanceHeadTime };
}
