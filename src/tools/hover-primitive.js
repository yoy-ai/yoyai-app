"use strict";
/**
 * hover-primitive.js — [G15] trusted hover primitive (Boss-approved UI-gap batch)
 * ─────────────────────────────────────────────────────────────────────────────
 * WHY: menus/tooltips/hover-cards only arm on REAL hover. Until now the only
 * mouseMoved in the codebase was the pre-click step inside trustedClick — a
 * standalone "hover to reveal, then inspect" action was impossible.
 *
 * CONTRACT: hover(runner, spec) — runner-agnostic like scroll-primitive.
 *   runner.evaluate(js)        -> any page JS value (must NOT throw; return null)
 *   runner.dispatchMouseEvent(p) -> CDP Input.dispatchMouseEvent passthrough
 *   runner.sleep(ms)           -> optional; injected for testability
 *
 * spec: { selector } or { x, y }, plus opts:
 *   dwellMs   — hover-hold duration, clamped 0..5000 (toast/menu arming)
 *   moveAway  — true => dismiss-hover: move to (1,1) instead of target
 *   steps     — max interpolation steps for long moves, clamped 1..20
 *
 * LAWS:
 *   L1 resolve target (selector -> center via getBoundingClientRect; raw x,y
 *      pass-through) — offscreen targets get scrollIntoView + re-resolve
 *   L2 trusted-first: Input.dispatchMouseEvent mouseMoved (isTrusted=true);
 *      long moves interpolate in steps (menus react mid-path, not teleport)
 *   L3 verify: re-evaluate the :hover chain — target must appear in
 *      document.querySelectorAll(':hover') after the move
 *   L4 clamp: coords to viewport, dwell 0..5000, steps 1..20 (no pathological
 *      loops)
 *   L5 never-throw: every failure -> structured { ok:false, code, reason }
 */

const CLAMPS = { dwellMax: 5000, stepsMax: 20 };

// SINGLE OWNER: PARK = cursor parking spot (was spelled 3x); FAR_LIMIT = far-field clamp bound.
const PARK = { x: 1, y: 1 };
const FAR_LIMIT = 100000;

// SINGLE OWNER (warn-once-owner): the bounded warn-once trio was copy-pasted
// verbatim across hover-primitive / desktop-sense / relay-config-helpers.
const { makeWarnOnce, emsg: _emsg } = require("./warn-once-owner");
const _warnOnce = makeWarnOnce("hover-primitive");

function _clamp(v, lo, hi) {
  const n = Number(v);
  if (!Number.isFinite(n)) return lo;
  return Math.max(lo, Math.min(hi, n));
}

// SINGLE OWNER (dwell): "hold for spec.dwellMs, clamped" had 2 owners — the
// moveAway path read `spec.dwellMs`, the move path `spec && spec.dwellMs` — so
// the null-guard had to stay correct in both. Wait unchanged: same clamp, one spelling.
async function _dwell(sleep, spec) {
  await sleep(_clamp(spec && spec.dwellMs, 0, CLAMPS.dwellMax));
}

// SINGLE OWNER (ok-envelope): `{ ok:true, x:round(x), y:round(y), trusted:true, … }`
// was built at 4 return sites, two of them identical 8-line blocks differing only
// by `reason`. Rounding/trusted now have one owner; each site names only its delta.
function _ok(res, x, y, extra) {
  return { ...res, ok: true, x: Math.round(x), y: Math.round(y), trusted: true, ...extra };
}

// SINGLE OWNER: shadow-piercing deepQuery — both snippets interpolate this one definition.
// Selector errors are recorded into errBox (page scope has no Node logging) and
// surface to the Node side via the returned { found:false, qErr } — logged there
// by the bounded warn-once owner, never swallowed silently.
const DEEP_QUERY_FN = `  function deepQuery(root, s, errBox) {
    try { var el = root.querySelector(s); if (el) return el; } catch (e) { if (errBox && !errBox.q) errBox.q = String((e && e.message) || e); }
    var all;
    try { all = root.querySelectorAll('*'); } catch (e) { return null; }
    for (var i = 0; i < all.length; i++) {
      var sr = all[i].shadowRoot;
      if (sr) { var f = deepQuery(sr, s, errBox); if (f) return f; }
    }
    return null;
  }
`;

