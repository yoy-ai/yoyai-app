/**
 * m-mvf4iq6c P3 — attachment text extractor unit tests.
 * Covers: classification, budgets, fail-soft errors, text/docx/xlsx happy paths.
 * (pdf & OCR paths require heavy deps/network — covered by skip + fail-soft cases here.)
 */
import { describe, expect, it } from "vitest";

const { BUDGET, classifyAttachment, extractAttachmentText } = require("../../email/attachment-extractor");
const JSZip = require("jszip");
const XLSX = require("xlsx");

describe("classifyAttachment", () => {
  it("classifies by filename extension", () => {
    expect(classifyAttachment("report.pdf", "")).toBe("pdf");
    expect(classifyAttachment("brief.docx", "")).toBe("docx");
    expect(classifyAttachment("budget.xlsx", "")).toBe("xlsx");
    expect(classifyAttachment("notes.txt", "")).toBe("text");
    expect(classifyAttachment("scan.png", "")).toBe("image");
    expect(classifyAttachment("data.bin", "")).toBe("other");
  });
  it("classifies by content-type when filename is blank", () => {
    expect(classifyAttachment("", "application/pdf")).toBe("pdf");
    expect(classifyAttachment("", "application/vnd.openxmlformats-officedocument.wordprocessingml.document")).toBe(
      "docx",
    );
    expect(classifyAttachment("", "application/vnd.ms-excel")).toBe("xlsx");
    expect(classifyAttachment("", "image/jpeg")).toBe("image");
    expect(classifyAttachment("", "text/plain")).toBe("text");
  });
});

describe("extractAttachmentText — guards", () => {
  it("skips when no buffer", async () => {
    const r = await extractAttachmentText({ filename: "a.pdf", contentType: "application/pdf" });
    expect(r.status).toBe("skipped");
    expect(r.note).toBe("no-buffer");
    expect(r.text).toBe("");
  });
  it("skips over-size sources (budget guard)", async () => {
    const r = await extractAttachmentText({
      filename: "huge.txt",
      contentType: "text/plain",
      size: BUDGET.MAX_SOURCE_BYTES + 1,
      buffer: Buffer.from("x"),
    });
    expect(r.status).toBe("skipped");
    expect(r.note).toBe("over-size-budget");
  });
  it("skips unsupported kinds", async () => {
    const r = await extractAttachmentText({
      filename: "mystery.zzz",
      contentType: "application/octet-stream",
      buffer: Buffer.from("junk"),
    });
    expect(r.status).toBe("skipped");
    expect(r.note).toBe("unsupported-kind");
  });
  it("images without ocr opt-in are skipped cheaply", async () => {
    const r = await extractAttachmentText({
      filename: "photo.png",
      contentType: "image/png",
      buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    });
    expect(r.status).toBe("skipped");
    expect(r.note).toBe("ocr-not-enabled");
  });
});

describe("extractAttachmentText — text kind", () => {
  it("extracts utf8 text with ok status", async () => {
    const body = "Quarterly revenue grew 42 percent — ANZ expansion.";
    const r = await extractAttachmentText({
      filename: "report.txt",
      contentType: "text/plain",
      buffer: Buffer.from(body, "utf8"),
    });
    expect(r.status).toBe("ok");
    expect(r.kind).toBe("text");
    expect(r.text).toContain("revenue grew 42 percent");
    expect(r.truncated).toBe(false);
  });
  it("clips output to MAX_TEXT_CHARS and flags truncated", async () => {
    const big = "y".repeat(BUDGET.MAX_TEXT_CHARS + 500);
    const r = await extractAttachmentText({
      filename: "big.txt",
      contentType: "text/plain",
      buffer: Buffer.from(big),
    });
    expect(r.status).toBe("ok");
    expect(r.truncated).toBe(true);
    expect(r.text.length).toBe(BUDGET.MAX_TEXT_CHARS);
    expect(r.totalChars).toBe(big.length);
  });
});

describe("extractAttachmentText — docx via jszip", () => {
  it("extracts paragraph text from a minimal real docx", async () => {
    const zip = new JSZip();
    zip.file(
      "word/document.xml",
      '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        "<w:body><w:p><w:r><w:t>Contract sum is 1450000 dollars.</w:t></w:r></w:p>" +
        "<w:p><w:r><w:t>Retention release due December.</w:t></w:r></w:p></w:body></w:document>",
    );
    const buf = await zip.generateAsync({ type: "nodebuffer" });
    const r = await extractAttachmentText({
      filename: "contract.docx",
      contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      buffer: buf,
    });
    expect(r.status).toBe("ok");
    expect(r.kind).toBe("docx");
    expect(r.text).toContain("1450000");
    expect(r.text).toContain("Retention release");
  });
  it("notes legacy doc zips without document.xml", async () => {
    const zip = new JSZip();
    zip.file("WordDocument.bin", Buffer.from([0, 1, 2]));
    const buf = await zip.generateAsync({ type: "nodebuffer" });
    const r = await extractAttachmentText({ filename: "old.doc", buffer: buf });
    expect(r.status).toBe("ok");
    expect(r.note).toMatch(/legacy/);
  });
});

describe("extractAttachmentText — xlsx via sheetjs", () => {
  it("extracts sheet data as csv", async () => {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([
      ["Item", "Amount"],
      ["Steel supply", 88000],
    ]);
    XLSX.utils.book_append_sheet(wb, ws, "Claims");
    const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
    const r = await extractAttachmentText({
      filename: "claims.xlsx",
      contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer: buf,
    });
    expect(r.status).toBe("ok");
    expect(r.kind).toBe("xlsx");
    expect(r.text).toContain("Steel supply");
    expect(r.text).toContain("88000");
    expect(r.text).toContain("sheet: Claims");
  });
});

describe("extractAttachmentText — fail-soft", () => {
  it("corrupt pdf buffer returns error status, never throws", async () => {
    const r = await extractAttachmentText({
      filename: "corrupt.pdf",
      contentType: "application/pdf",
      buffer: Buffer.from("definitely not a pdf"),
    });
    expect(r.status).toBe("error");
    expect(typeof r.error).toBe("string");
    expect(r.text).toBe("");
  });
});
