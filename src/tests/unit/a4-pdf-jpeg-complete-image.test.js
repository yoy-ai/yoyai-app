/**
 * a4-pdf-jpeg-complete-image.test.js (2026-12-13, A4 files:read-img-pdf-audio — pdf leg)
 *
 * Root cause pinned here (debt row 22 "then the jpg/pdf legs"; ledger row 83 ENV
 * "pdf reply-capture stale" — the pdf leg was never verified because the bed had no
 * provider; this test verifies the part that does not need a provider).
 *
 * relay-attachment-methods._extractJpegsFromPdf walked the raw PDF bytes for
 * `FF D8 FF` … the FIRST following `FF D9`, and shipped that span to the model as
 * `data:image/jpeg`. Two ways that produces a corrupt or missing page image:
 *
 *   1. EXIF/APP1 thumbnails are themselves complete JPEGs (SOI…EOI). The first EOI in
 *      the buffer is the THUMBNAIL's, so the span is either dropped as "too small"
 *      (<8000B) — the model never sees the scanned page, it answers from the PDF text
 *      layer or from nothing — or it is truncated mid-image when the thumbnail sits
 *      late enough in the header. Phones and scanners write EXIF thumbnails by
 *      default, so this is the common case, not the exotic one.
 *   2. Any stray `FF D8 FF` in a font / image-subset / content stream plus a later
 *      `FF D9` produced a >8000B byte salad that still went out as image/jpeg.
 *
 * The shipped image is user-facing: the reply is either a provider error or a
 * confident answer about a picture the model never actually received.
 *
 * Fix: walk the JPEG properly — skip APPn payloads by their declared length (so a
 * thumbnail inside APP1 cannot be read as the end of the image), skip entropy-coded
 * data honouring FF00 byte-stuffing and RSTn restart markers — and accept only a span
 * that ends at its own true EOI. Cap at 3 real page images.
 *
 * MEASURED on the pre-fix extractor (main 44d3958fa): 3 failed | 2 passed — rows 1
 * (EXIF thumbnail ⇒ 0 images), 2 (stray span shipped as image/jpeg) and 5 (throws on a
 * non-buffer) are the RED set. Rows 3 and 4 are guards: green before and after, they
 * pin that the cap stays at 3 and that a plain embedded JPEG is still byte-identical.
 */
import { describe, test, expect } from "vitest";
import { extractJpegsFromPdf } from "../../chatroom/relay-attachment-probe.js";

const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);
const filler = (n, byte = 0x41) => Buffer.alloc(n, byte);

/** One JPEG marker segment: FF <marker> <len=payload+2> <payload>. */
function seg(marker, payload) {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
}

const dqt = () => seg(0xdb, filler(65, 0x10));
const sof0 = () => seg(0xc0, Buffer.from([8, 0, 16, 0, 16, 1, 1, 0x11, 0]));
const dht = () => seg(0xc4, filler(29, 0x01));
const sos = () => seg(0xda, Buffer.from([1, 1, 0, 0, 63, 0]));

/**
 * A structurally complete JPEG. `thumbnail` is embedded in an APP1 segment exactly
 * the way a phone/scanner writes EXIF — and it contains its own SOI…EOI.
 */
function buildJpeg({ scanBytes = 9000, thumbnail = null, appPad = 0 } = {}) {
  const parts = [SOI];
  if (thumbnail) parts.push(seg(0xe1, Buffer.concat([Buffer.from("Exif\0\0", "latin1"), thumbnail])));
  if (appPad) parts.push(seg(0xe2, filler(appPad)));
  parts.push(dqt(), sof0(), dht(), sos(), filler(scanBytes, 0x5a), EOI);
  return Buffer.concat(parts);
}

describe("A4 pdf leg — JPEG extraction must return COMPLETE page images", () => {
  test("1. a JPEG carrying an EXIF thumbnail is extracted whole, not lost to the thumbnail's EOI", () => {
    const thumb = buildJpeg({ scanBytes: 120 });
    const page = buildJpeg({ scanBytes: 9000, thumbnail: thumb });
    expect(page.length).toBeGreaterThan(8000);

    const images = extractJpegsFromPdf(page);

    expect(images).toHaveLength(1);
    // The shipped bytes must be the WHOLE page image, byte for byte.
    expect(images[0].length).toBe(page.length);
    expect(Buffer.compare(images[0], page)).toBe(0);
    // And it must end at the image's own EOI.
    expect(images[0].slice(-2).equals(EOI)).toBe(true);
  });

  test("2. a stray FF D8 FF … FF D9 span in a non-image stream is rejected, not shipped as image/jpeg", () => {
    const garbage = Buffer.concat([
      filler(100, 0x20),
      SOI,
      Buffer.from([0xff]),
      filler(9000, 0x37),
      EOI,
      filler(50, 0x20),
    ]);

    expect(extractJpegsFromPdf(garbage)).toHaveLength(0);
  });

  test("3. the cap of 3 page images actually holds", () => {
    const pages = Array.from({ length: 5 }, () => buildJpeg({ scanBytes: 9000 }));
    const pdfish = Buffer.concat(pages);

    expect(extractJpegsFromPdf(pdfish)).toHaveLength(3);
  });

  test("4. control: a plain embedded JPEG (no thumbnail) is unchanged, byte for byte", () => {
    const page = buildJpeg({ scanBytes: 9000 });
    const images = extractJpegsFromPdf(page);

    expect(images).toHaveLength(1);
    expect(Buffer.compare(images[0], page)).toBe(0);
  });

  test("5. control: an image below the 8 KB floor is still ignored, and non-buffers are safe", () => {
    expect(extractJpegsFromPdf(buildJpeg({ scanBytes: 8 }))).toHaveLength(0);
    expect(extractJpegsFromPdf(Buffer.alloc(0))).toHaveLength(0);
    expect(extractJpegsFromPdf(null)).toHaveLength(0);
  });
});
