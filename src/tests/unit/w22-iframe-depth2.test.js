import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../../tools/cdp-browser.js", import.meta.url), "utf8"); // [AME C52] nav split: source contracts follow the moved bytes
const navSrc = readFileSync(new URL("../../tools/cdp-nav.js", import.meta.url), "utf8");
const srcAll = src + "\n" + navSrc;

describe("W22 — depth-2 iframe piercing", () => {
  it("nested piercing block present (W22 marker)", () => {
    expect(srcAll).toContain("[W22 2026-10-17 DEPTH-2]");
  });
  it("depth-2 frame label distinguishes nesting", () => {
    expect(srcAll).toContain("iframe[" + String.fromCharCode(36) + "{i}]/iframe[" + String.fromCharCode(36) + "{j}]");
  });
  it("eval budget capped (no unbounded nested loops)", () => {
    expect(srcAll).toContain("let budget = 12;");
    expect(srcAll).toContain("budget > 0");
  });
  it("budget decrements per nested eval", () => {
    expect(srcAll).toContain("budget--;");
  });
  it("piercing stays best-effort (try/catch)", () => {
    // [Re-pin 2026-11-14 red-test fleet] AME split moved the piercing block to
    // cdp-nav.js and folded its catch into the warn-once single owner:
    // `catch (e) { _navTrail("iframePierce", e); }` — fail-open semantics
    // unchanged, warn bounded. Old inline phrase "piercing is best-effort" no
    // longer exists; the sentinel vocabulary is the site id "iframePierce".
    expect(srcAll).toContain('_navTrail("iframePierce", e);');
  });
});
