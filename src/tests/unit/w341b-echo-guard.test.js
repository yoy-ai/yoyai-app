import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, test, expect, beforeAll, afterAll, vi } from "vitest";

/**
 * W341b (2026-11-07) — self-echo guard hardening.
 * Incident: 33 byte-identical echoes of our own output arrived as fake "user
 * uploads" via chatlink, feeding an infinite terrazzo report loop.
 * First cut (W341) fingerprinted only data:/file: refs; the MAIN outbound path
 * (W304 relay upload → https URL) slipped through. These tests pin BOTH layers:
 *   1. URL-string registry — deterministic, no network needed to reject
 *   2. byte registry — catches re-hosted/re-encoded copies
 * Plus the intake-side E2E: a sent-by-us URL must NEVER become a user upload.
 */
const nodeRequire = createRequire(import.meta.url);
const { EchoGuard, echoGuard } = nodeRequire("../../chatroom/echo-guard.js");

let tmp;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "w341b-echo-"));
  process.env.YOY_DATA_DIR = tmp;
});
afterAll(() => {
  delete process.env.YOY_DATA_DIR;
  fs.rmSync(tmp, { recursive: true, force: true });
});

function freshHandler() {
  const { YOYLinkHandler } = nodeRequire("../../chatroom/yoy-link.js");
  return new YOYLinkHandler();
}

describe("W341b EchoGuard — byte registry", () => {
  test("record + isEcho roundtrip", () => {
    const g = new EchoGuard();
    const buf = Buffer.from("chart-png-bytes-001");
    expect(g.isEcho(buf)).toBe(false);
    g.record(buf);
    expect(g.isEcho(buf)).toBe(true);
    expect(g.isEcho(Buffer.from("different"))).toBe(false);
  });

  test("isEchoDataUri matches recorded bytes", () => {
    const g = new EchoGuard();
    const buf = Buffer.from("pdf-bytes-002");
    g.record(buf);
    expect(g.isEchoDataUri("data:application/pdf;base64," + buf.toString("base64"))).toBe(true);
    expect(g.isEchoDataUri("data:image/png;base64," + Buffer.from("nope").toString("base64"))).toBe(false);
  });
});

