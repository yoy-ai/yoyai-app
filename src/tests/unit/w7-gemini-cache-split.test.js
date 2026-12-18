const { applyGeminiCacheSplit } = require("../../ai/provider-native/gemini.js");

// [W7 2026-11-04] Gemini implicit-cache split — behaviour lock.
// Mirrors the U4/W3 contract of the OpenAI-compat lane: static prefix stays
// byte-stable in systemInstruction; the per-turn dynamic tail rides inside
// the LAST user turn (zero role-alternation risk); no dynamic heading ->
// byte-identical wire.

const TAIL_HEADING = "## MEMORY RECALL\n\nper-turn memory content";
const STATIC_SYS = "You are YOY. Be helpful.\n\n## RULES\n\n1. never lie";

describe("applyGeminiCacheSplit", () => {
  it("no system texts -> untouched wire, no systemInstruction", () => {
    const contents = [{ role: "user", parts: [{ text: "hi" }] }];
    const out = applyGeminiCacheSplit([], contents);
    expect(out.systemInstruction).toBeUndefined();
    expect(out.contents).toBe(contents);
  });

  it("static-only system (no dynamic heading) -> byte-identical wire", () => {
    const contents = [{ role: "user", parts: [{ text: "hi" }] }];
    const out = applyGeminiCacheSplit([STATIC_SYS], contents);
    expect(out.systemInstruction.parts[0].text).toBe(STATIC_SYS);
    expect(out.contents).toBe(contents); // same reference — zero mutation
  });

  it("dynamic heading present -> prefix in systemInstruction, tail inside last user turn", () => {
    const contents = [
      { role: "user", parts: [{ text: "q1" }] },
      { role: "model", parts: [{ text: "a1" }] },
      { role: "user", parts: [{ text: "q2" }] },
    ];
    const out = applyGeminiCacheSplit([STATIC_SYS, TAIL_HEADING], contents);

    // prefix = everything before the FIRST dynamic heading, byte-stable
    expect(out.systemInstruction.parts[0].text).toBe(STATIC_SYS + "\n\n");
    expect(out.systemInstruction.parts[0].text).not.toContain("MEMORY RECALL");

    // tail rides inside the LAST user turn as a PREPENDED text part
    const last = out.contents[out.contents.length - 1];
    expect(last.role).toBe("user");
    expect(last.parts[0].text).toBe(TAIL_HEADING);
    expect(last.parts[1].text).toBe("q2"); // original query preserved after tail

    // history untouched, no synthetic role turns added
    expect(out.contents.length).toBe(3);
    expect(out.contents[1].role).toBe("model");
  });

  it("dynamic heading but last turn is NOT user -> tail becomes its own user turn", () => {
    const contents = [
      { role: "user", parts: [{ text: "q1" }] },
      { role: "model", parts: [{ text: "a1" }] },
    ];
    const out = applyGeminiCacheSplit([STATIC_SYS, TAIL_HEADING], contents);
    expect(out.contents.length).toBe(3);
    expect(out.contents[2].role).toBe("user");
    expect(out.contents[2].parts[0].text).toBe(TAIL_HEADING);
    expect(out.systemInstruction.parts[0].text).not.toContain("MEMORY RECALL");
  });

  it("earliest dynamic heading wins (multiple headings)", () => {
    const sys = "pre\n\n## SESSION STATS\nx\n\n## RULES\ny";
    const contents = [{ role: "user", parts: [{ text: "q" }] }];
    const out = applyGeminiCacheSplit([sys], contents);
    expect(out.systemInstruction.parts[0].text).toBe("pre\n\n");
    expect(out.contents[0].parts[0].text).toContain("SESSION STATS");
    expect(out.contents[0].parts[0].text).toContain("RULES");
  });

  it("never mutates the input contents array", () => {
    const contents = [{ role: "user", parts: [{ text: "q" }] }];
    const snapshot = JSON.stringify(contents);
    applyGeminiCacheSplit([STATIC_SYS, TAIL_HEADING], contents);
    expect(JSON.stringify(contents)).toBe(snapshot);
  });
});
