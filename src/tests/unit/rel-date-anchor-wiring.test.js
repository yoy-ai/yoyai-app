/**
 * [FIX-A wiring 2026-11-07] rel-date-anchor + the emit-point wiring in
 * memory-dci-pure/tools.js.
 *
 * The module shipped 2026-11-05 as "[FIX-A rel-date-anchor]" with a documented
 * bug (LoCoMo: "next month" in a 2023-05 session reached the prompt raw and the
 * model resolved it against the WALL CLOCK — answered November 2023, gold June
 * 2023) but anchorRelativeDates had ZERO callers: the fix existed, the hole
 * stayed open (overnight audit 2026-11-07, slice 9 P2). These tests pin:
 *   1. the anchor core itself (no other test covers this module),
 *   2. the two snippet emit points actually route turn text through it,
 *   3. the throw-safe passthrough contract (_anchorRelDates never breaks a
 *      memory search, even on garbage dates).
 */

const assert = require("node:assert");
const path = require("path");
const fs = require("node:fs");

const MODULE = path.join(__dirname, "..", "..", "memory-dci-pure", "rel-date-anchor.js");
const TOOLS_SRC = path.join(__dirname, "..", "..", "memory-dci-pure", "tools.js");
const EXECUTOR_SRC = path.join(__dirname, "..", "..", "tool-handlers", "executor-execute-family.js");

const { anchorRelativeDates } = require(MODULE);
const { DCITools } = require(path.join(__dirname, "..", "..", "memory-dci-pure", "tools.js"));

describe("rel-date-anchor core (FIX-A)", () => {
  test("anchors 'next month' to the SESSION date, not wall clock", () => {
    const out = anchorRelativeDates("going camping next month", "2023-05-25");
    assert.strictEqual(out, "going camping next month (= 2023-06-25)");
  });

  test("anchors the LoCoMo snippet shape end to end", () => {
    const out = anchorRelativeDates("we are going camping next month, need a tent", "2023-05-25");
    assert.ok(out.includes("(= 2023-06-25)"), out);
    // original wording preserved — the model still reads natural language
    assert.ok(out.startsWith("we are going camping next month"), out);
  });

  test("'N weeks before <literal date>' resolves against the literal", () => {
    const out = anchorRelativeDates("two weeks before 17 July 2023", "2023-11-05");
    assert.ok(out.includes("(= 2023-07-03)"), out);
  });

  test("'last Friday' is the most recent PAST occurrence, never today", () => {
    // 2023-05-25 is a Thursday -> last Friday = 2023-05-19
    const out = anchorRelativeDates("she called last Friday", "2023-05-25");
    assert.ok(out.includes("(= 2023-05-19)"), out);
  });

  test("'N weekends ago' counts back full weekends (LoCoMo Q35 shape)", () => {
    // 2023-07-17 is a Monday; last past Saturday = 15 Jul.
    // one weekend ago = 15 Jul; two weekends ago = 8 Jul.
    const out = anchorRelativeDates("we went camping two weekends ago", "2023-07-17");
    assert.ok(out.includes("two weekends ago (= 2023-07-08)"), out);
  });

  test("'one weekend ago' equals 'last weekend' semantics (strict past)", () => {
    const a = anchorRelativeDates("camped one weekend ago", "2023-07-17");
    const b = anchorRelativeDates("camped last weekend", "2023-07-17");
    assert.ok(a.includes("(= 2023-07-15)"), a);
    assert.ok(b.includes("(= 2023-07-15)"), b);
  });

  test("word-number 'a weekend ago' also anchors", () => {
    const out = anchorRelativeDates("a weekend ago at the lake", "2023-07-17");
    assert.ok(out.includes("a weekend ago (= 2023-07-15)"), out);
  });

  test("'N weeks ago' still resolves (no weekend-rule shadowing)", () => {
    const out = anchorRelativeDates("moved two weeks ago", "2023-07-17");
    assert.ok(out.includes("two weeks ago (= 2023-07-03)"), out);
  });

  test("'two weekends ago' idempotent under re-anchoring", () => {
    const once = anchorRelativeDates("camping two weekends ago", "2023-07-17");
    const twice = anchorRelativeDates(once, "2023-07-17");
    assert.strictEqual(once, twice);
  });

  test("idempotent: an already-anchored phrase is untouched", () => {
    const once = anchorRelativeDates("camping next month", "2023-05-25");
    const twice = anchorRelativeDates(once, "2023-05-25");
    assert.strictEqual(once, twice);
  });

  test("missing / unparseable session date -> text returned unchanged", () => {
    assert.strictEqual(anchorRelativeDates("camping next month", undefined), "camping next month");
    assert.strictEqual(anchorRelativeDates("camping next month", "not-a-date"), "camping next month");
    assert.strictEqual(anchorRelativeDates("", "2023-05-25"), "");
  });

  test("text without relative phrases is unchanged", () => {
    const src = "the meeting on 2023-07-17 went fine";
    assert.strictEqual(anchorRelativeDates(src, "2023-05-25"), src);
  });

  test("no wall-clock reads: same input+date always same output", () => {
    const a = anchorRelativeDates("tomorrow then", "2023-05-25");
    const b = anchorRelativeDates("tomorrow then", "2023-05-25");
    assert.strictEqual(a, b);
  });
});

