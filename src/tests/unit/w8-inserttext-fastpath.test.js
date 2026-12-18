import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (p) => readFileSync(resolve(process.cwd(), p), "utf8");
const src =
  read("src/tools/cdp-browser.js") +
  "\n" +
  read("src/tools/cdp-nav.js") +
  "\n" +
  read("src/tools/cdp-interact.js") +
  "\n" +
  read("src/tools/cdp-registry.js"); // [AME C79] + registry/interact

describe("W8 — insertText fast path (combobox typing)", () => {
  it("uses CDP Input.insertText as the primary path", () => {
    expect(src).toMatch(/_cdpInput\.insertText\(\{\s*text:/);
  });
  it("verifies the value landed before trusting insertText", () => {
    // [C870 re-anchor] anchor on the CALL, not the bare word: a LaneB §5
    // observability comment above the site made /insertText/ match a comment
    // 12.8KB earlier, so the 1400-char window never reached the verification.
    const m = src.match(/_cdpInput\.insertText\(\{\s*text:/);
    expect(m).not.toBeNull();
    // verification evaluate must exist between insertText and the fallback loop
    const seg = src.slice(m.index, m.index + 1400);
    expect(seg).toContain("accepted");
  });
  it("keeps per-char keydown/keyup loop as fallback for keydown-only widgets", () => {
    const m = src.match(/if \(!accepted\) \{[\s\S]{0,80}for \(const ch of String\(text\)\)/);
    expect(m).not.toBeNull();
  });
  it("fallback still emits keyDown + keyUp pairs", () => {
    const fallbackIdx = src.indexOf("if (!accepted) {");
    const seg = src.slice(fallbackIdx, fallbackIdx + 900);
    expect(seg).toMatch(/keyDown/);
    expect(seg).toMatch(/keyUp/);
  });
  it("single insertText replaces 200 CDP calls for 100-char field (marker present)", () => {
    expect(src).toContain("[W8-SPEED 2026-10-16]");
  });
});
