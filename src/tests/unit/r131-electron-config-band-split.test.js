/**
 * AME Cycle 532 (2026-11-02): main.js electron-config boot band extraction contract.
 *
 * The L168-186 band @ 5bc8eb696 (19L, zone sha 11b11909dac74834 — with trailing NL,
 * sed-pipe/git-blob convention; pre-cut main.js 35,422B / 35,000c / 748L) was carved
 * VERBATIM out of src/main.js into src/main/electron-config-boot.js (factory DI,
 * C224/C424/C426/C530 idiom). Post-cut main.js 34,361B / 33,959c / 733L; band 2,272B.
 *
 * Band contents: disk-cache-dir switch (instance-named, Chromium cache-lock fix)
 * + disable-gpu-shader-disk-cache + gpu-mode hardware-acceleration decision
 * (safety net w/ persisted software fallback — see runtime/gpu-mode.js, r01).
 *
 * ZERO host-state class (C530): the band reads/writes NO main.js live lets.
 * Documented rewrites (2 — the ONLY non-verbatim edits):
 *   1. HQ_CONFIG -> config (x2: instanceLock || appName)   (ctx destructure)
 *   2. require("./runtime/gpu-mode") -> ../runtime         (C160 require rebase)
 *
 * Guards (C101/C108 seven-guard pattern):
 *  G1 — band shape: single factory export; the ONLY require sits INSIDE the factory
 *       body (inert at load — unlike r130's inert top-level impl require).
 *  G2 — pre-cut provenance: blob 5bc8eb696 zone pinned by sha; REVERSING the 2
 *       documented rewrites on the band body reproduces the zone sha exactly
 *       (round-trip byte-identity, C530 strongest form).
 *  G3 — needles clean: appendSwitch / _cacheInstanceName / _gpuMode /
 *       shouldDisableHardwareAcceleration left main.js, live only in the band.
 *  G4 — wiring: delegator exactly once, AFTER the HQ_CONFIG assignment (L94-class,
 *       TDZ-free config read) and BEFORE instance-boot (config consumers downstream).
 *  G5 — rewrite census (body-only, C527 lesson): the 2 rewrites exactly, and the
 *       original verbatim lines survive untouched.
 *  G6 — node --check both files.
 *  G7 — geometry ratchet: main.js <= 34,400B (also under r130 ceiling 35,425 so the
 *       inherited battery needs no re-pin; NOTE #1026-#1031 unmerged — re-base post-merge).
 */
