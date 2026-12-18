/**
 * W141 — RTL mirroring for the pricing surfaces
 * =============================================
 * WHY THIS TEST EXISTS
 * --------------------
 * pricing-i18n.js shipped the RTL *flag* (W140): `isRTL("ar") === true`, and
 * entitlement-meter.js's `applyDirection()` already writes dir="rtl" onto the
 * meter and the wall overlay. But there was **zero RTL CSS** on those
 * surfaces — so direction changed and the layout did not. An Arabic reader
 * got a wall whose options hugged the wrong edge, a close button stranded
 * against the text, and a quota pill whose Latin digits could be reordered by
 * the bidi algorithm ("3/5" reading as "5/3" — a FALSE quota on the one
 * surface whose entire job is telling the truth about tasks left).
 *
 * WHAT IS PINNED HERE
 * -------------------
 *   1. The stylesheet exists and is actually loaded, AFTER the base stylesheet
 *      (cascade order is what makes the mirror win).
 *   2. EVERY selector in it is scoped to [dir="rtl"] — an unscoped rule would
 *      silently move the layout for English users, which is the one thing a
 *      mirror must never do.
 *   3. Every pricing surface is covered (wall, meter, panel, teach, refer,
 *      cap, nudge, and the referral panels).
 *   4. Numeric surfaces carry `unicode-bidi: isolate` so quotas cannot flip.
 *   5. The nudge actually applies direction at render time, from the SAME
 *      isRTL() source of truth the meter uses.
 *   6. The stylesheet contains no pricing numbers — geometry only.
 */

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const CSS_PATH = path.join(ROOT, "src/renderer/css/entitlement-rtl.css");
const INDEX_PATH = path.join(ROOT, "src/renderer/index.html");
const NUDGE_PATH = path.join(ROOT, "src/renderer/js/entitlement-nudge.js");
const I18N_PATH = path.join(ROOT, "src/renderer/js/pricing-i18n.js");

const css = fs.readFileSync(CSS_PATH, "utf8");
const html = fs.readFileSync(INDEX_PATH, "utf8");
const nudgeSrc = fs.readFileSync(NUDGE_PATH, "utf8");

/** Pull out every selector list (the text before each `{`), minus at-rules. */
function selectors(source) {
  const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, "");
  const out = [];
  const chunks = withoutComments.split("{");
  for (let i = 0; i < chunks.length - 1; i += 1) {
    // A selector list is whatever follows the previous `}`; at-rules are skipped.
    const raw = chunks[i].split("}").pop() || "";
    const cleaned = raw.trim();
    if (!cleaned) continue;
    if (cleaned.startsWith("@")) continue;
    out.push(cleaned);
  }
  return out;
}

