const fs = require("fs");
const vm = require("vm");
const path = require("path");
// C96 (2026-10-20): _attachTokenBadge zone moved byte-verbatim from index-inline-1.js (was L1026-1109)
// to index-inline-families.js. Contract unchanged: function behavior, physical location evolves with the split.
const source = fs.readFileSync(path.join(__dirname, "../../renderer/js/index-inline-families.js"), "utf8");
const start = source.indexOf("  function _attachTokenBadge(");
// [re-anchor 2026-12-20] the Z3 end anchor (let _autoloopCard = null;) was deleted with the
// dead autoloop rich-card family. _escapeHTML (first function after _usageSpans) is the new boundary —
// the slice still contains _attachTokenBadge + _usageSpans, identical to the pre-removal zone.
const end = source.indexOf("  function _escapeHTML(str) {", start); // includes _usageSpans (same as the pre-removal slice)
if (start < 0 || end < 0)
  throw new Error("C96 lineage break: _attachTokenBadge zone not found in index-inline-families.js");
async function render(usage, fallback) {
  const nodes = [];
  const target = { querySelector: () => null, isConnected: true, appendChild: (n) => nodes.push(n) };
  const context = { document: { createElement: () => ({}) }, window: { YOY: { getLastUsage: async () => fallback } } };
  vm.createContext(context);
  vm.runInContext(source.slice(start, end), context);
  context._attachTokenBadge(target, usage, null, null, false, null);
  await new Promise((resolve) => setImmediate(resolve));
  return nodes.map((n) => n.innerHTML).join("");
}
describe("token badge reports usage without invented pricing", () => {
  for (const fallback of [false, true]) {
    test(`headline shows FRESH tokens when cache present (fallback=${fallback})`, async () => {
      // 45,000 input with 43,200 cached — the "scary big number" case.
      const usage = { input: 45000, output: 300, total: 45300, cached: 43200 };
      const html = await render(fallback ? null : usage, fallback ? usage : null);
      // Fresh headline: ↑1,800 (not ↑45,000)
      expect(html).toContain("↑1,800");
      expect(html).not.toContain("↑45,000");
      // Fresh total: 🪙2,100 (not 🪙45,300)
      expect(html).toContain("🪙2,100");
      expect(html).not.toContain("🪙45,300");
      // Cache share kept, honest tooltip carries the raw numbers
      expect(html).toContain("96% cached");
      expect(html).toContain("45,000");
      expect(html).toContain("43,200");
      // No invented pricing
      expect(html).not.toMatch(/Effective cost|fixed billing discount/);
    });
    test(`no cache → raw numbers unchanged (fallback=${fallback})`, async () => {
      const usage = { input: 1000, output: 100, total: 1100, cached: 0 };
      const html = await render(fallback ? null : usage, fallback ? usage : null);
      expect(html).toContain("↑1,000");
      expect(html).toContain("🪙1,100");
      expect(html).not.toContain("cached");
    });
    test(`cached > input (bad data) → falls back to raw, no negative (fallback=${fallback})`, async () => {
      const usage = { input: 500, output: 100, total: 600, cached: 900 };
      const html = await render(fallback ? null : usage, fallback ? usage : null);
      expect(html).toContain("↑500");
      expect(html).toContain("🪙600");
    });
    test(`unknown input has no invented percentage (fallback=${fallback})`, async () => {
      const usage = { output: 100, total: 1100, cached: 800 };
      const html = await render(fallback ? null : usage, fallback ? usage : null);
      expect(html).toContain("800 cached");
      expect(html).not.toContain("% cached");
    });
  }
});
