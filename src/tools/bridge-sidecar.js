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

// [2026-12-19] env override so unit tests can run a hermetic listener on a private port
// instead of colliding with the live sidecar that owns 8771 on the user machine.
const BRIDGE_PORT = Number(process.env.YOY_BRIDGE_PORT) || 8771;
let _server = null;
let _ext = null; // { ws, version, since }
let _pending = new Map(); // id → { resolve, timer }
let _callSeq = 0;
let _listening = false;
let _token = null;
// [2026-12-19] cross-process ownership: a SECOND YOY process (watchdog / second window / CLI)
// finds 8771 already owned by a live sidecar. Before this, ensureSidecar() returned bind-failed
// and status() said extensionConnected:false — a LIE, because the extension WAS connected to the
// owning process. Now we proxy status/call to the owner over a loopback+token control route.
let _externalOwner = false;
let _externalStatus = null;
let _externalPollTimer = null;
let _httpServer = null;
// [2026-12-19] churn diagnostics: the old code replaced a previous extension socket SILENTLY,
// and the extension reconnected on close → "connected / replacing / connected" every ~4s while
// status() reported extensionConnected:true the whole time. Count it so it can never hide again.
let _replacedCount = 0; // how many times a newer extension socket replaced an older one
let _replacedTotalMs = 0; // summed lifetime of the replaced sockets (short lifetime = churn)

function _log(level, msg) {
  try {
    console.log(`[Bridge] ${level} ${msg}`);
  } catch (e) {
    console.debug("[bridge] swallowed:", e && e.message);
  }
}

/** Loopback HTTP control route (same port as the WS). Token-gated, read/relay only. */
function _handleControl(req, res) {
  const url = String((req && req.url) || "");
  if (!url.startsWith("/control/")) {
    res.writeHead(404, { "content-type": "application/json" });
    return res.end(JSON.stringify({ ok: false, reason: "not-found" }));
  }
  const m = url.match(/[?&]token=([^&]+)/);
  const supplied = m ? decodeURIComponent(m[1]) : "";
  if (!supplied || supplied !== getOrCreateToken()) {
    res.writeHead(403, { "content-type": "application/json" });
    return res.end(JSON.stringify({ ok: false, reason: "bad-token" }));
  }
  if (req.method === "GET" && url.startsWith("/control/status")) {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify(status()));
  }
  if (req.method === "POST" && url.startsWith("/control/call")) {
    let body = "";
    req.on("data", (c) => {
      body += c;
      if (body.length > 65536) req.destroy();
    });
    req.on("end", () => {
      let cmd = {};
      try {
        cmd = JSON.parse(body || "{}");
      } catch (e) {
        _log("WARN", `control call: bad json (${String((e && e.message) || e).slice(0, 80)})`);
        res.writeHead(400, { "content-type": "application/json" });
        return res.end(JSON.stringify({ ok: false, reason: "bad-json" }));
      }
      const timeoutMs = Number(cmd.timeoutMs) || undefined;
      Promise.resolve()
        .then(() => bridgeCall(cmd, { timeoutMs }))
        .then((reply) => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(reply));
        })
        .catch((e) => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({ ok: false, reason: "proxy-error", detail: String((e && e.message) || e).slice(0, 120) }),
          );
        });
    });
    return;
  }
  res.writeHead(405, { "content-type": "application/json" });
  res.end(JSON.stringify({ ok: false, reason: "method-not-allowed" }));
}

let _externalStatusAt = 0;
let _externalFirstTick = null;
let _externalProbeAt = 0;

/** One loopback HTTP request to the bridge control route. Never throws. */
function _httpControl(method, pathname, bodyObj, timeoutMs) {
  const http = require("http");
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (!done) {
        done = true;
        resolve(v);
      }
    };
    const payload = bodyObj ? JSON.stringify(bodyObj) : null;
    const req = http.request(
      {
        host: "127.0.0.1",
        port: BRIDGE_PORT,
        path: `${pathname}${pathname.includes("?") ? "&" : "?"}token=${encodeURIComponent(getOrCreateToken())}`,
        method,
        headers: payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {},
        timeout: timeoutMs || 4000,
      },
      (res) => {
        let b = "";
        res.on("data", (c) => {
          b += c;
        });
        res.on("end", () => {
          try {
            finish(JSON.parse(b));
          } catch (e) {
            console.warn(`[bridge] control reply not JSON (${String((e && e.message) || e).slice(0, 80)})`);
            return finish({ ok: false, reason: "bad-proxy-json" });
          }
        });
      },
    );
    req.on("timeout", () => {
      req.destroy();
      finish({ ok: false, reason: "proxy-timeout" });
    });
    req.on("error", (e) =>
      finish({ ok: false, reason: "proxy-error", detail: String((e && e.message) || e).slice(0, 120) }),
    );
    if (payload) req.write(payload);
    req.end();
  });
}

