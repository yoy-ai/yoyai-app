"use strict";
/**
 * The contract that lets a model treat browser and desktop as one workspace: refs name their surface, observations share
 * one line format, and a ref resolves to the existing audited tool instead of a new execution path.
 */
const {
  parseRef,
  makeRef,
  formatLine,
  mergeObservations,
  resolveAction,
  MAX_REF_LINES,
} = require("../../tools/ui-surface.js");

describe("surface refs", () => {
  test("a ref names its surface", () => {
    expect(parseRef("b12")).toEqual({ surface: "browser", id: 12 });
    expect(parseRef("d7")).toEqual({ surface: "desktop", id: 7 });
    expect(parseRef("ref_3")).toBeNull();
    expect(parseRef("")).toBeNull();
    expect(parseRef(null)).toBeNull();
  });

  test("making a ref rejects nonsense", () => {
    expect(makeRef("browser", 3)).toBe("b3");
    expect(makeRef("desktop", 9)).toBe("d9");
    expect(() => makeRef("printer", 1)).toThrow(/unknown surface/);
    expect(() => makeRef("browser", 0)).toThrow(/bad element id/);
  });

  test("both surfaces render the same line format", () => {
    expect(formatLine("browser", 4, { role: "button", name: "Save  now" })).toBe('- button "Save now" [b4]');
    expect(formatLine("desktop", 4, { role: "button", name: "Save" })).toBe('- button "Save" [d4]');
  });

  test("names are clipped so one noisy element cannot eat the context", () => {
    const line = formatLine("browser", 1, { role: "link", name: "x".repeat(500) });
    expect(line.length).toBeLessThan(120);
  });
});

describe("merged observation", () => {
  test("browser and desktop elements share one list with one budget", () => {
    const out = mergeObservations([
      { surface: "browser", elements: [{ id: 1, role: "link", name: "Docs" }] },
      { surface: "desktop", elements: [{ id: 1, role: "window", name: "Finder" }] },
    ]);
    expect(out.shown).toBe(2);
    expect(out.text).toContain("[b1]");
    expect(out.text).toContain("[d1]");
    expect(out.truncated).toBe(false);
  });

  test("the budget counts what it hides", () => {
    const elements = Array.from({ length: MAX_REF_LINES + 10 }, (_, i) => ({
      id: i + 1,
      role: "button",
      name: `b${i}`,
    }));
    const out = mergeObservations([{ surface: "browser", elements }]);
    expect(out.shown).toBe(MAX_REF_LINES);
    expect(out.total).toBe(MAX_REF_LINES + 10);
    expect(out.truncated).toBe(true);
  });

  test("empty or malformed observations are ignored, not fatal", () => {
    expect(mergeObservations([null, {}, { surface: "browser" }]).shown).toBe(0);
  });
});

describe("action routing", () => {
  test("a browser ref routes to the ref click tool", () => {
    expect(resolveAction("b5", "click")).toMatchObject({ ok: true, surface: "browser", tool: "webClickRef" });
  });

  test("a desktop ref routes to the accessibility tool", () => {
    expect(resolveAction("d5", "click")).toMatchObject({ ok: true, surface: "desktop", tool: "a11y_click" });
  });

  test("an unknown ref or verb is refused with a reason", () => {
    expect(resolveAction("zz", "click").ok).toBe(false);
    expect(resolveAction("b1", "teleport").ok).toBe(false);
  });
});

describe("one action-result shape", () => {
  const { normalizeResult } = require("../../tools/ui-surface.js");

  test("success:true is the only positive signal", () => {
    expect(normalizeResult({ success: true }).ok).toBe(true);
    expect(normalizeResult({ ok: true }).ok).toBe(true);
  });

  test("each legacy failure shape becomes {ok:false,error}", () => {
    expect(normalizeResult({ success: false, error: "gone" })).toMatchObject({ ok: false, error: "gone" });
    expect(normalizeResult({ ok: false, message: "nope" })).toMatchObject({ ok: false, error: "nope" });
    expect(normalizeResult({ error: "boom" }).ok).toBe(false);
    expect(normalizeResult("❌ TOOL FAILED: a11y_click did not complete.").ok).toBe(false);
    expect(normalizeResult("")).toMatchObject({ ok: false });
    expect(normalizeResult(null)).toMatchObject({ ok: false });
  });

  test("plain values are treated as success, not parsed for meaning", () => {
    expect(normalizeResult("Clicked.").ok).toBe(true);
    expect(normalizeResult({ some: "payload" }).ok).toBe(true);
  });
});
