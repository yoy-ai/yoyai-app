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
 * STATUS: the YOY-side sidecar (ws://127.0.0.1:8771/bridge) is NOT built yet —
 * see README "YOY side" for the 40-line host. Until then this worker idles and
 * reports `no-sidecar` on demand.
 */

const SIDECAR_URL = "ws://127.0.0.1:8771/bridge";
const RECONNECT_MS = 4000;

let ws = null;
let backoff = RECONNECT_MS;

async function getToken() {
  const { bridgeToken } = await chrome.storage.local.get("bridgeToken");
  return bridgeToken || "";
}

async function connect() {
  const token = await getToken();
  if (!token) {
    console.debug("[yoy-bridge] no bridgeToken stored — idle");
    return;
  }
  try {
    ws = new WebSocket(`${SIDECAR_URL}?token=${encodeURIComponent(token)}`);
  } catch (e) {
    console.debug("[yoy-bridge] connect failed:", e && e.message);
    return;
  }
  ws.onopen = () => {
    backoff = RECONNECT_MS;
    ws.send(JSON.stringify({ type: "hello", version: chrome.runtime.getManifest().version }));
    console.debug("[yoy-bridge] connected");
  };
  ws.onmessage = (ev) => handleCommand(ev.data);
  ws.onclose = () => setTimeout(connect, backoff);
  ws.onerror = () => {
    backoff = Math.min(backoff * 2, 30000);
    try { ws.close(); } catch (_) {}
  };
}

/** Route one command to every eligible frame. */
async function handleCommand(raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch (_) { return; }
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

chrome.runtime.onInstalled.addListener(() => connect());
chrome.runtime.onStartup.addListener(() => connect());
connect();
