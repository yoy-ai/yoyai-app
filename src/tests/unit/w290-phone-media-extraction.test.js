import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, test, expect, beforeAll, afterAll } from "vitest";

/**
 * W290 phone-media extraction (2026-10-29) — the bytes must still land on disk.
 * r38 G10 proves the code MOVED; this proves it still WORKS through the mixin that
 * yoy-link.js wires, because a pure refactor that quietly breaks media persistence
 * would be worse than the red guard it was fixing (W289 Statement.pdf incident).
 */
const nodeRequire = createRequire(import.meta.url);
let tmp;

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "w290-behavior-"));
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

describe("W290 media persistence survives the extraction", () => {
  test("data URI is written under workspace/input/yoy-link/<device>/ and named safely", async () => {
    const h = freshHandler();
    const buf = Buffer.from("%PDF-1.4 hello", "utf8");
    const media = {
      name: "../../Statement.pdf",
      mime: "application/pdf",
      data: "data:application/pdf;base64," + buf.toString("base64"),
    };
    const res = await h._persistPhoneMedia("dev123", media);
    expect(res.ok).toBe(true);
    expect(res.bytes).toBe(buf.length);
    const dest = path.join(tmp, "workspace", "input", "yoy-link", "dev123");
    expect(path.dirname(res.path)).toBe(dest);
    // name is sanitised: no separators, no traversal, extension preserved
    expect(path.basename(res.path)).not.toContain("/");
    expect(res.path.startsWith(dest + path.sep)).toBe(true); // no traversal out of the device dir
    expect(path.basename(res.path)).toMatch(/Statement\.pdf$/);
    expect(fs.readFileSync(res.path).length).toBe(buf.length);
  });
  test("a second attachment with the same name never overwrites the first", async () => {
    const h = freshHandler();
    const mk = (s) => ({
      name: "Statement.pdf",
      mime: "application/pdf",
      data: "data:application/pdf;base64," + Buffer.from(s).toString("base64"),
    });
    const a = await h._persistPhoneMedia("dev-nv", mk("AAAA"));
    const b = await h._persistPhoneMedia("dev-nv", mk("BBBBBB"));
    expect(a.ok && b.ok).toBe(true);
    expect(a.path).not.toBe(b.path);
    expect(fs.readFileSync(a.path, "utf8")).toBe("AAAA");
    expect(fs.readFileSync(b.path, "utf8")).toBe("BBBBBB");
  });
  test("empty/garbage payloads fail honestly instead of writing a 0-byte ghost", async () => {
    const h = freshHandler();
    expect((await h._persistPhoneMedia("d", {})).ok).toBe(false);
    expect((await h._persistPhoneMedia("d", { data: "data:application/pdf;base64," })).error).toBe("empty_body");
    expect((await h._persistPhoneMedia("d", { url: "ftp://x/y" })).error).toBe("unsupported_ref");
  });
  test("_ingestPhoneMedia persists then acks, and returns the saved path", async () => {
    const h = freshHandler();
    const sent = [];
    h.deviceSessions.set("tok", { ws: { readyState: 1, send: (s) => sent.push(JSON.parse(s)) } });
    const devState = {};
    const out = await h._ingestPhoneMedia(
      "dev-ack",
      {
        id: "m1",
        media: {
          name: "a.png",
          mime: "image/png",
          data: "data:image/png;base64," + Buffer.from("PNG").toString("base64"),
        },
      },
      devState,
      "tok",
    );
    expect(out.savedPath).toBeTruthy();
    expect(devState.lastSavedMediaPath).toBe(out.savedPath);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: "msg_ack", refId: "m1", ok: true, media: { saved: true } });
  });
  test("no media => no write, but the ack still goes out with media:null", async () => {
    const h = freshHandler();
    const sent = [];
    h.deviceSessions.set("tok2", { ws: { readyState: 1, send: (s) => sent.push(JSON.parse(s)) } });
    const out = await h._ingestPhoneMedia("dev", { id: "m2", text: "hi" }, {}, "tok2");
    expect(out.savedPath).toBe(null);
    expect(sent[0]).toMatchObject({ type: "msg_ack", refId: "m2", media: null });
  });
});
