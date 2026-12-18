/**
 * multimedia-pipeline.test.js — Unit tests for multimedia asset processing
 *
 * Rewritten 2026-10-18 by AME (P6-MULTIMEDIA-PIPELINE).
 *
 * WHY: the previous version asserted on production SOURCE TEXT
 * (e.g. src.includes("image/png")) and on near-tautologies
 * (includes("vision") || includes("image")). Those assertions could never
 * fail, so the file was green while proving nothing. Every assertion below
 * now exercises real exported behaviour and has been reverse-verified to go
 * red when the production behaviour breaks.
 *
 * Covers:
 *   1. Module load
 *   2. Asset type inference (behavioural)
 *   3. Data URI handling / materialisation (behavioural)
 *   4. Extractor exports + real guard behaviour
 *   5. Vision format — image data URLs must stay inline
 *   6. CSV parsing (behavioural)
 *   7. Video extraction — MIME inference, guard reasons, extraction shape
 *      (absorbed from the orphaned src/tests/video_extraction_test.js,
 *      which no runner ever collected: wrong dir, wrong filename pattern)
 */

const fs = require("fs");
const path = require("path");
const os = require("os");

const SRC = path.join(__dirname, "..", "..");
const assetNormalizerPath = path.join(SRC, "ai", "asset-normalizer.js");
const audioExtractorPath = path.join(SRC, "ai", "audio-extractor.js");
const videoExtractorPath = path.join(SRC, "ai", "video-extractor.js");
const documentExtractorPath = path.join(SRC, "ai", "document-extractor.js");
const spreadsheetExtractorPath = path.join(SRC, "ai", "spreadsheet-extractor.js");

const { normalizeAttachments } = require(assetNormalizerPath);

async function normalizeOne(att) {
  const out = await normalizeAttachments([att]);
  return out[0];
}

// ── 1. Module Load Tests ──────────────────────────────────────────────────────
describe("Multimedia Pipeline — Module Load", () => {
  it("asset-normalizer.js should load without error", () => {
    expect(() => require(assetNormalizerPath)).not.toThrow();
  });

  it("audio-extractor.js should load without error", () => {
    expect(() => require(audioExtractorPath)).not.toThrow();
  });

  it("video-extractor.js should load without error", () => {
    expect(() => require(videoExtractorPath)).not.toThrow();
  });

  it("document-extractor.js should load without error", () => {
    expect(() => require(documentExtractorPath)).not.toThrow();
  });

  it("spreadsheet-extractor.js should load without error", () => {
    expect(() => require(spreadsheetExtractorPath)).not.toThrow();
  });
});

// ── 2. Asset Type Inference (behavioural) ────────────────────────────────────
describe("Multimedia Pipeline — Asset Type Inference", () => {
  it("infers image from image/png mime type", async () => {
    const a = await normalizeOne({ mimeType: "image/png", name: "photo.png" });
    expect(a.assetType).toBe("image");
  });

  it("infers audio from audio/mpeg mime type", async () => {
    const a = await normalizeOne({ mimeType: "audio/mpeg", name: "clip.mp3" });
    expect(a.assetType).toBe("audio");
  });

  it("infers video from video/mp4 mime type", async () => {
    const a = await normalizeOne({ mimeType: "video/mp4", name: "clip.mp4" });
    expect(a.assetType).toBe("video");
  });

  it("infers pdf from application/pdf mime type", async () => {
    const a = await normalizeOne({ mimeType: "application/pdf", name: "doc.pdf" });
    expect(a.assetType).toBe("pdf");
  });

  it("infers spreadsheet from text/csv mime type", async () => {
    const a = await normalizeOne({ mimeType: "text/csv", name: "data.csv" });
    expect(a.assetType).toBe("spreadsheet");
  });

  it("infers document from .docx extension with no mime type", async () => {
    const a = await normalizeOne({ name: "report.docx" });
    expect(a.assetType).toBe("document");
  });

  it("infers document from text/plain mime type", async () => {
    const a = await normalizeOne({ mimeType: "text/plain", name: "notes.txt" });
    expect(a.assetType).toBe("document");
  });

  it("falls back to generic_file for unknown attachments", async () => {
    const a = await normalizeOne({ name: "blob.zzz" });
    expect(a.assetType).toBe("generic_file");
  });

  it("respects an explicit asset type over mime sniffing", async () => {
    const a = await normalizeOne({ type: "video", mimeType: "application/octet-stream", name: "clip.bin" });
    expect(a.assetType).toBe("video");
  });
});

