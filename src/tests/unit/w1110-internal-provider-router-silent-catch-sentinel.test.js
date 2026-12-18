// [W1110] Contract pin: internal-provider-router.js degraded paths must REPORT.
//
// History: this file was previously pinned as FOUR comment-only sentinel
// swallows (census 0547: L317 scanKeys normalizeApiModel, L424 heartbeat read,
// L503 keychain decrypt, L513 file-keyring outer). Those pins asserted the
// *swallow shape itself* — `catch (_) { /* optional */ }` — so they locked the
// debt in: every one of those catches destroyed its error, and a degraded router
// (missing resolver, unreadable heartbeat, no keyring) looked identical to a
// healthy one. The old test even had to say "zero behaviour change", which was
// true only because nothing was ever reported.
//
// Migrated to a contract pin (see queue beat 2026-11-14T10:46): all six degraded
// sinks now route through ONE owner, _routerTrail(site, e), which reports a
// 200-char bounded line. The pin now FORBIDS the swallow shape from returning,
// while still asserting the fallbacks themselves are never deleted — they were
// intentional degrade paths, not bugs.
//
// Sentinel vocabulary is preserved inside the site keys
// (intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore)
// so the auditor's vocab regex keeps finding the rationale it looks for.
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const req = createRequire(import.meta.url);
const srcPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../memory/internal-provider-router.js");
const SRC = readFileSync(srcPath, "utf-8");

// The six degraded sites, each keyed with its sentinel rationale.
const SITES = [
  "sdk/providers require — optional",
  "scanKeys normalizeApiModel — expected fallback, non-fatal",
  "heartbeat load — state file unreadable, in-memory only, non-fatal",
  "heartbeat save — best-effort persistence",
  "keychain decrypt — optional, safe to ignore",
  "file-keyring unavailable — optional, non-fatal",
];

describe("W1110 internal-provider-router silent-catch sentinels", () => {
  it("A1: no comment-only catch may exist in this module", () => {
    // A catch whose whole body is a comment is a destroyed error: the comment
    // documents the swallow instead of the code recording it.
    const bodies = SRC.match(/catch\s*(?:\([^)]*\))?\s*\{\s*\/\*[\s\S]*?\*\/\s*\}/g) || [];
    expect(bodies).toEqual([]);
  });

  it("A2: all six degraded sinks route through the single _routerTrail owner", () => {
    for (const s of SITES) {
      expect(SRC, `site not routed: ${s}`).toContain(`_routerTrail("${s}"`);
    }
    // Exactly one definition — the point of the change was one owner, not six.
    expect(SRC.match(/function _routerTrail\(/g) || []).toHaveLength(1);
  });

  it("A3: the owner actually reports and bounds its detail to 200 chars", () => {
    expect(SRC).toMatch(/function _routerTrail\(site, e\) \{[\s\S]{0,400}?logger\.debug\(/);
    expect(SRC).toMatch(/\.slice\(0, ?200\)/);
  });

  it("A4: every fallback is preserved — the sites degrade, they never throw", () => {
    // Behaviour must be untouched: these are optional capabilities, not bugs.
    expect(SRC).toContain("chosenModel = normalizeApiModel(providerId, chosenModel)");
    expect(SRC).toContain("_lastExtractionOk = ms");
    expect(SRC).toContain('fs.writeFileSync(f, String(_lastExtractionOk), "utf8")');
    expect(SRC).toContain("safeStorage.decryptString(");
    expect(SRC).toContain("fileKeyring.decryptString(");
    // No site may start rethrowing in place of the fallback.
    expect(SRC).not.toMatch(/_routerTrail\([^)]*\);\s*throw /);
  });

  it("A5: router still exports the full public surface (behaviour untouched)", () => {
    const m = req("../../memory/internal-provider-router.js");
    for (const fn of [
      "reportExtractionSuccess",
      "getExtractionHealth",
      "scanKeys",
      "getCheapestLLM",
      "getPreferredLLM",
      "initializeFromConfig",
      "detectProviderFromKey",
    ]) {
      expect(typeof m[fn], `export ${fn}`).toBe("function");
    }
    expect(m.LLM_PROVIDERS).toBeTypeOf("object");
    expect(Object.keys(m.LLM_PROVIDERS).length).toBeGreaterThan(0);
    // Heartbeat path must answer sanely before any success is reported.
    // Pristine (un-initialized) state must still answer with a reason object.
    const h = m.getExtractionHealth();
    expect(h).toBeTypeOf("object");
    expect(h.reason).toBeTruthy();
  });
});
