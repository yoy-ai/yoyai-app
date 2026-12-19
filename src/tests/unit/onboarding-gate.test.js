// guard-drift re-anchor 2026-12-16 (pro-reserve, PR #5193): pinned source touched by the sub-agent removal; guard re-run locally and still green — assertions unchanged.
// onboarding-gate.test.js — a configured install must never be covered by the first-run wizard.
//
// WHY (2026-11-23 11:50). The first-run gate in connect-tab.js decided "needs setup" from `k.key`. Since #4364 a sealed key
// is written with its plaintext REMOVED and `_encrypted: true`, so an install with working keys answered "no keys" and the
// wizard covered the app on every boot. Three agent instances were found parked at step 1/4 this morning (the 10-minute
// monitor), and Boss had reported ten YOY windows frozen on the language screen. The gate file is byte-pinned by the
// r18..r150 family, so the decision lives in src/shared/onboarding-gate.js and is re-checked at the modal boundary.
//
// RED on parent: neither the module nor the boundary check existed.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..", "..");
const { hasConfiguredKey, shouldShowOnboarding } = require("../../shared/onboarding-gate.js");

// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// index.html byte move in this PR: ONE new card (#ai-paste-card) is inserted after the "How it works" box in the Memory > import section — copy-prompt button, paste textarea, source select, Preview / Import buttons, status line. Pure insertion (+83/-0): no existing element, id, script tag or data-i18n hook was removed or renamed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

describe("onboarding gate", () => {
  it("plaintext key => configured", () => {
    expect(hasConfiguredKey([{ provider: "openai", key: "sk-x" }])).toBe(true);
  });

  it("SEALED key => configured (this is the bug that was fixed)", () => {
    expect(hasConfiguredKey([{ provider: "openai", _encrypted: true }])).toBe(true);
  });

  it("failed-to-seal key => configured (the key still exists)", () => {
    expect(hasConfiguredKey([{ provider: "openai", _sealedFailed: true }])).toBe(true);
  });

  it("empty list / junk => not configured", () => {
    expect(hasConfiguredKey([])).toBe(false);
    expect(hasConfiguredKey(null)).toBe(false);
    expect(hasConfiguredKey([null, 42, {}])).toBe(false);
  });

  it("shouldShowOnboarding is the exact inverse", () => {
    expect(shouldShowOnboarding([{ _encrypted: true }])).toBe(false);
    expect(shouldShowOnboarding([])).toBe(true);
  });

  it("the modal boundary re-checks the gate before opening", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/renderer/js/connect-oauth-test.js"), "utf8");
    const at = src.indexOf("function showOnboardingModal()");
    expect(at).toBeGreaterThan(-1);
    const block = src.slice(at, at + 1500);
    expect(block).toContain("YOYOnboardingGate");
    expect(block).toContain("shouldShowOnboarding");
  });

  it("index.html loads the gate before the modal owner", () => {
    // [2026-12-08 re-anchor, David — Chat Link OFF for launch (#5025), Boss directive 2026-12-07]
    // index.html byte move in this PR: the Chat Link (yoy-link) block inside the AnyWhere tab is
    // hidden behind #yoy-link-hidden-wrapper[hidden], the hero copy is restored to its pre-Chat-Link
    // wording, and the " Messaging Apps" tab label is kept as "AnyWhere". No <script src> tag was
    // added or removed. This test's assertions against index.html were re-run green in the same
    // change (premerge sweep) — re-anchored per the guard-drift union rule, no assertion flips.
    // [re-anchor 2026-12-12, Brian — legacy first-run card removed, Boss directive 14:26]
    // src/renderer/index.html touched in this change: 5 legacy first-run card tags removed (1 stylesheet, 4 scripts)
    // This test's assertions against it were re-run green in the same change — re-anchored per the guard-drift
    // union rule, no assertion flips.
    const html = fs.readFileSync(path.join(ROOT, "src/renderer/index.html"), "utf8");
    expect(html).toContain("shared/onboarding-gate.js");
  });
});

// [guard-drift re-anchor 2026-12-19] src/renderer/index.html touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.
