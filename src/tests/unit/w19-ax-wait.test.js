// [W19 2026-10-17] a11y_find timeoutMs polling — contract tests
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const path = require("path");
const fs = require("fs");

const SRC = path.resolve(__dirname, "../../tool-handlers/a11y-tools.js");
const src = fs.readFileSync(SRC, "utf8");

describe("W19 — a11y_find timeoutMs polling", () => {
  test("marker present", () => {
    expect(src).toMatch(/\[W19 2026-10-17 AX-WAIT\]/);
  });

  test("timeoutMs parsed with 10s cap (no unbounded waits)", () => {
    expect(src).toMatch(/Math\.min\(parseInt\(args\.timeoutMs, 10\) \|\| 0, 10000\)/);
  });

  test("poll interval 250ms (not busy-loop)", () => {
    expect(src).toMatch(/setTimeout\(r, 250\)/);
  });

  test("default 0 = legacy one-shot (backward compatible)", () => {
    expect(src).toMatch(/\|\| 0,/);
  });

  test("timeout surfaced in error message (waited Nms)", () => {
    expect(src).toMatch(/\(waited " \+ \(Date\.now\(\) - t0\) \+ "ms\)/);
  });
});
