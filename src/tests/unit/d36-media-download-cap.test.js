/**
 * d36-media-download-cap.test.js — D36-F001 fail-first
 *
 * D36-F001 (P3): image-enrichment.js's two image downloaders
 *   _downloadToCache(url, dir, name)   (≈line 623)
 *   _downloadToTemp(url, _depth)       (≈line 655)
 * accumulate the HTTP response body into `chunks[]` with NO maximum size cap —
 * the only sanity check is a LOWER bound (buf.length < 1024 → null).
 *
 * Every sibling extractor in the D36 family DOES cap bytes:
 *   audio-extractor.js  → maxFileSizeBytes  (25 MB)
 *   video-extractor.js  → maxFileSizeBytes  (100 MB)
 *   asset-normalizer.js → rawBuffer.length <= 20 * 1024 * 1024
 *
 * So an image CDN (or a MITM'd / misbehaving server) returning a huge body
 * makes the renderer/main process buffer it entirely → unbounded memory →
 * OOM crash. D36 acceptance: "超大檔…不崩潰" (huge files must not crash).
 *
 * Fix: introduce MAX_DOWNLOAD_BYTES and abort the stream (req.destroy + settle)
 * the moment the accumulated size crosses it, in BOTH downloaders.
 */
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const IE = path.join(REPO, "src/ai/image-enrichment.js");
const AE = path.join(REPO, "src/ai/audio-extractor.js");
const VE = path.join(REPO, "src/ai/video-extractor.js");

const src = fs.readFileSync(IE, "utf8");

// Extract a top-level function body by brace matching from its declaration.
function fnBody(source, name) {
  const re = new RegExp(`function\\s+${name}\\s*\\(`);
  const m = re.exec(source);
  if (!m) return "";
  let i = source.indexOf("{", m.index);
  if (i === -1) return "";
  let depth = 0;
  for (let j = i; j < source.length; j++) {
    if (source[j] === "{") depth++;
    else if (source[j] === "}") {
      depth--;
      if (depth === 0) return source.slice(i, j + 1);
    }
  }
  return source.slice(i);
}

describe("D36-F001 media download byte-cap", () => {
  it("SOURCE GUARD: _downloadToCache caps accumulated bytes before buffering", () => {
    const body = fnBody(src, "_downloadToCache");
    expect(body.length).toBeGreaterThan(0);
    // Must reference a byte ceiling…
    expect(body).toMatch(/MAX_DOWNLOAD_BYTES|MAX_IMAGE_BYTES|maxBytes/i);
    // …and abort when crossed (destroy the request, don't just keep pushing).
    expect(body).toMatch(/req\s*\.\s*destroy|aborted\s*=|exceeded/i);
  });

  it("SOURCE GUARD: _downloadToTemp caps accumulated bytes before buffering", () => {
    const body = fnBody(src, "_downloadToTemp");
    expect(body.length).toBeGreaterThan(0);
    expect(body).toMatch(/MAX_DOWNLOAD_BYTES|MAX_IMAGE_BYTES|maxBytes/i);
    expect(body).toMatch(/req\s*\.\s*destroy|aborted\s*=|exceeded/i);
  });

  it("BEHAVIOURAL MIRROR: a capped accumulator stops at the ceiling (no OOM)", () => {
    // Mirror of the fixed accumulation loop: prove the invariant holds.
    const MAX = 15 * 1024 * 1024;
    const chunks = [];
    let total = 0;
    let aborted = false;
    const onData = (c) => {
      if (aborted) return;
      total += c.length;
      if (total > MAX) { aborted = true; return; } // cap reached → stop pushing
      chunks.push(c);
    };
    // Simulate a hostile 200 MB body arriving in 2 MB chunks.
    const chunk = Buffer.alloc(2 * 1024 * 1024);
    for (let i = 0; i < 100; i++) onData(chunk);
    expect(aborted).toBe(true);
    expect(total).toBeLessThanOrEqual(MAX + chunk.length);
    expect(chunks.length).toBeLessThanOrEqual(Math.ceil(MAX / chunk.length) + 1);
  });

  it("REGRESSION GUARD: sibling extractors keep their existing caps", () => {
    const audio = fs.readFileSync(AE, "utf8");
    const video = fs.readFileSync(VE, "utf8");
    expect(audio).toMatch(/maxFileSizeBytes/);
    expect(video).toMatch(/maxFileSizeBytes/);
  });
});
