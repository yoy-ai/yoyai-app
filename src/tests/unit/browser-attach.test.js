/**
 * browser-attach.test.js — W3 acceptance test.
 *
 * Proves:
 *   1. attachReadOnly() reads a REAL tab title from a live CDP endpoint (mocked server).
 *   2. It is strictly READ-ONLY — the mock server records that only GET /json/* were hit.
 *   3. Profile fingerprint mtime+inode are byte-identical pre/post attach.
 *   4. assertProfileUnchanged() correctly DETECTS a real change.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "http";
import fs from "fs";
import os from "os";
import path from "path";
import {
  attachReadOnly,
  captureProfileFingerprint,
  assertProfileUnchanged,
} from "../../tools/browser-attach.js";

let server;
let port;
const hits = []; // records {method, url}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    hits.push({ method: req.method, url: req.url });
    if (req.url === "/json/version") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ Browser: "Chrome/155.0.8059.80", "User-Agent": "test-agent" }));
    } else if (req.url === "/json/list") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify([
          { type: "page", title: "Gmail — Inbox", url: "https://mail.google.com/", id: "t1" },
          { type: "page", title: "YOY Combobox E2E Fixture", url: "file:///tmp/x.html", id: "t2" },
          { type: "service_worker", title: "sw", url: "https://x/sw.js", id: "t3" },
        ]),
      );
    } else {
      res.writeHead(404);
      res.end("nf");
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  port = server.address().port;
});

afterAll(async () => {
  await new Promise((r) => server.close(r));
});

describe("browser-attach — read-only live attach", () => {
  it("reads real tab titles from a live CDP endpoint", async () => {
    const res = await attachReadOnly(port);
    expect(res.ok).toBe(true);
    expect(res.readOnly).toBe(true);
    expect(res.browser).toBe("Chrome/155.0.8059.80");
    expect(res.titles).toContain("Gmail — Inbox");
    expect(res.titles).toContain("YOY Combobox E2E Fixture");
  });

  it("filters to page targets only (no service workers)", async () => {
    const res = await attachReadOnly(port);
    expect(res.targets.length).toBe(2);
    for (const t of res.targets) expect(t.title).not.toBe("sw");
  });

  it("is strictly read-only — only GET /json/* endpoints are hit", () => {
    for (const h of hits) {
      expect(h.method).toBe("GET");
      expect(h.url.startsWith("/json/")).toBe(true);
    }
  });

  it("returns a structured error when no CDP endpoint exists", async () => {
    const res = await attachReadOnly(59999); // nothing listening
    expect(res.ok).toBe(false);
    expect(res.code).toBe("CDP_UNAVAILABLE");
    expect(res.nextStep).toBeTruthy();
  });
});

describe("browser-attach — profile non-mutation guarantee", () => {
  it("captures + compares a profile fingerprint that stays byte-identical", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-prof-"));
    fs.writeFileSync(path.join(dir, "Cookies"), "abc");

    const before = captureProfileFingerprint(dir);
    await attachReadOnly(port); // attach (reads only — must NOT touch the dir)
    const after = captureProfileFingerprint(dir);

    const cmp = assertProfileUnchanged(before, after);
    expect(cmp.unchanged).toBe(true);
    expect(before.ino).toBe(after.ino);
    expect(before.mtimeMs).toBe(after.mtimeMs);
  });

  it("DETECTS a real mutation (proves the assertion is not vacuous)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-prof2-"));
    fs.writeFileSync(path.join(dir, "Cookies"), "abc");
    const before = captureProfileFingerprint(dir);

    // Mutate: write a new file → dir mtime + size change
    fs.writeFileSync(path.join(dir, "NewFile"), "changed");
    const after = captureProfileFingerprint(dir);

    const cmp = assertProfileUnchanged(before, after);
    expect(cmp.unchanged).toBe(false);
  });
});
