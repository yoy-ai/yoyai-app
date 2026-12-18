#!/usr/bin/env node
"use strict";
// [BU-U5 fix1 2026-11-29] p960-f4 honest-stop suffix composition pin.
// Hugo VERDICT-BLOCK: branch e7e0b1595 dropped the one-liner that applies the
// stuck-hint to fullText — the suffix was computed then silently discarded.
// This pin asserts the composition in agent-run-inner.js:
//   buildStuckStopHint(...) → if (_stuckHinted !== null) fullText = _stuckHinted;
// The hint MUST land in fullText so the honest-stop marker is never discarded.
// [2026-12-16] the claim-judge pin was removed together with the Judge pro
// feature (reserved for a later pro release — see mr173andy/yoy-pro-bench).
// Style: vitest-globals (describe/it/expect injected by setup — no vitest import).
const fs = require("fs");
const path = require("path");

const SRC = fs.readFileSync(path.join(__dirname, "..", "..", "runtime", "sdk", "agent-run-inner.js"), "utf8");

// ── [BU-U5 fix1] composition pin: the apply-line exists, in order ──────────
describe("p960-f4 honest-stop suffix composition (agent-run-inner)", () => {
  it("APPLIES the stuck hint: `if (_stuckHinted !== null) fullText = _stuckHinted;` exists", () => {
    // RED on e7e0b1595 (line deleted); GREEN once restored.
    expect(SRC).toContain("if (_stuckHinted !== null) fullText = _stuckHinted;");
  });

  it("apply-line sits AFTER buildStuckStopHint (order pin)", () => {
    const hintBuild = SRC.indexOf("buildStuckStopHint({");
    const applyLine = SRC.indexOf("if (_stuckHinted !== null) fullText = _stuckHinted;");
    expect(hintBuild).toBeGreaterThan(-1);
    expect(applyLine).toBeGreaterThan(-1);
    // hint built → hint APPLIED
    expect(applyLine).toBeGreaterThan(hintBuild);
  });
});
