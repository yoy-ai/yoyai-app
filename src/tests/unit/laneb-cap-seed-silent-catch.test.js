/**
 * [LaneB b13 2026-11-09] Pin tests — context-cap-registry + rmb-seed-generator
 * silent-catch surfacing (Bible §5).
 *
 * Pins three fixes against regression:
 *   1. ccr _load: corrupt context-caps.json → counted + warn-once, caps start
 *      fresh (fail-open pinned: never throws).
 *   2. ccr _save: persistence failure → counted + warn-once, learnCap still
 *      returns the learned cap (fail-open pinned: memory-only, never throws).
 *   3. rmb seedFile: corrupt sidecar + overwrite:true → STILL protected
 *      (fail-open pinned: never overwrites a sidecar it cannot parse),
 *      but now counted + warn-once instead of masquerading silently.
 *
 * Hermetic: YOY_DATA_DIR → fresh tmpdir BEFORE require; zero mocks — real fs,
 * real module. Node-style runner (r203/r204/laneb convention), excluded from
 * vitest (registered in vitest.config.js exclude).
 */
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "laneb-b13-"));
process.on("exit", () => {
  try {
    fs.rmSync(TMP, { recursive: true, force: true });
  } catch (err) {
    console.error("[laneb-cap-seed-silent-catch] tmp cleanup failed: " + err.message);
  }
});

function freshRequire(envDir) {
  process.env.YOY_DATA_DIR = envDir;
  const ccrPath = require.resolve("../../runtime/sdk/context-cap-registry.js");
  delete require.cache[ccrPath];
  return require(ccrPath);
}

let passed = 0;
let failed = 0;
function t(name, fn) {
  try {
    fn();
    passed += 1;
    console.log("  ok - " + name);
  } catch (e) {
    failed += 1;
    console.error("  FAIL - " + name + ": " + e.message);
  }
}

console.log("# laneb-cap-seed-silent-catch pins");

// ── ccr T1: corrupt load ───────────────────────────────────────────────────
t("T1 corrupt context-caps.json → counted, fail-open (caps fresh, no throw)", () => {
  const dirA = path.join(TMP, "a");
  fs.mkdirSync(dirA, { recursive: true });
  fs.mkdirSync(path.join(dirA, "system"), { recursive: true });
  fs.writeFileSync(path.join(dirA, "system", "context-caps.json"), "{corrupt json!!", "utf8");
  const warns = [];
  const origWarn = console.warn;
  console.warn = (...a) => warns.push(a.join(" "));
  let ccr, cap;
  try {
    ccr = freshRequire(dirA);
    ccr.__laneBResetForTests();
    cap = ccr.learnCap("p", "m", 100000); // must not throw despite corrupt file
  } finally {
    console.warn = origWarn;
  }
  assert.strictEqual(
    ccr.__laneBCounters.corruptLoad,
    2,
    "corruptLoad counted per disk observation: _load() + the authoritative re-read inside learnCap's lock (W1110-A30). Was 1 before that lock existed.",
  );
  assert.strictEqual(
    warns.filter((w) => w.includes("context-caps.json unreadable")).length,
    1,
    "warn stays ONCE despite two reads",
  );
  assert.ok(
    warns.some((w) => w.includes("context-caps.json unreadable")),
    "warn message",
  );
  assert.strictEqual(typeof cap, "number", "learnCap still returns cap (fail-open)");
});

// ── ccr T2: save failure ───────────────────────────────────────────────────
t("T2 save failure → counted + warn-once, learnCap still returns cap (fail-open)", () => {
  const dirB = path.join(TMP, "b");
  fs.mkdirSync(dirB, { recursive: true });
  fs.writeFileSync(path.join(dirB, "system"), "i am a FILE blocking the dir", "utf8");
  const ccr = freshRequire(dirB);
  ccr.__laneBResetForTests();
  const warns = [];
  const origWarn = console.warn;
  console.warn = (...a) => warns.push(a.join(" "));
  let cap1, cap2;
  try {
    cap1 = ccr.learnCap("p2", "m2", 50000);
    cap2 = ccr.learnCap("p2", "m2", 40000); // second failure: counter++, warn stays once
  } finally {
    console.warn = origWarn;
  }
  assert.strictEqual(ccr.__laneBCounters.saveFailed, 2, "both saves counted");
  const saveWarns = warns.filter((w) => w.includes("write failed"));
  assert.strictEqual(saveWarns.length, 1, "warn exactly once");
  assert.strictEqual(cap1, 45000, "cap1 = 90% (fail-open, memory-only)");
  assert.strictEqual(cap2, 36000, "cap2 min-ratchets down (learn logic unchanged)");
  assert.strictEqual(ccr.getCap("p2", "m2"), 36000, "getCap reads memory store");
});

