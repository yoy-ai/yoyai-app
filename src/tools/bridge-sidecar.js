"use strict";
/**
 * bridge-sidecar.js — [W-BRIDGE 2026-10-24] YOY side of the YOY Bridge extension.
 *
 * WHY: the MV3 extension (resources/extensions/yoy-bridge/) runs content scripts
 * in EVERY frame — including cross-origin iframes CDP cannot reach — and dials
 * this loopback WebSocket. Without a YOY-side listener the extension idles and
 * the iframe superpower never exists.
 *
 * CONTRACT (matches background.js):
 *   extension →  { type:"hello", version }
 *   YOY →        { id, action, selector?, text?, frameUrlContains?, allFrames? }
 *   extension →  { id, ok, results:[{frameId,url,ok,data|error}] }
 *
 * SECURITY (non-negotiable, enforced here):
 *   • 127.0.0.1 bind only — never 0.0.0.0
 *   • single shared token; first hello wins; mismatched tokens are dropped + logged
 *   • one extension connection at a time (a second hello replaces the first and
 *     both sides know: the old socket is closed by us)
 *   • every pending call has a deadline — a hung extension can never hang the agent
 *
 * Never throws: all failures return {ok:false, reason, hint} with next steps.
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const BRIDGE_PORT = 8771;
let _server = null;
let _ext = null; // { ws, version, since }
let _pending = new Map(); // id → { resolve, timer }
let _callSeq = 0;
let _listening = false;
let _token = null;

function _log(level, msg) {
  try { console.log(`[Bridge] ${level} ${msg}`); } catch (e) { console.debug("[bridge] swallowed:", e && e.message); }
}

function _tokenPath() {
  try {
    const { getPath } = require("../runtime/paths");
    return getPath("bridge-token.json");
  } catch (_) { return null; }
}

function getOrCreateToken() {
  if (_token) return _token;
  const p = _tokenPath();
  try {
    if (p && fs.existsSync(p)) {
      const t = JSON.parse(fs.readFileSync(p, "utf8")).token;
      if (t && /^[a-f0-9]{32,64}$/.test(t)) { _token = t; return _token; }
    }
  } catch (e) { console.debug("[bridge] swallowed:", e && e.message); }
  _token = crypto.randomBytes(24).toString("hex");
  try {
    const p2 = _tokenPath();
    if (p2) {
      fs.mkdirSync(path.dirname(p2), { recursive: true });
      fs.writeFileSync(p2, JSON.stringify({ token: _token, createdAt: new Date().toISOString() }, null, 2));
    }
  } catch (e) {
    console.debug("[bridge] swallowed:", e && e.message);
    _log("WARN", `token persist failed (${e.message}) — token lives for this process only`);
  }
  return _token;
}

function isRunning() {
  return !!_server && _listening;
}

function extensionConnected() {
  return !!_ext && _ext.ws.readyState === 1; // OPEN
}

/** Start the loopback listener. Idempotent. Never throws. */
function ensureSidecar() {
  if (isRunning()) return { ok: true, port: BRIDGE_PORT, alreadyRunning: true };
  if (_server) {
    // previous attempt existed but died — fall through and rebuild below
    try { _server.close(); } catch (e) { console.debug("[bridge] swallowed:", e && e.message); }
    _server = null;
    _listening = false;
  }
  return new Promise((resolve) => {
    let WebSocketServer;
    try {
      WebSocketServer = require("ws").WebSocketServer || require("ws");
    } catch (e) {
      return resolve({ ok: false, reason: "no-ws-module", hint: "npm install ws in YOY source" });
    }
    const wss = new WebSocketServer({ host: "127.0.0.1", port: BRIDGE_PORT });
    _server = wss;

    wss.on("connection", (ws, req) => {
      const url = String((req && req.url) || "");
      const m = url.match(/[?&]token=([^&]+)/);
      const supplied = m ? decodeURIComponent(m[1]) : "";
      if (!supplied || supplied !== getOrCreateToken()) {
        _log("WARN", "connection rejected: token mismatch");
        try { ws.close(4001, "bad-token"); } catch (e) { console.debug("[bridge] swallowed:", e && e.message); }
        return;
      }
      // single-tenant: replace any previous extension connection
      if (_ext) {
        _log("INFO", "new extension hello — replacing previous connection");
        try { _ext.ws.close(4000, "replaced"); } catch (e) { console.debug("[bridge] swallowed:", e && e.message); }
      }
      _ext = { ws, version: "unknown", since: Date.now() };

      ws.on("message", (raw) => {
        let msg = null;
        try { msg = JSON.parse(String(raw)); } catch (_) { return; }
        if (msg && msg.type === "hello") {
          _ext.version = msg.version || "unknown";
          _log("INFO", `extension connected (v${_ext.version})`);
          return;
        }
        if (msg && msg.id && _pending.has(msg.id)) {
          const { resolve, timer } = _pending.get(msg.id);
          clearTimeout(timer);
          _pending.delete(msg.id);
          resolve(msg);
        }
      });
      ws.on("close", () => {
        if (_ext && _ext.ws === ws) {
          _log("INFO", "extension disconnected");
          _ext = null;
          // fail every pending call — the peer is gone
          for (const [id, { resolve, timer }] of _pending) {
            clearTimeout(timer);
            resolve({ id, ok: false, reason: "extension-disconnected", hint: "Reload the YOY Bridge extension (chrome://extensions → reload), then retry." });
          }
          _pending = new Map();
        }
      });
    });

    wss.on("error", (e) => {
      _log("ERROR", `server error: ${e.message}`);
    });

    wss.on("listening", () => {
      _listening = true;
      _log("INFO", `sidecar listening on 127.0.0.1:${BRIDGE_PORT}`);
      resolve({ ok: true, port: BRIDGE_PORT });
    });

    // Port collision or bind failure surfaces via 'error' — resolve once
    wss.on("error", function once(e) {
      wss.off("error", once);
      _listening = false;
      _server = null;
      resolve({ ok: false, reason: "bind-failed", detail: String(e.message).slice(0, 140), hint: `Port ${BRIDGE_PORT} busy? Another YOY instance owns the bridge.` });
    });
  });
}

