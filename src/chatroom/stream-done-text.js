// stream-done-text.js — boundary owner for stream-done `fullText` (#4281 doctrine-reject rework)
//
// ROOT CAUSE (row 1, P0 src::uat::prompt-size queue): the four stream-done producers
// sent `fullText` exactly as the engine produced it. A non-string body (content-part
// array, tool payload, error object) crossed IPC into the renderer's media-extraction
// helpers and threw "cleanText.replace is not a function" mid-bubble (J14 evidence,
// w1120). #4278 coerced at the renderer sink; #4281 made the coercion's failure path
// a once-per-key console.warn — catch-and-log (doctrine clause c): the symptom was
// hidden and the census count moved with it. This module moves validation to the
// boundary that PRODUCES the value, so the sink's trailing catch-and-log is deleted.
//
// Contract (total, no throw, no logging):
//   string            -> unchanged
//   null / undefined  -> null  (C157b: an empty reply must still flush stream-done
//                       and hit the renderer's no-bubble rescue path — null is the
//                       documented "nothing to render" signal)
//   content-part array [{type:"text",text:"…"},…] -> the text parts joined with "\n"
//   array of strings  -> joined with "\n"
//   other array       -> JSON.stringify
//   object with .text -> that text (single content part)
//   other object      -> JSON.stringify; if that throws (circular) -> String(value)
//   number/boolean/bigint/symbol -> String(value)
//
// Every return value is a string or null — pinned by w1130-stream-done-text-boundary.
"use strict";

function toStreamDoneText(value) {
  if (typeof value === "string") return value;
  if (value == null) return null;
  if (typeof value !== "object") return String(value);
  if (Array.isArray(value)) {
    if (value.every((p) => typeof p === "string")) return value.join("\n");
    const parts = value
      .map((p) => (p && typeof p === "object" && typeof p.text === "string" ? p.text : null))
      .filter((p) => p !== null);
    if (parts.length > 0) return parts.join("\n");
  } else if (typeof value.text === "string") {
    return value.text;
  }
  try {
    return JSON.stringify(value);
  } catch (_circular) {
    // Deterministic total fallback — no log, no swallow-to-empty: String() cannot
    // throw for any value, so this branch always yields a replaceable string.
    return String(value);
  }
}

module.exports = { toStreamDoneText };
