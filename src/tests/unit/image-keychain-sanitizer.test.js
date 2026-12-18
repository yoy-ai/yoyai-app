/**
 * Regression: 2026-09-05 image generation total failure from China
 * Root causes fixed in v1.5.86:
 *  1. Cross-provider model names sent to wrong API (gpt-image-2 → Google v1beta)
 *  2. Capabilities-tab keys (fal) never entered the image key chain
 *     (only config.enhanced.* was read, but saves land in
 *      config.security.enhancements.*)
 *  3. Enhanced (user-configured) keys ranked AFTER generic chat keys
 *
 * 2026-10-18 (AME Cycle 10): the media-generation family (_generateImage,
 * provider impls, key chain, attempt loop) was extracted verbatim from
 * creative-tools.js to creative-media-methods.js. Contracts now read BOTH
 * files concatenated so they keep locking the same behavior wherever it lives.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const FILES = [
  path.resolve(__dirname, "../../tool-handlers/creative-tools.js"),
  path.resolve(__dirname, "../../tool-handlers/creative-media-methods.js"),
  // 2026-10-20 AME Cycle 113: io-infra+registry base (incl. _notifyFileSaved keychain ctx)
  // extracted to creative-io-infra.js; the C10/C11 delegation lines moved with it.
  path.resolve(__dirname, "../../tool-handlers/creative-io-infra.js"),
  // 2026-11-01 AME C510: the 9 per-provider image adapters (_imgGenOpenAI …
  // _imgGenLeonardo, incl. _openaiFamily / _isValidGoogleImg) were extracted
  // verbatim to creative-media-image-providers.js. Same contract, new home —
  // read it concatenated so the model-sanitizer pins keep locking the same behavior.
  path.resolve(__dirname, "../../tool-handlers/creative-media-image-providers.js"),
  // 2026-11-02 AME C549: the _generateImage core (universal key chain, attempt
  // loop, Pollinations free fallback) was extracted verbatim to
  // creative-media-imagegen-band.js. Same contract, new home — read it
  // concatenated so the key-chain pins keep locking the same behavior.
  path.resolve(__dirname, "../../tool-handlers/creative-media-imagegen-band.js"),
];
const src = FILES.map((f) => fs.readFileSync(f, "utf8")).join("\n");
// 2026-10-18 (AME Cycle 11): python-tools family (chart/pdf/spreadsheet/qrcode/3d)
// extracted to creative-python-tools.js — no image tokens there, so this
// contract still only needs the media file. The facade wiring guard below
// locks each extraction's delegation line separately.

describe("Image key-chain + model sanitizer (v1.5.86)", () => {
  it("Google image impl guards against foreign model names", () => {
    expect(src).toContain("_isValidGoogleImg");
    // guard must check imagen- prefix OR gemini-*-image pattern
    expect(src).toMatch(/x\.startsWith\("imagen-"\)/);
    expect(src).toMatch(/gemini-\[\\w\.\\-\]\*image/);
  });

  it("OpenAI image impl filters non-OpenAI model names", () => {
    expect(src).toContain("_openaiFamily");
  });

  it("default image model is gpt-image-2 (real OpenAI flagship, 2026-04-21)", () => {
    // Corrected post-mortem: gpt-image-2 is a REAL model (OpenAI 2026-04-21,
    // also hosted on fal as fal-ai/gpt-image-2). The 9/5 bug was NOT a phantom
    // model — it was the OpenAI-named default being passed to Google v1beta.
    // So the default must BE gpt-image-2, and it must be first in the
    // OpenAI fallback list.
    expect(src).toMatch(/\|\| "gpt-image-2"/);
    const anchor = src.indexOf('"gpt-image-1-mini"');
    const region = src.slice(Math.max(0, anchor - 500), anchor + 30);
    expect(region.indexOf('"gpt-image-2"')).toBeGreaterThan(-1);
    expect(region.indexOf('"gpt-image-2"')).toBeLessThan(region.indexOf('"gpt-image-1.5"'));
  });

  it("key chain reads security.enhancements (Capabilities-tab save path)", () => {
    expect(src).toMatch(/config\.security\?\.enhancements\?\.\[section\?\.toLowerCase\(\)\]/);
  });

  it("enhanced (user-configured) keys rank before generic saved keys", () => {
    const enh = src.indexOf("// 2. Enhanced capability keys");
    const generic = src.indexOf("// 3. ALL other saved API keys");
    expect(enh).toBeGreaterThan(-1);
    expect(generic).toBeGreaterThan(enh);
  });

  it("attempt loop honors per-entry modelOverride", () => {
    expect(src).toContain("entry.modelOverride || model");
  });

  it("facade wires the extracted media-methods module (AME Cycle 10)", () => {
    // The extraction is only correct while the facade actually applies the
    // extracted module onto ToolExecutor — lock the wiring itself.
    const facade = fs.readFileSync(FILES[2], "utf8");
    expect(facade).toContain('require("./creative-media-methods").applyCreativeMediaMethods(ToolExecutor)');
    // C113: the facade must also wire io-infra (extraction without wiring = silent no-op)
    const facade0 = fs.readFileSync(FILES[0], "utf8");
    expect(facade0).toContain('require("./creative-io-infra").applyCreativeIoInfra(ToolExecutor)');
  });

  it("facade wires the extracted python-tools module (AME Cycle 11)", () => {
    // chart/pdf/spreadsheet/qrcode/3d family extracted verbatim — extraction
    // without wiring is a silent no-op that every other test would still pass.
    const facade = fs.readFileSync(FILES[2], "utf8");
    expect(facade).toContain('require("./creative-python-tools").applyCreativePythonTools(ToolExecutor)');
  });

  it("facade wires the extracted imagegen-band module (AME C549)", () => {
    // _generateImage core extracted verbatim — extraction without wiring is a
    // silent no-op that every other test would still pass.
    const facade = fs.readFileSync(FILES[1], "utf8");
    expect(facade).toContain('require("./creative-media-imagegen-band").applyCreativeImageGenBand(ToolExecutor)');
  });
});
