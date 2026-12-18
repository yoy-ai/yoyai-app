// p6-bounded-prefix-read.test.js — reading a document must not cost its full size in RAM.
//
// WHY (2026-11-25): the document path called _readAttachmentBuffer(), which is a single
// readFileSync of the WHOLE file. Measured on a real 209MB CSV: bytes_read 209,822,576,
// rss_delta 200MB, for text that is then capped at 200,000 chars. That is work whose
// result is thrown away — and it is the last wall between "no size limit" and a machine
// that dies on a big attachment.
//
// This pins the bounded prefix reader: at most DOC_PREFIX_MAX_BYTES are read, the fact
// that the rest was skipped is REPORTED, and a marker placed near the END of the file is
// provably never read.

import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..", "..");
const SRC = fs.readFileSync(path.join(ROOT, "src/chatroom/relay-attachment-methods.js"), "utf8");
// [A4 re-anchor 00bea5a33] src/chatroom/relay-attachment-methods.js 27100B/678L -> 27121B/665L (+21B/-13L): the inline _extractJpegsFromPdf copy was deleted; the module now requires the single owner (relay-attachment-probe.extractJpegsFromPdf), so the EXIF-thumbnail / stray-span fix has one home. This guard's pinned block is byte-identical before/after: 2694 chars, sha256 d03b3d9407a1c319. No assertion changed. Guard re-anchored because guard-drift-check.cjs requires the pinning test to be in the same change.

const START = SRC.indexOf("async function _readAttachmentPrefix");
const END = SRC.indexOf("// ── Helper: read buffer from attachment");
expect(START).toBeGreaterThan(-1);
expect(END).toBeGreaterThan(START);
const BLOCK = SRC.slice(START, END);

const chatroomFs = require_(path.join(ROOT, "src/chatroom/chatroom-fs.js"));
const factory = new Function(
  "chatroomFs",
  "logger",
  "process",
  "require",
  "Buffer",
  `${BLOCK}\nreturn _readAttachmentPrefix;`,
);
const readPrefix = factory(chatroomFs, { debug: () => {} }, process, require_, Buffer);

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-p6-"));
const BIG = path.join(TMP, "big.csv");
const END_MARKER = "END-OF-FILE-MARKER-SHOULD-NEVER-BE-READ";
const SIZE = 24 * 1024 * 1024; // 24MB

beforeAll(() => {
  const line = "id,name,amount,filler padding to make rows long\n";
  const body = line.repeat(Math.ceil((SIZE - 200) / line.length));
  fs.writeFileSync(BIG, body + END_MARKER);
});

describe("bounded prefix read (P6)", () => {
  it("reads at most the configured window, from a real 24MB file", async () => {
    const out = await readPrefix({ name: "big.csv", localPath: BIG }, 8 * 1024 * 1024);
    expect(out).toBeTruthy();
    expect(out.buffer.length).toBeLessThanOrEqual(8 * 1024 * 1024);
    expect(out.totalBytes).toBeGreaterThan(SIZE - 1000); // file is at least SIZE minus one row
    expect(out.truncated).toBe(true);
  });

  it("never reads the tail: the end-of-file marker is absent (proof, not assumption)", async () => {
    const out = await readPrefix({ localPath: BIG }, 1024 * 1024);
    expect(out.buffer.toString("utf8").includes(END_MARKER)).toBe(false);
  });

  it("a small file is returned whole and is not marked truncated", async () => {
    const small = path.join(TMP, "small.txt");
    fs.writeFileSync(small, "hello world\n");
    const out = await readPrefix({ localPath: small }, 8 * 1024 * 1024);
    expect(out.buffer.toString("utf8")).toBe("hello world\n");
    expect(out.truncated).toBe(false);
  });

  it("no path and no bytes is null, not a crash", async () => {
    const out = await readPrefix({ name: "ghost.txt" }, 1024);
    expect(out).toBeNull();
  });

  it("wiring: _extractOneDoc uses the prefix reader, not the whole-file reader", () => {
    const body = SRC.slice(SRC.indexOf("async function _extractOneDoc"), SRC.indexOf("// ── Bounded-parallel"));
    expect(body).toContain("_readAttachmentPrefix(");
    expect(body).not.toContain("await _readAttachmentBuffer(");
  });
});
