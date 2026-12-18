// E2E: verify copy-clean produces structure-only HTML with zero styles.
// Portability: reads the renderer source via a path relative to this file
// (previous version hard-coded an absolute /Users/... path and ran as a bare
// script, so vitest reported "No test suite found").
const fs = require("fs");
const path = require("path");
const assert = require("assert");

const SRC_PATH = path.join(__dirname, "../../renderer/js/copy-clean.js");
const src = fs.readFileSync(SRC_PATH, "utf8");

const fnClean = src.match(/function cleanNode[\s\S]*?\n  \}/)[0];
const fnBuild = src.match(/function buildCleanHtml[\s\S]*?\n  \}/)[0];
const fnEsc = src.match(/function escapeHtml[\s\S]*?\n  \}/)[0];

// Fake DOM mimicking a real AI bubble (marked.js output + bubble junk)
function N(tag, children, cls) {
  return {
    nodeType: 1,
    tagName: tag,
    classList: { contains: (c) => (cls || "").includes(c) },
    childNodes: children,
    appendChild(c) {
      this.childNodes.push(c);
    },
  };
}
function T(v) {
  return { nodeType: 3, nodeValue: v };
}

const bubble = N(
  "DIV",
  [
    N("H2", [T("Summary")]),
    N("P", [T("This is "), N("STRONG", [T("bold")]), T(" text with "), N("CODE", [T("code")]), T(".")]),
    N("UL", [N("LI", [T("item one")]), N("LI", [N("B", [T("item")]), T(" two")])]),
    N("TABLE", [N("TR", [N("TD", [T("a")]), N("TD", [T("b")])])]),
    N("DIV", [T("legacy div para")], "message-meta"),
    N("SPAN", [T("plain span")]),
    N("A", [T("link")]),
  ],
  "message-content",
);

const KEEP = new Set([
  "P",
  "BR",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "UL",
  "OL",
  "LI",
  "TABLE",
  "THEAD",
  "TBODY",
  "TR",
  "TD",
  "TH",
  "B",
  "STRONG",
  "I",
  "EM",
  "U",
  "CODE",
  "PRE",
  "BLOCKQUOTE",
  "A",
  "HR",
  "SPAN",
]);
const BLOCK = new Set([
  "DIV",
  "SECTION",
  "ARTICLE",
  "P",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "UL",
  "OL",
  "LI",
  "TABLE",
  "TR",
  "BLOCKQUOTE",
  "PRE",
  "HR",
  "HEADER",
  "FOOTER",
]);

function render() {
  const documentStub = { createElement: () => N("DIV", []) };
  const factory = new Function(
    "KEEP",
    "BLOCK",
    "document",
    fnClean + "\n" + fnBuild + "\n" + fnEsc + "\n return { cleanNode, buildCleanHtml };",
  );
  const { cleanNode, buildCleanHtml } = factory(KEEP, BLOCK, documentStub);
  const parts = [];
  cleanNode(bubble, parts);
  return buildCleanHtml({ getRangeAt: () => ({ cloneContents: () => bubble }) });
}

describe("copy-clean — structure-only HTML extraction", () => {
  const html = render();

  test("T1: output has no inline style attributes", () => {
    assert.ok(!/style=/.test(html), `unexpected style attr in: ${html}`);
  });
  test("T2: output has no class attributes", () => {
    assert.ok(!/class=/.test(html), `unexpected class attr in: ${html}`);
  });
  test("T3: keeps <h2> headings", () => {
    assert.ok(html.includes("<h2>"), "h2 dropped");
  });
  test("T4: keeps <strong>", () => {
    assert.ok(html.includes("<strong>"), "strong dropped");
  });
  test("T5: keeps <table>", () => {
    assert.ok(html.includes("<table>"), "table dropped");
  });
  test("T6: keeps <li>", () => {
    assert.ok(html.includes("<li>"), "li dropped");
  });
  test("T7: drops meta DIV text", () => {
    assert.ok(!html.includes("legacy div para"), "meta div content leaked");
  });
  test("T8: drops bare SPAN wrapper", () => {
    assert.ok(!html.includes("<span>"), "bare span kept");
  });
});