describe("W341b EchoGuard — URL registry (the W304 https gap)", () => {
  test("recordUrl + isEchoUrl roundtrip; unknown URL passes", () => {
    const g = new EchoGuard();
    const url = "https://relay.yoyai.io/uploads/terrazzo-chart.png";
    expect(g.isEchoUrl(url)).toBe(false);
    g.recordUrl(url);
    expect(g.isEchoUrl(url)).toBe(true);
    expect(g.isEchoUrl(url + "?different=1")).toBe(false);
  });

  test("recordUrl ignores non-http strings", () => {
    const g = new EchoGuard();
    expect(g.recordUrl("not a url")).toBe(null);
    expect(g.recordUrl("data:image/png;base64,AAAA")).toBe(null);
    expect(g.urlSize()).toBe(0);
  });

  test("recordRef(https) records URL even when the byte fetch FAILS (deterministic layer)", async () => {
    const g = new EchoGuard();
    const url = "https://relay.yoyai.io/uploads/x.png";
    const res = await g.recordRef(url, {
      fetchImpl: async () => ({ ok: false, status: 503 }),
    });
    expect(res).toBe(null); // bytes not recorded
    expect(g.isEchoUrl(url)).toBe(true); // but the URL always is
  });

  test("recordRef(https) byte-fetch THROW: bounded-logged, never propagates, URL still authoritative (w1116 owner)", async () => {
    const g = new EchoGuard();
    const url = "https://relay.yoyai.io/uploads/throw.png";
    const nodeLogger = nodeRequire("../../runtime/logger.js");
    const dbg = vi.spyOn(nodeLogger, "debug").mockImplementation(() => {});
    try {
      const res = await g.recordRef(url, {
        fetchImpl: async () => {
          throw new Error("socket hang up");
        },
      });
      expect(res).toBe(null); // bytes not recorded
      expect(g.isEchoUrl(url)).toBe(true); // URL registry remains authoritative
      expect(dbg.mock.calls.some((a) => String(a[0] || "").includes("throw.png"))).toBe(true); // the degrade is no longer silent
    } finally {
      dbg.mockRestore();
    }
  });

  test("recordRef(https) bounded: exactly 3 logs per URL then quiet (dead-relay no-spam)", async () => {
    const g = new EchoGuard();
    const url = "https://relay.yoyai.io/uploads/bounded-throw.png";
    const nodeLogger = nodeRequire("../../runtime/logger.js");
    const dbg = vi.spyOn(nodeLogger, "debug").mockImplementation(() => {});
    try {
      for (let i = 0; i < 6; i++) {
        await g.recordRef(url, {
          fetchImpl: async () => {
            throw new Error("boom " + i);
          },
        });
      }
      const hits = dbg.mock.calls.filter((a) => String(a[0] || "").includes("bounded-throw.png")).length;
      expect(hits).toBe(3); // 3 per URL, then silent by design
    } finally {
      dbg.mockRestore();
    }
  });

  test("recordRef(https) records BOTH url and served bytes on success", async () => {
    const g = new EchoGuard();
    const bytes = Buffer.from("served-image-bytes");
    const url = "https://relay.yoyai.io/uploads/served.png";
    await g.recordRef(url, {
      fetchImpl: async () => ({
        ok: true,
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      }),
    });
    expect(g.isEchoUrl(url)).toBe(true);
    expect(g.isEcho(bytes)).toBe(true);
  });

  test("recordRef(data:) records bytes", async () => {
    const g = new EchoGuard();
    const buf = Buffer.from("uri-bytes-003");
    await g.recordRef("data:image/png;base64," + buf.toString("base64"));
    expect(g.isEcho(buf)).toBe(true);
  });

  test("recordRef(file://) records bytes from disk", async () => {
    const g = new EchoGuard();
    const p = path.join(tmp, "local-chart.png");
    fs.writeFileSync(p, Buffer.from("disk-bytes-004"));
    await g.recordRef(p);
    expect(g.isEcho(Buffer.from("disk-bytes-004"))).toBe(true);
  });

  test("recordRef never throws on garbage", async () => {
    const g = new EchoGuard();
    expect(await g.recordRef("")).toBe(null);
    expect(await g.recordRef("ftp://x/y")).toBe(null);
    expect(await g.recordRef("data:broken")).toBe(null);
    expect(
      await g.recordRef("https://x/y", {
        fetchImpl: async () => {
          throw new Error("net down");
        },
      }),
    ).toBe(null);
  });
});

describe("W341b intake E2E — sent-by-us URL never becomes a user upload", () => {
  test("_persistPhoneMedia rejects a recorded URL as self_echo WITHOUT fetching", async () => {
    const h = freshHandler();
    const url = "https://relay.yoyai.io/uploads/echo-test-" + Date.now() + ".png";
    // Simulate: we just SENT this media to the phone room (W304 upload path)
    echoGuard.recordUrl(url);
    const res = await h._persistPhoneMedia("dev-echo", { name: "chart.png", mime: "image/png", url });
    expect(res.ok).toBe(false);
    expect(res.error).toBe("self_echo");
    // and nothing landed in the intake dir
    const dir = path.join(tmp, "workspace", "input", "yoy-link", "dev-echo");
    expect(fs.existsSync(dir)).toBe(false);
  });

  test("_persistPhoneMedia still rejects desktop path refs (W341 layer intact)", async () => {
    const h = freshHandler();
    const res = await h._persistPhoneMedia("dev-echo2", {
      name: "x.png",
      mime: "image/png",
      url: "/Users/someone/output/chart.png",
    });
    expect(res.error).toBe("self_echo");
  });
});

describe("W341b EchoGuard — TTL + shared singleton", () => {
  test("entries expire after ttlMs", async () => {
    const g = new EchoGuard({ ttlMs: 5 });
    const buf = Buffer.from("ttl-bytes");
    g.record(buf);
    g.recordUrl("https://x/ttl.png");
    expect(g.isEcho(buf)).toBe(true);
    expect(g.isEchoUrl("https://x/ttl.png")).toBe(true);
    await new Promise((r) => setTimeout(r, 30));
    expect(g.isEcho(buf)).toBe(false);
    expect(g.isEchoUrl("https://x/ttl.png")).toBe(false);
  });

  test("shared singleton is the same instance every require", () => {
    const again = nodeRequire("../../chatroom/echo-guard.js");
    expect(again.echoGuard).toBe(echoGuard);
  });
});
