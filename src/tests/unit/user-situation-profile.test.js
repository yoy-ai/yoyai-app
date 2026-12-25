"use strict";
/**
 * user-situation-registry — getProfile() owns the profile facts.
 *
 * Before [2026-12-22]: system-prompt-builder.js assembled USER LOCATION /
 * USER'S BUSINESSES / USER TIMEZONE / USER EMAIL inline from
 * config.personality + config.userProfile. The registry never saw location or
 * email at all, and timezone/businesses could disagree with identity-core
 * (owner.timezone).
 *
 * These tests pin the new contract:
 *   1. getProfile() is exported and returns the four lines from the inputs
 *   2. missing/absent inputs produce an empty string (never "undefined")
 *   3. getProfile() never throws on garbage input (fail-open)
 *   4. the builder no longer assembles USER LOCATION / USER EMAIL itself
 */

const fs = require("fs");
const path = require("path");

const REG = path.join(__dirname, "../../runtime/sdk/user-situation-registry.js");
const BUILDER = path.join(__dirname, "../../runtime/sdk/system-prompt-builder.js");

describe("user-situation-registry — getProfile() single owner", () => {
  it("formats all four profile lines from personality + userProfile", () => {
    const reg = require(REG);
    const out = reg.getProfile(
      { userSuburb: "Sydney", userCountry: "Australia" },
      { businesses: ["LiteCo"], timezone: "Australia/Sydney", email: "user@example.com" },
    );
    expect(out).toContain("USER LOCATION: Sydney, Australia");
    expect(out).toContain("USER'S BUSINESSES: LiteCo");
    expect(out).toContain("USER TIMEZONE: Australia/Sydney");
    expect(out).toContain("USER EMAIL: user@example.com");
  });

  it("returns an empty string when nothing is set (no 'undefined' leakage)", () => {
    const reg = require(REG);
    expect(reg.getProfile()).toBe("");
    expect(reg.getProfile({}, {})).toBe("");
    expect(reg.getProfile({ userSuburb: "Sydney" }, { businesses: [] })).toBe("USER LOCATION: Sydney");
  });

  it("never throws on garbage input (fail-open)", () => {
    const reg = require(REG);
    expect(() => reg.getProfile(null, null)).not.toThrow();
    expect(() => reg.getProfile("nope", 42)).not.toThrow();
  });

  it("system-prompt-builder delegates the profile block to the registry", () => {
    const src = fs.readFileSync(BUILDER, "utf8");
    expect(src).toContain('user-situation-registry").getProfile(p, u)');
    // The inline assembly must be gone — one owner only.
    expect(src).not.toContain("USER LOCATION: ${userLocation}");
    expect(src).not.toContain("USER EMAIL: ${u.email}");
  });
});
