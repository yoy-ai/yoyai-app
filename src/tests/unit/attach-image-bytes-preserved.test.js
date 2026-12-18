/**
 * attach-image-bytes-preserved.test.js — SPEC for launch-backlog row 65 (write the fix, then move this into src/tests/unit).
 *
 * THE DEFECT, captured four times tonight (11:24, 12:07, 15:44, 16:04): a user attaches a PNG, and by the time the model
 * sees it the image has been re-encoded to JPEG — the PNG tEXt chunk (and with it any embedded text/metadata) is gone,
 * and `localPath` arrives null. Four observations, zero rows until now, which is the real scandal: the same bug was
 * re-discovered four times because nobody wrote it down as a contract.
 *
 * WHY A CONTRACT AND NOT A FIX FIRST: the encode site is not proven. `_compressToJpeg` in asset-normalizer.js is used by
 * the PDF paths (lines 288/392); nothing in that file obviously re-encodes a user-attached PNG. So the first task is to
 * localise the loss, and the assertions below are written to do exactly that — they fail on the FIRST boundary that
 * destroys the bytes, wherever it turns out to be.
 *
 * RUN THIS BEFORE THE FIX. It must fail. The failing assertion names the boundary; that is the deliverable.
 */
const test = require("node:test");
const assert = require("node:assert");

// A minimal valid PNG carrying a sentinel in a tEXt chunk. Any correct pipeline must preserve these bytes until it
// deliberately derives a preview; the original must never be the thing that gets destroyed.
const PNG_SENTINEL = "ATTACH-SENTINEL-7788";

function buildPngWithSentinel(sentinel) {
  const zlib = require("zlib");
  const W = 4;
  const H = 4;
  const raw = Buffer.concat(Array.from({ length: H }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(W * 3, 0x33)])));
  const chunk = (tag, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(tag, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32 ? zlib.crc32(body) : crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("tEXt", Buffer.from("Comment\x00" + sentinel, "latin1")),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function crc32(buf) {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (~c) >>> 0;
}

test("A1: the fixture really carries the sentinel in a tEXt chunk", () => {
  const png = buildPngWithSentinel(PNG_SENTINEL);
  assert.ok(png.includes(Buffer.from("tEXt", "ascii")), "fixture must contain a tEXt chunk");
  assert.ok(png.includes(Buffer.from(PNG_SENTINEL, "latin1")), "fixture must contain the sentinel bytes");
});

test("A2: the normaliser must not destroy the original bytes of a user-attached image", async () => {
  const norm = require("../../../src/ai/asset-normalizer.js");
  const png = buildPngWithSentinel(PNG_SENTINEL);
  const out = await norm.normalizeAttachments(
    [{ name: "sentinel.png", mimeType: "image/png", url: "data:image/png;base64," + png.toString("base64"), sizeBytes: png.length }],
    { extractDocuments: true, extractAudio: false, extractVideo: false, extractSpreadsheet: false },
  );
  const asset = Array.isArray(out) ? out[0] : null;
  assert.ok(asset, "normalizeAttachments must return one asset");
  // The original bytes must survive somewhere reachable: a data URI, a buffer, or a local path we can read back.
  // The normalised asset keeps transport details under `transport` (see _buildNormalizedAsset): image bytes live in
  // transport.url as a data URI, and the resolved path in transport.localPath. Reading asset.url directly was MY bug in
  // the first version of this spec, not a product defect — corrected here so the test measures the real contract.
  const t = asset.transport || {};
  const haystack = JSON.stringify({
    url: t.url || null,
    localPath: t.localPath || null,
    fileUrl: t.fileUrl || null,
    media: asset.media || null,
  });
  const lp = (asset.transport && asset.transport.localPath) || asset.localPath;
  // A data URI carries the bytes BASE64-encoded, so a literal ASCII search can never match. Decode first — my first two
  // versions of this spec searched the base64 text and reported a false red. The real question is: do the original PNG
  // bytes survive, once decoded?
  const decodedFromDataUri = (() => {
    const u = (asset.transport && asset.transport.url) || "";
    const m = /^data:[^;]+;base64,(.+)$/.exec(u);
    if (!m) return null;
    try { return Buffer.from(m[1], "base64"); } catch (_) { return null; }
  })();
  const preserved =
    (decodedFromDataUri && decodedFromDataUri.includes(Buffer.from(PNG_SENTINEL, "latin1"))) ||
    (lp && require("fs").existsSync(lp) && require("fs").readFileSync(lp).includes(Buffer.from(PNG_SENTINEL, "latin1")));
  assert.ok(preserved, `the PNG sentinel must survive normalisation — got ${haystack}`);
});

test("A3: a user-attached local file must keep a usable localPath", async () => {
  const norm = require("../../../src/ai/asset-normalizer.js");
  const png = buildPngWithSentinel(PNG_SENTINEL);
  const out = await norm.normalizeAttachments(
    [{ name: "sentinel.png", mimeType: "image/png", url: "data:image/png;base64," + png.toString("base64"), localPath: "/tmp/sentinel.png", sizeBytes: png.length }],
    {},
  );
  const asset = (Array.isArray(out) && out[0]) || {};
  const lp = (asset.transport && asset.transport.localPath) || asset.localPath || asset.originalPath;
  assert.ok(lp, "localPath must not be dropped for a file the app itself read");
});
