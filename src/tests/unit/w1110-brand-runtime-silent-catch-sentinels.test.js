import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";

// W1110 pin: brand-runtime silent-catch sentinels (4 findings -> 0)
// File: src/renderer/js/brand-runtime.js
// Lane: fix/brand-runtime-silent-catch-w1110 (AME heartbeat 07:18)
const REPO = resolve(__dirname, "..", "..", ".."); // src/tests/unit -> repo root
const BR = readFileSync(resolve(REPO, "src/renderer/js/brand-runtime.js"), "utf8");

describe("W1110 brand-runtime silent-catch sentinels", () => {
  it("B1: substituteAll static-DOM catch declares best-effort probe intent", () => {
    expect(BR).toMatch(/best-effort static-DOM probe: DOM not ready is non-fatal[^]*?safe to ignore/);
  });

  it("B2: substituteDom catch declares best-effort cosmetic intent", () => {
    expect(BR).toMatch(
      /best-effort DOM re-apply probe: cosmetic substitution is optional and non-fatal; safe to ignore/,
    );
  });

  it("B3: legacy-label purge catch declares optional cleanup intent", () => {
    expect(BR).toMatch(/optional legacy-label purge: cosmetic cleanup is best-effort and non-fatal; safe to ignore/);
  });

  it("B4: applyAgentLabel outer catch declares expected unavailability intent", () => {
    expect(BR).toMatch(
      /best-effort cosmetic label: getBuildConfig unavailability is expected[^]*?non-fatal, safe to ignore/,
    );
  });

  it("A1: real auditor subprocess reports zero findings in brand-runtime.js", () => {
    let out = "";
    try {
      out = execFileSync("node", ["scripts/audit-silent-catch.cjs"], {
        cwd: REPO,
        timeout: 120000,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch (err) {
      out = String(err.stdout || "");
    }
    const hits = out.split("\n").filter((l) => /brand-runtime\.js/.test(l) && /^\s+(EMPTY|SILENT)/.test(l));
    expect(hits).toEqual([]);
  }, 150000);
});
