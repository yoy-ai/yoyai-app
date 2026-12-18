/**
 * [P3-15 2026-10-27 fleet audit] 23× "missing-file" in 14h across 5 agents —
 * the second-biggest failure class after timeouts.
 *
 * P2-21 fixed the advice for read_file only; list_directory and edit_file still
 * returned a bare ENOENT, so the agent's only recovery was to guess another
 * spelling. These tests pin the two shapes of miss:
 *   - wrong name in a real directory  → "did you mean"
 *   - missing directory               → nearest existing parent + its contents
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { suggestForMissingPath } = require("../../runtime/path-suggest.js");

let root;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-p315-"));
  fs.mkdirSync(path.join(root, "sites"));
  fs.writeFileSync(path.join(root, "sites", "litecohospitality.com.au.json"), "{}");
  fs.writeFileSync(path.join(root, "sites", "puremarble.com.au.json"), "{}");
});
afterEach(() => {
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch (_) {
    /* best effort */
  }
});

describe("P3-15 path-miss advice", () => {
  test("same stem / different extension is suggested (the GraceRoy case)", () => {
    const msg = suggestForMissingPath(path.join(root, "sites", "litecohospitality.json"));
    expect(msg).toMatch(/did you mean/);
    expect(msg).toMatch(/litecohospitality\.com\.au\.json/);
    expect(msg).toMatch(/List the directory first/);
  });

  test("prefix family is suggested for a truncated name", () => {
    const msg = suggestForMissingPath(path.join(root, "sites", "puremarble.com"));
    expect(msg).toMatch(/puremarble\.com\.au\.json/);
  });

  test("a directory that exists but has nothing similar lists its real contents", () => {
    const msg = suggestForMissingPath(path.join(root, "sites", "totally-different.json"));
    expect(msg).toMatch(/contains:/);
    expect(msg).toMatch(/litecohospitality\.com\.au\.json/);
  });

  test("a missing directory points at the nearest existing parent and its entries", () => {
    const msg = suggestForMissingPath(path.join(root, "sitez", "deep", "file.json"));
    expect(msg).toMatch(/does not exist/);
    expect(msg).toMatch(new RegExp(`Nearest existing parent is ${root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    expect(msg).toMatch(/sites\//);
  });

  test("an existing path gets no advice (never noise on the happy path)", () => {
    expect(suggestForMissingPath(path.join(root, "sites", "puremarble.com.au.json"))).toBe("");
  });

  test("never throws and returns '' on junk input", () => {
    expect(suggestForMissingPath("")).toBe("");
    expect(suggestForMissingPath(null)).toBe("");
    expect(suggestForMissingPath(":::")).toBe("");
  });
});