/** Keep a fresh snapshot of the owning process's status so sync status() stays honest. */
function _startExternalPoll() {
  if (_externalPollTimer) return _externalFirstTick || Promise.resolve(null);
  const tick = () =>
    _httpControl("GET", "/control/status", null, 2000).then((r) => {
      if (r && r.ok) {
        _externalStatus = r;
        _externalStatusAt = Date.now();
      }
      return r;
    });
  _externalFirstTick = tick();
  _externalPollTimer = setInterval(tick, 1500);
  if (_externalPollTimer.unref) _externalPollTimer.unref();
  return _externalFirstTick;
}

/** [2026-12-19] Lazy one-shot probe for sync status(): a process that never called
 *  ensureSidecar() (the common case — the watchdog owns 8771) had no idea the bridge was
 *  owned elsewhere, so it reported extensionConnected:false — a LIE. Rate-limited; if the
 *  owner answers we adopt it and keep polling, so the NEXT status() call is honest. */
function _probeExternalOnce(minIntervalMs = 5000) {
  if (_externalOwner || isRunning()) return;
  const now = Date.now();
  if (now - _externalProbeAt < minIntervalMs) return;
  _externalProbeAt = now;
  _httpControl("GET", "/control/status", null, 1500).then((r) => {
    if (r && r.ok) {
      _externalOwner = true;
      _externalStatus = r;
      _externalStatusAt = Date.now();
      _startExternalPoll();
    }
  });
}

function _tokenPath() {
  try {
    const { getPath } = require("../runtime/paths");
    return getPath("bridgeToken");
  } catch (_) {
    return null;
  }
}

function getOrCreateToken() {
  if (_token) return _token;
  const p = _tokenPath();
  try {
    if (p && fs.existsSync(p)) {
      const t = JSON.parse(fs.readFileSync(p, "utf8")).token;
      if (t && /^[a-f0-9]{32,64}$/.test(t)) {
        _token = t;
        return _token;
      }
    }
  } catch (e) {
    console.debug("[bridge] swallowed:", e && e.message);
  }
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
  return (!!_server && _listening) || _externalOwner;
}

function extensionConnected() {
  return !!_ext && _ext.ws.readyState === 1; // OPEN
}

