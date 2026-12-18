/**
 * W1110-A38 pin — referral-completion-bridge silent-catch sentinels (5 sites)
 *
 * Lane: fix/referral-completion-bridge-silent-catch-w1110
 * Census: audit-silent-catch.cjs findings for this file must stay 0.
 * All 5 catches are intentional swallows (fallback / best-effort / never-throw
 * contracts); the comments document intent in auditor-recognised vocabulary.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..", "..");
const target = path.join(repoRoot, "src", "account", "referral-completion-bridge.js");
const src = readFileSync(target, "utf8");

describe("W1110-A38 referral-completion-bridge sentinel pins", () => {
  it("B1 _resolveDir: Electron probe catch carries 'expected' sentinel", () => {
    expect(src).toMatch(/\/\* expected — not running under Electron \(tests, CLI\); platform fallback dirs below \*\//);
  });

  it("B2 _load: corrupt-ledger catch carries 'expected' sentinel", () => {
    expect(src).toMatch(/\/\* expected — first run \/ corrupt ledger -> fresh state, non-fatal, never a crash \*\//);
  });

  it("B3 _save: legacy tmp sweep catch (INSIDE catch block) carries 'cleanup' sentinel", () => {
    // comment must be inside the catch {} so the auditor's range filter sees it.
    // Declared amendment: the four hand-copied swallows became ONE _noteSwallowed
    // owner, so the sentinel now precedes the single routed call at this site.
    expect(src).toMatch(
      /catch \(e\) \{\s*\n\s*\/\* cleanup — best-effort legacy fixed-tmp sweep; absent = fine, safe to ignore \*\/\s*\n\s*_noteSwallowed\("_save:legacy-tmp-sweep", e\);/,
    );
  });

  it("B6 all four swallows route through ONE bounded _noteSwallowed owner", () => {
    const routed = src.match(/_noteSwallowed\("/g) || [];
    expect(routed, "every swallow site must call the single owner").toHaveLength(4);
    expect(src.match(/function _noteSwallowed\(site, err\)/g) || []).toHaveLength(1);
  });

  it("B4 _machineIdSafe: gate fallback catch carries 'expected' sentinel", () => {
    expect(src).toMatch(
      /\/\* expected — gate machine-id unavailable; fall through to cached\/null, safe to ignore \*\//,
    );
  });

  it("B5 getStatus: pricing-store probe catch carries 'optional' sentinel", () => {
    expect(src).toMatch(/\/\* optional pricing-store probe — non-fatal; contract is read-only never-throw/);
  });

  it("A1 real auditor census: 0 findings for referral-completion-bridge.js", () => {
    let out = "";
    try {
      out = execFileSync("node", [path.join(repoRoot, "scripts", "audit-silent-catch.cjs")], {
        encoding: "utf8",
        timeout: 120000,
      });
    } catch (e) {
      out = (e.stdout || "") + (e.stderr || "");
    }
    const hits = out.split("\n").filter((l) => l.includes("referral-completion-bridge"));
    expect(hits, `census regressions:\n${hits.join("\n")}`).toHaveLength(0);
  });
});
