"use strict";
/**
 * system-overview.js — P1 全局感知融合 (PC Automation Fusion, AME Cycle 76, 2026-10-20)
 * Part P1 of the PC Automation Fusion spec (system perception → one call).
 *
 * getSystemOverview() = ONE call that fuses perception sources:
 *   1. desktop windows — injected getWindows() (ToolExecutor._getWindows)
 *   2. browser tabs    — CDP Target.getTargets via cdp-browser.listWindows(),
 *                        strictly probe-gated (isCDPPortOpen) — NEVER launches a browser
 *   3. a11y tree       — injected a11ySnapshot() (frontmost app, depth-limited)
 *   4. a11y channel    — injected a11yChannelStats() → bridge.getChannelStats()
 *                        (AM-004d; dual-channel helper/PS health. Optional:
 *                        bridges without getChannelStats report unavailable)
 *
 * Fusion rules (fail-soft by design):
 *   - Every source races a timeout: one dead source never kills the call.
 *   - Sources report independently (status: ok | unavailable | timeout | error)
 *     so the LLM sees WHY a view is missing instead of a half-silent payload.
 *   - Zero side effects: no browser launch, no window focus, no cache mutation.
 */

const cdpBrowser = require("./cdp-browser");

let logger;
try {
  logger = require("../runtime/logger");
} catch (e) {
  // [W50 EXEMPT] explicit log — never a silent fallback
  console.debug("[system-overview] runtime logger unavailable, falling back to console:", e.message);
  logger = console;
}

const DEFAULT_SOURCE_TIMEOUT_MS = 5000;