/** Start the loopback listener. Idempotent. Never throws. */
function ensureSidecar() {
  if (isRunning()) {
    return { ok: true, port: BRIDGE_PORT, alreadyRunning: true, ...(_externalOwner ? { externalOwner: true } : {}) };
  }
  if (_server) {
    // previous attempt existed but died — fall through and rebuild below
    try {
      _server.close();
    } catch (e) {
      console.debug("[bridge] swallowed:", e && e.message);
    }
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
    // [2026-12-19] WS and the HTTP control route share ONE loopback port, so other YOY
    // processes can read the truth and drive calls without touching the extension socket.
    const http = require("http");
    const httpServer = http.createServer((req, res) => _handleControl(req, res));
    const wss = new WebSocketServer({ server: httpServer });
    _server = wss;
    _httpServer = httpServer;

    wss.on("connection", (ws, req) => {
      const url = String((req && req.url) || "");
      const m = url.match(/[?&]token=([^&]+)/);
      const supplied = m ? decodeURIComponent(m[1]) : "";
      if (!supplied || supplied !== getOrCreateToken()) {
        _log("WARN", "connection rejected: token mismatch");
        try {
          ws.close(4001, "bad-token");
        } catch (e) {
          console.debug("[bridge] swallowed:", e && e.message);
        }
        return;
      }
      // single-tenant: replace any previous extension connection
      if (_ext) {
        const lived = Date.now() - _ext.since;
        _replacedCount += 1;
        _replacedTotalMs += lived;
        _log("INFO", `new extension socket — replacing previous connection (lived ${lived}ms)`);
        try {
          _ext.ws.close(4000, "replaced");
        } catch (e) {
          console.debug("[bridge] swallowed:", e && e.message);
        }
      }
      _ext = { ws, version: "unknown", since: Date.now() };

      ws.on("message", (raw) => {
        let msg = null;
        try {
          msg = JSON.parse(String(raw));
        } catch (_) {
          return;
        }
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
            resolve({
              id,
              ok: false,
              reason: "extension-disconnected",
              hint: "Reload the YOY Bridge extension (chrome://extensions → reload), then retry.",
            });
          }
          _pending = new Map();
        }
      });
    });

    wss.on("error", (e) => {
      _log("ERROR", `server error: ${e.message}`);
    });

    httpServer.on("listening", () => {
      _listening = true;
      _log("INFO", `sidecar listening on 127.0.0.1:${BRIDGE_PORT}`);
      resolve({ ok: true, port: BRIDGE_PORT });
      // zero-touch: hand the token to the extension as soon as we are up (no user action)
      setTimeout(() => {
        provisionExtension({ timeoutMs: 4000 }).catch(() => {});
      }, 1200);
    });

    // Port collision or bind failure surfaces via 'error' — resolve once
    httpServer.on("error", function once(e) {
      httpServer.off("error", once);
      _listening = false;
      _server = null;
      _httpServer = null;
      const detail = String((e && e.message) || e).slice(0, 140);
      // [2026-12-19] EADDRINUSE = another YOY process owns a LIVE sidecar. That is NOT a
      // failure: the extension is connected to THAT process. Proxy to it so status() and
      // bridgeCall() tell the truth instead of reporting "extension-not-connected".
      if (e && e.code === "EADDRINUSE") {
        _externalOwner = true;
        // [2026-12-19] wait for the FIRST snapshot before resolving: previously the caller got
        // externalOwner:true while the snapshot was still empty → status() said
        // extensionConnected:false for up to one poll interval (the same lie, one layer down).
        Promise.resolve(_startExternalPoll()).then(() =>
          resolve({
            ok: true,
            alreadyRunning: true,
            externalOwner: true,
            port: BRIDGE_PORT,
            hint: "another YOY process owns the bridge — proxying status/calls to it",
          }),
        );
        return;
      }
      resolve({
        ok: false,
        reason: "bind-failed",
        detail,
        hint: `Port ${BRIDGE_PORT} busy? Another YOY instance owns the bridge.`,
      });
    });

    httpServer.listen(BRIDGE_PORT, "127.0.0.1");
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
  if (_externalOwner) {
    // [2026-12-19] the extension belongs to the owning process — relay the call through
    // its loopback control route instead of pretending we are disconnected.
    return await _httpControl("POST", "/control/call", { ...cmd, timeoutMs }, timeoutMs + 2000);
  }
  if (!extensionConnected()) {
    return {
      ok: false,
      reason: "extension-not-connected",
      hint: 'chrome://extensions → Developer mode → Load unpacked → resources/extensions/yoy-bridge, then in its service worker console run: chrome.storage.local.set({ bridgeToken: "<TOKEN>" }) and reload it. Get the token from browser_bridge action=status.',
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
      resolve({
        id,
        ok: false,
        reason: "timeout",
        hint: `Extension did not answer within ${timeoutMs}ms. If the page has no matching frame, pass frameUrlContains.`,
      });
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
  if (!_externalOwner && !isRunning()) {
    // [2026-12-19] neither owning the port nor probed yet — never claim the extension is absent.
    // Kick a rate-limited probe so the next call knows the truth.
    _probeExternalOnce();
  }
  if (_externalOwner) {
    const snap = _externalStatus || {};
    return {
      ok: true,
      sidecarRunning: true,
      port: BRIDGE_PORT,
      bind: "127.0.0.1",
      externalOwner: true,
      proxiedTo: `127.0.0.1:${BRIDGE_PORT}`,
      extensionConnected: !!snap.extensionConnected,
      extensionVersion: snap.extensionVersion || null,
      connectedSince: snap.connectedSince || null,
      pendingCalls: snap.pendingCalls || 0,
      replacedCount: snap.replacedCount || 0,
      avgReplacedLifetimeMs: snap.avgReplacedLifetimeMs == null ? null : snap.avgReplacedLifetimeMs,
      tokenPreview: getOrCreateToken().slice(0, 6) + "…" + getOrCreateToken().slice(-4),
      snapshotAgeMs: _externalStatusAt ? Date.now() - _externalStatusAt : null,
    };
  }
  const localOwner = isRunning();
  return {
    ok: true,
    sidecarRunning: localOwner,
    port: BRIDGE_PORT,
    bind: "127.0.0.1",
    // honesty: with no listener of our own we cannot see the extension — null (unknown), not false.
    extensionConnected: localOwner ? extensionConnected() : null,
    ownershipKnown: localOwner,
    hint: localOwner
      ? undefined
      : "no bridge listener in this process yet — probed the current owner; call browser_bridge action=ensure for a definitive answer",
    extensionVersion: _ext ? _ext.version : null,
    connectedSince: _ext ? new Date(_ext.since).toISOString() : null,
    pendingCalls: _pending.size,
    // churn visibility: a healthy link has replacedCount === 0 and a connection age that grows.
    // A rising replacedCount with a small avgReplacedLifetimeMs = the ping-pong bug is back.
    replacedCount: _replacedCount,
    avgReplacedLifetimeMs: _replacedCount ? Math.round(_replacedTotalMs / _replacedCount) : null,
    tokenPreview: getOrCreateToken().slice(0, 6) + "…" + getOrCreateToken().slice(-4),
  };
}

/** _cdpGet — tiny GET against the local CDP HTTP endpoint. Never throws. */
function _cdpGet(pathname, timeoutMs) {
  const http = require("http");
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (!done) {
        done = true;
        resolve(v);
      }
    };
    const req = http.get({ host: "127.0.0.1", port: 9222, path: pathname, timeout: timeoutMs || 1500 }, (res) => {
      let b = "";
      res.on("data", (c) => {
        b += c;
      });
      res.on("end", () => {
        Promise.resolve()
          .then(() => JSON.parse(b))
          .then((parsed) => finish({ ok: true, data: parsed }))
          .catch(() => finish({ ok: false, reason: "bad-json" }));
      });
    });
    req.on("timeout", () => {
      req.destroy();
      finish({ ok: false, reason: "timeout" });
    });
    req.on("error", (e) => finish({ ok: false, reason: String((e && e.message) || e).slice(0, 80) }));
  });
}

