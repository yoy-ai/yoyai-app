"use strict";
/**
 * One vocabulary for browser and desktop surfaces.
 *
 * The problem this addresses: YOY drives two worlds with two dialects. Browser actions take a CSS selector / text
 * (`webClick`), desktop actions take a role+label (`a11y_click`), and a task that crosses surfaces — "drag the exported
 * file from Finder into the page" — makes the model juggle both and lose track of which element it meant.
 *
 * The reference implementations avoid this by having ONE observation whose elements carry ids, and ONE action that takes
 * an id (browser-use/ claude-cu both do this for the browser; claude-cu's desktop toolset does the same for screens).
 *
 * This module is the contract, deliberately pure:
 *   * a ref names its surface (`b12` = browser element 12, `d7` = desktop element 7);
 *   * observations from any surface render in one line format, so a single list can be handed to the model;
 *   * actions are resolved by ref, so the model never has to re-describe an element it already saw.
 *
 * Wiring (next step): `webObserve` emits `b`-refs, a new `desktopObserve` emits `d`-refs, and `uiAct` dispatches on the
 * prefix. Doing it in this order means the contract is testable before anything is rewired.
 */

const MAX_REF_LINES = 400;

/** @returns {{surface:'browser'|'desktop', id:number}|null} */
function parseRef(ref) {
  const m = /^([bd])(\d+)$/.exec(String(ref == null ? "" : ref).trim());
  if (!m) return null;
  return { surface: m[1] === "b" ? "browser" : "desktop", id: Number(m[2]) };
}

function makeRef(surface, id) {
  const prefix = surface === "browser" ? "b" : surface === "desktop" ? "d" : null;
  if (!prefix) throw new Error(`unknown surface: ${surface}`);
  const n = Number(id);
  if (!Number.isInteger(n) || n < 1) throw new Error(`bad element id: ${id}`);
  return `${prefix}${n}`;
}

/** One observation line, identical whatever surface produced it. */
function formatLine(surface, id, { role = "element", name = "" } = {}) {
  const clean = String(name || "").trim().replace(/\s+/g, " ").slice(0, 80);
  return `- ${role} "${clean}" [${makeRef(surface, id)}]`;
}

/**
 * Merge observations from several surfaces into one list with one budget.
 * @param {Array<{surface:'browser'|'desktop', elements:Array<{id:number, role?:string, name?:string}>}>} observations
 * @param {{maxLines?:number}} [opts]
 */
function mergeObservations(observations, opts = {}) {
  const maxLines = Number.isFinite(opts.maxLines) ? opts.maxLines : MAX_REF_LINES;
  const lines = [];
  let total = 0;
  for (const obs of observations || []) {
    if (!obs || !Array.isArray(obs.elements)) continue;
    for (const el of obs.elements) {
      total += 1;
      if (lines.length >= maxLines) continue; // count everything, show the budget
      lines.push(formatLine(obs.surface, el.id, el));
    }
  }
  return { text: lines.join("\n"), shown: lines.length, total, truncated: total > lines.length };
}

/**
 * Decide which tool an action should call, given a ref. Returning the target rather than executing keeps this testable and
 * keeps the side effects in the existing, audited tools.
 */
function resolveAction(ref, action) {
  const parsed = parseRef(ref);
  if (!parsed) return { ok: false, error: `not a surface ref: ${ref}` };
  const verb = String(action || "click").toLowerCase();
  const tool =
    parsed.surface === "browser"
      ? { click: "webClickRef", type: "webClickRef", observe: "webObserve" }[verb]
      // `a11y_type` is not an implemented tool (r14 caught it as a ghost): native typing goes through
      // fill_field, which takes the element label rather than a ref.
      : { click: "a11y_click", type: "fill_field", observe: "a11y_snapshot" }[verb];
  if (!tool) return { ok: false, error: `unsupported action "${verb}" on ${parsed.surface}` };
  return { ok: true, surface: parsed.surface, id: parsed.id, tool };
}


/**
 * One result shape for automation actions.
 *
 * Today a browser tool may return `{ok:false,error}`, a legacy one may return `{success:false}`, the tool-state barrier may
 * hand back a prefixed error STRING, and a few throw. The model then has to interpret four shapes before it can decide
 * whether the click landed — and "did it land?" is exactly the question that must never be ambiguous.
 *
 * `success: true` is the only positive signal (same rule as the commit barrier): a result with an `error` and no explicit
 * success is a failure, never a pass.
 */
function normalizeResult(raw) {
  if (raw === null || raw === undefined) return { ok: false, error: "no result" };
  if (typeof raw === "string") {
    const s = raw.trim();
    if (!s) return { ok: false, error: "empty result" };
    if (/^(❌|\[Tool .*: executor)/.test(s)) return { ok: false, error: s.slice(0, 300), raw };
    return { ok: true, raw };
  }
  if (typeof raw !== "object") return { ok: true, raw };
  if (raw.success === true) return { ok: true, raw };
  if (raw.success === false || raw.ok === false) {
    return { ok: false, error: String(raw.error || raw.message || "action failed").slice(0, 300), raw };
  }
  if (raw.error && raw.ok !== true) {
    return { ok: false, error: String(raw.error).slice(0, 300), raw };
  }
  return { ok: true, raw };
}

module.exports = { parseRef, makeRef, formatLine, mergeObservations, resolveAction, normalizeResult, MAX_REF_LINES };
