// W1110-A120 pin test — src/chatroom/relay-prompt-methods.js silent-catch sentinels
// Lane: fix/relay-prompt-methods-silent-catch-w1110
// Guards: (1) all three catch sites carry on-vocab intent comments (auditor de-list),
//         (2) no empty catch regresses into the file,
//         (3) module surface unchanged (applyPromptMethods mixin).
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const FILE = path.join(__dirname, "../../chatroom/relay-prompt-methods.js");
const src = fs.readFileSync(FILE, "utf8");
const lines = src.split("\n");

describe("W1110-A120 relay-prompt-methods silent-catch pins", () => {
  it("A120-0 file surface: ~163 lines, exports applyPromptMethods mixin", () => {
    expect(lines.length).toBeGreaterThan(155);
    expect(lines.length).toBeLessThan(175);
    expect(src).toContain("module.exports = { applyPromptMethods };");
    expect(src).toContain("_buildSystemPromptPipeline");
  });

  it("A120-1 L44 dispatchCta-free config-hint catch carries intentional non-fatal sentinel", () => {
    const window = lines.slice(36, 50).join("\n");
    expect(window).toContain("_activeModelHint");
    expect(window).toMatch(/catch \(_\) \{\s*\n\s*\/\* intentional, non-fatal: model hint/);
    expect(window).toContain("handled by _buildUnifiedSystemPrompt");
  });

  it("A120-2 L93 disk-config-refresh catch carries intentional fallback sentinel", () => {
    const window = lines.slice(85, 98).join("\n");
    expect(window).toContain("diskCfg");
    expect(window).toMatch(/catch \(e\) \{\s*\n\s*\/\* intentional fallback: use cached config/);
    expect(window).toContain("cached values are always present");
  });

  it("A120-3 L140 transparency-emit catch carries intentional sentinel + zero empty catches regression guard", () => {
    const window = lines.slice(132, 146).join("\n");
    expect(window).toContain("_emitTransparency");
    expect(window).toMatch(/catch \(_e\) \{\s*\n\s*\/\* intentional, non-fatal: transparency notification/);
    expect(window).toContain("never break prompt assembly");
    const empties = src.match(/\} catch\s*(\(_?\w*\))?\s*\{\s*\}/g) || [];
    expect(empties, `empty catches found: ${empties.join(" | ")}`).toHaveLength(0);
  });

  it("A120-4 module loads under Node and applyPromptMethods is a function", async () => {
    const mod = await import(FILE);
    expect(typeof mod.applyPromptMethods).toBe("function");
  });
});
