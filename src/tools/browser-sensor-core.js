/**
 * [PLATFORM: NEUTRAL — shared core (p29-u001)]
 * ATTACH (CDP /json/version + /json/list) + GROUPING (Browser.getWindowForTarget)
 * + report building + format(). Contains ZERO platform-specific code.
 * Platform discovery layers inject listEndpoints() -> [{name, exePath, pid, debugPort}]:
 *   - Windows: src/tools/browser-sensor-win32.js (PowerShell Get-CimInstance) [WINDOWS-ONLY]
 *   - macOS:   src/tools/browser-sensor-mac.js   (ps aux / JXA)              [MAC-ONLY]
 * Audit: GraceRoy/workspace/p28-platform-classification-audit.md
 */
/**
 * Browser Sensor core (extracted from p28-u004 browser-sensor-win32.js).
 *
 * One call answers: which browsers are open -> which windows -> which tabs ->
 * what is in each tab. Read-only: never launches, focuses, navigates or kills.
 *
 * Pipeline (all injected so it is unit-testable without a browser):
 *   1. DISCOVERY  listEndpoints()   -> platform layer (NOT in this file)
 *   2. ATTACH     fetchJson(port)   -> GET /json/version (browser + ws url)
 *                                      GET /json/list    (every target)
 *   3. GROUPING   resolveWindowIds()-> Browser.getWindowForTarget buckets each
 *        target into its OS window (targetId -> windowId).
 *
 * Output shape:
 *   {
 *     ok, scannedAt, browserCount, tabCount,
 *     browsers: [{
 *       name, exePath, pid, debugPort, browserVersion, wsUrl, windowCount,
 *       windows: [{ windowId, tabs: [{ targetId, title, url, type }] }],
 *       tabs: [ ... same tab objects, flat ... ]
 *     }],
 *     warnings: [ string ]
 *   }
 */

const http = require("http");

const DEFAULT_TIMEOUT = 1500;

/* ────────────────────────── ATTACH (HTTP) ─────────────────────────── */

function fetchJson(port, path, timeoutMs) {
  const timeout = timeoutMs || DEFAULT_TIMEOUT;
  return new Promise((resolve, reject) => {
    const req = http.get({ host: "127.0.0.1", port, path, timeout }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (body += c));
      res.on("end", () => {
        try {
          resolve(JSON.parse(body));
        } catch (e) {
          reject(new Error(`non-JSON from ${path}: ${String(body).slice(0, 120)}`));
        }
      });
    });
    req.on("timeout", () => {
      req.destroy(new Error(`timeout ${timeout}ms`));
    });
    req.on("error", reject);
  });
}

/* ───────────────────────── GROUPING (WS) ──────────────────────────── */

/**
 * Ask the browser which OS window each target lives in.
 * Returns { [targetId]: windowId }. Never throws — grouping is enrichment.
 */
// [Lane B 2026-11-09] Grouping stays fail-open by design, but a grouping stage
// that silently degrades to "ungrouped" on every scan is invisible (W50 class).
// Counters + warn-once make the degradation observable; semantics unchanged.
const wsGroupingIssues = {
  wsRequireFailed: 0,
  wsConnectFailed: 0,
  wsSendFailed: 0,
  wsMessageParseFailed: 0,
  wsCloseFailed: 0,
};
let _wsGroupingWarned = false;
function _warnWsGroupingOnce(where) {
  if (_wsGroupingWarned) return;
  _wsGroupingWarned = true;
  try {
    console.warn("[browser-sensor-core] window-grouping degraded (" + where + ") — tabs will report 'ungrouped'; see wsGroupingIssues counters");
  } catch (_) {
    return; // logging must never throw
  }
}

