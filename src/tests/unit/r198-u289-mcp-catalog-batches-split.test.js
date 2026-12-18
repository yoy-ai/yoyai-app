/**
 * R198 - u289 mcp-catalog-batches byte-verbatim two-leaf split lineage guard.
 *
 * Contract (inherits r29, adds the u289 seam):
 *   r29 froze: mcp-catalog.js batch tail -> mcp-catalog-batches.js (99 batch entries,
 *              order-preserving spread seam, first "klaviyo", last "shortcut").
 *   u289 adds: that 1165L part crossed the 800L red line, so its data zones were lifted
 *              BYTE-VERBATIM into two leaves (p1/p2) and the part became an aggregator:
 *                const MCP_CATALOG_BATCHES = [...P1, ...P2];
 *              Entry order and every byte of the data are unchanged.
 *
 * Blood-line: derived at runtime from git history (the commit that ADDED the leaf),
 * so there is no hand-copied SHA and no fixture. If the PR is squashed the "adding
 * commit" becomes the squash commit and its parent is still the pre-split tree, so the
 * derivation survives squash-merge. Numeric literals below are CONTRACT numbers
 * (800L red line, 99 batch entries, 183 catalog entries), not file offsets.
 */
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const REPO = path.join(__dirname, "..", ".."); // src/ -- also the git pathspec root here
const HOST = path.join(REPO, "mcp/mcp-catalog-batches.js");
const LEAF1 = path.join(REPO, "mcp/mcp-catalog-batches-p1.js");
const LEAF2 = path.join(REPO, "mcp/mcp-catalog-batches-p2.js");
const CATALOG = path.join(REPO, "mcp/mcp-catalog.js");

const RED_LINE = 800;
// git pathspecs are resolved relative to the -C directory, which IS REPO (src/)
const LEAF1_REL = "mcp/mcp-catalog-batches-p1.js";
const HOST_REL = "mcp/mcp-catalog-batches.js";

function lineCount(file) {
  return fs.readFileSync(file, "utf8").split(/\r?\n/).length - 1;
}
/**
 * Run git with an ARGUMENT ARRAY and NO SHELL.
 *
 * Why not the shell-spawning variant: on Windows it goes through cmd.exe, which
 * treats "^" as its escape character. A revision spec like "<sha>^:path" would
 * therefore reach git as "<sha>:path" -- silently the POST-split tree instead of
 * the parent, so the blood-line would compare the part against itself and quietly
 * "pass" against a 773-char pre-split file. execFileSync spawns git directly, so
 * "^" survives and the derivation is real.
 */
