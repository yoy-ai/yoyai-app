// Regression: chat:copy-code-is-byte-exact (A5, doctrine — test the APP).
// Defect: copying a whole code block from a chat bubble lost the trailing
// newline — sel.toString() (Blink Range serialization) drops it at block
// boundaries, so pasted code was silently mutated (181 DOM bytes → 180
// clipboard bytes, verified live via CDP + pbpaste on 2026-11-23).
// Fix: byteExactPlainText() — for full-block <code> selections whose only
// delta vs sel.toString() is trailing newline(s), text/plain comes from
// DOM textContent (byte-exact). All other selections keep legacy behaviour.
const fs = require("fs");
const path = require("path");
const assert = require("assert");

const SRC_PATH = path.join(__dirname, "../../renderer/js/copy-clean.js");
const src = fs.readFileSync(SRC_PATH, "utf8");

// sanity: the fix must exist in the shipped source
assert.ok(src.includes("function byteExactPlainText"), "byteExactPlainText missing from copy-clean.js");
assert.ok(
  src.includes("var cleanText = byteExactPlainText(sel)"),
  "copy handler must use byteExactPlainText for text/plain",
);

const fnByte = src.match(/function byteExactPlainText[\s\S]*?\n  \}/)[0];
const factory = new Function(fnByte + "\n return byteExactPlainText;");
const byteExactPlainText = factory();

// fake CODE element + selection, mimicking live-DOM shapes measured by the probe
function codeEl(textContent) {
  return { nodeType: 1, tagName: "CODE", textContent };
}
function fakeSel(codeNode, toStringResult, rangeCount = 1) {
  return {
    rangeCount,
    getRangeAt: (i) => ({
      commonAncestorContainer: i === 0 ? codeNode : null,
    }),
    toString: () => toStringResult,
  };
}

const BLOCK = "function qa(a, b) {\n    return [1, 2].map(x => x * 2);\n}\n"; // trailing \n

describe("copy-clean — byte-exact code block copy", () => {
  test("T1: full code-block selection keeps the trailing newline (byte-exact)", () => {
    // live defect shape: sel.toString() drops exactly the trailing \n
    const sel = fakeSel(codeEl(BLOCK), BLOCK.slice(0, -1));
    const out = byteExactPlainText(sel);
    assert.strictEqual(out, BLOCK, "text/plain must be byte-identical to DOM bytes");
    assert.ok(out.endsWith("\n"), "trailing newline preserved");
  });

  test("T2: unicode bytes pass through untouched (no ASCII fold)", () => {
    const dom = 'return "tab→here"; // 中文 🚀\n';
    const sel = fakeSel(codeEl(dom), dom.slice(0, -1));
    assert.strictEqual(byteExactPlainText(sel), dom);
  });

  test("T3: partial selection keeps legacy behaviour (no trailing-newline repair)", () => {
    const sel = fakeSel(codeEl(BLOCK), "return [1, 2].map"); // mid-block slice
    assert.strictEqual(byteExactPlainText(sel), "return [1, 2].map");
  });

  test("T4: real content mismatch (not just trailing \\n) → legacy path", () => {
    const sel = fakeSel(codeEl(BLOCK), BLOCK.replace("qa", "qb"));
    assert.strictEqual(byteExactPlainText(sel), BLOCK.replace("qa", "qb"));
  });

  test("T5: multi-range / collapsed selections → legacy path", () => {
    const sel = fakeSel(codeEl(BLOCK), BLOCK.slice(0, -1), 2);
    assert.strictEqual(byteExactPlainText(sel), BLOCK.slice(0, -1));
  });

  test("T6: text-node ancestor (selection inside code, not on it) still byte-exact when full-block", () => {
    const textNode = { nodeType: 3, nodeValue: BLOCK, parentElement: codeEl(BLOCK) };
    const sel = {
      rangeCount: 1,
      getRangeAt: () => ({ commonAncestorContainer: textNode }),
      toString: () => BLOCK.slice(0, -1),
    };
    assert.strictEqual(byteExactPlainText(sel), BLOCK);
  });

  test("T7: throws inside helper never break copy — fallback returns sel.toString()", () => {
    const sel = {
      rangeCount: 1,
      getRangeAt: () => {
        throw new Error("boom");
      },
      toString: () => "legacy-bytes",
    };
    assert.strictEqual(byteExactPlainText(sel), "legacy-bytes");
  });
});