describe("W141 — the wall mirrors, it does not just translate", () => {
  it("W141-01: the stylesheet exists and is loaded by the app", () => {
    expect(fs.existsSync(CSS_PATH)).toBe(true);
    expect(html).toContain('href="css/entitlement-rtl.css"');
  });

  it("W141-02: it loads AFTER the base stylesheet so the mirror wins the cascade", () => {
    const base = html.indexOf('href="css/entitlement-meter.css"');
    const rtl = html.indexOf('href="css/entitlement-rtl.css"');
    expect(base).toBeGreaterThan(-1);
    expect(rtl).toBeGreaterThan(-1);
    expect(rtl).toBeGreaterThan(base);
  });

  it("W141-03: EVERY rule is scoped to [dir=rtl] — an LTR user can never be moved", () => {
    const lists = selectors(css);
    expect(lists.length).toBeGreaterThan(5);
    for (const list of lists) {
      const parts = list
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      expect(parts.length).toBeGreaterThan(0);
      for (const part of parts) {
        expect(part).toContain('[dir="rtl"]');
      }
    }
  });

  it("W141-04: both selector forms are present (ancestor may carry the direction)", () => {
    // Some surfaces get dir on the element itself, others on their overlay.
    expect(css).toMatch(/\[dir="rtl"\]\s+\.yoy-dt-wall/);
    expect(css).toMatch(/\.yoy-dt-wall\[dir="rtl"\]/);
  });

  it("W141-05: the wall is mirrored (text, option list, close affordance)", () => {
    expect(css).toContain(".yoy-dt-wall");
    expect(css).toContain(".yoy-dt-wall-title");
    expect(css).toContain(".yoy-dt-wall-message");
    expect(css).toContain(".yoy-dt-wall-options");
    expect(css).toContain(".yoy-dt-wall-opt");
    expect(css).toContain(".yoy-dt-wall-opt-label");
    expect(css).toContain(".yoy-dt-wall-opt-hint");
    expect(css).toContain(".yoy-dt-wall-reset");
    // Options must hug the opposite edge, not just change text-align.
    expect(css).toContain("align-items: flex-end");
    // The close button is pinned with margin-left:auto in LTR — must mirror.
    expect(css).toContain("margin-right: auto");
  });

  it("W141-06: the persistent meter and every panel are covered", () => {
    for (const cls of [
      ".yoy-dt-meter",
      ".yoy-dt-panel",
      ".yoy-dt-panel-title",
      ".yoy-dt-teach",
      ".yoy-dt-refer",
      ".yoy-dt-cap",
      ".yoy-dt-nudge",
      ".yoy-dt-nudge-actions",
      ".yoy-dt-nudge-text",
    ]) {
      expect(css).toContain(cls);
    }
  });

  it("W141-07: the referral panels are covered too", () => {
    for (const cls of [".yoy-ref-bridge", ".yoy-ref-ladder", ".yoy-ref-cloud", ".yoy-rq"]) {
      expect(css).toContain(cls);
    }
  });

  it("W141-08: quotas cannot be reordered by the bidi algorithm", () => {
    // This is the false-quota guard: "3/5" must never read as "5/3".
    expect(css).toContain("unicode-bidi: isolate");

    // Locate the DECLARATION's own rule: the selector list is what sits between
    // the previous closing brace and the opening brace before the declaration.
    // (Slicing a fixed character window is fragile — it can land in the comment
    // of the previous section, which is exactly what this test first did.)
    // Comments must be stripped first: this file's own prose quotes
    // "unicode-bidi: isolate", so searching raw text finds the COMMENT and
    // reports the previous rule's selectors. (That is exactly the bug this
    // assertion hit on its first two attempts.)
    const decl = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const at = decl.indexOf("unicode-bidi: isolate");
    expect(at).toBeGreaterThan(-1);
    const open = decl.lastIndexOf("{", at);
    const prevClose = decl.lastIndexOf("}", open);
    const selectorList = decl.slice(prevClose + 1, open);

    expect(selectorList).toContain(".yoy-dt-meter");
    expect(selectorList).toContain(".yoy-dt-wall-reset");
    expect(selectorList).toContain(".yoy-ref-count");
  });

  it("W141-09: multi-control rows reverse, but single buttons are left alone", () => {
    expect(css).toContain("flex-direction: row-reverse");
    // Reversing a lone label reads as a bug, not a mirror — so the single-button
    // classes must NOT be in the row-reverse selector list.
    const rr = css.slice(0, css.indexOf("flex-direction: row-reverse"));
    const listStart = rr.lastIndexOf("/*");
    const selList = rr.slice(listStart);
    expect(selList).not.toContain(".yoy-dt-wall-close");
    expect(selList).not.toContain(".yoy-dt-panel-close");
  });

  it("W141-10: the stylesheet is geometry only — no price, no quota, no trial length", () => {
    // Strip numerals used inside property values that are legal (nothing here
    // should hold money or policy numbers at all).
    expect(css).not.toMatch(/\$\s*\d/);
    expect(css).not.toMatch(/\b29\b\s*(?:\/|per\b|a month)/i);
    expect(css).not.toMatch(/\b290\b/);
    expect(css).not.toMatch(/\b14\s*days?\b/i);
    expect(css).not.toMatch(/\b30\s*days?\b/i);
    expect(css).not.toMatch(/trial_period/i);
  });

  it("W141-11: the nudge applies direction at render, from the shared isRTL() source", () => {
    expect(nudgeSrc).toContain("function applyDirection");
    expect(nudgeSrc).toContain("YOY_PRICING_I18N");
    expect(nudgeSrc).toContain("isRTL");
    // Called on the root the nudge actually mounts, not on a throwaway node.
    expect(nudgeSrc).toMatch(/root\.className\s*=\s*"yoy-dt-nudge[\s\S]{0,120}applyDirection\(root\)/);
    // Display only: it must never set copy, price or quota.
    expect(nudgeSrc).not.toMatch(/applyDirection[\s\S]{0,200}(?:price|amount|quota|limit)\s*=/i);
  });

  it("W141-12: direction is the REAL locale answer, not a guess", () => {
    // Load the shipped table and ask it directly.
    const mod = require(I18N_PATH);
    const api = mod && mod.isRTL ? mod : mod.default || mod;
    expect(typeof api.isRTL).toBe("function");
    expect(api.isRTL("ar")).toBe(true);
    expect(api.isRTL("ar-EG")).toBe(true);
    expect(api.isRTL("en")).toBe(false);
    expect(api.isRTL("ja")).toBe(false);
    expect(api.isRTL("zh-HK")).toBe(false);
    // Unknown input must fall back to LTR, never throw — a render must survive.
    expect(api.isRTL("not-a-locale")).toBe(false);
    expect(api.isRTL(undefined)).toBe(false);
  });

  it("W141-13: Arabic really does have copy to mirror (so this stage is not decorative)", () => {
    const mod = require(I18N_PATH);
    const api = mod && mod.KEYS ? mod : mod.default || mod;
    expect(api.LOCALES_WITH_TABLE).toContain("ar");
    // Every key must carry Arabic text, not an English fallback.
    const ar = api.KEYS.map((k) => api.STRINGS[k] && api.STRINGS[k].ar);
    const missing = api.KEYS.filter((k, i) => !ar[i]);
    expect(missing).toEqual([]);
  });
});