function resolveWindowIds(wsUrl, targetIds, timeoutMs) {
  const timeout = timeoutMs || 4000;
  return new Promise((resolve) => {
    let WebSocket;
    try {
      WebSocket = require("ws");
    } catch (_) {
      wsGroupingIssues.wsRequireFailed++;
      _warnWsGroupingOnce("ws require failed");
      return resolve({});
    }
    const map = {};
    let ws;
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      try {
        if (ws) ws.close();
      } catch (_) {
        // close of an already-dead socket is expected noise — count, no warn
        wsGroupingIssues.wsCloseFailed += 1;
      }
      resolve(map);
    };
    const timer = setTimeout(done, timeout);
    if (timer.unref) timer.unref();
    try {
      ws = new WebSocket(wsUrl, { handshakeTimeout: timeout });
    } catch (_) {
      wsGroupingIssues.wsConnectFailed++;
      _warnWsGroupingOnce("connect failed");
      clearTimeout(timer);
      return resolve({});
    }
    let id = 0;
    const pending = new Map();
    ws.on("open", () => {
      targetIds.forEach((targetId) => {
        const msgId = ++id;
        pending.set(msgId, targetId);
        try {
          ws.send(JSON.stringify({ id: msgId, method: "Browser.getWindowForTarget", params: { targetId } }));
        } catch (_) {
          wsGroupingIssues.wsSendFailed += 1;
          _warnWsGroupingOnce("send failed");
        }
      });
    });
    ws.on("message", (raw) => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch (_) {
        wsGroupingIssues.wsMessageParseFailed++;
        _warnWsGroupingOnce("message parse failed");
        return;
      }
      if (!msg || msg.id === undefined) return;
      const targetId = pending.get(msg.id);
      if (!targetId) return;
      pending.delete(msg.id);
      if (msg.result && typeof msg.result.windowId !== "undefined") {
        map[targetId] = msg.result.windowId;
      }
      if (pending.size === 0) {
        clearTimeout(timer);
        done();
      }
    });
    ws.on("error", () => {
      clearTimeout(timer);
      done();
    });
    ws.on("close", () => {
      clearTimeout(timer);
      done();
    });
  });
}

/** Deduplicate endpoints by port — the same browser often shows several processes. */
function _dedupeByPort(endpoints) {
  const seen = new Set();
  const unique = [];
  for (const e of endpoints) {
    if (seen.has(e.debugPort)) continue;
    seen.add(e.debugPort);
    unique.push(e);
  }
  return unique;
}

/* ───────────────────────────── SENSOR ─────────────────────────────── */

class BrowserSensorCore {
  /**
   * options:
   *   listEndpoints  async () => [{ name, exePath, pid, debugPort }]  (platform layer)
   *   fetchJson      optional override (defaults to the CDP HTTP GET above)
   *   resolveWindowIds optional override (defaults to the WS grouping above)
   *   timeoutMs      per-request timeout (default 1500)
   *   groupWindows   false to skip the WS grouping stage (default true)
   */
  constructor(options = {}) {
    this._fetchJson = options.fetchJson || fetchJson;
    this._listEndpoints = options.listEndpoints || (async () => []);
    this._resolveWindowIds = options.resolveWindowIds || resolveWindowIds;
    this._timeout = options.timeoutMs || DEFAULT_TIMEOUT;
    this._groupWindows = options.groupWindows !== false;
  }

  /** Discover every CDP-reachable browser on this machine. Read-only. */
  async discover(opts = {}) {
    const out = {
      ok: true,
      scannedAt: new Date().toISOString(),
      browserCount: 0,
      tabCount: 0,
      browsers: [],
      warnings: [],
    };

    let endpoints = [];
    try {
      endpoints = await this._listEndpoints();
    } catch (e) {
      out.warnings.push(`process scan failed: ${(e && e.message) || e}`);
      out.ok = false;
      return out;
    }

    const unique = _dedupeByPort(endpoints);
    for (const ep of unique) {
      const entry = await this._attach(ep, out);
      if (!entry) continue;
      out.browsers.push(entry);
    }

    out.browserCount = out.browsers.length;
    out.tabCount = out.browsers.reduce((n, b) => n + b.tabs.length, 0);
    return out;
  }

