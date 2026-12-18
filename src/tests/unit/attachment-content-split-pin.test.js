/** [Pin] attachment-content COMPLEXITY BATCH 1 split — byte-level pins for the
 *  branches pdf-vision-restore-pin.test.js does NOT cover. Added BEFORE the
 *  split per queue rule: "if nothing pins it, ADD the pin first and say so in
 *  the PR." */
// Hermetic non-vision image path: read tesseract.js as absent (no OCR worker, no model
// download) BEFORE the split modules load; if not installed, image.js already yields null.
const { boundCatchLog } = require("../helpers/bound-catch-log.js");
try {
  require.cache[require.resolve("tesseract.js")] = { id: "tesseract.js", loaded: true, exports: null };
} catch (_err) {
  // Bounded log: absent tesseract.js IS the hermetic condition under test.
  boundCatchLog("attachment-content-split-pin", _err, "tesseract.js not installed - hermetic path already active");
}
const { buildAttachmentContent } = require("../../runtime/sdk/attachment-content.js");

describe("attachment-content: split pin (BATCH 1)", () => {
  test("extracted text keeps the relay label", async () => {
    const parts = await buildAttachmentContent({}, "hi", [
      { name: "a.txt", type: "file", mimeType: "text/plain", text: "BODY" },
    ]);
    expect(parts[1]).toEqual({ type: "text", text: "📄 [File: a.txt]\nBODY" });
  });

  test("audio -> acknowledge+advise, exact string", async () => {
    const parts = await buildAttachmentContent({}, "", [{ name: "v.mp3", type: "audio", mimeType: "audio/mpeg" }]);
    expect(parts[0].text).toBe(
      '[🎵 Audio file attached: "v.mp3" (audio/mpeg). I cannot play or transcribe audio files directly. If you need me to work with the content, please provide a transcript or text summary.]',
    );
  });

  test("unknown type -> attachment acknowledgement", async () => {
    const parts = await buildAttachmentContent({}, "", [{ name: "x.xyz", mimeType: "application/x-xyz" }]);
    expect(parts[0].text).toBe(
      '[📎 File attached: "x.xyz" (application/x-xyz). I may not be able to process this file type. If you need me to work with it, please paste the content directly.]',
    );
  });

  test("image on non-vision model, no OCR/fallback -> blocked notice", async () => {
    const parts = await buildAttachmentContent(
      {},
      "",
      [{ name: "p.png", type: "image", mimeType: "image/png", data: "data:image/png;base64,AAAA" }],
      false,
    );
    expect(parts[0].text).toBe(
      '[🖼️ Image attached: "p.png" — Your current AI model does not support image viewing. Switch to a vision-capable model in Settings.]',
    );
  });

  test("folder-manifest -> compact manifest, never base64", async () => {
    const parts = await buildAttachmentContent({}, "", [
      {
        type: "folder-manifest",
        folderName: "docs",
        fileCount: 2,
        totalBytes: 2048,
        tree: "a.txt\nb.txt",
        inputDir: "/w/in",
      },
    ]);
    expect(parts[0].text.startsWith("[FOLDER ATTACHED] docs — 2 files, 2 KB")).toBe(true);
    expect(parts[0].text).toContain("use read_file / list_directory");
  });

  test("no attachments -> text part only", async () => {
    expect(await buildAttachmentContent({}, "just text", [])).toEqual([{ type: "text", text: "just text" }]);
  });
});
