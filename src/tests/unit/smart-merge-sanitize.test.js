const { readFileSync } = require("fs");
const path = require("path");

// ── Source-level guard: the strip helper must survive future edits ──
describe("Smart-Merge live-leak sanitize (2026-09-25)", () => {
  // C85 re-base: the sanitize strip helper + defence markers moved with the
  // receiveMessage family into relay-receivemessage-methods.js — read family.
  const relaySrc =
    // [A4 re-anchor be1c5e474] src/chatroom/relay.js 36810B/697L -> 37334B/703L (+524B/+6L): YAR lanes now read the attachment pre-processor's text via relay-lane-text.js (require + const->let + re-derive; 3 non-comment lines). Sanctioned contract change, stacked on PR #5079. This guard measured 0 failures on be1c5e474; no assertion changed.
    readFileSync(path.join(__dirname, "../../chatroom/relay.js"), "utf-8") +
    "\n" +
    readFileSync(path.join(__dirname, "../../chatroom/relay-receivemessage-methods.js"), "utf-8");

  test("strip helper exists and is applied to BOTH original and supplements", () => {
    expect(relaySrc).toContain("_stripInternalCtx");
    expect(relaySrc).toMatch(/_merged\.map\(\(m\) => _stripInternalCtx\(m\.text\)\)/);
    expect(relaySrc).toContain("_cleanOriginal");
  });

  test("defence markers present in relay source", () => {
    expect(relaySrc).toContain("INTERNAL-MEMORY-CONTEXT");
    expect(relaySrc).toContain("/INTERNAL-MEMORY-CONTEXT");
    expect(relaySrc).toContain("RELEVANT FACTS");
    expect(relaySrc).toContain("[\\s\\S]");
  });

  test("strip behaviour (mirrors relay regex) removes full block from fragment", () => {
    const strip = (s) => {
      if (typeof s !== "string" || !s) return s;
      let out = s;
      out = out.replace(/\[\[INTERNAL-MEMORY-CONTEXT\]\][\s\S]*?\[\[\/INTERNAL-MEMORY-CONTEXT\]\]\s*/g, "");
      out = out.replace(/\[\[INTERNAL-MEMORY-CONTEXT\]\][\s\S]*$/g, "");
      out = out.replace(/\[\[\/INTERNAL-MEMORY-CONTEXT\]\]/g, "");
      out = out.replace(/\u{1F4CC} RELEVANT FACTS:[\s\S]*$/u, "");
      return out.trim();
    };
    const contaminated = "please continue\n[[INTERNAL-MEMORY-CONTEXT]]\npin facts here\n[[/INTERNAL-MEMORY-CONTEXT]]";
    expect(strip(contaminated)).toBe("please continue");
    const orphan = "do the fix[[INTERNAL-MEMORY-CONTEXT]]\nleaked rest";
    expect(strip(orphan)).toBe("do the fix");
    expect(strip("clean text")).toBe("clean text");
    expect(strip(undefined)).toBe(undefined);
  });
});
