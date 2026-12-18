/**
 * screen-bounds.js — Screen-bounds preflight guard for coordinate-based desktop actions.
 *
 * BORN FROM: 2026-11-12/13 Azure portal session (Brian). The Azure "Add a platform"
 * custom dropdown renders its options list OFF-SCREEN at (-9700, -9952). A11y find
 * returned those coordinates, the agent clicked, and the click silently did nothing —
 * no error, no feedback, burning many turns. Nut.js happily moves to out-of-bounds
 * points on some platforms (no throw), so nothing surfaced the root cause.
 *
 * CONTRACT: every coordinate-based action (_moveMouse, _mouseClick, _mouseDrag,
 * a11y-click coords path) calls checkPoint() BEFORE touching the mouse. A point
 * outside the union of all connected displays is refused with a hint that names the
 * likely cause (virtualized/offscreen render) and the correct next step.
 *
 * DESIGN RULES (matching repo conventions):
 *  - Pure decision core, no side effects — trivially testable (see screen_bounds_test.js)
 *  - Electron `screen` module is lazy-required: on headless QA hosts or non-Electron
 *    processes it throws/absent → we degrade OPEN (allow) rather than block, because
 *    a missing screen inventory must never dead-end a working environment.
 *  - Multi-display: union of ALL display bounds. Agents routinely drive secondary
 *    monitors; a click on display #2 is legitimate.
 *  - Result carries `screenInventory` so the AI can see what displays exist when the
 *    check fails — self-explanatory errors beat blind retries.
 */

// Module-level cache: display inventory is stable within a session; re-probing every
// click would add ~1-5ms of Electron IPC to the hot path. Cache for 30s to pick up
// monitor hotplug/resolution changes without paying IPC on every call.
const _CACHE_TTL_MS = 30_000;
let _cached = null; // { at: number, displays: [{x,y,width,height,label}], primary: {x,y,width,height}|null }

// TEST HOOK: inject a display inventory probe. vi.doMock cannot intercept the
// CJS require("electron") inside this module under vitest v4 (native require
// bypasses the mock registry), so tests inject the probe directly instead of
// mocking electron — deterministic, zero module-mock magic.
let _testProbe = null;
function __setProbeForTest(fn) {
  _testProbe = fn;
  invalidateCache();
}

function _probeDisplays() {
  const now = Date.now();
  if (_cached && now - _cached.at < _CACHE_TTL_MS) return _cached;
  if (_testProbe) {
    let r;
    try {
      r = _testProbe();
    } catch (_e) {
      _cached = { at: now, displays: [], primary: null, unavailable: true };
      return _cached;
    }
    _cached = {
      at: now,
      displays: r.displays || [],
      primary: r.primary || null,
      unavailable: !r.displays,
    };
    return _cached;
  }

  let displays = [];
  let primary = null;
  try {
    const { screen } = require("electron");
    const all = screen.getAllDisplays();
    primary = screen.getPrimaryDisplay();
    displays = (all || []).map((d, i) => ({
      x: d.bounds.x,
      y: d.bounds.y,
      width: d.bounds.width,
      height: d.bounds.height,
      label: d.id !== undefined ? `display#${i} (id ${d.id})` : `display#${i}`,
    }));
    if (primary && primary.bounds) {
      primary = {
        x: primary.bounds.x,
        y: primary.bounds.y,
        width: primary.bounds.width,
        height: primary.bounds.height,
      };
    }
  } catch (_e) {
    // Not an Electron process, or electron screen unavailable (headless QA/eval).
    // Degrade OPEN — record that inventory was unavailable so callers can annotate.
    _cached = { at: now, displays: [], primary: null, unavailable: true };
    return _cached;
  }
  _cached = { at: now, displays, primary, unavailable: false };
  return _cached;
}

/** Invalidate the cache (used by tests, and after known display-change events). */
function invalidateCache() {
  _cached = null;
}

/**
 * Check whether a logical point lies within any connected display's bounds.
 * @param {number} x
 * @param {number} y
 * @returns {{ok: boolean, reason?: string, hint?: string, screenInventory: object}}
 */
function checkPoint(x, y) {
  const inv = _probeDisplays();
  const inventory = {
    unavailable: !!inv.unavailable,
    displayCount: inv.displays.length,
    primary: inv.primary,
  };

  // Degrade OPEN: no inventory → cannot judge → allow (headless/test hosts).
  if (inv.unavailable || inv.displays.length === 0) {
    return { ok: true, screenInventory: inventory };
  }

  const nx = Math.round(Number(x));
  const ny = Math.round(Number(y));
  const inBounds = (d) => nx >= d.x && nx < d.x + d.width && ny >= d.y && ny < d.y + d.height;

  if (inv.displays.some(inBounds)) {
    return { ok: true, screenInventory: inventory };
  }

  // Outside every display — the exact failure mode from the Azure portal session.
  const closest = inv.displays.map((d) => ({
    label: d.label,
    dx: nx < d.x ? d.x - nx : nx >= d.x + d.width ? nx - (d.x + d.width - 1) : 0,
    dy: ny < d.y ? d.y - ny : ny >= d.y + d.height ? ny - (d.y + d.height - 1) : 0,
  }));
  // Report the GEOMETRICALLY closest display (smallest off-distance), not the
  // origin one — when a multi-monitor agent aims past the right edge, naming
  // the adjacent display with the smallest overshoot is the actionable fact.
  const closestDisplay = closest.reduce((best, c) => (c.dx + c.dy < best.dx + best.dy ? c : best), closest[0]);

  return {
    ok: false,
    reason: `Coordinate (${nx}, ${ny}) is outside every connected display's bounds.`,
    hint:
      `This usually means the UI element is rendered off-screen (virtualized lists, ` +
      `custom dropdowns like Azure portal's "Add a platform", collapsed panels). ` +
      `The click would silently do nothing. Do NOT retry the same coordinates. ` +
      `Instead: (1) close/re-open the dropdown or scroll its list into view and re-run ` +
      `a11y_find, (2) prefer real keyboard events (osascript/System Events) for custom ` +
      `comboboxes, or (3) take a screenshot and pick a visible target. ` +
      `Closest display "${closestDisplay.label}" is off by dx=${closestDisplay.dx}, dy=${closestDisplay.dy}.`,
    screenInventory: inventory,
  };
}

/** Check a drag start AND end point in one call. */
function checkSegment(fromX, fromY, toX, toY) {
  const from = checkPoint(fromX, fromY);
  if (!from.ok) {
    return { ok: false, edge: "from", ...from };
  }
  const to = checkPoint(toX, toY);
  if (!to.ok) {
    return { ok: false, edge: "to", ...to };
  }
  return { ok: true };
}

/** Standard refusal result object for tool handlers to return directly. */
function refusalResult(check, toolName) {
  return {
    success: false,
    blocked: "screen-bounds",
    tool: toolName,
    error: `${check.reason} [${toolName}]`,
    hint: check.hint,
    screenInventory: check.screenInventory,
  };
}

module.exports = { checkPoint, checkSegment, refusalResult, invalidateCache, __setProbeForTest };
