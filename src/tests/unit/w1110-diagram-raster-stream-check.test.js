/**
 * W1110 — Draw.io raster path: merged-stream sentinel check + failure visibility.
 *
 * Two real defects, both silent:
 *  1. The python probes are run with `2>&1`, so stderr is merged into stdout.
 *     Any interpreter warning (e.g. DeprecationWarning on newer Pythons) made
 *     `out === "OK"` false and the code threw away a PNG that had rendered
 *     perfectly — falling back to a slower, lower-fidelity path (and, for the
 *     cairosvg probe, potentially to the text-less-SVG gate).
 *  2. When both raster paths failed, nothing was logged at all: "converter
 *     missing", "converter crashed on this SVG" and "no Python at all" all
 *     collapsed into pyResult="ERROR" with zero output.
 *
 * The behavioural half below extracts the REAL helper out of the production file
 * (no copy), so the test fails if the semantics regress.
 */
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const SRC = "src/tool-handlers/creative-diagram-family.js";
const read = () => fs.readFileSync(path.join(REPO, SRC), "utf8");

/** Pull a top-level `function name(args) { ... }` body out of the source verbatim. */
function extractFn(src, name) {
  const start = src.indexOf("function " + name + "(");
  expect(start).toBeGreaterThan(-1);
  let i = src.indexOf("{", start);
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    const ch = src[j];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return src.slice(start, j + 1);
    }
  }
  throw new Error("unbalanced braces extracting " + name);
}

describe("W1110 diagram raster merged-stream sentinel", () => {
  test("_lastLineIsOk accepts a sentinel printed after stderr noise (the regression)", () => {
    const src = read();
    const fn = extractFn(src, "_lastLineIsOk");
    // eslint-disable-next-line no-new-func
    const _lastLineIsOk = new Function(fn + "; return _lastLineIsOk;")();

    // Exact pre-fix shape: clean stdout.
    expect(_lastLineIsOk("OK")).toBe(true);
    expect(_lastLineIsOk("  OK  \n")).toBe(true);
    // The actual bug: warning on stderr merged in front of the sentinel.
    expect(_lastLineIsOk('/tmp/yoy_svg2png_1.py:3: UserWarning: deprecation\n  warnings.warn("x")\nOK')).toBe(true);
    // Real failures must still be failures.
    expect(_lastLineIsOk("NO_CONVERTER")).toBe(false);
    expect(_lastLineIsOk("Traceback (most recent call last):\n  ...\nError")).toBe(false);
    expect(_lastLineIsOk("")).toBe(false);
    expect(_lastLineIsOk(null)).toBe(false);
    // A stray "OK" earlier in the stream must not mask a failing last line.
    expect(_lastLineIsOk("OK\nboom")).toBe(false);
  });

  test("both probe verdicts use the helper, not exact equality on merged output", () => {
    const src = read();
    expect(src).toContain("_lastLineIsOk(pillowResult)");
    expect(src).toContain("_lastLineIsOk(_pyTxt)");
    expect(src).not.toContain('pillowResult === "OK"');
    // The old swallow-all form is gone: the failure reason is captured.
    expect(src).not.toContain('} catch (_) {\n        pyResult = "ERROR";\n      }');
    expect(src).toContain("err.stdout || err.stderr || err.message");
  });

  test("raster exhaustion emits one bounded warn per site (was fully silent)", () => {
    const src = read();
    expect(src).toContain('_warnRenderOnce("drawio-raster"');
    // Truncated + whitespace-collapsed so a malformed SVG dump cannot flood logs.
    expect(src).toContain('replace(/\\s+/g, " ")');
    expect(src).toContain(".slice(0, 200)");
    // Guarded by a type check, NOT a new swallow-catch (that would grow the
    // silent-catch census this repo is actively shrinking).
    expect(src).toContain('typeof logger.warn !== "function"');
    expect(src).toContain("a missing logger must never");
  });
});
