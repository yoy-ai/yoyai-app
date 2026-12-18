"use strict";
/**
 * Pinned against the REAL a11y_snapshot output (measured 2026-11-18):
 *   {"success":true,"elements":6,"tree":"@e0 AXApplication \"loginwindow\"\n  @e1 AXApplication ..."}
 */
const g = require("../../tools/desktop-grounding.js");

// Verbatim shape from the live tool, including the locked-screen case it happened to capture.
const LOGINWINDOW = {
  success: true,
  elements: 6,
  tree:
    '@e0 AXApplication "loginwindow"\n  @e1 AXApplication "loginwindow"\n    @e2 AXApplication "loginwindow"\n' +
    '      @e3 AXApplication "loginwindow"\n        @e4 AXApplication "loginwindow"\n          @e5 AXApplication "loginwindow"\n',
  message: "Got 6 UI elements from frontmost app.",
};

const REAL_APP = {
  success: true,
  elements: 4,
  tree: '@e0 AXWindow "Invoice"\n  @e1 AXButton "Save"\n  @e2 AXTextField "Amount"\n  @e3 AXStaticText "Total: 10.00"\n',
};

beforeEach(() => g._reset());

describe("parseSnapshotTree", () => {
  test("parses refs, roles and labels from the real format", () => {
    const nodes = g.parseSnapshotTree(REAL_APP.tree);
    expect(nodes).toHaveLength(4);
    expect(nodes[1]).toMatchObject({ native: "@e1", role: "AXButton", name: "Save" });
  });

  test("a malformed line is skipped, not guessed", () => {
    const nodes = g.parseSnapshotTree('garbage line\n@e1 AXButton "Ok"');
    expect(nodes).toHaveLength(1);
    expect(nodes[0].native).toBe("@e1");
  });
});

describe("observeFromSnapshot", () => {
  test("returns only interactive elements as d-refs", () => {
    const out = g.observeFromSnapshot(REAL_APP);
    expect(out.ok).toBe(true);
    expect(out.count).toBe(2); // button + text field; window and static text filtered
    expect(out.elements[0]).toMatchObject({ id: 1, role: "Button", name: "Save", native: "@e1" });
  });

  test("a locked screen is reported as a locked screen, not an empty window", () => {
    const out = g.observeFromSnapshot(LOGINWINDOW);
    expect(out.ok).toBe(false);
    expect(out.error).toContain("loginwindow");
    expect(out.error).toContain("unlock");
  });

  test("a failed tool result carries its own error", () => {
    const out = g.observeFromSnapshot({ success: false, error: "Accessibility permission is not granted" });
    expect(out.ok).toBe(false);
    expect(out.error).toContain("permission");
  });

  test("a tree with no interactive elements says so", () => {
    const out = g.observeFromSnapshot({ success: true, tree: '@e0 AXWindow "Empty"\n  @e1 AXStaticText "hi"\n' });
    expect(out.ok).toBe(false);
    expect(out.error).toContain("no interactive elements");
  });

  test("the element cap holds", () => {
    const many = Array.from({ length: 200 }, (_, i) => `  @e${i} AXButton "b${i}"`).join("\n");
    const out = g.observeFromSnapshot({ success: true, tree: `@e900 AXWindow "x"\n${many}` }, { limit: 5 });
    expect(out.elements).toHaveLength(5);
  });

  test("the raw tree string is accepted directly", () => {
    expect(g.observeFromSnapshot(REAL_APP.tree).count).toBe(2);
  });
});

describe("ref lifecycle", () => {
  test("resolves a fresh ref to its native ref", () => {
    g.observeFromSnapshot(REAL_APP);
    expect(g.resolveRef(1)).toMatchObject({ ok: true, native: "@e1" });
  });

  test("a ref from a previous generation is refused", () => {
    g.observeFromSnapshot(REAL_APP);
    g.observeFromSnapshot(REAL_APP);
    expect(g.resolveRef(1).ok).toBe(false);
    expect(g.resolveRef(1).error).toContain("stale");
  });

  test("invalidate() after a click makes every ref stale", () => {
    g.observeFromSnapshot(REAL_APP);
    g.invalidate();
    expect(g.resolveRef(2).ok).toBe(false);
  });

  test("an unknown ref is refused", () => {
    expect(g.resolveRef(99).error).toContain("observe first");
  });
});
