/**
 * cdp-attached-usability — a Chromium on the CDP port is not proof the browser
 * is DRIVABLE.
 *
 * ROOT CAUSE (2026-12-22 post-mortem): port 9222 was held by another agent
 * instance's windowless clone (--no-startup-window -> 0 page targets).
 * ensureChromeWithDebug() still answered { alreadyRunning: true }, so every
 * CDP call read 0 tabs and the automation reported "no browser".
 *
 * FIX: probe /json/list page targets; if 0, try PUT /json/new?about:blank once
 * and re-probe; still 0 -> ok:false with an actionable error.
 *
 * TEST STRATEGY: real ephemeral localhost HTTP server; no module mocks.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(__dirname, "../../tools/cdp-launch.js");

let server;
let base;
let mode = "zero";
let opened = false;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === "/json/list") {
      res.setHeader("content-type", "application/json");
      const hasPage = mode === "one" || opened;
      res.end(
        JSON.stringify([
          ...(hasPage ? [{ type: "page", url: "about:blank", title: "" }] : []),
          { type: "service_worker", url: "chrome-extension://x/sw.js" },
        ]),
      );
      return;
    }
    if (String(req.url).startsWith("/json/new") && req.method === "PUT") {
      opened = true;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ id: "T1", type: "page", url: "about:blank" }));
      return;
    }
    res.statusCode = 404;
    res.end("nf");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  await new Promise((r) => server.close(r));
});

describe("CDP attached-browser usability gate", () => {
  it("source contract: ensureChromeWithDebug validates page targets before claiming attached", () => {
    const src = fs.readFileSync(SRC, "utf8");
    expect(src).toContain("probePageTargets");
    expect(src).toContain("openBlankPageTarget");
    expect(src).toContain("0 page targets");
    expect(src).toContain("pages: pages.count");
  });

  it("counts only type=page targets (service_worker ignored)", async () => {
    mode = "zero";
    opened = false;
    const m = await import("../../tools/cdp-launch.js");
    const r = await m.probePageTargets(base);
    expect(r.ok).toBe(true);
    expect(r.count).toBe(0);
  });

  it("one page target is reported", async () => {
    mode = "one";
    const m = await import("../../tools/cdp-launch.js");
    const r = await m.probePageTargets(base);
    expect(r.ok).toBe(true);
    expect(r.count).toBe(1);
  });

  it("openBlankPageTarget uses PUT and then a page exists", async () => {
    mode = "zero";
    opened = false;
    const m = await import("../../tools/cdp-launch.js");
    const o = await m.openBlankPageTarget(base);
    expect(o.ok).toBe(true);
    const r = await m.probePageTargets(base);
    expect(r.count).toBe(1);
  });
});
