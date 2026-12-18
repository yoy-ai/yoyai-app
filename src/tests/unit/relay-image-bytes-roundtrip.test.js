/**
 * relay-image-bytes-roundtrip.test.js — pins the OUTBOUND half of launch-backlog row 65.
 *
 * THE DEFECT: row 65's fix (image-preprocess-gate.test.js) gated ONE encoder — preprocessImageClient in the
 * renderer (1568px / ~2MB, keep the original bytes, PNG stays PNG). It did not gate the second encoder on the
 * same journey. Every user-attached image on the vision branch passes through preprocessImage() in
 * src/chatroom/relay-asset-helpers.js (called from relay-user-content.js buildVisionUserContentParts), which
 * resized to 512x512 and re-encoded to JPEG 75 UNCONDITIONALLY. So a PNG the renderer had faithfully preserved
 * was still a 512px JPEG by the time the model saw it.
 *
 * Measured under REAL Electron 34.4.0 (nativeImage present) before the fix:
 *   PNG  64x64,  192 bytes, tEXt sentinel -> JPEG 781 bytes, sentinel gone
 *   JPEG 64x64,  782 bytes               -> JPEG 307 bytes (re-encoded)
 *   PNG  2400x1200                       -> JPEG 512x256
 * and after the fix: PNG 192 bytes unchanged with the sentinel intact, JPEG 782 bytes unchanged,
 * 2400x1200 PNG -> 1568x784 PNG. Reproduce with: node scripts/relay-image-roundtrip-electron.cjs
 *
 * WHY A STUB nativeImage: this suite runs under vitest, where Electron's nativeImage does not exist (and CI
 * never runs node --test at all). preprocessImage lazily requires "electron" INSIDE its try block, so under a
 * bare node run the require throws, the catch returns the input untouched, and a naive test is green no matter
 * what the encoder does. The stub below answers the three nativeImage calls the function makes, so the gate,
 * the resize rule and the format rule are all really executed and asserted here. The stub is deliberately
 * OLD-SHAPED-AGNOSTIC: it implements decode / resize / toPNG / toJPEG only, with no notion of ceilings.
 *
 * CONTRACT PINNED HERE:
 *   R1 an image under the ceiling is returned UNCHANGED (same bytes, same format)
 *   R2 the ceiling is 1568px, not 512px
 *   R3 PNG sources stay PNG when a downscale IS required; JPEG sources stay JPEG
 *   R4 the unconditional "resize to 512 + toJPEG(75)" form cannot come back
 *
 * Run: npx vitest run src/tests/unit/relay-image-bytes-roundtrip.test.js
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const nativeReq = createRequire(import.meta.url);
const electronPath = nativeReq.resolve("electron");

// ---- a nativeImage stand-in: records what the product asks it to do ----
const calls = { resize: [], toJPEG: [], toPNG: 0 };

function makeImage(w, h) {
  return {
    getSize: () => ({ width: w, height: h }),
    resize: ({ width, height }) => {
      calls.resize.push([width, height]);
      return makeImage(width, height);
    },
    toJPEG: (q) => {
      calls.toJPEG.push(q);
      return Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.from("jpeg-q" + q)]);
    },
    toPNG: () => {
      calls.toPNG++;
      return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.from("png-out")]);
    },
  };
}

const electronStub = {
  nativeImage: {
    // The first 8 bytes of the decoded buffer carry the dimensions the stub should report.
    createFromBuffer: (buf) =>
      makeImage(buf.length >= 8 ? buf.readUInt32BE(0) : 0, buf.length >= 8 ? buf.readUInt32BE(4) : 0),
  },
};

function installElectronStub() {
  nativeReq.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: electronStub };
}
function removeElectronStub() {
  delete nativeReq.cache[electronPath];
}

// input builder: 8 header bytes carry the dimensions, then a payload that must survive untouched under the gate
function imageInput(mime, w, h, payload, padTo = 4000) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  const body = Buffer.concat([head, Buffer.from(payload), Buffer.alloc(padTo, 0x33)]);
  return "data:" + mime + ";base64," + body.toString("base64");
}

const { preprocessImage } = createRequire(import.meta.url)(path.join(__dirname, "../../chatroom/relay-asset-helpers"));

beforeEach(() => {
  calls.resize.length = 0;
  calls.toJPEG.length = 0;
  calls.toPNG = 0;
  installElectronStub();
});
afterEach(() => {
  removeElectronStub();
});

describe("A4 files:image-roundtrip-integrity — relay vision encoder (row 65, outbound half)", () => {
  it("R1: a PNG under the ceiling reaches the model byte-for-byte", async () => {
    const input = imageInput("image/png", 64, 64, "ATTACH-SENTINEL-7788");
    const out = await preprocessImage(input);
    expect(out).toBe(input);
    expect(calls.resize.length).toBe(0);
    expect(calls.toJPEG.length).toBe(0);
    expect(calls.toPNG).toBe(0);
  });

  it("R1b: a JPEG under the ceiling keeps its bytes and stays JPEG", async () => {
    const input = imageInput("image/jpeg", 64, 64, "jpeg-bytes");
    const out = await preprocessImage(input);
    expect(out).toBe(input);
    expect(calls.resize.length).toBe(0);
    expect(calls.toJPEG.length).toBe(0);
  });

  it("R2: an oversized image is downscaled to 1568px on the long edge, not 512px", async () => {
    const out = await preprocessImage(imageInput("image/jpeg", 2400, 1200, "big", 2000));
    expect(calls.resize.length).toBe(1);
    expect(calls.resize[0]).toEqual([1568, 784]);
    expect(calls.toJPEG).toEqual([90]);
    expect(out).toMatch(/^data:image\/jpeg;base64,/);
  });

  it("R3: an oversized PNG stays PNG (lossless) when a downscale is required", async () => {
    const out = await preprocessImage(imageInput("image/png", 2400, 1200, "big-png", 2000));
    expect(calls.toPNG).toBe(1);
    expect(calls.toJPEG.length).toBe(0);
    expect(out).toMatch(/^data:image\/png;base64,/);
  });

  it("R2b: a heavy-but-small image trips the byte ceiling without being resized", async () => {
    // 64x64 but 3,001,000 decoded bytes: over RELAY_IMG_MAX_BYTES, under RELAY_IMG_MAX_DIM.
    const out = await preprocessImage(imageInput("image/png", 64, 64, "heavy", 3_000_000));
    expect(calls.resize.length).toBe(0);
    expect(calls.toPNG).toBe(1);
  });

  it("R3b: a re-encode that is not smaller than the original is discarded (never ship something bigger)", async () => {
    // The stub's encoders return tiny buffers, so this needs an input smaller than the encoder output.
    const head = Buffer.alloc(8);
    head.writeUInt32BE(2400, 0);
    head.writeUInt32BE(1200, 4);
    const input = "data:image/jpeg;base64," + head.toString("base64");
    const out = await preprocessImage(input);
    expect(out).toBe(input);
  });

  it("R5: a 0x0 decode keeps the original instead of shipping a blank image", async () => {
    const input = imageInput("image/png", 0, 0, "undecodable");
    const out = await preprocessImage(input);
    expect(out).toBe(input);
    expect(calls.toPNG + calls.toJPEG.length).toBe(0);
  });

  it("R6: a non-data-URL / undecodable input is handed back untouched (the catch path still works)", async () => {
    const out = await preprocessImage("not-an-image");
    expect(out).toBe("not-an-image");
  });

  it("R4: the unconditional 512 + JPEG-75 form cannot come back (source pin)", () => {
    const src = fs.readFileSync(path.join(__dirname, "../../chatroom/relay-asset-helpers.js"), "utf8");
    const fnStart = src.indexOf("async function preprocessImage(");
    expect(fnStart).toBeGreaterThan(-1);
    const body = src.slice(fnStart, src.indexOf("\nfunction inferRelayAssetType("));
    expect(body).not.toMatch(/origSize\.width > 512/);
    expect(body).not.toMatch(/toJPEG\(75\)/);
    expect(body).toMatch(/imageNeedsOptimising\(/);
  });

  it("R7: the predicate itself matches the renderer ceiling (1568px / ~2MB)", () => {
    const { imageNeedsOptimising } = nativeReq(path.join(__dirname, "../../chatroom/relay-asset-helpers"));
    expect(imageNeedsOptimising(800, 600, 200_000)).toBe(false);
    expect(imageNeedsOptimising(1568, 784, 200_000)).toBe(false);
    expect(imageNeedsOptimising(1569, 10, 200_000)).toBe(true);
    expect(imageNeedsOptimising(800, 600, 2_000_001)).toBe(true);
  });
});
