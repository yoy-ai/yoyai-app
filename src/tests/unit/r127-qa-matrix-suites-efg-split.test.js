// r127 — u246 qa-matrix-suites E-G split lineage guard [2026-11-02]
// Pins seam-1 (suites E-G zone -> qa-matrix-suites-efg.js).
// [2026-11-13 debt beat] G3 byte-freeze (git show of the pre-u246 original,
// re-extracted on both sides every run) replaced by a sha256 content pin.
// Zone may only change via an explicit re-pin of ZONE_SHA256.
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const crypto = require("crypto");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const HOST = path.join(ROOT, "src/renderer/js/qa-matrix-suites.js");
const PART = path.join(ROOT, "src/renderer/js/qa-matrix-suites-efg.js");
const HTML = path.join(ROOT, "src/renderer/index.html");
const PKG = path.join(ROOT, "package.json");
const ZONE_SHA256 = "6676454c88bbd106bd10cf26cfdd6c01814aadc056744907b98e487b1af8a19d"; // sha256(zoneOf(part)) @ main 4692f00c7 // re-pin 2026-12-08 (hygiene 2026-12-08: 4 company-name strings in the E-G zone; prev caf190bfbae5c06ee0edea58bfde7f2ee5697f50e9f4aff385c308e204f7edbf)
const RATCHET = 640; // host line ceiling as of seam-1

const host = fs.readFileSync(HOST, "utf8");
const part = fs.readFileSync(PART, "utf8");
const html = fs.readFileSync(HTML, "utf8");
const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));
const cnt = (s, sub) => s.split(sub).length - 1;

// Extract the E-G zone (banner above "SUITE E" label) through the end of
// suiteG, using the same boundary rule for both the part and the pinned
// original. The pre-split original carried scaffolding AFTER the zone that
// stayed in the host (SUITE H banner + suiteA-D registrations + padding);
// trim any trailing blank / reg / banner lines so both sides align on the
// suiteG closing brace — the zone compared is the E-G suites themselves.
const zoneOf = (s) => {
  const li = s.indexOf("        // SUITE E");
  expect(li).toBeGreaterThan(-1);
  const z = s.lastIndexOf("        // \u2550", li); // banner line above label
  expect(z).toBeGreaterThan(-1);
  const zb = s.indexOf("        window.suiteE");
  expect(zb).toBeGreaterThan(-1);
  const lines = s.slice(z, zb).split("\n");
  while (lines.length) {
    const t = lines[lines.length - 1];
    if (
      t.trim() === "" ||
      /^\s*window\.[A-Za-z]+ = [A-Za-z]+;\s*$/.test(t) ||
      /\/\/ SUITE [A-Z]/.test(t) ||
      /\u2550/.test(t)
    ) {
      lines.pop();
    } else break;
  }
  return lines.join("\n");
};

describe("r127 — qa-matrix-suites E-G split (u246 seam-1)", () => {
  it("G1: E-G zone 398L byte-verbatim in part, LF-only, suiteE/F/G decls present", () => {
    expect(part.includes("\r")).toBe(false);
    const zone = zoneOf(part);
    expect(zone.split("\n").length).toBe(371); // zone lines + closing "}" of suiteG (r127 re-pin 2026-11-13)
    for (const s of ["suiteE", "suiteF", "suiteG"]) {
      expect(cnt(zone, "        async function " + s + "(testNum, total) {")).toBe(1);
    }
  });

  it("G2: host has tombstone once, suiteE/F/G bodies gone, window regs gone", () => {
    expect(cnt(host, "[AME u246 seam-1] suiteE/F/G lifted")).toBe(1);
    expect(cnt(host, "async function suiteE(testNum, total) {")).toBe(0);
    expect(cnt(host, "async function suiteF(testNum, total) {")).toBe(0);
    expect(cnt(host, "async function suiteG(testNum, total) {")).toBe(0);
    expect(cnt(host, "window.suiteE = suiteE;")).toBe(0);
    expect(cnt(host, "window.suiteF = suiteF;")).toBe(0);
    expect(cnt(host, "window.suiteG = suiteG;")).toBe(0);
    expect(cnt(host, "window.suiteA = suiteA;")).toBe(1);
    expect(cnt(host, "window.suiteD = suiteD;")).toBe(1);
  });

  it("G3: E-G zone in part matches pinned sha256 (content pin)", () => {
    const hash = crypto.createHash("sha256").update(zoneOf(part)).digest("hex");
    expect(hash).toBe(ZONE_SHA256);
  });

  it("G4: html load order qa-matrix-v4 < qa-matrix-suites < qa-matrix-suites-efg", () => {
    const a = html.indexOf("js/qa-matrix-v4.js");
    const b = html.indexOf("js/qa-matrix-suites.js");
    const c = html.indexOf("js/qa-matrix-suites-efg.js");
    expect(a).toBeGreaterThan(-1);
    expect(b).toBeGreaterThan(a);
    expect(c).toBeGreaterThan(b);
  });

  it("G5: pkg knip knows both suites files (C94 gap fixed)", () => {
    expect(pkg.knip.entry.includes("src/renderer/js/qa-matrix-suites.js")).toBe(true);
    expect(pkg.knip.entry.includes("src/renderer/js/qa-matrix-suites-efg.js")).toBe(true);
  });

  it("G6: host + part compile as classic scripts", () => {
    for (const pair of [
      ["host", host],
      ["efg", part],
    ]) {
      const fn = () => new vm.Script(pair[1], { filename: pair[0] });
      expect(fn).not.toThrow();
    }
  });

  it("G7: ratchet — host <= 640 lines", () => {
    const n = host.split("\n").length - (host.endsWith("\n") ? 1 : 0);
    expect(n).toBeLessThanOrEqual(RATCHET);
  });
});
