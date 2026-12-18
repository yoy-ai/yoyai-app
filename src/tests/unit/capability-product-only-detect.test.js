/**
 * Manual-only capabilities: a purpose-built key counts, a chat key never does.
 *
 * The two failure modes this pins are opposites, and getting either wrong ships a lie:
 *   · a saved fal key ignored  -> Video Studio shows "Not configured" while the user owns exactly
 *     the right key (this was live before 2026-11-16)
 *   · a Google chat key honoured -> green badge for a capability that then fails, because Google
 *     sells video on a separate product line that a chat key does not reach
 *
 * SK_PRODUCT_ONLY encodes which providers sell the capability as their whole product; a key from
 * one of those is proof of entitlement, a key from a general chat provider is not.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const SKILLS = fs.readFileSync(path.resolve(__dirname, "../../renderer/js/capabilities-skills.js"), "utf8");
const DATA = fs.readFileSync(path.resolve(__dirname, "../../renderer/js/capabilities-skills-data.js"), "utf8");
const HEALTH = fs.readFileSync(path.resolve(__dirname, "../../renderer/js/capabilities-skills-health.js"), "utf8"); // seam-2 owner

function productOnly(cap) {
  // Scope to the SK_PRODUCT_ONLY block: SK_AUTO_PRIORITY uses the same `cap: [...]` shape and
  // appears first in the file, so an unscoped regex silently reads the wrong table.
  const block = /const SK_PRODUCT_ONLY = \{([\s\S]*?)\n\};/.exec(DATA);
  if (!block) return [];
  const m = new RegExp(`${cap}:\\s*\\[([^\\]]*)\\]`).exec(block[1]);
  return m
    ? m[1]
        .split(",")
        .map((x) => x.trim().replace(/^["']|["']$/g, ""))
        .filter(Boolean)
    : [];
}

describe("manual-only capabilities — purpose-built providers only", () => {
  it("routes manual-only caps through the product-only detector", () => {
    expect(SKILLS).toMatch(
      /if \(!SK_MANUAL_CAPS\.has\(cap\)\) return skDetectAuto\(cap\);\s*return skDetectProductOnly\(cap\);/,
    );
    expect(HEALTH).toMatch(/async function skDetectProductOnly\(cap\)/);
  });

  it("recognises a saved fal key as a video-generation key", () => {
    expect(productOnly("videogen")).toContain("fal");
  });

  it("never counts a general chat provider as a video provider", () => {
    for (const chat of ["google", "openai", "anthropic", "zai", "deepseek", "qwen", "mistral", "cohere"]) {
      expect(productOnly("videogen")).not.toContain(chat);
      expect(productOnly("videoedit")).not.toContain(chat);
      expect(productOnly("i2v")).not.toContain(chat);
    }
  });

  it("keeps music and image generation on purpose-built providers too", () => {
    expect(productOnly("musicgen")).toContain("suno");
    expect(productOnly("imagegen")).toContain("stability");
    for (const chat of ["google", "openai"]) {
      expect(productOnly("musicgen")).not.toContain(chat);
      expect(productOnly("imagegen")).not.toContain(chat);
    }
  });

  it("cannot return a provider that is outside the product-only list", () => {
    // the detector iterates SK_PRODUCT_ONLY only, so a chat key cannot enter by another route
    expect(HEALTH).toMatch(/const allowed = SK_PRODUCT_ONLY\[cap\] \|\| \[\];/);
    // the loop now health-orders the allowed list, but still iterates ONLY that list
    expect(HEALTH).toMatch(/for \(const pid of skOrderByHealth\(allowed, null, await skHealthRanks\(\)\)\)/);
    expect(HEALTH).not.toMatch(/skDetectProductOnly[\s\S]{0,400}SK_AUTO_PRIORITY/);
  });
});
