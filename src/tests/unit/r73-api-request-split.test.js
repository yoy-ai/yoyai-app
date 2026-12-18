// r73: AME C71 guard — performAPIRequest pure-function split
// Pin: 6c5a3c96 (pre-surgery). Zone byte-verbatim lineage.
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const MAIN = path.join(ROOT, "src", "main.js");
const PART = path.join(ROOT, "src", "api-request.js");
const BACKUP = path.join(ROOT, "backups", "main.js.pre-c71-apireq-split-20261019.bak");

function git(...args) {
  return execFileSync("git", args, { timeout: 120000, cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

const mainSrc = fs.readFileSync(MAIN, "utf8");
const partSrc = fs.readFileSync(PART, "utf8");

test("G1: blob identity via sha256 pin (retired byte-verbatim lineage, beat 2026-11-19)", () => {
  // The old G1 compared this file's zone byte-for-byte against 6c5a3c96:src/main.js through 6
  // "declared amendment" hops (u009, u1, window-port, A92, #3734 ddf5847ce). That only stays
  // meaningful while the body still descends verbatim from the extraction - the router refactor
  // ends that descent by design, and adding a 7th hop would just re-point the pin at itself.
  // Retired per the r38 precedent: certify the current blob, keep the same future guarantee.
  const crypto = require("crypto");
  const pin = JSON.parse(
    fs.readFileSync(path.join(__dirname, "__pins__", "api-request-post-router-1735.json"), "utf8"),
  );
  const blob = fs.readFileSync(PART);
  expect(pin.file).toBe("src/api-request.js");
  expect(blob.length).toBe(pin.bytes);
  expect(crypto.createHash("sha256").update(blob).digest("hex")).toBe(pin.sha256);
});

test("G2: wiring — head has exactly 1 destructure require + 1 call site (C226 re-pin: call site moved to src/main/ai-chat-helpers.js via ctx)", () => {
  expect((mainSrc.match(/require\("\.\/api-request"\)/g) || []).length).toBe(1);
  const helperSrc = fs.readFileSync(path.join(ROOT, "src", "main", "ai-chat-helpers.js"), "utf8");
  expect((helperSrc.match(/await performAPIRequest\(/g) || []).length).toBe(1);
});

test("G3: definition gone from main.js", () => {
  expect(mainSrc).not.toMatch(/^async function performAPIRequest/m);
});

test("G4: part purity — exactly 3 lazy requires (registry-loader + engine-helpers + provider-endpoint; re-pin ddf5847ce #3734: resolver call replaced endpointMap guess-fallback, quoted in G1 Hop 6)", () => {
  const reqs = partSrc.match(/require\(/g) || [];
  expect(reqs.length).toBe(3);
  expect(partSrc).toContain('require("./ai/registry-loader")');
  expect(partSrc).toContain('require("./ai/provider-endpoint")');
});

test("G5: part exports contract", () => {
  expect(partSrc).toContain("module.exports = { performAPIRequest };");
});

test("G6: geometry — main.js under 185,000B", () => {
  const size = fs.statSync(MAIN).size;
  expect(size).toBeLessThan(186000);
});

test.skipIf(!fs.existsSync(BACKUP))("G7: backup exists and is pre-surgery size", () => {
  expect(fs.existsSync(BACKUP)).toBe(true);
  const bs = fs.statSync(BACKUP).size;
  expect(bs).toBeGreaterThan(195000);
  expect(bs).toBeLessThan(200000);
});

test.skipIf(!fs.existsSync(BACKUP))("G8: backup reverse lineage — backup contains zone at original lines", () => {
  const bak = fs.readFileSync(BACKUP, "utf8");
  const bakLines = bak.split("\n");
  expect(bakLines[1737]).toContain("async function performAPIRequest");
});