describe("DCITools._anchorRelDates (wiring helper)", () => {
  const tools = new DCITools(null, null, null);

  test("anchors through the helper", () => {
    const out = tools._anchorRelDates("payday next month", "2023-05-25");
    assert.ok(out.includes("(= 2023-06-25)"), out);
  });

  test("passthrough on unparseable date (memory search never breaks)", () => {
    const out = tools._anchorRelDates("payday next month", "unknown");
    assert.strictEqual(out, "payday next month");
  });

  test("non-string input is coerced to empty string (module contract)", () => {
    assert.strictEqual(tools._anchorRelDates(null, "2023-05-25"), "");
    assert.strictEqual(tools._anchorRelDates(undefined, "2023-05-25"), "");
  });
});

describe("emit-point wiring pins (source shape)", () => {
  const toolsSrc = fs.readFileSync(TOOLS_SRC, "utf8");

  test("tools.js requires the anchor module", () => {
    assert.ok(toolsSrc.includes('require("./rel-date-anchor")'), "rel-date-anchor require missing");
  });

  test("memory_time User/AI lines route through the anchor", () => {
    assert.ok(
      toolsSrc.includes("_anchorRelDates(this._keywordContext(r.user, args.keywords), r.date)"),
      "memory_time User line not anchored",
    );
    assert.ok(
      toolsSrc.includes("_anchorRelDates(this._keywordContext(r.assistant, args.keywords), r.date)"),
      "memory_time AI line not anchored",
    );
  });

  test("unified-results entry User/AI/preview lines route through the anchor", () => {
    assert.ok(
      toolsSrc.includes("_anchorRelDates(userKw || this._entryPreview(userText, 120), r.date)"),
      "unified User line not anchored",
    );
    assert.ok(
      toolsSrc.includes("_anchorRelDates(aiKw || this._entryPreview(aiText, 120), r.date)"),
      "unified AI line not anchored",
    );
    assert.ok(
      toolsSrc.includes("_anchorRelDates(this._entryPreview(userText, 200), r.date)"),
      "no-keyword preview line not anchored",
    );
  });

  test("executor failure path carries the dna-recall hook (recallOnFailure wiring)", () => {
    const exSrc = fs.readFileSync(EXECUTOR_SRC, "utf8");
    assert.ok(exSrc.includes("recallOnFailure({"), "recallOnFailure call missing from executor");
    assert.ok(exSrc.includes('trigger: "tool_failure"'), "dna-recall trigger missing");
  });
});
