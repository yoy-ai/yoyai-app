// W1110-A123 pin test — src/chatroom/relay-tool-exec-methods.js silent-catch sentinel
// Lane: fix/relay-tool-exec-methods-silent-catch-w1110
// Guards: (1) the JSON.parse args catch carries an on-vocab intent comment (auditor de-list),
//         (2) downstream surfacing stays wired (fnArgsBad -> logger.warn + tool_arguments_truncated),
//         (3) no empty catch regresses into the file,
//         (4) module surface unchanged (applyToolExecMethods export).
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const FILE = path.join(__dirname, "../../chatroom/relay-tool-exec-methods.js");
const src = fs.readFileSync(FILE, "utf8");
const lines = src.split("\n");

describe("W1110-A123 relay-tool-exec-methods silent-catch pins", () => {
  it("A123-0 file surface: ~116 lines, exports applyToolExecMethods", () => {
    expect(lines.length).toBeGreaterThan(112);
    expect(lines.length).toBeLessThan(125);
    expect(src).toContain("module.exports = { applyToolExecMethods };");
    expect(src).toContain("function applyToolExecMethods(");
  });

  it("A123-1 L33 args-parse catch: intentional non-fatal sentinel, fnArgsBad flag preserved", () => {
    const window = lines.slice(28, 40).join("\n");
    expect(window).toContain("JSON.parse(tc.function?.arguments");
    expect(window).toContain("} catch (e) {");
    expect(window).toMatch(/intentional, non-fatal: bad JSON args set fnArgsBad/);
    expect(window).toMatch(/tool_arguments_truncated/);
    expect(window).toContain("fnArgsBad = true;");
  });

  it("A123-2 downstream surfacing wired: logger.warn on truncation + retry error returned to LLM", () => {
    expect(src).toContain("[Tools] Truncated tool arguments for ");
    expect(src).toContain('"tool_arguments_truncated"');
    expect(src).toContain("Retry the same tool call with complete arguments.");
    expect(src).toContain("if (fnArgsBad)");
  });

  it("A123-3 regression guard: zero empty catches in file", () => {
    const empties = src.match(/\} catch\s*(\(_?\w*\))?\s*\{\s*\}/g) || [];
    expect(empties, `empty catches found: ${empties.join(" | ")}`).toHaveLength(0);
  });

  it("A123-4 module loads under Node and exposes applyToolExecMethods", async () => {
    const mod = await import(FILE);
    expect(typeof mod.applyToolExecMethods).toBe("function");
  });
});
