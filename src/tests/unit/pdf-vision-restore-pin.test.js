/**
 * [Pin] PDF-Vision restore (9c1b4bc4, lost in u209 facade refactor)
 * Guards two behaviours that the 2026-09-24 fix established and the u209
 * refactor silently dropped:
 *   G1 — misclassified PDFs (type:"image" from Telegram/WhatsApp cache) are
 *        NEVER classified as images (no PDF bytes to vision API = no 400)
 *   G2 — image-based PDF with NO text layer renders pages (pdfjs+canvas)
 *        to PNG vision parts instead of hitting the dead-end final fallback
 */

const path = require("path");
const fs = require("fs");
const os = require("os");
const { buildAttachmentContent } = require("../../runtime/sdk/attachment-content.js");

// Self-generated fixture (repo .gitignore blocks *.pdf) — minimal valid
// 1-page PDF, no text layer. Built once per test run into os.tmpdir().
const FIXTURE = (() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-pdf-pin-"));
  const p = path.join(dir, "blank-vision.pdf");
  fs.writeFileSync(
    p,
    "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>endobj\nxref\n0 4\n0000000000 65535 f \ntrailer<</Size 4/Root 1 0 R>>\nstartxref\n0\n%%EOF",
    "utf8",
  );
  return p;
})();

function makeAtt(overrides = {}) {
  return Object.assign(
    {
      name: "scan.pdf",
      type: "file",
      mimeType: "application/pdf",
      path: FIXTURE,
    },
    overrides,
  );
}

describe("attachment-content: PDF-Vision restore pin (9c1b4bc4)", () => {
  test("G1: misclassified PDF (type:image) is NOT treated as an image", async () => {
    // Telegram cache sets type:"image" on PDF bytes — must NOT reach vision.
    const att = makeAtt({ type: "image", mimeType: "image/jpeg", name: "cache.bin.pdf", path: FIXTURE });
    const parts = await buildAttachmentContent({}, "see attached", [att], true);
    const visionImageParts = parts.filter((p) => p.type === "image");
    // The ONLY image parts allowed are RENDERED PDF pages (image/png).
    for (const p of visionImageParts) {
      expect(p.mimeType).toBe("image/png");
    }
    // And the render pipeline must have produced them (fixture renders 1 page).
    expect(visionImageParts.length).toBeGreaterThanOrEqual(1);
  });

  test("G2: no-text-layer PDF renders pages instead of dead-end fallback", async () => {
    const att = makeAtt({}); // no att.text / att.content — no text layer
    const parts = await buildAttachmentContent({}, "see attached", [att], true);
    const joined = JSON.stringify(parts);
    // Must NOT hit the dead-end "Could not extract content" fallback.
    expect(joined).not.toContain("Could not extract content");
    // Must contain the rendered-page summary text.
    expect(joined).toContain("rendered above for vision reading");
    // Must contain at least one rendered PNG part.
    expect(parts.some((p) => p.type === "image" && p.mimeType === "image/png")).toBe(true);
  });

  test("G3: text-layer PDF keeps using pre-extracted text (no render)", async () => {
    const att = makeAtt({ text: "Extracted PDF text layer content" });
    const parts = await buildAttachmentContent({}, "see attached", [att], true);
    const joined = JSON.stringify(parts);
    expect(joined).toContain("Extracted PDF text layer content");
    expect(joined).not.toContain("rendered above for vision reading");
  });
});
