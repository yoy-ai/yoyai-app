/**
 * YOY Bridge — MV3 service worker (P1 scaffold, 2026-10-24)
 *
 * WHY: CDP cannot reach cross-origin iframes that the target page embeds
 * (Shopify "Terms & Conditions" apps, embedded checkout, third-party widgets).
 * An extension content script with `all_frames:true` CAN. This worker is the
 * transport: it keeps a WebSocket to the YOY sidecar and fans commands out to
 * the right frame.
 *
 * PROTOCOL (YOY <-> worker)
 *   YOY  → { id, action: "click"|"type"|"query"|"frames", selector?, text?, url?
 *            , frameUrlContains?, allFrames? }
 *   worker → { id, ok, results: [{ frameId, url, ok, data|error }] }
 *
 * SECURITY
 *   • Loopback only (`ws://127.0.0.1`), never WAN.
 *   • Shared token in `chrome.storage.local.bridgeToken` must match the hello
 *     frame; mismatched connections are dropped immediately.
 *   • Only the injected content script executes; no remote code (MV3 rule).
 *
 * KEEPALIVE (2026-12-19)
 *   MV3 kills an idle service worker after ~30 s. Two nets keep the link up:
 *   1. a ping over the open WebSocket every 20 s — WS activity resets Chrome's
 *      idle timer (Chrome 116+);
 *   2. a chrome.alarms tick every 30 s — wakes the SW and calls connect() if
 *      it was killed anyway (browser sleep, crash, manual stop).
 *   Without (2) the setTimeout(connect) rearm dies with the worker and the
 *   link stays down until the user reloads the extension.
 */

const SIDECAR_URL = "ws://127.0.0.1:8771/bridge";
const RECONNECT_MS = 4000;
const PING_MS = 20000;
const ALARM_NAME = "yoy-bridge-keepalive";

let ws = null;
let backoff = RECONNECT_MS;
let connecting = false; // single-socket guard: onInstalled + top-level both call connect()
let intentionalClose = false; // set when the sidecar replaces us on purpose
let pingTimer = null;

// If the sidecar already has our socket, a 2nd connect() would make it close the
// 1st (code 4000 "replaced") → onclose → reconnect → replace the 2nd → forever.
function isOpen() {
  return !!ws && ws.readyState === WebSocket.OPEN;
}

function startPing() {
  stopPing();
  pingTimer = setInterval(() => {
    try {
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "ping", t: Date.now() }));
    } catch (_) {}
  }, PING_MS);
}

function stopPing() {
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
}

async function getToken() {
  const { bridgeToken } = await chrome.storage.local.get("bridgeToken");
  return bridgeToken || "";
}

async function connect() {
  if (isOpen() || connecting) return;
  connecting = true;
  const token = await getToken();
  if (!token) {
    connecting = false;
    console.debug("[yoy-bridge] no bridgeToken stored — idle");
    return;
  }
  try {
    ws = new WebSocket(`${SIDECAR_URL}?token=${encodeURIComponent(token)}`);
  } catch (e) {
    connecting = false;
    console.debug("[yoy-bridge] connect failed:", e && e.message);
    return;
  }
  ws.onopen = () => {
    connecting = false;
    backoff = RECONNECT_MS;
    ws.send(JSON.stringify({ type: "hello", version: chrome.runtime.getManifest().version }));
    startPing();
    console.debug("[yoy-bridge] connected");
  };
  ws.onmessage = (ev) => handleCommand(ev.data);
  ws.onclose = (ev) => {
    connecting = false;
    stopPing();
    if (intentionalClose) {
      // The sidecar replaced us with a newer socket: do NOT reconnect (that is the ping-pong).
      intentionalClose = false;
      return;
    }
    if (ev && ev.code === 4000) return; // "replaced" — a newer socket owns the link
    if (ev && ev.code === 4001) return; // bad token — reconnecting cannot fix it
    setTimeout(connect, backoff);
  };
  ws.onerror = () => {
    backoff = Math.min(backoff * 2, 30000);
    try { ws.close(); } catch (_) {}
  };
}

/** Route one command to every eligible frame. */
async function handleCommand(raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch (_) { return; }
  if (msg && msg.type === "pong") return;
  if (!msg || !msg.id || !msg.action) return;

  const tabs = await chrome.tabs.query({ active: true });
  const tab = tabs[0];
  if (!tab) return send({ id: msg.id, ok: false, error: "no-active-tab" });

  let frames = [];
  try {
    frames = await chrome.webNavigation?.getAllFrames?.({ tabId: tab.id }) || [];
  } catch (_) { frames = []; }
  if (!frames.length) frames = [{ frameId: 0, url: tab.url }];
  if (msg.frameUrlContains) frames = frames.filter((f) => String(f.url || "").includes(msg.frameUrlContains));
  if (!msg.allFrames && frames.length > 1) frames = frames.filter((f) => f.frameId === 0);

  const results = await Promise.all(
    frames.map((f) =>
      chrome.tabs
        .sendMessage(tab.id, { __yoyBridge: true, ...msg }, { frameId: f.frameId })
        .then((r) => ({ frameId: f.frameId, url: f.url, ...(r || { ok: false, error: "no-response" }) }))
        .catch((e) => ({ frameId: f.frameId, url: f.url, ok: false, error: String(e && e.message) }))
    )
  );
  send({ id: msg.id, ok: results.some((r) => r.ok), results });
}

function send(obj) {
  try {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
  } catch (_) {}
}

// keepalive net 2: alarms survive the worker being killed — wake it and reconnect.
function armAlarm() {
  try {
    chrome.alarms.create(ALARM_NAME, { periodInMinutes: 0.5 });
  } catch (_) {}
}

if (chrome.alarms && chrome.alarms.onAlarm) {
  chrome.alarms.onAlarm.addListener((a) => {
    if (a && a.name === ALARM_NAME) connect();
  });
}

chrome.runtime.onInstalled.addListener(() => { armAlarm(); connect(); });
chrome.runtime.onStartup.addListener(() => { armAlarm(); connect(); });
armAlarm();
connect();
