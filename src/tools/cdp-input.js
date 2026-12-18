"use strict";
/**
 * cdp-input.js — TRUSTED input engine (WEAPONS-ARSENAL-v2 P0-W1, 2026-10-23)
 * ─────────────────────────────────────────────────────────────────────────────
 * WHY: Synthetic JS clicks (el.click(), dispatchEvent) have isTrusted=false by
 * spec. Hard targets (admin consoles, React SPAs, anti-bot pages) reject them.
 * CDP's Input domain injects events through the REAL browser input pipeline —
 * the page receives isTrusted=true mouse/key events with default actions.
 * (Verified: blog.crawlex.net 2026-04, dgsj115/cdp-trusted-input; caveat from
 * Browser4 PR#600 — headless-ON-WINDOWS may need DOM-click fallback. We run
 * headed GUI mode, and we STILL fall back gracefully.)
 *
 * DOCTRINE (fail-open): Input unavailable → {ok:false, fallback:"dom"} so the
 * caller can degrade to legacy click. NEVER throw.
 */
const cdpState = require("./cdp-state");

// ── deep query: pierce open shadow roots recursively ───────────────────────
// Injected into the page context. Matches querySelector semantics but walks
// every element's shadowRoot too (Shopify/web-component apps need this).
const DEEP_QUERY_FN = `
(function deepQuery(sel, root) {
  root = root || document;
  var el = null;
  try { el = root.querySelector(sel); } catch (e) { return null; }
  if (el) return el;
  var all = root.querySelectorAll('*');
  for (var i = 0; i < all.length; i++) {
    var sr = all[i].shadowRoot;
    if (sr) { var f = deepQuery(sel, sr); if (f) return f; }
  }
  return null;
})`;

async function _eval(expression) {
  const rt = cdpState.get("_cdpRuntime");
  const r = await rt.evaluate({ expression, returnByValue: true, awaitPromise: false });
  if (r && r.exceptionDetails)
    throw new Error(String((r.exceptionDetails.exception || {}).description || "page eval failed").slice(0, 160));
  return r && r.result ? r.result.value : undefined;
}

// ── [P2-2] bounded verify-oracle window ────────────────────────────────────
const VERIFY_WINDOW_CHARS = 4000;
function _verifyWindow(text) {
  const t = String(text == null ? "" : text);
  if (t.length <= VERIFY_WINDOW_CHARS) return t;
  return t.slice(0, VERIFY_WINDOW_CHARS - 1) + "…";
}

// ── shared primitives — one owner per shape, was 3-7 copies each (debt 2026-11-13)
const FAIL_OPEN = "dom";

/** One truncation owner — every log/result string is bounded here. */
function _clip(v, n) {
  return String(v == null ? "" : v).slice(0, n);
}

/** Fail-open exit: every caught error that may degrade to the DOM lane. */
function _failOpen(e) {
  return { ok: false, error: _clip((e && e.message) || e, 160), fallback: FAIL_OPEN };
}

/** A swallowed error stays observable: one bounded line, no retry, no probe. */
function _logBounded(op, detail) {
  console.warn(`[cdp-input] ${op} degraded: ${_clip((detail && detail.message) || detail, 120)}`);
}

/** One owner for the "deep-query an element, then run page body" expression. */
function _pageQuery(selector, body) {
  return `(() => { ${DEEP_QUERY_FN}; var el = deepQuery(${JSON.stringify(selector)}); ${body} })()`;
}

/** One owner for the mouseEvent payload shape (4 hand-written copies before). */
function _mouse(input, type, x, y, button, buttons, clickCount) {
  return input.dispatchMouseEvent({ type, x: Math.round(x), y: Math.round(y), button, buttons, clickCount });
}