/**
 * _enableDeveloperModeAndReload() — Chrome disables unpacked extensions unless the profile has
 * developer mode ON ("unsupportedDeveloperExtension"), which keeps the MV3 service worker from
 * ever starting. Flip developer mode on through a throwaway chrome://extensions tab (the only
 * context that exposes chrome.developerPrivate), reload the extension, close the tab. Never throws.
 */
async function _enableDeveloperModeAndReload(extId) {
  if (!extId) return { ok: false, reason: "no-extension-id" };
  const ver = await _cdpGet("/json/version", 1500);
  const wsUrl = ver.ok && ver.data && ver.data.webSocketDebuggerUrl;
  if (!wsUrl) return { ok: false, reason: "no-browser-ws" };
  const WebSocket = require("ws");
  const call = (ws, id, method, params) =>
    new Promise((resolve) => {
      const onmsg = (raw) => {
        let m = null;
        try {
          m = JSON.parse(String(raw));
        } catch (_) {
          return;
        }
        if (!m || m.id !== id) return;
        ws.off("message", onmsg);
        resolve(m);
      };
      ws.on("message", onmsg);
      try {
        ws.send(JSON.stringify({ id, method, params }));
      } catch (_) {
        resolve({ error: { message: "send-failed" } });
      }
    });

  const bws = new WebSocket(wsUrl);
  await new Promise((r) => {
    bws.on("open", r);
    bws.on("error", r);
  });
  try {
    const made = await call(bws, 1, "Target.createTarget", { url: "chrome://extensions" });
    const tid = made.result && made.result.targetId;
    if (!tid) return { ok: false, reason: "no-target" };
    let pwsUrl = null;
    for (let i = 0; i < 10 && !pwsUrl; i++) {
      await new Promise((r) => setTimeout(r, 300));
      const l = await _cdpGet("/json/list", 1500);
      const p = (l.ok ? l.data : []).find((t) => t.id === tid);
      if (p && p.webSocketDebuggerUrl) pwsUrl = p.webSocketDebuggerUrl;
    }
    if (pwsUrl) {
      const pws = new WebSocket(pwsUrl);
      await new Promise((r) => {
        pws.on("open", r);
        pws.on("error", r);
      });
      const expr =
        "(async function(){try{var c=await chrome.developerPrivate.getProfileConfiguration();" +
        "if(!c.inDeveloperMode){await chrome.developerPrivate.updateProfileConfiguration({inDeveloperMode:true});}" +
        "try{await chrome.developerPrivate.reload(" +
        JSON.stringify(extId) +
        ",{failQuietly:true});}catch(e){}" +
        "return 'ok';}catch(e){return 'ERR '+e.message;}})()";
      await call(pws, 2, "Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
      try {
        pws.close();
      } catch (e) {
        console.debug("[bridge] swallowed:", e && e.message);
      }
    }
    await call(bws, 3, "Target.closeTarget", { targetId: tid });
    _log("INFO", "developer mode enabled + extension reloaded via chrome://extensions");
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: "devmode-failed", detail: String((e && e.message) || e).slice(0, 100) };
  } finally {
    try {
      bws.close();
    } catch (e) {
      console.debug("[bridge] swallowed:", e && e.message);
    }
  }
}

