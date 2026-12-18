/**
 * r150 — entitlement-gate referral-cluster split guard (u284 seam-1)
 *
 * Lane: feat/ame-u284-entitlement-gate-split
 * Lineage base: aaee906fef2fffbde52b11fd646e04e7a64bc3f1 (origin/main @ lane start; heritage only)
 *
 * Lifted byte-verbatim: src/account/entitlement-gate.js L313..L903 (591L)
 *   -> src/account/entitlement-gate-referral.js (mixin class, 23 methods)
 * Host target: <= 800 lines (achieved 533L).
 *
 * Gates:
 *   G1 geometry  — host <= 800L, no partition-shadowing name, part exists
 *   G2 sha pin   — zone sha256 stable (single owner: ZONE_SHA256; the
 *                  byte-length pin was removed 2026-11-14 — redundant with
 *                  sha256 and broke on every legitimate zone edit)
 *                  (2026-11-13 debt beat: replaced the byte-compare vs
 *                  `git show <lane base>` — a hash pin cannot age out)
 *   G3 wiring    — host requires the part once and mixes onto the prototype
 *   G4 leaf      — part never requires the host back (no cycle)
 *   G5 behaviour — prototype owns all 23 lifted methods, identical fn identity
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { mixinZone } = require("../helpers/split-zone.js");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const HOST_REL = "src/account/entitlement-gate.js";
const PART_REL = "src/account/entitlement-gate-referral.js";
const HOST = path.join(ROOT, HOST_REL);
const PART = path.join(ROOT, PART_REL);

const ZONE_SHA256 = "57f93b63e29f37fc6f56c7347c4f23fdc797f3fee1c68d155de44c418b63393b";
const MIXIN = "EntitlementGateReferralMethods";
const CLASS_OPEN = "class " + MIXIN + " {";

const LIFTED = [
  "_getReferral",
  "_getPricingStore",
  "getPricingStatus",
  "_bindReferralPayout",
  "noteDeepTaskCompleted",
  "_getActivationStamp",
  "_stampFirstDeepTaskOnce",
  "getReferralStats",
  "getReferralReviewQueue",
  "resolveReferralReview",
  "attributeReferral",
  "recordReferralCompletion",
  "settleReferralAward",
  "quoteReferralAward",
  "_notifyReferralAward",
  "_notifyWelcomeBonus",
  "_getNotifier",
  "listReferralNotifications",
  "markReferralNotificationsSeen",
  "_getMilestoneClaims",
  "_recordMilestoneClaim",
  "getReferralMilestoneClaims",
  "getReferralMilestoneRegrantPlan",
];

const read = (p) => fs.readFileSync(p, "utf8");
const countLines = (t) => t.split(/\r?\n/).length - 1;

// [debt] single owner for "the part must not require the host back" — G4 had
// hand-spelled the same invariant twice (double- and single-quoted require),
// so a third spelling would have walked straight past the gate.
const REQUIRE_HOST = /require\(\s*(["'])\.\/entitlement-gate\.js\1\s*\)/;

describe("r150 u284 seam-1 — entitlement-gate referral cluster split", () => {
  it("G1 geometry: host <= 800L and no longer defines the lifted methods", () => {
    const host = read(HOST);
    expect(countLines(host)).toBeLessThan(800);
    expect(countLines(host)).toBeGreaterThan(400);
    for (const m of LIFTED) {
      expect(host).not.toContain("  " + m + "(");
    }
    expect(host).toContain("[u284 seam-1]");
    expect(fs.existsSync(PART)).toBe(true);
  });

  // [debt 2026-11-13] ONE pin, no external dependency. The old G2 byte-compared
  // the zone against `git show <lane-base>:host` — an aging-out shape (history
  // rewrite / gc can prune the object; every legitimate zone prose reflow
  // forced a manual re-pin) that also froze the zone's 4 TODO markers in place.
  // A sha256 pin proves integrity without reaching into git history (r103/r106
  // precedent); ZONE_SHA256 above is the single owner of the pin value.
  it("G2 sha pin: zone sha256 stable", () => {
    const partZone = mixinZone(PART, CLASS_OPEN);
    const sha = crypto.createHash("sha256").update(partZone).digest("hex");
    expect(sha).toBe(ZONE_SHA256);
  });

  it("G3 wiring: host requires the part once and mixes onto the prototype", () => {
    const host = read(HOST);
    const requireHits = host.split('require("./entitlement-gate-referral.js")').length - 1;
    expect(requireHits).toBe(1);
    expect(host).toContain("Object.defineProperty(EntitlementGate.prototype, _k,");
    expect(host).toContain("module.exports = { EntitlementGate };");
    expect(host).toContain("class EntitlementGate {");
  });

  it("G4 leaf: part never requires the host back", () => {
    const part = read(PART);
    expect(part).not.toMatch(REQUIRE_HOST);
    expect(part).toContain("module.exports = { " + MIXIN + " };");
  });

  it("G5 behaviour: prototype owns all 23 lifted methods with shared identity", () => {
    const { EntitlementGate } = require(HOST);
    const Mixin = require(PART)[MIXIN];
    expect(typeof EntitlementGate).toBe("function");
    expect(LIFTED.length).toBe(23);
    for (const m of LIFTED) {
      expect(typeof EntitlementGate.prototype[m]).toBe("function");
      expect(EntitlementGate.prototype[m]).toBe(Mixin.prototype[m]);
    }
    const gate = new EntitlementGate({ mode: "observe" });
    expect(gate.isEnforced()).toBe(false);
    expect(typeof gate.getReferralStats).toBe("function");
    expect(typeof gate.getMeter).toBe("function");
  });
});
