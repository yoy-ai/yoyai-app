// [re-anchor 2026-12-19 w1225] web_agent_batch (w1225, cell-loop Phase 2) touched web-browser-agent-tools.js —
// additive only (one new tool registration alongside web_agent_extract; no existing
// behaviour changed). Pin re-verified green after the touch.
// [re-anchor 2026-12-19 w1223] web_agent_extract (w1223) touched web-browser-agent-tools.js — additive only
// (one new tool; no existing behaviour changed). Pins re-verified green.
/**
 * Regression tests for the 4th click-target defence (click-target-resolver.js)
 *
 * Incident guarded here (2026-11-18, Google Ads lead form — second flavour):
 *   The drawer was OPEN and the real Save sat below the fold of the drawer's own
 *   scroll container. Pass 1 found zero in-scope candidates, pass 2 silently fell
 *   back to the whole page and matched the toolbar's
 *   "Save filters as new custom view". That decoy really does open a dialog, so
 *   verifyClickEffect saw a changed signature and reported SUCCESS — while the
 *   lead form was never saved and the automation spun.
 *
 * The invariant pinned here:
 *   With a dialog/drawer open, the page behind it must NEVER receive the click.
 *   Scroll the dialog first; if the target is still absent, refuse loudly.
 */
import { describe, it, expect } from "vitest";

const resolver = require("../../tools/click-target-resolver");

const { resolveClickTarget, shouldTryPageFallback, scopeMissResult, MAX_DIALOG_SCROLL_PASSES } = resolver;

/** Minimal candidate factory — a plain, visible, in-viewport button. */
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

/**
 * Fake Playwright page. `queues` supplies scripted results per evaluate() kind:
 *   scoped — collectCandidatesInPage with a scope selector
 *   whole  — collectCandidatesInPage without one
 *   scroll — scrollDialogInPage
 * Anything not scripted falls back to "nothing found" / "nothing moved".
 */
function makePage(queues = {}) {
  const q = {
    scoped: (queues.scoped || []).slice(),
    whole: (queues.whole || []).slice(),
    scroll: (queues.scroll || []).slice(),
  };
  const seen = { scoped: 0, whole: 0, scroll: 0 };
  const locators = [];

  const page = {
    async evaluate(fn, args) {
      const name = (fn && fn.name) || "";
      if (name === "scrollDialogInPage") {
        seen.scroll += 1;
        return q.scroll.length ? q.scroll.shift() : { scrolled: false, containers: 0 };
      }
      if (name === "collectCandidatesInPage") {
        const scoped = Boolean(args && args.scopeSelector);
        const key = scoped ? "scoped" : "whole";
        seen[key] += 1;
        if (q[key].length) return q[key].shift();
        return { candidates: [], scoped };
      }
      return "sig=fake"; // snapshotSignature / any anonymous probe
    },
    locator(selector) {
      locators.push(selector);
      // Mirrors Playwright: a locator exposes .first()/.last(), and .last()
      // still yields a locator (so dialog-scoped chaining keeps working).
      const node = { scope: selector, first: () => node, locator: () => node };
      node.last = () => node;
      return node;
    },
  };

  return { page, seen, locators };
}

describe("shouldTryPageFallback — the invariant", () => {
  it("forbids the whole-page fallback while a dialog is open", () => {
    expect(shouldTryPageFallback({ dialogOpen: true })).toBe(false);
  });

  it("allows the fallback when no dialog is open", () => {
    expect(shouldTryPageFallback({ dialogOpen: false })).toBe(true);
    expect(shouldTryPageFallback({})).toBe(true);
  });
});

describe("scopeMissResult — actionable refusal, not a silent wrong click", () => {
  const r = scopeMissResult("text=Save");

  it("is a failure that names the scope miss explicitly", () => {
    expect(r.ok).toBe(false);
    expect(r.scopeMiss).toBe(true);
    expect(r.error).toContain("open dialog");
  });

  it("tells the caller what to do instead of retrying the same selector", () => {
    expect(r.hint.toLowerCase()).toContain("scroll");
    expect(r.hint.toLowerCase()).toContain("decoy");
  });
});

describe("MAX_DIALOG_SCROLL_PASSES — bounded retry", () => {
  it("is a small finite number so a wrapper can never loop forever", () => {
    expect(MAX_DIALOG_SCROLL_PASSES).toBeGreaterThan(0);
    expect(MAX_DIALOG_SCROLL_PASSES).toBeLessThanOrEqual(8);
  });
});

