"use strict";
/**
 * user-situation-registry — getProfile() USER LOCATION must read the field the
 * UI actually writes.
 *
 * THE BUG [2026-12-24]: Settings → Personality writes `personality.userCity`
 * (renderer/js/personality-settings.js L175) but getProfile() read
 * `personality.userSuburb` only — so USER LOCATION never showed the city and
 * the model always saw a bare country ("AU").
 *
 * These tests pin the fix:
 *   1. userCity is used when present
 *   2. legacy userSuburb still works (older configs)
 *   3. userState is included (city, state, country — same as instruction-sections)
 */

const path = require("path");
const REG = path.join(__dirname, "../../runtime/sdk/user-situation-registry.js");

describe("user-situation-registry — getProfile() USER LOCATION reads userCity", () => {
  it("uses the userCity field the UI writes", () => {
    const reg = require(REG);
    const out = reg.getProfile({ userCity: "Sydney", userCountry: "AU" }, {});
    expect(out).toContain("USER LOCATION: Sydney, AU");
  });

  it("keeps working for legacy configs that still have userSuburb", () => {
    const reg = require(REG);
    const out = reg.getProfile({ userSuburb: "Surry Hills", userCountry: "AU" }, {});
    expect(out).toContain("USER LOCATION: Surry Hills, AU");
  });

  it("includes userState between city and country", () => {
    const reg = require(REG);
    const out = reg.getProfile({ userCity: "Sydney", userState: "NSW", userCountry: "AU" }, {});
    expect(out).toContain("USER LOCATION: Sydney, NSW, AU");
  });

  it("prefers userCity over a stale userSuburb", () => {
    const reg = require(REG);
    const out = reg.getProfile({ userCity: "Melbourne", userSuburb: "OldSuburb", userCountry: "AU" }, {});
    expect(out).toContain("USER LOCATION: Melbourne, AU");
    expect(out).not.toContain("OldSuburb");
  });
});