// SINGLE OWNER: page-probe preamble — was byte-identical in both injected snippets.
const PROBE_PREAMBLE = `  var errBox = {};\n  var el = deepQuery(document, sel, errBox);\n  if (!el) return { found: false, qErr: errBox.q || null };\n`;

// Injected page JS: element center via rect (pierce open shadow roots).
const CENTER_JS = `
(function hoverCenter(sel) {
${DEEP_QUERY_FN}${PROBE_PREAMBLE}  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  var r = el.getBoundingClientRect();
  return { found: true, x: r.left + r.width / 2, y: r.top + r.height / 2,
           vw: window.innerWidth, vh: window.innerHeight,
           visible: r.width > 0 && r.height > 0 };
})(SELECTOR_PLACEHOLDER)
`;

// Injected page JS: does the target sit inside the live :hover chain?
const HOVER_CHAIN_JS = `
(function hoverChain(sel) {
${DEEP_QUERY_FN}${PROBE_PREAMBLE}  var hovered = document.querySelectorAll(':hover');
  for (var i = 0; i < hovered.length; i++) {
    if (hovered[i] === el || hovered[i].contains(el)) return { found: true, hovered: true };
  }
  return { found: true, hovered: false };
})(SELECTOR_PLACEHOLDER)
`;

function _inject(tpl, selector) {
  return tpl.replace("SELECTOR_PLACEHOLDER", JSON.stringify(String(selector == null ? "" : selector)));
}

// SINGLE OWNER: probe evaluate + throw-to-null + qErr triage — was spelled twice.
async function _evalProbe(runner, js, selector, key, what) {
  let r = null;
  try {
    r = await runner.evaluate(_inject(js, selector));
  } catch (e) {
    _warnOnce(key, what + " probe evaluate threw (" + _emsg(e) + ")");
  }
  if (r && r.qErr) _warnOnce("deep-query", "deepQuery selector threw (" + r.qErr + ") — treating as not-found");
  return r;
}

async function _probeChain(runner, selector, key) {
  return _evalProbe(runner, HOVER_CHAIN_JS, selector, key, "hover-chain");
}

// SINGLE OWNER (L1 target): raw x/y vs selector-center resolution lived inline in
// hover() with probe-error triage — 3 failure codes (BAD_SPEC / TARGET_NOT_FOUND /
// TARGET_INVISIBLE) interleaved with coordinate plumbing. Returns
// { ok:false, code, reason } or { ok:true, x, y, vw, vh, selector }.
async function _resolveTarget(runner, spec) {
  if (spec && typeof spec.x === "number" && typeof spec.y === "number") {
    return { ok: true, x: spec.x, y: spec.y, vw: null, vh: null, selector: null };
  }
  if (!spec || typeof spec.selector !== "string" || !spec.selector.trim()) {
    return { ok: false, code: "BAD_SPEC", reason: "provide selector or x/y" };
  }
  const selector = spec.selector.trim();
  if (typeof runner.evaluate !== "function") {
    return { ok: false, code: "NO_RUNNER", reason: "selector target needs runner.evaluate" };
  }
  const r = await _evalProbe(runner, CENTER_JS, selector, "center-eval", "center");
  if (!r || r.found === false || typeof r.x !== "number") {
    return { ok: false, code: "TARGET_NOT_FOUND", reason: `no element for selector: ${selector}` };
  }
  if (!r.visible) {
    return { ok: false, code: "TARGET_INVISIBLE", reason: "zero-size element" };
  }
  return { ok: true, x: r.x, y: r.y, vw: r.vw, vh: r.vh, selector };
}

