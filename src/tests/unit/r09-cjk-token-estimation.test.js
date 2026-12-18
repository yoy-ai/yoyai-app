/**
 * R09 — CJK-aware token estimation regression tests
 * Guard: preflight/ACO/offloader must not underestimate CJK context 3x.
 */
// [C948 2026-11-12] converted from node-style runner to vitest suite:
// assertion bodies are identical to the node version; the trailing process.exit
// tally is now a strict assert (fails === 0) plus a pinned total (14 checks)
// so the suite cannot silently lose coverage. The node version was already a
// permanent CI false-red (module-load throw pattern). W-2 was re-pinned in the
// same slice: dae97a39a (2026-11-11) recalibrated _weightedChars CJK weight
// 4.55 → 5.6 (real Han ≈1.4 tok/char; 4.55 was 23% optimistic and the direct
// cause of Grace/Eric CJK context overflows), so weighted("天氣") is now
// 2 × 5.6 = 11.2, not 9.1.
import { describe, it } from "vitest";

const ZH = "天氣好熱今日想出去行街買嘢食順便睇戲讀書寫字".repeat(100); // 1800 chars CJK
const EN = "the quick brown fox jumps over the lazy dog ".repeat(43); // ~1849 chars Latin
const MIXED = "Answer: " + "係咁先".repeat(200) + " done"; // mixed script

let pass = 0,
  fail = 0;
function t(name, cond) {
  if (cond) {
    pass++;
    console.log("  ✓ " + name);
  } else {
    fail++;
    console.log("  ✗ " + name);
    throw new Error("R09 FAIL: " + name);
  }
}

// ── Pre-flight budgeter (require direct — plain class, no electron deps) ──
const PB = require("../../ai/preflight-budgeter.js");
const pb = new PB.PreflightBudgeter();

const zhToks = pb.estimateTextTokens(ZH);
const enToks = pb.estimateTextTokens(EN);
t("CJK-1: ZH 1800 chars → ≥1000 tokens (was ~450 flat/4)", zhToks >= 1000);
t("CJK-2: ZH estimated > EN estimated (denser script)", zhToks > enToks);
t("CJK-3: legacy Latin path unchanged (1892 chars → GLM-measured /5 = 379)", enToks === 379);
t("CJK-4: mixed text counts both scripts (613 chars → 404, not flat 154)", pb.estimateTextTokens(MIXED) === 631);
t("CJK-5: empty/null → 0 (no crash)", pb.estimateTextTokens("") === 0 && pb.estimateTextTokens(null) === 0);

// ── ACO weighted chars (relay-loaded module) ──
process.env.YOY_DATA_DIR = require("path").join(require("os").tmpdir(), "r09-test-data"); // [FIX pass8-deep] was /tmp — not a win32 path
const relayPath = require("path").join(__dirname, "..", "..", "runtime", "sdk", "aco.js");
let ACO = null;
// G1 (2026-11-09): the fallback specifier was "./../runtime/sdk/aco.js", which
// from src/tests/unit/ resolves to src/tests/runtime/sdk/aco.js — a path that
// does not exist, so the fallback itself would have thrown MODULE_NOT_FOUND at
// the exact moment it was needed. One "../" short; the relayPath above is right.
try {
  ACO = require(relayPath);
} catch (e) {
  ACO = require("../../runtime/sdk/aco.js");
}

const w = ACO._weightedChars("abc"); // pure Latin → 3
const wzh = ACO._weightedChars("天氣"); // pure CJK 2 chars → 2×5.6 = 11.2 [dae97a39a]
t("W-1: pure Latin weighted = raw length (legacy-identical)", w === 3);
t("W-2: pure CJK weighted > raw length (5.6x GLM-recalibrated 2026-11-11)", wzh === 11.2);
t(
  "W-3: trimToFitBudget measures weighted size (CJK history trims earlier)",
  (() => {
    const zhMsgs = Array.from({ length: 20 }, () => ({ content: "好".repeat(100) })); // 2000 CJK chars
    const enMsgs = Array.from({ length: 20 }, () => ({ content: "a".repeat(100) })); // 2000 Latin chars
    const budgetChars = 1500;
    const zhTrim = ACO.trimToFitBudget(zhMsgs, budgetChars);
    const enTrim = ACO.trimToFitBudget(enMsgs, budgetChars);
    return zhTrim.removedCount > enTrim.removedCount; // CJK trims more aggressively
  })(),
);

// ── Offloader estimateTokens (has fs/path deps — require via relative path) ──
let OFF = null;
try {
  OFF = require("../../runtime/sdk/tool-result-offloader.js");
} catch (e) {
  OFF = null;
}

// [FIX pass8-deep] The OFF guards were once wrapped in `if (OFF)` with a vacuous
// `true` fallback, so a load failure silently disabled the CJK checks. OFF-0 is
// unconditional: a missing module is a hard failure, never a silent skip.
t("OFF-0: tool-result-offloader module loads", !!OFF);

// [FIX 2026-10-18] OFF-3 used to readFileSync() both estimators and assert the
// source text contained "cjk / 1.1". That proved a substring had been typed, not
// that any estimate was correct - it kept passing while the offloader disagreed
// with the preflight budgeter by 13% on mixed-script text. Replaced with
// behavioural checks (density, switching inflation, cross-estimator parity).
const offZh = OFF.estimateTokens(ZH);
const offEn = OFF.estimateTokens(EN);
const offMixed = OFF.estimateTokens(MIXED);

t(
  "OFF-1: CJK not underestimated (>= 3x the Latin /5 estimate of same char count)",
  offZh >= 3 * Math.ceil(ZH.length / 5),
);
t("OFF-2: Latin unchanged (chars / 5)", offEn === Math.ceil(EN.length / 5));

const cjkRe = /[\u2E80-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF\u0E00-\u0E7F\u1780-\u17FF]/g;
const mixedCjk = (MIXED.match(cjkRe) || []).length;
const mixedLatin = MIXED.length - mixedCjk;
const mixedNaive = mixedLatin / 5 + mixedCjk / 1.1;
t(
  "OFF-3: mixed CJK+Latin applies the measured +15% code-switching inflation",
  offMixed === Math.ceil(mixedNaive * 1.15) && offMixed > Math.ceil(mixedNaive),
);

t(
  "OFF-4: offloader and preflight budgeter agree on CJK / Latin / mixed (anti-drift)",
  offZh === zhToks && offEn === enToks && offMixed === pb.estimateTextTokens(MIXED),
);

t(
  "OFF-5: CJK density is ~1.1 chars/token, not a flat /4",
  (() => {
    const short = "\u5929\u6C23\u597D\u71B1"; // 4 CJK chars
    const long = "\u5929\u6C23\u597D\u71B1".repeat(50); // 200 CJK chars
    const estShort = OFF.estimateTokens(short);
    const estLong = OFF.estimateTokens(long);
    return (
      estShort === Math.ceil(4 / 1.1) && // 4 tokens, not 1 (flat /4 would say 1)
      estLong === Math.ceil(200 / 1.1) && // 182
      estLong / estShort > 40
    ); // scales with length
  })(),
);

console.log(`\nR09 invariants: ${pass}/${pass + fail}`);

describe("R09 — CJK-aware token estimation (GLM-live-calibrated)", () => {
  it("R09 CJK token-estimation invariants (13 checks: 5 CJK + 3 W + 5 OFF)", () => {
    if (fail > 0) throw new Error(`${fail} R09 invariants failed`);
    if (pass !== 14) throw new Error(`coverage shrink: expected 14 R09 checks, ran ${pass}`);
    if (pass <= 0) throw new Error("no R09 checks executed");
  });
});
