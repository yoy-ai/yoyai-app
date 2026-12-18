/**
 * R13 — Knowledge Base fake-citation + citation contract regression tests
 * Covers: getById exact-match-first, substring >=3 chars + shortest-name-wins,
 * delete cleanup contract.
 */
const fs = require("fs");
const path = require("path");
const os = require("os");

// ── Harness: real KnowledgeBase instance on a real temp dir (zero mocks) ──
let KB, kb, tmpDir;
beforeAll(() => {
  KB = require("../../runtime/file-agent/knowledge-base").KnowledgeBase;
  kb = new KB();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "r13-kb-"));
  kb.init(tmpDir); // init(dataDir) → knowledge/index.json + knowledge/files/
});

function seed(fileId, filename, extra = {}) {
  const rec = {
    fileId,
    path: path.join(tmpDir, filename),
    filename,
    type: "pdf",
    contentHash: "h" + fileId,
    ingestedAt: "2026-10-09T00:00:00Z",
    what_about: "about " + fileId,
    tags: [],
    rawText: "BODY-" + fileId,
    ...extra,
  };
  kb._index[fileId] = rec;
  fs.writeFileSync(path.join(kb._filesDir, fileId + ".json"), JSON.stringify(rec));
}

describe("R13-F001: getById fake-citation fix", () => {
  it("EXACT-WINS: exact filename match beats earlier-inserted substring match", () => {
    seed("aaa1", "quarterly-report-old.pdf"); // inserted first, substring of query
    seed("bbb2", "report.pdf"); // exact match, inserted later
    const hit = kb.getById("report.pdf");
    expect(hit).not.toBeNull();
    expect(hit.filename).toBe("report.pdf"); // NOT quarterly-report-old.pdf
  });

  it("SHORTEST-WINS: substring fallback picks closest filename, not insertion order", () => {
    seed("long1", "annual-report-2024-final-draft.pdf");
    seed("short1", "annual-report.pdf");
    const hit = kb.getById("annual-report");
    expect(hit).not.toBeNull();
    expect(hit.filename).toBe("annual-report.pdf");
  });

  it("MIN-LEN: 1-2 char queries never resolve by substring (guaranteed mismatch)", () => {
    seed("x1", "aaaa.pdf");
    seed("x2", "bbbb.pdf");
    expect(kb.getById("a")).toBeNull();
    expect(kb.getById("bb")).toBeNull();
  });

  it("FILE-ID-DIRECT: direct fileId lookup still works and returns full record", () => {
    seed("fid99", "contract.pdf");
    const hit = kb.getById("fid99");
    expect(hit).not.toBeNull();
    expect(hit.rawText).toBe("BODY-fid99");
  });

  it("MISS: unknown name returns null (no invented citations)", () => {
    seed("z1", "real.pdf");
    expect(kb.getById("totally-unknown-name.pdf")).toBeNull();
  });
});

describe("R13: delete cleanup contract", () => {
  it("REMOVE: remove(path) drops both index entry and record file", () => {
    // seed with the REAL id remove() computes (sha256 of path) — mirrors save()
    const realId = kb._fileId(path.join(tmpDir, "to-delete.pdf"));
    seed(realId, "to-delete.pdf");
    expect(kb._index[realId]).toBeDefined();
    const recPath = path.join(kb._filesDir, realId + ".json");
    expect(fs.existsSync(recPath)).toBe(true);
    kb.remove(path.join(tmpDir, "to-delete.pdf"));
    expect(kb._index[realId]).toBeUndefined();
    expect(fs.existsSync(recPath)).toBe(false);
  });
});