// SINGLE OWNER (L4 clamp): viewport clamp vs far-field fallback — both spellings
// of `_clamp(x, 0, limit)` had to stay in sync with the vw/vh null-guard.
function _clampToViewport(x, y, vw, vh) {
  if (Number.isFinite(vw) && Number.isFinite(vh)) {
    return [_clamp(x, 0, vw - 1), _clamp(y, 0, vh - 1)];
  }
  return [_clamp(x, 0, FAR_LIMIT), _clamp(y, 0, FAR_LIMIT)];
}

// SINGLE OWNER (L2 move): trusted mouseMoved interpolation — steps math and the
// mid-path dispatch loop now have one home; hover() only names intent.
async function _trustedMove(runner, sleep, x, y) {
  const from = { ...PARK }; // deterministic start (cursor parking spot)
  const dist = Math.hypot(x - from.x, y - from.y);
  const steps = dist > 200 ? _clamp(Math.ceil(dist / 100), 2, CLAMPS.stepsMax) : 1;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await runner.dispatchMouseEvent({
      type: "mouseMoved",
      x: Math.round(from.x + (x - from.x) * t),
      y: Math.round(from.y + (y - from.y) * t),
    });
    if (i < steps) await sleep(10);
  }
}

// SINGLE OWNER (L3 verify): :hover-chain probe + one retry — owns the
// res.attempts=2 side effect so the retry protocol has one spelling.
async function _verifyChain(runner, sleep, res, x, y, selector) {
  const hv = await _probeChain(runner, selector, "chain-eval");
  if (!hv || hv.found === false) {
    return _ok(res, x, y, { verified: false, reason: "target gone at verify" });
  }
  if (hv.hovered !== true) {
    // retry once — some frameworks need a frame after mouseMoved
    res.attempts = 2;
    await runner.dispatchMouseEvent({ type: "mouseMoved", x: Math.round(x), y: Math.round(y) });
    await sleep(50);
    const hv2 = await _probeChain(runner, selector, "chain-eval-2");
    if (!hv2 || hv2.hovered !== true) {
      return _ok(res, x, y, { verified: false, reason: "hover chain did not include target" });
    }
  }
  return _ok(res, x, y, { verified: true, selector });
}

async function hover(runner, spec) {
  const res = {
    ok: false,
    action: "hover",
    code: "",
    reason: "",
    attempts: 0,
  };
  try {
    if (!runner || typeof runner.dispatchMouseEvent !== "function") {
      return { ...res, code: "NO_RUNNER", reason: "runner.dispatchMouseEvent unavailable" };
    }
    const sleep = runner.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));

    // moveAway: dismiss-hover — park the cursor top-left, no verification chain
    if (spec && spec.moveAway) {
      res.attempts = 1;
      await runner.dispatchMouseEvent({ type: "mouseMoved", x: PARK.x, y: PARK.y });
      await _dwell(sleep, spec);
      return { ...res, ok: true, movedTo: { ...PARK }, away: true, trusted: true };
    }

    // L1 — resolve target
    const target = await _resolveTarget(runner, spec);
    if (!target.ok) {
      return { ...res, code: target.code, reason: target.reason };
    }

    // L4 — viewport clamp
    const [x, y] = _clampToViewport(target.x, target.y, target.vw, target.vh);

    // L2 — trusted mouseMoved, interpolated for long moves
    res.attempts = 1;
    await _trustedMove(runner, sleep, x, y);
    await _dwell(sleep, spec);

    // L3 — verify via :hover chain (selector targets only)
    if (target.selector && typeof runner.evaluate === "function") {
      return _verifyChain(runner, sleep, res, x, y, target.selector);
    }

    // raw coords path — no chain to verify
    return _ok(res, x, y, { verified: null });
  } catch (e) {
    // L5 — never throw
    return {
      ...res,
      code: res.code || "HOVER_ERROR",
      reason: String((e && e.message) || e),
    };
  }
}

module.exports = { hover, CLAMPS };