const _sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Resolve element center in viewport coords (scrolls into view first). */
async function _resolveCenter(selector) {
  const raw = await _eval(
    _pageQuery(
      selector,
      `if (!el) return JSON.stringify({ ok:false, reason:"not-found" });
      if (!el.scrollIntoView) return JSON.stringify({ ok:false, reason:"no-scroll" });
      el.scrollIntoView({ block: "center", inline: "center" });
      var r = el.getBoundingClientRect();
      var style = window.getComputedStyle(el);
      if (r.width < 1 || r.height < 1 || style.visibility === "hidden" || style.display === "none")
        return JSON.stringify({ ok:false, reason:"invisible", rect:{x:r.x,y:r.y,w:r.width,h:r.height} });
      return JSON.stringify({ ok:true, x: r.x + r.width/2, y: r.y + r.height/2,
        w:r.width, h:r.height, tag: el.tagName.toLowerCase(),
        text: ((el.innerText||el.value||el.getAttribute&&el.getAttribute('aria-label')||'')+'').replace(/\\s+/g,' ').trim().slice(0,60) });`,
    ),
  );
  try {
    return JSON.parse(raw);
  } catch (e) {
    _logBounded("resolveCenter:parse", e);
    return { ok: false, reason: "eval-parse", raw: _clip(raw, 120) };
  }
}

async function _dispatchMouseSequence(x, y, opts = {}) {
  const input = cdpState.get("_cdpInput");
  if (!input) return { ok: false, fallback: FAIL_OPEN, reason: "no-input-session" };
  const button = opts.button || "left";
  const held = button === "left" ? 1 : button === "right" ? 2 : 4;
  const clickCount = opts.double ? 2 : 1;
  // 1) hover first — many widgets (menus, tooltips) only arm on real hover
  await input.dispatchMouseEvent({ type: "mouseMoved", x: Math.round(x), y: Math.round(y) });
  // 2) press + release — the full ordered sequence pages check for
  //    single: one pair clickCount 1 · double: two pairs clickCount 2
  for (let i = 0; i < clickCount; i++) {
    await _mouse(input, "mousePressed", x, y, button, held, clickCount);
    await _mouse(input, "mouseReleased", x, y, button, 0, clickCount);
  }
  if (opts.settleMs) await _sleep(opts.settleMs);
  return { ok: true, x: Math.round(x), y: Math.round(y), trusted: true, button, double: !!opts.double };
}

/** Cheap page-state snapshot — the oracle for action verification. */
async function _snapshot() {
  try {
    const raw = await _eval(
      `(() => {
        var t = ((document.body && document.body.innerText) || "").replace(/\\s+/g, " ").trim();
        return JSON.stringify({ u: location.href, t: t, n: document.querySelectorAll("*").length });
      })()`,
    );
    const snap = JSON.parse(raw);
    if (snap && typeof snap === "object") snap.t = _verifyWindow(snap.t);
    return snap;
  } catch (e) {
    _logBounded("snapshot", e);
    return null;
  }
}

/**
 * Diff two snapshots. A trusted click that changes NOTHING is a MISS — report it
 * honestly instead of returning success (verifier-first doctrine).
 */
function _diffSnapshots(a, b) {
  if (!a || !b) return { verified: false, reason: "no-snapshot" };
  const urlChanged = a.u !== b.u;
  const textChanged = a.t !== b.t;
  const domChanged = Math.abs((b.n || 0) - (a.n || 0)) > 2;
  return { verified: urlChanged || textChanged || domChanged, urlChanged, textChanged, domChanged };
}

/** One owner for click → settle → verify (shared by both click entry points). */
async function _clickAndVerify(resolver, opts, missWarning) {
  const c = await resolver();
  if (!c.ok) return c;
  const pre = opts.verify ? await _snapshot() : null;
  const res = await _dispatchMouseSequence(c.x, c.y, opts);
  if (!res.ok) return res;
  if (c.tag) {
    res.target = { tag: c.tag, text: c.text };
    res.hint = "trusted CDP input (isTrusted=true)";
  }
  if (opts.verify) {
    await _sleep(opts.verifySettleMs || 500);
    res.verify = _diffSnapshots(pre, await _snapshot());
    if (!res.verify.verified) res.warning = missWarning;
  }
  return res;
}

const MISS_AFTER_RESOLVE =
  "No observable state change after the click (URL/text/DOM unchanged). Treat as a MISS: re-resolve the target (overlay or layout shift?), verify coords, or use click_coords — do NOT assume success.";
const MISS_AT_COORDS =
  "No observable state change at these coordinates. Treat as a MISS: re-read the target rect immediately before pressing (layout shifted?), or the overlay may have eaten the click.";

/** Trusted click by selector (shadow-piercing). */
async function trustedClick(selector, opts = {}) {
  try {
    if (typeof selector !== "string" || !selector.trim()) return { ok: false, reason: "selector-required" };
    return await _clickAndVerify(() => _resolveCenter(selector), opts, MISS_AFTER_RESOLVE);
  } catch (e) {
    return _failOpen(e);
  }
}