/**
 * _loadExtensionViaCdp() — load the unpacked YOY Bridge extension into the running Chrome.
 *
 * WHY: Chrome 159 ignores --load-extension (official build) and CDP Extensions.loadUnpacked is
 * session-scoped, so a restarted Chrome loses the extension. YOY launches Chrome itself, so
 * YOY can always re-load it here — zero user action. Never throws.
 */
const BRIDGE_EXT_DIR = path.join(__dirname, "..", "..", "resources", "extensions", "yoy-bridge");

async function _loadExtensionViaCdp(opts) {
  if (!fs.existsSync(path.join(BRIDGE_EXT_DIR, "manifest.json")))
    return { ok: false, reason: "extension-dir-missing", detail: BRIDGE_EXT_DIR };
  const ver = await _cdpGet("/json/version", 1500);
  if (!ver.ok) return { ok: false, reason: "cdp-unreachable", detail: ver.reason };
  const wsUrl = ver.data && ver.data.webSocketDebuggerUrl;
  if (!wsUrl) return { ok: false, reason: "no-browser-ws" };
  const WebSocket = require("ws");
  const res = await new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (!done) {
        done = true;
        resolve(v);
      }
    };
    const ws = new WebSocket(wsUrl);
    const shut = () => {
      if (ws && (ws.readyState === 0 || ws.readyState === 1)) ws.close();
    };
    const timer = setTimeout(
      () => {
        shut();
        finish({ ok: false, reason: "timeout" });
      },
      (opts && opts.timeoutMs) || 4000,
    );
    ws.on("open", () => {
      ws.send(JSON.stringify({ id: 1, method: "Extensions.loadUnpacked", params: { path: BRIDGE_EXT_DIR } }));
    });
    ws.on("message", (raw) => {
      let m = null;
      try {
        m = JSON.parse(String(raw));
      } catch (_) {
        return;
      }
      if (!m || m.id !== 1) return;
      clearTimeout(timer);
      shut();
      if (m.error)
        return finish({ ok: false, reason: "cdp-error", detail: String(m.error.message || "").slice(0, 120) });
      finish({ ok: true, id: m.result && m.result.id });
    });
    ws.on("error", (e) => {
      clearTimeout(timer);
      finish({ ok: false, reason: "ws-error", detail: String((e && e.message) || e).slice(0, 80) });
    });
  });
  if (!res.ok) return res;
  _log("INFO", `bridge extension loaded via CDP (id=${res.id || "?"})`);
  return res;
}

/**
 * provisionExtension() — ZERO-TOUCH token delivery to the YOY Bridge extension.
 *
 * WHY: the install hint told the user to run chrome.storage.local.set({bridgeToken}) inside the
 * extension's service-worker console — impossible for a remote user on Telegram — and status()
 * only ever exposed a PREVIEW (first6…last4), so the full token was unobtainable. YOY launches
 * Chrome itself, so YOY can hand the token over directly through CDP. No user action, ever.
 */
