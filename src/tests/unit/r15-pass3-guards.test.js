// R15 Pass 3 — B6 self-healing locator + B8 dangerous-action gate + B7 focus echo
// Pure-logic contract tests (danger-actions.js) + source guards (cdp-browser.js wiring)
const { describe, test, expect } = globalThis;
const fs = require("fs");
const path = require("path");

const SRC = path.join(process.cwd(), "src", "tools", "cdp-browser.js");
const DANGER = require(path.join(process.cwd(), "src", "tools", "danger-actions.js"));
const src =
  fs.readFileSync(SRC, "utf8") +
  fs.readFileSync(SRC.replace("cdp-browser.js", "cdp-nav.js"), "utf8") +
  fs.readFileSync(SRC.replace("cdp-browser.js", "cdp-registry.js"), "utf8") +
  fs.readFileSync(SRC.replace("cdp-browser.js", "cdp-interact.js"), "utf8"); // [AME C52] head+nav concat

describe("R15-B8 dangerous-action gate (pure logic)", () => {
  test("BLOCK: irreversible payment labels", () => {
    for (const lbl of [
      "Place Order",
      "Buy Now",
      "Proceed to Payment",
      "Checkout",
      "Pay Now",
      "Submit Order",
      "Confirm the Order",
      "Send Money",
      "Donate",
      "Renew Subscription",
      "Delete My Account",
    ]) {
      expect(DANGER.isDangerousLabel(lbl)).toBe(true);
    }
  });
  test("ALLOW: ordinary submit labels (no over-blocking)", () => {
    for (const lbl of [
      "Sign in",
      "Log in",
      "Search",
      "Submit",
      "Save",
      "Next",
      "Post comment",
      "Send message",
      "Continue",
    ]) {
      expect(DANGER.isDangerousLabel(lbl)).toBe(false);
    }
  });
  test("case/whitespace-insensitive + empty-safe", () => {
    expect(DANGER.isDangerousLabel("  PLACE   ORDER  ")).toBe(true);
    expect(DANGER.isDangerousLabel(null)).toBe(false);
    expect(DANGER.isDangerousLabel("")).toBe(false);
  });
});

describe("R15 source guards (wiring cannot be silently removed)", () => {
  test("SG-1: click() has B6 healing block", () => {
    expect(src).toContain("[R15-B6] self-healing locator");
    expect(src).toContain("healStrategy");
  });
  test("SG-2: click() has B8 gate wired", () => {
    expect(src).toContain("[R15-B8] dangerous-action gate");
    expect(src).toContain("HUMAN CONFIRMATION REQUIRED");
  });
  test("SG-3: inline DANGER regex === danger-actions.js DANGER_SOURCE (single source of truth)", () => {
    const inline = src.match(/const DANGER = new RegExp\('([^']+)', 'i'\)/);
    expect(inline).toBeTruthy();
    // inline lives inside a template literal → double-escaped (\\s). Unescape once.
    // pass4 form: 4 backslashes in file (template literal + browser expr string).
    // Unescape BOTH layers; must equal canonical single-backslash DANGER_SOURCE.
    const unescaped = inline[1].replace(/\\\\/g, "\\").replace(/\\\\/g, "\\");
    expect(unescaped).toBe(DANGER.DANGER_SOURCE);
    // Sanity: the unescaped pattern must actually match an irreversible label.
    expect(new RegExp(unescaped, "i").test("place order")).toBe(true);
  });
  test("SG-4: not-found result now reports healed:false (healing attempted first)", () => {
    expect(src).toContain("'Element not found: ${selector}', healed: false");
  });
  test("SG-5: B2 SPA fallback + B3 iframe piercing still in place (pass 2 not regressed)", () => {
    expect(src).toContain("[R15-B3] iframe auto-piercing");
  });
});

describe("R15-B7 frontmost echo (source guard)", () => {
  // AME C110: type_text verbatim arm moved to executor-desktop-core-family.js —
  // read TE + mixin concatenated so the guard keeps locking the LIVE behavior.
  const exec =
    fs.readFileSync(path.join(process.cwd(), "src", "tool-executor.js"), "utf8") +
    fs.readFileSync(path.join(process.cwd(), "src", "tool-handlers", "executor-desktop-core-family.js"), "utf8");
  test("SG-6: type case captures + echoes frontmost app", () => {
    expect(exec).toContain("[R15-B7] frontmost echo");
    expect(exec).toContain("frontmostApp");
    expect(exec).toContain("focusWarning");
  });
});
