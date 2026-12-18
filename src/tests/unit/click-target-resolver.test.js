/**
 * Regression tests for click-target-resolver.js
 *
 * Incident guarded here (2026-11-18, Google Ads):
 *   A text selector "Save" resolved to the toolbar's "Save filters as new custom
 *   view" instead of the drawer's Save button. The click reported ok:true, so the
 *   automation looped for minutes believing it had succeeded.
 *
 * These tests pin the three invariants that prevent a repeat:
 *   1. exact text beats substring text
 *   2. an open dialog outranks the page behind it
 *   3. genuinely ambiguous matches are reported, never silently picked
 */
import { describe, it, expect } from "vitest";

const resolver = require("../../tools/click-target-resolver");

const { scoreCandidate, rankCandidates, buildLocator } = resolver;

/** Minimal candidate factory — defaults describe a plain, visible button. */
function cand(over = {}) {
  return {
    tag: "button",
    role: "",
    type: "",
    text: "Save",
    disabled: false,
    visible: true,
    inScope: false,
    inViewport: true,
    offscreen: false,
    covered: false,
    depth: 8,
    path: "html:nth-child(1) > body:nth-child(2) > div:nth-child(3) > button:nth-child(1)",
    ...over,
  };
}

describe("scoreCandidate — text fidelity", () => {
  it("scores an exact-text match higher than a substring match", () => {
    const exact = scoreCandidate(cand({ text: "Save" }), { wantedText: "Save" });
    const substring = scoreCandidate(cand({ text: "Save filters as new custom view" }), {
      wantedText: "Save",
    });
    expect(exact).toBeGreaterThan(substring);
  });

  it("rejects invisible elements outright", () => {
    expect(scoreCandidate(cand({ visible: false }), { wantedText: "Save" })).toBe(0);
  });

  it("rejects disabled elements outright", () => {
    expect(scoreCandidate(cand({ disabled: true }), { wantedText: "Save" })).toBe(0);
  });

  it("penalises an element covered by an overlay", () => {
    const clear = scoreCandidate(cand(), { wantedText: "Save" });
    const covered = scoreCandidate(cand({ covered: true }), { wantedText: "Save" });
    expect(covered).toBeLessThan(clear);
  });
});

describe("scoreCandidate — scope", () => {
  it("an in-dialog element outranks an identical element on the page", () => {
    const onPage = scoreCandidate(cand({ text: "Save", inScope: false }), { wantedText: "Save" });
    const inDialog = scoreCandidate(cand({ text: "Save", inScope: true }), { wantedText: "Save" });
    expect(inDialog).toBeGreaterThan(onPage);
  });
});

describe("rankCandidates — the actual incident", () => {
  it("picks the exact 'Save' and is NOT ambiguous when a decoy substring exists", () => {
    const { best, ranked, ambiguous } = rankCandidates(
      [cand({ text: "Save filters as new custom view", inViewport: true }), cand({ text: "Save", inViewport: true })],
      { wantedText: "Save" },
    );
    expect(best.text).toBe("Save");
    expect(ambiguous).toBe(false);
    expect(ranked.length).toBe(2);
  });

  it("prefers the in-dialog Save over the page-chrome Save", () => {
    const { best } = rankCandidates([cand({ text: "Save", inScope: false }), cand({ text: "Save", inScope: true })], {
      wantedText: "Save",
    });
    expect(best.inScope).toBe(true);
  });

  it("reports ambiguity when two equally plausible targets exist", () => {
    const { ambiguous } = rankCandidates(
      [cand({ text: "Save", inScope: true }), cand({ text: "Save", inScope: true })],
      { wantedText: "Save" },
    );
    expect(ambiguous).toBe(true);
  });

  it("returns best:null when every candidate is unclickable", () => {
    const { best } = rankCandidates([cand({ visible: false }), cand({ disabled: true })], {
      wantedText: "Save",
    });
    expect(best).toBeNull();
  });
});

describe("buildLocator — exact text, never substring", () => {
  it("uses a quoted text= locator (exact match) rather than bare text=", () => {
    const calls = [];
    const fakeBase = {
      locator: (sel) => {
        calls.push(sel);
        return { first: () => `LOC(${sel})` };
      },
    };
    const out = buildLocator(fakeBase, { text: "Save", path: "x > y" });
    expect(calls[0]).toBe('text="Save"');
    expect(out).toBe('LOC(text="Save")');
  });

  it("falls back to the CSS path when the text contains quotes", () => {
    const calls = [];
    const fakeBase = {
      locator: (sel) => {
        calls.push(sel);
        return { first: () => `LOC(${sel})` };
      },
    };
    buildLocator(fakeBase, { text: 'Save "draft"', path: "html:nth-child(1) > body" });
    expect(calls[0]).toBe("html:nth-child(1) > body");
  });
});

describe("verifyClickEffect — no-change is a suspect, not a success", () => {
  it("returns false when the page signature is unchanged", async () => {
    const page = { evaluate: async () => "same" };
    const verified = await resolver.verifyClickEffect(page, "same");
    expect(verified).toBe(false);
  });

  it("returns true when the page signature changed", async () => {
    const page = { evaluate: async () => "after" };
    const verified = await resolver.verifyClickEffect(page, "before");
    expect(verified).toBe(true);
  });

  it("does not claim failure when no baseline signature was captured", async () => {
    const page = { evaluate: async () => "whatever" };
    expect(await resolver.verifyClickEffect(page, null)).toBe(true);
  });
});
