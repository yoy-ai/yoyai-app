// r148 — [AME C547] creative-media AV family split pin
// Locks the verbatim extraction of creative-media-methods.js L441-902 ->
// creative-media-av-family.js (zone sha1 cc3934005caf @ 73ebfb25e)
// guards-follow-code re-pin convention (r147 template)

const fs = require("fs");
const path = require("path");

const FACADE = path.join(__dirname, "../../tool-handlers/creative-media-methods.js");
const AV = path.join(__dirname, "../../tool-handlers/creative-media-av-family.js");

const ORIGIN_COMMIT = "73ebfb25e";
const ORIGIN_ZONE_SHA = "cc3934005caf";

describe("r148 — C547 media AV family split", () => {
  const facadeSrc = fs.readFileSync(FACADE, "utf8");
  const avSrc = fs.readFileSync(AV, "utf8");

  test("G1: AV module exists and carries the zone sha lineage note", () => {
    expect(avSrc).toContain("[AME C547] verbatim extraction");
    expect(avSrc).toContain(ORIGIN_ZONE_SHA);
  });

  test("G2: facade delegates via require, AV definitions moved out", () => {
    expect(facadeSrc).toContain('require("./creative-media-av-family")');
    expect(facadeSrc).toContain("applyCreativeMediaAvFamily(ToolExecutor)");
    // definitions gone from facade
    expect(facadeSrc).not.toMatch(/ToolExecutor\.prototype\._generateVideo\s*=/);
    expect(facadeSrc).not.toMatch(/ToolExecutor\.prototype\._editVideo\s*=/);
    expect(facadeSrc).not.toMatch(/ToolExecutor\.prototype\._generateMusic\s*=/);
    expect(facadeSrc).not.toMatch(/ToolExecutor\.prototype\._musicResultWithAttachment\s*=/);
    // image core stays — [AME C549] _generateImage band now delegates like AV
    // (guards-follow-code re-pin, same convention as this file's AV flip).
    expect(facadeSrc).not.toMatch(/ToolExecutor\.prototype\._generateImage\s*=/);
  });

  test("G3: AV module declares its own module deps (C546 lesson)", () => {
    // _editVideo/_generateVideo/_generateMusic reference module-scope fs/path/logger
    // [W3 carve] raw fs left these families — writes route through the boundary-fs
    // owner (guards-follow-code re-pin; same convention as r147).
    expect(avSrc).toMatch(/^const boundary = require\("\.\.\/runtime\/util\/boundary-fs"\);$/m);
    expect(avSrc).toMatch(/^const path = require\("path"\);/m);
    expect(avSrc).toMatch(/logger = require\("\.\.\/runtime\/logger"\)/);
  });

  test("G4: runtime contract — module loads and all 4 methods attach", () => {
    const { applyCreativeMediaAvFamily } = require(AV);
    expect(typeof applyCreativeMediaAvFamily).toBe("function");
    const TE = function () {};
    applyCreativeMediaAvFamily(TE);
    for (const m of ["_generateVideo", "_editVideo", "_generateMusic", "_musicResultWithAttachment"]) {
      expect(typeof TE.prototype[m]).toBe("function");
    }
  });

  test("G5: facade full-family contract intact (image + AV via delegation)", () => {
    const { applyCreativeMediaMethods } = require(FACADE);
    const TE = function () {};
    applyCreativeMediaMethods(TE);
    for (const m of [
      "_generateImage",
      "_generateVideo",
      "_editVideo",
      "_generateMusic",
      "_musicResultWithAttachment",
    ]) {
      expect(typeof TE.prototype[m]).toBe("function");
    }
  });

  test("G6: dedup-guard + key-chain semantics moved verbatim", () => {
    expect(avSrc).toContain("this._genDedupGuard({");
    expect(avSrc).toContain('type: "video"');
    expect(avSrc).toContain('type: "music"');
    expect(avSrc).toContain("SkillsTab");
    expect(avSrc).toContain('"minimax", "hailuo", "fal", "kling", "wan", "hunyuan",');
    expect(avSrc).toContain('const MUSIC_CAPABLE = ["google", "fal", "elevenlabs", "replicate", "minimax"]');
    // v1.6.1 fixes travel with the band
    expect(avSrc).toContain("v1.6.1 fix: _mgKey must live OUTSIDE try");
    expect(avSrc).toContain("v1.6.1 fix: music-gen returns { ok }");
    expect(avSrc).toContain("v1.6.1 fix: mark completed even when the local download failed");
  });

  test("G7: anti-regrowth — facade stays under 20KB (was 36.2KB pre-split)", () => {
    const bytes = fs.statSync(FACADE).size;
    // [AME C549] re-pin: _generateImage band extracted to
    // creative-media-imagegen-band.js — facade is now a pure delegation shell.
    expect(bytes).toBeLessThan(2500);
    expect(bytes).toBeGreaterThan(400); // floor: 3 delegation lines + headers stay
  });

  test("G8: registry bookkeeping + dual-delivery contracts intact", () => {
    expect(avSrc).toContain("this._genRegistry().markCompleted(_vgKey");
    expect(avSrc).toContain("this._genRegistry().markFailed(_vgKey, lastError)");
    expect(avSrc).toContain("this._genRegistry().markCompleted(_mgKey");
    expect(avSrc).toContain("this._genRegistry().markFailed(_mgKey, e.message)");
    expect(avSrc).toContain("this._notifyFileSaved(");
    expect(avSrc).toContain("this.onFileSaved(localPath");
  });
});

describe("r148b — C549 _generateImage band split", () => {
  const BAND = path.join(__dirname, "../../tool-handlers/creative-media-imagegen-band.js");
  const bandSrc = fs.readFileSync(BAND, "utf8");

  test("G1: band module declares its own deps (C546 lesson)", () => {
    // [W3 carve] same re-pin for the image band: boundary-fs is the single fs owner.
    expect(bandSrc).toMatch(/^const boundary = require\("\.\.\/runtime\/util\/boundary-fs"\);$/m);
    expect(bandSrc).toMatch(/logger = require\("\.\.\/runtime\/logger"\)/);
  });

  test("G3: runtime contract — module loads and method attaches", () => {
    const { applyCreativeImageGenBand } = require(BAND);
    expect(typeof applyCreativeImageGenBand).toBe("function");
    const TE = function () {};
    applyCreativeImageGenBand(TE);
    expect(typeof TE.prototype._generateImage).toBe("function");
  });

  test("G4: facade wires the band (extraction without wiring = silent no-op)", () => {
    expect(fs.readFileSync(FACADE, "utf8")).toContain(
      'require("./creative-media-imagegen-band").applyCreativeImageGenBand(ToolExecutor)',
    );
  });
});