import { describe, it, expect } from "vitest";
import { execSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const MAIN_P = path.join(ROOT, "src/main.js");
const BAND_P = path.join(ROOT, "src/main/electron-config-boot.js");
const sha = (s) => crypto.createHash("sha256").update(s, "utf8").digest("hex").slice(0, 16);

describe("r131 electron-config boot band split (AME C532)", () => {
  const mainSrc = fs.readFileSync(MAIN_P, "utf8");
  const bandSrc = fs.readFileSync(BAND_P, "utf8");
  // body-only (C527 lesson: header comments quote needle literals)
  const bandBody = bandSrc.slice(bandSrc.indexOf("function applyElectronConfig"));

  it("G1: factory export shape, inert at load (no top-level require/side effect)", () => {
    expect(bandSrc).toContain("module.exports = { applyElectronConfig };");
    expect(bandSrc).toContain("function applyElectronConfig({ app, path, config })");
    const head = bandSrc.slice(0, bandSrc.indexOf("function applyElectronConfig")).replace(/\/\*[\s\S]*?\*\//g, ""); // strip doc comment (C527: header quotes rewrite literals incl "require(")
    expect(head.includes("require(")).toBe(false); // the gpu-mode require lives INSIDE the factory
    expect(bandBody.split('require("../runtime/gpu-mode")').length).toBe(2); // exactly once
  });

  it("G2: pre-cut provenance — blob zone sha + round-trip byte-identity via reverse rewrites", () => {
    let pre;
    try {
      pre = execSync(`git -C "${ROOT}" show 5bc8eb696:src/main.js`, { encoding: "utf8", maxBuffer: 1 << 24 });
    } catch {
      pre = fs.readFileSync(path.join(ROOT, "backups/c532-main-pre.js"), "utf8");
    }
    const L = pre.split("\n");
    expect(sha(L.slice(167, 186).join("\n") + "\n")).toBe("11b11909dac74834"); // L168-186 w/ trailing NL
    // round-trip: reverse the 2 documented rewrites on the band body -> zone byte-identity
    const OPEN = "function applyElectronConfig({ app, path, config }) {";
    const body = bandSrc.slice(bandSrc.indexOf(OPEN) + OPEN.length + 1, bandSrc.lastIndexOf("\n}\n\nmodule.exports"));
    const rev = body
      .replace(/^\n/, "")
      .trimEnd()
      .split("config")
      .join("HQ_CONFIG")
      .replace('require("../runtime/gpu-mode")', 'require("./runtime/gpu-mode")');
    expect(sha(rev + "\n")).toBe("11b11909dac74834");
    // verbatim needles survive
    expect(bandBody).toContain('app.commandLine.appendSwitch("disk-cache-dir"');
    expect(bandBody).toContain('app.commandLine.appendSwitch("disable-gpu-shader-disk-cache");');
    expect(bandBody).toContain('shouldDisableHardwareAcceleration(app.getPath("userData"), process.env)');
  });

  it("G3: needles clean — band identifiers left main.js exactly into the band", () => {
    // [W329 re-base 2026-11-07] appendSwitch needle narrowed to band-owned switch
    // values: teammate W329 legally added screen-off-resilience switches
    // (disable-renderer-backgrounding etc.) directly in main.js pre-ready — those
    // are NOT band assets. Band-owned switches must never leak back to main.js.
    expect(mainSrc.includes('"disk-cache-dir"')).toBe(false);
    expect(mainSrc.includes('"disable-gpu-shader-disk-cache"')).toBe(false);
    expect(mainSrc.includes("_cacheInstanceName")).toBe(false);
    expect(mainSrc.includes("_gpuMode")).toBe(false);
    expect(mainSrc.includes("shouldDisableHardwareAcceleration")).toBe(false);
    expect(mainSrc.includes('require("./runtime/gpu-mode")')).toBe(false);
    expect(bandBody.split("_cacheInstanceName").length).toBe(3); // def + 2 uses
    // wiring heritage comment survives in main.js (the ═══ ELECTRON CONFIG banner itself
    // moved WITH the zone — it was zone L168 — so pin the wiring comment phrase instead)
    expect(mainSrc).toContain("Electron boot config band extracted verbatim");
  });

  it("G4: wiring — delegator exactly once, after HQ_CONFIG assignment, before instance-boot", () => {
    const wf = 'require("./main/electron-config-boot").applyElectronConfig';
    expect(mainSrc.split(wf).length).toBe(2);
    const cfg = mainSrc.indexOf("HQ_CONFIG = require(");
    const decl = mainSrc.indexOf(wf);
    const inst = mainSrc.indexOf('require("./main/instance-boot")');
    expect(cfg).toBeGreaterThan(-1);
    expect(decl).toBeGreaterThan(cfg); // config loaded before read (no TDZ / null race)
    expect(inst).toBeGreaterThan(decl); // downstream config consumers see switches set first
  });

  it("G5: documented-rewrite census (body-only) — 2 rewrites exactly, verbatim lines intact", () => {
    expect(bandBody.split("config?").length).toBe(3); // config?.instanceLock || config?.appName (2 rewritten) + none other
    expect(bandBody.split("HQ_CONFIG").length).toBe(1); // zero leftovers (header stripped)
    expect(bandBody).toContain('(config?.instanceLock || config?.appName || "default")');
    expect(bandBody).toContain("`YOY-cache-${_cacheInstanceName}`");
  });

  it("G6: node --check both files", () => {
    expect(() => execSync(`node --check "${MAIN_P}"`)).not.toThrow();
    expect(() => execSync(`node --check "${BAND_P}"`)).not.toThrow();
  });

  it("G7: geometry ratchet — main.js <= 35,300B (re-anchored 2026-11-11: W1110-A46 d7730977f grew main to 35,252B past old 34,400B pin; measured on merged main, still under r130 ceiling 35,425B)", () => {
    expect(fs.statSync(MAIN_P).size).toBeLessThanOrEqual(35_300);
    expect(fs.statSync(BAND_P).size).toBeGreaterThan(2_000);
    expect(fs.statSync(BAND_P).size).toBeLessThan(2_500);
  });
});
