"use strict";

/**
 * doc-fixture — single owner for hand-built document fixtures in plain-node tests.
 *
 * Why this exists: the crc32 + minimal-ZIP builder + DOCX/PDF/XLSX/CSV fixture
 * prologue had been copy-pasted into test files (document_routing_test.js,
 * p0_extraction_regression_test.js) and had already drifted: one copy pinned the
 * PDF content-stream /Length to a literal 44 (true for exactly one 24-char
 * text), the other approximated it as text.length + 20; one emitted <w:t>
 * without xml:space="preserve", the other with. Each copy could drift further
 * and a fix to one never reached the other — the dup signal debt-scan.py reports.
 *
 * Owners exported: makeTempDocx / makeTempPdf / makeTempXlsx / makeTempCsv.
 * The zip plumbing (crc32, _zipEntry, _zipFileBuffer) is deliberately private:
 * the thing owned here is "a tiny well-formed fixture file", not "a zip library".
 * Temp-dir lifecycle is NOT owned here: callers pair with helpers/tmp-dir.js
 * (rmTmpDir(dir)) so teardown failures stay observable where the dir was made.
 *
 * 2026-11-19 (beat mwldscu6-zyy6af8b): extracted from the
 * document_routing_test.js copy except where drift was resolved — PDF stream
 * /Length is now the true stream length (was a literal 44 / length+20
 * approximation), and <w:t> always carries xml:space="preserve".
 */

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { mkTmpDir } = require("./tmp-dir");

/** Standard CRC-32 (ZIP polynomial 0xedb88320), bitwise — no dependency. */
function crc32(buffer) {
  let crc = 0 ^ -1;
  for (let i = 0; i < buffer.length; i++) {
    crc ^= buffer[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ -1) >>> 0;
}

/** One minimal deflate-method ZIP entry: local record + central header. */
function _zipEntry(name, contentBuffer) {
  const nameBuffer = Buffer.from(name, "utf8");
  const compressed = Buffer.from(zlib.deflateRawSync(contentBuffer));
  const crc = crc32(contentBuffer);
  const localHeader = Buffer.alloc(30);
  localHeader.writeUInt32LE(0x04034b50, 0);
  localHeader.writeUInt16LE(20, 4);
  localHeader.writeUInt16LE(0, 6);
  localHeader.writeUInt16LE(8, 8);
  localHeader.writeUInt16LE(0, 10);
  localHeader.writeUInt16LE(0, 12);
  localHeader.writeUInt32LE(crc, 14);
  localHeader.writeUInt32LE(compressed.length, 18);
  localHeader.writeUInt32LE(contentBuffer.length, 22);
  localHeader.writeUInt16LE(nameBuffer.length, 26);
  localHeader.writeUInt16LE(0, 28);

  const localRecord = Buffer.concat([localHeader, nameBuffer, compressed]);

  const centralHeader = Buffer.alloc(46);
  centralHeader.writeUInt32LE(0x02014b50, 0);
  centralHeader.writeUInt16LE(20, 4);
  centralHeader.writeUInt16LE(20, 6);
  centralHeader.writeUInt16LE(0, 8);
  centralHeader.writeUInt16LE(8, 10);
  centralHeader.writeUInt16LE(0, 12);
  centralHeader.writeUInt16LE(0, 14);
  centralHeader.writeUInt32LE(crc, 16);
  centralHeader.writeUInt32LE(compressed.length, 20);
  centralHeader.writeUInt32LE(contentBuffer.length, 24);
  centralHeader.writeUInt16LE(nameBuffer.length, 28);
  centralHeader.writeUInt16LE(0, 30);
  centralHeader.writeUInt16LE(0, 32);
  centralHeader.writeUInt16LE(0, 34);
  centralHeader.writeUInt16LE(0, 36);
  centralHeader.writeUInt32LE(0, 38);

  return { localRecord, centralHeader, nameBuffer };
}

/** Assemble one entry into a single-file ZIP archive buffer. */
function _zipFileBuffer(entry) {
  const centralDirectory = Buffer.concat([entry.centralHeader, entry.nameBuffer]);
  const endOfCentral = Buffer.alloc(22);
  endOfCentral.writeUInt32LE(0x06054b50, 0);
  endOfCentral.writeUInt16LE(0, 4);
  endOfCentral.writeUInt16LE(0, 6);
  endOfCentral.writeUInt16LE(1, 8);
  endOfCentral.writeUInt16LE(1, 10);
  endOfCentral.writeUInt32LE(centralDirectory.length, 12);
  endOfCentral.writeUInt32LE(entry.localRecord.length, 16);
  endOfCentral.writeUInt16LE(0, 20);
  return Buffer.concat([entry.localRecord, centralDirectory, endOfCentral]);
}

/** Minimal .docx carrying `paragraphs` in word/document.xml. */
function makeTempDocx(paragraphs) {
  const dir = mkTmpDir("yoy-docx-fixture-");
  const file = path.join(dir, "sample.docx");
  const xmlParagraphs = paragraphs
    .map((text) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`)
    .join("");
  const documentXml = Buffer.from(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
      `<w:body>${xmlParagraphs}</w:body>` +
      `</w:document>`,
    "utf8",
  );
  fs.writeFileSync(file, _zipFileBuffer(_zipEntry("word/document.xml", documentXml)));
  return { dir, file };
}

/** Minimal one-page PDF with `text` inside a content stream (extractor target). */
function makeTempPdf(text) {
  const dir = mkTmpDir("yoy-pdf-fixture-");
  const file = path.join(dir, "sample.pdf");
  const stream = `BT\n/F1 12 Tf\n72 100 Td\n(${text}) Tj\nET\n`;
  const pdf = `%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R >>\nendobj\n4 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}endstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF`;
  fs.writeFileSync(file, pdf, "utf8");
  return { dir, file };
}

/** Minimal .xlsx carrying `rows` as inline strings in xl/worksheets/sheet1.xml. */
function makeTempXlsx(rows) {
  const dir = mkTmpDir("yoy-xlsx-fixture-");
  const file = path.join(dir, "sample.xlsx");
  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows
    .map((r) => `<row>${r.map((c) => `<c t="inlineStr"><is><t>${String(c)}</t></is></c>`).join("")}</row>`)
    .join("")}</sheetData></worksheet>`;
  fs.writeFileSync(file, _zipFileBuffer(_zipEntry("xl/worksheets/sheet1.xml", Buffer.from(sheetXml, "utf8"))));
  return { dir, file };
}

/** Plain .csv of `rows` (arrays joined with commas, rows with newlines). */
function makeTempCsv(rows) {
  const dir = mkTmpDir("yoy-csv-fixture-");
  const file = path.join(dir, "sample.csv");
  fs.writeFileSync(file, rows.map((r) => r.join(",")).join("\n"), "utf8");
  return { dir, file };
}

module.exports = { makeTempDocx, makeTempPdf, makeTempXlsx, makeTempCsv };