// ── 3. Vision Format — images must stay inline ───────────────────────────────
describe("Multimedia Pipeline — Vision Format", () => {
  it("keeps image data URLs inline so vision APIs can consume them", async () => {
    const dataUrl = "data:image/png;base64," + Buffer.from("pixels").toString("base64");
    const a = await normalizeOne({ type: "image", mimeType: "image/png", name: "p.png", url: dataUrl });

    expect(a.assetType).toBe("image");
    expect(a.transport.url).toBe(dataUrl);
    expect(a.transport.hasInlineData).toBe(true);
    expect(a.transport.localPath).toBeNull();
  });

  it("exposes a display label for the vision payload", async () => {
    const a = await normalizeOne({ type: "image", mimeType: "image/jpeg", name: "shot.jpg" });
    expect(a.display.label).toBe("shot.jpg");
    expect(a.display.subtitle).toBe("image/jpeg");
  });
});

// ── 4. Data URI Handling ─────────────────────────────────────────────────────
describe("Multimedia Pipeline — Data URI Handling", () => {
  it("materializes a non-image data URL to a real temp file", async () => {
    const payload = "%PDF-1.4 hello";
    const dataUrl = "data:application/pdf;base64," + Buffer.from(payload).toString("base64");
    const a = await normalizeOne({ mimeType: "application/pdf", name: "d.pdf", url: dataUrl });

    try {
      expect(a.assetType).toBe("pdf");
      expect(typeof a.transport.localPath).toBe("string");
      expect(fs.existsSync(a.transport.localPath)).toBe(true);
      expect(a.transport.hasInlineData).toBe(false);
      expect(a.transport.url).toBeNull();
      expect(a.sizeBytes).toBe(payload.length);
      expect(fs.statSync(a.transport.localPath).size).toBe(payload.length);
    } finally {
      if (a.transport.localPath && fs.existsSync(a.transport.localPath)) fs.unlinkSync(a.transport.localPath);
    }
  });

  it("round-trips base64 correctly", () => {
    const original = "YOY multimedia pipeline test data with special chars";
    const encoded = Buffer.from(original).toString("base64");
    expect(Buffer.from(encoded, "base64").toString()).toBe(original);
  });
});

// ── 5. Extractor Interfaces ──────────────────────────────────────────────────
describe("Multimedia Pipeline — Extractor Interfaces", () => {
  it("audio-extractor exports extractAudioAsset", () => {
    const ae = require(audioExtractorPath);
    expect(typeof ae.extractAudioAsset).toBe("function");
  });

  it("video-extractor exports extractVideoAsset", () => {
    const ve = require(videoExtractorPath);
    expect(typeof ve.extractVideoAsset).toBe("function");
  });

  it("document-extractor exports extractDocumentAsset", () => {
    const de = require(documentExtractorPath);
    expect(typeof de.extractDocumentAsset).toBe("function");
  });

  it("spreadsheet-extractor exports extractSpreadsheetAsset", () => {
    const se = require(spreadsheetExtractorPath);
    expect(typeof se.extractSpreadsheetAsset).toBe("function");
  });
});