  /**
   * Attach to one endpoint: /json/version (identity) + /json/list (tabs).
   * Returns the entry, or null when the port is advertised but not reachable
   * (do not claim it).
   */
  async _attach(ep, out) {
    const entry = {
      name: ep.name,
      exePath: ep.exePath,
      pid: ep.pid,
      debugPort: ep.debugPort,
      browserVersion: null,
      wsUrl: null,
      windowCount: 0,
      windows: [],
      tabs: [],
    };
    try {
      const ver = await this._fetchJson(ep.debugPort, "/json/version", this._timeout);
      entry.browserVersion = (ver && (ver.Browser || ver.browser)) || null;
      entry.wsUrl = (ver && (ver.webSocketDebuggerUrl || ver.wsUrl)) || null;
    } catch (e) {
      out.warnings.push(`port ${ep.debugPort}: no /json/version (${(e && e.message) || e})`);
      return null; // port advertised but not reachable — do not claim it
    }

    let targets = [];
    try {
      const list = await this._fetchJson(ep.debugPort, "/json/list", this._timeout);
      targets = Array.isArray(list) ? list : [];
    } catch (e) {
      out.warnings.push(`port ${ep.debugPort}: no /json/list (${(e && e.message) || e})`);
    }

    const tabs = targets.map((t) => ({
      targetId: t.id,
      title: t.title || "",
      url: t.url || "",
      type: t.type || "page",
    }));

    entry.tabs = tabs;
    await this._applyWindowGrouping(entry, tabs, out, ep);
    return entry;
  }

  /**
   * Group tabs into OS windows (best-effort — never blocks the result).
   * Falls back to a single "ungrouped" window when grouping is off,
   * unavailable or fails.
   */
  async _applyWindowGrouping(entry, tabs, out, ep) {
    if (this._groupWindows && entry.wsUrl && tabs.length) {
      try {
        const map = await this._resolveWindowIds(
          entry.wsUrl,
          tabs.map((t) => t.targetId),
          this._timeout * 3,
        );
        const byWindow = new Map();
        for (const t of tabs) {
          const wid = map[t.targetId];
          const key = typeof wid === "undefined" ? "ungrouped" : wid;
          if (!byWindow.has(key)) byWindow.set(key, []);
          byWindow.get(key).push({ ...t, windowId: key });
        }
        entry.windows = [...byWindow.entries()].map(([windowId, list]) => ({ windowId, tabs: list }));
        entry.windowCount = entry.windows.length;
      } catch (e) {
        out.warnings.push(`port ${ep.debugPort}: window grouping failed (${(e && e.message) || e})`);
      }
    }
    if (!entry.windows.length) {
      entry.windows = [{ windowId: "ungrouped", tabs }];
      entry.windowCount = 1;
    }
  }

  /** Compact one-line-per-tab text view for the LLM (token-cheap). */
  format(report) {
    const r = report || {};
    if (!r.browsers || !r.browsers.length) {
      return "No CDP-reachable browsers found. YOY-launched browsers expose a debug port; a plain user browser does not.";
    }
    const lines = [];
    for (const b of r.browsers) {
      lines.push(`${b.name} (port ${b.debugPort}) — ${b.windowCount} window(s), ${b.tabs.length} tab(s)`);
      for (const w of b.windows) {
        lines.push(`  window ${w.windowId}`);
        for (const t of w.tabs) {
          lines.push(`    [${t.type}] ${t.title || "(untitled)"} — ${t.url}`);
        }
      }
    }
    return lines.join("\n");
  }
}

module.exports = {
  BrowserSensorCore,
  fetchJson,
  resolveWindowIds,
  DEFAULT_TIMEOUT,
  wsGroupingIssues,
  __laneBResetWsGroupingForTest() {
    for (const k of Object.keys(wsGroupingIssues)) wsGroupingIssues[k] = 0;
    _wsGroupingWarned = false;
  },
};
