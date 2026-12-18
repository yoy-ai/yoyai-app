/**
 * Shape table for validateToolArguments — written alongside the complexity carve (step 1 of
 * shared-knowledge/decisions/complexity-carve-plan-20261119.md) and kept after it, because these are the shapes that
 * are easiest to break when one recursive walk becomes four checkers behind a dispatch:
 *
 *   union types, nested arrays of objects, additionalProperties, integer vs number, null vs undefined, enum,
 *   item bounds, the depth ceiling, and the exact path text a caller sees.
 *
 * Vitest, like the rest of the suite (the first draft used node:test and vitest counted zero tests — an empty suite
 * that would have looked green forever).
 */
const { validateToolArguments } = require("../../runtime/util/validate-tool-args.js");

const err = (value, schema) => validateToolArguments(value, schema, "a", 0);

describe("validateToolArguments — shape table", () => {
  it("accepts a well-formed object and reports null", () => {
    expect(
      err({ q: "x", n: 2 }, { type: "object", properties: { q: { type: "string" }, n: { type: "number" } } }),
    ).toBeNull();
  });

  it("names the missing required key by path", () => {
    expect(err({}, { type: "object", required: ["q"], properties: { q: { type: "string" } } })).toBe("a.q is required");
  });

  it("rejects extra keys only when additionalProperties is false", () => {
    const schema = { type: "object", properties: { q: { type: "string" } } };
    expect(err({ q: "x", extra: 1 }, schema)).toBeNull();
    expect(err({ q: "x", extra: 1 }, { ...schema, additionalProperties: false })).toBe("a.extra is not allowed");
  });

  it("recurses into an array of objects and reports the indexed path", () => {
    const schema = {
      type: "array",
      items: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    };
    expect(err([{ id: "ok" }, {}], schema)).toBe("a[1].id is required");
  });

  it("honours minItems and maxItems with the existing wording", () => {
    const base = { type: "array", items: { type: "string" } };
    expect(err([], { ...base, minItems: 1 })).toBe("a must have at least 1 item(s)");
    expect(err(["x", "y"], { ...base, maxItems: 1 })).toBe("a must have at most 1 item(s)");
  });

  it("treats a union type as satisfied by any branch", () => {
    const schema = { type: ["string", "null"] };
    expect(err(null, schema)).toBeNull();
    expect(err("s", schema)).toBeNull();
    expect(err(5, schema)).toBe("a must be string"); // first branch's message, as before the split
  });

  it("distinguishes integer from number, and rejects non-finite numbers", () => {
    expect(err(2, { type: "integer" })).toBeNull();
    expect(err(2.5, { type: "integer" })).toBe("a must be an integer");
    expect(err(Number.POSITIVE_INFINITY, { type: "number" })).toBe("a must be a finite number");
  });

  it("keeps null distinct from undefined for object schemas", () => {
    const schema = { type: "object", properties: {} };
    expect(err(null, schema)).toBe("a must be an object");
    expect(err(undefined, schema)).toBe("a must be an object");
  });

  it("applies enum to scalars with the existing wording", () => {
    expect(err("b", { enum: ["a", "b"] })).toBeNull();
    expect(err("z", { enum: ["a", "b"] })).toBe("a must be one of a, b");
  });

  it("stops at the depth ceiling instead of recursing forever", () => {
    let schema = { type: "string" };
    for (let i = 0; i < 20; i++) schema = { type: "object", properties: { n: schema } };
    let value = "leaf";
    for (let i = 0; i < 20; i++) value = { n: value };
    expect(err(value, schema)).toMatch(/exceeds validation depth/);
  });

  it("ignores a missing or non-object schema", () => {
    expect(err({ anything: true }, null)).toBeNull();
    expect(err({ anything: true }, "not-a-schema")).toBeNull();
  });
});
