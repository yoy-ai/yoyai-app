// w1109-webhooks-silent-catch.test.js — [2026-11-09 18:14 AME heartbeat]
//
// [2026-12-25 netsec] /health is an UNAUTHENTICATED endpoint reachable through
// the Cloudflare tunnel — it must NOT fingerprint the app (no app name, no
// version). The old "version-degrade trail" pin (package.json unreadable →
// one [Webhook] warn + /health "unknown") is obsolete: the server no longer
// reads package.json at all, and /health now answers { status: "ok" } only.
//
// WHY THIS EXISTS:
//   audit-silent-catch.cjs flagged src/webhooks/index.js with 2 sites
//   (L16 SILENT + L176 EMPTY, 1801 ledger 備料, unclaimed).
//   Fix policy (Bible §5 / W1109 lane #1460/#1461/#1463 convention):
//   observable trail, zero behaviour change — fail-open preserved.
//
// WHAT THIS PINS:
//   B1 /health answers 200 with { status: "ok" } ONLY — no app/version leak
//   B2 boot path emits zero [Webhook] degrade warns
//   S  source pins: no bare catch; /health response is status-only;
//      EADDRINUSE cleanup sentinel present inside the braces

const net = require("net");
const fs = require("fs");
const path = require("path");

const SRC = path.resolve(__dirname, "../../webhooks/index.js");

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
        reject(new Error("health timeout"));
      });
  });

// B1 — hardened /health: status only, no fingerprint
describe("w1109 webhooks silent-catch (B1 hardened /health)", () => {
  test("B1 /health answers 200 with {status:ok} only — no app/version field", async () => {
    let server;
    try {
      delete require.cache[require.resolve(SRC)];
      const { WebhookServer } = require(SRC);
      const port = await freePort();
      const ws = new WebhookServer({ port });
      ws.start();
      // wait for the listener
      await new Promise((r) => setTimeout(r, 300));
      server = ws;
      const res = await httpGet(port, "/health");
      expect(res.status).toBe(200);
      const body = JSON.parse(res.body);
      expect(body).toEqual({ status: "ok" }); // fail-open, zero fingerprint
      expect(body.app).toBeUndefined();
      expect(body.version).toBeUndefined();
    } finally {
      delete require.cache[require.resolve(SRC)];
      if (server) await server.stop().catch(() => {}); // [Debt #7] lifecycle stop; running is a getter now
    }
  });

  test("B2 boot path → zero [Webhook] degrade warns", async () => {
    const warns = [];
    const origWarn = console.warn;
    console.warn = (...a) => warns.push(a.join(" "));
    let server;
    try {
      delete require.cache[require.resolve(SRC)];
      const { WebhookServer } = require(SRC);
      const port = await freePort();
      const ws = new WebhookServer({ port });
      ws.start();
      await new Promise((r) => setTimeout(r, 300));
      server = ws;
      const res = await httpGet(port, "/health");
      expect(res.status).toBe(200);
    } finally {
      console.warn = origWarn;
      delete require.cache[require.resolve(SRC)];
      if (server) await server.stop().catch(() => {}); // [Debt #7] lifecycle stop; running is a getter now
    }
    expect(warns.filter((w) => w.includes("[Webhook]"))).toHaveLength(0);
  });
});

// S — source pins (static): no bare catch, trail + sentinel present
describe("w1109 webhooks silent-catch (S source pins)", () => {
  const src = fs.readFileSync(SRC, "utf8");

  test("S1 no bare catch blocks remain", () => {
    expect(src).not.toMatch(/catch\s*(\(_?\))?\s*\{\s*\}/); // no empty catch body
  });

  test("S2 /health response is status-only — no app/version fingerprint", () => {
    expect(src).toContain('JSON.stringify({ status: "ok" })');
    expect(src).not.toMatch(/version:\s*APP_VERSION/);
  });

  test("S3 EADDRINUSE close() cleanup sentinel present inside braces", () => {
    expect(src).toMatch(/catch \(_\) \{\s*\/\* cleanup: expected/);
  });
});
