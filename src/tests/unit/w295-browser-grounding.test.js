"use strict";
/**
 * Pin the grounding contract with a fake page: the model must be able to act on a ref, and a stale ref must fail loudly
 * instead of clicking somewhere arbitrary.
 */
const { observe, clickRef, MAX_LINES } = require("../../tools/web-browser-grounding.js");

function fakePage({
  elements = '- button "Save" [ref_1]\n- link "Docs" [ref_2]',
  point = { x: 10, y: 20 },
  throws = false,
} = {}) {
  const clicks = [];
  return {
    clicks,
    evaluate: async (js, arg) => {
      if (throws) throw new Error("page crashed");
      if (String(js).includes("__yoyRefs ||=")) return elements;
      return point;
    },
    mouse: {
      click: async (x, y) => {
        clicks.push([x, y]);
      },
    },
  };
}

describe("browser element grounding", () => {
  test("observe returns numbered elements, not a DOM dump", async () => {
    const page = fakePage();
    const out = await observe(page);
    expect(out.ok).toBe(true);
    expect(out.count).toBe(2);
    expect(out.elements[0]).toContain("[ref_1]");
    expect(out.text).toContain('button "Save"');
  });

  test("observe caps the list so a huge page cannot flood the context", async () => {
    const many = Array.from({ length: MAX_LINES + 25 }, (_, i) => `- button "b${i}" [ref_${i + 1}]`).join("\n");
    const out = await observe(fakePage({ elements: many }));
    expect(out.truncated).toBe(true);
    expect(out.elements).toHaveLength(MAX_LINES);
    expect(out.count).toBe(MAX_LINES + 25);
  });

  test("clickRef clicks the resolved point", async () => {
    const page = fakePage({ point: { x: 42, y: 7 } });
    const out = await clickRef(page, "ref_1");
    expect(out.ok).toBe(true);
    expect(page.clicks).toEqual([[42, 7]]);
  });

  test("a stale ref fails loudly instead of clicking at 0,0", async () => {
    const page = fakePage({ point: null });
    const out = await clickRef(page, "ref_9");
    expect(out.ok).toBe(false);
    expect(out.error).toContain("gone");
    expect(page.clicks).toEqual([]);
  });

  test("a selector string is refused — refs only", async () => {
    const out = await clickRef(fakePage(), "#submit");
    expect(out.ok).toBe(false);
    expect(out.error).toContain("not a ref");
  });

  test("a page error is reported, not swallowed", async () => {
    const out = await observe(fakePage({ throws: true }));
    expect(out.ok).toBe(false);
    expect(out.error).toContain("observe failed");
  });
});
