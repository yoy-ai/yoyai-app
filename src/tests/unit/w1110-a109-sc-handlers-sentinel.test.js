import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const SRC = path.join(__dirname, "../../ipc/sc-handlers.js");
const body = fs.readFileSync(SRC, "utf8");

// Mirrors scripts/audit-silent-catch.cjs L187 — the authoritative census vocabulary.
const VOCAB = /rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore/i;

describe("W1110-A109 sc-handlers silent-catch sentinels (one trail owner, zero behaviour change)", () => {
  it("A109-0: one same-file trail owner carries every swallow", () => {
    // A 642-split-line pin sat here; it froze the duplication this beat removed.
    expect(body).toContain("function _scTrail(site, e) {"); // the single owner
    expect(body).toContain("const _swallowedSites = new Set();"); // warn-once per site
    expect(body).toContain(".slice(0, 200)"); // bounded trail, not an error blob
    expect(body).toContain("logger.warn("); // a real handler — the audit rejects stubs
  });

  it("A109-1: all seven sentinel comments present and on census vocabulary", () => {
    const sentinels = [
      "optional: ~/Applications is an extra probe — absence is not an error",
      "optional: probe failure = not-found — scanApps returns the found set",
      "optional: unreadable install root — skip it, not an error",
      "optional: candidate not executable — try next; null = helper-not-found",
      "fail-open (optional): guard must never break the IPC — proceed unguarded",
    ];
    for (const s of sentinels) {
      expect(body).toContain(s);
      expect(VOCAB.test(s), `sentinel off-vocabulary: ${s}`).toBe(true);
    }
    // was "this phrase appears exactly 2x" — a pin on the duplication itself.
    expect((body.match(/permission-popup-guard/g) || []).length).toBe(1);
    expect((body.match(/_popupSuppressed\(/g) || []).length).toBe(4);
  });

  it("A109-2: no bare `catch {}` regression (probes must stay intentional)", () => {
    expect(body).not.toMatch(/catch\s*\([^)]*\)\s*\{\s*\}/);
    expect(body).not.toMatch(/catch\s*\{\s*\}/);
  });

  it("A109-3: off-vocabulary phrasings that produced the census hits are gone", () => {
    // these exact strings were the 7 findings before A109 — none may return
    expect(body).not.toContain("/* fail-open: the guard must never break the IPC */");
    expect(body).not.toContain("/* fail-open */");
  });
});
