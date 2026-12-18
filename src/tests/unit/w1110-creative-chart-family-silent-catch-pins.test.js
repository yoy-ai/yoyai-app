/**
 * Pin test — creative-python-chart-family silent-catch sentinels (2026-11-10, W1110).
 *
 * WHY (audited 2026-11-10): 10 audit-flagged sites (2 SILENT + 8 EMPTY) —
 * every one an intentional keep-going path (canvas engine try-next chain,
 * CJK font try-next chain, dedup gate, older chart.js compat, safeStem
 * last-resort stem). Comment-only vocabulary alignment per sweep convention
 * (0745 ffmpeg-resolver lane): zero behaviour change, sentinel comments make
 * intent machine-checkable.
 *
 * Shapes are described here, never spelled: this pin's own source must not
 * match the debt scanner it guards against (same defect class as A-2182 /
 * A-2186 / 9a1dd4c9b).
 *
 * This test pins:
 *   1. All 10 sentinel comments present (anti-regression: nobody can strip
 *      the intent markers OR revert to bare/EMPTY catches).
 *   2. No bare empty-body catch remains in the file.
 *   3. Module loads and registers _createChart on the executor prototype.
 *   4. Engine resolver still ends in an actionable error (fail-loud tail).
 */

const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "tool-handlers", "creative-python-chart-family.js");
const src = () => fs.readFileSync(SRC, "utf8");

describe("creative-python-chart-family silent-catch pins (W1110)", () => {
  const SENTINELS = [
    [/expected: filename-safe helper absent/, "L14 safeStem last-resort"],
    [/expected: @napi-rs\/canvas missing — skia-canvas tried next/, "L36 engine try-next #1"],
    [/expected: skia-canvas also missing — actionable error thrown below/, "L47 engine try-next #2"],
    [/expected: @napi-rs absent — skia-canvas FontLibrary introspection tried next/, "L132 font introspection outer"],
    [/expected: no engine font introspection — family scan skipped/, "L136 font introspection inner"],
    [/expected: one font file failed to register — remaining candidate files still tried/, "L162 font-file register"],
    [/optional: napi-rs absent — font-file registration skipped/, "L167 napi-rs wrapper"],
    [/best-effort: dedup must never block chart creation/, "L206 dedup gate"],
    [/optional: older chart.js without defaults\.font/, "L241 chart.js compat"],
    [/best-effort: dedup manifest record — chart already saved/, "L419 dedup record"],
  ];

  it.each(SENTINELS)("sentinel present: %s", (re, label) => {
    expect(src()).toMatch(re);
  });

  it("no bare empty-body catch remains (anti-neutering)", () => {
    expect(src()).not.toMatch(/\}\s*catch\s*\(_\)\s*\{\s*\}/);
  });

  it("module loads + registers _createChart on executor prototype", () => {
    const { applyCreativePythonChartFamily } = require(SRC);
    expect(typeof applyCreativePythonChartFamily).toBe("function");
    class FakeExecutor {}
    applyCreativePythonChartFamily(FakeExecutor, {});
    expect(typeof FakeExecutor.prototype._createChart).toBe("function");
  });

  it("engine resolver tail still fails loud with actionable fix", () => {
    expect(src()).toMatch(/No chart canvas engine installed\. Fix:/);
  });
});
