import { describe, it, expect } from "vitest";
const { expandQuery, fold, CONCEPTS, LANGS } = require("../../email/email-lexicon");

describe("email-lexicon", () => {
  it("translates a Chinese query into the English archive vocabulary", () => {
    const r = expandQuery("發票");
    expect(r.concepts).toContain("invoice");
    expect(r.terms).toContain("invoice");
  });

  it("translates Japanese and Korean queries", () => {
    expect(expandQuery("ビザ").concepts).toContain("visa");
    expect(expandQuery("ビザ").terms).toContain("visa");
    expect(expandQuery("청구서").concepts).toContain("invoice");
  });

  it("translates a Spanish multi-word query", () => {
    const r = expandQuery("poder notarial");
    expect(r.concepts).toContain("power of attorney");
    expect(r.terms).toContain("power of attorney");
  });

  it("works from English to CJK too (both directions)", () => {
    const r = expandQuery("purchase order");
    expect(r.concepts).toContain("purchase order");
    expect(r.terms.some((t) => /[\u4e00-\u9fff]/.test(t))).toBe(true);
  });

  it("does not fire on words that merely contain a short alias", () => {
    // "inv" must not turn an invitation into an invoice query.
    const r = expandQuery("invitation to the wedding");
    expect(r.concepts).not.toContain("invoice");
  });

  it("never returns the matched term itself as an expansion term", () => {
    const r = expandQuery("invoice");
    expect(r.terms).not.toContain("invoice");
    expect(r.terms.length).toBeGreaterThan(0);
  });

  it("caps concepts and terms so one query cannot explode the index scan", () => {
    const r = expandQuery("invoice contract receipt payment tax", { maxConcepts: 2, maxTerms: 5 });
    expect(r.concepts.length).toBeLessThanOrEqual(2);
    expect(r.terms.length).toBeLessThanOrEqual(5);
  });

  it("returns an empty expansion for unknown text", () => {
    const r = expandQuery("zzzqqq unrelated gibberish");
    expect(r.concepts).toEqual([]);
    expect(r.terms).toEqual([]);
  });

  it("folds diacritics so cotización matches cotizacion", () => {
    expect(fold("COTIZACIÓN")).toBe("cotizacion");
    expect(expandQuery("COTIZACIÓN").concepts).toContain("quotation");
  });

  it("every concept defines all five languages", () => {
    for (const c of CONCEPTS) {
      for (const lang of LANGS) {
        expect(Array.isArray(c[lang]) && c[lang].length > 0, `${c.id} missing ${lang}`).toBe(true);
      }
    }
  });
});