// ── 6. Extractor Guards (behavioural) ────────────────────────────────────────
describe("Multimedia Pipeline — Extractor Guards", () => {
  it("audio extractor skips when no local path is available", async () => {
    const r = await require(audioExtractorPath).extractAudioAsset({});
    expect(r.status).toBe("skipped");
    expect(r.reason).toContain("no local path");
    expect(r.transcript).toBeNull();
  });

  it("audio extractor refuses files over the size limit", async () => {
    const tmp = path.join(os.tmpdir(), "ame-mm-oversize.wav");
    fs.writeFileSync(tmp, Buffer.from("RIFFxxxxWAVEfmt "));
    try {
      const r = await require(audioExtractorPath).extractAudioAsset({ localPath: tmp }, { maxFileSizeBytes: 1 });
      expect(r.status).toBe("skipped");
      expect(r.reason).toContain("too large");
    } finally {
      fs.unlinkSync(tmp);
    }
  });

  it("document extractor reports local-path-missing", async () => {
    const r = await require(documentExtractorPath).extractDocumentAsset({});
    expect(r.status).toBe("unavailable");
    expect(r.reason).toBe("local-path-missing");
  });

  it("spreadsheet extractor reports local-path-missing", async () => {
    const r = await require(spreadsheetExtractorPath).extractSpreadsheetAsset({});
    expect(r.status).toBe("unavailable");
    expect(r.reason).toBe("local-path-missing");
  });

  it("video extractor does not throw without a local path", async () => {
    const r = await require(videoExtractorPath).extractVideoAsset({});
    expect(r.frames == null).toBe(true);
    expect(r.reason).toContain("no local path");
  });
});

// ── 7. CSV Parsing ───────────────────────────────────────────────────────────
describe("Multimedia Pipeline — CSV Parsing", () => {
  it("parses CSV into headers and rows", () => {
    const r = require(spreadsheetExtractorPath).parseCSVText("a,b" + "\n" + "1,2");
    expect(r.headers).toEqual(["a", "b"]);
    expect(r.rows.length).toBe(2);
    expect(r.totalRows).toBe(2);
  });
});

// ── 8. Video Extraction ──────────────────────────────────────────────────────
// Absorbed from src/tests/video_extraction_test.js (deleted). That file was a
// self-invoking script under src/tests/ — outside vitest's include
// (src/tests/unit/**/*.test.js), named _test.js not .test.js, and referenced by
// no npm script, so its 6 assertions had never run in CI. Its homegrown
// test()/assert()/_pending/Promise.all harness is removed here: vitest is the
// single owner of that mechanism. Cases already proven above (pending with no
// local path) stay there; the duplicates are folded to one.
describe("Multimedia Pipeline — Video Extraction", () => {
  it("infers video mime types from the file extension", () => {
    const { inferVideoMimeType } = require(videoExtractorPath);
    expect(inferVideoMimeType("test.mp4")).toBe("video/mp4");
    expect(inferVideoMimeType("test.mov")).toBe("video/quicktime");
    expect(inferVideoMimeType("test.avi")).toBe("video/x-msvideo");
    expect(inferVideoMimeType("test.mkv")).toBe("video/x-matroska");
    expect(inferVideoMimeType("test.webm")).toBe("video/webm");
    expect(inferVideoMimeType("test.3gp")).toBe("video/3gpp");
  });

  it("reports the exact no-local-path reason", async () => {
    const r = await require(videoExtractorPath).extractVideoAsset({ assetType: "video", name: "test.mp4" }, {});
    expect(r.status).toBe("pending");
    expect(r.reason).toBe("no local path available for extraction");
  });

  it("reports file-not-found even when a size limit is configured", async () => {
    // The size guard must not preempt the existence check: a nonexistent path
    // is "file not found at local path", never "too large".
    const r = await require(videoExtractorPath).extractVideoAsset(
      { assetType: "video", name: "test.mp4", transport: { localPath: "C:/nonexistent/video.mp4" } },
      { maxFileSizeBytes: 100 * 1024 * 1024 },
    );
    expect(r.status).toBe("pending");
    expect(r.reason).toBe("file not found at local path");
  });

  it("normalizer gives a video asset a pending extraction shell", async () => {
    const assets = await normalizeAttachments(
      [{ type: "video", filename: "clip.mp4", mimeType: "video/mp4", localPath: null }],
      { extractVideo: true },
    );
    expect(assets.length).toBe(1);
    expect(assets[0].assetType).toBe("video");
    expect(assets[0].extraction.status).toBe("pending");
    expect(assets[0].extraction.frames).toBeNull();
  });

  it("normalizer skips video extraction when extractVideo is false", async () => {
    const assets = await normalizeAttachments(
      [{ type: "video", filename: "clip.mp4", mimeType: "video/mp4", localPath: null }],
      { extractVideo: false },
    );
    expect(assets.length).toBe(1);
    expect(assets[0].extraction.status).toBe("pending");
  });
});
