// debt7-webhook-port-owner.test.js — [Debt #7 2026-11-13, Charles directive]
//
// WHY THIS EXISTS:
//   Fay crashed 2026-11-13 00:30 with EADDRINUSE 127.0.0.1:3867 × 35 in a
//   loop: the OLD webhook server retried the same port 20×500ms, then
//   relocated port+1 (stranding every consumer on the configured port), then
//   silently gave up — while the dying generation still held the port. Two
//   generations fought; both died; launchd said "not running".
//
//   The port now has ONE owner (ChildLifecycle). These tests pin the NEW
//   contract:
//     D1  bind failure → FAILED immediately, explicit error, NO retry
//     D2  two instances on the same port → second fails fast & explicitly
//     D3  stop() actually releases the port (next bind succeeds)
//     D4  lifecycle states: starting → ready on LISTEN; single-flight start
//     D5  source pins: the retry/relocation machinery is GONE
//
// This file REPLACES p3-125-fixed-port-listen-retry.test.js, which pinned the
// deleted retry-then-relocate behaviour.

const net = require("net");
const fs = require("fs");
const path = require("path");
const { WebhookServer } = require("../../webhooks");
const { STATES } = require("../../runtime/child-lifecycle.js");

const SRC = path.resolve(__dirname, "../../webhooks/index.js");

const listen = (port) =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(port, "127.0.0.1", () => resolve(s));
  });

const close = (s) =>
  new Promise((resolve) => {
    if (!s) return resolve();
    try {
      s.close(() => resolve());
    } catch (_) {
      resolve();
    }
  });

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });

const httpGet = (port, p) =>
  new Promise((resolve, reject) => {
    const http = require("http");
    http
      .get({ host: "127.0.0.1", port, path: p, timeout: 2000 }, (res) => {
        let b = "";
        res.on("data", (c) => (b += c));
        res.on("end", () => resolve({ status: res.statusCode, body: b }));
      })
      .on("error", reject)
      .on("timeout", function () {
        this.destroy();
        reject(new Error("timeout"));
      });
  });

describe("Debt #7 — webhook port has ONE owner and fails fast", () => {
  let blocker = null;
  let server = null;
  const errors = [];

  beforeEach(() => {
    errors.length = 0;
    console.error = (...a) => errors.push(a.join(" "));
  });

  afterEach(async () => {
    console.error.restoreOriginal;
    if (server) {
      await server.stop().catch(() => {});
      await close(server.server);
      server = null;
    }
    await close(blocker);
    blocker = null;
  });

  test("D1 bind failure → FAILED immediately, explicit error, NO retry", async () => {
    const port = await freePort();
    blocker = await listen(port); // simulate the dying generation holding the port

    server = new WebhookServer({ port });
    const t0 = Date.now();
    await expect(server.start()).rejects.toThrow(/EADDRINUSE.*Not retrying/s);

    // fail FAST — the old code waited 10s (20×500ms) before even thinking
    expect(Date.now() - t0).toBeLessThan(2000);

    // lifecycle verdict, not a guess
    expect(server.lifecycle.state).toBe(STATES.FAILED);
    expect(server.running).toBe(false);

    // NO relocation: the port never drifts from what consumers know
    expect(server.port).toBe(port);
    expect(server.configuredPort).toBe(port);
  });

  test("D2 two instances on the same port → second fails fast & explicitly", async () => {
    const port = await freePort();

    const first = new WebhookServer({ port });
    server = first;
    await first.start(); // binds
    expect(first.running).toBe(true);
    expect(first.lifecycle.state).toBe(STATES.READY);

    // the second instance (the crash-loop shape from Fay 00:30)
    const second = new WebhookServer({ port });
    await expect(second.start()).rejects.toThrow(/already in use.*another instance/i);
    expect(second.lifecycle.state).toBe(STATES.FAILED);
    expect(second.running).toBe(false);

    // and the FIRST one is untouched — no fight, no crash loop
    expect(first.running).toBe(true);
    const res = await httpGet(port, "/health");
    expect(res.status).toBe(200);
  });

  test("D3 stop() releases the port — next bind succeeds immediately", async () => {
    const port = await freePort();
    server = new WebhookServer({ port });
    await server.start();

    await server.stop();
    expect(server.running).toBe(false);
    expect(server.lifecycle.state).toBe(STATES.STOPPED);

    // port is genuinely free now — bind it with a raw socket
    const held = await listen(port);
    await close(held);

    // and a fresh WebhookServer can take it straight away (no backoff)
    const next = new WebhookServer({ port });
    const t0 = Date.now();
    await next.start();
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(next.running).toBe(true);
    await next.stop();
  });

  test("D4 single-flight: concurrent start() calls ride the same bind", async () => {
    const port = await freePort();
    server = new WebhookServer({ port });

    const [a, b] = await Promise.all([server.start(), server.start()]);
    expect(a).toBe(b); // same handle — no double bind, no race
    expect(server.lifecycle.state).toBe(STATES.READY);
    expect(server.running).toBe(true);
  });
});

// S — source pins: the deleted machinery stays deleted
describe("Debt #7 — source pins (retry machinery is GONE)", () => {
  const src = fs.readFileSync(SRC, "utf8");

  test("S1 no same-port retry loop", () => {
    expect(src).not.toContain("SAME_PORT_RETRIES");
    expect(src).not.toContain("samePortRetryMs");
  });

  test("S2 no port relocation (port+1 drift)", () => {
    expect(src).not.toContain("RELOCATE_RETRIES");
    expect(src).not.toMatch(/this\.port\+\+/);
  });

  test("S3 no silent give-up — port is owned by ChildLifecycle", () => {
    expect(src).not.toContain("_gaveUp");
    expect(src).toContain("new ChildLifecycle");
    expect(src).toContain("EADDRINUSE"); // the failure is named, not hidden
  });
});
