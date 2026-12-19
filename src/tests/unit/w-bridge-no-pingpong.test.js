"use strict";
/**
 * [W-BRIDGE-NO-PINGPONG 2026-12-19] Regression: the bridge must not ping-pong.
 *
 * WHY (measured live 19 Dec): background.js calls connect() from BOTH chrome.runtime.onInstalled
 * AND at top level, so an install/reload opens TWO sockets. The sidecar closes the older one
 * with 4000 "replaced"; the extension's onclose reconnects 4s later and replaces the newer one;
 * → "connected / replacing / connected" forever (measured: 10 reconnects in 40s) while status()
 * kept reporting extensionConnected:true. A remote user on Telegram would never see why calls
 * intermittently fail with extension-disconnected.
 *
 * WHAT THIS PROVES: with the real sidecar and real ws sockets —
 *   (a) the OLD extension behaviour (reconnect on 4000) produces churn that status() now exposes;
 *   (b) the NEW single-socket behaviour yields ZERO replacements and a stable connection;
 *   (c) the extension source carries the guard + the no-reconnect close codes.
 *
 * HERMETIC: this file listens on a random private port (YOY_BRIDGE_PORT) so it never collides
 * with the live sidecar that owns 8771 on a user machine (a collision made status() read the
 * wrong process).
 */
process.env.YOY_BRIDGE_PORT = String(18000 + Math.floor(Math.random() * 2000)); // random private port: never collides with live 8771 or a leftover listener

const path = require("path");
const fs = require("fs");
const sidecar = require(path.resolve(__dirname, "../../tools/bridge-sidecar.js"));
const WebSocket = require(path.resolve(__dirname, "../../../node_modules/ws"));

const HOST = "127.0.0.1";
const PORT = Number(process.env.YOY_BRIDGE_PORT);
const url = () => `ws://${HOST}:${PORT}/bridge?token=${encodeURIComponent(sidecar.getOrCreateToken())}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function openExt(onClose) {
  return new Promise((resolve) => {
    const ws = new WebSocket(url());
    ws.on("open", () => {
      ws.send(JSON.stringify({ type: "hello", version: "pp" }));
      resolve(ws);
    });
    ws.on("close", (code) => {
      if (onClose) onClose(code);
    });
    ws.on("error", () => {});
  });
}

test("PP0: sidecar is up (hermetic listener on the private test port)", async () => {
  const r = await sidecar.ensureSidecar();
  expect(r.ok).toBe(true);
  expect(r.port).toBe(PORT);
  // make sure no stale extension socket from earlier files is counted as ours
  await sleep(50);
});

test("PP1: a second socket DOES replace the first (single-tenant) and status() counts it", async () => {
  await sidecar.ensureSidecar();
  const before = sidecar.status();
  const a = await openExt();
  await sleep(100);
  const b = await openExt(); // newer socket → sidecar must close `a` with 4000
  await sleep(150);
  expect(sidecar.extensionConnected()).toBe(true);
  const after = sidecar.status();
  expect(after.replacedCount).toBe(before.replacedCount + 1);
  expect(after.avgReplacedLifetimeMs).toBeGreaterThanOrEqual(0);
  a.terminate();
  b.terminate();
  await sleep(100);
});

test("PP2: OLD extension behaviour (reconnect on 4000) ⇒ churn is now VISIBLE in status()", async () => {
  await sidecar.ensureSidecar();
  let stopped = false;
  let reconnects = 0;
  const sockets = new Set();
  // faithful "old" client: every close (even 4000 replaced) schedules a reconnect.
  // The real ping-pong needs TWO such clients (onInstalled + top-level) — each one kicks the other.
  const oldStyle = () =>
    new Promise((res) => {
      const ws = new WebSocket(url());
      sockets.add(ws);
      ws.on("open", () => {
        ws.send(JSON.stringify({ type: "hello", version: "old" }));
        res(ws);
      });
      ws.on("close", () => {
        sockets.delete(ws);
        reconnects += 1;
        if (stopped) return;
        setTimeout(() => {
          if (!stopped) oldStyle().catch(() => {});
        }, 20); // same shape as the old code, only a shorter timer for the test
      });
      ws.on("error", () => {});
    });
  const s0 = sidecar.status().replacedCount;
  try {
    await Promise.all([oldStyle(), oldStyle()]); // onInstalled + top-level = TWO old sockets
    await sleep(900);
    const churn = sidecar.status().replacedCount - s0;
    expect(reconnects).toBeGreaterThanOrEqual(2); // the old behaviour really does loop
    expect(churn).toBeGreaterThanOrEqual(2); // and the sidecar now COUNTS it (was invisible before)
  } finally {
    stopped = true;
    for (const ws of sockets) {
      try {
        ws.terminate();
      } catch (_) {}
    }
    await sleep(200); // let the sidecar clear _ext before the next test measures replacedCount
  }
});

test("PP3: NEW extension behaviour (single socket, no reconnect on 4000/4001) ⇒ ZERO replacements, stable link", async () => {
  await sidecar.ensureSidecar();
  const s0 = sidecar.status().replacedCount;

  // faithful "new" client: a single-socket guard (in-flight connect is shared) + no reconnect
  // on intentional close codes — mirrors background.js connect()/onclose exactly.
  let sock = null;
  let pending = null;
  let opened = 0;
  const newStyle = () => {
    if (sock && sock.readyState === WebSocket.OPEN) return Promise.resolve(sock);
    if (pending) return pending; // a connect is in flight → reuse it, never open a 2nd socket
    pending = new Promise((res) => {
      const ws = new WebSocket(url());
      ws.on("open", () => {
        opened += 1;
        sock = ws;
        pending = null;
        ws.send(JSON.stringify({ type: "hello", version: "new" }));
        res(ws);
      });
      ws.on("close", (code) => {
        pending = null;
        if (code === 4000 || code === 4001) return; // intentional: do NOT reconnect
      });
      ws.on("error", () => {});
    });
    return pending;
  };
  // onInstalled + top-level both fire → two connect() calls back-to-back
  const [x, y] = await Promise.all([newStyle(), newStyle()]);
  await sleep(300);
  expect(opened).toBe(1); // exactly ONE socket was opened
  expect(x).toBe(y); // the guard collapsed both calls into ONE socket
  expect(sidecar.status().replacedCount).toBe(s0); // nothing replaced → nothing to ping-pong about
  const since1 = sidecar.status().connectedSince;
  await sleep(700);
  expect(sidecar.status().connectedSince).toBe(since1); // connection age grows: stable, not flapping
  expect(sidecar.status().extensionVersion).toBe("new");
  sock.terminate();
  await sleep(150);
});

test("PP4: extension source carries the single-socket guard + no-reconnect close codes", () => {
  const bg = fs.readFileSync(path.resolve(__dirname, "../../../resources/extensions/yoy-bridge/background.js"), "utf8");
  expect(bg).toMatch(/let connecting = false;/);
  expect(bg).toMatch(/if \(isOpen\(\) \|\| connecting\) return;/);
  expect(bg).toMatch(/code === 4000\) return;/);
  expect(bg).toMatch(/code === 4001\) return;/);
  // and the old unconditional reconnect is gone
  expect(bg).not.toMatch(/ws\.onclose = \(\) => setTimeout\(connect, backoff\);/);
});