describe("resolveClickTarget — a dialog blocks the page fallback", () => {
  it("reports a scope miss and NEVER builds a page locator when the dialog is exhausted", async () => {
    const { page, seen, locators } = makePage({
      scoped: [{ candidates: [], scoped: true }],
      scroll: [{ scrolled: false, containers: 1 }], // dialog already at its end
      whole: [{ candidates: [cand({ text: "Save filters as new custom view" })], scoped: false }],
    });

    const res = await resolveClickTarget(page, "text=Save");

    expect(res.ok).toBe(false);
    expect(res.scopeMiss).toBe(true);
    // The decoy toolbar button must never even be considered.
    expect(seen.whole).toBe(0);
    expect(locators).toEqual([]);
  });

  it("scrolls the dialog and finds the real Save that was below the fold", async () => {
    const { page } = makePage({
      scoped: [
        { candidates: [], scoped: true }, // below the fold, nothing usable yet
        { candidates: [cand({ inScope: true, text: "Save" })], scoped: true }, // revealed
      ],
      scroll: [{ scrolled: true, containers: 1 }],
    });

    const res = await resolveClickTarget(page, "text=Save");

    expect(res.ok).toBe(true);
    expect(res.scope).toBe("dialog-after-scroll");
  });

  it("stops after MAX_DIALOG_SCROLL_PASSES when scrolling never reveals the target", async () => {
    const { page, seen } = makePage({
      scoped: Array.from({ length: 12 }, () => ({ candidates: [], scoped: true })),
      scroll: Array.from({ length: 12 }, () => ({ scrolled: true, containers: 1 })),
    });

    const res = await resolveClickTarget(page, "text=Save");

    expect(res.ok).toBe(false);
    expect(res.scopeMiss).toBe(true);
    expect(seen.scroll).toBe(MAX_DIALOG_SCROLL_PASSES);
    expect(seen.whole).toBe(0);
  });

  it("still prefers an in-dialog match on the very first pass, without scrolling", async () => {
    const { page, seen } = makePage({
      scoped: [{ candidates: [cand({ inScope: true, text: "Save" })], scoped: true }],
    });

    const res = await resolveClickTarget(page, "text=Save");

    expect(res.ok).toBe(true);
    expect(res.scope).toBe("dialog");
    expect(seen.scroll).toBe(0);
    expect(seen.whole).toBe(0);
  });
});

describe("resolveClickTarget — the legitimate page path is not over-blocked", () => {
  it("falls back to the page when no dialog is open at all", async () => {
    const { page, seen } = makePage({
      scoped: [{ candidates: [], scoped: false }], // no dialog present
      whole: [{ candidates: [cand({ text: "Save" })], scoped: false }],
    });

    const res = await resolveClickTarget(page, "text=Save");

    expect(res.ok).toBe(true);
    expect(res.scope).toBe("page");
    expect(seen.whole).toBe(1);
    expect(seen.scroll).toBe(0);
  });
});

describe("web_agent_click — the resolver's doubt must reach the caller", () => {
  // Static pins: this module is exercised through a live browser session, so the
  // repo's established idiom here is to pin the contract in source. Dropping any
  // of these keys is what made the 2026-11-18 incident invisible — the automation
  // saw a clean ok:true and retried the wrong selector for minutes.
  const fs = require("fs");
  const path = require("path");
  // [2026-12-18 re-anchor check, BU-gap select-guard]: web_agent_click gained a
  // native-<select> pre-flight BEFORE _clickWithHeal (a click cannot choose an
  // option; the caller is now pointed at web_agent_select). Every signal pinned
  // below is untouched and the file was re-run green — no pin rewrite needed.
  const TOOLS_SRC = fs.readFileSync(path.join(__dirname, "../../tools/web-browser-agent-tools.js"), "utf8");

  it("propagates scopeMiss so the caller stops retrying page-level selectors", () => {
    expect(TOOLS_SRC).toMatch(/clickResult\.scopeMiss\s*\?/);
  });

  it("propagates ambiguity plus the ranked candidates", () => {
    expect(TOOLS_SRC).toMatch(/clickResult\.ambiguous\s*\?/);
    expect(TOOLS_SRC).toMatch(/candidates:\s*clickResult\.candidates/);
  });

  it("flags an unverified click as a suspect instead of a clean success", () => {
    expect(TOOLS_SRC).toMatch(/clickResult\.verified\s*===\s*false/);
    expect(TOOLS_SRC).toMatch(/suspectTarget:\s*true/);
    expect(TOOLS_SRC).toMatch(/UNVERIFIED/);
  });

  it("reports the dialog-after-scroll recovery in the human message", () => {
    expect(TOOLS_SRC).toMatch(/dialog-after-scroll/);
  });
});