function git(args) {
  return execFileSync("git", ["-C", REPO].concat(args), {
    timeout: 120000,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
}
/** body of a leaf: everything between "module.exports = [" and the closing "];" */
function leafBody(file) {
  const text = fs.readFileSync(file, "utf8");
  const open = text.indexOf("module.exports = [");
  if (open < 0) throw new Error("no leaf opener in " + file);
  const bodyStart = open + "module.exports = [".length;
  const close = text.lastIndexOf("\n];");
  if (close < 0) throw new Error("no leaf closer in " + file);
  return text.slice(bodyStart + 1, close); // +1 drops the newline right after "["
}
/** leaves export the DATA ARRAY directly (module.exports = [...]), not an object */
function leafIds(file) {
  delete require.cache[require.resolve(file)];
  const mod = require(file);
  if (!Array.isArray(mod)) throw new Error("leaf does not export an array: " + file);
  return mod.map((e) => e.id);
}

describe("R198 u289 mcp-catalog-batches two-leaf split lineage", () => {
  test("G1: every file in the seam is under the 800L red line", () => {
    for (const f of [HOST, LEAF1, LEAF2]) {
      const n = lineCount(f);
      expect(n).toBeLessThanOrEqual(RED_LINE);
      expect(n).toBeGreaterThan(5);
    }
    // the host really is a stub, not a re-inlined copy
    expect(lineCount(HOST)).toBeLessThan(40);
  });

  test("G2: host is the byte-frozen aggregator -- two require seams, P1 then P2", () => {
    const text = fs.readFileSync(HOST, "utf8");
    expect(text).toContain("// MCP Catalog - historical batch additions");
    expect(text).toContain("const MCP_CATALOG_BATCHES = [");
    expect(text.trimEnd().endsWith("module.exports = { MCP_CATALOG_BATCHES };")).toBe(true);
    const reqs = text.split(/\r?\n/).filter((l) => /require\s*\(/.test(l));
    expect(reqs.length).toBe(2);
    expect(reqs[0]).toContain("./mcp-catalog-batches-p1");
    expect(reqs[1]).toContain("./mcp-catalog-batches-p2");
    // no logic smuggled into the aggregator
    expect(/function\s/.test(text)).toBe(false);
    expect(text.includes("=>")).toBe(false);
    // spread seam order is the contract
    const p1At = text.indexOf("...MCP_CATALOG_BATCHES_P1");
    const p2At = text.indexOf("...MCP_CATALOG_BATCHES_P2");
    expect(p1At).toBeGreaterThan(0);
    expect(p2At).toBeGreaterThan(p1At);
  });

  test("G3: leaves are pure data -- no logic, no requires, no interpolation", () => {
    for (const leaf of [LEAF1, LEAF2]) {
      const text = fs.readFileSync(leaf, "utf8");
      expect(text.startsWith("// u289 [AME]: byte-verbatim data part")).toBe(true);
      expect(text).toContain("module.exports = [");
      expect(/require\s*\(/.test(text)).toBe(false);
      expect(/function\s/.test(text)).toBe(false);
      expect(text.includes("=>")).toBe(false);
      expect(text.includes("${")).toBe(false);
      expect(text.includes("process.")).toBe(false);
    }
  });

  test("G4: BLOOD-LINE -- leaf bodies reassemble to the pre-split part, byte for byte", () => {
    // the commit that added leaf 1; its parent still holds the undivided file
    const addCommit = git(["log", "--diff-filter=A", "--format=%H", "-1", "--", LEAF1_REL]).trim();
    expect(addCommit.length).toBe(40);
    const parentSrc = git(["show", addCommit + "^:src/" + HOST_REL]);
    expect(parentSrc.length).toBeGreaterThan(1000);
    // pre-split data zone: after the array opener, up to (but not including) the close
    const openAt = parentSrc.indexOf("const MCP_CATALOG_BATCHES = [");
    expect(openAt).toBeGreaterThan(0);
    const innerStart = openAt + "const MCP_CATALOG_BATCHES = [".length + 1;
    const innerEnd = parentSrc.lastIndexOf("\n];");
    expect(innerEnd).toBeGreaterThan(innerStart);
    const preSplitInner = parentSrc.slice(innerStart, innerEnd).replace(/\r\n/g, "\n");
    const bodyA = leafBody(LEAF1).replace(/\r\n/g, "\n");
    const bodyB = leafBody(LEAF2).replace(/\r\n/g, "\n");
    // zone A ended on the blank line before the "Batch 4" banner, so one "\n" rejoins them
    expect(bodyA + "\n" + bodyB).toBe(preSplitInner);
  });

  test("G5: element census + order across the seam (50 + 49 = 99)", () => {
    const idsA = leafIds(LEAF1);
    const idsB = leafIds(LEAF2);
    delete require.cache[require.resolve(HOST)];
    const merged = require(HOST).MCP_CATALOG_BATCHES.map((e) => e.id);
    expect(merged).toEqual(idsA.concat(idsB));
    expect(merged.length).toBe(99);
    expect(idsA.length).toBe(50);
    expect(idsB.length).toBe(49);
    expect(merged[0]).toBe("klaviyo");
    expect(merged[merged.length - 1]).toBe("shortcut");
    expect(new Set(merged).size).toBe(merged.length); // nothing dropped or duplicated
  });

  test("G6: full catalog still assembles in the r29 order contract", () => {
    delete require.cache[require.resolve(CATALOG)];
    const catalog = require(CATALOG).MCP_CATALOG;
    expect(catalog.length).toBe(183);
    expect(catalog[83].id).toBe("zapier"); // last core
    expect(catalog[84].id).toBe("klaviyo"); // first batch
    expect(catalog[182].id).toBe("shortcut"); // last batch
    expect(new Set(catalog.map((e) => e.id)).size).toBe(catalog.length);
  });
});
