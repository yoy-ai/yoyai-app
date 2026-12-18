/**
 * A5 chat:copy-code-is-byte-exact — Copy must copy THE MESSAGE the user
 * right-clicked, never a stale selection left elsewhere on the page.
 *
 * Live defect (measured on the running app, 2026-11-23 10:26, build 85bf6b3db):
 *   selection of 103 bytes left in message #3, right-click Copy on the target
 *   message (1111 bytes) -> clipboard received the 103-byte foreign selection.
 *
 * This pin exercises the real guard logic (_selectionInside) extracted from
 * context-menus.js, so a regression to the old `window.getSelection()` call
 * makes this test red.
 */
const fs = require("fs");
const path = require("path");

const SRC = path.resolve(__dirname, "../../renderer/js/context-menus.js");
const code = fs.readFileSync(SRC, "utf8");

/** Pull `function _selectionInside(bubble) { ... }` out of the source by brace matching. */
function extractFn(src, name) {
  const start = src.indexOf(`function ${name}(`);
  if (start === -1) return null;
  let i = src.indexOf("{", start);
  if (i === -1) return null;
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === "{") depth++;
    else if (src[j] === "}") {
      depth--;
      if (depth === 0) return src.slice(start, j + 1);
    }
  }
  return null;
}

function makeBubble() {
  const bubble = {
    contains(node) {
      return !!(node && node.__owner === bubble);
    },
  };
  return bubble;
}

function makeNode(owner) {
  return { nodeType: 1, __owner: owner };
}

function run(fnSource, selectionState) {
  const window = { getSelection: () => selectionState };
  // eslint-disable-next-line no-new-func
  const factory = new Function("window", `${fnSource}; return _selectionInside;`);
  return factory(window);
}

describe("A5 copy — selection must belong to the right-clicked bubble", () => {
  const fnSource = extractFn(code, "_selectionInside");

  test("the guard exists in the source", () => {
    expect(fnSource).toBeTruthy();
  });

  test("the Copy/Reply actions no longer read a global selection directly", () => {
    // Old buggy line, verbatim.
    const buggy = "const sel = window.getSelection()?.toString().trim();";
    expect(code.includes(buggy)).toBe(false);
    // Both actions must route through the scoped helper.
    const routed = code.match(/const sel = _selectionInside\(bubble\);/g) || [];
    expect(routed.length).toBeGreaterThanOrEqual(2);
  });

  test("stale selection in ANOTHER bubble yields empty (falls back to rawText)", () => {
    const bubble = makeBubble();
    const foreignOwner = makeBubble();
    const selection = {
      rangeCount: 1,
      toString: () => "some text from a different message",
      getRangeAt: () => ({ commonAncestorContainer: makeNode(foreignOwner) }),
    };
    const fn = run(fnSource, selection);
    expect(fn(bubble)).toBe("");
  });

  test("selection INSIDE the bubble yields the selected text (trimmed)", () => {
    const bubble = makeBubble();
    const selection = {
      rangeCount: 1,
      toString: () => "  `code` inside  ",
      getRangeAt: () => ({ commonAncestorContainer: makeNode(bubble) }),
    };
    const fn = run(fnSource, selection);
    expect(fn(bubble)).toBe("`code` inside");
  });

  test("no selection at all yields empty, and never throws", () => {
    const bubble = makeBubble();
    expect(run(fnSource, null)(bubble)).toBe("");
    expect(run(fnSource, { rangeCount: 0, toString: () => "", getRangeAt: () => null })(bubble)).toBe("");
    expect(run(fnSource, { rangeCount: 1, toString: () => "x", getRangeAt: () => ({}) })(bubble)).toBe("");
  });

  test("a text node inside the bubble is accepted (nodeType 3 path)", () => {
    const bubble = makeBubble();
    const textNode = { nodeType: 3, parentElement: bubble };
    textNode.parentElement = { __owner: bubble };
    bubble.contains = (n) => !!(n && (n.__owner === bubble || (n.parentElement && n.parentElement.__owner === bubble)));
    const selection = {
      rangeCount: 1,
      toString: () => "inline",
      getRangeAt: () => ({ commonAncestorContainer: textNode }),
    };
    expect(run(fnSource, selection)(bubble)).toBe("inline");
  });
});
