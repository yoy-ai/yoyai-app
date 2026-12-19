/**
 * w1223-web-agent-extract.test.js — [cell-loop Phase 1, 2026-12-19]
 *
 * web_agent_extract: ONE tool call returns a whole structured list.
 * Mirrors browser-use's "a cell can loop / extract / branch" win without any
 * code eval: the tool is declarative (CSS selector + optional field map),
 * read-only, and bounded (limit, default 20, hard cap 100).
 *
 * E1  implementation exists on AGENT_TOOLS and is read-only (no click/type calls)
 * E2  wired: SDK def / tier table / tool group / executor / enabled-set / catalog / prelude
 * E3  no session → NO_AGENT_SESSION
 * E4  missing selector → ok:false with a helpful message
 * E5  real behaviour: 3 fake rows → total 3, limit 2 honoured, truncated true
 * E6  field map: sub-selector + '@attr' attribute read; text truncated to 300 chars
 */
"use strict";

const path = require("path");
const fs = require("fs");

const WT = path.resolve(__dirname, "../../..");
const src = (rel) => fs.readFileSync(path.join(WT, rel), "utf8");

const toolsMod = require("../../tools/web-browser-agent-tools.js");
const session = require("../../tools/web-browser-agent-session.js");
const AGENT_TOOLS = toolsMod.AGENT_TOOLS;
const S = session.S;

function fakeNode({ text = "", attrs = {}, children = {} } = {}) {
  return {
    textContent: text,
    getAttribute: (n) => (Object.prototype.hasOwnProperty.call(attrs, n) ? attrs[n] : null),
    querySelector: (sel) => (children[sel] === undefined ? null : children[sel]),
  };
}

function withFakeDocument(nodes, fn) {
  const prev = global.document;
  global.document = { querySelectorAll: () => nodes };
  try {
    return fn();
  } finally {
    if (prev === undefined) delete global.document;
    else global.document = prev;
  }
}

describe("w1223 — web_agent_extract: one call, whole list (browser-use cell-loop parity)", () => {
  afterEach(() => {
    S._agentPage = null;
  });

  test("E1 implementation exists and is read-only", () => {
    expect(typeof AGENT_TOOLS.web_agent_extract).toBe("function");
    const fnSrc = String(AGENT_TOOLS.web_agent_extract);
    expect(fnSrc).not.toMatch(/\.click\(|\.fill\(|\.type\(|\.goto\(/);
    expect(fnSrc).toMatch(/querySelectorAll/);
  });

  test("E2 wired across SDK def, tables, groups, executor, enabled-set, catalog, prelude", () => {
    // def lives in the governance pack — the browser pack is byte-pinned by r21 lineage.
    expect(src("src/runtime/sdk/tool-defs-governance.js")).toMatch(/webAgentExtract/);
    expect(src("src/runtime/sdk/tool-defs-browser.js")).not.toMatch(/webAgentExtract/);
    expect(src("src/runtime/sdk/tools/tool-tables-tier.js")).toMatch(/web_agent_extract: webAgentExtract/);
    expect(src("src/runtime/sdk/tools/tool-groups.js")).toMatch(/web_agent_extract: webAgentExtract/);
    expect(src("src/tool-executor.js")).toMatch(/case "web_agent_extract":/);
    expect(src("src/tool-handlers/tool-enabled-set.js")).toMatch(/"web_agent_extract"/);
    expect(src("src/tool-handlers/tool-definitions/catalog-system-web.js")).toMatch(/name: "web_agent_extract"/);
    expect(src("src/tool-handlers/executor-prelude-family.js")).toMatch(/web_agent_extract: "browserControl"/);
  });

  test("E3 no agent session → NO_AGENT_SESSION", async () => {
    S._agentPage = null;
    const r = await AGENT_TOOLS.web_agent_extract({ selector: "tr" });
    expect(r).toBe(session.NO_AGENT_SESSION);
  });

  test("E4 missing selector → ok:false with guidance", async () => {
    S._agentPage = { evaluate: async () => ({ total: 0, items: [] }) };
    const r = await AGENT_TOOLS.web_agent_extract({});
    expect(r.ok).toBe(false);
    expect(String(r.error)).toMatch(/selector is required/);
  });

  test("E5 3 rows, limit 2 → total 3, returned 2, truncated true", async () => {
    const rows = [
      fakeNode({ text: "Widget A  $12.00" }),
      fakeNode({ text: "Widget B  $15.50" }),
      fakeNode({ text: "Widget C  $9.99" }),
    ];
    S._agentPage = { evaluate: async (fn, arg) => withFakeDocument(rows, () => fn(arg)) };
    const r = await AGENT_TOOLS.web_agent_extract({ selector: "table tbody tr", limit: 2 });
    expect(r.ok).toBe(true);
    expect(r.total).toBe(3);
    expect(r.returned).toBe(2);
    expect(r.truncated).toBe(true);
    expect(r.items[0].text).toBe("Widget A $12.00");
  });

  test("E6 field map reads sub-selectors + '@attr', and truncates long text to 300", async () => {
    const long = "x".repeat(500);
    const rows = [
      fakeNode({
        text: long,
        children: {
          ".name": fakeNode({ text: "  Alpha   Widget " }),
          ".price": fakeNode({ text: "$1,299" }),
          "a[href]": fakeNode({ text: "", attrs: { href: "/p/alpha" } }),
        },
        attrs: { "data-sku": "SKU-1" },
      }),
    ];
    S._agentPage = { evaluate: async (fn, arg) => withFakeDocument(rows, () => fn(arg)) };
    const r = await AGENT_TOOLS.web_agent_extract({
      selector: ".card",
      fields: { name: ".name", price: ".price", sku: "@data-sku" },
    });
    expect(r.ok).toBe(true);
    expect(r.total).toBe(1);
    expect(r.items[0].name).toBe("Alpha Widget");
    expect(r.items[0].price).toBe("$1,299");
    expect(r.items[0].sku).toBe("SKU-1");

    const r2 = await AGENT_TOOLS.web_agent_extract({ selector: ".card" });
    expect(r2.items[0].text.length).toBeLessThanOrEqual(301); // 300 + ellipsis
    expect(r2.items[0].text.endsWith("…")).toBe(true);
  });
});
