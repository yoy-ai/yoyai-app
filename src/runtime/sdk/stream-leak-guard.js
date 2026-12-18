/**
 * [AME C272] Pre-emptive stream leak guard — extracted verbatim from
 * agent.js _runInner (original 2026-09-24, mirrors relay.js 2acb3ca5; W1 2026-10-20).
 *
 * The desktop streaming path forwards raw chunks via onStream() with no
 * leak protection — an echoed internal-memory block painted straight into
 * the user's bubble until _sanitizeResponse() stripped it at save time
 * (visible race window; worst on slow streams e.g. DeepSeek). Wrap
 * onStream ONCE at the top of the run so EVERY downstream forward site
 * (text-delta loop, verify-loop onChunk, cascade retry pass-through) is
 * covered by a single choke point with pre-emptive hold + full suppress.
 */
"use strict";

function wrapOnStreamLeakGuard(onStream) {
  const _userOnStream = onStream;
  // W1 (2026-10-20) — SINGLE marker registry (src/runtime/leak-markers.js).
  // Before this the hold list knew only 5 memory prefixes. A provider that
  // streams tool-call markup as plain `content` (DSML / <tool_call> / antml)
  // therefore painted the raw block straight into the chatroom — the
  // sanitize-tool-markup stripper only cleaned it at SAVE time, one frame
  // too late. holdPrefixes() returns the union of memory markers + every
  // tool-markup dialect, so a split marker is now HELD, never forwarded.
  const _leakMarkers = require("../leak-markers");
  const _LEAK_OPEN = _leakMarkers.LEAK_OPEN;
  const _LEAK_PREFIXES = _leakMarkers.holdPrefixes();
  let _acc = "";
  let _suppressed = false;
  let _holdBuf = "";
  const _tailIsPartialPrefix = (acc) => {
    if (!acc) return false;
    const tail = acc.length > 160 ? acc.slice(-160) : acc;
    for (const p of _LEAK_PREFIXES) {
      if (tail.includes(p)) return true;
      const n = Math.min(p.length, tail.length);
      for (let i = n; i >= 3; i--) {
        if (tail.endsWith(p.slice(0, i))) return true;
      }
    }
    return false;
  };
  onStream = (chunk) => {
    try {
      if (chunk === null) {
        _userOnStream(null);
        return;
      }
      if (typeof chunk !== "string" || chunk.length === 0) return;
      if (_suppressed) return; // inside an echoed internal block — drop
      _acc += chunk;
      if (_acc.includes(_LEAK_OPEN) || _LEAK_PREFIXES.some((p) => _acc.includes(p))) {
        _suppressed = true; // confirmed echo — drop this and all future chunks
        return;
      }
      if (_tailIsPartialPrefix(_acc)) {
        _holdBuf += chunk;
        return;
      } // possible marker start — hold
      if (_holdBuf) {
        _userOnStream(_holdBuf + chunk);
        _holdBuf = "";
        return;
      } // prefix broke — flush held text
      _userOnStream(chunk);
    } catch (e) {
      console.debug("[stream-guard] swallowed:", e && e.message);
      /* stream wrapper must never break the run */
    }
  };
  return onStream;
}

module.exports = { wrapOnStreamLeakGuard };
