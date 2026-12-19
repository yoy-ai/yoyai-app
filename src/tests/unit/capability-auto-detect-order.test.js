/**
 * Capability auto-detect: main-chat provider first, and manual caps detect within their own list.
 *
 * [w1224 re-anchor 2026-12-19] capabilities-skills-data.js: SK_AUTO_PRIORITY.imageedit drops
 * google (no ai_edit implementation) — pins re-verified green same-change.
 *
 * Boss's stated model (2026-11-16): the system auto-scans every saved API key, tries the provider
 * the main chat already uses FIRST, and falls back to any saved key whose provider supports that
 * capability — including video and photo generation.
 *
 * Two behaviours were checked against the code:
 *   · the provider order was a fixed per-capability list, so a user chatting on provider X did not
 *     get X tried first even when X supports the capability  -> now hoisted
 *   · manual-only caps (videogen/videoedit/i2v) refused to auto-detect at all, so a saved fal key
 *     was ignored and Video Studio stayed "Not configured"   -> now detects within its own list
 *
 * The second change is the risky one and is pinned both ways: a saved video provider must be
 * found, and a chat-only provider must NOT be able to trigger a video badge.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const SRC = fs.readFileSync(path.resolve(__dirname, "../../renderer/js/capabilities-skills.js"), "utf8");
const DATA = fs.readFileSync(path.resolve(__dirname, "../../renderer/js/capabilities-skills-data.js"), "utf8");
const HEALTH = fs.readFileSync(path.resolve(__dirname, "../../renderer/js/capabilities-skills-health.js"), "utf8"); // seam-2 owner

function listFor(cap) {
  const m = new RegExp(`${cap}:\\s*\\[([^\\]]*)\\]`).exec(DATA);
  return m
    ? m[1]
        .split(",")
        .map((s) => s.trim().replace(/^["']|["']$/g, ""))
        .filter(Boolean)
    : [];
}

describe("capability auto-detect", () => {
  it("tries the main chat's provider first when that provider supports the capability", () => {
    // [2026-12-15] Extended to the FULL api-key preference order (apiKeys[0] = 1st preference):
    // every preference provider that supports the capability is tried before the declared table.
    expect(SRC).toMatch(
      /pref = \(cfg\.apiKeys \|\| \[\]\)\.filter\(\(k\) => k && k\.provider\)\.map\(\(k\) => k\.provider\)/,
    );
    expect(SRC).toMatch(/new Set\(prefIds\), \.\.\.skOrderByHealth\(priority, null, await skHealthRanks\(\)\)/);
    expect(HEALTH).toMatch(/return \[chatProvider, \.\.\.ordered\.filter\(\(p\) => p !== chatProvider\)\]/);
  });

  it("still falls through the rest of the capability's provider list", () => {
    expect(SRC).toMatch(/for \(const pid of order\)/);
  });

  it("KEEPS the manual-only rule: a chat key is never proof of video entitlement", () => {
    // I removed this guard once and p23-set08 caught it: SK_AUTO_PRIORITY.videogen lists google and
    // openai, which sell video on separate product lines that a chat key does not reach. The rule is
    // kept; what changed is that purpose-built providers (fal/runway/kling) can now satisfy it.
    expect(SRC).toMatch(/if \(!SK_MANUAL_CAPS\.has\(cap\)\) return skDetectAuto\(cap\);/);
    expect(SRC).toMatch(/return skDetectProductOnly\(cap\);/);
  });

  it("cannot light a video badge from a chat-only provider, because the list excludes them", () => {
    const videoProviders = listFor("videogen");
    expect(videoProviders.length).toBeGreaterThan(0);
    // chat providers used across the fleet must not appear in the video generation list
    for (const chatOnly of ["zai", "deepseek", "anthropic", "mistral", "cohere", "qwen"]) {
      expect(videoProviders).not.toContain(chatOnly);
    }
  });

  it("keeps video generation providers in the list that can actually generate video", () => {
    const videoProviders = listFor("videogen");
    expect(videoProviders).toContain("fal");
    expect(videoProviders.some((p) => ["google", "openai", "runway", "kling", "hailuo"].includes(p))).toBe(true);
  });
});
