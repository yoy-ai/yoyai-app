// Unit tests: archive-extractor + cad worker (attachment ingestion expansion 2026-09-17)
// Covers: ZIP recursive scan, DXF/STEP/IFC parsing, RVT/DWG/RAR guidance,
// zip-bomb guards, chat-path routing contract, KB worker protocol.
const fflate = require("fflate");
const XLSX = require("xlsx");
const ae = require("../../ai/archive-extractor.js");
const cadWorker = require("../../runtime/file-agent/workers/cad.js");

function makeZip(entries) {
  const data = {};
  for (const [name, content] of Object.entries(entries)) {
    data[name] = typeof content === "string" ? new TextEncoder().encode(content) : new Uint8Array(content);
  }
  return Buffer.from(fflate.zipSync(data));
}

const REAL_IFC = [
  "ISO-10303-21;",
  "HEADER;",
  "FILE_SCHEMA(('IFC4'));",
  "ENDSEC;",
  "DATA;",
  "#1=IFCPROJECT('0xScRe4drECQ4DMSqUjd6d',$,'Nuvo Showroom',$,$,$,$,$,$);",
  "#2=IFCSITE('1kScRe4drECQ4DMSqUjd6d',$,'Sydney Site',$,$,$,$,$,$,$,$,$,$,$);",
  "#3=IFCBUILDINGSTOREY('2aScRe4drECQ4DMSqUjd6d',$,'Level 1',$,$,$,$,$,$,0.);",
  "#4=IFCBUILDINGSTOREY('2bScRe4drECQ4DMSqUjd6d',$,'Level 2',$,$,$,$,$,$,3.5);",
  "#5=IFCWALLSTANDARDCASE('3aScRe4drECQ4DMSqUjd6d',$,'Wall-001',$,$,$,$,$,$);",
  "#8=IFCDOOR('4aScRe4drECQ4DMSqUjd6d',$,'Door-Front',$,$,$,$,$,$);",
  "#9=IFCSPACE('5aScRe4drECQ4DMSqUjd6d',$,'Showroom Space',$,$,$,$,$,$,$,$,$);",
  "ENDSEC;",
  "END-ISO-10303-21;",
].join("\n");

const DXF = [
  "0",
  "SECTION",
  "2",
  "HEADER",
  "0",
  "ENDSEC",
  "0",
  "SECTION",
  "2",
  "TABLES",
  "0",
  "LAYER",
  "2",
  "WALLS",
  "0",
  "LAYER",
  "2",
  "FURNITURE",
  "0",
  "ENDSEC",
  "0",
  "SECTION",
  "2",
  "ENTITIES",
  "0",
  "LINE",
  "0",
  "LINE",
  "0",
  "LINE",
  "0",
  "TEXT",
  "1",
  "Reception Desk",
  "0",
  "ENDSEC",
  "0",
  "EOF",
].join("\n");

