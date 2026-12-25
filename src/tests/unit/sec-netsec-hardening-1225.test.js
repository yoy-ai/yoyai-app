/**
 * sec-netsec-hardening-1225.test.js — behaviour pins for the 2026-12-25
 * network-surface audit (GraceRoy).
 *
 * The audit showed the app was NOT "zero ports": FileLinkServer listened on
 * 0.0.0.0 with ONE shared token and no TTL, and WebhookServer answered with a
 * wildcard CORS header plus app name + version on an unauthenticated /health.
 * These pins stop any of it from silently coming back.
 */
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "../..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("FileLinkServer binds loopback by default — 0.0.0.0 needs allowLan", () => {
  const src = read("main/file-link-server.js");
  assert.ok(!/listen\([^)]*"0\.0\.0\.0"/.test(src), "no unconditional 0.0.0.0 listen");
  assert.ok(src.includes("this.allowLan = opts.allowLan === true"), "LAN must be an explicit opt-in");
  assert.ok(
    src.includes('this.bindHost = opts.bindHost || (this.allowLan ? "0.0.0.0" : "127.0.0.1")'),
    "bindHost defaults to loopback",
  );
});

test("FileLinkServer: token check is constant-time and expires (TTL)", () => {
  const src = read("main/file-link-server.js");
  assert.ok(src.includes("crypto.timingSafeEqual"), "token compare must be timing-safe");
  assert.ok(src.includes("this.tokenTtlMs"), "token TTL must exist");
  assert.ok(src.includes("_tokenOk("), "token check goes through _tokenOk");
  assert.ok(!src.includes("m[1] !== this.token"), "no raw token string compare");
});

test("FileLinkServer: default instance reports a loopback host", async () => {
  const { FileLinkServer } = require("../../main/file-link-server");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-sec1225-"));
  fs.mkdirSync(path.join(tmp, "projects"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "projects", "a.txt"), "hi");
  const srv = new FileLinkServer({ root: tmp });
  const info = await srv.start();
  try {
    assert.strictEqual(info.host, "127.0.0.1", "default host must be loopback");
  } finally {
    await srv.stop();
  }
});

test("WebhookServer: CORS is localhost-only — no wildcard", () => {
  const src = read("webhooks/index.js");
  assert.ok(!/setHeader\("Access-Control-Allow-Origin", "\*"\)/.test(src), "wildcard CORS must be gone");
  assert.ok(src.includes('res.setHeader("Access-Control-Allow-Origin", _corsOrigin)'), "CORS echoes a checked origin");
});

test("WebhookServer: /health does not fingerprint the app", () => {
  const src = read("webhooks/index.js");
  assert.ok(!src.includes('app: "YOY AI Agent"'), "no app name in the health payload");
  assert.ok(src.includes('JSON.stringify({ status: "ok" })'), "minimal health payload");
});