/** Trusted click at raw viewport coords (popovers/canvas/verified coords). */
async function trustedClickCoords(x, y, opts = {}) {
  try {
    const nX = Number(x),
      nY = Number(y);
    if (!Number.isFinite(nX) || !Number.isFinite(nY)) return { ok: false, reason: "x-y-required" };
    return await _clickAndVerify(() => ({ ok: true, x: nX, y: nY }), opts, MISS_AT_COORDS);
  } catch (e) {
    return _failOpen(e);
  }
}

/**
 * Trusted typing: focus via trusted click → CDP insertText (IMI-safe, CJK OK).
 * React fallback: native value setter + input event when insertText is ignored.
 */
async function trustedType(selector, text, opts = {}) {
  try {
    if (typeof text !== "string" || !text) return { ok: false, reason: "text-required" };
    const focus = await trustedClick(selector, { settleMs: 120 });
    if (!focus.ok && !focus.fallback) return focus;
    const input = cdpState.get("_cdpInput");
    if (!input) return { ok: false, fallback: FAIL_OPEN, reason: "no-input-session" };
    // clear existing value first unless append
    if (!opts.append) {
      // Clear = Cmd/Ctrl-A + Backspace. el.select() stays (Ctrl-A is emacs
      // line-start on macOS) but its empty catch now reports instead.
      const selected = await _eval(
        _pageQuery(
          selector,
          `if (el.select && el.readOnly === false) { try { el.select(); return "ok"; } catch (e) { return "threw"; } }
          return "no-select";`,
        ),
      );
      if (selected === "threw") _logBounded("trustedType:select", "el.select() threw on a readOnly/hidden input");
      await input.dispatchKeyEvent({ type: "keyDown", key: "a", code: "KeyA", modifiers: 2 });
      await input.dispatchKeyEvent({ type: "keyUp", key: "a", code: "KeyA", modifiers: 2 });
      await input.dispatchKeyEvent({ type: "keyDown", key: "Backspace", code: "Backspace" });
      await input.dispatchKeyEvent({ type: "keyUp", key: "Backspace", code: "Backspace" });
    }
    await input.insertText({ text });
    if (opts.settleMs) await new Promise((r) => setTimeout(r, opts.settleMs));
    // verify the value landed (cheap check, catches React controlled resets)
    const got = await _eval(
      _pageQuery(
        selector,
        `return el ? String(el.value !== undefined ? el.value : (el.innerText||"")).slice(0,200) : null;`,
      ),
    );
    let method = "insertText";
    const landed = typeof got === "string" && got.includes(text.slice(0, Math.min(12, text.length)));
    if (!landed) {
      // React controlled-input rescue: native setter + input event
      const rescue = await _eval(
        _pageQuery(
          selector,
          `if (!el) return "nf";
          var proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          var setter = Object.getOwnPropertyDescriptor(proto, "value").set;
          setter.call(el, ${JSON.stringify(text)});
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
          return "ok";`,
        ),
      );
      method = rescue === "ok" ? "native-setter" : "insertText";
    }
    return { ok: method === "native-setter" || landed, method, value: _clip(got, 120), trusted: true };
  } catch (e) {
    return _failOpen(e);
  }
}

/** Raw key passthrough (Enter/Tab/Escape sequences on focused element). */
async function trustedKeySeq(keys, opts = {}) {
  try {
    if (!Array.isArray(keys) || !keys.length) return { ok: false, reason: "keys-array-required" };
    const input = cdpState.get("_cdpInput");
    if (!input) return { ok: false, fallback: FAIL_OPEN, reason: "no-input-session" };
    for (const k of keys) {
      const key = String(k);
      const code = (opts.codes && opts.codes[key]) || undefined;
      await input.dispatchKeyEvent({ type: "keyDown", key, code });
      await input.dispatchKeyEvent({ type: "keyUp", key, code });
      if (opts.gapMs) await _sleep(opts.gapMs);
    }
    return { ok: true, sent: keys.length, trusted: true };
  } catch (e) {
    return { ok: false, error: _clip((e && e.message) || e, 160) };
  }
}

module.exports = {
  trustedClick,
  trustedClickCoords,
  trustedType,
  trustedKeySeq,
  _resolveCenter,
  _verifyWindow,
  _snapshot,
  _diffSnapshots,
};
