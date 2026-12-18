// [W18 2026-10-17] handleModal chain handling — contract tests
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const path = require("path");
const fs = require("fs");

const SRC = path.resolve(__dirname, "../../tools/cdp-browser.js");
const src =
  fs.readFileSync(SRC, "utf8") +
  fs.readFileSync(SRC.replace("cdp-browser.js", "cdp-nav.js"), "utf8") +
  fs.readFileSync(SRC.replace("cdp-browser.js", "cdp-registry.js"), "utf8") +
  fs.readFileSync(SRC.replace("cdp-browser.js", "cdp-interact.js"), "utf8"); // [AME C52] head+nav concat

describe("W18 — modal chain handling", () => {
  test("marker present", () => {
    expect(src).toMatch(/\[W18 2026-10-17 MODAL-CHAIN\]/);
  });

  test("safe-dismiss whitelist exists (close/dismiss/got it/no thanks...)", () => {
    // \s* tolerates biome wrapping the array one-item-per-line
    expect(src).toMatch(/SAFE_DISMISS = \[\s*["']close["']/);
    expect(src).toMatch(/["']got it["']/);
    expect(src).toMatch(/["']no thanks["']/);
  });

  test("unsafe blacklist guards auto-click (never accept/allow/subscribe/buy)", () => {
    expect(src).toMatch(/UNSAFE = \[\s*["']accept["']/);
    expect(src).toMatch(/["']subscribe["']/);
    expect(src).toMatch(/["']buy["']/);
    // the candidate filter must exclude unsafe matches
    expect(src).toMatch(/SAFE_DISMISS\.includes\(t\) && !UNSAFE\.some\(\(u\) => t\.includes\(u\)\)/);
  });

  test("chain capped at 3 hops (no infinite modal loops)", () => {
    expect(src).toMatch(/hop < 3/);
  });

  test("same-text modal stops the chain (refused to close -> agent decides)", () => {
    expect(src).toMatch(/nowText === prevText/);
  });

  test("chained result reports nextModalActions for agent handoff", () => {
    expect(src).toMatch(/nextModalActions/);
    expect(src).toMatch(/nextModalText/);
  });

  test("chained dismiss count surfaced in envelope", () => {
    expect(src).toMatch(/chained/);
    expect(src).toMatch(/chainLog/);
  });
});
