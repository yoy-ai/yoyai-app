//
// firefox-remote.js — [W35 2026-10-17] Firefox tab management + unified sense
//
// Firefox has NO JXA scripting dictionary (unlike Safari) and is NOT CDP-native.
// Its Remote Agent (launch flag: --start-debugging-server 9223, or
// --remote-debugging-port=9223) exposes Chrome-compatible HTTP endpoints
// /json/version and /json/list — that's ALL we use for sensing (listTabs).
// Activation/navigate-in-tab go over WebSocket (node >=22 native WebSocket)
// using Target.activateTarget / Page.navigate; Firefox's partial CDP may
// reject some domains, so every call fails OPEN with an actionable hint.
//
// Design rules (W34 Safari parity):
//  - Fail-open everywhere: Firefox absent / remote port absent / any error
//    → { ok:false, error }. We NEVER launch Firefox and NEVER throw.
//  - Port disambiguation: a port is accepted ONLY if /json/version's Browser
//    field matches /firefox/i — a Chrome/Edge CDP server is never misread.
//  - Sensing is pure HTTP (cheap); WS is used only for user-requested actions.
//
"use strict";

const CANDIDATE_PORTS = [9223, 9222]; // 9223 first: avoids clash with Chrome's 9222
const FETCH_TIMEOUT_MS = 2500;
const WS_TIMEOUT_MS = 4000;

let _cachedPort = null; // last port that answered as Firefox

async function _fetchJson(port, path) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { signal: ctl.signal });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    return { ok: true, data: await res.json() };
  } catch (e) {
    return { ok: false, error: e.name === "AbortError" ? "timeout" : e.message };
  } finally {
    clearTimeout(t);
  }
}

// Detect a Firefox Remote Agent. NEVER launches Firefox.
async function detect() {
  const ports = _cachedPort ? [_cachedPort, ...CANDIDATE_PORTS.filter((p) => p !== _cachedPort)] : CANDIDATE_PORTS;
  for (const port of ports) {
    const v = await _fetchJson(port, "/json/version");
    if (!v.ok) continue;
    const browser = String((v.data && v.data.Browser) || "");
    if (!/firefox/i.test(browser)) continue; // Chrome/Edge CDP lives here — not ours
    _cachedPort = port;
    return {
      ok: true,
      port,
      browser,
      webSocketDebuggerUrl: v.data.webSocketDebuggerUrl || null,
    };
  }
  _cachedPort = null; // cached port stopped answering as Firefox — reset
  return { ok: false, error: "firefox-remote-not-running" };
}

// List Firefox tabs (page targets only), normalized to the ring's shape.
async function listTabs() {
  const d = await detect();
  if (!d.ok) return d;
  const r = await _fetchJson(d.port, "/json/list");
  if (!r.ok) return { ok: false, error: "firefox-list-failed: " + r.error };
  const list = Array.isArray(r.data) ? r.data : [];
  const tabs = list
    .filter((t) => t.type === "page")
    .map((t, i) => ({
      id: t.id,
      type: "page",
      url: t.url || "",
      title: t.title || "",
      tabIndex: i + 1,
      browser: "firefox",
    }));
  return { ok: true, tabs, port: d.port };
}

// Send one CDP command over WebSocket; resolves {ok,result|error}. Never throws.
function _wsSend(wsUrl, method, params = {}, timeoutMs = WS_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let ws;
    try {
      ws = new WebSocket(wsUrl);
    } catch (e) {
      return resolve({ ok: false, error: "ws-construct: " + e.message });
    }
    let settled = false;
    const done = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch (_) {
        /* cleanup: ws already closing/closed — close is best-effort here, the settle-once guard above owns the outcome (non-fatal) */
      }
      resolve(r);
    };
    const timer = setTimeout(() => done({ ok: false, error: "ws-timeout" }), timeoutMs);
    ws.onopen = () => {
      try {
        ws.send(JSON.stringify({ id: 1, method, params }));
      } catch (e) {
        done({ ok: false, error: "ws-send: " + e.message });
      }
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(typeof ev.data === "string" ? ev.data : "");
        if (msg.id === 1) {
          if (msg.error) done({ ok: false, error: msg.error.message || String(msg.error) });
          else done({ ok: true, result: msg.result });
        }
      } catch (_) {
        /* non-JSON frame — expected (handshake/event frames), non-fatal: skip and wait for the id:1 reply */
      }
    };
    ws.onerror = () => done({ ok: false, error: "ws-error" });
    ws.onclose = () => done({ ok: false, error: "ws-closed" });
  });
}

async function _resolveWsUrl(tabId) {
  const lt = await listTabs();
  if (!lt.ok) return lt;
  const r = await _fetchJson(lt.port, "/json/list");
  const raw = (Array.isArray(r.data) ? r.data : []).find((t) => t.id === tabId);
  if (!raw || !raw.webSocketDebuggerUrl) {
    return { ok: false, error: "firefox-no-ws-url (start Firefox with --start-debugging-server 9223)" };
  }
  return { ok: true, wsUrl: raw.webSocketDebuggerUrl };
}

// Activate (bring to front) a Firefox tab by id or 1-based index.
async function activateTab(idOrIndex) {
  const lt = await listTabs();
  if (!lt.ok) return lt;
  let tab = null;
  if (typeof idOrIndex === "string") tab = lt.tabs.find((t) => t.id === idOrIndex);
  else {
    const idx = Math.max(1, parseInt(idOrIndex, 10) || 1);
    tab = lt.tabs[idx - 1] || null;
  }
  if (!tab) {
    return {
      ok: false,
      error: `firefox tab not found: ${idOrIndex}`,
      tabs: lt.tabs.map((t) => ({ id: t.id, tabIndex: t.tabIndex, title: t.title, url: t.url })),
    };
  }
  const ws = await _resolveWsUrl(tab.id);
  if (!ws.ok) return ws;
  const act = await _wsSend(ws.wsUrl, "Target.activateTarget", { targetId: tab.id });
  if (!act.ok) {
    return {
      ok: false,
      error:
        "firefox-activate-failed: " +
        act.error +
        " — Firefox CDP may not implement Target.activateTarget; switch tab manually or via AX",
      tabId: tab.id,
    };
  }
  return { ok: true, tabId: tab.id, tabIndex: tab.tabIndex, url: tab.url };
}

// Navigate an EXISTING tab (tab reuse — login sessions preserved). Best-effort
// activate afterwards; navigation failure propagates as {ok:false}.
async function navigateTab(tabId, url) {
  const ws = await _resolveWsUrl(tabId);
  if (!ws.ok) return ws;
  const nav = await _wsSend(ws.wsUrl, "Page.navigate", { url });
  if (!nav.ok) return { ok: false, error: "firefox-navigate-failed: " + nav.error };
  await _wsSend(ws.wsUrl, "Target.activateTarget", { targetId: tabId }); // best-effort
  return { ok: true, tabId, url };
}

// Find a tab with the same origin as `url` (W1 tab-reuse policy for Firefox).
async function findSameOriginTab(url) {
  const lt = await listTabs();
  if (!lt.ok) return lt;
  let origin = "";
  try {
    origin = new URL(url).origin;
  } catch (_) {
    return { ok: false, error: "bad-url" };
  }
  const match = lt.tabs.find((t) => {
    try {
      return t.url && new URL(t.url).origin === origin;
    } catch (_) {
      return false;
    }
  });
  if (!match) return { ok: false, error: "no-same-origin-tab" };
  return { ok: true, tab: match, port: lt.port };
}

module.exports = { detect, listTabs, activateTab, navigateTab, findSameOriginTab, CANDIDATE_PORTS };
