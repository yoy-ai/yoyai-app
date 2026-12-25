/**
 * web_drag_drop — the trusted drag & drop primitive.
 *
 * Proven gap (2026-12-24 orchestration audit): the browser engine could already
 * drag (src/tools/drag-drop.js → Input.dispatchDragEvent + a JS-synthesis
 * fallback, and cdp-browser.dragDropTo exported at :417) but the facade had
 * ZERO production callers and there was no tool definition anywhere — so every
 * "drag this onto that" step (file drop zones, kanban, sliders, sortable
 * lists) had no primitive at all.
 *
 * These tests lock the contract:
 *   1. the engine still validates (bad runner / bad spec / non-finite coords)
 *   2. the tool is wired into EVERY registration table, not just defined
 *   3. the cascade exposes dragDrop() and routes it to the CDP dragDropTo
 *   4. the backend (Playwright) lane has its own web_drag_drop entry
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("web_drag_drop — engine validation (drag-drop.js)", () => {
  const dd = require(path.join(ROOT, "src/tools/drag-drop.js"));

  it("rejects a non-function sender instead of throwing", async () => {
    const r = await dd.dragDrop(null, { fromX: 1, fromY: 1, toX: 2, toY: 2 });
    expect(r.ok).toBe(false);
    expect(r.code).toBe("BAD_RUNNER");
  });

  it("rejects a missing spec", async () => {
    const r = await dd.dragDrop(() => {}, null);
    expect(r.ok).toBe(false);
    expect(r.code).toBe("BAD_ARGS");
  });

  it("rejects non-finite coordinates before touching CDP", async () => {
    const r = await dd.dragDrop(() => {}, { fromX: 1, fromY: 1, toX: NaN, toY: 2 });
    expect(r.ok).toBe(false);
    expect(r.code).toBe("BAD_COORDS");
  });
});

describe("web_drag_drop — wired into every lane (not just defined)", () => {
  it("has a tool definition and is registered in both tables", () => {
    const defs = read("src/runtime/sdk/tool-defs-browser.js");
    expect(defs).toMatch(/const webDragDrop = \{/);
    expect(defs).toMatch(/^\s*webDragDrop,$/m);
    expect(defs).toMatch(/execTool\("web_drag_drop", args\)/);

    const groups = read("src/runtime/sdk/tools/tool-groups.js");
    expect(groups).toMatch(/^\s*webDragDrop,$/m);
    expect(groups).toMatch(/web_drag_drop: webDragDrop,/);

    const tier = read("src/runtime/sdk/tools/tool-tables-tier.js");
    expect(tier).toMatch(/^\s*webDragDrop,$/m);
    expect(tier).toMatch(/web_drag_drop: webDragDrop,/);
  });

  it("the executor routes the tool name into the browser lane gate", () => {
    const src = read("src/tool-executor.js");
    expect(src).toMatch(/case "web_drag_drop":/);
  });

  it("the CDP lane dispatches web_drag_drop to cdp.dragDrop()", () => {
    const src = read("src/tool-handlers/web-tools.js");
    expect(src).toMatch(/case "web_drag_drop":/);
    expect(src).toMatch(/cdp\.dragDrop\(/);
  });

  it("falls under the browserControl permission family", () => {
    const src = read("src/tool-handlers/executor-prelude-family.js");
    expect(src).toMatch(/web_drag_drop: "browserControl"/);
  });

  it("the cascade exposes dragDrop() and routes it through the CDP tier", () => {
    const src = read("src/tools/browser-cascade.js");
    expect(src).toMatch(/async dragDrop\(spec\)/);
    expect(src).toMatch(/case "dragDrop":\s*\n\s*return await this\._cdp\.dragDropTo/);
    expect(src).toMatch(/case "dragDrop":\s*\{[\s\S]{0,1500}page\.mouse\.down/);
  });

  it("the backend (Playwright) lane has its own web_drag_drop entry", () => {
    const src = read("src/tools/web-browser-readonly.js");
    expect(src).toMatch(/async web_drag_drop\(\{ fromX, fromY, toX, toY, step, dwell \}\)/);
    expect(src).toMatch(/page\.mouse\.down\(\)/);
  });
});
