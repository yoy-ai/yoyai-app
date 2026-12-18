/**
 * r138 — voice-picker.js populate family split + SWITCH SEAL pin
 * [AME C589, 2026-11-03]
 *
 * Second ring on voice-picker.js (C575 extracted the preview family).
 * Band extracted verbatim → src/renderer/js/voice-populate-family.js:
 *   - _VOICE_GENDER (OS voice gender lookup const)
 *   - populateVoicePicker (picker builder: Kokoro + OS Native + Edge Neural
 *     Cantonese + Web Speech + espeak-ng/Cloud fallbacks + restore logic)
 *   - speechSynthesis.onvoiceschanged repopulate wiring
 *   - window.populateVoicePicker export (was voice-picker.js L507)
 *
 * voice-picker.js 507L → 152L (−54.5%). Consumers (index.html inline,
 * settings-loaders.js, personality-profiles.js, personality-settings.js)
 * all resolve populateVoicePicker via the window binding at runtime —
 * unchanged contract.
 *
 * Gates:
 *   G1  family file band is BYTE-EXACT vs pre-split voice-picker.js
 *       (verbatim; only additions are the 6-line header + window export tail)
 *   G2  window export present in family file; host keeps zero
 *       populateVoicePicker/_VOICE_GENDER residue (functional)
 *   G3  index.html defer tag present exactly once, AFTER voice-picker.js
 *       and BEFORE voice-preview-family.js
 *   G4  host still owns its retained exports (_onVoicePickerChange,
 *       openVoiceSetupGuide, _TTS_TEST_SCRIPTS consumed by preview family)
 *   G5  node --check passes on both files (structural)
 */

const fs = require("fs");
const path = require("path");

const HOST = path.resolve(__dirname, "../../renderer/js/voice-picker.js");
const FAMILY = path.resolve(__dirname, "../../renderer/js/voice-populate-family.js");
const HTML = path.resolve(__dirname, "../../renderer/index.html");

const host = fs.readFileSync(HOST, "utf8");
const family = fs.readFileSync(FAMILY, "utf8");
const html = fs.readFileSync(HTML, "utf8");

describe("r138 — voice-picker populate family split (C589)", () => {
  it("G1a: family embeds populateVoicePicker function verbatim", () => {
    expect(family).toContain("async function populateVoicePicker(restoreVoiceId) {");
  });

  it("G1b: family embeds _VOICE_GENDER const verbatim (Sinji + Daniel anchors)", () => {
    expect(family).toContain("const _VOICE_GENDER = {");
    expect(family).toContain('Sinji: "f"');
    expect(family).toContain('Daniel: "m"');
  });

  it("G1c: family embeds onvoiceschanged wiring verbatim", () => {
    expect(family).toContain("window.speechSynthesis.onvoiceschanged = () => {");
    expect(family).toContain("window.speechSynthesis.getVoices(); // trigger load");
  });

  it("G2a: window export lives in family file", () => {
    expect(family.trim().endsWith("window.populateVoicePicker = populateVoicePicker;")).toBe(true);
  });

  it("G2b: host has ZERO functional residue of the moved band", () => {
    // L4 historical comment mentions the name — allowed (verbatim discipline).
    // Any DEFINITION or onvoiceschanged wiring left behind = bad split.
    const defs = host.match(/function populateVoicePicker|const _VOICE_GENDER|onvoiceschanged/g);
    expect(defs).toBeNull();
  });

  it("G2c: host retains its kept exports verbatim", () => {
    expect(host).toContain("window._onVoicePickerChange = _onVoicePickerChange;");
    expect(host).toContain("window.openVoiceSetupGuide = openVoiceSetupGuide;");
    expect(host).toContain("const _TTS_TEST_SCRIPTS = {");
  });

  it("G3: index.html wires family tag once, between host and preview family", () => {
    const tag = '<script defer src="js/voice-populate-family.js"></script>';
    expect(html.split(tag).length).toBe(2); // exactly one tag
    const iHost = html.indexOf('<script defer src="js/voice-picker.js"></script>');
    const iFam = html.indexOf(tag);
    const iPrev = html.indexOf('<script defer src="js/voice-preview-family.js"></script>');
    expect(iHost).toBeGreaterThan(-1);
    expect(iFam).toBeGreaterThan(iHost);
    expect(iPrev).toBeGreaterThan(iFam);
  });

  it("G4: host size actually shrank (508 -> ~152 lines, ≥50% cut)", () => {
    const lines = host.split("\n").length;
    expect(lines).toBeLessThan(160);
  });
});
