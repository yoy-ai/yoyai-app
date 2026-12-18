// R13-P0: zai-coding flagship clamp — regression guard
// Log-proven 10/06 06:47 (main.log L31731): glm-5.3 -> coding endpoint -> fake 429 "1113".
// All 5 request paths must clamp flagship GLM models to the plan-covered flash family.
import { describe, test, expect } from "vitest";
import fs from "fs";

const SRC = {
  engine: "src/ai/engine.js",
  // [row 8.1 re-pin 2026-11-17] the _callProvider clamp site moved here on the
  // row-8.0 carve (COMPLEXITY BATCH 4); the clamp contract spans both files now.
  clamps: "src/ai/engine-provider-clamps.js",
  relay: "src/chatroom/relay-ai-methods.js",
  summarizer: "src/memory-dci-pure/summarizer.js",
};
const read = (p) => fs.readFileSync(p, "utf8");

describe("R13-P0 zai-coding clamp (fake-429 killer)", () => {
  test("engine surface clamps BOTH _callProvider and testAllKeys", () => {
    const src = read(SRC.engine);
    const clamps = read(SRC.clamps);
    // Contract unchanged: BOTH model-selection sites still clamp. The row-8.0
    // carve moved the _callProvider site into engine-provider-clamps.js, so the
    // pin reads the engine surface (2 files) instead of engine.js alone.
    expect(src).toContain("zai-coding clamp");
    expect(clamps).toContain("zai-coding clamp");
    const count = (t) => (t.match(/zai-coding clamp/g) || []).length;
    // still exactly 2 markers surface-wide — a silent 3rd clamp fails here
    expect(count(src) + count(clamps)).toBe(2);
    // and exactly one per site, so neither side quietly lost its clamp
    expect(count(src)).toBe(1);
    expect(count(clamps)).toBe(1);
    // clamp must force glm-5.3-flash
    // [W7 m-579173a6] biome format reflowed the clamp ternary to multi-line;
    // whitespace-tolerant pin per r43 precedent (23cf42ad) - contract unchanged.
    expect(clamps).toMatch(/"glm-5\.3-flash"\s*:\s*_rawModel/);
    // [W7 m-579173a6] whitespace-tolerant after biome reflow (23cf42ad precedent)
    expect(src).toMatch(/"glm-5\.3-flash"\s*:\s*model\b/);
  });

  test("relay-ai-methods.js clamps BOTH [RELAY] and [RELAY-TOOLS] paths", () => {
    const src = read(SRC.relay);
    // 2 logger.warn sites (comments also match the phrase — count logger lines)
    const sites = src.match(/logger\.warn\("\[RELAY(-TOOLS)?\] zai-coding clamp/g) || [];
    expect(sites.length).toBe(2);
    expect(src).toContain("[RELAY] zai-coding clamp:");
    expect(src).toContain("[RELAY-TOOLS] zai-coding clamp:");
  });

  test("DCI summarizer clamps on coding baseUrl", () => {
    const src = read(SRC.summarizer);
    expect(src).toContain("zai-coding clamp");
    // clamp keyed on coding endpoint detection — never fires on standard endpoint
    expect(src).toContain('includes("/coding/")');
  });

  test("clamp pattern is precise: glm- prefix, flash exempt", () => {
    // the regex trio must stay on BOTH sites: ^glm- prefix test, flash exemption
    const src = read(SRC.engine);
    const clamps = read(SRC.clamps);
    for (const body of [src, clamps]) {
      expect(body).toMatch(/\/\^glm-\//);
      expect(body).toMatch(/!\/flash\/\.test/);
    }
  });

  test("standard zai endpoint (non-coding) unaffected — provider gate present", () => {
    const src = read(SRC.relay);
    // provider gate must include both spellings
    expect(src).toContain('provider === "zai-coding" || provider === "zai_coding"');
  });
});