describe("archive-extractor", () => {
  it("ZIP: extracts nested text/csv/xlsx/docx and lists images", () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([[1, 2]]), "Budget");
    const zip = makeZip({
      "README.txt": "handover package readme",
      "docs/items.csv": "item,qty\nchair,4",
      "assets/logo.png": [0x89, 0x50, 0x4e, 0x47, 1, 2, 3],
      "sheets/Budget.xlsx": XLSX.write(wb, { type: "buffer", bookType: "xlsx" }),
      "docs/brief.docx": fflate.zipSync({
        "word/document.xml": new TextEncoder().encode(
          '<w:document xmlns:w="x"><w:p><w:t>Hello brief</w:t></w:p></w:document>',
        ),
      }),
    });
    const r = ae.extractZipFromBuffer(zip);
    expect(r.entries).toBe(5);
    expect(r.text).toContain("handover package readme");
    expect(r.text).toContain("chair,4");
    expect(r.text).toContain("Budget");
    expect(r.text).toContain("logo.png");
    expect(r.text).toContain("Hello brief");
  });

  it("ZIP: reports CAD/BIM parser failures once without breaking archive scan", () => {
    // Real IFC/DXF/STEP parsers are regex-tolerant and never throw on garbage
    // bytes (verified: black-box garbage input → 0 failures). Catch
    // reachability is therefore proven by stubbing the shared cad-bim module
    // (property-access seam used by extractZipFromBuffer).
    const cadBim = require("../../ai/archive-extractor/cad-bim.js");
    const brokenEntry = "model/broken.ifc";
    const zip = makeZip({
      [brokenEntry]: Buffer.from([0xff, 0x00, 0x01]),
      "notes.txt": "still scanned",
    });
    const originalIfc = cadBim.extractIfcFromBuffer;
    const originalWarn = console.warn;
    const warns = [];
    cadBim.extractIfcFromBuffer = () => {
      throw new Error("synthetic parser crash");
    };
    console.warn = (...args) => warns.push(args.join(" "));
    try {
      const r = ae.extractZipFromBuffer(zip);
      expect(r.archiveParseFailures).toBe(1);
      expect(r.lastArchiveParseFailure.name).toBe(brokenEntry);
      expect(r.lastArchiveParseFailure.message).toBe("synthetic parser crash");
      expect(warns.filter((w) => w.includes("archive entry parser failures"))).toHaveLength(1);
      // fail-open: the scan continues past the broken CAD entry
      expect(r.kind).toBe("archive");
      expect(r.text).toContain("still scanned");
    } finally {
      cadBim.extractIfcFromBuffer = originalIfc;
      console.warn = originalWarn;
    }
  });

  it("ZIP: reports office (DOCX) parser failures once without breaking archive scan", () => {
    // Same reachability story as CAD/BIM: extractDocxTextFromBuffer is
    // no-throw on garbage bytes (verified black-box), so prove the catch via
    // the shared document-extractor module (require cache = same instance
    // that _getDx() lazily resolves).
    const docx = require("../../ai/document-extractor.js");
    const brokenEntry = "docs/broken.docx";
    const zip = makeZip({
      [brokenEntry]: Buffer.from([0xff, 0x00, 0x01]),
      "notes.txt": "still scanned",
    });
    const originalDocx = docx.extractDocxTextFromBuffer;
    const originalWarn = console.warn;
    const warns = [];
    docx.extractDocxTextFromBuffer = () => {
      throw new Error("synthetic docx crash");
    };
    console.warn = (...args) => warns.push(args.join(" "));
    try {
      const r = ae.extractZipFromBuffer(zip);
      expect(r.archiveParseFailures).toBe(1);
      expect(r.lastArchiveParseFailure.name).toBe(brokenEntry);
      expect(r.lastArchiveParseFailure.message).toBe("synthetic docx crash");
      expect(warns.filter((w) => w.includes("archive entry parser failures"))).toHaveLength(1);
      // fail-open: DOCX meta line still listed, scan continues
      expect(r.text).toContain("broken.docx");
      expect(r.text).toContain("still scanned");
    } finally {
      docx.extractDocxTextFromBuffer = originalDocx;
      console.warn = originalWarn;
    }
  });

  it("ZIP: parses IFC/DXF entries with dedicated parsers, not raw dump", () => {
    const zip = makeZip({ "model/showroom.ifc": REAL_IFC, "cad/plan.dxf": DXF });
    const r = ae.extractZipFromBuffer(zip);
    expect(r.text).toContain("Level 1");
    expect(r.text).toContain("Level 2");
    expect(r.text).toContain("FURNITURE");
    expect(r.text).toContain("Reception Desk");
  });

  it("ZIP: zip-bomb guard stops at aggregate size cap", () => {
    // [FIX T-018] Build MORE than MAX_ENTRIES (500). The guard must flag the archive
    // as truncated and stop listing at the cap instead of walking every entry.
    const many = {};
    for (let i = 0; i < 1200; i++) many["f" + i + ".txt"] = "x";
    const r = ae.extractZipFromBuffer(makeZip(many));
    expect(r.kind).toBe("archive");
    // truncated is the guard signal; entries stays the true total (1200)
    expect(r.truncated).toBe(true);
    expect(r.entries).toBe(1200);
    expect(r.text).toContain("PARTIALLY LISTED (caps hit)");
    // the per-entry listing must be capped at MAX_ENTRIES (500), not 1200
    const listed = r.text.split("\n").filter((l) => l.startsWith("\u2014 ")).length;
    expect(listed).toBeLessThanOrEqual(500);
  });

  it("IFC standalone: schema, project, site, storeys, inventory", () => {
    const r = ae.extractIfcFromBuffer(Buffer.from(REAL_IFC));
    expect(r.text).toContain("IFC4");
    expect(r.text).toContain("Nuvo Showroom");
    expect(r.text).toContain("Sydney Site");
    expect(r.text).toContain("Level 1");
    expect(r.text).toContain("Level 2");
    expect(r.text).toContain("1 WALL");
    expect(r.text).toContain("1 DOOR");
    expect(r.text).toContain("1 SPACE");
  });

  it("DXF standalone: sections, layers, entity census, annotations", () => {
    const r = ae.extractDxfFromBuffer(Buffer.from(DXF));
    expect(r.text).toContain("HEADER");
    expect(r.text).toContain("WALLS");
    expect(r.text).toContain("FURNITURE");
    expect(r.text).toContain("3 LINE");
    expect(r.text).toContain("Reception Desk");
  });

  it("RVT guidance: actionable export instructions", () => {
    const fake = Buffer.concat([Buffer.from("BinaryWith Revit 2024 marker"), Buffer.alloc(50, 1)]);
    const r = ae.routeSpecialBuffer(fake, "tower.rvt");
    expect(r.text).toContain("Revit");
    expect(r.text).toContain("IFC");
  });

  it("DWG guidance: version detection", () => {
    const fake = Buffer.concat([Buffer.from("AC1032..binary"), Buffer.alloc(40, 2)]);
    const r = ae.routeSpecialBuffer(fake, "plan.dwg");
    expect(r.text).toContain("AC1032");
    expect(r.text).toContain("DXF");
  });

  it("DWG mislabeled as .dxf is caught by signature check", () => {
    const fake = Buffer.concat([Buffer.from("AC1032..binary"), Buffer.alloc(40, 2)]);
    const r = ae.routeSpecialBuffer(fake, "plan.dxf");
    expect(r.text).toContain("DWG");
  });

  it("RAR guidance: points to ZIP", () => {
    const r = ae.routeSpecialBuffer(Buffer.alloc(30, 9), "pack.rar");
    expect(r.text).toContain("RAR");
    expect(r.text).toContain("ZIP");
  });

  it("Non-special formats return null (existing pipeline handles them)", () => {
    expect(ae.routeSpecialBuffer(Buffer.from("plain"), "file.txt")).toBeNull();
    expect(ae.routeSpecialBuffer(Buffer.from("{}"), "data.json")).toBeNull();
    expect(ae.routeSpecialBuffer(null, "x.zip")).toBeNull();
  });
});

