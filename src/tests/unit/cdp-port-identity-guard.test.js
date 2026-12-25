/**
 * cdp-port-identity-guard — a TCP listener on the CDP port is NOT proof of a
 * usable browser.
 *
 * ROOT CAUSE (2026-12-15 post-mortem): ensureChromeWithDebug() returned
 * { alreadyRunning: true } as soon as isCDPPortOpen() (a pure TCP connect) was
 * true. Any listener on 9222 — a stale YOY automation Chrome with 0 pages, or
 * an unrelated app — therefore poisoned tier 1 of the browser cascade: every
 * CDP call read 0 targets and the whole automation reported "no browser".
 *
 * FIX: probe /json/version and require a Chromium-family Browser field before
 * claiming an attached browser (same guard firefox-remote.js already uses).
 *
 * TEST STRATEGY: a real ephemeral localhost HTTP server + probeCDPIdentity(base)
 * — no module mocks, so the behaviour is identical on every Node version/CI.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PART = path.join(__dirname, "../../tools/cdp-launch.js");

let server;
let base;
let mode = "chrome";

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url !== "/json/version") {
      res.statusCode = 404;
      res.end("not found");
      return;
    }
    if (mode === "http500") {
      res.statusCode = 500;
      res.end("boom");
      return;
    }
    const bodies = {
      chrome: { Browser: "Chrome/141.0.7390.55" },
      edge: { Browser: "Edg/141.0.3537.57" },
      other: { Browser: "SomeOtherApp/1.0" },
      empty: {},
    };
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(bodies[mode] || bodies.chrome));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  await new Promise((r) => server.close(r));
});

async function probe(m) {
  return await m.probeCDPIdentity(base);
}

describe("CDP port identity guard", () => {
  it("source contract: identity probe exists and /json/version is probed", () => {
    const src = fs.readFileSync(PART, "utf8");
    expect(src).toContain("probeCDPIdentity");
    expect(src).toContain("/json/version");
    expect(src).toContain("not a Chromium DevTools endpoint");
    // the blind alreadyRunning return must be gone
    expect(src).not.toContain("if (await isCDPPortOpen()) return { ok: true, port: CDP_PORT, alreadyRunning: true };");
    // and the guard must only claim the attached browser when the probe is OK
    // [re-anchor 2026-12-19, #5224] the claim now also records WHICH instance it
    // attached to (attached: inst); the `if (id.ok)` gate is unchanged.
    expect(src).toContain("if (id.ok) {");
    // [2026-12-22] the claim now also carries the page-target count — a Chromium
    // with 0 pages is NOT a drivable browser, so the usability gate is pinned too.
    // [2026-12-22] prettier wraps the return onto 7 lines and adds a trailing
    // comma — match the CODE via regex so the contract stays pinned without
    // pinning the formatter's output.
    expect(src).toMatch(
      /return \{\s*ok: true,\s*port: CDP_PORT,\s*alreadyRunning: true,\s*attached: inst,\s*pages: pages\.count,?\s*\}/,
    );
    expect(src).toContain("probePageTargets");
    expect(src).toContain("0 page targets");
  });

  it("port held by a real Chromium DevTools endpoint → ok:true", async () => {
    mode = "chrome";
    const m = await import("../../tools/cdp-launch.js");
    const r = await probe(m);
    expect(r.ok).toBe(true);
    expect(String(r.browser)).toContain("Chrome");
  });

  it("Edge CDP endpoint is accepted (Chromium family)", async () => {
    mode = "edge";
    const m = await import("../../tools/cdp-launch.js");
    const r = await probe(m);
    expect(r.ok).toBe(true);
    expect(String(r.browser)).toContain("Edg");
  });

  it("port held by a NON-Chromium listener → ok:false with actionable error", async () => {
    mode = "other";
    const m = await import("../../tools/cdp-launch.js");
    const r = await probe(m);
    expect(r.ok).toBe(false);
    expect(String(r.error)).toContain("not Chromium");
  });

  it("empty Browser field → ok:false (never treated as Chromium)", async () => {
    mode = "empty";
    const m = await import("../../tools/cdp-launch.js");
    const r = await probe(m);
    expect(r.ok).toBe(false);
  });

  it("HTTP 500 from the port → ok:false", async () => {
    mode = "http500";
    const m = await import("../../tools/cdp-launch.js");
    const r = await probe(m);
    expect(r.ok).toBe(false);
    expect(String(r.error)).toContain("HTTP 500");
  });

  it("probe failure (connection refused) → ok:false, never throws", async () => {
    const m = await import("../../tools/cdp-launch.js");
    // grab a free port, then close it so the connect is refused
    const s2 = http.createServer(() => {});
    await new Promise((r) => s2.listen(0, "127.0.0.1", r));
    const dead = s2.address().port;
    await new Promise((r) => s2.close(r));
    const r = await m.probeCDPIdentity(`http://127.0.0.1:${dead}`);
    expect(r.ok).toBe(false);
    expect(r.ok === false && !!r.error).toBeTruthy();
  });
});
