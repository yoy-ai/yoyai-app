import { describe, it, expect } from "vitest";

const { reflowLooseTables } = require("../../runtime/sdk/loose-table");

/**
 * [2026-11-22 launch] Real payloads captured from the launch journeys: QAFlash
 * (deepseek-flash) and May (markgor-abl) both answered a table request as one
 * line, so the user saw raw pipe rows instead of a table.
 */
describe("loose markdown tables are reflowed into block form", () => {
  it("reflows the exact QAFlash answer shape", () => {
    const input =
      "OK | Fruit | Colour | Price (AUD/kg) | |---|---|---| | Apple | 🔴 Red / green | **$6.99** | | Banana | Yellow | $3.49 |";
    const out = reflowLooseTables(input);
    expect(out.split("\n")[0]).toBe("OK");
    expect(out).toContain("\n| Fruit | Colour | Price (AUD/kg) |\n");
    expect(out).toContain("| --- | --- | --- |");
    expect(out).toContain("| Apple | 🔴 Red / green | **$6.99** |");
    expect(out).toContain("| Banana | Yellow | $3.49 |");
  });

  it("reflows the exact May answer shape (no leading pipes)", () => {
    const input =
      "好的，我會用三行表格來列出水果，顏色和價格，不用解釋。 | 水果 | 颜色 | 价格 | |------|------|------| | 苹果 | 红色 | $2.00 | | 香蕉 | 黄色 | $1.50 | | 葡萄 | 紫色 | $4.00 |";
    const out = reflowLooseTables(input);
    expect(out.startsWith("好的，我會用三行表格來列出水果，顏色和價格，不用解釋。\n\n| 水果 | 颜色 | 价格 |")).toBe(
      true,
    );
    expect(out.split("\n").filter((l) => l.startsWith("| 苹果") || l.startsWith("| 香蕉"))).toHaveLength(2);
  });

  it("leaves an already-well-formed table alone", () => {
    const input = "Intro\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n";
    expect(reflowLooseTables(input)).toBe(input);
  });

  it("leaves prose that merely contains pipes alone", () => {
    const input = "Run `a | b | c` in your shell, that pipes three commands and is not a table at all.";
    expect(reflowLooseTables(input)).toBe(input);
  });

  it("leaves a ragged row count alone rather than guessing", () => {
    const input = "x | a | b | --- | --- | 1 | 2 | 3 | 4 | 5";
    expect(reflowLooseTables(input)).toBe(input);
  });

  it("survives non-string input", () => {
    expect(reflowLooseTables(undefined)).toBe(undefined);
    expect(reflowLooseTables(null)).toBe(null);
    expect(reflowLooseTables("")).toBe("");
  });
});
