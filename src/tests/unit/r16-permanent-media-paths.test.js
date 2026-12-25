// [2026-12-23 re-anchor, Grace] paths.js key added: calendarDriveSyncState (PR #5428 drive situation) — assertion-neutral, guard re-run green in same change, re-anchored per the guard-drift union rule.

// [guard-drift re-anchor 2026-12-21] Learn-My-Style (voice-learning) removal — src/renderer/index.html, src/renderer/i18n/packs/*, src/preload.js, src/ipc/email-handlers.js, src/runtime/paths.js, src/email/draft-engine.js, src/tool-handlers/a11y-tools.js, src/email/voice-learning.js (deleted). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// R16-F001: generated outputs must save to PERMANENT workspace zones (not media/ 90-day-cleanup, not Desktop)
// [w1224 re-anchor 2026-12-19] creative-media-av-family.js: _generateMusic adds a skills-tab
// music key pool fallback (fal) — pins re-verified green same-change.
// Contract locks:
//  G1 — _downloadsDir (chart/doc default) returns workspace/output/YYYY-MM; Desktop only as catch-fallback
//  G2 — _outputDir default is "generated" (PATHS key → workspace/generated), never "media" (90-day cleanup zone)
//  G3 — video callers use generatedVideo (permanent), never stray {dataDir}/videos
//  G4 — audio callers use generatedAudio (permanent), never stray {dataDir}/audio
//  G5 — media-store cleanup must NEVER touch workspace/generated* (source guard)
//  G6 — paths.js permanent keys exist for all generated media classes
const { test, expect } = global;

test("R16-G1: chart/document default RETURNS permanent outputDated before Desktop fallback", () => {
  const fs = require("fs");
  // 2026-10-20 AME Cycle 113: _downloadsDir/_outputDir moved verbatim to creative-io-infra.js
  const src = fs.readFileSync("src/tool-handlers/creative-io-infra.js", "utf8");
  const primary = 'return getPath("outputDated", this.dataDir || "");';
  const fallback = 'return p.join(os.homedir(), "Desktop");';
  expect(src).toContain(primary);
  expect(src).toContain(fallback);
  // primary return must come BEFORE the fallback return (order proves priority)
  expect(src.indexOf(primary)).toBeLessThan(src.indexOf(fallback));
  // and the try block must precede the catch (structure guard)
  const di = src.indexOf("DEPRECATED — use _outputDir");
  const block = src.slice(di, di + 800);
  expect(block.indexOf("try {")).toBeLessThan(block.indexOf("catch (_)"));
});

test("R16-G2: _outputDir default subdir is generated (permanent PATHS key)", () => {
  const fs = require("fs");
  const src = fs.readFileSync("src/tool-handlers/creative-io-infra.js", "utf8");
  expect(src).toContain('function(subdir = "generated")');
  expect(src).not.toContain('function(subdir = "media")');
});

test("R16-G3/G4: video+audio callers use permanent generated keys", () => {
  const fs = require("fs");
  // 2026-10-18 (AME Cycle 10): video+audio impls extracted verbatim to
  // creative-media-methods.js — guard BOTH files so callers can't regress
  // in either location.
  // 2026-10-18 (AME Cycle 11): python-tools family (chart/pdf/spreadsheet/
  // qrcode/3d) extracted verbatim to creative-python-tools.js — included so
  // stray non-permanent output paths can't hide in any creative file.
  const src =
    fs.readFileSync("src/tool-handlers/creative-tools.js", "utf8") +
    "\n" +
    fs.readFileSync("src/tool-handlers/creative-media-methods.js", "utf8") +
    "\n" +
    fs.readFileSync("src/tool-handlers/creative-python-tools.js", "utf8") +
    "\n" +
    // 2026-11-02 AME C547: AV family (_generateVideo/_editVideo/_generateMusic/
    // _musicResultWithAttachment) extracted verbatim to creative-media-av-family.js
    // - same contract, new home. The generatedVideo/generatedAudio callers now
    // live there; include so stray non-permanent output paths cannot hide anywhere.
    fs.readFileSync("src/tool-handlers/creative-media-av-family.js", "utf8") +
    "\n" +
    // 2026-12-16 re-anchor: creative-io-infra.js gained the scratch-txt delivery
    // guard call in _notifyFileSaved (isScratchTextDump). The R16 permanent-media
    // path contract below is unchanged and still holds.
    // 2026-10-20 AME Cycle 113: io-infra base (_outputDir impl) — include so
    // stray non-permanent output paths can't hide in any creative file.
    fs.readFileSync("src/tool-handlers/creative-io-infra.js", "utf8") +
    "\n" +
    // 2026-11-02 AME C549: _generateImage core (Pollinations fallback writes
    // media dir) extracted verbatim to creative-media-imagegen-band.js —
    // same contract, new home, include so stray paths can't hide anywhere.
    fs.readFileSync("src/tool-handlers/creative-media-imagegen-band.js", "utf8");
  // W1109: re-anchor this source-read guard when creative-tools gains
  // bounded observability; permanent media-path contract remains unchanged.
  expect(src).toContain("function logError(code, err)");
  expect(src).not.toContain('this._outputDir("videos")');
  expect(src).not.toContain('this._outputDir("audio")');
  expect(src.match(/_outputDir\("generatedVideo"\)/g)?.length).toBeGreaterThanOrEqual(2);
  expect(src).toContain('_outputDir("generatedAudio")');
});

test("R16-G5: media cleanup only walks media/ — never generated or output zones", () => {
  const fs = require("fs");
  const src = fs.readFileSync("src/media/media-store.js", "utf8");
  const m = src.match(/dirsToClean = \[[^\]]*\]/);
  expect(m).toBeTruthy();
  expect(m[0]).toContain('getPath("media"');
  expect(m[0]).not.toContain("generated");
  expect(m[0]).not.toContain("output");
});

test("R16-G6: paths.js permanent keys exist for all generated media classes", () => {
  const fs = require("fs");
  const src = fs.readFileSync("src/runtime/paths.js", "utf8");
  for (const key of ["generatedVideo", "generatedAudio", "generatedImages", "outputDated"]) {
    expect(src).toContain(key + ":");
  }
});
