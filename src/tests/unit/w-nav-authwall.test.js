"use strict";
/**
 * [W-NAV-AUTHWALL 2026-10-24] Silent-failure killers for web_navigate.
 * Strategy: pure-function tests for detection/classification (no network) +
 * one live integration test against a LOCAL http server for the 200-login trap
 * and the 403 gate. Fixture domains are never contacted (node-fetch fail-fast).
 */
const path = require("path");
const http = require("http");

const MOD = path.resolve(__dirname, "../../tools/web-browser-readonly.js");
const nav = require(MOD);
const { TOOLS, _detectAuthWall, _navErrorReason } = nav;

// ── pure detection ───────────────────────────────────────────────────────────
test("NAV-A1: login form in HTML → wall (login-form)", () => {
  const html =
    '<html><body><h1>Sign in</h1><form action="/session"><input type="email"><input type="password"></form></body></html>';
  const r = _detectAuthWall("https://admin.example.test/", html);
  expect(r.wall).toBe(true);
  expect(r.signal).toBe("login-form");
});

test("NAV-A2: auth-host or auth-path redirect → wall", () => {
  expect(_detectAuthWall("https://accounts.google.com/signin/v2/x", "").signal).toBe("auth-host-or-path");
  expect(_detectAuthWall("https://site.test/login?next=/aw", "").signal).toBe("auth-host-or-path");
  expect(_detectAuthWall("https://site.test/users/sign_in", "").signal).toBe("auth-host-or-path");
  expect(_detectAuthWall("https://okta.com/oauth2/x", "").wall).toBe(true);
});

test("NAV-A3: plain content → no wall", () => {
  expect(_detectAuthWall("https://example.test/", "<html><body>Hello world</body></html>").wall).toBe(false);
  // password input alone (e.g. a password-manager demo page) is not enough…
  expect(_detectAuthWall("https://example.test/docs", '<input type="password">').wall).toBe(false);
});

// ── error classification (never empty, always actionable) ────────────────────
test("NAV-A4: timeout → says timeout + CDP path", () => {
  const e = Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
  const s = _navErrorReason("https://slow.test/", e);
  expect(s).toMatch(/Timeout after 15s/);
  expect(s).toMatch(/CDP browser path/);
});

test("NAV-A5: empty message → never-empty reason with name + next step", () => {
  const s = _navErrorReason("https://blocked.test/", new Error(""));
  expect(s).toMatch(/no message/i);
  expect(s).toMatch(/CDP browser path/);
});

test("NAV-A6: DNS + TLS causes are named", () => {
  const dns = Object.assign(new Error("getaddrinfo ENOTFOUND nope.test"), { cause: { code: "ENOTFOUND" } });
  expect(_navErrorReason("https://nope.test/", dns)).toMatch(/DNS\/network unreachable/);
  const tls = Object.assign(new Error("self signed certificate"), { cause: { code: "CERT_HAS_EXPIRED" } });
  expect(_navErrorReason("https://tls.test/", tls)).toMatch(/TLS\/certificate/);
});

test("NAV-A7: generic message is preserved verbatim", () => {
  expect(_navErrorReason("https://x.test/", new Error("socket hang up"))).toContain("socket hang up");
});

// ── live integration against a local server ──────────────────────────────────
function startServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      if (req.url === "/login") {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end('<html><body><h1>Sign in</h1><form action="/s"><input type="password"></form></body></html>');
      } else if (req.url === "/forbidden") {
        res.writeHead(403, { "Content-Type": "text/html" });
        res.end("Forbidden");
      } else {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end("<html><body><p>Plain page content</p></body></html>");
      }
    });
    srv.listen(0, "127.0.0.1", () => resolve({ srv, port: srv.address().port }));
  });
}

test("NAV-A8: live — 200 login page is reported as loginWall (not success)", async () => {
  const { srv, port } = await startServer();
  try {
    const r = await TOOLS.web_navigate({ url: `http://127.0.0.1:${port}/login` });
    expect(r.ok).toBe(true);
    expect(r.loginWall).toBe(true);
    expect(r.hint).toMatch(/API\/token route/);
  } finally {
    srv.close();
  }
});

test("NAV-A9: live — 403 is reported as loginWall with http-403 signal", async () => {
  const { srv, port } = await startServer();
  try {
    const r = await TOOLS.web_navigate({ url: `http://127.0.0.1:${port}/forbidden` });
    expect(r.loginWall).toBe(true);
    expect(r.authSignal).toBe("http-403");
  } finally {
    srv.close();
  }
});

test("NAV-A10: live — plain page has no loginWall", async () => {
  const { srv, port } = await startServer();
  try {
    const r = await TOOLS.web_navigate({ url: `http://127.0.0.1:${port}/` });
    expect(r.ok).toBe(true);
    expect(r.loginWall).toBeUndefined();
    expect(r.status).toBe(200);
  } finally {
    srv.close();
  }
});

test("NAV-A11: live — refused connection returns actionable error (not empty)", async () => {
  // port 1 on loopback is reliably closed
  const r = await TOOLS.web_navigate({ url: "http://127.0.0.1:1/" });
  expect(r.ok).toBe(false);
  expect(typeof r.error).toBe("string");
  expect(r.error.length).toBeGreaterThan(20);
});
