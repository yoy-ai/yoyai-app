/**
 * [W1110-A61] relay-config-helpers — cascading fallback sentinels pinned
 *
 * Finding (census `node scripts/audit-silent-catch.cjs`, main @ 6632d94b4):
 *   EMPTY  src/chatroom/relay-config-helpers.js:16  in _resolveRelayConfig()
 *   EMPTY  src/chatroom/relay-config-helpers.js:21  in _resolveRelayConfig()
 *
 * Both are INTENTIONAL cascading fallbacks (in-memory -> disk -> fail-safe
 * lockedMode). Fix is comment-only sentinel vocabulary alignment per the
 * W1110 sweep convention (auditor L187 skips catches carrying a recognised
 * sentinel). These pins stop the sentinels being neutered by future
 * refactors, which would re-flag the file and bury real regressions in noise.
 *
 * Production file stays CommonJS; this pin test reads it as text (no module
 * load), so pure-ESM imports here match the house pattern (cf. a66).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";

const FILE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "chatroom", "relay-config-helpers.js");

describe("W1110-A61 relay-config-helpers silent-catch pins", () => {
  const src = () => readFileSync(FILE, "utf8");

  it("A61-1: all three catch blocks carry a recognised sentinel (anti-neutering)", () => {
    const text = src();
    const catches = text.match(/catch \(e\) \{[\s\S]*?\}/g) || [];
    // 3, not 2: the queue-row-4 probe owner (_resolvePrimaryProvider) added a
    // third best-effort cascade catch on main; its byte pin was bumped in the
    // same PR but this count was not, leaving the pin red OUTSIDE the canary
    // subset. Sentinel coverage is unchanged and still applies to all three.
    expect(catches.length).toBe(3);
    for (const c of catches) {
      expect(/best-effort/i.test(c)).toBe(true);
    }
  });

  it("A61-2: zero unannotated bare catches remain (auditor parity)", () => {
    const text = src();
    const bare = (text.match(/catch \([_e]\) \{\s*\}/g) || []).length;
    expect(bare).toBe(0);
  });

  it("A61-3: fail-safe default is still lockedMode=true (behavior floor)", () => {
    const text = src();
    expect(text).toContain("return { security: { lockedMode: true } };");
  });

  it("A61-4: both catches are bounded warn-once, not silent (2026-11-13 debt beat)", () => {
    // The two cascade catches moved from comment-only to real bounded logs.
    // They must call _warnOnce with distinct keys so a broken config source
    // logs exactly once per process — never silent, never spammy.
    const text = src();
    const calls = (text.match(/_warnOnce\("cfg-(memory|disk)",/g) || []).length;
    expect(calls).toBe(2);
    expect(text).toContain('makeWarnOnce("relay-config")'); // delegates to the shared owner
  });

  it("A61-5: warn-once is the SHARED owner, not a private copy (2026-11-14 debt beat)", () => {
    // This file hand-copied the (map + emsg + prefix) trio that
    // tools/warn-once-owner.js exists to own — the owner's own docstring names
    // this file as one of the copies. The copy is deleted; the tag is all that
    // stays local. This pin stops a future beat re-introducing a second map.
    const text = src();
    expect(text).toContain('require("../tools/warn-once-owner")');
    expect(text).toContain('makeWarnOnce("relay-config")');
    expect(text).not.toContain("_warned");
    expect(text).not.toContain("function _warnOnce");
  });

  it("A61-6: the shared owner really is warn-once + tagged (behaviour, by execution)", () => {
    // The shared owner had NO behaviour test of its own — the four other files
    // that mention it only *consume* it. This executes the mechanism this file
    // now depends on: same key warns once, distinct keys each warn, tag
    // prefixes the line so the source of the degradation stays identifiable.
    const req = createRequire(import.meta.url);
    const { makeWarnOnce, emsg } = req(
      join(dirname(fileURLToPath(import.meta.url)), "..", "..", "tools", "warn-once-owner.js"),
    );
    const lines = [];
    const orig = console.warn;
    console.warn = (...a) => lines.push(a.join(" "));
    try {
      const w = makeWarnOnce("relay-config");
      w("cfg-memory", "boom-1");
      w("cfg-memory", "boom-2"); // same key -> bounded away
      w("cfg-disk", "boom-3"); // distinct key -> still visible
    } finally {
      console.warn = orig;
    }
    expect(lines.length).toBe(2);
    expect(lines[0]).toContain("[relay-config] boom-1");
    expect(lines[1]).toContain("[relay-config] boom-3");
    expect(emsg(new Error("x"))).toBe("x");
    expect(emsg("plain")).toBe("plain");
  });
});