/**
 * Send one command to the extension and await its reply. Never throws.
 * @returns {{ok:boolean, results?:Array, reason?:string, hint?:string}}
 */
async function bridgeCall(cmd = {}, opts = {}) {
  const timeoutMs = Math.min(Math.max(Number(opts.timeoutMs) || 15000, 1000), 45000);
  if (!isRunning()) {
    const started = await ensureSidecar();
    if (!started.ok) return started;
  }
  if (!extensionConnected()) {
    return {
      ok: false,
      reason: "extension-not-connected",
      hint: "chrome://extensions → Developer mode → Load unpacked → resources/extensions/yoy-bridge, then in its service worker console run: chrome.storage.local.set({ bridgeToken: \"<TOKEN>\" }) and reload it. Get the token from browser_bridge action=status.",
    };
  }
  const id = "bc_" + Date.now() + "_" + ++_callSeq;
  const payload = {
    id,
    action: cmd.action,
    ...(cmd.selector != null ? { selector: cmd.selector } : {}),
    ...(cmd.text != null ? { text: cmd.text } : {}),
    ...(cmd.submit != null ? { submit: cmd.submit } : {}),
    ...(cmd.frameUrlContains != null ? { frameUrlContains: cmd.frameUrlContains } : {}),
    ...(cmd.allFrames != null ? { allFrames: cmd.allFrames } : {}),
  };
  const reply = await new Promise((resolve) => {
    const timer = setTimeout(() => {
      _pending.delete(id);
      resolve({ id, ok: false, reason: "timeout", hint: `Extension did not answer within ${timeoutMs}ms. If the page has no matching frame, pass frameUrlContains.` });
    }, timeoutMs);
    _pending.set(id, { resolve, timer });
    try {
      _ext.ws.send(JSON.stringify(payload));
    } catch (e) {
      clearTimeout(timer);
      _pending.delete(id);
      resolve({ id, ok: false, reason: "send-failed", detail: String(e.message).slice(0, 120) });
    }
  });
  return reply;
}

/** Status for diagnostics + the install flow. Never throws. */
function status() {
  return {
    ok: true,
    sidecarRunning: isRunning(),
    port: BRIDGE_PORT,
    bind: "127.0.0.1",
    extensionConnected: extensionConnected(),
    extensionVersion: _ext ? _ext.version : null,
    connectedSince: _ext ? new Date(_ext.since).toISOString() : null,
    pendingCalls: _pending.size,
    tokenPreview: getOrCreateToken().slice(0, 6) + "…" + getOrCreateToken().slice(-4),
  };
}

module.exports = { ensureSidecar, bridgeCall, status, getOrCreateToken, isRunning, extensionConnected };
