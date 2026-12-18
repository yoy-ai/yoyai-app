"use strict";
// Regression test — 2026-10-15
// Bug: Office lock files (~$foo.docx) were pushed to the chatroom as file cards.
// Users saw a 3rd "docx" card that could not be opened.
// Fix: shared delivery guard used by all 4 delivery paths.

const { isTempOrLockName } = require("../../runtime/delivery-guard.js");

describe("delivery-guard: Office lock / temp files are never delivered", () => {
  it("blocks Word/Excel/PowerPoint lock files (~$ prefix)", () => {
    expect(isTempOrLockName("~$rling-One-2BR-Estimate-v3.docx")).toBe(true);
    expect(isTempOrLockName("~$teco-Signature.docx")).toBe(true);
    expect(isTempOrLockName("~$Budget.xlsx")).toBe(true);
    expect(isTempOrLockName("~$Deck.pptx")).toBe(true);
  });

  it("blocks lock files given as a full path", () => {
    expect(isTempOrLockName("/Users/x/Desktop/~$Darling-One-2BR-Estimate-v3.docx")).toBe(true);
  });

  it("blocks macOS resource forks and editor backups", () => {
    expect(isTempOrLockName("._report.docx")).toBe(true);
    expect(isTempOrLockName("report.docx~")).toBe(true);
  });

  it("blocks partial downloads and temp/swap artefacts", () => {
    expect(isTempOrLockName("big-file.pdf.part")).toBe(true);
    expect(isTempOrLockName("movie.mp4.crdownload")).toBe(true);
    expect(isTempOrLockName("draft.docx.tmp")).toBe(true);
    expect(isTempOrLockName(".report.swp")).toBe(true);
    expect(isTempOrLockName(".DS_Store")).toBe(true);
    expect(isTempOrLockName("Thumbs.db")).toBe(true);
  });

  it("blocks empty / missing names", () => {
    expect(isTempOrLockName("")).toBe(true);
    expect(isTempOrLockName(null)).toBe(true);
    expect(isTempOrLockName(undefined)).toBe(true);
  });

  it("NEVER blocks real deliverables (no false positives)", () => {
    expect(isTempOrLockName("Darling-One-2BR-Estimate-v3.docx")).toBe(false);
    expect(isTempOrLockName("100 Christie Street_ Rev D_.docx")).toBe(false);
    expect(isTempOrLockName("YOY-ZeroVendorLock-Plan-v5-Jul21.docx")).toBe(false);
    expect(isTempOrLockName("Liteco-SEO-GEO-report-2026-10-14.docx")).toBe(false);
    expect(isTempOrLockName("photo-final.png")).toBe(false);
    expect(isTempOrLockName("estimate v2 (final).pdf")).toBe(false);
    expect(isTempOrLockName("quote.xlsx")).toBe(false);
    expect(isTempOrLockName("darling_one_estimate.docx")).toBe(false);
  });
});

// [2026-12-16] Boss report 09:08 — internal .txt dumps (src-tree.txt, leaklines.txt,
// rm-sec1.txt …) kept leaking into the chatroom as file cards. The chat-card
// whitelist includes "txt"; only a .txt in a deliverables zone may become a card.
const { isScratchTextDump } = require("../../runtime/delivery-guard.js");

describe("delivery-guard: scratch .txt dumps never become chat cards", () => {
  it("blocks .txt scratch dumps written into the projects workspace", () => {
    expect(isScratchTextDump("/Users/x/YOY/Brian/workspace/projects/src-tree.txt")).toBe(true);
    expect(isScratchTextDump("/Users/x/YOY/Brian/workspace/projects/leaklines.txt")).toBe(true);
    expect(isScratchTextDump("C:\\Users\\x\\YOY\\Brian\\workspace\\projects\\rm-sec1.txt")).toBe(true);
    expect(isScratchTextDump("src-tree.txt")).toBe(true);
  });

  it("allows a .txt that lands in a deliverables zone", () => {
    expect(isScratchTextDump("/Users/x/YOY/Brian/workspace/output/2026-12/notes.txt")).toBe(false);
    expect(isScratchTextDump("/Users/x/Desktop/readme.txt")).toBe(false);
    expect(isScratchTextDump("/Users/x/Downloads/export.txt")).toBe(false);
    expect(isScratchTextDump("/Users/x/Documents/notes.txt")).toBe(false);
  });

  it("does not touch non-txt files", () => {
    expect(isScratchTextDump("/Users/x/YOY/Brian/workspace/projects/report.docx")).toBe(false);
    expect(isScratchTextDump("/Users/x/YOY/Brian/workspace/projects/chart.png")).toBe(false);
  });
});
