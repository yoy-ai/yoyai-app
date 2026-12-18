/**
 * Pin: _parseJsonRobust — the single owner of LLM-output JSON recovery.
 *
 * Debt row 4.0 src/tool-executor.js was MUTATION-BLIND: deleting the parse call
 * in this owner left r110-tool-executor-bandD-research-split + research-pipeline
 * fully green (21 passed) while flipping 16/29 harness inputs. Both files NAME
 * the function without constraining it.
 *
 * The owner is not in module.exports, so it is captured through its real seam:
 * tool-executor hands it to applyResearchFamily as a dep. Stubbing that
 * collaborator captures the exact production function object — no copy, no
 * source extraction, production untouched (tests-only, rule 2 additive-exempt).
 *
 * Since #3547 the body is a CANDIDATE LADDER: [raw text, {...} slice, [...] slice]
 * under one try/catch. Each case below is chosen so that deleting exactly one
 * rung turns this file RED — verified by mutation, both directions.
 *
 * Behaviour that is deliberately NOT pinned: the literal input "null" parses to
 * null via rung #1 (valid JSON). Pinning it would freeze a wart callers should
 * handle themselves; leaving it free lets a future fix to {} land without noise.
 */
const familyPath = require.resolve("../../tool-handlers/executor-research-family");
const executorPath = require.resolve("../../tool-executor");
const realFamily = require.cache[familyPath];

let captured = null;
require.cache[familyPath] = {
  id: familyPath,
  filename: familyPath,
  loaded: true,
  exports: {
    applyResearchFamily: (_ToolExecutor, deps) => {
      captured = deps;
    },
  },
};
require("../../tool-executor");

// Leave the module registry clean for anything requiring these later.
if (realFamily) require.cache[familyPath] = realFamily;
else delete require.cache[familyPath];
delete require.cache[executorPath];

const parse = captured && captured._parseJsonRobust;

describe("_parseJsonRobust — value pin (mutation-blind owner)", () => {
  it("is the REAL owner reachable through the research-family deps seam", () => {
    expect(typeof parse).toBe("function");
    expect(typeof captured._resolveResearchTier).toBe("function"); // same deps bag
  });

  it("1. rung #1 — a well-formed document parses to its actual VALUE", () => {
    expect(parse('{"a":1,"b":"two","c":[true,null]}')).toEqual({ a: 1, b: "two", c: [true, null] });
    expect(parse('["x",2]')).toEqual(["x", 2]);
    expect(parse("[]")).toEqual([]);
    expect(parse("{}")).toEqual({});
  });

  it("2. rung #1 — scalar JSON keeps its TYPE (only rung #1 can produce these)", () => {
    expect(parse("42")).toBe(42);
    expect(parse("3.5")).toBe(3.5);
    expect(parse('"hello"')).toBe("hello");
    expect(parse("true")).toBe(true);
  });

  it("3. fence strip — a ```json block yields the inner object", () => {
    expect(parse('```json\n{"b":2}\n```')).toEqual({ b: 2 });
    expect(parse('```\n{"b":3}\n```')).toEqual({ b: 3 }); // fence without a language tag
  });

  it("3b. fence strip is LOAD-BEARING when prose before it contains braces", () => {
    // Real LLM shape. Without the fence strip, lastIndexOf("}") still lands
    // inside the fence but indexOf("{") lands on the prose braces, so the
    // object slice is `{requested} payload:...{"b":2}` and JSON.parse fails ->
    // the whole thing degrades to {}. Deleting the fence strip must go RED here.
    const out = parse('Here is the {requested} payload:\n```json\n{"b":2}\n```\nDone.');
    expect(out).toEqual({ b: 2 });
  });

  it("4. rung #2 — an object embedded in prose is sliced out", () => {
    expect(parse('Here you go: {"c":3} thanks')).toEqual({ c: 3 });
  });

  it("5. rung #3 — an array embedded in prose is sliced out", () => {
    expect(parse("results: [1,2,3] done")).toEqual([1, 2, 3]);
  });

  it("6. total failure falls back to {} — never raw text, never null", () => {
    const out = parse("not json at all {broken [also");
    expect(out).toEqual({});
    expect(out).not.toBeNull();
  });

  it("7. non-JSON text NEVER leaks to a schema-expecting consumer", () => {
    for (const garbage of ["", "oops", "<html>500</html>", "```json\n{bad json}\n```", "a 42 b"]) {
      const out = parse(garbage);
      expect(out, `raw text leaked for ${JSON.stringify(garbage)}`).toEqual({});
    }
    for (const falsy of [null, undefined]) expect(parse(falsy)).toEqual({});
  });
});
