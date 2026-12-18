"use strict";

/**
 * model-text-sanitize.js — orphan-surrogate sweep for everything a model request carries.
 *
 * Defect (fleet incident 2026-12-15/16, Fay): a character-count truncation upstream cut an
 * emoji in half, leaving an orphan UTF-16 surrogate in the assembled system prompt
 * (`messages[0].content`, i.e. the system message). JSON.stringify escapes it as `\ud83d`,
 * which is valid JSON but not a Unicode scalar — DeepSeek's strict parser rejects the WHOLE
 * request with 400 "lone leading surrogate in hex escape". Three turns in a row
 * (22:37, 22:37, 01:37) died this way and the user got no reply and no error.
 *
 * Same defect class, same owner rule as memory-dci-pure/summarizer.js (`stripSurrogates`,
 * fix 2026-09-24) — but that fix only guarded the summarizer path. This module is the
 * owner for the MAIN chat request:
 *   - system prompt      → sanitizeModelText() at assembly (system-prompt-assembly.js)
 *   - step messages      → sweepPrepareStepOutput() on every prepareStep result
 *                          (run-inner-prepare-step.js) — tool output is the likeliest source
 *   - quality-gate call  → quality-gate-runner.js
 *
 * Rules:
 *   - Valid surrogate PAIRS (real emoji) are KEPT — only orphans become U+FFFD.
 *   - Structural sharing: a string/object that has nothing to fix is returned AS THE SAME
 *     REFERENCE, so a clean turn is byte-identical to before (prompt cache, pins, identity
 *     checks all untouched) and nothing is ever mutated in place.
 *   - Binary payloads (Uint8Array/Buffer/ArrayBuffer), class instances and non-string
 *     leaves are passed through untouched.
 */

const _HAS_SURROGATE_UNIT = /[\uD800-\uDFFF]/;

/**
 * @param {unknown} s
 * @returns {unknown} the same string when clean, otherwise a copy with orphans → U+FFFD
 */
function sanitizeModelText(s) {
  if (typeof s !== "string" || s.length === 0 || !_HAS_SURROGATE_UNIT.test(s)) return s;
  return s.replace(/[\uD800-\uDFFF]/gu, (ch) => {
    const cp = ch.codePointAt(0);
    return cp >= 0x10000 ? ch : "\uFFFD"; // keep valid pairs, replace orphans
  });
}

function _isOpaque(v) {
  if (typeof v.pipe === "function") return true; // streams
  if (typeof ArrayBuffer === "function" && v instanceof ArrayBuffer) return true;
  if (typeof Uint8Array === "function" && v instanceof Uint8Array) return true;
  if (typeof Buffer === "function" && Buffer.isBuffer(v)) return true;
  if (v instanceof Date || v instanceof RegExp || v instanceof Error) return true;
  if (typeof Promise === "function" && v instanceof Promise) return true;
  return false;
}

/**
 * Deep sweep over plain arrays/objects (AI SDK ModelMessage parts, tool inputs/outputs).
 * @returns {unknown} the same reference when nothing changed, otherwise a changed copy
 */
function sanitizeDeep(value, depth) {
  if (typeof value === "string") return sanitizeModelText(value);
  if (!value || typeof value !== "object") return value;
  if ((depth || 0) > 32 || _isOpaque(value)) return value;

  if (Array.isArray(value)) {
    let out = null;
    for (let i = 0; i < value.length; i++) {
      const next = sanitizeDeep(value[i], (depth || 0) + 1);
      if (next !== value[i] && !out) out = value.slice();
      if (out) out[i] = next;
    }
    return out || value;
  }

  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value; // class instance: not ours

  let out = null;
  for (const k of Object.keys(value)) {
    const next = sanitizeDeep(value[k], (depth || 0) + 1);
    if (next !== value[k] && !out) out = { ...value };
    if (out) out[k] = next;
  }
  return out || value;
}

/** ModelMessage[] (or any array) — same reference when clean. */
function sanitizeModelMessages(list) {
  return sanitizeDeep(list, 0);
}

/**
 * Sweep a prepareStep result. The SDK replaces the step input with whatever prepareStep
 * returns, so this is the choke point for every step's messages.
 *   - `out` has messages → sweep them, keep every other key (tools, system) intact.
 *   - `out` is undefined/empty (step 0 has no nudge) → sweep the INCOMING step messages and
 *     only hand back `{ messages }` when something actually had to change.
 *   - `out.system` (string) is swept as well (the threshold "strip" branch returns one).
 * @param {{messages?: unknown[]}|undefined} stepInput  the SDK's prepareStep argument
 * @param {object|undefined} out                       what the nudges/guard produced
 */
function sweepPrepareStepOutput(stepInput, out) {
  let result = out;
  if (out && typeof out === "object" && typeof out.system === "string") {
    const cleanSystem = sanitizeModelText(out.system);
    if (cleanSystem !== out.system) result = Object.assign({}, out, { system: cleanSystem });
  }
  if (result && Array.isArray(result.messages)) {
    const clean = sanitizeModelMessages(result.messages);
    return clean === result.messages ? result : Object.assign({}, result, { messages: clean });
  }
  const incoming = stepInput && Array.isArray(stepInput.messages) ? stepInput.messages : null;
  if (!incoming) return result;
  const clean = sanitizeModelMessages(incoming);
  return clean === incoming ? result : { messages: clean };
}

module.exports = {
  sanitizeModelText,
  sanitizeModelMessages,
  sanitizeDeep,
  sweepPrepareStepOutput,
};