async function _withTimeout(promise, ms, label) {
  let t;
  const timeout = new Promise((resolve) => {
    t = setTimeout(() => resolve({ __timeout: label }), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(t);
  }
}

// ── Source 1: desktop windows (injected probe) ─────────────────────────────
async function _desktopWindows(getWindows, timeoutMs) {
  try {
    const r = await _withTimeout(getWindows(), timeoutMs, "get_windows");
    if (r && r.__timeout) return { status: "timeout", windows: [] };
    if (r && r.success) {
      const windows = Array.isArray(r.windows) ? r.windows : [];
      const titles = windows
        .map((w) => (w && typeof w === "object" ? w.title || w.MainWindowTitle || "" : String(w)))
        .filter(Boolean);
      return { status: "ok", count: titles.length, windows: titles };
    }
    return { status: "unavailable", error: (r && r.error) || "get_windows failed" };
  } catch (e) {
    logger.debug?.(`[system-overview] desktop source error: ${e.message}`);
    return { status: "error", error: e.message };
  }
}

// ── Source 2: browser windows/tabs via CDP (probe-gated, never launches) ───
async function _browserTabs(timeoutMs) {
  try {
    if (!(await cdpBrowser.isCDPPortOpen())) {
      return { status: "unavailable", reason: "no-debug-browser" };
    }
    const r = await _withTimeout(cdpBrowser.listWindows(), timeoutMs, "cdp-listWindows");
    if (r && r.__timeout) return { status: "timeout", windows: [] };
    if (r && r.ok) {
      const windows = Array.isArray(r.windows) ? r.windows : [];
      return {
        status: "ok",
        browserWindows: windows.length,
        tabs: windows.reduce((n, w) => n + (w.tabCount || 0), 0),
        windows,
      };
    }
    return { status: "error", error: (r && r.error) || "CDP listWindows failed" };
  } catch (e) {
    logger.debug?.(`[system-overview] browser source error: ${e.message}`);
    return { status: "error", error: e.message };
  }
}

// ── Source 3: a11y tree of the frontmost app (depth-limited digest) ────────
async function _a11yFront(a11ySnapshot, timeoutMs) {
  if (typeof a11ySnapshot !== "function") {
    return { status: "unavailable", reason: "no-a11y-bridge" };
  }
  try {
    const r = await _withTimeout(a11ySnapshot({ depth: 3 }), timeoutMs, "a11y_snapshot");
    if (r && r.__timeout) return { status: "timeout" };
    if (r && r.success) {
      return { status: "ok", elements: r.elements, tree: r.tree };
    }
    return { status: "unavailable", error: (r && r.error) || null };
  } catch (e) {
    logger.debug?.(`[system-overview] a11y source error: ${e.message}`);
    return { status: "error", error: e.message };
  }
}

// ── Source 4: a11y channel health (helper vs PS usage, AM-004c/AM-004d) ────
// Contract mirrors windows dual-channel bridge getChannelStats():
//   { channel, upMs, calls: { "op:channel": { n, ms, err, avgMs } }, recent[] }
async function _a11yChannel(a11yChannelStats, timeoutMs) {
  if (typeof a11yChannelStats !== "function") {
    return { status: "unavailable", reason: "no-channel-stats" };
  }
  try {
    const r = await _withTimeout(a11yChannelStats(), timeoutMs, "a11y_channel_stats");
    if (r && r.__timeout) return { status: "timeout" };
    if (!r || typeof r !== "object") {
      return { status: "error", error: "channel stats returned non-object" };
    }
    // Derive per-channel digest from the raw "op:channel" map (defensive:
    // tolerate missing/foreign shapes without exploding the fused call).
    const totals = Object.create(null);
    let totalCalls = 0;
    let errCalls = 0;
    if (r.calls && typeof r.calls === "object") {
      for (const key of Object.keys(r.calls)) {
        const c = r.calls[key] || {};
        const chan = String(key).includes(":") ? String(key).split(":").pop() : "other";
        const t = (totals[chan] = totals[chan] || { n: 0, err: 0, avgMs: 0 });
        const n = Number(c.n) || 0;
        t.n += n;
        t.err += Number(c.err) || 0;
        t.avgMs = t.n ? Math.round((t.avgMs * (t.n - n) + (Number(c.ms) || 0)) / t.n) : 0;
        totalCalls += n;
        errCalls += Number(c.err) || 0;
      }
    }
    return {
      status: "ok",
      channel: r.channel || "unknown",
      upMs: Number(r.upMs) || 0,
      totalCalls,
      errCalls,
      totals,
      calls: r.calls || {},
    };
  } catch (e) {
    logger.debug?.(`[system-overview] a11y channel source error: ${e.message}`);
    return { status: "error", error: e.message };
  }
}

/**
 * Fused world view. `getWindows` is required (the one hard contract); the other
 * sources degrade independently. `timeoutMs` is injectable for tests.
 */
async function getSystemOverview({ getWindows, a11ySnapshot, a11yChannelStats, timeoutMs } = {}) {
  if (typeof getWindows !== "function") {
    return { success: false, error: "getSystemOverview requires a getWindows() source" };
  }
  const ms = Number(timeoutMs) > 0 ? Number(timeoutMs) : DEFAULT_SOURCE_TIMEOUT_MS;
  const [desktop, browser, a11y, a11yChannel] = await Promise.all([
    _desktopWindows(getWindows, ms),
    _browserTabs(ms),
    _a11yFront(a11ySnapshot, ms),
    _a11yChannel(a11yChannelStats, ms),
  ]);
  return {
    success: true,
    tool: "get_system_overview",
    summary: {
      desktopWindows: desktop.status === "ok" ? desktop.count : 0,
      browserWindows: browser.status === "ok" ? browser.browserWindows : 0,
      browserTabs: browser.status === "ok" ? browser.tabs : 0,
      a11y: a11y.status,
    },
    sources: { desktop, browser, a11y, a11yChannel },
    guidance:
      "One-call world view: desktop window titles, CDP browser windows/tabs, and the " +
      "frontmost a11y digest. Use focus_window + a11y/perceive for desktop apps; " +
      "web_* / browser tools for the tabs listed here. Read-only — no side effects.",
  };
}

module.exports = { getSystemOverview };
