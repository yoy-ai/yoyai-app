// w1109-webhooks-silent-catch.test.js — [2026-11-09 18:14 AME heartbeat]
//
// WHY THIS EXISTS:
//   audit-silent-catch.cjs flagged src/webhooks/index.js with 2 sites
//   (L16 SILENT + L176 EMPTY, 1801 ledger 備料, unclaimed). The /health
//   "version" field is what ops use to spot version drift; when package.json
//   could not be read the server silently reported "unknown" with zero trail.
//   Fix policy (Bible §5 / W1109 lane #1460/#1461/#1463 convention):
//   observable trail, zero behaviour change — fail-open preserved.
//
// WHAT THIS PINS:
//   B1 package.json require fails → exactly one "[Webhook] package.json
//      unavailable" warn, AND /health still answers 200 "unknown" (fail-open)
//   B2 happy path (package.json readable) → zero [Webhook] degrade warns
//   S  source pins: no bare catch; trail tag present; EADDRINUSE cleanup
//      sentinel comment present inside the braces

const net = require("net");
const fs = require("fs");
const path = require("path");
const Module = require("module");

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

const close = (s) =>
  new Promise((resolve) => {
    if (!s) return resolve();
    try {
      s.close(() => resolve());
    } catch (_) {
      resolve();
    }
  });

// B1 — degraded require: warn exactly once + /health fail-open "unknown"
describe("w1109 webhooks silent-catch (B1 version-degrade trail)", () => {
  test("package.json unreadable → one [Webhook] warn + /health still 200 unknown", async () => {
    const warns = [];
    const origWarn = console.warn;
    console.warn = (...a) => warns.push(a.join(" "));

    const origLoad = Module._load;
    Module._load = function (request, parent) {
      if (
        request.endsWith("package.json") &&
        parent &&
        parent.filename &&
        parent.filename.endsWith("webhooks/index.js")
      ) {
        throw new Error("test: package.json missing");
      }
      return origLoad.apply(this, arguments);
    };

    delete require.cache[require.resolve(SRC)];
    let server;
    try {
      const { WebhookServer } = require(SRC);
      const port = await freePort();
      const ws = new WebhookServer({ port });
      ws.start();
      // wait for the listener
      await new Promise((r) => setTimeout(r, 300));
      server = ws;
      const res = await httpGet(port, "/health");
      expect(res.status).toBe(200);
      expect(JSON.parse(res.body).version).toBe("unknown"); // fail-open unchanged
    } finally {
      Module._load = origLoad;
      console.warn = origWarn;
      delete require.cache[require.resolve(SRC)];
      if (server) await server.stop().catch(() => {}); // [Debt #7] lifecycle stop; running is a getter now
    }

    const hits = warns.filter((w) => w.includes("[Webhook] package.json unavailable"));
    expect(hits.length).toBe(1); // exactly one trail, not per-request noise
  });

  test("B2 happy path → zero [Webhook] degrade warns", async () => {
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
      const v = JSON.parse(res.body).version;
      expect(v).not.toBe("unknown"); // real version read
      expect(typeof v).toBe("string");
      expect(v.length).toBeGreaterThan(0);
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

  test("S2 version-degrade trail tag present", () => {
    expect(src).toContain("[Webhook] package.json unavailable");
  });

  test("S3 EADDRINUSE close() cleanup sentinel present inside braces", () => {
    expect(src).toMatch(/catch \(_\) \{\s*\/\* cleanup: expected/);
  });
});