// ── ccr T5: reset persist failure (was the only SILENT persist path) ──────
t("T5 reset persist failure → counted + warned (was a silent hand-copied catch)", () => {
  const dirE = path.join(TMP, "e");
  fs.mkdirSync(dirE, { recursive: true });
  fs.writeFileSync(path.join(dirE, "system"), "i am a FILE blocking the dir", "utf8");
  const ccr = freshRequire(dirE);
  ccr.__laneBResetForTests();
  const warns = [];
  const origWarn = console.warn;
  console.warn = (...a) => warns.push(a.join(" "));
  try {
    ccr._reset(); // must not throw even though the dir is unwritable
  } finally {
    console.warn = origWarn;
  }
  assert.strictEqual(ccr.__laneBCounters.saveFailed, 1, "reset failure counted by the shared owner");
  assert.strictEqual(
    warns.filter((w) => w.includes("reset failed")).length,
    1,
    "warned exactly once, with the reset wording",
  );
  assert.strictEqual(ccr.getCap("p", "m"), null, "in-memory table still cleared (fail-open unchanged)");
});

// ── rmb T3/T4: corrupt sidecar protection ──────────────────────────────────
const { RmbSeedGenerator } = require("../../runtime/sdk/memory/rmb-seed-generator.js");
const rmbMod = require("../../runtime/sdk/memory/rmb-seed-generator.js");

t("T3 corrupt sidecar + overwrite → STILL protected (fail-open) + counted", () => {
  const dirC = path.join(TMP, "c");
  fs.mkdirSync(dirC, { recursive: true });
  const md = path.join(dirC, "lesson.md");
  fs.writeFileSync(md, "# lesson\ncontent body", "utf8");
  fs.writeFileSync(path.join(dirC, "lesson.rmb.json"), "{not json", "utf8");
  rmbMod.__laneBResetForTests();
  const warns = [];
  const origWarn = console.warn;
  console.warn = (...a) => warns.push(a.join(" "));
  let r;
  try {
    r = new RmbSeedGenerator(dirC).seedFile(md, { overwrite: true });
  } finally {
    console.warn = origWarn;
  }
  assert.strictEqual(r.status, "protected", "corrupt sidecar never overwritten");
  assert.ok(String(r.reason).includes("not authored by rmb-seed"), "reason unchanged");
  assert.strictEqual(rmbMod.__laneBCounters.sidecarParseFailed, 1, "counter");
  assert.ok(
    warns.some((w) => w.includes("corrupt sidecar")),
    "warn fired",
  );
  assert.strictEqual(
    fs.readFileSync(path.join(dirC, "lesson.rmb.json"), "utf8"),
    "{not json",
    "sidecar bytes untouched",
  );
});

t("T4 valid foreign sidecar + overwrite → protected, NO counter (real 'not ours' ≠ parse fail)", () => {
  const dirD = path.join(TMP, "d");
  fs.mkdirSync(dirD, { recursive: true });
  const md = path.join(dirD, "lesson.md");
  fs.writeFileSync(md, "# lesson\ncontent body", "utf8");
  fs.writeFileSync(path.join(dirD, "lesson.rmb.json"), JSON.stringify({ meta: { generator: "extractor" } }), "utf8");
  rmbMod.__laneBResetForTests();
  const r = new RmbSeedGenerator(dirD).seedFile(md, { overwrite: true });
  assert.strictEqual(r.status, "protected", "foreign sidecar protected (unchanged)");
  assert.strictEqual(
    rmbMod.__laneBCounters.sidecarParseFailed,
    0,
    "no false counter — zero visibility tax on healthy path",
  );
});

console.log(`# ${passed}/5 pins passed`);
if (failed > 0) throw new Error(`${failed} pin(s) failed`);
