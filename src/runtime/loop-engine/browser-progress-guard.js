/**
 * browser-progress-guard.js — [2026-12-24 LANE-WORKFLOW, Boss directive]
 *
 * The repeat-guard only catches the SAME tool+args failing identically. Real
 * browsing loops look different: screenshot → click → screenshot → click …,
 * every call a brand-new fingerprint, the page state never changing. The agent
 * burns rounds and (worse) may open another tab/browser to "fix" the stall.
 *
 * This guard watches PAGE STATE rather than call shape: every observe tool
 * result (web_get_text / web_get_page_representation / web_screenshot /
 * web_agent_screenshot / web_agent_status …) is reduced to a signature
 * (url + title + body length + body hash). Consecutive identical signatures =
 * no progress:
 *   streak 2 → advisory whisper appended to the result
 *   streak ≥3 → the next identical observe call is BLOCKED with a directive to
 *               change strategy (different tool/args, go back, re-plan)
 *
 * Zero dependencies, never throws, fail-open. Resets when the signature changes,
 * when the state is older than STALE_MS, or on reset().
 */
"use strict";

const OBSERVE_TOOLS = new Set([
  "web_get_text",
  "web_get_html",
  "web_get_page_representation",
  "web_screenshot",
  "web_agent_screenshot",
  "web_agent_status",
  "web_agent_extract",
]);

const WHISPER_AT = 2;
const BLOCK_AT = 3;
const STALE_MS = 5 * 60 * 1000;

let _lastSig = null;
let _streak = 0;
let _at = 0;

function _hash(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return h >>> 0;
}

/** Signature for an observe result, or null when the result carries no page state. */
function signatureOf(result) {
  if (!result || typeof result !== "object") return null;
  const url = String(result.url || result.finalUrl || result.currentUrl || "");
  const title = String(result.title || "");
  let body = "";
  for (const k of ["text", "html", "markdown", "representation", "content", "message", "output"]) {
    const v = result[k];
    if (typeof v === "string" && v.length > 0) {
      body = v;
      break;
    }
  }
  if (!url && !title && !body) return null;
  return url + "|" + title + "|" + body.length + "|" + _hash(body.slice(0, 4000));
}

function _fresh() {
  return _at > 0 && Date.now() - _at < STALE_MS;
}

function reset() {
  _lastSig = null;
  _streak = 0;
  _at = 0;
}

/** Pre-call check: refuse an observe call while the page state is stuck. */
function preCheck(toolName, _args) {
  if (!OBSERVE_TOOLS.has(String(toolName || ""))) return null;
  if (!_fresh() || _streak < BLOCK_AT) return null;
  return {
    success: false,
    blocked: true,
    blockedBy: "browser-no-progress",
    output:
      `⛔ BLOCKED (browser no-progress): the page state has been identical for ${_streak} consecutive ` +
      `observations — "${toolName}" would just read the same page again. ` +
      `Change strategy now: scroll or dismiss a dialog, check whether the last click actually landed ` +
      `(web_agent_status), navigate to a different URL, or stop and report what is blocking the page.`,
  };
}

/** Post-call: update the streak and decorate the result at the whisper threshold. */
function noteResult(toolName, _args, result) {
  try {
    if (!OBSERVE_TOOLS.has(String(toolName || ""))) return result;
    if (!result || typeof result !== "object" || result.success === false) return result;
    const sig = signatureOf(result);
    if (!sig) return result;
    if (_fresh() && sig === _lastSig) _streak += 1;
    else {
      _lastSig = sig;
      _streak = 1;
    }
    _at = Date.now();
    if (_streak >= WHISPER_AT && (result.output || result.message || result.text) !== undefined) {
      const msg =
        _streak >= BLOCK_AT
          ? `\n\n⚠️ browser no-progress: page state unchanged ${_streak}× — the next identical observe ` +
            `call is BLOCKED. Change strategy: dismiss the dialog, scroll, navigate elsewhere, or report the block.`
          : `\n\n⚠️ browser no-progress: page state unchanged ${_streak}× — if the next action still ` +
            `changes nothing, change strategy instead of re-reading the same page.`;
      const out = Object.assign({}, result);
      if (typeof out.output === "string") out.output = out.output + msg;
      else if (typeof out.message === "string") out.message = out.message + msg;
      else out.output = msg.trim();
      return out;
    }
    return result;
  } catch (_) {
    return result; // never fatal
  }
}

module.exports = { preCheck, noteResult, reset, signatureOf, OBSERVE_TOOLS, WHISPER_AT, BLOCK_AT };
