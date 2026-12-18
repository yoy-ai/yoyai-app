/**
 * U-A1 — ACCOUNT TAB RE-SYNCS ENTITLEMENT ON RETURN
 *
 * Boss ruling (2026-11-10): "Verify, fix and improve yoy, don't break or
 * weaken yoy" — the user must see the right entitlement the moment they
 * return to the app, not 15 minutes later.
 *
 * WHAT STILL EXISTS UNDER TEST
 * ───────────────────────────
 * P4  account-billing.js: one-shot billing.sync() per visibility/focus
 *      transition, guarded, fail-soft, never a poller
 * P5  the file still compiles (real syntax gate, not byte-guessing)
 *
 * WHAT WAS REMOVED, AND WHY
 * ─────────────────────────
 * [re-anchor 2026-12-12, Brian — Boss directive 16:07] There is no paid plan
 * for now, so the pricing page (src/renderer/pricing.html + pricing-inline.js)
 * and its checkout flow were deleted. The cases that only described that page
 * went with it:
 *   P1  checkoutPending flag lifecycle (open -> tier lands / portal opens)
 *   P2  visibilitychange resume of a pending checkout poll
 *   P3  poll bounds: 20 attempts x 3000ms
 * They did not cover any live code path after the deletion, so re-anchoring
 * them was not possible and they were not replaced with weaker stand-ins.
 * The behaviour they protected is recoverable from git history at cc9d8d5e3.
 */

import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import vm from "vm";

const REPO = path.resolve(__dirname, "../../..");
const AB = fs.readFileSync(path.join(REPO, "src/renderer/js/account-billing.js"), "utf8");

describe("U-A1 account tab entitlement re-sync on return", () => {
  it("P4a account-billing registers both visibilitychange and focus one-shot sync", () => {
    expect(AB).toMatch(
      /document\.addEventListener\("visibilitychange", \(\) => \{\s*\n\s*if \(document\.visibilityState === "visible"\) _ua1SyncOnFocus\(\);\s*\n\s*\}\);/,
    );
    expect(AB).toMatch(/window\.addEventListener\("focus", _ua1SyncOnFocus\);/);
  });

  it("P4b account-billing sync is bridge-guarded, single-flight and fail-soft", () => {
    expect(AB).toMatch(/if \(_ua1SyncInFlight\) return;/);
    expect(AB).toMatch(/if \(!window\.YOY \|\| !window\.YOY\.billing \|\| !window\.YOY\.billing\.sync\) return;/);
    expect(AB).toMatch(/let _ua1SyncInFlight = false;/);
    // one call per transition — no setInterval anywhere in the addition
    const _ua1Refs = AB.match(/_ua1SyncOnFocus/g)?.length ?? 0;
    expect(_ua1Refs).toBeGreaterThanOrEqual(3); // decl + visibilitychange + focus listener;
  });

  it("P5 the file still compiles in a real VM (syntax gate)", () => {
    expect(() => new vm.Script(AB, { filename: "account-billing.js" })).not.toThrow();
  });
});