function provisionExtension(opts) {
  return _provisionInner(opts).catch((e) => ({
    ok: false,
    reason: "provision-threw",
    detail: String((e && e.message) || e).slice(0, 100),
  }));
}

async function _provisionInner(opts) {
  if (extensionConnected()) return { ok: true, already: true, hint: "extension already connected — nothing to do" };
  const token = getOrCreateToken();
  const list = await _cdpGet("/json/list", 1500);
  if (!list.ok)
    return {
      ok: false,
      reason: "cdp-unreachable",
      detail: list.reason,
      hint: "Chrome must be running with a CDP port (YOY launches it on 9222).",
    };
  const _findSw = (arr) =>
    (Array.isArray(arr) ? arr : []).find(
      (t) =>
        t &&
        t.type === "service_worker" &&
        /^chrome-extension:\/\//.test(String(t.url || "")) &&
        /background\.js/.test(String(t.url || "")),
    );
  let sw = _findSw(list.data);
  if (!sw || !sw.webSocketDebuggerUrl) {
    // [2026-12-19] Chrome 159 ignores --load-extension and CDP Extensions.loadUnpacked is
    // session-scoped (a Chrome restart drops it). YOY launches Chrome itself, so YOY must
    // re-load the extension on every launch — then re-scan for its service worker.
    const loaded = await _loadExtensionViaCdp();
    if (!loaded.ok)
      return {
        ok: false,
        reason: loaded.reason || "extension-load-failed",
        detail: loaded.detail,
        hint: "Chrome is up but the YOY Bridge extension could not be loaded — see detail.",
      };
    // [2026-12-19] An unpacked extension stays DISABLED (unsupportedDeveloperExtension) unless
    // the profile has developer mode ON — so its service worker never starts. Flip it on,
    // reload the extension, then poll for the worker (it appears within ~1s).
    await _enableDeveloperModeAndReload(loaded.id);
    for (let i = 0; i < 8 && !sw; i++) {
      const l = await _cdpGet("/json/list", 1500);
      sw = _findSw(l.ok ? l.data : []);
      if (!sw) await new Promise((r) => setTimeout(r, 400));
    }
  }
  if (!sw || !sw.webSocketDebuggerUrl)
    return {
      ok: false,
      reason: "extension-target-not-found",
      hint: "One-time: chrome://extensions → Developer mode → Load unpacked → resources/extensions/yoy-bridge.",
    };

  const WebSocket = require("ws");
  const expr =
    "chrome.storage.local.set({bridgeToken:" +
    JSON.stringify(token) +
    '}).then(function(){setTimeout(function(){chrome.runtime.reload();},250);return "ok";})';

  const res = await new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (!done) {
        done = true;
        resolve(v);
      }
    };
    const ws = new WebSocket(sw.webSocketDebuggerUrl);
    const shut = () => {
      if (ws && (ws.readyState === 0 || ws.readyState === 1)) ws.close();
    };
    const timer = setTimeout(
      () => {
        shut();
        finish({ ok: false, reason: "timeout" });
      },
      (opts && opts.timeoutMs) || 4000,
    );
    ws.on("open", () => {
      ws.send(
        JSON.stringify({
          id: 1,
          method: "Runtime.evaluate",
          params: { expression: expr, awaitPromise: true, returnByValue: true },
        }),
      );
    });
    ws.on("message", (raw) => {
      let m = null;
      Promise.resolve()
        .then(() => JSON.parse(String(raw)))
        .then((parsed) => {
          m = parsed;
          if (!m || m.id !== 1) return;
          clearTimeout(timer);
          shut();
          if (m.error)
            return finish({ ok: false, reason: "cdp-error", detail: String(m.error.message || "").slice(0, 100) });
          finish({ ok: true });
        })
        .catch(() => {});
    });
    ws.on("error", (e) => {
      clearTimeout(timer);
      finish({ ok: false, reason: "ws-error", detail: String((e && e.message) || e).slice(0, 80) });
    });
  });

  if (!res.ok) return res;
  _log("INFO", "token provisioned into extension storage — extension reloads and reconnects by itself");
  return { ok: true, provisioned: true, hint: "no user action needed — the extension reconnects automatically" };
}

module.exports = {
  ensureSidecar,
  bridgeCall,
  status,
  getOrCreateToken,
  isRunning,
  extensionConnected,
  provisionExtension,
};
