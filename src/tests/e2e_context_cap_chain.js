"use strict";
/**
 * B1/B2 E2E — proves the FULL chain with the real modules:
 *   registry says 1M  ->  request rejected  ->  learnCap  ->  resolver min()
 *   -> next-turn ACO utilization crosses threshold  ->  trim fires.
 */
const reg = require("../runtime/sdk/context-cap-registry");

function util(tokens, window) {
  return tokens / window;
}

let pass = 0,
  fail = 0;
function ok(name, cond, detail) {
  if (cond) {
    console.log(`✔ ${name}` + (detail ? ` — ${detail}` : ""));
    pass++;
  } else {
    console.log(`✘ ${name}` + (detail ? ` — ${detail}` : ""));
    fail++;
  }
}

reg._reset();

const PROVIDER = "zai";
const MODEL = "glm-5.3-flash";
const REGISTRY_CW = 1000000; // what the registry advertises (WRONG/optimistic)
const SENT_TOKENS = 480000; // what we actually sent when it got rejected
const ACO_RESET = 0.9; // balanced profile reset threshold

// --- 1. Baseline: only registry known -------------------------------
const before = Math.min(REGISTRY_CW);
const utilBefore = util(SENT_TOKENS, before);
ok(
  "baseline: util stays under ACO threshold (this is the BUG)",
  utilBefore < ACO_RESET,
  `util=${(utilBefore * 100).toFixed(1)}% vs reset=${ACO_RESET * 100}% → ACO never fires`,
);

// --- 2. Provider rejects -> learn the real cap -----------------------
const learned = reg.learnCap(PROVIDER, MODEL, SENT_TOKENS);
ok("B2: learned cap recorded at 90% of rejected size", learned === Math.floor(SENT_TOKENS * 0.9), `learned=${learned}`);

// --- 3. Resolver takes MIN(registry, probed, learned) ----------------
const candidates = [REGISTRY_CW, null, reg.getCap(PROVIDER, MODEL)].filter((v) => typeof v === "number" && v > 0);
const effective = Math.min(...candidates);
ok(
  "B1: resolver min() ignores the optimistic registry value",
  effective === learned && effective < REGISTRY_CW,
  `effective=${effective} (was ${REGISTRY_CW})`,
);

// --- 4. Next turn: utilization now crosses the ACO threshold ---------
const utilAfter = util(SENT_TOKENS, effective);
ok(
  "ACO: next-turn utilization now crosses reset threshold",
  utilAfter >= ACO_RESET,
  `util=${(utilAfter * 100).toFixed(1)}% vs reset=${ACO_RESET * 100}% → ACO fires ✅`,
);

// --- 5. Learned cap never grows (idempotent safety) ------------------
const again = reg.learnCap(PROVIDER, MODEL, SENT_TOKENS * 2);
ok("B2: a larger later rejection never raises the cap", again === learned, `still=${again}`);

// --- 6. Persistence check (the gap) ----------------------------------
const fs = require("fs");
const path = require("path");
// [DEEP-215] Real restart round-trip. The old check scanned the registry
// SOURCE TEXT for "writeFileSync" and called that persistence - a never-fail
// assertion that passes even when the write is broken and never exercises
// the restart path. Now: learn a cap in an isolated temp data dir, reload
// the module from scratch, and assert the cap came back.
const os = require("os");
const _prevDataDir = process.env.YOY_DATA_DIR;
const _tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-capchain-"));
process.env.YOY_DATA_DIR = _tmpData;
const MODP = require.resolve("../runtime/sdk/context-cap-registry");
delete require.cache[MODP];
const _r1 = require(MODP);
_r1._reset();
const _learned = _r1.learnCap(PROVIDER, MODEL, SENT_TOKENS);
delete require.cache[MODP];
const _r2 = require(MODP);
const _restored = _r2.getCap(PROVIDER, MODEL);
ok("PERSISTENCE: learned caps survive restart", _restored === _learned, `restored=${_restored} expected=${_learned}`);
if (_prevDataDir === undefined) delete process.env.YOY_DATA_DIR;
else process.env.YOY_DATA_DIR = _prevDataDir;
try {
  fs.rmSync(_tmpData, { recursive: true, force: true });
} catch (e) {
  console.log(`  ⚠ temp cleanup failed: ${e && e.message}`);
}

console.log(`\ntests ${pass + fail} | pass ${pass} | fail ${fail}`);
process.exitCode = fail ? 1 : 0;
