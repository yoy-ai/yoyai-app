/**
 * Row 252 — [A6/AUTOSWITCH-BANNER-WRONG-LABEL]
 *
 * Observed defect: after a failed provider switch the desktop badge rendered
 * "⚡ Switched to error" — the banner named the FAILURE as if it were the
 * provider it had switched TO (row 253 captured the same string leaking into
 * the answer bubble: "⚡ ⚡ Switched to error is thinking… 49.").
 *
 * ROOT CAUSE (row 252): the banner interpolated the raw `data.to` payload
 * straight into the label. When the emit side hands over a non-label value
 * (a stringified Error arriving as "error", "undefined", "[object Object]"),
 * that value becomes the target name. The failover LABEL must be a real
 * provider/model, and anything else must degrade to "unresolved" instead of
 * inventing a provider called "error".
 *
 * Second half of the same defect (row 253): `_getCurrentModelLabel()` reads
 * the API badge text to build "<label> is thinking…". It filtered "Error" /
 * "No API" / "Click" but NOT the failover banner, so the banner text was
 * copied into the streamed answer bubble.
 *
 * This test executes the REAL sanitizer extracted from the renderer source
 * (not a reimplementation) and pins both wired call sites.
 */

const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "../../renderer/js/index-inline-ipc-listeners.js");

const read = (p) => fs.readFileSync(p, "utf8");

function extractSanitizer() {
  const src = read(SRC);
  const m = src.match(/function _failoverTargetLabel\(data\) \{[\s\S]*?\n  \}\n/);
  if (!m) throw new Error("_failoverTargetLabel not found in renderer source");
  // eslint-disable-next-line no-eval
  return eval("(" + m[0].trim().replace(/,$/, "") + ")");
}

describe("row 252 — auto-switch banner label", () => {
  const label = extractSanitizer();

  test("L1: a real provider/model is used verbatim as the target label", () => {
    expect(label({ to: "deepseek" })).toBe("deepseek");
    expect(label({ to: "glm/glm-5.3" })).toBe("glm/glm-5.3");
    expect(label({ to: "  zai  " })).toBe("zai");
  });

  test("L2: a stringified error NEVER becomes the target label", () => {
    expect(label({ to: "error" })).toBe("");
    expect(label({ to: "Error" })).toBe("");
    expect(label({ to: "err" })).toBe("");
    expect(label({ to: "[object Object]" })).toBe("");
    expect(label({ to: "undefined" })).toBe("");
    expect(label({ to: "null" })).toBe("");
  });

  test("L3: missing/empty payload degrades to unresolved, not a fake label", () => {
    expect(label({})).toBe("");
    expect(label({ to: undefined })).toBe("");
    expect(label({ to: "" })).toBe("");
    expect(label(null)).toBe("");
  });

  test("L4: the terminal all-failed sentinel is preserved (honest 'all failed' banner)", () => {
    expect(label({ to: "all-failed" })).toBe("all-failed");
  });

  test("L5 (pin): banner templates render the sanitized label, never raw data.to", () => {
    const src = read(SRC);
    expect(src).toContain("const _toLabel = _failoverTargetLabel(data);");
    expect(src).not.toContain("Switched to ${_escapeHTML(data.to)}");
    expect(src).not.toContain("On fallback: ${_escapeHTML(data.to)}");
    expect(src).not.toContain("trying ${data.to} (fallback #");
  });

});
