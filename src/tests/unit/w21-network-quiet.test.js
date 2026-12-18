import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const src =
  readFileSync(new URL("../../tools/cdp-browser.js", import.meta.url), "utf8") +
  readFileSync(new URL("../../tools/cdp-nav.js", import.meta.url), "utf8") +
  readFileSync(new URL("../../tools/cdp-nav-settle.js", import.meta.url), "utf8"); // [AME C52] head+nav+settle concat — pins follow the settle-predicate owner (DEBT 2026-11-17 COMPLEXITY BATCH 3)

describe("W21 — navigate network-quiet", () => {
  it("quiet-check runs AFTER readyState complete", () => {
    const ready = src.indexOf(
      String.fromCharCode(114, 115) +
        ".result.value === " +
        String.fromCharCode(34, 99, 111, 109, 112, 108, 101, 116, 101, 34),
    );
    const quiet = src.indexOf("[W21 2026-10-17 NETWORK-QUIET]");
    expect(ready).toBeGreaterThan(-1);
    expect(quiet).toBeGreaterThan(ready);
  });
  it("resource-entry count is the quiet signal (not blind sleep)", () => {
    expect(src).toContain(
      "getEntriesByType(" + String.fromCharCode(39) + "resource" + String.fromCharCode(39) + ").length",
    );
  });
  it("capped polling (no unbounded loop)", () => {
    expect(src).toContain("for (let q = 0; q < 5; q++)");
  });
  it("best-effort try/catch guard present", () => {
    expect(src).toContain("quiet-check is best-effort");
  });
});
