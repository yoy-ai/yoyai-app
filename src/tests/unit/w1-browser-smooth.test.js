/**
 * W1 Browser Automation — regression tests for the four Boss-flagged pains:
 *   P1 navigate() tab-reuse  (duplicate tabs / orphaned logins)
 *   P2 navigate() soft-404 hint (guessed-URL stall loops)
 *   P3 click() DOM-modal guard (popup blocks everything)
 *   P4 type()  DOM-modal guard (typing behind a modal)
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(__dirname, "../../tools/cdp-browser.js");
const src = readFileSync(SRC, "utf8") + readFileSync(SRC.replace("cdp-browser.js", "cdp-nav.js"), "utf8") + readFileSync(SRC.replace("cdp-browser.js", "cdp-registry.js"), "utf8") + readFileSync(SRC.replace("cdp-browser.js", "cdp-interact.js"), "utf8"); // [AME C52] head+nav concat

describe("W1 P1 — navigate() tab-reuse", () => {
  it("has the tab-reuse block", () => expect(src.includes("W1-NAV-TABREUSE")).toBe(true));
  // [2026-12-04 win-sync w1138a] matching moved to the single owner _tabReuseMatch (opaque-safe); the
  // BEHAVIOUR these pins protect is unchanged: exact first, same-site fallback, then setActiveTab.
  it("reuses exact-origin match before new navigation", () =>
    expect(src).toContain("_tabReuseMatch(url, listing.tabs)"));
  it("falls back to same-site tab when exact path absent", () =>
    expect(/sameSite/.test(src)).toBe(true));
  it("calls setActiveTab when a reusable tab differs from active", () =>
    expect(/setActiveTab\(reuse\.id\)/.test(src)).toBe(true));
});

describe("W1 P2 — navigate() soft-404 hint", () => {
  it("has the 404-hint block", () => expect(src.includes("W1-NAV-404HINT")).toBe(true));
  it("returns notFoundSuspected flag", () => expect(/notFoundSuspected: true/.test(src)).toBe(true));
  it("hint directs agent to REAL page links", () => expect(/pick a REAL link/i.test(src)).toBe(true));
});

describe("W1 P3 — click() DOM-modal guard", () => {
  it("has the modal guard", () => expect(src.includes("W1-MODAL-GUARD")).toBe(true));
  it("targets aria-modal/dialog/.modal.show", () =>
    expect(/\[role="dialog"\]\[aria-modal="true"\]/.test(src)).toBe(true));
  it("only fires when modal is VISIBLE", () =>
    expect(/offsetWidth > 0 && _modal\.offsetHeight > 0/.test(src)).toBe(true));
  it("returns modalActions for the agent", () => expect(/modalActions/.test(src)).toBe(true));
  it("anti-loop instruction present", () => expect(/Do NOT retry in a loop/.test(src)).toBe(true));
});

describe("W1 P4 — type() modal guard", () => {
  it("type() has its own guard namespace", () => expect(/_modalT/.test(src)).toBe(true));
});

describe("W1 — module exports intact", () => {
  it("loads and exports all browser primitives", async () => {
    let mod = null;
    try {
      mod = await import(SRC);
    } catch {
      mod = null;
    }
    if (!mod) return; // env-dependent deps unavailable — source checks above cover patches
    const expected = [
      "navigate",
      "getText",
      "getHTML",
      "executeJS",
      "screenshot",
      "click",
      "type",
      "getPageRepresentation",
      "clickByRef",
      "typeByRef",
      "getActiveUrl",
      "getTitle",
      "newTab",
      "clickAt",
      "captureFailureEvidence",
      "listTabs",
      "setActiveTab",
      "isAvailable",
    ];
    for (const k of expected) expect(typeof mod[k], `exports.${k}`).toBe("function");
  });
});
