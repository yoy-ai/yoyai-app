"use strict";
// ============================================
// W58 — Labelled parsing for EXTERNAL JSON input
// ============================================
//
// Why this exists:
//   `JSON.parse(x)` on a connector boundary (CLI stdout, HTTP body, LLM output,
//   stored credential blob, zip manifest) throws a bare SyntaxError whose
//   message is just `Unexpected token ... in JSON at position N`.
//   The call site is then indistinguishable from a programming bug, so the real
//   cause (gateway returned HTML, CLI printed a warning line, model truncated
//   its JSON) is lost, and the failure surfaces as a crash instead of a
//   connector error.
//
// Contract:
//   - parseExternalJson(text, label)  -> value, or throws Error with `label`
//     plus a bounded snippet of the offending payload (no secrets: caller
//     passes already-public payloads; snippet is capped at 120 chars).
//   - tryParseExternalJson(text, label) -> { ok, value } | { ok:false, error }
//     never throws; for callers that must degrade instead of fail.
//
// This is NOT a silent catch: every failure still throws (or returns an
// explicit error string) so it stays observable to the caller.

const SNIPPET_MAX = 120;

function _describe(text) {
  let s;
  if (typeof text === "string") s = text;
  else if (Buffer.isBuffer(text)) s = text.toString("utf8");
  else if (text === null || text === undefined) return "<null/undefined>";
  else s = String(text);
  s = s.replace(/\s+/g, " ").trim();
  if (!s) return "<empty>";
  return s.length > SNIPPET_MAX ? s.slice(0, SNIPPET_MAX) + "…" : s;
}

/**
 * Parse a JSON payload that came from outside this process.
 * @param {string|Buffer} text raw payload
 * @param {string} label short provenance tag, e.g. "vision-client:openai"
 * @returns {*} parsed value
 * @throws {Error} labelled error when the payload is empty or not JSON
 */
function parseExternalJson(text, label) {
  const tag = label || "external-json";
  if (typeof text !== "string" && !Buffer.isBuffer(text)) {
    // Already-parsed objects are a caller bug, not a payload problem — be loud.
    throw new Error(`[${tag}] expected a JSON string/Buffer, got ${typeof text}`);
  }
  const raw = Buffer.isBuffer(text) ? text.toString("utf8") : text;
  if (!raw.trim()) {
    throw new Error(`[${tag}] empty payload — expected JSON`);
  }
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw new Error(`[${tag}] invalid JSON (${e.message}) — payload starts: ${_describe(raw)}`);
  }
}

/**
 * Non-throwing variant. Returns an explicit result object; never swallows.
 * @param {string|Buffer} text
 * @param {string} label
 * @returns {{ok:true,value:*}|{ok:false,error:string}}
 */
function tryParseExternalJson(text, label) {
  try {
    return { ok: true, value: parseExternalJson(text, label) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

module.exports = { parseExternalJson, tryParseExternalJson };