describe("cad KB worker", () => {
  it("supports() matches only special formats", () => {
    expect(cadWorker.supports("/tmp/model.ifc")).toBe(true);
    expect(cadWorker.supports("/tmp/plan.dwg")).toBe(true);
    expect(cadWorker.supports("/tmp/plan.dxf")).toBe(true);
    expect(cadWorker.supports("/tmp/doc.docx")).toBe(false);
    expect(cadWorker.supports("/tmp/x.txt")).toBe(false);
    expect(cadWorker.supports("")).toBe(false);
  });

  it("processFile skips non-special files (worker protocol)", async () => {
    const r = await cadWorker.processFile("/tmp/whatever.docx");
    expect(r.skip).toBe(true);
  });

  it("processFile returns guidance for RVT (protocol shape)", async () => {
    const os = require("os");
    const fs = require("fs");
    const p = require("path").join(os.tmpdir(), "yoy-test-" + Date.now() + ".rvt");
    fs.writeFileSync(p, Buffer.concat([Buffer.from("RevitBinary 2024"), Buffer.alloc(30, 3)]));
    const r = await cadWorker.processFile(p);
    expect(r.text).toContain("Revit");
    expect(r.kind).toBe("bim-revit-guidance");
    fs.unlinkSync(p);
  });
});
