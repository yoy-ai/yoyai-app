// p2-path-only-sizebytes-backfill.test.js — a path-only attachment with NO declared
// size must get its size from the file itself, not from an inline payload it never had.
//
// WHY (2026-11-25): #4690 lets the renderer admit a file by sending a PATH and no bytes.
// inferInlineBytes(materialized) only reads att.sizeBytes / att.size / a data: URL length,
// so a path-only attachment with no declared size lands at sizeBytes = 0 — the registry
// stores record.bytes = null and the manifest the model reads prints "?" (attachment-registry
// :132 -> :244/:422). The file is right there on disk; the size is knowable.
//
// Driven through the exported entry point (normalizeAttachments), real file on disk, real
// registry, real manifest. No declared size anywhere in the input, so the ONLY possible
// source of truth is fs.stat.

import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..", "..");
const { normalizeAttachments } = require_(path.join(ROOT, "src/ai/asset-normalizer.js"));
const { AttachmentRegistry, buildAttachmentManifest } = require_(
  path.join(ROOT, "src/chatroom/attachment-registry.js"),
);

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-p2-sizebytes-"));
const CLIP = path.join(TMP, "clip-15632.mp4");
const CLIP_BYTES = 15632;
const OPTS = { extractVideo: false };

// The exact shape the renderer sends for a path-only file: a path, no size, no url.
const pathOnly = (name, p) => ({
  type: "file",
  name,
  filename: name,
  mimeType: "video/mp4",
  localPath: p,
  originalPath: p,
  pathOnly: true,
});

const normalizeOne = async (att) => {
  const assets = await normalizeAttachments([att], OPTS);
  expect(assets).toHaveLength(1);
  return assets[0];
};

describe("path-only attachment with no declared size gets sizeBytes from disk (P2)", () => {
  beforeAll(() => {
    fs.writeFileSync(CLIP, Buffer.alloc(CLIP_BYTES, 7), { flag: "w" });
    expect(fs.statSync(CLIP).size).toBe(CLIP_BYTES); // fixture is real, not assumed
  });

  it("normalisation backfills sizeBytes from fs.stat when nothing was declared", async () => {
    const att = pathOnly("clip-15632.mp4", CLIP);

    const asset = await normalizeOne(att);

    expect(Number(asset.sizeBytes)).toBe(CLIP_BYTES);
    expect(asset.transport.localPath).toBe(CLIP);
    // nothing was declared on the input — the number must come from the file
    expect(att.sizeBytes).toBeUndefined();
    expect(att.size).toBeUndefined();
    expect(att.url).toBeUndefined();
  });

  it("the registry record carries the byte count and the manifest no longer prints ?", async () => {
    const assets = await normalizeAttachments([pathOnly("clip-15632.mp4", CLIP)], OPTS);

    const reg = new AttachmentRegistry();
    reg.registerTurn(assets);
    const [record] = reg.list();
    expect(record.bytes).toBe(CLIP_BYTES);

    const manifest = buildAttachmentManifest(reg.list());
    const text = typeof manifest === "string" ? manifest : JSON.stringify(manifest);
    expect(text).toContain("clip-15632.mp4");
    expect(text).toMatch(/15\s?KB/i); // _fmtBytes(15632) -> "15KB"
  });

  it("a declared size still wins — the backfill never overrides what the sender said", async () => {
    const asset = await normalizeOne({ ...pathOnly("clip-15632.mp4", CLIP), size: 999 });

    expect(Number(asset.sizeBytes)).toBe(999);
  });

  it("a missing path stays at 0 instead of throwing", async () => {
    const asset = await normalizeOne(pathOnly("gone.mp4", path.join(TMP, "does-not-exist.mp4")));

    expect(Number(asset.sizeBytes) || 0).toBe(0);
  });
});
