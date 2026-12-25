"use strict";
/**
 * [2026-12-25] Two pre-launch gaps:
 *   1. find_local_file had NO fallback — mdfind (Spotlight) was the only path, so
 *      an unindexed file or a non-macOS host dead-ended the upload chain.
 *   2. The Playwright tier of browser-cascade did not follow the CDP lane's
 *      GAP-B / GAP-C fixes: upload still demanded a selector, and a drag that
 *      carried files reported ok:true while dropping them silently.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const ROOT = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("find_local_file — bounded filesystem fallback", () => {
  const mod = require(path.join(ROOT, "src/tools/local-file-find.js"));
  let tmp;

  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lff-fallback-"));
    fs.mkdirSync(path.join(tmp, "sub"));
    fs.writeFileSync(path.join(tmp, "sub", "needle-invoice.pdf"), "x");
    fs.writeFileSync(path.join(tmp, "unrelated.txt"), "x");
    // too deep: depth 5 — the walk must stop before this
    fs.mkdirSync(path.join(tmp, "a", "b", "c", "d", "e"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "a", "b", "c", "d", "e", "deepneedle.pdf"), "x");
    // hidden dir — the walk must skip it
    fs.mkdirSync(path.join(tmp, ".hidden"));
    fs.writeFileSync(path.join(tmp, ".hidden", "needle-hidden.pdf"), "x");
  });

  afterAll(() => {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch (e) {
      console.warn("tmp cleanup failed:", e && e.message);
    }
  });

  it("finds a file inside a scoped folder even when Spotlight has no match", async () => {
    const res = await mod.findLocalFiles("needle-invoice", { in: tmp });
    expect(res.success).toBe(true);
    expect(res.count).toBeGreaterThanOrEqual(1);
    expect(res.candidates[0].path).toContain("needle-invoice.pdf");
  });

  it("reports which engine answered (spotlight | walk)", async () => {
    const res = await mod.findLocalFiles("needle-invoice", { in: tmp });
    expect(["spotlight", "walk"]).toContain(res.source);
  });

  it("every returned candidate exists on disk (no phantom paths)", async () => {
    const res = await mod.findLocalFiles("needle-invoice", { in: tmp });
    for (const c of res.candidates) {
      expect(fs.existsSync(c.path)).toBe(true);
    }
  });

  it("never walks past the depth cap", async () => {
    const res = await mod.findLocalFiles("deepneedle", { in: tmp });
    expect(res.candidates.map((c) => c.path)).not.toContain(path.join(tmp, "a", "b", "c", "d", "e", "deepneedle.pdf"));
  });

  it("never descends into hidden folders", async () => {
    const res = await mod.findLocalFiles("needle-hidden", { in: tmp });
    expect(res.candidates.map((c) => c.path)).not.toContain(path.join(tmp, ".hidden", "needle-hidden.pdf"));
  });

  it("keeps the hard error on an empty query", async () => {
    const res = await mod.findLocalFiles("");
    expect(res.success).toBe(false);
    expect(String(res.error)).toMatch(/query is required/);
  });

  it("works on a non-macOS host through the same fallback", async () => {
    const real = process.platform;
    Object.defineProperty(process, "platform", { value: "linux", configurable: true });
    try {
      const res = await mod.findLocalFiles("needle-invoice", { in: tmp });
      expect(res.success).toBe(true);
      expect(res.source).toBe("walk");
      expect(res.count).toBeGreaterThanOrEqual(1);
    } finally {
      Object.defineProperty(process, "platform", { value: real, configurable: true });
    }
  });
});

describe("browser-cascade Playwright lane parity (GAP-B / GAP-C)", () => {
  const src = read("src/tools/browser-cascade.js");

  it("upload auto-discovers the page file input when the selector is omitted", () => {
    expect(src).toMatch(/page\.locator\('input\[type="file"\]'\)\.first\(\)/);
    expect(src).toMatch(/autoDiscovered: true/);
  });

  it("upload still rejects an empty-string selector", () => {
    expect(src).toMatch(/selector must not be empty \(omit it to auto-discover\)/);
  });

  it("a drag carrying files fails explicitly instead of reporting false success", () => {
    expect(src).toMatch(/UNSUPPORTED_LANE/);
    expect(src).toMatch(/Playwright tier cannot attach files to a drag/);
    expect(src).toMatch(/dspec\.filePaths/);
  });
});
