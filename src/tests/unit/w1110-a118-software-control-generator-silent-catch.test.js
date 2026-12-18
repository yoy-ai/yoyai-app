// W1110-A118 pin test — src/software-control/generator.js silent-catch sentinels
// Lane: fix/software-control-generator-silent-catch-w1110
// Guards: (1) both catch sites carry on-vocab intent comments (auditor de-list),
//         (2) no empty catch regresses into the file,
//         (3) module surface unchanged.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const FILE = path.join(__dirname, "../../software-control/generator.js");
const src = fs.readFileSync(FILE, "utf8");
const lines = src.split("\n");

describe("W1110-A118 software-control/generator.js silent-catch pins", () => {
  it("A118-0 file surface: ~257 lines, exports connectCustomApp only", () => {
    expect(lines.length).toBeGreaterThan(250);
    expect(lines.length).toBeLessThan(265);
    expect(src).toContain("module.exports = { connectCustomApp };");
  });

  it("A118-1 detectApp L37: Program Files scan catch carries best-effort sentinel", () => {
    const window = lines.slice(28, 45).join("\n");
    expect(window).toContain("readdirSync");
    expect(window).toMatch(/\} catch \{ \/\* best-effort/);
    expect(window).toContain("Program Files scan");
  });

  it("A118-2 connectCustomApp L243: deep-probe catch carries intentional sentinel", () => {
    const window = lines.slice(224, 246).join("\n");
    expect(window).toContain("deepProbe");
    expect(window).toMatch(/\} catch \{ \/\* intentional/);
    expect(window).toContain("fall through to shallow interface");
  });

  it("A118-3 regression guard: zero empty catch bodies in the whole file", () => {
    const empties = src.match(/\} catch\s*(\(_?\w*\))?\s*\{\s*\}/g) || [];
    expect(empties, `empty catches found: ${empties.join(" | ")}`).toHaveLength(0);
  });

  it("A118-4 module loads and exposes async connectCustomApp", async () => {
    const mod = await import(FILE);
    expect(typeof mod.connectCustomApp).toBe("function");
  });
});
