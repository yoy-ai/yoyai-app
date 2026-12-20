"use strict";
/**
 * [W-BRIDGE-SIDECAR 2026-10-24] Real-socket integration test — no mocks.
 * Starts the sidecar, connects ws clients (bad token + good token), exercises
 * the exact contract the MV3 extension speaks.
 */
// [2026-12-19] hermetic port — never collide with the live sidecar owning 8771 on the user machine
process.env.YOY_BRIDGE_PORT = String(18000 + Math.floor(Math.random() * 2000));
const path = require("path");
const sidecar = require(path.resolve(__dirname, "../../tools/bridge-sidecar.js"));
const WebSocket = require(path.resolve(__dirname, "../../../node_modules/ws"));

// single owner of the bridge address: client URLs and the BS1 assertions both
// derive from these, so a host/port change fails in one place instead of seven.
const HOST = "127.0.0.1";
const PORT = Number(process.env.YOY_BRIDGE_PORT);
const bridgeUrl = (token) => `ws://${HOST}:${PORT}/bridge?token=${encodeURIComponent(token)}`;

test("BS1: ensureSidecar binds loopback and mints a token", async () => {
  const st0 = sidecar.status();
  expect(st0.sidecarRunning).toBe(false);
  const r = await sidecar.ensureSidecar();
  expect(r.ok).toBe(true);
  const st = sidecar.status();
  expect(st.sidecarRunning).toBe(true);
  expect(st.bind).toBe(HOST);
  expect(st.port).toBe(PORT);
  expect(sidecar.getOrCreateToken()).toMatch(/^[a-f0-9]{32,64}$/);
});

test("BS2: wrong-token extension is rejected (fail-closed)", async () => {
  const bad = new WebSocket(bridgeUrl("deadbeef"));
  const closed = await new Promise((res) => {
    bad.on("close", (code) => res(code));
    bad.on("error", () => res(-1));
  });
  expect(closed).toBe(4001);
  expect(sidecar.extensionConnected()).toBe(false);
});

test("BS3: good-token extension answers bridgeCall (ping roundtrip)", async () => {
  const token = sidecar.getOrCreateToken();
  const ext = new WebSocket(bridgeUrl(token));
  await new Promise((r) => ext.on("open", r));
  ext.send(JSON.stringify({ type: "hello", version: "0.1.0-test" }));
  ext.on("message", (raw) => {
    const m = JSON.parse(String(raw));
    if (m.id) {
      // faithful fake: answer every command with one frame result
      ext.send(
        JSON.stringify({
          id: m.id,
          ok: true,
          results: [
            {
              frameId: 3,
              url: "https://embed.example/checkout",
              ok: true,
              data: { url: "https://embed.example/checkout", title: "Terms iframe" },
            },
          ],
        }),
      );
    }
  });
  // give the server a tick to register the connection
  await new Promise((r) => setTimeout(r, 150));
  expect(sidecar.extensionConnected()).toBe(true);

  const reply = await sidecar.bridgeCall({ action: "ping" }, { timeoutMs: 3000 });
  expect(reply.ok).toBe(true);
  expect(reply.results[0].frameId).toBe(3);
  expect(reply.results[0].data.url).toContain("embed.example");
  const st = sidecar.status();
  expect(st.extensionVersion).toBe("0.1.0-test");
  ext.close();
});

test("BS4: silent extension ⇒ timeout with actionable hint (never a hang)", async () => {
  const token = sidecar.getOrCreateToken();
  const mute = new WebSocket(bridgeUrl(token));
  await new Promise((r) => mute.on("open", r));
  mute.send(JSON.stringify({ type: "hello", version: "mute" }));
  await new Promise((r) => setTimeout(r, 150));
  const t0 = Date.now();
  const reply = await sidecar.bridgeCall({ action: "click", selector: "#x" }, { timeoutMs: 1000 });
  expect(reply.ok).toBe(false);
  expect(reply.reason).toBe("timeout");
  expect(Date.now() - t0).toBeLessThan(2500);
  expect(reply.hint).toMatch(/frameUrlContains/);
  mute.close();
});

test("BS5: extension drop mid-call ⇒ pending resolves as extension-disconnected", async () => {
  const token = sidecar.getOrCreateToken();
  const flaky = new WebSocket(bridgeUrl(token));
  await new Promise((r) => flaky.on("open", r));
  flaky.send(JSON.stringify({ type: "hello", version: "flaky" }));
  await new Promise((r) => setTimeout(r, 150));
  const p = sidecar.bridgeCall({ action: "ping" }, { timeoutMs: 8000 });
  await new Promise((r) => setTimeout(r, 200));
  flaky.close(); // dies before answering
  const reply = await p;
  expect(reply.ok).toBe(false);
  expect(reply.reason).toBe("extension-disconnected");
  expect(reply.hint).toMatch(/chrome:\/\/extensions/);
});
